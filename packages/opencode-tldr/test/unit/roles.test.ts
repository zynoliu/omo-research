import { describe, expect, test } from "bun:test"
import { defaultAgents, defaultConfig } from "../../src/config/defaults"
import { createLayout } from "../../src/storage/layout"
import { createLogger } from "../../src/log"
import { childPermissions, reviewPermissions } from "../../src/permissions"
import { CONTROL_TOOLS, runContextHook, type ContextEvent } from "../../src/context"
import { TaskStore, resumeTask, sendTask } from "../../src/task"
import type { HostContextLike } from "../../src/host-types"

function layout() {
  const project = "/tmp/omo-role-test"
  return createLayout(project, defaultConfig(project))
}

describe("Phase 2 review roles", () => {
  test("roster contains read-only reviewers and a restricted gate", () => {
    for (const id of ["plan-consultant", "plan-reviewer", "code-reviewer", "qa", "gate"]) {
      const profile = defaultAgents[id]
      expect(profile).toBeTruthy()
      expect(profile.mode).toBe("subagent")
      expect(profile.phase).toBe(2)
      expect(profile.tools?.deny).toContain("write")
      expect(profile.tools?.deny).toContain("edit")
      expect(profile.tools?.deny).toContain("subagent")
    }
    expect(defaultAgents["plan-reviewer"].tools?.allow).not.toContain("shell")
    expect(defaultAgents["code-reviewer"].tools?.allow).toContain("review_report")
    expect(defaultAgents["qa"].tools?.allow).toContain("review_report")
    expect(defaultAgents["qa"].tools?.allow).toContain("browser")
    expect(defaultAgents["qa"].tools?.deny).not.toContain("browser")
    expect(defaultAgents.gate.tools?.allow).toEqual(["read", "gate_replay", "gate_status", "review_report"])
    expect(defaultAgents.gate.tools?.deny).toContain("shell")
  })

  test("review mode and reviewer children cannot edit business files", () => {
    const state = layout()
    const review = reviewPermissions(state)
    expect(review.some((rule) => rule.action === "edit" && rule.resource === "*" && rule.effect === "deny")).toBe(true)
    expect(review.some((rule) => rule.action === "edit" && rule.effect === "allow")).toBe(false)
    for (const agent of ["code-reviewer", "qa", "gate", "plan-reviewer"]) {
      const rules = childPermissions(defaultAgents[agent].permissions, state, "review")
      expect(rules.some((rule) => rule.action === "edit" && rule.effect === "allow")).toBe(false)
    }
  })

  test("plan-reviewer is one-shot and cannot be sent or resumed", async () => {
    const state = layout()
    const store = new TaskStore(state, createLogger())
    const record = store.createSpawning({
      parentSessionID: "ses_main",
      agent: "plan-reviewer",
      description: "one shot",
      prompt: "review",
      spawnToken: "spawn_one_shot",
    })
    const attached = await store.attachChild(record.id, "ses_reviewer")
    expect(attached.ok).toBe(true)
    const deps = {
      ctx: {
        location: { directory: state.project },
        session: { prompt: async () => undefined },
      } as unknown as HostContextLike,
      layout: state,
      config: defaultConfig(state.project),
      store,
      log: createLogger(),
    }
    await expect(sendTask(deps, record.id, "again")).rejects.toThrow("one-shot")
    await expect(resumeTask(deps, record.id)).rejects.toThrow("one-shot")
  })

  test("role profiles actually remove execute and unlisted host tools", async () => {
    const state = layout()
    const ctx = {
      location: { directory: state.project, project: { id: "p", directory: state.project, canonical: state.project } },
      session: {
        get: async ({ sessionID }: { sessionID: string }) => ({
          id: sessionID,
          parentID: "ses_main",
          agent: "plan-reviewer",
          metadata: { tldr: { mode: "subagent" } },
        }),
      },
      permission: { assert: async () => undefined },
      event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
    } as unknown as HostContextLike
    const baseTools = () => ({
      execute: {},
      browser: {},
      command_record: {},
      read: {},
      grep: {},
      glob: {},
      shell: {},
      review_report: {},
      webfetch: {},
      websearch: {},
      omo_status: {},
      gate_replay: {},
      gate_status: {},
    })
    const reviewer: ContextEvent = {
      sessionID: "ses_reviewer",
      agent: "plan-reviewer",
      system: [],
      tools: baseTools(),
      messages: [],
      options: {},
    }
    await runContextHook(ctx, createLogger(), reviewer, CONTROL_TOOLS, defaultAgents)
    expect(Object.keys(reviewer.tools).sort()).toEqual(["glob", "grep", "read"])
    expect(reviewer.tools.execute).toBeUndefined()

    const gate: ContextEvent = {
      sessionID: "ses_gate",
      agent: "gate",
      system: [],
      tools: baseTools(),
      messages: [],
      options: {},
    }
    await runContextHook(ctx, createLogger(), gate, CONTROL_TOOLS, defaultAgents)
    expect(Object.keys(gate.tools).sort()).toEqual(["gate_replay", "gate_status", "read", "review_report"])
    expect(gate.tools.execute).toBeUndefined()

    const qa: ContextEvent = {
      sessionID: "ses_qa",
      agent: "qa",
      system: [],
      tools: baseTools(),
      messages: [],
      options: {},
    }
    await runContextHook(ctx, createLogger(), qa, CONTROL_TOOLS, defaultAgents)
    expect(qa.tools.browser).toBeTruthy()
    expect(qa.tools.command_record).toBeUndefined()
    expect(qa.tools.execute).toBeUndefined()
  })

  test("the gate child keeps only gate_replay and gate_status from the control surface", async () => {
    const state = layout()
    const ctx = {
      location: { directory: state.project, project: { id: "p", directory: state.project, canonical: state.project } },
      session: {
        get: async ({ sessionID }: { sessionID: string }) => ({
          id: sessionID,
          parentID: "ses_main",
          agent: "gate",
          metadata: { tldr: { mode: "subagent" } },
        }),
      },
      permission: { assert: async () => undefined },
      event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
    } as unknown as HostContextLike
    const event: ContextEvent = {
      sessionID: "ses_gate",
      agent: "gate",
      system: [],
      tools: { task: {}, ledger_append: {}, gate_replay: {}, gate_status: {}, review_report: {}, read: {} },
      messages: [],
      options: {},
    }
    await runContextHook(ctx, createLogger(), event)
    expect(Object.keys(event.tools).sort()).toEqual(["gate_replay", "gate_status", "read", "review_report"])
  })
})
