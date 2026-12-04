export type Mode = "root" | "plan" | "execute" | "review" | "quick"

export type ModelRef = {
  providerID: string
  id: string
  variant?: string
}

export type PermissionEffect = "allow" | "deny" | "ask"
export type PermissionRule = {
  action: string
  resource: string
  effect: PermissionEffect
}

export type ToolPolicy = {
  allow?: string[]
  deny?: string[]
}

export type AgentProfile = {
  id: string
  name?: string
  description?: string
  mode: "primary" | "subagent" | "all"
  hidden?: boolean
  model?: ModelRef
  fallback?: ModelRef[]
  modelLocked?: boolean
  modelSuggested?: boolean
  system?: string
  instructions?: string | { selected: string; unselected: string }
  permissions: PermissionRule[]
  tools?: ToolPolicy
  steps?: number
  categoryCompatible?: string[]
  phase: 1 | 2 | 3
}

export type CategoryProfile = {
  id: string
  model: ModelRef | ModelRef[]
  fallback?: ModelRef[]
  modelSuggested?: boolean
  variant?: string
  promptAppend: string
  tools?: ToolPolicy
  requiresModel?: string
  temperature?: number
  topP?: number
  maxTokens?: number
  disabled?: boolean
}

export type VerificationCommand = {
  argv: string[]
  cwd?: string
  timeoutMs?: number
}

export type PluginConfig = {
  schemaVersion: 1
  profile: string
  storage: {
    root: string
    retentionDays: number
    maxTaskRecords: number
    maxArtifactBytes: number
  }
  root: {
    model: ModelRef
    fallback?: ModelRef[]
    system?: string
  }
  plan: {
    model?: ModelRef
    planDir: string
    requireApproval: boolean
  }
  categories: Record<string, CategoryProfile>
  agents: Record<string, AgentProfile>
  skills: { disabled: string[] }
  mcp: { disabled: string[]; allowlist: string[] }
  limits: {
    maxParallelTasks: number
    maxContinuations: number
    taskTTLHours: number
    subagentDepth: number
    verificationCommands: VerificationCommand[]
    requireGates: boolean
  }
  writeScope: {
    enabled: boolean
    maxTasks: number
    ttlMinutes: number
  }
  dag: {
    enabled: boolean
    maxNodesPerRun: number
    maxRunsPerSession: number
    maxParallelNodes: number
    maxPromptBytes: number
    maxResultBytes: number
    retentionDays: number
  }
  docs: {
    enabled: boolean
    category: string
  }
  team: {
    enabled: boolean
    maxMembers: number
    maxParallelMembers: number
    maxMessages: number
    maxMessageBytes: number
    maxUnreadBytes: number
    maxWallClockMinutes: number
  }
  memory: {
    enabled: boolean
    scope: "project" | "user" | "both" | "none"
    projectDir: string
    userDir: string
    maxFileBytes: number
    facts: {
      enabled: boolean
      debounceSettles: number
      category: string
      maxPayloadBytes: number
    }
    reflection: {
      enabled: boolean
      trigger: { stepCount: number; onCompaction: boolean }
      category: string
      timeoutMinutes: number
      maxConcurrentRuns: number
    }
    dream: {
      enabled: boolean
      idleMinutes: number
      minHoursBetween: number
      shutdownLaunch: boolean
      allowDelete: boolean
    }
    recall: {
      enabled: boolean
      mode: "lexical" | "judge"
      maxItems: number
      eventCaps: { toolArgs: number; resultHead: number; assistant: number; prompt: number }
    }
    retention: {
      runtimeDays: number
      abandonedJournalDays: number
      completionsDays: number
      maxBytes: number
    }
    sync: { enabled: boolean }
  }
  experimental: Record<string, unknown>
}

export type WriteScopeKind = "dag" | "memory" | "team"
export type WriteScopeStatus = "active" | "revoked" | "expired" | "closed"

export type WriteScopeRecord = {
  schemaVersion: 1
  id: string
  kind: WriteScopeKind
  runID: string
  nodeID?: string
  parentSessionID: string
  projectRoot: string
  worktree: string
  maxTasks: number
  usedTasks: number
  lastUsedAt?: string
  issuedAt: string
  expiresAt: string
  status: WriteScopeStatus
  reason: string
  requestDigest: string
  receiptPath: string
  createdAt: string
  updatedAt: string
  version: number
}

export type TaskStatus =
  | "queued"
  | "spawning"
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "lost"

export type TaskResult = {
  summary: string
  lastMessageExcerpt?: string
  artifactIDs: string[]
  verdict?: "PASS" | "FAIL" | "BLOCKED"
  capturedAt: string
  truncated: boolean
}

export type TaskError = {
  code: string
  message: string
  retryable?: boolean
  details?: Record<string, unknown>
}

export type TaskUsage = {
  inputTokens?: number
  outputTokens?: number
  cost?: number
  currency?: string
}

export type TaskRecord = {
  schemaVersion: 1
  id: string
  parentSessionID: string
  childSessionID?: string
  agent: string
  category?: string
  description: string
  promptDigest: string
  promptPreview?: string
  status: TaskStatus
  model?: ModelRef
  clientRequestID?: string
  spawnToken: string
  adapter: "session" | "builtin-subagent" | "host-job"
  attempt: number
  notificationID?: string
  worktree?: string
  writeScopeID?: string
  worktreeBranch?: string
  worktreeCommit?: string
  worktreeMergedAt?: string
  worktreeMergeCommit?: string
  worktreeRemovedAt?: string
  orphan?: boolean
  result?: TaskResult
  outputRef?: string
  evidenceID?: string
  evidence?: Evidence
  usage?: TaskUsage
  error?: TaskError
  version: number
  lastEventSeq: number
  lastEventID?: string
  createdAt: string
  updatedAt: string
  startedAt?: string
  completedAt?: string
}

export type TaskEvent = {
  schemaVersion: 1
  id: string
  taskID: string
  seq: number
  at: string
  type:
    | "created"
    | "queued"
    | "spawn_intent"
    | "spawn_receipt"
    | "spawned"
    | "running"
    | "waiting"
    | "notification"
    | "output_captured"
    | "resumed"
    | "cancel_requested"
    | "cancelled"
    | "failed"
    | "succeeded"
    | "lost"
    | "reconciled"
    | "evidence_attached"
  expectedStatus?: string
  actualStatus?: string
  from?: string
  to?: string
  data?: Record<string, unknown>
}

export type PlanItem = {
  id: string
  title: string
  description: string
  agent?: string
  category?: string
  worktree?: boolean
  acceptance: string[]
  notes?: string
}

export type Decision = {
  id: string
  at: string
  text: string
  by: "user" | "main" | "reviewer"
}

export type PlanMeta = {
  schemaVersion: 1
  id: string
  slug: string
  title: string
  objective: string
  nonGoals: string[]
  constraints: string[]
  acceptance: string[]
  risks: string[]
  items: PlanItem[]
  decisions: Decision[]
  openQuestions: string[]
}

export type PlanProgressItem = {
  status: "pending" | "in_progress" | "blocked" | "done" | "failed"
  attempts: number
  evidenceIDs: string[]
  updatedAt: string
}

export type PlanProgress = {
  schemaVersion: 1
  id: string
  createdAt: string
  updatedAt: string
  planID: string
  slug?: string
  planHash: string
  status: "draft" | "approved" | "executing" | "blocked" | "completed" | "abandoned"
  items: Record<string, PlanProgressItem>
}

export type ApprovalRecord = {
  schemaVersion: 1
  planID: string
  planHash: string
  approvedBy: string
  approvedAt: string
  sessionID: string
  commandID: string
}

export type QuickRecord = {
  schemaVersion: 1
  id: string
  createdAt: string
  updatedAt: string
  sessionID: string
  requestDigest: string
  scope: string
  files: string[]
  verification: VerificationCommand[]
  evidenceIDs: string[]
}

export type Boulder = {
  schemaVersion: 1
  id: string
  createdAt: string
  updatedAt: string
  planID: string
  planPath: string
  planHash: string
  progressPath: string
  status: "active" | "paused" | "completed" | "abandoned"
  lease: {
    sessionID: string
    bootEpoch: string
    heartbeatAt: string
  }
  bootEpoch: string
  resumeRequired?: boolean
  currentItemID?: string
  worktree?: string
  worktreeMode?: boolean
  continuationCount: number
  lastContinuationAt?: string
  lastSignature?: string
  lastError?: string
  lastDiffHash?: string
  stopReason?: string
}

export type CommandEvidence = {
  commandID: string
  receiptID?: string
  argv: string[]
  cwd: string
  envHash: string
  exitCode: number
  outputPath?: string
  outputSha256?: string
  startedAt: string
  durationMs?: number
}

export type ArtifactSummary = {
  artifactID: string
  sha256: string
  bytes: number
  summaryPath: string
  expiresAt?: string
}

export type Evidence = {
  changedFiles: string[]
  commands: CommandEvidence[]
  artifacts: string[]
  artifactSummaries: ArtifactSummary[]
  risks: string[]
  verdict: "PASS" | "FAIL" | "BLOCKED"
}

export type LedgerEntry = {
  schemaVersion: 1
  id: string
  createdAt: string
  updatedAt: string
  planID?: string
  planItemID?: string
  attempt: number
  taskID?: string
  promptDigest?: string
  model?: ModelRef
  verdict: "PASS" | "FAIL" | "BLOCKED"
  summary: string
  evidence: Evidence
  statusHistory?: string[]
}

export type Artifact = {
  schemaVersion: 1
  id: string
  at: string
  kind: "diff" | "test" | "screenshot" | "log" | "report" | "other"
  path: string
  mime?: string
  bytes?: number
  sha256?: string
  retention: "summary" | "raw"
  expiresAt?: string
  artifactExpiredAt?: string
  pinned?: boolean
  taskID?: string
  planItemID?: string
}

export type OmoSessionMeta = {
  mode?: Mode
  planID?: string
  planPath?: string
  planHash?: string
  approvedPlanHash?: string
  planStartedAt?: number
  category?: string
  categoryPromptAppend?: string
  categoryToolAllow?: string[]
  categoryToolDeny?: string[]
  taskID?: string
  spawnToken?: string
  quickID?: string
  quickFiles?: string[]
  goalActive?: boolean
  writeScopeID?: string
  writeScopeWorktree?: string
  memoryCommit?: string
  memoryTurns?: number
  readOnly?: boolean
  teamRunID?: string
  teamMemberName?: string
}

export type HostSession = {
  id: string
  parentID?: string | null
  agent?: string
  model?: ModelRef
  metadata?: Record<string, unknown> | null
  permissions?: PermissionRule[] | null
  title?: string
  outcome?: "succeeded" | "failed" | "interrupted"
  time?: { created?: number; updated?: number; busy?: number; idle?: number }
}
