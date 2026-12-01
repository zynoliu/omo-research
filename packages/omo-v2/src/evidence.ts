import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import type { ArtifactSummary, CommandEvidence, Evidence, LedgerEntry, ModelRef, TaskRecord, VerificationCommand } from "./types"
import { fail } from "./errors"
import { canonicalJson, isoNow, randomId, sha256Bytes } from "./util/json"
import { readJson, writeJsonAtomic } from "./storage/atomic"
import type { Layout } from "./storage/layout"
import { ledgerDir, taskPath } from "./storage/layout"
import { relative } from "node:path"
import { realOrResolved, within } from "./util/paths"
import { guardShell } from "./shell"

export type LedgerInput = {
  planID?: string
  planItemID?: string
  attempt?: number
  taskID?: string
  promptDigest?: string
  model?: ModelRef
  verdict: "PASS" | "FAIL" | "BLOCKED"
  summary: string
  changedFiles?: string[]
  commands?: Array<{
    argv: string[]
    cwd?: string
    receiptID?: string
    envHash?: string
    exitCode: number
    output?: string
    outputSha256?: string
    startedAt?: string
    durationMs?: number
  }>
  artifacts?: string[]
  artifactSummaries?: Array<{ artifactID: string; summaryPath: string; sha256?: string; bytes?: number }>
  risks?: string[]
}

const HEX64 = /^[0-9a-f]{64}$/

function isProjectState(layout: Layout, rel: string): boolean {
  const rootRel = relative(layout.project, layout.root)
  const plansRel = relative(layout.project, layout.plans)
  return (
    rel === rootRel ||
    rel.startsWith(rootRel + "/") ||
    rel === plansRel ||
    rel.startsWith(plansRel + "/")
  )
}

function taskRecord(layout: Layout, taskID: string | undefined): TaskRecord | undefined {
  if (!taskID) return undefined
  return readJson<TaskRecord>(taskPath(layout, taskID))
}

function resolveArtifactPath(
  layout: Layout,
  summaryPath: string,
  extraRoot: string | undefined,
  mergedRoot: string | undefined,
): { path: string; rel: string } {
  const artifact = canonicalArtifact(layout, summaryPath, extraRoot)
  if (!existsSync(artifact.path) && extraRoot && mergedRoot && within(extraRoot, artifact.path)) {
    const rel = relative(extraRoot, artifact.path)
    const merged = realOrResolved(mergedRoot, rel)
    if (within(mergedRoot, merged) && existsSync(merged)) return { path: merged, rel: summaryPath }
  }
  return artifact
}

function canonicalArtifact(
  layout: Layout,
  summaryPath: string,
  extraRoot?: string,
): { path: string; rel: string } {
  const resolved = summaryPath.startsWith("/") ? summaryPath : join(layout.project, summaryPath)
  let path = realOrResolved(layout.project, resolved)
  if (extraRoot && !summaryPath.startsWith("/") && !existsSync(path)) {
    const fromWorktree = realOrResolved(extraRoot, summaryPath)
    if (within(extraRoot, fromWorktree)) path = fromWorktree
  }
  if (!within(layout.project, path)) {
    if (!extraRoot || !within(extraRoot, path))
      fail("E_EVIDENCE_MISSING", `artifact escapes project: ${summaryPath}`)
    if (within(join(extraRoot, ".omo"), path))
      fail("E_EVIDENCE_MISSING", `artifact cannot be worktree control state: ${summaryPath}`)
    return { path, rel: path }
  }
  const rel = relative(layout.project, path)
  if (isProjectState(layout, rel))
    fail("E_EVIDENCE_MISSING", `artifact cannot be plugin state or a plan/progress file: ${summaryPath}`)
  return { path, rel }
}

function nextAttempt(layout: Layout, slug: string, planItemID: string): number {
  let attempt = 1
  while (existsSync(join(ledgerDir(layout, slug), `${planItemID}.${attempt}.json`))) attempt += 1
  return attempt
}

function validateArtifacts(
  layout: Layout,
  summaries: LedgerInput["artifactSummaries"],
  extraRoot?: string,
  mergedRoot?: string,
): ArtifactSummary[] {
  return (summaries ?? []).map((artifact) => {
    const { path, rel } = resolveArtifactPath(layout, artifact.summaryPath, extraRoot, mergedRoot)
    if (!existsSync(path)) fail("E_EVIDENCE_MISSING", `artifact not found: ${artifact.summaryPath}`)
    const bytes = readFileSync(path)
    if (bytes.length === 0) fail("E_EVIDENCE_MISSING", `artifact is empty: ${artifact.summaryPath}`)
    const digest = sha256Bytes(bytes)
    if (artifact.sha256 !== undefined && artifact.sha256 !== digest)
      fail("E_EVIDENCE_MISSING", `artifact sha256 mismatch: ${artifact.summaryPath}`)
    if (artifact.bytes !== undefined && artifact.bytes !== bytes.length)
      fail("E_EVIDENCE_MISSING", `artifact bytes mismatch: ${artifact.summaryPath}`)
    return {
      artifactID: artifact.artifactID,
      sha256: digest,
      bytes: bytes.length,
      summaryPath: rel,
    }
  })
}

function validateCommands(
  layout: Layout,
  commands: LedgerInput["commands"],
  extraRoot?: string,
  verificationCommands?: VerificationCommand[],
): CommandEvidence[] {
  return (commands ?? []).map((command) => {
    if (command.argv.length === 0) fail("E_EVIDENCE_MISSING", "command argv must not be empty")
    const cwd = command.cwd
      ? command.cwd.startsWith("/")
        ? command.cwd
        : join(layout.project, command.cwd)
      : (extraRoot ?? layout.project)
    if (!within(layout.project, cwd) && !(extraRoot && within(extraRoot, cwd)))
      fail("E_EVIDENCE_MISSING", `command cwd escapes project: ${command.cwd}`)
    const policy = guardShell({
      command: command.argv.join(" "),
      root: layout.project,
      ...(extraRoot ? { worktree: extraRoot } : {}),
      workdir: cwd,
      profile: "verify",
      ...(verificationCommands ? { verificationCommands } : {}),
    })
    if (!policy.ok) fail("E_EVIDENCE_MISSING", `command is not replayable: ${policy.reason}`)
    if (!Number.isInteger(command.exitCode)) fail("E_EVIDENCE_MISSING", "command exitCode must be an integer")
    const outputSha = command.output !== undefined ? sha256Bytes(Buffer.from(command.output)) : command.outputSha256
    if (outputSha !== undefined && !HEX64.test(outputSha))
      fail("E_EVIDENCE_MISSING", "command outputSha256 must be a 64-character hex digest")
    if (command.envHash !== undefined && !HEX64.test(command.envHash))
      fail("E_EVIDENCE_MISSING", "command envHash must be a 64-character hex digest")
    if (command.receiptID !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(command.receiptID))
      fail("E_EVIDENCE_MISSING", `command receiptID is not a safe token: ${command.receiptID}`)
    if (command.envHash && !command.receiptID)
      fail("E_EVIDENCE_MISSING", "envHash requires a command_record receiptID")
    if (command.receiptID) {
      const receiptPath = join(layout.state, "commands", `${command.receiptID}.json`)
      if (!within(join(layout.state, "commands"), realOrResolved(layout.state, receiptPath)))
        fail("E_EVIDENCE_MISSING", `command receipt escapes command state: ${command.receiptID}`)
      const receipt = readJson<any>(receiptPath)
      if (!receipt) fail("E_EVIDENCE_MISSING", `command receipt not found: ${command.receiptID}`)
      if (receipt.receiptID !== command.receiptID)
        fail("E_EVIDENCE_MISSING", `command receipt identity mismatch: ${command.receiptID}`)
      if (canonicalJson(receipt.argv) !== canonicalJson(command.argv))
        fail("E_EVIDENCE_MISSING", `command receipt argv mismatch: ${command.receiptID}`)
      const recordedCwd = realOrResolved(layout.project, receipt.cwd)
      if (!within(layout.project, recordedCwd) && !(extraRoot && within(extraRoot, recordedCwd)))
        fail("E_EVIDENCE_MISSING", `command receipt cwd escapes project: ${command.receiptID}`)
      if (command.cwd !== undefined) {
        const claimedCwd = command.cwd.startsWith("/") ? command.cwd : join(layout.project, command.cwd)
        if (realOrResolved(layout.project, claimedCwd) !== recordedCwd)
          fail("E_EVIDENCE_MISSING", `command receipt cwd mismatch: ${command.receiptID}`)
      }
      if (command.envHash !== receipt.envHash)
        fail("E_EVIDENCE_MISSING", `command receipt envHash mismatch: ${command.receiptID}`)
      if (outputSha !== undefined && outputSha !== receipt.outputSha256)
        fail("E_EVIDENCE_MISSING", `command receipt output mismatch: ${command.receiptID}`)
      if (receipt.exitCode !== command.exitCode || receipt.timedOut === true)
        fail("E_EVIDENCE_MISSING", `command receipt exit mismatch: ${command.receiptID}`)
    }
    return {
      commandID: randomId("cmd"),
      argv: command.argv,
      cwd: within(layout.project, cwd) ? relative(layout.project, cwd) || "." : cwd,
      ...(command.receiptID ? { receiptID: command.receiptID } : {}),
      envHash: command.envHash ?? "",
      exitCode: command.exitCode,
      ...(command.outputSha256 || outputSha ? { outputSha256: outputSha } : {}),
      startedAt: command.startedAt ?? isoNow(),
      ...(command.durationMs !== undefined ? { durationMs: command.durationMs } : {}),
    }
  })
}

export function summarizeArtifacts(
  layout: Layout,
  summaries: LedgerInput["artifactSummaries"],
  extraRoot?: string,
  mergedRoot?: string,
): ArtifactSummary[] {
  return validateArtifacts(layout, summaries, extraRoot, mergedRoot)
}

export function summarizeCommands(
  layout: Layout,
  commands: LedgerInput["commands"],
  extraRoot?: string,
  verificationCommands?: VerificationCommand[],
): CommandEvidence[] {
  return validateCommands(layout, commands, extraRoot, verificationCommands)
}

export function appendLedger(
  layout: Layout,
  slug: string,
  input: LedgerInput,
  verificationCommands?: VerificationCommand[],
): LedgerEntry {
  const task = taskRecord(layout, input.taskID)
  const extraRoot = task?.worktree ? realOrResolved(layout.project, task.worktree) : undefined
  const mergedRoot = task?.worktreeMergedAt ? layout.project : undefined
  const artifacts = validateArtifacts(layout, input.artifactSummaries, extraRoot, mergedRoot)
  const commands = validateCommands(layout, input.commands, extraRoot, verificationCommands)
  const changedFiles = input.changedFiles ?? []
  if (changedFiles.length > 0 && artifacts.length > 0) {
    const matches = artifacts.some((artifact) => {
      let rel = artifact.summaryPath
      if (rel.startsWith("/")) {
        const absolute = realOrResolved(layout.project, rel)
        if (extraRoot && within(extraRoot, absolute)) rel = relative(extraRoot, absolute)
        else if (within(layout.project, absolute)) rel = relative(layout.project, absolute)
        else return false
      }
      return changedFiles.some((file) => rel === file || rel.endsWith(`/${file}`))
    })
    if (!matches)
      fail("E_EVIDENCE_MISSING", "at least one artifact summary must match a changedFile")
  }
  if (input.verdict === "PASS") {
    if (artifacts.length === 0) fail("E_EVIDENCE_MISSING", "PASS requires at least one non-empty artifact summary")
    if (commands.length === 0) fail("E_EVIDENCE_MISSING", "PASS requires at least one command with argv and exit code")
    const unrecorded = commands.find((command) => !command.receiptID || !command.envHash || !command.outputSha256)
    if (unrecorded)
      fail("E_EVIDENCE_MISSING", `PASS command must use command_record: ${unrecorded.argv.join(" ")}`)
    const failedCommand = commands.find((command) => command.exitCode !== 0)
    if (failedCommand) fail("E_EVIDENCE_MISSING", `PASS cannot cite a failing command: ${failedCommand.argv.join(" ")}`)
  }
  const now = isoNow()
  const entry: LedgerEntry = {
    schemaVersion: 1,
    id: randomId("ledger"),
    createdAt: now,
    updatedAt: now,
    ...(input.planID ? { planID: input.planID } : {}),
    ...(input.planItemID ? { planItemID: input.planItemID } : {}),
    attempt: input.attempt ?? (input.planItemID ? nextAttempt(layout, slug, input.planItemID) : 1),
    ...(input.taskID ? { taskID: input.taskID } : {}),
    ...(input.promptDigest ? { promptDigest: input.promptDigest } : {}),
    ...(input.model ? { model: input.model } : {}),
    verdict: input.verdict,
    summary: input.summary,
    evidence: {
      changedFiles: input.changedFiles ?? [],
      commands,
      artifacts: input.artifacts ?? [],
      artifactSummaries: artifacts,
      risks: input.risks ?? [],
      verdict: input.verdict,
    } satisfies Evidence,
  }
  writeJsonAtomic(join(ledgerDir(layout, slug), `${input.planItemID ?? "general"}.${entry.attempt}.json`), entry)
  return entry
}

export function listLedger(layout: Layout, slug: string): LedgerEntry[] {
  let names: string[] = []
  try {
    names = readdirSync(ledgerDir(layout, slug)).filter((name) => name.endsWith(".json"))
  } catch {
    return []
  }
  return names
    .map((name) => readJson<LedgerEntry>(join(ledgerDir(layout, slug), name)))
    .filter((entry): entry is LedgerEntry => Boolean(entry))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

export function findLedgerEntry(layout: Layout, slug: string, ledgerID: string): LedgerEntry | undefined {
  return listLedger(layout, slug).find((entry) => entry.id === ledgerID)
}

function assertStoredCommand(layout: Layout, entry: LedgerEntry, command: CommandEvidence, extraRoot?: string): void {
  if (!command.envHash || !command.receiptID || !command.outputSha256)
    fail("E_EVIDENCE_MISSING", `command evidence ${entry.id} is missing envHash/receiptID/outputSha256`)
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(command.receiptID))
    fail("E_EVIDENCE_MISSING", `command receiptID is not a safe token: ${command.receiptID}`)
  const receiptPath = join(layout.state, "commands", `${command.receiptID}.json`)
  if (!within(join(layout.state, "commands"), realOrResolved(layout.state, receiptPath)))
    fail("E_EVIDENCE_MISSING", `command receipt escapes command state: ${command.receiptID}`)
  const receipt = readJson<any>(receiptPath)
  if (!receipt) fail("E_EVIDENCE_MISSING", `command receipt not found: ${command.receiptID}`)
  if (receipt.receiptID !== command.receiptID)
    fail("E_EVIDENCE_MISSING", `command receipt identity mismatch: ${command.receiptID}`)
  if (canonicalJson(receipt.argv) !== canonicalJson(command.argv))
    fail("E_EVIDENCE_MISSING", `command receipt argv mismatch: ${command.receiptID}`)
  const receiptCwd = realOrResolved(layout.project, receipt.cwd)
  if (!within(layout.project, receiptCwd) && !(extraRoot && within(extraRoot, receiptCwd)))
    fail("E_EVIDENCE_MISSING", `command receipt cwd escapes project: ${command.receiptID}`)
  if (command.cwd !== undefined) {
    const claimed = command.cwd.startsWith("/") ? command.cwd : join(layout.project, command.cwd)
    if (realOrResolved(layout.project, claimed) !== receiptCwd)
      fail("E_EVIDENCE_MISSING", `command receipt cwd mismatch: ${command.receiptID}`)
  }
  if (command.envHash !== receipt.envHash)
    fail("E_EVIDENCE_MISSING", `command receipt envHash mismatch: ${command.receiptID}`)
  if (command.outputSha256 !== receipt.outputSha256)
    fail("E_EVIDENCE_MISSING", `command receipt output mismatch: ${command.receiptID}`)
  if (receipt.exitCode !== command.exitCode || receipt.timedOut === true)
    fail("E_EVIDENCE_MISSING", `command receipt exit mismatch: ${command.receiptID}`)
}

export function assertReplayableEvidence(layout: Layout, entry: LedgerEntry): void {
  const task = taskRecord(layout, entry.taskID)
  const extraRoot = task?.worktree ? realOrResolved(layout.project, task.worktree) : undefined
  const mergedRoot = task?.worktreeMergedAt ? layout.project : undefined
  if (entry.verdict !== "PASS") fail("E_EVIDENCE_MISSING", `evidence ${entry.id} is ${entry.verdict}, not PASS`)
  if (entry.evidence.artifactSummaries.length === 0)
    fail("E_EVIDENCE_MISSING", `evidence ${entry.id} has no artifact summary`)
  if (entry.evidence.commands.length === 0)
    fail("E_EVIDENCE_MISSING", `evidence ${entry.id} has no replayable command`)
  const failed = entry.evidence.commands.find((command) => command.exitCode !== 0)
  if (failed) fail("E_EVIDENCE_MISSING", `evidence ${entry.id} cites a failing command`)
  for (const command of entry.evidence.commands) assertStoredCommand(layout, entry, command, extraRoot)
  validateArtifacts(
    layout,
    entry.evidence.artifactSummaries.map((artifact) => ({
      artifactID: artifact.artifactID,
      summaryPath: artifact.summaryPath,
      sha256: artifact.sha256,
      bytes: artifact.bytes,
    })),
    extraRoot,
    mergedRoot,
  )
}

export function assertDoneEvidence(
  layout: Layout,
  plan: { id: string; slug: string },
  itemID: string,
  evidenceID: string | undefined,
): LedgerEntry {
  if (!evidenceID) fail("E_EVIDENCE_MISSING", `item ${itemID} cannot be done without an evidenceID`)
  const entry = findLedgerEntry(layout, plan.slug, evidenceID)
  if (!entry) fail("E_EVIDENCE_MISSING", `evidence ${evidenceID} not found for plan ${plan.id}`)
  if (entry.planID !== plan.id) fail("E_EVIDENCE_MISSING", `evidence ${evidenceID} belongs to plan ${entry.planID ?? "(none)"}`)
  if (entry.planItemID !== itemID)
    fail("E_EVIDENCE_MISSING", `evidence ${evidenceID} belongs to item ${entry.planItemID ?? "(none)"}`)
  assertReplayableEvidence(layout, entry)
  return entry
}

export type NoFalseSuccessFinding = {
  ledgerID: string
  reason: string
}

export function replayLedger(layout: Layout, slug: string): { ok: boolean; checked: number; findings: NoFalseSuccessFinding[] } {
  const findings: NoFalseSuccessFinding[] = []
  const entries = listLedger(layout, slug)
  for (const entry of entries) {
    if (entry.verdict !== "PASS") continue
    if (entry.evidence.artifactSummaries.length === 0)
      findings.push({ ledgerID: entry.id, reason: "PASS has no artifact summary" })
    if (entry.evidence.commands.length === 0)
      findings.push({ ledgerID: entry.id, reason: "PASS has no replayable command" })
    for (const summary of entry.evidence.artifactSummaries) {
      let artifact: { path: string; rel: string }
      try {
        const task = taskRecord(layout, entry.taskID)
        artifact = resolveArtifactPath(
          layout,
          summary.summaryPath,
          task?.worktree ? realOrResolved(layout.project, task.worktree) : undefined,
          task?.worktreeMergedAt ? layout.project : undefined,
        )
      } catch (error) {
        findings.push({ ledgerID: entry.id, reason: String((error as Error).message) })
        continue
      }
      if (!existsSync(artifact.path)) {
        findings.push({ ledgerID: entry.id, reason: `artifact missing: ${summary.summaryPath}` })
        continue
      }
      const bytes = readFileSync(artifact.path)
      if (bytes.length === 0) findings.push({ ledgerID: entry.id, reason: `artifact empty: ${summary.summaryPath}` })
      if (sha256Bytes(bytes) !== summary.sha256)
        findings.push({ ledgerID: entry.id, reason: `artifact hash mismatch: ${summary.summaryPath}` })
    }
    const task = taskRecord(layout, entry.taskID)
    const extraRoot = task?.worktree ? realOrResolved(layout.project, task.worktree) : undefined
    for (const command of entry.evidence.commands) {
      if (command.argv.length === 0) findings.push({ ledgerID: entry.id, reason: "empty argv" })
      if (command.exitCode !== 0)
        findings.push({ ledgerID: entry.id, reason: `PASS cites failing command ${command.argv.join(" ")}` })
      try {
        assertStoredCommand(layout, entry, command, extraRoot)
      } catch (error) {
        findings.push({ ledgerID: entry.id, reason: String((error as Error).message) })
      }
    }
  }
  return { ok: findings.length === 0, checked: entries.length, findings }
}
