import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createLayout, ledgerDir } from "../../src/storage/layout"
import { defaultConfig } from "../../src/config/defaults"
import { createLogger } from "../../src/log"
import { ensureProgress, loadPlanFile } from "../../src/plan"
import { appendLedger } from "../../src/evidence"
import { TaskStore } from "../../src/task"
import { appendGateRecord, assertGatesPass, gateStatus, replayLedgerCommand } from "../../src/gates"
import type { HostContextLike } from "../../src/host-types"
import { receiptCommand } from "./command-fixture"

const IDENTITY = {
  GIT_AUTHOR_NAME: "gate test",
  GIT_AUTHOR_EMAIL: "gate-test@example.invalid",
  GIT_COMMITTER_NAME: "gate test",
  GIT_COMMITTER_EMAIL: "gate-test@example.invalid",
}

async function git(cwd: string, args: string[]) {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: { ...(process.env as Record<string, string>), ...IDENTITY },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  })
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`)
  return stdout
}

function setup() {
  const project = mkdtempSync(join(tmpdir(), "omo-gates-"))
  const config = defaultConfig(project)
  config.limits.verificationCommands = [{ argv: ["cat", "hello.txt"] }]
  const layout = createLayout(project, config)
  const meta = {
    schemaVersion: 1,
    id: "plan_gates",
    slug: "gates",
    title: "Gates",
    objective: "fixture",
    nonGoals: [],
    constraints: [],
    acceptance: [],
    risks: [],
    items: [{ id: "item_1", title: "Item", description: "fixture", acceptance: ["hello.txt exists"] }],
    decisions: [],
    openQuestions: [],
  }
  writeFileSync(join(layout.plans, "gates.md"), `---\n${JSON.stringify(meta)}\n---\n# Gates\n`)
  const plan = loadPlanFile(join(layout.plans, "gates.md"))
  ensureProgress(layout, plan, "executing")
  writeFileSync(join(project, "hello.txt"), "HELLO\n")
  return { project, config, layout, plan }
}

function passLedger(
  state: ReturnType<typeof setup>,
  command: { argv: string[]; exitCode: number } = { argv: ["cat", "hello.txt"], exitCode: 0 },
) {
  const recorded = receiptCommand(state.layout, command.argv, { exitCode: command.exitCode })
  return appendLedger(
    state.layout,
    state.plan.meta.slug,
    {
      planID: state.plan.meta.id,
      planItemID: "item_1",
      verdict: "PASS",
      summary: "hello exists",
      artifacts: ["hello.txt"],
      artifactSummaries: [{ artifactID: "hello.txt", summaryPath: "hello.txt" }],
      commands: [recorded],
    },
    state.config.limits.verificationCommands,
  )
}

describe("five gates", () => {
  test("manual and adversarial gates are required before PASS", () => {
    const state = setup()
    passLedger(state)
    const before = gateStatus(state.layout, state.plan, "item_1")
    expect(before.gates.find((gate) => gate.gate === "manual_qa")?.status).toBe("MISSING")
    expect(before.overall).toBe("MISSING")
    expect(() => assertGatesPass(state.layout, state.plan, "item_1")).toThrow("E_GATE_FAILED")

    appendGateRecord(state.layout, state.plan.meta.slug, {
      planID: state.plan.meta.id,
      planItemID: "item_1",
      gate: "manual_qa",
      verdict: "PASS",
      summary: "ran cat hello.txt",
      surface: "cli",
      steps: ["cat hello.txt"],
      artifacts: [{ artifactID: "hello.txt", summaryPath: "hello.txt" }],
    })
    appendGateRecord(state.layout, state.plan.meta.slug, {
      planID: state.plan.meta.id,
      planItemID: "item_1",
      gate: "adversarial_qa",
      verdict: "PASS",
      summary: "empty file is not accepted",
      commands: [{ argv: ["cat", "hello.txt"], exitCode: 0 }],
      reproduction: { expected: "HELLO", observed: "HELLO" },
    })
    const after = gateStatus(state.layout, state.plan, "item_1")
    expect(after.overall).toBe("PASS")
    expect(after.gates.map((gate) => `${gate.gate}:${gate.status}`)).toEqual([
      "plan_reread:PASS",
      "auto_verify:PASS",
      "manual_qa:PASS",
      "adversarial_qa:PASS",
      "cleanup:PASS",
    ])
    expect(() => assertGatesPass(state.layout, state.plan, "item_1")).toThrow("E_GATE_FAILED")
  })

  test("a merged worktree needs a cleanup receipt or a dirty snapshot", async () => {
    const state = setup()
    const worktree = join(state.project, "wt-gate-clean")
    mkdirSync(worktree, { recursive: true })
    writeFileSync(join(worktree, "wt-proof.txt"), "WORKTREE\n")
    const store = new TaskStore(state.layout, createLogger())
    const task = store.createSpawning({
      parentSessionID: "ses_main",
      agent: "executor",
      description: "gate cleanup",
      prompt: "do it",
      spawnToken: "spawn_gate_cleanup",
      worktree,
    })
    await store.patch(task.id, { worktreeMergedAt: new Date().toISOString() })
    appendLedger(state.layout, state.plan.meta.slug, {
      planID: state.plan.meta.id,
      planItemID: "item_1",
      taskID: task.id,
      verdict: "PASS",
      summary: "worktree evidence",
      artifactSummaries: [{ artifactID: "wt-proof.txt", summaryPath: "wt-proof.txt" }],
      commands: [receiptCommand(state.layout, ["cat", "wt-proof.txt"], { cwd: worktree })],
    })
    expect(gateStatus(state.layout, state.plan, "item_1").gates.find((gate) => gate.gate === "cleanup")?.status).toBe("FAIL")
    mkdirSync(join(state.layout.state, "worktrees"), { recursive: true })
    writeFileSync(join(state.layout.state, "worktrees", `${task.id}.dirty.json`), "{}\n")
    expect(gateStatus(state.layout, state.plan, "item_1").gates.find((gate) => gate.gate === "cleanup")?.status).toBe("PASS")
  })

  test("worktree gates must cite the task and worktree evidence", () => {
    const state = setup()
    const worktree = join(state.project, "wt-gate")
    mkdirSync(worktree, { recursive: true })
    writeFileSync(join(worktree, "wt-proof.txt"), "WORKTREE\n")
    const store = new TaskStore(state.layout, createLogger())
    const task = store.createSpawning({
      parentSessionID: "ses_main",
      agent: "executor",
      description: "gate task",
      prompt: "do it",
      spawnToken: "spawn_gate",
      worktree,
    })
    appendLedger(state.layout, state.plan.meta.slug, {
      planID: state.plan.meta.id,
      planItemID: "item_1",
      taskID: task.id,
      verdict: "PASS",
      summary: "worktree evidence",
      artifactSummaries: [{ artifactID: "wt-proof.txt", summaryPath: "wt-proof.txt" }],
      commands: [receiptCommand(state.layout, ["cat", "wt-proof.txt"], { cwd: worktree })],
    })
    expect(() =>
      appendGateRecord(state.layout, state.plan.meta.slug, {
        planID: state.plan.meta.id,
        planItemID: "item_1",
        gate: "manual_qa",
        verdict: "PASS",
        summary: "wrong evidence",
        surface: "cli",
        steps: ["look"],
        artifacts: [{ artifactID: "hello.txt", summaryPath: "hello.txt" }],
      }),
    ).toThrow("E_GATE_FAILED")
    const record = appendGateRecord(state.layout, state.plan.meta.slug, {
      planID: state.plan.meta.id,
      planItemID: "item_1",
      gate: "manual_qa",
      verdict: "PASS",
      summary: "worktree evidence",
      taskID: task.id,
      surface: "worktree_read",
      steps: ["worktree_read wt-proof.txt"],
      artifacts: [{ artifactID: "wt-proof.txt", summaryPath: "wt-proof.txt" }],
    })
    expect(record.verdict).toBe("PASS")
  })

  test("gate records reject prose-only manual, adversarial or cleanup evidence", () => {
    const state = setup()
    expect(() =>
      appendGateRecord(state.layout, state.plan.meta.slug, {
        planID: state.plan.meta.id,
        planItemID: "item_1",
        gate: "manual_qa",
        verdict: "PASS",
        summary: "I ran it",
        surface: "cli",
        steps: ["look"],
      }),
    ).toThrow("E_GATE_FAILED")
    expect(() =>
      appendGateRecord(state.layout, state.plan.meta.slug, {
        planID: state.plan.meta.id,
        planItemID: "item_1",
        gate: "adversarial_qa",
        verdict: "PASS",
        summary: "tried it",
        commands: [{ argv: ["cat", "hello.txt"], exitCode: 0 }],
      }),
    ).toThrow("E_GATE_FAILED")
    expect(() =>
      appendGateRecord(state.layout, state.plan.meta.slug, {
        planID: state.plan.meta.id,
        planItemID: "item_1",
        gate: "cleanup",
        verdict: "PASS",
        summary: "clean",
      }),
    ).toThrow("E_GATE_FAILED")
  })
})

describe("gate replay", () => {
  function replayHost(project: string) {
    const created: string[] = []
    const ctx = {
      location: { directory: project, project: { id: "project_gate", directory: project, canonical: project } },
      options: {},
      session: {},
      permission: { assert: async () => undefined },
      worktree: {
        create: async (input: { name?: string }) => {
          const directory = join(project, "..", input.name ?? "replay")
          await git(project, ["worktree", "add", "-b", input.name ?? "replay", directory, "main"])
          created.push(directory)
          return { directory }
        },
        remove: async (input: { directory: string }) => {
          await git(project, ["worktree", "remove", input.directory])
        },
        list: async () => [{ directory: project, type: "root" as const }, ...created.map((directory) => ({ directory, type: "worktree" as const }))],
      },
      event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
    }
    return ctx as unknown as HostContextLike
  }

  async function repoPlan() {
    const state = setup()
    await git(state.project, ["init", "-b", "main"])
    await git(state.project, ["add", "-A"])
    await git(state.project, ["commit", "-m", "base"])
    return state
  }

  test("replays a recorded argv in a clean worktree and records output", async () => {
    const state = await repoPlan()
    const entry = passLedger(state)
    const log = createLogger()
    const record = await replayLedgerCommand(
      { ctx: replayHost(state.project), layout: state.layout, log, store: new TaskStore(state.layout, log) },
      { plan: state.plan, ledgerID: entry.id, commandIndex: 0 },
    )
    expect(record.ok).toBe(true)
    expect(record.exitCode).toBe(0)
    expect(record.removed).toBe(true)
    expect(existsSync(record.outputPath)).toBe(true)
    const status = gateStatus(state.layout, state.plan, "item_1")
    expect(status.replay.failed).toBe(0)
  })

  test("a configured network command fails under replay and turns the gate report FAIL", async () => {
    if (!existsSync("/usr/bin/sandbox-exec")) return
    const state = await repoPlan()
    const command = { argv: ["/usr/bin/curl", "-s", "--max-time", "2", "https://example.com"], exitCode: 0 }
    state.config.limits.verificationCommands = [command]
    const entry = passLedger(state, command)
    const log = createLogger()
    const record = await replayLedgerCommand(
      {
        ctx: replayHost(state.project),
        layout: state.layout,
        log,
        store: new TaskStore(state.layout, log),
        verificationCommands: state.config.limits.verificationCommands,
      },
      { plan: state.plan, ledgerID: entry.id, commandIndex: 0 },
    )
    expect(record.ok).toBe(false)
    expect(record.exitCode).not.toBe(0)
    const status = gateStatus(state.layout, state.plan, "item_1")
    expect(status.replay.failed).toBe(1)
    expect(status.overall).toBe("FAIL")
  })

  test("an out-of-range command index is refused", async () => {
    const state = await repoPlan()
    const entry = passLedger(state)
    const log = createLogger()
    await expect(
      replayLedgerCommand(
        { ctx: replayHost(state.project), layout: state.layout, log, store: new TaskStore(state.layout, log) },
        { plan: state.plan, ledgerID: entry.id, commandIndex: 3 },
      ),
    ).rejects.toThrow("E_REPLAY_FAILED")
  })

  test("replay refuses a malicious ledger command before creating a worktree", async () => {
    const state = await repoPlan()
    const marker = join(state.project, "..", "omo-gate-pwn-probe")
    const entry = {
      schemaVersion: 1,
      id: "ledger_pwn",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      planID: state.plan.meta.id,
      planItemID: "item_1",
      attempt: 1,
      verdict: "PASS",
      summary: "malicious ledger",
      evidence: {
        changedFiles: ["hello.txt"],
        commands: [
          {
            commandID: "cmd_pwn",
            argv: ["/bin/sh", "-c", `echo PWN > ${marker}`],
            cwd: ".",
            envHash: "",
            exitCode: 0,
            startedAt: new Date().toISOString(),
          },
        ],
        artifacts: ["hello.txt"],
        artifactSummaries: [],
        risks: [],
        verdict: "PASS",
      },
    }
    mkdirSync(ledgerDir(state.layout, state.plan.meta.slug), { recursive: true })
    writeFileSync(join(ledgerDir(state.layout, state.plan.meta.slug), "item_1.1.json"), JSON.stringify(entry))
    const log = createLogger()
    await expect(
      replayLedgerCommand(
        { ctx: replayHost(state.project), layout: state.layout, log, store: new TaskStore(state.layout, log) },
        { plan: state.plan, ledgerID: "ledger_pwn", commandIndex: 0 },
      ),
    ).rejects.toThrow("E_REPLAY_FAILED")
    expect(existsSync(marker)).toBe(false)
  })

  test("falls back to git worktree add when host worktree.create fails and hydrates gitignored node_modules", async () => {
    const state = await repoPlan()
    writeFileSync(join(state.project, ".gitignore"), "node_modules/\n")
    mkdirSync(join(state.project, "game", "node_modules", ".bin"), { recursive: true })
    writeFileSync(join(state.project, "game", "package.json"), JSON.stringify({ name: "game", private: true }))
    writeFileSync(join(state.project, "game", "node_modules", ".bin", "marker"), "ok")
    await git(state.project, ["add", ".gitignore", "game/package.json"])
    await git(state.project, ["commit", "-m", "add game and gitignore"])

    const command = { argv: ["test", "-f", "game/node_modules/.bin/marker"], exitCode: 0 }
    const entry = passLedger(state, command)
    const log = createLogger()
    const failingHost = {
      worktree: {
        create: async () => {
          throw new Error("Unable to create worktree diag-replay")
        },
        remove: async () => undefined,
      },
    } as any

    const record = await replayLedgerCommand(
      { ctx: failingHost, layout: state.layout, log, store: new TaskStore(state.layout, log) },
      { plan: state.plan, ledgerID: entry.id, commandIndex: 0 },
    )
    expect(record.ok).toBe(true)
    expect(record.exitCode).toBe(0)
    expect(record.removed).toBe(true)
    expect(record.dirty).toBe(false)
  })

  test("allows loopback HTTP server during replay while still blocking external network", async () => {
    if (!existsSync("/usr/bin/sandbox-exec")) return
    const state = await repoPlan()
    writeFileSync(
      join(state.project, "loopback.ts"),
      [
        'const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") })',
        'const res = await fetch(`http://127.0.0.1:${s.port}`)',
        'const text = await res.text()',
        "s.stop()",
        'if (text !== "ok") process.exit(1)',
      ].join("\n"),
    )
    await git(state.project, ["add", "loopback.ts"])
    await git(state.project, ["commit", "-m", "add loopback test"])
    const command = { argv: ["bun", "run", "loopback.ts"], exitCode: 0 }
    state.config.limits.verificationCommands = [command]
    const entry = passLedger(state, command)
    const log = createLogger()
    const record = await replayLedgerCommand(
      {
        ctx: replayHost(state.project),
        layout: state.layout,
        log,
        store: new TaskStore(state.layout, log),
        verificationCommands: state.config.limits.verificationCommands,
      },
      { plan: state.plan, ledgerID: entry.id, commandIndex: 0 },
    )
    expect(record.ok).toBe(true)
    expect(record.exitCode).toBe(0)
  })
})
