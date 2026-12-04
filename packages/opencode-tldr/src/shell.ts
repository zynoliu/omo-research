import { basename, isAbsolute, resolve } from "node:path"
import type { VerificationCommand } from "../types"
import { canonicalRoot, realOrResolved, within } from "./util/paths"

export type ShellProfile = "read-only" | "verify" | "write"
export type ShellDecision = { ok: true } | { ok: false; code: "E_SHELL_POLICY"; reason: string }

export type GuardShellInput = {
  command: string
  root: string
  workdir?: string
  profile: ShellProfile
  verificationCommands?: VerificationCommand[]
  worktree?: string
}

const READ_ONLY_COMMANDS = new Set([
  "git",
  "ls",
  "find",
  "rg",
  "grep",
  "cat",
  "head",
  "tail",
  "wc",
  "jq",
  "pwd",
  "test",
  "stat",
  "file",
  "sed",
  "which",
])

const WRITE_COMMANDS = new Set([
  ...READ_ONLY_COMMANDS,
  "bun",
  "npm",
  "pnpm",
  "yarn",
  "npx",
  "tsc",
  "vitest",
  "jest",
  "pytest",
  "make",
  "cargo",
  "go",
  "mkdir",
  "touch",
  "true",
  "printf",
  "echo",
])

const DENY_COMMANDS = new Set([
  "rm",
  "mv",
  "cp",
  "chmod",
  "chown",
  "tee",
  "dd",
  "truncate",
  "ln",
  "install",
  "rsync",
  "tar",
  "unzip",
  "node",
  "python",
  "python3",
  "bash",
  "sh",
  "zsh",
  "fish",
  "perl",
  "ruby",
  "docker",
  "kubectl",
  "terraform",
  "xargs",
  "env",
  "nice",
  "timeout",
  "watch",
  "parallel",
])

const INTERPRETER = /^(sh|bash|zsh|fish|dash|ksh|python[0-9.]*|node|nodejs|perl|ruby|php|deno|lua|bun|cmd|powershell|pwsh)$/

const GIT_READ_ONLY = new Set(["status", "log", "diff", "show", "rev-parse", "ls-files", "ls-tree", "branch", "check-ignore", "describe"])
const BRANCH_READ_FLAGS = new Set(["--list", "--show-current", "-a", "-r", "-v", "-vv", "--all", "--remotes", "--verbose"])
const GIT_DENY_FLAGS = new Set(["--ext-diff", "--textconv", "--paginate", "--output"])
const FIND_DENY_FLAGS = new Set(["-exec", "-execdir", "-delete", "-ok", "-okdir", "-fprint", "-fprintf", "-fls"])
const BUN_DENY_SUBCOMMANDS = new Set(["install", "i", "add", "a", "remove", "rm", "update", "upgrade", "link", "unlink", "publish", "pm"])
const BUN_ALLOW_SUBCOMMANDS = new Set(["test", "run", "x", "--version", "--help", "build"])

export function tokenize(command: string): string[] {
  const tokens: string[] = []
  let current = ""
  let quote: '"' | "'" | undefined
  for (const char of command) {
    if (quote) {
      if (char === quote) quote = undefined
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (/\s/.test(char)) {
      if (current) tokens.push(current)
      current = ""
      continue
    }
    current += char
  }
  if (current) tokens.push(current)
  return tokens
}

export function matchesVerification(argv: string[], commands: VerificationCommand[] | undefined): boolean {
  if (!commands) return false
  return commands.some(
    (command) => command.argv.length === argv.length && command.argv.every((part, index) => part === argv[index]),
  )
}

function pathAllowed(root: string, worktree: string | undefined, token: string): boolean {
  if (token.startsWith("-") || token.length === 0) return true
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(token)) return true
  const canonical = canonicalRoot(root)
  const resolved = realOrResolved(canonical, token)
  return within(canonical, resolved) || (worktree !== undefined && within(canonicalRoot(worktree), resolved))
}

function checkGit(args: string[]): ShellDecision {
  const sub = args[0]
  if (!sub || !GIT_READ_ONLY.has(sub)) return { ok: false, code: "E_SHELL_POLICY", reason: `git subcommand denied: ${sub ?? "(none)"}` }
  for (const arg of args) {
    if (GIT_DENY_FLAGS.has(arg) || arg.startsWith("--output="))
      return { ok: false, code: "E_SHELL_POLICY", reason: "git diff/pager/output flag denied" }
  }
  if (sub === "branch") {
    const extra = args.slice(1).filter((arg) => !BRANCH_READ_FLAGS.has(arg))
    if (extra.length > 0) return { ok: false, code: "E_SHELL_POLICY", reason: "git branch write flag denied" }
  }
  return { ok: true }
}

export function guardShell(input: GuardShellInput): ShellDecision {
  const { command, root, workdir, profile, verificationCommands } = input
  if (!command.trim()) return { ok: false, code: "E_SHELL_POLICY", reason: "empty command" }
  if (/[;&|`$<>\n\r]/.test(command))
    return { ok: false, code: "E_SHELL_POLICY", reason: "shell metacharacter or redirection" }
  if (workdir !== undefined) {
    const canonical = canonicalRoot(root)
    const resolved = realOrResolved(canonical, workdir)
    if (!within(canonical, resolved) && !(input.worktree && within(canonicalRoot(input.worktree), resolved)))
      return { ok: false, code: "E_SHELL_POLICY", reason: `workdir escapes project: ${workdir}` }
  }
  const argv = tokenize(command)
  if (argv.length === 0) return { ok: false, code: "E_SHELL_POLICY", reason: "empty argv" }
  const [rawProgram, ...args] = argv
  const program = basename(rawProgram)

  const verified = matchesVerification(argv, verificationCommands)
  if ((profile === "verify" || profile === "write") && verified) return checkPaths(argv, input)
  if (DENY_COMMANDS.has(program) || (INTERPRETER.test(program) && !verified && program !== "bun"))
    return { ok: false, code: "E_SHELL_POLICY", reason: `command denied: ${program}` }

  if (program === "git") {
    const gitDecision = checkGit(args)
    if (!gitDecision.ok) return gitDecision
  } else if (program === "find") {
    const bad = args.find((arg) => FIND_DENY_FLAGS.has(arg))
    if (bad) return { ok: false, code: "E_SHELL_POLICY", reason: `find flag denied: ${bad}` }
  } else if (program === "rg") {
    if (args.some((arg) => arg === "--pre" || arg === "--pre-glob" || arg.startsWith("--pre=")))
      return { ok: false, code: "E_SHELL_POLICY", reason: "rg --pre denied" }
  } else if (program === "sed") {
    if (args.some((arg) => arg === "-i" || arg.startsWith("-i") || arg === "--in-place"))
      return { ok: false, code: "E_SHELL_POLICY", reason: "sed -i denied" }
    if (args.some((arg) => /(^|[;[:space:]])[0-9$.,]*[wW]([[:space:]]|$)/.test(arg)))
      return { ok: false, code: "E_SHELL_POLICY", reason: "sed w/W write script denied" }
    if (args.some((arg) => /(^|[;[:space:]])[0-9$.,]*e([[:space:]]|$)/.test(arg)))
      return { ok: false, code: "E_SHELL_POLICY", reason: "sed e execute-script denied" }
  } else if (program === "bun") {
    const sub = args[0]
    if (profile !== "write") return { ok: false, code: "E_SHELL_POLICY", reason: "bun is not in the read-only allowlist" }
    if (!sub || BUN_DENY_SUBCOMMANDS.has(sub) || !BUN_ALLOW_SUBCOMMANDS.has(sub))
      return { ok: false, code: "E_SHELL_POLICY", reason: `bun subcommand denied: ${sub ?? "(none)"}` }
  }

  if (profile === "read-only" && !READ_ONLY_COMMANDS.has(program))
    return { ok: false, code: "E_SHELL_POLICY", reason: `command not in read-only allowlist: ${program}` }
  if (profile === "verify" && !verified && !READ_ONLY_COMMANDS.has(program) && !["echo", "printf", "true"].includes(program))
    return { ok: false, code: "E_SHELL_POLICY", reason: `command not in verification allowlist: ${program}` }
  if (profile === "write" && !WRITE_COMMANDS.has(program))
    return { ok: false, code: "E_SHELL_POLICY", reason: `command not in write allowlist: ${program}` }

  return checkPaths(argv, input)
}

function checkPaths(argv: string[], input: GuardShellInput): ShellDecision {
  for (const token of argv.slice(1)) {
    if (!pathAllowed(input.root, input.worktree, token))
      return { ok: false, code: "E_SHELL_POLICY", reason: `path escapes project: ${token}` }
  }
  return { ok: true }
}

export function resolveWorkdir(root: string, workdir: string | undefined): string {
  return workdir === undefined ? root : isAbsolute(workdir) ? workdir : resolve(root, workdir)
}
