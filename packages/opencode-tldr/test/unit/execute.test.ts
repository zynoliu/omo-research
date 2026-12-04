import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { createLayout, boulderPath, type Layout } from "../../src/storage/layout"
import { writeJsonAtomic } from "../../src/storage/atomic"
import { defaultConfig } from "../../src/config/defaults"
import { createLogger } from "../../src/log"
import { ensureProgress, parsePlanText, planHashOf, updatePlanItem, type LoadedPlan } from "../../src/plan"
import {
  LEASE_STALE_MS,
  acquireBoulder,
  boulderIsStale,
  evidenceDiffHash,
  maybeContinue,
  noteEvidence,
  readBoulder,
  setGoalActive,
  writeBoulder,
  type ContinueDeps,
} from "../../src/execute"
import { TaskStore } from "../../src/task"
import { sha256 } from "../../src/util/json"
import type { Boulder, Evidence } from "../../src/types"
import type { HostContextLike, HostSessionLike } from "../../src/host-types"

const SESSION = "ses_a"

const PLAN_TEXT = `---
schemaVersion: 1
id: plan_e4
slug: e4-plan
title: E4 Plan
objective: prove the continuation arbiter
nonGoals: []
constraints: []
acceptance:
  - works
risks: []
items:
  - id: item_1
    title: One
    description: do one
    agent: executor
    acceptance:
      - done
  - id: item_2
    title: Two
    description: do two
    agent: executor
    acceptance:
      - done again
decisions: []
openQuestions: []
---
# E4 Plan
`

function setup() {
  const project = mkdtempSync(join(tmpdir(), "omo-execute-"))
  const config = defaultConfig(project)
  config.limits.verificationCommands = [{ argv: ["cat", "test.txt"] }]
  config.limits.maxContinuations = 2
  const layout = createLayout(project, config)
  const meta = parsePlanText(PLAN_TEXT)
  const hash = planHashOf(meta)
  const planPath = join(layout.plans, `${meta.slug}.md`)
  writeFileSync(planPath, PLAN_TEXT)
  const plan: LoadedPlan = { meta, hash, path: planPath, text: PLAN_TEXT }
  ensureProgress(layout, plan, "executing")
  return { project, layout, plan }
}

type SyntheticCall = { sessionID: string; text: string; metadata?: Record<string, unknown> }

function fakeCtx(session: HostSessionLike) {
  const synthetic: SyntheticCall[] = []
  const ctx = {
    location: { directory: "/tmp" },
    options: {},
    session: {
      create: async () => session,
      prompt: async () => undefined,
      synthetic: async (input: SyntheticCall) => {
        synthetic.push(input)
        return undefined
      },
      interrupt: async () => undefined,
      update: async () => undefined,
      get: async ({ sessionID }: { sessionID: string }) => {
        if (sessionID !== session.id) throw new Error(`no session ${sessionID}`)
        return session
      },
      context: async () => [],
    },
    permission: { assert: async () => undefined },
    event: { subscribe: () => ({ [Symbol.asyncIterator]: async function* () {} }) },
  }
  return { ctx: ctx as unknown as HostContextLike, synthetic }
}

function sessionFor(planID: string | undefined, mode: string = "execute"): HostSessionLike {
  return {
    id: SESSION,
    metadata: { tldr: { ...(mode ? { mode } : {}), ...(planID ? { planID } : {}) } },
  }
}

function depsFor(layout: Layout, ctx: HostContextLike, bootEpoch = "boot_now"): ContinueDeps {
  return {
    ctx,
    layout,
    store: new TaskStore(layout, createLogger()),
    bootEpoch,
    maxContinuations: 2,
    log: createLogger(),
  }
}

function boulderFor(plan: LoadedPlan, overrides: Partial<Boulder> = {}): Boulder {
  const now = new Date().toISOString()
  return {
    schemaVersion: 1,
    id: "boulder_test",
    createdAt: now,
    updatedAt: now,
    planID: plan.meta.id,
    planPath: plan.path,
    planHash: plan.hash,
    progressPath: join(plan.path.replace(/\.md$/, ".progress.json")),
    status: "active",
    lease: { sessionID: SESSION, bootEpoch: "boot_now", heartbeatAt: now },
    bootEpoch: "boot_now",
    resumeRequired: false,
    currentItemID: "item_1",
    continuationCount: 0,
    ...overrides,
  }
}

function signatureFor(plan: LoadedPlan, itemID: string, lastError = "", lastDiffHash = ""): string {
  return sha256([plan.hash, itemID, lastError, lastDiffHash].join("|"))
}

const EVIDENCE: Evidence = {
  changedFiles: ["b.txt", "a.txt"],
  commands: [{ commandID: "cmd", argv: ["cat", "a.txt"], cwd: ".", envHash: "", exitCode: 0, startedAt: "2026-11-29T00:00:00Z" }],
  artifacts: ["a.txt"],
  artifactSummaries: [{ artifactID: "a", sha256: "f".repeat(64), bytes: 4, summaryPath: "summary-a.txt" }],
  risks: [],
  verdict: "PASS",
}

describe("maybeContinue arbitration", () => {
  test("skips a session that is not in execute mode", async () => {
    const { layout, plan } = setup()
    const { ctx, synthetic } = fakeCtx(sessionFor(plan.meta.id, "plan"))
    writeBoulder(layout, boulderFor(plan))
    const decision = await maybeContinue(depsFor(layout, ctx), SESSION, [], "idle")
    expect(decision).toEqual({ action: "skip", why: "mode" })
    expect(synthetic).toHaveLength(0)
  })

  test("yields to an active host goal", async () => {
    const { layout, plan } = setup()
    const { ctx } = fakeCtx(sessionFor(plan.meta.id))
    writeBoulder(layout, boulderFor(plan))
    setGoalActive(SESSION, true)
    try {
      const decision = await maybeContinue(depsFor(layout, ctx), SESSION, [], "idle")
      expect(decision).toEqual({ action: "skip", why: "host_goal_active" })
    } finally {
      setGoalActive(SESSION, false)
    }
  })

  test("skips while the host reports background work", async () => {
    const { layout, plan } = setup()
    const { ctx } = fakeCtx(sessionFor(plan.meta.id))
    writeBoulder(layout, boulderFor(plan))
    const decision = await maybeContinue(depsFor(layout, ctx), SESSION, [{ type: "subagent" }], "idle")
    expect(decision).toEqual({ action: "skip", why: "background" })
  })

  test("skips while a spawned task is still running", async () => {
    const { layout, plan } = setup()
    const { ctx } = fakeCtx(sessionFor(plan.meta.id))
    writeBoulder(layout, boulderFor(plan))
    const deps = depsFor(layout, ctx)
    deps.store.createSpawning({
      parentSessionID: SESSION,
      agent: "executor",
      description: "slow child",
      prompt: "slow child",
      spawnToken: "spawn_slow",
    })
    expect(deps.store.list()[0].status).toBe("spawning")
    const decision = await maybeContinue(deps, SESSION, [], "idle")
    expect(decision).toEqual({ action: "skip", why: "task_running" })
  })

  test("skips a session that never acquired a boulder", async () => {
    const { layout, plan } = setup()
    const { ctx } = fakeCtx(sessionFor("plan_other"))
    writeBoulder(layout, boulderFor(plan))
    const decision = await maybeContinue(depsFor(layout, ctx), SESSION, [], "idle")
    expect(decision).toEqual({ action: "skip", why: "no_boulder" })
  })

  test("skips a session without a planID", async () => {
    const { layout } = setup()
    const { ctx } = fakeCtx(sessionFor(undefined))
    const decision = await maybeContinue(depsFor(layout, ctx), SESSION, [], "idle")
    expect(decision).toEqual({ action: "skip", why: "no_plan" })
  })

  test("skips when another session owns the lease", async () => {
    const { layout, plan } = setup()
    const { ctx } = fakeCtx(sessionFor(plan.meta.id))
    writeBoulder(layout, boulderFor(plan, { lease: { sessionID: "ses_b", bootEpoch: "boot_now", heartbeatAt: new Date().toISOString() } }))
    const decision = await maybeContinue(depsFor(layout, ctx), SESSION, [], "idle")
    expect(decision).toEqual({ action: "skip", why: "lease" })
  })

  test("pauses and marks resumeRequired when the bootEpoch is gone", async () => {
    const { layout, plan } = setup()
    const { ctx, synthetic } = fakeCtx(sessionFor(plan.meta.id))
    writeBoulder(layout, boulderFor(plan, { bootEpoch: "boot_old" }))
    const decision = await maybeContinue(depsFor(layout, ctx, "boot_now"), SESSION, [], "idle")
    expect(decision).toEqual({ action: "pause", why: "boot_epoch" })
    const stored = readBoulder(layout, plan.meta.id)
    expect(stored?.resumeRequired).toBe(true)
    expect(stored?.stopReason).toBe("boot_epoch")
    expect(synthetic).toHaveLength(0)
  })

  test("never continues a boulder that requires a new /execute", async () => {
    const { layout, plan } = setup()
    const { ctx } = fakeCtx(sessionFor(plan.meta.id))
    writeBoulder(layout, boulderFor(plan, { resumeRequired: true }))
    const decision = await maybeContinue(depsFor(layout, ctx), SESSION, [], "idle")
    expect(decision).toEqual({ action: "skip", why: "resume_required" })
  })

  test("pauses when the plan intent changed after the lease", async () => {
    const { layout, plan } = setup()
    const { ctx } = fakeCtx(sessionFor(plan.meta.id))
    writeBoulder(layout, boulderFor(plan, { planHash: "0".repeat(64) }))
    const decision = await maybeContinue(depsFor(layout, ctx), SESSION, [], "idle")
    expect(decision).toEqual({ action: "pause", why: "plan_hash" })
    const stored = readBoulder(layout, plan.meta.id)
    expect(stored?.status).toBe("paused")
    expect(stored?.stopReason).toBe("plan_hash_mismatch")
  })

  test("resolves a relative boulder planPath from the project root", async () => {
    const { layout, plan } = setup()
    const { ctx, synthetic } = fakeCtx(sessionFor(plan.meta.id))
    writeBoulder(layout, boulderFor(plan, { planPath: relative(layout.project, plan.path) }))
    const decision = await maybeContinue(depsFor(layout, ctx), SESSION, [], "idle")
    expect(decision.action).toBe("continue")
    expect(synthetic).toHaveLength(1)
  })

  test("pauses when the next item is blocked", async () => {
    const { layout, plan } = setup()
    const { ctx } = fakeCtx(sessionFor(plan.meta.id))
    const progress = updatePlanItem(layout, plan, "item_1", "blocked")
    expect(progress.items.item_1.status).toBe("blocked")
    writeBoulder(layout, boulderFor(plan))
    const decision = await maybeContinue(depsFor(layout, ctx), SESSION, [], "idle")
    expect(decision).toEqual({ action: "pause", why: "item_blocked" })
    expect(readBoulder(layout, plan.meta.id)?.stopReason).toBe("item_blocked")
  })

  test("completes the boulder when no item is left", async () => {
    const { layout, plan } = setup()
    const { ctx, synthetic } = fakeCtx(sessionFor(plan.meta.id))
    updatePlanItem(layout, plan, "item_1", "done")
    updatePlanItem(layout, plan, "item_2", "done")
    writeBoulder(layout, boulderFor(plan))
    const decision = await maybeContinue(depsFor(layout, ctx), SESSION, [], "idle")
    expect(decision).toEqual({ action: "complete", planID: plan.meta.id })
    const stored = readBoulder(layout, plan.meta.id)
    expect(stored?.status).toBe("completed")
    expect(stored?.stopReason).toBe("all_items_done")
    expect(synthetic).toHaveLength(0)
  })

  test("pauses when the signature repeats", async () => {
    const { layout, plan } = setup()
    const { ctx, synthetic } = fakeCtx(sessionFor(plan.meta.id))
    writeBoulder(layout, boulderFor(plan, { lastSignature: signatureFor(plan, "item_1") }))
    const decision = await maybeContinue(depsFor(layout, ctx), SESSION, [], "idle")
    expect(decision).toEqual({ action: "pause", why: "same_signature" })
    expect(readBoulder(layout, plan.meta.id)?.stopReason).toBe("no_progress")
    expect(synthetic).toHaveLength(0)
  })

  test("pauses at maxContinuations", async () => {
    const { layout, plan } = setup()
    const { ctx, synthetic } = fakeCtx(sessionFor(plan.meta.id))
    writeBoulder(layout, boulderFor(plan, { continuationCount: 2 }))
    const decision = await maybeContinue(depsFor(layout, ctx), SESSION, [], "idle")
    expect(decision).toEqual({ action: "pause", why: "max_continuations" })
    expect(readBoulder(layout, plan.meta.id)?.stopReason).toBe("max_continuations")
    expect(synthetic).toHaveLength(0)
  })

  test("injects one continuation for the next pending item", async () => {
    const { layout, plan } = setup()
    const { ctx, synthetic } = fakeCtx(sessionFor(plan.meta.id))
    writeBoulder(layout, boulderFor(plan))
    const decision = await maybeContinue(depsFor(layout, ctx), SESSION, [], "idle")
    expect(decision).toEqual({ action: "continue", planID: plan.meta.id, itemID: "item_1", count: 1 })
    const stored = readBoulder(layout, plan.meta.id)
    expect(stored?.continuationCount).toBe(1)
    expect(stored?.currentItemID).toBe("item_1")
    expect(stored?.lastSignature).toBe(signatureFor(plan, "item_1"))
    expect(synthetic).toHaveLength(1)
    expect(synthetic[0].sessionID).toBe(SESSION)
    expect(synthetic[0].text).toContain("Boulder continuation 1")
    expect(synthetic[0].metadata).toMatchObject({ source: "boulder", planID: plan.meta.id, itemID: "item_1" })

    const again = await maybeContinue(depsFor(layout, ctx), SESSION, [], "idle")
    expect(again).toEqual({ action: "pause", why: "same_signature" })
    expect(synthetic).toHaveLength(1)
  })

  test("a new evidence diff hash changes the signature", async () => {
    const { layout, plan } = setup()
    const { ctx } = fakeCtx(sessionFor(plan.meta.id))
    const first = boulderFor(plan, { lastSignature: signatureFor(plan, "item_1") })
    writeBoulder(layout, { ...first, lastDiffHash: "a".repeat(64) })
    const decision = await maybeContinue(depsFor(layout, ctx), SESSION, [], "idle")
    expect(decision).toEqual({ action: "continue", planID: plan.meta.id, itemID: "item_1", count: 1 })
    expect(readBoulder(layout, plan.meta.id)?.lastSignature).toBe(signatureFor(plan, "item_1", "", "a".repeat(64)))
  })
})

describe("boulder lease", () => {
  test("creates an active boulder owned by the caller", () => {
    const { layout, plan } = setup()
    const progress = updatePlanItem(layout, plan, "item_1", "in_progress")
    const boulder = acquireBoulder(layout, plan, SESSION, "boot_now", progress)
    expect(boulder.status).toBe("active")
    expect(boulder.lease.sessionID).toBe(SESSION)
    expect(boulder.bootEpoch).toBe("boot_now")
    expect(boulder.currentItemID).toBe("item_1")
    expect(boulder.progressPath).toContain("e4-plan.progress.json")
    expect(readBoulder(layout, plan.meta.id)?.id).toBe(boulder.id)
  })

  test("completes immediately when no item is pending", () => {
    const { layout, plan } = setup()
    updatePlanItem(layout, plan, "item_1", "done")
    const progress = updatePlanItem(layout, plan, "item_2", "done")
    const boulder = acquireBoulder(layout, plan, SESSION, "boot_now", progress)
    expect(boulder.status).toBe("completed")
  })

  test("E_BOULDER_OWNED while the other lease is alive", () => {
    const { layout, plan } = setup()
    const progress = updatePlanItem(layout, plan, "item_1", "in_progress")
    writeBoulder(layout, boulderFor(plan, { lease: { sessionID: "ses_b", bootEpoch: "boot_now", heartbeatAt: new Date().toISOString() } }))
    expect(() => acquireBoulder(layout, plan, SESSION, "boot_now", progress)).toThrow("E_BOULDER_OWNED")
    expect(readBoulder(layout, plan.meta.id)?.lease.sessionID).toBe("ses_b")
  })

  test("E_BOULDER_STALE arms resumeRequired, then the next /execute takes the lease", () => {
    const { layout, plan } = setup()
    const progress = updatePlanItem(layout, plan, "item_1", "in_progress")
    const old = boulderFor(plan, {
      lease: { sessionID: "ses_b", bootEpoch: "boot_now", heartbeatAt: new Date(Date.now() - LEASE_STALE_MS - 1000).toISOString() },
    })
    writeJsonAtomic(boulderPath(layout, plan.meta.id), old)
    expect(() => acquireBoulder(layout, plan, SESSION, "boot_now", progress)).toThrow("E_BOULDER_STALE")
    const armed = readBoulder(layout, plan.meta.id)
    expect(armed?.resumeRequired).toBe(true)
    expect(armed?.stopReason).toBe("lease_stale")
    expect(armed?.lease.sessionID).toBe("ses_b")

    const taken = acquireBoulder(layout, plan, SESSION, "boot_now", progress)
    expect(taken.status).toBe("active")
    expect(taken.resumeRequired).toBe(false)
    expect(taken.stopReason).toBeUndefined()
    expect(taken.lease.sessionID).toBe(SESSION)
  })

  test("resumeRequired from a dead bootEpoch is taken over by one /execute", () => {
    const { layout, plan } = setup()
    const progress = updatePlanItem(layout, plan, "item_1", "in_progress")
    writeBoulder(layout, boulderFor(plan, { resumeRequired: true, stopReason: "boot_epoch", bootEpoch: "boot_old" }))
    const boulder = acquireBoulder(layout, plan, SESSION, "boot_now", progress)
    expect(boulder.status).toBe("active")
    expect(boulder.resumeRequired).toBe(false)
    expect(boulder.bootEpoch).toBe("boot_now")
  })

  test("a paused boulder is reactivated by any session", () => {
    const { layout, plan } = setup()
    const progress = updatePlanItem(layout, plan, "item_1", "in_progress")
    writeBoulder(layout, boulderFor(plan, { status: "paused", stopReason: "cancel" }))
    const boulder = acquireBoulder(layout, plan, SESSION, "boot_now", progress)
    expect(boulder.status).toBe("active")
    expect(boulder.stopReason).toBeUndefined()
  })

  test("a completed boulder stays completed", () => {
    const { layout, plan } = setup()
    const progress = updatePlanItem(layout, plan, "item_1", "in_progress")
    writeBoulder(layout, boulderFor(plan, { status: "completed", stopReason: "all_items_done" }))
    const boulder = acquireBoulder(layout, plan, SESSION, "boot_now", progress)
    expect(boulder.status).toBe("completed")
    expect(boulder.stopReason).toBe("all_items_done")
  })
})

describe("staleness and evidence diff", () => {
  test("boulderIsStale reports the reason", () => {
    const { plan } = setup()
    expect(boulderIsStale(boulderFor(plan), "boot_now")).toEqual({ stale: false })
    expect(boulderIsStale(boulderFor(plan, { bootEpoch: "boot_old" }), "boot_now")).toEqual({
      stale: true,
      why: "boot_epoch",
    })
    const old = boulderFor(plan, { lease: { sessionID: SESSION, bootEpoch: "boot_now", heartbeatAt: "not-a-date" } })
    expect(boulderIsStale(old, "boot_now")).toEqual({ stale: true, why: "lease_stale" })
  })

  test("evidenceDiffHash ignores order but not command results", () => {
    const base = evidenceDiffHash(EVIDENCE)
    const reordered: Evidence = {
      ...EVIDENCE,
      changedFiles: ["a.txt", "b.txt"],
    }
    expect(evidenceDiffHash(reordered)).toBe(base)

    const failed: Evidence = {
      ...EVIDENCE,
      commands: [{ ...EVIDENCE.commands[0], exitCode: 1 }],
    }
    expect(evidenceDiffHash(failed)).not.toBe(base)

    const otherArgv: Evidence = {
      ...EVIDENCE,
      commands: [{ ...EVIDENCE.commands[0], argv: ["cat", "b.txt"] }],
    }
    expect(evidenceDiffHash(otherArgv)).not.toBe(base)

    const otherArtifact: Evidence = {
      ...EVIDENCE,
      artifactSummaries: [{ ...EVIDENCE.artifactSummaries[0], sha256: "e".repeat(64) }],
    }
    expect(evidenceDiffHash(otherArtifact)).not.toBe(base)
  })

  test("noteEvidence stamps lastDiffHash and a failed attempt message", () => {
    const { layout, plan } = setup()
    writeBoulder(layout, boulderFor(plan))
    noteEvidence(layout, plan.meta.id, EVIDENCE)
    expect(readBoulder(layout, plan.meta.id)?.lastDiffHash).toBe(evidenceDiffHash(EVIDENCE))
    noteEvidence(layout, plan.meta.id, { ...EVIDENCE, verdict: "FAIL", risks: ["test failed"] })
    expect(readBoulder(layout, plan.meta.id)?.lastError).toBe("test failed")
  })
})

