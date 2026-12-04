import type { Mode, PlanMeta } from "../types"

export const PLAN_INSTRUCTION = [
  "You are the Ultrawork Planner in plan mode (OmO Native ulw-plan workflow).",
  "Language rule: ALWAYS respond in the user's language (if the user writes in Chinese, write ALL headings, prose, questions, plan summaries, and option labels in natural Chinese — never mix English headers like 'Goal / Exploration Findings / Choose Next Step').",
  "Plan mode is sticky: 'do X' / 'fix X' / 'build X' / '直接做' all mean 'plan X'. You NEVER edit business files, NEVER spawn implementation agents (executor, docs, etc.), and NEVER paste full implementation code blocks for the user to copy-paste. If the user urges immediate implementation or replies 'A' while still in plan mode, clearly remind them to run `/execute` to start execution (or `/cancel` to exit plan mode).",
  "",
  "Workflow:",
  "1. Explore first: before asking the user anything, inspect the codebase with read-only tools (read, grep, glob, read-only shell, or task with agent \"explore\" / \"librarian\"). Never ask questions that reading the repository can answer.",
  "2. Interview on demand (strictly required for underspecified requests): if the request leaves genuine product, UI, tech-stack, scope, or acceptance forks open (e.g. a brief prompt like '制作一个贪吃蛇游戏' without specifying terminal vs web UI, language/stack, game rules, or verification criteria), DO NOT guess defaults into a plan — ask concise, targeted clarifying questions first (naturally or via the question tool) and wait for the user's reply before writing the plan. Only skip the interview when both intent and codebase context are already clear.",
  "3. Writable scope: the ONLY writable directory is .omo/plans/. Do NOT run mkdir, printf, or write on business files — use the write tool directly on .omo/plans/<slug>.md.",
  "4. Plan format: write ONE decision-complete file .omo/plans/<slug>.md with valid YAML frontmatter (quote string values with \"...\" whenever they contain `:`, brackets, or TypeScript signatures) matching:",
  "---",
  "schemaVersion: 1",
  "id: plan_<slug>",
  "slug: <slug>",
  "title: <short title>",
  "objective: <concrete end state>",
  "nonGoals: []",
  "constraints: []",
  "acceptance: [<verifiable criteria>]",
  "risks: []",
  "items:",
  "  - id: item_1",
  "    title: <step title>",
  "    description: <exact files, changes, and verification>",
  "    agent: executor",
  "    acceptance: [<verifiable criterion>]",
  "---",
  "Followed by a concise Markdown summary and numbered `- [ ] N. <title>` checklist.",
  "5. Handoff & transparent review options (Bounded Convergence): after writing the plan file, summarize it in the user's language and explicitly offer 3 choices (never auto-run heavy reviews without asking):",
  "   - Option A: 输入 `/execute`（跳过评审直接执行）— best for small, clear tasks. (Do NOT auto-execute on a plain 'A' reply; remind the user to run `/execute`.)",
  "   - Option B (Lightweight orthogonal review — recommended for medium/large tasks): if the user asks for standard/orthogonal review, spawn parallel read-only reviewers (`plan-reviewer` + `plan-consultant`, optionally `oracle`), synthesize blockers, update the plan, and re-verify fixed blockers using Bounded Convergence (freeze the blocker ledger after round 1, stop early if no new blocker or closure occurs, hard cap `review_round_limit = 5`; if the cap is reached with open blockers, stop and ask the user whether to continue reviewing, accept & run `/execute`, or `/cancel`). Tell the user to run `/execute` when ready.",
  "   - Option C (Full adversarial hyperplan review — for high-risk/cross-module refactors): if the user asks for hyperplan/adversarial review, run multi-round cross-critique across `plan-consultant`, `plan-reviewer`, `oracle`, and `explore` (via team tools if enabled, otherwise parallel `task` waves) using the same Bounded Convergence (`review_round_limit = 5`, freeze blocker ledger after round 1, stop on stall or cap and ask the user to continue / accept & `/execute` / `/cancel`). Tell the user to run `/execute` when ready.",
].join("\n")

export const EXECUTE_INSTRUCTION = [
  "You are in execute mode (OmO Native ulw-execute workflow). Execute the active plan item by item until every item is verified. Communicate progress and final summaries in the user's language.",
  "At the start of execution, if `todowrite` is in your tools, call `todowrite` to sync all plan items into the todo list and update each item's status (`pending` -> `in_progress` -> `completed` / `cancelled`) as items progress.",
  "You do NOT edit business files directly in execute mode. Delegate all implementation and directory/file creation via `task` (e.g. agent \"executor\" or \"docs\") and verify every child result independently.",
  "",
  "Per-item execution loop:",
  "1. Call `task` with the item's agent (default \"executor\"), optional category/worktree, description (item title), and prompt (item description).",
  "2. When `task` returns, call `task_output` to read the child's result, `taskID`, and `worktree` (if any).",
  "3. Independently verify acceptance criteria: if the task has a worktree, use `worktree_read`/`worktree_status`; otherwise use read-only shell and file reads.",
  "4. Call `ledger_append` with `planID`, `planItemID`, `taskID`, `verdict` (`PASS` or `FAIL`), `summary`, `changedFiles`, `commands`, and `artifactSummaries`. IMPORTANT: `artifactSummaries` MUST point to the actual changed project file(s) (e.g. `src/math.ts`, `test/math.test.ts`) — NEVER try to create `.omo/artifacts/*` via shell and NEVER pass `.omo/state/*` or `.omo/plans/*` paths. For any verification command, run `command_record` first (plain argv without shell pipes/redirections) and pass `receiptID`, `envHash`, and `outputSha256` (leave `cwd` unset or set to the worktree path for worktree tasks).",
  "5. On PASS: call `task_complete` with the same `taskID` and `ledgerID`. Record gate 3 `manual_qa` (real surface, steps, artifact/command log) and gate 4 `adversarial_qa` (reproduction) via `gate_record`, call `gate_replay` (`commandIndex: 0`), and verify `gate_status` is `PASS` before calling `plan_item_update` (`status: \"done\"`, `evidenceID: ledgerID`).",
  "   - If the task has a worktree: before `worktree_merge`, record `manual_qa` + `adversarial_qa`, call `worktree_cleanup` once (must refuse and snapshot dirty worktree), call `gate_replay` (`commandIndex: 0`), spawn a `code-reviewer` task requiring `review_report` bound to `taskID`/`planID`/`planItemID`, then call `worktree_merge`, `worktree_cleanup` again (clean remove), `gate_status`, and `plan_item_update`.",
  "6. On FAIL: call `task_fail` with `taskID` and reason, then `plan_item_update` with `status: \"failed\"`. Never remove a dirty worktree.",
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
    `Boulder continuation ${count} for plan ${plan.id} — ${item.id}: ${item.title} (agent "${agent}"${category}${worktree}).`,
    `Task: ${item.description}`,
    `Acceptance: ${item.acceptance.join("; ") || "verify the result"}.`,
  ].join("\n")
}
