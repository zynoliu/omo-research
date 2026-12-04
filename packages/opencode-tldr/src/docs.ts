import { isAbsolute, resolve } from "node:path"
import { fail } from "./errors"
import type { HostSessionLike } from "./host-types"
import { isControlPath } from "./permissions"
import { canonicalRoot, realOrResolved, within } from "./util/paths"
import { WRITE_TOOLS, writeToolTargets, type WriteGuardDeps } from "./write-guard"

export const DOCS_WRITE_FILES = ["README.md", "CHANGELOG.md", "AGENTS.md"] as const
export const DOCS_WRITE_DIR = "docs"

export function isDocsWriteTarget(root: string, candidate: string): boolean {
  const canonical = canonicalRoot(root)
  const resolved = realOrResolved(canonical, candidate)
  const docsDir = resolve(canonical, DOCS_WRITE_DIR)
  if (resolved !== docsDir && within(docsDir, resolved)) return true
  return DOCS_WRITE_FILES.some((file) => resolved === resolve(canonical, file))
}

export async function guardDocsWriteTool(
  deps: WriteGuardDeps,
  session: HostSessionLike,
  event: { agent?: string; tool: string; input: Record<string, unknown> },
): Promise<void> {
  const agent = event.agent ?? session.agent
  if (agent !== "docs") return
  if (!WRITE_TOOLS.has(event.tool)) return

  const root = session.location?.directory
  if (!root) fail("E_PERMISSION_DENIED", "docs agent has no session directory")

  const targets = writeToolTargets(event.input)
  if (targets.length === 0)
    fail("E_PERMISSION_DENIED", `${event.tool} has no resolvable documentation target`)

  for (const raw of targets) {
    const absolute = isAbsolute(raw) ? raw : resolve(root, raw)
    const control = isControlPath(deps.layout, absolute)
    const allowed = !control && isDocsWriteTarget(root, absolute)
    deps.log.debug("docs.write.target", { tool: event.tool, target: raw, allowed })
    if (control) fail("E_PERMISSION_DENIED", `control plane is plugin-only: ${raw}`)
    if (!allowed)
      fail("E_PERMISSION_DENIED", `docs agent may only write documentation paths: ${raw}`)
  }
}
