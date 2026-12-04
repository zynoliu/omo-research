import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig } from "../../src/config/defaults"
import { compileDag } from "../../src/dag/definition"
import { DagScheduler } from "../../src/dag/scheduler"
import { DagStore } from "../../src/dag/store"
import type { DagRunRecord } from "../../src/dag/types"
import { errorCode } from "../../src/errors"
import type { HostContextLike } from "../../src/host-types"
import { createLogger } from "../../src/log"
import { createLayout } from "../../src/storage/layout"
import { TaskStore } from "../../src/task"
import { canonicalRoot } from "../../src/util/paths"
import { readWriteScope } from "../../src/write-scope"

const IDENTITY = {
  GIT_AUTHOR_NAME: "omo test",
  GIT_AUTHOR_EMAIL: "omo-test@example.invalid",
  GIT_COMMITTER_NAME: "omo test",
  GIT_COMMITTER_EMAIL: "omo-test@example.invalid",
}

async function git(cwd: string, args: string[]): Promise<void> {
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

async function project(): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "omo-dag-"))
  writeFileSync(join(root, "tracked.txt"), "base\n")
  await git(root, ["init", "-b", "main"])
  await git(root, ["add", "-A"])
  await git(root, ["commit", "-m", "base"])
  return canonicalRoot(root)
}

function fakeHost(root: string, options: { failCreate?: number } = {}) {
  const sessions = new Map<string, any>()
  const calls: Array<{ op: string; sessionID?: string; directory?: string; metadata?: any; permissions?: any }> = []
  let seq = 0
  let worktrees = 0
  const createdWorktrees: string[] = []
  sessions.set("ses_main", {
    id: "ses_main",
    parentID: null,
    agent: "root",
    location: { directory: root },
    metadata: { tldr: { mode: "root" } },
  })
  const ctx: any = {
    location: { directory: root, project: { id: "prj_dag", directory: root, canonical: root } },
    options: {},
    session: {
      create: async (input: any) => {
        if (options.failCreate && options.failCreate > 0) {
          options.failCreate -= 1
          throw new Error("spawn denied by fixture")
        }
        const id = `ses_child_${++seq}`
        const session = {
          id,
          parentID: input.parentID,
          agent: input.agent,
          metadata: input.metadata,
          location: { directory: root },
          context: [],
        }
        sessions.set(id, session)
        calls.push({ op: "create", sessionID: id, metadata: input.metadata, permissions: input.permissions })
        return session
      },
      get: async ({ sessionID }: { sessionID: string }) => {
        const found = sessions.get(sessionID)
        if (!found) throw new Error(`no session ${sessionID}`)
        return found
      },
      prompt: async (input: { sessionID: string }) => {
        calls.push({ op: "prompt", sessionID: input.sessionID })
      },
      move: async (input: { sessionID: string; directory: string }) => {
        const session = sessions.get(input.sessionID)
        if (session) session.location = { directory: input.directory }
        calls.push({ op: "move", sessionID: input.sessionID, directory: input.directory })
      },
      interrupt: async (input: { sessionID: string }) => {
        calls.push({ op: "interrupt", sessionID: input.sessionID })
      },
      update: async () => undefined,
      synthetic: async () => undefined,
      context: async ({ sessionID }: { sessionID: string }) => sessions.get(sessionID)?.context ?? [],
      list: async () => [...sessions.values()],
    },
    permission: { assert: async () => undefined },
    worktree: {
      create: async (input: { name?: string }) => {
        const name = `wt-${input.name ?? "dag"}-${++worktrees}`
        const directory = join(root, "..", name)
        await git(root, ["worktree", "add", "-b", name, directory, "main"])
        const canonical = canonicalRoot(directory)
        createdWorktrees.push(canonical)
        return { directory: canonical }
      },
      remove: async () => undefined,
      list: async () => [
        { directory: root, type: "root" as const },
        ...createdWorktrees.map((directory) => ({ directory, type: "worktree" as const })),
      ],
    },
    event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
  }
  return { ctx: ctx as HostContextLike, calls, sessions, createdWorktrees }
}

async function makeState(mutate?: (config: ReturnType<typeof defaultConfig>) => void, hostOptions: { failCreate?: number } = {}) {
  const root = await project()
  const config = defaultConfig(root)
  config.limits.verificationCommands = [{ argv: ["bun", "test"] }]
  config.limits.maxParallelTasks = 4
  config.dag.enabled = true
  config.dag.maxParallelNodes = 2
  mutate?.(config)
  const layout = createLayout(root, config)
  const log = createLogger()
  const store = new TaskStore(layout, log)
  const host = fakeHost(root, hostOptions)
  const dag = new DagStore({ layout, config, log })
  const scheduler = new DagScheduler({ ctx: host.ctx, layout, config, store, dag, log, bootEpoch: "boot_a" })
  return { root, config, layout, log, store, dag, host, scheduler, bootEpoch: "boot_a" }
}

type State = Awaited<ReturnType<typeof makeState>>

function definition(nodes: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    name: "dag fixture",
    scheduler: { waveAdmission: "dependency-frontier", failurePolicy: "continue-independent", dependencyData: "filesystem-only" },
    nodes,
    ...extra,
  }
}

function readNode(id: string, dependsOn: string[] = [], extra: Record<string, unknown> = {}) {
  return { id, category: "quick", prompt: `do ${id}`, dependsOn, ...extra }
}

function nodeOf(run: DagRunRecord, id: string) {
  const node = run.nodes.find((candidate) => candidate.id === id)
  if (!node) throw new Error(`node ${id} missing`)
  return node
}

function recordOf(state: State, run: DagRunRecord, id: string) {
  const node = nodeOf(run, id)
  const record = state.store.read(node.taskID as string)
  if (!record) throw new Error(`task ${node.taskID} missing`)
  return record
}

async function complete(state: State, runID: string, nodeID: string, text = "done") {
  const run = state.scheduler.status(runID)
  const record = recordOf(state, run, nodeID)
  await state.store.transition(record.id, "running", "waiting", {
    result: { summary: text, lastMessageExcerpt: text, artifactIDs: [], capturedAt: new Date().toISOString(), truncated: false },
  })
  return state.scheduler.advance(runID)
}

async function fail(state: State, runID: string, nodeID: string) {
  const run = state.scheduler.status(runID)
  const record = recordOf(state, run, nodeID)
  await state.store.transition(record.id, "running", "waiting", {
    error: { code: "E_TASK_EXECUTION", message: "boom", retryable: true },
  })
  return state.scheduler.advance(runID)
}

function codeOf(run: () => unknown): string {
  try {
    run()
    return "none"
  } catch (error) {
    return errorCode(error)
  }
}

describe("dag definition compile", () => {
  const config = defaultConfig("/tmp/omo-dag-definition")
  test("compiles a diamond, orders waves and fingerprints nodes", () => {
    const compiled = compileDag(definition([
      readNode("a"),
      readNode("b", ["a"]),
      readNode("c", ["a"]),
      readNode("d", ["b", "c"]),
    ]), config)
    expect(compiled.order).toEqual(["a", "b", "c", "d"])
    expect(compiled.waves.map((wave) => wave.nodeIDs)).toEqual([["a"], ["b", "c"], ["d"]])
    expect(compiled.nodes.find((node) => node.spec.id === "d")?.fingerprint).toMatch(/^[0-9a-f]{64}$/)
  })

  test("rejects cycles, duplicate ids, secrets, bad routes and write without worktree", () => {
    expect(codeOf(() => compileDag(definition([readNode("a", ["b"]), readNode("b", ["a"])]), config))).toBe("E_DAG_DEFINITION")
    expect(codeOf(() => compileDag(definition([readNode("a"), readNode("a")]), config))).toBe("E_DAG_DEFINITION")
    expect(codeOf(() => compileDag(definition([{ id: "a", category: "quick", prompt: `sk-${"proj"}-${"x".repeat(24)}`, dependsOn: [] }]), config))).toBe("E_DAG_PROMPT_SECRET")
    expect(codeOf(() => compileDag(definition([{ id: "a", category: "quick", agent: "executor", prompt: "x", dependsOn: [] }]), config))).toBe("E_DAG_ROUTE")
    expect(codeOf(() => compileDag(definition([{ id: "a", category: "quick", prompt: "x", dependsOn: [], write: true }]), config))).toBe("E_DAG_WRITE_SCOPE_REQUIRED")
    expect(codeOf(() => compileDag(definition([readNode("a")], { maxParallelNodes: 9 }), config))).toBe("E_DAG_BOUNDS")
  })
})

describe("dag store WAL and keys", () => {
  test("replays a torn WAL line and keeps the checkpoint authoritative", async () => {
    const state = await makeState()
    const started = await state.scheduler.start({ definition: definition([readNode("a")]) }, { sessionID: "ses_main" })
    const runID = started.run.id
    const run = state.scheduler.status(runID)
    const node = nodeOf(run, "a")
    expect(node.state).toBe("running")
    const wal = join(state.dag.root, "events", `${runID}.jsonl`)
    writeFileSync(wal, `${readFileSync(wal, "utf8")}{"schemaVersion":1,"runID":"${runID}"`)
    const recovered = state.dag.recover(runID)
    expect(recovered?.nodes.find((candidate) => candidate.id === "a")?.state).toBe("running")
    const next = state.dag.nextSeq(runID)
    expect(Number.isInteger(next.next)).toBe(true)
  })

  test("rebuilds a missing checkpoint from the created event", async () => {
    const state = await makeState()
    const started = await state.scheduler.start({ definition: definition([readNode("a")]) }, { sessionID: "ses_main" })
    const runID = started.run.id
    const runPath = state.dag.runPath(runID)
    const snapshot = readFileSync(runPath, "utf8")
    const { rmSync } = await import("node:fs")
    rmSync(runPath)
    const rebuilt = state.dag.recover(runID)
    expect(rebuilt?.id).toBe(runID)
    expect(rebuilt?.nodes.length).toBe(1)
    writeFileSync(runPath, snapshot)
  })

  test("the same key and fingerprint reuse the run; a different fingerprint conflicts", async () => {
    const state = await makeState()
    const first = await state.scheduler.start({ definition: definition([readNode("a")], { key: "same" }) }, { sessionID: "ses_main" })
    const second = await state.scheduler.start({ definition: definition([readNode("a")], { key: "same" }) }, { sessionID: "ses_main" })
    expect(second.reused).toBe(true)
    expect(second.run.id).toBe(first.run.id)
    await expect(
      state.scheduler.start({ definition: definition([readNode("b")], { key: "same" }) }, { sessionID: "ses_main" }),
    ).rejects.toThrow("E_DAG_DEFINITION_CONFLICT")
  })
})

describe("dag scheduler", () => {
  test("chain A->B->C admits in order and writes results", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start(
      { definition: definition([readNode("a"), readNode("b", ["a"]), readNode("c", ["b"])]) },
      { sessionID: "ses_main" },
    )
    let current = state.scheduler.status(run.id)
    expect(nodeOf(current, "a").state).toBe("running")
    expect(nodeOf(current, "b").state).toBe("blocked")
    current = await complete(state, run.id, "a", "a-result")
    expect(nodeOf(current, "a").state).toBe("completed")
    expect(nodeOf(current, "b").state).toBe("running")
    current = await complete(state, run.id, "b", "b-result")
    expect(nodeOf(current, "c").state).toBe("running")
    current = await complete(state, run.id, "c", "c-result")
    expect(current.status).toBe("completed")
    expect(current.counts.completed).toBe(3)
    expect(state.scheduler.nodeOutput(run.id, "a").text).toBe("a-result")
    const events = state.dag.events(run.id).map((event) => event.type)
    expect(events).toContain("dag.node.attached")
    expect(events).toContain("dag.run.completed")
  })

  test("diamond B and C run in parallel and D waits for both", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start(
      { definition: definition([readNode("a"), readNode("b", ["a"]), readNode("c", ["a"]), readNode("d", ["b", "c"])]) },
      { sessionID: "ses_main" },
    )
    let current = await complete(state, run.id, "a")
    expect(nodeOf(current, "b").state).toBe("running")
    expect(nodeOf(current, "c").state).toBe("running")
    expect(nodeOf(current, "d").state).toBe("blocked")
    current = await complete(state, run.id, "b")
    expect(nodeOf(current, "d").state).toBe("blocked")
    current = await complete(state, run.id, "c")
    expect(nodeOf(current, "d").state).toBe("running")
    current = await complete(state, run.id, "d")
    expect(current.status).toBe("completed")
  })

  test("a failed node skips its dependent while an independent node completes", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start(
      { definition: definition([readNode("a"), readNode("b", ["a"]), readNode("c")]) },
      { sessionID: "ses_main" },
    )
    let current = await fail(state, run.id, "a")
    expect(nodeOf(current, "a").state).toBe("failed")
    expect(nodeOf(current, "b").state).toBe("skipped")
    expect(nodeOf(current, "c").state).toBe("running")
    current = await complete(state, run.id, "c")
    expect(current.status).toBe("failed")
    expect(current.counts.skipped).toBe(1)
    expect(current.error?.code).toBe("E_DAG_TASK_FAILED")
  })

  test("user pause keeps the child, folds its result, and requires the matching pauseSeq", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start(
      { definition: definition([readNode("a"), readNode("b", ["a"])]) },
      { sessionID: "ses_main" },
    )
    const paused = await state.scheduler.pause(run.id, "user_stop")
    expect(paused.status).toBe("paused")
    expect(paused.pause?.pauseSeq).toBe(1)
    expect(nodeOf(paused, "a").state).toBe("paused")
    const record = recordOf(state, paused, "a")
    expect(record.status).toBe("running")
    await state.store.transition(record.id, "running", "waiting", {
      result: { summary: "paused completion", artifactIDs: [], capturedAt: new Date().toISOString(), truncated: false },
    })
    const folded = await state.scheduler.advance(run.id)
    expect(nodeOf(folded, "a").state).toBe("completed")
    expect(folded.status).toBe("paused")
    await expect(state.scheduler.resume(run.id, 99)).rejects.toThrow("E_DAG_PAUSE_STALE")
    const resumed = await state.scheduler.resume(run.id, 1)
    expect(resumed.status).toBe("running")
    const after = await state.scheduler.advance(run.id)
    expect(nodeOf(after, "b").state).toBe("running")
  })

  test("cancel interrupts the child and leaves no succeeded task", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start({ definition: definition([readNode("a")]) }, { sessionID: "ses_main" })
    const cancelled = await state.scheduler.cancel(run.id, "test cancel")
    expect(cancelled.status).toBe("cancelled")
    expect(nodeOf(cancelled, "a").state).toBe("cancelled")
    expect(state.host.calls.some((call) => call.op === "interrupt")).toBe(true)
    expect(state.store.list().some((record) => record.status === "succeeded")).toBe(false)
  })

  test("retry increments execAttempt and re-admits the node", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start({ definition: definition([readNode("a")]) }, { sessionID: "ses_main" })
    const failed = await fail(state, run.id, "a")
    expect(failed.status).toBe("failed")
    const firstTask = nodeOf(failed, "a").taskID
    const retried = await state.scheduler.retry(run.id)
    const node = nodeOf(retried, "a")
    expect(node.execAttempt).toBe(1)
    expect(node.previousTaskIDs).toContain(firstTask as string)
    expect(node.state).toBe("running")
    expect(node.taskID).not.toBe(firstTask)
    const done = await complete(state, run.id, "a")
    expect(done.status).toBe("completed")
  })

  test("amend preserves unchanged completed nodes and invalidates dependents", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start(
      { definition: definition([readNode("a"), readNode("b", ["a"]), readNode("c", ["b"])]) },
      { sessionID: "ses_main" },
    )
    const record = recordOf(state, run, "a")
    await state.store.transition(record.id, "running", "waiting", {
      result: { summary: "a done", artifactIDs: [], capturedAt: new Date().toISOString(), truncated: false },
    })
    const paused = await state.scheduler.pause(run.id, "user_stop")
    const folded = await state.scheduler.advance(run.id)
    expect(folded.status).toBe("paused")
    expect(nodeOf(folded, "a").state).toBe("completed")
    const aTask = nodeOf(folded, "a").taskID
    const amended = await state.scheduler.amend(
      run.id,
      definition([readNode("a"), readNode("b", ["a"], { prompt: "do b differently" }), readNode("c", ["b"])]),
    )
    expect(nodeOf(amended, "a").taskID).toBe(aTask)
    expect(nodeOf(amended, "a").state).toBe("completed")
    expect(nodeOf(amended, "b").taskID).toBeUndefined()
    expect(nodeOf(amended, "b").state).toBe("pending")
    expect(nodeOf(amended, "c").taskID).toBeUndefined()
    expect(nodeOf(amended, "c").state).toBe("pending")
    expect(amended.amendHistory.at(-1)?.changedNodeIDs).toEqual(["b"])
    expect(amended.amendHistory.at(-1)?.invalidatedNodeIDs).toEqual(["c"])
    const resumed = await state.scheduler.resume(run.id, paused.pause?.pauseSeq as number)
    expect(nodeOf(resumed, "b").state).toBe("running")
  })

  test("a write node gets a host worktree and a DAG scope", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start(
      {
        definition: definition([
          { id: "w", category: "quick", prompt: "write", dependsOn: [], worktree: true, write: true },
        ]),
      },
      { sessionID: "ses_main" },
    )
    const node = nodeOf(run, "w")
    expect(node.state).toBe("running")
    expect(node.writeScopeID).toBeTruthy()
    const scope = readWriteScope(state.layout, node.writeScopeID as string)
    expect(scope?.kind).toBe("dag")
    expect(scope?.usedTasks).toBe(1)
    const record = state.store.read(node.taskID as string)
    expect(record?.worktree).toBe(scope?.worktree)
    expect(record?.writeScopeID).toBe(scope?.id)
    const child = [...state.host.sessions.values()].find((session) => session.parentID === "ses_main")
    expect(child.metadata.tldr.writeScopeID).toBe(scope?.id)
    expect(canonicalRoot(child.location.directory)).toBe(scope?.worktree)
    const done = await complete(state, run.id, "w")
    expect(done.status).toBe("completed")
    expect(readWriteScope(state.layout, scope?.id as string)?.status).toBe("closed")
  })

  test("send steers a running node and resumes a completed node", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start(
      { definition: definition([readNode("a"), readNode("b", ["a"])]) },
      { sessionID: "ses_main" },
    )
    let current = await complete(state, run.id, "a")
    expect(nodeOf(current, "b").state).toBe("running")
    const promptsBefore = state.host.calls.filter((call) => call.op === "prompt").length
    current = await state.scheduler.send(run.id, "a", "more detail please")
    expect(nodeOf(current, "a").state).toBe("running")
    expect(state.host.calls.filter((call) => call.op === "prompt").length).toBeGreaterThan(promptsBefore)
    current = await complete(state, run.id, "a", "a again")
    expect(nodeOf(current, "a").state).toBe("completed")
    expect(nodeOf(current, "b").state).toBe("running")
  })

  test("user_stop pause survives a scheduler restart and does not auto-resume", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start(
      { definition: definition([readNode("a"), readNode("b", ["a"])]) },
      { sessionID: "ses_main" },
    )
    const paused = await state.scheduler.pause(run.id, "user_stop")
    const before = state.store.list().length
    const second = new DagScheduler({
      ctx: state.host.ctx,
      layout: state.layout,
      config: state.config,
      store: state.store,
      dag: state.dag,
      log: state.log,
      bootEpoch: "boot_b",
    })
    expect(await second.recover()).toEqual([])
    expect(second.status(run.id).status).toBe("paused")
    expect(state.store.list().length).toBe(before)
    const resumed = await second.resume(run.id, paused.pause?.pauseSeq as number)
    expect(resumed.status).toBe("running")
    expect(nodeOf(resumed, "a").state).toBe("running")
  })

  test("session_shutdown pause is resumed on the next scheduler recovery without a new spawn", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start({ definition: definition([readNode("a")]) }, { sessionID: "ses_main" })
    const paused = await state.scheduler.pauseAll("session_shutdown")
    expect(paused[0]?.status).toBe("paused")
    const taskID = nodeOf(state.scheduler.status(run.id), "a").taskID
    const before = state.store.list().length
    const second = new DagScheduler({
      ctx: state.host.ctx,
      layout: state.layout,
      config: state.config,
      store: state.store,
      dag: state.dag,
      log: state.log,
      bootEpoch: "boot_b",
    })
    const recovered = await second.recover()
    expect(recovered.length).toBe(1)
    expect(recovered[0]?.status).toBe("running")
    expect(nodeOf(recovered[0] as DagRunRecord, "a").taskID).toBe(taskID)
    expect(state.store.list().length).toBe(before)
    const done = await complete(state, run.id, "a")
    expect(done.status).toBe("completed")
  })

  test("a terminal run does not append a second completion event", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start({ definition: definition([readNode("a")]) }, { sessionID: "ses_main" })
    const done = await complete(state, run.id, "a")
    expect(done.status).toBe("completed")
    const completedEvents = state.dag.events(run.id).filter((event) => event.type === "dag.run.completed").length
    await state.scheduler.advance(run.id)
    await state.scheduler.advance(run.id)
    expect(state.dag.events(run.id).filter((event) => event.type === "dag.run.completed").length).toBe(completedEvents)
    expect(state.store.list().length).toBe(1)
  })

  test("a write node keeps its scope when spawn fails and retry reuses it", async () => {
    const state = await makeState(undefined, { failCreate: 1 })
    const { run } = await state.scheduler.start(
      {
        definition: definition([
          { id: "w", agent: "executor", prompt: "write", dependsOn: [], worktree: true, write: true },
        ]),
      },
      { sessionID: "ses_main" },
    )
    const failed = nodeOf(run, "w")
    expect(failed.state).toBe("failed")
    expect(failed.writeScopeID).toBeTruthy()
    const scopeID = failed.writeScopeID as string
    const scope = readWriteScope(state.layout, scopeID)
    expect(scope?.status).toBe("active")
    expect(scope?.usedTasks).toBe(1)
    const retried = await state.scheduler.retry(run.id)
    const node = nodeOf(retried, "w")
    expect(node.state).toBe("running")
    expect(node.writeScopeID).toBe(scopeID)
    expect(readWriteScope(state.layout, scopeID)?.usedTasks).toBe(2)
    const done = await complete(state, run.id, "w")
    expect(done.status).toBe("completed")
  })

  test("retrying a cancelled write node creates a fresh scope", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start(
      {
        definition: definition([
          { id: "w", agent: "executor", prompt: "write", dependsOn: [], worktree: true, write: true },
        ]),
      },
      { sessionID: "ses_main" },
    )
    const oldScopeID = nodeOf(run, "w").writeScopeID as string
    const cancelled = await state.scheduler.cancel(run.id, "test cancel write")
    expect(cancelled.status).toBe("cancelled")
    expect(readWriteScope(state.layout, oldScopeID)?.status).toBe("revoked")
    const retried = await state.scheduler.retry(run.id)
    const node = nodeOf(retried, "w")
    expect(node.state).toBe("running")
    expect(node.writeScopeID).toBeTruthy()
    expect(node.writeScopeID).not.toBe(oldScopeID)
    expect(readWriteScope(state.layout, node.writeScopeID as string)?.status).toBe("active")
    const done = await complete(state, run.id, "w")
    expect(done.status).toBe("completed")
  })

  test("dag_send rejects a terminal run", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start({ definition: definition([readNode("a")]) }, { sessionID: "ses_main" })
    const done = await complete(state, run.id, "a")
    expect(done.status).toBe("completed")
    await expect(state.scheduler.send(run.id, "a", "late message")).rejects.toThrow("E_DAG_STATE")
  })

  test("two scheduler instances advance one run without a duplicate spawn", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start(
      { definition: definition([readNode("a"), readNode("b", ["a"])]) },
      { sessionID: "ses_main" },
    )
    const second = new DagScheduler({
      ctx: state.host.ctx,
      layout: state.layout,
      config: state.config,
      store: state.store,
      dag: state.dag,
      log: state.log,
      bootEpoch: state.bootEpoch,
    })
    const record = recordOf(state, run, "a")
    await state.store.transition(record.id, "running", "waiting", {
      result: { summary: "a done", artifactIDs: [], capturedAt: new Date().toISOString(), truncated: false },
    })
    await Promise.all([state.scheduler.advance(run.id), second.advance(run.id)])
    const current = state.scheduler.status(run.id)
    expect(nodeOf(current, "b").state).toBe("running")
    expect(state.store.list().length).toBe(2)
    const done = await second.advance(run.id)
    expect(nodeOf(done, "b").state).toBe("running")
  })

  test("recovery reattaches a running child without spawning a second task", async () => {
    const state = await makeState()
    const { run } = await state.scheduler.start({ definition: definition([readNode("a")]) }, { sessionID: "ses_main" })
    const before = state.store.list().length
    const rebound = new DagScheduler({
      ctx: state.host.ctx,
      layout: state.layout,
      config: state.config,
      store: state.store,
      dag: state.dag,
      log: state.log,
      bootEpoch: state.bootEpoch,
    })
    await rebound.recover()
    expect(state.store.list().length).toBe(before)
    expect(nodeOf(rebound.status(run.id), "a").state).toBe("running")
    const done = await complete(state, run.id, "a")
    expect(done.status).toBe("completed")
  })
})
