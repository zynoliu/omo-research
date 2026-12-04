import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { applyOpenCodeConfigPatch } from "./jsonc"
import { MCP_CATALOG, SKILL_CATALOG, type McpCatalogItem, type SkillCatalogItem } from "./catalog"

export type CommandResult = {
  ok: boolean
  code: number
  stdout: string
  stderr: string
}

export type CommandRunner = (cmd: string[], opts?: { cwd?: string; timeoutMs?: number }) => CommandResult

export function defaultRunner(cmd: string[], opts?: { cwd?: string; timeoutMs?: number }): CommandResult {
  const bunBin = join(homedir(), ".bun", "bin")
  const envPath = process.env.PATH ?? ""
  const res = spawnSync(cmd[0]!, cmd.slice(1), {
    cwd: opts?.cwd,
    encoding: "utf8",
    timeout: opts?.timeoutMs ?? 60_000,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      PATH: envPath.includes(bunBin) ? envPath : `${bunBin}:${envPath}`,
    },
  })
  return {
    ok: res.status === 0,
    code: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  }
}

export function hasBinary(bin: string, runner: CommandRunner = defaultRunner): boolean {
  const probe = process.platform === "win32" ? ["where", bin] : ["which", bin]
  return runner(probe).ok
}

export function parseOpencodeMajorVersion(versionOutput: string): number | null {
  const match = versionOutput.match(/v?(\d+)\.\d+\.\d+/i)
  if (!match) return null
  return Number.parseInt(match[1]!, 10)
}

export function defaultOpenCodeConfigPath(home = homedir()): string {
  const jsonc = join(home, ".config", "opencode", "opencode.jsonc")
  const json = join(home, ".config", "opencode", "opencode.json")
  if (existsSync(jsonc)) return jsonc
  if (existsSync(json)) return json
  return jsonc
}

export function defaultSkillsDir(home = homedir()): string {
  return join(home, ".config", "opencode", "skills")
}

export function defaultOmoConfigPath(home = homedir()): string {
  return join(home, ".tldr", "tldr.jsonc")
}

export function defaultPluginEntry(): string {
  return resolve(import.meta.dir, "..", "..")
}

export function checkPrerequisites(runner: CommandRunner = defaultRunner): { ok: true; opencodeVersion: string } | { ok: false; message: string } {
  if (!hasBinary("git", runner)) {
    return { ok: false, message: "git is required. Install git first and re-run." }
  }
  if (!hasBinary("opencode", runner)) {
    return { ok: false, message: "opencode CLI not found. Install OpenCode v2.x first (https://opencode.ai) and re-run." }
  }
  const ver = runner(["opencode", "--version"])
  const text = `${ver.stdout} ${ver.stderr}`.trim()
  const major = parseOpencodeMajorVersion(text)
  if (!ver.ok || major === null || major < 2) {
    return {
      ok: false,
      message: `OpenCode v2.x is required (detected: ${text || "unknown"}). Upgrade OpenCode to v2.x and re-run.`,
    }
  }
  return { ok: true, opencodeVersion: text }
}

export function parseToggleInput<T extends { id: string }>(items: T[], rawInput: string): T[] {
  const trimmed = rawInput.trim().toLowerCase()
  if (!trimmed) return [...items]
  if (trimmed === "none" || trimmed === "0") return []
  const excluded = new Set<number>()
  for (const part of trimmed.split(/[\s,]+/)) {
    const n = Number.parseInt(part, 10)
    if (Number.isFinite(n) && n >= 1 && n <= items.length) {
      excluded.add(n - 1)
    }
  }
  return items.filter((_, idx) => !excluded.has(idx))
}

function readLineSync(questionText: string): string {
  process.stdout.write(questionText)
  const chunks: number[] = []
  const buf = Buffer.alloc(1)
  while (true) {
    let bytes = 0
    try {
      bytes = readSync(0, buf, 0, 1, null)
    } catch {
      break
    }
    if (bytes === 0) break
    const byte = buf[0]!
    if (byte === 0x0a) break // '\n'
    if (byte === 0x0d) continue // '\r'
    chunks.push(byte)
  }
  return Buffer.from(chunks).toString("utf8")
}

async function promptSelection<T extends { id: string; description: string }>(
  title: string,
  items: T[],
  assumeYes: boolean,
): Promise<T[]> {
  if (assumeYes) return [...items]
  console.log(`\n${title} (all selected by default):`)
  items.forEach((item, idx) => {
    console.log(`  [${idx + 1}] [x] ${item.id} - ${item.description}`)
  })
  const answer = readLineSync("Press Enter to keep all, or enter numbers to UNCHECK (e.g. 3,4 or 'none'): ")
  return parseToggleInput(items, answer)
}

export function ensureMcpDependencies(
  item: McpCatalogItem,
  runner: CommandRunner = defaultRunner,
  dryRun = false,
): { ok: true } | { ok: false; reason: string } {
  const required = item.requiredBins ?? []
  const missing = required.filter((bin) => !hasBinary(bin, runner))
  if (missing.length === 0) return { ok: true }
  if (dryRun) {
    return { ok: false, reason: `missing ${missing.join(", ")} (dry-run; hint: ${item.autoInstallHint ?? "install manually"})` }
  }

  // Attempt safe automatic installation of missing local dependencies
  if (item.id === "ast-grep") {
    if (!hasBinary("uvx", runner)) {
      if (hasBinary("brew", runner)) runner(["brew", "install", "uv"])
      else if (hasBinary("curl", runner)) runner(["sh", "-c", "curl -LsSf https://astral.sh/uv/install.sh | sh"])
    }
    if (!hasBinary("ast-grep", runner) && !hasBinary("sg", runner) && hasBinary("brew", runner)) {
      runner(["brew", "install", "ast-grep"])
    }
    if (hasBinary("uvx", runner)) {
      // Pre-warm uvx environment so OpenCode does not time out on first handshake
      runner(["uvx", "--from", "git+https://github.com/ast-grep/ast-grep-mcp", "ast-grep-server", "--help"], {
        timeoutMs: 30_000,
      })
    }
  } else if (item.id === "codegraph") {
    if (hasBinary("npx", runner)) {
      // Pre-warm npx cache so @colbymchenry/codegraph starts immediately on OpenCode handshake
      runner(["npx", "-y", "@colbymchenry/codegraph", "--version"], {
        timeoutMs: 30_000,
      })
    }
  }

  const stillMissing = required.filter((bin) => {
    if (bin === "ast-grep" && hasBinary("sg", runner)) return false
    return !hasBinary(bin, runner)
  })
  if (stillMissing.length > 0) {
    return {
      ok: false,
      reason: `missing ${stillMissing.join(", ")}${item.autoInstallHint ? `; install manually: ${item.autoInstallHint}` : ""}`,
    }
  }
  return { ok: true }
}

export function installSkillItem(
  item: SkillCatalogItem,
  skillsDir: string,
  runner: CommandRunner = defaultRunner,
  dryRun = false,
): { ok: true } | { ok: false; reason: string } {
  if (dryRun) return { ok: true }
  mkdirSync(skillsDir, { recursive: true })

  if (item.installKind === "playwright-cli") {
    if (!hasBinary("playwright-cli", runner)) {
      const installCli = hasBinary("bun", runner)
        ? runner(["bun", "add", "-g", "@playwright/cli@latest"])
        : hasBinary("npm", runner)
          ? runner(["npm", "install", "-g", "@playwright/cli@latest"])
          : { ok: false, code: 1, stdout: "", stderr: "npm/bun not found" }
      if (!installCli.ok) {
        return { ok: false, reason: `failed to install @playwright/cli (${installCli.stderr.trim() || "missing npm/bun"})` }
      }
    }
    const skillRes = runner(["playwright-cli", "install", "--skills", "-g"])
    if (!skillRes.ok) {
      return { ok: false, reason: `playwright-cli install --skills -g failed: ${skillRes.stderr.trim()}` }
    }
    return { ok: true }
  }

  if (item.installKind === "terminal-browser") {
    if (!hasBinary("terminal-browser", runner) && hasBinary("curl", runner)) {
      const binRes = runner(["bash", "-c", "curl -fsSL --connect-timeout 10 --max-time 45 https://terminal-browser.sh/install | bash"], {
        timeoutMs: 50_000,
      })
      if (!binRes.ok) {
        console.warn("  ! terminal-browser binary install timed out or failed; installing skill only (manual: curl -fsSL https://terminal-browser.sh/install | bash)")
      }
    }
  }

  if (!item.repo) return { ok: false, reason: "no repository configured" }

  const targetDir = join(skillsDir, item.id)
  if (existsSync(targetDir)) return { ok: true }

  const stage = mkdtempSync(join(tmpdir(), `omo-skill-${item.id}-`))
  try {
    const cloned = runner(["git", "clone", "--depth", "1", item.repo, stage])
    if (!cloned.ok) {
      return { ok: false, reason: `git clone failed for ${item.repo}: ${cloned.stderr.trim()}` }
    }
    const source = item.subpath ? join(stage, item.subpath) : stage
    if (!existsSync(source)) {
      return { ok: false, reason: `subpath ${item.subpath} not found in ${item.repo}` }
    }
    const filter = (src: string) => !src.endsWith("/.git") && !src.includes("/.git/")
    if (!existsSync(join(source, "SKILL.md")) && existsSync(join(source, "skills"))) {
      for (const entry of readdirSync(join(source, "skills"))) {
        const sub = join(source, "skills", entry)
        if (!statSync(sub).isDirectory()) continue
        const dest = join(skillsDir, entry)
        if (!existsSync(dest)) cpSync(sub, dest, { recursive: true, dereference: true, filter })
      }
    } else {
      cpSync(source, targetDir, { recursive: true, dereference: true, filter })
    }
    return { ok: true }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

export function writeOpenCodeConfigWithBackup(
  configPath: string,
  patch: Parameters<typeof applyOpenCodeConfigPatch>[1],
): { backupPath: string | null } {
  mkdirSync(dirname(configPath), { recursive: true })
  let raw = ""
  let backupPath: string | null = null
  if (existsSync(configPath)) {
    raw = readFileSync(configPath, "utf8")
    backupPath = `${configPath}.bak`
    writeFileSync(backupPath, raw, "utf8")
  }
  const next = applyOpenCodeConfigPatch(raw, patch)
  writeFileSync(configPath, next, "utf8")
  return { backupPath }
}

export function ensureDefaultOmoConfig(omoConfigPath: string): boolean {
  if (existsSync(omoConfigPath)) return false
  mkdirSync(dirname(omoConfigPath), { recursive: true })
  const template = `{
  "$schema": "https://opencode.ai/config.json",
  "schemaVersion": 1,
  "agents": {
    "root": {
      // Replace with your preferred provider/model ID in OpenCode
      "model": { "providerID": "google", "id": "gemini-3.5-flash-lite" }
    }
  }
}
`
  writeFileSync(omoConfigPath, template, "utf8")
  return true
}

export type InstallOptions = {
  yes?: boolean
  dryRun?: boolean
  uninstall?: boolean
  configPath?: string
  tldrConfigPath?: string
  skillsDir?: string
  pluginEntry?: string
  runner?: CommandRunner
}

export async function runInstaller(options: InstallOptions = {}): Promise<{ ok: boolean; warnings: string[] }> {
  const runner = options.runner ?? defaultRunner
  const configPath = options.configPath ?? defaultOpenCodeConfigPath()
  const omoConfigPath = options.tldrConfigPath ?? defaultOmoConfigPath()
  const skillsDir = options.skillsDir ?? defaultSkillsDir()
  const pluginEntry = options.pluginEntry ?? defaultPluginEntry()
  const warnings: string[] = []

  if (options.uninstall) {
    if (!existsSync(configPath)) {
      console.log(`No OpenCode config found at ${configPath}; nothing to uninstall.`)
      return { ok: true, warnings }
    }
    if (!options.dryRun) {
      const { backupPath } = writeOpenCodeConfigWithBackup(configPath, {
        removePlugins: [pluginEntry, "opencode-tldr"],
        mcpRemove: [...MCP_CATALOG.map((m) => m.id), "lsp", "codegraph"],
      })
      console.log(`Removed opencode-tldr plugin and companion MCP entries from ${configPath}${backupPath ? ` (backup: ${backupPath})` : ""}`)
    } else {
      console.log(`[dry-run] Would remove opencode-tldr plugin from ${configPath}`)
    }
    return { ok: true, warnings }
  }

  const prereq = checkPrerequisites(runner)
  if (!prereq.ok) {
    console.error(`Error: ${prereq.message}`)
    return { ok: false, warnings: [prereq.message] }
  }
  console.log(`Detected OpenCode ${prereq.opencodeVersion}`)

  const selectedMcps = await promptSelection("Companion MCP servers", MCP_CATALOG, Boolean(options.yes))
  const selectedSkills = await promptSelection("Companion Skills", SKILL_CATALOG, Boolean(options.yes))

  const mcpSet: Record<string, unknown> = {}
  for (const mcp of selectedMcps) {
    const dep = ensureMcpDependencies(mcp, runner, Boolean(options.dryRun))
    if (dep.ok) {
      mcpSet[mcp.id] = mcp.config
      console.log(`  + MCP ${mcp.id}: ready`)
    } else {
      const msg = `Skipped MCP ${mcp.id} (${dep.reason})`
      warnings.push(msg)
      console.warn(`  ! ${msg}`)
    }
  }

  for (const skill of selectedSkills) {
    const res = installSkillItem(skill, skillsDir, runner, Boolean(options.dryRun))
    if (res.ok) {
      console.log(`  + Skill ${skill.id}: installed`)
    } else {
      const msg = `Skipped Skill ${skill.id} (${res.reason})`
      warnings.push(msg)
      console.warn(`  ! ${msg}`)
    }
  }

  if (!options.dryRun) {
    const { backupPath } = writeOpenCodeConfigWithBackup(configPath, {
      addPlugin: pluginEntry,
      enableTodo: true,
      mcpSet,
    })
    const createdOmo = ensureDefaultOmoConfig(omoConfigPath)
    console.log(`\nUpdated ${configPath}${backupPath ? ` (backup: ${backupPath})` : ""}`)
    if (createdOmo) {
      console.log(`Created default config ${omoConfigPath} (configure agents.root.model if needed)`)
    }
  } else {
    console.log(`\n[dry-run] Would update ${configPath} with plugin ${pluginEntry} and MCPs: ${Object.keys(mcpSet).join(", ") || "none"}`)
  }

  console.log("\nTLDR (opencode-tldr) setup complete. Primary agent: Root. Restart OpenCode to load the plugin.")
  return { ok: true, warnings }
}
