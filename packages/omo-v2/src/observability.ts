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

export function projectLogger(layout: Layout): Logger {
  const extra = process.env.OMO_V2_LOG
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

const sessionSchema = {
  type: "object",
  properties: { sessionID: { type: "string" } },
  required: ["sessionID"],
  additionalProperties: false,
} as const

const objectSchema = { type: "object", additionalProperties: true } as const

export const OBSERVABILITY_RPC = {
  id: "omo-v2",
  methods: {
    status: { input: sessionSchema, output: objectSchema },
    tasks: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, status: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: objectSchema,
    },
    task: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, taskID: { type: "string" } },
        required: ["sessionID", "taskID"],
        additionalProperties: false,
      },
      output: objectSchema,
    },
    plan: { input: sessionSchema, output: objectSchema },
    boulder: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, planID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: objectSchema,
    },
    mode: { input: sessionSchema, output: objectSchema },
    events: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, since: { type: "string" }, limit: { type: "number" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: objectSchema,
    },
  },
  events: { changed: { input: objectSchema, output: objectSchema } },
} as const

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
          plugin: "omo-v2",
          bootEpoch: deps.bootEpoch,
          project: deps.layout.project,
          sessionID: input.sessionID,
          mode: meta.mode ?? "main",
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
        return { sessionID: input.sessionID, mode: meta.mode ?? "main", planID: meta.planID ?? null, quickID: meta.quickID ?? null }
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
  }
}

export async function registerObservabilityRpc(deps: ObservabilityDeps): Promise<boolean> {
  const rpc = deps.ctx.rpc
  if (!rpc?.register) return false
  await rpc.register(OBSERVABILITY_RPC, createObservabilityHandlers(deps))
  deps.log.debug("rpc.registered", { id: OBSERVABILITY_RPC.id, methods: Object.keys(OBSERVABILITY_RPC.methods) })
  return true
}
