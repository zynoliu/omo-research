import { Schema } from "effect"
import { fail } from "../errors"
import { assertMainSession } from "../host"
import type { HostContextLike } from "../host-types"
import type { Logger } from "../log"
import type { Layout } from "../storage/layout"
import type { PluginConfig } from "../types"
import {
  compileMemoryBlock,
  memoryStatus,
  readMemoryFile,
  searchMemory,
  writeMemory,
  type MemoryDeps,
} from "./repo"
import type { MemoryOperation, MemoryPatchOperation, MemoryScope } from "./types"

export type MemoryToolDeps = {
  ctx: HostContextLike
  layout: Layout
  config: PluginConfig
  log: Logger
}

type ToolResult = { output: unknown; content: string }

async function assertMain(deps: MemoryToolDeps, context: { sessionID: string }): Promise<void> {
  await assertMainSession(deps.ctx, deps.log, context)
}

function scopeOf(value: string | undefined): MemoryScope | undefined {
  if (value === undefined || value === "") return undefined
  if (value === "project" || value === "user" || value === "both" || value === "none") return value
  fail("E_MEMORY_PATH", `invalid memory scope: ${value}`)
}

function requireString(value: string | undefined, field: string): string {
  if (typeof value !== "string" || !value) fail("E_MEMORY_PATCH", `${field} is required`)
  return value
}

function parsePatch(value: unknown): MemoryPatchOperation[] {
  const text = typeof value === "string" ? value : JSON.stringify(value)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    fail("E_MEMORY_PATCH", "patch must be a JSON array of memory operations")
  }
  if (!Array.isArray(parsed)) fail("E_MEMORY_PATCH", "patch must be a JSON array of memory operations")
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object" || typeof (entry as { op?: unknown }).op !== "string")
      fail("E_MEMORY_PATCH", "every patch operation needs an op field")
  }
  return parsed as MemoryPatchOperation[]
}

function operationOf(input: {
  command: string
  scope?: string
  file_path?: string
  old_path?: string
  new_path?: string
  old_string?: string
  new_string?: string
  insert_line?: number
  insert_text?: string
  description?: string
  file_text?: string
  input?: string
}): MemoryOperation {
  const file = input.file_path
  if (input.command === "create")
    return {
      command: "create",
      path: requireString(file, "file_path"),
      description: requireString(input.description, "description"),
      body: typeof input.file_text === "string" ? input.file_text : "",
    }
  if (input.command === "str_replace")
    return {
      command: "str_replace",
      path: requireString(file, "file_path"),
      oldString: requireString(input.old_string, "old_string"),
      newString: typeof input.new_string === "string" ? input.new_string : "",
    }
  if (input.command === "insert") {
    if (typeof input.insert_line !== "number" || !Number.isInteger(input.insert_line))
      fail("E_MEMORY_PATCH", "insert_line must be an integer")
    return {
      command: "insert",
      path: requireString(file, "file_path"),
      line: input.insert_line,
      text: typeof input.insert_text === "string" ? input.insert_text : "",
    }
  }
  if (input.command === "delete") return { command: "delete", path: requireString(file, "file_path") }
  if (input.command === "rename")
    return {
      command: "rename",
      from: requireString(input.old_path, "old_path"),
      to: requireString(input.new_path, "new_path"),
    }
  if (input.command === "update_description")
    return {
      command: "update_description",
      path: requireString(file, "file_path"),
      description: requireString(input.description, "description"),
    }
  if (input.command === "apply_patch")
    return { command: "apply_patch", operations: parsePatch(requireString(input.input, "input")) }
  fail("E_MEMORY_PATCH", `unknown memory command: ${input.command}`)
}

export function registerMemoryTools(editor: { add: (tool: Record<string, unknown>) => void }, deps: MemoryToolDeps): void {
  const memoryDeps: MemoryDeps = { layout: deps.layout, config: deps.config, log: deps.log }

  editor.add({
    name: "memory",
    options: { codemode: false },
    description:
      "Main-only git-backed memory editor. Each write is validated, authored with a reason and committed as one git commit in the enabled memory store.",
    input: Schema.Struct({
      command: Schema.String,
      scope: Schema.optional(Schema.String),
      reason: Schema.String,
      file_path: Schema.optional(Schema.String),
      old_path: Schema.optional(Schema.String),
      new_path: Schema.optional(Schema.String),
      old_string: Schema.optional(Schema.String),
      new_string: Schema.optional(Schema.String),
      insert_line: Schema.optional(Schema.Number),
      insert_text: Schema.optional(Schema.String),
      description: Schema.optional(Schema.String),
      file_text: Schema.optional(Schema.String),
      input: Schema.optional(Schema.String),
    }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      await assertMain(deps, context)
      const operation = operationOf(input)
      const result = await writeMemory(memoryDeps, {
        reason: input.reason,
        operation,
        ...(scopeOf(input.scope) ? { scope: scopeOf(input.scope) } : {}),
      })
      deps.log.debug("memory.tool", {
        sessionID: context.sessionID,
        command: input.command,
        scope: result.scope,
        commit: result.commit,
        paths: result.affectedPaths.length,
      })
      return { output: result, content: JSON.stringify(result) }
    },
  })

  editor.add({
    name: "memory_apply_patch",
    options: { codemode: false },
    description: "Main-only: apply a JSON array of memory operations as one validated commit.",
    input: Schema.Struct({
      scope: Schema.optional(Schema.String),
      reason: Schema.String,
      patch: Schema.Unknown,
    }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      await assertMain(deps, context)
      const result = await writeMemory(memoryDeps, {
        reason: input.reason,
        operation: { command: "apply_patch", operations: parsePatch(input.patch) },
        ...(scopeOf(input.scope) ? { scope: scopeOf(input.scope) } : {}),
      })
      return { output: result, content: JSON.stringify(result) }
    },
  })

  editor.add({
    name: "memory_search",
    options: { codemode: false },
    description: "Main-only lexical search over committed memory HEAD. Returns path, description, excerpt and score.",
    input: Schema.Struct({
      query: Schema.String,
      scope: Schema.optional(Schema.String),
      limit: Schema.optional(Schema.Number),
    }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      await assertMain(deps, context)
      const results = await searchMemory(memoryDeps, {
        query: input.query,
        ...(scopeOf(input.scope) ? { scope: scopeOf(input.scope) } : {}),
        ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
      })
      return { output: { results }, content: JSON.stringify({ results }) }
    },
  })

  editor.add({
    name: "memory_read",
    options: { codemode: false },
    description: "Main-only read of one committed memory file with secret redaction.",
    input: Schema.Struct({
      path: Schema.String,
      scope: Schema.optional(Schema.String),
      offset: Schema.optional(Schema.Number),
      limit: Schema.optional(Schema.Number),
    }),
    output: Schema.Unknown,
    execute: async (input: any, context: any): Promise<ToolResult> => {
      await assertMain(deps, context)
      const result = await readMemoryFile(memoryDeps, {
        path: input.path,
        ...(scopeOf(input.scope) ? { scope: scopeOf(input.scope) } : {}),
        ...(typeof input.offset === "number" ? { offset: input.offset } : {}),
        ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
      })
      return { output: result, content: JSON.stringify(result) }
    },
  })

  editor.add({
    name: "memory_status",
    options: { codemode: false },
    description: "Main-only memory store status: scope, repo, HEAD, dirty, counts and last receipt.",
    input: Schema.Struct({ scope: Schema.optional(Schema.String) }),
    output: Schema.Unknown,
    execute: async (_input: any, context: any): Promise<ToolResult> => {
      await assertMain(deps, context)
      const status = await memoryStatus(memoryDeps)
      const compiled = await compileMemoryBlock(memoryDeps)
      const counts = Object.fromEntries(
        status.stores.flatMap((store) =>
          Object.entries(
            store.files.reduce<Record<string, number>>((counts, file) => {
              const top = file.path.split("/")[0]
              counts[top] = (counts[top] ?? 0) + 1
              return counts
            }, {}),
          ).map(([top, count]) => [`${store.scope}:${top}`, count]),
        ),
      )
      const output = {
        enabled: status.enabled,
        scope: status.scope,
        stores: status.stores,
        counts,
        compile: { bytes: Buffer.byteLength(compiled.block), diagnostics: compiled.diagnostics },
      }
      return { output, content: JSON.stringify(output) }
    },
  })
}
