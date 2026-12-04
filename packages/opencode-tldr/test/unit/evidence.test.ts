import { describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createLayout, ledgerDir } from "../../src/storage/layout"
import { defaultConfig } from "../../src/config/defaults"
import { appendLedger, assertDoneEvidence, listLedger, replayLedger } from "../../src/evidence"
import { receiptCommand } from "./command-fixture"

function setup() {
  const project = mkdtempSync(join(tmpdir(), "omo-evidence-"))
  const config = defaultConfig(project)
  config.limits.verificationCommands = [{ argv: ["bun", "test"] }]
  const layout = createLayout(project, config)
  writeFileSync(join(project, "summary.txt"), "verified output")
  command = receiptCommand(layout, ["cat", "summary.txt"])
  return { project, layout }
}

let command = { argv: ["cat", "summary.txt"], exitCode: 0 }
const artifact = { artifactID: "art_1", summaryPath: "summary.txt" }

describe("evidence ledger", () => {
  test("artifact symlink into plugin state is rejected", () => {
    const { project, layout } = setup()
    mkdirSync(join(project, ".tldr", "state"), { recursive: true })
    writeFileSync(join(project, ".tldr", "state", "secret.json"), "plugin state")
    symlinkSync(join(project, ".tldr", "state", "secret.json"), join(project, "alias.txt"))
    symlinkSync(join(project, ".tldr", "state"), join(project, "statelink"))
    expect(() =>
      appendLedger(layout, "test-plan", {
        planItemID: "item_1",
        verdict: "PASS",
        summary: "done",
        commands: [command],
        artifactSummaries: [{ artifactID: "alias", summaryPath: "alias.txt" }],
      }),
    ).toThrow("E_EVIDENCE_MISSING")
    expect(() =>
      appendLedger(layout, "test-plan", {
        planItemID: "item_1",
        verdict: "PASS",
        summary: "done",
        commands: [command],
        artifactSummaries: [{ artifactID: "statelink", summaryPath: "statelink/secret.json" }],
      }),
    ).toThrow("E_EVIDENCE_MISSING")
  })

  test("PASS without artifact is rejected", () => {
    const { layout } = setup()
    expect(() =>
      appendLedger(layout, "test-plan", { planItemID: "item_1", verdict: "PASS", summary: "done", commands: [command] }),
    ).toThrow("E_EVIDENCE_MISSING")
  })

  test("PASS without a replayable command is rejected", () => {
    const { layout } = setup()
    expect(() =>
      appendLedger(layout, "test-plan", {
        planItemID: "item_1",
        verdict: "PASS",
        summary: "done",
        artifactSummaries: [artifact],
      }),
    ).toThrow("E_EVIDENCE_MISSING")
  })

  test("ledger commands must be replayable and cannot invoke a shell or a destructive command", () => {
    const { layout } = setup()
    for (const argv of [
      ["/bin/sh", "-c", "echo PWN > /tmp/omo-gate-pwn-probe"],
      ["/usr/bin/python3", "-c", "print(1)"],
      ["rm", "-rf", "summary.txt"],
      ["sed", "e touch /tmp/omo-gate-pwn-probe", "summary.txt"],
      ["cat", "/etc/passwd"],
    ]) {
      expect(() =>
        appendLedger(layout, "test-plan", {
          planItemID: "item_1",
          verdict: "PASS",
          summary: "done",
          commands: [{ argv, exitCode: 0 }],
          artifactSummaries: [artifact],
        }),
      ).toThrow("E_EVIDENCE_MISSING")
    }
  })

  test("PASS computes sha256 and bytes from the real file", () => {
    const { layout } = setup()
    const entry = appendLedger(layout, "test-plan", {
      planItemID: "item_1",
      verdict: "PASS",
      summary: "done",
      commands: [command],
      artifactSummaries: [artifact],
    })
    expect(entry.evidence.artifactSummaries[0].bytes).toBe("verified output".length)
    expect(entry.evidence.artifactSummaries[0].sha256).toHaveLength(64)
    expect(replayLedger(layout, "test-plan").ok).toBe(true)
  })

  test("failed attempts are preserved and never overwritten", () => {
    const { layout } = setup()
    appendLedger(layout, "test-plan", { planItemID: "item_1", verdict: "FAIL", summary: "first" })
    appendLedger(layout, "test-plan", {
      planItemID: "item_1",
      verdict: "PASS",
      summary: "second",
      commands: [command],
      artifactSummaries: [artifact],
    })
    const entries = listLedger(layout, "test-plan")
    expect(entries.map((entry) => entry.attempt)).toEqual([1, 2])
    expect(entries[0].verdict).toBe("FAIL")
    expect(entries[1].verdict).toBe("PASS")
  })

  test("artifact hash mismatch is rejected", () => {
    const { layout } = setup()
    expect(() =>
      appendLedger(layout, "test-plan", {
        planItemID: "item_1",
        verdict: "PASS",
        summary: "done",
        commands: [command],
        artifactSummaries: [{ ...artifact, sha256: "0".repeat(64) }],
      }),
    ).toThrow("E_EVIDENCE_MISSING")
  })

  test("plugin state and plan/progress files cannot be PASS artifacts", () => {
    const { project, layout } = setup()
    writeFileSync(join(project, ".tldr", "plans", "x.progress.json"), "{}\n")
    expect(() =>
      appendLedger(layout, "test-plan", {
        planItemID: "item_1",
        verdict: "PASS",
        summary: "done",
        commands: [command],
        artifactSummaries: [{ artifactID: "progress", summaryPath: ".tldr/plans/x.progress.json" }],
      }),
    ).toThrow("E_EVIDENCE_MISSING")
  })

  test("legacy ledgers without envHash, receipt and outputSha are rejected on replay", () => {
    const { project, layout } = setup()
    const ledgerPath = join(ledgerDir(layout, "test-plan"), "item_1.1.json")
    mkdirSync(join(ledgerPath, ".."), { recursive: true })
    writeFileSync(
      ledgerPath,
      JSON.stringify({
        schemaVersion: 1,
        id: "ledger_legacy",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        planID: "plan_test",
        planItemID: "item_1",
        attempt: 1,
        taskID: "task_legacy",
        verdict: "PASS",
        summary: "legacy",
        evidence: {
          changedFiles: [],
          commands: [
            {
              commandID: "cmd_legacy",
              argv: ["cat", "summary.txt"],
              cwd: ".",
              envHash: "",
              exitCode: 0,
              startedAt: new Date().toISOString(),
            },
          ],
          artifacts: ["summary.txt"],
          artifactSummaries: [
            { artifactID: "summary.txt", sha256: "0".repeat(64), bytes: 1, summaryPath: "summary.txt" },
          ],
          risks: [],
          verdict: "PASS",
        },
      }),
    )
    expect(() => assertDoneEvidence(layout, { id: "plan_test", slug: "test-plan" }, "item_1", "ledger_legacy")).toThrow(
      "E_EVIDENCE_MISSING",
    )
    expect(replayLedger(layout, "test-plan").ok).toBe(false)
    void project
  })

  test("done evidence must be a PASS ledger for the same plan and item", () => {
    const { layout } = setup()
    const failed = appendLedger(layout, "test-plan", {
      planID: "plan_test",
      planItemID: "item_1",
      verdict: "FAIL",
      summary: "failed",
    })
    expect(() => assertDoneEvidence(layout, { id: "plan_test", slug: "test-plan" }, "item_1", failed.id)).toThrow(
      "E_EVIDENCE_MISSING",
    )
    expect(() => assertDoneEvidence(layout, { id: "plan_test", slug: "test-plan" }, "item_1", "missing")).toThrow(
      "E_EVIDENCE_MISSING",
    )
    const passed = appendLedger(layout, "test-plan", {
      planID: "plan_test",
      planItemID: "item_1",
      verdict: "PASS",
      summary: "done",
      commands: [command],
      artifactSummaries: [artifact],
    })
    expect(assertDoneEvidence(layout, { id: "plan_test", slug: "test-plan" }, "item_1", passed.id).id).toBe(
      passed.id,
    )
    expect(() => assertDoneEvidence(layout, { id: "plan_test", slug: "test-plan" }, "item_2", passed.id)).toThrow(
      "E_EVIDENCE_MISSING",
    )
  })
})
