#!/usr/bin/env bun
import { readdirSync } from "node:fs"
import { resolve } from "node:path"
import { defaultConfig } from "../src/config/defaults"
import { createLayout } from "../src/storage/layout"
import { createLogger } from "../src/log"
import { findPlan, readProgress } from "../src/plan"
import { findLedgerEntry, listLedger, replayLedger } from "../src/evidence"
import { TaskStore } from "../src/task"
import { readBoulder } from "../src/execute"
import { readQuickRecord } from "../src/quick"
import type { LedgerEntry } from "../src/types"

const project = resolve(process.argv[2] ?? process.cwd())
const slugArg = process.argv[3]
const config = defaultConfig(project)
config.limits.verificationCommands = [{ argv: ["bun", "test"] }]
const layout = createLayout(project, config)
const store = new TaskStore(layout, createLogger())
const findings: string[] = []

const plan = findPlan(layout, slugArg)
const progress = readProgress(layout, plan.meta.slug)
const ledger = listLedger(layout, plan.meta.slug)
const ledgerReplay = replayLedger(layout, plan.meta.slug)
findings.push(...ledgerReplay.findings.map((finding) => `${finding.ledgerID}: ${finding.reason}`))

function findTaskEvidence(evidenceID: string): LedgerEntry | undefined {
  const direct = findLedgerEntry(layout, plan.meta.slug, evidenceID)
  if (direct) return direct
  let names: string[] = []
  try {
    names = readdirSync(layout.quick).filter((name) => name.endsWith(".json"))
  } catch {
    return undefined
  }
  for (const name of names) {
    const quick = readQuickRecord(layout, name.replace(/\.json$/, ""))
    if (!quick) continue
    const entry = findLedgerEntry(layout, `quick-${quick.id}`, evidenceID)
    if (entry) return entry
  }
  return undefined
}

const taskReplays = store.list().map((task) => {
  const replay = store.replay(task.id)
  if (!replay.ok) findings.push(`${task.id}: replay ${replay.problems.join("; ")}`)
  if (task.status === "succeeded") {
    if (!task.result) findings.push(`${task.id}: succeeded without a result summary`)
    if (!task.evidenceID) findings.push(`${task.id}: succeeded without an evidenceID`)
    if (!task.evidence) findings.push(`${task.id}: succeeded without evidence`)
    if (task.evidence) {
      if (task.evidence.verdict !== "PASS") findings.push(`${task.id}: succeeded evidence verdict is ${task.evidence.verdict}`)
      if (task.evidence.artifactSummaries.length === 0) findings.push(`${task.id}: succeeded without an artifact summary`)
      if (task.evidence.commands.length === 0) findings.push(`${task.id}: succeeded without a command`)
      if (task.evidence.commands.some((command) => command.exitCode !== 0))
        findings.push(`${task.id}: succeeded with a failing command`)
    }
    if (task.evidenceID) {
      const entry = findTaskEvidence(task.evidenceID)
      if (!entry) findings.push(`${task.id}: succeeded evidence ${task.evidenceID} does not exist`)
      else {
        if (entry.verdict !== "PASS") findings.push(`${task.id}: succeeded evidence ${entry.id} is ${entry.verdict}`)
        if (entry.taskID !== task.id) findings.push(`${task.id}: succeeded evidence ${entry.id} belongs to task ${entry.taskID ?? "(none)"}`)
        if (entry.evidence.artifactSummaries.length === 0)
          findings.push(`${task.id}: succeeded evidence ${entry.id} has no artifact summary`)
        if (entry.evidence.commands.length === 0) findings.push(`${task.id}: succeeded evidence ${entry.id} has no command`)
        if (entry.evidence.commands.some((command) => command.exitCode !== 0))
          findings.push(`${task.id}: succeeded evidence ${entry.id} cites a failing command`)
        if (entry.evidence.commands.some((command) => !command.envHash || !command.receiptID))
          findings.push(`${task.id}: succeeded evidence ${entry.id} has an unrecorded command`)
      }
    }
  }
  return { taskID: task.id, status: task.status, evidenceID: task.evidenceID ?? null, replay }
})

if (!progress) findings.push("plan progress missing")
if (progress && progress.planHash !== plan.hash) findings.push("progress planHash does not match plan intent")
if (progress) {
  for (const item of plan.meta.items) {
    const state = progress.items[item.id]
    if (!state || state.status !== "done") continue
    if (state.evidenceIDs.length === 0) findings.push(`${plan.meta.id}/${item.id}: done without evidenceID`)
    for (const evidenceID of state.evidenceIDs) {
      const entry = findLedgerEntry(layout, plan.meta.slug, evidenceID)
      if (!entry) {
        findings.push(`${plan.meta.id}/${item.id}: evidence ${evidenceID} does not exist`)
        continue
      }
      if (entry.verdict !== "PASS") findings.push(`${plan.meta.id}/${item.id}: evidence ${evidenceID} is ${entry.verdict}`)
      if (entry.planID !== plan.meta.id)
        findings.push(`${plan.meta.id}/${item.id}: evidence ${evidenceID} belongs to plan ${entry.planID ?? "(none)"}`)
      if (entry.planItemID !== item.id)
        findings.push(`${plan.meta.id}/${item.id}: evidence ${evidenceID} belongs to item ${entry.planItemID ?? "(none)"}`)
      if (entry.evidence.artifactSummaries.length === 0)
        findings.push(`${plan.meta.id}/${item.id}: evidence ${evidenceID} has no artifact summary`)
      if (entry.evidence.commands.length === 0)
        findings.push(`${plan.meta.id}/${item.id}: evidence ${evidenceID} has no command`)
      if (entry.evidence.commands.some((command) => command.exitCode !== 0))
        findings.push(`${plan.meta.id}/${item.id}: evidence ${evidenceID} cites a failing command`)
      if (!entry.taskID) {
        findings.push(`${plan.meta.id}/${item.id}: done evidence ${evidenceID} has no taskID`)
      } else {
        const task = store.read(entry.taskID)
        if (!task) findings.push(`${plan.meta.id}/${item.id}: done evidence ${evidenceID} task ${entry.taskID} does not exist`)
        else {
          if (task.status !== "succeeded")
            findings.push(`${plan.meta.id}/${item.id}: done evidence ${evidenceID} task ${task.id} is ${task.status}`)
          if (task.evidenceID !== entry.id)
            findings.push(`${plan.meta.id}/${item.id}: done evidence ${entry.id} is not bound to task ${task.id}`)
        }
      }
    }
  }
}
const boulder = readBoulder(layout, plan.meta.id)

const output = {
  ok: findings.length === 0,
  project,
  planID: plan.meta.id,
  planHash: plan.hash,
  progressStatus: progress?.status ?? null,
  itemStatuses: progress?.items ?? {},
  ledger: { count: ledger.length, replay: ledgerReplay },
  boulder: boulder
    ? {
        status: boulder.status,
        resumeRequired: boulder.resumeRequired ?? false,
        continuationCount: boulder.continuationCount,
        lastDiffHash: boulder.lastDiffHash ?? null,
        stopReason: boulder.stopReason ?? null,
      }
    : null,
  tasks: taskReplays,
  findings,
}

console.log(JSON.stringify(output, null, 2))
process.exit(output.ok ? 0 : 1)
