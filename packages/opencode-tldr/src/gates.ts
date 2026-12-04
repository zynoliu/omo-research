import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join, relative } from "node:path"
import type { Layout } from "./storage/layout"
import { ledgerDir, taskPath } from "./storage/layout"
import type { ArtifactSummary, CommandEvidence, TaskRecord, VerificationCommand } from "./types"
import type { LoadedPlan } from "./plan"
import type { HostContextLike } from "./host-types"
import type { Logger } from "./log"
import { fail } from "./errors"
import { findLedgerEntry, listLedger, summarizeArtifacts, summarizeCommands } from "./evidence"
import { createWorktree, removeWorktree, snapshotWorktree, worktreeStatus } from "./worktree"
import { readJson, writeJsonAtomic } from "./storage/atomic"
import { isoNow, randomId, sha256Bytes } from "./util/json"
import { realOrResolved, within } from "./util/paths"
import { guardShell } from "./shell"

export const GATE_IDS = ["plan_reread", "auto_verify", "manual_qa", "adversarial_qa", "cleanup"] as const
export type GateID = (typeof GATE_IDS)[number]
export type GateVerdict = "PASS" | "FAIL"
export type GateStatus = "PASS" | "FAIL" | "MISSING"

export type GateInput = {
  planID: string
  planItemID: string
  gate: GateID
  verdict: GateVerdict
  summary: string
  taskID?: string
  surface?: string
  steps?: string[]
  artifacts?: Array<{ artifactID: string; summaryPath: string }>
  commands?: Array<{ argv: string[]; exitCode: number; cwd?: string }>
  reproduction?: { expected: string; observed: string; argv?: string[] }
  cleanup?: {
    processes: string[]
    ports: number[]
    worktrees: string[]
    tempFiles: string[]
    dirtyWorktrees?: string[]
    retained?: boolean
  }
  replay?: { ledgerID: string; commandIndex: number; replayID: string }
}

export type GateRecord = {
  schemaVersion: 1
  id: string
  at: string
  planID: string
  planItemID: string
  gate: GateID
  verdict: GateVerdict
  summary: string
  taskID?: string
  evidence: {
    artifacts: ArtifactSummary[]
    commands: CommandEvidence[]
    surface?: string
    steps?: string[]
    reproduction?: GateInput["reproduction"]
    cleanup?: GateInput["cleanup"]
  }
  replay?: GateInput["replay"]
}

export type ReplayRecord = {
  schemaVersion: 1
  id: string
  at: string
  planID: string
  planItemID?: string
  ledgerID: string
  commandIndex: number
  argv: string[]
  cwd: string
  expectedExitCode: number
  exitCode: number
  ok: boolean
  timedOut: boolean
  durationMs: number
  stdoutSha256: string
  stderrSha256: string
  outputPath: string
  replayWorktree: string
  removed: boolean
  retained: boolean
  dirty: boolean
}

export type GateCheck = {
  gate: GateID
  status: GateStatus
  source: "auto" | "record"
  detail: string
  recordID?: string
  evidence?: unknown
}

export type GateStatusReport = {
  planID: string
  planItemID: string
  gates: GateCheck[]
  replay: { checked: number; failed: number; records: ReplayRecord[] }
  overall: GateStatus
}

function gatesDir(layout: Layout, slug: string): string {
  return join(ledgerDir(layout, slug), "gates")
}

function taskRoot(layout: Layout, taskID: string | undefined): { worktree?: string; merged: boolean; task?: TaskRecord } {
  if (!taskID) return { merged: false }
  const task = readJson<TaskRecord>(taskPath(layout, taskID))
  return {
    task,
    worktree: task?.worktree ? realOrResolved(layout.project, task.worktree) : undefined,
    merged: Boolean(task?.worktreeMergedAt),
  }
}

function validateGate(input: GateInput, artifacts: ArtifactSummary[], commands: CommandEvidence[]): void {
  if (!input.summary.trim()) fail("E_GATE_FAILED", "gate summary must not be empty")
  if (input.gate === "manual_qa") {
    if (!input.surface?.trim()) fail("E_GATE_FAILED", "manual_qa requires a real surface name")
    if (!input.steps || input.steps.length === 0) fail("E_GATE_FAILED", "manual_qa requires at least one step")
    if (artifacts.length === 0 && commands.length === 0)
      fail("E_GATE_FAILED", "manual_qa requires an artifact or a real command log")
  }
  if (input.gate === "adversarial_qa") {
    if (!input.reproduction?.expected?.trim() || !input.reproduction?.observed?.trim())
      fail("E_GATE_FAILED", "adversarial_qa requires expected and observed reproduction text")
    if (artifacts.length === 0 && commands.length === 0)
      fail("E_GATE_FAILED", "adversarial_qa requires an artifact or a reproduction command")
  }
  if (input.gate === "auto_verify") {
    if (input.verdict === "PASS" && (commands.length === 0 || commands.some((command) => command.exitCode !== 0)))
      fail("E_GATE_FAILED", "auto_verify PASS requires commands with exitCode 0")
  }
  if (input.gate === "cleanup") {
    if (!input.cleanup) fail("E_GATE_FAILED", "cleanup requires a cleanup receipt")
    for (const key of ["processes", "ports", "worktrees", "tempFiles"] as const) {
      if (!Array.isArray(input.cleanup[key])) fail("E_GATE_FAILED", `cleanup.${key} must be an array`)
    }
  }
}

export function appendGateRecord(layout: Layout, slug: string, input: GateInput): GateRecord {
  const latest = listLedger(layout, slug)
    .filter((entry) => entry.planItemID === input.planItemID)
    .at(-1)
  const latestTask = latest?.taskID ? taskRoot(layout, latest.taskID).task : undefined
  if (latestTask?.worktree && (input.gate === "manual_qa" || input.gate === "adversarial_qa")) {
    if (input.taskID !== latestTask.id)
      fail("E_GATE_FAILED", `${input.gate} must cite taskID ${latestTask.id}`)
  }
  const roots = taskRoot(layout, input.taskID)
  const artifacts = summarizeArtifacts(layout, input.artifacts ?? [], roots.worktree, roots.merged ? layout.project : undefined)
  const commands = summarizeCommands(layout, input.commands ?? [], roots.worktree)
  if (latestTask?.worktree && (input.gate === "manual_qa" || input.gate === "adversarial_qa")) {
    const inWorktree = (candidate: string) => {
      const absolute = isAbsolute(candidate) ? candidate : join(layout.project, candidate)
      return Boolean(roots.worktree) && within(roots.worktree as string, realOrResolved(layout.project, absolute))
    }
    const hasWorktreeArtifact = artifacts.some((artifact) => inWorktree(artifact.summaryPath))
    const hasWorktreeCommand = commands.some((command) => inWorktree(command.cwd))
    if (!hasWorktreeArtifact && !hasWorktreeCommand)
      fail("E_GATE_FAILED", `${input.gate} evidence must be inside the task worktree ${roots.worktree}`)
  }
  validateGate(input, artifacts, commands)
  const record: GateRecord = {
    schemaVersion: 1,
    id: randomId("gate"),
    at: isoNow(),
    planID: input.planID,
    planItemID: input.planItemID,
    gate: input.gate,
    verdict: input.verdict,
    summary: input.summary,
    ...(input.taskID ? { taskID: input.taskID } : {}),
    evidence: {
      artifacts,
      commands,
      ...(input.surface ? { surface: input.surface } : {}),
      ...(input.steps ? { steps: input.steps } : {}),
      ...(input.reproduction ? { reproduction: input.reproduction } : {}),
      ...(input.cleanup ? { cleanup: input.cleanup } : {}),
    },
    ...(input.replay ? { replay: input.replay } : {}),
  }
  const dir = gatesDir(layout, slug)
  mkdirSync(dir, { recursive: true })
  writeJsonAtomic(join(dir, `gate-${input.gate}-${record.id}.json`), record)
  return record
}

export function listGateRecords(layout: Layout, slug: string, planItemID?: string): GateRecord[] {
  let names: string[] = []
  try {
    names = readdirSync(gatesDir(layout, slug)).filter((name) => name.startsWith("gate-") && name.endsWith(".json"))
  } catch {
    return []
  }
  return names
    .map((name) => readJson<GateRecord>(join(gatesDir(layout, slug), name)))
    .filter((record): record is GateRecord => Boolean(record))
    .filter((record) => !planItemID || record.planItemID === planItemID)
    .sort((a, b) => a.at.localeCompare(b.at))
}

export function listReplayRecords(layout: Layout, slug: string, planItemID?: string): ReplayRecord[] {
  let names: string[] = []
  try {
    names = readdirSync(gatesDir(layout, slug)).filter((name) => name.startsWith("replay-") && name.endsWith(".json"))
  } catch {
    return []
  }
  return names
    .map((name) => readJson<ReplayRecord>(join(gatesDir(layout, slug), name)))
    .filter((record): record is ReplayRecord => Boolean(record))
    .filter((record) => !planItemID || record.planItemID === planItemID)
    .sort((a, b) => a.at.localeCompare(b.at))
}

function appendReplayRecord(layout: Layout, slug: string, record: ReplayRecord): void {
  const dir = gatesDir(layout, slug)
  mkdirSync(dir, { recursive: true })
  writeJsonAtomic(join(dir, `replay-${record.id}.json`), record)
}

function latestFor(records: GateRecord[], gate: GateID): GateRecord | undefined {
  return records.filter((record) => record.gate === gate).at(-1)
}

export function gateStatus(layout: Layout, plan: LoadedPlan, planItemID: string, slug = plan.meta.slug): GateStatusReport {
  const item = plan.meta.items.find((entry) => entry.id === planItemID)
  const records = listGateRecords(layout, slug, planItemID)
  const checks: GateCheck[] = []

  checks.push(
    item
      ? {
          gate: "plan_reread",
          status: "PASS",
          source: "auto",
          detail: `plan ${plan.meta.id} item ${planItemID} present`,
          evidence: { planHash: plan.hash, acceptance: item.acceptance, constraints: plan.meta.constraints },
        }
      : { gate: "plan_reread", status: "FAIL", source: "auto", detail: `item ${planItemID} is not in the plan` },
  )

  const ledgers = listLedger(layout, slug).filter((entry) => entry.planItemID === planItemID)
  const latest = ledgers.at(-1)
  checks.push(
    latest
      ? {
          gate: "auto_verify",
          status:
            latest.verdict === "PASS" &&
            latest.evidence.commands.length > 0 &&
            latest.evidence.commands.every((command) => command.exitCode === 0)
              ? "PASS"
              : "FAIL",
          source: "auto",
          detail: `latest ledger ${latest.id} is ${latest.verdict}`,
          evidence: { ledgerID: latest.id, commands: latest.evidence.commands },
        }
      : { gate: "auto_verify", status: "MISSING", source: "auto", detail: "no ledger entry for the item" },
  )

  for (const gate of ["manual_qa", "adversarial_qa"] as const) {
    const record = latestFor(records, gate)
    checks.push(
      record
        ? {
            gate,
            status: record.verdict,
            source: "record",
            detail: record.summary,
            recordID: record.id,
            evidence: record.evidence,
          }
        : { gate, status: "MISSING", source: "record", detail: `no ${gate} gate record` },
    )
  }

  const cleanupRecord = latestFor(records, "cleanup")
  if (cleanupRecord) {
    checks.push({
      gate: "cleanup",
      status: cleanupRecord.verdict,
      source: "record",
      detail: cleanupRecord.summary,
      recordID: cleanupRecord.id,
      evidence: cleanupRecord.evidence,
    })
  } else {
    const task = latest?.taskID ? taskRoot(layout, latest.taskID).task : undefined
    const taskWithWorktree = task?.worktree ? taskRoot(layout, latest?.taskID) : undefined
    let status: GateStatus = "PASS"
    let detail = "no task worktree resources"
    if (taskWithWorktree?.worktree) {
      const removed = Boolean(task?.worktreeRemovedAt)
      const dirtySnapshot = join(layout.state, "worktrees", `${task?.id}.dirty.json`)
      const preMerge = join(layout.state, "worktrees", `${task?.id}.pre-merge.json`)
      const dirtyRetained = existsSync(dirtySnapshot) || existsSync(preMerge)
      if (removed) detail = "worktree removed"
      else if (dirtyRetained) detail = "worktree retained with a dirty or pre-merge snapshot"
      else if (task?.worktreeMergedAt) {
        status = "FAIL"
        detail = "worktree merged but still exists without cleanup receipt or dirty snapshot"
      } else {
        status = "FAIL"
        detail = "worktree still exists without merge/cleanup receipt"
      }
    }
    checks.push({ gate: "cleanup", status, source: "auto", detail })
  }

  const replay = listReplayRecords(layout, slug, planItemID)
  const failedReplay = replay.filter((record) => !record.ok)
  const statuses = checks.map((check) => check.status)
  const overall: GateStatus = statuses.some((status) => status === "FAIL") || failedReplay.length > 0
    ? "FAIL"
    : statuses.some((status) => status === "MISSING")
      ? "MISSING"
      : "PASS"
  return {
    planID: plan.meta.id,
    planItemID,
    gates: checks,
    replay: { checked: replay.length, failed: failedReplay.length, records: replay },
    overall,
  }
}

export function assertGatesPass(layout: Layout, plan: LoadedPlan, planItemID: string, slug = plan.meta.slug): GateStatusReport {
  const report = gateStatus(layout, plan, planItemID, slug)
  if (report.overall !== "PASS") {
    const summary = report.gates.map((gate) => `${gate.gate}:${gate.status}`).join(", ")
    fail("E_GATE_FAILED", `gates are not PASS for ${planItemID}: ${summary}`, { details: report })
  }
  if (report.replay.checked === 0)
    fail("E_GATE_FAILED", `no gate replay for ${planItemID}; replay a recorded ledger argv first`, { details: report })
  if (report.replay.failed > 0)
    fail("E_GATE_FAILED", `gate replay failed for ${planItemID}; PASS cannot be preserved`, { details: report })
  return report
}

export type ReplayDeps = {
  ctx: HostContextLike
  layout: Layout
  log: Logger
  store: { read: (taskID: string) => TaskRecord | undefined }
  verificationCommands?: VerificationCommand[]
}

function replayCwd(layout: Layout, commandCwd: string | undefined, task: TaskRecord | undefined, replayRoot: string): string {
  if (!commandCwd || commandCwd === ".") return replayRoot
  const absolute = commandCwd.startsWith("/") ? commandCwd : join(layout.project, commandCwd)
  const worktree = task?.worktree ? realOrResolved(layout.project, task.worktree) : undefined
  if (worktree && within(worktree, absolute)) return join(replayRoot, relative(worktree, absolute))
  if (within(layout.project, absolute)) return join(replayRoot, relative(layout.project, absolute))
  fail("E_REPLAY_FAILED", `recorded command cwd is outside the project/worktree: ${commandCwd}`)
}

function findInPath(bin: string): string | undefined {
  const probe = Bun.spawnSync(["which", bin], { stdout: "pipe", stderr: "ignore" })
  if (probe.exitCode !== 0) return undefined
  const out = new TextDecoder().decode(probe.stdout).trim()
  return out || undefined
}

function noNetworkCommand(argv: string[]): string[] {
  if (process.platform === "darwin") {
    if (!existsSync("/usr/bin/sandbox-exec"))
      fail("E_REPLAY_FAILED", "no no-network sandbox is available; refusing to replay without one")
    return [
      "/usr/bin/sandbox-exec",
      "-p",
      '(version 1)(allow default)(deny network*)(allow network* (local ip "localhost:*"))(allow network* (remote ip "localhost:*"))',
      "--",
      ...argv,
    ]
  }
  if (process.platform === "linux") {
    const unshare = findInPath("unshare")
    if (unshare) return [unshare, "--net", "--map-root-user", "--", ...argv]
    const bwrap = findInPath("bwrap")
    if (bwrap) return [bwrap, "--unshare-net", "--bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", ...argv]
    fail("E_REPLAY_FAILED", "no no-network sandbox is available on Linux (install util-linux unshare or bubblewrap bwrap)")
  }
  fail("E_REPLAY_FAILED", `no no-network sandbox is available on platform ${process.platform}`)
}

async function runNoNetwork(argv: string[], cwd: string, timeoutMs = 30_000) {
  const sandbox = noNetworkCommand(argv)
  const started = Date.now()
  const proc = Bun.spawn(sandbox, {
    cwd,
    env: { ...(process.env as Record<string, string>), OMO_GATE_REPLAY: "1", OMO_GATE_NO_NETWORK: "1" },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    proc.kill()
  }, timeoutMs)
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  clearTimeout(timer)
  return { argv: sandbox, stdout, stderr, exitCode, timedOut, durationMs: Date.now() - started }
}

async function prepareReplayWorkspace(
  deps: ReplayDeps,
  task: TaskRecord | undefined,
): Promise<{ replayRoot: string; mode: "host" | "git" | "inplace" }> {
  try {
    const replayRoot = await createWorktree(deps, randomId("replay"))
    return { replayRoot, mode: "host" }
  } catch (hostError) {
    deps.log.debug("gate.replay.worktree.host_fallback", { error: String(hostError) })
  }

  const stage = mkdtempSync(join(tmpdir(), "tldr-replay-"))
  const gitAdd = Bun.spawnSync(["git", "-C", deps.layout.project, "worktree", "add", "--detach", stage, "HEAD"], {
    stdout: "pipe",
    stderr: "pipe",
  })
  if (gitAdd.exitCode === 0) {
    return { replayRoot: stage, mode: "git" }
  }
  rmSync(stage, { recursive: true, force: true })

  const fallbackDir = task?.worktree && existsSync(task.worktree) ? task.worktree : deps.layout.project
  return { replayRoot: fallbackDir, mode: "inplace" }
}

function hydrateNodeModules(
  layout: Layout,
  task: TaskRecord | undefined,
  replayRoot: string,
  cwd: string,
): Array<() => void> {
  const cleanups: Array<() => void> = []
  const sourceRoot = task?.worktree && existsSync(task.worktree) ? task.worktree : layout.project
  const dirs = new Set<string>([replayRoot, cwd])
  try {
    for (const entry of readdirSync(sourceRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (entry.name === ".git" || entry.name === ".tldr" || entry.name === "node_modules") continue
      if (existsSync(join(sourceRoot, entry.name, "node_modules"))) {
        dirs.add(join(replayRoot, entry.name))
      }
    }
  } catch {
    // ignore readdir errors
  }
  for (const targetDir of dirs) {
    const rel = relative(replayRoot, targetDir)
    const sourceMods = rel ? join(sourceRoot, rel, "node_modules") : join(sourceRoot, "node_modules")
    const targetMods = join(targetDir, "node_modules")
    if (existsSync(sourceMods) && !existsSync(targetMods)) {
      mkdirSync(targetDir, { recursive: true })
      symlinkSync(sourceMods, targetMods, "dir")
      cleanups.push(() => {
        try {
          unlinkSync(targetMods)
        } catch {
          // ignore cleanup errors
        }
      })
    }
  }
  return cleanups
}

export async function replayLedgerCommand(
  deps: ReplayDeps,
  input: { plan: LoadedPlan; ledgerID: string; commandIndex: number },
): Promise<ReplayRecord> {
  const entry = findLedgerEntry(deps.layout, input.plan.meta.slug, input.ledgerID)
  if (!entry) fail("E_REPLAY_FAILED", `ledger entry not found: ${input.ledgerID}`)
  const command = entry.evidence.commands[input.commandIndex]
  if (!command) fail("E_REPLAY_FAILED", `command index ${input.commandIndex} is not in ledger ${input.ledgerID}`)
  if (command.argv.length === 0) fail("E_REPLAY_FAILED", "recorded command has an empty argv")
  const task = entry.taskID ? deps.store.read(entry.taskID) : undefined
  const commandPolicy = guardShell({
    command: command.argv.join(" "),
    root: deps.layout.project,
    ...(task?.worktree ? { worktree: realOrResolved(deps.layout.project, task.worktree) } : {}),
    profile: "write",
    ...(deps.verificationCommands ? { verificationCommands: deps.verificationCommands } : {}),
  })
  if (!commandPolicy.ok) fail("E_REPLAY_FAILED", `recorded command is not replayable: ${commandPolicy.reason}`)
  const { replayRoot, mode } = await prepareReplayWorkspace(deps, task)
  const cwd = replayCwd(deps.layout, command.cwd, task, replayRoot)
  const cleanups = mode === "inplace" ? [] : hydrateNodeModules(deps.layout, task, replayRoot, cwd)
  let run: Awaited<ReturnType<typeof runNoNetwork>>
  try {
    run = await runNoNetwork(command.argv, cwd)
  } finally {
    for (const cleanup of cleanups) cleanup()
  }
  const id = randomId("replay")
  const outputPath = join(gatesDir(deps.layout, input.plan.meta.slug), `replay-${id}.output.json`)
  mkdirSync(dirname(outputPath), { recursive: true })
  writeJsonAtomic(outputPath, {
    at: isoNow(),
    argv: run.argv,
    cwd,
    stdout: run.stdout,
    stderr: run.stderr,
    exitCode: run.exitCode,
    timedOut: run.timedOut,
  })
  let removed = false
  let retained = false
  let dirty = false
  if (mode === "inplace") {
    retained = true
  } else {
    const status = await worktreeStatus(replayRoot)
    dirty = status.dirty
    if (status.dirty) {
      snapshotWorktree(deps.layout, `replay-${id}`, replayRoot, status, ".replay")
      retained = true
    } else if (mode === "host") {
      const cleanup = await removeWorktree(deps, replayRoot)
      removed = cleanup.removed
      retained = !cleanup.removed
    } else {
      const rmRes = Bun.spawnSync(["git", "-C", deps.layout.project, "worktree", "remove", "--force", replayRoot], {
        stdout: "ignore",
        stderr: "ignore",
      })
      rmSync(replayRoot, { recursive: true, force: true })
      removed = rmRes.exitCode === 0
      retained = !removed
    }
  }
  const record: ReplayRecord = {
    schemaVersion: 1,
    id,
    at: isoNow(),
    planID: input.plan.meta.id,
    ...(entry.planItemID ? { planItemID: entry.planItemID } : {}),
    ledgerID: entry.id,
    commandIndex: input.commandIndex,
    argv: command.argv,
    cwd,
    expectedExitCode: command.exitCode,
    exitCode: run.exitCode,
    ok: !run.timedOut && run.exitCode === command.exitCode,
    timedOut: run.timedOut,
    durationMs: run.durationMs,
    stdoutSha256: sha256Bytes(Buffer.from(run.stdout)),
    stderrSha256: sha256Bytes(Buffer.from(run.stderr)),
    outputPath,
    replayWorktree: replayRoot,
    removed,
    retained,
    dirty,
  }
  appendReplayRecord(deps.layout, input.plan.meta.slug, record)
  deps.log.debug("gate.replay", { ledgerID: entry.id, commandIndex: input.commandIndex, ok: record.ok, replayID: id })
  return record
}
