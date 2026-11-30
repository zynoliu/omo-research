import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import tuiPlugin, { createTuiPlan } from "../../src/tui"

describe("TUI plan interview", () => {
  test("submits the seven-field form to a stable plan draft", () => {
    const project = mkdtempSync(join(tmpdir(), "omo-tui-"))
    const answers = {
      goal: "Ship the plan interview form",
      nonGoals: "No direct execution",
      constraints: "Read-only until /approve",
      currentState: "CLI plan tool exists",
      approach: "Collect seven answers in a TUI dialog",
      acceptance: "A plan file with a stable planHash exists",
      risks: "Dialog cancel leaves no plan",
    }
    const plan = createTuiPlan(project, answers)
    expect(existsSync(plan.path)).toBe(true)
    expect(plan.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(plan.meta.objective).toContain("Ship the plan interview form")
  })

  test("wires the slash command through seven native prompt steps", async () => {
    const project = mkdtempSync(join(tmpdir(), "omo-tui-flow-"))
    const prompts: Array<{ title: string; description?: string }> = []
    const answers = ["goal", "none", "readonly", "current", "approach", "accepted", "risk"]
    let layer: any
    const context = {
      location: { directory: project },
      data: { location: { default: () => ({ directory: project }) } },
      keymap: { layer: (factory: () => any) => { layer = factory() } },
      ui: {
        dialog: { prompt: async (options: { title: string; description?: string }) => { prompts.push(options); return answers[prompts.length - 1] } },
        toast: { show: () => undefined },
      },
    }
    ;(tuiPlugin as any).setup(context)
    const command = layer.commands[0]
    expect(command.slash.name).toBe("plan-form")
    await command.run()
    expect(prompts).toHaveLength(7)
    expect(prompts[0]?.title).toBe("Plan interview 1/7")
    const plans = [...new Bun.Glob(".omo/plans/*.md").scanSync({ cwd: project })]
    expect(plans.length).toBe(1)
  })
})
