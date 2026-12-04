import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fail } from "../errors"
import type { Layout } from "../storage/layout"
import type { PluginConfig } from "../types"
import { canonicalRoot } from "../util/paths"
import { git } from "../worktree"
import { memoryStorePaths } from "./paths"

export type MemoryWorktreeEntry = {
  schemaVersion: 1
  runID: string
  repo: string
  worktree: string
  branch: string
  status: "active" | "merged" | "conflict" | "abandoned"
  createdAt: string
  updatedAt: string
}

export function memoryWorktreeRegistryPath(layout: Layout, runID: string): string {
  return join(layout.memoryRuntime, "reflection", "worktrees", `${runID}.json`)
}

export function readMemoryWorktreeEntry(layout: Layout, runID: string): MemoryWorktreeEntry | undefined {
  const path = memoryWorktreeRegistryPath(layout, runID)
  if (!existsSync(path)) return undefined
  try {
    return JSON.parse(readFileSync(path, "utf8")) as MemoryWorktreeEntry
  } catch {
    return undefined
  }
}

export async function assertMemoryWorktree(input: {
  layout: Layout
  config: PluginConfig
  runID: string
  worktree: string
}): Promise<MemoryWorktreeEntry> {
  const entry = readMemoryWorktreeEntry(input.layout, input.runID)
  if (!entry) fail("E_WRITE_SCOPE", `no memory reflection worktree is registered for run ${input.runID}`)
  if (entry.runID !== input.runID) fail("E_WRITE_SCOPE", "memory reflection registry runID mismatch")
  if (entry.status !== "active")
    fail("E_WRITE_SCOPE", `memory reflection worktree is ${entry.status}, not active`)
  if (canonicalRoot(entry.worktree) !== input.worktree)
    fail("E_WRITE_SCOPE", "memory reflection worktree does not match the registry")
  const allowedRepos = memoryStorePaths(input.layout.project, input.config).map((store) => canonicalRoot(store.repo))
  const repo = canonicalRoot(entry.repo)
  if (!allowedRepos.includes(repo))
    fail("E_WRITE_SCOPE", `memory reflection repo is not an enabled memory store: ${repo}`)
  const list = await git(repo, ["worktree", "list", "--porcelain"])
  if (list.code !== 0) fail("E_WRITE_SCOPE", `memory reflection repo is not a git repo: ${repo}`)
  const registered = list.stdout
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => canonicalRoot(line.slice("worktree ".length).trim()))
  if (!registered.includes(input.worktree))
    fail("E_WRITE_SCOPE", "memory reflection worktree is not registered in the memory repo")
  return entry
}
