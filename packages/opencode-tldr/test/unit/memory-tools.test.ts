import { describe, expect, mock, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig } from "../../src/config/defaults"
import { errorCode } from "../../src/errors"
import type { HostContextLike } from "../../src/host-types"
import { createLogger } from "../../src/log"
import { createLayout } from "../../src/storage/layout"
import { autoRecall } from "../../src/memory/recall"
import { writeMemory } from "../../src/memory/repo"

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

const { registerMemoryTools } = await import("../../src/memory/tools")

const FAKE_KEY = `sk-${"proj"}-${"x".repeat(24)}`

type Tool = { name: string; execute: (input: any, context: any) => Promise<any> }

function setup(enabled = true) {
  const root = mkdtempSync(join(tmpdir(), "omo-memory-tools-"))
  const config = defaultConfig(root)
  config.limits.verificationCommands = [{ argv: ["bun", "test"] }]
  config.memory.enabled = enabled
  config.memory.userDir = join(root, "user-memory")
  config.memory.recall.enabled = true
  const layout = createLayout(root, config)
  const log = createLogger()
  const sessions = new Map<string, any>([
    ["ses_main", { id: "ses_main", parentID: null, agent: "root", location: { directory: root }, metadata: { tldr: { mode: "root" } } }],
    ["ses_child", { id: "ses_child", parentID: "ses_main", agent: "executor", location: { directory: root }, metadata: { tldr: { mode: "subagent" } } }],
  ])
  const ctx = {
    location: { directory: root, project: { id: "prj_tools", directory: root, canonical: root } },
    options: {},
    session: { get: async ({ sessionID }: { sessionID: string }) => sessions.get(sessionID) },
    permission: { assert: async () => undefined },
    event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
  } as unknown as HostContextLike
  const tools: Tool[] = []
  registerMemoryTools({ add: (tool) => tools.push(tool as Tool) }, { ctx, layout, config, log })
  return { root, config, layout, log, ctx, tools }
}

function toolOf(tools: Tool[], name: string): Tool {
  const found = tools.find((tool) => tool.name === name)
  if (!found) throw new Error(`missing tool ${name}`)
  return found
}

function codeOf(run: () => Promise<unknown>): Promise<string> {
  return run().then(
    () => "none",
    (error) => errorCode(error),
  )
}

describe("memory tool surface", () => {
  test("registers exactly the main-only memory tools and refuses a child session", async () => {
    const state = setup()
    expect(state.tools.map((tool) => tool.name).sort()).toEqual([
      "memory",
      "memory_apply_patch",
      "memory_read",
      "memory_search",
      "memory_status",
    ])
    expect(
      await codeOf(() =>
        toolOf(state.tools, "memory_status").execute({}, { sessionID: "ses_child" }),
      ),
    ).toBe("E_PERMISSION_DENIED")
  })

  test("create, search, read and status round-trip through registered handlers", async () => {
    const state = setup()
    const created = await toolOf(state.tools, "memory").execute(
      {
        command: "create",
        reason: "remember the test command",
        file_path: "reference/projects/test-command.md",
        description: "The project test command is bun test",
        file_text: "Run bun test from packages/opencode-tldr.\n",
      },
      { sessionID: "ses_main" },
    )
    expect(created.output.commit).toMatch(/^[0-9a-f]{40}$/)
    const search = await toolOf(state.tools, "memory_search").execute(
      { query: "bun test" },
      { sessionID: "ses_main" },
    )
    expect(search.output.results[0].path).toBe("reference/projects/test-command.md")
    const read = await toolOf(state.tools, "memory_read").execute(
      { path: "reference/projects/test-command.md" },
      { sessionID: "ses_main" },
    )
    expect(read.output.text).toContain("Run bun test")
    const status = await toolOf(state.tools, "memory_status").execute({}, { sessionID: "ses_main" })
    expect(status.output.stores[0].files.length).toBe(1)
    expect(status.output.compile.diagnostics).toEqual([])
  })

  test("apply_patch commits multiple operations and rejects a secret", async () => {
    const state = setup()
    const patch = await toolOf(state.tools, "memory_apply_patch").execute(
      {
        reason: "two notes",
        patch: JSON.stringify([
          { op: "create", path: "reference/one.md", description: "one", body: "one\n" },
          { op: "create", path: "reference/two.md", description: "two", body: "two\n" },
        ]),
      },
      { sessionID: "ses_main" },
    )
    expect(patch.output.affectedPaths).toEqual(["reference/one.md", "reference/two.md"])
    expect(
      await codeOf(() =>
        toolOf(state.tools, "memory_apply_patch").execute(
          {
            reason: "secret",
            patch: JSON.stringify([{ op: "create", path: "reference/secret.md", description: "secret", body: FAKE_KEY }]),
          },
          { sessionID: "ses_main" },
        ),
      ),
    ).toBe("E_MEMORY_SECRET")
    expect(
      await codeOf(() =>
        toolOf(state.tools, "memory").execute(
          {
            command: "create",
            scope: "none",
            reason: "none",
            file_path: "reference/none.md",
            description: "none",
            file_text: "none\n",
          },
          { sessionID: "ses_main" },
        ),
      ),
    ).toBe("E_MEMORY_DISABLED")
  })
})

describe("auto recall", () => {
  test("injects one gated note, records the ledger and never repeats the path", async () => {
    const state = setup()
    await writeMemory(
      { layout: state.layout, config: state.config, log: state.log },
      {
        reason: "seed",
        operation: {
          command: "create",
          path: "reference/projects/tooling.md",
          description: "The project test runner is bun test",
          body: "Use bun test in packages/opencode-tldr.\n",
        },
      },
    )
    const first = await autoRecall(
      { layout: state.layout, config: state.config, log: state.log },
      { sessionID: "ses_main", text: "How do I run the bun test suite here?" },
    )
    expect(first?.paths).toEqual(["reference/projects/tooling.md"])
    expect(first?.block).toContain("<recalled-memory")
    expect(first?.block).toContain("not the user's approval")
    const second = await autoRecall(
      { layout: state.layout, config: state.config, log: state.log },
      { sessionID: "ses_main", text: "How do I run the bun test suite here?" },
    )
    expect(second).toBeUndefined()
  })

  test("auto recall works for Chinese prompts", async () => {
    const state = setup()
    await writeMemory(
      { layout: state.layout, config: state.config, log: state.log },
      {
        reason: "seed chinese",
        operation: {
          command: "create",
          path: "reference/projects/zh.md",
          description: "项目测试命令是 bun test",
          body: "在 packages/opencode-tldr 运行 bun test。\n",
        },
      },
    )
    const recalled = await autoRecall(
      { layout: state.layout, config: state.config, log: state.log },
      { sessionID: "ses_main", text: "项目用什么测试命令？" },
    )
    expect(recalled?.paths).toContain("reference/projects/zh.md")
    expect(recalled?.block).toContain("<recalled-memory")
  })

  test("blocks second-person or imperative descriptions and command prompts", async () => {
    const state = setup()
    await writeMemory(
      { layout: state.layout, config: state.config, log: state.log },
      {
        reason: "seed",
        operation: {
          command: "create",
          path: "reference/projects/instruction.md",
          description: "You must run the release script before merging",
          body: "Release script details.\n",
        },
      },
    )
    expect(
      await autoRecall(
        { layout: state.layout, config: state.config, log: state.log },
        { sessionID: "ses_main", text: "release script merging" },
      ),
    ).toBeUndefined()
    expect(
      await autoRecall(
        { layout: state.layout, config: state.config, log: state.log },
        { sessionID: "ses_main", text: "/memory-search release" },
      ),
    ).toBeUndefined()
  })
})
