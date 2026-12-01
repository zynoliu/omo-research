#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { TEST_ROOT } from "./lib/env"

const dryRun = process.argv.includes("--dry-run")
const receipts: Array<{ name: string; pid?: number; stopped: boolean; removed: boolean }> = []

for (const name of readdirSync(TEST_ROOT)) {
  const root = join(TEST_ROOT, name)
  const serverPath = join(root, "server.json")
  let pid: number | undefined
  let stopped = false
  if (existsSync(serverPath)) {
    try {
      const server = JSON.parse(readFileSync(serverPath, "utf8")) as { pid?: number }
      pid = server.pid
      if (pid !== undefined && !dryRun) {
        try {
          process.kill(pid, "SIGTERM")
          stopped = true
        } catch {
          stopped = true
        }
      }
    } catch {
      pid = undefined
    }
  }
  const removed = !dryRun
  if (!dryRun) rmSync(root, { recursive: true, force: true })
  receipts.push({ name, ...(pid === undefined ? {} : { pid }), stopped, removed })
}

console.log(JSON.stringify({ testRoot: TEST_ROOT, dryRun, receipts }, null, 2))
