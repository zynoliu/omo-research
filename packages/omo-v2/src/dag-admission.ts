import { fail } from "./errors"
import type { TaskRecord, WriteScopeRecord } from "./types"
import { isPlainObject } from "./util/json"
import { createWorktree } from "./worktree"
import { createWriteScope } from "./write-scope"
import { spawnTask, type SpawnInput, type TaskDeps } from "./task"

export type DagWriteNodeSpec = {
  id: string
  write?: boolean
  worktree?: boolean
}

export type DagStartLikeInput = {
  definition?: unknown
  key?: unknown
  wait?: unknown
  [key: string]: unknown
}

const CALLER_SCOPE_KEYS = ["write", "writeScope", "writeScopeID", "allowedRoots", "roots", "worktree", "worktreePath"] as const
const NODE_CALLER_SCOPE_KEYS = ["writeScope", "writeScopeID", "allowedRoots", "roots", "worktreePath"] as const

export function validateDagWriteNode(node: DagWriteNodeSpec): void {
  if (node.write !== true) return
  if (node.worktree === true) return
  fail("E_DAG_WRITE_SCOPE_REQUIRED", `DAG write node ${node.id} must set worktree: true`)
}

export function validateDagWriteNodes(nodes: DagWriteNodeSpec[]): void {
  for (const node of nodes) validateDagWriteNode(node)
}

export function assertDagStartInput(input: DagStartLikeInput): void {
  for (const key of CALLER_SCOPE_KEYS) {
    if (key in input) fail("E_DAG_WRITE_SCOPE_REQUIRED", `dag_start does not accept caller-supplied ${key}`)
  }
  const definition = input.definition
  if (!isPlainObject(definition) || !Array.isArray(definition.nodes)) return
  for (const node of definition.nodes) {
    if (!isPlainObject(node)) continue
    for (const key of NODE_CALLER_SCOPE_KEYS) {
      if (key in node) fail("E_DAG_WRITE_SCOPE_REQUIRED", `dag_start does not accept caller-supplied ${key} on a node`)
    }
  }
}

export type DagWriteAdmissionInput = {
  runID: string
  node: DagWriteNodeSpec
  spawn: SpawnInput
  context: { sessionID: string }
  ttlMinutes?: number
  maxTasks?: number
}

async function bindNodeScope(
  deps: TaskDeps,
  input: DagWriteAdmissionInput,
  worktree: string,
): Promise<WriteScopeRecord> {
  return createWriteScope(
    { ctx: deps.ctx, layout: deps.layout, config: deps.config, log: deps.log },
    {
      kind: "dag",
      runID: input.runID,
      nodeID: input.node.id,
      parentSessionID: input.context.sessionID,
      worktree,
      ...(input.ttlMinutes !== undefined ? { ttlMinutes: input.ttlMinutes } : {}),
      ...(input.maxTasks !== undefined ? { maxTasks: input.maxTasks } : {}),
    },
  )
}

/**
 * P3.1 admission seam. A write node gets a host worktree, then a scope bound to it,
 * then its child, in that order; a failing step leaves the worktree for audit and
 * never spawns a child. A read node spawns without a scope.
 */
export async function admitDagWriteNode(deps: TaskDeps, input: DagWriteAdmissionInput): Promise<TaskRecord> {
  validateDagWriteNode(input.node)
  if (input.node.write !== true) return spawnTask(deps, input.spawn, input.context)

  const worktree = await createWorktree(deps, `dag-${input.runID}-${input.node.id}`)
  const scope = await bindNodeScope(deps, input, worktree)
  return spawnTask(deps, input.spawn, input.context, {
    writeScopeRequired: true,
    writeScopeKind: "dag",
    writeScopeID: scope.id,
    runID: input.runID,
    nodeID: input.node.id,
    worktreePath: worktree,
  })
}
