import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig } from "../../src/config/defaults"
import { loadConfig } from "../../src/config/load"
import { errorCode } from "../../src/errors"
import type { HostContextLike } from "../../src/host-types"
import { createLogger } from "../../src/log"
import { absoluteControlPathDeny, controlPathDeny, isControlPath } from "../../src/permissions"
import { readJson, writeJsonAtomic } from "../../src/storage/atomic"
import { createLayout } from "../../src/storage/layout"
import type { PluginConfig, WriteScopeRecord } from "../../src/types"
import { canonicalRoot, realOrResolved } from "../../src/util/paths"
import {
  assertWriteScopeActive,
  assertWriteScopePath,
  closeWriteScope,
  consumeWriteScope,
  createWriteScope,
  expireWriteScopes,
  readWriteScope,
  revokeWriteScope,
  writeScopeAllowsPath,
  writeScopePath,
  writeScopeReceiptPath,
  type WriteScopeBinding,
  type WriteScopeDeps,
} from "../../src/write-scope"

type FakeSession = { id: string; parentID?: string | null; metadata?: Record<string, unknown> }

function fakeHost(input: {
  project: string
  sessions: Record<string, FakeSession>
  worktrees: Array<{ directory: string; type: "root" | "worktree" }>
  withWorktreeApi?: boolean
}) {
  const ctx: any = {
    location: { directory: input.project, project: { id: "prj_test", directory: input.project, canonical: input.project } },
    options: {},
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        const found = input.sessions[sessionID]
        if (!found) throw new Error(`no session ${sessionID}`)
        return found
      },
      update: async () => undefined,
      prompt: async () => undefined,
      interrupt: async () => undefined,
      synthetic: async () => undefined,
      create: async () => ({ id: "ses_new" }),
      context: async () => [],
    },
    permission: { assert: async () => undefined },
    event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
  }
  if (input.withWorktreeApi !== false) {
    ctx.worktree = { list: async () => input.worktrees }
  }
  return ctx as HostContextLike
}

function tempDir(prefix: string): string {
  return canonicalRoot(mkdtempSync(join(tmpdir(), prefix)))
}

function setup() {
  const project = tempDir("omo-scope-")
  const config = defaultConfig(project)
  const layout = createLayout(project, config)
  const worktree = tempDir("omo-scope-wt-")
  const otherWorktree = tempDir("omo-scope-wt2-")
  const sessions: Record<string, FakeSession> = {
    ses_main: { id: "ses_main" },
    ses_child: { id: "ses_child", parentID: "ses_main" },
    ses_subagent: { id: "ses_subagent", metadata: { omo: { mode: "subagent" } } },
  }
  const ctx = fakeHost({
    project,
    sessions,
    worktrees: [
      { directory: project, type: "root" },
      { directory: worktree, type: "worktree" },
      { directory: otherWorktree, type: "worktree" },
    ],
  })
  return { project, config, layout, worktree, otherWorktree, sessions, ctx, deps: { ctx, layout, config, log: createLogger() } }
}

type Scope = ReturnType<typeof setup>

async function make(scope: Scope, over: Partial<Parameters<typeof createWriteScope>[1]> = {}) {
  return createWriteScope(scope.deps, {
    kind: "dag",
    runID: "dag_run1",
    nodeID: "node1",
    parentSessionID: "ses_main",
    worktree: scope.worktree,
    ...over,
  })
}

function bindingOf(record: WriteScopeRecord, over: Partial<WriteScopeBinding> = {}): WriteScopeBinding {
  return {
    kind: record.kind,
    runID: record.runID,
    nodeID: record.nodeID,
    parentSessionID: record.parentSessionID,
    projectRoot: record.projectRoot,
    worktree: record.worktree,
    ...over,
  }
}

function codeOf(run: () => unknown): string {
  try {
    run()
    return "none"
  } catch (error) {
    return errorCode(error)
  }
}

async function asyncCodeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
    return "none"
  } catch (error) {
    return errorCode(error)
  }
}

function readRecord(layout: Scope["layout"], id: string): WriteScopeRecord {
  return readJson<WriteScopeRecord>(writeScopePath(layout, id)) as WriteScopeRecord
}

function receiptOf(record: WriteScopeRecord): Record<string, unknown> {
  return JSON.parse(readFileSync(record.receiptPath, "utf8")) as Record<string, unknown>
}

function backdate(scope: Scope, id: string): void {
  const record = readRecord(scope.layout, id)
  record.expiresAt = new Date(Date.now() - 60_000).toISOString()
  writeJsonAtomic(writeScopePath(scope.layout, id), record)
}

describe("write scope creation", () => {
  test("creates an active record and receipt with defaults and canonical paths", async () => {
    const scope = setup()
    const record = await make(scope)
    expect(record.status).toBe("active")
    expect(record.usedTasks).toBe(0)
    expect(record.maxTasks).toBe(4)
    expect(Date.parse(record.expiresAt) - Date.parse(record.issuedAt)).toBe(120 * 60_000)
    expect(record.projectRoot).toBe(canonicalRoot(scope.project))
    expect(record.worktree).toBe(scope.worktree)
    expect(readJson(writeScopePath(scope.layout, record.id))).toEqual(record)
    const receipt = receiptOf(record)
    expect(receipt.scopeID).toBe(record.id)
    expect(receipt.status).toBe("active")
    expect(receipt.usedTasks).toBe(0)
    expect(receipt.expiresAt).toBe(record.expiresAt)
    expect(receipt.requestDigest).toBe(record.requestDigest)
  })

  test("a forged scope id is E_WRITE_SCOPE", async () => {
    const scope = setup()
    const record = await make(scope)
    expect(codeOf(() => assertWriteScopeActive(scope.deps, "scope_forged", bindingOf(record)))).toBe("E_WRITE_SCOPE")
    expect(codeOf(() => assertWriteScopeActive(scope.deps, "../../etc/passwd", bindingOf(record)))).toBe("E_WRITE_SCOPE")
  })

  test("a scope refuses every cross-project, cross-run, cross-parent, cross-node and cross-worktree binding", async () => {
    const scope = setup()
    const record = await make(scope)
    const other = tempDir("omo-scope-other-")
    const candidates: Array<Partial<WriteScopeBinding>> = [
      { kind: "memory" },
      { runID: "dag_run2" },
      { nodeID: "node2" },
      { nodeID: undefined },
      { parentSessionID: "ses_child" },
      { projectRoot: canonicalRoot(other) },
      { worktree: scope.otherWorktree },
    ]
    for (const over of candidates) {
      expect(codeOf(() => assertWriteScopeActive(scope.deps, record.id, bindingOf(record, over)))).toBe("E_WRITE_SCOPE")
    }
  })

  test("an expired record is marked expired on consume and the receipt is rewritten", async () => {
    const scope = setup()
    const record = await make(scope, { ttlMinutes: 1 })
    backdate(scope, record.id)
    expect(codeOf(() => consumeWriteScope(scope.deps, record.id, bindingOf(record)))).toBe("E_WRITE_SCOPE_EXPIRED")
    const stored = readRecord(scope.layout, record.id)
    expect(stored.status).toBe("expired")
    expect(stored.usedTasks).toBe(0)
    const receipt = receiptOf(record)
    expect(receipt.status).toBe("expired")
    expect(receipt.usedTasks).toBe(0)
    expect(typeof receipt.closedAt).toBe("string")
    expect(codeOf(() => assertWriteScopeActive(scope.deps, record.id, bindingOf(record)))).toBe("E_WRITE_SCOPE_EXPIRED")
  })
})

describe("write scope lifecycle", () => {
  test("revoked and closed scopes refuse consumption and record closedAt", async () => {
    const scope = setup()
    const revoked = await make(scope)
    expect(revokeWriteScope(scope.deps, revoked.id, "user cancelled").status).toBe("revoked")
    expect(typeof receiptOf(revoked).closedAt).toBe("string")
    expect(codeOf(() => consumeWriteScope(scope.deps, revoked.id, bindingOf(revoked)))).toBe("E_WRITE_SCOPE")
    expect(revokeWriteScope(scope.deps, revoked.id, "again").status).toBe("revoked")

    const closed = await make(scope)
    expect(closeWriteScope(scope.deps, closed.id, "run finished").status).toBe("closed")
    expect(typeof receiptOf(closed).closedAt).toBe("string")
    expect(codeOf(() => consumeWriteScope(scope.deps, closed.id, bindingOf(closed)))).toBe("E_WRITE_SCOPE")
    expect(closeWriteScope(scope.deps, closed.id, "run finished").status).toBe("closed")
    expect(codeOf(() => revokeWriteScope(scope.deps, closed.id, "too late"))).toBe("E_WRITE_SCOPE")
  })

  test("maxTasks caps consumption without decrementing", async () => {
    const scope = setup()
    const record = await make(scope, { maxTasks: 2 })
    expect(consumeWriteScope(scope.deps, record.id, bindingOf(record)).usedTasks).toBe(1)
    expect(consumeWriteScope(scope.deps, record.id, bindingOf(record)).usedTasks).toBe(2)
    expect(codeOf(() => consumeWriteScope(scope.deps, record.id, bindingOf(record)))).toBe("E_WRITE_SCOPE")
    expect(readRecord(scope.layout, record.id).usedTasks).toBe(2)
  })

  test("expireWriteScopes marks only active expired scopes and survives corrupt files", async () => {
    const scope = setup()
    const stale = await make(scope, { ttlMinutes: 1 })
    const fresh = await make(scope, { ttlMinutes: 120 })
    const revoked = await make(scope, { ttlMinutes: 1 })
    revokeWriteScope(scope.deps, revoked.id, "no longer needed")
    backdate(scope, stale.id)
    backdate(scope, revoked.id)
    writeFileSync(join(scope.layout.scopes, "scope_corrupt.json"), "{ this is not json")
    const expired = expireWriteScopes(scope.deps)
    expect(expired.map((entry) => entry.id)).toEqual([stale.id])
    expect(readRecord(scope.layout, stale.id).status).toBe("expired")
    expect(readRecord(scope.layout, fresh.id).status).toBe("active")
    expect(readRecord(scope.layout, revoked.id).status).toBe("revoked")
    expect(receiptOf(stale).status).toBe("expired")
    expect(receiptOf(revoked).status).toBe("revoked")
  })

  test("a deleted worktree is not recreated and cannot be consumed", async () => {
    const scope = setup()
    const record = await make(scope, { worktree: scope.otherWorktree })
    rmSync(scope.otherWorktree, { recursive: true, force: true })
    expect(codeOf(() => consumeWriteScope(scope.deps, record.id, bindingOf(record)))).toBe("E_WRITE_SCOPE")
    expect(existsSync(scope.otherWorktree)).toBe(false)
  })
})

describe("write scope admission guards", () => {
  test("a child session cannot create a scope", async () => {
    const scope = setup()
    expect(
      await asyncCodeOf(() => make(scope, { parentSessionID: "ses_child" })),
    ).toBe("E_PERMISSION_DENIED")
    expect(
      await asyncCodeOf(() => make(scope, { parentSessionID: "ses_subagent" })),
    ).toBe("E_PERMISSION_DENIED")
  })

  test("the project root, unregistered dirs, symlinks and missing adapters are refused", async () => {
    const scope = setup()
    expect(await asyncCodeOf(() => make(scope, { worktree: scope.project }))).toBe("E_WRITE_SCOPE")
    expect(await asyncCodeOf(() => make(scope, { worktree: tempDir("omo-scope-unregistered-") }))).toBe("E_WRITE_SCOPE")
    expect(await asyncCodeOf(() => make(scope, { worktree: join(tmpdir(), "omo-scope-absent-dir") }))).toBe("E_WRITE_SCOPE")
    const link = join(tempDir("omo-scope-linkparent-"), "wt-link")
    symlinkSync(scope.worktree, link)
    expect(await asyncCodeOf(() => make(scope, { worktree: link }))).toBe("E_WRITE_SCOPE")
    const noAdapter = fakeHost({ project: scope.project, sessions: scope.sessions, worktrees: [], withWorktreeApi: false })
    const deps = { ...scope.deps, ctx: noAdapter }
    expect(await asyncCodeOf(() => make({ ...scope, deps }))).toBe("E_ADAPTER_UNAVAILABLE")
  })

  test("create rejects ttlMinutes and maxTasks outside the configured range", async () => {
    const scope = setup()
    expect(await asyncCodeOf(() => make(scope, { ttlMinutes: 0 }))).toBe("E_WRITE_SCOPE")
    expect(await asyncCodeOf(() => make(scope, { ttlMinutes: 121 }))).toBe("E_WRITE_SCOPE")
    expect(await asyncCodeOf(() => make(scope, { maxTasks: 0 }))).toBe("E_WRITE_SCOPE")
    expect(await asyncCodeOf(() => make(scope, { maxTasks: 5 }))).toBe("E_WRITE_SCOPE")
    expect(await asyncCodeOf(() => make(scope, { maxTasks: 1.5 }))).toBe("E_WRITE_SCOPE")
    const disabled = setup()
    disabled.deps.config = { ...disabled.config, writeScope: { ...disabled.config.writeScope, enabled: false } }
    expect(await asyncCodeOf(() => make(disabled))).toBe("E_WRITE_SCOPE")
  })
})

describe("write scope surface", () => {
  test(".omo/scopes is a control path", () => {
    const scope = setup()
    expect(controlPathDeny(scope.layout)).toContainEqual({ action: "edit", resource: ".omo/scopes/*", effect: "deny" })
    expect(absoluteControlPathDeny(scope.layout)).toContainEqual({
      action: "edit",
      resource: `${scope.layout.scopes}/*`,
      effect: "deny",
    })
    expect(isControlPath(scope.layout, ".omo/scopes/scope_x.json")).toBe(true)
    expect(isControlPath(scope.layout, join(scope.layout.scopes, "scope_x.json"))).toBe(true)
  })

  test("writeScope config defaults, validation ranges and project narrowing", () => {
    const directory = tempDir("omo-scope-config-")
    const base = join(directory, "global.jsonc")
    const env = {
      OMO_V2_CONFIG_GLOBAL: base,
      OMO_V2_VERIFICATION_COMMANDS: JSON.stringify([["bun", "test"]]),
    }
    const loaded = loadConfig({ directory, env })
    expect(loaded.config.writeScope).toEqual({ enabled: true, maxTasks: 4, ttlMinutes: 120 })
    const invalid = (writeScope: Record<string, unknown>) =>
      codeOf(() => loadConfig({ directory, env, options: { writeScope } }))
    expect(invalid({ maxTasks: 0 })).toBe("E_CONFIG_INVALID")
    expect(invalid({ maxTasks: 9 })).toBe("E_CONFIG_INVALID")
    expect(invalid({ ttlMinutes: 0 })).toBe("E_CONFIG_INVALID")
    expect(invalid({ ttlMinutes: 1441 })).toBe("E_CONFIG_INVALID")
    expect(invalid({ enabled: "yes" })).toBe("E_CONFIG_INVALID")

    writeJsonAtomic(base, { writeScope: { maxTasks: 6, ttlMinutes: 240 } })
    mkdirSync(join(directory, ".omo"), { recursive: true })
    const projectFile = join(directory, ".omo", "omo-v2.jsonc")
    writeFileSync(projectFile, JSON.stringify({ writeScope: { enabled: false, maxTasks: 2, ttlMinutes: 60 } }))
    const narrowed = loadConfig({ directory, env })
    expect(narrowed.config.writeScope).toEqual({ enabled: false, maxTasks: 2, ttlMinutes: 60 })

    writeFileSync(projectFile, JSON.stringify({ writeScope: { enabled: true } }))
    expect(codeOf(() => loadConfig({ directory, env }))).toBe("E_CONFIG_PROJECT_WIDEN")
    writeFileSync(projectFile, JSON.stringify({ writeScope: { maxTasks: 7 } }))
    expect(codeOf(() => loadConfig({ directory, env }))).toBe("E_CONFIG_PROJECT_WIDEN")
    writeFileSync(projectFile, JSON.stringify({ writeScope: { ttlMinutes: 600 } }))
    expect(codeOf(() => loadConfig({ directory, env }))).toBe("E_CONFIG_PROJECT_WIDEN")
  })

  test("path containment accepts inside targets and rejects traversal and symlink escape", async () => {
    const scope = setup()
    const record = await make(scope)
    mkdirSync(join(scope.worktree, "src"))
    writeFileSync(join(scope.worktree, "src", "a.ts"), "export {}\n")
    expect(writeScopeAllowsPath(record, "src/a.ts")).toBe(true)
    expect(writeScopeAllowsPath(record, join(scope.worktree, "src", "a.ts"))).toBe(true)
    expect(writeScopeAllowsPath(record, "../outside.txt")).toBe(false)
    expect(writeScopeAllowsPath(record, "/etc/passwd")).toBe(false)
    const outside = tempDir("omo-scope-outside-")
    symlinkSync(outside, join(scope.worktree, "escape"))
    expect(writeScopeAllowsPath(record, "escape/pwn.txt")).toBe(false)
    expect(codeOf(() => assertWriteScopePath(record, "escape/pwn.txt"))).toBe("E_WRITE_SCOPE_PATH")
    expect(assertWriteScopePath(record, "src/a.ts")).toBe(realOrResolved(scope.worktree, "src/a.ts"))
  })
})
