import { existsSync } from "node:fs"
import { fail } from "../errors"
import { getSession, isChildSession } from "../host"
import type { HostContextLike } from "../host-types"
import type { Logger } from "../log"
import type { Layout } from "../storage/layout"
import { cancelTask, resumeTask, sendTask, spawnTask, TaskStore } from "../task"
import type { PluginConfig } from "../types"
import { clampText, isoNow, randomId, sha256 } from "../util/json"
import { canonicalRoot } from "../util/paths"
import { createWorktree } from "../worktree"
import { assertWriteScopeActive, closeWriteScope, createWriteScope, readWriteScope, revokeWriteScope } from "../write-scope"
import { ancestorsOf, compileDag, descendantsOf, nodeFingerprint, type CompiledDag } from "./definition"
import { DagStore } from "./store"
import type { DagDefinition, DagNodeRecord, DagNodeSpec, DagNodeState, DagRunRecord, DagRunStatus } from "./types"

export type DagSchedulerDeps = {
  ctx: HostContextLike
  layout: Layout
  config: PluginConfig
  store: TaskStore
  dag: DagStore
  log: Logger
  bootEpoch: string
}

export type DagStartResult = {
  run: DagRunRecord
  reused: boolean
}

const TERMINAL_NODE: ReadonlySet<DagNodeState> = new Set(["completed", "failed", "cancelled", "skipped"])
const TERMINAL_RUN: ReadonlySet<DagRunStatus> = new Set(["completed", "failed", "cancelled"])

// The host reloads the plugin when it creates a worktree, so two DagScheduler
// instances can share one process. The advance queue must be module-wide, not
// per instance, or both instances can schedule the same node.
const ADVANCE_QUEUES = new Map<string, Promise<DagRunRecord>>()

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

function nodeError(code: string, message: string, nodeID?: string): DagNodeRecord["error"] {
  return { code, message, ...(nodeID ? { nodeID } : {}), at: isoNow() }
}

export class DagScheduler {
  private readonly deps: DagSchedulerDeps
  private readonly waiters = new Map<
    string,
    { resolve: (run: DagRunRecord) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()

  constructor(deps: DagSchedulerDeps) {
    this.deps = deps
  }

  private get dag(): DagStore {
    return this.deps.dag
  }

  private get config(): PluginConfig {
    return this.deps.config
  }

  async start(
    input: { definition: unknown; key?: string; wait?: boolean },
    context: { sessionID: string },
  ): Promise<DagStartResult> {
    if (!this.config.dag.enabled) fail("E_DAG_DISABLED", "DAG is disabled; set dag.enabled first")
    const session = await getSession(this.deps.ctx, context.sessionID)
    if (isChildSession(session)) fail("E_PERMISSION_DENIED", "a child session cannot start a DAG")
    const compiled = compileDag(input.definition, this.config)
    const key = input.key ?? compiled.definition.key
    const create = (): DagStartResult => {
      const now = isoNow()
      const nodes: DagNodeRecord[] = compiled.nodes.map(({ spec, fingerprint }) => ({
        id: spec.id,
        spec,
        fingerprint,
        state: spec.dependsOn.length === 0 ? "pending" : "blocked",
        attempt: 0,
        execAttempt: 0,
        createdAt: now,
      }))
      const run: DagRunRecord = {
        schemaVersion: 1,
        id: randomId("dagrun"),
        name: compiled.definition.name,
        ...(key ? { runKey: key } : {}),
        parentSessionID: context.sessionID,
        rootSessionID: context.sessionID,
        ...(compiled.definition.planID ? { planID: compiled.definition.planID } : {}),
        ...(compiled.definition.planItemID ? { planItemID: compiled.definition.planItemID } : {}),
        status: "pending",
        generation: 1,
        definition: compiled.definition,
        definitionFingerprint: compiled.fingerprint,
        nodes,
        edges: compiled.edges,
        waves: compiled.waves,
        counts: { total: nodes.length, pending: 0, blocked: 0, scheduled: 0, running: 0, paused: 0, completed: 0, failed: 0, cancelled: 0, skipped: 0 },
        diagnostics: [],
        lease: { holderPID: process.pid, bootEpoch: this.deps.bootEpoch, heartbeatAt: now },
        amendHistory: [],
        lastSeq: 0,
        checkpointSeq: 0,
        createdAt: now,
        updatedAt: now,
        version: 1,
      }
      const created = this.dag.createRun(run)
      const started = this.dag.transact(
        created.id,
        { type: "dag.run.started", fromStatus: "pending", toStatus: "running" },
        { runPatch: { status: "running", startedAt: isoNow() } },
      ).run
      if (key) {
        this.dag.writeKey({
          schemaVersion: 1,
          parentSessionID: context.sessionID,
          runKey: key,
          runID: started.id,
          definitionFingerprint: compiled.fingerprint,
          createdAt: isoNow(),
        })
      }
      this.deps.log.debug("dag.start", { runID: started.id, key: key ?? null, fingerprint: compiled.fingerprint, nodes: nodes.length })
      return { run: started, reused: false }
    }

    let result: DagStartResult
    if (key) {
      const keyHash = this.dag.keyHash(context.sessionID, key)
      result = this.dag.withKeyLock(keyHash, () => {
        const record = this.dag.readKey(keyHash)
        if (record) {
          if (record.definitionFingerprint !== compiled.fingerprint)
            fail("E_DAG_DEFINITION_CONFLICT", `key ${key} already belongs to a different definition`)
          const existing = this.dag.recover(record.runID)
          if (!existing) fail("E_DAG_NOT_FOUND", `key ${key} points to a missing run ${record.runID}`)
          return { run: existing, reused: true }
        }
        const active = this.activeRuns(context.sessionID)
        if (active.length >= this.config.dag.maxRunsPerSession)
          fail("E_DAG_RUN_LIMIT", `session already has ${active.length} active DAG runs`)
        return this.dag.withSessionLock(context.sessionID, create)
      })
    } else {
      const active = this.activeRuns(context.sessionID)
      if (active.length >= this.config.dag.maxRunsPerSession)
        fail("E_DAG_RUN_LIMIT", `session already has ${active.length} active DAG runs`)
      result = this.dag.withSessionLock(context.sessionID, create)
    }
    if (input.wait) {
      await this.advance(result.run.id)
      const run = await this.waitFor(result.run.id, 15 * 60 * 1000)
      return { ...result, run }
    }
    const advanced = await this.advance(result.run.id)
    return { ...result, run: advanced }
  }

  private activeRuns(sessionID: string): DagRunRecord[] {
    return this.dag
      .listRunIDs()
      .map((runID) => this.dag.recover(runID))
      .filter((run): run is DagRunRecord => Boolean(run) && run.parentSessionID === sessionID && !TERMINAL_RUN.has(run.status))
  }

  private async acquireAdvance(runID: string): Promise<ReturnType<DagStore["acquireAdvance"]>> {
    const deadline = Date.now() + 60_000
    while (true) {
      const lock = this.dag.tryAcquireAdvance(runID)
      if (lock) return lock
      if (Date.now() > deadline) fail("E_DAG_STATE", `timed out waiting for the advance lock of ${runID}`)
      await Bun.sleep(100)
    }
  }

  advance(runID: string): Promise<DagRunRecord> {
    const previous = ADVANCE_QUEUES.get(runID) ?? Promise.resolve(this.dag.recover(runID) as DagRunRecord)
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const lock = await this.acquireAdvance(runID)
        try {
          return await this.advanceOnce(runID)
        } finally {
          lock.release()
        }
      })
    ADVANCE_QUEUES.set(runID, next)
    return next.finally(() => {
      if (ADVANCE_QUEUES.get(runID) === next) ADVANCE_QUEUES.delete(runID)
    })
  }

  private async advanceOnce(runID: string): Promise<DagRunRecord> {
    let run = this.dag.recover(runID)
    if (!run) fail("E_DAG_NOT_FOUND", `DAG run not found: ${runID}`)
    if (TERMINAL_RUN.has(run.status)) return run
    if (
      run.lease &&
      run.lease.holderPID !== process.pid &&
      run.lease.bootEpoch !== this.deps.bootEpoch &&
      pidAlive(run.lease.holderPID)
    ) {
      this.deps.log.debug("dag.advance.lease-held", { runID, holderPID: run.lease.holderPID })
      return run
    }
    const paused = run.status === "paused"
    run = this.recoverAttachments(run)
    run = await this.foldTasks(run)
    run = this.unblockReady(run)
    run = this.skipCascade(run)
    if (paused) return run
    run = this.finishIfTerminal(run)
    if (TERMINAL_RUN.has(run.status)) return run
    run = await this.admitFrontier(run)
    run = this.finishIfTerminal(run)
    if (TERMINAL_RUN.has(run.status)) return run
    const attached = run.nodes.filter((node) => node.state === "scheduled" || node.state === "running").length
    const pending = run.nodes.filter((node) => node.state === "pending" || node.state === "blocked").length
    if (attached === 0 && pending > 0) {
      const failed = this.dag.transact(
        run.id,
        { type: "dag.run.failed", fromStatus: run.status, toStatus: "failed", reason: "stuck" },
        {
          runPatch: {
            status: "failed",
            completedAt: isoNow(),
            error: nodeError("E_DAG_STUCK", "no node is running and no pending node can be admitted"),
          },
        },
      ).run
      this.resolveWaiters(failed)
      return failed
    }
    return run
  }

  private recoverAttachments(run: DagRunRecord): DagRunRecord {
    let current = run
    for (const node of run.nodes) {
      if (node.taskID) continue
      if (node.state !== "scheduled" && node.state !== "running") continue
      const clientRequestID = `dag:${run.id}:${node.id}:${node.execAttempt}`
      const existing = this.deps.store.findByClientRequestID(clientRequestID)
      if (existing) {
        current = this.dag.transact(
          current.id,
          { type: "dag.node.attached", nodeID: node.id, from: node.state, to: "running", reason: "recovery reattach" },
          {
            nodeID: node.id,
            nodePatch: {
              state: "running",
              taskID: existing.id,
              ...(existing.writeScopeID ? { writeScopeID: existing.writeScopeID } : {}),
              startedAt: node.startedAt ?? isoNow(),
              lastActivityAt: isoNow(),
            },
          },
        ).run
        continue
      }
      if (node.execAttempt >= 3) {
        current = this.dag.transact(
          current.id,
          { type: "dag.node.transitioned", nodeID: node.id, from: node.state, to: "failed", reason: "recovery exhausted" },
          {
            nodeID: node.id,
            nodePatch: {
              state: "failed",
              error: nodeError("E_DAG_TASK_LOST", "node had no task after three recovery attempts", node.id),
              completedAt: isoNow(),
            },
          },
        ).run
        continue
      }
      current = this.dag.transact(
        current.id,
        { type: "dag.node.retried", nodeID: node.id, from: node.state, to: "pending", reason: "recovery re-admit" },
        { nodeID: node.id, nodePatch: { state: "pending", execAttempt: node.execAttempt + 1 } },
      ).run
      this.deps.log.debug("dag.node.readmit", { runID: run.id, nodeID: node.id, execAttempt: node.execAttempt + 1 })
    }
    return current
  }

  private async foldTasks(run: DagRunRecord): Promise<DagRunRecord> {
    let current = run
    for (const snapshot of run.nodes) {
      const node = current.nodes.find((candidate) => candidate.id === snapshot.id)
      if (!node || !node.taskID) continue
      if (!["scheduled", "running", "paused"].includes(node.state)) continue
      const record = this.deps.store.read(node.taskID)
      if (!record) {
        current = this.transitionNode(current, node.id, {
          state: "failed",
          error: nodeError("E_DAG_TASK_LOST", "task record is missing", node.id),
          completedAt: isoNow(),
        })
        continue
      }
      if (record.status === "spawning" || record.status === "running") continue
      if (record.status === "waiting") {
        if (record.error) {
          current = this.transitionNode(current, node.id, {
            state: "failed",
            error: nodeError("E_DAG_TASK_FAILED", record.error.message, node.id),
            completedAt: isoNow(),
            lastActivityAt: isoNow(),
          })
        } else {
          const text = record.result?.lastMessageExcerpt ?? record.result?.summary ?? ""
          const result = this.dag.writeResult(current.id, node.id, text)
          current = this.transitionNode(current, node.id, {
            state: "completed",
            completedAt: isoNow(),
            lastActivityAt: isoNow(),
            outputPreview: clampText(record.result?.summary ?? "", 2000).text,
            outputBytes: result.bytes,
            error: undefined,
          })
          this.deps.log.debug("dag.node.completed", { runID: current.id, nodeID: node.id, taskID: node.taskID, bytes: result.bytes })
        }
        continue
      }
      if (record.status === "cancelled") {
        current = this.transitionNode(current, node.id, {
          state: "cancelled",
          error: nodeError("E_DAG_TASK_FAILED", "task was cancelled", node.id),
          completedAt: isoNow(),
        })
        continue
      }
      current = this.transitionNode(current, node.id, {
        state: "failed",
        error: nodeError(record.status === "lost" ? "E_DAG_TASK_LOST" : "E_DAG_TASK_FAILED", `task ended ${record.status}`, node.id),
        completedAt: isoNow(),
      })
    }
    return current
  }

  private transitionNode(run: DagRunRecord, nodeID: string, patch: Partial<DagNodeRecord>, reason?: string): DagRunRecord {
    const node = run.nodes.find((candidate) => candidate.id === nodeID)
    if (!node) return run
    const from = node.state
    const to = (patch.state ?? from) as DagNodeState
    if (from === to && !reason) return run
    return this.dag.transact(
      run.id,
      { type: "dag.node.transitioned", nodeID, from, to, ...(reason ? { reason } : {}) },
      { nodeID, nodePatch: patch },
    ).run
  }

  private unblockReady(run: DagRunRecord): DagRunRecord {
    let current = run
    for (const node of run.nodes) {
      if (node.state !== "blocked") continue
      const deps = node.spec.dependsOn
      if (deps.every((dep) => current.nodes.find((candidate) => candidate.id === dep)?.state === "completed"))
        current = this.transitionNode(current, node.id, { state: "pending" })
    }
    return current
  }

  private skipCascade(run: DagRunRecord): DagRunRecord {
    let current = run
    let changed = true
    while (changed) {
      changed = false
      for (const node of current.nodes) {
        if (node.state !== "pending" && node.state !== "blocked") continue
        const blocker = node.spec.dependsOn.find((dep) => {
          const state = current.nodes.find((candidate) => candidate.id === dep)?.state
          return state === "failed" || state === "cancelled" || state === "skipped"
        })
        if (!blocker) continue
        current = this.transitionNode(current, node.id, {
          state: "skipped",
          error: nodeError("E_DAG_TASK_FAILED", `dependency ${blocker} did not complete`, node.id),
          completedAt: isoNow(),
        })
        changed = true
      }
    }
    return current
  }

  private finishIfTerminal(run: DagRunRecord): DagRunRecord {
    if (run.status === "paused") return run
    if (!run.nodes.every((node) => TERMINAL_NODE.has(node.state))) return run
    const failed = run.nodes.some((node) => node.state === "failed" || node.state === "skipped")
    const cancelled = run.nodes.some((node) => node.state === "cancelled")
    const status: DagRunStatus = cancelled && !failed ? "cancelled" : failed ? "failed" : "completed"
    const result = this.dag.transact(
      run.id,
      {
        type: status === "completed" ? "dag.run.completed" : status === "cancelled" ? "dag.run.cancelled" : "dag.run.failed",
        fromStatus: run.status,
        toStatus: status,
        ...(failed ? { reason: "failed nodes" } : {}),
      },
      {
        runPatch: {
          status,
          completedAt: isoNow(),
          ...(failed && !cancelled ? { error: nodeError("E_DAG_TASK_FAILED", "one or more nodes failed; review results before declaring success") } : {}),
        },
      },
    ).run
    if (status === "completed" || status === "cancelled") this.closeScopes(result, `dag run ${result.id} ${status}`)
    this.resolveWaiters(result)
    this.deps.log.debug("dag.run.finished", { runID: result.id, status: result.status, counts: result.counts })
    return result
  }

  private closeScopes(run: DagRunRecord, reason: string): void {
    for (const node of run.nodes) {
      if (!node.writeScopeID) continue
      try {
        closeWriteScope({ ctx: this.deps.ctx, layout: this.deps.layout, config: this.config, log: this.deps.log }, node.writeScopeID, reason)
      } catch {
        // A scope may already be revoked or closed.
      }
    }
  }

  private async admitFrontier(run: DagRunRecord): Promise<DagRunRecord> {
    let current = run
    const maxParallel = Math.min(
      current.definition.maxParallelNodes ?? 2,
      this.config.dag.maxParallelNodes,
      this.config.limits.maxParallelTasks,
    )
    const attached = () => current.nodes.filter((node) => node.state === "scheduled" || node.state === "running").length
    while (attached() < maxParallel) {
      const order = new Map(current.definition.nodes.map((spec, index) => [spec.id, index]))
      const ready = current.nodes
        .filter(
          (node) =>
            node.state === "pending" &&
            node.spec.dependsOn.every(
              (dep) => current.nodes.find((candidate) => candidate.id === dep)?.state === "completed",
            ),
        )
        .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
      const node = ready[0]
      if (!node) break
      current = this.dag.transact(
        current.id,
        { type: "dag.node.scheduled", nodeID: node.id, from: node.state, to: "scheduled" },
        { nodeID: node.id, nodePatch: { state: "scheduled", scheduledAt: isoNow(), lastActivityAt: isoNow() } },
      ).run
      const spawned = node.spec.write === true
        ? await this.spawnWriteNode(current, node)
        : await this.spawnReadNode(current, node)
      current = spawned.run
      if (spawned.runFailed) return current
    }
    return current
  }

  private async spawnReadNode(run: DagRunRecord, node: DagNodeRecord): Promise<{ run: DagRunRecord; runFailed: boolean }> {
    const clientRequestID = `dag:${run.id}:${node.id}:${node.execAttempt}`
    const lock = this.dag.acquireTaskOwner(run.id, node.id, node.execAttempt)
    try {
      const record = await spawnTask(
        { ctx: this.deps.ctx, layout: this.deps.layout, config: this.config, store: this.deps.store, log: this.deps.log },
        {
          ...(node.spec.category ? { category: node.spec.category } : { agent: node.spec.agent }),
          ...(node.spec.model ? { model: node.spec.model } : {}),
          description: node.spec.description ?? node.spec.taskSummary ?? `DAG ${run.name} ${node.id}`,
          prompt: node.spec.prompt,
          clientRequestID,
          ...(node.spec.worktree ? { worktree: true } : {}),
        },
        { sessionID: run.parentSessionID },
        { dagReadOnly: true },
      )
      const updated = this.attachNode(run, node.id, record.id)
      this.deps.log.debug("dag.node.spawn", { runID: run.id, nodeID: node.id, taskID: record.id, write: false })
      return { run: updated, runFailed: false }
    } catch (error) {
      const failed = this.failNode(run, node.id, "E_DAG_START_FAILED", error instanceof Error ? error.message : String(error))
      return { run: failed, runFailed: false }
    } finally {
      lock.release()
    }
  }

  private async spawnWriteNode(run: DagRunRecord, node: DagNodeRecord): Promise<{ run: DagRunRecord; runFailed: boolean }> {
    let worktree: string
    let scopeID: string
    let createdScope = false
    const lock = this.dag.acquireTaskOwner(run.id, node.id, node.execAttempt)
    try {
      if (node.writeScopeID) {
        const scope = readWriteScope(this.deps.layout, node.writeScopeID)
        if (!scope) fail("E_WRITE_SCOPE", `write scope not found: ${node.writeScopeID}`)
        assertWriteScopeActive(
          { ctx: this.deps.ctx, layout: this.deps.layout, config: this.config, log: this.deps.log },
          scope.id,
          {
            kind: scope.kind,
            runID: scope.runID,
            nodeID: scope.nodeID,
            parentSessionID: scope.parentSessionID,
            projectRoot: canonicalRoot(this.deps.layout.project),
            worktree: scope.worktree,
          },
        )
        worktree = scope.worktree
        scopeID = scope.id
      } else {
        worktree = await createWorktree(
          { ctx: this.deps.ctx, layout: this.deps.layout, log: this.deps.log },
          `${run.id}-${node.id}`,
        )
        const scope = await createWriteScope(
          { ctx: this.deps.ctx, layout: this.deps.layout, config: this.config, log: this.deps.log },
          {
            kind: "dag",
            runID: run.id,
            nodeID: node.id,
            parentSessionID: run.parentSessionID,
            worktree,
            reason: `DAG ${run.name} node ${node.id}`,
          },
        )
        scopeID = scope.id
        createdScope = true
        this.deps.log.debug("dag.node.scope", { runID: run.id, nodeID: node.id, scopeID, worktree })
      }
    } catch (error) {
      const failed = this.failNode(run, node.id, "E_WRITE_SCOPE", error instanceof Error ? error.message : String(error))
      const runFailed = this.dag.transact(
        failed.id,
        { type: "dag.run.failed", fromStatus: failed.status, toStatus: "failed", reason: "write scope failed" },
        {
          runPatch: {
            status: "failed",
            completedAt: isoNow(),
            error: nodeError("E_WRITE_SCOPE", error instanceof Error ? error.message : String(error), node.id),
          },
        },
      ).run
      this.resolveWaiters(runFailed)
      return { run: runFailed, runFailed: true }
    }
    try {
      const record = await spawnTask(
        { ctx: this.deps.ctx, layout: this.deps.layout, config: this.config, store: this.deps.store, log: this.deps.log },
        {
          ...(node.spec.category ? { category: node.spec.category } : { agent: node.spec.agent }),
          ...(node.spec.model ? { model: node.spec.model } : {}),
          description: node.spec.description ?? node.spec.taskSummary ?? `DAG ${run.name} ${node.id}`,
          prompt: node.spec.prompt,
          clientRequestID: `dag:${run.id}:${node.id}:${node.execAttempt}`,
        },
        { sessionID: run.parentSessionID },
        {
          writeScopeRequired: true,
          writeScopeKind: "dag",
          writeScopeID: scopeID,
          runID: run.id,
          nodeID: node.id,
          worktreePath: worktree,
        },
      )
      const updated = this.attachNode(run, node.id, record.id, scopeID)
      this.deps.log.debug("dag.node.spawn", { runID: run.id, nodeID: node.id, taskID: record.id, write: true, scopeID })
      return { run: updated, runFailed: false }
    } catch (error) {
      const failed = this.failNode(run, node.id, "E_DAG_START_FAILED", error instanceof Error ? error.message : String(error), {
        writeScopeID: scopeID,
      })
      if (createdScope)
        this.deps.log.debug("dag.node.scope.kept", { runID: run.id, nodeID: node.id, scopeID })
      return { run: failed, runFailed: false }
    } finally {
      lock.release()
    }
  }

  private attachNode(run: DagRunRecord, nodeID: string, taskID: string, scopeID?: string): DagRunRecord {
    return this.dag.transact(
      run.id,
      { type: "dag.node.attached", nodeID, from: "scheduled", to: "running" },
      {
        nodeID,
        nodePatch: {
          state: "running",
          taskID,
          ...(scopeID ? { writeScopeID: scopeID } : {}),
          startedAt: isoNow(),
          lastActivityAt: isoNow(),
        },
      },
    ).run
  }

  private failNode(run: DagRunRecord, nodeID: string, code: string, message: string, extra: Partial<DagNodeRecord> = {}): DagRunRecord {
    return this.dag.transact(
      run.id,
      { type: "dag.node.transitioned", nodeID, from: "scheduled", to: "failed" },
      {
        nodeID,
        nodePatch: { state: "failed", error: nodeError(code, message, nodeID), completedAt: isoNow(), lastActivityAt: isoNow(), ...extra },
      },
    ).run
  }

  async pause(runID: string, reason: "user_stop" | "session_shutdown" | "pressure" = "user_stop"): Promise<DagRunRecord> {
    const run = this.dag.recover(runID)
    if (!run) fail("E_DAG_NOT_FOUND", `DAG run not found: ${runID}`)
    if (TERMINAL_RUN.has(run.status)) fail("E_DAG_STATE", `cannot pause a ${run.status} run`)
    const pauseSeq = (run.pause?.pauseSeq ?? 0) + 1
    const nodes = run.nodes.map((node) =>
      node.state === "running" || node.state === "scheduled" ? { ...node, state: "paused" as DagNodeState } : node,
    )
    const result = this.dag.transact(
      run.id,
      { type: "dag.run.paused", fromStatus: run.status, toStatus: "paused", pauseSeq, reason },
      {
        runPatch: {
          status: "paused",
          nodes,
          pause: { reason, pauseSeq, at: isoNow() },
          lease: { holderPID: process.pid, bootEpoch: this.deps.bootEpoch, heartbeatAt: isoNow() },
        },
      },
    ).run
    this.deps.log.debug("dag.pause", { runID, reason, pauseSeq })
    return result
  }

  async resume(runID: string, pauseSeq: number): Promise<DagRunRecord> {
    const run = this.dag.recover(runID)
    if (!run) fail("E_DAG_NOT_FOUND", `DAG run not found: ${runID}`)
    if (run.status !== "paused") fail("E_DAG_STATE", `cannot resume a ${run.status} run`)
    if (run.pause && pauseSeq !== run.pause.pauseSeq) fail("E_DAG_PAUSE_STALE", `pauseSeq ${pauseSeq} does not match ${run.pause.pauseSeq}`)
    const nodes = run.nodes.map((node) =>
      node.state === "paused" ? { ...node, state: (node.taskID ? "running" : "pending") as DagNodeState } : node,
    )
    const result = this.dag.transact(
      run.id,
      { type: "dag.run.resumed", fromStatus: "paused", toStatus: "running", pauseSeq },
      {
        runPatch: {
          status: "running",
          nodes,
          pause: undefined,
          generation: run.generation + 1,
          lease: { holderPID: process.pid, bootEpoch: this.deps.bootEpoch, heartbeatAt: isoNow() },
        },
      },
    ).run
    this.deps.log.debug("dag.resume", { runID, pauseSeq })
    return this.advance(run.id)
  }

  async cancel(runID: string, reason = "user cancel"): Promise<DagRunRecord> {
    const run = this.dag.recover(runID)
    if (!run) fail("E_DAG_NOT_FOUND", `DAG run not found: ${runID}`)
    if (TERMINAL_RUN.has(run.status)) fail("E_DAG_STATE", `cannot cancel a ${run.status} run`)
    for (const node of run.nodes) {
      if (TERMINAL_NODE.has(node.state)) continue
      if (node.taskID) {
        try {
          await cancelTask(
            { ctx: this.deps.ctx, layout: this.deps.layout, config: this.config, store: this.deps.store, log: this.deps.log },
            node.taskID,
          )
        } catch (error) {
          this.deps.log.debug("dag.cancel.task.error", { runID, nodeID: node.id, taskID: node.taskID, error: String(error) })
        }
      }
    }
    const nodes = run.nodes.map((node) =>
      TERMINAL_NODE.has(node.state)
        ? node
        : { ...node, state: "cancelled" as DagNodeState, completedAt: isoNow(), error: nodeError("E_DAG_TASK_FAILED", reason, node.id) },
    )
    const result = this.dag.transact(
      run.id,
      { type: "dag.run.cancelled", fromStatus: run.status, toStatus: "cancelled", reason },
      { runPatch: { status: "cancelled", nodes, completedAt: isoNow() } },
    ).run
    for (const node of result.nodes) {
      if (!node.writeScopeID) continue
      try {
        revokeWriteScope({ ctx: this.deps.ctx, layout: this.deps.layout, config: this.config, log: this.deps.log }, node.writeScopeID, reason)
      } catch {
        // A scope may already be terminal.
      }
    }
    this.resolveWaiters(result)
    this.deps.log.debug("dag.cancel", { runID, reason })
    return result
  }

  async retry(runID: string, nodeIDs?: string[], prompt?: string): Promise<DagRunRecord> {
    let run = this.dag.recover(runID)
    if (!run) fail("E_DAG_NOT_FOUND", `DAG run not found: ${runID}`)
    if (run.status === "completed") fail("E_DAG_STATE", "cannot retry a completed run")
    const targets = nodeIDs && nodeIDs.length > 0
      ? nodeIDs
      : run.nodes.filter((node) => node.state === "failed" || node.state === "cancelled" || node.state === "skipped").map((node) => node.id)
    if (targets.length === 0) fail("E_DAG_NODE_NOT_RETRYABLE", "no failed, cancelled or skipped node to retry")
    const byID = new Map(run.nodes.map((node) => [node.id, node]))
    for (const nodeID of targets) {
      const node = byID.get(nodeID)
      if (!node) fail("E_DAG_NOT_FOUND", `DAG node not found: ${nodeID}`)
      if (node.state !== "failed" && node.state !== "cancelled" && node.state !== "skipped")
        fail("E_DAG_NODE_NOT_RETRYABLE", `node ${nodeID} is ${node.state}, not retryable`)
      if (node.state === "skipped") {
        const ancestors = ancestorsOf(run.definition, nodeID)
        if (!ancestors.some((ancestor) => {
          const state = byID.get(ancestor)?.state
          return state === "failed" || state === "cancelled"
        }))
          fail("E_DAG_NODE_NOT_RETRYABLE", `skipped node ${nodeID} has no failed or cancelled ancestor`)
      }
    }
    for (const nodeID of targets) {
      const node = byID.get(nodeID) as DagNodeRecord
      const spec: DagNodeSpec = prompt ? { ...node.spec, prompt } : node.spec
      const previousScope = node.writeScopeID ? readWriteScope(this.deps.layout, node.writeScopeID) : undefined
      const staleScope =
        node.spec.write === true &&
        node.writeScopeID !== undefined &&
        (!previousScope ||
          previousScope.status !== "active" ||
          Date.parse(previousScope.expiresAt) <= Date.now() ||
          !existsSync(previousScope.worktree))
      const patch: Partial<DagNodeRecord> = {
        state: "pending",
        spec,
        ...(prompt ? { fingerprint: nodeFingerprint(spec) } : {}),
        attempt: node.attempt + 1,
        execAttempt: node.execAttempt + 1,
        previousTaskIDs: node.taskID ? [...(node.previousTaskIDs ?? []), node.taskID] : node.previousTaskIDs,
        taskID: undefined,
        ...(staleScope ? { writeScopeID: undefined } : {}),
        error: undefined,
        outputPreview: undefined,
        outputBytes: undefined,
        scheduledAt: undefined,
        startedAt: undefined,
        completedAt: undefined,
      }
      run = this.dag.transact(
        run.id,
        { type: "dag.node.retried", nodeID, from: node.state, to: "pending", ...(prompt ? { reason: "prompt updated" } : {}) },
        { nodeID, nodePatch: patch },
      ).run
      const descendants = descendantsOf(run.definition, nodeID)
      for (const descendant of descendants) {
        const current = run.nodes.find((candidate) => candidate.id === descendant)
        if (current?.state !== "skipped") continue
        run = this.dag.transact(
          run.id,
          { type: "dag.node.retried", nodeID: descendant, from: "skipped", to: "pending", reason: `ancestor ${nodeID} retried` },
          { nodeID: descendant, nodePatch: { state: "pending", error: undefined, taskID: undefined, completedAt: undefined } },
        ).run
      }
    }
    const revived = run.status === "failed" || run.status === "cancelled"
    run = this.dag.transact(
      run.id,
      { type: "dag.run.resumed", fromStatus: run.status, toStatus: revived ? "running" : run.status, reason: "retry" },
      {
        runPatch: {
          ...(revived ? { status: "running", completedAt: undefined, error: undefined } : { status: run.status }),
          generation: run.generation + 1,
        },
      },
    ).run
    this.deps.log.debug("dag.retry", { runID, nodes: targets })
    return this.advance(run.id)
  }

  async send(runID: string, nodeID: string, message: string): Promise<DagRunRecord> {
    let run = this.dag.recover(runID)
    if (!run) fail("E_DAG_NOT_FOUND", `DAG run not found: ${runID}`)
    if (TERMINAL_RUN.has(run.status)) fail("E_DAG_STATE", `cannot send to a ${run.status} run`)
    const node = run.nodes.find((candidate) => candidate.id === nodeID)
    if (!node) fail("E_DAG_NOT_FOUND", `DAG node not found: ${nodeID}`)
    if (!node.taskID) fail("E_DAG_NODE_NOT_CONTINUABLE", `node ${nodeID} has no task`)
    const deps = { ctx: this.deps.ctx, layout: this.deps.layout, config: this.config, store: this.deps.store, log: this.deps.log }
    if (node.state === "running") {
      await sendTask(deps, node.taskID, message)
    } else if (node.state === "completed" || node.state === "failed" || node.state === "cancelled" || node.state === "skipped") {
      await resumeTask(deps, node.taskID, message)
      run = this.dag.transact(
        run.id,
        { type: "dag.node.transitioned", nodeID, from: node.state, to: "running", reason: "dag_send resume" },
        { nodeID, nodePatch: { state: "running", error: undefined, completedAt: undefined, lastActivityAt: isoNow() } },
      ).run
    } else {
      fail("E_DAG_NODE_NOT_CONTINUABLE", `node ${nodeID} is ${node.state}`)
    }
    this.deps.log.debug("dag.send", { runID, nodeID })
    return this.advance(run.id)
  }

  async amend(runID: string, definition: unknown): Promise<DagRunRecord> {
    const run = this.dag.recover(runID)
    if (!run) fail("E_DAG_NOT_FOUND", `DAG run not found: ${runID}`)
    if (TERMINAL_RUN.has(run.status)) fail("E_DAG_STATE", `cannot amend a ${run.status} run`)
    if (run.nodes.some((node) => node.state === "running" || node.state === "scheduled" || (node.state === "paused" && node.taskID)))
      fail("E_DAG_AMEND_RUNNING_NODE", "cannot amend while a node is running or a paused node still owns a child")
    const compiled: CompiledDag = compileDag(definition, this.config)
    const old = new Map(run.nodes.map((node) => [node.id, node]))
    const now = isoNow()
    const nodes: DagNodeRecord[] = compiled.nodes.map(({ spec, fingerprint }) => {
      const previous = old.get(spec.id)
      if (previous && previous.fingerprint === fingerprint) return previous
      return {
        id: spec.id,
        spec,
        fingerprint,
        state: "pending",
        attempt: previous?.attempt ?? 0,
        execAttempt: previous?.execAttempt ?? 0,
        ...(previous?.taskID ? { previousTaskIDs: [...(previous.previousTaskIDs ?? []), previous.taskID] } : previous?.previousTaskIDs ? { previousTaskIDs: previous.previousTaskIDs } : {}),
        createdAt: now,
      }
    })
    const byID = new Map(nodes.map((node) => [node.id, node]))
    const changedNodeIDs: string[] = []
    const addedNodeIDs: string[] = []
    for (const node of nodes) {
      const previous = old.get(node.id)
      if (!previous) addedNodeIDs.push(node.id)
      else if (previous.fingerprint !== node.fingerprint) changedNodeIDs.push(node.id)
    }
    const invalidated = new Set<string>()
    for (const id of [...changedNodeIDs, ...addedNodeIDs]) {
      for (const descendant of descendantsOf(compiled.definition, id)) {
        if (!byID.has(descendant)) continue
        invalidated.add(descendant)
      }
    }
    for (const id of changedNodeIDs) {
      const previous = old.get(id)
      if (!previous?.writeScopeID) continue
      try {
        closeWriteScope({ ctx: this.deps.ctx, layout: this.deps.layout, config: this.config, log: this.deps.log }, previous.writeScopeID, `amend changed ${id}`)
      } catch {
        // A scope may already be terminal.
      }
    }
    for (const id of invalidated) {
      const node = byID.get(id) as DagNodeRecord
      node.state = "pending"
      node.taskID = undefined
      node.error = undefined
      node.outputPreview = undefined
      node.outputBytes = undefined
      node.completedAt = undefined
      if (node.writeScopeID) {
        try {
          closeWriteScope({ ctx: this.deps.ctx, layout: this.deps.layout, config: this.config, log: this.deps.log }, node.writeScopeID, `amend invalidated ${id}`)
        } catch {
          // A scope may already be terminal.
        }
        node.writeScopeID = undefined
      }
    }
    for (const previous of run.nodes) {
      if (byID.has(previous.id)) continue
      if (previous.writeScopeID) {
        try {
          closeWriteScope({ ctx: this.deps.ctx, layout: this.deps.layout, config: this.config, log: this.deps.log }, previous.writeScopeID, `amend removed ${previous.id}`)
        } catch {
          // A scope may already be terminal.
        }
      }
    }
    const result = this.dag.transact(
      run.id,
      { type: "dag.run.amended", fromStatus: run.status, toStatus: run.status, data: { changedNodeIDs, addedNodeIDs, invalidatedNodeIDs: [...invalidated] } },
      {
        runPatch: {
          definition: compiled.definition,
          definitionFingerprint: compiled.fingerprint,
          nodes,
          edges: compiled.edges,
          waves: compiled.waves,
          generation: run.generation + 1,
          amendHistory: [
            ...run.amendHistory,
            {
              at: now,
              previousFingerprint: run.definitionFingerprint,
              fingerprint: compiled.fingerprint,
              changedNodeIDs,
              addedNodeIDs,
              invalidatedNodeIDs: [...invalidated],
            },
          ],
        },
      },
    ).run
    this.deps.log.debug("dag.amend", { runID, changed: changedNodeIDs.length, added: addedNodeIDs.length, invalidated: invalidated.size })
    if (result.status === "running") return this.advance(result.id)
    return result
  }

  nodeOutput(runID: string, nodeID: string, limit = 2000): { text: string; bytes: number; sha256: string; truncated: boolean } {
    const run = this.dag.recover(runID)
    if (!run) fail("E_DAG_NOT_FOUND", `DAG run not found: ${runID}`)
    const node = run.nodes.find((candidate) => candidate.id === nodeID)
    if (!node) fail("E_DAG_NOT_FOUND", `DAG node not found: ${nodeID}`)
    const result = this.dag.readResult(runID, nodeID)
    const text = result?.text ?? node.outputPreview ?? ""
    const capped = clampText(text, Math.max(1, Math.min(limit, this.config.dag.maxResultBytes)))
    return {
      text: capped.text,
      bytes: Buffer.byteLength(text),
      sha256: result?.sha256 ?? sha256(text),
      truncated: capped.truncated,
    }
  }

  status(runID: string): DagRunRecord {
    const run = this.dag.recover(runID)
    if (!run) fail("E_DAG_NOT_FOUND", `DAG run not found: ${runID}`)
    return run
  }

  list(status?: string): DagRunRecord[] {
    return this.dag
      .listRunIDs()
      .map((runID) => this.dag.recover(runID))
      .filter((run): run is DagRunRecord => Boolean(run) && (status ? run.status === status : true))
  }

  private waitFor(runID: string, timeoutMs: number): Promise<DagRunRecord> {
    const run = this.dag.recover(runID)
    if (run && TERMINAL_RUN.has(run.status)) return Promise.resolve(run)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(runID)
        reject(new Error(`E_DAG_STATE: timed out waiting for ${runID}`))
      }, timeoutMs)
      this.waiters.set(runID, { resolve, reject, timer })
    })
  }

  private resolveWaiters(run: DagRunRecord): void {
    const waiter = this.waiters.get(run.id)
    if (!waiter) return
    clearTimeout(waiter.timer)
    this.waiters.delete(run.id)
    waiter.resolve(run)
  }

  async advanceTask(taskID: string): Promise<DagRunRecord | undefined> {
    for (const runID of this.dag.listRunIDs()) {
      const run = this.dag.recover(runID)
      if (!run) continue
      if (run.nodes.some((node) => node.taskID === taskID)) return this.advance(runID)
    }
    return undefined
  }

  async pauseAll(reason: "session_shutdown" | "pressure"): Promise<DagRunRecord[]> {
    const paused: DagRunRecord[] = []
    for (const runID of this.dag.listRunIDs()) {
      const run = this.dag.recover(runID)
      if (!run || TERMINAL_RUN.has(run.status) || run.status === "paused") continue
      paused.push(await this.pause(run.id, reason))
    }
    return paused
  }

  async recover(): Promise<DagRunRecord[]> {
    const recovered: DagRunRecord[] = []
    for (const runID of this.dag.listRunIDs()) {
      const run = this.dag.recover(runID)
      if (!run || TERMINAL_RUN.has(run.status)) continue
      if (run.status === "paused" && run.pause?.reason === "user_stop") continue
      const lock = this.dag.tryAcquireAdvance(run.id)
      if (!lock) {
        this.deps.log.debug("dag.recover.live", { runID: run.id })
        continue
      }
      try {
        if (run.status === "paused" && run.pause?.reason === "session_shutdown") {
          const pauseSeq = run.pause.pauseSeq
          const nodes = run.nodes.map((node) =>
            node.state === "paused" ? { ...node, state: (node.taskID ? "running" : "pending") as DagNodeState } : node,
          )
          this.dag.transact(
            run.id,
            { type: "dag.run.resumed", fromStatus: "paused", toStatus: "running", pauseSeq, reason: "session_shutdown recovery" },
            {
              runPatch: {
                status: "running",
                nodes,
                pause: undefined,
                generation: run.generation + 1,
                lease: { holderPID: process.pid, bootEpoch: this.deps.bootEpoch, heartbeatAt: isoNow() },
              },
            },
          )
        }
        recovered.push(await this.advanceOnce(run.id))
      } finally {
        lock.release()
      }
    }
    return recovered
  }
}
