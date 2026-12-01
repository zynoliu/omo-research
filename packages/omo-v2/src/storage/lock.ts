import { existsSync, mkdirSync, openSync, closeSync, readFileSync, rmSync, writeSync } from "node:fs"
import { join } from "node:path"
import { fail } from "../errors"
import { isoNow } from "../util/json"

export type LockFile = {
  owner: string
  acquiredAt: string
  heartbeatAt: string
  reason: string
}

export type LockHandle = {
  path: string
  release: () => void
  heartbeat: () => void
}

export type AcquireLockOptions = {
  staleMs?: number
  timeoutMs?: number
  heartbeatMs?: number
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

function parseOwner(owner: string): number | undefined {
  const match = owner.match(/pid:(\d+)/)
  if (!match) return undefined
  const pid = Number(match[1])
  return Number.isFinite(pid) ? pid : undefined
}

function readLock(path: string): LockFile | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as LockFile
  } catch {
    return undefined
  }
}

function stale(lock: LockFile | undefined, staleMs: number): boolean {
  if (!lock) return true
  const heartbeat = Date.parse(lock.heartbeatAt)
  if (!Number.isFinite(heartbeat)) return true
  if (Date.now() - heartbeat > staleMs) return true
  const pid = parseOwner(lock.owner)
  return pid !== undefined && !pidAlive(pid)
}

export function lockPath(lockDir: string, name: string): string {
  return join(lockDir, `${name.replace(/[^a-zA-Z0-9._-]/g, "_")}.lock`)
}

export function acquireLock(
  lockDir: string,
  name: string,
  owner: string,
  reason: string,
  options: AcquireLockOptions = {},
): LockHandle {
  const staleMs = options.staleMs ?? 10 * 60 * 1000
  const timeoutMs = options.timeoutMs ?? 30_000
  const heartbeatMs = options.heartbeatMs ?? 30_000
  mkdirSync(lockDir, { recursive: true })
  const path = lockPath(lockDir, name)
  const deadline = Date.now() + timeoutMs
  let delay = 25

  while (Date.now() <= deadline) {
    try {
      const fd = openSync(path, "wx", 0o600)
      const now = isoNow()
      const lock: LockFile = { owner, acquiredAt: now, heartbeatAt: now, reason }
      writeSync(fd, JSON.stringify(lock, null, 2) + "\n")
      closeSync(fd)
      let timer: ReturnType<typeof setInterval> | undefined
      if (heartbeatMs > 0) {
        timer = setInterval(() => {
          try {
            const current = readLock(path)
            if (current?.owner !== owner) return
            const fd = openSync(path, "w", 0o600)
            try {
              writeSync(fd, JSON.stringify({ ...current, heartbeatAt: isoNow() }, null, 2) + "\n")
            } finally {
              closeSync(fd)
            }
          } catch {
            return
          }
        }, heartbeatMs)
        timer.unref?.()
      }
      const release = () => {
        if (timer) clearInterval(timer)
        const current = readLock(path)
        if (current?.owner === owner) rmSync(path, { force: true })
      }
      return {
        path,
        release,
        heartbeat: () => {
          const current = readLock(path)
          if (!current || current.owner !== owner) return
          const fd = openSync(path, "w", 0o600)
          try {
            writeSync(fd, JSON.stringify({ ...current, heartbeatAt: isoNow() }, null, 2) + "\n")
          } finally {
            closeSync(fd)
          }
        },
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "EEXIST") fail("E_STORAGE_LOCKED", `cannot acquire lock ${name}: ${String(error)}`)
      const current = readLock(path)
      if (stale(current, staleMs)) {
        rmSync(path, { force: true })
        continue
      }
      busyWait(delay)
      delay = Math.min(delay * 2, 1000)
    }
  }
  fail("E_STORAGE_LOCKED", `lock ${name} is held by ${readLock(path)?.owner ?? "unknown"}`)
}

function busyWait(ms: number): void {
  const until = Date.now() + ms
  while (Date.now() < until) {
    continue
  }
}

export function inspectLock(lockDir: string, name: string): { path: string; lock?: LockFile; stale?: boolean } {
  const path = lockPath(lockDir, name)
  if (!existsSync(path)) return { path }
  const lock = readLock(path)
  return { path, ...(lock ? { lock } : {}), stale: stale(lock, 10 * 60 * 1000) }
}
