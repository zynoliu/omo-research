import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createLogger } from "../../src/log"
import { createLayout } from "../../src/storage/layout"
import { defaultConfig } from "../../src/config/defaults"
import { TaskStore } from "../../src/task"
import { createObservabilityHandlers, OBSERVABILITY_RPC, registerObservabilityRpc } from "../../src/observability"
import type { HostContextLike } from "../../src/host-types"

function setup() {
  const project = mkdtempSync(join(tmpdir(), "omo-observability-"))
  const layout = createLayout(project, defaultConfig(project))
  const store = new TaskStore(layout, createLogger())
  const session = { id: "ses_main", location: { directory: project }, metadata: { tldr: { mode: "root" } } }
  const ctx = {
    location: { directory: project, project: { id: "p", directory: project, canonical: project } },
    options: {},
    session: { get: async () => session },
  } as unknown as HostContextLike
  return { project, layout, store, ctx, session }
}

describe("structured logs", () => {
  test("emits time, level, event, context and errorCode while redacting secrets and prompts", () => {
    process.env.OMO_TEST_SECRET = "sk-super-secret-value"
    const file = join(mkdtempSync(join(tmpdir(), "omo-log-")), "plugin.jsonl")
    const log = createLogger(file)
    log.debug("task.transition", {
      sessionID: "ses_1",
      taskID: "task_1",
      agent: "executor",
      prompt: "do not log this prompt",
      promptPreview: "preview secret",
      password: "hunter2",
      nested: { authorization: "Bearer abcdefgh" },
      command: "curl -H 'Authorization: sk-super-secret-value'",
      note: process.env.OMO_TEST_SECRET,
      status: "error",
      error: "E_TEST_FAILED: failed",
      tokens: { input: 12, output: 3 },
    })
    const line = JSON.parse(readFileSync(file, "utf8").trim())
    expect(line.at).toBeTruthy()
    expect(line.ts).toBe(line.at)
    expect(line.time).toBe(line.at)
    expect(line.level).toBe("error")
    expect(line.event).toBe("task.transition")
    expect(line.kind).toBe("task.transition")
    expect(line.sessionID).toBe("ses_1")
    expect(line.taskID).toBe("task_1")
    expect(line.agent).toBe("executor")
    expect(line.errorCode).toBe("E_TEST_FAILED")
    expect(line.tokens).toEqual({ input: 12, output: 3 })
    expect(line.prompt).toBe("[redacted prompt]")
    expect(line.promptPreview).toBe("[redacted prompt]")
    expect(line.password).toBe("[redacted]")
    expect(line.nested.authorization).toBe("[redacted]")
    expect(JSON.stringify(line)).not.toContain("do not log this prompt")
    expect(JSON.stringify(line)).not.toContain("hunter2")
    expect(JSON.stringify(line)).not.toContain("sk-super-secret-value")
  })
})

describe("observability RPC", () => {
  test("exposes status, tasks, task, plan, boulder, mode and events with a project-scoped session", async () => {
    const { layout, store, ctx, session } = setup()
    const record = store.createSpawning({
      parentSessionID: "ses_main",
      agent: "executor",
      description: "rpc fixture",
      prompt: "secret prompt",
      spawnToken: "spawn_rpc",
    })
    const handlers = createObservabilityHandlers({ ctx, layout, store, bootEpoch: "boot_test", log: createLogger() })
    const status = (await handlers.status({ sessionID: session.id })) as any
    expect(status.mode).toBe("root")
    expect(status.tasks.spawning).toBe(1)
    const tasks = (await handlers.tasks({ sessionID: session.id })) as any
    expect(tasks.tasks[0].id).toBe(record.id)
    expect(JSON.stringify(tasks)).not.toContain("secret prompt")
    const task = (await handlers.task({ sessionID: session.id, taskID: record.id })) as any
    expect(task.task.status).toBe("spawning")
    expect(task.task.replay.ok).toBe(true)
    const plan = (await handlers.plan({ sessionID: session.id })) as any
    expect(plan.plan).toBeNull()
    const planDetail = (await handlers.planDetail({ sessionID: session.id })) as any
    expect(planDetail.plan).toBeNull()
    expect(planDetail.items).toEqual([])
    const ledger = (await handlers.ledger({ sessionID: session.id })) as any
    expect(ledger.entries).toEqual([])
    const artifacts = (await handlers.artifacts({ sessionID: session.id })) as any
    expect(artifacts.artifacts).toEqual([])
    const boulder = (await handlers.boulder({ sessionID: session.id })) as any
    expect(boulder.boulder).toBeNull()
    const mode = (await handlers.mode({ sessionID: session.id })) as any
    expect(mode.mode).toBe("root")
    await store.note(record.id, "running", { message: "rpc event" })
    const events = (await handlers.events({ sessionID: session.id, limit: 10 })) as any
    expect(events.events.some((event: any) => event.type === "running" && event.taskID === record.id)).toBe(true)
    expect(JSON.stringify(events)).not.toContain("secret prompt")
  })

  test("registers the portable definition when the host exposes rpc", async () => {
    const { layout, store, ctx } = setup()
    const calls: unknown[] = []
    ;(ctx as any).rpc = {
      register: async (definition: unknown, handlers: unknown) => {
        calls.push({ definition, handlers })
        return { events: { emit: async () => undefined } }
      },
    }
    const registered = await registerObservabilityRpc({ ctx, layout, store, bootEpoch: "boot_test", log: createLogger() })
    expect(registered).toBe(true)
    expect((calls[0] as any).definition).toEqual(OBSERVABILITY_RPC)
    expect(Object.keys((calls[0] as any).handlers).sort()).toEqual(["artifacts", "boulder", "events", "ledger", "mode", "plan", "planDetail", "status", "task", "tasks", "team", "teams"])
  })
})
