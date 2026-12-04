#!/usr/bin/env bun
import { runInstaller } from "../src/installer/index"

const args = new Set(process.argv.slice(2))
const cmd = process.argv.find((arg, idx) => idx >= 2 && !arg.startsWith("-")) ?? "install"

if (args.has("-h") || args.has("--help")) {
  console.log(`opencode-tldr CLI (TLDR — Too Lazy; Done Right)

Usage:
  opencode-tldr install [--yes] [--dry-run]   Install opencode-tldr plugin, companion MCPs and skills
  opencode-tldr uninstall [--dry-run]         Remove opencode-tldr plugin entry from opencode.jsonc
`)
  process.exit(0)
}

const result = await runInstaller({
  yes: args.has("-y") || args.has("--yes"),
  dryRun: args.has("--dry-run"),
  uninstall: cmd === "uninstall" || args.has("--uninstall"),
})

process.exit(result.ok ? 0 : 1)
