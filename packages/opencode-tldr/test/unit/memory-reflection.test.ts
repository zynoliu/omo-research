import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig } from "../../src/config/defaults"
import { errorCode } from "../../src/errors"
import type { HostContextLike } from "../../src/host-types"
import { createLogger } from "../../src/log"
import { createLayout } from "../../src/storage/layout"
import { writeJsonAtomic } from "../../src/storage/atomic"
import { TaskStore } from "../../src/task"
import { canonicalRoot } from "../../src/util/paths"
import { git } from "../../src/worktree"
import { createWriteScope, readWriteScope } from "../../src/write-scope"
import { writeScopeForSession } from "../../src/write-guard"
import { ensureRepo, memoryStores, readMemoryFile, searchMemory, writeMemory, type MemoryDeps } from "../../src/memory/repo"
import { dreamMaintenance, finalizeReflection, recoverReflections, reflectionRunsDir, reflectionWorktreeRoot, startReflection } from "../../src/memory/reflection"
import { finalizeFactsTask, sanitizeConversation, startFactsRun } from "../../src/memory/facts"
import { memoryWorktreeRegistryPath } from "../../src/memory/worktree-registry"

const HOME_OVERRIDE = mkdtempSync(join(tmpdir(), "omo-memory-worktrees-"))
process.env.TLDR_MEMORY_WORKTREE_ROOT = HOME_OVERRIDE

function project(): string {
  const root = mkdtempSync(join(tmpdir(), "omo-memory-reflect-"))
  return root
}

function fakeHost(root: string) {
  const sessions = new Map<string, any>()
  const calls: Array<{ op: string; sessionID?: string; directory?: string; metadata?: any; permissions?: any }> = []
  let seq = 0
  sessions.set("ses_main", {
    id: "ses_main",
    parentID: null,
    agent: "root",
    location: { directory: root },
    metadata: { tldr: { mode: "root" } },
  })
  const ctx: any = {
    location: { directory: root, project: { id: "prj_mem", directory: root, canonical: canonicalRoot(root) } },
    options: {},
    session: {
      create: async (input: any) => {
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
      interrupt: async () => undefined,
      update: async () => undefined,
      synthetic: async () => undefined,
      context: async ({ sessionID }: { sessionID: string }) => sessions.get(sessionID)?.context ?? [],
      list: async () => [...sessions.values()],
    },
    permission: { assert: async () => undefined },
    event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
  }
  return { ctx: ctx as HostContextLike, calls, sessions }
}

function makeState(root: string, mutate?: (config: ReturnType<typeof defaultConfig>) => void) {
  const config = defaultConfig(root)
  config.limits.verificationCommands = [{ argv: ["bun", "test"] }]
  config.memory.enabled = true
  config.memory.userDir = join(root, "user-memory")
  config.memory.reflection.enabled = true
  config.memory.facts.enabled = true
  config.memory.dream.enabled = true
  mutate?.(config)
  const layout = createLayout(root, config)
  const log = createLogger()
  const store = new TaskStore(layout, log)
  const host = fakeHost(root)
  const memoryDeps: MemoryDeps = { layout, config, log }
  const deps = { ctx: host.ctx, layout, config, store, log }
  return { config, layout, log, store, memoryDeps, host, deps }
}

async function markWaiting(state: ReturnType<typeof makeState>, taskID: string, context: unknown[] = []) {
  const record = state.store.read(taskID)
  if (!record) throw new Error("task missing")
  if (record.childSessionID) state.host.sessions.get(record.childSessionID).context = context
  await state.store.transition(taskID, "running", "waiting", { result: { summary: "done", artifactIDs: [], capturedAt: new Date().toISOString(), truncated: false } })
}

function codeOf(run: () => Promise<unknown>): Promise<string> {
  return run().then(
    () => "none",
    (error) => errorCode(error),
  )
}

describe("memory reflection worktree and scope", () => {
  test("createWriteScope accepts a registered reflection worktree and rejects an unregistered one", async () => {
    const root = project()
    const state = makeState(root)
    const store = memoryStores(state.memoryDeps)[0]
    await ensureRepo(state.memoryDeps, store)
    const worktree = join(reflectionWorktreeRoot(root), "refl_manual")
    mkdirSync(worktree, { recursive: true })
    await git(store.repo, ["worktree", "add", "-b", "memory-manual", worktree, "HEAD"])
    writeJsonAtomic(memoryWorktreeRegistryPath(state.layout, "refl_manual"), {
      schemaVersion: 1,
      runID: "refl_manual",
      repo: canonicalRoot(store.repo),
      worktree: canonicalRoot(worktree),
      branch: "memory-manual",
      status: "active",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
    const scope = await createWriteScope(
      { ctx: state.host.ctx, layout: state.layout, config: state.config, log: state.log },
      { kind: "memory", runID: "refl_manual", nodeID: "refl_manual", parentSessionID: "ses_main", worktree: canonicalRoot(worktree) },
    )
    expect(scope.kind).toBe("memory")
    expect(readWriteScope(state.layout, scope.id)?.status).toBe("active")
    expect(
      await codeOf(() =>
        createWriteScope(
          { ctx: state.host.ctx, layout: state.layout, config: state.config, log: state.log },
          { kind: "memory", runID: "refl_missing", nodeID: "refl_missing", parentSessionID: "ses_main", worktree: canonicalRoot(worktree) },
        ),
      ),
    ).toBe("E_WRITE_SCOPE")
    writeJsonAtomic(memoryWorktreeRegistryPath(state.layout, "refl_manual"), {
      schemaVersion: 1,
      runID: "refl_manual",
      repo: canonicalRoot(store.repo),
      worktree: canonicalRoot(worktree),
      branch: "memory-manual",
      status: "merged",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
    expect(
      await codeOf(() =>
        createWriteScope(
          { ctx: state.host.ctx, layout: state.layout, config: state.config, log: state.log },
          { kind: "memory", runID: "refl_manual", nodeID: "refl_manual", parentSessionID: "ses_main", worktree: canonicalRoot(worktree) },
        ),
      ),
    ).toBe("E_WRITE_SCOPE")
  })

  test("startReflection binds a memory scope, spawns a scoped child and merges its changes", async () => {
    const root = project()
    const state = makeState(root, (config) => {
      config.memory.reflection.category = "quick"
    })
    const run = await startReflection(state.deps, { sessionID: "ses_main", trigger: "manual", focus: "record the test command" })
    expect(run.status).toBe("running")
    expect(run.taskID).toBeTruthy()
    expect(run.worktree).toBeTruthy()
    expect(run.writeScopeID).toBeTruthy()
    const scope = readWriteScope(state.layout, run.writeScopeID as string)
    expect(scope?.kind).toBe("memory")
    expect(scope?.usedTasks).toBe(1)
    expect(scope?.worktree).toBe(canonicalRoot(run.worktree as string))
    const child = [...state.host.sessions.values()].find((session) => session.parentID === "ses_main")
    expect(canonicalRoot(child.location.directory)).toBe(canonicalRoot(run.worktree as string))
    expect(child.metadata.tldr.writeScopeID).toBe(run.writeScopeID)
    const repoLayout = createLayout(memoryStores(state.memoryDeps)[0].repo, state.config)
    const mirrored = writeScopeForSession(
      { ctx: state.deps.ctx, layout: repoLayout, config: state.config, log: state.log },
      child,
      child.metadata.tldr,
    )
    expect(mirrored?.id).toBe(run.writeScopeID)
    mkdirSync(join(run.worktree as string, "reference/projects"), { recursive: true })
    writeFileSync(
      join(run.worktree as string, "reference/projects/test.md"),
      "---\ndescription: \"The project test command is bun test\"\nkind: project\n---\nRun bun test from packages/opencode-tldr.\n",
    )
    await markWaiting(state, run.taskID as string)
    const finalized = await finalizeReflection(state.deps, run.id)
    expect(finalized?.status).toBe("merged")
    expect(finalized?.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(existsSync(join(memoryStores(state.memoryDeps)[0].repo, "reference/projects/test.md"))).toBe(true)
    expect(readWriteScope(state.layout, run.writeScopeID as string)?.status).toBe("closed")
    expect(existsSync(run.worktree as string)).toBe(false)
    const hits = await searchMemory(state.memoryDeps, { query: "bun test" })
    expect(hits.some((hit) => hit.path === "reference/projects/test.md")).toBe(true)
  })

  test("read_only files are rejected and the worktree is kept", async () => {
    const root = project()
    const state = makeState(root)
    const memoryDeps = state.memoryDeps
    const store = memoryStores(memoryDeps)[0]
    await ensureRepo(memoryDeps, store)
    mkdirSync(join(store.repo, "system"), { recursive: true })
    const readOnly = "---\ndescription: \"Human persona\"\nread_only: true\n---\nOriginal.\n"
    writeFileSync(join(store.repo, "system/persona.md"), readOnly)
    await git(store.repo, ["add", "system/persona.md"])
    await git(store.repo, ["commit", "-m", "memory: seed read only"])
    const run = await startReflection(state.deps, { sessionID: "ses_main", trigger: "manual" })
    writeFileSync(join(run.worktree as string, "system/persona.md"), readOnly.replace("Original.", "Changed."))
    await markWaiting(state, run.taskID as string)
    const finalized = await finalizeReflection(state.deps, run.id)
    expect(finalized?.status).toBe("failed")
    expect(finalized?.error?.code).toBe("E_MEMORY_READ_ONLY")
    expect(existsSync(run.worktree as string)).toBe(true)
    expect(readWriteScope(state.layout, run.writeScopeID as string)?.status).toBe("revoked")
  })

  test("a missing worktree and a dirty repo both revoke the reflection scope", async () => {
    const missingRoot = project()
    const missingState = makeState(missingRoot)
    const missingRun = await startReflection(missingState.deps, { sessionID: "ses_main", trigger: "manual" })
    const runPath = join(reflectionRunsDir(missingState.deps), `${missingRun.id}.json`)
    const record = JSON.parse(readFileSync(runPath, "utf8"))
    delete record.worktree
    writeJsonAtomic(runPath, record)
    await markWaiting(missingState, missingRun.taskID as string)
    const missing = await finalizeReflection(missingState.deps, missingRun.id)
    expect(missing?.status).toBe("failed")
    expect(missing?.error?.code).toBe("E_FAILED")
    expect(readWriteScope(missingState.layout, missingRun.writeScopeID as string)?.status).toBe("revoked")

    const dirtyRoot = project()
    const dirtyState = makeState(dirtyRoot)
    const dirtyRun = await startReflection(dirtyState.deps, { sessionID: "ses_main", trigger: "manual" })
    mkdirSync(join(dirtyRun.worktree as string, "reference"), { recursive: true })
    writeFileSync(
      join(dirtyRun.worktree as string, "reference/one.md"),
      "---\ndescription: \"Reflection note\"\n---\nnote\n",
    )
    await markWaiting(dirtyState, dirtyRun.taskID as string)
    writeFileSync(join(memoryStores(dirtyState.memoryDeps)[0].repo, "README.md"), "dirty\n")
    const dirty = await finalizeReflection(dirtyState.deps, dirtyRun.id)
    expect(dirty?.status).toBe("failed")
    expect(dirty?.outcome).toBe("dirty")
    expect(dirty?.error?.code).toBe("E_MEMORY_DIRTY")
    expect(readWriteScope(dirtyState.layout, dirtyRun.writeScopeID as string)?.status).toBe("revoked")
  })

  test("recovery with a missing task record revokes the reflection scope", async () => {
    const root = project()
    const state = makeState(root)
    const run = await startReflection(state.deps, { sessionID: "ses_main", trigger: "manual" })
    rmSync(join(state.layout.tasks, `${run.taskID}.json`))
    const recovered = await recoverReflections(state.deps)
    expect(recovered.find((candidate) => candidate.id === run.id)?.status).toBe("failed")
    expect(readWriteScope(state.layout, run.writeScopeID as string)?.status).toBe("revoked")
  })

  test("a merge conflict keeps the worktree and records E_MEMORY_MERGE_CONFLICT", async () => {
    const root = project()
    const state = makeState(root)
    const memoryDeps = state.memoryDeps
    const store = memoryStores(memoryDeps)[0]
    await ensureRepo(memoryDeps, store)
    mkdirSync(join(store.repo, "reference/projects"), { recursive: true })
    writeFileSync(
      join(store.repo, "reference/projects/conflict.md"),
      "---\ndescription: \"Base note\"\n---\nbase\n",
    )
    await git(store.repo, ["add", "reference/projects/conflict.md"])
    await git(store.repo, ["commit", "-m", "memory: base"])
    const run = await startReflection(state.deps, { sessionID: "ses_main", trigger: "manual" })
    writeFileSync(join(store.repo, "reference/projects/conflict.md"), "---\ndescription: \"Main edit\"\n---\nmain\n")
    await git(store.repo, ["add", "reference/projects/conflict.md"])
    await git(store.repo, ["commit", "-m", "memory: concurrent edit"])
    writeFileSync(join(run.worktree as string, "reference/projects/conflict.md"), "---\ndescription: \"Reflection edit\"\n---\nreflection\n")
    await markWaiting(state, run.taskID as string)
    const finalized = await finalizeReflection(state.deps, run.id)
    expect(finalized?.status).toBe("conflict")
    expect(finalized?.error?.code).toBe("E_MEMORY_MERGE_CONFLICT")
    expect(existsSync(run.worktree as string)).toBe(true)
  })

  test("a dirty memory repo refuses to start reflection", async () => {
    const root = project()
    const state = makeState(root)
    const store = memoryStores(state.memoryDeps)[0]
    await ensureRepo(state.memoryDeps, store)
    writeFileSync(join(store.repo, "README.md"), "dirty\n")
    expect(
      await codeOf(() => startReflection(state.deps, { sessionID: "ses_main", trigger: "manual" })),
    ).toBe("E_MEMORY_DIRTY")
  })

  test("facts extraction stores digest-only fact files and sanitizes the transcript", async () => {
    const root = project()
    const state = makeState(root)
    const sanitized = sanitizeConversation(
      [
        { type: "user", content: [{ type: "text", text: "Remember that the project uses bun test." }] },
        { type: "assistant", content: [{ type: "text", text: "Understood." }] },
      ],
      { toolArgs: 400, resultHead: 600, assistant: 1500, prompt: 4000 },
      131072,
    )
    expect(sanitized.text).toContain("[user]")
    expect(sanitized.digest).toMatch(/^[0-9a-f]{32}$/)
    const session = state.host.sessions.get("ses_main")
    session.context = [
      { type: "user", content: [{ type: "text", text: "The project uses bun test and prefers small commits. Please remember both constraints for later sessions." }] },
    ]
    const run = await startFactsRun(state.deps, "ses_main")
    expect(run?.status).toBe("running")
    await markWaiting(state, run?.taskID as string, [
      { type: "assistant", content: [{ type: "text", text: '{"text":"The project uses bun test for its test suite.","confidence":"high","tags":["bun","test"]}\n{"text":"The user prefers small commits.","confidence":"medium"}' }] },
    ])
    expect(await finalizeFactsTask(state.deps, run?.taskID as string)).toBe(true)
    const hits = await searchMemory(state.memoryDeps, { query: "bun test" })
    expect(hits.some((hit) => hit.path.startsWith("reference/facts/"))).toBe(true)
    const path = join(memoryStores(state.memoryDeps)[0].repo, hits.find((hit) => hit.path.startsWith("reference/facts/"))?.path as string)
    const content = readFileSync(path, "utf8")
    expect(content).toContain("source: session:ses_main")
    expect(content).not.toContain("Please remember both constraints for later sessions")
  })

  test("dream records a maintenance report without deleting files", async () => {
    const root = project()
    const state = makeState(root)
    await writeMemory(state.memoryDeps, {
      reason: "seed",
      operation: { command: "create", path: "reference/one.md", description: "one", body: "one\n" },
    })
    const run = await dreamMaintenance(state.deps, { trigger: "manual", sessionID: "ses_main" })
    expect(run.status).toBe("merged")
    expect(run.summary).toContain("files: 1")
    expect(existsSync(join(memoryStores(state.memoryDeps)[0].repo, "reference/one.md"))).toBe(true)
  })
})
