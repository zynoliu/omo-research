import { mkdirSync } from "node:fs"
import { join } from "node:path"
import type { PluginConfig } from "../types"
import { canonicalRoot, resolveInside } from "../util/paths"

export type Layout = {
  project: string
  root: string
  drafts: string
  plans: string
  approvals: string
  boulder: string
  ledger: string
  tasks: string
  artifacts: string
  state: string
  modes: string
  locks: string
  logs: string
  quick: string
  notepads: string
  scopes: string
  dag: string
  memory: string
  memoryRuntime: string
  team: string
}

export function createLayout(project: string, config: PluginConfig): Layout {
  const canonical = canonicalRoot(project)
  const root = resolveInside(canonical, config.storage.root)
  const layout: Layout = {
    project: canonical,
    root,
    drafts: join(root, "drafts"),
    plans: resolveInside(canonical, config.plan.planDir),
    approvals: join(root, "approvals"),
    boulder: join(root, "boulder"),
    ledger: join(root, "ledger"),
    tasks: join(root, "tasks"),
    artifacts: join(root, "artifacts"),
    state: join(root, "state"),
    modes: join(root, "state", "modes"),
    locks: join(root, "locks"),
    logs: join(root, "logs"),
    quick: join(root, "quick"),
    notepads: join(root, "notepads"),
    scopes: join(root, "scopes"),
    dag: join(root, "dag"),
    memory: join(root, "memory"),
    memoryRuntime: join(root, "memory", "runtime"),
    team: join(root, "team"),
  }
  for (const path of [
    layout.root,
    layout.drafts,
    layout.plans,
    layout.approvals,
    layout.boulder,
    layout.ledger,
    layout.tasks,
    layout.artifacts,
    layout.state,
    layout.modes,
    layout.locks,
    layout.logs,
    layout.quick,
    layout.notepads,
    layout.scopes,
    layout.dag,
    layout.memory,
    layout.memoryRuntime,
    layout.team,
  ]) {
    mkdirSync(path, { recursive: true })
  }
  return layout
}

export function taskPath(layout: Layout, taskID: string): string {
  return join(layout.tasks, `${taskID}.json`)
}

export function taskIndexPath(layout: Layout): string {
  return join(layout.tasks, "index.jsonl")
}

export function taskEventPath(layout: Layout, taskID: string): string {
  return join(layout.tasks, `${taskID}.events.jsonl`)
}

export function orphanMarkerPath(layout: Layout, childSessionID: string): string {
  return join(layout.state, "orphans", `${childSessionID}.json`)
}

export function planPath(layout: Layout, slug: string): string {
  return join(layout.plans, `${slug}.md`)
}

export function progressPath(layout: Layout, slug: string): string {
  return join(layout.plans, `${slug}.progress.json`)
}

export function approvalPath(layout: Layout, planID: string): string {
  return join(layout.approvals, `${planID}.json`)
}

export function boulderPath(layout: Layout, planID: string): string {
  return join(layout.boulder, `${planID}.json`)
}

export function ledgerDir(layout: Layout, slug: string): string {
  return join(layout.ledger, slug)
}

export function modePath(layout: Layout, sessionID: string): string {
  return join(layout.modes, `${sessionID}.json`)
}

export function logPath(layout: Layout): string {
  return join(layout.logs, "plugin.jsonl")
}
