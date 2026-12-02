export const NO_PLAN = "No plan. Run /plan."
export const NO_LEDGER = "No evidence yet."
export const NO_ARTIFACTS = "No artifacts."
export const RPC_UNAVAILABLE = "omo-v2 RPC unavailable: "
export const NO_SESSION = "Open a session first, then run this command."

const MAX_ROWS = 40

type PlanDetail = {
  plan?: { id?: string; title?: string; slug?: string; status?: string; objective?: string } | null
  planHash?: string | null
  progress?: { status?: string; items?: Record<string, { status?: string; attempts?: number; evidenceIDs?: string[] }> } | null
  boulder?: { status?: string; currentItemID?: string | null; resumeRequired?: boolean } | null
  items?: Array<{ id?: string; title?: string; status?: string; attempts?: number; evidenceIDs?: string[]; gates?: { overall?: string } | null }>
  ledgerCount?: number
}

export function planLines(detail: PlanDetail | null | undefined): string[] {
  if (!detail?.plan) return [NO_PLAN]
  const plan = detail.plan
  const items = detail.items ?? []
  const counts = items.reduce<Record<string, number>>((acc, item) => {
    const status = item.status ?? "pending"
    acc[status] = (acc[status] ?? 0) + 1
    return acc
  }, {})
  const lines = [
    `Plan ${plan.id ?? "?"}  ${plan.title ?? ""}`,
    `slug=${plan.slug ?? "?"} status=${detail.progress?.status ?? plan.status ?? "?"} hash=${(detail.planHash ?? "").slice(0, 16)}`,
    `boulder=${detail.boulder?.status ?? "none"} current=${detail.boulder?.currentItemID ?? "none"} resumeRequired=${detail.boulder?.resumeRequired ?? false}`,
    `items=${items.length} done=${counts.done ?? 0} failed=${counts.failed ?? 0} blocked=${counts.blocked ?? 0} pending=${counts.pending ?? 0} ledger=${detail.ledgerCount ?? 0}`,
  ]
  if (items.length === 0) lines.push("No items.")
  for (const item of items.slice(0, MAX_ROWS)) {
    const progress = item.status ?? detail.progress?.items?.[item.id ?? ""]?.status ?? "pending"
    const attempts = item.attempts ?? detail.progress?.items?.[item.id ?? ""]?.attempts ?? 0
    const gates = item.gates?.overall ?? "MISSING"
    lines.push(`* ${item.id ?? "?"} [${progress}] ${item.title ?? ""} attempts=${attempts} gates=${gates}`)
  }
  if (items.length > MAX_ROWS) lines.push(`... ${items.length - MAX_ROWS} more items`)
  return lines
}

type LedgerEntry = {
  id?: string
  planItemID?: string | null
  attempt?: number
  verdict?: string
  summary?: unknown
  createdAt?: string
  commands?: Array<{ argv?: string[]; cwd?: string; exitCode?: number; envHash?: string; receiptID?: string }>
  artifactSummaries?: Array<{ artifactID?: string; summaryPath?: string; bytes?: number; sha256?: string }>
}

export function ledgerLines(data: { entries?: LedgerEntry[] } | null | undefined): string[] {
  const entries = data?.entries ?? []
  if (entries.length === 0) return [NO_LEDGER]
  const lines: string[] = [`${entries.length} entries`]
  for (const entry of entries.slice(0, MAX_ROWS)) {
    lines.push(`* ${entry.id ?? "?"} item=${entry.planItemID ?? "-"} attempt=${entry.attempt ?? 0} ${entry.verdict ?? "?"} ${String(entry.summary ?? "")}`)
    for (const command of entry.commands ?? []) {
      lines.push(`  $ ${(command.argv ?? []).join(" ")}  cwd=${command.cwd ?? "."} exit=${command.exitCode ?? "?"} env=${(command.envHash ?? "").slice(0, 8)} receipt=${(command.receiptID ?? "-").slice(0, 12)}`)
    }
    for (const artifact of entry.artifactSummaries ?? []) {
      lines.push(`  + ${artifact.summaryPath ?? artifact.artifactID ?? "?"} bytes=${artifact.bytes ?? "?"} sha=${(artifact.sha256 ?? "").slice(0, 8)}`)
    }
  }
  if (entries.length > MAX_ROWS) lines.push(`... ${entries.length - MAX_ROWS} more entries`)
  return lines
}

type ArtifactRow = {
  artifactID?: string
  summaryPath?: string
  kind?: string
  bytes?: number
  sha256?: string
  exists?: boolean
  expiresAt?: string
  preview?: string
  previewTruncated?: boolean
}

export function artifactLines(data: { artifacts?: ArtifactRow[] } | null | undefined): string[] {
  const artifacts = data?.artifacts ?? []
  if (artifacts.length === 0) return [NO_ARTIFACTS]
  const lines: string[] = [`${artifacts.length} artifacts`]
  for (const artifact of artifacts.slice(0, MAX_ROWS)) {
    const path = artifact.summaryPath ?? artifact.artifactID ?? "?"
    const missing = artifact.exists === false ? " MISSING" : ""
    lines.push(`* ${path} kind=${artifact.kind ?? "file"} bytes=${artifact.bytes ?? "?"} sha=${(artifact.sha256 ?? "").slice(0, 8)} exists=${artifact.exists !== false}${missing}`)
    if (artifact.preview) {
      const first = artifact.preview.split("\n").slice(0, 3).join(" | ")
      lines.push(`  ${first.slice(0, 160)}${artifact.previewTruncated ? " ..." : ""}`)
    }
  }
  if (artifacts.length > MAX_ROWS) lines.push(`... ${artifacts.length - MAX_ROWS} more artifacts`)
  return lines
}
