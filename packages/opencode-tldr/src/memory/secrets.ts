export type SecretFinding = {
  kind: string
  index: number
}

type Pattern = { kind: string; pattern: RegExp }

// Constants are deliberately specific: a generic word like "token" is not a secret,
// while a high-entropy assignment or a provider key shape is.
const PATTERNS: Pattern[] = [
  { kind: "private_key", pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g },
  { kind: "anthropic_key", pattern: /sk-ant-[A-Za-z0-9_-]{20,}/g },
  { kind: "openai_key", pattern: /sk-(?!ant-)[A-Za-z0-9_-]{20,}/g },
  { kind: "github_token", pattern: /gh[pousr]_[A-Za-z0-9]{20,}/g },
  { kind: "google_api_key", pattern: /AIza[0-9A-Za-z_-]{30,}/g },
  { kind: "aws_access_key", pattern: /AKIA[0-9A-Z]{16}/g },
  { kind: "slack_token", pattern: /xox[baprs]-[A-Za-z0-9-]{10,}/g },
  { kind: "stripe_key", pattern: /sk_live_[A-Za-z0-9]{16,}/g },
  { kind: "jwt", pattern: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { kind: "authorization_header", pattern: /authorization\s*[:=]\s*(?:bearer|basic)\s+\S{8,}/gi },
  {
    kind: "credential_assignment",
    pattern: /(?:api[_-]?key|secret[_-]?key|access[_-]?token|client[_-]?secret|password|passwd)\s*[:=]\s*["']?[A-Za-z0-9_./+=-]{16,}/gi,
  },
]

export function scanSecrets(text: string): SecretFinding[] {
  const findings: SecretFinding[] = []
  for (const { kind, pattern } of PATTERNS) {
    pattern.lastIndex = 0
    for (const match of text.matchAll(pattern)) {
      findings.push({ kind, index: match.index ?? 0 })
    }
  }
  return findings.sort((a, b) => a.index - b.index)
}

export function hasSecret(text: string): boolean {
  return scanSecrets(text).length > 0
}

export function redactSecrets(text: string): string {
  let output = text
  for (const { kind, pattern } of PATTERNS) {
    pattern.lastIndex = 0
    output = output.replace(pattern, `[REDACTED:${kind}]`)
  }
  return output
}
