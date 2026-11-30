import type { Context } from "@opencode/plugin/tui"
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

async function runInterview(context: Context): Promise<void> {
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
    context.ui.toast.show({
      variant: "success",
      title: "Plan draft created",
      message: `${plan.path} (${plan.hash.slice(0, 16)})`,
      duration: 6000,
    })
  } catch (error) {
    context.ui.toast.show({
      variant: "error",
      title: "Plan interview failed",
      message: error instanceof Error ? error.message : String(error),
    })
  }
}

export default {
  id: "omo-v2.tui",
  setup(context: Context) {
    context.keymap.layer(() => ({
      mode: "global",
      priority: 100,
      commands: [
        {
          id: "omo.plan.interview",
          title: "OmO plan interview",
          description: "Open the seven-question plan form and write a draft plan.",
          group: "OmO",
          palette: true,
          slash: { name: "plan-form" },
          enabled: true,
          run: () => runInterview(context),
        },
      ],
    }))
  },
}
