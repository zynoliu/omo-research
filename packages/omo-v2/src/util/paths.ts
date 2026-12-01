import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path"
import { lstatSync, readlinkSync, realpathSync } from "node:fs"
import { sha256 } from "./json"

export function within(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

function resolveSymlinkPath(start: string): string {
  let pending = start
  const seen = new Set<string>()
  while (true) {
    const root = parse(pending).root
    const parts = pending.slice(root.length).split(sep).filter(Boolean)
    let current = root
    let jumped = false
    for (let index = 0; index < parts.length; index += 1) {
      const next = join(current, parts[index])
      try {
        if (lstatSync(next).isSymbolicLink()) {
          if (seen.has(next)) return pending
          seen.add(next)
          const target = readlinkSync(next)
          const targetPath = isAbsolute(target) ? target : resolve(dirname(next), target)
          pending = join(targetPath, ...parts.slice(index + 1))
          jumped = true
          break
        }
        current = realpathSync(next)
      } catch {
        return join(current, ...parts.slice(index))
      }
    }
    if (!jumped) return current
  }
}

export function realOrResolved(root: string, candidate: string): string {
  const absolute = isAbsolute(candidate) ? candidate : resolve(root, candidate)
  try {
    return realpathSync(absolute)
  } catch {
    // The final target may not exist, or may be a dangling symlink. Walk every
    // existing component so a leaf symlink still resolves to its control target.
    try {
      return resolveSymlinkPath(absolute)
    } catch {
      return absolute
    }
  }
}

export function canonicalRoot(root: string): string {
  return realOrResolved(root, root)
}

export function resolveInside(root: string, candidate: string): string {
  const canonical = canonicalRoot(root)
  const absolute = isAbsolute(candidate) ? candidate : resolve(canonical, candidate)
  const real = realOrResolved(canonical, absolute)
  if (!within(canonical, real)) throw new Error(`E_CONFIG: path escapes project root: ${candidate}`)
  return real
}

export function toProjectRelative(root: string, path: string): string {
  const rel = relative(root, path)
  return rel === "" ? "." : rel
}

export function projectKey(root: string): string {
  return sha256(root).slice(0, 16)
}

export function isPathInside(root: string, candidate: string): boolean {
  return within(root, realOrResolved(root, candidate))
}
