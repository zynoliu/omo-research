import { homedir } from "node:os"
import { join, resolve } from "node:path"
import type { PluginConfig } from "../types"

export type MemoryStorePaths = {
  scope: "project" | "user"
  root: string
  repo: string
  runtime: string
}

export function expandHome(value: string): string {
  if (value === "~") return homedir()
  if (value.startsWith("~/")) return join(homedir(), value.slice(2))
  return value
}

export function memoryStorePaths(project: string, config: PluginConfig): MemoryStorePaths[] {
  if (!config.memory.enabled || config.memory.scope === "none") return []
  const projectStore: MemoryStorePaths = {
    scope: "project",
    root: join(project, config.memory.projectDir),
    repo: join(project, config.memory.projectDir, "repo"),
    runtime: join(project, config.memory.projectDir, "runtime"),
  }
  const userRoot = resolve(expandHome(config.memory.userDir))
  const userStore: MemoryStorePaths = {
    scope: "user",
    root: userRoot,
    repo: join(userRoot, "repo"),
    runtime: join(userRoot, "runtime"),
  }
  if (config.memory.scope === "project") return [projectStore]
  if (config.memory.scope === "user") return [userStore]
  return [projectStore, userStore]
}
