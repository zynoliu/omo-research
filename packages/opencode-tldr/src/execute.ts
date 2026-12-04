import { readdirSync } from "node:fs"
import { join } from "node:path"
import type { Boulder, Evidence, PlanProgress } from "./types"
import { fail } from "./errors"
import { canonicalJson, isoNow, randomId, sha256 } from "./util/json"
import { readJson, writeJsonAtomic } from "./storage/atomic"
import type { Layout } from "./storage/layout"
import { boulderPath, progressPath } from "./storage/layout"
import type { Logger } from "./log"
import type { HostContextLike } from "./host-types"
import { nextPlanItem, readProgress, type LoadedPlan } from "./plan"
import { continuationText } from "./prompt"
import { TaskStore } from "./task"
import { metaOf } from "./host"

/** A lease whose heartbeat is older than this is dead: the owner is gone or blocked. */
export const LEASE_STALE_MS = 10 * 60 * 1000

export const goalActiveSessions = new Set<string>()

export function setGoalActive(sessionID: string, active: boolean): void {
  if (active) goalActiveSessions.add(sessionID)
  else goalActiveSessions.delete(sessionID)
}

export function createBootEpoch(): string {
  return randomId("boot")
}

export function readBoulder(layout: Layout, planID: string): Boulder | undefined {
  return readJson<Boulder>(boulderPath(layout, planID))
}

export function writeBoulder(layout: Layout, boulder: Boulder): void {
  boulder.updatedAt = isoNow()
  boulder.lease.heartbeatAt = boulder.updatedAt
  writeJsonAtomic(boulderPath(layout, boulder.planID), boulder)
}

export function listBoulders(layout: Layout): Boulder[] {
  let names: string[] = []
  try {
    names = readdirSync(layout.boulder).filter((name) => name.endsWith(".json"))
  } catch {
    return []
  }
  return names
    .map((name) => readJson<Boulder>(join(layout.boulder, name)))
    .filter((entry): entry is Boulder => Boolean(entry))
}

/**
 * A boulder is stale when the boot that wrote it is gone or its lease heartbeat is old.
 * Staleness is the only thing that lets a session other than the lease owner take the
 * boulder, and the only thing recovery marks resumeRequired for.
 */
export function boulderIsStale(
  boulder: Boulder,
  bootEpoch: string,
  now = Date.now(),
): { stale: boolean; why?: "boot_epoch" | "lease_stale" } {
  if (boulder.bootEpoch !== bootEpoch) return { stale: true, why: "boot_epoch" }
  const heartbeat = Date.parse(boulder.lease.heartbeatAt)
  if (!Number.isFinite(heartbeat) || now - heartbeat > LEASE_STALE_MS) return { stale: true, why: "lease_stale" }
  return { stale: false }
}

/**
 * `/execute` lease acquisition. The result decides what the command returns:
 * - a live lease of another session: E_BOULDER_OWNED, boulder untouched.
 * - a stale lease of another session that recovery has not marked yet: E_BOULDER_STALE,
 *   and the boulder is marked resumeRequired so the next `/execute` can take it.
 * - resumeRequired (either boot_epoch or lease_stale): this `/execute` takes the lease
 *   over, which is the documented "再次 /execute" recovery path.
 * - the caller already holds the lease, or the boulder is paused/abandoned: reactivate.
 */
export function acquireBoulder(
  layout: Layout,
  plan: LoadedPlan,
  sessionID: string,
  bootEpoch: string,
  progress: PlanProgress,
  options: { worktreeMode?: boolean } = {},
): Boulder {
  const usesWorktree = Boolean(options.worktreeMode) || plan.meta.items.every((item) => item.worktree === true)
  if (!usesWorktree) {
    for (const other of listBoulders(layout)) {
      if (other.planID === plan.meta.id) continue
      if (other.status !== "active") continue
      if (other.lease.sessionID === sessionID) continue
      if (other.worktree || other.worktreeMode) continue
      if (boulderIsStale(other, bootEpoch).stale) continue
      fail(
        "E_WORKSPACE_BUSY",
        `main workspace is already leased by session ${other.lease.sessionID} for plan ${other.planID}; run /cancel there or use /execute --worktree ${plan.meta.slug}`,
      )
    }
  }
  const existing = readBoulder(layout, plan.meta.id)
  if (existing) {
    const foreign = existing.status === "active" && existing.lease.sessionID !== sessionID
    if (foreign) {
      if (!existing.resumeRequired) {
        const stale = boulderIsStale(existing, bootEpoch)
        if (!stale.stale)
          fail(
            "E_BOULDER_OWNED",
            `plan ${plan.meta.id} is leased by session ${existing.lease.sessionID}; run /cancel there or wait for its lease`,
          )
        writeBoulder(layout, { ...existing, resumeRequired: true, stopReason: stale.why })
        fail(
          "E_BOULDER_STALE",
          `plan ${plan.meta.id} lease from session ${existing.lease.sessionID} is stale (${stale.why}); run /execute again to take it over`,
        )
      }
    }
    const first = nextPlanItem(plan, progress)
    // A completed boulder stays completed: `/execute` on a finished plan is idempotent.
    const keepCompleted = existing.status === "completed"
    const next: Boulder = {
      ...existing,
      planHash: plan.hash,
      planPath: plan.path,
      progressPath: progressPath(layout, plan.meta.slug),
      status: keepCompleted || !first ? "completed" : "active",
      lease: { sessionID, bootEpoch, heartbeatAt: isoNow() },
      bootEpoch,
      resumeRequired: false,
      ...(options.worktreeMode ? { worktreeMode: true } : {}),
      stopReason: keepCompleted ? existing.stopReason : undefined,
    }
    writeBoulder(layout, next)
    return next
  }
  const first = nextPlanItem(plan, progress)
  const now = isoNow()
  const boulder: Boulder = {
    schemaVersion: 1,
    id: randomId("boulder"),
    createdAt: now,
    updatedAt: now,
    planID: plan.meta.id,
    planPath: plan.path,
    planHash: plan.hash,
    progressPath: progressPath(layout, plan.meta.slug),
    status: first ? "active" : "completed",
    lease: { sessionID, bootEpoch, heartbeatAt: now },
    bootEpoch,
    resumeRequired: false,
    ...(options.worktreeMode ? { worktreeMode: true } : {}),
    ...(first ? { currentItemID: first.id } : {}),
    continuationCount: 0,
  }
  writeBoulder(layout, boulder)
  return boulder
}

export function pauseBoulder(layout: Layout, planID: string, sessionID: string, reason: string): Boulder | undefined {
  const boulder = readBoulder(layout, planID)
  if (!boulder) return undefined
  const next: Boulder = { ...boulder, status: "paused", stopReason: reason, lease: { ...boulder.lease, sessionID } }
  writeBoulder(layout, next)
  return next
}

export function completeBoulder(layout: Layout, planID: string, reason: string): Boulder | undefined {
  const boulder = readBoulder(layout, planID)
  if (!boulder) return undefined
  const next: Boulder = { ...boulder, status: "completed", stopReason: reason }
  writeBoulder(layout, next)
  return next
}

export function evidenceDiffHash(evidence: Evidence): string {
  return sha256(
    canonicalJson({
      changedFiles: [...evidence.changedFiles].sort(),
      commands: evidence.commands.map((command) => ({ argv: command.argv, exitCode: command.exitCode })),
      artifacts: evidence.artifactSummaries.map((artifact) => artifact.sha256).sort(),
    }),
  )
}

export function noteEvidence(layout: Layout, planID: string, evidence: Evidence): void {
  const boulder = readBoulder(layout, planID)
  if (!boulder) return
  writeBoulder(layout, {
    ...boulder,
    lastDiffHash: evidenceDiffHash(evidence),
    ...(evidence.verdict === "FAIL" ? { lastError: evidence.risks.join("; ") || "FAIL attempt" } : {}),
  })
}

export type ContinueDeps = {
  ctx: HostContextLike
  layout: Layout
  store: TaskStore
  bootEpoch: string
  maxContinuations: number
  log: Logger
}

export type ContinueDecision =
  | { action: "skip"; why: string }
  | { action: "complete"; planID: string }
  | { action: "pause"; why: string }
  | { action: "continue"; planID: string; itemID: string; count: number }

export async function maybeContinue(
  deps: ContinueDeps,
  sessionID: string,
  background: ReadonlyArray<unknown>,
  reason: string,
): Promise<ContinueDecision> {
  const tag = { sessionID, reason, background: background.length }
  try {
    const session = await deps.ctx.session.get({ sessionID })
    const meta = metaOf(session)
    if (meta.mode !== "execute") return skip(deps, tag, "mode")
    if (goalActiveSessions.has(sessionID)) return skip(deps, tag, "host_goal_active")
    if (!meta.planID) return skip(deps, tag, "no_plan")
    const boulder = readBoulder(deps.layout, meta.planID)
    if (!boulder) return skip(deps, tag, "no_boulder")
    if (boulder.status !== "active") return skip(deps, tag, "boulder_status")
    if (boulder.lease.sessionID !== sessionID) return skip(deps, tag, "lease")
    if (boulder.bootEpoch !== deps.bootEpoch) {
      writeBoulder(deps.layout, { ...boulder, resumeRequired: true, stopReason: "boot_epoch" })
      return pause(deps, tag, "boot_epoch")
    }
    if (boulder.resumeRequired) return skip(deps, tag, "resume_required")
    if (background.length > 0) return skip(deps, tag, "background")
    const running = deps.store
      .list()
      .filter((task) => task.parentSessionID === sessionID && (task.status === "running" || task.status === "spawning"))
    if (running.length > 0) return skip(deps, tag, "task_running")

    const planPath = meta.planPath ?? boulder.planPath
    if (!planPath) return pause(deps, tag, "no_plan_path")
    const { resolvePlan } = await import("./plan")
    const plan = resolvePlan(deps.layout, planPath)
    if (plan.hash !== boulder.planHash) {
      writeBoulder(deps.layout, { ...boulder, status: "paused", stopReason: "plan_hash_mismatch" })
      return pause(deps, tag, "plan_hash")
    }
    const progress = readProgress(deps.layout, plan.meta.slug)
    if (!progress) return pause(deps, tag, "no_progress")
    const item = nextPlanItem(plan, progress)
    if (!item) {
      completeBoulder(deps.layout, plan.meta.id, "all_items_done")
      deps.log.debug("boulder.complete", { ...tag, planID: plan.meta.id })
      return { action: "complete", planID: plan.meta.id }
    }
    // A blocked item is waiting on a decision, so injecting a continuation would only
    // burn attempts. §38.5: next.status == blocked pauses the boulder.
    if ((progress.items[item.id]?.status ?? "pending") === "blocked") {
      writeBoulder(deps.layout, { ...boulder, status: "paused", stopReason: "item_blocked" })
      return pause(deps, tag, "item_blocked")
    }
    const signature = sha256([plan.hash, item.id, boulder.lastError ?? "", boulder.lastDiffHash ?? ""].join("|"))
    if (boulder.lastSignature === signature) {
      writeBoulder(deps.layout, { ...boulder, status: "paused", stopReason: "no_progress" })
      return pause(deps, tag, "same_signature")
    }
    if (boulder.continuationCount >= deps.maxContinuations) {
      writeBoulder(deps.layout, { ...boulder, status: "paused", stopReason: "max_continuations" })
      return pause(deps, tag, "max_continuations")
    }
    const count = boulder.continuationCount + 1
    writeBoulder(deps.layout, {
      ...boulder,
      continuationCount: count,
      lastSignature: signature,
      currentItemID: item.id,
      lastContinuationAt: isoNow(),
    })
    await deps.ctx.session.synthetic({
      sessionID,
      text: continuationText(plan.meta, item.id, count, { forceWorktree: boulder.worktreeMode }),
      metadata: { source: "boulder", planID: plan.meta.id, itemID: item.id, signature },
    })
    deps.log.debug("boulder.continue", { ...tag, planID: plan.meta.id, itemID: item.id, count, signature })
    return { action: "continue", planID: plan.meta.id, itemID: item.id, count }
  } catch (error) {
    deps.log.debug("boulder.continue.error", { ...tag, error: String(error) })
    return { action: "skip", why: `error:${String(error)}` }
  }
}

function skip(deps: ContinueDeps, tag: Record<string, unknown>, why: string): ContinueDecision {
  deps.log.debug("boulder.continue.skip", { ...tag, why })
  return { action: "skip", why }
}

function pause(deps: ContinueDeps, tag: Record<string, unknown>, why: string): ContinueDecision {
  deps.log.debug("boulder.continue.pause", { ...tag, why })
  return { action: "pause", why }
}

export async function recoverBoulders(layout: Layout, bootEpoch: string, log: Logger): Promise<Record<string, unknown>[]> {
  const summary: Record<string, unknown>[] = []
  for (const boulder of listBoulders(layout)) {
    if (boulder.status !== "active") continue
    const stale = boulderIsStale(boulder, bootEpoch)
    if (!stale.stale || !stale.why) continue
    writeBoulder(layout, { ...boulder, resumeRequired: true, stopReason: stale.why })
    summary.push({
      planID: boulder.planID,
      action: "resume_required",
      reason: stale.why,
      ...(stale.why === "boot_epoch" ? { oldBootEpoch: boulder.bootEpoch, current: bootEpoch } : {}),
    })
  }
  log.debug("boulder.recovery", { summary })
  return summary
}
