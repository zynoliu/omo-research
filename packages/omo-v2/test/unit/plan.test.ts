import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createLayout } from "../../src/storage/layout"
import { defaultConfig } from "../../src/config/defaults"
import {
  assertExecuteApproved,
  ensureProgress,
  newestPlan,
  parsePlanText,
  planHashOf,
  readApproval,
  readProgress,
  updatePlanItem,
  writeApproval,
} from "../../src/plan"
import type { ApprovalRecord } from "../../src/types"

const PLAN = `---
schemaVersion: 1
id: plan_test
slug: test-plan
title: Test Plan
objective: prove the plan hash is stable
nonGoals: []
constraints: []
acceptance:
  - works
risks: []
items:
  - id: item_1
    title: One
    description: do one
    agent: executor
    category: deep-low
    acceptance:
      - done
decisions: []
openQuestions: []
---
# Test Plan
`

function setup() {
  const project = mkdtempSync(join(tmpdir(), "omo-plan-"))
  const config = defaultConfig(project)
  config.limits.verificationCommands = [{ argv: ["bun", "test"] }]
  const layout = createLayout(project, config)
  return { project, layout }
}

function loaded(layout: ReturnType<typeof createLayout>, text = PLAN) {
  const meta = parsePlanText(text)
  return { meta, hash: planHashOf(meta), path: join(layout.plans, `${meta.slug}.md`), text }
}

function recordFor(plan: ReturnType<typeof loaded>): ApprovalRecord {
  return {
    schemaVersion: 1,
    planID: plan.meta.id,
    planHash: plan.hash,
    approvedBy: "user",
    approvedAt: new Date().toISOString(),
    sessionID: "ses_test",
    commandID: "cmd_test",
  }
}

describe("plan intent and progress", () => {
  test("newestPlan fails loudly on an invalid newest file instead of falling back", () => {
    const { layout } = setup()
    const oldPath = join(layout.plans, "old.md")
    const newPath = join(layout.plans, "new.md")
    writeFileSync(oldPath, PLAN.replace("id: plan_test", "id: plan_old").replace("slug: test-plan", "slug: old"))
    writeFileSync(newPath, "---\nid: [broken\n---\n")
    const now = Date.now() / 1000
    utimesSync(oldPath, now - 10, now - 10)
    utimesSync(newPath, now, now)
    expect(() => newestPlan(layout)).toThrow("E_PLAN_MISSING")
    expect(() => newestPlan(layout)).toThrow("new.md")
    writeFileSync(newPath, PLAN.replace("id: plan_test", "id: plan_new").replace("slug: test-plan", "slug: new"))
    utimesSync(newPath, now + 10, now + 10)
    expect(newestPlan(layout)?.meta.id).toBe("plan_new")
  })

  test("parses YAML frontmatter", () => {
    const meta = parsePlanText(PLAN)
    expect(meta.id).toBe("plan_test")
    expect(meta.items[0].acceptance).toEqual(["done"])
  })

  test("progress writes do not change the plan hash", () => {
    const { layout } = setup()
    const meta = parsePlanText(PLAN)
    const before = planHashOf(meta)
    const plan = { meta, hash: before, path: join(layout.plans, "test-plan.md"), text: PLAN }
    ensureProgress(layout, plan, "approved")
    updatePlanItem(layout, plan, "item_1", "done", "ledger_1")
    expect(planHashOf(parsePlanText(PLAN))).toBe(before)
  })

  test("intent change invalidates the approval", () => {
    const { layout } = setup()
    const meta = parsePlanText(PLAN)
    const hash = planHashOf(meta)
    const plan = { meta, hash, path: join(layout.plans, "test-plan.md"), text: PLAN }
    const record: ApprovalRecord = {
      schemaVersion: 1,
      planID: meta.id,
      planHash: hash,
      approvedBy: "user",
      approvedAt: new Date().toISOString(),
      sessionID: "ses_test",
      commandID: "cmd_test",
    }
    writeApproval(layout, record)
    expect(assertExecuteApproved(layout, plan).planHash).toBe(hash)

    const changed = PLAN.replace("title: One", "title: One changed")
    const changedMeta = parsePlanText(changed)
    const changedPlan = { meta: changedMeta, hash: planHashOf(changedMeta), path: plan.path, text: changed }
    expect(() => assertExecuteApproved(layout, changedPlan)).toThrow("E_PLAN_HASH_MISMATCH")
  })

  test("missing approval is E_PLAN_NOT_APPROVED", () => {
    const { layout } = setup()
    const meta = parsePlanText(PLAN)
    const plan = { meta, hash: planHashOf(meta), path: join(layout.plans, "test-plan.md"), text: PLAN }
    expect(() => assertExecuteApproved(layout, plan)).toThrow("E_PLAN_NOT_APPROVED")
  })

  test("canonical hash ignores markdown formatting and body text", () => {
    const meta = parsePlanText(PLAN)
    const reformatted = PLAN.replace("title: Test Plan", 'title: "Test Plan"').replace(
      "# Test Plan\n",
      "\n\n# Test Plan\n\nNotes that live outside the frontmatter.\n",
    )
    expect(planHashOf(parsePlanText(reformatted))).toBe(planHashOf(meta))
  })

  test("decision timestamps are time fields, not intent", () => {
    const withDecision = (at?: string) =>
      PLAN.replace(
        "decisions: []",
        `decisions:\n  - id: decision_1\n${at === undefined ? "" : `    at: "${at}"\n`}    text: keep the approval boundary\n    by: user`,
      )
    const early = planHashOf(parsePlanText(withDecision("2026-01-01T00:00:00.000Z")))
    const late = planHashOf(parsePlanText(withDecision("2027-06-01T00:00:00.000Z")))
    expect(late).toBe(early)
    const noTimestamp = withDecision()
    expect(planHashOf(parsePlanText(noTimestamp))).toBe(planHashOf(parsePlanText(noTimestamp)))
  })

  test("plan ids, slugs and item ids must be path-safe tokens", () => {
    expect(() => parsePlanText(PLAN.replace("id: plan_test", "id: ../escape"))).toThrow("E_PLAN_MISSING")
    expect(() => parsePlanText(PLAN.replace("slug: test-plan", "slug: a/b"))).toThrow("E_PLAN_MISSING")
    expect(() => parsePlanText(PLAN.replace("  - id: item_1", "  - id: ../item_1"))).toThrow("E_PLAN_MISSING")
  })

  test("unknown item ids are rejected before any progress is written", () => {
    const { layout } = setup()
    const plan = loaded(layout)
    expect(() => updatePlanItem(layout, plan, "item_missing", "done", "ledger_x")).toThrow("E_PLAN_MISSING")
    expect(readProgress(layout, plan.meta.slug)).toBeUndefined()
  })

  test("the approval record is the project file named by planID and holds the canonical hash", () => {
    const { layout } = setup()
    const plan = loaded(layout)
    writeApproval(layout, recordFor(plan))
    expect(existsSync(join(layout.approvals, `${plan.meta.id}.json`))).toBe(true)
    expect(readApproval(layout, plan.meta.id)?.planHash).toBe(plan.hash)
  })

  test("an approval in one project does not approve an identical plan in another", () => {
    const a = setup()
    const b = setup()
    const planA = loaded(a.layout)
    const planB = loaded(b.layout)
    expect(planB.meta.id).toBe(planA.meta.id)
    expect(planB.hash).toBe(planA.hash)
    writeApproval(a.layout, recordFor(planA))
    expect(assertExecuteApproved(a.layout, planA).planHash).toBe(planA.hash)
    expect(() => assertExecuteApproved(b.layout, planB)).toThrow("E_PLAN_NOT_APPROVED")
  })
})
