import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createLayout } from "../../src/storage/layout"
import { defaultConfig } from "../../src/config/defaults"
import { loadPlanFile } from "../../src/plan"
import { PLAN_QUESTIONS, createPlanFromInterview, startPlanInterview } from "../../src/interview"

function layout() {
  const project = mkdtempSync(join(tmpdir(), "omo-interview-"))
  return createLayout(project, defaultConfig(project))
}

const answers = {
  goal: "Ship a stable plan interview",
  nonGoals: "No auto-approval",
  constraints: "Plan mode only",
  currentState: "No interview state exists",
  approach: "Ask seven questions then write the draft",
  acceptance: "Plan file exists with a stable hash",
  risks: "A model may skip a question",
}

describe("plan interview", () => {
  test("starts with all seven questions and writes the answers to a stable plan", () => {
    const state = layout()
    const interview = startPlanInterview(state, "ses_1", "interview request")
    expect(interview.questions.map((entry) => entry.key)).toEqual([
      "goal",
      "nonGoals",
      "constraints",
      "currentState",
      "approach",
      "acceptance",
      "risks",
    ])
    expect(PLAN_QUESTIONS).toHaveLength(7)
    const result = createPlanFromInterview(state, "ses_1", answers)
    expect(result.path.startsWith(state.plans)).toBe(true)
    expect(result.hash).toHaveLength(64)
    const loaded = loadPlanFile(result.path)
    expect(loaded.hash).toBe(result.hash)
    expect(loaded.meta.objective).toContain("No interview state exists")
    expect(loaded.meta.items[0]?.description).toContain("Ask seven questions")
    expect(loaded.meta.acceptance).toEqual(["Plan file exists with a stable hash"])
    expect(readFileSync(result.path, "utf8")).toContain("## Acceptance")
  })

  test("the same answers produce the same planHash in another project", () => {
    const first = layout()
    const second = layout()
    startPlanInterview(first, "ses_1", "")
    startPlanInterview(second, "ses_1", "")
    const a = createPlanFromInterview(first, "ses_1", answers)
    const b = createPlanFromInterview(second, "ses_1", answers)
    expect(a.hash).toBe(b.hash)
    expect(a.meta.id).toBe(b.meta.id)
    expect(a.meta.slug).toBe(b.meta.slug)
  })

  test("changed acceptance changes the hash and a missing interview is refused", () => {
    const state = layout()
    startPlanInterview(state, "ses_1", "")
    const original = createPlanFromInterview(state, "ses_1", answers)
    const changed = createPlanFromInterview(state, "ses_1", { ...answers, acceptance: "A different proof" })
    expect(changed.hash).not.toBe(original.hash)
    const other = layout()
    expect(() => createPlanFromInterview(other, "ses_2", answers)).toThrow("no plan interview")
  })
})
