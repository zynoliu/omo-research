import type { MemoryFrontmatter, MemoryKind } from "./types"

const KINDS = new Set<MemoryKind>(["fact", "decision", "person", "project", "agreement", "note"])
const KEY = /^[A-Za-z0-9_.-]+$/

export type ParsedMemoryFile = {
  frontmatter?: MemoryFrontmatter
  body: string
  errors: string[]
}

function unquote(value: string): string {
  const trimmed = value.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string
    } catch {
      return trimmed.slice(1, -1)
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) return trimmed.slice(1, -1).replace(/''/g, "'")
  return trimmed
}

function parseValue(value: string): unknown {
  const trimmed = value.trim()
  if (trimmed === "true") return true
  if (trimmed === "false") return false
  if (trimmed === "null") return null
  if (trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return trimmed
    }
  }
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) return unquote(trimmed)
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed)
  return trimmed
}

export function parseMemoryFile(text: string): ParsedMemoryFile {
  const normalized = text.replace(/\r\n/g, "\n")
  if (!normalized.startsWith("---\n")) {
    return { body: normalized, errors: ["frontmatter must start with ---"] }
  }
  const end = normalized.indexOf("\n---\n", 4)
  const endAtEof = normalized.endsWith("\n---") ? normalized.length - 4 : -1
  const fenceEnd = end >= 0 ? end : endAtEof
  if (fenceEnd < 0) return { body: normalized, errors: ["frontmatter closing --- is missing"] }
  const block = normalized.slice(4, fenceEnd)
  const body = normalized.slice(fenceEnd + 5)
  const raw: Record<string, unknown> = {}
  const errors: string[] = []
  for (const line of block.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const colon = trimmed.indexOf(":")
    if (colon <= 0) {
      errors.push(`invalid frontmatter line: ${trimmed.slice(0, 80)}`)
      continue
    }
    const key = trimmed.slice(0, colon).trim()
    if (!KEY.test(key)) {
      errors.push(`invalid frontmatter key: ${key.slice(0, 40)}`)
      continue
    }
    raw[key] = parseValue(trimmed.slice(colon + 1))
  }
  const description = typeof raw.description === "string" ? raw.description.trim() : ""
  if (!description) errors.push("description is required")
  if (description.length > 200) errors.push("description must be <= 200 characters")
  let kind: MemoryKind | undefined
  if (raw.kind !== undefined) {
    if (typeof raw.kind !== "string" || !KINDS.has(raw.kind as MemoryKind))
      errors.push(`kind must be one of ${[...KINDS].join(", ")}`)
    else kind = raw.kind as MemoryKind
  }
  let tags: string[] | undefined
  if (raw.tags !== undefined) {
    if (!Array.isArray(raw.tags) || raw.tags.some((tag) => typeof tag !== "string"))
      errors.push("tags must be a string array")
    else tags = raw.tags as string[]
  }
  let expires: string | undefined
  if (raw.expires !== undefined) {
    if (typeof raw.expires !== "string" || !Number.isFinite(Date.parse(raw.expires)))
      errors.push("expires must be an ISO timestamp")
    else expires = new Date(raw.expires).toISOString()
  }
  let readOnly: boolean | undefined
  if (raw.read_only !== undefined) {
    if (typeof raw.read_only === "boolean") readOnly = raw.read_only
    else if (raw.read_only === "true") readOnly = true
    else if (raw.read_only === "false") readOnly = false
    else errors.push("read_only must be a boolean")
  }
  const frontmatter: MemoryFrontmatter = {
    description,
    ...(kind ? { kind } : {}),
    ...(tags ? { tags } : {}),
    ...(expires ? { expires } : {}),
    ...(readOnly !== undefined ? { read_only: readOnly } : {}),
    ...(typeof raw.provenance === "string" ? { provenance: raw.provenance } : {}),
  }
  for (const [key, value] of Object.entries(raw)) {
    if (["description", "kind", "tags", "expires", "read_only", "provenance"].includes(key)) continue
    frontmatter[key] = value
  }
  return { frontmatter, body, errors }
}

function serializeValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value)
  if (typeof value === "boolean" || typeof value === "number") return String(value)
  if (value === null) return "null"
  if (Array.isArray(value)) return JSON.stringify(value)
  return JSON.stringify(value)
}

export function serializeMemoryFile(frontmatter: MemoryFrontmatter, body: string): string {
  const order = ["description", "kind", "tags", "expires", "read_only", "provenance"]
  const keys = [...order.filter((key) => frontmatter[key] !== undefined), ...Object.keys(frontmatter).filter((key) => !order.includes(key)).sort()]
  const lines = keys.map((key) => `${key}: ${serializeValue(frontmatter[key])}`)
  const trimmedBody = body.replace(/^\n+/, "")
  return `---\n${lines.join("\n")}\n---\n${trimmedBody}${trimmedBody.endsWith("\n") ? "" : "\n"}`
}

export function isExpired(frontmatter: MemoryFrontmatter, now = Date.now()): boolean {
  if (!frontmatter.expires) return false
  return Date.parse(frontmatter.expires) <= now
}

export function replaceOnce(body: string, oldString: string, newString: string): string {
  if (!oldString) throw new Error("old_string must not be empty")
  const first = body.indexOf(oldString)
  if (first < 0) throw new Error("old_string was not found")
  const second = body.indexOf(oldString, first + oldString.length)
  if (second >= 0) throw new Error("old_string must appear exactly once")
  return body.slice(0, first) + newString + body.slice(first + oldString.length)
}

export function insertAtLine(body: string, line: number, text: string): string {
  const lines = body.split("\n")
  if (!Number.isInteger(line) || line < 1 || line > lines.length + 1)
    throw new Error(`insert_line must be between 1 and ${lines.length + 1}`)
  const insertion = text.replace(/\n$/, "").split("\n")
  lines.splice(line - 1, 0, ...insertion)
  return lines.join("\n")
}

export function updateDescription(text: string, description: string): string {
  const parsed = parseMemoryFile(text)
  if (!parsed.frontmatter) throw new Error(parsed.errors[0] ?? "frontmatter is missing")
  if (!description.trim()) throw new Error("description must not be empty")
  if (description.length > 200) throw new Error("description must be <= 200 characters")
  return serializeMemoryFile({ ...parsed.frontmatter, description }, parsed.body)
}
