import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createLayout } from "../../src/storage/layout"
import { defaultConfig } from "../../src/config/defaults"
import { createLogger } from "../../src/log"
import { TaskStore, spawnTask } from "../../src/task"
import { appendLedger, replayLedger } from "../../src/evidence"
import { receiptCommand } from "./command-fixture"
import { childPermissions } from "../../src/permissions"
import {
  createWorktree,
  latestReviewReport,
  reviewReportFor,
  writeReviewReport,
  mergeWorktree,
  readWorktreeFile,
  removeWorktree,
  snapshotWorktree,
  worktreeStatus,
} from "../../src/worktree"
import type { HostContextLike } from "../../src/host-types"

const IDENTITY = {
  GIT_AUTHOR_NAME: "omo test",
  GIT_AUTHOR_EMAIL: "omo-test@example.invalid",
  GIT_COMMITTER_NAME: "omo test",
  GIT_COMMITTER_EMAIL: "omo-test@example.invalid",
}

async function git(cwd: string, args: string[], allowFailure = false) {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: { ...(process.env as Record<string, string>), ...IDENTITY },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (code !== 0 && !allowFailure) throw new Error(`git ${args.join(" ")}: ${stderr}`)
  return { code, stdout, stderr }
}

async function repo() {
  const root = mkdtempSync(join(tmpdir(), "omo-worktree-test-"))
  const project = join(root, "project")
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, "tracked.txt"), "base\n")
  await git(project, ["init", "-b", "main"])
  await git(project, ["add", "-A"])
  await git(project, ["commit", "-m", "base"])
  return { root, project }
}

function fakeHost(project: string) {
  const created: string[] = []
  const calls: Array<{ op: string; sessionID?: string; directory?: string; text?: string }> = []
  const ctx = {
    location: { directory: project, project: { id: "proj_test", directory: project, canonical: project } },
    options: {},
    session: {
      create: async (input: { parentID?: string }) => {
        calls.push({ op: "create", sessionID: input.parentID })
        return { id: "ses_child", parentID: input.parentID, location: { directory: project } }
      },
      prompt: async (input: { sessionID: string; text: string }) => {
        calls.push({ op: "prompt", sessionID: input.sessionID, text: input.text })
      },
      move: async (input: { sessionID: string; directory: string }) => {
        calls.push({ op: "move", sessionID: input.sessionID, directory: input.directory })
        return undefined
      },
      interrupt: async () => undefined,
      synthetic: async () => undefined,
      update: async () => undefined,
      get: async ({ sessionID }: { sessionID: string }) => ({
        id: sessionID,
        parentID: sessionID === "ses_main" ? null : "ses_main",
        metadata: { tldr: { mode: sessionID === "ses_main" ? "execute" : "subagent" } },
      }),
      context: async () => [],
      list: async () => [],
    },
    permission: { assert: async () => undefined },
    worktree: {
      create: async (input: { name?: string }) => {
        const directory = join(join(project, ".."), input.name ?? "wt")
        await git(project, ["worktree", "add", "-b", input.name ?? "wt", directory, "main"])
        created.push(directory)
        return { directory }
      },
      remove: async (input: { directory: string; force: boolean }) => {
        await git(project, ["worktree", "remove", ...(input.force ? ["--force"] : []), input.directory])
      },
      list: async () => [
        { directory: project, type: "root" as const },
        ...created.map((directory) => ({ directory, type: "worktree" as const })),
      ],
    },
    event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
  }
  return { ctx: ctx as unknown as HostContextLike, calls, created }
}

function deps(project: string) {
  const config = defaultConfig(project)
  config.limits.verificationCommands = [{ argv: ["cat", "tracked.txt"] }]
  const layout = createLayout(project, config)
  const log = createLogger()
  return { ctx: fakeHost(project).ctx, layout, config, store: new TaskStore(layout, log), log }
}

describe("worktree core", () => {
  test("creates, reads and reports a worktree; path escape is refused", async () => {
    const { project } = await repo()
    const state = deps(project)
    const directory = await createWorktree(state, "wt-one")
    expect(existsSync(directory)).toBe(true)
    const status = await worktreeStatus(directory)
    expect(status.dirty).toBe(false)
    writeFileSync(join(directory, "new.txt"), "new\n")
    const dirty = await worktreeStatus(directory)
    expect(dirty.dirty).toBe(true)
    expect(dirty.untracked).toContain("new.txt")
    const file = await readWorktreeFile(directory, "tracked.txt")
    expect(file.content).toBe("base\n")
    await expect(readWorktreeFile(directory, "../project/tracked.txt")).rejects.toThrow("E_PERMISSION_DENIED")
  })

  test("merge commits the worktree and lands the change in the main project", async () => {
    const { project } = await repo()
    const state = deps(project)
    const directory = await createWorktree(state, "wt-merge")
    writeFileSync(join(directory, "merged.txt"), "merged\n")
    const merged = await mergeWorktree(state, directory, "test merge")
    expect(existsSync(join(project, "merged.txt"))).toBe(true)
    expect(merged.branch).toBe("wt-merge")
    expect(merged.mergeCommit).toHaveLength(40)
    expect(readFileSync(join(project, "merged.txt"), "utf8")).toBe("merged\n")
  })

  test("a detached worktree is given a branch before merge", async () => {
    const { project } = await repo()
    const state = deps(project)
    const directory = join(project, "..", "wt-detached")
    await git(project, ["worktree", "add", "--detach", directory, "main"])
    writeFileSync(join(directory, "detached.txt"), "detached\n")
    const merged = await mergeWorktree(state, directory, "detached merge")
    expect(merged.branch.startsWith("omo-")).toBe(true)
    expect(existsSync(join(project, "detached.txt"))).toBe(true)
  })

  test("a dirty worktree is retained with a snapshot; a clean worktree is removed", async () => {
    const { project } = await repo()
    const state = deps(project)
    const dirty = await createWorktree(state, "wt-dirty")
    writeFileSync(join(dirty, "dirty.txt"), "dirty\n")
    const status = await worktreeStatus(dirty)
    const removal = await removeWorktree(state, dirty)
    expect(removal.removed).toBe(false)
    expect(existsSync(dirty)).toBe(true)
    const snapshot = snapshotWorktree(state.layout, "task_dirty", dirty, status)
    const record = JSON.parse(readFileSync(snapshot, "utf8"))
    expect(record.dirty).toBe(true)
    expect(record.untracked).toContain("dirty.txt")

    const clean = await createWorktree(state, "wt-clean")
    const cleanRemoval = await removeWorktree(state, clean)
    expect(cleanRemoval.removed).toBe(true)
    expect(existsSync(clean)).toBe(false)
  })

  test("the merge review gate ignores missing and empty reports", async () => {
    const project = mkdtempSync(join(tmpdir(), "omo-review-gate-"))
    const config = defaultConfig(project)
    const layout = createLayout(project, config)
    expect(latestReviewReport(layout)).toBeNull()
    mkdirSync(join(layout.artifacts, "reviews"), { recursive: true })
    writeFileSync(join(layout.artifacts, "reviews", "empty.md"), "")
    expect(latestReviewReport(layout)).toBeNull()
    writeFileSync(join(layout.artifacts, "reviews", "review.md"), "# review\nPASS\n")
    expect(latestReviewReport(layout)).toBe(join(layout.artifacts, "reviews", "review.md"))
  })

  test("a merge review report is bound to its reviewer, task, plan and item", async () => {
    const project = mkdtempSync(join(tmpdir(), "omo-review-binding-"))
    const config = defaultConfig(project)
    const layout = createLayout(project, config)
    const report = writeReviewReport(layout, {
      agent: "code-reviewer",
      kind: "code",
      subject: "worktree task",
      content: "PASS\nchecked the diff",
      taskID: "task_review",
      planID: "plan_review",
      planItemID: "item_1",
    })
    expect(reviewReportFor(layout, { taskID: "task_review", planID: "plan_review", planItemID: "item_1" })).toBe(report.path)
    expect(reviewReportFor(layout, { taskID: "task_other", planID: "plan_review", planItemID: "item_1" })).toBeNull()
    expect(reviewReportFor(layout, { taskID: "task_review", planID: "plan_other", planItemID: "item_1" })).toBeNull()
    expect(reviewReportFor(layout, { taskID: "task_review", planID: "plan_review", planItemID: "item_2" })).toBeNull()
    writeReviewReport(layout, {
      agent: "qa",
      content: "FAIL\nnot verified",
      verdict: "FAIL",
      taskID: "task_review",
      planID: "plan_review",
      planItemID: "item_1",
    })
    expect(reviewReportFor(layout, { taskID: "task_review", planID: "plan_review", planItemID: "item_1" })).toBe(report.path)
    writeFileSync(report.path, "tampered\n")
    expect(reviewReportFor(layout, { taskID: "task_review", planID: "plan_review", planItemID: "item_1" })).toBeNull()
  })

  test("child permissions carry absolute main-control denies", async () => {
    const { project } = await repo()
    const state = deps(project)
    const rules = childPermissions([], state.layout, "execute")
    expect(rules.some((rule) => rule.action === "edit" && rule.resource === `${state.layout.tasks}/*` && rule.effect === "deny")).toBe(true)
  })
})

describe("spawn worktree", () => {
  test("spawn records the worktree, moves the child before the prompt, and updates the boulder callback", async () => {
    const { project } = await repo()
    const state = deps(project)
    const seen: Array<{ taskID: string; worktree: string; planID?: string }> = []
    const { ctx, calls } = fakeHost(project)
    const record = await spawnTask(
      { ...state, ctx, onWorktree: (taskID, worktree, planID) => seen.push({ taskID, worktree, planID }) },
      { agent: "executor", description: "worktree task", prompt: "do it", worktree: true },
      { sessionID: "ses_main" },
    )
    expect(record.worktree).toBeTruthy()
    expect(existsSync(record.worktree as string)).toBe(true)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ taskID: record.id, worktree: record.worktree })
    const move = calls.findIndex((call) => call.op === "move")
    const prompt = calls.findIndex((call) => call.op === "prompt")
    expect(move).toBeGreaterThanOrEqual(0)
    expect(prompt).toBeGreaterThan(move)
    expect(calls[move].directory).toBe(record.worktree)
    expect(state.store.read(record.id)?.status).toBe("running")
  })

  test("two worktree tasks writing one file do not contaminate each other", async () => {
    const { project } = await repo()
    const state = deps(project)
    const { ctx } = fakeHost(project)
    const first = await spawnTask(
      { ...state, ctx },
      { agent: "executor", description: "first", prompt: "first", worktree: true },
      { sessionID: "ses_main" },
    )
    const second = await spawnTask(
      { ...state, ctx },
      { agent: "executor", description: "second", prompt: "second", worktree: true },
      { sessionID: "ses_main" },
    )
    expect(first.worktree).not.toBe(second.worktree)
    writeFileSync(join(first.worktree as string, "same.txt"), "FIRST\n")
    writeFileSync(join(second.worktree as string, "same.txt"), "SECOND\n")
    expect(readFileSync(join(first.worktree as string, "same.txt"), "utf8")).toBe("FIRST\n")
    expect(readFileSync(join(second.worktree as string, "same.txt"), "utf8")).toBe("SECOND\n")
    expect(existsSync(join(project, "same.txt"))).toBe(false)
  })

  test("ledger evidence accepts a file and cwd inside the task worktree", async () => {
    const { project } = await repo()
    const state = deps(project)
    const { ctx } = fakeHost(project)
    const record = await spawnTask(
      { ...state, ctx },
      { agent: "executor", description: "worktree evidence", prompt: "do it", worktree: true },
      { sessionID: "ses_main" },
    )
    await state.store.transition(record.id, "running", "waiting", {
      result: { summary: "done", artifactIDs: [], capturedAt: new Date().toISOString(), truncated: false },
    })
    writeFileSync(join(record.worktree as string, "wt-proof.txt"), "WORKTREE\n")
    const entry = appendLedger(state.layout, "w3", {
      taskID: record.id,
      verdict: "PASS",
      summary: "worktree evidence",
      artifactSummaries: [{ artifactID: "wt-proof.txt", summaryPath: "wt-proof.txt" }],
      commands: [receiptCommand(state.layout, ["cat", "wt-proof.txt"], { cwd: record.worktree as string })],
    })
    expect(entry.evidence.artifactSummaries[0].summaryPath).toBe(join(record.worktree as string, "wt-proof.txt"))
    expect(entry.evidence.commands[0].cwd).toBe(record.worktree as string)
    expect(replayLedger(state.layout, "w3")).toMatchObject({ ok: true, findings: [] })
  })

  test("worktree evidence stays replayable after merge and cleanup", async () => {
    const { project } = await repo()
    const state = deps(project)
    const record = await spawnTask(
      state,
      { agent: "executor", description: "worktree replay", prompt: "do it", worktree: true },
      { sessionID: "ses_main" },
    )
    writeFileSync(join(record.worktree as string, "wt-proof.txt"), "WORKTREE\n")
    appendLedger(state.layout, "w3", {
      taskID: record.id,
      verdict: "PASS",
      summary: "worktree evidence",
      artifactSummaries: [{ artifactID: "wt-proof.txt", summaryPath: "wt-proof.txt" }],
      commands: [receiptCommand(state.layout, ["cat", "wt-proof.txt"], { cwd: record.worktree as string })],
    })
    const merged = await mergeWorktree(state, record.worktree as string, "merge before cleanup")
    await state.store.patch(record.id, { worktreeMergedAt: new Date().toISOString(), worktreeMergeCommit: merged.mergeCommit })
    const removal = await removeWorktree(state, record.worktree as string)
    expect(removal.removed).toBe(true)
    expect(existsSync(join(project, "wt-proof.txt"))).toBe(true)
    expect(replayLedger(state.layout, "w3")).toMatchObject({ ok: true, findings: [] })
  })
})
