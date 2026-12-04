import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createLayout, taskPath } from "../../src/storage/layout"
import { defaultConfig } from "../../src/config/defaults"
import { createLogger } from "../../src/log"
import { TaskStore } from "../../src/task"
import { recoverTasks } from "../../src/recovery"
import { readBoulder, recoverBoulders, writeBoulder } from "../../src/execute"
import { isoNow } from "../../src/util/json"
import type { HostContextLike, HostSessionLike } from "../../src/host-types"

const IDENTITY = {
  GIT_AUTHOR_NAME: "omo test",
  GIT_AUTHOR_EMAIL: "omo-test@example.invalid",
  GIT_COMMITTER_NAME: "omo test",
  GIT_COMMITTER_EMAIL: "omo-test@example.invalid",
}

function setup(sessions: HostSessionLike[] = [], options: { listEmpty?: boolean } = {}) {
  const project = mkdtempSync(join(tmpdir(), "omo-recovery-"))
  const config = defaultConfig(project)
  const layout = createLayout(project, config)
  const store = new TaskStore(layout, createLogger())
  const map = new Map(
    sessions.map((session) => [
      session.id,
      { ...session, location: session.location ?? { directory: project } },
    ]),
  )
  const calls = { create: 0, prompt: 0 }
  const ctx = {
    location: { directory: project, project: { id: "p", directory: project, canonical: project } },
    options: {},
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        const session = map.get(sessionID)
        if (!session) throw new Error(`missing ${sessionID}`)
        return session
      },
      list: async (input?: { parentID?: string }) => {
        if (options.listEmpty) return []
        const all = [...map.values()]
        return input?.parentID ? all.filter((session) => session.parentID === input.parentID) : all.filter((session) => !session.parentID)
      },
      create: async () => {
        calls.create += 1
        throw new Error("recovery must not create sessions")
      },
      prompt: async () => {
        calls.prompt += 1
        throw new Error("recovery must not prompt sessions")
      },
    },
  } as unknown as HostContextLike
  return { project, layout, store, ctx, calls }
}

function sessionsFor(): HostSessionLike[] {
  return [
    { id: "ses_main", metadata: { tldr: { mode: "root" } } },
    { id: "ses_busy", parentID: "ses_main", agent: "executor", time: { busy: 1 }, metadata: { tldr: { mode: "subagent" } } },
    { id: "ses_success", parentID: "ses_main", agent: "executor", outcome: "succeeded", metadata: { tldr: { mode: "subagent" } } },
    { id: "ses_failed", parentID: "ses_main", agent: "executor", outcome: "failed", metadata: { tldr: { mode: "subagent" } } },
    { id: "ses_idle", parentID: "ses_main", agent: "executor", time: { busy: 0 }, metadata: { tldr: { mode: "subagent" } } },
    { id: "ses_token", parentID: "ses_main", agent: "executor", time: { busy: 1 }, metadata: { tldr: { mode: "subagent", spawnToken: "spawn_token" } } },
    { id: "ses_waiting_busy", parentID: "ses_main", agent: "executor", time: { busy: 1 }, metadata: { tldr: { mode: "subagent" } } },
    { id: "ses_terminal", parentID: "ses_main", agent: "executor", outcome: "succeeded", metadata: { tldr: { mode: "subagent" } } },
  ]
}

async function createSpawning(store: TaskStore, token = `spawn_${Math.random()}`) {
  return store.createSpawning({
    parentSessionID: "ses_main",
    agent: "executor",
    description: "test task",
    prompt: "do the thing",
    spawnToken: token,
  })
}

async function createRunning(store: TaskStore, childSessionID: string) {
  const record = await createSpawning(store)
  const attached = await store.attachChild(record.id, childSessionID)
  if (!attached.ok) throw new Error(`attach failed: ${attached.code}`)
  return attached.record
}

async function createWaiting(store: TaskStore, childSessionID: string) {
  const record = await createRunning(store, childSessionID)
  const transition = await store.transition(record.id, "running", "waiting", {
    result: { summary: "child finished", artifactIDs: [], capturedAt: isoNow(), truncated: false },
  })
  if (!transition.ok) throw new Error(`waiting failed: ${transition.code}`)
  return transition.record
}

function entryFor(summary: Record<string, unknown>[], taskID: string) {
  return summary.find((entry) => entry.taskID === taskID)
}

async function git(cwd: string, args: string[]) {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: { ...(process.env as Record<string, string>), ...IDENTITY },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  })
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`)
}

describe("recovery matrix", () => {
  test("resolves busy, terminal, idle, missing and spawning tasks without auto-success", async () => {
    const { layout, store, ctx, calls } = setup(sessionsFor())
    const busy = await createRunning(store, "ses_busy")
    const success = await createRunning(store, "ses_success")
    const failed = await createRunning(store, "ses_failed")
    const missing = await createRunning(store, "ses_missing")
    const idle = await createRunning(store, "ses_idle")
    const recent = await createSpawning(store)
    const old = await createSpawning(store)
    store.patch(old.id, { createdAt: new Date(Date.now() - 120_000).toISOString() })
    const token = await createSpawning(store, "spawn_token")
    const waitingMissing = await createWaiting(store, "ses_waiting_missing")
    const waitingBusy = await createWaiting(store, "ses_waiting_busy")
    const terminal = await createRunning(store, "ses_terminal")
    await store.transition(terminal.id, "running", "cancelled")

    const summary = await recoverTasks(ctx, layout, store, createLogger())

    expect(store.read(busy.id)?.status).toBe("running")
    expect(store.read(success.id)?.status).toBe("waiting")
    expect(store.read(success.id)?.result?.summary).toContain("Recovered")
    expect(store.read(failed.id)?.status).toBe("waiting")
    expect(store.read(failed.id)?.error?.code).toBe("E_RECOVERY_ORPHAN")
    expect(store.read(missing.id)?.status).toBe("lost")
    expect(store.read(idle.id)?.status).toBe("waiting")
    expect(store.read(recent.id)?.status).toBe("spawning")
    expect(store.read(old.id)?.status).toBe("lost")
    expect(store.read(token.id)?.status).toBe("running")
    expect(store.read(waitingMissing.id)?.status).toBe("waiting")
    expect(store.read(waitingBusy.id)?.status).toBe("waiting")
    expect(store.read(terminal.id)?.status).toBe("cancelled")
    expect(calls.create).toBe(0)
    expect(calls.prompt).toBe(0)
    expect(store.events(success.id).some((event) => event.type === "reconciled")).toBe(true)
    expect(entryFor(summary, missing.id)?.action).toBe("lost")
    expect(entryFor(summary, success.id)?.action).toBe("waiting")
    expect(entryFor(summary, busy.id)?.action).toBe("keep")
  })

  test("adopts a child with omo metadata but no TaskRecord as a non-success orphan", async () => {
    const sessions = [
      { id: "ses_main", metadata: { tldr: { mode: "root" } } },
      {
        id: "ses_orphan",
        parentID: "ses_main",
        agent: "code-reviewer",
        title: "orphan reviewer",
        time: { busy: 0 },
        metadata: { tldr: { mode: "subagent", taskID: "task_orphan_real", spawnToken: "spawn_orphan" } },
      },
    ] as HostSessionLike[]
    const { layout, store, ctx, calls } = setup(sessions)
    const summary = await recoverTasks(ctx, layout, store, createLogger())
    const record = store.findByChild("ses_orphan")
    expect(record).toBeTruthy()
    expect(record?.id).toBe("task_orphan_real")
    expect(record?.orphan).toBe(true)
    expect(record?.status).toBe("waiting")
    expect(record?.error?.code).toBe("E_RECOVERY_ORPHAN")
    expect(calls.create).toBe(0)
    expect(calls.prompt).toBe(0)
    expect(summary.some((entry) => entry.action === "orphan_created" && entry.taskID === "task_orphan_real")).toBe(true)
  })

  test("a stale boot epoch marks the boulder resumeRequired without running it", async () => {
    const { layout } = setup()
    const now = isoNow()
    writeBoulder(layout, {
      schemaVersion: 1,
      id: "boulder_old",
      createdAt: now,
      updatedAt: now,
      planID: "plan_old",
      planPath: join(layout.plans, "old.md"),
      planHash: "hash",
      progressPath: join(layout.plans, "old.progress.json"),
      status: "active",
      lease: { sessionID: "ses_main", bootEpoch: "boot_old", heartbeatAt: now },
      bootEpoch: "boot_old",
      resumeRequired: false,
      continuationCount: 0,
    })
    const summary = await recoverBoulders(layout, "boot_new", createLogger())
    expect(summary).toEqual([{ planID: "plan_old", action: "resume_required", reason: "boot_epoch", oldBootEpoch: "boot_old", current: "boot_new" }])
    expect(readBoulder(layout, "plan_old")?.resumeRequired).toBe(true)
    expect(readBoulder(layout, "plan_old")?.stopReason).toBe("boot_epoch")
  })

  test("does not adopt child sessions from another project", async () => {
    const other = mkdtempSync(join(tmpdir(), "omo-other-"))
    const sessions = [
      { id: "ses_other_main", location: { directory: other }, metadata: { tldr: { mode: "root" } } },
      {
        id: "ses_other_child",
        parentID: "ses_other_main",
        location: { directory: other },
        agent: "executor",
        metadata: { tldr: { mode: "subagent", taskID: "task_other", spawnToken: "spawn_other" } },
      },
    ] as HostSessionLike[]
    const { layout, store, ctx } = setup(sessions)
    const summary = await recoverTasks(ctx, layout, store, createLogger())
    expect(store.findByChild("ses_other_child")).toBeUndefined()
    expect(store.read("task_other")).toBeUndefined()
    expect(summary.some((entry) => entry.taskID === "task_other")).toBe(false)
  })

  test("uses a durable attach marker when the host session list is empty", async () => {
    const sessions: HostSessionLike[] = [
      { id: "ses_main", metadata: { tldr: { mode: "root" } } },
      { id: "ses_orphan", parentID: "ses_main", agent: "executor", metadata: { tldr: { mode: "subagent" } } },
    ]
    const { layout, store, ctx } = setup(sessions, { listEmpty: true })
    const record = await createSpawning(store)
    const attached = await store.attachChild(record.id, "ses_orphan")
    expect(attached.ok).toBe(true)
    rmSync(taskPath(layout, record.id), { force: true })
    await recoverTasks(ctx, layout, store, createLogger())
    const adopted = store.findByChild("ses_orphan")
    expect(adopted?.orphan).toBe(true)
    expect(adopted?.status).toBe("waiting")
  })

  test("a task restart captures a dirty worktree and never removes it", async () => {
    const repo = mkdtempSync(join(tmpdir(), "omo-recovery-repo-"))
    await git(repo, ["init", "-b", "main"])
    writeFileSync(join(repo, "base.txt"), "base\n")
    await git(repo, ["add", "-A"])
    await git(repo, ["commit", "-m", "base"])
    const worktree = `${repo}-wt`
    await git(repo, ["worktree", "add", worktree, "-b", "task-branch"])
    writeFileSync(join(worktree, "dirty.txt"), "dirty\n")

    const { layout, store, ctx } = setup([
      { id: "ses_main", metadata: { tldr: { mode: "root" } } },
      { id: "ses_worktree", parentID: "ses_main", agent: "executor", time: { busy: 1 }, metadata: { tldr: { mode: "subagent" } } },
    ])
    const record = await createSpawning(store)
    const attached = await store.attachChild(record.id, "ses_worktree")
    if (!attached.ok) throw new Error("attach failed")
    store.patch(record.id, { worktree })
    const summary = await recoverTasks(ctx, layout, store, createLogger())
    const entry = entryFor(summary, record.id)
    expect(entry?.worktreeDirty).toBe(true)
    expect(existsSync(worktree)).toBe(true)
    expect(existsSync(join(worktree, "dirty.txt"))).toBe(true)
    expect(typeof entry?.worktreeSnapshot).toBe("string")
    expect(existsSync(String(entry?.worktreeSnapshot))).toBe(true)
    expect(readFileSync(join(worktree, "dirty.txt"), "utf8")).toBe("dirty\n")
  })
})
