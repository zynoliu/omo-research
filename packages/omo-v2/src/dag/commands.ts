import type { HostContextLike } from "../host-types"
import type { Logger } from "../log"
import { getSession, isChildSession } from "../host"
import type { Layout } from "../storage/layout"
import type { TaskStore } from "../task"
import type { PluginConfig } from "../types"
import type { DagScheduler } from "./scheduler"

export type DagCommandDeps = {
  ctx: HostContextLike
  layout: Layout
  config: PluginConfig
  store: TaskStore
  scheduler: DagScheduler
  log: Logger
}

type Invocation = { sessionID: string; prompt: { text: string }; delivery: "steer" | "queue" }

function argsOf(input: Invocation): string {
  return (input.prompt?.text ?? "").trim()
}

async function notify(deps: DagCommandDeps, sessionID: string, text: string): Promise<void> {
  await deps.ctx.session.synthetic({ sessionID, text })
}

async function assertMain(deps: DagCommandDeps, sessionID: string): Promise<void> {
  const session = await getSession(deps.ctx, sessionID)
  if (isChildSession(session)) throw new Error("E_PERMISSION_DENIED: DAG commands are main-session only")
}

export function registerDagCommands(
  editor: { add: (definition: unknown) => void },
  deps: DagCommandDeps,
): void {
  const add = (name: string, description: string, execute: (input: Invocation) => Promise<void>) =>
    editor.add({ name, description: `(omo-v2) ${description}`, execute })

  add("dag-status", "Show one DAG run or the active runs: /dag-status [runID].", async (input) => {
    await assertMain(deps, input.sessionID)
    if (!deps.config.dag.enabled) throw new Error("E_DAG_DISABLED: DAG is disabled")
    const runID = argsOf(input).split(/\s+/)[0]
    if (runID) {
      const run = deps.scheduler.status(runID)
      await notify(
        deps,
        input.sessionID,
        [
          `${run.id} ${run.status} generation=${run.generation} counts=${JSON.stringify(run.counts)}`,
          ...run.nodes.map((node) => `${node.id}: ${node.state} attempt=${node.attempt}/${node.execAttempt} task=${node.taskID ?? "none"}${node.error ? ` error=${node.error.code}` : ""}`),
        ].join("\n"),
      )
      return
    }
    const runs = deps.scheduler.list()
    await notify(
      deps,
      input.sessionID,
      runs.length === 0
        ? "no DAG runs"
        : runs.map((run) => `${run.id} ${run.status} ${run.name} counts=${JSON.stringify(run.counts)}`).join("\n"),
    )
  })

  add("dag-list", "List DAG runs, optionally by status: /dag-list [status].", async (input) => {
    await assertMain(deps, input.sessionID)
    if (!deps.config.dag.enabled) throw new Error("E_DAG_DISABLED: DAG is disabled")
    const status = argsOf(input).split(/\s+/)[0] || undefined
    const runs = deps.scheduler.list(status)
    await notify(deps, input.sessionID, runs.length === 0 ? "no DAG runs" : runs.map((run) => `${run.id} ${run.status} ${run.name}`).join("\n"))
  })

  add("dag-pause", "Pause a DAG run: /dag-pause <runID>.", async (input) => {
    await assertMain(deps, input.sessionID)
    if (!deps.config.dag.enabled) throw new Error("E_DAG_DISABLED: DAG is disabled")
    const runID = argsOf(input).split(/\s+/)[0]
    if (!runID) throw new Error("usage: /dag-pause <runID>")
    const run = await deps.scheduler.pause(runID, "user_stop")
    await notify(deps, input.sessionID, `${run.id} paused pauseSeq=${run.pause?.pauseSeq}`)
  })

  add("dag-resume", "Resume a paused DAG run: /dag-resume <runID> <pauseSeq>.", async (input) => {
    await assertMain(deps, input.sessionID)
    if (!deps.config.dag.enabled) throw new Error("E_DAG_DISABLED: DAG is disabled")
    const [runID, seq] = argsOf(input).split(/\s+/)
    if (!runID || !seq || !Number.isInteger(Number(seq))) throw new Error("usage: /dag-resume <runID> <pauseSeq>")
    const run = await deps.scheduler.resume(runID, Number(seq))
    await notify(deps, input.sessionID, `${run.id} ${run.status}`)
  })

  add("dag-cancel", "Cancel a DAG run: /dag-cancel <runID>.", async (input) => {
    await assertMain(deps, input.sessionID)
    if (!deps.config.dag.enabled) throw new Error("E_DAG_DISABLED: DAG is disabled")
    const runID = argsOf(input).split(/\s+/)[0]
    if (!runID) throw new Error("usage: /dag-cancel <runID>")
    const run = await deps.scheduler.cancel(runID, "user /dag-cancel")
    await notify(deps, input.sessionID, `${run.id} ${run.status}`)
  })
}
