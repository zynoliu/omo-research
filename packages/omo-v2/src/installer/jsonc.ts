export function stripJsonc(input: string): string {
  let out = ""
  let inString = false
  let escape = false
  let inLineComment = false
  let inBlockComment = false

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    const next = input[i + 1]

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false
        out += ch
      }
      continue
    }

    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false
        i++
      }
      continue
    }

    if (inString) {
      out += ch
      if (escape) {
        escape = false
      } else if (ch === "\\") {
        escape = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }

    if (ch === '"') {
      inString = true
      out += ch
      continue
    }

    if (ch === "/" && next === "/") {
      inLineComment = true
      i++
      continue
    }

    if (ch === "/" && next === "*") {
      inBlockComment = true
      i++
      continue
    }

    out += ch
  }

  // Strip trailing commas outside strings
  let result = ""
  inString = false
  escape = false
  for (let i = 0; i < out.length; i++) {
    const ch = out[i]!
    if (inString) {
      result += ch
      if (escape) escape = false
      else if (ch === "\\") escape = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      result += ch
      continue
    }
    if (ch === ",") {
      let j = i + 1
      while (j < out.length && /\s/.test(out[j]!)) j++
      if (out[j] === "}" || out[j] === "]") continue
    }
    result += ch
  }
  return result
}

export function parseJsonc(input: string): Record<string, unknown> {
  const trimmed = stripJsonc(input).trim()
  if (!trimmed) return {}
  const parsed = JSON.parse(trimmed)
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("opencode.jsonc root must be a JSON object")
  return parsed as Record<string, unknown>
}

export type OpenCodeConfigPatch = {
  addPlugin?: string
  removePlugins?: string[]
  enableTodo?: boolean
  mcpSet?: Record<string, unknown>
  mcpRemove?: string[]
}

export function applyOpenCodeConfigPatch(rawText: string, patch: OpenCodeConfigPatch): string {
  const root = parseJsonc(rawText)
  if (!root.$schema) root.$schema = "https://opencode.ai/config.json"

  const existingPlugins = Array.isArray(root.plugin)
    ? root.plugin.filter((item): item is string => typeof item === "string")
    : []

  const removeSet = new Set(patch.removePlugins ?? [])
  const nextPlugins = existingPlugins.filter((item) => !removeSet.has(item))
  if (patch.addPlugin && !nextPlugins.includes(patch.addPlugin)) {
    nextPlugins.push(patch.addPlugin)
  }
  if (nextPlugins.length > 0 || Array.isArray(root.plugin)) {
    root.plugin = nextPlugins
  }

  if (patch.enableTodo) {
    const exp =
      root.experimental && typeof root.experimental === "object" && !Array.isArray(root.experimental)
        ? { ...(root.experimental as Record<string, unknown>) }
        : {}
    if (exp.todo === undefined) exp.todo = true
    root.experimental = exp
  }

  if (patch.mcpSet || patch.mcpRemove) {
    const mcp =
      root.mcp && typeof root.mcp === "object" && !Array.isArray(root.mcp)
        ? { ...(root.mcp as Record<string, unknown>) }
        : {}
    for (const key of patch.mcpRemove ?? []) {
      delete mcp[key]
    }
    for (const [key, value] of Object.entries(patch.mcpSet ?? {})) {
      if (mcp[key] === undefined) {
        mcp[key] = value
      }
    }
    if (Object.keys(mcp).length > 0 || root.mcp !== undefined) {
      root.mcp = mcp
    }
  }

  return `${JSON.stringify(root, null, 2)}\n`
}
