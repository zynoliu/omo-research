import { describe, expect, mock, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig } from "../../src/config/defaults"
import { DagStore } from "../../src/dag/store"
import { DagScheduler } from "../../src/dag/scheduler"
import { errorCode } from "../../src/errors"
import type { HostContextLike } from "../../src/host-types"
import { createLogger } from "../../src/log"
import { createLayout } from "../../src/storage/layout"
import { TaskStore } from "../../src/task"
import { isControlPath } from "../../src/permissions"
import { canonicalRoot } from "../../src/util/paths"

mock.module("effect", () => {
  const Schema = new Proxy(
    {},
    {
      get: (_target, property) => {
        if (property === "Struct") return (fields: Record<string, unknown>) => ({ fields })
        if (property === "Array") return (item: unknown) => ({ item })
        return () => ({})
      },
    },
  )
  return { Schema }
})

const { registerDagTools } = await import("../../src/dag/tools")

type Tool = { name: string; input?: { fields?: Record<string, unknown> }; execute: (input: any, context: any) => Promise<any> }

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "omo-dag-tools-"))
  writeFileSync(join(root, "tracked.txt"), "base\n")
  const gitRun = async (args: string[]) => {
    const proc = Bun.spawn(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" })
    await proc.exited
  }
  await gitRun(["init", "-b", "main"])
  await gitRun(["add", "-A"])
  await gitRun(["-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-m", "base"])
  const config = defaultConfig(root)
  config.limits.verificationCommands = [{ argv: ["bun", "test"] }]
  config.dag.enabled = true
  const layout = createLayout(root, config)
  const log = createLogger()
  const store = new TaskStore(layout, log)
  const sessions = new Map<string, any>([
    ["ses_main", { id: "ses_main", parentID: null, agent: "root", location: { directory: root }, metadata: { tldr: { mode: "root" } } }],
    ["ses_child", { id: "ses_child", parentID: "ses_main", agent: "executor", location: { directory: root }, metadata: { tldr: { mode: "subagent" } } }],
  ])
  let seq = 0
  const ctx: any = {
    location: { directory: root, project: { id: "prj_tools", directory: root, canonical: canonicalRoot(root) } },
    options: {},
    session: {
      create: async (input: any) => {
        const id = `ses_spawn_${++seq}`
        sessions.set(id, { id, parentID: input.parentID, agent: input.agent, metadata: input.metadata, location: { directory: root } })
        return sessions.get(id)
      },
      get: async ({ sessionID }: { sessionID: string }) => sessions.get(sessionID),
      prompt: async () => undefined,
      move: async () => undefined,
      interrupt: async () => undefined,
      update: async () => undefined,
      synthetic: async () => undefined,
      context: async () => [],
      list: async () => [...sessions.values()],
    },
    permission: { assert: async () => undefined },
    worktree: { create: async () => ({ directory: join(root, "..", "unused") }), remove: async () => undefined, list: async () => [] },
    event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
  }
  const dag = new DagStore({ layout, config, log })
  const scheduler = new DagScheduler({ ctx: ctx as HostContextLike, layout, config, store, dag, log, bootEpoch: "boot_tools" })
  const tools: Tool[] = []
  registerDagTools({ add: (tool) => tools.push(tool as Tool) }, { ctx: ctx as HostContextLike, layout, config, store, scheduler, log })
  return { root, config, layout, log, store, ctx, dag, scheduler, tools }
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

describe("dag tool surface", () => {
  test("registers dag tools without caller scope or root inputs and refuses child sessions", async () => {
    const state = await setup()
    expect(state.tools.map((tool) => tool.name).sort()).toEqual([
      "dag_amend", "dag_cancel", "dag_list", "dag_node_output", "dag_pause", "dag_resume", "dag_retry", "dag_send", "dag_start", "dag_status",
    ])
    const fields = Object.keys(toolOf(state.tools, "dag_start").input?.fields ?? {})
    for (const forbidden of ["write", "writeScope", "writeScopeID", "allowedRoots", "roots", "worktree", "worktreePath"]) {
      expect(fields).not.toContain(forbidden)
    }
    expect(await codeOf(() => toolOf(state.tools, "dag_status").execute({ runID: "x" }, { sessionID: "ses_child" }))).toBe("E_PERMISSION_DENIED")
    expect(await codeOf(() => toolOf(state.tools, "dag_start").execute({
      definition: { schemaVersion: 1, name: "x", nodes: [{ id: "a", category: "quick", prompt: "x", dependsOn: [], write: true }] },
    }, { sessionID: "ses_child" }))).toBe("E_PERMISSION_DENIED")
  })

  test("dag_start, dag_status and dag_list round-trip through registered handlers", async () => {
    const state = await setup()
    const started = await toolOf(state.tools, "dag_start").execute(
      {
        definition: {
          schemaVersion: 1,
          name: "tool round trip",
          nodes: [{ id: "a", category: "quick", prompt: "do a", dependsOn: [] }],
        },
      },
      { sessionID: "ses_main" },
    )
    expect(started.output.status).toBe("running")
    const status = await toolOf(state.tools, "dag_status").execute({ runID: started.output.runID }, { sessionID: "ses_main" })
    expect(status.output.nodes[0].state).toBe("running")
    expect(status.output.nodes[0].taskID).toBeTruthy()
    const list = await toolOf(state.tools, "dag_list").execute({}, { sessionID: "ses_main" })
    expect(list.output.runs[0].runID).toBe(started.output.runID)
    const paused = await toolOf(state.tools, "dag_pause").execute({ runID: started.output.runID }, { sessionID: "ses_main" })
    expect(paused.output.run.status).toBe("paused")
    expect(paused.output.run.pause.pauseSeq).toBe(1)
    const resumed = await toolOf(state.tools, "dag_resume").execute({ runID: started.output.runID, pauseSeq: 1 }, { sessionID: "ses_main" })
    expect(resumed.output.run.status).toBe("running")
    const cancelled = await toolOf(state.tools, "dag_cancel").execute({ runID: started.output.runID }, { sessionID: "ses_main" })
    expect(cancelled.output.run.status).toBe("cancelled")
  })

  test("dag_start accepts a JSON string definition from the host", async () => {
    const state = await setup()
    const started = await toolOf(state.tools, "dag_start").execute(
      {
        definition: JSON.stringify({
          schemaVersion: 1,
          name: "string definition",
          nodes: [{ id: "a", category: "quick", prompt: "do a", dependsOn: [] }],
        }),
      },
      { sessionID: "ses_main" },
    )
    expect(started.output.status).toBe("running")
    expect(started.output.runID).toMatch(/^dagrun_/)
  })

  test(".tldr/dag and .tldr/memory are control paths", async () => {
    const state = await setup()
    expect(isControlPath(state.layout, join(state.layout.dag, "runs", "x.json"))).toBe(true)
    expect(isControlPath(state.layout, join(state.layout.memory, "repo", "system", "persona.md"))).toBe(true)
    expect(isControlPath(state.layout, join(state.root, "src", "index.ts"))).toBe(false)
  })
})
