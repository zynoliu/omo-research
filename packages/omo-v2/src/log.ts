import { appendJsonl } from "./storage/atomic"

const REDACT_KEYS = /token(?!s)|secret|password|authorization|api[-_]?key|credential|cookie|private[-_]?key|key$/i
const PROMPT_KEYS = /^(prompt|promptText|promptPreview|system|messages|input|request|text|content)$/i
const TOKEN_PATTERNS = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}\b/gi,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/gi,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gi,
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /\b(?:api[_-]?key|access[_-]?token|secret)[=:]\s*[^\s,;]+/gi,
]

let sensitiveEnv: string[] | undefined

function envSecrets(): string[] {
  if (sensitiveEnv) return sensitiveEnv
  sensitiveEnv = Object.entries(process.env)
    .filter(([key, value]) => Boolean(value) && value!.length > 7 && REDACT_KEYS.test(key))
    .map(([, value]) => value!)
  return sensitiveEnv
}

function redactString(value: string): string {
  if (envSecrets().some((secret) => value.includes(secret))) return "[redacted]"
  let next = value
  for (const pattern of TOKEN_PATTERNS) next = next.replace(pattern, "[redacted]")
  if (next.length > 8_000) next = next.slice(0, 8_000) + "...[truncated]"
  return next
}

export function redact(value: unknown, depth = 0, tokenUsage = false): unknown {
  if (depth > 4) return "[depth]"
  if (Array.isArray(value)) return value.slice(0, 50).map((entry) => redact(entry, depth + 1, tokenUsage))
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = REDACT_KEYS.test(key)
        ? "[redacted]"
        : PROMPT_KEYS.test(key) && !(tokenUsage && key === "input")
          ? "[redacted prompt]"
          : redact(entry, depth + 1, key === "tokens" || key === "usage")
    }
    return out
  }
  if (typeof value === "string") return redactString(value)
  return value
}

export type Logger = {
  file?: string
  debug: (kind: string, data?: Record<string, unknown>) => void
}

function errorCodeOf(data: Record<string, unknown>): string | undefined {
  if (typeof data.errorCode === "string" && data.errorCode) return data.errorCode
  const text = [data.error, data.message].filter((value): value is string => typeof value === "string").join(" ")
  return text.match(/\bE_[A-Z0-9_]+\b/)?.[0]
}

export function createLogger(file?: string): Logger {
  return {
    file,
    debug(kind, data = {}) {
      if (!file) return
      try {
        const safe = redact(data) as Record<string, unknown>
        const at = new Date().toISOString()
        const errorCode = errorCodeOf(safe)
        const level = errorCode || safe.status === "error" ? "error" : "info"
        appendJsonl(file, {
          ...safe,
          at,
          ts: at,
          time: at,
          level,
          event: kind,
          kind,
          ...(errorCode ? { errorCode } : {}),
        })
      } catch {
        return
      }
    },
  }
}
