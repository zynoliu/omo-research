import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createLayout } from "../../src/storage/layout"
import { defaultConfig } from "../../src/config/defaults"
import { createLogger } from "../../src/log"
import {
  cancelTask,
  handleChildExecution,
  resumeTask,
  sendTask,
  spawnTask,
  taskOutput,
  TaskStore,
} from "../../src/task"
import type { HostContextLike } from "../../src/host-types"
import type { TaskRecord } from "../../src/types"
import { acquireLock } from "../../src/storage/lock"

function setup() {
  const project = mkdtempSync(join(tmpdir(), "omo-task-"))
  const config = defaultConfig(project)
  config.limits.verificationCommands = [{ argv: ["bun", "test"] }]
  const layout = createLayout(project, config)
  const store = new TaskStore(layout, createLogger())
  return { project, config, layout, store }
}

function spawning(store: TaskStore, description = "do work"): TaskRecord {
  return store.createSpawning({
    parentSessionID: "ses_parent",
    agent: "executor",
    description,
    prompt: description,
    spawnToken: "spawn_test",
  })
}

function resultOf(store: TaskStore, taskID: string): string | undefined {
  return store.read(taskID)?.result?.summary
}

type FakeSession = {
  id: string
  parentID?: string | null
  agent?: string
  metadata?: Record<string, unknown>
  title?: string
}

type FakeHost = {
  sessions?: Record<string, FakeSession>
  prompt?: (input: { sessionID: string; text: string; resume?: boolean }) => Promise<unknown> | unknown
  interrupt?: (input: { sessionID: string }) => Promise<unknown> | unknown
  context?: (sessionID: string) => Array<{ type: string; content: Array<{ type: string; text: string }> }>
}

type Call = { op: string; sessionID?: string; text?: string }

function fakeHost(options: FakeHost = {}) {
  const sessions = options.sessions ?? {}
  const calls: Call[] = []
  const ctx = {
    location: { directory: "/tmp" },
    options: {},
    session: {
      create: async (input: { parentID?: string; agent?: string }) => {
        calls.push({ op: "create", sessionID: input.parentID })
        return { id: "ses_child", parentID: input.parentID, agent: input.agent }
      },
      prompt: async (input: { sessionID: string; text: string; resume?: boolean }) => {
        calls.push({ op: "prompt", sessionID: input.sessionID, text: input.text })
        return options.prompt ? await options.prompt(input) : undefined
      },
      interrupt: async (input: { sessionID: string }) => {
        calls.push({ op: "interrupt", sessionID: input.sessionID })
        return options.interrupt ? await options.interrupt(input) : undefined
      },
      synthetic: async () => undefined,
      update: async () => undefined,
      get: async ({ sessionID }: { sessionID: string }) => {
        const found = sessions[sessionID]
        if (!found) throw new Error(`no session ${sessionID}`)
        return found
      },
      context: async ({ sessionID }: { sessionID: string }) => options.context?.(sessionID) ?? [],
    },
    permission: { assert: async () => undefined },
    event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
  }
  return { ctx: ctx as unknown as HostContextLike, calls }
}

const EVIDENCE = {
  changedFiles: ["test.txt"],
  commands: [
    {
      commandID: "cmd_test",
      argv: ["cat", "test.txt"],
      cwd: ".",
      envHash: "",
      exitCode: 0,
      startedAt: new Date().toISOString(),
    },
  ],
  artifacts: ["test.txt"],
  artifactSummaries: [
    {
      artifactID: "test.txt",
      sha256: "a".repeat(64),
      bytes: 1,
      summaryPath: "test.txt",
    },
  ],
  risks: [],
  verdict: "PASS" as const,
}

describe("task state machine", () => {
  test("spawning to running to waiting is replayable", async () => {
    const { store } = setup()
    const record = store.createSpawning({
      parentSessionID: "ses_parent",
      agent: "executor",
      description: "do work",
      prompt: "do work",
      spawnToken: "spawn_test",
    })
    expect(record.status).toBe("spawning")
    const attached = await store.attachChild(record.id, "ses_child")
    expect(attached.ok).toBe(true)
    const waiting = await store.transition(record.id, "running", "waiting", {
      result: { summary: "done", artifactIDs: [], capturedAt: new Date().toISOString(), truncated: false },
    })
    expect(waiting.ok).toBe(true)
    const replay = store.replay(record.id)
    expect(replay.ok).toBe(true)
    expect(replay.finalStatus).toBe("waiting")
  })

  test("illegal transition is rejected with E_TASK_STATE and is not applied", async () => {
    const { store } = setup()
    const record = store.createSpawning({
      parentSessionID: "ses_parent",
      agent: "executor",
      description: "do work",
      prompt: "do work",
      spawnToken: "spawn_test",
    })
    const result = await store.transition(record.id, "spawning", "succeeded")
    expect(result).toMatchObject({ ok: false, code: "E_TASK_STATE" })
    const after = store.read(record.id)
    expect(after?.status).toBe("spawning")
    expect(after?.version).toBe(record.version)
    expect(after?.lastEventSeq).toBe(record.lastEventSeq)
  })

  test("late notification cannot move waiting back to running implicitly", async () => {
    const { store } = setup()
    const record = store.createSpawning({
      parentSessionID: "ses_parent",
      agent: "executor",
      description: "do work",
      prompt: "do work",
      spawnToken: "spawn_test",
    })
    await store.attachChild(record.id, "ses_child")
    await store.transition(record.id, "running", "waiting")
    const result = await store.transition(record.id, "running", "waiting")
    expect(result).toMatchObject({ ok: false, code: "E_TASK_STATE" })
  })

  test("replay reproduces every stored record and rejected attempts keep seq monotonic", async () => {
    const { store } = setup()
    const waiting = spawning(store, "waiting")
    await store.attachChild(waiting.id, "ses_child_a")
    await store.transition(waiting.id, "running", "waiting", {
      result: { summary: "first", artifactIDs: [], capturedAt: new Date().toISOString(), truncated: false },
    })

    const cancelled = spawning(store, "cancelled")
    await store.attachChild(cancelled.id, "ses_child_b")
    await store.transition(cancelled.id, "running", "cancelled")

    const failed = spawning(store, "failed")
    await store.transition(failed.id, "spawning", "failed", {
      error: { code: "E_TASK_SPAWN", message: "spawn broke", retryable: true },
    })

    for (const record of store.list()) {
      expect(store.replay(record.id)).toMatchObject({ ok: true })
    }

    const before = store.read(waiting.id) as TaskRecord
    const illegal = await store.transition(waiting.id, "running", "waiting")
    expect(illegal).toMatchObject({ ok: false, code: "E_TASK_STATE" })
    const after = store.read(waiting.id) as TaskRecord
    expect(after.status).toBe(before.status)
    expect(after.version).toBe(before.version)
    expect(store.replay(waiting.id).ok).toBe(true)

    const seqs = store.events(waiting.id).map((event) => event.seq)
    expect(seqs).toEqual([...seqs].sort((left, right) => left - right))
    expect(new Set(seqs).size).toBe(seqs.length)
  })

  test("succeeded is refused without PASS evidence and accepted with it", async () => {
    const { store } = setup()
    const record = spawning(store)
    await store.attachChild(record.id, "ses_child")

    const refused = await store.transition(record.id, "running", "succeeded")
    expect(refused).toMatchObject({ ok: false, code: "E_TASK_STATE" })
    expect(store.read(record.id)?.status).toBe("running")
    const rejected = store.events(record.id).at(-1)
    expect(rejected?.type).toBe("reconciled")
    expect(rejected?.data?.reason).toBe("E_EVIDENCE_MISSING")

    const failing = await store.transition(record.id, "running", "succeeded", {
      evidence: { ...EVIDENCE, verdict: "FAIL" as const },
    })
    expect(failing).toMatchObject({ ok: false, code: "E_TASK_STATE" })

    const accepted = await store.transition(record.id, "running", "succeeded", { evidence: EVIDENCE })
    expect(accepted.ok).toBe(true)
    expect(store.read(record.id)?.status).toBe("succeeded")
    expect(store.replay(record.id)).toMatchObject({ ok: true, finalStatus: "succeeded" })

    expect(await store.transition(record.id, "succeeded", "running")).toMatchObject({
      ok: false,
      code: "E_TASK_STATE",
    })
  })
})

describe("task depth guard", () => {
  test("a child session with parentID cannot spawn and records nothing", async () => {
    const { store, layout, config } = setup()
    const { ctx, calls } = fakeHost({
      sessions: { ses_child: { id: "ses_child", parentID: "ses_main", agent: "executor" } },
    })
    const deps = { ctx, layout, config, store, log: createLogger() }
    await expect(
      spawnTask(deps, { agent: "explore", description: "nested", prompt: "nested" }, { sessionID: "ses_child" }),
    ).rejects.toThrow("E_TASK_DEPTH")
    expect(store.list()).toHaveLength(0)
    expect(calls).toHaveLength(0)
  })

  test("a session marked as subagent cannot spawn even without parentID", async () => {
    const { store, layout, config } = setup()
    const { ctx } = fakeHost({
      sessions: { ses_sub: { id: "ses_sub", metadata: { tldr: { mode: "subagent" } } } },
    })
    const deps = { ctx, layout, config, store, log: createLogger() }
    await expect(
      spawnTask(deps, { agent: "explore", description: "nested", prompt: "nested" }, { sessionID: "ses_sub" }),
    ).rejects.toThrow("E_TASK_DEPTH")
    expect(store.list()).toHaveLength(0)
  })
})

describe("task control lifecycle", () => {
  test("resume moves waiting to running before prompting and accepts the new result", async () => {
    const { store, layout, config } = setup()
    const record = spawning(store)
    await store.attachChild(record.id, "ses_child")
    await store.transition(record.id, "running", "waiting", {
      result: { summary: "first run", artifactIDs: [], capturedAt: new Date().toISOString(), truncated: false },
    })

    let statusAtPrompt = ""
    const { ctx } = fakeHost({
      sessions: { ses_child: { id: "ses_child", parentID: "ses_parent" } },
      prompt: () => {
        statusAtPrompt = store.read(record.id)?.status ?? ""
      },
      context: () => [{ type: "assistant", content: [{ type: "text", text: "SECOND-RUN" }] }],
    })
    const deps = { ctx, layout, config, store, log: createLogger() }

    const resumed = await resumeTask(deps, record.id, "continue please")
    expect(statusAtPrompt).toBe("running")
    expect(resumed.status).toBe("running")
    expect(resumed.attempt).toBe(2)

    const finished = await handleChildExecution(deps, "ses_child", "succeeded", "evt_second_run")
    expect(finished?.status).toBe("waiting")
    expect(finished?.result?.summary).toBe("SECOND-RUN")
    expect(store.replay(record.id).ok).toBe(true)
  })

  test("task_send moves waiting to running before prompting and keeps the follow-up result", async () => {
    const { store, layout, config } = setup()
    const record = spawning(store)
    await store.attachChild(record.id, "ses_child")
    await store.transition(record.id, "running", "waiting", {
      result: { summary: "first run", artifactIDs: [], capturedAt: new Date().toISOString(), truncated: false },
    })

    let statusAtPrompt = ""
    const { ctx } = fakeHost({
      sessions: { ses_child: { id: "ses_child", parentID: "ses_parent" } },
      prompt: () => {
        statusAtPrompt = store.read(record.id)?.status ?? ""
      },
      context: () => [{ type: "assistant", content: [{ type: "text", text: "FOLLOWUP-OK" }] }],
    })
    const deps = { ctx, layout, config, store, log: createLogger() }

    const sent = await sendTask(deps, record.id, "do the follow-up")
    expect(statusAtPrompt).toBe("running")
    expect(sent.status).toBe("running")

    const finished = await handleChildExecution(deps, "ses_child", "succeeded", "evt_followup")
    expect(finished?.result?.summary).toBe("FOLLOWUP-OK")

    const output = await taskOutput(deps, record.id)
    expect(output).toMatchObject({ status: "waiting", result: { summary: "FOLLOWUP-OK" }, replay: { ok: true } })
  })

  test("cancel marks the record terminal before interrupting, so the interrupt event cannot revive it", async () => {
    const { store, layout, config } = setup()
    const record = spawning(store)
    await store.attachChild(record.id, "ses_child")

    let deps: { ctx: HostContextLike; layout: typeof layout; config: typeof config; store: TaskStore; log: ReturnType<typeof createLogger> }
    const { ctx } = fakeHost({
      sessions: { ses_child: { id: "ses_child", parentID: "ses_parent" } },
      interrupt: async () => {
        await handleChildExecution(deps, "ses_child", "interrupted", "evt_interrupt")
      },
    })
    deps = { ctx, layout, config, store, log: createLogger() }

    const cancelled = await cancelTask(deps, record.id)
    expect(cancelled.status).toBe("cancelled")
    expect(store.read(record.id)?.result).toBeUndefined()
    expect(store.events(record.id).some((event) => event.type === "waiting")).toBe(false)
    expect(store.events(record.id).some((event) => event.type === "cancel_requested")).toBe(true)
    expect(store.replay(record.id).ok).toBe(true)
  })

  test("a late child execution event after waiting keeps the record and its result", async () => {
    const { store, layout, config } = setup()
    const record = spawning(store)
    await store.attachChild(record.id, "ses_child")
    const { ctx } = fakeHost({
      sessions: { ses_child: { id: "ses_child", parentID: "ses_parent" } },
      context: () => [{ type: "assistant", content: [{ type: "text", text: "FIRST" }] }],
    })
    const deps = { ctx, layout, config, store, log: createLogger() }

    const first = await handleChildExecution(deps, "ses_child", "succeeded", "evt_first")
    expect(first?.status).toBe("waiting")
    const version = first?.version

    const late = await handleChildExecution(deps, "ses_child", "succeeded", "evt_late")
    expect(late?.status).toBe("waiting")
    expect(late?.version).toBe(version)
    expect(resultOf(store, record.id)).toBe("FIRST")
    expect(store.replay(record.id).ok).toBe(true)
  })

  test("a duplicate notification id is ignored after resume", async () => {
    const { store, layout, config } = setup()
    const record = spawning(store)
    await store.attachChild(record.id, "ses_child")
    const { ctx } = fakeHost({
      sessions: { ses_child: { id: "ses_child", parentID: "ses_parent" } },
      context: () => [{ type: "assistant", content: [{ type: "text", text: "FIRST" }] }],
    })
    const deps = { ctx, layout, config, store, log: createLogger() }

    await handleChildExecution(deps, "ses_child", "succeeded", "evt_first")
    const resumed = await resumeTask(deps, record.id, "go on")
    expect(resumed.status).toBe("running")

    const duplicate = await handleChildExecution(deps, "ses_child", "succeeded", "evt_first")
    expect(duplicate?.status).toBe("running")
    expect(duplicate?.result?.summary).toBe("FIRST")
  })

  test("task_output reports a cancelled record with no result and a clean replay", async () => {
    const { store, layout, config } = setup()
    const record = spawning(store)
    await store.attachChild(record.id, "ses_child")
    await store.transition(record.id, "running", "cancelled")
    const { ctx } = fakeHost({ sessions: { ses_child: { id: "ses_child", parentID: "ses_parent" } } })
    const deps = { ctx, layout, config, store, log: createLogger() }
    const output = await taskOutput(deps, record.id)
    expect(output).toMatchObject({ status: "cancelled", result: null, replay: { ok: true } })
  })
})

describe("lock", () => {
  test("second owner is refused until release", () => {
    const { layout } = setup()
    const first = acquireLock(layout.locks, "boulder", "pid:1 host:a", "test", { timeoutMs: 20 })
    expect(() => acquireLock(layout.locks, "boulder", "pid:2 host:b", "test", { timeoutMs: 20 })).toThrow(
      "E_STORAGE_LOCKED",
    )
    first.release()
    const second = acquireLock(layout.locks, "boulder", "pid:2 host:b", "test", { timeoutMs: 20 })
    second.release()
  })

  test("stale lock with a dead pid is reclaimed", () => {
    const { layout } = setup()
    const stale = acquireLock(layout.locks, "lease", "pid:999999 host:x", "test", { heartbeatMs: 0 })
    stale.release()
    const manually = acquireLock(layout.locks, "lease", "pid:999998 host:y", "test", { heartbeatMs: 0 })
    manually.release()
    const next = acquireLock(layout.locks, "lease", "pid:999997 host:z", "test", { timeoutMs: 20 })
    next.release()
  })
})
