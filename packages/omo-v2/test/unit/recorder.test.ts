import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createLayout } from "../../src/storage/layout"
import { defaultConfig } from "../../src/config/defaults"
import { recordCommand } from "../../src/recorder"
import { appendLedger } from "../../src/evidence"

function setup() {
  const project = mkdtempSync(join(tmpdir(), "omo-recorder-"))
  const config = defaultConfig(project)
  config.limits.verificationCommands = [{ argv: ["cat", "hello.txt"] }]
  const layout = createLayout(project, config)
  writeFileSync(join(project, "hello.txt"), "HELLO\n")
  return { project, config, layout }
}

describe("command recorder", () => {
  test("records a real child env hash and lets the ledger verify the receipt", async () => {
    const { project, config, layout } = setup()
    const recorded = await recordCommand({ layout, config }, { argv: ["cat", "hello.txt"] })
    expect(recorded.exitCode).toBe(0)
    expect(recorded.stdout).toBe("HELLO\n")
    expect(recorded.envHash).toMatch(/^[0-9a-f]{64}$/)
    expect(recorded.outputSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(readFileSync(recorded.receiptPath, "utf8")).toContain(recorded.receiptID)
    writeFileSync(join(project, "summary.txt"), "verified\n")
    const entry = appendLedger(
      layout,
      "test-plan",
      {
        planItemID: "item_1",
        verdict: "PASS",
        summary: "recorded",
        artifactSummaries: [{ artifactID: "summary", summaryPath: "summary.txt" }],
        commands: [
          {
            argv: ["cat", "hello.txt"],
            receiptID: recorded.receiptID,
            envHash: recorded.envHash,
            outputSha256: recorded.outputSha256,
            exitCode: recorded.exitCode,
          },
        ],
      },
      config.limits.verificationCommands,
    )
    expect(entry.evidence.commands[0].envHash).toBe(recorded.envHash)
    expect(entry.evidence.commands[0].receiptID).toBe(recorded.receiptID)
  })

  test("rejects a fake env hash and unsafe argv", async () => {
    const { config, layout } = setup()
    expect(() =>
      appendLedger(layout, "test-plan", {
        planItemID: "item_1",
        verdict: "PASS",
        summary: "fake",
        artifactSummaries: [{ artifactID: "summary", summaryPath: "summary.txt" }],
        commands: [{ argv: ["cat", "hello.txt"], envHash: "0".repeat(64), exitCode: 0 }],
      }),
    ).toThrow("E_EVIDENCE_MISSING")
    await expect(recordCommand({ layout, config }, { argv: ["/bin/sh", "-c", "echo PWN"] })).rejects.toThrow(
      "E_EVIDENCE_MISSING",
    )
  })

  test("PASS cannot omit a receipt, traverse the receipt path, or turn a failed receipt into success", async () => {
    const { config, layout } = setup()
    writeFileSync(join(layout.project, "summary.txt"), "verified\n")
    expect(() =>
      appendLedger(layout, "test-plan", {
        planItemID: "item_1",
        verdict: "PASS",
        summary: "missing receipt",
        artifactSummaries: [{ artifactID: "summary", summaryPath: "summary.txt" }],
        commands: [{ argv: ["cat", "hello.txt"], exitCode: 0 }],
      }),
    ).toThrow("E_EVIDENCE_MISSING")

    writeFileSync(
      join(layout.project, "fake-receipt.json"),
      JSON.stringify({
        receiptID: "../../../fake-receipt",
        argv: ["cat", "hello.txt"],
        cwd: layout.project,
        envHash: "0".repeat(64),
        exitCode: 0,
        outputSha256: "0".repeat(64),
        timedOut: false,
      }),
    )
    expect(() =>
      appendLedger(layout, "test-plan", {
        planItemID: "item_1",
        verdict: "PASS",
        summary: "traversal",
        artifactSummaries: [{ artifactID: "summary", summaryPath: "summary.txt" }],
        commands: [
          {
            argv: ["cat", "hello.txt"],
            receiptID: "../../../fake-receipt",
            envHash: "0".repeat(64),
            exitCode: 0,
          },
        ],
      }),
    ).toThrow("E_EVIDENCE_MISSING")

    const failed = await recordCommand({ layout, config }, { argv: ["cat", "missing.txt"] })
    expect(failed.exitCode).not.toBe(0)
    expect(() =>
      appendLedger(layout, "test-plan", {
        planItemID: "item_1",
        verdict: "PASS",
        summary: "exit forged",
        artifactSummaries: [{ artifactID: "summary", summaryPath: "summary.txt" }],
        commands: [
          {
            argv: ["cat", "missing.txt"],
            receiptID: failed.receiptID,
            envHash: failed.envHash,
            exitCode: 0,
          },
        ],
      }),
    ).toThrow("E_EVIDENCE_MISSING")
  })
})
