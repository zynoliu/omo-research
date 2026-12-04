import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultAgents, defaultConfig } from "../../src/config/defaults"
import { childPermissions } from "../../src/permissions"
import { resolveRoute } from "../../src/router"
import { shellProfile } from "../../src/write-guard"
import { guardShell } from "../../src/shell"
import { guardDocsWriteTool, isDocsWriteTarget } from "../../src/docs"
import { createLayout } from "../../src/storage/layout"
import { createLogger } from "../../src/log"
import { TaskStore, spawnTask } from "../../src/task"
import { mergeWorktree } from "../../src/worktree"
import { CONTROL_TOOLS, runContextHook, type ContextEvent } from "../../src/context"
import type { HostContextLike } from "../../src/host-types"

function project() {
  const root = mkdtempSync(join(tmpdir(), "omo-docs-"))
  const layout = createLayout(root, defaultConfig(root))
  return { root, layout, config: defaultConfig(root), log: createLogger() }
}

function session(root: string, agent = "docs") {
  return { id: "ses_docs", parentID: "ses_main", agent, location: { directory: root } }
}

describe("docs agent profile", () => {
  test("is a phase 3 subagent with a docs-only edit allowlist", () => {
    const profile = defaultAgents.docs
    expect(profile.mode).toBe("subagent")
    expect(profile.phase).toBe(3)
    expect(profile.tools?.allow).toContain("write")
    expect(profile.tools?.deny).toEqual(expect.arrayContaining(["task", "subagent", "browser"]))
    const rules = profile.permissions
    const denyAll = rules.findIndex((rule) => rule.action === "edit" && rule.resource === "*" && rule.effect === "deny")
    const allowDocs = rules.findIndex((rule) => rule.action === "edit" && rule.resource === "docs/**")
    expect(denyAll).toBeGreaterThanOrEqual(0)
    expect(allowDocs).toBeGreaterThan(denyAll)
    for (const file of ["README.md", "CHANGELOG.md", "AGENTS.md"]) {
      expect(rules).toContainEqual({ action: "edit", resource: file, effect: "allow" })
    }
  })

  test("child permissions keep the docs allowlist ahead of control-plane deny", () => {
    const { layout } = project()
    const rules = childPermissions(defaultAgents.docs.permissions, layout, "execute")
    const denyAll = rules.findIndex((rule) => rule.action === "edit" && rule.resource === "*" && rule.effect === "deny")
    const allowDocs = rules.findIndex((rule) => rule.action === "edit" && rule.resource === "docs/**")
    const control = rules.findIndex((rule) => rule.action === "edit" && rule.resource === ".tldr/tasks/*")
    expect(denyAll).toBeGreaterThanOrEqual(0)
    expect(allowDocs).toBeGreaterThan(denyAll)
    expect(control).toBeGreaterThan(allowDocs)
  })

  test("docs routes to the configured writing category and can be disabled", () => {
    const { config } = project()
    const resolved = resolveRoute({ agent: "docs" }, config)
    expect(resolved.category?.id).toBe("writing")
    expect(resolved.writeCapable).toBe(true)
    config.docs.enabled = false
    expect(() => resolveRoute({ agent: "docs" }, config)).toThrow("E_ROUTE_NO_TARGET")
  })

  test("docs child sees no task or subagent tool", async () => {
    const { root, layout } = project()
    const ctx = {
      location: { directory: root, project: { id: "p", directory: root, canonical: root } },
      session: {
        get: async ({ sessionID }: { sessionID: string }) => ({
          id: sessionID,
          parentID: "ses_main",
          agent: "docs",
          metadata: { tldr: { mode: "subagent", category: "writing" } },
        }),
      },
      permission: { assert: async () => undefined },
      event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
    } as unknown as HostContextLike
    const event: ContextEvent = {
      sessionID: "ses_docs",
      agent: "docs",
      system: [],
      tools: { read: {}, write: {}, edit: {}, shell: {}, task: {}, subagent: {}, browser: {}, question: {}, execute: {} },
      messages: [],
      options: {},
    }
    await runContextHook(ctx, createLogger(), event, CONTROL_TOOLS, defaultAgents)
    expect(Object.keys(event.tools).sort()).toEqual(["edit", "read", "shell", "write"])
    expect(layout.project).toBeTruthy()
  })
})

describe("docs worktree and shell", () => {
  test("spawns a docs task in a worktree, moves the child and merges its docs diff", async () => {
    const root = mkdtempSync(join(tmpdir(), "omo-docs-wt-"))
    const projectRoot = join(root, "project")
    mkdirSync(projectRoot, { recursive: true })
    writeFileSync(join(projectRoot, "tracked.txt"), "base\n")
    for (const args of [["git", "init", "-b", "main"], ["git", "add", "-A"], ["git", "commit", "-m", "base"]]) {
      const proc = Bun.spawn(args, {
        cwd: projectRoot,
        stdout: "ignore",
        stderr: "pipe",
        env: {
          ...(process.env as Record<string, string>),
          GIT_AUTHOR_NAME: "omo test",
          GIT_AUTHOR_EMAIL: "omo-test@example.invalid",
          GIT_COMMITTER_NAME: "omo test",
          GIT_COMMITTER_EMAIL: "omo-test@example.invalid",
        },
      })
      if ((await proc.exited) !== 0) throw new Error(`${args.join(" ")} failed`)
    }
    const config = defaultConfig(projectRoot)
    const layout = createLayout(projectRoot, config)
    const log = createLogger()
    const store = new TaskStore(layout, log)
    const calls: Array<{ op: string; directory?: string }> = []
    const ctx = {
      location: { directory: projectRoot, project: { id: "p", directory: projectRoot, canonical: projectRoot } },
      session: {
        get: async ({ sessionID }: { sessionID: string }) =>
          sessionID === "ses_main"
            ? { id: sessionID, metadata: { tldr: { mode: "execute" } } }
            : { id: sessionID, parentID: "ses_main", metadata: { tldr: { mode: "subagent" } } },
        create: async () => {
          calls.push({ op: "create" })
          return { id: "ses_child", parentID: "ses_main", location: { directory: projectRoot } }
        },
        prompt: async () => {
          calls.push({ op: "prompt" })
        },
        move: async (input: { directory: string }) => {
          calls.push({ op: "move", directory: input.directory })
        },
        update: async () => undefined,
      },
      permission: { assert: async () => undefined },
      worktree: {
        create: async (input: { name?: string }) => {
          const directory = join(root, input.name ?? "wt")
          const proc = Bun.spawn(["git", "worktree", "add", "-b", input.name ?? "wt", directory, "main"], {
            cwd: projectRoot,
            stdout: "ignore",
            stderr: "pipe",
          })
          if ((await proc.exited) !== 0) throw new Error("git worktree add failed")
          return { directory }
        },
      },
      event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
    } as unknown as HostContextLike
    const record = await spawnTask(
      { ctx, layout, config, store, log },
      { agent: "docs", category: "writing", description: "docs task", prompt: "write docs", worktree: true },
      { sessionID: "ses_main" },
    )
    expect(record.agent).toBe("docs")
    expect(record.category).toBe("writing")
    expect(record.worktree).toBeTruthy()
    const move = calls.find((call) => call.op === "move")
    expect(move?.directory).toBe(record.worktree)
    expect(store.read(record.id)?.status).toBe("running")
    mkdirSync(join(record.worktree as string, "docs"), { recursive: true })
    writeFileSync(join(record.worktree as string, "docs", "guide.md"), "# guide\n")
    await mergeWorktree({ ctx, layout, log }, record.worktree as string, "merge docs worktree")
    expect(existsSync(join(projectRoot, "docs", "guide.md"))).toBe(true)
  })

  test("spawnTask refuses a docs task without a worktree", async () => {
    const { root, layout, config, log } = project()
    const calls: string[] = []
    const ctx = {
      location: { directory: root, project: { id: "p", directory: root, canonical: root } },
      session: {
        get: async () => ({ id: "ses_main", metadata: { tldr: { mode: "execute" } } }),
        create: async () => {
          calls.push("create")
          return { id: "ses_child" }
        },
        prompt: async () => {
          calls.push("prompt")
        },
      },
      permission: { assert: async () => undefined },
      event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
    } as unknown as HostContextLike
    const store = new TaskStore(layout, log)
    await expect(
      spawnTask({ ctx, layout, config, store, log }, { agent: "docs", description: "docs", prompt: "docs" }, { sessionID: "ses_main" }),
    ).rejects.toThrow("E_DOCS_WORKTREE_REQUIRED")
    expect(calls).toHaveLength(0)
    expect(store.list()).toHaveLength(0)
  })

  test("docs shell uses verify, not the executor write profile", () => {
    expect(shellProfile("docs", "execute")).toBe("verify")
    const { root } = project()
    writeFileSync(join(root, "README.md"), "hello\n")
    const verificationCommands = [{ argv: ["cat", "README.md"] }]
    expect(guardShell({ command: "cat README.md", root, profile: "verify", verificationCommands }).ok).toBe(true)
    expect(guardShell({ command: "git status", root, profile: "verify", verificationCommands }).ok).toBe(true)
    expect(guardShell({ command: "bun run build", root, profile: "verify", verificationCommands })).toMatchObject({
      ok: false,
      code: "E_SHELL_POLICY",
    })
    expect(guardShell({ command: "mkdir docs", root, profile: "verify", verificationCommands })).toMatchObject({
      ok: false,
      code: "E_SHELL_POLICY",
    })
  })
})

describe("docs write boundary", () => {
  test("accepts docs markdown and rejects source, control plane and symlink escapes", async () => {
    const { root, layout, config, log } = project()
    mkdirSync(join(root, "docs"), { recursive: true })
    mkdirSync(join(root, "src"), { recursive: true })
    mkdirSync(join(root, ".tldr", "tasks"), { recursive: true })
    writeFileSync(join(root, "src", "index.ts"), "export {}\n")
    writeFileSync(join(root, "README.md"), "readme\n")
    symlinkSync(join(root, "src"), join(root, "docs", "link"))
    const docsSession = session(root)
    const deps = { ctx: {} as HostContextLike, layout, config, log }
    const guard = (tool: string, input: Record<string, unknown>) =>
      guardDocsWriteTool(deps, docsSession as never, { agent: "docs", tool, input })

    await expect(guard("write", { path: "docs/guide.md" })).resolves.toBeUndefined()
    await expect(guard("write", { path: "README.md" })).resolves.toBeUndefined()
    await expect(guard("write", { path: "src/index.ts" })).rejects.toThrow("E_PERMISSION_DENIED")
    await expect(guard("write", { path: ".tldr/tasks/escape.json" })).rejects.toThrow("E_PERMISSION_DENIED")
    await expect(guard("write", { path: "docs/link/escape.ts" })).rejects.toThrow("E_PERMISSION_DENIED")
    await expect(guard("write", { content: "no target" })).rejects.toThrow("E_PERMISSION_DENIED")
    await expect(guardDocsWriteTool(deps, session(root, "executor") as never, { agent: "executor", tool: "write", input: { path: "src/index.ts" } })).resolves.toBeUndefined()
    expect(isDocsWriteTarget(root, "docs/nested/page.md")).toBe(true)
    expect(isDocsWriteTarget(root, "docs/link/page.md")).toBe(false)
  })
})
