import type { ModelRef, TaskError } from "../types"

export type TeamStatus =
  | "planning"
  | "creating"
  | "active"
  | "shutdown_requested"
  | "deleting"
  | "deleted"
  | "failed"
  | "orphaned"

export type TeamBounds = {
  maxMembers: number
  maxParallelMembers: number
  maxMessages: number
  maxMessageBytes: number
  maxUnreadBytes: number
  maxWallClockMinutes: number
}

export type TeamShutdownRequest = {
  id: string
  memberName: string
  requestedBy: string
  requestedAt: string
  status: "requested" | "approved" | "rejected"
  respondedAt?: string
  reason?: string
}

export type TeamClosure = {
  at: string
  by: "lead"
  tasksCompleted: number
  tasksFailed: number
  tasksCancelled: number
  membersClosed: number
  force: boolean
  receiptPath: string
  reason?: string
}

export type TeamRecord = {
  schemaVersion: 1
  id: string
  name: string
  description?: string
  leadSessionID: string
  projectRoot: string
  status: TeamStatus
  requestDigest: string
  requestPreview: string
  bounds: TeamBounds
  members: string[]
  tasklistVersion: number
  shutdownRequests: TeamShutdownRequest[]
  closure?: TeamClosure
  createdAt: string
  updatedAt: string
  startedAt?: string
  completedAt?: string
  deletedAt?: string
  orphanedAt?: string
  error?: TaskError
  lastEventSeq: number
  version: number
}

export type TeamMemberStatus =
  | "pending"
  | "starting"
  | "running"
  | "idle"
  | "waiting"
  | "errored"
  | "completed"
  | "shutdown_requested"
  | "shutdown_approved"
  | "cancelled"

export type TeamMemberMailbox = {
  unread: number
  pending: number
  processed: number
  pendingMessageIDs: string[]
  lastSentAt?: string
  lastDeliveredAt?: string
  lastAckAt?: string
}

export type TeamMemberRecord = {
  schemaVersion: 1
  id: string
  teamRunID: string
  name: string
  role: "member"
  kind: "category" | "agent"
  category?: string
  agent?: string
  taskID?: string
  childSessionID?: string
  status: TeamMemberStatus
  promptDigest: string
  promptPreview?: string
  taskSummary?: string
  model?: ModelRef
  worktree?: string
  writeScopeID?: string
  mailbox: TeamMemberMailbox
  shutdownRequestID?: string
  createdAt: string
  updatedAt: string
  error?: TaskError
  lastEventSeq: number
  version: number
}

export type TeamMessageKind = "message" | "shutdown_request" | "shutdown_approved" | "shutdown_rejected" | "announcement"

export type TeamMessage = {
  schemaVersion: 1
  messageID: string
  teamRunID: string
  from: string
  to: string
  kind: TeamMessageKind
  body: string
  summary?: string
  createdAt: string
  correlationID?: string
  redacted: boolean
}

export type TeamTaskStatus = "pending" | "blocked" | "claimed" | "in_progress" | "completed" | "failed" | "cancelled"

export type TeamTaskRecord = {
  schemaVersion: 1
  id: string
  teamRunID: string
  subject: string
  description: string
  status: TeamTaskStatus
  owner?: string
  blockedBy: string[]
  createdAt: string
  updatedAt: string
  claimedAt?: string
  completedAt?: string
  failedAt?: string
  error?: TaskError
  version: number
}

export type TeamEventType =
  | "team_created"
  | "team_activated"
  | "member_spawned"
  | "member_ready"
  | "member_idle"
  | "member_failed"
  | "member_cancelled"
  | "message_sent"
  | "message_reserved"
  | "message_delivered"
  | "message_acked"
  | "message_requeued"
  | "task_created"
  | "task_claimed"
  | "task_updated"
  | "task_completed"
  | "task_failed"
  | "shutdown_requested"
  | "shutdown_approved"
  | "shutdown_rejected"
  | "team_shutdown_requested"
  | "team_deleting"
  | "team_deleted"
  | "team_failed"
  | "team_orphaned"
  | "reconciled"

export type TeamEvent = {
  schemaVersion: 1
  id: string
  teamRunID: string
  seq: number
  at: string
  type: TeamEventType
  memberName?: string
  taskID?: string
  messageID?: string
  from?: string
  to?: string
  data?: Record<string, unknown>
}

export type TeamArchiveReceipt = {
  schemaVersion: 1
  teamRunID: string
  name: string
  status: TeamStatus
  leadSessionID: string
  members: string[]
  createdAt: string
  prunedAt: string
  force: boolean
  unreadDropped: number
  closure?: TeamClosure
}
