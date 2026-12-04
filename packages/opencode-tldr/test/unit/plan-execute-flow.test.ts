import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig } from "../../src/config/defaults"
import { createLayout } from "../../src/storage/layout"
import { createLogger } from "../../src/log"
import { TaskStore } from "../../src/task"
import { registerCommands } from "../../src/commands"
import { assertExecuteApproved, readApproval, resolvePlan } from "../../src/plan"
import { PLAN_INSTRUCTION } from "../../src/prompt"
import type { HostContextLike } from "../../src/host-types"

const VALID_PLAN = `---
schemaVersion: 1
id: plan_sample
slug: sample
title: Sample plan
objective: Create hello.txt
nonGoals: []
constraints: []
acceptance:
  - hello.txt exists
risks: []
items:
  - id: item_1
    title: Write hello.txt
    description: Write hello.txt using executor
    agent: executor
    acceptance:
      - hello.txt contains hi
---

- [ ] 1. Write hello.txt
`

function setup() {
  const project = mkdtempSync(join(tmpdir(), "omo-flow-"))
  const config = defaultConfig(project)
  const layout = createLayout(project, config)
  const log = createLogger()
  const store = new TaskStore(layout, log)
  const synthetics: string[] = []
  const prompts: string[] = []
  let session: { id: string; metadata: Record<string, unknown>; permissions: unknown[] } = {
    id: "ses_main",
    metadata: {},
    permissions: [],
  }
  const ctx = {
    session: {
      get: async () => session,
      update: async (input: { metadata?: Record<string, unknown>; permissions?: unknown[] }) => {
        session = {
          ...session,
          ...(input.metadata ? { metadata: input.metadata } : {}),
          ...(input.permissions ? { permissions: input.permissions } : {}),
        }
      },
      synthetic: async (input: { text: string }) => {
        synthetics.push(input.text)
      },
      prompt: async (input: { text: string }) => {
        prompts.push(input.text)
      },
    },
  }
  const definitions = new Map<string, any>()
  registerCommands(
    { add: (definition: any) => definitions.set(definition.name, definition) },
    {
      ctx: ctx as unknown as HostContextLike,
      layout,
      config,
      store,
      log,
      bootEpoch: "boot_flow",
    },
  )
  return { project, layout, definitions, synthetics, prompts, session: () => session }
}

describe("plan -> execute command flow", () => {
  test("/plan keeps user request visible via prompt and puts workflow in PLAN_INSTRUCTION without /approve", async () => {
    const state = setup()
    await state.definitions.get("plan").execute({
      sessionID: "ses_main",
      prompt: { text: "Add rate limiting" },
      delivery: "steer",
    })
    expect((state.session().metadata as { omo?: { mode?: string } }).tldr?.mode).toBe("plan")
    expect(state.synthetics).toHaveLength(0)
    expect(state.prompts[0]).toBe("Plan request: Add rate limiting")
    expect(PLAN_INSTRUCTION).toContain("Explore first")
    expect(PLAN_INSTRUCTION).toContain("Interview on demand")
    expect(PLAN_INSTRUCTION).toContain(".tldr/drafts/")
    expect(PLAN_INSTRUCTION).toContain("awaiting-approval")
    expect(PLAN_INSTRUCTION).toContain("Final Verification Wave")
    expect(PLAN_INSTRUCTION).toContain("F1. Plan compliance audit")
    expect(PLAN_INSTRUCTION).toContain("F4. Ideal-state fidelity")
    expect(PLAN_INSTRUCTION).toContain("/execute")
    expect(PLAN_INSTRUCTION).toContain("Lightweight orthogonal review")
    expect(PLAN_INSTRUCTION).toContain("Full adversarial hyperplan review")
    expect(PLAN_INSTRUCTION).toContain("review_round_limit = 5")
    expect(PLAN_INSTRUCTION).not.toContain("/approve")
    expect(PLAN_INSTRUCTION).not.toContain("plan_interview")
  })

  test("/execute directly approves the newest plan and starts execution without requiring /approve", async () => {
    const state = setup()
    const planFile = join(state.layout.plans, "sample.md")
    writeFileSync(planFile, VALID_PLAN, "utf8")

    await state.definitions.get("execute").execute({
      sessionID: "ses_main",
      prompt: { text: "" },
      delivery: "steer",
    })

    const plan = resolvePlan(state.layout, planFile)
    const approval = readApproval(state.layout, plan.meta.id)
    expect(approval?.planHash).toBe(plan.hash)
    expect(assertExecuteApproved(state.layout, plan).planHash).toBe(plan.hash)
    expect((state.session().metadata as { omo?: { mode?: string; planID?: string } }).tldr?.mode).toBe("execute")
    expect((state.session().metadata as { omo?: { planID?: string } }).tldr?.planID).toBe("plan_sample")
    expect(state.synthetics[0]).toContain("Boulder continuation 0 for plan plan_sample")
    expect(state.prompts[0]).toContain("Execute plan sample")
    expect(state.prompts[0]).not.toContain("Acceptance:")
  })

  test("/plan with a new request does not pin an old plan in .tldr/plans, so /execute picks the newly written plan", async () => {
    const state = setup()
    // Pre-existing old plan in .tldr/plans
    writeFileSync(join(state.layout.plans, "old.md"), VALID_PLAN.replace("plan_sample", "plan_old").replace("sample", "old"), "utf8")

    await state.definitions.get("plan").execute({
      sessionID: "ses_main",
      prompt: { text: "Build a new 2D snake game" },
      delivery: "steer",
    })
    const omoAfterPlan = (state.session().metadata as { omo?: { mode?: string; planID?: string; planPath?: string } }).tldr
    expect(omoAfterPlan?.mode).toBe("plan")
    expect(omoAfterPlan?.planID).toBeUndefined()
    expect(omoAfterPlan?.planPath).toBeUndefined()

    // Model writes the new plan during /plan
    const newPlanFile = join(state.layout.plans, "snake-new.md")
    writeFileSync(newPlanFile, VALID_PLAN.replace("plan_sample", "plan_snake_new").replace("sample", "snake-new"), "utf8")

    await state.definitions.get("execute").execute({
      sessionID: "ses_main",
      prompt: { text: "" },
      delivery: "steer",
    })
    expect((state.session().metadata as { omo?: { planID?: string } }).tldr?.planID).toBe("plan_snake_new")
    expect(state.synthetics[0]).toContain("Boulder continuation 0 for plan plan_snake_new")
    expect(state.prompts[1]).toContain("Execute plan snake-new")
    expect(state.prompts[1]).not.toContain("Acceptance:")
  })

  test("/execute <slug> selects by slug, rejects ambiguous bare /execute, and guards main workspace concurrency unless --worktree is used", async () => {
    const state = setup()
    writeFileSync(join(state.layout.plans, "alpha.md"), VALID_PLAN.replace("plan_sample", "plan_alpha").replace("sample", "alpha"), "utf8")
    writeFileSync(join(state.layout.plans, "beta.md"), VALID_PLAN.replace("plan_sample", "plan_beta").replace("sample", "beta"), "utf8")

    // Multiple pending plans with no args in a fresh session -> E_PLAN_AMBIGUOUS
    let ambiguousErr = ""
    try {
      await state.definitions.get("execute").execute({
        sessionID: "ses_main",
        prompt: { text: "" },
        delivery: "steer",
      })
    } catch (error) {
      ambiguousErr = error instanceof Error ? error.message : String(error)
    }
    expect(ambiguousErr).toContain("E_PLAN_AMBIGUOUS")
    expect(ambiguousErr).toContain("alpha")
    expect(ambiguousErr).toContain("beta")

    // Bare slug works
    await state.definitions.get("execute").execute({
      sessionID: "ses_main",
      prompt: { text: "alpha" },
      delivery: "steer",
    })
    expect((state.session().metadata as { omo?: { planID?: string } }).tldr?.planID).toBe("plan_alpha")

    // Another session trying to run beta in main workspace -> E_WORKSPACE_BUSY
    let busyErr = ""
    try {
      await state.definitions.get("execute").execute({
        sessionID: "ses_other",
        prompt: { text: "beta" },
        delivery: "steer",
      })
    } catch (error) {
      busyErr = error instanceof Error ? error.message : String(error)
    }
    expect(busyErr).toContain("E_WORKSPACE_BUSY")

    // With --worktree, another session can run beta concurrently
    await state.definitions.get("execute").execute({
      sessionID: "ses_other",
      prompt: { text: "--worktree beta" },
      delivery: "steer",
    })
    expect(state.synthetics[state.synthetics.length - 1]).toContain("worktree: true")
    expect(state.prompts[state.prompts.length - 1]).toContain("--worktree")
    expect(state.prompts[state.prompts.length - 1]).not.toContain("Acceptance:")
  })

  test("/cancel clears plan/quick session bindings and instructs the model not to implement", async () => {
    const state = setup()
    writeFileSync(join(state.layout.plans, "sample.md"), VALID_PLAN)

    await state.definitions.get("execute").execute({
      sessionID: "ses_main",
      prompt: { text: "sample" },
      delivery: "steer",
    })
    const before = (state.session().metadata as { omo?: Record<string, unknown> }).tldr
    expect(before?.mode).toBe("execute")
    expect(before?.planID).toBe("plan_sample")

    await state.definitions.get("cancel").execute({
      sessionID: "ses_main",
      prompt: { text: "" },
      delivery: "steer",
    })

    const after = (state.session().metadata as { omo?: Record<string, unknown> }).tldr
    expect(after?.mode).toBe("root")
    expect(after?.planID).toBeUndefined()
    expect(after?.planPath).toBeUndefined()
    expect(after?.planHash).toBeUndefined()
    expect(after?.approvedPlanHash).toBeUndefined()
    const lastSynthetic = state.synthetics[state.synthetics.length - 1]
    expect(lastSynthetic).toContain("/cancel")
    expect(lastSynthetic).toContain("do NOT implement")
  })
})
