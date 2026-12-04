import type { AgentProfile, PluginConfig } from "../types"
import type { Logger } from "./log"
import type { Layout } from "./storage/layout"
import { controlPathDeny, dedupeRules } from "./permissions"

export type AgentEditorLike = {
  list: () => readonly Record<string, unknown>[]
  update: (id: string, update: (agent: any) => void) => void
}

function summarize(agent: Record<string, unknown>) {
  return {
    id: agent.id,
    name: agent.name,
    mode: agent.mode,
    hidden: agent.hidden,
    model: agent.model,
  }
}

function applyProfile(agent: any, profile: AgentProfile, config: PluginConfig, layout: Layout, main: boolean) {
  agent.name = profile.name ?? profile.id
  if (profile.description) agent.description = profile.description
  agent.mode = profile.mode
  agent.hidden = profile.hidden ?? false
  const model = main ? config.main.model : profile.model
  if (model) agent.model = { ...model }
  else delete agent.model
  const system = main ? (config.main.system ?? profile.system) : profile.system
  if (system) agent.system = system
  if (profile.steps) agent.steps = profile.steps
  const permissions = dedupeRules([...(profile.permissions ?? []), ...controlPathDeny(layout)])
  agent.permissions = permissions
}

export function applyAgentTransform(editor: AgentEditorLike, config: PluginConfig, layout: Layout, log: Logger): void {
  const before = editor.list().map((agent) => summarize(agent as Record<string, unknown>))

  editor.update("build", (agent) => {
    agent.hidden = true
  })
  editor.update("plan", (agent) => {
    agent.mode = "subagent"
    agent.hidden = true
  })

  const ids = new Set(editor.list().map((agent) => String(agent.id)))
  for (const [id, profile] of Object.entries(config.agents)) {
    if (id === "docs" && !config.docs.enabled) {
      log.debug("agent.docs.disabled", { id })
      continue
    }
    if (!ids.has(id)) log.debug("agent.create", { id })
    editor.update(id, (agent) => {
      applyProfile(agent, profile, config, layout, id === "main")
    })
  }

  const after = editor.list().map((agent) => summarize(agent as Record<string, unknown>))
  const visiblePrimary = after.filter((agent) => agent.mode === "primary" && agent.hidden !== true).map((agent) => agent.id)
  log.debug("agent.transform", { before, after, visiblePrimary })
  if (visiblePrimary.length !== 1 || visiblePrimary[0] !== "main") {
    log.debug("agent.transform.unexpected-primary", { visiblePrimary })
  }
}
