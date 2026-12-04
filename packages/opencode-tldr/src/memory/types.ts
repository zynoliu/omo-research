export type MemoryScope = "project" | "user" | "both" | "none"

export type MemoryKind = "fact" | "decision" | "person" | "project" | "agreement" | "note"

export type MemoryFrontmatter = {
  description: string
  kind?: MemoryKind
  tags?: string[]
  expires?: string
  read_only?: boolean
  provenance?: string
  [key: string]: unknown
}

export type MemoryFileMeta = {
  path: string
  description: string
  kind?: string
  tags: string[]
  expires?: string
  readOnly: boolean
  bytes: number
  source: "project" | "user"
}

export type MemoryRepoSnapshot = {
  scope: "project" | "user"
  repo: string
  initialized: boolean
  head?: string
  dirty: boolean
  branch?: string
  files: MemoryFileMeta[]
  error?: string
}

export type MemorySearchHit = {
  path: string
  scope: "project" | "user"
  description: string
  excerpt: string
  score: number
  kind?: string
  readOnly: boolean
  expires?: string
}

export type MemoryWriteReceipt = {
  schemaVersion: 1
  id: string
  scope: "project" | "user"
  repo: string
  commit: string
  affectedPaths: string[]
  reason: string
  author: "agent" | "user"
  at: string
  bytes: number
  secretScan: "clean" | "redacted"
}

export type ReflectionTrigger = "step-count" | "compaction" | "manual" | "dream"
export type ReflectionOutcome = "merged" | "no_changes" | "conflict" | "dirty" | "failed" | "timed_out"

export type ReflectionRunStatus = "pending" | "running" | "merged" | "failed" | "conflict" | "timed_out"

export type ReflectionRun = {
  schemaVersion: 1
  id: string
  scope: "project" | "user"
  trigger: ReflectionTrigger
  status: ReflectionRunStatus
  sessionID: string
  taskID?: string
  worktree?: string
  branch?: string
  writeScopeID?: string
  startedAt: string
  completedAt?: string
  outcome?: ReflectionOutcome
  changedPaths: string[]
  commit?: string
  error?: { code: string; message: string }
  promptDigest: string
  promptPreview?: string
}

export type DreamRun = {
  schemaVersion: 1
  id: string
  scope: "project" | "user"
  trigger: "manual" | "idle" | "shutdown" | "pressure"
  status: "pending" | "running" | "merged" | "failed" | "conflict" | "timed_out"
  startedAt: string
  completedAt?: string
  changedPaths: string[]
  commit?: string
  summary?: string
  error?: { code: string; message: string }
}

export type FactRecord = {
  schemaVersion: 1
  id: string
  text: string
  source: {
    sessionID: string
    conversationDigest: string
    messageDigest?: string
    at: string
  }
  confidence: "high" | "medium" | "low"
  scope: "project" | "user"
  tags?: string[]
  createdAt: string
  updatedAt: string
}

export type RecallLedgerEntry = {
  schemaVersion: 1
  id: string
  sessionID: string
  at: string
  query: string[]
  surfaced: string[]
  accepted: string[]
  mode: "lexical" | "judge"
  items: number
}

export type MemoryToolCommand =
  | "create"
  | "str_replace"
  | "insert"
  | "delete"
  | "rename"
  | "update_description"
  | "apply_patch"

export type MemoryPatchOperation =
  | { op: "create"; path: string; description: string; body: string; kind?: MemoryKind; tags?: string[] }
  | { op: "delete"; path: string }
  | { op: "update_description"; path: string; description: string }
  | { op: "str_replace"; path: string; oldString: string; newString: string }
  | { op: "insert"; path: string; line: number; text: string }
  | { op: "rename"; from: string; to: string }

export type MemoryOperation =
  | { command: "create"; path: string; description: string; body: string; kind?: MemoryKind; tags?: string[] }
  | { command: "str_replace"; path: string; oldString: string; newString: string }
  | { command: "insert"; path: string; line: number; text: string }
  | { command: "delete"; path: string }
  | { command: "rename"; from: string; to: string }
  | { command: "update_description"; path: string; description: string }
  | { command: "apply_patch"; operations: MemoryPatchOperation[] }
