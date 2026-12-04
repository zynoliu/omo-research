import type { Layout } from "./storage/layout"
import { logPath } from "./storage/layout"
import type { Logger } from "./log"
import { createLogger, redact } from "./log"
import type { HostContextLike } from "./host-types"
import { getSession, metaOf } from "./host"
import { canonicalRoot } from "./util/paths"
import { TaskStore } from "./task"
import type { TaskRecord } from "./types"
import { readBoulder } from "./execute"
import { readProgress, resolvePlan } from "./plan"
import { listLedger } from "./evidence"
import { gateStatus, listReplayRecords } from "./gates"
import { existsSync, readFileSync, statSync } from "node:fs"
import { realOrResolved, within } from "./util/paths"
import { TeamStore } from "./team/store"
import { OMO_RPC } from "./rpc-definition"

export function projectLogger(layout: Layout): Logger {
  const extra = process.env.TLDR_LOG
  const primary = createLogger(logPath(layout))
  if (!extra || extra === logPath(layout)) return primary
  const secondary = createLogger(extra)
  return {
    file: primary.file,
    debug(kind, data) {
      primary.debug(kind, data)
      secondary.debug(kind, data)
    },
  }
}

export type ObservabilityDeps = {
  ctx: HostContextLike
  layout: Layout
  store: TaskStore
  bootEpoch: string
  log: Logger
}

export { OMO_RPC as OBSERVABILITY_RPC } from "./rpc-definition"

function taskCounts(tasks: TaskRecord[]): Record<string, number> {
  return tasks.reduce<Record<string, number>>((counts, task) => {
    counts[task.status] = (counts[task.status] ?? 0) + 1
    return counts
  }, {})
}

function publicTask(record: TaskRecord, store: TaskStore): Record<string, unknown> {
  const result = record.result
  return {
    id: record.id,
    parentSessionID: record.parentSessionID,
    childSessionID: record.childSessionID ?? null,
    agent: record.agent,
    category: record.category ?? null,
    description: record.description,
    status: record.status,
    attempt: record.attempt,
    orphan: record.orphan ?? false,
    worktree: record.worktree ?? null,
    worktreeMergedAt: record.worktreeMergedAt ?? null,
    worktreeRemovedAt: record.worktreeRemovedAt ?? null,
    evidenceID: record.evidenceID ?? null,
    error: record.error ? redact(record.error) : null,
    result: result
      ? {
          summary: redact(result.summary),
          artifactIDs: result.artifactIDs,
          capturedAt: result.capturedAt,
          truncated: result.truncated,
        }
      : null,
    replay: store.replay(record.id),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

async function scopedSession(deps: ObservabilityDeps, sessionID: string) {
  const session = await getSession(deps.ctx, sessionID)
  const directory = session.location?.directory
  if (!directory || canonicalRoot(directory) !== deps.layout.project)
    throw new Error(`E_RPC_SCOPE: session ${sessionID} does not belong to this project`)
  return session
}

async function planSnapshot(deps: ObservabilityDeps, meta: ReturnType<typeof metaOf>) {
  if (!meta.planID && !meta.planPath) return null
  try {
    const plan = resolvePlan(deps.layout, meta.planPath, meta.planID)
    const progress = readProgress(deps.layout, plan.meta.slug)
    return { plan: plan.meta, planHash: plan.hash, path: plan.path, progress }
  } catch (error) {
    return { plan: null, error: String(error) }
  }
}

function resolveOptionalPlan(layout: Layout, planPath?: string, planID?: string) {
  try {
    return resolvePlan(layout, planPath, planID)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!planPath && !planID && message.includes("E_PLAN_MISSING")) return null
    throw error
  }
}

export function createObservabilityHandlers(deps: ObservabilityDeps): Record<string, (input: any, call?: any) => Promise<unknown>> {
  const invoke = async (name: string, input: any, fn: () => Promise<unknown>) => {
    const started = Date.now()
    try {
      const output = await fn()
      deps.log.debug("rpc.call", {
        sessionID: input?.sessionID,
        method: name,
        status: "ok",
        durationMs: Date.now() - started,
      })
      return output
    } catch (error) {
      deps.log.debug("rpc.call", {
        sessionID: input?.sessionID,
        method: name,
        status: "error",
        durationMs: Date.now() - started,
        error: String(error),
      })
      throw error
    }
  }

  return {
    status: (input) =>
      invoke("status", input, async () => {
        const session = await scopedSession(deps, input.sessionID)
        const meta = metaOf(session)
        const tasks = deps.store.list()
        const boulder = meta.planID ? readBoulder(deps.layout, meta.planID) : undefined
        return {
          plugin: "opencode-tldr",
          bootEpoch: deps.bootEpoch,
          project: deps.layout.project,
          sessionID: input.sessionID,
          mode: meta.mode ?? "root",
          planID: meta.planID ?? null,
          planHash: meta.planHash ?? null,
          boulder: boulder
            ? {
                status: boulder.status,
                currentItemID: boulder.currentItemID ?? null,
                resumeRequired: boulder.resumeRequired ?? false,
                stopReason: boulder.stopReason ?? null,
              }
            : null,
          tasks: taskCounts(tasks),
        }
      }),
    tasks: (input) =>
      invoke("tasks", input, async () => {
        await scopedSession(deps, input.sessionID)
        const records = deps.store.list().filter((record) => !input.status || record.status === input.status)
        return { tasks: records.map((record) => publicTask(record, deps.store)), counts: taskCounts(deps.store.list()) }
      }),
    task: (input) =>
      invoke("task", input, async () => {
        await scopedSession(deps, input.sessionID)
        const record = deps.store.read(input.taskID)
        return { task: record ? publicTask(record, deps.store) : null }
      }),
    plan: (input) =>
      invoke("plan", input, async () => {
        const session = await scopedSession(deps, input.sessionID)
        const meta = metaOf(session)
        const snapshot = await planSnapshot(deps, meta)
        return { sessionID: input.sessionID, ...(snapshot ?? { plan: null }) }
      }),
    boulder: (input) =>
      invoke("boulder", input, async () => {
        const session = await scopedSession(deps, input.sessionID)
        const meta = metaOf(session)
        const planID = input.planID ?? meta.planID
        return { planID: planID ?? null, boulder: planID ? (readBoulder(deps.layout, planID) ?? null) : null }
      }),
    mode: (input) =>
      invoke("mode", input, async () => {
        const session = await scopedSession(deps, input.sessionID)
        const meta = metaOf(session)
        return { sessionID: input.sessionID, mode: meta.mode ?? "root", planID: meta.planID ?? null, quickID: meta.quickID ?? null }
      }),
    events: (input) =>
      invoke("events", input, async () => {
        await scopedSession(deps, input.sessionID)
        const limit = Math.min(Math.max(Number.isFinite(input.limit) ? Number(input.limit) : 100, 1), 500)
        const since = typeof input.since === "string" ? input.since : undefined
        const events = deps.store
          .list()
          .flatMap((record) => deps.store.events(record.id))
          .filter((event) => !since || event.at > since)
          .sort((a, b) => a.at.localeCompare(b.at) || a.seq - b.seq)
          .slice(-limit)
          .map((event) => ({ ...event, data: redact(event.data ?? {}) }))
        return { sessionID: input.sessionID, events, count: events.length, since: since ?? null }
      }),
    planDetail: (input) =>
      invoke("planDetail", input, async () => {
        const session = await scopedSession(deps, input.sessionID)
        const meta = metaOf(session)
        const plan = resolveOptionalPlan(deps.layout, meta.planPath, input.planID ?? meta.planID)
        if (!plan) {
          return { sessionID: input.sessionID, plan: null, planHash: null, path: null, progress: null, boulder: null, items: [], ledgerCount: 0 }
        }
        const progress = readProgress(deps.layout, plan.meta.slug)
        const boulder = readBoulder(deps.layout, plan.meta.id)
        const items = plan.meta.items.map((item) => {
          const itemProgress = progress?.items[item.id]
          let gates = null
          try {
            gates = gateStatus(deps.layout, plan, item.id)
          } catch {
            gates = null
          }
          return {
            id: item.id,
            title: item.title,
            status: itemProgress?.status ?? "pending",
            attempts: itemProgress?.attempts ?? 0,
            evidenceIDs: itemProgress?.evidenceIDs ?? [],
            acceptance: item.acceptance,
            description: item.description,
            gates,
          }
        })
        return {
          sessionID: input.sessionID,
          plan: plan.meta,
          planHash: plan.hash,
          path: plan.path,
          progress,
          boulder: boulder
            ? { status: boulder.status, currentItemID: boulder.currentItemID ?? null, resumeRequired: boulder.resumeRequired ?? false, stopReason: boulder.stopReason ?? null }
            : null,
          items,
          ledgerCount: listLedger(deps.layout, plan.meta.slug).length,
        }
      }),
    ledger: (input) =>
      invoke("ledger", input, async () => {
        const session = await scopedSession(deps, input.sessionID)
        const meta = metaOf(session)
        const plan = resolveOptionalPlan(deps.layout, meta.planPath, input.planID ?? meta.planID)
        if (!plan) return { sessionID: input.sessionID, entries: [], count: 0 }
        const limit = Math.min(Math.max(Number.isFinite(input.limit) ? Number(input.limit) : 100, 1), 500)
        const entries = listLedger(deps.layout, plan.meta.slug)
          .filter((entry) => !input.itemID || entry.planItemID === input.itemID)
          .slice(-limit)
          .map((entry) => ({
            id: entry.id,
            planItemID: entry.planItemID ?? null,
            attempt: entry.attempt,
            verdict: entry.verdict,
            summary: redact(entry.summary),
            createdAt: entry.createdAt,
            commands: entry.evidence.commands,
            artifactSummaries: entry.evidence.artifactSummaries,
            replays: listReplayRecords(deps.layout, plan.meta.slug, entry.planItemID),
          }))
        return { sessionID: input.sessionID, entries, count: entries.length }
      }),
    artifacts: (input) =>
      invoke("artifacts", input, async () => {
        const session = await scopedSession(deps, input.sessionID)
        const meta = metaOf(session)
        const plan = resolveOptionalPlan(deps.layout, meta.planPath, input.planID ?? meta.planID)
        if (!plan) return { sessionID: input.sessionID, artifacts: [], count: 0 }
        const limit = Math.min(Math.max(Number.isFinite(input.limit) ? Number(input.limit) : 100, 1), 200)
        const seen = new Set<string>()
        const artifacts: Record<string, unknown>[] = []
        for (const entry of listLedger(deps.layout, plan.meta.slug)) {
          if (input.itemID && entry.planItemID !== input.itemID) continue
          if (input.taskID && entry.taskID !== input.taskID) continue
          for (const summary of entry.evidence.artifactSummaries) {
            if (seen.has(summary.artifactID)) continue
            seen.add(summary.artifactID)
            const path = summary.summaryPath.startsWith("/") ? summary.summaryPath : realOrResolved(deps.layout.project, summary.summaryPath)
            const inside = within(deps.layout.project, path)
            const exists = existsSync(path)
            let preview: string | undefined
            let previewTruncated: boolean | undefined
            if (exists && inside && statSync(path).isFile() && statSync(path).size <= 64 * 1024) {
              try {
                preview = String(redact(readFileSync(path, "utf8")))
              } catch {
                preview = undefined
              }
            } else if (exists) {
              previewTruncated = true
            }
            artifacts.push({
              artifactID: summary.artifactID,
              summaryPath: summary.summaryPath,
              kind: "file",
              bytes: summary.bytes,
              sha256: summary.sha256,
              exists,
              ...(summary.expiresAt ? { expiresAt: summary.expiresAt } : {}),
              ...(preview !== undefined ? { preview } : {}),
              ...(previewTruncated ? { previewTruncated } : {}),
              planItemID: entry.planItemID ?? null,
              taskID: entry.taskID ?? null,
            })
            if (artifacts.length >= limit) break
          }
          if (artifacts.length >= limit) break
        }
        return { sessionID: input.sessionID, artifacts, count: artifacts.length }
      }),
    teams: (input) =>
      invoke("teams", input, async () => {
        await scopedSession(deps, input.sessionID)
        const store = new TeamStore(deps.layout)
        const teams = store.listTeams().map((team) => ({
          id: team.id,
          name: team.name,
          status: team.status,
          members: team.members.length,
          createdAt: team.createdAt,
        }))
        const archived = store.listArchived()
        return { teams, archived }
      }),
    team: (input) =>
      invoke("team", input, async () => {
        const session = await scopedSession(deps, input.sessionID)
        const meta = metaOf(session)
        const teamID = input.teamRunID ?? meta.teamRunID
        if (!teamID) return { team: null, members: [], tasks: [] }
        const store = new TeamStore(deps.layout)
        const team = store.readTeam(teamID)
        if (!team) return { team: null, members: [], tasks: [] }
        return {
          team,
          members: store.listMembers(teamID).map((member) => ({
            name: member.name,
            status: member.status,
            taskID: member.taskID ?? null,
            childSessionID: member.childSessionID ?? null,
            worktree: member.worktree ?? null,
            writeScopeID: member.writeScopeID ?? null,
            mailbox: member.mailbox,
            error: member.error ?? null,
          })),
          tasks: store.listTasks(teamID),
        }
      }),
  }
}

export async function registerObservabilityRpc(deps: ObservabilityDeps): Promise<boolean> {
  const rpc = deps.ctx.rpc
  if (!rpc?.register) return false
  await rpc.register(OMO_RPC, createObservabilityHandlers(deps))
  deps.log.debug("rpc.registered", { id: OMO_RPC.id, methods: Object.keys(OMO_RPC.methods) })
  return true
}
