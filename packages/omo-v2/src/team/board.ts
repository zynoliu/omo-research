import { fail } from "../errors"
import { isoNow } from "../util/json"
import type { TeamStore } from "./store"
import type { TeamTaskRecord, TeamTaskStatus } from "./types"

export type TaskActor = { lead: boolean; name?: string }

export function blockedByOpen(board: TeamStore, teamID: string, task: TeamTaskRecord): string[] {
  return task.blockedBy.filter((id) => {
    const dependency = board.readTask(teamID, id)
    return !dependency || dependency.status !== "completed"
  })
}

export function createTask(
  board: TeamStore,
  teamID: string,
  input: { subject: string; description: string; blockedBy?: string[] },
): TeamTaskRecord {
  const blockedBy = input.blockedBy ?? []
  for (const id of blockedBy) if (!board.readTask(teamID, id)) fail("E_TEAM_TASK_STATE", `unknown blockedBy ${id}`)
  const id = board.nextTaskID(teamID)
  const now = isoNow()
  const task: TeamTaskRecord = {
    schemaVersion: 1,
    id,
    teamRunID: teamID,
    subject: input.subject,
    description: input.description,
    status: blockedBy.length > 0 ? "blocked" : "pending",
    blockedBy,
    createdAt: now,
    updatedAt: now,
    version: 1,
  }
  board.writeTask(task)
  board.updateTeam(teamID, "task create", (record) => {
    record.tasklistVersion += 1
    return record
  })
  board.appendEvent(teamID, "task_created", { taskID: id, data: { subject: task.subject } })
  return task
}

export function updateTask(
  board: TeamStore,
  teamID: string,
  taskID: string,
  next: TeamTaskStatus,
  actor: TaskActor,
  owner?: string,
): TeamTaskRecord {
  return board.withClaimLock(teamID, taskID, () => {
    const task = board.readTask(teamID, taskID)
    if (!task) fail("E_TEAM_TASK_STATE", `task ${taskID} not found`)
    if (!actor.lead && task.owner && task.owner !== actor.name) fail("E_TEAM_TASK_STATE", `task is owned by ${task.owner}`)
    if (next === "claimed") {
      if (!actor.lead && task.owner && task.owner !== actor.name) fail("E_TEAM_TASK_ALREADY_CLAIMED", `task is claimed by ${task.owner}`)
      if (task.status !== "pending" && task.status !== "blocked") fail("E_TEAM_TASK_STATE", `cannot claim ${task.status}`)
      const open = blockedByOpen(board, teamID, task)
      if (open.length > 0) fail("E_TEAM_TASK_BLOCKED", `blocked by ${open.join(", ")}`)
      task.owner = actor.lead ? (owner ?? actor.name ?? "lead") : (actor.name as string)
      task.claimedAt = isoNow()
    }
    if (next === "in_progress" && (task.status !== "claimed" || (!actor.lead && task.owner !== actor.name)))
      fail("E_TEAM_TASK_STATE", "only the owner can start a claimed task")
    if (next === "completed" || next === "failed") {
      if (task.status !== "claimed" && task.status !== "in_progress") fail("E_TEAM_TASK_STATE", `cannot finish ${task.status}`)
      if (next === "completed") task.completedAt = isoNow()
      else task.failedAt = isoNow()
    }
    if (next === "pending") {
      task.owner = undefined
      task.claimedAt = undefined
    }
    if (next === "cancelled") task.owner = undefined
    task.status = next
    board.writeTask(task)
    board.updateTeam(teamID, "task update", (record) => {
      record.tasklistVersion += 1
      return record
    })
    const type = next === "completed" ? "task_completed" : next === "failed" ? "task_failed" : next === "claimed" ? "task_claimed" : "task_updated"
    board.appendEvent(teamID, type, {
      taskID: task.id,
      ...(task.owner ? { memberName: task.owner } : {}),
      data: { status: next },
    })
    return task
  })
}
