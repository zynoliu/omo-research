import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createLayout, taskPath } from "../../src/storage/layout"
import { defaultConfig } from "../../src/config/defaults"
import { createLogger } from "../../src/log"
import { TaskStore, completeTask, failTask } from "../../src/task"
import { appendLedger } from "../../src/evidence"
import { ensureProgress, loadPlanFile, updatePlanItem } from "../../src/plan"
import { assertMainSession } from "../../src/host"
import type { HostContextLike } from "../../src/host-types"
import { writeJsonAtomic } from "../../src/storage/atomic"
import { isoNow } from "../../src/util/json"
import { receiptCommand } from "./command-fixture"

const PACKAGE_ROOT = resolve(import.meta.dir, "../..")

function setup() {
  const project = mkdtempSync(join(tmpdir(), "omo-terminal-"))
  const config = defaultConfig(project)
  config.limits.verificationCommands = [{ argv: ["cat", "hello.txt"] }]
  const layout = createLayout(project, config)
  const meta = {
    schemaVersion: 1,
    id: "plan_terminal",
    slug: "terminal",
    title: "Terminal",
    objective: "prove task terminal states",
    nonGoals: [],
    constraints: [],
    acceptance: [],
    risks: [],
    items: [{ id: "item_1", title: "Create hello", description: "fixture", acceptance: ["hello.txt exists"] }],
    decisions: [],
    openQuestions: [],
  }
  writeFileSync(join(layout.plans, "terminal.md"), `---\n${JSON.stringify(meta)}\n---\n# Terminal\n`)
  const plan = loadPlanFile(join(layout.plans, "terminal.md"))
  ensureProgress(layout, plan, "executing")
  return { project, config, layout, plan }
}

function host(meta: Record<string, unknown>, child = false) {
  const ctx = {
    location: { directory: "/tmp" },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({
        id: sessionID,
        parentID: child ? "ses_main" : null,
        metadata: { tldr: meta },
      }),
      update: async () => undefined,
      create: async () => undefined,
      prompt: async () => undefined,
      interrupt: async () => undefined,
      synthetic: async () => undefined,
      context: async () => [],
    },
    permission: { assert: async () => undefined },
    event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
  }
  return ctx as unknown as HostContextLike
}

async function waitingTask(store: TaskStore, error?: { code: string; message: string; retryable?: boolean }) {
  const record = store.createSpawning({
    parentSessionID: "ses_main",
    agent: "executor",
    description: "fixture",
    prompt: "fixture",
    spawnToken: "spawn_terminal",
  })
  await store.attachChild(record.id, "ses_child")
  await store.transition(record.id, "running", "waiting", {
    result: { summary: "fixture done", artifactIDs: [], capturedAt: isoNow(), truncated: false },
    ...(error ? { error } : {}),
  })
  return record
}

function passLedger(layout: ReturnType<typeof setup>["layout"], plan: ReturnType<typeof setup>["plan"], taskID: string) {
  writeFileSync(join(layout.project, "hello.txt"), "HELLO\n")
  return appendLedger(layout, plan.meta.slug, {
    planID: plan.meta.id,
    planItemID: "item_1",
    taskID,
    verdict: "PASS",
    summary: "created hello.txt",
    changedFiles: ["hello.txt"],
    artifactSummaries: [{ artifactID: "hello.txt", summaryPath: "hello.txt" }],
    commands: [receiptCommand(layout, ["cat", "hello.txt"])],
  })
}

function depsFor(setupState: ReturnType<typeof setup>, meta: Record<string, unknown>) {
  return {
    ctx: host(meta),
    layout: setupState.layout,
    config: setupState.config,
    store: new TaskStore(setupState.layout, createLogger()),
    log: createLogger(),
  }
}

function audit(project: string, slug: string) {
  const child = Bun.spawn([Bun.which("bun") ?? "bun", "test/no-false-success.ts", project, slug], {
    cwd: PACKAGE_ROOT,
    env: process.env,
    stdout: "pipe",
    stderr: "pipe",
  })
  return (async () => {
    const stdout = await new Response(child.stdout).text()
    const stderr = await new Response(child.stderr).text()
    const exitCode = await child.exited
    return { exitCode, stdout, stderr, parsed: JSON.parse(stdout) as { ok: boolean; findings: string[] } }
  })()
}

describe("task terminal states", () => {
  test("main completes a waiting task only through a same-task PASS ledger", async () => {
    const state = setup()
    const store = new TaskStore(state.layout, createLogger())
    const record = await waitingTask(store)
    const entry = passLedger(state.layout, state.plan, record.id)
    const deps = { ...depsFor(state, { mode: "execute", planID: state.plan.meta.id, planPath: state.plan.path }), store }

    const completed = await completeTask(deps, { taskID: record.id, ledgerID: entry.id })
    expect(completed.status).toBe("succeeded")
    expect(completed.evidenceID).toBe(entry.id)
    expect(completed.result?.verdict).toBe("PASS")
    expect(completed.result?.artifactIDs).toEqual(["hello.txt"])
    expect(store.replay(record.id)).toMatchObject({ ok: true, finalStatus: "succeeded" })

    const again = await completeTask(deps, { taskID: record.id, ledgerID: entry.id })
    expect(again.status).toBe("succeeded")
  })

  test("a ledger for another task or with no task binding is refused", async () => {
    const state = setup()
    const store = new TaskStore(state.layout, createLogger())
    const record = await waitingTask(store)
    const deps = { ...depsFor(state, { mode: "execute", planID: state.plan.meta.id, planPath: state.plan.path }), store }
    writeFileSync(join(state.layout.project, "hello.txt"), "HELLO\n")
    const unrelated = appendLedger(state.layout, state.plan.meta.slug, {
      planID: state.plan.meta.id,
      planItemID: "item_1",
      taskID: "task_other",
      verdict: "PASS",
      summary: "other",
      artifactSummaries: [{ artifactID: "hello.txt", summaryPath: "hello.txt" }],
      commands: [receiptCommand(state.layout, ["cat", "hello.txt"])],
    })
    await expect(completeTask(deps, { taskID: record.id, ledgerID: unrelated.id })).rejects.toThrow("E_EVIDENCE_MISSING")
    expect(store.read(record.id)?.status).toBe("waiting")

    const unbound = appendLedger(state.layout, state.plan.meta.slug, {
      planID: state.plan.meta.id,
      planItemID: "item_1",
      verdict: "PASS",
      summary: "unbound",
      artifactSummaries: [{ artifactID: "hello.txt", summaryPath: "hello.txt" }],
      commands: [receiptCommand(state.layout, ["cat", "hello.txt"])],
    })
    await expect(completeTask(deps, { taskID: record.id, ledgerID: unbound.id })).rejects.toThrow("E_EVIDENCE_MISSING")
  })

  test("a deleted artifact turns the PASS ledger into a refusal", async () => {
    const state = setup()
    const store = new TaskStore(state.layout, createLogger())
    const record = await waitingTask(store)
    const entry = passLedger(state.layout, state.plan, record.id)
    const { rmSync } = await import("node:fs")
    rmSync(join(state.layout.project, "hello.txt"))
    const deps = { ...depsFor(state, { mode: "execute", planID: state.plan.meta.id, planPath: state.plan.path }), store }
    await expect(completeTask(deps, { taskID: record.id, ledgerID: entry.id })).rejects.toThrow("E_EVIDENCE_MISSING")
    expect(store.read(record.id)?.status).toBe("waiting")
  })

  test("task_fail keeps the child error, result and attempt", async () => {
    const state = setup()
    const store = new TaskStore(state.layout, createLogger())
    const record = await waitingTask(store, { code: "E_TASK_EXECUTION", message: "child exploded", retryable: true })
    const deps = { ...depsFor(state, { mode: "execute", planID: state.plan.meta.id, planPath: state.plan.path }), store }

    const failed = await failTask(deps, { taskID: record.id })
    expect(failed.status).toBe("failed")
    expect(failed.attempt).toBe(record.attempt)
    expect(failed.error).toMatchObject({ code: "E_TASK_EXECUTION", message: "child exploded", retryable: true })
    expect(failed.result?.verdict).toBe("FAIL")
    expect(store.replay(record.id)).toMatchObject({ ok: true, finalStatus: "failed" })
    expect((await failTask(deps, { taskID: record.id })).status).toBe("failed")
    await expect(failTask(deps, { taskID: record.id })).resolves.toMatchObject({ status: "failed" })
  })

  test("the main-session guard refuses a child session", async () => {
    const state = setup()
    const ctx = host({ mode: "subagent" }, true)
    await expect(assertMainSession(ctx, createLogger(), { sessionID: "ses_child" })).rejects.toThrow(
      "E_PERMISSION_DENIED",
    )
    await expect(assertMainSession(host({ mode: "root" }, false), createLogger(), { sessionID: "ses_main" })).resolves.toBeUndefined()
  })
})

describe("no-false-success terminal audit", () => {
  test("a completed task with a bound PASS ledger passes the audit", async () => {
    const state = setup()
    const store = new TaskStore(state.layout, createLogger())
    const record = await waitingTask(store)
    const entry = passLedger(state.layout, state.plan, record.id)
    const deps = { ...depsFor(state, { mode: "execute", planID: state.plan.meta.id, planPath: state.plan.path }), store }
    await completeTask(deps, { taskID: record.id, ledgerID: entry.id })
    updatePlanItem(state.layout, state.plan, "item_1", "done", entry.id)

    const result = await audit(state.project, state.plan.meta.slug)
    expect(result.exitCode).toBe(0)
    expect(result.parsed.ok).toBe(true)
    expect(result.parsed.findings).toEqual([])
  })

  test("a forged succeeded record without evidence is rejected", async () => {
    const state = setup()
    const store = new TaskStore(state.layout, createLogger())
    const record = await waitingTask(store)
    const stored = store.read(record.id)
    if (!stored) throw new Error("missing task record")
    const event = store.appendEvent({
      taskID: record.id,
      seq: stored.lastEventSeq + 1,
      type: "succeeded",
      from: "waiting",
      to: "succeeded",
    })
    writeJsonAtomic(taskPath(state.layout, record.id), {
      ...stored,
      status: "succeeded",
      version: stored.version + 1,
      lastEventSeq: event.seq,
      lastEventID: event.id,
      updatedAt: isoNow(),
      completedAt: isoNow(),
    })

    const result = await audit(state.project, state.plan.meta.slug)
    expect(result.exitCode).toBe(1)
    expect(result.parsed.ok).toBe(false)
    expect(result.parsed.findings.join("\n")).toContain("succeeded without an evidenceID")
    expect(result.parsed.findings.join("\n")).toContain("succeeded without evidence")
  })
})
