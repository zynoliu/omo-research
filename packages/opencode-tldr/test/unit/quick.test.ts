import { describe, expect, test } from "bun:test"
import { mkdtempSync, readdirSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createLayout } from "../../src/storage/layout"
import { defaultConfig } from "../../src/config/defaults"
import { createLogger } from "../../src/log"
import { registerCommands } from "../../src/commands"
import { TaskStore } from "../../src/task"
import { appendQuickEvidence, assertQuickScope, createQuickRecord, readQuickRecord } from "../../src/quick"
import type { HostContextLike } from "../../src/host-types"

function setup() {
  const project = mkdtempSync(join(tmpdir(), "omo-quick-"))
  const config = defaultConfig(project)
  config.limits.verificationCommands = [{ argv: ["bun", "test"] }]
  const layout = createLayout(project, config)
  const store = new TaskStore(layout, createLogger())
  return { project, config, layout, store }
}

function commands(state: ReturnType<typeof setup>) {
  const definitions = new Map<string, any>()
  let session: any = { id: "ses_main", parentID: null, metadata: { tldr: { mode: "root" } } }
  const ctx = {
    session: {
      get: async () => session,
      update: async (input: any) => {
        session = {
          ...session,
          ...(input.metadata ? { metadata: input.metadata } : {}),
          ...(input.permissions ? { permissions: input.permissions } : {}),
        }
      },
      synthetic: async () => undefined,
    },
  }
  registerCommands(
    { add: (definition: any) => definitions.set(definition.name, definition) },
    {
      ctx: ctx as unknown as HostContextLike,
      layout: state.layout,
      config: state.config,
      store: state.store,
      log: createLogger(),
      bootEpoch: "boot_test",
    },
  )
  return { definitions, session: () => session }
}

async function quick(state: ReturnType<typeof setup>, text: string) {
  const runner = commands(state)
  await runner.definitions.get("quick").execute({ sessionID: "ses_main", prompt: { text }, delivery: "steer" })
  return runner
}

describe("quick records", () => {
  test("records the declared file scope and requires it", () => {
    const { layout } = setup()
    const record = createQuickRecord(layout, "ses_test", "write hello.txt", [{ argv: ["bun", "test"] }], ["hello.txt"])
    expect(record.files).toEqual(["hello.txt"])
    expect(assertQuickScope(record).id).toBe(record.id)
    expect(() => assertQuickScope(undefined)).toThrow("E_PLAN_NOT_APPROVED")
  })

  test("ledger evidence is attached to the quick record exactly once", () => {
    const { layout } = setup()
    const record = createQuickRecord(layout, "ses_test", "write hello.txt", [{ argv: ["bun", "test"] }], ["hello.txt"])
    appendQuickEvidence(layout, record.id, "ledger_one")
    appendQuickEvidence(layout, record.id, "ledger_one")
    expect(readQuickRecord(layout, record.id)?.evidenceIDs).toEqual(["ledger_one"])
  })
})

describe("quick declaration control-plane guard", () => {
  test("a dangling leaf symlink to the control plane is rejected at declaration", async () => {
    const state = setup()
    symlinkSync(".tldr/tasks/pwn.json", join(state.project, "linkfile"))
    await expect(quick(state, "write leaf --files linkfile")).rejects.toThrow("E_CONFIG_INVALID")
  })

  test("a directory symlink to the control plane is rejected at declaration", async () => {
    const state = setup()
    symlinkSync(".tldr/tasks", join(state.project, "linkdir"))
    await expect(quick(state, "write leaf --files linkdir/pwn.json")).rejects.toThrow("E_CONFIG_INVALID")
  })

  test("a direct control path and a plan file are rejected", async () => {
    const state = setup()
    await expect(quick(state, "write leaf --files .tldr/tasks/pwn.json")).rejects.toThrow("E_CONFIG_INVALID")
    await expect(quick(state, "write leaf --files .tldr/plans/new.md")).rejects.toThrow("E_CONFIG_INVALID")
  })

  test("a normal declared file still enters quick and is recorded unchanged", async () => {
    const state = setup()
    const runner = await quick(state, "write hello --files hello.txt")
    expect(runner.session().metadata.tldr.mode).toBe("quick")
    const names = readdirSync(state.layout.quick).filter((name) => name.endsWith(".json"))
    expect(names).toHaveLength(1)
    const record = readQuickRecord(state.layout, names[0].replace(/\.json$/, ""))
    expect(record?.files).toEqual(["hello.txt"])
    expect(runner.session().metadata.tldr.quickFiles).toEqual(["hello.txt"])
  })
})
