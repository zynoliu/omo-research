import { fail } from "../errors"
import { scanSecrets } from "../memory/secrets"
import type { PluginConfig } from "../types"
import { canonicalJson, isPlainObject, sha256 } from "../util/json"
import type { CompiledDag, DagDefinition, DagNodeCounts, DagNodeSpec, DagSchedulerSpec } from "./types"

const NODE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const SCHEDULER: DagSchedulerSpec = {
  waveAdmission: "dependency-frontier",
  failurePolicy: "continue-independent",
  dependencyData: "filesystem-only",
}

function definitionOf(raw: unknown): DagDefinition {
  if (!isPlainObject(raw)) fail("E_DAG_DEFINITION", "definition must be an object")
  if (raw.schemaVersion !== 1) fail("E_DAG_DEFINITION", "definition.schemaVersion must be 1")
  return raw as unknown as DagDefinition
}

function schedulerOf(raw: unknown): DagSchedulerSpec {
  if (raw === undefined) return SCHEDULER
  if (!isPlainObject(raw)) fail("E_DAG_DEFINITION", "scheduler must be an object")
  if (
    raw.waveAdmission !== SCHEDULER.waveAdmission ||
    raw.failurePolicy !== SCHEDULER.failurePolicy ||
    raw.dependencyData !== SCHEDULER.dependencyData
  )
    fail("E_DAG_DEFINITION", "scheduler values are fixed: dependency-frontier, continue-independent, filesystem-only")
  return SCHEDULER
}

function nodeOf(raw: unknown, index: number, config: PluginConfig, maxPromptBytes: number): DagNodeSpec {
  if (!isPlainObject(raw)) fail("E_DAG_DEFINITION", `nodes[${index}] must be an object`)
  const id = raw.id
  if (typeof id !== "string" || !NODE_ID.test(id) || id === "." || id === "..")
    fail("E_DAG_DEFINITION", `nodes[${index}].id is not a safe token`)
  const prompt = raw.prompt
  if (typeof prompt !== "string" || !prompt.trim()) fail("E_DAG_DEFINITION", `node ${id}: prompt is required`)
  if (Buffer.byteLength(prompt) > maxPromptBytes)
    fail("E_DAG_DEFINITION", `node ${id}: prompt exceeds ${maxPromptBytes} bytes`)
  if (scanSecrets(prompt).length > 0) fail("E_DAG_PROMPT_SECRET", `node ${id}: prompt contains a secret`)
  const category = typeof raw.category === "string" && raw.category.trim() ? raw.category.trim() : undefined
  const agent = typeof raw.agent === "string" && raw.agent.trim() ? raw.agent.trim() : undefined
  if ((category && agent) || (!category && !agent))
    fail("E_DAG_ROUTE", `node ${id}: exactly one of category or agent is required`)
  if (agent) {
    const profile = config.agents[agent]
    if (!profile) fail("E_DAG_ROUTE", `node ${id}: unknown agent ${agent}`)
    if (profile.mode === "primary") fail("E_DAG_ROUTE", `node ${id}: agent ${agent} is primary and cannot run as a node`)
  }
  if (category && !config.categories[category]) fail("E_DAG_ROUTE", `node ${id}: unknown category ${category}`)
  const model = typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : undefined
  if (model && !agent) fail("E_DAG_ROUTE", `node ${id}: model is only allowed with an agent route`)
  if (raw.dependsOn !== undefined && (!Array.isArray(raw.dependsOn) || raw.dependsOn.some((dep) => typeof dep !== "string")))
    fail("E_DAG_DEFINITION", `node ${id}: dependsOn must be a string array`)
  const dependsOn = [...new Set((raw.dependsOn as string[] | undefined) ?? [])]
  if (dependsOn.includes(id)) fail("E_DAG_DEFINITION", `node ${id}: a node cannot depend on itself`)
  const write = raw.write === true
  const worktree = raw.worktree === true
  if (write && !worktree) fail("E_DAG_WRITE_SCOPE_REQUIRED", `node ${id}: a write node requires worktree: true`)
  if (raw.taskSummary !== undefined && (typeof raw.taskSummary !== "string" || raw.taskSummary.length > 80))
    fail("E_DAG_DEFINITION", `node ${id}: taskSummary must be a string <= 80 characters`)
  if (raw.description !== undefined && (typeof raw.description !== "string" || raw.description.length > 500))
    fail("E_DAG_DEFINITION", `node ${id}: description must be a string <= 500 characters`)
  return {
    id,
    ...(typeof raw.label === "string" && raw.label.trim() ? { label: raw.label.trim() } : {}),
    prompt,
    ...(category ? { category } : {}),
    ...(agent ? { agent } : {}),
    ...(model ? { model } : {}),
    dependsOn,
    ...(typeof raw.taskSummary === "string" ? { taskSummary: raw.taskSummary } : {}),
    ...(typeof raw.description === "string" ? { description: raw.description } : {}),
    ...(worktree ? { worktree: true } : {}),
    ...(write ? { write: true } : {}),
  }
}

export function nodeFingerprint(spec: DagNodeSpec): string {
  return sha256(
    canonicalJson({
      id: spec.id,
      label: spec.label ?? null,
      prompt: spec.prompt,
      route: { category: spec.category ?? null, agent: spec.agent ?? null, model: spec.model ?? null },
      dependsOn: [...spec.dependsOn].sort(),
      taskSummary: spec.taskSummary ?? null,
      description: spec.description ?? null,
      worktree: spec.worktree === true,
      write: spec.write === true,
    }),
  )
}

export function definitionFingerprint(definition: DagDefinition, nodes: DagNodeSpec[]): string {
  return sha256(
    canonicalJson({
      name: definition.name,
      scheduler: definition.scheduler,
      nodes: nodes.map((spec) => ({
        id: spec.id,
        label: spec.label ?? null,
        prompt: spec.prompt,
        route: { category: spec.category ?? null, agent: spec.agent ?? null, model: spec.model ?? null },
        dependsOn: [...spec.dependsOn].sort(),
        taskSummary: spec.taskSummary ?? null,
        description: spec.description ?? null,
        worktree: spec.worktree === true,
        write: spec.write === true,
      })),
    }),
  )
}

function topological(nodes: DagNodeSpec[]): { order: string[]; waves: Array<{ index: number; nodeIDs: string[] }> } {
  const byID = new Map(nodes.map((node) => [node.id, node]))
  const indegree = new Map(nodes.map((node) => [node.id, node.dependsOn.length]))
  const dependents = new Map<string, string[]>()
  for (const node of nodes) for (const dep of node.dependsOn) dependents.set(dep, [...(dependents.get(dep) ?? []), node.id])
  const ready = nodes.filter((node) => node.dependsOn.length === 0).map((node) => node.id)
  const order: string[] = []
  while (ready.length > 0) {
    ready.sort()
    const id = ready.shift() as string
    order.push(id)
    for (const dependent of dependents.get(id) ?? []) {
      const remaining = (indegree.get(dependent) ?? 0) - 1
      indegree.set(dependent, remaining)
      if (remaining === 0) ready.push(dependent)
    }
  }
  if (order.length !== nodes.length) fail("E_DAG_DEFINITION", "dependency graph contains a cycle")
  const depth = new Map<string, number>()
  for (const id of order) {
    const node = byID.get(id) as DagNodeSpec
    depth.set(id, node.dependsOn.length === 0 ? 0 : 1 + Math.max(...node.dependsOn.map((dep) => depth.get(dep) ?? 0)))
  }
  const waves: Array<{ index: number; nodeIDs: string[] }> = []
  for (const id of order) {
    const index = depth.get(id) as number
    const wave = waves[index] ?? { index, nodeIDs: [] }
    wave.nodeIDs.push(id)
    waves[index] = wave
  }
  return { order, waves }
}

export function compileDag(raw: unknown, config: PluginConfig): CompiledDag {
  const definition = definitionOf(raw)
  if (typeof definition.name !== "string" || !definition.name.trim() || definition.name.length > 200)
    fail("E_DAG_DEFINITION", "definition.name is required and must be <= 200 characters")
  const scheduler = schedulerOf(definition.scheduler)
  if (!Array.isArray(definition.nodes) || definition.nodes.length === 0)
    fail("E_DAG_DEFINITION", "definition.nodes must contain 1..64 nodes")
  if (definition.nodes.length > config.dag.maxNodesPerRun)
    fail("E_DAG_BOUNDS", `definition has ${definition.nodes.length} nodes; limit is ${config.dag.maxNodesPerRun}`)
  const maxPromptBytes = config.dag.maxPromptBytes
  const nodes = definition.nodes.map((node, index) => nodeOf(node, index, config, maxPromptBytes))
  const ids = new Set<string>()
  for (const node of nodes) {
    if (ids.has(node.id)) fail("E_DAG_DEFINITION", `duplicate node id ${node.id}`)
    ids.add(node.id)
  }
  for (const node of nodes) {
    for (const dep of node.dependsOn) {
      if (!ids.has(dep)) fail("E_DAG_DEFINITION", `node ${node.id}: unknown dependency ${dep}`)
    }
  }
  const { order, waves } = topological(nodes)
  const edges = nodes.flatMap((node) => node.dependsOn.map((dep) => ({ from: dep, to: node.id })))
  const maxParallelNodes =
    definition.maxParallelNodes === undefined
      ? Math.min(2, config.dag.maxParallelNodes)
      : definition.maxParallelNodes
  if (
    !Number.isInteger(maxParallelNodes) ||
    maxParallelNodes < 1 ||
    maxParallelNodes > config.dag.maxParallelNodes
  )
    fail("E_DAG_BOUNDS", `maxParallelNodes must be an integer in 1..${config.dag.maxParallelNodes}`)
  const normalized: DagDefinition = {
    schemaVersion: 1,
    name: definition.name.trim(),
    ...(typeof definition.key === "string" && definition.key.trim() ? { key: definition.key.trim() } : {}),
    ...(typeof definition.planID === "string" ? { planID: definition.planID } : {}),
    ...(typeof definition.planItemID === "string" ? { planItemID: definition.planItemID } : {}),
    scheduler,
    nodes,
    maxParallelNodes,
  }
  const fingerprint = definitionFingerprint(normalized, nodes)
  return {
    definition: normalized,
    fingerprint,
    nodes: nodes.map((spec) => ({ spec, fingerprint: nodeFingerprint(spec), order: order.indexOf(spec.id) })),
    edges,
    waves,
    order,
  }
}

export function countsOf(nodes: Array<{ state: string }>): DagNodeCounts {
  const counts: DagNodeCounts = {
    total: nodes.length,
    pending: 0,
    blocked: 0,
    scheduled: 0,
    running: 0,
    paused: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    skipped: 0,
  }
  for (const node of nodes) counts[node.state as keyof Omit<DagNodeCounts, "total">] += 1
  return counts
}

export function descendantsOf(definition: DagDefinition, nodeID: string): string[] {
  const result = new Set<string>()
  const queue = [nodeID]
  while (queue.length > 0) {
    const current = queue.shift() as string
    for (const node of definition.nodes) {
      if (node.dependsOn.includes(current) && !result.has(node.id)) {
        result.add(node.id)
        queue.push(node.id)
      }
    }
  }
  return [...result]
}

export function ancestorsOf(definition: DagDefinition, nodeID: string): string[] {
  const node = definition.nodes.find((candidate) => candidate.id === nodeID)
  if (!node) return []
  const result = new Set<string>()
  const queue = [...node.dependsOn]
  while (queue.length > 0) {
    const current = queue.shift() as string
    if (result.has(current)) continue
    result.add(current)
    const parent = definition.nodes.find((candidate) => candidate.id === current)
    if (parent) queue.push(...parent.dependsOn)
  }
  return [...result]
}
