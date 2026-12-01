import { join } from "node:path"
import type { Layout } from "../../src/storage/layout"
import { writeJsonAtomic } from "../../src/storage/atomic"
import { isoNow, randomId, sha256 } from "../../src/util/json"

export function receiptCommand(
  layout: Layout,
  argv: string[],
  options: { exitCode?: number; cwd?: string; output?: string } = {},
) {
  const receiptID = randomId("cmdtest")
  const envHash = sha256(`test-env:${argv.join("\u0000")}`)
  const output = options.output ?? ""
  const outputSha256 = sha256(output)
  const cwd = options.cwd ?? layout.project
  writeJsonAtomic(join(layout.state, "commands", `${receiptID}.json`), {
    schemaVersion: 1,
    receiptID,
    argv,
    cwd,
    envHash,
    exitCode: options.exitCode ?? 0,
    outputSha256,
    outputBytes: output.length,
    stdout: output,
    stderr: "",
    startedAt: isoNow(),
    durationMs: 1,
    timedOut: false,
    receiptPath: join(layout.state, "commands", `${receiptID}.json`),
  })
  return {
    argv,
    receiptID,
    envHash,
    outputSha256,
    exitCode: options.exitCode ?? 0,
  }
}
