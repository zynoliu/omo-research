import { join } from "node:path"
import type { PluginConfig, VerificationCommand } from "./types"
import type { Layout } from "./storage/layout"
import { fail } from "./errors"
import { guardShell } from "./shell"
import { canonicalRoot, realOrResolved, within } from "./util/paths"
import { isoNow, randomId, sha256, canonicalJson } from "./util/json"
import { writeJsonAtomic } from "./storage/atomic"

const ENV_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "SHELL",
  "USER",
  "LOGNAME",
] as const

export type RecordCommandInput = {
  argv: string[]
  cwd?: string
  taskID?: string
  timeoutMs?: number
}

export type RecordedCommand = {
  schemaVersion: 1
  receiptID: string
  argv: string[]
  cwd: string
  envHash: string
  exitCode: number
  outputSha256: string
  outputBytes: number
  stdout: string
  stderr: string
  startedAt: string
  durationMs: number
  timedOut: boolean
  receiptPath: string
}

export type RecorderDeps = {
  layout: Layout
  config: PluginConfig
  worktree?: string
}

function recordedEnv(): Record<string, string> {
  const env: Record<string, string> = { OMO_COMMAND_RECORDER: "1" }
  for (const key of ENV_KEYS) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  return env
}

export function commandEnvHash(env: Record<string, string>): string {
  return sha256(canonicalJson(Object.keys(env).sort().map((key) => [key, env[key]])))
}

export async function recordCommand(deps: RecorderDeps, input: RecordCommandInput): Promise<RecordedCommand> {
  if (!Array.isArray(input.argv) || input.argv.length === 0) fail("E_EVIDENCE_MISSING", "command argv must not be empty")
  const worktree = deps.worktree ? canonicalRoot(deps.worktree) : undefined
  const cwd = input.cwd
    ? input.cwd.startsWith("/")
      ? realOrResolved(deps.layout.project, input.cwd)
      : realOrResolved(deps.layout.project, join(deps.layout.project, input.cwd))
    : worktree ?? deps.layout.project
  const root = canonicalRoot(deps.layout.project)
  if (!within(root, cwd) && !(worktree && within(worktree, cwd)))
    fail("E_EVIDENCE_MISSING", `command cwd escapes project: ${input.cwd}`)
  const policy: VerificationCommand[] | undefined = deps.config.limits.verificationCommands
  const decision = guardShell({
    command: input.argv.join(" "),
    root,
    ...(worktree ? { worktree } : {}),
    workdir: cwd,
    profile: "verify",
    ...(policy ? { verificationCommands: policy } : {}),
  })
  if (!decision.ok) fail("E_EVIDENCE_MISSING", `command is not recordable: ${decision.reason}`)

  const env = recordedEnv()
  const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 30_000, 1_000), 120_000)
  const started = Date.now()
  const startedAt = isoNow()
  const proc = Bun.spawn(input.argv, {
    cwd,
    env,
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
  const output = `${stdout}${stderr}`
  const receiptID = randomId("cmd")
  const receiptPath = join(deps.layout.state, "commands", `${receiptID}.json`)
  const record: RecordedCommand = {
    schemaVersion: 1,
    receiptID,
    argv: input.argv,
    cwd,
    envHash: commandEnvHash(env),
    exitCode,
    outputSha256: sha256(output),
    outputBytes: Buffer.byteLength(output),
    stdout,
    stderr,
    startedAt,
    durationMs: Date.now() - started,
    timedOut,
    receiptPath,
  }
  writeJsonAtomic(receiptPath, record)
  return record
}
