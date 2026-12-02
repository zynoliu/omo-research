export type ErrorCode =
  | "E_CONFIG"
  | "E_CONFIG_INVALID"
  | "E_CONFIG_VERSION"
  | "E_CONFIG_PROJECT_WIDEN"
  | "E_HOST_API"
  | "E_ADAPTER_UNAVAILABLE"
  | "E_PERMISSION_DENIED"
  | "E_SHELL_POLICY"
  | "E_PLAN_MISSING"
  | "E_PLAN_NOT_APPROVED"
  | "E_PLAN_HASH_MISMATCH"
  | "E_BOULDER_OWNED"
  | "E_BOULDER_STALE"
  | "E_TASK_NOT_FOUND"
  | "E_TASK_DEPTH"
  | "E_TASK_DUPLICATE"
  | "E_TASK_STATE"
  | "E_OUTPUT_MISSING"
  | "E_MODEL_UNAVAILABLE"
  | "E_MODEL_QUOTA"
  | "E_TOOL_FAILED"
  | "E_STORAGE_LOCKED"
  | "E_STORAGE_CORRUPT"
  | "E_RECOVERY_ORPHAN"
  | "E_EVIDENCE_MISSING"
  | "E_GATE_FAILED"
  | "E_REPLAY_FAILED"
  | "E_ROUTE_NO_TARGET"
  | "E_ROUTE_WIDENED"
  | "E_WRITE_SCOPE"
  | "E_WRITE_SCOPE_EXPIRED"
  | "E_WRITE_SCOPE_PATH"
  | "E_DAG_WRITE_SCOPE_REQUIRED"
  | "E_MEMORY_DISABLED"
  | "E_MEMORY_DIRTY"
  | "E_MEMORY_LOCKED"
  | "E_MEMORY_PATH"
  | "E_MEMORY_FRONTMATTER"
  | "E_MEMORY_SECRET"
  | "E_MEMORY_TOO_LARGE"
  | "E_MEMORY_GIT"
  | "E_MEMORY_MERGE_CONFLICT"
  | "E_MEMORY_TIMEOUT"
  | "E_MEMORY_PATCH"
  | "E_MEMORY_NOT_FOUND"
  | "E_MEMORY_READ_ONLY"
  | "E_DAG_DISABLED"
  | "E_DAG_DEFINITION"
  | "E_DAG_DEFINITION_CONFLICT"
  | "E_DAG_ROUTE"
  | "E_DAG_PROMPT_SECRET"
  | "E_DAG_BOUNDS"
  | "E_DAG_RUN_LIMIT"
  | "E_DAG_NOT_FOUND"
  | "E_DAG_STATE"
  | "E_DAG_PAUSE_STALE"
  | "E_DAG_AMEND_RUNNING_NODE"
  | "E_DAG_NODE_NOT_RETRYABLE"
  | "E_DAG_NODE_NOT_CONTINUABLE"
  | "E_DAG_START_FAILED"
  | "E_DAG_TASK_FAILED"
  | "E_DAG_TASK_LOST"
  | "E_DAG_STUCK"
  | "E_CONFIG_MEMORY_SYNC_UNSUPPORTED"
  | "E_TEAM_DISABLED"
  | "E_TEAM_NOT_FOUND"
  | "E_TEAM_NOT_OPEN"
  | "E_TEAM_BOUNDS"
  | "E_TEAM_MEMBER_DUPLICATE"
  | "E_TEAM_WORKTREE_REQUIRED"
  | "E_TEAM_SPAWN"
  | "E_TEAM_STATE"
  | "E_TEAM_NOT_MEMBER"
  | "E_TEAM_RECIPIENT"
  | "E_TEAM_MESSAGE_TOO_LARGE"
  | "E_TEAM_DUPLICATE_MESSAGE"
  | "E_TEAM_BACKPRESSURE"
  | "E_TEAM_SECRET"
  | "E_TEAM_BROADCAST"
  | "E_TEAM_TASK_BLOCKED"
  | "E_TEAM_TASK_ALREADY_CLAIMED"
  | "E_TEAM_TASK_STATE"
  | "E_TEAM_NOT_CLOSABLE"
  | "E_TEAM_ACTIVE_MEMBERS"
  | "E_TEAM_BUSY"
  | "E_UNKNOWN"

export class OmoError extends Error {
  readonly code: ErrorCode
  readonly retryable: boolean
  readonly details?: Record<string, unknown>

  constructor(code: ErrorCode, message: string, options: { retryable?: boolean; details?: Record<string, unknown> } = {}) {
    super(`${code}: ${message}`)
    this.name = "OmoError"
    this.code = code
    this.retryable = options.retryable ?? false
    this.details = options.details
  }
}

export function omoError(
  code: ErrorCode,
  message: string,
  options: { retryable?: boolean; details?: Record<string, unknown> } = {},
) {
  return new OmoError(code, message, options)
}

export function fail(
  code: ErrorCode,
  message: string,
  options: { retryable?: boolean; details?: Record<string, unknown> } = {},
): never {
  throw omoError(code, message, options)
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "string") return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

export function errorCode(error: unknown): ErrorCode {
  if (error instanceof OmoError) return error.code
  const message = errorMessage(error)
  const match = message.match(/\b(E_[A-Z_]+)\b/)
  return (match?.[1] as ErrorCode | undefined) ?? "E_UNKNOWN"
}
