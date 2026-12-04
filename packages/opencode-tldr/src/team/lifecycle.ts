import { rmSync } from "node:fs"
import { randomId, sha256, isoNow } from "../util/json"
import { fail } from "../errors"
import { hasSecret } from "../memory/secrets"
import { resolveRoute } from "../router"
import { createWorktree } from "../worktree"
import { createWriteScope } from "../write-scope"
import { cancelTask, spawnTask } from "../task"
import { assertMainSession, getSession, metaOf, updateSessionMeta } from "../host"
import type { TaskRecord } from "../types"
import type { TeamDeps } from "./deps"
import { teamStore } from "./deps"
import { assertMemberName, assertTeamName, deriveMemberStatus } from "./store"
import { ackDelivered, deliverInbox, mailboxOf, recoverMailboxes } from "./mailbox"
import { memberProtocol } from "./prompt"
import type { TeamArchiveReceipt, TeamMemberRecord, TeamRecord, TeamTaskRecord } from "./types"

export type MemberSpec = {
  name: string
  kind: "category" | "agent"
  category?: string
  agent?: string
  prompt: string
  taskSummary?: string
  model?: string
}

function requireTeam(deps: TeamDeps, teamID: string): TeamRecord {
  const team = teamStore(deps).readTeam(teamID)
  if (!team) fail("E_TEAM_NOT_FOUND", teamID)
  return team
}

export async function openTeamRequest(deps: TeamDeps, sessionID: string, request: string): Promise<TeamRecord> {
  if (!deps.config.team.enabled) fail("E_TEAM_DISABLED", "team.enabled is false")
  await assertMainSession(deps.ctx, deps.log, { sessionID }, "team")
  const session = await getSession(deps.ctx, sessionID)
  const meta = metaOf(session)
  if (meta.teamRunID) {
    const existing = teamStore(deps).readTeam(meta.teamRunID)
    if (existing && !["deleted", "failed", "orphaned"].includes(existing.status))
      fail("E_TEAM_STATE", `session already owns team ${existing.id} (${existing.status})`)
  }
  const text = request.trim()
  if (hasSecret(text)) fail("E_TEAM_SECRET", "team request contains a secret")
  const store = teamStore(deps)
  const now = isoNow()
  const id = randomId("team")
  const bounds = { ...deps.config.team }
  delete (bounds as Record<string, unknown>).enabled
  const record: TeamRecord = {
    schemaVersion: 1,
    id,
    name: assertTeamName(`team-${Date.now().toString(36)}`),
    leadSessionID: sessionID,
    projectRoot: deps.layout.project,
    status: "planning",
    requestDigest: sha256(text),
    requestPreview: text.slice(0, 200),
    bounds: bounds as TeamRecord["bounds"],
    members: [],
    tasklistVersion: 0,
    shutdownRequests: [],
    createdAt: now,
    updatedAt: now,
    lastEventSeq: 0,
    version: 1,
  }
  store.createTeam(record)
  store.appendEvent(id, "team_created", { data: { requestDigest: record.requestDigest } })
  await updateSessionMeta(deps.ctx, sessionID, { teamRunID: id })
  deps.log.debug("team.create.request", { teamRunID: id, leadSessionID: sessionID })
  return requireTeam(deps, id)
}

function newMember(teamID: string, name: string, spec: MemberSpec, prompt: string): TeamMemberRecord {
  const now = isoNow()
  return {
    schemaVersion: 1,
    id: randomId("tmem"),
    teamRunID: teamID,
    name,
    role: "member",
    kind: spec.kind,
    ...(spec.category ? { category: spec.category } : {}),
    ...(spec.agent ? { agent: spec.agent } : {}),
    status: "pending",
    promptDigest: sha256(prompt),
    ...(spec.taskSummary ? { promptPreview: spec.taskSummary.slice(0, 200) } : {}),
    ...(spec.taskSummary ? { taskSummary: spec.taskSummary.slice(0, 80) } : {}),
    mailbox: { unread: 0, pending: 0, processed: 0, pendingMessageIDs: [] },
    createdAt: now,
    updatedAt: now,
    lastEventSeq: 0,
    version: 1,
  }
}

export async function createMembers(
  deps: TeamDeps,
  sessionID: string,
  input: { teamRunID?: string; teamName: string; members: MemberSpec[] },
): Promise<{ teamRunID: string; members: string[] }> {
  if (!deps.config.team.enabled) fail("E_TEAM_DISABLED", "team.enabled is false")
  await assertMainSession(deps.ctx, deps.log, { sessionID }, "team_create")
  const session = await getSession(deps.ctx, sessionID)
  const meta = metaOf(session)
  const teamID = input.teamRunID ?? meta.teamRunID
  if (!teamID) fail("E_TEAM_NOT_OPEN", "run /team before team_create")
  const store = teamStore(deps)
  const team = requireTeam(deps, teamID)
  if (team.status !== "planning") fail("E_TEAM_STATE", `team is ${team.status}; team_create needs planning`)
  if (team.leadSessionID !== sessionID) fail("E_PERMISSION_DENIED", "only the lead session can create members")
  const name = assertTeamName(input.teamName)
  const specs = input.members ?? []
  if (specs.length === 0) fail("E_TEAM_BOUNDS", "team_create needs at least one member")
  if (specs.length > team.bounds.maxMembers) fail("E_TEAM_BOUNDS", `at most ${team.bounds.maxMembers} members`)
  const seen = new Set<string>()
  for (const spec of specs) {
    assertMemberName(spec.name)
    if (seen.has(spec.name)) fail("E_TEAM_MEMBER_DUPLICATE", spec.name)
    seen.add(spec.name)
    if (!spec.prompt?.trim()) fail("E_TEAM_STATE", `member ${spec.name} needs a prompt`)
    if (spec.kind === "category" && !spec.category) fail("E_TEAM_STATE", `member ${spec.name} needs a category`)
    if (spec.kind === "agent" && !spec.agent) fail("E_TEAM_STATE", `member ${spec.name} needs an agent`)
  }
  const resolutions = specs.map((spec) => ({
    spec,
    resolution: resolveRoute({ ...(spec.agent ? { agent: spec.agent } : {}), ...(spec.category ? { category: spec.category } : {}) }, deps.config),
  }))

  store.withRunLock(teamID, "team_create", () => {
    const current = requireTeam(deps, teamID)
    current.name = name
    current.status = "creating"
    store.writeTeam(current)
  })

  const width = Math.max(1, Math.min(team.bounds.maxParallelMembers, deps.config.limits.maxParallelTasks))
  const failures: Array<{ name: string; error: string }> = []
  let cursor = 0
  const worker = async () => {
    while (cursor < resolutions.length) {
      const index = cursor
      cursor += 1
      const { spec, resolution } = resolutions[index]
      const prompt = memberProtocol({ teamRunID: teamID, name: spec.name, lead: "lead", ...(spec.taskSummary ? { taskSummary: spec.taskSummary } : {}) })
      const member = newMember(teamID, spec.name, spec, `${prompt}\n\n${spec.prompt}`)
      store.writeMember(member)
      try {
        let worktree: string | undefined
        let scopeID: string | undefined
        if (resolution.writeCapable) {
          worktree = await createWorktree({ ctx: deps.ctx, layout: deps.layout, log: deps.log }, `team-${teamID.slice(-6)}-${spec.name}`)
          const scope = await createWriteScope(
            { ctx: deps.ctx, layout: deps.layout, config: deps.config, log: deps.log },
            {
              kind: "team",
              runID: teamID,
              nodeID: spec.name,
              parentSessionID: sessionID,
              worktree,
              maxTasks: 1,
              reason: `team ${teamID} member ${spec.name}`,
            },
          )
          scopeID = scope.id
        }
        const task = await spawnTask(
          { ctx: deps.ctx, layout: deps.layout, config: deps.config, store: deps.store, log: deps.log },
          {
            ...(spec.agent ? { agent: spec.agent } : {}),
            ...(spec.category ? { category: spec.category } : {}),
            ...(spec.model ? { model: spec.model } : {}),
            description: `team ${teamID} member ${spec.name}: ${(spec.taskSummary ?? spec.prompt).slice(0, 80)}`,
            prompt: `${prompt}\n\n${spec.prompt}`,
            background: true,
          },
          { sessionID },
          {
            ...(worktree && scopeID
              ? {
                  writeScopeRequired: true,
                  writeScopeKind: "team" as const,
                  writeScopeID: scopeID,
                  runID: teamID,
                  nodeID: spec.name,
                  worktreePath: worktree,
                }
              : {}),
            teamRunID: teamID,
            teamMemberName: spec.name,
          },
        )
        const stored = store.readMember(teamID, spec.name)
        if (stored) {
          stored.taskID = task.id
          stored.childSessionID = task.childSessionID
          stored.status = deriveMemberStatus(task)
          stored.model = resolution.model
          if (task.worktree) stored.worktree = task.worktree
          if (task.writeScopeID) stored.writeScopeID = task.writeScopeID
          store.writeMember(stored)
        }
        store.appendEvent(teamID, "member_spawned", {
          memberName: spec.name,
          taskID: task.id,
          data: { agent: resolution.agent.id, category: resolution.category?.id ?? null, worktree: task.worktree ?? null, writeScopeID: task.writeScopeID ?? null },
        })
      } catch (error) {
        const message = String(error)
        failures.push({ name: spec.name, error: message })
        const stored = store.readMember(teamID, spec.name)
        if (stored) {
          stored.status = "errored"
          stored.error = { code: "E_TEAM_SPAWN", message }
          store.writeMember(stored)
        }
        store.appendEvent(teamID, "member_failed", { memberName: spec.name, data: { error: message } })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, resolutions.length) }, () => worker()))

  const updated = store.updateTeam(teamID, "team_create finish", (record) => {
    record.members = specs.map((spec) => spec.name)
    if (failures.length > 0) {
      record.status = "failed"
      record.error = { code: "E_TEAM_SPAWN", message: failures.map((entry) => `${entry.name}: ${entry.error}`).join("; ") }
    } else {
      record.status = "active"
      record.startedAt = isoNow()
    }
    return failures
  })
  store.appendEvent(teamID, "team_activated", { data: { members: updated.record.members.length, failures: failures.length } })
  if (failures.length > 0)
    fail("E_TEAM_SPAWN", `member spawn failed: ${failures.map((entry) => `${entry.name}: ${entry.error}`).join("; ")}`)
  deps.log.debug("team.create.members", { teamRunID: teamID, members: specs.length, width })
  return { teamRunID: teamID, members: specs.map((spec) => spec.name) }
}

export function syncTeam(deps: TeamDeps, teamID: string): TeamRecord {
  const store = teamStore(deps)
  const team = requireTeam(deps, teamID)
  for (const name of team.members) {
    const member = store.readMember(teamID, name)
    if (!member) continue
    const task = member.taskID ? deps.store.read(member.taskID) : undefined
    const status = deriveMemberStatus(task)
    let changed = false
    if (member.status !== status && !["shutdown_approved", "shutdown_requested"].includes(member.status)) {
      member.status = status
      changed = true
    }
    if (task) {
      if (task.childSessionID && member.childSessionID !== task.childSessionID) {
        member.childSessionID = task.childSessionID
        changed = true
      }
      if (task.error && member.error?.message !== task.error.message) {
        member.error = task.error
        changed = true
      }
    }
    if (changed) store.writeMember(member)
  }
  return requireTeam(deps, teamID)
}

export function teamSnapshot(deps: TeamDeps, teamID: string) {
  const store = teamStore(deps)
  const team = syncTeam(deps, teamID)
  return {
    team,
    members: team.members
      .map((name) => store.readMember(teamID, name))
      .filter((member): member is TeamMemberRecord => Boolean(member))
      .map((member) => ({
        name: member.name,
        status: member.status,
        taskID: member.taskID ?? null,
        childSessionID: member.childSessionID ?? null,
        worktree: member.worktree ?? null,
        writeScopeID: member.writeScopeID ?? null,
        mailbox: mailboxOf(deps, teamID, member.name),
        error: member.error ?? null,
      })),
    tasks: store.listTasks(teamID),
    mailbox: Object.fromEntries(team.members.map((name) => [name, mailboxOf(deps, teamID, name)])),
    events: store.events(teamID).slice(-50),
  }
}

function terminal(task: TeamTaskRecord): boolean {
  return ["completed", "failed", "cancelled"].includes(task.status)
}

export async function closeTeam(
  deps: TeamDeps,
  sessionID: string,
  input: { teamRunID?: string; force?: boolean; reason?: string },
): Promise<{ team: TeamRecord; closure: Record<string, unknown> }> {
  await assertMainSession(deps.ctx, deps.log, { sessionID }, "team")
  const session = await getSession(deps.ctx, sessionID)
  const teamID = input.teamRunID ?? metaOf(session).teamRunID
  if (!teamID) fail("E_TEAM_NOT_FOUND", "no team in this session")
  const store = teamStore(deps)
  const team = syncTeam(deps, teamID)
  if (team.leadSessionID !== sessionID) fail("E_PERMISSION_DENIED", "only the lead session can close the team")
  if (["deleted", "deleting"].includes(team.status)) fail("E_TEAM_STATE", `team is ${team.status}`)

  const tasks = store.listTasks(teamID)
  const openTasks = tasks.filter((task) => !terminal(task))
  const pendingShutdown = team.shutdownRequests.filter((request) => request.status === "requested")
  const activeMembers = store.listMembers(teamID).filter((member) => ["running", "starting"].includes(member.status))
  if (!input.force && (openTasks.length > 0 || pendingShutdown.length > 0 || activeMembers.length > 0))
    fail(
      "E_TEAM_NOT_CLOSABLE",
      `openTasks=${openTasks.length} pendingShutdown=${pendingShutdown.length} activeMembers=${activeMembers.map((member) => member.name).join(",")}`,
    )

  const now = isoNow()
  store.withRunLock(teamID, "team close", () => {
    const current = requireTeam(deps, teamID)
    current.status = "shutdown_requested"
    current.shutdownRequests = []
    for (const member of store.listMembers(teamID)) {
      if (!["running", "waiting", "idle", "starting", "pending"].includes(member.status)) continue
      const request = {
        id: randomId("tshut"),
        memberName: member.name,
        requestedBy: "lead",
        requestedAt: now,
        status: "requested" as const,
        ...(input.reason ? { reason: input.reason } : {}),
      }
      current.shutdownRequests.push(request)
      member.shutdownRequestID = request.id
      member.status = "shutdown_requested"
      store.writeMember(member)
    }
    store.writeTeam(current)
  })
  store.appendEvent(teamID, "team_shutdown_requested", { data: { requests: team.shutdownRequests.length } })

  for (const member of store.listMembers(teamID)) {
    if (!member.shutdownRequestID) continue
    const record = requireTeam(deps, teamID)
    const request = record.shutdownRequests.find((entry) => entry.id === member.shutdownRequestID)
    if (request) {
      request.status = "approved"
      request.respondedAt = isoNow()
      store.withRunLock(teamID, "shutdown approve", () => {
        const current = requireTeam(deps, teamID)
        const target = current.shutdownRequests.find((entry) => entry.id === request.id)
        if (target) {
          target.status = "approved"
          target.respondedAt = request.respondedAt
        }
        store.writeTeam(current)
      })
    }
    member.status = "shutdown_approved"
    store.writeMember(member)
    store.appendEvent(teamID, "shutdown_approved", { memberName: member.name })
    if (member.taskID) {
      const task = deps.store.read(member.taskID)
      if (task && ["running", "waiting", "spawning"].includes(task.status)) {
        await cancelTask({ ctx: deps.ctx, layout: deps.layout, config: deps.config, store: deps.store, log: deps.log }, task.id).catch((error) =>
          deps.log.debug("team.close.cancel.error", { taskID: task.id, error: String(error) }),
        )
      }
    }
  }

  store.withRunLock(teamID, "team delete", () => {
    const current = requireTeam(deps, teamID)
    current.status = "deleting"
    store.writeTeam(current)
  })
  store.appendEvent(teamID, "team_deleting", {})

  const finalTasks = store.listTasks(teamID)
  const closure = {
    schemaVersion: 1 as const,
    at: isoNow(),
    by: "lead" as const,
    tasksCompleted: finalTasks.filter((task) => task.status === "completed").length,
    tasksFailed: finalTasks.filter((task) => task.status === "failed").length,
    tasksCancelled: finalTasks.filter((task) => task.status === "cancelled").length,
    membersClosed: store.listMembers(teamID).filter((member) => member.status === "shutdown_approved").length,
    force: Boolean(input.force),
    receiptPath: store.closurePath(teamID),
    ...(input.reason ? { reason: input.reason } : {}),
  }
  store.updateTeam(teamID, "team deleted", (record) => {
    record.status = "deleted"
    record.deletedAt = closure.at
    record.completedAt = closure.at
    record.closure = closure
    return record
  })
  const { writeJsonAtomic } = await import("../storage/atomic")
  writeJsonAtomic(store.closurePath(teamID), closure)
  store.appendEvent(teamID, "team_deleted", { data: { force: closure.force } })
  deps.log.debug("team.close", { teamRunID: teamID, force: closure.force })
  return { team: requireTeam(deps, teamID), closure }
}

export async function cancelTeam(deps: TeamDeps, sessionID: string, teamID?: string): Promise<TeamRecord> {
  await assertMainSession(deps.ctx, deps.log, { sessionID }, "team")
  const session = await getSession(deps.ctx, sessionID)
  const id = teamID ?? metaOf(session).teamRunID
  if (!id) fail("E_TEAM_NOT_FOUND", "no team in this session")
  const store = teamStore(deps)
  const team = requireTeam(deps, id)
  if (team.leadSessionID !== sessionID) fail("E_PERMISSION_DENIED", "only the lead session can cancel the team")
  for (const member of store.listMembers(id)) {
    if (member.taskID) {
      const task = deps.store.read(member.taskID)
      if (task && ["running", "waiting", "spawning"].includes(task.status)) {
        await cancelTask({ ctx: deps.ctx, layout: deps.layout, config: deps.config, store: deps.store, log: deps.log }, task.id).catch((error) =>
          deps.log.debug("team.cancel.error", { taskID: task.id, error: String(error) }),
        )
      }
    }
    member.status = "cancelled"
    store.writeMember(member)
    store.appendEvent(id, "member_cancelled", { memberName: member.name })
  }
  store.updateTeam(id, "team cancel", (record) => {
    record.status = "failed"
    record.error = { code: "E_TEAM_STATE", message: "cancelled by lead" }
    return record
  })
  store.appendEvent(id, "team_failed", { data: { reason: "cancelled" } })
  return requireTeam(deps, id)
}

export async function syncMemberByTask(deps: TeamDeps, taskID: string): Promise<void> {
  const task = deps.store.read(taskID)
  if (!task) return
  let teamID: string | undefined
  try {
    const parent = await deps.ctx.session.get({ sessionID: task.parentSessionID })
    teamID = metaOf(parent).teamRunID
  } catch {
    return
  }
  if (!teamID) return
  const store = teamStore(deps)
  for (const member of store.listMembers(teamID)) {
    if (member.taskID !== taskID) continue
    const status = deriveMemberStatus(task)
    if (member.status !== status || member.error?.message !== task.error?.message) {
      member.status = status
      if (task.error) member.error = task.error
      store.writeMember(member)
    }
    if (status === "waiting" || status === "completed") {
      await ackDelivered(deps, teamID, member.name)
    }
  }
}

export async function recoverTeams(deps: TeamDeps): Promise<Array<{ teamRunID: string; status: string; members: number; requeued: number }>> {
  const store = teamStore(deps)
  const summary: Array<{ teamRunID: string; status: string; members: number; requeued: number }> = []
  for (const team of store.listTeams()) {
    if (!["planning", "creating", "active", "shutdown_requested"].includes(team.status)) continue
    let leadAlive = true
    try {
      await getSession(deps.ctx, team.leadSessionID)
    } catch {
      leadAlive = false
    }
    if (!leadAlive) {
      store.updateTeam(team.id, "team orphan", (record) => {
        record.status = "orphaned"
        record.orphanedAt = isoNow()
        return record
      })
      store.appendEvent(team.id, "team_orphaned", { data: { leadSessionID: team.leadSessionID } })
      summary.push({ teamRunID: team.id, status: "orphaned", members: team.members.length, requeued: 0 })
      continue
    }
    syncTeam(deps, team.id)
    const mailbox = await recoverMailboxes(deps, team.id)
    store.appendEvent(team.id, "reconciled", { data: { requeued: mailbox.requeued, acked: mailbox.acked } })
    summary.push({ teamRunID: team.id, status: requireTeam(deps, team.id).status, members: team.members.length, requeued: mailbox.requeued })
  }
  return summary
}

export async function deliverMember(deps: TeamDeps, teamID: string, memberName: string) {
  return deliverInbox(deps, teamID, memberName)
}

export function memberTask(deps: TeamDeps, member: TeamMemberRecord): TaskRecord | undefined {
  return member.taskID ? deps.store.read(member.taskID) : undefined
}

export async function pruneTeams(
  deps: TeamDeps,
  sessionID: string,
  input: { teamRunID?: string; includeFailed?: boolean; force?: boolean; dryRun?: boolean } = {},
): Promise<{ pruned: TeamArchiveReceipt[]; skipped: Array<{ teamRunID: string; status: string; reason: string }>; dryRun: boolean }> {
  await assertMainSession(deps.ctx, deps.log, { sessionID }, "team")
  const store = teamStore(deps)
  const candidates = input.teamRunID ? [requireTeam(deps, input.teamRunID)] : store.listTeams()
  const pruned: TeamArchiveReceipt[] = []
  const skipped: Array<{ teamRunID: string; status: string; reason: string }> = []
  const dryRun = Boolean(input.dryRun)
  const force = Boolean(input.force)
  const allowFailed = Boolean(input.includeFailed || force)

  for (const team of candidates) {
    const terminal = team.status === "deleted" || (allowFailed && (team.status === "failed" || team.status === "orphaned"))
    if (!terminal) {
      if (input.teamRunID) {
        if (["planning", "creating", "active", "shutdown_requested", "deleting"].includes(team.status))
          fail("E_TEAM_STATE", `cannot prune live team ${team.id} (${team.status}); close or cancel it first`)
        fail("E_TEAM_STATE", `team ${team.id} is ${team.status}; pass includeFailed or force to prune`)
      }
      skipped.push({ teamRunID: team.id, status: team.status, reason: "status_not_prunable" })
      continue
    }

    const names = ["lead", ...team.members]
    let unreadTotal = 0
    for (const name of names) {
      const box = mailboxOf(deps, team.id, name)
      unreadTotal += box.unread + box.delivering
    }
    if (unreadTotal > 0 && !force) {
      if (input.teamRunID) {
        fail("E_TEAM_NOT_CLOSABLE", `team ${team.id} has ${unreadTotal} unread/delivering messages; pass force to prune`)
      }
      skipped.push({ teamRunID: team.id, status: team.status, reason: "unread_messages" })
      continue
    }

    const receipt: TeamArchiveReceipt = {
      schemaVersion: 1,
      teamRunID: team.id,
      name: team.name,
      status: team.status,
      leadSessionID: team.leadSessionID,
      members: [...team.members],
      createdAt: team.createdAt,
      prunedAt: isoNow(),
      force,
      unreadDropped: unreadTotal,
      ...(team.closure ? { closure: team.closure } : {}),
    }
    if (!dryRun) {
      store.writeArchive(receipt)
      rmSync(store.root(team.id), { recursive: true, force: true })
      deps.log.debug("team.prune", { teamRunID: team.id, status: team.status, force, unreadDropped: unreadTotal })
    }
    pruned.push(receipt)
  }

  return { pruned, skipped, dryRun }
}
