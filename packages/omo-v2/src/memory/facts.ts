import { existsSync, mkdirSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fail } from "../errors"
import { getSession, isChildSession, lastAssistantText } from "../host"
import type { HostContextLike } from "../host-types"
import type { Logger } from "../log"
import { readJson, writeJsonAtomic } from "../storage/atomic"
import type { Layout } from "../storage/layout"
import { spawnTask, TaskStore, taskError } from "../task"
import type { PluginConfig } from "../types"
import { clampText, isoNow, normalizeWhitespace, randomId, sha256 } from "../util/json"
import { memoryStores, writeMemory, type MemoryDeps } from "./repo"
import { scanSecrets } from "./secrets"
import type { MemoryPatchOperation } from "./types"

export type FactsDeps = {
  ctx: HostContextLike
  layout: Layout
  config: PluginConfig
  store: TaskStore
  log: Logger
}

type FactRunRecord = {
  schemaVersion: 1
  taskID: string
  sessionID: string
  conversationDigest: string
  startedAt: string
  status: "running" | "done" | "failed"
  factCount?: number
  error?: { code: string; message: string }
}

type FactCandidate = {
  text: string
  confidence: "high" | "medium" | "low"
  tags?: string[]
}

function queueDir(deps: FactsDeps): string {
  return join(deps.layout.memoryRuntime, "facts-queue")
}

function runPath(deps: FactsDeps, taskID: string): string {
  return join(queueDir(deps), "runs", `${taskID}.json`)
}

function writeRecord(deps: FactsDeps, record: FactRunRecord): void {
  writeJsonAtomic(runPath(deps, record.taskID), record)
}

export function readFactRun(deps: FactsDeps, taskID: string): FactRunRecord | undefined {
  return readJson<FactRunRecord>(runPath(deps, taskID))
}

export function sanitizeConversation(
  messages: Array<{ type?: string; content?: Array<{ type?: string; text?: string }>; text?: string }>,
  caps: { toolArgs: number; resultHead: number; assistant: number; prompt: number },
  maxPayloadBytes: number,
): { text: string; digest: string } {
  const lines: string[] = []
  for (const message of messages) {
    const role = message.type === "user" ? "user" : message.type === "assistant" ? "assistant" : "tool"
    const cap = role === "user" ? caps.prompt : role === "assistant" ? caps.assistant : caps.resultHead
    const parts = [
      ...(message.content ?? []).filter((part) => part?.type === "text").map((part) => part.text ?? ""),
      ...(typeof message.text === "string" ? [message.text] : []),
    ]
    for (const part of parts) {
      const text = clampText(normalizeWhitespace(part), cap).text
      if (!text) continue
      lines.push(`[${role}] ${text}`)
    }
  }
  const text = clampText(lines.join("\n"), maxPayloadBytes).text
  return { text, digest: sha256(text).slice(0, 32) }
}

function parseFacts(text: string): FactCandidate[] {
  const facts: FactCandidate[] = []
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || !trimmed.startsWith("{")) continue
    let value: unknown
    try {
      value = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!value || typeof value !== "object") continue
    const candidate = value as { text?: unknown; confidence?: unknown; tags?: unknown }
    if (typeof candidate.text !== "string") continue
    const factText = normalizeWhitespace(candidate.text)
    if (factText.length < 8 || factText.length > 500) continue
    if (scanSecrets(factText).length > 0) continue
    const confidence =
      candidate.confidence === "high" || candidate.confidence === "medium" || candidate.confidence === "low"
        ? candidate.confidence
        : "medium"
    const tags = Array.isArray(candidate.tags)
      ? candidate.tags.filter((tag): tag is string => typeof tag === "string").slice(0, 8)
      : undefined
    facts.push({ text: factText, confidence, ...(tags ? { tags } : {}) })
  }
  const seen = new Set<string>()
  return facts.filter((fact) => {
    const digest = sha256(fact.text)
    if (seen.has(digest)) return false
    seen.add(digest)
    return true
  })
}

export async function startFactsRun(deps: FactsDeps, sessionID: string): Promise<FactRunRecord | undefined> {
  if (!deps.config.memory.enabled) fail("E_MEMORY_DISABLED", "memory is disabled")
  if (!deps.config.memory.facts.enabled) fail("E_MEMORY_DISABLED", "memory facts are disabled")
  const session = await getSession(deps.ctx, sessionID)
  if (isChildSession(session)) fail("E_PERMISSION_DENIED", "only main can start a facts run")
  if (memoryStores({ layout: deps.layout, config: deps.config, log: deps.log }).length === 0)
    fail("E_MEMORY_DISABLED", "no memory store is enabled")
  const messages = (await deps.ctx.session.context({ sessionID })) as Array<{
    type?: string
    content?: Array<{ type?: string; text?: string }>
    text?: string
  }>
  const sanitized = sanitizeConversation(messages, deps.config.memory.recall.eventCaps, deps.config.memory.facts.maxPayloadBytes)
  if (sanitized.text.trim().length < 40) return undefined
  const prompt = [
    "Extract durable facts from the sanitized conversation summary below.",
    'Return ONLY JSONL, one object per line, with shape {"text":"...","confidence":"high|medium|low","tags":["..."]}.',
    "A fact is a stable preference, constraint, decision or project fact. Do not include secrets, raw prompts, transcript text, code blocks or speculation.",
    "Return at most 10 facts. If there is nothing durable, return an empty response.",
    "<conversation>",
    sanitized.text,
    "</conversation>",
  ].join("\n")
  const record = await spawnTask(
    { ctx: deps.ctx, layout: deps.layout, config: deps.config, store: deps.store, log: deps.log },
    { agent: "explore", description: `Memory facts ${randomId("facts")}`, prompt },
    { sessionID },
  )
  const run: FactRunRecord = {
    schemaVersion: 1,
    taskID: record.id,
    sessionID,
    conversationDigest: sanitized.digest,
    startedAt: isoNow(),
    status: "running",
  }
  writeRecord(deps, run)
  deps.log.debug("memory.facts.start", { taskID: record.id, sessionID, digest: sanitized.digest })
  return run
}

export async function finalizeFactsTask(deps: FactsDeps, taskID: string): Promise<boolean> {
  const run = readFactRun(deps, taskID)
  if (!run || run.status !== "running") return false
  const record = deps.store.read(taskID)
  if (!record) {
    writeRecord(deps, { ...run, status: "failed", error: { code: "E_TASK_NOT_FOUND", message: "facts task record is missing" } })
    return true
  }
  if (record.status === "spawning" || record.status === "running") return false
  if (record.status !== "waiting" || record.error || !record.childSessionID) {
    writeRecord(deps, {
      ...run,
      status: "failed",
      error: record.error ?? { code: "E_FAILED", message: `facts child ended ${record.status}` },
    })
    return true
  }
  const text = await lastAssistantText(deps.ctx, record.childSessionID)
  const facts = parseFacts(text)
  if (facts.length === 0) {
    writeRecord(deps, { ...run, status: "done", factCount: 0 })
    return true
  }
  const patch: MemoryPatchOperation[] = facts.map((fact) => {
    const id = `fact_${sha256(`${fact.text}\n${run.conversationDigest}`).slice(0, 16)}`
    return {
      op: "create",
      path: `reference/facts/${id}.md`,
      description: clampText(fact.text, 200).text,
      kind: "fact",
      body: [
        fact.text,
        "",
        `source: session:${run.sessionID}; conversation:${run.conversationDigest}; at:${run.startedAt}`,
        `confidence: ${fact.confidence}`,
        ...(fact.tags && fact.tags.length > 0 ? [`tags: ${fact.tags.join(", ")}`] : []),
      ].join("\n"),
      ...(fact.tags ? { tags: fact.tags } : {}),
    }
  })
  try {
    const existing = memoryStores({ layout: deps.layout, config: deps.config, log: deps.log })[0]
    if (!existing) {
      writeRecord(deps, { ...run, status: "failed", error: { code: "E_MEMORY_DISABLED", message: "memory store is no longer enabled" } })
      return true
    }
    const ops: MemoryPatchOperation[] = []
    for (const op of patch) {
      if (op.op !== "create") continue
      const path = join(existing.repo, op.path)
      if (!existsSync(path)) ops.push(op)
    }
    if (ops.length > 0) {
      await writeMemory(
        { layout: deps.layout, config: deps.config, log: deps.log },
        {
          scope: existing.scope,
          reason: `extract ${ops.length} fact${ops.length === 1 ? "" : "s"} from session ${run.sessionID}`,
          operation: { command: "apply_patch", operations: ops },
        },
      )
    }
    writeRecord(deps, { ...run, status: "done", factCount: ops.length })
    deps.log.debug("memory.facts.done", { taskID, facts: ops.length })
    return true
  } catch (error) {
    writeRecord(deps, { ...run, status: "failed", error: taskError(error) })
    deps.log.debug("memory.facts.failed", { taskID, error: String(error) })
    return true
  }
}

export async function maybeStartFacts(deps: FactsDeps, sessionID: string): Promise<void> {
  if (!deps.config.memory.enabled || !deps.config.memory.facts.enabled) return
  const dir = join(queueDir(deps), "settles")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, `${sessionID.replace(/[^A-Za-z0-9._-]/g, "_")}.json`)
  const state = readJson<{ count: number; updatedAt: string }>(path) ?? { count: 0, updatedAt: isoNow() }
  state.count += 1
  state.updatedAt = isoNow()
  writeJsonAtomic(path, state)
  if (state.count < deps.config.memory.facts.debounceSettles) return
  const runsDir = join(queueDir(deps), "runs")
  if (existsSync(runsDir)) {
    for (const name of readdirSync(runsDir)) {
      const run = readJson<FactRunRecord>(join(runsDir, name))
      if (run?.sessionID === sessionID && run.status === "running") return
    }
  }
  writeJsonAtomic(path, { count: 0, updatedAt: isoNow() })
  try {
    await startFactsRun(deps, sessionID)
  } catch (error) {
    deps.log.debug("memory.facts.skip", { sessionID, error: String(error) })
  }
}
