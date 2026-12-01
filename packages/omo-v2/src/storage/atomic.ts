import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs"
import { dirname } from "node:path"
import { fail } from "../errors"

export function writeTextAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp.${process.pid}.${Math.random().toString(16).slice(2)}`
  const fd = openSync(tmp, "w", 0o600)
  try {
    writeSync(fd, text)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, path)
  fsyncDirectoryBestEffort(dirname(path))
}

function fsyncDirectoryBestEffort(directory: string): void {
  try {
    const fd = openSync(directory, "r")
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  } catch {
    return
  }
}

export function writeJsonAtomic(path: string, value: unknown): void {
  writeTextAtomic(path, JSON.stringify(value, null, 2) + "\n")
}

export function appendJsonl(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const fd = openSync(path, "a", 0o600)
  try {
    writeSync(fd, JSON.stringify(value) + "\n")
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return undefined
  }
}

export function readJson<T>(path: string): T | undefined {
  const text = readText(path)
  if (text === undefined) return undefined
  try {
    return JSON.parse(text) as T
  } catch (error) {
    fail("E_STORAGE_CORRUPT", `cannot parse ${path}: ${String(error)}`)
  }
}

export function readJsonl<T>(path: string): T[] {
  const text = readText(path)
  if (!text) return []
  const entries: T[] = []
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      entries.push(JSON.parse(trimmed) as T)
    } catch {
      // A crash may leave the final line incomplete; every complete line before it is still valid evidence.
    }
  }
  return entries
}

export function removeIfExists(path: string): void {
  if (!existsSync(path)) return
  rmSync(path, { force: true })
}
