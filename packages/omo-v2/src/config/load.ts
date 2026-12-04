import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import type { AgentProfile, CategoryProfile, ModelRef, PermissionRule, PluginConfig } from "../types"
import { fail, omoError } from "../errors"
import { deepMerge, isPlainObject, parseJsonc } from "../util/json"
import { resolveInside, within } from "../util/paths"
import { defaultConfig } from "./defaults"

export type ConfigSource = "defaults" | "global" | "project" | "options" | "env"

export type LoadConfigInput = {
  directory: string
  options?: Record<string, unknown>
  env?: Record<string, string | undefined>
}

export type LoadedConfig = {
  config: PluginConfig
  sources: ConfigSource[]
  files: { global?: string; project?: string }
}

const LOGICAL_ACTIONS = new Set([
  "*",
  "read",
  "edit",
  "write",
  "shell",
  "bash",
  "subagent",
  "task",
  "question",
  "webfetch",
  "mcp",
  "browser",
  "external_directory",
  "skill",
])

function readOptionalJsonc(path: string, env: Record<string, string | undefined>): unknown | undefined {
  if (!existsSync(path)) return undefined
  const text = readFileSync(path, "utf8")
  try {
    return parseJsonc(text)
  } catch (error) {
    fail("E_CONFIG_INVALID", `cannot parse ${path}: ${String(error)}`)
  }
}

function parseModelRef(value: unknown, where: string): ModelRef {
  if (typeof value === "string") {
    const match = value.match(/^([^/#]+)\/([^#]+)(?:#(.+))?$/)
    if (!match) fail("E_CONFIG_INVALID", `${where}: invalid model "${value}" (expected provider/model[#variant])`)
    return {
      providerID: match[1],
      id: match[2],
      ...(match[3] ? { variant: match[3] } : {}),
    }
  }
  if (isPlainObject(value) && typeof value.providerID === "string" && typeof value.id === "string") {
    if (value.variant !== undefined && typeof value.variant !== "string")
      fail("E_CONFIG_INVALID", `${where}: variant must be a string`)
    return {
      providerID: value.providerID,
      id: value.id,
      ...(typeof value.variant === "string" ? { variant: value.variant } : {}),
    }
  }
  return fail("E_CONFIG_INVALID", `${where}: invalid model ref`)
}

function normalizeModelList(value: unknown, where: string): ModelRef[] | undefined {
  if (value === undefined) return undefined
  const list = Array.isArray(value) ? value : [value]
  return list.map((entry, index) => parseModelRef(entry, `${where}[${index}]`))
}

function normalizePermissionRules(value: unknown, where: string): PermissionRule[] {
  if (!Array.isArray(value)) fail("E_CONFIG_INVALID", `${where}: permissions must be an array`)
  return value.map((entry, index) => {
    if (!isPlainObject(entry)) fail("E_CONFIG_INVALID", `${where}[${index}]: rule must be an object`)
    const action = entry.action
    const resource = entry.resource
    const effect = entry.effect
    if (typeof action !== "string" || !(LOGICAL_ACTIONS.has(action) || action.startsWith("tool:")))
      fail("E_CONFIG_INVALID", `${where}[${index}]: unknown permission action ${String(action)}`)
    if (typeof resource !== "string" || resource.length === 0)
      fail("E_CONFIG_INVALID", `${where}[${index}]: resource must be a non-empty string`)
    if (effect !== "allow" && effect !== "deny" && effect !== "ask")
      fail("E_CONFIG_INVALID", `${where}[${index}]: effect must be allow, deny or ask`)
    return { action, resource, effect }
  })
}

function normalizeAgent(id: string, raw: unknown, base: AgentProfile | undefined): AgentProfile {
  if (!isPlainObject(raw)) fail("E_CONFIG_INVALID", `agents.${id}: must be an object`)
  const mode = raw.mode ?? base?.mode
  if (mode !== "primary" && mode !== "subagent" && mode !== "all")
    fail("E_CONFIG_INVALID", `agents.${id}.mode: must be primary, subagent or all`)
  const permissions =
    raw.permissions === undefined
      ? (base?.permissions ?? [])
      : normalizePermissionRules(raw.permissions, `agents.${id}.permissions`)
  const model = raw.model === undefined ? base?.model : parseModelRef(raw.model, `agents.${id}.model`)
  const fallback =
    raw.fallback === undefined ? base?.fallback : normalizeModelList(raw.fallback, `agents.${id}.fallback`)
  if (!model) fail("E_CONFIG_INVALID", `agents.${id}.model: required`)
  return {
    id,
    ...(typeof raw.name === "string" ? { name: raw.name } : base?.name ? { name: base.name } : {}),
    ...(typeof raw.description === "string"
      ? { description: raw.description }
      : base?.description
        ? { description: base.description }
        : {}),
    mode,
    ...(raw.hidden === undefined ? (base?.hidden === undefined ? {} : { hidden: base.hidden }) : { hidden: Boolean(raw.hidden) }),
    model,
    ...(raw.model !== undefined ? { modelSuggested: false } : base?.modelSuggested ? { modelSuggested: true } : {}),
    ...(fallback ? { fallback } : {}),
    ...(raw.modelLocked === undefined
      ? base?.modelLocked === undefined
        ? {}
        : { modelLocked: base.modelLocked }
      : { modelLocked: Boolean(raw.modelLocked) }),
    ...(typeof raw.system === "string" ? { system: raw.system } : base?.system ? { system: base.system } : {}),
    ...(typeof raw.instructions === "string" || isPlainObject(raw.instructions)
      ? { instructions: raw.instructions as AgentProfile["instructions"] }
      : base?.instructions
        ? { instructions: base.instructions }
        : {}),
    permissions,
    ...(isPlainObject(raw.tools)
      ? {
          tools: {
            ...(Array.isArray(raw.tools.allow) ? { allow: raw.tools.allow as string[] } : base?.tools?.allow ? { allow: base.tools.allow } : {}),
            ...(Array.isArray(raw.tools.deny) ? { deny: raw.tools.deny as string[] } : base?.tools?.deny ? { deny: base.tools.deny } : {}),
          },
        }
      : base?.tools
        ? { tools: base.tools }
        : {}),
    ...(typeof raw.steps === "number" ? { steps: raw.steps } : base?.steps ? { steps: base.steps } : {}),
    ...(Array.isArray(raw.categoryCompatible)
      ? { categoryCompatible: raw.categoryCompatible as string[] }
      : base?.categoryCompatible
        ? { categoryCompatible: base.categoryCompatible }
        : {}),
    phase:
      raw.phase === 1 || raw.phase === 2 || raw.phase === 3
        ? raw.phase
        : (base?.phase ?? 1),
  }
}

function normalizeCategory(id: string, raw: unknown, base: CategoryProfile | undefined): CategoryProfile {
  if (!isPlainObject(raw)) fail("E_CONFIG_INVALID", `categories.${id}: must be an object`)
  const modelValue = raw.model ?? base?.model
  if (modelValue === undefined) fail("E_CONFIG_INVALID", `categories.${id}.model: required`)
  const models = Array.isArray(modelValue)
    ? modelValue.map((entry, index) => parseModelRef(entry, `categories.${id}.model[${index}]`))
    : parseModelRef(modelValue, `categories.${id}.model`)
  const promptAppend = raw.promptAppend ?? base?.promptAppend ?? ""
  if (typeof promptAppend !== "string") fail("E_CONFIG_INVALID", `categories.${id}.promptAppend: must be a string`)
  return {
    id,
    model: models,
    ...(raw.model !== undefined ? { modelSuggested: false } : base?.modelSuggested ? { modelSuggested: true } : {}),
    ...(raw.fallback === undefined
      ? base?.fallback
        ? { fallback: base.fallback }
        : {}
      : { fallback: normalizeModelList(raw.fallback, `categories.${id}.fallback`) }),
    ...(typeof raw.variant === "string" ? { variant: raw.variant } : base?.variant ? { variant: base.variant } : {}),
    promptAppend,
    ...(isPlainObject(raw.tools)
      ? {
          tools: {
            ...(Array.isArray(raw.tools.allow) ? { allow: raw.tools.allow as string[] } : base?.tools?.allow ? { allow: base.tools.allow } : {}),
            ...(Array.isArray(raw.tools.deny) ? { deny: raw.tools.deny as string[] } : base?.tools?.deny ? { deny: base.tools.deny } : {}),
          },
        }
      : base?.tools
        ? { tools: base.tools }
        : {}),
    ...(typeof raw.requiresModel === "string" ? { requiresModel: raw.requiresModel } : {}),
    ...(typeof raw.temperature === "number" ? { temperature: raw.temperature } : {}),
    ...(typeof raw.topP === "number" ? { topP: raw.topP } : {}),
    ...(typeof raw.maxTokens === "number" ? { maxTokens: raw.maxTokens } : {}),
    ...(typeof raw.disabled === "boolean" ? { disabled: raw.disabled } : base?.disabled ? { disabled: true } : {}),
  }
}

function normalizeConfig(raw: unknown, base: PluginConfig): PluginConfig {
  if (!isPlainObject(raw)) fail("E_CONFIG_INVALID", "config must be an object")
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1)
    fail("E_CONFIG_VERSION", `unsupported schemaVersion ${String(raw.schemaVersion)}`)
  const merged = deepMerge(base, raw) as PluginConfig
  const agentsRaw = isPlainObject(raw.agents) ? raw.agents : {}
  const categoriesRaw = isPlainObject(raw.categories) ? raw.categories : {}
  const agents: Record<string, AgentProfile> = { ...base.agents }
  for (const [id, entry] of Object.entries(agentsRaw)) {
    agents[id] = normalizeAgent(id, entry, base.agents[id])
  }
  const categories: Record<string, CategoryProfile> = { ...base.categories }
  for (const [id, entry] of Object.entries(categoriesRaw)) {
    categories[id] = normalizeCategory(id, entry, base.categories[id])
  }
  const mainModelExplicit = isPlainObject(raw.main) && raw.main.model !== undefined
  const mainModelValue = mainModelExplicit ? raw.main.model : merged.main.model
  const mainModel = parseModelRef(mainModelValue, "main.model")
  if (mainModelExplicit) {
    if (agents.main) {
      agents.main = { ...agents.main, model: mainModel, modelSuggested: false }
    }
    for (const [id, agent] of Object.entries(agents)) {
      if (id === "main" || !agent.modelSuggested) continue
      const prev = agent.model
      const fallback = prev ? [prev, ...(agent.fallback ?? [])] : agent.fallback
      agents[id] = { ...agent, model: mainModel, ...(fallback ? { fallback } : {}) }
    }
    for (const [id, category] of Object.entries(categories)) {
      if (!category.modelSuggested) continue
      const prev = Array.isArray(category.model) ? category.model : [category.model]
      categories[id] = {
        ...category,
        model: mainModel,
        fallback: [...prev, ...(category.fallback ?? [])],
      }
    }
  }
  const planModel =
    merged.plan.model === undefined ? undefined : parseModelRef(merged.plan.model, "plan.model")
  return {
    ...merged,
    schemaVersion: 1,
    main: {
      ...merged.main,
      model: mainModel,
      ...(merged.main.fallback === undefined
        ? {}
        : { fallback: normalizeModelList(merged.main.fallback, "main.fallback") }),
    },
    plan: {
      ...merged.plan,
      ...(planModel ? { model: planModel } : {}),
    },
    agents,
    categories,
  }
}

function assertProjectNarrowing(projectRaw: unknown, effectiveBeforeProject: PluginConfig): void {
  if (!isPlainObject(projectRaw)) fail("E_CONFIG_INVALID", "project config must be an object")
  const widen = (message: string) => fail("E_CONFIG_PROJECT_WIDEN", message)

  for (const key of ["main", "plan"] as const) {
    if (isPlainObject(projectRaw[key])) {
      const section = projectRaw[key] as Record<string, unknown>
      if (section.model !== undefined) widen(`project config cannot set ${key}.model`)
      if (section.fallback !== undefined) widen(`project config cannot set ${key}.fallback`)
      if (section.headers !== undefined || section.endpoint !== undefined || section.env !== undefined)
        widen(`project config cannot set ${key} connection fields`)
    }
  }

  if (isPlainObject(projectRaw.agents)) {
    for (const [id, entry] of Object.entries(projectRaw.agents)) {
      if (!isPlainObject(entry)) continue
      for (const field of ["model", "fallback", "modelLocked"]) {
        if (entry[field] !== undefined) widen(`project config cannot set agents.${id}.${field}`)
      }
      if (Array.isArray(entry.permissions)) {
        const baseRules = effectiveBeforeProject.agents[id]?.permissions ?? []
        for (const rule of entry.permissions) {
          if (!isPlainObject(rule) || rule.effect !== "allow") continue
          const same = baseRules.some(
            (baseRule) =>
              baseRule.effect === "allow" &&
              baseRule.action === rule.action &&
              baseRule.resource === rule.resource,
          )
          if (!same)
            widen(
              `project config cannot add allow rule ${String(rule.action)} ${String(rule.resource)} for agent ${id}`,
            )
        }
      }
    }
  }

  if (isPlainObject(projectRaw.mcp) && Array.isArray(projectRaw.mcp.allowlist)) {
    const base = new Set(effectiveBeforeProject.mcp.allowlist)
    for (const name of projectRaw.mcp.allowlist) {
      if (typeof name !== "string" || !base.has(name))
        widen(`project config cannot add MCP allowlist entry ${String(name)}`)
    }
  }

  if (isPlainObject(projectRaw.plan) && projectRaw.plan.requireApproval === false)
    widen("project config cannot disable plan.requireApproval")

  if (isPlainObject(projectRaw.limits) && projectRaw.limits.requireGates === false)
    widen("project config cannot disable limits.requireGates")
  if (isPlainObject(projectRaw.limits) && Array.isArray(projectRaw.limits.verificationCommands)) {
    const base = new Set(
      effectiveBeforeProject.limits.verificationCommands.map((command) => command.argv.join("\u0000")),
    )
    for (const entry of projectRaw.limits.verificationCommands) {
      const argv = isPlainObject(entry) ? entry.argv : entry
      if (!Array.isArray(argv) || argv.some((part) => typeof part !== "string"))
        fail("E_CONFIG_INVALID", "project limits.verificationCommands entries must be { argv: string[] }")
      if (!base.has(argv.join("\u0000")))
        widen(`project config cannot add verification command ${argv.join(" ")}`)
    }
  }

  if (isPlainObject(projectRaw.limits)) {
    for (const key of ["maxParallelTasks", "subagentDepth"] as const) {
      if (projectRaw.limits[key] === undefined) continue
      const value = Number(projectRaw.limits[key])
      if (!Number.isFinite(value) || value > Number(effectiveBeforeProject.limits[key]))
        widen(`project config cannot raise limits.${key}`)
    }
  }

  if (isPlainObject(projectRaw.writeScope)) {
    const writeScope = projectRaw.writeScope
    if (writeScope.enabled !== undefined) {
      if (typeof writeScope.enabled !== "boolean")
        fail("E_CONFIG_INVALID", "project writeScope.enabled must be a boolean")
      if (writeScope.enabled) widen("project config cannot enable writeScope")
    }
    for (const key of ["maxTasks", "ttlMinutes"] as const) {
      const value = writeScope[key]
      if (value === undefined) continue
      if (typeof value !== "number")
        fail("E_CONFIG_INVALID", `project writeScope.${key} must be a number`)
      if (value > effectiveBeforeProject.writeScope[key])
        widen(`project config cannot raise writeScope.${key}`)
    }
  }

  if (isPlainObject(projectRaw.dag)) {
    const dag = projectRaw.dag
    if (dag.enabled !== undefined) {
      if (typeof dag.enabled !== "boolean") fail("E_CONFIG_INVALID", "project dag.enabled must be a boolean")
      if (dag.enabled) widen("project config cannot enable dag")
    }
    for (const key of ["maxNodesPerRun", "maxRunsPerSession", "maxParallelNodes", "maxPromptBytes", "maxResultBytes"] as const) {
      const value = dag[key]
      if (value === undefined) continue
      if (typeof value !== "number") fail("E_CONFIG_INVALID", `project dag.${key} must be a number`)
      if (value > effectiveBeforeProject.dag[key]) widen(`project config cannot raise dag.${key}`)
    }
  }

  if (isPlainObject(projectRaw.docs)) {
    const docs = projectRaw.docs
    if (docs.enabled !== undefined) {
      if (typeof docs.enabled !== "boolean") fail("E_CONFIG_INVALID", "project docs.enabled must be a boolean")
      if (docs.enabled) widen("project config cannot enable docs")
    }
    if (docs.category !== undefined) {
      if (typeof docs.category !== "string") fail("E_CONFIG_INVALID", "project docs.category must be a string")
      if (!(docs.category in effectiveBeforeProject.categories))
        fail("E_CONFIG_INVALID", `project docs.category references unknown category ${docs.category}`)
    }
  }

  if (isPlainObject(projectRaw.team)) {
    const team = projectRaw.team
    if (team.enabled !== undefined) {
      if (typeof team.enabled !== "boolean") fail("E_CONFIG_INVALID", "project team.enabled must be a boolean")
      if (team.enabled) widen("project config cannot enable team")
    }
    for (const key of ["maxMembers", "maxParallelMembers", "maxMessages", "maxMessageBytes", "maxUnreadBytes", "maxWallClockMinutes"] as const) {
      const value = team[key]
      if (value === undefined) continue
      if (typeof value !== "number") fail("E_CONFIG_INVALID", `project team.${key} must be a number`)
      if (value > effectiveBeforeProject.team[key]) widen(`project config cannot raise team.${key}`)
    }
  }
  if (isPlainObject(projectRaw.memory)) {
    const memory = projectRaw.memory as Record<string, unknown>
    if (memory.enabled !== undefined) {
      if (typeof memory.enabled !== "boolean") fail("E_CONFIG_INVALID", "project memory.enabled must be a boolean")
      if (memory.enabled) widen("project config cannot enable memory")
    }
    if (memory.scope !== undefined) {
      const rank: Record<string, number> = { none: 0, project: 1, user: 1, both: 2 }
      if (typeof memory.scope !== "string" || !(memory.scope in rank))
        fail("E_CONFIG_INVALID", "project memory.scope must be project, user, both or none")
      if (rank[memory.scope] > rank[effectiveBeforeProject.memory.scope])
        widen("project config cannot widen memory.scope")
    }
    if (memory.sync !== undefined) {
      const sync = memory.sync
      if (isPlainObject(sync) && sync.enabled === true) widen("project config cannot enable memory sync")
    }
    for (const section of ["facts", "reflection", "dream", "recall"] as const) {
      const value = memory[section]
      if (!isPlainObject(value) || value.enabled === undefined) continue
      if (typeof value.enabled !== "boolean")
        fail("E_CONFIG_INVALID", `project memory.${section}.enabled must be a boolean`)
      if (value.enabled) widen(`project config cannot enable memory.${section}`)
    }
  }
}

function envOverrides(env: Record<string, string | undefined>): Record<string, unknown> {
  const patch: Record<string, unknown> = {}
  if (env.OMO_V2_PROFILE) patch.profile = env.OMO_V2_PROFILE
  if (env.OMO_V2_MAIN_MODEL) patch.main = { model: env.OMO_V2_MAIN_MODEL }
  if (env.OMO_V2_PLAN_DIR) patch.plan = { planDir: env.OMO_V2_PLAN_DIR }
  if (env.OMO_V2_REQUIRE_APPROVAL) patch.plan = { ...(patch.plan as object), requireApproval: env.OMO_V2_REQUIRE_APPROVAL === "true" }
  if (env.OMO_V2_STORAGE_ROOT) patch.storage = { root: env.OMO_V2_STORAGE_ROOT }
  if (env.OMO_V2_MAX_CONTINUATIONS) patch.limits = { maxContinuations: Number(env.OMO_V2_MAX_CONTINUATIONS) }
  if (env.OMO_V2_SUBAGENT_DEPTH) patch.limits = { ...(patch.limits as object), subagentDepth: Number(env.OMO_V2_SUBAGENT_DEPTH) }
  if (env.OMO_V2_VERIFICATION_COMMANDS) {
    let parsed: unknown
    try {
      parsed = JSON.parse(env.OMO_V2_VERIFICATION_COMMANDS)
    } catch (error) {
      fail("E_CONFIG_INVALID", `OMO_V2_VERIFICATION_COMMANDS is not valid JSON: ${String(error)}`)
    }
    if (!Array.isArray(parsed)) fail("E_CONFIG_INVALID", "OMO_V2_VERIFICATION_COMMANDS must be a JSON array")
    const commands = parsed.map((entry) => {
      const argv = Array.isArray(entry) ? entry : isPlainObject(entry) ? entry.argv : undefined
      if (!Array.isArray(argv) || argv.length === 0 || argv.some((part) => typeof part !== "string"))
        fail("E_CONFIG_INVALID", "OMO_V2_VERIFICATION_COMMANDS entries must be string arrays")
      return { argv: argv as string[] }
    })
    patch.limits = { ...(patch.limits as object), verificationCommands: commands }
  }
  return patch
}

function validate(config: PluginConfig, directory: string): void {
  if (!Array.isArray(config.limits.verificationCommands))
    fail("E_CONFIG_INVALID", "limits.verificationCommands must be an array")
  for (const [index, command] of config.limits.verificationCommands.entries()) {
    const argv = (command as { argv?: unknown } | undefined)?.argv
    if (!Array.isArray(argv) || argv.length === 0 || argv.some((part) => typeof part !== "string"))
      fail("E_CONFIG_INVALID", `limits.verificationCommands[${index}].argv must be a non-empty string array`)
  }
  if (config.plan.requireApproval !== true)
    fail("E_CONFIG", "plan.requireApproval must be true in Phase 1")
  resolveInside(directory, config.plan.planDir)
  resolveInside(directory, config.storage.root)
  if (!Number.isFinite(config.limits.maxParallelTasks) || config.limits.maxParallelTasks < 1)
    fail("E_CONFIG_INVALID", "limits.maxParallelTasks must be >= 1")
  if (!Number.isFinite(config.limits.subagentDepth) || config.limits.subagentDepth < 1)
    fail("E_CONFIG_INVALID", "limits.subagentDepth must be >= 1")
  if (typeof config.writeScope.enabled !== "boolean")
    fail("E_CONFIG_INVALID", "writeScope.enabled must be a boolean")
  if (!Number.isInteger(config.writeScope.maxTasks) || config.writeScope.maxTasks < 1 || config.writeScope.maxTasks > 8)
    fail("E_CONFIG_INVALID", "writeScope.maxTasks must be an integer in 1..8")
  if (
    !Number.isInteger(config.writeScope.ttlMinutes) ||
    config.writeScope.ttlMinutes < 1 ||
    config.writeScope.ttlMinutes > 1440
  )
    fail("E_CONFIG_INVALID", "writeScope.ttlMinutes must be an integer in 1..1440")
  if (typeof config.dag.enabled !== "boolean") fail("E_CONFIG_INVALID", "dag.enabled must be a boolean")
  if (!Number.isInteger(config.dag.maxNodesPerRun) || config.dag.maxNodesPerRun < 1 || config.dag.maxNodesPerRun > 64)
    fail("E_CONFIG_INVALID", "dag.maxNodesPerRun must be an integer in 1..64")
  if (!Number.isInteger(config.dag.maxRunsPerSession) || config.dag.maxRunsPerSession < 1 || config.dag.maxRunsPerSession > 16)
    fail("E_CONFIG_INVALID", "dag.maxRunsPerSession must be an integer in 1..16")
  if (!Number.isInteger(config.dag.maxParallelNodes) || config.dag.maxParallelNodes < 1 || config.dag.maxParallelNodes > 8)
    fail("E_CONFIG_INVALID", "dag.maxParallelNodes must be an integer in 1..8")
  if (!Number.isInteger(config.dag.maxPromptBytes) || config.dag.maxPromptBytes < 1)
    fail("E_CONFIG_INVALID", "dag.maxPromptBytes must be a positive integer")
  if (!Number.isInteger(config.dag.maxResultBytes) || config.dag.maxResultBytes < 1)
    fail("E_CONFIG_INVALID", "dag.maxResultBytes must be a positive integer")
  if (typeof config.docs.enabled !== "boolean") fail("E_CONFIG_INVALID", "docs.enabled must be a boolean")
  if (typeof config.docs.category !== "string" || !(config.docs.category in config.categories))
    fail("E_CONFIG_INVALID", `docs.category references unknown category ${String(config.docs.category)}`)
  if (typeof config.team.enabled !== "boolean") fail("E_CONFIG_INVALID", "team.enabled must be a boolean")
  if (!Number.isInteger(config.team.maxMembers) || config.team.maxMembers < 1 || config.team.maxMembers > 8)
    fail("E_CONFIG_INVALID", "team.maxMembers must be an integer in 1..8")
  if (!Number.isInteger(config.team.maxParallelMembers) || config.team.maxParallelMembers < 1 || config.team.maxParallelMembers > 8)
    fail("E_CONFIG_INVALID", "team.maxParallelMembers must be an integer in 1..8")
  if (!Number.isInteger(config.team.maxMessages) || config.team.maxMessages < 1 || config.team.maxMessages > 10000)
    fail("E_CONFIG_INVALID", "team.maxMessages must be an integer in 1..10000")
  if (!Number.isInteger(config.team.maxMessageBytes) || config.team.maxMessageBytes < 1024 || config.team.maxMessageBytes > 262144)
    fail("E_CONFIG_INVALID", "team.maxMessageBytes must be an integer in 1024..262144")
  if (!Number.isInteger(config.team.maxUnreadBytes) || config.team.maxUnreadBytes < config.team.maxMessageBytes)
    fail("E_CONFIG_INVALID", "team.maxUnreadBytes must be an integer >= team.maxMessageBytes")
  if (!Number.isInteger(config.team.maxWallClockMinutes) || config.team.maxWallClockMinutes < 1 || config.team.maxWallClockMinutes > 1440)
    fail("E_CONFIG_INVALID", "team.maxWallClockMinutes must be an integer in 1..1440")
  if (typeof config.memory.enabled !== "boolean") fail("E_CONFIG_INVALID", "memory.enabled must be a boolean")
  if (config.memory.sync.enabled) fail("E_CONFIG_MEMORY_SYNC_UNSUPPORTED", "memory sync is not supported")
  if (!["project", "user", "both", "none"].includes(config.memory.scope))
    fail("E_CONFIG_INVALID", "memory.scope must be project, user, both or none")
  if (!Number.isInteger(config.memory.maxFileBytes) || config.memory.maxFileBytes < 1024)
    fail("E_CONFIG_INVALID", "memory.maxFileBytes must be an integer >= 1024")
  if (!Number.isInteger(config.memory.facts.maxPayloadBytes) || config.memory.facts.maxPayloadBytes < 1024)
    fail("E_CONFIG_INVALID", "memory.facts.maxPayloadBytes must be an integer >= 1024")
  if (!Number.isInteger(config.memory.recall.maxItems) || config.memory.recall.maxItems < 1 || config.memory.recall.maxItems > 5)
    fail("E_CONFIG_INVALID", "memory.recall.maxItems must be an integer in 1..5")
  if (config.memory.recall.mode !== "lexical" && config.memory.recall.mode !== "judge")
    fail("E_CONFIG_INVALID", "memory.recall.mode must be lexical or judge")
  if (!Number.isInteger(config.memory.reflection.timeoutMinutes) || config.memory.reflection.timeoutMinutes < 1)
    fail("E_CONFIG_INVALID", "memory.reflection.timeoutMinutes must be a positive integer")
  for (const [id, agent] of Object.entries(config.agents)) {
    if (agent.categoryCompatible) {
      for (const category of agent.categoryCompatible) {
        if (!config.categories[category])
          fail("E_CONFIG_INVALID", `agents.${id}.categoryCompatible references unknown category ${category}`)
      }
    }
    for (const rule of agent.permissions) {
      if (!(LOGICAL_ACTIONS.has(rule.action) || rule.action.startsWith("tool:")))
        fail("E_CONFIG_INVALID", `agents.${id}: unmapped permission action ${rule.action}`)
    }
  }
  for (const [id, category] of Object.entries(config.categories)) {
    if (category.promptAppend === undefined)
      fail("E_CONFIG_INVALID", `categories.${id}.promptAppend is required`)
    if (Array.isArray(category.model) && category.model.length === 0)
      fail("E_CONFIG_INVALID", `categories.${id}.model must not be empty`)
  }
}

function mergeProjectPermissions(projectRaw: unknown, base: PluginConfig): unknown {
  if (!isPlainObject(projectRaw) || !isPlainObject(projectRaw.agents)) return projectRaw
  const merged = structuredClone(projectRaw) as Record<string, unknown>
  const agents = merged.agents as Record<string, unknown>
  for (const [id, entry] of Object.entries(agents)) {
    if (!isPlainObject(entry) || !Array.isArray(entry.permissions)) continue
    const baseRules = base.agents[id]?.permissions ?? []
    entry.permissions = [...baseRules, ...entry.permissions]
  }
  return merged
}

export function loadConfig(input: LoadConfigInput): LoadedConfig {
  const env = input.env ?? (process.env as Record<string, string | undefined>)
  const directory = input.directory
  const sources: ConfigSource[] = ["defaults"]
  let config = defaultConfig(directory)

  const defaultGlobal = existsSync(join(homedir(), ".omo", "tldr.jsonc"))
    ? join(homedir(), ".omo", "tldr.jsonc")
    : existsSync(join(homedir(), ".omo", "omo-v2.jsonc"))
      ? join(homedir(), ".omo", "omo-v2.jsonc")
      : join(homedir(), ".omo", "tldr.jsonc")
  const defaultProject = existsSync(join(directory, ".omo", "tldr.jsonc"))
    ? join(directory, ".omo", "tldr.jsonc")
    : existsSync(join(directory, ".omo", "omo-v2.jsonc"))
      ? join(directory, ".omo", "omo-v2.jsonc")
      : join(directory, ".omo", "tldr.jsonc")
  const globalPath = env.TLDR_CONFIG_GLOBAL ?? env.OMO_V2_CONFIG_GLOBAL ?? defaultGlobal
  const projectPath = env.TLDR_CONFIG_PROJECT ?? env.OMO_V2_CONFIG_PROJECT ?? defaultProject

  const globalRaw = readOptionalJsonc(globalPath, env)
  if (globalRaw !== undefined) {
    sources.push("global")
    config = normalizeConfig(globalRaw, config)
  }

  const beforeProject = config
  const projectRaw = readOptionalJsonc(projectPath, env)
  if (projectRaw !== undefined) {
    sources.push("project")
    assertProjectNarrowing(projectRaw, beforeProject)
    config = normalizeConfig(mergeProjectPermissions(projectRaw, beforeProject), config)
  }

  if (input.options && Object.keys(input.options).length > 0) {
    sources.push("options")
    config = normalizeConfig(input.options, config)
  }

  const envPatch = envOverrides(env)
  if (Object.keys(envPatch).length > 0) {
    sources.push("env")
    config = normalizeConfig(envPatch, config)
  }

  config = normalizeConfig(config, config)
  validate(config, directory)

  const globalExists = existsSync(globalPath)
  const projectExists = existsSync(projectPath)
  if (projectExists && !within(directory, resolve(directory, projectPath)))
    fail("E_CONFIG", `project config escapes project root: ${projectPath}`)

  return {
    config,
    sources,
    files: {
      ...(globalExists ? { global: globalPath } : {}),
      ...(projectExists ? { project: projectPath } : {}),
    },
  }
}

export function parseConfigForTests(raw: unknown, directory = process.cwd(), env: Record<string, string | undefined> = {}) {
  try {
    return { ok: true as const, value: loadConfig({ directory, options: raw as Record<string, unknown>, env }) }
  } catch (error) {
    return { ok: false as const, error: omoError("E_CONFIG_INVALID", String(error)) }
  }
}
