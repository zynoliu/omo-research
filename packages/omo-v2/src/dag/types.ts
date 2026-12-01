import type { ModelRef } from "../types"

export type DagNodeState =
  | "pending"
  | "blocked"
  | "scheduled"
  | "running"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped"

export type DagRunStatus = "pending" | "running" | "paused" | "completed" | "failed" | "cancelled"

export type DagNodeSpec = {
  id: string
  label?: string
  prompt: string
  category?: string
  agent?: string
  model?: string
  dependsOn: string[]
  taskSummary?: string
  description?: string
  worktree?: boolean
  write?: boolean
}

export type DagSchedulerSpec = {
  waveAdmission: "dependency-frontier"
  failurePolicy: "continue-independent"
  dependencyData: "filesystem-only"
}

export type DagDefinition = {
  schemaVersion: 1
  name: string
  key?: string
  planID?: string
  planItemID?: string
  scheduler: DagSchedulerSpec
  nodes: DagNodeSpec[]
  maxParallelNodes?: number
}

export type DagNodeError = {
  code: string
  message: string
  nodeID?: string
  at: string
}

export type DagDiagnostic =
  | { kind: "route_fallback"; nodeID: string; message: string; at: string }
  | { kind: "missing_skill"; nodeID: string; skill: string; message: string; at: string }
  | { kind: "run_flag"; message: string; at: string }
  | { kind: "journal_corrupt"; path: string; message: string; at: string }

export type DagNodeCounts = {
  total: number
  pending: number
  blocked: number
  scheduled: number
  running: number
  paused: number
  completed: number
  failed: number
  cancelled: number
  skipped: number
}

export type DagNodeRecord = {
  id: string
  spec: DagNodeSpec
  fingerprint: string
  state: DagNodeState
  taskID?: string
  writeScopeID?: string
  previousTaskIDs?: string[]
  attempt: number
  execAttempt: number
  error?: DagNodeError
  outputPreview?: string
  outputBytes?: number
  createdAt: string
  scheduledAt?: string
  startedAt?: string
  completedAt?: string
  lastActivityAt?: string
}

export type DagPause = {
  reason: "user_stop" | "session_shutdown" | "pressure"
  pauseSeq: number
  at: string
}

export type DagLease = {
  holderPID: number
  bootEpoch: string
  heartbeatAt: string
}

export type AmendRecord = {
  at: string
  previousFingerprint: string
  fingerprint: string
  changedNodeIDs: string[]
  addedNodeIDs: string[]
  invalidatedNodeIDs: string[]
}

export type DagRunRecord = {
  schemaVersion: 1
  id: string
  name: string
  runKey?: string
  keyHash?: string
  parentSessionID: string
  rootSessionID: string
  planID?: string
  planItemID?: string
  status: DagRunStatus
  generation: number
  definition: DagDefinition
  definitionFingerprint: string
  nodes: DagNodeRecord[]
  edges: Array<{ from: string; to: string }>
  waves: Array<{ index: number; nodeIDs: string[] }>
  counts: DagNodeCounts
  diagnostics: DagDiagnostic[]
  pause?: DagPause
  lease?: DagLease
  amendHistory: AmendRecord[]
  lastSeq: number
  checkpointSeq: number
  createdAt: string
  startedAt?: string
  updatedAt: string
  completedAt?: string
  error?: DagNodeError
  version: number
}

export type DagEvent = {
  schemaVersion: 1
  id: string
  runID: string
  seq: number
  at: string
  lane: "boundary" | "activity"
  type:
    | "dag.run.created"
    | "dag.run.started"
    | "dag.run.paused"
    | "dag.run.resumed"
    | "dag.run.completed"
    | "dag.run.failed"
    | "dag.run.cancelled"
    | "dag.run.amended"
    | "dag.node.scheduled"
    | "dag.node.attached"
    | "dag.node.transitioned"
    | "dag.node.retried"
    | "dag.node.cancelled"
    | "dag.node.skipped"
    | "dag.wave.started"
    | "dag.wave.completed"
    | "dag.guidance.added"
    | "dag.guidance.edited"
    | "dag.guidance.removed"
  nodeID?: string
  from?: DagNodeState
  to?: DagNodeState
  fromStatus?: DagRunStatus
  toStatus?: DagRunStatus
  reason?: string
  pauseSeq?: number
  data?: Record<string, unknown>
}

export type DagKeyRecord = {
  schemaVersion: 1
  parentSessionID: string
  runKey: string
  runID: string
  definitionFingerprint?: string
  createdAt: string
}

export type DagResult = {
  schemaVersion: 1
  runID: string
  nodeID: string
  text: string
  bytes: number
  sha256: string
  at: string
}

export type CompiledDag = {
  definition: DagDefinition
  fingerprint: string
  nodes: Array<{ spec: DagNodeSpec; fingerprint: string; order: number }>
  edges: Array<{ from: string; to: string }>
  waves: Array<{ index: number; nodeIDs: string[] }>
  order: string[]
}

export type DagNodeRoute = {
  category?: string
  agent?: string
  model?: string
}

export type DagRouteResolution = DagNodeRoute & { model?: string }

export type DagModelRef = ModelRef
