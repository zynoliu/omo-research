import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { isoNow } from "./util/json"
import { readJson, writeJsonAtomic } from "./storage/atomic"
import { canonicalRoot } from "./util/paths"
import type { Layout } from "./storage/layout"
import type { Logger } from "./log"
import type { HostContextLike, HostSessionLike } from "./host-types"
import { TaskStore } from "./task"
import type { TaskRecord, WriteScopeRecord } from "./types"
import { snapshotWorktree, worktreeStatus } from "./worktree"

export type RecoverySummary = {
  at: string
  bootEpoch: string
  tasks: Record<string, unknown>[]
  boulders: Record<string, unknown>[]
  scopes?: WriteScopeRecord[]
  reflections?: unknown[]
  dags?: unknown[]
  teams?: unknown[]
}

const SPAWN_TIMEOUT_MS = 60_000

function normalizeSessions(result: unknown): HostSessionLike[] {
  if (Array.isArray(result)) return result as HostSessionLike[]
  const value = result as { data?: unknown; items?: unknown } | undefined
  if (Array.isArray(value?.data)) return value.data as HostSessionLike[]
  if (Array.isArray(value?.items)) return value.items as HostSessionLike[]
  return []
}

async function listHostSessions(
  ctx: HostContextLike,
  input?: { parentID?: string; directory?: string },
): Promise<HostSessionLike[]> {
  if (!ctx.session.list) return []
  try {
    return normalizeSessions(await ctx.session.list(input))
  } catch {
    return []
  }
}

async function findChildBySpawnToken(
  ctx: HostContextLike,
  parentSessionID: string,
  spawnToken: string,
): Promise<string | undefined> {
  if (!ctx.session.list) return undefined
  const lookup = listHostSessions(ctx, { parentID: parentSessionID }).then(
    (children) =>
      children.find((session) => {
        const omo = session.metadata?.tldr as Record<string, unknown> | undefined
        return omo?.spawnToken === spawnToken
      })?.id,
  )
  return Promise.race([lookup, Bun.sleep(2000).then(() => undefined)])
}

async function sessionById(ctx: HostContextLike, sessionID: string): Promise<HostSessionLike | undefined> {
  try {
    return await ctx.session.get({ sessionID })
  } catch {
    return undefined
  }
}

function omoMeta(session: HostSessionLike | undefined): Record<string, unknown> {
  const omo = session?.metadata?.tldr
  return omo && typeof omo === "object" ? (omo as Record<string, unknown>) : {}
}

async function adoptOrphans(
  ctx: HostContextLike,
  layout: Layout,
  store: TaskStore,
  log: Logger,
): Promise<Record<string, unknown>[]> {
  const summary: Record<string, unknown>[] = []
  let listed = await listHostSessions(ctx, { directory: layout.project })
  // The host can expose its session store only after the plugin setup tick. Retry a
  // few times so a child that outlived a crash is visible before we declare no orphans.
  for (let attempt = 0; listed.length === 0 && attempt < 8; attempt += 1) {
    await Bun.sleep(250)
    listed = await listHostSessions(ctx, { directory: layout.project })
  }
  log.debug("recovery.sessions", { directory: layout.project, available: Boolean(ctx.session.list), listed: listed.length })
  const byID = new Map(listed.map((session) => [session.id, session]))
  for (const parent of listed.filter((session) => !session.parentID)) {
    for (const child of await listHostSessions(ctx, { parentID: parent.id, directory: layout.project })) {
      if (!byID.has(child.id)) {
        byID.set(child.id, child)
        listed.push(child)
      }
    }
  }
  const adopt = async (input: {
    parentSessionID: string
    childSessionID: string
    taskID?: string
    spawnToken?: string
    agent?: string
    description?: string
    worktree?: string
    writeScopeID?: string
    source: "host" | "marker"
  }) => {
    if (store.findByChild(input.childSessionID)) return
    if (input.taskID && store.read(input.taskID)) return
    const parent = byID.get(input.parentSessionID) ?? (await sessionById(ctx, input.parentSessionID))
    if (!parent || parent.parentID) return
    if (!parent.location?.directory || canonicalRoot(parent.location.directory) !== layout.project) return
    const child = byID.get(input.childSessionID) ?? (await sessionById(ctx, input.childSessionID))
    if (!child) return
    const worktree =
      child.location?.directory && canonicalRoot(child.location.directory) !== layout.project
        ? child.location.directory
        : input.worktree
    const record = store.createOrphan({
      ...(input.taskID ? { id: input.taskID } : {}),
      parentSessionID: input.parentSessionID,
      childSessionID: input.childSessionID,
      agent: child.agent ?? input.agent ?? "unknown",
      description: child.title ?? input.description ?? `recovered child ${input.childSessionID}`,
      spawnToken: input.spawnToken ?? `orphan-${input.childSessionID}`,
      ...(worktree ? { worktree } : {}),
      ...(input.writeScopeID ? { writeScopeID: input.writeScopeID } : {}),
    })
    if (!record) return
    const entry: Record<string, unknown> = {
      taskID: record.id,
      action: "orphan_created",
      childSessionID: input.childSessionID,
      parentSessionID: input.parentSessionID,
      status: record.status,
      source: input.source,
    }
    summary.push(entry)
    await store.note(record.id, "reconciled", entry)
    log.debug("recovery.orphan", entry)
  }

  for (const session of listed) {
    if (!session.parentID) continue
    const omo = omoMeta(session)
    const taskID = typeof omo.taskID === "string" ? omo.taskID : undefined
    const spawnToken = typeof omo.spawnToken === "string" ? omo.spawnToken : undefined
    const writeScopeID = typeof omo.writeScopeID === "string" ? omo.writeScopeID : undefined
    if (!taskID && !spawnToken) continue
    await adopt({
      parentSessionID: session.parentID,
      childSessionID: session.id,
      ...(taskID ? { taskID } : {}),
      ...(spawnToken ? { spawnToken } : {}),
      ...(writeScopeID ? { writeScopeID } : {}),
      ...(session.agent ? { agent: session.agent } : {}),
      ...(session.title ? { description: session.title } : {}),
      ...(session.location?.directory && canonicalRoot(session.location.directory) !== layout.project
        ? { worktree: session.location.directory }
        : {}),
      source: "host",
    })
  }

  // The host session list is not guaranteed to be usable during the setup tick. A
  // marker written when the child was attached survives a crash and lets recovery
  // find a child whose TaskRecord was lost.
  let markerNames: string[] = []
  try {
    markerNames = readdirSync(join(layout.state, "orphans")).filter((name) => name.endsWith(".json"))
  } catch {
    markerNames = []
  }
  for (const name of markerNames) {
    let marker: Record<string, unknown> | undefined
    try {
      marker = readJson<Record<string, unknown>>(join(layout.state, "orphans", name))
    } catch {
      continue
    }
    if (!marker || typeof marker.childSessionID !== "string" || typeof marker.parentSessionID !== "string") continue
    await adopt({
      parentSessionID: marker.parentSessionID,
      childSessionID: marker.childSessionID,
      ...(typeof marker.taskID === "string" ? { taskID: marker.taskID } : {}),
      ...(typeof marker.spawnToken === "string" ? { spawnToken: marker.spawnToken } : {}),
      ...(typeof marker.agent === "string" ? { agent: marker.agent } : {}),
      ...(typeof marker.description === "string" ? { description: marker.description } : {}),
      ...(typeof marker.worktree === "string" ? { worktree: marker.worktree } : {}),
      ...(typeof marker.writeScopeID === "string" ? { writeScopeID: marker.writeScopeID } : {}),
      source: "marker",
    })
  }
  return summary
}

async function snapshotTaskWorktree(
  layout: Layout,
  task: TaskRecord,
  log: Logger,
): Promise<Record<string, unknown> | undefined> {
  if (!task.worktree) return undefined
  if (!existsSync(task.worktree)) return { worktree: task.worktree, worktreeMissing: true }
  try {
    const status = await worktreeStatus(task.worktree)
    const snapshot = snapshotWorktree(layout, task.id, task.worktree, status, ".recovery")
    return {
      worktree: task.worktree,
      worktreeSnapshot: snapshot,
      worktreeDirty: status.dirty,
      worktreeStatus: status.status,
    }
  } catch (error) {
    log.debug("recovery.worktree.error", { taskID: task.id, worktree: task.worktree, error: String(error) })
    return { worktree: task.worktree, worktreeError: String(error) }
  }
}

function recoveryResult(
  task: TaskRecord,
  action: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { taskID: task.id, from: task.status, action, ...extra }
}

async function noteRecovery(
  store: TaskStore,
  log: Logger,
  taskID: string,
  entry: Record<string, unknown>,
): Promise<void> {
  try {
    await store.note(taskID, "reconciled", entry)
  } catch (error) {
    log.debug("recovery.note.error", { taskID, error: String(error) })
  }
}

async function reconcileOne(
  ctx: HostContextLike,
  layout: Layout,
  store: TaskStore,
  log: Logger,
  input: TaskRecord,
): Promise<Record<string, unknown>> {
  let task = input
  const worktree = await snapshotTaskWorktree(layout, task, log)
  const base = (action: string, extra: Record<string, unknown> = {}) =>
    recoveryResult(task, action, { ...(worktree ?? {}), ...extra })

  if (task.status === "queued") {
    const entry = base("keep", { reason: "queued" })
    await noteRecovery(store, log, task.id, entry)
    return entry
  }

  if (["succeeded", "failed", "cancelled", "lost"].includes(task.status)) {
    return base("terminal", { reason: task.status })
  }

  if (task.status === "waiting") {
    if (!task.childSessionID) {
      const entry = base("keep_waiting", { reason: "waiting_without_child" })
      await noteRecovery(store, log, task.id, entry)
      return entry
    }
    const session = await sessionById(ctx, task.childSessionID)
    if (!session) {
      const entry = base("keep_waiting", { reason: "child_missing_after_completion" })
      await noteRecovery(store, log, task.id, entry)
      return entry
    }
    if (session.time?.busy !== undefined && session.time.busy > 0 && session.outcome === undefined) {
      const entry = base("keep_waiting", { reason: "child_busy_after_completion" })
      await noteRecovery(store, log, task.id, entry)
      return entry
    }
    const entry = base("keep_waiting", {
      reason: session.outcome ? `child_${session.outcome}_after_completion` : "child_idle_after_completion",
    })
    await noteRecovery(store, log, task.id, entry)
    return entry
  }

  if (!task.childSessionID) {
    const childID = await findChildBySpawnToken(ctx, task.parentSessionID, task.spawnToken)
    if (childID) {
      if (task.status === "spawning") {
        const attached = await store.attachChild(task.id, childID)
        if (!attached.ok) {
          const entry = base("attach_failed", { reason: attached.code, childSessionID: childID })
          await noteRecovery(store, log, task.id, entry)
          return entry
        }
        task = attached.record
      } else {
        task = (await store.patch(task.id, { childSessionID: childID })) ?? task
      }
      const child = await sessionById(ctx, childID)
      if (!child) {
        const transition = await store.transition(task.id, task.status, "lost", {
          error: { code: "E_RECOVERY_ORPHAN", message: `child session missing after attach: ${childID}`, retryable: false },
        })
        const entry = base("lost", {
          reason: "child_missing_after_attach",
          childSessionID: childID,
          ...(transition.ok ? {} : { rejected: transition.code }),
        })
        await noteRecovery(store, log, task.id, entry)
        return entry
      }
      task = store.read(task.id) ?? task
    }
  }

  if (task.status === "spawning" && task.childSessionID) {
    const attached = await store.attachChild(task.id, task.childSessionID)
    if (!attached.ok) {
      const entry = base("attach_failed", { reason: attached.code, childSessionID: task.childSessionID })
      await noteRecovery(store, log, task.id, entry)
      return entry
    }
    task = attached.record
  }

  if (!task.childSessionID) {
    const age = Date.now() - Date.parse(task.createdAt)
    if (age > SPAWN_TIMEOUT_MS) {
      const transition = await store.transition(task.id, task.status, "lost", {
        error: { code: "E_RECOVERY_ORPHAN", message: "spawn record has no child session", retryable: false },
      })
      const entry = base("lost", {
        reason: "no_child",
        ...(transition.ok ? {} : { rejected: transition.code }),
      })
      await noteRecovery(store, log, task.id, entry)
      return entry
    }
    const entry = base("keep", { reason: "spawn_pending" })
    await noteRecovery(store, log, task.id, entry)
    return entry
  }

  const session = await sessionById(ctx, task.childSessionID)
  if (!session) {
    const transition = await store.transition(task.id, task.status, "lost", {
      error: { code: "E_RECOVERY_ORPHAN", message: `child session missing: ${task.childSessionID}`, retryable: false },
    })
    const entry = base("lost", {
      reason: "child_missing",
      childSessionID: task.childSessionID,
      ...(transition.ok ? {} : { rejected: transition.code }),
    })
    await noteRecovery(store, log, task.id, entry)
    return entry
  }

  if (session.time?.busy !== undefined && session.time.busy > 0 && session.outcome === undefined) {
    const entry = base("keep", { reason: "child_busy", childSessionID: session.id })
    await noteRecovery(store, log, task.id, entry)
    return entry
  }

  const patch: Partial<TaskRecord> =
    session.outcome === "succeeded"
      ? {
          result: {
            summary: "Recovered task: child succeeded; call task_output and review before trusting it.",
            artifactIDs: [],
            capturedAt: isoNow(),
            truncated: false,
          },
          error: undefined,
          notificationID: undefined,
        }
      : {
          error: {
            code: "E_RECOVERY_ORPHAN",
            message: `child outcome ${session.outcome ?? "idle/unknown"}; main review required`,
            retryable: false,
          },
        }
  const transition = await store.transition(task.id, task.status, "waiting", patch)
  const entry = base(transition.ok ? "waiting" : "rejected", {
    reason: session.outcome ? `child_${session.outcome}` : "child_idle",
    childSessionID: session.id,
    ...(transition.ok ? {} : { rejected: transition.code }),
  })
  await noteRecovery(store, log, task.id, entry)
  return entry
}

/** Safety invariant: recovery never spawns, prompts, or writes succeeded; terminal children become waiting for main review. */
export async function recoverTasks(
  ctx: HostContextLike,
  layout: Layout,
  store: TaskStore,
  log: Logger,
): Promise<Record<string, unknown>[]> {
  const summary = await adoptOrphans(ctx, layout, store, log)
  for (const task of store.list()) {
    summary.push(await reconcileOne(ctx, layout, store, log, task))
  }
  log.debug("recovery.tasks", { summary })
  return summary
}

export function writeRecoverySummary(layout: Layout, summary: RecoverySummary): string {
  const path = join(layout.state, `recovery-${summary.bootEpoch}.json`)
  writeJsonAtomic(path, summary)
  return path
}
