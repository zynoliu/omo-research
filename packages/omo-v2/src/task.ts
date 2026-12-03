import { readdirSync } from "node:fs"
import { join } from "node:path"
import type {
  PluginConfig,
  TaskError,
  TaskEvent,
  TaskRecord,
  TaskStatus,
  WriteScopeKind,
} from "./types"
import { fail, omoError } from "./errors"
import { isoNow, randomId, sha256, clampText, normalizeWhitespace } from "./util/json"
import { readJson, readJsonl, writeJsonAtomic, appendJsonl } from "./storage/atomic"
import type { Layout } from "./storage/layout"
import { orphanMarkerPath, taskEventPath, taskIndexPath, taskPath } from "./storage/layout"
import type { Logger } from "./log"
import { getSession, isChildSession, lastAssistantText, lastAssistantUsage, metaOf } from "./host"
import { modelKey, resolveRoute } from "./router"
import { childPermissions } from "./permissions"
import { assembleTaskPrompt } from "./prompt"
import type { HostContextLike } from "./host-types"
import { assertQuickScope, readQuickRecord } from "./quick"
import { assertDoneEvidence, assertReplayableEvidence, findLedgerEntry } from "./evidence"
import { resolvePlan, type LoadedPlan } from "./plan"
import { createWorktree, moveChildToWorktree } from "./worktree"
import { canonicalRoot } from "./util/paths"
import {
  assertWriteScopeActive,
  consumeWriteScope,
  readWriteScope,
  revokeWriteScope,
  type WriteScopeBinding,
  type WriteScopeDeps,
  type WriteScopeRecord,
} from "./write-scope"
import { scopeBindingFor } from "./write-guard"

const ALLOWED: Record<TaskStatus, TaskStatus[]> = {
  queued: ["spawning", "cancelled", "lost"],
  spawning: ["running", "failed", "cancelled", "lost"],
  running: ["waiting", "succeeded", "failed", "cancelled", "lost"],
  waiting: ["running", "succeeded", "failed", "cancelled", "lost"],
  succeeded: [],
  failed: [],
  cancelled: ["running"],
  lost: [],
}

export type TransitionResult =
  | { ok: true; record: TaskRecord }
  | { ok: false; code: "E_TASK_NOT_FOUND" | "E_TASK_STATE"; record?: TaskRecord }

const HEX64 = /^[0-9a-f]{64}$/

// Design 15.2: succeeded requires evidence and artifacts and is written by main only.
// Anything else stays at waiting for main review or is a bug. Artifact summaries are
// the strong form: a bare path list can be produced by the model, while a summary is
// computed from the real file by appendLedger.
function successEvidence(evidence: TaskRecord["evidence"] | undefined): boolean {
  if (!evidence) return false
  if (evidence.verdict !== "PASS") return false
  if (evidence.artifactSummaries.length === 0) return false
  if (!evidence.artifactSummaries.every((artifact) => HEX64.test(artifact.sha256) && artifact.bytes > 0)) return false
  if (evidence.commands.length === 0) return false
  return evidence.commands.every((command) => command.exitCode === 0)
}

export class TaskStore {
  private chain: Promise<void> = Promise.resolve()

  constructor(
    private readonly layout: Layout,
    private readonly log: Logger,
  ) {}

  private serial<T>(fn: () => T | Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn)
    this.chain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  // Rejected transitions are recorded for audit, so their seq must not collide with the
  // next accepted transition's seq.
  private seqFor(taskID: string, current: number): number {
    let max = current
    for (const event of this.events(taskID)) {
      if (typeof event.seq === "number" && event.seq > max) max = event.seq
    }
    return max + 1
  }

  // Audit notes share the task's event log; deriving seq at write time keeps the log
  // strictly increasing even when notes and transitions interleave.
  note(taskID: string, type: TaskEvent["type"], data: Record<string, unknown> = {}): Promise<TaskEvent> {
    return this.serial(() => {
      const record = this.read(taskID)
      const event = this.appendEvent({ taskID, seq: this.seqFor(taskID, record?.lastEventSeq ?? 0), type, data })
      const current = this.read(taskID)
      if (current && event.seq > current.lastEventSeq) {
        writeJsonAtomic(taskPath(this.layout, taskID), {
          ...current,
          lastEventSeq: event.seq,
          lastEventID: event.id,
          updatedAt: isoNow(),
        })
      }
      return event
    })
  }

  private reject(taskID: string, record: TaskRecord, to: TaskStatus, data: Record<string, unknown>): TransitionResult {
    const event = this.appendEvent({
      taskID,
      seq: this.seqFor(taskID, record.lastEventSeq),
      type: "reconciled",
      actualStatus: record.status,
      to,
      data,
    })
    this.log.debug("task.transition.rejected", { taskID, from: record.status, to, ...data, eventID: event.id })
    return { ok: false, code: "E_TASK_STATE" as const, record }
  }

  read(taskID: string): TaskRecord | undefined {
    return readJson<TaskRecord>(taskPath(this.layout, taskID))
  }

  patch(taskID: string, patch: Partial<TaskRecord>): Promise<TaskRecord | undefined> {
    return this.serial(() => {
      const record = this.read(taskID)
      if (!record) return undefined
      const next: TaskRecord = {
        ...record,
        ...patch,
        version: record.version + 1,
        updatedAt: isoNow(),
      }
      writeJsonAtomic(taskPath(this.layout, taskID), next)
      this.log.debug("task.patch", { taskID, keys: Object.keys(patch) })
      return next
    })
  }

  list(): TaskRecord[] {
    let names: string[] = []
    try {
      names = readdirSync(this.layout.tasks).filter((name) => name.endsWith(".json"))
    } catch {
      return []
    }
    return names
      .map((name) => readJson<TaskRecord>(join(this.layout.tasks, name)))
      .filter((record): record is TaskRecord => Boolean(record))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  findByChild(childSessionID: string): TaskRecord | undefined {
    return this.list().find((record) => record.childSessionID === childSessionID)
  }

  findByClientRequestID(clientRequestID: string): TaskRecord | undefined {
    return this.list().find((record) => record.clientRequestID === clientRequestID)
  }

  events(taskID: string): TaskEvent[] {
    return readJsonl<TaskEvent>(taskEventPath(this.layout, taskID))
  }

  appendEvent(event: Omit<TaskEvent, "schemaVersion" | "id" | "at"> & { at?: string }): TaskEvent {
    const full: TaskEvent = {
      schemaVersion: 1,
      id: randomId("tevent"),
      at: event.at ?? isoNow(),
      ...event,
    }
    appendJsonl(taskEventPath(this.layout, full.taskID), full)
    appendJsonl(taskIndexPath(this.layout), full)
    return full
  }

  createSpawning(input: {
    parentSessionID: string
    agent: string
    category?: string
    description: string
    prompt: string
    model?: TaskRecord["model"]
    clientRequestID?: string
    spawnToken: string
    worktree?: string
    writeScopeID?: string
  }): TaskRecord {
    const now = isoNow()
    const record: TaskRecord = {
      schemaVersion: 1,
      id: randomId("task"),
      parentSessionID: input.parentSessionID,
      agent: input.agent,
      ...(input.category ? { category: input.category } : {}),
      description: input.description,
      promptDigest: sha256(input.prompt),
      promptPreview: normalizeWhitespace(input.prompt).slice(0, 200),
      status: "spawning",
      ...(input.model ? { model: input.model } : {}),
      ...(input.clientRequestID ? { clientRequestID: input.clientRequestID } : {}),
      ...(input.worktree ? { worktree: input.worktree } : {}),
      ...(input.writeScopeID ? { writeScopeID: input.writeScopeID } : {}),
      spawnToken: input.spawnToken,
      adapter: "session",
      attempt: 1,
      version: 1,
      lastEventSeq: 0,
      createdAt: now,
      updatedAt: now,
    }
    writeJsonAtomic(taskPath(this.layout, record.id), record)
    const event = this.appendEvent({
      taskID: record.id,
      seq: 0,
      type: "spawn_intent",
      to: "spawning",
      data: { spawnToken: input.spawnToken, clientRequestID: input.clientRequestID },
    })
    const updated = { ...record, lastEventSeq: event.seq, lastEventID: event.id }
    writeJsonAtomic(taskPath(this.layout, updated.id), updated)
    this.log.debug("task.spawning", { taskID: updated.id, agent: updated.agent, category: updated.category })
    return updated
  }

  async transition(
    taskID: string,
    expected: TaskStatus | undefined,
    to: TaskStatus,
    patch: Partial<TaskRecord> = {},
  ): Promise<TransitionResult> {
    return this.serial(() => {
      const record = this.read(taskID)
      if (!record) return { ok: false, code: "E_TASK_NOT_FOUND" as const }
      if (expected !== undefined && record.status !== expected) {
        return this.reject(taskID, record, to, { expectedStatus: expected })
      }
      if (record.status !== to && !ALLOWED[record.status].includes(to)) {
        return this.reject(taskID, record, to, { reason: "transition_not_allowed" })
      }
      if (to === "succeeded" && !successEvidence(patch.evidence ?? record.evidence)) {
        return this.reject(taskID, record, to, { reason: "E_EVIDENCE_MISSING" })
      }
      const seq = this.seqFor(taskID, record.lastEventSeq)
      const next: TaskRecord = {
        ...record,
        ...patch,
        status: to,
        version: record.version + 1,
        lastEventSeq: seq,
        updatedAt: isoNow(),
        ...(to === "running" && !record.startedAt ? { startedAt: isoNow() } : {}),
        ...(to === "waiting" || to === "succeeded" || to === "failed" || to === "cancelled" || to === "lost"
          ? { completedAt: isoNow() }
          : {}),
      }
      const event = this.appendEvent({
        taskID,
        seq,
        // TaskStatus and TaskEvent do not share a name for entering spawning.
        type: to === "spawning" ? "spawn_intent" : to,
        from: record.status,
        to,
      })
      next.lastEventID = event.id
      writeJsonAtomic(taskPath(this.layout, taskID), next)
      const durationMs = record.startedAt ? Date.now() - Date.parse(record.startedAt) : undefined
      const usage = patch.usage ?? record.usage
      const tokens = usage ? { input: usage.inputTokens ?? 0, output: usage.outputTokens ?? 0 } : undefined
      this.log.debug("task.transition", {
        taskID,
        from: record.status,
        to,
        agent: record.agent,
        category: record.category,
        ...(durationMs !== undefined && Number.isFinite(durationMs) ? { durationMs } : {}),
        tokens: tokens ?? null,
      })
      return { ok: true as const, record: next }
    })
  }

  async attachChild(taskID: string, childSessionID: string): Promise<TransitionResult> {
    const result = await this.transition(taskID, "spawning", "running", {
      childSessionID,
      startedAt: isoNow(),
      error: undefined,
    })
    if (result.ok) {
      const record = this.read(taskID)
      if (record) {
        writeJsonAtomic(orphanMarkerPath(this.layout, childSessionID), {
          schemaVersion: 1,
          childSessionID,
          parentSessionID: record.parentSessionID,
          taskID: record.id,
          spawnToken: record.spawnToken,
          agent: record.agent,
          description: record.description,
          ...(record.worktree ? { worktree: record.worktree } : {}),
          ...(record.writeScopeID ? { writeScopeID: record.writeScopeID } : {}),
        })
      }
    }
    return result
  }

  createOrphan(input: {
    id?: string
    parentSessionID: string
    childSessionID: string
    agent: string
    description: string
    spawnToken: string
    worktree?: string
    writeScopeID?: string
  }): TaskRecord | undefined {
    const existing = this.findByChild(input.childSessionID)
    if (existing) return existing
    const now = isoNow()
    const safeID = input.id && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(input.id) ? input.id : undefined
    const id = safeID && !this.read(safeID) ? safeID : randomId("task")
    const record: TaskRecord = {
      schemaVersion: 1,
      id,
      parentSessionID: input.parentSessionID,
      childSessionID: input.childSessionID,
      agent: input.agent,
      description: input.description,
      promptDigest: sha256(`orphan:${input.childSessionID}`),
      status: "spawning",
      spawnToken: input.spawnToken,
      adapter: "session",
      attempt: 1,
      orphan: true,
      ...(input.worktree ? { worktree: input.worktree } : {}),
      ...(input.writeScopeID ? { writeScopeID: input.writeScopeID } : {}),
      version: 1,
      lastEventSeq: 0,
      createdAt: now,
      updatedAt: now,
    }
    writeJsonAtomic(taskPath(this.layout, record.id), record)
    const event = this.appendEvent({
      taskID: record.id,
      seq: 0,
      type: "spawn_intent",
      to: "spawning",
      data: { orphan: true, childSessionID: input.childSessionID, spawnToken: input.spawnToken },
    })
    const updated = { ...record, lastEventSeq: event.seq, lastEventID: event.id }
    writeJsonAtomic(taskPath(this.layout, updated.id), updated)
    writeJsonAtomic(orphanMarkerPath(this.layout, input.childSessionID), {
      schemaVersion: 1,
      childSessionID: input.childSessionID,
      parentSessionID: input.parentSessionID,
      taskID: updated.id,
      spawnToken: input.spawnToken,
      agent: input.agent,
      description: input.description,
      ...(input.worktree ? { worktree: input.worktree } : {}),
      ...(input.writeScopeID ? { writeScopeID: input.writeScopeID } : {}),
    })
    this.log.debug("task.orphan_created", { taskID: updated.id, childSessionID: input.childSessionID })
    return updated
  }

  replay(taskID: string): { ok: boolean; finalStatus?: TaskStatus; problems: string[]; events: number; transitions: number } {
    const record = this.read(taskID)
    if (!record) return { ok: false, problems: ["E_TASK_NOT_FOUND"], events: 0, transitions: 0 }
    const all = this.events(taskID)
    const problems: string[] = []
    let status: TaskStatus = "spawning"
    let lastSeq = -1
    let transitions = 0
    for (const event of all) {
      if (typeof event.seq === "number") {
        if (event.seq <= lastSeq) problems.push(`event ${event.id}: seq ${event.seq} is not after ${lastSeq}`)
        lastSeq = Math.max(lastSeq, event.seq)
      }
      if (!event.from || !event.to) continue
      transitions += 1
      if (event.from !== status) {
        problems.push(`event ${event.id}: from ${event.from} but replay is at ${status}`)
      }
      const next = event.to as TaskStatus
      if (next !== status && !ALLOWED[status].includes(next)) {
        problems.push(`event ${event.id}: illegal ${status} -> ${next}`)
      }
      status = next
    }
    if (status !== record.status) problems.push(`replay ended at ${status}, record is ${record.status}`)
    return { ok: problems.length === 0, finalStatus: status, problems, events: all.length, transitions }
  }
}

function isWriteAgent(input: { writeCapable: boolean }): boolean {
  return input.writeCapable
}

export type TaskDeps = {
  ctx: HostContextLike
  layout: Layout
  config: PluginConfig
  store: TaskStore
  log: Logger
  onWorktree?: (taskID: string, worktree: string, planID?: string) => void
}

export type SpawnInput = {
  agent?: string
  category?: string
  description: string
  prompt: string
  model?: string
  sessionID?: string
  background?: boolean
  clientRequestID?: string
  worktree?: boolean
}

/** Internal spawn options. The public task tool schema never carries these. */
export type SpawnInternals = {
  writeScopeRequired?: boolean
  writeScopeKind?: WriteScopeKind
  writeScopeID?: string
  runID?: string
  nodeID?: string
  worktreePath?: string
  dagReadOnly?: boolean
  teamRunID?: string
  teamMemberName?: string
}

function writeScopeDeps(deps: TaskDeps): WriteScopeDeps {
  return { ctx: deps.ctx, layout: deps.layout, config: deps.config, log: deps.log }
}

/** Validates and consumes the scope before any record, worktree or child exists. */
function resolveSpawnScope(
  deps: TaskDeps,
  internals: SpawnInternals,
  parentSessionID: string,
): WriteScopeRecord | undefined {
  if (internals.writeScopeRequired && !internals.writeScopeID) {
    if (internals.writeScopeKind === "memory") fail("E_WRITE_SCOPE", "a memory reflection requires a WriteScope")
    fail("E_DAG_WRITE_SCOPE_REQUIRED", "a DAG write node requires a WriteScope")
  }
  if (internals.dagReadOnly && internals.writeScopeID)
    fail("E_WRITE_SCOPE", "a read-only DAG node cannot carry a WriteScope")
  if (!internals.writeScopeID) {
    if (internals.worktreePath) fail("E_WRITE_SCOPE", "a worktreePath requires a WriteScope")
    return undefined
  }
  if (!internals.runID) fail("E_WRITE_SCOPE", "a WriteScope spawn requires its runID")
  const scope = readWriteScope(deps.layout, internals.writeScopeID)
  if (!scope) fail("E_WRITE_SCOPE", `write scope not found: ${internals.writeScopeID}`)
  const binding: WriteScopeBinding = {
    kind: internals.writeScopeKind ?? scope.kind,
    runID: internals.runID,
    nodeID: internals.nodeID,
    parentSessionID,
    projectRoot: canonicalRoot(deps.layout.project),
    worktree: internals.worktreePath ?? scope.worktree,
  }
  const consumed = consumeWriteScope(writeScopeDeps(deps), internals.writeScopeID, binding)
  deps.log.debug("task.spawn.scope", {
    scopeID: consumed.id,
    usedTasks: consumed.usedTasks,
    maxTasks: consumed.maxTasks,
    worktree: consumed.worktree,
  })
  return consumed
}

function assertTaskWriteScope(deps: TaskDeps, record: TaskRecord): void {
  if (!record.writeScopeID) return
  const scope = readWriteScope(deps.layout, record.writeScopeID)
  if (!scope) fail("E_WRITE_SCOPE", `write scope not found: ${record.writeScopeID}`)
  assertWriteScopeActive(
    writeScopeDeps(deps),
    record.writeScopeID,
    scopeBindingFor(scope, {
      parentSessionID: record.parentSessionID,
      projectRoot: canonicalRoot(deps.layout.project),
      ...(record.worktree ? { worktree: record.worktree } : {}),
    }),
  )
}

const unavailableModels = new Set<string>()

export function clearUnavailableModels(): void {
  unavailableModels.clear()
}

function isProviderOrModelFailure(detail: unknown): boolean {
  const text = typeof detail === "string" ? detail : JSON.stringify(detail ?? "")
  return /provider\.(quota|auth|no-route)|FreeUsageLimitError|RESOURCE_EXHAUSTED|credit_balance_exhausted|model_not_found|unsupported|status["']?:\s*(402|403|429)/i.test(
    text,
  )
}

export async function spawnTask(
  deps: TaskDeps,
  input: SpawnInput,
  context: any,
  internals?: SpawnInternals,
): Promise<TaskRecord> {
  const { ctx, layout, config, store, log } = deps
  const parent = await getSession(ctx, context.sessionID)
  const parentMeta = metaOf(parent)

  if (isChildSession(parent)) {
    log.debug("task.spawn.depth", {
      sessionID: context.sessionID,
      parentID: parent.parentID ?? null,
      mode: parentMeta.mode ?? null,
    })
    fail("E_TASK_DEPTH", "subagents cannot spawn further subagents")
  }
  if (input.sessionID) {
    const existing = store.findByChild(input.sessionID)
    if (!existing) fail("E_TASK_NOT_FOUND", `no task record for child session ${input.sessionID}`)
    await sendTask(deps, existing.id, input.prompt)
    return store.read(existing.id) ?? existing
  }
  if (input.clientRequestID) {
    const existing = store.findByClientRequestID(input.clientRequestID)
    if (existing) return existing
  }

  const resolution = resolveRoute(
    {
      agent: input.agent,
      category: input.category,
      model: input.model,
      parentModel: parent.model,
      unavailableModels,
    },
    config,
  )
  if (resolution.agent.id === "docs" && !input.worktree && !internals?.writeScopeID)
    fail("E_DOCS_WORKTREE_REQUIRED", "docs tasks require worktree: true")

  try {
    await ctx.permission.assert({
      sessionID: context.sessionID,
      action: "subagent",
      resources: [resolution.agent.id],
      save: [resolution.agent.id],
      ...(context.messageID && context.id
        ? { source: { type: "tool" as const, messageID: context.messageID, id: context.id } }
        : {}),
      message: `Spawn subagent ${resolution.agent.id}`,
    })
  } catch (error) {
    log.debug("task.spawn.denied", { agent: resolution.agent.id, error: String(error) })
    fail("E_PERMISSION_DENIED", `subagent ${resolution.agent.id}: ${String(error)}`)
  }

  const internalsInput = internals ?? {}
  if (internalsInput.writeScopeID && input.worktree)
    fail("E_WRITE_SCOPE", "a write-scoped task cannot request a second worktree")
  const scope = resolveSpawnScope(deps, internalsInput, context.sessionID)

  const writeAgent = isWriteAgent(resolution)
  const quick = parentMeta.quickID ? readQuickRecord(layout, parentMeta.quickID) : undefined
  // A WriteScope authorizes non-plan work only; an unscoped spawn keeps the plan and
  // quick gate exactly as before.
  if (!scope) {
    if (writeAgent && parentMeta.mode === "plan")
      fail("E_PLAN_NOT_APPROVED", "plan mode cannot spawn a write agent")
    if (writeAgent && parentMeta.mode !== "execute" && !quick && !internalsInput.dagReadOnly)
      fail("E_PLAN_NOT_APPROVED", "spawning a write agent from main requires /quick or an approved execute plan")
  }

  const spawnToken = randomId("spawn")
  const worktree = scope ? canonicalRoot(scope.worktree) : input.worktree ? await createWorktree(deps, randomId("wt")) : undefined
  const record = store.createSpawning({
    parentSessionID: context.sessionID,
    agent: resolution.agent.id,
    ...(resolution.category ? { category: resolution.category.id } : {}),
    description: input.description,
    prompt: input.prompt,
    model: resolution.model,
    ...(input.clientRequestID ? { clientRequestID: input.clientRequestID } : {}),
    ...(worktree ? { worktree } : {}),
    ...(scope ? { writeScopeID: scope.id } : {}),
    spawnToken,
  })

  let childID: string
  try {
    const child = await ctx.session.create({
      parentID: context.sessionID,
      title: input.description,
      agent: resolution.agent.id,
      model: resolution.model,
      metadata: {
        omo: {
          mode: "subagent",
          taskID: record.id,
          spawnToken,
          ...(scope ? { writeScopeID: scope.id, writeScopeWorktree: worktree } : {}),
          ...(internalsInput.dagReadOnly ? { readOnly: true } : {}),
          ...(internalsInput.teamRunID ? { teamRunID: internalsInput.teamRunID } : {}),
          ...(internalsInput.teamMemberName ? { teamMemberName: internalsInput.teamMemberName } : {}),
          ...(parentMeta.mode === "quick" && parentMeta.quickFiles ? { quickFiles: parentMeta.quickFiles } : {}),
          ...(resolution.category
            ? {
                category: resolution.category.id,
                categoryPromptAppend: resolution.promptAppend,
                categoryToolAllow: resolution.tools.allow,
                categoryToolDeny: resolution.tools.deny,
              }
            : {}),
        },
      },
      permissions: childPermissions(
        resolution.permissions,
        layout,
        parentMeta.mode ?? "main",
        resolution.tools.allow,
        parentMeta.mode === "quick" ? parentMeta.quickFiles : undefined,
        scope?.worktree,
        deps.ctx.location.directory,
        internalsInput.dagReadOnly === true,
      ),
    })
    childID = child.id
  } catch (error) {
    await store.transition(record.id, "spawning", "failed", {
      error: { code: "E_TASK_SPAWN", message: String(error), retryable: true },
    })
    fail("E_TASK_STATE", `spawn failed: ${String(error)}`)
  }

  if (worktree) {
    try {
      await moveChildToWorktree(deps, childID, worktree)
      deps.onWorktree?.(record.id, worktree, parentMeta.planID)
    } catch (error) {
      await store.transition(record.id, "spawning", "failed", {
        error: { code: "E_TASK_SPAWN", message: String(error), retryable: false },
      })
      fail("E_TASK_STATE", `worktree move failed: ${String(error)}`)
    }
  }

  const attached = await store.attachChild(record.id, childID)
  if (!attached.ok) fail("E_TASK_STATE", `cannot attach child: ${attached.code}`)
  try {
    await ctx.session.prompt({
      sessionID: childID,
      text: assembleTaskPrompt(resolution.promptAppend, input.prompt),
      resume: true,
    })
  } catch (error) {
    await store.transition(record.id, "running", "failed", {
      error: { code: "E_TASK_SPAWN", message: String(error), retryable: true },
    })
    fail("E_TASK_STATE", `prompt failed: ${String(error)}`)
  }
  log.debug("task.spawned", { taskID: record.id, childSessionID: childID, spawnToken })
  return store.read(record.id) ?? record
}

export async function sendTask(deps: TaskDeps, taskID: string, prompt: string): Promise<TaskRecord> {
  const record = deps.store.read(taskID)
  if (!record) fail("E_TASK_NOT_FOUND", taskID)
  if (record.agent === "plan-reviewer") fail("E_TASK_STATE", `${taskID}: plan-reviewer is one-shot and cannot be resumed`)
  if (!record.childSessionID) fail("E_TASK_STATE", `${taskID} has no child session`)
  if (!["running", "waiting", "cancelled"].includes(record.status))
    fail("E_TASK_STATE", `cannot send a follow-up to ${record.status}; use task_resume`)
  assertTaskWriteScope(deps, record)
  // Move the record first: a fast child can finish before prompt() returns, and the
  // execution event is only accepted while the record is running.
  if (record.status !== "running") {
    const moved = await deps.store.transition(taskID, record.status, "running", { error: undefined })
    if (!moved.ok) fail("E_TASK_STATE", `send rejected: ${moved.code}`)
  }
  try {
    await deps.ctx.session.prompt({ sessionID: record.childSessionID, text: prompt, resume: true })
  } catch (error) {
    await deps.store.transition(taskID, "running", "waiting", {
      error: { code: "E_TASK_SEND", message: String(error), retryable: true },
    })
    fail("E_TASK_STATE", `send failed: ${String(error)}`)
  }
  return deps.store.read(taskID) ?? record
}

export async function cancelTask(deps: TaskDeps, taskID: string): Promise<TaskRecord> {
  const record = deps.store.read(taskID)
  if (!record) fail("E_TASK_NOT_FOUND", taskID)
  if (!record.childSessionID) fail("E_TASK_STATE", `${taskID} has no child session`)
  if (!["spawning", "running", "waiting"].includes(record.status))
    fail("E_TASK_STATE", `cannot cancel ${record.status}`)
  await deps.store.note(taskID, "cancel_requested", { from: record.status, childSessionID: record.childSessionID })
  // Mark the record first: the interrupt we send next produces a real
  // session.execution.interrupted event that must land after the record is terminal,
  // otherwise the notification would move it to waiting.
  let result = await deps.store.transition(taskID, record.status, "cancelled")
  if (!result.ok) {
    const current = deps.store.read(taskID)
    if (current && ["spawning", "running", "waiting"].includes(current.status)) {
      result = await deps.store.transition(taskID, current.status, "cancelled")
    }
  }
  try {
    await deps.ctx.session.interrupt({ sessionID: record.childSessionID })
  } catch (error) {
    deps.log.debug("task.cancel.interrupt.failed", { taskID, error: String(error) })
  }
  if (!result.ok) fail("E_TASK_STATE", `cancel rejected: ${result.code}`)
  return deps.store.read(taskID) ?? result.record
}

export async function revokeWriteScopeAndCancelTasks(
  deps: TaskDeps,
  scopeID: string,
  reason: string,
): Promise<{ scope: WriteScopeRecord; cancelled: string[] }> {
  const scope = revokeWriteScope(writeScopeDeps(deps), scopeID, reason)
  const cancelled: string[] = []
  for (const record of deps.store.list()) {
    if (record.writeScopeID !== scopeID) continue
    if (!["spawning", "running", "waiting"].includes(record.status)) continue
    try {
      await cancelTask(deps, record.id)
      cancelled.push(record.id)
    } catch (error) {
      // A spawning record without a child cannot be interrupted; the scope stays revoked.
      deps.log.debug("task.scope.cancel.failed", { taskID: record.id, error: String(error) })
    }
  }
  deps.log.debug("task.scope.revoked", { scopeID, reason, cancelled })
  return { scope, cancelled }
}

export async function resumeTask(deps: TaskDeps, taskID: string, prompt?: string): Promise<TaskRecord> {
  const record = deps.store.read(taskID)
  if (!record) fail("E_TASK_NOT_FOUND", taskID)
  if (record.agent === "plan-reviewer") fail("E_TASK_STATE", `${taskID}: plan-reviewer is one-shot and cannot be resumed`)
  if (!record.childSessionID) fail("E_TASK_STATE", `${taskID} has no child session`)
  if (!["waiting", "failed", "cancelled", "lost"].includes(record.status))
    fail("E_TASK_STATE", `cannot resume ${record.status}`)
  if (record.status === "lost") fail("E_TASK_STATE", "lost tasks are rerun, not resumed")
  assertTaskWriteScope(deps, record)
  // Same ordering rule as sendTask: running before prompt so the completion event is accepted.
  const moved = await deps.store.transition(taskID, record.status, "running", {
    attempt: record.attempt + 1,
    error: undefined,
  })
  if (!moved.ok) fail("E_TASK_STATE", `resume rejected: ${moved.code}`)
  try {
    await deps.ctx.session.prompt({
      sessionID: record.childSessionID,
      text: prompt ?? "Continue the task. Report the result and evidence.",
      resume: true,
    })
  } catch (error) {
    await deps.store.transition(taskID, "running", "waiting", {
      error: { code: "E_TASK_RESUME", message: String(error), retryable: true },
    })
    fail("E_TASK_STATE", `resume prompt failed: ${String(error)}`)
  }
  return deps.store.read(taskID) ?? moved.record
}

export type CompleteTaskInput = {
  taskID: string
  ledgerID: string
  planID?: string
  planItemID?: string
}

/**
 * Main-only terminal transition. The task must still be at waiting; the ledger entry
 * must be a PASS bound to this exact task and be replayable. The ledger is the source
 * of truth for the evidence, so a model cannot manufacture a successful task by
 * passing an evidence-shaped object to a tool.
 */
export async function completeTask(deps: TaskDeps, input: CompleteTaskInput): Promise<TaskRecord> {
  const record = deps.store.read(input.taskID)
  if (!record) fail("E_TASK_NOT_FOUND", input.taskID)
  if (record.status === "succeeded") {
    if (record.evidenceID === input.ledgerID) return record
    fail("E_TASK_STATE", `task already succeeded with evidence ${record.evidenceID ?? "(none)"}`)
  }
  if (record.status !== "waiting")
    fail("E_TASK_STATE", `task_complete requires waiting; task ${record.id} is ${record.status}`)
  if (!record.result)
    fail("E_OUTPUT_MISSING", `task ${record.id} has no captured result; wait for the execution event`)

  const parent = await getSession(deps.ctx, record.parentSessionID)
  const meta = metaOf(parent)
  let ledgerSlug: string
  let plan: LoadedPlan | undefined
  if (meta.mode === "quick") {
    const quick = assertQuickScope(meta.quickID ? readQuickRecord(deps.layout, meta.quickID) : undefined)
    ledgerSlug = `quick-${quick.id}`
  } else {
    plan = resolvePlan(deps.layout, meta.planPath, input.planID ?? meta.planID)
    ledgerSlug = plan.meta.slug
  }

  const entry = findLedgerEntry(deps.layout, ledgerSlug, input.ledgerID)
  if (!entry) fail("E_EVIDENCE_MISSING", `evidence ${input.ledgerID} not found for ${ledgerSlug}`)
  if (entry.taskID !== record.id)
    fail("E_EVIDENCE_MISSING", `evidence ${entry.id} belongs to task ${entry.taskID ?? "(none)"}, not ${record.id}`)
  if (plan) {
    if (!entry.planItemID) fail("E_EVIDENCE_MISSING", `evidence ${entry.id} is not bound to a plan item`)
    if (!plan.meta.items.some((item) => item.id === entry.planItemID))
      fail("E_EVIDENCE_MISSING", `evidence ${entry.id} cites unknown plan item ${entry.planItemID}`)
    if (input.planItemID && input.planItemID !== entry.planItemID)
      fail("E_EVIDENCE_MISSING", `evidence ${entry.id} belongs to item ${entry.planItemID}, not ${input.planItemID}`)
    assertDoneEvidence(deps.layout, plan.meta, entry.planItemID, entry.id)
  } else {
    assertReplayableEvidence(deps.layout, entry)
  }

  const result = {
    ...record.result,
    verdict: "PASS" as const,
    artifactIDs: entry.evidence.artifactSummaries.map((artifact) => artifact.artifactID),
  }
  const transition = await deps.store.transition(record.id, "waiting", "succeeded", {
    evidenceID: entry.id,
    evidence: entry.evidence,
    result,
  })
  if (!transition.ok) fail("E_TASK_STATE", `task_complete rejected: ${transition.code}`)
  await deps.store.note(record.id, "evidence_attached", { evidenceID: entry.id, ledgerID: entry.id })
  deps.log.debug("task.succeeded", { taskID: record.id, evidenceID: entry.id })
  return transition.record
}

export type FailTaskInput = {
  taskID: string
  code?: string
  message?: string
  retryable?: boolean
}

/** Main-only terminal failure. Attempts and the captured result stay intact. */
export async function failTask(deps: TaskDeps, input: FailTaskInput): Promise<TaskRecord> {
  const record = deps.store.read(input.taskID)
  if (!record) fail("E_TASK_NOT_FOUND", input.taskID)
  if (record.status === "failed") return record
  if (record.status !== "waiting")
    fail("E_TASK_STATE", `task_fail requires waiting; task ${record.id} is ${record.status}`)
  const error: TaskError = {
    code: input.code ?? record.error?.code ?? "E_TASK_FAILED",
    message: input.message ?? record.error?.message ?? "main marked the task failed",
    retryable: input.retryable ?? record.error?.retryable ?? false,
  }
  const result = record.result ? { ...record.result, verdict: "FAIL" as const } : undefined
  const transition = await deps.store.transition(record.id, "waiting", "failed", {
    error,
    ...(result ? { result } : {}),
  })
  if (!transition.ok) fail("E_TASK_STATE", `task_fail rejected: ${transition.code}`)
  await deps.store.note(record.id, "failed", { error, attempt: record.attempt })
  deps.log.debug("task.failed", { taskID: record.id, code: error.code, attempt: record.attempt })
  return transition.record
}

export async function taskOutput(deps: TaskDeps, taskID: string) {
  const record = deps.store.read(taskID)
  if (!record) fail("E_TASK_NOT_FOUND", taskID)
  let live: unknown
  if (record.childSessionID) {
    try {
      const session = await deps.ctx.session.get({ sessionID: record.childSessionID })
      live = {
        title: session.title,
        agent: session.agent,
        model: session.model,
        time: session.time,
        outcome: session.outcome,
      }
    } catch (error) {
      live = { error: String(error) }
    }
  }
  return {
    taskID,
    status: record.status,
    result: record.result ?? null,
    error: record.error ?? null,
    evidenceID: record.evidenceID ?? null,
    evidence: record.evidence ?? null,
    worktree: record.worktree ?? null,
    writeScopeID: record.writeScopeID ?? null,
    childSessionID: record.childSessionID ?? null,
    replay: deps.store.replay(taskID),
    live: live ?? null,
  }
}

export async function handleChildExecution(
  deps: TaskDeps,
  childSessionID: string,
  type: "succeeded" | "failed" | "interrupted",
  eventID: string,
  errorDetail?: unknown,
): Promise<TaskRecord | undefined> {
  const record = deps.store.findByChild(childSessionID)
  if (!record) {
    deps.log.debug("task.notify.no_record", { childSessionID, type })
    return undefined
  }
  if (record.notificationID === eventID) {
    deps.log.debug("task.notify.duplicate", { taskID: record.id, status: record.status, type, eventID })
    return record
  }
  if (record.status !== "running") {
    deps.log.debug("task.notify.late", { taskID: record.id, status: record.status, type, eventID })
    return record
  }
  let result: TaskRecord["result"]
  let error: TaskError | undefined
  let usage: TaskRecord["usage"]
  try {
    usage = await lastAssistantUsage(deps.ctx, childSessionID)
  } catch (cause) {
    deps.log.debug("task.usage.read.failed", { taskID: record.id, error: String(cause) })
  }
  if (!usage) {
    try {
      const session = await deps.ctx.session.get({ sessionID: childSessionID })
      if (session.tokens) {
        usage = {
          inputTokens: session.tokens.input,
          outputTokens: session.tokens.output,
          ...(session.cost !== undefined ? { cost: session.cost } : {}),
        }
      }
    } catch (cause) {
      deps.log.debug("task.usage.read.failed", { taskID: record.id, error: String(cause) })
    }
  }
  if (type === "succeeded") {
    let text = ""
    try {
      text = await lastAssistantText(deps.ctx, childSessionID)
    } catch (cause) {
      deps.log.debug("task.result.read.failed", { taskID: record.id, error: String(cause) })
    }
    const summary = clampText(normalizeWhitespace(text), 240)
    result = {
      summary: summary.text || "Subagent completed without a text response.",
      lastMessageExcerpt: text.slice(0, 4000),
      artifactIDs: [],
      capturedAt: isoNow(),
      truncated: text.length > 4000,
    }
  } else {
    if (type === "failed" && record.model && isProviderOrModelFailure(errorDetail)) {
      unavailableModels.add(modelKey(record.model))
    }
    error = {
      code: type === "failed" ? "E_TASK_EXECUTION" : "E_TASK_INTERRUPTED",
      message: JSON.stringify(errorDetail ?? type),
      retryable: type === "failed",
    }
  }
  const transition = await deps.store.transition(record.id, "running", "waiting", {
    notificationID: eventID,
    ...(result ? { result } : {}),
    ...(error ? { error } : {}),
    ...(usage ? { usage } : {}),
    ...(type === "succeeded" ? { error: undefined } : {}),
  })
  if (!transition.ok) {
    deps.log.debug("task.notify.rejected", { taskID: record.id, code: transition.code, type })
    return record
  }
  await deps.store.note(record.id, "notification", { childSessionID, type, eventID })
  deps.log.debug("task.waiting", { taskID: record.id, type, notificationID: eventID })
  return transition.record
}

export function taskError(error: unknown): TaskError {
  const omo = error instanceof Error ? error : omoError("E_UNKNOWN", String(error))
  return { code: (omo as any).code ?? "E_UNKNOWN", message: omo.message, retryable: false }
}
