import { isAbsolute, relative, resolve } from "node:path"
import type { ApprovalRecord, OmoSessionMeta, PluginConfig } from "./types"
import { fail } from "./errors"
import { isoNow, randomId } from "./util/json"
import type { Layout } from "./storage/layout"
import type { Logger } from "./log"
import type { HostContextLike } from "./host-types"
import { getSession, metaOf } from "./host"
import { setMode } from "./modes"
import {
  assertExecuteApproved,
  ensureProgress,
  newestPlan,
  nextPlanItem,
  readApproval,
  resolvePlan,
  selectPlanForExecute,
  writeApproval,
  writeProgress,
  type LoadedPlan,
} from "./plan"
import { continuationText } from "./prompt"
import { acquireBoulder, pauseBoulder, readBoulder } from "./execute"
import { createQuickRecord } from "./quick"
import { realOrResolved, within } from "./util/paths"
import { isControlPath } from "./permissions"
import { TaskStore, spawnTask } from "./task"

export type CommandDeps = {
  ctx: HostContextLike
  layout: Layout
  config: PluginConfig
  store: TaskStore
  log: Logger
  bootEpoch: string
}

export type CommandInvocation = {
  sessionID: string
  prompt: { text: string }
  delivery: "steer" | "queue"
}

function argsOf(input: CommandInvocation): string {
  return (input.prompt?.text ?? "").trim()
}

async function notify(deps: CommandDeps, sessionID: string, text: string): Promise<void> {
  await deps.ctx.session.synthetic({ sessionID, text })
}

function activePlan(deps: CommandDeps, meta: OmoSessionMeta): LoadedPlan {
  return resolvePlan(deps.layout, meta.planPath, meta.planID)
}

async function planPathFor(layout: Layout, plan: LoadedPlan): Promise<string> {
  return relative(layout.project, plan.path)
}

export function registerCommands(editor: { add: (definition: unknown) => void }, deps: CommandDeps): void {
  const add = (name: string, description: string, execute: (input: CommandInvocation) => Promise<void>) =>
    editor.add({ name, description: `(tldr) ${description}`, execute })

  add("plan", "Enter plan mode; explore, clarify if needed, and write one plan file.", async (input) => {
    const session = await getSession(deps.ctx, input.sessionID)
    const meta = metaOf(session)
    const request = argsOf(input)
    const plan = !request && (meta.planPath || meta.planID) ? activePlan(deps, meta) : undefined
    const omo = await setMode(
      deps.ctx,
      deps.layout,
      input.sessionID,
      "plan",
      {
        planID: plan ? plan.meta.id : undefined,
        planPath: plan ? await planPathFor(deps.layout, plan) : undefined,
        planHash: undefined,
        approvedPlanHash: undefined,
        planStartedAt: request ? Date.now() - 5 : undefined,
      },
      deps.log,
    )
    await deps.ctx.session.prompt({
      sessionID: input.sessionID,
      text: request
        ? `Plan request: ${request}`
        : `Plan mode enabled${plan ? ` (active plan: ${plan.meta.id})` : ""}. Ask the user (in their language) what they want to plan.`,
      delivery: "steer",
    })
    deps.log.debug("command.plan", { sessionID: input.sessionID, omo, request })
  })

  add("approve", "Optional: pre-approve the current plan (/execute approves automatically).", async (input) => {
    const session = await getSession(deps.ctx, input.sessionID)
    const meta = metaOf(session)
    const plan = meta.planPath || meta.planID ? activePlan(deps, meta) : requireNewestPlan(deps.layout)
    const existing = readApproval(deps.layout, plan.meta.id)
    const alreadyApproved = existing?.planHash === plan.hash
    if (!alreadyApproved) {
      const record: ApprovalRecord = {
        schemaVersion: 1,
        planID: plan.meta.id,
        planHash: plan.hash,
        approvedBy: "user",
        approvedAt: isoNow(),
        sessionID: input.sessionID,
        commandID: randomId("approve"),
      }
      writeApproval(deps.layout, record)
    }
    const progress = ensureProgress(deps.layout, plan, "approved")
    progress.planHash = plan.hash
    progress.status = "approved"
    writeProgress(deps.layout, progress)
    const planPath = await planPathFor(deps.layout, plan)
    await setMode(
      deps.ctx,
      deps.layout,
      input.sessionID,
      "plan",
      { planID: plan.meta.id, planPath, planHash: plan.hash, approvedPlanHash: plan.hash },
      deps.log,
    )
    await notify(
      deps,
      input.sessionID,
      `${alreadyApproved ? "already approved" : "approved"} ${plan.meta.id} at ${plan.hash.slice(0, 16)} (${planPath})`,
    )
    deps.log.debug("command.approve", {
      sessionID: input.sessionID,
      planID: plan.meta.id,
      planPath,
      planHash: plan.hash,
      alreadyApproved,
    })
  })

  add("execute", "Approve and execute the active plan (supports <slug|id|path> and --worktree).", async (input) => {
    const session = await getSession(deps.ctx, input.sessionID)
    const meta = metaOf(session)
    const tokens = argsOf(input)
      .split(/\s+/)
      .filter(Boolean)
    const worktreeMode = tokens.includes("--worktree")
    const arg = tokens.filter((token) => token !== "--worktree").join(" ").trim() || undefined
    const plan = selectPlanForExecute(deps.layout, {
      arg,
      sessionPlanPath: meta.planPath,
      sessionPlanID: meta.planID,
      planStartedAt: meta.planStartedAt,
    })
    const existing = readApproval(deps.layout, plan.meta.id)
    const approval: ApprovalRecord =
      existing?.planHash === plan.hash
        ? existing
        : {
            schemaVersion: 1,
            planID: plan.meta.id,
            planHash: plan.hash,
            approvedBy: "user",
            approvedAt: isoNow(),
            sessionID: input.sessionID,
            commandID: randomId("execute"),
          }
    if (existing?.planHash !== plan.hash) {
      writeApproval(deps.layout, approval)
    }
    assertExecuteApproved(deps.layout, plan)
    const progress = ensureProgress(deps.layout, plan, "executing")
    progress.planHash = plan.hash
    progress.status = "executing"
    writeProgress(deps.layout, progress)
    const boulder = acquireBoulder(deps.layout, plan, input.sessionID, deps.bootEpoch, progress, { worktreeMode })
    await setMode(
      deps.ctx,
      deps.layout,
      input.sessionID,
      "execute",
      {
        planID: plan.meta.id,
        planPath: await planPathFor(deps.layout, plan),
        planHash: plan.hash,
        approvedPlanHash: plan.hash,
      },
      deps.log,
    )
    const first = nextPlanItem(plan, progress)
    if (first) {
      await notify(deps, input.sessionID, continuationText(plan.meta, first.id, 0, { forceWorktree: worktreeMode }))
      await deps.ctx.session.prompt({
        sessionID: input.sessionID,
        text: `Execute plan ${plan.meta.slug} (start at ${first.id}: ${first.title}${worktreeMode ? ", --worktree" : ""}).`,
        delivery: "steer",
      })
    } else {
      await notify(
        deps,
        input.sessionID,
        `execute mode for ${plan.meta.id}; boulder ${boulder.status}; all plan items already finished`,
      )
    }
    deps.log.debug("command.execute", { sessionID: input.sessionID, planID: plan.meta.id, planHash: plan.hash, boulder })
  })

  add("cancel", "Leave the current mode; pause the boulder and release its lease.", async (input) => {
    const session = await getSession(deps.ctx, input.sessionID)
    const meta = metaOf(session)
    const previousMode = meta.mode ?? "root"
    if (meta.planID && (meta.mode === "execute" || meta.mode === "plan")) {
      pauseBoulder(deps.layout, meta.planID, input.sessionID, "cancel")
    }
    await setMode(
      deps.ctx,
      deps.layout,
      input.sessionID, "root",
      {
        planID: undefined,
        planPath: undefined,
        planHash: undefined,
        approvedPlanHash: undefined,
        planStartedAt: undefined,
        quickID: undefined,
        quickFiles: undefined,
      },
      deps.log,
    )
    await notify(
      deps,
      input.sessionID,
      `User ran /cancel to exit ${previousMode} mode and returned to root mode. STOP immediately: do NOT implement, edit files, or continue any prior plan, execution, or quick task. Briefly acknowledge the cancellation and wait for the user's next instruction.`,
    )
    deps.log.debug("command.cancel", { sessionID: input.sessionID, previousMode })
  })

  add("quick", "Enter quick mode for one small, reversible request and record a QuickRecord.", async (input) => {
    const parsed = parseQuick(argsOf(input))
    const files = parsed.files.map((file) => {
      const target = realOrResolved(deps.layout.project, file)
      if (!within(deps.layout.project, target))
        fail("E_CONFIG_INVALID", `/quick file escapes project: ${file}`)
      const raw = isAbsolute(file) ? file : resolve(deps.layout.project, file)
      const rawRel = relative(deps.layout.project, raw)
      if (!rawRel || rawRel.startsWith("..")) fail("E_CONFIG_INVALID", `/quick file escapes project: ${file}`)
      if (isControlPath(deps.layout, target))
        fail("E_CONFIG_INVALID", `/quick cannot declare a control-plane file: ${file}`)
      if (target === deps.layout.plans || target.startsWith(deps.layout.plans + "/"))
        fail("E_CONFIG_INVALID", `/quick cannot declare a plan file: ${file}`)
      // The declaration rejects canonical control targets. The write hook keeps the
      // same canonical check as the second layer for a path that changes after declaration.
      return rawRel
    })
    const record = createQuickRecord(
      deps.layout,
      input.sessionID,
      parsed.request,
      deps.config.limits.verificationCommands,
      files,
    )
    await setMode(
      deps.ctx,
      deps.layout,
      input.sessionID,
      "quick",
      { quickID: record.id, quickFiles: files },
      deps.log,
    )
    await notify(deps, input.sessionID, `quick ${record.id}: ${parsed.request} (files: ${files.join(", ")})`)
    deps.log.debug("command.quick", { sessionID: input.sessionID, quickID: record.id, request: parsed.request, files })
  })

  add("review", "Enter read-only review mode and start a code-reviewer task.", async (input) => {
    await setMode(deps.ctx, deps.layout, input.sessionID, "review", {}, deps.log)
    const request = input.prompt?.text?.trim()
    const task = await spawnTask(
      deps,
      {
        agent: "code-reviewer",
        description: request ? `Review: ${request.slice(0, 80)}` : "Review current workspace",
        prompt: [
          "Review the current workspace changes. Run read-only git status/diff and read the relevant files.",
          "Focus on correctness, scope, tests and slop; cite file:line.",
          request ? `User request: ${request}` : "",
          "Do not modify product files. Call review_report with your findings before replying.",
        ]
          .filter(Boolean)
          .join("\n"),
      },
      { sessionID: input.sessionID },
    )
    await notify(
      deps,
      input.sessionID,
      `review mode; task ${task.id} started; report artifact will be written under .tldr/artifacts/reviews`,
    )
    deps.log.debug("command.review", { sessionID: input.sessionID, taskID: task.id })
  })

  add("tasks", "List task records and orphan markers.", async (input) => {
    const records = deps.store.list()
    const lines = records.length
      ? records.map((record) => `${record.id} ${record.status} ${record.agent}${record.category ? `/${record.category}` : ""} ${record.description}`)
      : ["no tasks"]
    await notify(deps, input.sessionID, lines.join("\n"))
    deps.log.debug("command.tasks", { sessionID: input.sessionID, count: records.length })
  })

  add("task", "Show one task record, its result summary and replay status.", async (input) => {
    const taskID = argsOf(input)
    if (!taskID) fail("E_TASK_NOT_FOUND", "/task requires a taskID")
    const record = deps.store.read(taskID)
    if (!record) fail("E_TASK_NOT_FOUND", taskID)
    const replay = deps.store.replay(taskID)
    await notify(
      deps,
      input.sessionID,
      [
        `${record.id} ${record.status} ${record.agent}${record.category ? `/${record.category}` : ""}`,
        record.result ? `result: ${record.result.summary}` : "result: none",
        record.error ? `error: ${record.error.code} ${record.error.message}` : "",
        `replay: ${replay.ok ? "ok" : replay.problems.join("; ")}`,
      ]
        .filter(Boolean)
        .join("\n"),
    )
    deps.log.debug("command.task", { sessionID: input.sessionID, taskID, replay })
  })

  add("stop-continuation", "Pause the active boulder without leaving execute mode.", async (input) => {
    const session = await getSession(deps.ctx, input.sessionID)
    const meta = metaOf(session)
    if (!meta.planID) fail("E_PLAN_MISSING", "no active plan")
    pauseBoulder(deps.layout, meta.planID, input.sessionID, "user_stop")
    await notify(deps, input.sessionID, `boulder ${meta.planID} paused`)
    deps.log.debug("command.stop-continuation", { sessionID: input.sessionID, planID: meta.planID })
  })

  add("status", "Show plan, boulder, mode and task counts.", async (input) => {
    const session = await getSession(deps.ctx, input.sessionID)
    const meta = metaOf(session)
    const boulder = meta.planID ? readBoulder(deps.layout, meta.planID) : undefined
    const tasks = deps.store.list()
    await notify(
      deps,
      input.sessionID,
      JSON.stringify(
        {
          mode: meta.mode ?? "root",
          planID: meta.planID ?? null,
          planHash: meta.planHash ?? null,
          boulder: boulder ? { status: boulder.status, currentItemID: boulder.currentItemID, resumeRequired: boulder.resumeRequired ?? false } : null,
          tasks: tasks.reduce<Record<string, number>>((counts, task) => {
            counts[task.status] = (counts[task.status] ?? 0) + 1
            return counts
          }, {}),
        },
        null,
        2,
      ),
    )
    deps.log.debug("command.status", { sessionID: input.sessionID })
  })
}

function parseQuick(text: string): { request: string; files: string[] } {
  const marker = text.search(/(?:^|\s)--files(?:\s|$)/)
  if (marker < 0) fail("E_CONFIG_INVALID", "/quick requires --files <comma-separated paths>")
  const request = text.slice(0, marker).trim()
  const filesRaw = text.slice(marker).replace(/^\s*--files\s*/, "").trim().split(/\s+/)[0] ?? ""
  const files = filesRaw
    .split(",")
    .map((file) => file.trim())
    .filter(Boolean)
  if (!request) fail("E_CONFIG_INVALID", "/quick requires a request before --files")
  if (files.length === 0) fail("E_CONFIG_INVALID", "/quick --files must name at least one file")
  return { request, files }
}

function tryNewestPlan(layout: Layout): LoadedPlan | undefined {
  try {
    return newestPlan(layout)
  } catch {
    return undefined
  }
}

function requireNewestPlan(layout: Layout): LoadedPlan {
  const plan = newestPlan(layout)
  if (!plan) fail("E_PLAN_MISSING", `no plan files in ${layout.plans}`)
  return plan
}

export function commandNames(): string[] {
  return ["plan", "approve", "execute", "cancel", "quick", "review", "tasks", "task", "stop-continuation", "status"]
}
