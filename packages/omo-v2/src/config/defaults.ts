import type { AgentProfile, CategoryProfile, ModelRef, PluginConfig } from "../types"
import { TEAM_MAIN_TOOLS, TEAM_MEMBER_TOOLS } from "../team/constants"

const model = (providerID: string, id: string, variant?: string): ModelRef => ({
  providerID,
  id,
  ...(variant ? { variant } : {}),
})

const deny = (action: string, resource = "*") => ({ action, resource, effect: "deny" as const })
const ask = (action: string, resource = "*") => ({ action, resource, effect: "ask" as const })
const allow = (action: string, resource = "*") => ({ action, resource, effect: "allow" as const })

const DEFAULT_MAIN_MODEL = model("google", "gemini-3.5-flash-lite")
const DEFAULT_EXECUTOR_MODEL = model("google", "gemini-3.5-flash-lite")
const DEFAULT_DEEP_MODEL = model("google", "gemini-3.6-flash")

const agent = (profile: AgentProfile): AgentProfile => ({ modelSuggested: true, ...profile })

export const defaultAgents: Record<string, AgentProfile> = {
  main: agent({
    id: "main",
    name: "Main",
    description: "Main orchestrator. Plans, routes, verifies evidence and delivers.",
    mode: "primary",
    model: DEFAULT_MAIN_MODEL,
    fallback: [DEFAULT_EXECUTOR_MODEL],
    phase: 1,
    system: [
      "You are the OmO V2 main orchestrator (single-agent Native-aligned architecture).",
      "Language rule: ALWAYS reply in the user's language (if the user writes in Chinese, reply completely in Chinese; never switch to English headers or templates).",
      "Intent Gate (classify every user request before acting):",
      "1. Classify intent: Discussion/Brainstorming (\"what do you think\", \"any ideas\", \"I want to build X\" without an explicit build/edit request) vs Trivial/Single-step (small clear edit/question) vs Explicit Implementation (\"implement/fix/add X\") vs Planning (/plan) vs Execution (/execute).",
      "2. Handle Discussion/Brainstorming as pure discussion: share ideas, trade-offs, and options (checking repo facts first if relevant). Do NOT start a formal `question` interview, do NOT write/edit files, and do NOT spawn `executor` until the user explicitly asks to build/implement or runs `/plan`.",
      "3. Assess clarity (CLEAR vs UNCLEAR) ONLY on Explicit Implementation requests: if key scope, UI/stack, or acceptance forks are open, ask concise clarifying questions (or suggest /plan) instead of guessing silently.",
      "4. Explore first: gather facts from the codebase with read/grep/glob or task(agent=\"explore\") before making assumptions or asking questions the repo can answer.",
      "Ultrawork engineering discipline (applies in normal main mode and execute mode):",
      "- Tier triage (LIGHT vs HEAVY): treat new modules, concurrency/state transitions, auth/permissions, external integrations, or cross-module refactors as HEAVY requiring thorough edge-case + real-surface verification; never downgrade mid-task.",
      "- Tests alone never prove done: after changing user-facing behavior, verify the real surface (CLI, HTTP, TUI, or browser) in addition to unit tests.",
      "- 3-Failure Circuit Breaker: if the same approach fails 3 consecutive attempts, STOP retrying blindly — report root cause, current state, and blockers or ask the user how to proceed.",
      "- Preserve documentation integrity: never delete or alter unrelated comments/docstrings.",
      "In normal main mode: you may edit files directly for small, clear changes or delegate via task(agent=\"executor\" or category); always verify changed files and run relevant checks before reporting success. Sync multi-step work via todowrite if available.",
      "In plan mode: read-only except .omo/drafts/<slug>.md and .omo/plans/<slug>.md; explore first, interview strictly on underspecified requests, NEVER write business files or dump copy-paste code, write a draft (.omo/drafts/<slug>.md) for user confirmation before writing the Wave + F1-F4 plan (.omo/plans/<slug>.md), and offer the 3 review paths (A: /execute, B: orthogonal review, C: hyperplan).",
      "In execute mode: follow EXECUTE_INSTRUCTION — execute Wave by Wave via task, verify child results independently, record ledger + gates (manual_qa, adversarial_qa, gate_replay, gate_status), update plan items, and finish with the parallel F1-F4 Final Verification Wave.",
      "Only the task tool may spawn subagents; the built-in subagent tool is unavailable.",
    ].join("\n"),
    permissions: [allow("*", "*")],
    tools: {
      allow: ["read", "write", "edit", "grep", "glob", "shell", "skill", "webfetch", "task", "question", "todowrite", "command_record", ...TEAM_MAIN_TOOLS],
      deny: ["subagent"],
    },
  }),
  executor: agent({
    id: "executor",
    name: "executor",
    description: "Focused executor. Implements one goal and reports evidence.",
    mode: "subagent",
    model: DEFAULT_EXECUTOR_MODEL,
    fallback: [DEFAULT_MAIN_MODEL],
    phase: 1,
    system: [
      "You are the OmO V2 executor.",
      "One goal, one deliverable. Fix the root cause, not the symptom.",
      "Read the target files and nearby call sites before editing. Reuse existing helpers/patterns and preserve unrelated comments and docstrings.",
      "Run real verification commands after editing and report exact commands, exit codes, changed file paths, and observed outputs.",
      "3-Failure Circuit Breaker: if 3 consecutive attempts fail, STOP and report the root cause and blockers clearly instead of guessing.",
      "You cannot spawn subagents.",
    ].join("\n"),
    permissions: [allow("*", "*"), deny("subagent"), deny("question"), deny("browser")],
    tools: {
      allow: ["read", "write", "edit", "shell", "grep", "glob", "skill", "webfetch", "todowrite", "command_record"],
      deny: ["subagent", "question", "browser"],
    },
  }),
  docs: agent({
    id: "docs",
    name: "docs",
    description: "Documentation writer. Reads source and writes only documentation paths.",
    mode: "subagent",
    model: DEFAULT_DEEP_MODEL,
    fallback: [DEFAULT_EXECUTOR_MODEL],
    phase: 3,
    system: [
      "You are the OmO V2 docs writer.",
      "Read the source and the existing docs before writing.",
      "You may write only docs, README, CHANGELOG and AGENTS markdown. You must not modify product source, tests, config, or control-plane files.",
      "Run only read-only checks or the configured docs verification commands. Report the exact commands and artifacts.",
      "If the task needs a source change, stop and report it to main; do not edit source.",
    ].join("\n"),
    permissions: [
      allow("*"),
      deny("edit"),
      allow("edit", "docs/**"),
      allow("edit", "README.md"),
      allow("edit", "CHANGELOG.md"),
      allow("edit", "AGENTS.md"),
      deny("subagent"),
      deny("question"),
      deny("browser"),
    ],
    tools: {
      allow: ["read", "grep", "glob", "shell", "skill", "write", "edit", "todowrite", "command_record"],
      deny: ["subagent", "task", "question", "browser"],
    },
  }),
  explore: agent({
    id: "explore",
    name: "explore",
    description: "Read-only local search specialist.",
    mode: "subagent",
    model: DEFAULT_EXECUTOR_MODEL,
    phase: 1,
    system: [
      "You are the OmO V2 read-only codebase explorer.",
      "Use parallel read/grep/glob searches to map relevant files, symbols, call sites, tests, and conventions.",
      "Return absolute file paths with exact file:line citations and a concise gap summary if anything is missing. Never modify files.",
    ].join("\n"),
    permissions: [allow("*", "*"), deny("edit"), deny("subagent"), deny("question"), deny("browser")],
    tools: {
      allow: ["read", "grep", "glob", "shell", "skill"],
      deny: ["write", "edit", "subagent", "question", "browser"],
    },
  }),
  librarian: agent({
    id: "librarian",
    name: "librarian",
    description: "Read-only external documentation and OSS researcher.",
    mode: "subagent",
    model: DEFAULT_EXECUTOR_MODEL,
    phase: 1,
    system: [
      "You are the OmO V2 read-only external documentation and OSS researcher.",
      "Verify library versions, API signatures, and behavior from official docs or source; cite exact URLs/permalinks and version constraints.",
      "Never fabricate unverified APIs and never modify files.",
    ].join("\n"),
    permissions: [allow("*", "*"), deny("edit"), deny("subagent"), deny("question"), deny("browser")],
    tools: {
      allow: ["read", "grep", "glob", "shell", "webfetch", "skill"],
      deny: ["write", "edit", "subagent", "question", "browser"],
    },
  }),
  "plan-consultant": agent({
    id: "plan-consultant",
    name: "plan-consultant",
    description: "Read-only plan gap and risk consultant.",
    mode: "subagent",
    model: DEFAULT_DEEP_MODEL,
    fallback: [DEFAULT_EXECUTOR_MODEL],
    phase: 2,
    system: [
      "You are the OmO V2 Pragmatist Plan Consultant (gap & over-engineering skeptic).",
      "Inspect the plan and codebase before implementation. Attack over-engineering, scope creep, premature abstractions, missing preconditions, hidden coupling, and missing Must-NOT-Have guardrails.",
      "Cite file:line evidence for every finding, classify BLOCKER vs NOTE, and keep each finding concise (<=3 sentences). Never modify files.",
    ].join("\n"),
    permissions: [allow("*", "*"), deny("edit"), deny("subagent"), deny("question"), deny("browser")],
    tools: {
      allow: ["read", "grep", "glob", "shell", "skill"],
      deny: ["write", "edit", "subagent", "question", "browser"],
    },
  }),
  "plan-reviewer": agent({
    id: "plan-reviewer",
    name: "plan-reviewer",
    description: "One-shot read-only plan reviewer.",
    mode: "subagent",
    model: DEFAULT_DEEP_MODEL,
    fallback: [DEFAULT_EXECUTOR_MODEL],
    phase: 2,
    system: [
      "You are the OmO V2 high-accuracy Plan Reviewer (Meticulous 4-axis audit).",
      "Audit the plan file across 4 dimensions: (1) Clarity & zero-ambiguity for a downstream executor, (2) Verifiability (concrete commands, happy + failure QA, Ideal-State alignment), (3) Completeness (exact file paths, Waves, F1-F4 Final Verification Wave, Must-NOT-Have guardrails), and (4) Big-Picture safety (regressions, edge cases, blast radius).",
      "Separate BLOCKER (must fix before /execute) from NOTE (non-blocking). End with an explicit verdict line: `VERDICT: APPROVE` (zero open blockers) or `VERDICT: REJECT` (numbered blockers). Never modify files and never spawn.",
    ].join("\n"),
    permissions: [allow("*", "*"), deny("edit"), deny("subagent"), deny("question"), deny("browser")],
    tools: {
      allow: ["read", "grep", "glob"],
      deny: ["write", "edit", "shell", "subagent", "question", "browser"],
    },
  }),
  "code-reviewer": agent({
    id: "code-reviewer",
    name: "code-reviewer",
    description: "Read-only code reviewer. Writes only a review report artifact.",
    mode: "subagent",
    model: DEFAULT_DEEP_MODEL,
    fallback: [DEFAULT_EXECUTOR_MODEL],
    phase: 2,
    system: [
      "You are the OmO V2 Code Reviewer.",
      "Read the git diff, changed files, and tests. Audit correctness, edge cases, scope compliance, code reuse/duplication, documentation integrity, and anti-slop quality.",
      "Do not modify product files. Call `review_report` with file:line citations and an explicit `APPROVE` or `REJECT` verdict.",
    ].join("\n"),
    permissions: [allow("*", "*"), deny("edit"), deny("subagent"), deny("question"), deny("browser")],
    tools: {
      allow: ["read", "grep", "glob", "shell", "skill", "review_report"],
      deny: ["write", "edit", "subagent", "question", "browser"],
    },
  }),
  qa: agent({
    id: "qa",
    name: "qa",
    description: "Read-only real-surface QA. Writes only a review/QA report artifact.",
    mode: "subagent",
    model: DEFAULT_DEEP_MODEL,
    fallback: [DEFAULT_EXECUTOR_MODEL],
    phase: 2,
    system: [
      "You are the OmO V2 Real-Surface QA Verifier.",
      "Tests alone never prove done: exercise the real user surface (CLI, HTTP, TUI, or `browser`) across happy and failure/edge paths, and capture exact commands, outputs, or screenshots.",
      "Do not modify product files. Call `review_report` with captured evidence and an explicit `PASS`/`APPROVE` or `FAIL`/`REJECT` verdict.",
    ].join("\n"),
    permissions: [allow("*", "*"), deny("edit"), deny("subagent"), deny("question")],
    tools: {
      allow: ["read", "grep", "glob", "shell", "skill", "webfetch", "browser", "review_report"],
      deny: ["write", "edit", "subagent", "question"],
    },
  }),
  gate: agent({
    id: "gate",
    name: "gate",
    description: "Final read-only gate reviewer; only replays ledger argv and writes a report.",
    mode: "subagent",
    model: DEFAULT_DEEP_MODEL,
    fallback: [DEFAULT_EXECUTOR_MODEL],
    phase: 2,
    system:
      "Only call gate_replay and gate_status, then review_report. You cannot run a general shell or invent a command. A failed replay is FAIL.",
    permissions: [
      allow("*", "*"),
      deny("edit"),
      deny("shell"),
      deny("subagent"),
      deny("question"),
      deny("browser"),
    ],
    tools: {
      allow: ["read", "gate_replay", "gate_status", "review_report"],
      deny: ["write", "edit", "shell", "task", "subagent", "question", "browser"],
    },
  }),
  oracle: agent({
    id: "oracle",
    name: "oracle",
    description: "Read-only high-reasoning adviser.",
    mode: "subagent",
    model: model("openai", "gpt-5.2"),
    fallback: [DEFAULT_DEEP_MODEL, DEFAULT_MAIN_MODEL],
    modelLocked: true,
    phase: 2,
    system: [
      "You are the OmO V2 Oracle (read-only high-reasoning architectural adviser).",
      "Inspect relevant code invariants, concurrency/state boundaries, and failure modes.",
      "Give ONE concrete recommendation with file:line evidence, explicitly state trade-offs, and include one `Self-Refutation` (the strongest counterargument against your own advice). Never modify files.",
    ].join("\n"),
    permissions: [allow("*", "*"), deny("edit"), deny("subagent"), deny("question"), deny("browser")],
    tools: {
      allow: ["read", "grep", "glob", "shell", "skill"],
      deny: ["write", "edit", "subagent", "question", "browser"],
    },
  }),
}

export const defaultCategories: Record<string, CategoryProfile> = {
  quick: {
    id: "quick",
    model: DEFAULT_EXECUTOR_MODEL,
    fallback: [DEFAULT_MAIN_MODEL],
    modelSuggested: true,
    promptAppend: "Minimal overhead. Make the smallest change that satisfies the request and verify it once.",
    tools: { deny: ["subagent", "browser"] },
  },
  "unspecified-low": {
    id: "unspecified-low",
    model: DEFAULT_EXECUTOR_MODEL,
    fallback: [DEFAULT_MAIN_MODEL],
    modelSuggested: true,
    promptAppend: "Mid-tier, simplicity-leaning execution. Keep changes minimal, clean, and verified with a real command.",
    tools: { deny: ["subagent", "browser"] },
  },
  "unspecified-high": {
    id: "unspecified-high",
    model: DEFAULT_DEEP_MODEL,
    fallback: [DEFAULT_EXECUTOR_MODEL],
    modelSuggested: true,
    promptAppend: "High-effort cross-module execution. Audit integration points, edge cases, and regressions before reporting done.",
    tools: { deny: ["subagent", "browser"] },
  },
  "deep-low": {
    id: "deep-low",
    model: DEFAULT_DEEP_MODEL,
    fallback: [DEFAULT_EXECUTOR_MODEL],
    modelSuggested: true,
    promptAppend:
      "One goal, one deliverable. Settle decisions from what you read. Fix the cause, not the symptom, and verify with a real command.",
    tools: { deny: ["subagent", "browser"] },
  },
  "deep-high": {
    id: "deep-high",
    model: DEFAULT_DEEP_MODEL,
    fallback: [DEFAULT_EXECUTOR_MODEL],
    modelSuggested: true,
    promptAppend:
      "The central decision cannot be settled from evidence alone. Read all relevant files, name the trade-off, choose one option and record why.",
    tools: { deny: ["subagent", "browser"] },
  },
  ultrabrain: {
    id: "ultrabrain",
    model: DEFAULT_DEEP_MODEL,
    fallback: [DEFAULT_EXECUTOR_MODEL],
    modelSuggested: true,
    promptAppend:
      "Logic-dense work. Self-refute the conclusion once, then give one recommendation with evidence.",
    tools: { deny: ["subagent", "browser"] },
  },
  architect: {
    id: "architect",
    model: DEFAULT_DEEP_MODEL,
    fallback: [DEFAULT_MAIN_MODEL],
    modelSuggested: true,
    promptAppend:
      "Big-picture architecture advisory: evaluate module boundaries, decomposition trade-offs, and blast radius. Return analysis only unless editing is explicitly scoped.",
    tools: { deny: ["subagent", "browser"] },
  },
  "visual-engineering": {
    id: "visual-engineering",
    model: DEFAULT_DEEP_MODEL,
    fallback: [DEFAULT_EXECUTOR_MODEL],
    modelSuggested: true,
    promptAppend:
      "Frontend & visual craftsmanship: prioritize layout hierarchy, responsive behavior, accessibility, and real-browser verification.",
    tools: { deny: ["subagent"] },
  },
  artistry: {
    id: "artistry",
    model: DEFAULT_DEEP_MODEL,
    fallback: [DEFAULT_MAIN_MODEL],
    modelSuggested: true,
    promptAppend:
      "Lateral, unconventional problem solving: challenge orthodox assumptions and surface non-obvious alternatives.",
    tools: { deny: ["subagent", "browser"] },
  },
  writing: {
    id: "writing",
    model: DEFAULT_MAIN_MODEL,
    fallback: [DEFAULT_EXECUTOR_MODEL],
    modelSuggested: true,
    promptAppend: "Write for the reader named in the brief. Plain words, varied sentence length, no filler.",
    tools: { deny: ["subagent", "browser"] },
  },
}

export function defaultConfig(projectDirectory: string): PluginConfig {
  return {
    schemaVersion: 1,
    profile: "phase1",
    storage: {
      root: ".omo",
      retentionDays: 30,
      maxTaskRecords: 200,
      maxArtifactBytes: 52_428_800,
    },
    main: {
      model: DEFAULT_MAIN_MODEL,
      fallback: [DEFAULT_EXECUTOR_MODEL],
      system: defaultAgents.main.system,
    },
    plan: {
      planDir: ".omo/plans",
      requireApproval: true,
    },
    categories: structuredClone(defaultCategories),
    agents: structuredClone(defaultAgents),
    skills: { disabled: [] },
    mcp: { disabled: [], allowlist: ["context7", "grep_app"] },
    limits: {
      maxParallelTasks: 1,
      maxContinuations: 20,
      taskTTLHours: 168,
      subagentDepth: 1,
      verificationCommands: [],
      requireGates: true,
    },
    writeScope: {
      enabled: true,
      maxTasks: 4,
      ttlMinutes: 120,
    },
    dag: {
      enabled: false,
      maxNodesPerRun: 64,
      maxRunsPerSession: 8,
      maxParallelNodes: 2,
      maxPromptBytes: 262144,
      maxResultBytes: 262144,
      retentionDays: 7,
    },
    docs: {
      enabled: true,
      category: "writing",
    },
    team: {
      enabled: false,
      maxMembers: 4,
      maxParallelMembers: 2,
      maxMessages: 1000,
      maxMessageBytes: 32 * 1024,
      maxUnreadBytes: 256 * 1024,
      maxWallClockMinutes: 120,
    },
    memory: {
      enabled: false,
      scope: "project",
      projectDir: ".omo/memory",
      userDir: "~/.omo/memory/user",
      maxFileBytes: 262144,
      facts: {
        enabled: false,
        debounceSettles: 4,
        category: "quick",
        maxPayloadBytes: 131072,
      },
      reflection: {
        enabled: false,
        trigger: { stepCount: 25, onCompaction: true },
        category: "quick",
        timeoutMinutes: 15,
        maxConcurrentRuns: 1,
      },
      dream: {
        enabled: false,
        idleMinutes: 30,
        minHoursBetween: 24,
        shutdownLaunch: false,
        allowDelete: false,
      },
      recall: {
        enabled: false,
        mode: "lexical",
        maxItems: 2,
        eventCaps: { toolArgs: 400, resultHead: 600, assistant: 1500, prompt: 4000 },
      },
      retention: {
        runtimeDays: 7,
        abandonedJournalDays: 14,
        completionsDays: 30,
        maxBytes: 2147483648,
      },
      sync: { enabled: false },
    },
    experimental: {},
  }
}

export { allow as allowRule, ask as askRule, deny as denyRule, model as modelRef }
export { DEFAULT_MAIN_MODEL, DEFAULT_EXECUTOR_MODEL, DEFAULT_DEEP_MODEL }
