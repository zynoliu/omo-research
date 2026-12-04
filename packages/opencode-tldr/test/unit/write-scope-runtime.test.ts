import { describe, expect, mock, test } from "bun:test"
import { existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig } from "../../src/config/defaults"
import { admitDagWriteNode, assertDagStartInput, validateDagWriteNode } from "../../src/dag-admission"
import { errorCode } from "../../src/errors"
import type { HostContextLike } from "../../src/host-types"
import { createLogger, type Logger } from "../../src/log"
import { childPermissions } from "../../src/permissions"
import { guardShell } from "../../src/shell"
import { writeJsonAtomic } from "../../src/storage/atomic"
import { createLayout, type Layout } from "../../src/storage/layout"
import {
  revokeWriteScopeAndCancelTasks,
  resumeTask,
  sendTask,
  spawnTask,
  taskOutput,
  TaskStore,
  type SpawnInternals,
  type TaskDeps,
} from "../../src/task"
import type { PluginConfig, WriteScopeRecord } from "../../src/types"
import { canonicalRoot } from "../../src/util/paths"
import { createWorktree } from "../../src/worktree"
import { guardWriteScopeTool, resolveShellScope, shellScopeForSession } from "../../src/write-guard"
import { createWriteScope, readWriteScope, writeScopePath } from "../../src/write-scope"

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

async function repo(): Promise<{ root: string; project: string }> {
  const root = mkdtempSync(join(tmpdir(), "omo-ws-runtime-"))
  const project = join(root, "project")
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, "tracked.txt"), "base\n")
  await git(project, ["init", "-b", "main"])
  await git(project, ["add", "-A"])
  await git(project, ["commit", "-m", "base"])
  return { root, project: canonicalRoot(project) }
}

type Call = { op: string; sessionID?: string; directory?: string; metadata?: any; permissions?: any }

function fakeHost(project: string) {
  const calls: Call[] = []
  const created: string[] = []
  const sessions = new Map<string, any>()
  let childSeq = 0
  let worktreeSeq = 0
  sessions.set("ses_main", {
    id: "ses_main",
    parentID: null,
    agent: "root",
    location: { directory: project },
    metadata: { tldr: { mode: "root" } },
  })
  const cwdOf = (id: string) => sessions.get(id)?.location?.directory
  const ctx: any = {
    location: { directory: project, project: { id: "prj_test", directory: project, canonical: project } },
    options: {},
    session: {
      create: async (input: any) => {
        const id = `ses_child_${++childSeq}`
        const session = {
          id,
          parentID: input.parentID,
          agent: input.agent,
          metadata: input.metadata,
          location: { directory: project },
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
        calls.push({ op: "prompt", sessionID: input.sessionID, directory: cwdOf(input.sessionID) })
      },
      move: async (input: { sessionID: string; directory: string }) => {
        calls.push({ op: "move", sessionID: input.sessionID, directory: input.directory })
        const session = sessions.get(input.sessionID)
        if (session) session.location = { directory: input.directory }
      },
      interrupt: async (input: { sessionID: string }) => {
        calls.push({ op: "interrupt", sessionID: input.sessionID })
      },
      update: async () => undefined,
      synthetic: async () => undefined,
      context: async () => [],
      list: async () => [...sessions.values()],
    },
    permission: { assert: async () => undefined },
    worktree: {
      create: async (input: { name?: string }) => {
        const name = `wt-${input.name ?? "scope"}-${++worktreeSeq}`
        const directory = join(project, "..", name)
        await git(project, ["worktree", "add", "-b", name, directory, "main"])
        const canonical = canonicalRoot(directory)
        created.push(canonical)
        calls.push({ op: "worktree", directory: canonical })
        return { directory: canonical }
      },
      remove: async () => undefined,
      list: async () => [
        { directory: project, type: "root" as const },
        ...created.map((directory) => ({ directory, type: "worktree" as const })),
      ],
    },
    event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
  }
  return { ctx: ctx as HostContextLike, calls, created, sessions }
}

type State = {
  config: PluginConfig
  layout: Layout
  log: Logger
  store: TaskStore
  ctx: HostContextLike
  calls: Call[]
  created: string[]
  sessions: Map<string, any>
  deps: TaskDeps
}

function state(project: string): State {
  const config = defaultConfig(project)
  config.limits.verificationCommands = [{ argv: ["bun", "test"] }]
  const layout = createLayout(project, config)
  const log = createLogger()
  const store = new TaskStore(layout, log)
  const host = fakeHost(project)
  const deps: TaskDeps = { ctx: host.ctx, layout, config, store, log }
  return { config, layout, log, store, ctx: host.ctx, calls: host.calls, created: host.created, sessions: host.sessions, deps }
}

async function makeScope(
  s: State,
  over: { runID?: string; nodeID?: string; maxTasks?: number; ttlMinutes?: number } = {},
): Promise<{ scope: WriteScopeRecord; worktree: string }> {
  const runID = over.runID ?? "run_1"
  const nodeID = over.nodeID ?? "node_1"
  const worktree = await createWorktree(s.deps, `${runID}-${nodeID}`)
  const scope = await createWriteScope(
    { ctx: s.ctx, layout: s.layout, config: s.config, log: s.log },
    {
      kind: "dag",
      runID,
      nodeID,
      parentSessionID: "ses_main",
      worktree,
      ...(over.maxTasks !== undefined ? { maxTasks: over.maxTasks } : {}),
      ...(over.ttlMinutes !== undefined ? { ttlMinutes: over.ttlMinutes } : {}),
    },
  )
  return { scope, worktree }
}

function internalsOf(scope: WriteScopeRecord, over: Partial<SpawnInternals> = {}): SpawnInternals {
  return {
    writeScopeRequired: true,
    writeScopeKind: "dag",
    writeScopeID: scope.id,
    runID: scope.runID,
    ...(scope.nodeID ? { nodeID: scope.nodeID } : {}),
    worktreePath: scope.worktree,
    ...over,
  }
}

function childSessionOf(scope: WriteScopeRecord, id = "ses_scoped"): any {
  return {
    id,
    parentID: "ses_main",
    location: { directory: scope.worktree },
    metadata: { tldr: { mode: "subagent", writeScopeID: scope.id, writeScopeWorktree: scope.worktree } },
  }
}

function codeOf(run: () => unknown): string {
  try {
    run()
    return "none"
  } catch (error) {
    return errorCode(error)
  }
}

function spawnInput(description = "scoped work") {
  return { agent: "executor", description, prompt: description }
}

describe("dag admission seam", () => {
  test("dag_start input carries no caller scope, root or worktree key", () => {
    for (const key of ["write", "writeScope", "writeScopeID", "allowedRoots", "roots", "worktree", "worktreePath"]) {
      const value = key === "allowedRoots" || key === "roots" ? [] : "x"
      expect(codeOf(() => assertDagStartInput({ definition: {}, [key]: value }))).toBe("E_DAG_WRITE_SCOPE_REQUIRED")
    }
    expect(
      codeOf(() => assertDagStartInput({ definition: { nodes: [{ id: "n1", allowedRoots: ["../outside"] }] } })),
    ).toBe("E_DAG_WRITE_SCOPE_REQUIRED")
    expect(
      codeOf(() => assertDagStartInput({ definition: { nodes: [{ id: "n1", writeScopeID: "scope_forged" }] } })),
    ).toBe("E_DAG_WRITE_SCOPE_REQUIRED")
    expect(codeOf(() => assertDagStartInput({ definition: {}, key: "k", wait: false }))).toBe("none")
  })

  test("a write node must declare worktree before any side effect", () => {
    expect(codeOf(() => validateDagWriteNode({ id: "n1", write: true }))).toBe("E_DAG_WRITE_SCOPE_REQUIRED")
    expect(codeOf(() => validateDagWriteNode({ id: "n1", write: true, worktree: false }))).toBe(
      "E_DAG_WRITE_SCOPE_REQUIRED",
    )
    expect(codeOf(() => validateDagWriteNode({ id: "n1" }))).toBe("none")
    expect(codeOf(() => validateDagWriteNode({ id: "n1", write: true, worktree: true }))).toBe("none")
  })

  test("A-WS.1: a write node without worktree creates no worktree, scope or task", async () => {
    const { project } = await repo()
    const s = state(project)
    await expect(
      admitDagWriteNode(s.deps, {
        runID: "run_1",
        node: { id: "node_1", write: true },
        spawn: spawnInput(),
        context: { sessionID: "ses_main" },
      }),
    ).rejects.toThrow("E_DAG_WRITE_SCOPE_REQUIRED")
    expect(s.store.list()).toHaveLength(0)
    expect(s.created).toHaveLength(0)
    expect(s.calls.filter((call) => call.op === "create")).toHaveLength(0)
    expect(readdirSync(s.layout.scopes).filter((name) => name.endsWith(".json"))).toHaveLength(0)
  })

  test("A-WS.2/3: admission binds a scope, consumes one task and moves the child before the prompt", async () => {
    const { project } = await repo()
    const s = state(project)
    const record = await admitDagWriteNode(s.deps, {
      runID: "run_1",
      node: { id: "node_1", write: true, worktree: true },
      spawn: spawnInput(),
      context: { sessionID: "ses_main" },
    })
    const scope = readWriteScope(s.layout, record.writeScopeID as string) as WriteScopeRecord
    expect(scope.status).toBe("active")
    expect(scope.usedTasks).toBe(1)
    expect(record.worktree).toBe(scope.worktree)
    const receipt = JSON.parse(readFileSync(join(s.layout.scopes, scope.id, "receipt.json"), "utf8"))
    expect(receipt).toMatchObject({ scopeID: scope.id, status: "active", usedTasks: 1, worktree: scope.worktree })

    const create = s.calls.find((call) => call.op === "create") as Call
    expect(create.metadata.tldr.writeScopeID).toBe(scope.id)
    expect(create.metadata.tldr.writeScopeWorktree).toBe(scope.worktree)
    const move = s.calls.findIndex((call) => call.op === "move")
    const prompt = s.calls.findIndex((call) => call.op === "prompt")
    expect(move).toBeGreaterThanOrEqual(0)
    expect(prompt).toBeGreaterThan(move)
    expect(s.calls[prompt].directory).toBe(scope.worktree)

    const child = childSessionOf(scope, record.childSessionID as string)
    await guardWriteScopeTool({ ctx: s.ctx, layout: s.layout, config: s.config, log: s.log }, child, {
      sessionID: child.id,
      tool: "write",
      input: { path: "inside.txt", content: "inside\n" },
    })
    writeFileSync(join(scope.worktree, "inside.txt"), "inside\n")
    expect(readFileSync(join(scope.worktree, "inside.txt"), "utf8")).toBe("inside\n")
    expect(existsSync(join(project, "inside.txt"))).toBe(false)
  })
})

describe("write scope runtime layers", () => {
  test("A-WS.4: guard and shell refuse escapes and leave the outside file untouched", async () => {
    const { project } = await repo()
    const s = state(project)
    const { scope, worktree } = await makeScope(s)
    const child = childSessionOf(scope)
    const deps = { ctx: s.ctx, layout: s.layout, config: s.config, log: s.log }
    const before = readFileSync(join(project, "tracked.txt"), "utf8")

    await expect(
      guardWriteScopeTool(deps, child, { sessionID: child.id, tool: "write", input: { path: "../project/tracked.txt" } }),
    ).rejects.toThrow("E_WRITE_SCOPE_PATH")
    symlinkSync(project, join(worktree, "escape"))
    await expect(
      guardWriteScopeTool(deps, child, { sessionID: child.id, tool: "edit", input: { filePath: "escape/tracked.txt" } }),
    ).rejects.toThrow("E_WRITE_SCOPE_PATH")
    await expect(
      guardWriteScopeTool(deps, child, { sessionID: child.id, tool: "patch", input: {} }),
    ).rejects.toThrow("E_WRITE_SCOPE_PATH")
    await expect(
      guardWriteScopeTool(deps, child, {
        sessionID: child.id,
        tool: "patch",
        input: { patchText: "*** Update File: ../project/tracked.txt\n" },
      }),
    ).rejects.toThrow("E_WRITE_SCOPE_PATH")
    expect(readFileSync(join(project, "tracked.txt"), "utf8")).toBe(before)

    await guardWriteScopeTool(deps, child, {
      sessionID: child.id,
      tool: "patch",
      input: { patchText: "*** Add File: added.txt\n+++ b/second.txt\n" },
    })

    const shellScope = shellScopeForSession(
      deps,
      child,
      { writeScopeID: scope.id, writeScopeWorktree: worktree },
      { directory: project, agent: "executor", mode: "subagent" },
    )
    expect(shellScope).toEqual({ root: worktree, worktree, profile: "write" })
    const shell = (command: string, workdir?: string) =>
      guardShell({
        command,
        root: shellScope.root,
        worktree: shellScope.worktree,
        ...(workdir ? { workdir } : {}),
        profile: shellScope.profile,
        verificationCommands: s.config.limits.verificationCommands,
      })
    expect(shell("cat ../project/tracked.txt")).toMatchObject({ ok: false, code: "E_SHELL_POLICY" })
    expect(shell("cat /etc/passwd")).toMatchObject({ ok: false, code: "E_SHELL_POLICY" })
    expect(shell("cat tracked.txt", "../project")).toMatchObject({ ok: false, code: "E_SHELL_POLICY" })
    expect(shell("bun test")).toEqual({ ok: true })
    expect(shell("bun run build")).toEqual({ ok: true })
    expect(shell("bun x left-pad")).toEqual({ ok: true })
    expect(shell("bun test extra")).toEqual({ ok: true })
    expect(shell("mkdir inside")).toEqual({ ok: true })
    expect(resolveShellScope({ meta: {}, directory: project, agent: "root", mode: "root" })).toEqual({
      root: project,
      worktree: project,
      profile: "write",
    })
    expect(resolveShellScope({ meta: {}, directory: project, agent: "root", mode: "plan" })).toEqual({
      root: project,
      worktree: project,
      profile: "read-only",
    })
  })

  test("A-WS.5/6/9: cross-project, expired and exhausted scopes never spawn", async () => {
    const { project } = await repo()
    const s = state(project)
    const foreign = await makeScope(s, { runID: "run_foreign", nodeID: "node_foreign" })
    writeJsonAtomic(writeScopePath(s.layout, foreign.scope.id), { ...foreign.scope, projectRoot: "/some/other/project" })
    await expect(
      spawnTask(s.deps, spawnInput("cross project"), { sessionID: "ses_main" }, internalsOf(foreign.scope)),
    ).rejects.toThrow("E_WRITE_SCOPE")

    const run = await makeScope(s, { runID: "run_cross", nodeID: "node_cross" })
    await expect(
      spawnTask(s.deps, spawnInput("cross run"), { sessionID: "ses_main" }, internalsOf(run.scope, { runID: "run_other" })),
    ).rejects.toThrow("E_WRITE_SCOPE")
    expect(s.store.list()).toHaveLength(0)

    const ttl = await makeScope(s, { runID: "run_ttl", nodeID: "node_ttl", ttlMinutes: 1 })
    writeJsonAtomic(writeScopePath(s.layout, ttl.scope.id), {
      ...ttl.scope,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    })
    await expect(
      spawnTask(s.deps, spawnInput("expired"), { sessionID: "ses_main" }, internalsOf(ttl.scope)),
    ).rejects.toThrow("E_WRITE_SCOPE_EXPIRED")
    expect(readWriteScope(s.layout, ttl.scope.id)?.status).toBe("expired")
    expect(s.store.list()).toHaveLength(0)

    const capped = await makeScope(s, { runID: "run_cap", nodeID: "node_cap", maxTasks: 1 })
    await spawnTask(s.deps, spawnInput("first"), { sessionID: "ses_main" }, internalsOf(capped.scope))
    await expect(
      spawnTask(s.deps, spawnInput("second"), { sessionID: "ses_main" }, internalsOf(capped.scope)),
    ).rejects.toThrow("E_WRITE_SCOPE")
    expect(readWriteScope(s.layout, capped.scope.id)?.usedTasks).toBe(1)
    expect(s.store.list()).toHaveLength(1)
  })

  test("A-WS.7: revoke interrupts the running child, keeps the worktree and the receipt", async () => {
    const { project } = await repo()
    const s = state(project)
    const { scope, worktree } = await makeScope(s, { runID: "run_revoke", nodeID: "node_revoke" })
    const record = await spawnTask(s.deps, spawnInput("running"), { sessionID: "ses_main" }, internalsOf(scope))
    expect(record.status).toBe("running")

    const result = await revokeWriteScopeAndCancelTasks(s.deps, scope.id, "user cancel")
    expect(result.scope.status).toBe("revoked")
    expect(result.cancelled).toEqual([record.id])
    expect(s.store.read(record.id)?.status).toBe("cancelled")
    expect(s.calls.some((call) => call.op === "interrupt" && call.sessionID === record.childSessionID)).toBe(true)
    expect(existsSync(worktree)).toBe(true)
    const receipt = JSON.parse(readFileSync(join(s.layout.scopes, scope.id, "receipt.json"), "utf8"))
    expect(receipt).toMatchObject({ status: "revoked", reason: "user cancel" })
  })

  test("scope binding rejects another parent, cwd or worktree", async () => {
    const { project } = await repo()
    const s = state(project)
    const { scope } = await makeScope(s)
    const deps = { ctx: s.ctx, layout: s.layout, config: s.config, log: s.log }
    const child = childSessionOf(scope)
    const otherParent = { ...child, parentID: "ses_other" }
    await expect(
      guardWriteScopeTool(deps, otherParent, { sessionID: child.id, tool: "write", input: { path: "inside.txt" } }),
    ).rejects.toThrow("E_WRITE_SCOPE")
    const wrongCwd = { ...child, location: { directory: project } }
    await expect(
      guardWriteScopeTool(deps, wrongCwd, { sessionID: child.id, tool: "write", input: { path: "inside.txt" } }),
    ).rejects.toThrow("E_WRITE_SCOPE")
    const missingCwd = { ...child, location: undefined }
    await expect(
      guardWriteScopeTool(deps, missingCwd, { sessionID: child.id, tool: "write", input: { path: "inside.txt" } }),
    ).rejects.toThrow("E_WRITE_SCOPE")
    const otherWorktree = {
      ...child,
      metadata: { tldr: { ...child.metadata.tldr, writeScopeWorktree: project } },
    }
    await expect(
      guardWriteScopeTool(deps, otherWorktree, { sessionID: child.id, tool: "write", input: { path: "inside.txt" } }),
    ).rejects.toThrow("E_WRITE_SCOPE")
  })

  test("A-WS.8/11: a child cannot create a scope and the control plane stays unreachable", async () => {
    const { project } = await repo()
    const s = state(project)
    const { scope, worktree } = await makeScope(s)
    s.sessions.set("ses_child", { id: "ses_child", parentID: "ses_main", location: { directory: worktree } })
    s.sessions.set("ses_sub", { id: "ses_sub", metadata: { tldr: { mode: "subagent" } } })
    for (const parentSessionID of ["ses_child", "ses_sub"]) {
      await expect(
        createWriteScope(
          { ctx: s.ctx, layout: s.layout, config: s.config, log: s.log },
          { kind: "dag", runID: "run_child", nodeID: "node_child", parentSessionID, worktree },
        ),
      ).rejects.toThrow("E_PERMISSION_DENIED")
    }

    const child = childSessionOf(scope)
    const deps = { ctx: s.ctx, layout: s.layout, config: s.config, log: s.log }
    await expect(
      guardWriteScopeTool(deps, child, {
        sessionID: child.id,
        tool: "write",
        input: { path: join(s.layout.scopes, `${scope.id}.json`) },
      }),
    ).rejects.toThrow("E_PERMISSION_DENIED")
    await expect(
      guardWriteScopeTool(deps, child, {
        sessionID: child.id,
        tool: "write",
        input: { path: "../project/.tldr/scopes/pwn.json" },
      }),
    ).rejects.toThrow("E_PERMISSION_DENIED")
  })

  test("A-WS.8: no scope tool is registered and the task input has no caller scope field", async () => {
    mock.module("effect", () => {
      const Schema = new Proxy(
        {},
        {
          get: (_target, property) => {
            if (property === "Struct") return (fields: Record<string, unknown>) => ({ fields })
            return () => ({})
          },
        },
      )
      return { Schema }
    })
    const { registerTools } = await import("../../src/tools")
    const project = canonicalRoot(mkdtempSync(join(tmpdir(), "omo-ws-surface-")))
    const s = state(project)
    const tools: Array<{ name: string; input?: { fields?: Record<string, unknown> } }> = []
    registerTools(
      { add: (tool) => tools.push(tool as (typeof tools)[number]) },
      {
        ctx: s.ctx,
        layout: s.layout,
        config: s.config,
        store: s.store,
        log: s.log,
        bootEpoch: "boot_test",
        sources: [],
        files: {},
      },
    )
    const names = tools.map((tool) => tool.name)
    expect(names).toContain("task")
    expect(names).not.toContain("write_scope_create")
    expect(names.filter((name) => name.includes("scope"))).toHaveLength(0)
    const fields = Object.keys(tools.find((tool) => tool.name === "task")?.input?.fields ?? {})
    expect(fields).toContain("description")
    expect(fields).toContain("worktree")
    for (const key of ["writeScope", "writeScopeID", "allowedRoots", "roots", "worktreePath"])
      expect(fields).not.toContain(key)
  })

  test("A-WS.10: the plan gate still refuses an unscoped write spawn; a scope spawn succeeds", async () => {
    const { project } = await repo()
    const s = state(project)
    s.sessions.get("ses_main")!.metadata = { tldr: { mode: "plan" } }
    await expect(spawnTask(s.deps, spawnInput("unscoped"), { sessionID: "ses_main" })).rejects.toThrow(
      "E_PLAN_NOT_APPROVED",
    )
    expect(s.store.list()).toHaveLength(0)
    expect(s.calls.filter((call) => call.op === "create")).toHaveLength(0)

    s.sessions.get("ses_main")!.metadata = { tldr: { mode: "root" } }
    const { scope } = await makeScope(s, { runID: "run_gate", nodeID: "node_gate" })
    const record = await spawnTask(s.deps, spawnInput("scoped"), { sessionID: "ses_main" }, internalsOf(scope))
    expect(record.writeScopeID).toBe(scope.id)
    expect(record.status).toBe("running")
  })

  test("scoped child permissions allow worktree relative/absolute paths and deny the project/control plane", async () => {
    const { project } = await repo()
    const s = state(project)
    const worktree = await createWorktree(s.deps, "permissions")
    const rules = childPermissions(
      [{ action: "*", resource: "*", effect: "allow" }],
      s.layout,
      "root",
      undefined,
      undefined,
      worktree,
      s.ctx.location.directory,
    )
    const denyAll = rules.findIndex((rule) => rule.action === "edit" && rule.resource === "*" && rule.effect === "deny")
    const allowGlob = rules.findIndex(
      (rule) => rule.action === "edit" && rule.resource === `${worktree}/*` && rule.effect === "allow",
    )
    const allowRoot = rules.findIndex(
      (rule) => rule.action === "edit" && rule.resource === worktree && rule.effect === "allow",
    )
    const allowAny = rules.findIndex((rule) => rule.action === "edit" && rule.resource === "*" && rule.effect === "allow")
    const allowDeep = rules.findIndex((rule) => rule.action === "edit" && rule.resource === "**" && rule.effect === "allow")
    expect(denyAll).toBeGreaterThanOrEqual(0)
    expect(allowGlob).toBeGreaterThan(denyAll)
    expect(allowRoot).toBeGreaterThan(allowGlob)
    expect(allowAny).toBeGreaterThan(allowRoot)
    expect(allowDeep).toBeGreaterThan(allowAny)
    expect(rules).toContainEqual({ action: "edit", resource: `${s.layout.project}/*`, effect: "deny" })
    expect(rules).toContainEqual({ action: "edit", resource: `${s.layout.scopes}/*`, effect: "deny" })
    expect(rules.at(-1)).toMatchObject({ action: "edit", effect: "deny" })

    const unscoped = childPermissions([], s.layout, "root")
    expect(unscoped.some((rule) => rule.resource === worktree || rule.resource === `${worktree}/*`)).toBe(false)
  })

  test("send and resume refuse a revoked scope before prompting", async () => {
    const { project } = await repo()
    const s = state(project)
    const { scope } = await makeScope(s, { runID: "run_send", nodeID: "node_send" })
    const record = await spawnTask(s.deps, spawnInput("send"), { sessionID: "ses_main" }, internalsOf(scope))
    await revokeWriteScopeAndCancelTasks(s.deps, scope.id, "stop")
    const prompts = s.calls.filter((call) => call.op === "prompt").length

    await expect(sendTask(s.deps, record.id, "again")).rejects.toThrow("E_WRITE_SCOPE")
    await expect(resumeTask(s.deps, record.id, "again")).rejects.toThrow("E_WRITE_SCOPE")
    expect(s.calls.filter((call) => call.op === "prompt")).toHaveLength(prompts)
    expect((await taskOutput(s.deps, record.id)).writeScopeID).toBe(scope.id)
  })
})
