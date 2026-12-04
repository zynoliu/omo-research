import { readdirSync, statSync } from "node:fs"
import { basename, join } from "node:path"
import type { ApprovalRecord, PlanMeta, PlanProgress, PlanProgressItem } from "./types"
import { fail } from "./errors"
import { canonicalJson, isoNow, randomId, sha256 } from "./util/json"
import { readJson, readText, writeJsonAtomic } from "./storage/atomic"
import type { Layout } from "./storage/layout"
import { approvalPath, progressPath } from "./storage/layout"
import { within } from "./util/paths"

export type LoadedPlan = {
  meta: PlanMeta
  hash: string
  path: string
  text: string
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) fail("E_PLAN_MISSING", `plan field ${field} is required`)
  return value
}

// Plan ids and slugs become file names under the plan, approval, boulder and ledger directories.
const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

function requireToken(value: unknown, field: string): string {
  const text = requireString(value, field)
  if (!SAFE_TOKEN.test(text))
    fail("E_PLAN_MISSING", `plan field ${field} must be a path-safe token: ${text}`)
  return text
}

function stringArray(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string"))
    fail("E_PLAN_MISSING", `plan field ${field} must be a string array`)
  return value as string[]
}

function normalizeItem(raw: unknown, index: number) {
  if (!raw || typeof raw !== "object") fail("E_PLAN_MISSING", `plan item ${index} must be an object`)
  const item = raw as Record<string, unknown>
  return {
    id: requireToken(item.id, `items[${index}].id`),
    title: requireString(item.title, `items[${index}].title`),
    description: typeof item.description === "string" ? item.description : "",
    ...(typeof item.agent === "string" ? { agent: item.agent } : {}),
    ...(typeof item.category === "string" ? { category: item.category } : {}),
    ...(item.worktree === true ? { worktree: true } : {}),
    acceptance: stringArray(item.acceptance, `items[${index}].acceptance`),
    ...(typeof item.notes === "string" ? { notes: item.notes } : {}),
  }
}

export function parsePlanText(text: string): PlanMeta {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!match) fail("E_PLAN_MISSING", "plan frontmatter not found")
  const rawText = match[1]
  let raw: unknown
  try {
    raw = rawText.trimStart().startsWith("{") ? JSON.parse(rawText) : Bun.YAML.parse(rawText)
  } catch (error) {
    fail("E_PLAN_MISSING", `cannot parse plan frontmatter: ${String(error)}`)
  }
  if (!raw || typeof raw !== "object") fail("E_PLAN_MISSING", "plan frontmatter must be an object")
  const meta = raw as Record<string, unknown>
  const items = Array.isArray(meta.items) ? meta.items.map(normalizeItem) : []
  if (items.length === 0) fail("E_PLAN_MISSING", "plan must contain at least one item")
  const decisions = Array.isArray(meta.decisions)
    ? (meta.decisions as unknown[]).map((entry, index) => {
        if (!entry || typeof entry !== "object") fail("E_PLAN_MISSING", `decisions[${index}] must be an object`)
        const decision = entry as Record<string, unknown>
        return {
          id: typeof decision.id === "string" ? decision.id : `decision_${index + 1}`,
          at: typeof decision.at === "string" ? decision.at : isoNow(),
          text: requireString(decision.text, `decisions[${index}].text`),
          by: decision.by === "user" || decision.by === "reviewer" ? decision.by : ("main" as const),
        }
      })
    : []
  return {
    schemaVersion: 1,
    id: requireToken(meta.id, "id"),
    slug: requireToken(meta.slug, "slug"),
    title: requireString(meta.title, "title"),
    objective: requireString(meta.objective, "objective"),
    nonGoals: stringArray(meta.nonGoals, "nonGoals"),
    constraints: stringArray(meta.constraints, "constraints"),
    acceptance: stringArray(meta.acceptance, "acceptance"),
    risks: stringArray(meta.risks, "risks"),
    items,
    decisions,
    openQuestions: stringArray(meta.openQuestions, "openQuestions"),
  }
}

export function planIntent(meta: PlanMeta) {
  return {
    schemaVersion: meta.schemaVersion,
    id: meta.id,
    slug: meta.slug,
    title: meta.title,
    objective: meta.objective,
    nonGoals: meta.nonGoals,
    constraints: meta.constraints,
    acceptance: meta.acceptance,
    risks: meta.risks,
    items: meta.items.map((item) => ({
      id: item.id,
      title: item.title,
      description: item.description,
      agent: item.agent ?? null,
      category: item.category ?? null,
      worktree: item.worktree ?? false,
      acceptance: item.acceptance,
      notes: item.notes ?? null,
    })),
    // Decision timestamps are time fields: they are not intent and stay out of the hash.
    decisions: meta.decisions.map((decision) => ({
      id: decision.id,
      text: decision.text,
      by: decision.by,
    })),
    openQuestions: meta.openQuestions,
  }
}

export function planHashOf(meta: PlanMeta): string {
  return sha256(canonicalJson(planIntent(meta)))
}

export function loadPlanFile(path: string): LoadedPlan {
  const text = readText(path)
  if (text === undefined) fail("E_PLAN_MISSING", `plan file not found: ${path}`)
  const meta = parsePlanText(text)
  return { meta, hash: planHashOf(meta), path, text }
}

export function listPlans(layout: Layout): LoadedPlan[] {
  let names: string[] = []
  try {
    names = readdirSync(layout.plans).filter((name) => name.endsWith(".md"))
  } catch {
    return []
  }
  const plans: LoadedPlan[] = []
  for (const name of names) {
    try {
      plans.push(loadPlanFile(join(layout.plans, name)))
    } catch {
      continue
    }
  }
  return plans.sort((a, b) => {
    const aTime = statSync(a.path).mtimeMs
    const bTime = statSync(b.path).mtimeMs
    return bTime - aTime
  })
}

export function findPlan(layout: Layout, planID?: string): LoadedPlan {
  const plans = listPlans(layout)
  if (planID) {
    const found = plans.find(
      (plan) => plan.meta.id === planID || plan.meta.slug === planID || basename(plan.path, ".md") === planID,
    )
    if (found) return found
    fail("E_PLAN_MISSING", `plan ${planID} not found in ${layout.plans}`)
  }
  if (plans.length === 0) fail("E_PLAN_MISSING", `no plan files in ${layout.plans}`)
  return plans[0]
}

export function listPendingPlans(layout: Layout): LoadedPlan[] {
  return listPlans(layout).filter((plan) => {
    const progress = readProgress(layout, plan.meta.slug)
    if (!progress) return true
    if (progress.status === "completed") return false
    return Boolean(nextPlanItem(plan, progress))
  })
}

export function selectPlanForExecute(
  layout: Layout,
  options: {
    arg?: string
    sessionPlanPath?: string
    sessionPlanID?: string
    planStartedAt?: number
  } = {},
): LoadedPlan {
  const arg = options.arg?.trim()
  if (arg) {
    return resolvePlan(layout, arg.endsWith(".md") ? arg : undefined, arg.endsWith(".md") ? undefined : arg)
  }
  if (options.sessionPlanPath || options.sessionPlanID) {
    return resolvePlan(layout, options.sessionPlanPath, options.sessionPlanID)
  }
  const pending = listPendingPlans(layout)
  if (pending.length === 0) return requireNewestPlan(layout)
  if (options.planStartedAt !== undefined) {
    const createdThisTurn = pending.filter((plan) => {
      try {
        return statSync(plan.path).mtimeMs >= options.planStartedAt!
      } catch {
        return false
      }
    })
    if (createdThisTurn.length > 0) return createdThisTurn[0]
  }
  if (pending.length === 1) return pending[0]
  const choices = pending.map((plan) => `- ${plan.meta.slug} (${plan.meta.title})`).join("\n")
  fail(
    "E_PLAN_AMBIGUOUS",
    `multiple pending plans exist; specify one with /execute <slug> (or /execute --worktree <slug>):\n${choices}`,
  )
}

export function newestPlan(layout: Layout): LoadedPlan | undefined {
  let names: string[] = []
  try {
    names = readdirSync(layout.plans).filter((name) => name.endsWith(".md"))
  } catch {
    return undefined
  }
  if (names.length === 0) return undefined
  const newest = names
    .map((name) => ({ path: join(layout.plans, name), mtime: statSync(join(layout.plans, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)[0]
  try {
    return loadPlanFile(newest.path)
  } catch (error) {
    fail(
      "E_PLAN_MISSING",
      `newest plan file ${newest.path} is invalid: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

export function resolvePlan(layout: Layout, planPath?: string, planID?: string): LoadedPlan {
  if (planPath) {
    const absolute = planPath.startsWith("/") ? planPath : join(layout.project, planPath)
    if (!within(layout.project, absolute)) fail("E_PLAN_MISSING", `plan path escapes project: ${planPath}`)
    return loadPlanFile(absolute)
  }
  return findPlan(layout, planID)
}

export function initProgress(meta: PlanMeta, hash: string, status: PlanProgress["status"] = "draft"): PlanProgress {
  const now = isoNow()
  return {
    schemaVersion: 1,
    id: randomId("progress"),
    createdAt: now,
    updatedAt: now,
    planID: meta.id,
    slug: meta.slug,
    planHash: hash,
    status,
    items: Object.fromEntries(
      meta.items.map((item) => [
        item.id,
        { status: "pending", attempts: 0, evidenceIDs: [], updatedAt: now } satisfies PlanProgressItem,
      ]),
    ),
  }
}

export function readProgress(layout: Layout, slug: string): PlanProgress | undefined {
  return readJson<PlanProgress>(progressPath(layout, slug))
}

export function writeProgress(layout: Layout, progress: PlanProgress): void {
  progress.updatedAt = isoNow()
  const slug = progress.slug ?? progress.planID
  writeJsonAtomic(progressPath(layout, slug), progress)
}

export function ensureProgress(layout: Layout, plan: LoadedPlan, status: PlanProgress["status"] = "draft"): PlanProgress {
  const existing = readProgress(layout, plan.meta.slug)
  if (existing && existing.planID === plan.meta.id) return existing
  const progress = initProgress(plan.meta, plan.hash, status)
  writeProgress(layout, progress)
  return progress
}

export function updatePlanItem(
  layout: Layout,
  plan: LoadedPlan,
  itemID: string,
  status: PlanProgressItem["status"],
  evidenceID?: string,
): PlanProgress {
  if (!plan.meta.items.some((item) => item.id === itemID))
    fail("E_PLAN_MISSING", `plan ${plan.meta.id} has no item ${itemID}`)
  const progress = ensureProgress(layout, plan, "executing")
  const current =
    progress.items[itemID] ??
    ({ status: "pending", attempts: 0, evidenceIDs: [], updatedAt: isoNow() } satisfies PlanProgressItem)
  progress.items[itemID] = {
    status,
    attempts: current.attempts + (status === "done" || status === "failed" ? 1 : 0),
    evidenceIDs:
      evidenceID && !current.evidenceIDs.includes(evidenceID) ? [...current.evidenceIDs, evidenceID] : current.evidenceIDs,
    updatedAt: isoNow(),
  }
  progress.planHash = plan.hash
  progress.status = plan.meta.items.every((item) => progress.items[item.id]?.status === "done")
    ? "completed"
    : "executing"
  progress.slug = plan.meta.slug
  writeProgress(layout, progress)
  return progress
}

export function nextPlanItem(plan: LoadedPlan, progress: PlanProgress) {
  return plan.meta.items.find((item) => {
    const status = progress.items[item.id]?.status ?? "pending"
    return status === "pending" || status === "in_progress" || status === "blocked"
  })
}

export function readApproval(layout: Layout, planID: string): ApprovalRecord | undefined {
  return readJson<ApprovalRecord>(approvalPath(layout, planID))
}

export function writeApproval(layout: Layout, record: ApprovalRecord): void {
  writeJsonAtomic(approvalPath(layout, record.planID), record)
}

export function assertExecuteApproved(layout: Layout, plan: LoadedPlan): ApprovalRecord {
  const approval = readApproval(layout, plan.meta.id)
  if (!approval) fail("E_PLAN_NOT_APPROVED", `plan ${plan.meta.id} has no approval record`)
  if (approval.planHash !== plan.hash)
    fail("E_PLAN_HASH_MISMATCH", `plan ${plan.meta.id} intent changed since approval`)
  return approval
}
