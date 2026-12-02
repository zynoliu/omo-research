import { describe, expect, test } from "bun:test"
import { artifactLines, ledgerLines, NO_ARTIFACTS, NO_LEDGER, NO_PLAN, planLines } from "../../src/tui-data"

describe("TUI data shaping", () => {
  test("empty states never invent data", () => {
    expect(planLines(null)).toEqual([NO_PLAN])
    expect(ledgerLines({ entries: [] })).toEqual([NO_LEDGER])
    expect(artifactLines({ artifacts: [] })).toEqual([NO_ARTIFACTS])
  })

  test("plan lines carry status, counts, items and gates", () => {
    const lines = planLines({
      plan: { id: "plan_1", title: "Ship it", slug: "ship-it", status: "approved" },
      planHash: "a".repeat(64),
      progress: { status: "executing", items: { i1: { status: "done", attempts: 2, evidenceIDs: ["e1"] } } },
      boulder: { status: "active", currentItemID: "i1", resumeRequired: false },
      items: [
        { id: "i1", title: "first", status: "done", attempts: 2, gates: { overall: "PASS" } },
        { id: "i2", title: "second", status: "pending", attempts: 0, gates: { overall: "MISSING" } },
      ],
      ledgerCount: 3,
    })
    expect(lines[0]).toContain("plan_1")
    expect(lines[1]).toContain("hash=aaaaaaaaaaaaaaaa")
    expect(lines[3]).toContain("items=2 done=1")
    expect(lines.some((line) => line.includes("* i1 [done] first attempts=2 gates=PASS"))).toBe(true)
  })

  test("ledger lines include commands and artifacts", () => {
    const lines = ledgerLines({
      entries: [
        {
          id: "led_1",
          planItemID: "i1",
          attempt: 1,
          verdict: "PASS",
          summary: "ok",
          commands: [{ argv: ["bun", "test"], cwd: ".", exitCode: 0, envHash: "abcdef0123", receiptID: "rcpt_123456789" }],
          artifactSummaries: [{ summaryPath: "out.txt", bytes: 3, sha256: "f".repeat(64) }],
        },
      ],
    })
    expect(lines[0]).toBe("1 entries")
    expect(lines[1]).toContain("* led_1")
    expect(lines[2]).toContain("$ bun test")
    expect(lines[2]).toContain("env=abcdef01")
    expect(lines[3]).toContain("+ out.txt")
  })

  test("artifact lines mark missing files and previews", () => {
    const lines = artifactLines({
      artifacts: [
        { summaryPath: "a.txt", bytes: 5, sha256: "e".repeat(64), exists: true, preview: "hello" },
        { summaryPath: "gone.txt", bytes: 1, sha256: "d".repeat(64), exists: false },
      ],
    })
    expect(lines[0]).toBe("2 artifacts")
    expect(lines[1]).toContain("exists=true")
    expect(lines[2]).toContain("hello")
    expect(lines[3]).toContain("MISSING")
  })
})
