import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fail } from "../errors"
import { getSession, isChildSession, lastAssistantText, metaOf } from "../host"
import type { HostContextLike } from "../host-types"
import type { Logger } from "../log"
import { acquireLock } from "../storage/lock"
import type { Layout } from "../storage/layout"
import { readJson, writeJsonAtomic } from "../storage/atomic"
import { spawnTask, TaskStore, taskError } from "../task"
import type { PluginConfig } from "../types"
import { isoNow, randomId, sha256, clampText } from "../util/json"
import { canonicalRoot, projectKey, within } from "../util/paths"
import { git } from "../worktree"
import { readMemoryWorktreeEntry, memoryWorktreeRegistryPath, type MemoryWorktreeEntry } from "./worktree-registry"
import {
  ensureRepo,
  memoryStores,
  repoStatus,
  validateMemoryContent,
  validateMemoryPath,
  writeStore,
  type MemoryDeps,
  type MemoryStore,
} from "./repo"
import type { DreamRun, MemoryWriteReceipt, ReflectionRun, ReflectionTrigger } from "./types"

export type ReflectionDeps = {
  ctx: HostContextLike
  layout: Layout
  config: PluginConfig
  store: TaskStore
  log: Logger
}

function memoryDepsOf(deps: ReflectionDeps): MemoryDeps {
  return { layout: deps.layout, config: deps.config, log: deps.log }
}

export function reflectionRoot(deps: ReflectionDeps): string {
  return join(deps.layout.memoryRuntime, "reflection")
}

export function reflectionRunsDir(deps: ReflectionDeps): string {
  return join(reflectionRoot(deps), "runs")
}

export function reflectionWorktreeRoot(project: string): string {
  const override = process.env.OMO_V2_MEMORY_WORKTREE_ROOT
  const base = override ? join(override, projectKey(project)) : join(homedir(), ".omo", "omo-v2", "memory-worktrees", projectKey(project))
  return base
}

function runPath(deps: ReflectionDeps, runID: string): string {
  return join(reflectionRunsDir(deps), `${runID}.json`)
}

function writeRun(deps: ReflectionDeps, run: ReflectionRun): void {
  writeJsonAtomic(runPath(deps, run.id), run)
}

export function readReflectionRun(deps: ReflectionDeps, runID: string): ReflectionRun | undefined {
  return readJson<ReflectionRun>(runPath(deps, runID))
}

function writeRegistry(deps: ReflectionDeps, entry: MemoryWorktreeEntry): void {
  writeJsonAtomic(memoryWorktreeRegistryPath(deps.layout, entry.runID), entry)
}

function updateRegistry(deps: ReflectionDeps, runID: string, status: MemoryWorktreeEntry["status"]): void {
  const path = memoryWorktreeRegistryPath(deps.layout, runID)
  if (!existsSync(path)) return
  const entry = readMemoryWorktreeEntry(deps.layout, runID)
  if (!entry) return
  writeRegistry(deps, { ...entry, status, updatedAt: isoNow() })
}

function activeRunFor(deps: ReflectionDeps, scope: "project" | "user"): ReflectionRun | undefined {
  const dir = reflectionRunsDir(deps)
  if (!existsSync(dir)) return undefined
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue
    const run = readJson<ReflectionRun>(join(dir, name))
    if (run && run.scope === scope && (run.status === "pending" || run.status === "running")) return run
  }
  return undefined
}

async function createWorktree(deps: ReflectionDeps, run: ReflectionRun, store: MemoryStore): Promise<{ worktree: string; branch: string }> {
  const worktree = join(reflectionWorktreeRoot(deps.layout.project), run.id)
  const branch = `omo-memory-${run.id}`
  mkdirSync(dirname(worktree), { recursive: true, mode: 0o700 })
  const result = await git(store.repo, ["worktree", "add", "-b", branch, worktree, "HEAD"])
  if (result.code !== 0) fail("E_MEMORY_GIT", `memory reflection worktree failed: ${result.stderr.trim()}`)
  if (!existsSync(worktree)) fail("E_MEMORY_GIT", `memory reflection worktree is missing after create: ${worktree}`)
  writeRegistry(deps, {
    schemaVersion: 1,
    runID: run.id,
    repo: canonicalRoot(store.repo),
    worktree: canonicalRoot(worktree),
    branch,
    status: "active",
    createdAt: isoNow(),
    updatedAt: isoNow(),
  })
  return { worktree: canonicalRoot(worktree), branch }
}

function reflectionPrompt(run: ReflectionRun, focus: string | undefined): string {
  return [
    "You are the omo memory reflection worker. Work only inside the current session directory, which is a worktree of the memory repository.",
    "Read the existing memory files, then update or create files that record durable, reusable knowledge for this project.",
    focus ? `Focus: ${focus}` : "Focus: recent decisions, constraints, preferences and open questions.",
    "Only these paths are allowed: system/<name>.md, reference/<topic>.md, people/<name>.md, skills/<name>/SKILL.md.",
    "Every file must start with YAML frontmatter containing a non-empty description of at most 200 characters. Optional keys: kind, tags, expires, read_only, provenance.",
    "Never modify a file whose frontmatter says read_only: true. Never write secrets, authorization headers, full prompts, transcripts or large source blocks.",
    "Prefer editing existing files over creating near-duplicates. Keep every file small and specific.",
    "The repository is committed by the runtime after you finish. Do not run git commands and do not touch files outside the current directory.",
    "When done, reply with one line listing the files you changed.",
  ].join("\n")
}

export async function startReflection(
  deps: ReflectionDeps,
  input: { sessionID: string; trigger: ReflectionTrigger; focus?: string; scope?: "project" | "user" },
): Promise<ReflectionRun> {
  if (!deps.config.memory.enabled) fail("E_MEMORY_DISABLED", "memory is disabled")
  if (input.trigger !== "manual" && !deps.config.memory.reflection.enabled)
    fail("E_MEMORY_DISABLED", "memory reflection is disabled")
  const session = await getSession(deps.ctx, input.sessionID)
  if (isChildSession(session)) fail("E_PERMISSION_DENIED", "only main can start a memory reflection")
  const store = writeStore(memoryDepsOf(deps), input.scope ?? "project")
  await ensureRepo(memoryDepsOf(deps), store)
  const status = await repoStatus(store)
  if (status.dirty) fail("E_MEMORY_DIRTY", "memory repo has uncommitted changes; reflection refuses to run")
  const active = activeRunFor(deps, store.scope)
  if (active) fail("E_MEMORY_LOCKED", `memory reflection ${active.id} is already ${active.status}`)
  let lock
  try {
    lock = acquireLock(join(store.runtime, "locks"), "reflection", `pid:${process.pid}:reflection`, `reflection ${store.scope}`, {
      staleMs: 15 * 60 * 1000,
      timeoutMs: 2_000,
    })
  } catch {
    fail("E_MEMORY_LOCKED", "memory reflection scheduler lock is held")
  }
  const run: ReflectionRun = {
    schemaVersion: 1,
    id: randomId("refl"),
    scope: store.scope,
    trigger: input.trigger,
    status: "pending",
    sessionID: input.sessionID,
    startedAt: isoNow(),
    changedPaths: [],
    promptDigest: sha256(reflectionPrompt({} as ReflectionRun, input.focus)),
    ...(input.focus ? { promptPreview: clampText(input.focus, 200).text } : {}),
  }
  try {
    writeRun(deps, run)
    const { worktree, branch } = await createWorktree(deps, run, store)
    run.worktree = worktree
    run.branch = branch
    run.status = "running"
    writeRun(deps, run)
    const { createWriteScope } = await import("../write-scope")
    const scope = await createWriteScope(
      { ctx: deps.ctx, layout: deps.layout, config: deps.config, log: deps.log },
      {
        kind: "memory",
        runID: run.id,
        nodeID: run.id,
        parentSessionID: input.sessionID,
        worktree,
        reason: `memory reflection ${run.id}`,
      },
    )
    run.writeScopeID = scope.id
    writeRun(deps, run)
    const record = await spawnTask(
      { ctx: deps.ctx, layout: deps.layout, config: deps.config, store: deps.store, log: deps.log },
      {
        category: deps.config.memory.reflection.category,
        description: `Memory reflection ${run.id}`,
        prompt: reflectionPrompt(run, input.focus),
      },
      { sessionID: input.sessionID },
      {
        writeScopeRequired: true,
        writeScopeKind: "memory",
        writeScopeID: scope.id,
        runID: run.id,
        nodeID: run.id,
        worktreePath: worktree,
      },
    )
    run.taskID = record.id
    writeRun(deps, run)
    deps.log.debug("memory.reflect.start", {
      runID: run.id,
      scope: store.scope,
      taskID: record.id,
      scopeID: scope.id,
      worktree,
    })
    return run
  } catch (error) {
    run.status = "failed"
    run.completedAt = isoNow()
    run.error = { code: "E_MEMORY_GIT", message: error instanceof Error ? error.message : String(error) }
    writeRun(deps, run)
    if (run.worktree) {
      const { revokeWriteScope } = await import("../write-scope")
      try {
        revokeWriteScope({ ctx: deps.ctx, layout: deps.layout, config: deps.config, log: deps.log }, run.writeScopeID ?? "", `reflection ${run.id} failed`)
      } catch {
        // The scope may not exist when worktree creation failed.
      }
      updateRegistry(deps, run.id, "abandoned")
    }
    throw error
  } finally {
    lock?.release()
  }
}

function changedPaths(worktree: string): Promise<string[]> {
  return (async () => {
    const diff = await git(worktree, ["diff", "--name-only", "HEAD"])
    const untracked = await git(worktree, ["ls-files", "--others", "--exclude-standard"])
    const paths = new Set<string>()
    for (const text of [diff.stdout, untracked.stdout]) {
      for (const line of text.split("\n")) {
        const trimmed = line.trim()
        if (trimmed) paths.add(trimmed)
      }
    }
    return [...paths].sort()
  })()
}

async function validateReflectionChanges(deps: ReflectionDeps, run: ReflectionRun, store: MemoryStore, paths: string[]): Promise<void> {
  const headFiles = new Set((await repoStatus(store)).files.map((file) => file.path))
  const readOnly = new Map((await repoStatus(store)).files.map((file) => [file.path, file.readOnly]))
  for (const path of paths) {
    validateMemoryPath(path)
    if (readOnly.get(path)) fail("E_MEMORY_READ_ONLY", `reflection may not change read_only file ${path}`)
    const absolute = join(run.worktree as string, path)
    if (!within(run.worktree as string, absolute)) fail("E_MEMORY_PATH", `reflection path escapes the worktree: ${path}`)
    if (!existsSync(absolute)) {
      if (!headFiles.has(path)) fail("E_MEMORY_PATH", `reflection deleted an unknown file: ${path}`)
      continue
    }
    await validateMemoryContent(memoryDepsOf(deps), path, readFileSync(absolute, "utf8"))
  }
}

async function commitWorktree(worktree: string, message: string): Promise<string> {
  const add = await git(worktree, ["add", "-A"])
  if (add.code !== 0) fail("E_MEMORY_GIT", `reflection add failed: ${add.stderr.trim()}`)
  const staged = await git(worktree, ["diff", "--cached", "--quiet"])
  if (staged.code === 1) {
    const commit = await git(worktree, ["commit", "-m", message])
    if (commit.code !== 0) fail("E_MEMORY_GIT", `reflection commit failed: ${commit.stderr.trim()}`)
  }
  const head = await git(worktree, ["rev-parse", "HEAD"])
  if (head.code !== 0) fail("E_MEMORY_GIT", `reflection head failed: ${head.stderr.trim()}`)
  return head.stdout.trim()
}

function writeReceipt(deps: ReflectionDeps, store: MemoryStore, run: ReflectionRun, commit: string, paths: string[]): string {
  const receipt: MemoryWriteReceipt = {
    schemaVersion: 1,
    id: randomId("memreceipt"),
    scope: store.scope,
    repo: canonicalRoot(store.repo),
    commit,
    affectedPaths: paths,
    reason: `memory reflection ${run.id}`,
    author: "agent",
    at: isoNow(),
    bytes: paths.reduce((sum, path) => {
      const absolute = join(store.repo, path)
      return sum + (existsSync(absolute) ? statSync(absolute).size : 0)
    }, 0),
    secretScan: "clean",
  }
  const dir = join(store.runtime, "receipts")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, `${receipt.id}.json`)
  writeJsonAtomic(path, receipt)
  return path
}

function finishRun(deps: ReflectionDeps, run: ReflectionRun, status: ReflectionRun["status"], outcome: ReflectionRun["outcome"], extra: Partial<ReflectionRun> = {}): void {
  const updated: ReflectionRun = {
    ...run,
    ...extra,
    status,
    outcome,
    completedAt: isoNow(),
  }
  writeRun(deps, updated)
}

export async function finalizeReflection(deps: ReflectionDeps, runID: string): Promise<ReflectionRun | undefined> {
  const run = readReflectionRun(deps, runID)
  if (!run || (run.status !== "running" && run.status !== "pending")) return run
  const store = memoryStores(memoryDepsOf(deps)).find((candidate) => candidate.scope === run.scope)
  if (!store) {
    finishRun(deps, run, "failed", "failed", { error: { code: "E_MEMORY_DISABLED", message: "memory store is no longer enabled" } })
    return readReflectionRun(deps, runID)
  }
  const record = run.taskID ? deps.store.read(run.taskID) : undefined
  if (!record) {
    finishRun(deps, run, "failed", "failed", { error: { code: "E_FAILED", message: "reflection task record is missing" } })
    updateRegistry(deps, run.id, "abandoned")
    return readReflectionRun(deps, runID)
  }
  if (record.status === "spawning" || record.status === "running") return run
  if (record.status !== "waiting" || record.error) {
    finishRun(deps, run, "failed", "failed", {
      error: record.error
        ? { code: record.error.code, message: record.error.message }
        : { code: record.status === "cancelled" ? "E_CANCELLED" : "E_FAILED", message: `reflection child ended ${record.status}` },
    })
    updateRegistry(deps, run.id, "abandoned")
    const { revokeWriteScope } = await import("../write-scope")
    if (run.writeScopeID)
      try {
        revokeWriteScope({ ctx: deps.ctx, layout: deps.layout, config: deps.config, log: deps.log }, run.writeScopeID, `reflection ${run.id} ${record.status}`)
      } catch {
        // Scope may already be terminal.
      }
    return readReflectionRun(deps, runID)
  }
  const worktree = run.worktree
  if (!worktree) {
    finishRun(deps, run, "failed", "failed", { error: { code: "E_FAILED", message: "reflection has no worktree" } })
    return readReflectionRun(deps, runID)
  }
  const paths = await changedPaths(worktree)
  if (paths.length === 0) {
    finishRun(deps, run, "merged", "no_changes")
    updateRegistry(deps, run.id, "merged")
    const { closeWriteScope } = await import("../write-scope")
    if (run.writeScopeID)
      try {
        closeWriteScope({ ctx: deps.ctx, layout: deps.layout, config: deps.config, log: deps.log }, run.writeScopeID, "reflection completed with no changes")
      } catch {
        // Scope may already be terminal.
      }
    await removeWorktree(store.repo, worktree)
    return readReflectionRun(deps, runID)
  }
  try {
    await validateReflectionChanges(deps, run, store, paths)
    await commitWorktree(worktree, `memory: reflection ${run.id}`)
  } catch (error) {
    finishRun(deps, run, "failed", "failed", { error: taskError(error), changedPaths: paths })
    updateRegistry(deps, run.id, "abandoned")
    const { revokeWriteScope } = await import("../write-scope")
    if (run.writeScopeID)
      try {
        revokeWriteScope({ ctx: deps.ctx, layout: deps.layout, config: deps.config, log: deps.log }, run.writeScopeID, `reflection ${run.id} failed validation`)
      } catch {
        // Scope may already be terminal.
      }
    return readReflectionRun(deps, runID)
  }
  const mergeLock = acquireLock(join(store.runtime, "locks"), "memory-write", `pid:${process.pid}:reflection-merge`, `reflection merge ${run.id}`, {
    staleMs: 10 * 60 * 1000,
    timeoutMs: 30_000,
  })
  try {
    const status = await repoStatus(store)
    if (status.dirty) {
      finishRun(deps, run, "failed", "dirty", { error: { code: "E_MEMORY_DIRTY", message: "memory repo became dirty before merge" }, changedPaths: paths })
      updateRegistry(deps, run.id, "abandoned")
      return readReflectionRun(deps, runID)
    }
    const merge = await git(store.repo, ["merge", "--no-ff", run.branch as string, "-m", `memory: merge reflection ${run.id}`])
    if (merge.code !== 0) {
      await git(store.repo, ["merge", "--abort"])
      finishRun(deps, run, "conflict", "conflict", {
        error: { code: "E_MEMORY_MERGE_CONFLICT", message: merge.stderr.trim() || "memory merge conflict" },
        changedPaths: paths,
      })
      updateRegistry(deps, run.id, "conflict")
      const { closeWriteScope } = await import("../write-scope")
      if (run.writeScopeID)
        try {
          closeWriteScope({ ctx: deps.ctx, layout: deps.layout, config: deps.config, log: deps.log }, run.writeScopeID, `reflection ${run.id} merge conflict; worktree kept`)
        } catch {
          // Scope may already be terminal.
        }
      return readReflectionRun(deps, runID)
    }
    const head = (await git(store.repo, ["rev-parse", "HEAD"])).stdout.trim()
    const receiptPath = writeReceipt(deps, store, run, head, paths)
    finishRun(deps, run, "merged", "merged", { commit: head, changedPaths: paths })
    updateRegistry(deps, run.id, "merged")
    const { closeWriteScope } = await import("../write-scope")
    if (run.writeScopeID)
      try {
        closeWriteScope({ ctx: deps.ctx, layout: deps.layout, config: deps.config, log: deps.log }, run.writeScopeID, `reflection ${run.id} merged ${head.slice(0, 12)}`)
      } catch {
        // Scope may already be terminal.
      }
    deps.log.debug("memory.reflect.merged", { runID: run.id, commit: head, paths: paths.length, receiptPath })
    await removeWorktree(store.repo, worktree)
    await git(store.repo, ["branch", "-d", run.branch as string])
    return readReflectionRun(deps, runID)
  } finally {
    mergeLock.release()
  }
}

async function removeWorktree(repo: string, worktree: string): Promise<void> {
  const removed = await git(repo, ["worktree", "remove", "--force", worktree])
  if (removed.code === 0) {
    if (existsSync(worktree)) rmSync(worktree, { recursive: true, force: true })
    return
  }
  if (existsSync(worktree)) rmSync(worktree, { recursive: true, force: true })
  await git(repo, ["worktree", "prune"])
}

export async function finalizeReflectionForTask(deps: ReflectionDeps, taskID: string): Promise<boolean> {
  const dir = reflectionRunsDir(deps)
  if (!existsSync(dir)) return false
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue
    const run = readJson<ReflectionRun>(join(dir, name))
    if (run?.taskID === taskID) {
      await finalizeReflection(deps, run.id)
      return true
    }
  }
  return false
}

export async function recoverReflections(deps: ReflectionDeps): Promise<ReflectionRun[]> {
  const dir = reflectionRunsDir(deps)
  if (!existsSync(dir)) return []
  const recovered: ReflectionRun[] = []
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue
    const run = readJson<ReflectionRun>(join(dir, name))
    if (!run || (run.status !== "running" && run.status !== "pending")) continue
    const record = run.taskID ? deps.store.read(run.taskID) : undefined
    if (!record) {
      finishRun(deps, run, "failed", "failed", { error: { code: "E_FAILED", message: "reflection task record is missing" } })
      updateRegistry(deps, run.id, "abandoned")
      recovered.push(readReflectionRun(deps, run.id) as ReflectionRun)
      continue
    }
    if (record.status === "spawning" || record.status === "running") continue
    const finalized = await finalizeReflection(deps, run.id)
    if (finalized) recovered.push(finalized)
  }
  return recovered
}

export async function dreamMaintenance(
  deps: ReflectionDeps,
  input: { trigger: DreamRun["trigger"]; sessionID?: string },
): Promise<DreamRun> {
  if (!deps.config.memory.enabled) fail("E_MEMORY_DISABLED", "memory is disabled")
  if (!deps.config.memory.dream.enabled && input.trigger !== "manual")
    fail("E_MEMORY_DISABLED", "memory dream is disabled")
  const store = writeStore(memoryDepsOf(deps), "project")
  await ensureRepo(memoryDepsOf(deps), store)
  const run: DreamRun = {
    schemaVersion: 1,
    id: randomId("dream"),
    scope: store.scope,
    trigger: input.trigger,
    status: "running",
    startedAt: isoNow(),
    changedPaths: [],
  }
  try {
    const status = await repoStatus(store)
    if (status.dirty) fail("E_MEMORY_DIRTY", "memory repo is dirty; dream refuses to run")
    const descriptions = new Map<string, string[]>()
    const expired: string[] = []
    for (const file of status.files) {
      const key = file.description.trim().toLowerCase()
      descriptions.set(key, [...(descriptions.get(key) ?? []), file.path])
      if (file.expires && Date.parse(file.expires) <= Date.now()) expired.push(file.path)
    }
    const duplicates = [...descriptions.entries()].filter(([, paths]) => paths.length > 1)
    const summary = [
      `files: ${status.files.length}`,
      `expired: ${expired.length}${expired.length ? ` (${expired.join(", ")})` : ""}`,
      `duplicate descriptions: ${duplicates.length}`,
      deps.config.memory.dream.allowDelete
        ? "allowDelete is on, but dream never deletes without an explicit user confirmation"
        : "deletion is disabled",
    ].join("; ")
    run.status = "merged"
    run.completedAt = isoNow()
    run.summary = summary
    const dir = join(store.runtime, "dream", "runs")
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeJsonAtomic(join(dir, `${run.id}.json`), run)
    deps.log.debug("memory.dream", { runID: run.id, trigger: input.trigger, files: status.files.length })
    return run
  } catch (error) {
    run.status = "failed"
    run.completedAt = isoNow()
    run.error = taskError(error)
    const dir = join(store.runtime, "dream", "runs")
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeJsonAtomic(join(dir, `${run.id}.json`), run)
    throw error
  }
}

export function reflectionTaskOf(deps: ReflectionDeps, taskID: string): ReflectionRun | undefined {
  const dir = reflectionRunsDir(deps)
  if (!existsSync(dir)) return undefined
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue
    const run = readJson<ReflectionRun>(join(dir, name))
    if (run?.taskID === taskID) return run
  }
  return undefined
}
