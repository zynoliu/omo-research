import { createHash, randomBytes } from "node:crypto"

export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, canonicalize((value as Record<string, unknown>)[key])]),
    )
  }
  return value
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value))
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

export function sha256Bytes(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex")
}

export function shortHash(value: string, length = 16): string {
  return sha256(value).slice(0, length)
}

export function randomId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${randomBytes(6).toString("hex")}`
}

export function isoNow(): string {
  return new Date().toISOString()
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) return (patch === undefined ? base : patch) as T
  const result: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    const current = result[key]
    if (isPlainObject(current) && isPlainObject(value)) result[key] = deepMerge(current, value)
    else result[key] = value
  }
  return result as T
}

export function stripJsonc(text: string): string {
  let out = ""
  let inString = false
  let quote = ""
  let inLine = false
  let inBlock = false
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    const next = text[i + 1]
    if (inLine) {
      if (char === "\n") {
        inLine = false
        out += char
      }
      continue
    }
    if (inBlock) {
      if (char === "*" && next === "/") {
        inBlock = false
        i += 1
      }
      continue
    }
    if (inString) {
      out += char
      if (char === "\\") {
        out += next ?? ""
        i += 1
      } else if (char === quote) {
        inString = false
      }
      continue
    }
    if (char === '"' || char === "'") {
      inString = true
      quote = char
      out += char
      continue
    }
    if (char === "/" && next === "/") {
      inLine = true
      i += 1
      continue
    }
    if (char === "/" && next === "*") {
      inBlock = true
      i += 1
      continue
    }
    out += char
  }
  return out.replace(/,\s*([}\]])/g, "$1")
}

export function parseJsonc(text: string): unknown {
  return JSON.parse(stripJsonc(text))
}

export function clampText(value: string, limit: number): { text: string; truncated: boolean } {
  if (value.length <= limit) return { text: value, truncated: false }
  return { text: value.slice(0, limit), truncated: true }
}

export function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim()
}
