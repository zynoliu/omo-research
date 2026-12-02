import { existsSync } from "node:fs"
import { join, relative } from "node:path"
import { Schema } from "effect"
import type { PluginConfig, TaskRecord } from "./types"
import { fail } from "./errors"
import type { Layout } from "./storage/layout"
import type { Logger } from "./log"
import type { HostContextLike } from "./host-types"
import { assertMainSession, getSession, isChildSession, metaOf, updateSessionMeta } from "./host"
import { appendLedger, assertDoneEvidence, findLedgerEntry, listLedger, replayLedger } from "./evidence"
import { noteEvidence, readBoulder } from "./execute"
import { mergeWorktree, readWorktreeFile, recordWorktreeMerge, removeWorktree, reviewReportFor, snapshotWorktree, worktreeStatus, writeReviewReport } from "./worktree"
import { appendGateRecord, assertGatesPass, gateStatus, replayLedgerCommand } from "./gates"
import { isoNow } from "./util/json"
import { resolvePlan } from "./plan"
import { appendQuickEvidence, assertQuickScope, readQuickRecord } from "./quick"
import { ensureProgress, updatePlanItem } from "./plan"
import { createPlanFromInterview } from "./interview"
import { recordCommand } from "./recorder"
import { browserSurface } from "./browser"
import { cancelTask, completeTask, failTask, resumeTask, sendTask, spawnTask, taskOutput, TaskStore } from "./task"
import { syncMemberByTask } from "./team/lifecycle"

export type ToolDeps = {
  ctx: HostContextLike
  layout: Layout
  config: PluginConfig
  store: TaskStore
  log: Logger
  bootEpoch: string
  sources: string[]
  files: { global?: string; project?: string }
  onWorktree?: (taskID: string, worktree: string, planID?: string) => void
}

export type ToolEditorLike = {
  add: (tool: Record<string, unknown>) => void
}

async function assertMain(deps: ToolDeps, context: { sessionID: string }): Promise<void> {
  await assertMainSession(deps.ctx, deps.log, context)
}

async function assertCommandRecorder(deps: ToolDeps, context: { sessionID: string }): Promise<void> {
  const session = await getSession(deps.ctx, context.sessionID)
  if (isChildSession(session) && !["executor", "general", "docs"].includes(session.agent ?? ""))
    fail("E_PERMISSION_DENIED", "command_record is limited to main/executor/docs")
}

async function assertGateOrMain(deps: ToolDeps, context: { sessionID: string }): Promise<void> {
  const session = await getSession(deps.ctx, context.sessionID)
  if (isChildSession(session) && session.agent !== "gate") {
    deps.log.debug("control.denied", { sessionID: context.sessionID, tool: "gate" })
    fail("E_PERMISSION_DENIED", "gate tools are main/gate only")
  }
}

function summary(record: TaskRecord) {
  return {
    taskID: record.id,
    childSessionID: record.childSessionID ?? null,
    status: record.status,
    agent: record.agent,
    category: record.category ?? null,
    spawnToken: record.spawnToken,
    result: record.result ?? null,
    error: record.error ?? null,
    evidenceID: record.evidenceID ?? null,
    worktree: record.worktree ?? null,
    writeScopeID: record.writeScopeID ?? null,
  }
}

const TaskInput = Schema.Struct({
  agent: Schema.optional(Schema.String),
  category: Schema.optional(Schema.String),
  description: Schema.String,
  prompt: Schema.String,
  model: Schema.optional(Schema.String),
  sessionID: Schema.optional(Schema.String),
  background: Schema.optional(Schema.Boolean),
  clientRequestID: Schema.optional(Schema.String),
  worktree: Schema.optional(Schema.Boolean),
})

const CommandEvidenceInput = Schema.Struct({
  argv: Schema.Array(Schema.String),
  cwd: Schema.optional(Schema.String),
  receiptID: Schema.optional(Schema.String),
  envHash: Schema.optional(Schema.String),
  exitCode: Schema.Number,
  output: Schema.optional(Schema.String),
  outputSha256: Schema.optional(Schema.String),
  startedAt: Schema.optional(Schema.String),
  durationMs: Schema.optional(Schema.Number),
})

const ArtifactSummaryInput = Schema.Struct({
  artifactID: Schema.String,
  summaryPath: Schema.String,
  sha256: Schema.optional(Schema.String),
  bytes: Schema.optional(Schema.Number),
})

export function registerTools(editor: ToolEditorLike, deps: ToolDeps): void {
  editor.add({
    name: "task",
    options: { codemode: false },
    description:
      "Spawn a background subagent through the public session adapter, or send a follow-up to an existing child. Returns a taskID immediately; the parent receives a background result when the child finishes.",
    input: TaskInput,
    output: Schema.Unknown,
    execute: async (input: typeof TaskInput.Type, context: any) => {
      // No assertMain here: spawnTask owns the depth rule, so a child session reaches
      // E_TASK_DEPTH instead of a generic permission error.
      const record = await spawnTask(deps, input, context)
      deps.log.debug("task.tool", { taskID: record.id, status: record.status, agent: record.agent, category: record.category })
      return { output: summary(record), content: JSON.stringify(summary(record)) }
    },
  })

  editor.add({
    name: "task_output",
    options: { codemode: false },
    description: "Read one task record, its persisted result summary and replay status. Does not return the full transcript.",
    input: Schema.Struct({ taskID: Schema.String }),
    output: Schema.Unknown,
    execute: async ({ taskID }: { taskID: string }, context: any) => {
      await assertMain(deps, context)
      const output = await taskOutput(deps, taskID)
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "task_send",
    options: { codemode: false },
    description: "Send a follow-up message to an existing child session.",
    input: Schema.Struct({ taskID: Schema.String, prompt: Schema.String }),
    output: Schema.Unknown,
    execute: async ({ taskID, prompt }: { taskID: string; prompt: string }, context: any) => {
      await assertMain(deps, context)
      const record = await sendTask(deps, taskID, prompt)
      return { output: summary(record), content: JSON.stringify(summary(record)) }
    },
  })

  editor.add({
    name: "task_cancel",
    options: { codemode: false },
    description: "Interrupt the child session of a task and mark the record cancelled.",
    input: Schema.Struct({ taskID: Schema.String }),
    output: Schema.Unknown,
    execute: async ({ taskID }: { taskID: string }, context: any) => {
      await assertMain(deps, context)
      const record = await cancelTask(deps, taskID)
      return { output: summary(record), content: JSON.stringify(summary(record)) }
    },
  })

  editor.add({
    name: "task_resume",
    options: { codemode: false },
    description: "Resume a waiting or failed task child session with an optional prompt.",
    input: Schema.Struct({ taskID: Schema.String, prompt: Schema.optional(Schema.String) }),
    output: Schema.Unknown,
    execute: async ({ taskID, prompt }: { taskID: string; prompt?: string }, context: any) => {
      await assertMain(deps, context)
      const record = await resumeTask(deps, taskID, prompt)
      return { output: summary(record), content: JSON.stringify(summary(record)) }
    },
  })

  editor.add({
    name: "task_complete",
    options: { codemode: false },
    description:
      "Main-only: mark a waiting task succeeded by binding it to a PASS ledger entry for the same task. The ledger evidence is re-validated before the terminal transition.",
    input: Schema.Struct({
      taskID: Schema.String,
      ledgerID: Schema.String,
      planID: Schema.optional(Schema.String),
      planItemID: Schema.optional(Schema.String),
    }),
    output: Schema.Unknown,
    execute: async (
      input: { taskID: string; ledgerID: string; planID?: string; planItemID?: string },
      context: any,
    ) => {
      await assertMain(deps, context)
      const record = await completeTask(deps, input)
      await syncMemberByTask({ ctx: deps.ctx, layout: deps.layout, config: deps.config, store: deps.store, log: deps.log, bootEpoch: deps.bootEpoch }, record.id).catch(() => undefined)
      return { output: summary(record), content: JSON.stringify(summary(record)) }
    },
  })

  editor.add({
    name: "task_fail",
    options: { codemode: false },
    description: "Main-only: mark a waiting task failed, preserving its captured result, error and attempt history.",
    input: Schema.Struct({
      taskID: Schema.String,
      code: Schema.optional(Schema.String),
      message: Schema.optional(Schema.String),
      retryable: Schema.optional(Schema.Boolean),
    }),
    output: Schema.Unknown,
    execute: async (
      input: { taskID: string; code?: string; message?: string; retryable?: boolean },
      context: any,
    ) => {
      await assertMain(deps, context)
      const record = await failTask(deps, input)
      await syncMemberByTask({ ctx: deps.ctx, layout: deps.layout, config: deps.config, store: deps.store, log: deps.log, bootEpoch: deps.bootEpoch }, record.id).catch(() => undefined)
      return { output: summary(record), content: JSON.stringify(summary(record)) }
    },
  })

  const browserTool = (name: string) => ({
    name,
    options: { codemode: false },
    description: "QA-only headless browser surface: navigate a local/data URL, read the rendered title/text, and optionally save a screenshot.",
    input: Schema.Struct({
      url: Schema.String,
      selector: Schema.optional(Schema.String),
      screenshot: Schema.optional(Schema.Boolean),
    }),
    output: Schema.Unknown,
    execute: async (
      input: { url: string; selector?: string; screenshot?: boolean },
      context: any,
    ) => {
      const session = await getSession(deps.ctx, context.sessionID)
      if (session.agent !== "qa")
        fail("E_PERMISSION_DENIED", "browser is limited to the qa reviewer role")
      const output = await browserSurface(deps.layout, input)
      deps.log.debug("browser.qa", {
        sessionID: context.sessionID,
        url: output.url,
        selector: input.selector,
        screenshotPath: output.screenshotPath,
      })
      return { output, content: JSON.stringify(output) }
    },
  })
  editor.add(browserTool("browser"))
  editor.add(browserTool("qa_browser"))

  editor.add({
    name: "command_record",
    options: { codemode: false },
    description:
      "Main/executor/docs: run a verification command with a whitelisted child environment, capture full output, and return envHash/outputSha256/receiptID for ledger evidence.",
    input: Schema.Struct({
      argv: Schema.Array(Schema.String),
      cwd: Schema.optional(Schema.String),
      taskID: Schema.optional(Schema.String),
      timeoutMs: Schema.optional(Schema.Number),
    }),
    output: Schema.Unknown,
    execute: async (
      input: { argv: string[]; cwd?: string; taskID?: string; timeoutMs?: number },
      context: any,
    ) => {
      await assertCommandRecorder(deps, context)
      const task = input.taskID ? deps.store.read(input.taskID) : undefined
      if (input.taskID && !task) fail("E_TASK_NOT_FOUND", input.taskID)
      const recorded = await recordCommand(
        { layout: deps.layout, config: deps.config, ...(task?.worktree ? { worktree: task.worktree } : {}) },
        input,
      )
      deps.log.debug("command.record", {
        receiptID: recorded.receiptID,
        envHash: recorded.envHash,
        exitCode: recorded.exitCode,
        timedOut: recorded.timedOut,
      })
      return { output: recorded, content: JSON.stringify(recorded) }
    },
  })

  editor.add({
    name: "worktree_read",
    options: { codemode: false },
    description: "Main-only: read a file inside a task's recorded worktree with a path-scope and symlink check.",
    input: Schema.Struct({ taskID: Schema.String, path: Schema.String }),
    output: Schema.Unknown,
    execute: async ({ taskID, path }: { taskID: string; path: string }, context: any) => {
      await assertMain(deps, context)
      const record = deps.store.read(taskID)
      if (!record) fail("E_TASK_NOT_FOUND", taskID)
      if (!record.worktree) fail("E_TASK_STATE", `task ${taskID} has no worktree`)
      const file = await readWorktreeFile(record.worktree, path)
      return { output: { taskID, worktree: record.worktree, ...file }, content: JSON.stringify(file) }
    },
  })

  editor.add({
    name: "worktree_status",
    options: { codemode: false },
    description: "Main-only: show git status, diff and untracked files for a task's worktree.",
    input: Schema.Struct({ taskID: Schema.String }),
    output: Schema.Unknown,
    execute: async ({ taskID }: { taskID: string }, context: any) => {
      await assertMain(deps, context)
      const record = deps.store.read(taskID)
      if (!record) fail("E_TASK_NOT_FOUND", taskID)
      if (!record.worktree) fail("E_TASK_STATE", `task ${taskID} has no worktree`)
      const status = await worktreeStatus(record.worktree)
      const diff = status.diff.length > 20_000 ? status.diff.slice(0, 20_000) : status.diff
      const output = {
        taskID,
        worktree: record.worktree,
        dirty: status.dirty,
        status: status.status,
        untracked: status.untracked,
        diff,
        diffTruncated: diff.length !== status.diff.length,
      }
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "worktree_merge",
    options: { codemode: false },
    description:
      "Main-only: commit and merge a succeeded task's worktree into the main project. Requires the task's bound PASS evidence; a conflict leaves the worktree in place.",
    input: Schema.Struct({ taskID: Schema.String }),
    output: Schema.Unknown,
    execute: async ({ taskID }: { taskID: string }, context: any) => {
      await assertMain(deps, context)
      const record = deps.store.read(taskID)
      if (!record) fail("E_TASK_NOT_FOUND", taskID)
      if (record.status !== "succeeded")
        fail("E_TASK_STATE", `worktree_merge requires succeeded; task ${taskID} is ${record.status}`)
      if (!record.evidenceID) fail("E_EVIDENCE_MISSING", `task ${taskID} has no bound evidence`)
      if (!record.worktree) fail("E_TASK_STATE", `task ${taskID} has no worktree`)
      const session = await getSession(deps.ctx, context.sessionID)
      const meta = metaOf(session)
      if (!meta.planID)
        fail("E_TASK_STATE", `worktree_merge requires a plan-bound task; ${taskID} is not bound to a plan`)
      const plan = resolvePlan(deps.layout, meta.planPath, meta.planID)
      const entry = findLedgerEntry(deps.layout, plan.meta.slug, record.evidenceID)
      if (!entry || entry.taskID !== taskID || entry.verdict !== "PASS" || !entry.planItemID)
        fail("E_EVIDENCE_MISSING", `task ${taskID} has no matching PASS ledger ${record.evidenceID} for its plan item`)
      const beforeMerge = await worktreeStatus(record.worktree)
      snapshotWorktree(deps.layout, taskID, record.worktree, beforeMerge, ".pre-merge")
      assertGatesPass(deps.layout, plan, entry.planItemID)
      const review = reviewReportFor(deps.layout, {
        taskID,
        planID: plan.meta.id,
        planItemID: entry.planItemID,
      })
      if (!review)
        fail("E_GATE_FAILED", `worktree_merge requires a reviewer PASS report bound to task ${taskID}, plan ${plan.meta.id}, item ${entry.planItemID}`)
      if (record.worktreeMergedAt) {
        const output = { taskID, worktree: record.worktree, alreadyMerged: true, mergeCommit: record.worktreeMergeCommit ?? null }
        return { output, content: JSON.stringify(output) }
      }
      const merged = await mergeWorktree(deps, record.worktree, `task ${taskID}: merge worktree`)
      await deps.store.patch(taskID, {
        worktreeMergedAt: isoNow(),
        worktreeBranch: merged.branch,
        worktreeCommit: merged.worktreeCommit,
        worktreeMergeCommit: merged.mergeCommit,
      })
      const receipt = recordWorktreeMerge(deps.layout, taskID, record.worktree, merged)
      const output = { taskID, worktree: record.worktree, ...merged, receipt }
      deps.log.debug("worktree.merge.tool", { taskID, ...merged, receipt })
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "worktree_cleanup",
    options: { codemode: false },
    description:
      "Main-only: remove a clean terminal task worktree with a receipt. A dirty worktree is never removed; its status, diff and untracked files are snapshotted for the user.",
    input: Schema.Struct({ taskID: Schema.String }),
    output: Schema.Unknown,
    execute: async ({ taskID }: { taskID: string }, context: any) => {
      await assertMain(deps, context)
      const record = deps.store.read(taskID)
      if (!record) fail("E_TASK_NOT_FOUND", taskID)
      if (!["succeeded", "failed", "cancelled", "lost"].includes(record.status))
        fail("E_TASK_STATE", `worktree_cleanup requires a terminal task; task ${taskID} is ${record.status}`)
      if (!record.worktree) fail("E_TASK_STATE", `task ${taskID} has no worktree`)
      const status = await worktreeStatus(record.worktree)
      const worktreeOmo = existsSync(join(record.worktree, ".omo"))
      if (record.status === "succeeded" && !record.worktreeMergedAt) {
        const snapshot = snapshotWorktree(deps.layout, taskID, record.worktree, status, ".not-merged")
        const output = { taskID, worktree: record.worktree, removed: false, dirty: status.dirty, reason: "not_merged", snapshot, worktreeOmo }
        deps.log.debug("worktree.cleanup.not_merged", { taskID, snapshot })
        return { output, content: JSON.stringify(output) }
      }
      if (status.dirty) {
        const snapshot = snapshotWorktree(deps.layout, taskID, record.worktree, status)
        const output = { taskID, worktree: record.worktree, removed: false, dirty: true, snapshot, status: status.status, untracked: status.untracked, worktreeOmo }
        deps.log.debug("worktree.cleanup.dirty", { taskID, snapshot })
        return { output, content: JSON.stringify(output) }
      }
      const removal = await removeWorktree(deps, record.worktree)
      if (!removal.removed) {
        const snapshot = snapshotWorktree(deps.layout, taskID, record.worktree, status)
        const output = { taskID, worktree: record.worktree, removed: false, dirty: false, snapshot, error: removal.error ?? "removal refused", worktreeOmo }
        return { output, content: JSON.stringify(output) }
      }
      await deps.store.patch(taskID, { worktreeRemovedAt: isoNow() })
      const output = { taskID, worktree: record.worktree, removed: true, alreadyMissing: removal.alreadyMissing ?? false, worktreeOmo }
      deps.log.debug("worktree.cleanup", { taskID, ...output })
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "review_report",
    options: { codemode: false },
    description: "Reviewer roles only: write a review/QA report artifact and bind it to a task/plan item for worktree merge.",
    input: Schema.Struct({
      kind: Schema.optional(Schema.String),
      subject: Schema.optional(Schema.String),
      content: Schema.String,
      taskID: Schema.optional(Schema.String),
      planID: Schema.optional(Schema.String),
      planItemID: Schema.optional(Schema.String),
      verdict: Schema.optional(Schema.Literals(["PASS", "FAIL"])),
    }),
    output: Schema.Unknown,
    execute: async (
      input: {
        kind?: string
        subject?: string
        content: string
        taskID?: string
        planID?: string
        planItemID?: string
        verdict?: "PASS" | "FAIL"
      },
      context: any,
    ) => {
      const session = await getSession(deps.ctx, context.sessionID)
      const agent = session.agent ?? "main"
      if (!["code-reviewer", "qa", "gate"].includes(agent))
        fail("E_PERMISSION_DENIED", `review_report is not available to ${agent}`)
      if (input.taskID && !deps.store.read(input.taskID)) fail("E_TASK_NOT_FOUND", input.taskID)
      const report = writeReviewReport(deps.layout, {
        ...input,
        agent,
        ...(input.taskID ? { taskID: input.taskID } : {}),
      })
      deps.log.debug("review.report", {
        sessionID: context.sessionID,
        agent,
        path: report.path,
        taskID: input.taskID,
        planID: input.planID,
        planItemID: input.planItemID,
      })
      return { output: { path: report.path, agent, kind: input.kind ?? "review" }, content: JSON.stringify({ path: report.path, agent }) }
    },
  })

  editor.add({
    name: "task_list",
    options: { codemode: false },
    description: "List task records, optionally filtered by status.",
    input: Schema.Struct({ status: Schema.optional(Schema.String) }),
    output: Schema.Unknown,
    execute: async ({ status }: { status?: string }, context: any) => {
      await assertMain(deps, context)
      const records = deps.store.list().filter((record) => status === undefined || record.status === status)
      const output = records.map(summary)
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "gate_record",
    options: { codemode: false },
    description:
      "Main-only: record one PASS/FAIL gate with real evidence. manual_qa needs a surface, steps and artifact or command log; adversarial_qa needs a reproduction; cleanup needs a cleanup receipt.",
    input: Schema.Struct({
      planID: Schema.optional(Schema.String),
      planItemID: Schema.String,
      gate: Schema.Literals(["plan_reread", "auto_verify", "manual_qa", "adversarial_qa", "cleanup"]),
      verdict: Schema.Literals(["PASS", "FAIL"]),
      summary: Schema.String,
      taskID: Schema.optional(Schema.String),
      surface: Schema.optional(Schema.String),
      steps: Schema.optional(Schema.Array(Schema.String)),
      artifacts: Schema.optional(Schema.Array(Schema.Struct({ artifactID: Schema.String, summaryPath: Schema.String }))),
      commands: Schema.optional(Schema.Array(CommandEvidenceInput)),
      reproduction: Schema.optional(
        Schema.Struct({
          expected: Schema.String,
          observed: Schema.String,
          argv: Schema.optional(Schema.Array(Schema.String)),
        }),
      ),
      cleanup: Schema.optional(
        Schema.Struct({
          processes: Schema.Array(Schema.String),
          ports: Schema.Array(Schema.Number),
          worktrees: Schema.Array(Schema.String),
          tempFiles: Schema.Array(Schema.String),
          dirtyWorktrees: Schema.optional(Schema.Array(Schema.String)),
          retained: Schema.optional(Schema.Boolean),
        }),
      ),
    }),
    output: Schema.Unknown,
    execute: async (input: any, context: any) => {
      await assertMain(deps, context)
      const session = await getSession(deps.ctx, context.sessionID)
      const meta = metaOf(session)
      const plan = resolvePlan(deps.layout, meta.planPath, input.planID ?? meta.planID)
      if (!plan.meta.items.some((item) => item.id === input.planItemID))
        fail("E_GATE_FAILED", `unknown plan item ${input.planItemID}`)
      const record = appendGateRecord(deps.layout, plan.meta.slug, { ...input, planID: plan.meta.id })
      deps.log.debug("gate.record", { gate: record.gate, verdict: record.verdict, recordID: record.id, itemID: record.planItemID })
      return { output: record, content: JSON.stringify(record) }
    },
  })

  editor.add({
    name: "gate_status",
    options: { codemode: false },
    description: "Main-only: evaluate gates 1-5 and replay status for one plan item.",
    input: Schema.Struct({ planID: Schema.optional(Schema.String), planItemID: Schema.String }),
    output: Schema.Unknown,
    execute: async (input: { planID?: string; planItemID: string }, context: any) => {
      await assertGateOrMain(deps, context)
      const session = await getSession(deps.ctx, context.sessionID)
      const meta = metaOf(session)
      const plan = resolvePlan(deps.layout, meta.planPath, input.planID ?? meta.planID)
      const report = gateStatus(deps.layout, plan, input.planItemID)
      return { output: report, content: JSON.stringify(report) }
    },
  })

  editor.add({
    name: "gate_replay",
    options: { codemode: false },
    description:
      "Main-only: replay one argv recorded in the ledger inside a clean worktree with network denied; the replay record is appended and a mismatch cannot preserve PASS.",
    input: Schema.Struct({ planID: Schema.optional(Schema.String), ledgerID: Schema.String, commandIndex: Schema.Number }),
    output: Schema.Unknown,
    execute: async (input: { planID?: string; ledgerID: string; commandIndex: number }, context: any) => {
      await assertGateOrMain(deps, context)
      const session = await getSession(deps.ctx, context.sessionID)
      const meta = metaOf(session)
      const plan = resolvePlan(deps.layout, meta.planPath, input.planID ?? meta.planID)
      const record = await replayLedgerCommand(
        { ...deps, verificationCommands: deps.config.limits.verificationCommands },
        { plan, ledgerID: input.ledgerID, commandIndex: input.commandIndex },
      )
      return { output: record, content: JSON.stringify(record) }
    },
  })

  editor.add({
    name: "plan_item_update",
    options: { codemode: false },
    description: "Update PlanProgress for one item without changing the plan intent file or planHash.",
    input: Schema.Struct({
      planID: Schema.optional(Schema.String),
      itemID: Schema.String,
      status: Schema.Literals(["pending", "in_progress", "blocked", "done", "failed"]),
      evidenceID: Schema.optional(Schema.String),
    }),
    output: Schema.Unknown,
    execute: async (
      input: { planID?: string; itemID: string; status: "pending" | "in_progress" | "blocked" | "done" | "failed"; evidenceID?: string },
      context: any,
    ) => {
      await assertMain(deps, context)
      const session = await getSession(deps.ctx, context.sessionID)
      const meta = metaOf(session)
      const plan = resolvePlan(deps.layout, meta.planPath, input.planID ?? meta.planID)
      if (input.status === "done") {
        const evidence = assertDoneEvidence(deps.layout, plan.meta, input.itemID, input.evidenceID)
        const task = evidence.taskID ? deps.store.read(evidence.taskID) : undefined
        if (!task)
          fail("E_TASK_STATE", `item ${input.itemID} requires a task record; ledger ${evidence.id} has no taskID`)
        if (task.status !== "succeeded")
          fail("E_TASK_STATE", `item ${input.itemID} requires a succeeded task; ${task.id} is ${task.status}`)
        if (task.evidenceID !== evidence.id)
          fail("E_EVIDENCE_MISSING", `task ${task.id} is bound to evidence ${task.evidenceID ?? "(none)"}, not ${evidence.id}`)
        const gates = assertGatesPass(deps.layout, plan, input.itemID)
        deps.log.debug("plan.gates", { planID: plan.meta.id, itemID: input.itemID, overall: gates.overall, taskID: task.id })
      }
      const progress = updatePlanItem(deps.layout, plan, input.itemID, input.status, input.evidenceID)
      const after = resolvePlan(deps.layout, meta.planPath, input.planID ?? meta.planID)
      if (after.hash !== plan.hash) fail("E_PLAN_HASH_MISMATCH", "plan intent changed while updating progress")
      deps.log.debug("plan.item_update", { planID: plan.meta.id, itemID: input.itemID, status: input.status, evidenceID: input.evidenceID })
      return { output: progress, content: JSON.stringify(progress) }
    },
  })

  editor.add({
    name: "ledger_append",
    options: { codemode: false },
    description: "Append one attempt to the evidence ledger. PASS requires a non-empty artifact summary and a replayable command; failed attempts are never overwritten.",
    input: Schema.Struct({
      planID: Schema.optional(Schema.String),
      planItemID: Schema.optional(Schema.String),
      verdict: Schema.Literals(["PASS", "FAIL", "BLOCKED"]),
      summary: Schema.String,
      taskID: Schema.optional(Schema.String),
      changedFiles: Schema.optional(Schema.Array(Schema.String)),
      commands: Schema.optional(Schema.Array(CommandEvidenceInput)),
      artifacts: Schema.optional(Schema.Array(Schema.String)),
      artifactSummaries: Schema.optional(Schema.Array(ArtifactSummaryInput)),
      risks: Schema.optional(Schema.Array(Schema.String)),
    }),
    output: Schema.Unknown,
    execute: async (input: any, context: any) => {
      await assertMain(deps, context)
      const session = await getSession(deps.ctx, context.sessionID)
      const meta = metaOf(session)
      if (meta.mode === "quick") {
        const quick = assertQuickScope(meta.quickID ? readQuickRecord(deps.layout, meta.quickID) : undefined)
        const entry = appendLedger(
          deps.layout,
          `quick-${quick.id}`,
          {
            ...input,
            planID: undefined,
            planItemID: "quick",
          },
          deps.config.limits.verificationCommands,
        )
        appendQuickEvidence(deps.layout, quick.id, entry.id)
        deps.log.debug("ledger.append.quick", { ledgerID: entry.id, quickID: quick.id, verdict: entry.verdict })
        return { output: entry, content: JSON.stringify({ ledgerID: entry.id, attempt: entry.attempt, verdict: entry.verdict }) }
      }
      const plan = resolvePlan(deps.layout, meta.planPath, input.planID ?? meta.planID)
      const entry = appendLedger(
        deps.layout,
        plan.meta.slug,
        {
          ...input,
          planID: plan.meta.id,
          planItemID: input.planItemID,
        },
        deps.config.limits.verificationCommands,
      )
      noteEvidence(deps.layout, plan.meta.id, entry.evidence)
      deps.log.debug("ledger.append", { ledgerID: entry.id, planID: plan.meta.id, itemID: input.planItemID, verdict: entry.verdict, attempt: entry.attempt })
      return { output: entry, content: JSON.stringify({ ledgerID: entry.id, attempt: entry.attempt, verdict: entry.verdict }) }
    },
  })

  editor.add({
    name: "plan_interview",
    options: { codemode: false },
    description:
      "Main-only, plan mode: turn the seven interview answers into a draft plan under .omo/plans with a stable planHash. It does not approve or execute the plan.",
    input: Schema.Struct({
      answers: Schema.Struct({
        goal: Schema.String,
        nonGoals: Schema.optional(Schema.String),
        constraints: Schema.optional(Schema.String),
        currentState: Schema.optional(Schema.String),
        approach: Schema.String,
        acceptance: Schema.String,
        risks: Schema.optional(Schema.String),
      }),
      title: Schema.optional(Schema.String),
      slug: Schema.optional(Schema.String),
    }),
    output: Schema.Unknown,
    execute: async (
      input: {
        answers: {
          goal: string
          nonGoals?: string
          constraints?: string
          currentState?: string
          approach: string
          acceptance: string
          risks?: string
        }
        title?: string
        slug?: string
      },
      context: any,
    ) => {
      await assertMain(deps, context)
      const session = await getSession(deps.ctx, context.sessionID)
      const meta = metaOf(session)
      if (meta.mode !== "plan") fail("E_PLAN_NOT_APPROVED", "plan_interview requires plan mode; run /plan first")
      const result = createPlanFromInterview(deps.layout, context.sessionID, input.answers, {
        ...(input.title ? { title: input.title } : {}),
        ...(input.slug ? { slug: input.slug } : {}),
      })
      const planPath = relative(deps.layout.project, result.path)
      await updateSessionMeta(deps.ctx, context.sessionID, {
        planID: result.meta.id,
        planPath,
        planHash: result.hash,
      })
      const output = { planID: result.meta.id, planPath, planHash: result.hash, itemID: result.meta.items[0]!.id }
      deps.log.debug("plan.interview", { sessionID: context.sessionID, ...output })
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "plan_status",
    options: { codemode: false },
    description: "Read the plan, progress, boulder and ledger status.",
    input: Schema.Struct({ planID: Schema.optional(Schema.String) }),
    output: Schema.Unknown,
    execute: async ({ planID }: { planID?: string }, context: any) => {
      await assertMain(deps, context)
      const session = await getSession(deps.ctx, context.sessionID)
      const meta = metaOf(session)
      const plan = resolvePlan(deps.layout, meta.planPath, planID ?? meta.planID)
      const progress = ensureProgress(deps.layout, plan)
      const boulder = readBoulder(deps.layout, plan.meta.id) ?? null
      const ledger = listLedger(deps.layout, plan.meta.slug)
      const replay = replayLedger(deps.layout, plan.meta.slug)
      const output = { plan: plan.meta, planHash: plan.hash, progress, boulder, ledgerCount: ledger.length, noFalseSuccess: replay }
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "omo_status",
    options: { codemode: false },
    description: "Plugin diagnostics: config sources, layout, boot epoch, mode and task counts.",
    input: Schema.Struct({}),
    output: Schema.Unknown,
    execute: async (_input: unknown, context: any) => {
      const session = await getSession(deps.ctx, context.sessionID)
      const meta = metaOf(session)
      const tasks = deps.store.list()
      const output = {
        plugin: "omo-v2",
        bootEpoch: deps.bootEpoch,
        project: deps.layout.project,
        layout: deps.layout,
        sources: deps.sources,
        files: deps.files,
        mode: meta.mode ?? "main",
        planID: meta.planID ?? null,
        verificationCommands: deps.config.limits.verificationCommands,
        agents: Object.keys(deps.config.agents),
        categories: Object.keys(deps.config.categories),
        tasks: tasks.reduce<Record<string, number>>((counts, task) => {
          counts[task.status] = (counts[task.status] ?? 0) + 1
          return counts
        }, {}),
      }
      return { output, content: JSON.stringify(output) }
    },
  })
}
