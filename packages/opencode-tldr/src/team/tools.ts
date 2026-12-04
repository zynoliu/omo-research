import { Schema } from "effect"
import type { HostContextLike } from "../host-types"
import type { Logger } from "../log"
import type { Layout } from "../storage/layout"
import type { PluginConfig, TaskRecord } from "../types"
import type { TaskStore } from "../task"
import { getSession, isChildSession, metaOf } from "../host"
import { fail } from "../errors"
import { isoNow } from "../util/json"
import type { TeamDeps } from "./deps"
import { teamStore } from "./deps"
import { assertRecipientName, deliverInbox, sendMessage } from "./mailbox"
import { cancelTeam, closeTeam, createMembers, openTeamRequest, pruneTeams, syncTeam, teamSnapshot } from "./lifecycle"
import { createTask, updateTask } from "./board"
import type { TeamTaskRecord, TeamTaskStatus } from "./types"

export type TeamToolDeps = TeamDeps

type ToolResult = { output: unknown; content: string }

type Role = { sessionID: string; teamRunID?: string; memberName?: string; lead: boolean }

async function roleOf(deps: TeamDeps, sessionID: string): Promise<Role> {
  const session = await getSession(deps.ctx, sessionID)
  const meta = metaOf(session)
  const lead = !isChildSession(session)
  if (lead && !meta.teamRunID) fail("E_TEAM_NOT_OPEN", "run /team first")
  if (!lead && (!meta.teamRunID || !meta.teamMemberName))
    fail("E_TEAM_NOT_MEMBER", "this session is not a team member")
  return {
    sessionID,
    ...(meta.teamRunID ? { teamRunID: meta.teamRunID } : {}),
    ...(meta.teamMemberName ? { memberName: meta.teamMemberName } : {}),
    lead,
  }
}

function targetTeam(role: Role, input: { teamRunID?: string }): string {
  const teamID = input.teamRunID ?? role.teamRunID
  if (!teamID) fail("E_TEAM_NOT_FOUND", "teamRunID is required")
  if (role.teamRunID && teamID !== role.teamRunID) fail("E_PERMISSION_DENIED", "cannot access another team")
  return teamID
}

function taskView(task: TeamTaskRecord) {
  return task
}

export function registerTeamTools(editor: { add: (tool: Record<string, unknown>) => void }, deps: TeamToolDeps): void {
  const store = () => teamStore(deps)

  editor.add({
    name: "team_create",
    options: { codemode: false },
    description:
      "Main-only: create the members of a planning team. Write-capable members get a host worktree and a team WriteScope; members cannot spawn further subagents.",
    input: Schema.Struct({
      teamName: Schema.String,
      teamRunID: Schema.optional(Schema.String),
      members: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          kind: Schema.Literals(["category", "agent"]),
          category: Schema.optional(Schema.String),
          agent: Schema.optional(Schema.String),
          prompt: Schema.String,
          taskSummary: Schema.optional(Schema.String),
          model: Schema.optional(Schema.String),
        }),
      ),
    }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      const role = await roleOf(deps, context.sessionID)
      if (!role.lead) fail("E_PERMISSION_DENIED", "only the lead can create members")
      const result = await createMembers(deps, context.sessionID, {
        ...(input.teamRunID ? { teamRunID: input.teamRunID } : {}),
        teamName: input.teamName,
        members: input.members,
      })
      return { output: result, content: JSON.stringify(result) }
    },
  })

  editor.add({
    name: "team_list",
    options: { codemode: false },
    description: "Main-only: list team runs in this project.",
    input: Schema.Struct({}),
    output: Schema.Unknown,
    execute: async (_input: any, context: any): Promise<ToolResult> => {
      const role = await roleOf(deps, context.sessionID)
      if (!role.lead) fail("E_PERMISSION_DENIED", "only the lead can list teams")
      const teams = store()
        .listTeams()
        .map((team) => ({ id: team.id, name: team.name, status: team.status, members: team.members.length, leadSessionID: team.leadSessionID, createdAt: team.createdAt }))
      const output = { teams }
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "team_status",
    options: { codemode: false },
    description: "Lead or member: read the team, member states, task board and mailbox counts.",
    input: Schema.Struct({ teamRunID: Schema.optional(Schema.String) }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      const role = await roleOf(deps, context.sessionID)
      const teamID = targetTeam(role, input)
      const snapshot = teamSnapshot(deps, teamID)
      return { output: snapshot, content: JSON.stringify(snapshot) }
    },
  })

  editor.add({
    name: "team_delete",
    options: { codemode: false },
    description: "Main-only: close and delete a team after the closure contract is satisfied.",
    input: Schema.Struct({ teamRunID: Schema.optional(Schema.String), force: Schema.optional(Schema.Boolean), reason: Schema.optional(Schema.String) }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      const result = await closeTeam(deps, context.sessionID, {
        ...(input.teamRunID ? { teamRunID: input.teamRunID } : {}),
        ...(input.force ? { force: true } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
      })
      const output = { deleted: result.team.status === "deleted", teamRunID: result.team.id, closure: result.closure }
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "team_prune",
    options: { codemode: false },
    description:
      "Main-only: archive deleted (or failed/orphaned with includeFailed/force) team run directories into .tldr/team/archive/ and remove their run folders. Preserves teams with unread messages unless force is true.",
    input: Schema.Struct({
      teamRunID: Schema.optional(Schema.String),
      includeFailed: Schema.optional(Schema.Boolean),
      force: Schema.optional(Schema.Boolean),
      dryRun: Schema.optional(Schema.Boolean),
    }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      const output = await pruneTeams(deps, context.sessionID, {
        ...(input.teamRunID ? { teamRunID: input.teamRunID } : {}),
        ...(input.includeFailed ? { includeFailed: true } : {}),
        ...(input.force ? { force: true } : {}),
        ...(input.dryRun ? { dryRun: true } : {}),
      })
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "team_send_message",
    options: { codemode: false },
    description: "Lead or member: send a message to a member, the lead, or (lead only) broadcast. Delivery reuses the member child session.",
    input: Schema.Struct({
      teamRunID: Schema.optional(Schema.String),
      to: Schema.String,
      body: Schema.String,
      summary: Schema.optional(Schema.String),
      kind: Schema.optional(Schema.Literals(["message", "announcement"])),
      messageID: Schema.optional(Schema.String),
      correlationID: Schema.optional(Schema.String),
    }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      const role = await roleOf(deps, context.sessionID)
      const teamID = targetTeam(role, input)
      const from = role.lead ? "lead" : (role.memberName as string)
      const to = input.to === "lead" ? "lead" : assertRecipientName(input.to)
      const messages = sendMessage(deps, teamID, {
        from,
        to,
        ...(input.kind ? { kind: input.kind } : {}),
        body: input.body,
        ...(input.summary ? { summary: input.summary } : {}),
        ...(input.messageID ? { messageID: input.messageID } : {}),
        ...(input.correlationID ? { correlationID: input.correlationID } : {}),
      })
      let delivered = 0
      const targets = new Set(messages.filter((message) => message.to !== "lead").map((message) => message.to))
      for (const target of targets) {
        const result = await deliverInbox(deps, teamID, target)
        delivered += result.delivered
      }
      const output = { messageIDs: messages.map((message) => message.messageID), delivered }
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "team_task_create",
    options: { codemode: false },
    description: "Lead or member: add a task to the team board. The board is collaboration state, not evidence.",
    input: Schema.Struct({ teamRunID: Schema.optional(Schema.String), subject: Schema.String, description: Schema.String, blockedBy: Schema.optional(Schema.Array(Schema.String)) }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      const role = await roleOf(deps, context.sessionID)
      const teamID = targetTeam(role, input)
      const board = store()
      const team = syncTeam(deps, teamID)
      if (team.status === "deleting" || team.status === "deleted") fail("E_TEAM_STATE", `team is ${team.status}`)
      const task = createTask(board, teamID, {
        subject: input.subject,
        description: input.description,
        ...(input.blockedBy ? { blockedBy: input.blockedBy } : {}),
      })
      return { output: taskView(task), content: JSON.stringify(taskView(task)) }
    },
  })

  editor.add({
    name: "team_task_list",
    options: { codemode: false },
    description: "Lead or member: list the team task board, optionally filtered by status or owner.",
    input: Schema.Struct({ teamRunID: Schema.optional(Schema.String), status: Schema.optional(Schema.String), owner: Schema.optional(Schema.String) }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      const role = await roleOf(deps, context.sessionID)
      const teamID = targetTeam(role, input)
      const tasks = store()
        .listTasks(teamID)
        .filter((task) => !input.status || task.status === input.status)
        .filter((task) => !input.owner || task.owner === input.owner)
      const output = { tasks }
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "team_task_get",
    options: { codemode: false },
    description: "Lead or member: read one team task.",
    input: Schema.Struct({ teamRunID: Schema.optional(Schema.String), taskID: Schema.String }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      const role = await roleOf(deps, context.sessionID)
      const teamID = targetTeam(role, input)
      const task = store().readTask(teamID, input.taskID)
      if (!task) fail("E_TEAM_TASK_STATE", `task ${input.taskID} not found`)
      return { output: task, content: JSON.stringify(task) }
    },
  })

  editor.add({
    name: "team_task_update",
    options: { codemode: false },
    description: "Lead or member: claim, advance or close a team task. A member can only change their own task.",
    input: Schema.Struct({
      teamRunID: Schema.optional(Schema.String),
      taskID: Schema.String,
      status: Schema.Literals(["pending", "claimed", "in_progress", "completed", "failed", "cancelled"]),
      owner: Schema.optional(Schema.String),
    }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      const role = await roleOf(deps, context.sessionID)
      const teamID = targetTeam(role, input)
      const board = store()
      const task = updateTask(board, teamID, input.taskID, input.status as TeamTaskStatus, { lead: role.lead, ...(role.memberName ? { name: role.memberName } : {}) }, input.owner)
      return { output: task, content: JSON.stringify(task) }
    },
  })

  editor.add({
    name: "team_shutdown_request",
    options: { codemode: false },
    description: "Main-only: request that a member shut down.",
    input: Schema.Struct({ teamRunID: Schema.optional(Schema.String), memberName: Schema.String, reason: Schema.optional(Schema.String) }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      const role = await roleOf(deps, context.sessionID)
      if (!role.lead) fail("E_PERMISSION_DENIED", "only the lead can request a shutdown")
      const teamID = targetTeam(role, input)
      const board = store()
      const member = board.readMember(teamID, input.memberName)
      if (!member) fail("E_TEAM_NOT_MEMBER", input.memberName)
      const request = {
        id: `tshut_${Date.now().toString(36)}`,
        memberName: member.name,
        requestedBy: "lead",
        requestedAt: isoNow(),
        status: "requested" as const,
        ...(input.reason ? { reason: input.reason } : {}),
      }
      board.updateTeam(teamID, "shutdown request", (record) => {
        record.shutdownRequests.push(request)
        return record
      })
      member.shutdownRequestID = request.id
      member.status = "shutdown_requested"
      board.writeMember(member)
      board.appendEvent(teamID, "shutdown_requested", { memberName: member.name, data: { requestID: request.id } })
      return { output: request, content: JSON.stringify(request) }
    },
  })

  const respond = (approve: boolean) =>
    async (input: any, context: any): Promise<ToolResult> => {
      const role = await roleOf(deps, context.sessionID)
      const teamID = targetTeam(role, input)
      if (!role.lead && role.memberName !== input.memberName) fail("E_PERMISSION_DENIED", "members can only answer their own shutdown request")
      const board = store()
      const member = board.readMember(teamID, input.memberName)
      if (!member) fail("E_TEAM_NOT_MEMBER", input.memberName)
      const team = board.readTeam(teamID)
      if (!team) fail("E_TEAM_NOT_FOUND", teamID)
      const request = team.shutdownRequests.find((entry) => entry.id === member.shutdownRequestID && entry.status === "requested")
      if (!request) fail("E_TEAM_STATE", "no pending shutdown request for this member")
      request.status = approve ? "approved" : "rejected"
      request.respondedAt = isoNow()
      member.status = approve ? "shutdown_approved" : "waiting"
      board.writeMember(member)
      board.appendEvent(teamID, approve ? "shutdown_approved" : "shutdown_rejected", { memberName: member.name })
      return { output: request, content: JSON.stringify(request) }
    }

  editor.add({
    name: "team_shutdown_approve",
    options: { codemode: false },
    description: "Lead or the target member: approve a pending shutdown request.",
    input: Schema.Struct({ teamRunID: Schema.optional(Schema.String), memberName: Schema.String }),
    output: Schema.Unknown,
    execute: respond(true),
  })

  editor.add({
    name: "team_shutdown_reject",
    options: { codemode: false },
    description: "Lead or the target member: reject a pending shutdown request.",
    input: Schema.Struct({ teamRunID: Schema.optional(Schema.String), memberName: Schema.String, reason: Schema.optional(Schema.String) }),
    output: Schema.Unknown,
    execute: respond(false),
  })
}

export async function openTeam(deps: TeamDeps, sessionID: string, request: string) {
  return openTeamRequest(deps, sessionID, request)
}

export async function cancelTeamForSession(deps: TeamDeps, sessionID: string, teamRunID?: string) {
  return cancelTeam(deps, sessionID, teamRunID)
}
