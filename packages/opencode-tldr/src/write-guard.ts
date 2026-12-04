import { isAbsolute, resolve } from "node:path"
import { fail } from "./errors"
import type { HostContextLike, HostSessionLike } from "./host-types"
import type { Logger } from "./log"
import { isControlPath } from "./permissions"
import type { Layout } from "./storage/layout"
import type { OmoSessionMeta, PluginConfig, WriteScopeRecord } from "./types"
import { canonicalRoot, realOrResolved, within } from "./util/paths"
import {
  assertWriteScopeActive,
  assertWriteScopePath,
  readWriteScope,
  type WriteScopeBinding,
} from "./write-scope"

export const WRITE_TOOLS: ReadonlySet<string> = new Set(["write", "edit", "patch"])

export type WriteGuardDeps = {
  ctx: HostContextLike
  layout: Layout
  config: PluginConfig
  log: Logger
}

export type ShellScope = {
  root: string
  worktree: string
  profile: "read-only" | "verify" | "write"
}

const PATH_KEYS = ["path", "filePath", "file", "filepath"] as const
const PATH_LIST_KEYS = ["files", "paths", "targets"] as const
// `content` is the write tool's file body and `text` is edit/write payload, so patch
// headers are read only from an explicit patch field; a document full of `+++ b/`
// lines must not become a target.
const PATCH_KEYS = ["patchText", "patch"] as const

const PATCH_TARGET_LINE =
  /^(?:\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)|\+\+\+ b\/(.+)|diff --git a\/.+ b\/(.+))$/

export function writeToolTargets(input: Record<string, unknown>): string[] {
  const targets: string[] = []
  for (const key of PATH_KEYS) {
    const value = input[key]
    if (typeof value === "string" && value.trim()) targets.push(value.trim())
  }
  for (const key of PATH_LIST_KEYS) {
    const value = input[key]
    if (!Array.isArray(value)) continue
    for (const entry of value) if (typeof entry === "string" && entry.trim()) targets.push(entry.trim())
  }
  for (const key of PATCH_KEYS) {
    const value = input[key]
    if (typeof value === "string") targets.push(...patchTargets(value))
  }
  return [...new Set(targets)]
}

function patchTargets(text: string): string[] {
  const targets: string[] = []
  for (const line of text.split("\n")) {
    const match = line.trim().match(PATCH_TARGET_LINE)
    if (!match) continue
    const target = (match[1] ?? match[2] ?? match[3] ?? "").trim()
    if (target) targets.push(target)
  }
  return targets
}

export function scopeBindingFor(
  scope: WriteScopeRecord,
  input: { parentSessionID: string; projectRoot: string; worktree?: string },
): WriteScopeBinding {
  return {
    kind: scope.kind,
    runID: scope.runID,
    nodeID: scope.nodeID,
    parentSessionID: input.parentSessionID,
    projectRoot: input.projectRoot,
    worktree: input.worktree ?? scope.worktree,
  }
}

function sessionMeta(session: HostSessionLike): OmoSessionMeta {
  const omo = session.metadata?.tldr
  return omo && typeof omo === "object" ? (omo as OmoSessionMeta) : {}
}

export function writeScopeForSession(
  deps: WriteGuardDeps,
  session: HostSessionLike,
  meta: OmoSessionMeta,
): WriteScopeRecord | undefined {
  const scopeID = meta.writeScopeID
  if (!scopeID) return undefined
  const scope = readWriteScope(deps.layout, scopeID)
  if (!scope) fail("E_WRITE_SCOPE", `write scope not found: ${scopeID}`)
  if (session.parentID !== scope.parentSessionID)
    fail("E_WRITE_SCOPE", `write scope ${scopeID} is not bound to this child's parent`)
  const cwd = session.location?.directory
  if (!cwd) fail("E_WRITE_SCOPE", `write scope ${scopeID} child has no session directory`)
  if (canonicalRoot(cwd) !== scope.worktree)
    fail("E_WRITE_SCOPE", `write scope ${scopeID} child cwd does not match the worktree`)
  if (meta.writeScopeWorktree !== scope.worktree)
    fail("E_WRITE_SCOPE", `write scope ${scopeID} worktree does not match the child metadata`)
  assertWriteScopeActive(
    deps,
    scopeID,
    scopeBindingFor(scope, {
      parentSessionID: scope.parentSessionID,
      projectRoot: scope.projectRoot,
      worktree: scope.worktree,
    }),
  )
  return scope
}

// Layer 2: every scoped write target must resolve inside the scope worktree; no target fails closed.
export async function guardWriteScopeTool(
  deps: WriteGuardDeps,
  session: HostSessionLike,
  event: { sessionID: string; tool: string; input: Record<string, unknown> },
): Promise<void> {
  const meta = sessionMeta(session)
  if (!meta.writeScopeID) return
  if (!WRITE_TOOLS.has(event.tool)) return

  const scope = writeScopeForSession(deps, session, meta)
  if (!scope) return

  const targets = writeToolTargets(event.input)
  if (targets.length === 0)
    fail("E_WRITE_SCOPE_PATH", `${event.tool} has no resolvable target under write scope ${scope.id}`)

  for (const raw of targets) {
    const absolute = isAbsolute(raw) ? raw : resolve(scope.worktree, raw)
    const resolved = realOrResolved(scope.worktree, absolute)
    const control = isControlPath(deps.layout, absolute)
    const decision = control ? "deny_control" : within(scope.worktree, resolved) ? "allow" : "deny_path"
    deps.log.debug("write.scope.target", { scopeID: scope.id, tool: event.tool, target: raw, resolved, decision })
    if (control) fail("E_PERMISSION_DENIED", `control plane is plugin-only: ${raw}`)
    assertWriteScopePath(scope, absolute)
  }
}

export function shellProfile(agent: string | undefined, mode: string): "read-only" | "verify" | "write" {
  if (agent === "root" || agent === undefined) return mode === "plan" || mode === "review" ? "read-only" : "write"
  if (agent === "docs") return "verify"
  if (agent === "executor" || agent === "general") return "write"
  return "read-only"
}

/**
 * Layer 3: a scoped child runs its shell with the scope worktree as both root and
 * worktree and the write profile; the argv policy itself is unchanged.
 */
export function resolveShellScope(input: {
  meta: OmoSessionMeta
  directory: string
  agent?: string
  mode: string
  scope?: WriteScopeRecord
}): ShellScope {
  if (input.scope) return { root: input.scope.worktree, worktree: input.scope.worktree, profile: "write" }
  if (input.meta.writeScopeID && input.meta.writeScopeWorktree)
    return { root: input.meta.writeScopeWorktree, worktree: input.meta.writeScopeWorktree, profile: "write" }
  if (input.meta.readOnly)
    return { root: input.directory, worktree: input.directory, profile: "read-only" }
  return { root: input.directory, worktree: input.directory, profile: shellProfile(input.agent, input.mode) }
}

export function shellScopeForSession(
  deps: WriteGuardDeps,
  session: HostSessionLike,
  meta: OmoSessionMeta,
  input: { directory: string; agent?: string; mode: string },
): ShellScope {
  const scope = writeScopeForSession(deps, session, meta)
  return resolveShellScope({ ...input, meta, ...(scope ? { scope } : {}) })
}
