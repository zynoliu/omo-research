import { join } from "node:path"
import type { Layout } from "./storage/layout"
import { planPath, progressPath } from "./storage/layout"
import { fail } from "./errors"
import { canonicalJson, isoNow, sha256 } from "./util/json"
import { readJson, writeJsonAtomic, writeTextAtomic } from "./storage/atomic"
import { initProgress, loadPlanFile, planHashOf, writeProgress } from "./plan"
import type { PlanMeta } from "./types"

export type InterviewQuestion = { key: string; question: string }

export const PLAN_QUESTIONS: InterviewQuestion[] = [
  { key: "goal", question: "目标：完成后什么应该为真？" },
  { key: "nonGoals", question: "非目标：这次明确不做什么？" },
  { key: "constraints", question: "约束：技术、权限、兼容性和时间限制是什么？" },
  { key: "currentState", question: "现行状态：相关代码、数据和环境现在怎样？" },
  { key: "approach", question: "方案：准备怎样实现，关键步骤是什么？" },
  { key: "acceptance", question: "验收：用什么可复现的证据判断完成？" },
  { key: "risks", question: "风险：最可能失败的地方和回滚方式是什么？" },
]

export type InterviewAnswers = {
  goal: string
  nonGoals?: string
  constraints?: string
  currentState?: string
  approach: string
  acceptance: string
  risks?: string
}

export type PlanInterview = {
  schemaVersion: 1
  sessionID: string
  request: string
  questions: InterviewQuestion[]
  createdAt: string
  updatedAt: string
  planID?: string
  planHash?: string
  answeredAt?: string
}

function interviewPath(layout: Layout, sessionID: string): string {
  return join(layout.state, `plan-interview-${sessionID}.json`)
}

export function readPlanInterview(layout: Layout, sessionID: string): PlanInterview | undefined {
  return readJson<PlanInterview>(interviewPath(layout, sessionID))
}

export function startPlanInterview(layout: Layout, sessionID: string, request: string): PlanInterview {
  const now = isoNow()
  const interview: PlanInterview = {
    schemaVersion: 1,
    sessionID,
    request,
    questions: PLAN_QUESTIONS,
    createdAt: now,
    updatedAt: now,
  }
  writeJsonAtomic(interviewPath(layout, sessionID), interview)
  return interview
}

function lines(value: string | undefined): string[] {
  return (value ?? "")
    .split(/\r?\n|;/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function titleOf(goal: string): string {
  return goal.split(/\r?\n/)[0]!.trim().slice(0, 100) || "Plan"
}

function safeBase(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
}

function planBody(meta: PlanMeta): string {
  const item = meta.items[0]!
  return [
    `# ${meta.title}`,
    "",
    "## Objective",
    meta.objective,
    "",
    "## Non-goals",
    ...(meta.nonGoals.length ? meta.nonGoals.map((entry) => `- ${entry}`) : ["- none"]),
    "",
    "## Constraints",
    ...(meta.constraints.length ? meta.constraints.map((entry) => `- ${entry}`) : ["- none"]),
    "",
    "## Item",
    `- ${item.id}: ${item.title}`,
    "",
    item.description,
    "",
    "## Acceptance",
    ...meta.acceptance.map((entry) => `- ${entry}`),
    "",
    "## Risks",
    ...(meta.risks.length ? meta.risks.map((entry) => `- ${entry}`) : ["- none"]),
    "",
  ].join("\n")
}

export type InterviewPlan = {
  meta: PlanMeta
  hash: string
  path: string
  progressPath: string
}

export function createPlanFromInterview(
  layout: Layout,
  sessionID: string,
  answers: InterviewAnswers,
  options: { title?: string; slug?: string } = {},
): InterviewPlan {
  const interview = readPlanInterview(layout, sessionID)
  if (!interview) fail("E_PLAN_MISSING", "no plan interview for this session; run /plan first")
  const goal = answers.goal.trim()
  const approach = answers.approach.trim()
  if (!goal) fail("E_PLAN_MISSING", "plan interview goal is required")
  if (!approach) fail("E_PLAN_MISSING", "plan interview approach is required")
  const acceptance = lines(answers.acceptance)
  if (acceptance.length === 0) fail("E_PLAN_MISSING", "plan interview acceptance is required")

  const digest = sha256(canonicalJson({ ...answers, goal, approach, acceptance })).slice(0, 12)
  const title = (options.title ?? titleOf(goal)).trim().slice(0, 100) || "Plan"
  const base = (options.slug ?? safeBase(title)).replace(/[^A-Za-z0-9._-]/g, "-").replace(/^-+|-+$/g, "") || "plan"
  const slug = `${base.slice(0, 100)}-${digest}`.replace(/[^A-Za-z0-9._-]/g, "-")
  const id = `plan_${digest}`
  const state = answers.currentState?.trim()
  const meta: PlanMeta = {
    schemaVersion: 1,
    id,
    slug,
    title,
    objective: state ? `${goal}\n\nCurrent state: ${state}` : goal,
    nonGoals: lines(answers.nonGoals),
    constraints: lines(answers.constraints),
    acceptance,
    risks: lines(answers.risks),
    items: [
      {
        id: "item_1",
        title: `Implement: ${title}`.slice(0, 120),
        description: state ? `${approach}\n\nCurrent state: ${state}` : approach,
        acceptance,
      },
    ],
    decisions: [],
    openQuestions: [],
  }
  const hash = planHashOf(meta)
  const path = planPath(layout, slug)
  writeTextAtomic(path, `---\n${JSON.stringify(meta, null, 2)}\n---\n\n${planBody(meta)}`)
  const loaded = loadPlanFile(path)
  const progress = initProgress(meta, loaded.hash, "draft")
  writeProgress(layout, progress)
  writeJsonAtomic(interviewPath(layout, sessionID), {
    ...interview,
    updatedAt: isoNow(),
    answeredAt: isoNow(),
    planID: id,
    planHash: loaded.hash,
  })
  return { meta, hash: loaded.hash, path, progressPath: progressPath(layout, slug) }
}
