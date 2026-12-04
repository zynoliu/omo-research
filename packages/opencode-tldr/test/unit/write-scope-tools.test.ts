import { describe, expect, mock, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig } from "../../src/config/defaults"
import { CONTROL_TOOLS } from "../../src/context"
import type { HostContextLike } from "../../src/host-types"
import { createLogger } from "../../src/log"
import { createLayout } from "../../src/storage/layout"
import { TaskStore } from "../../src/task"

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

function setup() {
  const project = mkdtempSync(join(tmpdir(), "omo-write-scope-tools-"))
  const config = defaultConfig(project)
  const layout = createLayout(project, config)
  const log = createLogger()
  const ctx = {
    location: {
      directory: project,
      project: { id: "prj_test", directory: project, canonical: project },
    },
    options: {},
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID }),
      create: async () => ({ id: "ses_child" }),
      prompt: async () => undefined,
      synthetic: async () => undefined,
      interrupt: async () => undefined,
      update: async () => undefined,
      context: async () => [],
    },
    permission: { assert: async () => undefined },
    event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
  } as unknown as HostContextLike
  return { ctx, layout, config, store: new TaskStore(layout, log), log, bootEpoch: "boot_test" }
}

describe("write scope tool surface", () => {
  test("registerTools exposes no write_scope_create and task has no scope or path fields", () => {
    const state = setup()
    const tools: Array<{ name: string; input?: { fields?: Record<string, unknown> } }> = []
    registerTools({ add: (tool) => tools.push(tool as (typeof tools)[number]) }, {
      ...state,
      sources: [],
      files: {},
    })

    const names = tools.map((tool) => tool.name)
    expect(names).toContain("task")
    expect(names).not.toContain("write_scope_create")
    expect(CONTROL_TOOLS).not.toContain("write_scope_create")

    const task = tools.find((tool) => tool.name === "task")
    const fields = Object.keys(task?.input?.fields ?? {})
    expect(fields).toContain("agent")
    expect(fields).toContain("prompt")
    for (const forbidden of ["writeScope", "writeScopeID", "allowedRoots", "roots", "worktreePath"]) {
      expect(fields).not.toContain(forbidden)
    }
  })
})
