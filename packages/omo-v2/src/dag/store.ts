import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fail } from "../errors"
import type { Logger } from "../log"
import { appendJsonl, readJson, readJsonl, writeJsonAtomic, writeTextAtomic } from "../storage/atomic"
import { acquireLock, type LockHandle } from "../storage/lock"
import type { Layout } from "../storage/layout"
import type { PluginConfig } from "../types"
import { isoNow, randomId, sha256, sha256Bytes } from "../util/json"
import { countsOf } from "./definition"
import type { DagEvent, DagKeyRecord, DagNodeRecord, DagResult, DagRunRecord } from "./types"

export type DagStoreDeps = {
  layout: Layout
  config: PluginConfig
  log: Logger
}

export type DagTransactPatch = {
  nodeID?: string
  nodePatch?: Partial<DagNodeRecord>
  runPatch?: Partial<DagRunRecord>
}

const NODE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

function assertRunID(runID: string): void {
  if (!RUN_ID.test(runID)) fail("E_DAG_NOT_FOUND", `unsafe run id: ${runID}`)
}

function assertNodeID(nodeID: string): void {
  if (!NODE_ID.test(nodeID)) fail("E_DAG_DEFINITION", `unsafe node id: ${nodeID}`)
}

export class DagStore {
  readonly layout: Layout
  readonly config: PluginConfig
  readonly log: Logger

  constructor(deps: DagStoreDeps) {
    this.layout = deps.layout
    this.config = deps.config
    this.log = deps.log
  }

  get root(): string {
    return this.layout.dag
  }

  runPath(runID: string): string {
    assertRunID(runID)
    return join(this.root, "runs", `${runID}.json`)
  }

  eventPath(runID: string): string {
    assertRunID(runID)
    return join(this.root, "events", `${runID}.jsonl`)
  }

  resultPath(runID: string, nodeID: string): string {
    assertRunID(runID)
    assertNodeID(nodeID)
    return join(this.root, "results", runID, `${nodeID}.txt`)
  }

  lockDir(): string {
    return join(this.root, "locks")
  }

  read(runID: string): DagRunRecord | undefined {
    try {
      return readJson<DagRunRecord>(this.runPath(runID))
    } catch {
      return undefined
    }
  }

  listRunIDs(): string[] {
    const dir = join(this.root, "runs")
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -".json".length))
      .sort()
  }

  events(runID: string): DagEvent[] {
    const path = this.eventPath(runID)
    if (!existsSync(path)) return []
    return readJsonl<DagEvent>(path)
      .filter((event) => event && event.schemaVersion === 1 && event.runID === runID && event.lane === "boundary")
      .sort((a, b) => a.seq - b.seq)
  }

  nextSeq(runID: string): { next: number; tail: number; events: DagEvent[] } {
    const events = this.events(runID)
    const tail = events.length > 0 ? events[events.length - 1].seq : 0
    for (let index = 1; index < events.length; index += 1) {
      if (events[index].seq <= events[index - 1].seq)
        fail("E_DAG_STATE", `WAL sequence is not strictly increasing for ${runID}`)
    }
    return { next: tail + 1, tail, events }
  }

  private applyEvent(run: DagRunRecord, event: DagEvent): DagRunRecord {
    const next = structuredClone(run)
    if (event.type === "dag.run.created" && event.data?.record)
      return structuredClone(event.data.record as DagRunRecord)
    const runPatch = event.data?.runPatch as Partial<DagRunRecord> | undefined
    if (runPatch) Object.assign(next, runPatch)
    const nodePatch = event.data?.nodePatch as Partial<DagNodeRecord> | undefined
    if (event.nodeID && nodePatch) {
      const node = next.nodes.find((candidate) => candidate.id === event.nodeID)
      if (node) Object.assign(node, nodePatch)
    }
    next.lastSeq = Math.max(next.lastSeq ?? 0, event.seq)
    next.checkpointSeq = Math.max(next.checkpointSeq ?? 0, event.seq)
    next.updatedAt = event.at
    next.version = (next.version ?? 0) + 1
    next.counts = countsOf(next.nodes)
    return next
  }

  recover(runID: string): DagRunRecord | undefined {
    let run = this.read(runID)
    const events = this.events(runID)
    if (!run) {
      const created = events.find((event) => event.type === "dag.run.created")
      const record = created?.data?.record as DagRunRecord | undefined
      if (!record) return undefined
      run = structuredClone(record)
    }
    const lastSeq = events.length > 0 ? events[events.length - 1].seq : 0
    if (run.lastSeq > lastSeq && run.checkpointSeq > lastSeq) {
      this.log.debug("dag.recover.checkpoint-newer", { runID, checkpointSeq: run.checkpointSeq, walTail: lastSeq })
      return run
    }
    let changed = false
    for (const event of events) {
      if (event.seq <= run.checkpointSeq) continue
      run = this.applyEvent(run, event)
      changed = true
    }
    if (changed) {
      run.checkpointSeq = Math.max(run.checkpointSeq, run.lastSeq)
      writeJsonAtomic(this.runPath(runID), run)
      this.log.debug("dag.recover.replay", { runID, checkpointSeq: run.checkpointSeq, events: events.length })
    }
    return run
  }

  private withLock<T>(name: string, reason: string, run: () => T): T {
    let lock: LockHandle | undefined
    try {
      lock = acquireLock(this.lockDir(), name, `pid:${process.pid}:${name}`, reason, {
        staleMs: 30_000,
        timeoutMs: 30_000,
        heartbeatMs: 10_000,
      })
    } catch (error) {
      fail("E_DAG_STATE", `cannot acquire DAG lock ${name}: ${String(error)}`)
    }
    try {
      return run()
    } finally {
      lock?.release()
    }
  }

  withRunLock<T>(runID: string, run: () => T): T {
    return this.withLock(`run-${runID}`, `dag run ${runID}`, run)
  }

  withKeyLock<T>(keyHash: string, run: () => T): T {
    return this.withLock(`key-${keyHash}`, `dag key ${keyHash}`, run)
  }

  withSessionLock<T>(sessionID: string, run: () => T): T {
    return this.withLock(`session-runs-${sha256(sessionID).slice(0, 16)}`, `dag session ${sessionID}`, run)
  }

  withTaskOwnerLock<T>(runID: string, nodeID: string, execAttempt: number, run: () => T): T {
    return this.withLock(`task-owner-${sha256(`${runID}\0${nodeID}\0${execAttempt}`).slice(0, 16)}`, `dag node ${nodeID}`, run)
  }

  acquireTaskOwner(runID: string, nodeID: string, execAttempt: number): LockHandle {
    return acquireLock(
      this.lockDir(),
      `task-owner-${sha256(`${runID}\0${nodeID}\0${execAttempt}`).slice(0, 16)}`,
      `pid:${process.pid}:dag-node-${nodeID}`,
      `dag node ${nodeID} spawn`,
      { staleMs: 30_000, timeoutMs: 30_000, heartbeatMs: 10_000 },
    )
  }

  acquireAdvance(runID: string): LockHandle {
    return acquireLock(this.lockDir(), `advance-${runID}`, `pid:${process.pid}:dag-advance-${runID}`, `dag advance ${runID}`, {
      staleMs: 60_000,
      timeoutMs: 60_000,
      heartbeatMs: 10_000,
    })
  }

  tryAcquireAdvance(runID: string): LockHandle | undefined {
    try {
      return acquireLock(this.lockDir(), `advance-${runID}`, `pid:${process.pid}:dag-advance-${runID}`, `dag advance ${runID}`, {
        staleMs: 60_000,
        timeoutMs: 0,
        heartbeatMs: 10_000,
      })
    } catch {
      return undefined
    }
  }

  createRun(run: DagRunRecord): DagRunRecord {
    mkdirSync(join(this.root, "runs"), { recursive: true })
    mkdirSync(join(this.root, "events"), { recursive: true })
    const existing = this.read(run.id)
    if (existing) return existing
    const initial: DagRunRecord = { ...run, lastSeq: 0, checkpointSeq: 0 }
    writeJsonAtomic(this.runPath(run.id), initial)
    return this.transact(run.id, { type: "dag.run.created", data: { record: initial } }, {}).run
  }

  transact(
    runID: string,
    eventInput: { type: DagEvent["type"]; nodeID?: string; from?: DagEvent["from"]; to?: DagEvent["to"]; fromStatus?: DagEvent["fromStatus"]; toStatus?: DagEvent["toStatus"]; reason?: string; pauseSeq?: number; data?: Record<string, unknown> },
    patch: DagTransactPatch,
  ): { run: DagRunRecord; event: DagEvent } {
    return this.withRunLock(runID, () => {
      const current = this.recover(runID)
      if (!current) fail("E_DAG_NOT_FOUND", `DAG run not found: ${runID}`)
      const next = structuredClone(current)
      if (patch.runPatch) Object.assign(next, patch.runPatch)
      if (patch.nodeID && patch.nodePatch) {
        const node = next.nodes.find((candidate) => candidate.id === patch.nodeID)
        if (!node) fail("E_DAG_NOT_FOUND", `DAG node not found: ${patch.nodeID}`)
        Object.assign(node, patch.nodePatch)
      }
      const { next: seq } = this.nextSeq(runID)
      const at = isoNow()
      const event: DagEvent = {
        schemaVersion: 1,
        id: randomId("dagevent"),
        runID,
        seq: Math.max(seq, next.lastSeq + 1),
        at,
        lane: "boundary",
        type: eventInput.type,
        ...(eventInput.nodeID ? { nodeID: eventInput.nodeID } : {}),
        ...(eventInput.from ? { from: eventInput.from } : {}),
        ...(eventInput.to ? { to: eventInput.to } : {}),
        ...(eventInput.fromStatus ? { fromStatus: eventInput.fromStatus } : {}),
        ...(eventInput.toStatus ? { toStatus: eventInput.toStatus } : {}),
        ...(eventInput.reason ? { reason: eventInput.reason } : {}),
        ...(eventInput.pauseSeq !== undefined ? { pauseSeq: eventInput.pauseSeq } : {}),
        data: {
          ...(eventInput.data ?? {}),
          ...(patch.nodePatch ? { nodePatch: patch.nodePatch } : {}),
          ...(patch.runPatch ? { runPatch: patch.runPatch } : {}),
        },
      }
      next.counts = countsOf(next.nodes)
      next.lastSeq = event.seq
      next.checkpointSeq = event.seq
      next.updatedAt = at
      next.version += 1
      appendJsonl(this.eventPath(runID), event)
      writeJsonAtomic(this.runPath(runID), next)
      return { run: next, event }
    })
  }

  keyHash(parentSessionID: string, key: string): string {
    return sha256(`${parentSessionID}\0${key}`).slice(0, 32)
  }

  keyPath(keyHash: string): string {
    if (!/^[0-9a-f]{32}$/.test(keyHash)) fail("E_DAG_DEFINITION", "unsafe key hash")
    return join(this.root, "keys", `${keyHash}.json`)
  }

  readKey(keyHash: string): DagKeyRecord | undefined {
    return readJson<DagKeyRecord>(this.keyPath(keyHash))
  }

  writeKey(record: DagKeyRecord): void {
    writeJsonAtomic(this.keyPath(this.keyHash(record.parentSessionID, record.runKey)), record)
  }

  writeResult(runID: string, nodeID: string, text: string): DagResult {
    const capped = text.slice(0, this.config.dag.maxResultBytes)
    const path = this.resultPath(runID, nodeID)
    writeTextAtomic(path, capped)
    const bytes = Buffer.from(capped).length
    return {
      schemaVersion: 1,
      runID,
      nodeID,
      text: capped,
      bytes,
      sha256: sha256Bytes(Buffer.from(capped)),
      at: isoNow(),
    }
  }

  readResult(runID: string, nodeID: string): DagResult | undefined {
    const path = this.resultPath(runID, nodeID)
    if (!existsSync(path)) return undefined
    const text = readFileSync(path, "utf8")
    return {
      schemaVersion: 1,
      runID,
      nodeID,
      text,
      bytes: Buffer.byteLength(text),
      sha256: sha256Bytes(Buffer.from(text)),
      at: isoNow(),
    }
  }
}
