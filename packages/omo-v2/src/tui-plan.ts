import { defaultConfig } from "./config/defaults"
import { createLayout } from "./storage/layout"
import { createPlanFromInterview, PLAN_QUESTIONS, startPlanInterview, type InterviewAnswers } from "./interview"
import { loadConfig } from "./config/load"
import type { Layout } from "./storage/layout"
import type { PluginConfig } from "./types"

function layoutFor(directory: string): Layout {
  let config: PluginConfig
  try {
    config = loadConfig({ directory }).config
  } catch {
    config = defaultConfig(directory)
  }
  return createLayout(directory, config)
}

export function createTuiPlan(directory: string, answers: InterviewAnswers) {
  const layout = layoutFor(directory)
  const sessionID = `tui-${Date.now().toString(36)}`
  startPlanInterview(layout, sessionID, "TUI plan interview")
  return createPlanFromInterview(layout, sessionID, answers)
}

export async function runInterview(context: any): Promise<void> {
  const answers: Record<string, string> = {}
  for (const [index, question] of PLAN_QUESTIONS.entries()) {
    const value = await context.ui.dialog.prompt({
      title: `Plan interview ${index + 1}/${PLAN_QUESTIONS.length}`,
      description: question.question,
      placeholder: index === 0 ? "完成后什么应该为真？" : "Enter to continue",
    })
    if (value === undefined) return
    answers[question.key] = value.trim()
  }
  const directory = context.location?.directory ?? context.data.location.default().directory
  try {
    const plan = createTuiPlan(directory, answers as InterviewAnswers)
    context.ui.toast.show({ variant: "success", title: "Plan draft created", message: `${plan.path} (${plan.hash.slice(0, 16)})`, duration: 6000 })
  } catch (error) {
    context.ui.toast.show({ variant: "error", title: "Plan interview failed", message: error instanceof Error ? error.message : String(error) })
  }
}

export type TuiViewKind = "plan" | "ledger" | "artifacts" | "team"

export const TUI_TAB_ORDER: TuiViewKind[] = ["plan", "ledger", "artifacts", "team"]

export const TUI_VIEWS: Record<TuiViewKind, { route: string; slash: string; title: string }> = {
  plan: { route: "omo-plan", slash: "omo-plan", title: "OmO plan" },
  ledger: { route: "omo-ledger", slash: "omo-ledger", title: "OmO ledger" },
  artifacts: { route: "omo-artifacts", slash: "omo-artifacts", title: "OmO artifacts" },
  team: { route: "omo-team", slash: "omo-team", title: "OmO team" },
}

export type OverlayKeyAction = { action: "tab"; tab: TuiViewKind } | { action: "refresh" } | { action: "page"; page: number } | null

export function handleOverlayKey(
  key: { name?: string; sequence?: string; ctrl?: boolean; meta?: boolean } | null | undefined,
  state: { tab: TuiViewKind; page: number; totalPages: number },
): OverlayKeyAction {
  if (!key || key.ctrl || key.meta) return null
  const name = (key.name ?? key.sequence ?? "").toLowerCase()
  if (name === "1") return { action: "tab", tab: "plan" }
  if (name === "2") return { action: "tab", tab: "ledger" }
  if (name === "3") return { action: "tab", tab: "artifacts" }
  if (name === "4") return { action: "tab", tab: "team" }
  if (name === "tab") {
    const idx = TUI_TAB_ORDER.indexOf(state.tab)
    const next = TUI_TAB_ORDER[(idx + 1) % TUI_TAB_ORDER.length]
    return { action: "tab", tab: next }
  }
  if (name === "r") return { action: "refresh" }
  if (name === "n" || name === "]" || name === "pagedown" || name === "down") {
    const nextPage = Math.min(Math.max(1, state.totalPages) - 1, state.page + 1)
    return nextPage !== state.page ? { action: "page", page: nextPage } : null
  }
  if (name === "p" || name === "[" || name === "pageup" || name === "up") {
    const prevPage = Math.max(0, state.page - 1)
    return prevPage !== state.page ? { action: "page", page: prevPage } : null
  }
  return null
}

export function tuiCommands(handlers: { interview: () => void; open: (kind: TuiViewKind) => void }) {
  return [
    {
      id: "omo.plan.interview",
      title: "OmO plan interview",
      description: "(omo-v2) Open the seven-question plan form and write a draft plan.",
      group: "OmO",
      palette: true,
      slash: { name: "plan-form" },
      enabled: true,
      run: handlers.interview,
    },
    {
      id: "omo.view.plan",
      title: "OmO plan view",
      description: "(omo-v2) Read-only plan, progress, items and gates.",
      group: "OmO",
      palette: true,
      slash: { name: "omo-plan" },
      enabled: true,
      run: () => handlers.open("plan"),
    },
    {
      id: "omo.view.ledger",
      title: "OmO ledger view",
      description: "(omo-v2) Read-only ledger attempts, commands and artifacts.",
      group: "OmO",
      palette: true,
      slash: { name: "omo-ledger" },
      enabled: true,
      run: () => handlers.open("ledger"),
    },
    {
      id: "omo.view.artifacts",
      title: "OmO artifacts view",
      description: "(omo-v2) Read-only artifact list with hash and existence.",
      group: "OmO",
      palette: true,
      slash: { name: "omo-artifacts" },
      enabled: true,
      run: () => handlers.open("artifacts"),
    },
    {
      id: "omo.view.team",
      title: "OmO team view",
      description: "(omo-v2) Read-only team runs, members, mailbox and task board.",
      group: "OmO",
      palette: true,
      slash: { name: "omo-team" },
      enabled: true,
      run: () => handlers.open("team"),
    },
    {
      id: "omo.view.open",
      title: "OmO",
      description: "(omo-v2) Open the OmO plan view.",
      group: "OmO",
      palette: true,
      slash: { name: "omo" },
      enabled: true,
      run: () => handlers.open("plan"),
    },
  ]
}
