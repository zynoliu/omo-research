import { existsSync, mkdirSync, readdirSync } from "node:fs"
import { join } from "node:path"
import type { Layout } from "../storage/layout"
import type { TaskRecord } from "../types"
import { appendJsonl, readJson, readJsonl, writeJsonAtomic } from "../storage/atomic"
import { acquireLock } from "../storage/lock"
import { fail } from "../errors"
import { isoNow } from "../util/json"
import { TEAM_SAFE_NAME, TEAM_SAFE_RUN_ID } from "./constants"
import type {
  TeamArchiveReceipt,
  TeamEvent,
  TeamEventType,
  TeamMemberRecord,
  TeamMemberStatus,
  TeamRecord,
  TeamTaskRecord,
} from "./types"

export function assertTeamName(name: string): string {
  if (!TEAM_SAFE_NAME.test(name)) fail("E_TEAM_STATE", `team name is not a safe token: ${JSON.stringify(name)}`)
  return name
}

export function assertTeamRunID(id: string): string {
  if (!TEAM_SAFE_RUN_ID.test(id)) fail("E_TEAM_NOT_FOUND", `invalid team run id: ${JSON.stringify(id)}`)
  return id
}

export function assertMemberName(name: string): string {
  if (!TEAM_SAFE_NAME.test(name)) fail("E_TEAM_STATE", `member name is not a safe token: ${JSON.stringify(name)}`)
  return name
}

export class TeamStore {
  constructor(readonly layout: Layout) {}

  root(id: string): string {
    return join(this.layout.team, assertTeamRunID(id))
  }

  teamPath(id: string): string {
    return join(this.root(id), "team.json")
  }

  membersDir(id: string): string {
    return join(this.root(id), "members")
  }

  memberPath(id: string, name: string): string {
    return join(this.membersDir(id), `${assertMemberName(name)}.json`)
  }

  inboxDir(id: string, name: string): string {
    return join(this.root(id), "inbox", assertMemberName(name))
  }

  processedDir(id: string, name: string): string {
    return join(this.inboxDir(id, name), "processed")
  }

  tasksDir(id: string): string {
    return join(this.root(id), "tasks")
  }

  taskPath(id: string, taskID: string): string {
    return join(this.tasksDir(id), `${assertTaskID(taskID)}.json`)
  }

  claimsDir(id: string): string {
    return join(this.tasksDir(id), "claims")
  }

  locksDir(id: string): string {
    return join(this.root(id), "locks")
  }

  eventsPath(id: string): string {
    return join(this.root(id), "events.jsonl")
  }

  closurePath(id: string): string {
    return join(this.root(id), "closure.json")
  }

  archiveDir(): string {
    return join(this.layout.team, "archive")
  }

  archivePath(id: string): string {
    return join(this.archiveDir(), `${assertTeamRunID(id)}.json`)
  }

  writeArchive(receipt: TeamArchiveReceipt): void {
    mkdirSync(this.archiveDir(), { recursive: true, mode: 0o700 })
    writeJsonAtomic(this.archivePath(receipt.teamRunID), receipt)
  }

  listArchived(): TeamArchiveReceipt[] {
    const dir = this.archiveDir()
    if (!existsSync(dir)) return []
    const items: TeamArchiveReceipt[] = []
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".json")) continue
      const receipt = readJson<TeamArchiveReceipt>(join(dir, file))
      if (receipt) items.push(receipt)
    }
    return items.sort((a, b) => a.prunedAt.localeCompare(b.prunedAt))
  }

  ensure(id: string): void {
    for (const path of [this.root(id), this.membersDir(id), this.tasksDir(id), this.claimsDir(id), this.locksDir(id)]) {
      mkdirSync(path, { recursive: true, mode: 0o700 })
    }
  }

  readTeam(id: string): TeamRecord | undefined {
    if (!TEAM_SAFE_RUN_ID.test(id)) return undefined
    if (!existsSync(this.teamPath(id))) return undefined
    return readJson<TeamRecord>(this.teamPath(id))
  }

  writeTeam(record: TeamRecord): void {
    record.updatedAt = isoNow()
    record.version += 1
    writeJsonAtomic(this.teamPath(record.id), record)
  }

  withRunLock<T>(id: string, reason: string, run: () => T): T {
    const handle = acquireLock(this.locksDir(id), "run", `pid:${process.pid}:team`, reason, {
      timeoutMs: 5_000,
      staleMs: 10 * 60 * 1000,
    })
    try {
      return run()
    } finally {
      handle.release()
    }
  }

  updateTeam<T>(id: string, reason: string, fn: (record: TeamRecord) => T): { record: TeamRecord; result: T } {
    return this.withRunLock(id, reason, () => {
      const record = this.readTeam(id)
      if (!record) fail("E_TEAM_NOT_FOUND", id)
      const result = fn(record)
      this.writeTeam(record)
      return { record, result }
    })
  }

  createTeam(record: TeamRecord): TeamRecord {
    this.ensure(record.id)
    writeJsonAtomic(this.teamPath(record.id), record)
    return record
  }

  listTeams(): TeamRecord[] {
    if (!existsSync(this.layout.team)) return []
    const teams: TeamRecord[] = []
    for (const entry of readdirSync(this.layout.team, { withFileTypes: true })) {
      if (!entry.isDirectory() || !TEAM_SAFE_RUN_ID.test(entry.name)) continue
      const record = this.readTeam(entry.name)
      if (record) teams.push(record)
    }
    return teams.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  appendEvent(id: string, type: TeamEventType, fields: Partial<Omit<TeamEvent, "schemaVersion" | "id" | "teamRunID" | "seq" | "at" | "type">> = {}): TeamEvent {
    return this.withRunLock(id, `event ${type}`, () => {
      const record = this.readTeam(id)
      if (!record) fail("E_TEAM_NOT_FOUND", id)
      const seq = record.lastEventSeq + 1
      const event: TeamEvent = {
        schemaVersion: 1,
        id: `tevent_${record.id}_${seq}`,
        teamRunID: record.id,
        seq,
        at: isoNow(),
        type,
        ...(fields.memberName ? { memberName: fields.memberName } : {}),
        ...(fields.taskID ? { taskID: fields.taskID } : {}),
        ...(fields.messageID ? { messageID: fields.messageID } : {}),
        ...(fields.from ? { from: fields.from } : {}),
        ...(fields.to ? { to: fields.to } : {}),
        ...(fields.data ? { data: fields.data } : {}),
      }
      appendJsonl(this.eventsPath(id), event)
      record.lastEventSeq = seq
      this.writeTeam(record)
      return event
    })
  }

  events(id: string): TeamEvent[] {
    return readJsonl<TeamEvent>(this.eventsPath(id))
  }

  readMember(id: string, name: string): TeamMemberRecord | undefined {
    const path = this.memberPath(id, name)
    if (!existsSync(path)) return undefined
    return readJson<TeamMemberRecord>(path)
  }

  writeMember(member: TeamMemberRecord): void {
    member.updatedAt = isoNow()
    member.version += 1
    writeJsonAtomic(this.memberPath(member.teamRunID, member.name), member)
  }

  listMembers(id: string): TeamMemberRecord[] {
    const dir = this.membersDir(id)
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => this.readMember(id, name.slice(0, -5)))
      .filter((member): member is TeamMemberRecord => Boolean(member))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  readTask(id: string, taskID: string): TeamTaskRecord | undefined {
    const path = this.taskPath(id, taskID)
    if (!existsSync(path)) return undefined
    return readJson<TeamTaskRecord>(path)
  }

  writeTask(task: TeamTaskRecord): void {
    task.updatedAt = isoNow()
    task.version += 1
    writeJsonAtomic(this.taskPath(task.teamRunID, task.id), task)
  }

  listTasks(id: string): TeamTaskRecord[] {
    const dir = this.tasksDir(id)
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((name) => /^\d+\.json$/.test(name))
      .map((name) => this.readTask(id, name.slice(0, -5)))
      .filter((task): task is TeamTaskRecord => Boolean(task))
      .sort((a, b) => Number(a.id) - Number(b.id))
  }

  nextTaskID(id: string): string {
    return this.withRunLock(id, "task create", () => {
      const tasks = this.listTasks(id)
      return String(tasks.reduce((max, task) => Math.max(max, Number(task.id) || 0), 0) + 1)
    })
  }

  withClaimLock<T>(id: string, taskID: string, run: () => T): T {
    const handle = acquireLock(this.claimsDir(id), assertTaskID(taskID), `pid:${process.pid}:team`, `claim ${taskID}`, {
      timeoutMs: 3_000,
      staleMs: 5 * 60 * 1000,
    })
    try {
      return run()
    } finally {
      handle.release()
    }
  }
}

function assertTaskID(id: string): string {
  if (!/^\d+$/.test(id)) fail("E_TEAM_TASK_STATE", `invalid team task id: ${JSON.stringify(id)}`)
  return id
}

export function deriveMemberStatus(task: TaskRecord | undefined): TeamMemberStatus {
  if (!task) return "pending"
  switch (task.status) {
    case "queued":
    case "spawning":
      return "starting"
    case "running":
      return "running"
    case "waiting":
      return "waiting"
    case "succeeded":
      return "completed"
    case "failed":
    case "lost":
      return "errored"
    case "cancelled":
      return "cancelled"
    default:
      return "pending"
  }
}
