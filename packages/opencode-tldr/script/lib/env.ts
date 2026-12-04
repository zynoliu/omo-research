import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

export const PLUGIN_ROOT = resolve(import.meta.dir, "../..")
export const TEST_ROOT = process.env.OMO_V2_TEST_ROOT ?? "/tmp/omo-v2-test"
export const OPENCODE = process.env.OMO_V2_OPENCODE ?? join(process.env.HOME ?? "", ".opencode/bin/opencode")

export type EnvFile = {
  name: string
  root: string
  configDir: string
  project: string
  log: string
  plugin: string
}

export type CreateOptions = {
  verify?: string[]
  mainSystem?: string
  projectFiles?: Record<string, string>
}

export function envJsonPath(name: string): string {
  return join(TEST_ROOT, name, "env.json")
}

export function readEnv(name: string): EnvFile {
  const path = envJsonPath(name)
  if (!existsSync(path)) throw new Error(`unknown environment ${name}; run create first`)
  return JSON.parse(readFileSync(path, "utf8")) as EnvFile
}

export function createEnv(name: string, options: CreateOptions = {}): EnvFile {
  const root = join(TEST_ROOT, name)
  rmSync(root, { recursive: true, force: true })
  const configDir = join(root, "config")
  const project = join(root, "project")
  const log = join(root, "evidence", "plugin.jsonl")
  mkdirSync(configDir, { recursive: true })
  mkdirSync(join(root, "evidence"), { recursive: true })
  mkdirSync(project, { recursive: true })
  writeFileSync(join(configDir, "opencode.jsonc"), JSON.stringify({ plugins: [PLUGIN_ROOT] }, null, 2) + "\n")
  writeFileSync(
    join(configDir, "omo-v2.jsonc"),
    JSON.stringify(
      {
        schemaVersion: 1,
        ...(options.mainSystem ? { main: { system: options.mainSystem } } : {}),
        limits: {
          verificationCommands: [{ argv: options.verify ?? ["bun", "test"] }],
          maxContinuations: 5,
          subagentDepth: 1,
        },
      },
      null,
      2,
    ) + "\n",
  )
  writeFileSync(join(project, ".gitignore"), ".omo/cache/\n.omo/artifacts/\n.omo/locks/\n.omo/state/modes/\n")
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "omo-v2-fixture", private: true, type: "module" }, null, 2) + "\n")
  writeFileSync(join(project, "test.txt"), "fixture\n")
  for (const [path, content] of Object.entries(options.projectFiles ?? {})) {
    const absolute = join(project, path)
    mkdirSync(join(absolute, ".."), { recursive: true })
    writeFileSync(absolute, content)
  }
  const env: EnvFile = { name, root, configDir, project, log, plugin: PLUGIN_ROOT }
  writeFileSync(envJsonPath(name), JSON.stringify(env, null, 2) + "\n")
  return env
}

export function ensureEnv(name: string, options: CreateOptions = {}): EnvFile {
  return existsSync(envJsonPath(name)) ? readEnv(name) : createEnv(name, options)
}

export function envFor(env: EnvFile): Record<string, string> {
  return {
    ...(process.env as Record<string, string>),
    OPENCODE_CONFIG_DIR: env.configDir,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OMO_V2_CONFIG_GLOBAL: join(env.configDir, "omo-v2.jsonc"),
    OMO_V2_LOG: env.log,
  }
}

export function removeEnv(name: string): void {
  rmSync(join(TEST_ROOT, name), { recursive: true, force: true })
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}
