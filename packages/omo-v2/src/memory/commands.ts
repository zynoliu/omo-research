import type { HostContextLike } from "../host-types"
import type { Logger } from "../log"
import { getSession, isChildSession } from "../host"
import type { Layout } from "../storage/layout"
import type { TaskStore } from "../task"
import type { PluginConfig } from "../types"
import { startFactsRun } from "./facts"
import { dreamMaintenance, startReflection } from "./reflection"
import { memoryStatus, searchMemory, writeMemory, type MemoryDeps } from "./repo"
import type { MemoryScope } from "./types"

export type MemoryCommandDeps = {
  ctx: HostContextLike
  layout: Layout
  config: PluginConfig
  store: TaskStore
  log: Logger
}

type Invocation = { sessionID: string; prompt: { text: string }; delivery: "steer" | "queue" }

function argsOf(input: Invocation): string {
  return (input.prompt?.text ?? "").trim()
}

async function notify(deps: MemoryCommandDeps, sessionID: string, text: string): Promise<void> {
  await deps.ctx.session.synthetic({ sessionID, text })
}

async function assertMain(deps: MemoryCommandDeps, sessionID: string): Promise<void> {
  const session = await getSession(deps.ctx, sessionID)
  if (isChildSession(session)) throw new Error("E_PERMISSION_DENIED: memory commands are main-session only")
}

function memoryDepsOf(deps: MemoryCommandDeps): MemoryDeps {
  return { layout: deps.layout, config: deps.config, log: deps.log }
}

function scopeArg(value: string | undefined): MemoryScope | undefined {
  if (value === "project" || value === "user" || value === "both" || value === "none") return value
  return undefined
}

export function registerMemoryCommands(
  editor: { add: (definition: unknown) => void },
  deps: MemoryCommandDeps,
): void {
  const add = (name: string, description: string, execute: (input: Invocation) => Promise<void>) =>
    editor.add({ name, description: `(omo-v2) ${description}`, execute })

  add("memory-status", "Show memory scope, repos, HEAD, dirty state, counts and the last receipt.", async (input) => {
    await assertMain(deps, input.sessionID)
    if (!deps.config.memory.enabled) throw new Error("E_MEMORY_DISABLED: memory is disabled")
    const status = await memoryStatus(memoryDepsOf(deps))
    const lines = status.stores.map((store) => {
      const counts = store.files.reduce<Record<string, number>>((counts, file) => {
        const top = file.path.split("/")[0]
        counts[top] = (counts[top] ?? 0) + 1
        return counts
      }, {})
      return `${store.scope}: ${store.repo} head=${store.head?.slice(0, 12) ?? "none"} dirty=${store.dirty} files=${store.files.length} (${Object.entries(counts).map(([key, value]) => `${key}:${value}`).join(", ") || "empty"}) receipt=${store.lastReceipt?.id ?? "none"}`
    })
    await notify(deps, input.sessionID, [`memory scope=${status.scope}`, ...lines].join("\n"))
    deps.log.debug("command.memory-status", { sessionID: input.sessionID, stores: status.stores.length })
  })

  add("memory-search", "Search committed memory: /memory-search <query>.", async (input) => {
    await assertMain(deps, input.sessionID)
    if (!deps.config.memory.enabled) throw new Error("E_MEMORY_DISABLED: memory is disabled")
    const query = argsOf(input)
    if (!query) {
      await notify(deps, input.sessionID, "usage: /memory-search <query>")
      return
    }
    const results = await searchMemory(memoryDepsOf(deps), { query, limit: 8 })
    await notify(
      deps,
      input.sessionID,
      results.length === 0
        ? `no memory results for ${query}`
        : results.map((hit) => `${hit.path} (${hit.scope}, score ${hit.score}): ${hit.description}`).join("\n"),
    )
  })

  add("memory-forget", "Delete one memory file: /memory-forget <path> confirm.", async (input) => {
    await assertMain(deps, input.sessionID)
    if (!deps.config.memory.enabled) throw new Error("E_MEMORY_DISABLED: memory is disabled")
    const tokens = argsOf(input).split(/\s+/)
    const confirmed = tokens.includes("confirm")
    const path = tokens.find((token) => token !== "confirm" && token !== "scope=user") ?? ""
    const scope = scopeArg(tokens.find((token) => token.startsWith("scope="))?.slice("scope=".length))
    if (!path) {
      await notify(deps, input.sessionID, "usage: /memory-forget <path> confirm [scope=user]")
      return
    }
    if (!confirmed) {
      await notify(deps, input.sessionID, `refusing to delete ${path} without confirmation; rerun: /memory-forget ${path} confirm`)
      return
    }
    const result = await writeMemory(memoryDepsOf(deps), {
      reason: `user forget ${path}`,
      operation: { command: "delete", path },
      author: "user",
      ...(scope ? { scope } : {}),
    })
    await notify(deps, input.sessionID, `${result.message} (${result.commit.slice(0, 12)})`)
    deps.log.debug("command.memory-forget", { sessionID: input.sessionID, path, commit: result.commit })
  })

  add("reflect", "Run one memory reflection in a memory worktree: /reflect [focus].", async (input) => {
    await assertMain(deps, input.sessionID)
    const run = await startReflection(deps, {
      sessionID: input.sessionID,
      trigger: "manual",
      ...(argsOf(input) ? { focus: argsOf(input) } : {}),
    })
    await notify(deps, input.sessionID, `memory reflection ${run.id} started as task ${run.taskID ?? "pending"} in ${run.worktree ?? "worktree"}`)
    deps.log.debug("command.reflect", { sessionID: input.sessionID, runID: run.id, taskID: run.taskID })
  })

  add("dream", "Run one memory dream maintenance report: /dream.", async (input) => {
    await assertMain(deps, input.sessionID)
    const run = await dreamMaintenance(deps, { trigger: "manual", sessionID: input.sessionID })
    await notify(deps, input.sessionID, `memory dream ${run.id}: ${run.summary ?? run.status}`)
    deps.log.debug("command.dream", { sessionID: input.sessionID, runID: run.id })
  })

  add("memory-facts", "Extract facts from the current session: /memory-facts.", async (input) => {
    await assertMain(deps, input.sessionID)
    const run = await startFactsRun(deps, input.sessionID)
    await notify(deps, input.sessionID, run ? `memory facts ${run.taskID} started` : "not enough conversation to extract facts")
  })
}
