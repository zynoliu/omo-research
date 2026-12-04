import { relative } from "node:path"
import type { Layout } from "./storage/layout"
import type { Mode, PermissionRule } from "./types"
import { realOrResolved, toProjectRelative } from "./util/paths"

const HOST_ACTION: Record<string, string> = {
  "*": "*",
  read: "read",
  edit: "edit",
  write: "edit",
  patch: "edit",
  shell: "shell",
  bash: "shell",
  subagent: "subagent",
  task: "subagent",
  question: "question",
  webfetch: "webfetch",
  mcp: "mcp",
  browser: "browser",
  external_directory: "external_directory",
  skill: "skill",
}

export function hostAction(action: string): string {
  return HOST_ACTION[action] ?? action
}

export function mapRules(rules: PermissionRule[]): PermissionRule[] {
  return rules.map((rule) => ({ action: hostAction(rule.action), resource: rule.resource, effect: rule.effect }))
}

export function dedupeRules(rules: PermissionRule[]): PermissionRule[] {
  const seen = new Map<string, PermissionRule>()
  for (const rule of rules) {
    const key = `${rule.action}\u0000${rule.resource}\u0000${rule.effect}`
    seen.set(key, rule)
  }
  return [...seen.values()]
}

function relativeGlob(layout: Layout, path: string): string {
  const rel = toProjectRelative(layout.project, path)
  return rel === "." ? "*" : `${rel}/*`
}

export function controlPathDeny(layout: Layout): PermissionRule[] {
  const directories = [
    layout.tasks,
    layout.approvals,
    layout.boulder,
    layout.ledger,
    layout.state,
    layout.locks,
    layout.quick,
    layout.artifacts,
    layout.notepads,
    layout.logs,
    layout.scopes,
    layout.dag,
    layout.memory,
    layout.team,
  ]
  return [
    ...directories.map((path) => ({
      action: "edit",
      resource: relativeGlob(layout, path),
      effect: "deny" as const,
    })),
    { action: "edit", resource: `${relativeGlob(layout, layout.plans)}.progress.json`, effect: "deny" as const },
  ]
}

export function isControlPath(layout: Layout, candidate: string): boolean {
  const canonical = realOrResolved(layout.project, candidate)
  const directories = [
    layout.tasks,
    layout.approvals,
    layout.boulder,
    layout.ledger,
    layout.state,
    layout.locks,
    layout.quick,
    layout.artifacts,
    layout.notepads,
    layout.logs,
    layout.scopes,
    layout.dag,
    layout.memory,
    layout.team,
  ]
  return (
    directories.some((path) => canonical === path || canonical.startsWith(path + "/")) ||
    (canonical.startsWith(layout.plans + "/") && canonical.endsWith(".progress.json"))
  )
}

export function absoluteControlPathDeny(layout: Layout): PermissionRule[] {
  const directories = [
    layout.root,
    layout.tasks,
    layout.approvals,
    layout.boulder,
    layout.ledger,
    layout.state,
    layout.locks,
    layout.quick,
    layout.artifacts,
    layout.notepads,
    layout.logs,
    layout.scopes,
    layout.dag,
    layout.memory,
    layout.team,
  ]
  return [
    ...directories.map((path) => ({ action: "edit", resource: `${path}/*`, effect: "deny" as const })),
    { action: "edit", resource: `${layout.plans}/*.progress.json`, effect: "deny" as const },
  ]
}

export function basePermissions(layout: Layout): PermissionRule[] {
  return dedupeRules([
    { action: "*", resource: "*", effect: "allow" },
    { action: "edit", resource: "*", effect: "deny" },
    ...controlPathDeny(layout),
  ])
}

export function quickPermissions(layout: Layout, files: string[] = []): PermissionRule[] {
  return dedupeRules([
    { action: "*", resource: "*", effect: "allow" },
    { action: "edit", resource: "*", effect: "deny" },
    ...files.map((file) => ({ action: "edit", resource: file, effect: "allow" as const })),
    ...controlPathDeny(layout),
  ])
}

export function planPermissions(layout: Layout): PermissionRule[] {
  const drafts = toProjectRelative(layout.project, layout.drafts)
  const plans = toProjectRelative(layout.project, layout.plans)
  return dedupeRules([
    { action: "*", resource: "*", effect: "allow" },
    { action: "edit", resource: "*", effect: "deny" },
    { action: "edit", resource: `${drafts}/*`, effect: "allow" },
    { action: "edit", resource: `${plans}/*`, effect: "allow" },
    { action: "edit", resource: `${plans}/*.progress.json`, effect: "deny" },
    ...controlPathDeny(layout),
  ])
}

export function reviewPermissions(layout: Layout): PermissionRule[] {
  return basePermissions(layout)
}

export function executePermissions(layout: Layout): PermissionRule[] {
  return dedupeRules([
    { action: "*", resource: "*", effect: "allow" },
    { action: "edit", resource: "*", effect: "deny" },
    ...controlPathDeny(layout),
  ])
}

export function modePermissions(mode: Mode, layout: Layout, quickFiles?: string[]): PermissionRule[] {
  if (mode === "plan") return planPermissions(layout)
  if (mode === "review") return reviewPermissions(layout)
  if (mode === "execute") return executePermissions(layout)
  if (mode === "quick") return quickPermissions(layout, quickFiles ?? [])
  return basePermissions(layout)
}

const ALL_HOST_ACTIONS = [
  "read",
  "edit",
  "shell",
  "grep",
  "glob",
  "webfetch",
  "websearch",
  "skill",
  "question",
  "browser",
  "mcp",
  "external_directory",
]

export function toolAllowDenyRules(allow: string[]): PermissionRule[] {
  const mapped = new Set(allow.map(hostAction))
  return ALL_HOST_ACTIONS.filter((action) => !mapped.has(action)).map((action) => ({
    action,
    resource: "*",
    effect: "deny" as const,
  }))
}

function quickScopeRules(files: string[]): PermissionRule[] {
  return [
    { action: "edit", resource: "*", effect: "deny" as const },
    ...files.map((file) => ({ action: "edit", resource: file, effect: "allow" as const })),
  ]
}

/**
 * The host resolves relative write paths without expanding the absolute worktree allow.
 * Keep the blanket deny first, then the worktree allows, then the relative allows the
 * host needs for child-cwd paths; deny the project absolute/relative paths. The tool
 * hook remains the exact worktree boundary.
 */
function writeScopeRules(worktree: string, projectDirectory: string, projectCanonical: string): PermissionRule[] {
  const projectRelative = relative(worktree, projectDirectory)
  return [
    { action: "edit", resource: "*", effect: "deny" },
    { action: "edit", resource: `${worktree}/*`, effect: "allow" },
    { action: "edit", resource: worktree, effect: "allow" },
    { action: "edit", resource: "*", effect: "allow" },
    { action: "edit", resource: "**", effect: "allow" },
    { action: "edit", resource: `${projectDirectory}/*`, effect: "deny" },
    { action: "edit", resource: `${projectCanonical}/*`, effect: "deny" },
    { action: "edit", resource: `${projectRelative}/*`, effect: "deny" },
    { action: "edit", resource: projectRelative, effect: "deny" },
  ]
}

export function childPermissions(
  agentPermissions: PermissionRule[],
  layout: Layout,
  parentMode: Mode,
  allow?: string[],
  quickFiles?: string[],
  writeScopeWorktree?: string,
  projectDirectory?: string,
  readOnly?: boolean,
): PermissionRule[] {
  const mapped = mapRules(agentPermissions)
  return dedupeRules([
    ...mapped,
    ...(quickFiles ? quickScopeRules(quickFiles) : []),
    ...(quickFiles ? mapped.filter((rule) => rule.effect === "deny") : []),
    ...(allow ? toolAllowDenyRules(allow) : []),
    ...(parentMode === "plan" ? [{ action: "edit", resource: "*", effect: "deny" as const }] : []),
    ...(writeScopeWorktree ? writeScopeRules(writeScopeWorktree, projectDirectory ?? layout.project, layout.project) : []),
    ...controlPathDeny(layout),
    ...absoluteControlPathDeny(layout),
    ...(readOnly ? [{ action: "edit", resource: "*", effect: "deny" as const }] : []),
  ])
}
