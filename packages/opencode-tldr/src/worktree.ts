import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import type { Layout } from "./storage/layout"
import type { HostContextLike } from "./host-types"
import type { Logger } from "./log"
import { fail } from "./errors"
import { canonicalRoot, realOrResolved, within } from "./util/paths"
import { isoNow, randomId, sha256Bytes } from "./util/json"
import { writeJsonAtomic } from "./storage/atomic"

export type WorktreeDeps = {
  ctx: HostContextLike
  layout: Layout
  log: Logger
}

export type GitResult = { code: number; stdout: string; stderr: string }

export type WorktreeStatus = {
  status: string
  diff: string
  untracked: string[]
  dirty: boolean
}

const GIT_ENV = {
  GIT_AUTHOR_NAME: "opencode-tldr",
  GIT_AUTHOR_EMAIL: "opencode-tldr@local.invalid",
  GIT_COMMITTER_NAME: "opencode-tldr",
  GIT_COMMITTER_EMAIL: "opencode-tldr@local.invalid",
}

export function worktreeProject(ctx: HostContextLike): { id: string; canonical: string } {
  const project = ctx.location.project
  if (!project?.id || !project.canonical)
    fail("E_ADAPTER_UNAVAILABLE", "host does not expose project.canonical; worktree isolation is unavailable")
  return { id: project.id, canonical: project.canonical }
}

function safeWorktreeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "worktree"
}

function requireDirectory(directory: string): string {
  const canonical = canonicalRoot(directory)
  if (!existsSync(canonical)) fail("E_TASK_STATE", `worktree directory does not exist: ${directory}`)
  if (lstatSync(canonical).isSymbolicLink()) fail("E_PERMISSION_DENIED", `worktree path is a symlink: ${directory}`)
  return canonical
}

export async function createWorktree(deps: WorktreeDeps, name: string): Promise<string> {
  const project = worktreeProject(deps.ctx)
  if (!deps.ctx.worktree?.create)
    fail("E_ADAPTER_UNAVAILABLE", "host worktree.create is unavailable; worktree isolation is unavailable")
  const result = await deps.ctx.worktree.create({
    projectID: project.id,
    from: project.canonical,
    name: safeWorktreeName(name),
  })
  const directory = requireDirectory(result.directory)
  deps.log.debug("worktree.create", { directory, name: safeWorktreeName(name), projectID: project.id })
  return directory
}

export async function moveChildToWorktree(
  deps: WorktreeDeps,
  sessionID: string,
  directory: string,
): Promise<void> {
  if (!deps.ctx.session.move)
    fail("E_ADAPTER_UNAVAILABLE", "host session.move is unavailable; cannot place the child in a worktree")
  await deps.ctx.session.move({ sessionID, directory, delivery: "steer" })
  deps.log.debug("worktree.move", { sessionID, directory })
}

export async function git(directory: string, args: string[]): Promise<GitResult> {
  const proc = Bun.spawn(["git", ...args], {
    cwd: directory,
    env: { ...(process.env as Record<string, string>), ...GIT_ENV },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, stdout, stderr }
}

async function gitOrFail(directory: string, args: string[], operation: string): Promise<GitResult> {
  const result = await git(directory, args)
  if (result.code !== 0) {
    fail("E_TASK_STATE", `${operation} failed: git ${args.join(" ")} exited ${result.code}: ${result.stderr.trim()}`, {
      details: { directory, argv: ["git", ...args], exitCode: result.code, stderr: result.stderr },
    })
  }
  return result
}

export async function worktreeStatus(directory: string): Promise<WorktreeStatus> {
  const root = requireDirectory(directory)
  const status = await gitOrFail(root, ["status", "--porcelain=v1"], "worktree status")
  const diff = await gitOrFail(root, ["diff"], "worktree diff")
  const untracked = await gitOrFail(root, ["ls-files", "--others", "--exclude-standard"], "worktree untracked")
  const files = untracked.stdout.split("\n").map((line) => line.trim()).filter(Boolean)
  return {
    status: status.stdout,
    diff: diff.stdout,
    untracked: files,
    dirty: status.stdout.trim().length > 0 || files.length > 0,
  }
}

export async function readWorktreeFile(
  directory: string,
  relativePath: string,
): Promise<{ path: string; content: string; sha256: string; bytes: number; truncated: boolean }> {
  const root = requireDirectory(directory)
  const path = realOrResolved(root, relativePath)
  if (!within(root, path)) fail("E_PERMISSION_DENIED", `worktree read escapes the worktree: ${relativePath}`)
  if (!existsSync(path)) fail("E_EVIDENCE_MISSING", `worktree file not found: ${relativePath}`)
  const bytes = readFileSync(path)
  const limit = 256 * 1024
  const content = bytes.subarray(0, limit).toString("utf8")
  return {
    path,
    content,
    sha256: sha256Bytes(bytes),
    bytes: bytes.length,
    truncated: bytes.length > limit,
  }
}

export async function commitWorktree(directory: string, message: string): Promise<string> {
  const root = requireDirectory(directory)
  await gitOrFail(root, ["add", "-A"], "worktree add")
  const staged = await git(root, ["diff", "--cached", "--quiet"])
  if (staged.code !== 0 && staged.code !== 1) {
    fail("E_TASK_STATE", `worktree staged diff failed: ${staged.stderr.trim()}`)
  }
  if (staged.code === 1) {
    await gitOrFail(root, ["commit", "-m", message], "worktree commit")
  }
  const head = await gitOrFail(root, ["rev-parse", "HEAD"], "worktree rev-parse")
  return head.stdout.trim()
}

export async function mergeWorktree(
  deps: WorktreeDeps,
  directory: string,
  message: string,
): Promise<{ branch: string; worktreeCommit: string; mergeCommit: string }> {
  const root = requireDirectory(directory)
  const worktreeCommit = await commitWorktree(root, message)
  const branchResult = await gitOrFail(root, ["rev-parse", "--abbrev-ref", "HEAD"], "worktree branch")
  let branch = branchResult.stdout.trim()
  if (!branch || branch === "HEAD") {
    branch = `omo-${basename(root).replace(/[^A-Za-z0-9._-]+/g, "-")}`
    await gitOrFail(root, ["switch", "-c", branch], "worktree branch")
  }
  if (branch === "main") fail("E_TASK_STATE", "refusing to merge the main branch")
  const merge = await git(deps.layout.project, ["merge", "--no-ff", branch, "-m", message])
  if (merge.code !== 0) {
    await git(deps.layout.project, ["merge", "--abort"])
    fail("E_TASK_STATE", `worktree merge failed: ${merge.stderr.trim() || merge.stdout.trim()}`, {
      details: { branch, worktreeCommit, main: deps.layout.project, stderr: merge.stderr },
    })
  }
  const head = await gitOrFail(deps.layout.project, ["rev-parse", "HEAD"], "main rev-parse")
  const mergeCommit = head.stdout.trim()
  deps.log.debug("worktree.merge", { directory: root, branch, worktreeCommit, mergeCommit })
  return { branch, worktreeCommit, mergeCommit }
}

export async function removeWorktree(
  deps: WorktreeDeps,
  directory: string,
): Promise<{ removed: boolean; error?: string; alreadyMissing?: boolean }> {
  const project = worktreeProject(deps.ctx)
  if (!deps.ctx.worktree?.remove)
    fail("E_ADAPTER_UNAVAILABLE", "host worktree.remove is unavailable")
  const canonical = canonicalRoot(directory)
  if (!existsSync(canonical)) return { removed: true, alreadyMissing: true }
  if (lstatSync(canonical).isSymbolicLink()) fail("E_PERMISSION_DENIED", `worktree path is a symlink: ${directory}`)
  const list = await deps.ctx.worktree.list({ projectID: project.id })
  if (!list.some((entry) => canonicalRoot(entry.directory) === canonical))
    fail("E_TASK_STATE", `refusing to remove an unregistered worktree: ${directory}`)
  try {
    await deps.ctx.worktree.remove({ projectID: project.id, directory: canonical, force: false })
    deps.log.debug("worktree.remove", { directory: canonical })
    return { removed: true }
  } catch (error) {
    return { removed: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export type ReviewReportBinding = {
  taskID?: string
  planID?: string
  planItemID?: string
}

export type ReviewReportInput = ReviewReportBinding & {
  agent: string
  kind?: string
  subject?: string
  content: string
  verdict?: "PASS" | "FAIL"
}

export function writeReviewReport(
  layout: Layout,
  input: ReviewReportInput,
): { id: string; path: string; metaPath: string } {
  if (!["code-reviewer", "qa", "gate"].includes(input.agent))
    fail("E_PERMISSION_DENIED", `review report must be written by a reviewer role: ${input.agent}`)
  if (!input.content.trim()) fail("E_EVIDENCE_MISSING", "review report content must not be empty")
  const dir = join(layout.artifacts, "reviews")
  mkdirSync(dir, { recursive: true })
  const id = randomId("review")
  const path = join(dir, `${id}.md`)
  const metaPath = join(dir, `${id}.json`)
  const body = `# ${input.kind ?? "review"}: ${input.subject ?? "review"}\n\n${input.content.trim()}\n`
  writeFileSync(path, body)
  writeJsonAtomic(metaPath, {
    schemaVersion: 1,
    id,
    at: isoNow(),
    agent: input.agent,
    kind: input.kind ?? "review",
    subject: input.subject ?? "review",
    verdict: input.verdict ?? "PASS",
    ...(input.taskID ? { taskID: input.taskID } : {}),
    ...(input.planID ? { planID: input.planID } : {}),
    ...(input.planItemID ? { planItemID: input.planItemID } : {}),
    reportPath: path,
    content: input.content.trim(),
    sha256: sha256Bytes(Buffer.from(body)),
    bytes: Buffer.byteLength(body),
  })
  return { id, path, metaPath }
}

export function reviewReportFor(layout: Layout, binding: ReviewReportBinding): string | null {
  const dir = join(layout.artifacts, "reviews")
  if (!existsSync(dir)) return null
  const reports = readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => join(dir, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  for (const metaPath of reports) {
    let meta: any
    try {
      meta = JSON.parse(readFileSync(metaPath, "utf8"))
    } catch {
      continue
    }
    if (meta?.schemaVersion !== 1 || meta.verdict !== "PASS") continue
    if (!["code-reviewer", "qa", "gate"].includes(meta.agent)) continue
    if (binding.taskID !== undefined && meta.taskID !== binding.taskID) continue
    if (binding.planID !== undefined && meta.planID !== binding.planID) continue
    if (binding.planItemID !== undefined && meta.planItemID !== binding.planItemID) continue
    const reportPath = typeof meta.reportPath === "string" ? meta.reportPath : ""
    if (!reportPath || !existsSync(reportPath)) continue
    const body = readFileSync(reportPath)
    if (body.length === 0) continue
    if (typeof meta.sha256 !== "string" || sha256Bytes(body) !== meta.sha256) continue
    if (typeof meta.bytes === "number" && meta.bytes !== body.length) continue
    return reportPath
  }
  return null
}

export function latestReviewReport(layout: Layout): string | null {
  const dir = join(layout.artifacts, "reviews")
  if (!existsSync(dir)) return null
  const reports = readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .map((name) => join(dir, name))
    .filter((path) => {
      try {
        return statSync(path).isFile() && statSync(path).size > 0
      } catch {
        return false
      }
    })
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  return reports[0] ?? null
}

export function recordWorktreeMerge(
  layout: Layout,
  taskID: string,
  directory: string,
  merged: { branch: string; worktreeCommit: string; mergeCommit: string },
): string {
  const dir = join(layout.state, "worktrees")
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${taskID}.json`)
  writeJsonAtomic(path, {
    schemaVersion: 1,
    at: isoNow(),
    taskID,
    worktree: requireDirectory(directory),
    kept: true,
    merged: true,
    worktreeOmo: existsSync(join(directory, ".tldr")),
    ...merged,
  })
  return path
}

export function snapshotWorktree(
  layout: Layout,
  taskID: string,
  directory: string,
  status: WorktreeStatus,
  suffix = ".dirty",
): string {
  const dir = join(layout.state, "worktrees")
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${taskID}${suffix}.json`)
  writeJsonAtomic(path, {
    schemaVersion: 1,
    at: isoNow(),
    taskID,
    worktree: requireDirectory(directory),
    kept: true,
    dirty: status.dirty,
    status: status.status,
    diff: status.diff,
    untracked: status.untracked,
  })
  return path
}

