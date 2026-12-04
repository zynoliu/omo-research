import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig } from "../../src/config/defaults"
import { loadConfig } from "../../src/config/load"
import { createLayout } from "../../src/storage/layout"
import { isControlPath } from "../../src/permissions"
import { TeamStore, deriveMemberStatus } from "../../src/team/store"
import { sendMessage } from "../../src/team/mailbox"
import { createTask, updateTask } from "../../src/team/board"
import { isoNow } from "../../src/util/json"
import type { TeamDeps } from "../../src/team/deps"
import type { TeamRecord } from "../../src/team/types"
import { createLogger } from "../../src/log"
import { TaskStore } from "../../src/task"

function setup() {
  const project = mkdtempSync(join(tmpdir(), "omo-team-"))
  const config = { ...defaultConfig(project), team: { ...defaultConfig(project).team, enabled: true } }
  const layout = createLayout(project, config)
  const deps: TeamDeps = {
    ctx: {} as any,
    layout,
    config,
    store: {} as any,
    log: createLogger(),
    bootEpoch: "boot_test",
  }
  return { project, config, layout, deps }
}

function teamRecord(layout: ReturnType<typeof createLayout>, members: string[] = ["alice"]): TeamRecord {
  const now = isoNow()
  return {
    schemaVersion: 1,
    id: "team_test123",
    name: "team-test",
    leadSessionID: "ses_lead",
    projectRoot: layout.project,
    status: "active",
    requestDigest: "d",
    requestPreview: "p",
    bounds: { maxMembers: 4, maxParallelMembers: 2, maxMessages: 10, maxMessageBytes: 1024, maxUnreadBytes: 4096, maxWallClockMinutes: 120 },
    members,
    tasklistVersion: 0,
    shutdownRequests: [],
    createdAt: now,
    updatedAt: now,
    lastEventSeq: 0,
    version: 1,
  }
}

describe("team store and state derivation", () => {
  test("stores a team under .tldr/team and keeps a monotonic event sequence", () => {
    const { layout } = setup()
    const store = new TeamStore(layout)
    const team = store.createTeam(teamRecord(layout))
    expect(store.readTeam(team.id)?.status).toBe("active")
    const first = store.appendEvent(team.id, "team_created", {})
    const second = store.appendEvent(team.id, "member_spawned", { memberName: "alice" })
    expect(first.seq).toBe(1)
    expect(second.seq).toBe(2)
    expect(store.events(team.id)).toHaveLength(2)
    expect(isControlPath(layout, join(layout.team, team.id, "team.json"))).toBe(true)
  })

  test("derives a member status only from the TaskRecord", () => {
    expect(deriveMemberStatus(undefined)).toBe("pending")
    expect(deriveMemberStatus({ status: "spawning" } as any)).toBe("starting")
    expect(deriveMemberStatus({ status: "running" } as any)).toBe("running")
    expect(deriveMemberStatus({ status: "waiting" } as any)).toBe("waiting")
    expect(deriveMemberStatus({ status: "succeeded" } as any)).toBe("completed")
    expect(deriveMemberStatus({ status: "failed" } as any)).toBe("errored")
    expect(deriveMemberStatus({ status: "lost" } as any)).toBe("errored")
    expect(deriveMemberStatus({ status: "cancelled" } as any)).toBe("cancelled")
  })
})

describe("team mailbox", () => {
  test("writes one inbox file, dedups by messageID and rejects secrets and non-lead broadcast", () => {
    const { layout, deps } = setup()
    const store = new TeamStore(layout)
    const team = store.createTeam(teamRecord(layout, ["alice", "bob"]))
    const sent = sendMessage(deps, team.id, { from: "lead", to: "alice", body: "hello", messageID: "11111111-1111-4111-8111-111111111111" })
    expect(sent).toHaveLength(1)
    expect(() => sendMessage(deps, team.id, { from: "lead", to: "alice", body: "again", messageID: "11111111-1111-4111-8111-111111111111" })).toThrow(/E_TEAM_DUPLICATE_MESSAGE/)
    expect(() => sendMessage(deps, team.id, { from: "lead", to: "alice", body: "sk-abcdefghijklmnopqrstuvwxyz012345" })).toThrow(/E_TEAM_SECRET/)
    expect(() => sendMessage(deps, team.id, { from: "alice", to: "*", body: "hi" })).toThrow(/E_TEAM_BROADCAST/)
    expect(() => sendMessage(deps, team.id, { from: "lead", to: "carol", body: "hi" })).toThrow(/E_TEAM_RECIPIENT/)
    const broadcast = sendMessage(deps, team.id, { from: "lead", to: "*", body: "all" })
    expect(broadcast.map((message) => message.to).sort()).toEqual(["alice", "bob"])
  })

  test("enforces the per-message byte cap", () => {
    const { layout, deps } = setup()
    const store = new TeamStore(layout)
    const team = store.createTeam(teamRecord(layout))
    expect(() => sendMessage(deps, team.id, { from: "lead", to: "alice", body: "x".repeat(2048) })).toThrow(/E_TEAM_MESSAGE_TOO_LARGE/)
  })
})

describe("team task board", () => {
  test("blocks a claim until dependencies complete, then enforces ownership", () => {
    const { layout } = setup()
    const store = new TeamStore(layout)
    const team = store.createTeam(teamRecord(layout))
    const first = createTask(store, team.id, { subject: "first", description: "one" })
    const second = createTask(store, team.id, { subject: "second", description: "two", blockedBy: [first.id] })
    expect(second.status).toBe("blocked")
    expect(() => updateTask(store, team.id, second.id, "claimed", { lead: false, name: "alice" })).toThrow(/E_TEAM_TASK_BLOCKED/)

    updateTask(store, team.id, first.id, "claimed", { lead: false, name: "alice" })
    updateTask(store, team.id, first.id, "in_progress", { lead: false, name: "alice" })
    updateTask(store, team.id, first.id, "completed", { lead: false, name: "alice" })
    expect(() => updateTask(store, team.id, first.id, "in_progress", { lead: false, name: "alice" })).toThrow(/E_TEAM_TASK_STATE/)

    const claimed = updateTask(store, team.id, second.id, "claimed", { lead: false, name: "alice" })
    expect(claimed.owner).toBe("alice")
    expect(() => updateTask(store, team.id, second.id, "completed", { lead: false, name: "bob" })).toThrow(/E_TEAM_TASK_STATE/)
    expect(updateTask(store, team.id, second.id, "completed", { lead: false, name: "alice" }).status).toBe("completed")
  })
})

describe("team config", () => {
  test("is disabled by default and a project cannot enable it", () => {
    const project = mkdtempSync(join(tmpdir(), "omo-team-config-"))
    const loaded = loadConfig({
      directory: project,
      env: { HOME: project },
      options: { limits: { verificationCommands: [{ argv: ["bun", "test"] }] } },
    })
    expect(loaded.config.team.enabled).toBe(false)
  })
})

describe("team mailbox ack on settle", () => {
  test("acks delivering messages when syncMemberByTask runs after child context records messageID", async () => {
    const { existsSync, renameSync, writeFileSync } = await import("node:fs")
    const { syncMemberByTask } = await import("../../src/team/lifecycle")
    const { mailboxOf, sendMessage } = await import("../../src/team/mailbox")
    const { layout, config } = setup()
    const store = new TeamStore(layout)
    const team = store.createTeam(teamRecord(layout))
    const taskStore = new TaskStore(layout, createLogger())
    const taskRecord = taskStore.createSpawning({
      parentSessionID: "ses_lead",
      agent: "explore",
      description: "d",
      prompt: "p",
      spawnToken: "tok",
    })
    await taskStore.transition(taskRecord.id, "spawning", "running", { sessionID: "ses_child_1" })
    await taskStore.transition(taskRecord.id, "running", "waiting", { sessionID: "ses_child_1" })
    store.writeMember({
      schemaVersion: 1,
      id: "mem_alice",
      teamRunID: team.id,
      name: "alice",
      role: "member",
      kind: "agent",
      agent: "explore",
      taskID: taskRecord.id,
      childSessionID: "ses_child_1",
      status: "waiting",
      promptDigest: "d",
      mailbox: { unread: 0, pending: 0, processed: 0, pendingMessageIDs: [] },
      createdAt: isoNow(),
      updatedAt: isoNow(),
      lastEventSeq: 0,
      version: 1,
    })
    const [msg] = sendMessage(
      { ctx: {} as any, layout, config, store: taskStore, log: createLogger(), bootEpoch: "b" },
      team.id,
      { from: "lead", to: "alice", body: "hello", messageID: "msg_ack_001" },
    )
    const inboxFile = join(store.inboxDir(team.id, "alice"), `${msg.messageID}.json`)
    const deliveringFile = join(store.inboxDir(team.id, "alice"), `.delivering-${msg.messageID}.json`)
    renameSync(inboxFile, deliveringFile)

    const ctx = {
      session: {
        get: async ({ sessionID }: { sessionID: string }) => ({
          id: sessionID,
          metadata: { tldr: { teamRunID: team.id } },
        }),
        context: async () => [{ role: "user", content: [{ type: "text", text: `id=${msg.messageID}` }] }],
      },
    } as any
    expect(taskStore.read(taskRecord.id)?.status).toBe("waiting")
    expect(store.listMembers(team.id).length).toBe(1)
    await syncMemberByTask(
      { ctx, layout, config, store: taskStore, log: createLogger(), bootEpoch: "b" },
      taskRecord.id,
    )
    expect(existsSync(deliveringFile)).toBe(false)
    expect(existsSync(join(store.processedDir(team.id, "alice"), `${msg.messageID}.json`))).toBe(true)
    const box = mailboxOf({ ctx, layout, config, store: taskStore, log: createLogger(), bootEpoch: "b" }, team.id, "alice")
    expect(box.delivering).toBe(0)
    expect(box.processed).toBe(1)
  })
})

describe("team prune and archive", () => {
  test("archives deleted runs, refuses live runs, and guards unread messages unless forced", async () => {
    const { existsSync } = await import("node:fs")
    const { pruneTeams } = await import("../../src/team/lifecycle")
    const { layout, config } = setup()
    const store = new TeamStore(layout)
    const taskStore = new TaskStore(layout, createLogger())
    const ctx = {
      session: {
        get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID, metadata: { tldr: { mode: "root" } } }),
      },
    } as any
    const deps: TeamDeps = { ctx, layout, config, store: taskStore, log: createLogger(), bootEpoch: "b" }

    const active = store.createTeam({ ...teamRecord(layout), id: "team_active01", status: "active" })
    const deletedClean = store.createTeam({ ...teamRecord(layout), id: "team_deleted01", status: "deleted" })
    const deletedUnread = store.createTeam({ ...teamRecord(layout), id: "team_deleted02", status: "active" })
    sendMessage(deps, deletedUnread.id, { from: "lead", to: "alice", body: "keep me", messageID: "msg_unread_1" })
    store.updateTeam(deletedUnread.id, "mark deleted", (record) => {
      record.status = "deleted"
      return record
    })

    await expect(pruneTeams(deps, "ses_lead", { teamRunID: active.id })).rejects.toThrow(/E_TEAM_STATE/)
    await expect(pruneTeams(deps, "ses_lead", { teamRunID: deletedUnread.id })).rejects.toThrow(/E_TEAM_NOT_CLOSABLE/)

    const dry = await pruneTeams(deps, "ses_lead", { dryRun: true })
    expect(dry.pruned.map((item) => item.teamRunID)).toEqual([deletedClean.id])
    expect(existsSync(store.root(deletedClean.id))).toBe(true)

    const batch = await pruneTeams(deps, "ses_lead")
    expect(batch.pruned.map((item) => item.teamRunID)).toEqual([deletedClean.id])
    expect(batch.skipped).toEqual([
      { teamRunID: active.id, status: "active", reason: "status_not_prunable" },
      { teamRunID: deletedUnread.id, status: "deleted", reason: "unread_messages" },
    ])
    expect(existsSync(store.root(deletedClean.id))).toBe(false)
    expect(existsSync(store.archivePath(deletedClean.id))).toBe(true)
    expect(store.listArchived().map((item) => item.teamRunID)).toEqual([deletedClean.id])

    const forced = await pruneTeams(deps, "ses_lead", { teamRunID: deletedUnread.id, force: true })
    expect(forced.pruned).toHaveLength(1)
    expect(forced.pruned[0].unreadDropped).toBe(1)
    expect(existsSync(store.root(deletedUnread.id))).toBe(false)
    expect(store.listArchived().map((item) => item.teamRunID).sort()).toEqual([deletedClean.id, deletedUnread.id].sort())
  })
})
