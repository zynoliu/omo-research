import { Schema } from "effect"
import type { HostContextLike } from "../host-types"
import type { Logger } from "../log"
import { assertMainSession } from "../host"
import type { Layout } from "../storage/layout"
import type { TaskStore } from "../task"
import type { PluginConfig } from "../types"
import type { DagRunRecord } from "./types"
import type { DagScheduler } from "./scheduler"

export type DagToolDeps = {
  ctx: HostContextLike
  layout: Layout
  config: PluginConfig
  store: TaskStore
  scheduler: DagScheduler
  log: Logger
}

type ToolResult = { output: unknown; content: string }

function definitionInput(value: unknown): unknown {
  if (typeof value !== "string") return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function runSummary(run: DagRunRecord) {
  return {
    runID: run.id,
    name: run.name,
    status: run.status,
    generation: run.generation,
    counts: run.counts,
    pause: run.pause ?? null,
    planID: run.planID ?? null,
    planItemID: run.planItemID ?? null,
    createdAt: run.createdAt,
    ...(run.startedAt ? { startedAt: run.startedAt } : {}),
    ...(run.completedAt ? { completedAt: run.completedAt } : {}),
    ...(run.error ? { error: run.error } : {}),
    lastSeq: run.lastSeq,
    checkpointSeq: run.checkpointSeq,
  }
}

function runDetail(run: DagRunRecord) {
  return {
    ...runSummary(run),
    definitionFingerprint: run.definitionFingerprint,
    nodes: run.nodes.map((node) => ({
      id: node.id,
      state: node.state,
      attempt: node.attempt,
      execAttempt: node.execAttempt,
      taskID: node.taskID ?? null,
      writeScopeID: node.writeScopeID ?? null,
      dependsOn: node.spec.dependsOn,
      ...(node.spec.label ? { label: node.spec.label } : {}),
      ...(node.error ? { error: node.error } : {}),
      ...(node.outputPreview ? { outputPreview: node.outputPreview } : {}),
      ...(node.outputBytes !== undefined ? { outputBytes: node.outputBytes } : {}),
      createdAt: node.createdAt,
      ...(node.scheduledAt ? { scheduledAt: node.scheduledAt } : {}),
      ...(node.startedAt ? { startedAt: node.startedAt } : {}),
      ...(node.completedAt ? { completedAt: node.completedAt } : {}),
    })),
    edges: run.edges,
    waves: run.waves,
    diagnostics: run.diagnostics,
    amendHistory: run.amendHistory,
  }
}

export function registerDagTools(editor: { add: (tool: Record<string, unknown>) => void }, deps: DagToolDeps): void {
  const main = (context: { sessionID: string }) => assertMainSession(deps.ctx, deps.log, context)

  editor.add({
    name: "dag_start",
    options: { codemode: false },
    description:
      "Main-only: compile and start a dependency-frontier DAG. Write nodes must declare worktree: true; admission creates the host worktree and a per-node WriteScope. dag_start accepts no caller scope or roots.",
    input: Schema.Struct({
      definition: Schema.Unknown,
      key: Schema.optional(Schema.String),
      wait: Schema.optional(Schema.Boolean),
    }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      await main(context)
      const result = await deps.scheduler.start(
        { definition: definitionInput(input.definition), ...(input.key ? { key: input.key } : {}), ...(input.wait ? { wait: true } : {}) },
        { sessionID: context.sessionID },
      )
      const output = { runID: result.run.id, reused: result.reused, status: result.run.status, counts: result.run.counts }
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "dag_status",
    options: { codemode: false },
    description: "Main-only: read one DAG run, its nodes, counts, pause state and diagnostics.",
    input: Schema.Struct({ runID: Schema.String }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      await main(context)
      const run = deps.scheduler.status(input.runID)
      return { output: runDetail(run), content: JSON.stringify(runDetail(run)) }
    },
  })

  editor.add({
    name: "dag_node_output",
    options: { codemode: false },
    description: "Main-only: read a node result file. Node completion is execution completion, not verification success.",
    input: Schema.Struct({ runID: Schema.String, nodeID: Schema.String, limit: Schema.optional(Schema.Number) }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      await main(context)
      const output = deps.scheduler.nodeOutput(input.runID, input.nodeID, input.limit)
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "dag_retry",
    options: { codemode: false },
    description: "Main-only: retry failed, cancelled or eligible skipped nodes with an optional prompt update.",
    input: Schema.Struct({
      runID: Schema.String,
      nodeIDs: Schema.optional(Schema.Array(Schema.String)),
      prompt: Schema.optional(Schema.String),
    }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      await main(context)
      const run = await deps.scheduler.retry(input.runID, input.nodeIDs, input.prompt)
      const output = { retried: input.nodeIDs ?? null, run: runDetail(run) }
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "dag_send",
    options: { codemode: false },
    description: "Main-only: steer a running node child, or resume a continuable finished child with a message.",
    input: Schema.Struct({ runID: Schema.String, nodeID: Schema.String, message: Schema.String }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      await main(context)
      const run = await deps.scheduler.send(input.runID, input.nodeID, input.message)
      const output = { delivered: true, run: runDetail(run) }
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "dag_amend",
    options: { codemode: false },
    description: "Main-only: replace a DAG definition. Unchanged nodes keep results; changed nodes and their dependents rerun.",
    input: Schema.Struct({ runID: Schema.String, definition: Schema.Unknown }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      await main(context)
      const run = await deps.scheduler.amend(input.runID, definitionInput(input.definition))
      const amend = run.amendHistory.at(-1)
      const output = {
        fingerprint: run.definitionFingerprint,
        changed: amend?.changedNodeIDs ?? [],
        added: amend?.addedNodeIDs ?? [],
        invalidated: amend?.invalidatedNodeIDs ?? [],
        run: runDetail(run),
      }
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "dag_pause",
    options: { codemode: false },
    description: "Main-only: user_stop pause. Stops admission and marks running nodes paused; children are kept, not cancelled.",
    input: Schema.Struct({ runID: Schema.String, reason: Schema.optional(Schema.String) }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      await main(context)
      const run = await deps.scheduler.pause(input.runID, "user_stop")
      const output = { run: runDetail(run) }
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "dag_resume",
    options: { codemode: false },
    description: "Main-only: resume a paused run. The pauseSeq must match the current pause.",
    input: Schema.Struct({ runID: Schema.String, pauseSeq: Schema.Number }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      await main(context)
      const run = await deps.scheduler.resume(input.runID, input.pauseSeq)
      const output = { run: runDetail(run) }
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "dag_cancel",
    options: { codemode: false },
    description: "Main-only: cancel every non-terminal node and the run. Worktrees and WAL are kept for audit.",
    input: Schema.Struct({ runID: Schema.String, reason: Schema.optional(Schema.String) }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      await main(context)
      const run = await deps.scheduler.cancel(input.runID, input.reason)
      const output = { run: runDetail(run) }
      return { output, content: JSON.stringify(output) }
    },
  })

  editor.add({
    name: "dag_list",
    options: { codemode: false },
    description: "Main-only: list DAG runs, optionally filtered by status.",
    input: Schema.Struct({ status: Schema.optional(Schema.String) }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      await main(context)
      const runs = deps.scheduler.list(input.status).map(runSummary)
      return { output: { runs }, content: JSON.stringify({ runs }) }
    },
  })
}
