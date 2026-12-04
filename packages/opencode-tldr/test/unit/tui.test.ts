import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createTuiPlan, handleOverlayKey, runInterview, tuiCommands } from "../../src/tui-plan"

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

  test("runs the seven native prompt steps and writes one draft", async () => {
    const project = mkdtempSync(join(tmpdir(), "omo-tui-flow-"))
    const prompts: Array<{ title: string; description?: string }> = []
    const answers = ["goal", "none", "readonly", "current", "approach", "accepted", "risk"]
    const context = {
      location: { directory: project },
      data: { location: { default: () => ({ directory: project }) } },
      ui: {
        dialog: { prompt: async (options: { title: string; description?: string }) => {
          prompts.push(options)
          return answers[prompts.length - 1]
        } },
        toast: { show: () => undefined },
      },
    }
    await runInterview(context)
    expect(prompts).toHaveLength(7)
    expect(prompts[0]?.title).toBe("Plan interview 1/7")
    const plans = [...new Bun.Glob(".tldr/plans/*.md").scanSync({ cwd: project })]
    expect(plans.length).toBe(1)
  })

  test("wires the plan form and the four read-only views as slash commands", () => {
    const opened: string[] = []
    const commands = tuiCommands({ interview: () => undefined, open: (kind) => opened.push(kind) })
    const slashed = commands.filter((command) => "slash" in command)
    expect(slashed[0]?.slash.name).toBe("plan-form")
    expect(slashed.map((command) => command.slash.name)).toEqual(["plan-form", "omo-plan", "omo-ledger", "omo-artifacts", "omo-team", "omo"])
    slashed[1]?.run()
    slashed[2]?.run()
    slashed[3]?.run()
    slashed[4]?.run()
    expect(opened).toEqual(["plan", "ledger", "artifacts", "team"])
  })

  test("maps overlay shortcut keys to tab switch, refresh and clamped pagination", () => {
    expect(handleOverlayKey({ name: "4" }, { tab: "plan", page: 0, totalPages: 3 })).toEqual({ action: "tab", tab: "team" })
    expect(handleOverlayKey({ name: "tab" }, { tab: "team", page: 1, totalPages: 3 })).toEqual({ action: "tab", tab: "plan" })
    expect(handleOverlayKey({ name: "r" }, { tab: "plan", page: 0, totalPages: 1 })).toEqual({ action: "refresh" })
    expect(handleOverlayKey({ name: "n" }, { tab: "plan", page: 0, totalPages: 3 })).toEqual({ action: "page", page: 1 })
    expect(handleOverlayKey({ name: "p" }, { tab: "plan", page: 0, totalPages: 3 })).toBeNull()
    expect(handleOverlayKey({ name: "c", ctrl: true }, { tab: "plan", page: 0, totalPages: 3 })).toBeNull()
  })
})
