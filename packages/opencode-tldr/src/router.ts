import type {
  AgentProfile,
  CategoryProfile,
  Mode,
  ModelRef,
  PermissionRule,
  PluginConfig,
} from "../types"
import { fail } from "./errors"
import { allowRule, denyRule } from "./config/defaults"
import { dedupeRules, hostAction } from "./permissions"

export type RouteInput = {
  agent?: string
  category?: string
  model?: string
  description?: string
  parentModel?: ModelRef
  unavailableModels?: Set<string>
}

export type RouteResolution = {
  agent: AgentProfile
  category?: CategoryProfile
  model: ModelRef
  modelChain: ModelRef[]
  promptAppend: string
  tools: { allow: string[]; deny: string[] }
  writeCapable: boolean
  permissions: PermissionRule[]
}

export function modelKey(model: ModelRef): string {
  return `${model.providerID}/${model.id}`
}

const UNIVERSAL_TOOLS = [
  "read",
  "write",
  "edit",
  "shell",
  "grep",
  "glob",
  "skill",
  "webfetch",
  "task",
  "question",
  "todowrite",
  "browser",
]

function parseModel(value: string): ModelRef {
  const match = value.match(/^([^/#]+)\/([^#]+)(?:#(.+))?$/)
  if (!match) fail("E_ROUTE_NO_TARGET", `invalid model "${value}"`)
  return { providerID: match[1], id: match[2], ...(match[3] ? { variant: match[3] } : {}) }
}

function matchesRequirement(model: ModelRef, requirement: string | undefined): boolean {
  if (!requirement) return true
  const trimmed = requirement.trim()
  if (trimmed.includes("/")) {
    const [provider, id] = trimmed.split("/")
    const providerOK = provider === "*" || provider === model.providerID
    const idOK = id === "*" || id === model.id
    return providerOK && idOK
  }
  return trimmed === model.providerID || trimmed === model.id
}

function dedupeModels(models: ModelRef[]): ModelRef[] {
  const seen = new Set<string>()
  const out: ModelRef[] = []
  for (const entry of models) {
    const key = `${entry.providerID}/${entry.id}#${entry.variant ?? ""}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(entry)
  }
  return out
}

function modelChain(
  agent: AgentProfile,
  category: CategoryProfile | undefined,
  config: PluginConfig,
  parentModel?: ModelRef,
): ModelRef[] {
  const categoryModels = category
    ? [
        ...(Array.isArray(category.model) ? category.model : [category.model]),
        ...(category.fallback ?? []),
      ]
    : []
  const agentModels = [agent.model, ...(agent.fallback ?? [])].filter((entry): entry is ModelRef => Boolean(entry))
  const primary = agent.modelLocked ? [...agentModels, ...categoryModels] : [...categoryModels, ...agentModels]
  const suggested =
    category && !agent.modelLocked ? category.modelSuggested === true : agent.modelSuggested === true
  const fallbackTail = [
    config.root.model,
    ...(config.root.fallback ?? []),
    ...(parentModel ? [parentModel] : []),
  ]
  const ordered =
    suggested && parentModel && matchesRequirement(parentModel, category?.requiresModel)
      ? [parentModel, ...primary, ...fallbackTail]
      : [...primary, ...fallbackTail]
  const required = dedupeModels(ordered).filter((entry) => matchesRequirement(entry, category?.requiresModel))
  if (required.length === 0) failures.push(`no model satisfies requiresModel ${category?.requiresModel ?? ""}`)
  return required
}

const failures: string[] = []

function pickModel(
  agent: AgentProfile,
  category: CategoryProfile | undefined,
  config: PluginConfig,
  input: RouteInput,
): { model: ModelRef; chain: ModelRef[] } {
  failures.length = 0
  const chain = modelChain(agent, category, config, input.parentModel)
  if (chain.length === 0) fail("E_MODEL_UNAVAILABLE", failures[0] ?? `no model for agent ${agent.id}`)
  const chosen = chain.find((entry) => !input.unavailableModels?.has(modelKey(entry))) ?? chain[0]
  const variant = category?.variant ?? chosen.variant
  return {
    model: { ...chosen, ...(variant ? { variant } : {}) },
    chain,
  }
}

function agentWriteCapable(agent: AgentProfile): boolean {
  const allow = agent.tools?.allow ?? UNIVERSAL_TOOLS
  const deny = agent.tools?.deny ?? []
  return (allow.includes("write") || allow.includes("edit")) && !(deny.includes("write") && deny.includes("edit"))
}

export function resolveRoute(input: RouteInput, config: PluginConfig): RouteResolution {
  if (!input.agent && !input.category) fail("E_ROUTE_NO_TARGET", "agent or category is required")
  const agent = input.agent
    ? config.agents[input.agent]
    : config.agents.executor
  if (!agent) fail("E_ROUTE_NO_TARGET", `unknown agent ${input.agent}`)
  if (agent.mode === "primary" && input.agent)
    fail("E_ROUTE_NO_TARGET", `agent ${input.agent} is primary and cannot run as a subagent`)
  if (agent.id === "docs" && !config.docs.enabled)
    fail("E_ROUTE_NO_TARGET", "docs agent is disabled; route documentation work to writing + executor")

  const categoryID = input.category ?? (agent.id === "docs" ? config.docs.category : undefined)
  let category: CategoryProfile | undefined
  if (categoryID) {
    category = config.categories[categoryID]
    if (!category) fail("E_ROUTE_NO_TARGET", `unknown category ${categoryID}`)
    if (category.disabled) fail("E_MODEL_UNAVAILABLE", `category ${categoryID} is disabled`)
  }
  if (agent.categoryCompatible && category && !agent.categoryCompatible.includes(category.id))
    fail("E_ROUTE_NO_TARGET", `agent ${agent.id} is not compatible with category ${category.id}`)

  const agentAllow = agent.tools?.allow ?? UNIVERSAL_TOOLS
  const categoryAllow = category?.tools?.allow
  const allow = categoryAllow ? agentAllow.filter((tool) => categoryAllow.includes(tool)) : [...agentAllow]
  const deny = [...new Set([...(agent.tools?.deny ?? []), ...(category?.tools?.deny ?? [])])]
  const toolSet = allow.filter((tool) => !deny.includes(tool))

  const categoryDenies = deny.map((tool) => denyRule(hostAction(tool)))
  const permissions = dedupeRules([
    ...(agent.permissions.length > 0 ? agent.permissions : [allowRule("*", "*")]),
    ...categoryDenies,
  ])

  const explicit = input.model ? parseModel(input.model) : undefined
  const picked = explicit
    ? { model: explicit, chain: [explicit, ...modelChain(agent, category, config, input.parentModel)] }
    : pickModel(agent, category, config, input)

  return {
    agent,
    ...(category ? { category } : {}),
    model: picked.model,
    modelChain: dedupeModels(picked.chain),
    promptAppend: category?.promptAppend ?? "",
    tools: { allow: toolSet, deny },
    writeCapable: agentWriteCapable(agent),
    permissions,
  }
}

export function modeChildDenies(mode: Mode): PermissionRule[] {
  if (mode === "plan") return [denyRule("edit", "*")]
  return []
}
