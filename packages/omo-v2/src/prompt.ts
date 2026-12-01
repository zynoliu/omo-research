import type { Mode, PlanMeta } from "../types"

export const PLAN_INSTRUCTION = [
  "You are in plan mode. Discuss and plan only.",
  "The only writable directory is the configured plan directory.",
  "Shell is read-only. Do not modify business files.",
  "When the plan is ready, write one plan file with YAML frontmatter and tell the user to run /approve.",
].join("\n")

export const EXECUTE_INSTRUCTION = [
  "You are in execute mode. Work one plan item at a time.",
  "You cannot edit business files directly. Call task with the executor and verify its result yourself.",
  "Every PASS needs a real artifact summary and replayable command argv.",
  "After verifying a child, call task_complete with the same-task PASS ledger or task_fail with the reason. A waiting task is not success.",
  "If the task has a worktree, verify it with worktree_read/worktree_status. After task_complete, call worktree_cleanup once before merge: it must refuse and snapshot a dirty worktree. Then worktree_merge, worktree_cleanup again for the clean worktree, and plan_item_update.",
  "A done plan item needs gates 1-5 PASS. Gates 1,2,5 are auto-evaluated; record gate 3 manual_qa with a real surface, steps and artifact or command log, and gate 4 adversarial_qa with a reproduction, using gate_record. gate_status must be PASS before plan_item_update done. A failed gate_replay makes the item FAIL.",
].join("\n")

export const REVIEW_INSTRUCTION = [
  "You are in review mode. Read only.",
  "Report correctness, scope, tests and evidence gaps. Do not modify product code.",
].join("\n")

export const QUICK_INSTRUCTION = [
  "You are in quick mode for one small, reversible request.",
  "Only the files declared by --files may be edited; declare scope and verification before writing.",
  "After verifying, call ledger_append with a real artifact summary and replayable command so the QuickRecord carries evidence.",
].join("\n")

export function modeInstruction(mode: Mode): string {
  if (mode === "plan") return PLAN_INSTRUCTION
  if (mode === "execute") return EXECUTE_INSTRUCTION
  if (mode === "review") return REVIEW_INSTRUCTION
  if (mode === "quick") return QUICK_INSTRUCTION
  return ""
}

export function assembleTaskPrompt(promptAppend: string, prompt: string): string {
  return [promptAppend.trim(), prompt.trim()].filter(Boolean).join("\n\n")
}

export function continuationText(plan: PlanMeta, itemID: string, count: number): string {
  const item = plan.items.find((entry) => entry.id === itemID)
  if (!item) return `Boulder continuation ${count}: plan ${plan.id} has no item ${itemID}.`
  const agent = item.agent ?? "executor"
  const category = item.category ? `, category "${item.category}"` : ""
  const worktree = item.worktree ? ", worktree: true" : ""
  return [
    `Boulder continuation ${count} for plan ${plan.id}.`,
    `Current item: ${item.id} - ${item.title}.`,
    item.description,
    `Acceptance: ${item.acceptance.join("; ") || "verify the result"}.`,
    "",
    "Do this now:",
    `1. Call task with agent "${agent}"${category}${worktree}, description "${item.title}", prompt "${item.description}".`,
    "2. When the task returns, call task_output and read the result. It reports the taskID and worktree (if any).",
    "3. Verify the acceptance criteria. If the task has a worktree, use worktree_read/worktree_status; otherwise use read-only shell and file reads.",
    "4. Call ledger_append with planID, planItemID, taskID (from task_output), verdict PASS or FAIL, summary, changedFiles, commands and artifactSummaries. For a command, run command_record first and pass receiptID, envHash and outputSha256 so the ledger can verify the actual child env and full output. For a worktree task, leave cwd unset or set it to the worktree path.",
    "5. On PASS call task_complete with the same taskID and the ledgerID. Before merging a worktree, record manual_qa with the worktree artifact and adversarial_qa with a reproduction, call worktree_cleanup once (it must refuse and snapshot the dirty worktree), call gate_replay for commandIndex 0 of the ledger, and spawn a code-reviewer task whose prompt requires review_report with taskID, planID and planItemID bound to this worktree task. worktree_merge requires all five gates, a replay record, and that reviewer PASS report.",
    "6. Call worktree_merge, then worktree_cleanup again to remove the clean worktree, then gate_status. A failed replay makes the item FAIL; gate_status must be PASS before plan_item_update done.",
    "7. Call plan_item_update with the ledgerID as evidenceID and status done.",
    "8. On FAIL call task_fail with the taskID and reason, then plan_item_update with status failed. Never remove a dirty worktree.",
    "Do not edit business files directly; delegate writes to the executor.",
  ].join("\n")
}
