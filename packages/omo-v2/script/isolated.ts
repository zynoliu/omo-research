#!/usr/bin/env bun
import { createEnv, readEnv, envFor, removeEnv, shellQuote, OPENCODE } from "./lib/env"

function run(name: string, args: string[]) {
  const env = readEnv(name)
  const command = `cd ${shellQuote(env.project)} && exec ${shellQuote(OPENCODE)} --standalone ${args.map(shellQuote).join(" ")}`
  const child = Bun.spawnSync(["/bin/bash", "-lc", command], {
    env: envFor(env),
    stdout: "inherit",
    stderr: "inherit",
  })
  process.exit(child.exitCode ?? 1)
}

const [command, name, ...rest] = process.argv.slice(2)
if (command === "create") {
  const verifyIndex = rest.indexOf("--verify")
  const env = createEnv(name ?? "default", {
    verify: verifyIndex >= 0 ? rest[verifyIndex + 1].split(" ") : undefined,
  })
  console.log(JSON.stringify(env, null, 2))
} else if (command === "path") {
  console.log(JSON.stringify(readEnv(name), null, 2))
} else if (command === "run") {
  run(name, rest)
} else if (command === "cleanup") {
  removeEnv(name)
  console.log(`removed ${name}`)
} else {
  console.error("usage: bun script/isolated.ts create|path|run|cleanup <name> [--verify 'bun test'] [-- args]")
  process.exit(2)
}
