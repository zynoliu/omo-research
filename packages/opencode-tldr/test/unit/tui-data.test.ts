import { describe, expect, test } from "bun:test"
import { artifactLines, ledgerLines, NO_ARTIFACTS, NO_LEDGER, NO_PLAN, NO_TEAMS, paginateLines, planLines, tabBar, teamLines } from "../../src/tui-data"

describe("TUI data shaping", () => {
  test("empty states never invent data", () => {
    expect(planLines(null)).toEqual([NO_PLAN])
    expect(ledgerLines({ entries: [] })).toEqual([NO_LEDGER])
    expect(artifactLines({ artifacts: [] })).toEqual([NO_ARTIFACTS])
    expect(teamLines({ teams: [], archived: [] }, null)).toEqual([NO_TEAMS])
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

  test("team lines, tab bar and pagination format runs, archives and page slices", () => {
    const lines = teamLines(
      {
        teams: [{ id: "team_1", name: "alpha", status: "active", members: 2 }],
        archived: [{ teamRunID: "team_0", name: "old", status: "deleted", prunedAt: "2026-12-02T06:00:00.000Z" }],
      },
      {
        team: { id: "team_1", name: "alpha", status: "active" },
        members: [{ name: "alice", status: "waiting", taskID: "task_a", worktree: "/wt/a", mailbox: { unread: 1, processed: 2 } }],
        tasks: [{ id: "1", status: "in_progress", subject: "ship", owner: "alice" }],
      },
    )
    expect(lines[0]).toBe("teams=1 archived=1")
    expect(lines.some((line) => line.includes("member alice [waiting]"))).toBe(true)
    expect(lines.some((line) => line.includes("board #1 [in_progress] ship owner=alice"))).toBe(true)
    expect(lines.some((line) => line.includes("~ [archived] team_0"))).toBe(true)
    expect(tabBar("team")).toContain("[4:Team]")

    const sample = Array.from({ length: 25 }, (_, i) => `row-${i}`)
    const p0 = paginateLines(sample, 0, 10)
    expect(p0.totalPages).toBe(3)
    expect(p0.slice).toHaveLength(10)
    const pLast = paginateLines(sample, 99, 10)
    expect(pLast.page).toBe(2)
    expect(pLast.slice).toEqual(["row-20", "row-21", "row-22", "row-23", "row-24"])
  })
})
