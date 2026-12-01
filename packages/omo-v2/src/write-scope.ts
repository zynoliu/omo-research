import { existsSync, lstatSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import type { HostContextLike } from "./host-types"
import { fail } from "./errors"
import { isChildSession } from "./host"
import type { Logger } from "./log"
import { readJson, writeJsonAtomic } from "./storage/atomic"
import type { Layout } from "./storage/layout"
import { acquireLock } from "./storage/lock"
import type { PluginConfig, WriteScopeKind, WriteScopeRecord } from "./types"
import { assertMemoryWorktree } from "./memory/worktree-registry"
import { canonicalJson, isoNow, randomId, sha256 } from "./util/json"
import { canonicalRoot, realOrResolved, within } from "./util/paths"
import { worktreeProject } from "./worktree"

export type WriteScopeDeps = {
  ctx: HostContextLike
  layout: Layout
  config: PluginConfig
  log: Logger
}

export type CreateWriteScopeInput = {
  kind: WriteScopeKind
  runID: string
  nodeID?: string
  parentSessionID: string
  worktree: string
  ttlMinutes?: number
  maxTasks?: number
  reason?: string
}

export type WriteScopeBinding = {
  kind: WriteScopeKind
  runID: string
  nodeID?: string
  parentSessionID: string
  projectRoot: string
  worktree: string
}

const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

function assertSafeToken(value: string, field: string): void {
  if (!SAFE_TOKEN.test(value)) fail("E_WRITE_SCOPE", `${field} is not a safe token: ${JSON.stringify(value)}`)
}

export function writeScopePath(layout: Layout, id: string): string {
  assertSafeToken(id, "scopeID")
  return join(layout.scopes, `${id}.json`)
}

export function writeScopeReceiptPath(layout: Layout, id: string): string {
  assertSafeToken(id, "scopeID")
  return join(layout.scopes, id, "receipt.json")
}

export function readWriteScope(layout: Layout, id: string): WriteScopeRecord | undefined {
  return readJson<WriteScopeRecord>(writeScopePath(layout, id))
}

function receipt(record: WriteScopeRecord, closedAt?: string): Record<string, unknown> {
  return {
    schemaVersion: 1,
    scopeID: record.id,
    kind: record.kind,
    runID: record.runID,
    nodeID: record.nodeID ?? null,
    worktree: record.worktree,
    status: record.status,
    usedTasks: record.usedTasks,
    maxTasks: record.maxTasks,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    expiresAt: record.expiresAt,
    ...(closedAt ? { closedAt } : {}),
    reason: record.reason,
    requestDigest: record.requestDigest,
  }
}

function persist(layout: Layout, record: WriteScopeRecord, closedAt?: string): void {
  writeJsonAtomic(writeScopePath(layout, record.id), record)
  writeJsonAtomic(record.receiptPath, receipt(record, closedAt))
}

function withScopeLock<T>(layout: Layout, id: string, run: () => T): T {
  const handle = acquireLock(join(layout.scopes, "locks"), id, `pid:${process.pid}:write-scope`, `write scope ${id}`)
  try {
    return run()
  } finally {
    handle.release()
  }
}

function requireUsableWorktree(worktree: string): void {
  if (!existsSync(worktree)) fail("E_WRITE_SCOPE", `write scope worktree is missing: ${worktree}`)
  if (lstatSync(worktree).isSymbolicLink()) fail("E_WRITE_SCOPE", `write scope worktree is a symlink: ${worktree}`)
  if (!statSync(worktree).isDirectory()) fail("E_WRITE_SCOPE", `write scope worktree is not a directory: ${worktree}`)
  if (canonicalRoot(worktree) !== worktree) fail("E_WRITE_SCOPE", `write scope worktree is not canonical: ${worktree}`)
}

function verifyLocked(deps: WriteScopeDeps, id: string, binding: WriteScopeBinding): WriteScopeRecord {
  const record = readWriteScope(deps.layout, id)
  if (!record) fail("E_WRITE_SCOPE", `write scope not found: ${id}`)
  if (record.status === "expired") fail("E_WRITE_SCOPE_EXPIRED", `write scope ${id} expired at ${record.expiresAt}`)
  if (record.status !== "active") fail("E_WRITE_SCOPE", `write scope ${id} is ${record.status}`)
  if (Date.parse(record.expiresAt) <= Date.now()) {
    const at = isoNow()
    record.status = "expired"
    record.updatedAt = at
    record.version += 1
    persist(deps.layout, record, at)
    deps.log.debug("write.scope.expired", { scopeID: id, expiresAt: record.expiresAt })
    fail("E_WRITE_SCOPE_EXPIRED", `write scope ${id} expired at ${record.expiresAt}`)
  }
  const matches =
    record.kind === binding.kind &&
    record.runID === binding.runID &&
    record.nodeID === binding.nodeID &&
    record.parentSessionID === binding.parentSessionID &&
    record.projectRoot === binding.projectRoot &&
    record.worktree === binding.worktree
  if (!matches) fail("E_WRITE_SCOPE", `write scope ${id} does not match the requested binding`)
  requireUsableWorktree(record.worktree)
  if (record.projectRoot !== canonicalRoot(deps.layout.project))
    fail("E_WRITE_SCOPE", `write scope ${id} belongs to project ${record.projectRoot}`)
  return record
}

export function assertWriteScopeActive(
  deps: WriteScopeDeps,
  id: string,
  binding: WriteScopeBinding,
): WriteScopeRecord {
  assertSafeToken(id, "scopeID")
  return withScopeLock(deps.layout, id, () => verifyLocked(deps, id, binding))
}

export function consumeWriteScope(deps: WriteScopeDeps, id: string, binding: WriteScopeBinding): WriteScopeRecord {
  assertSafeToken(id, "scopeID")
  return withScopeLock(deps.layout, id, () => {
    const record = verifyLocked(deps, id, binding)
    if (record.usedTasks >= record.maxTasks)
      fail("E_WRITE_SCOPE", `write scope ${id} already used ${record.usedTasks}/${record.maxTasks} tasks`)
    const at = isoNow()
    record.usedTasks += 1
    record.lastUsedAt = at
    record.updatedAt = at
    record.version += 1
    persist(deps.layout, record)
    deps.log.debug("write.scope.consume", { scopeID: id, usedTasks: record.usedTasks, maxTasks: record.maxTasks })
    return record
  })
}

function transition(
  deps: WriteScopeDeps,
  id: string,
  status: "closed" | "revoked",
  reason: string,
): WriteScopeRecord {
  assertSafeToken(id, "scopeID")
  return withScopeLock(deps.layout, id, () => {
    const record = readWriteScope(deps.layout, id)
    if (!record) fail("E_WRITE_SCOPE", `write scope not found: ${id}`)
    if (record.status === status) return record
    if (record.status !== "active")
      fail("E_WRITE_SCOPE", `cannot mark write scope ${id} ${status}: it is ${record.status}`)
    const at = isoNow()
    record.status = status
    record.reason = reason
    record.updatedAt = at
    record.version += 1
    persist(deps.layout, record, at)
    deps.log.debug(`write.scope.${status}`, { scopeID: id, reason })
    return record
  })
}

export function closeWriteScope(deps: WriteScopeDeps, id: string, reason: string): WriteScopeRecord {
  return transition(deps, id, "closed", reason)
}

export function revokeWriteScope(deps: WriteScopeDeps, id: string, reason: string): WriteScopeRecord {
  return transition(deps, id, "revoked", reason)
}

export function expireWriteScopes(deps: WriteScopeDeps, now = Date.now()): WriteScopeRecord[] {
  if (!existsSync(deps.layout.scopes)) return []
  const expired: WriteScopeRecord[] = []
  for (const entry of readdirSync(deps.layout.scopes, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue
    const id = entry.name.slice(0, -".json".length)
    let record: WriteScopeRecord | undefined
    try {
      record = readWriteScope(deps.layout, id)
    } catch (error) {
      deps.log.debug("write.scope.expire.skip", { scopeID: id, error: String(error) })
      continue
    }
    if (!record || record.status !== "active" || Date.parse(record.expiresAt) > now) continue
    try {
      const changed = withScopeLock(deps.layout, id, () => {
        const current = readWriteScope(deps.layout, id)
        if (!current || current.status !== "active" || Date.parse(current.expiresAt) > now) return undefined
        const at = isoNow()
        current.status = "expired"
        current.updatedAt = at
        current.version += 1
        persist(deps.layout, current, at)
        return current
      })
      if (changed) {
        expired.push(changed)
        deps.log.debug("write.scope.expired", { scopeID: id, expiresAt: changed.expiresAt })
      }
    } catch (error) {
      deps.log.debug("write.scope.expire.skip", { scopeID: id, error: String(error) })
    }
  }
  return expired
}

export async function createWriteScope(
  deps: WriteScopeDeps,
  input: CreateWriteScopeInput,
): Promise<WriteScopeRecord> {
  if (!deps.config.writeScope.enabled) fail("E_WRITE_SCOPE", "write scopes are disabled by config")
  if (input.kind !== "dag" && input.kind !== "memory")
    fail("E_WRITE_SCOPE", `write scope kind ${input.kind} is not available in Phase 3`)
  const parent = await deps.ctx.session.get({ sessionID: input.parentSessionID })
  if (isChildSession(parent)) fail("E_PERMISSION_DENIED", "a child session cannot create a write scope")
  assertSafeToken(input.runID, "runID")
  if (input.nodeID !== undefined) assertSafeToken(input.nodeID, "nodeID")
  const { id: projectID } = worktreeProject(deps.ctx)
  const projectRoot = canonicalRoot(deps.layout.project)
  const worktree = canonicalRoot(input.worktree)
  if (worktree !== input.worktree)
    fail("E_WRITE_SCOPE", `write scope worktree must be canonical: ${input.worktree} -> ${worktree}`)
  if (worktree === projectRoot) fail("E_WRITE_SCOPE", "a write scope cannot bind the project root")
  requireUsableWorktree(worktree)
  if (input.kind === "memory") {
    if (input.nodeID !== undefined && input.nodeID !== input.runID)
      fail("E_WRITE_SCOPE", "a memory reflection scope binds the run as its node")
    if (within(projectRoot, worktree))
      fail("E_WRITE_SCOPE", "a memory reflection worktree must live outside the project control plane")
    await assertMemoryWorktree({ layout: deps.layout, config: deps.config, runID: input.runID, worktree })
  } else {
    if (!deps.ctx.worktree?.list)
      fail("E_ADAPTER_UNAVAILABLE", "host worktree.list is unavailable; cannot verify a write scope worktree")
    const registered = await deps.ctx.worktree.list({ projectID })
    if (!registered.some((entry) => entry.type !== "root" && canonicalRoot(entry.directory) === worktree))
      fail("E_WRITE_SCOPE", `write scope worktree is not registered: ${worktree}`)
  }
  const ttlMinutes = input.ttlMinutes ?? deps.config.writeScope.ttlMinutes
  if (!Number.isInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > deps.config.writeScope.ttlMinutes)
    fail("E_WRITE_SCOPE", `write scope ttlMinutes must be an integer in 1..${deps.config.writeScope.ttlMinutes}`)
  const maxTasks = input.maxTasks ?? deps.config.writeScope.maxTasks
  if (!Number.isInteger(maxTasks) || maxTasks < 1 || maxTasks > deps.config.writeScope.maxTasks)
    fail("E_WRITE_SCOPE", `write scope maxTasks must be an integer in 1..${deps.config.writeScope.maxTasks}`)
  const issuedAt = isoNow()
  const id = randomId("scope")
  const record: WriteScopeRecord = {
    schemaVersion: 1,
    id,
    kind: input.kind,
    runID: input.runID,
    ...(input.nodeID !== undefined ? { nodeID: input.nodeID } : {}),
    parentSessionID: input.parentSessionID,
    projectRoot,
    worktree,
    maxTasks,
    usedTasks: 0,
    issuedAt,
    expiresAt: new Date(Date.parse(issuedAt) + ttlMinutes * 60_000).toISOString(),
    status: "active",
    reason: input.reason ?? `write scope for ${input.kind} ${input.runID}${input.nodeID ? ` ${input.nodeID}` : ""}`,
    requestDigest: sha256(
      canonicalJson({
        kind: input.kind,
        runID: input.runID,
        nodeID: input.nodeID,
        parentSessionID: input.parentSessionID,
        projectRoot,
        worktree,
        maxTasks,
        ttlMinutes,
      }),
    ),
    receiptPath: writeScopeReceiptPath(deps.layout, id),
    createdAt: issuedAt,
    updatedAt: issuedAt,
    version: 1,
  }
  withScopeLock(deps.layout, id, () => persist(deps.layout, record))
  deps.log.debug("write.scope.create", {
    scopeID: id,
    kind: record.kind,
    runID: record.runID,
    worktree,
    maxTasks,
    ttlMinutes,
  })
  return record
}

export function writeScopeAllowsPath(scope: WriteScopeRecord, candidate: string): boolean {
  const root = canonicalRoot(scope.worktree)
  return within(root, realOrResolved(root, candidate))
}

export function assertWriteScopePath(scope: WriteScopeRecord, candidate: string): string {
  const root = canonicalRoot(scope.worktree)
  const resolved = realOrResolved(root, candidate)
  if (!within(root, resolved))
    fail("E_WRITE_SCOPE_PATH", `path escapes write scope ${scope.id}: ${candidate}`)
  return resolved
}
