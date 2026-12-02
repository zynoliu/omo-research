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

export type TuiViewKind = "plan" | "ledger" | "artifacts"

export const TUI_VIEWS: Record<TuiViewKind, { route: string; slash: string; title: string }> = {
  plan: { route: "omo-plan", slash: "omo-plan", title: "OmO plan" },
  ledger: { route: "omo-ledger", slash: "omo-ledger", title: "OmO ledger" },
  artifacts: { route: "omo-artifacts", slash: "omo-artifacts", title: "OmO artifacts" },
}

export function tuiCommands(handlers: { interview: () => void; open: (kind: TuiViewKind) => void }) {
  return [
    {
      id: "omo.plan.interview",
      title: "OmO plan interview",
      description: "Open the seven-question plan form and write a draft plan.",
      group: "OmO",
      palette: true,
      slash: { name: "plan-form" },
      enabled: true,
      run: handlers.interview,
    },
    {
      id: "omo.view.plan",
      title: "OmO plan view",
      description: "Read-only plan, progress, items and gates.",
      group: "OmO",
      palette: true,
      slash: { name: "omo-plan" },
      enabled: true,
      run: () => handlers.open("plan"),
    },
    {
      id: "omo.view.ledger",
      title: "OmO ledger view",
      description: "Read-only ledger attempts, commands and artifacts.",
      group: "OmO",
      palette: true,
      slash: { name: "omo-ledger" },
      enabled: true,
      run: () => handlers.open("ledger"),
    },
    {
      id: "omo.view.artifacts",
      title: "OmO artifacts view",
      description: "Read-only artifact list with hash and existence.",
      group: "OmO",
      palette: true,
      slash: { name: "omo-artifacts" },
      enabled: true,
      run: () => handlers.open("artifacts"),
    },
    {
      id: "omo.view.open",
      title: "OmO",
      description: "Open the OmO plan view.",
      group: "OmO",
      palette: true,
      slash: { name: "omo" },
      enabled: true,
      run: () => handlers.open("plan"),
    },
  ]
}
