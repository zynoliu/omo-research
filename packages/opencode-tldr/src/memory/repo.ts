import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import { fail } from "../errors"
import type { Logger } from "../log"
import { acquireLock } from "../storage/lock"
import { readJson, writeJsonAtomic } from "../storage/atomic"
import type { Layout } from "../storage/layout"
import type { PluginConfig } from "../types"
import { clampText, isoNow, normalizeWhitespace, randomId, sha256, sha256Bytes } from "../util/json"
import { canonicalRoot } from "../util/paths"
import { git } from "../worktree"
import { isExpired, parseMemoryFile, replaceOnce, serializeMemoryFile, updateDescription, insertAtLine, type ParsedMemoryFile } from "./frontmatter"
import { memoryStorePaths } from "./paths"
import { redactSecrets, scanSecrets } from "./secrets"
import type {
  MemoryFileMeta,
  MemoryFrontmatter,
  MemoryKind,
  MemoryOperation,
  MemoryPatchOperation,
  MemoryRepoSnapshot,
  MemoryScope,
  MemorySearchHit,
  MemoryWriteReceipt,
} from "./types"

export type MemoryDeps = {
  layout: Layout
  config: PluginConfig
  log: Logger
}

export type MemoryStore = {
  scope: "project" | "user"
  root: string
  repo: string
  runtime: string
}

const SAFE_COMPONENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export function memoryStores(deps: MemoryDeps): MemoryStore[] {
  return memoryStorePaths(deps.layout.project, deps.config)
}

export function readStores(deps: MemoryDeps): MemoryStore[] {
  return memoryStores(deps)
}

export function writeStore(deps: MemoryDeps, scope: MemoryScope | undefined): MemoryStore {
  if (!deps.config.memory.enabled) fail("E_MEMORY_DISABLED", "memory is disabled; enable memory.enabled first")
  if (deps.config.memory.scope === "none") fail("E_MEMORY_DISABLED", "memory.scope is none")
  if (scope === "none") fail("E_MEMORY_DISABLED", "scope none cannot be written")
  const stores = memoryStores(deps)
  const requested = scope === "user" ? "user" : "project"
  const store = stores.find((candidate) => candidate.scope === requested)
  if (!store) fail("E_MEMORY_DISABLED", `the ${requested} memory store is not enabled`)
  return store
}

export function validateMemoryPath(path: string): string {
  if (typeof path !== "string" || !path.trim()) fail("E_MEMORY_PATH", "memory path is required")
  if (path.includes("\0") || path.includes("\\")) fail("E_MEMORY_PATH", `memory path contains an invalid character: ${path}`)
  if (isAbsolute(path)) fail("E_MEMORY_PATH", `memory path must be relative: ${path}`)
  const trimmed = path.replace(/^\.\//, "")
  if (trimmed.split("/").some((part) => part === "" || part === "." || part === ".."))
    fail("E_MEMORY_PATH", `memory path has an unsafe segment: ${path}`)
  if (!trimmed.endsWith(".md")) fail("E_MEMORY_PATH", `memory path must end with .md: ${path}`)
  const parts = trimmed.split("/")
  for (const part of parts.slice(0, -1)) {
    if (!SAFE_COMPONENT.test(part)) fail("E_MEMORY_PATH", `memory path has an unsafe component: ${part}`)
  }
  if (!SAFE_COMPONENT.test(parts[parts.length - 1].slice(0, -3)))
    fail("E_MEMORY_PATH", `memory path has an unsafe basename: ${path}`)
  const top = parts[0]
  const allowed =
    (top === "system" && parts.length >= 2) ||
    (top === "reference" && parts.length >= 2) ||
    (top === "people" && parts.length >= 2) ||
    (top === "skills" && parts.length === 3 && parts[2] === "SKILL.md")
  if (!allowed)
    fail("E_MEMORY_PATH", `memory path must be under system/, reference/, people/ or skills/*/SKILL.md: ${path}`)
  return trimmed
}

function assertNoSymlinkPath(repo: string, relativePath: string): void {
  const parts = relativePath.split("/")
  let current = repo
  for (const part of parts.slice(0, -1)) {
    current = join(current, part)
    if (!existsSync(current)) return
    if (lstatSync(current).isSymbolicLink()) fail("E_MEMORY_PATH", `memory path crosses a symlink: ${relativePath}`)
  }
}

async function gitOrFail(repo: string, args: string[], operation: string): Promise<string> {
  const result = await git(repo, args)
  if (result.code !== 0)
    fail("E_MEMORY_GIT", `${operation} failed: git ${args.join(" ")} exited ${result.code}: ${result.stderr.trim()}`, {
      details: { repo, argv: ["git", ...args], exitCode: result.code },
    })
  return result.stdout
}

export async function ensureRepo(deps: MemoryDeps, store: MemoryStore): Promise<{ created: boolean }> {
  if (existsSync(join(store.repo, ".git"))) {
    ensureRepoExcludes(store.repo)
    return { created: false }
  }
  mkdirSync(store.repo, { recursive: true, mode: 0o700 })
  chmodSync(store.root, 0o700)
  await gitOrFail(store.repo, ["init", "-b", "main"], "memory repo init")
  writeFileSync(join(store.repo, ".gitignore"), "runtime/\n*.tmp\n.DS_Store\n", { mode: 0o600 })
  writeFileSync(
    join(store.repo, "README.md"),
    "# omo memory\n\nThis repository is written by the opencode-tldr memory tools. Each write is one commit; committed HEAD is authoritative.\n",
    { mode: 0o600 },
  )
  await gitOrFail(store.repo, ["add", ".gitignore", "README.md"], "memory repo add")
  await gitOrFail(store.repo, ["commit", "-m", "memory: initialize store"], "memory repo commit")
  ensureRepoExcludes(store.repo)
  const remotes = (await git(store.repo, ["remote"])).stdout.trim()
  if (remotes) fail("E_MEMORY_GIT", "memory repos must not configure a remote")
  if (store.scope === "project") await ensureProjectIgnored(deps.layout.project)
  deps.log.debug("memory.repo.init", { scope: store.scope, repo: store.repo })
  return { created: true }
}

function ensureRepoExcludes(repo: string): void {
  const info = join(repo, ".git", "info")
  if (!existsSync(info)) mkdirSync(info, { recursive: true, mode: 0o700 })
  const path = join(info, "exclude")
  const current = existsSync(path) ? readFileSync(path, "utf8") : ""
  const lines = new Set(current.split("\n").map((line) => line.trim()).filter(Boolean))
  let changed = false
  for (const entry of [".tldr/", "runtime/"]) {
    if (lines.has(entry)) continue
    lines.add(entry)
    changed = true
  }
  if (changed) writeFileSync(path, `${[...lines].join("\n")}\n`, { mode: 0o600 })
}

async function ensureProjectIgnored(project: string): Promise<void> {
  const gitDir = existsSync(join(project, ".git"))
  if (!gitDir) return
  const check = await git(project, ["check-ignore", "-q", ".tldr/memory/repo"])
  if (check.code === 0) return
  if (check.code !== 1) return
  const path = join(project, ".gitignore")
  const current = existsSync(path) ? readFileSync(path, "utf8") : ""
  const entry = ".tldr/memory/\n"
  if (current.includes(entry.trim())) return
  appendFileSync(path, `${current && !current.endsWith("\n") ? "\n" : ""}${entry}`, { mode: 0o600 })
}

export async function repoStatus(store: MemoryStore): Promise<MemoryRepoSnapshot> {
  if (!existsSync(join(store.repo, ".git")))
    return { scope: store.scope, repo: store.repo, initialized: false, dirty: false, files: [] }
  const head = await git(store.repo, ["rev-parse", "HEAD"])
  const branch = await git(store.repo, ["rev-parse", "--abbrev-ref", "HEAD"])
  const status = await git(store.repo, ["status", "--porcelain=v1", "--untracked-files=all"])
  if (status.code !== 0)
    return {
      scope: store.scope,
      repo: store.repo,
      initialized: true,
      dirty: false,
      files: [],
      error: status.stderr.trim() || `git status exited ${status.code}`,
    }
  const snapshot: MemoryRepoSnapshot = {
    scope: store.scope,
    repo: store.repo,
    initialized: true,
    ...(head.code === 0 ? { head: head.stdout.trim() } : {}),
    ...(branch.code === 0 ? { branch: branch.stdout.trim() } : {}),
    dirty: status.stdout.trim().length > 0,
    files: [],
  }
  const listing = await git(store.repo, ["ls-tree", "-r", "-z", "HEAD"])
  if (listing.code !== 0) return snapshot
  for (const entry of listing.stdout.split("\0")) {
    if (!entry) continue
    const tab = entry.indexOf("\t")
    if (tab < 0) continue
    const [mode, type, sha] = entry.slice(0, tab).split(" ")
    const path = entry.slice(tab + 1)
    if (type !== "blob" || mode === "120000" || !path.endsWith(".md")) continue
    try {
      validateMemoryPath(path)
    } catch {
      continue
    }
    const content = await git(store.repo, ["show", `HEAD:${path}`])
    if (content.code !== 0) continue
    const parsed = parseMemoryFile(content.stdout)
    snapshot.files.push({
      path,
      description: parsed.frontmatter?.description ?? "",
      ...(parsed.frontmatter?.kind ? { kind: parsed.frontmatter.kind } : {}),
      tags: parsed.frontmatter?.tags ?? [],
      ...(parsed.frontmatter?.expires ? { expires: parsed.frontmatter.expires } : {}),
      readOnly: parsed.frontmatter?.read_only === true,
      bytes: Buffer.byteLength(content.stdout),
      source: store.scope,
    })
  }
  snapshot.files.sort((a, b) => a.path.localeCompare(b.path))
  return snapshot
}

type HeadFile = {
  path: string
  content: string
  parsed: ParsedMemoryFile
}

async function headFile(store: MemoryStore, path: string): Promise<HeadFile | undefined> {
  if (!existsSync(join(store.repo, ".git"))) return undefined
  const content = await git(store.repo, ["show", `HEAD:${path}`])
  if (content.code !== 0) return undefined
  return { path, content: content.stdout, parsed: parseMemoryFile(content.stdout) }
}

export async function readMemoryFile(
  deps: MemoryDeps,
  input: { path: string; scope?: MemoryScope; offset?: number; limit?: number },
): Promise<{ path: string; scope: "project" | "user"; text: string; bytes: number; truncated: boolean }> {
  if (!deps.config.memory.enabled) fail("E_MEMORY_DISABLED", "memory is disabled")
  const path = validateMemoryPath(input.path)
  const stores = readStores(deps).filter((store) =>
    input.scope && input.scope !== "both" ? store.scope === input.scope : true,
  )
  for (const store of stores) {
    const file = await headFile(store, path)
    if (!file) continue
    const redacted = redactSecrets(file.content)
    const lines = redacted.split("\n")
    const offset = Math.max(1, input.offset ?? 1)
    const limit = Math.min(lines.length, input.limit ?? lines.length)
    const selected = lines.slice(offset - 1, offset - 1 + limit)
    return {
      path,
      scope: store.scope,
      text: selected.join("\n"),
      bytes: Buffer.byteLength(redacted),
      truncated: offset > 1 || offset - 1 + limit < lines.length,
    }
  }
  fail("E_MEMORY_NOT_FOUND", `memory file not found: ${path}`)
}

function tokenizeQuery(query: string): string[] {
  const tokens: string[] = []
  const phrase = /"([^"]+)"/g
  let rest = query
  for (const match of query.matchAll(phrase)) {
    if (match[1].trim()) tokens.push(match[1].trim().toLowerCase())
    rest = rest.replace(match[0], " ")
  }
  for (const word of rest.split(/\s+/)) {
    const token = word.trim().toLowerCase()
    if (token && token.length > 1) tokens.push(token)
  }
  return [...new Set(tokens)]
}

function scoreFile(path: string, file: HeadFile, tokens: string[]): { score: number; excerpt: string } | undefined {
  const description = (file.parsed.frontmatter?.description ?? "").toLowerCase()
  const pathText = path.toLowerCase()
  const body = file.parsed.body.toLowerCase()
  let score = 0
  const matched: string[] = []
  for (const token of tokens) {
    let hit = 0
    if (pathText.includes(token)) hit += 3
    if (description.includes(token)) hit += 4
    const bodyHits = body.split(token).length - 1
    hit += Math.min(bodyHits, 5)
    if (hit === 0) return undefined
    score += hit
    matched.push(token)
  }
  const first = matched[0] ?? ""
  const at = Math.max(0, body.indexOf(first))
  const raw = file.parsed.body.slice(Math.max(0, at - 160), at + 240)
  return { score, excerpt: clampText(redactSecrets(normalizeWhitespace(raw)), 400).text }
}

export async function searchMemory(
  deps: MemoryDeps,
  input: { query: string; scope?: MemoryScope; limit?: number },
): Promise<MemorySearchHit[]> {
  if (!deps.config.memory.enabled) fail("E_MEMORY_DISABLED", "memory is disabled")
  const tokens = tokenizeQuery(input.query)
  if (tokens.length === 0) return []
  const stores = readStores(deps).filter((store) =>
    input.scope && input.scope !== "both" ? store.scope === input.scope : true,
  )
  const hits: MemorySearchHit[] = []
  const seen = new Set<string>()
  for (const store of stores) {
    const snapshot = await repoStatus(store)
    if (!snapshot.initialized) continue
    for (const meta of snapshot.files) {
      if (seen.has(meta.path)) continue
      const file = await headFile(store, meta.path)
      if (!file) continue
      const scored = scoreFile(meta.path, file, tokens)
      if (!scored) continue
      seen.add(meta.path)
      hits.push({
        path: meta.path,
        scope: store.scope,
        description: redactSecrets(meta.description),
        excerpt: scored.excerpt,
        score: scored.score,
        ...(meta.kind ? { kind: meta.kind } : {}),
        readOnly: meta.readOnly,
        ...(meta.expires ? { expires: meta.expires } : {}),
      })
    }
  }
  hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
  return hits.slice(0, Math.max(1, input.limit ?? 8))
}

export type MemoryCompileResult = {
  block: string
  diagnostics: string[]
  heads: Array<{ scope: "project" | "user"; repo: string; commit?: string; dirty: boolean }>
}

function bodyForSystemFile(body: string): string {
  const redacted = redactSecrets(body).trim()
  return clampText(redacted, 16 * 1024).text
}

export async function compileMemoryBlock(deps: MemoryDeps): Promise<MemoryCompileResult> {
  if (!deps.config.memory.enabled || deps.config.memory.scope === "none")
    return { block: "", diagnostics: [], heads: [] }
  const sections: string[] = []
  const diagnostics: string[] = []
  const heads: MemoryCompileResult["heads"] = []
  const seen = new Set<string>()
  for (const store of readStores(deps)) {
    const snapshot = await repoStatus(store)
    heads.push({ scope: store.scope, repo: store.repo, ...(snapshot.head ? { commit: snapshot.head } : {}), dirty: snapshot.dirty })
    if (!snapshot.initialized) {
      diagnostics.push(`${store.scope} memory repo is not initialized`)
      continue
    }
    if (snapshot.dirty) {
      diagnostics.push(`${store.scope} memory repo is dirty; committed HEAD is required`)
      continue
    }
    const system: string[] = []
    const projections: string[] = []
    for (const meta of snapshot.files) {
      if (isExpired({ description: meta.description, ...(meta.expires ? { expires: meta.expires } : {}) })) continue
      if (seen.has(meta.path)) {
        diagnostics.push(`${store.scope} memory path ${meta.path} shadows a project memory file and was skipped`)
        continue
      }
      seen.add(meta.path)
      if (meta.path.startsWith("system/")) {
        const file = await headFile(store, meta.path)
        if (!file) continue
        const name = meta.path.slice("system/".length).replace(/\.md$/, "").replace(/[^A-Za-z0-9_-]/g, "_")
        system.push(`<${name}>\n${bodyForSystemFile(file.parsed.body)}\n</${name}>`)
        continue
      }
      projections.push(`${meta.path}: ${redactSecrets(meta.description)}`)
    }
    if (system.length === 0 && projections.length === 0) continue
    const tag = store.scope === "project" ? "project_memory" : "user_memory"
    sections.push(
      [
        `<${tag} source="${store.repo}" commit="${snapshot.head ?? "none"}">`,
        system.length > 0 ? `<system_files>\n${system.join("\n")}\n</system_files>` : "",
        projections.length > 0 ? `<projection>\n${projections.join("\n")}\n</projection>` : "",
        `</${tag}>`,
      ]
        .filter(Boolean)
        .join("\n"),
    )
  }
  if (sections.length === 0) return { block: "", diagnostics, heads }
  return { block: `<memory>\n${sections.join("\n")}\n</memory>`, diagnostics, heads }
}

type PendingFile = { content?: string; deleted?: boolean }

function frontmatterOf(content: string): MemoryFrontmatter {
  const parsed = parseMemoryFile(content)
  if (parsed.errors.length > 0 || !parsed.frontmatter)
    fail("E_MEMORY_FRONTMATTER", parsed.errors.join("; "))
  return parsed.frontmatter
}

export async function validateMemoryContent(deps: MemoryDeps, path: string, content: string): Promise<void> {
  validateMemoryPath(path)
  const bytes = Buffer.byteLength(content)
  if (bytes > deps.config.memory.maxFileBytes)
    fail("E_MEMORY_TOO_LARGE", `${path} is ${bytes} bytes; limit is ${deps.config.memory.maxFileBytes}`)
  const parsed = parseMemoryFile(content)
  if (parsed.errors.length > 0)
    fail("E_MEMORY_FRONTMATTER", `${path}: ${parsed.errors.join("; ")}`)
  const secrets = scanSecrets(content)
  if (secrets.length > 0) fail("E_MEMORY_SECRET", `${path} contains a secret (${secrets[0].kind})`)
}

function applyPatchOperations(
  ops: MemoryPatchOperation[],
  seed: Map<string, string | undefined>,
): Map<string, string | undefined> {
  for (const op of ops) {
    if (op.op === "create") {
      const path = validateMemoryPath(op.path)
      if (seed.get(path) !== undefined) fail("E_MEMORY_PATCH", `create target already exists: ${path}`)
      seed.set(path, serializeMemoryFile(
        {
          description: op.description,
          ...(op.kind ? { kind: op.kind } : {}),
          ...(op.tags ? { tags: op.tags } : {}),
        },
        op.body,
      ))
      continue
    }
    if (op.op === "rename") {
      const from = validateMemoryPath(op.from)
      const to = validateMemoryPath(op.to)
      const content = seed.get(from)
      if (content === undefined) fail("E_MEMORY_PATCH", `rename source not found: ${from}`)
      if (seed.get(to) !== undefined) fail("E_MEMORY_PATCH", `rename target exists: ${to}`)
      seed.set(from, undefined)
      seed.set(to, content)
      continue
    }
    const path = validateMemoryPath(op.path)
    const content = seed.get(path)
    if (content === undefined) fail("E_MEMORY_PATCH", `patch target not found: ${path}`)
    if (op.op === "delete") {
      seed.set(path, undefined)
      continue
    }
    if (op.op === "update_description") {
      seed.set(path, updateDescription(content, op.description))
      continue
    }
    if (op.op === "str_replace") {
      const parsed = parseMemoryFile(content)
      seed.set(path, serializeMemoryFile(frontmatterOf(content), replaceOnce(parsed.body, op.oldString, op.newString)))
      continue
    }
    if (op.op === "insert") {
      const parsed = parseMemoryFile(content)
      seed.set(path, serializeMemoryFile(frontmatterOf(content), insertAtLine(parsed.body, op.line, op.text)))
    }
  }
  return seed
}

function operationsOf(operation: MemoryOperation): MemoryPatchOperation[] {
  if (operation.command === "create")
    return [
      {
        op: "create",
        path: operation.path,
        description: operation.description,
        body: operation.body,
        ...(operation.kind ? { kind: operation.kind } : {}),
        ...(operation.tags ? { tags: operation.tags } : {}),
      },
    ]
  if (operation.command === "str_replace")
    return [{ op: "str_replace", path: operation.path, oldString: operation.oldString, newString: operation.newString }]
  if (operation.command === "insert")
    return [{ op: "insert", path: operation.path, line: operation.line, text: operation.text }]
  if (operation.command === "delete") return [{ op: "delete", path: operation.path }]
  if (operation.command === "rename") return [{ op: "rename", from: operation.from, to: operation.to }]
  if (operation.command === "update_description")
    return [{ op: "update_description", path: operation.path, description: operation.description }]
  return operation.operations
}

export type MemoryWriteResult = {
  message: string
  scope: "project" | "user"
  commit: string
  affectedPaths: string[]
  receiptPath: string
}

export async function writeMemory(
  deps: MemoryDeps,
  input: { scope?: MemoryScope; reason: string; operation: MemoryOperation; author?: "agent" | "user" },
): Promise<MemoryWriteResult> {
  const store = writeStore(deps, input.scope)
  const reason = input.reason.trim()
  if (!reason) fail("E_MEMORY_FRONTMATTER", "a reason is required for every memory write")
  if (input.author !== "user" && deps.config.memory.sync.enabled)
    fail("E_CONFIG_MEMORY_SYNC_UNSUPPORTED", "memory sync is not supported")
  await ensureRepo(deps, store)
  const lock = acquireLock(join(store.runtime, "locks"), "memory-write", `pid:${process.pid}:memory-write`, `memory write ${store.scope}`, {
    staleMs: 10 * 60 * 1000,
    timeoutMs: 30_000,
  })
  try {
    const status = await repoStatus(store)
    if (status.dirty) fail("E_MEMORY_DIRTY", "memory repo has uncommitted changes; commit or discard them first")
    const operations = operationsOf(input.operation)
    const seed = new Map<string, string | undefined>()
    for (const op of operations) {
      const paths = op.op === "rename" ? [op.from, op.to] : [op.path]
      for (const raw of paths) {
        const path = validateMemoryPath(raw)
        if (!seed.has(path)) {
          const file = await headFile(store, path)
          if (file && file.parsed.frontmatter?.read_only === true && input.author !== "user")
            fail("E_MEMORY_READ_ONLY", `${path} is read_only; only a user command may change it`)
          seed.set(path, file?.content)
        }
      }
    }
    applyPatchOperations(operations, seed)
    const pending = new Map<string, PendingFile>()
    for (const [path, content] of seed) {
      if (content === undefined) {
        if (existsSync(join(store.repo, path))) pending.set(path, { deleted: true })
        continue
      }
      await validateMemoryContent(deps, path, content)
      assertNoSymlinkPath(store.repo, path)
      pending.set(path, { content })
    }
    if (pending.size === 0) fail("E_MEMORY_PATCH", "the memory operation produced no change")
    const previous = new Map<string, string | undefined>()
    for (const path of pending.keys()) previous.set(path, (await headFile(store, path))?.content)
    try {
      for (const [path, change] of pending) {
        const absolute = join(store.repo, path)
        if (change.deleted) {
          if (existsSync(absolute)) rmSync(absolute, { force: true })
          continue
        }
        mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 })
        writeFileSync(absolute, change.content as string, { mode: 0o600 })
        chmodSync(absolute, 0o600)
      }
      const paths = [...pending.keys()].sort()
      await gitOrFail(store.repo, ["add", "-A", "--", ...paths], "memory repo add")
      await gitOrFail(store.repo, ["commit", "-m", `memory: ${reason}`], "memory repo commit")
    } catch (error) {
      for (const [path, content] of previous) {
        const absolute = join(store.repo, path)
        if (content === undefined) {
          if (existsSync(absolute)) rmSync(absolute, { force: true })
        } else {
          mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 })
          writeFileSync(absolute, content, { mode: 0o600 })
        }
      }
      await git(store.repo, ["reset", "--mixed", "HEAD"])
      throw error
    }
    const head = (await gitOrFail(store.repo, ["rev-parse", "HEAD"], "memory repo head")).trim()
    const receipt: MemoryWriteReceipt = {
      schemaVersion: 1,
      id: randomId("memreceipt"),
      scope: store.scope,
      repo: canonicalRoot(store.repo),
      commit: head,
      affectedPaths: [...pending.keys()].sort(),
      reason,
      author: input.author ?? "agent",
      at: isoNow(),
      bytes: [...pending.values()].reduce((sum, change) => sum + (change.content ? Buffer.byteLength(change.content) : 0), 0),
      secretScan: "clean",
    }
    mkdirSync(join(store.runtime, "receipts"), { recursive: true, mode: 0o700 })
    const receiptPath = join(store.runtime, "receipts", `${receipt.id}.json`)
    writeJsonAtomic(receiptPath, receipt)
    deps.log.debug("memory.write", {
      scope: store.scope,
      commit: head,
      paths: receipt.affectedPaths.length,
      bytes: receipt.bytes,
    })
    return {
      message: `memory ${input.operation.command} committed ${head.slice(0, 12)} (${receipt.affectedPaths.length} path${receipt.affectedPaths.length === 1 ? "" : "s"})`,
      scope: store.scope,
      commit: head,
      affectedPaths: receipt.affectedPaths,
      receiptPath,
    }
  } finally {
    lock.release()
  }
}

export function lastReceipt(store: MemoryStore): MemoryWriteReceipt | undefined {
  const dir = join(store.runtime, "receipts")
  if (!existsSync(dir)) return undefined
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => join(dir, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  if (files.length === 0) return undefined
  return readJson<MemoryWriteReceipt>(files[0])
}

export type MemoryStatus = {
  enabled: boolean
  scope: MemoryScope
  stores: Array<MemoryRepoSnapshot & { lastReceipt?: MemoryWriteReceipt }>
}

export async function memoryStatus(deps: MemoryDeps): Promise<MemoryStatus> {
  const stores = readStores(deps)
  const snapshots = await Promise.all(stores.map((store) => repoStatus(store)))
  return {
    enabled: deps.config.memory.enabled,
    scope: deps.config.memory.scope,
    stores: snapshots.map((snapshot, index) => {
      const receipt = lastReceipt(stores[index])
      return { ...snapshot, ...(receipt ? { lastReceipt: receipt } : {}) }
    }),
  }
}

export async function writeFactFile(
  deps: MemoryDeps,
  input: {
    scope: "project" | "user"
    id: string
    text: string
    source: { sessionID: string; conversationDigest: string; messageDigest?: string; at: string }
    confidence: "high" | "medium" | "low"
    tags?: string[]
  },
): Promise<MemoryWriteResult> {
  const path = `reference/facts/${input.id}.md`
  const body = [
    input.text.trim(),
    "",
    `source: session:${input.source.sessionID}; conversation:${input.source.conversationDigest}${input.source.messageDigest ? `; message:${input.source.messageDigest}` : ""}; at:${input.source.at}`,
    `confidence: ${input.confidence}`,
  ].join("\n")
  return writeMemory(deps, {
    scope: input.scope,
    reason: `record fact ${input.id}`,
    operation: {
      command: "create",
      path,
      description: clampText(input.text.replace(/\s+/g, " ").trim(), 200).text,
      body,
      kind: "fact",
      ...(input.tags ? { tags: input.tags } : {}),
    },
  })
}

export function estimateDigest(text: string): string {
  return sha256Bytes(Buffer.from(text)).slice(0, 32)
}

export function digestOf(text: string): string {
  return sha256(text)
}

export function factIdFor(seed: string): string {
  return `fact_${digestOf(seed).slice(0, 16)}`
}
