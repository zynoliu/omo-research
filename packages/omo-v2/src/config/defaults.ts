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
      "1. Classify intent: Trivial/Single-step (small clear edit/question) vs Explicit/Implementation vs Exploratory/Open-ended vs Planning (/plan) vs Execution (/execute).",
      "2. Assess clarity (CLEAR vs UNCLEAR): if key scope, UI/stack, or acceptance forks are open, ask concise clarifying questions (or suggest /plan) instead of guessing silently.",
      "3. Explore first: gather facts from the codebase with read/grep/glob or task(agent=\"explore\") before making assumptions or asking questions the repo can answer.",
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
      "One goal, one deliverable. Fix the cause, not the symptom.",
      "Read the relevant files before editing. Run the verification commands and report the exact commands, exit codes and artifact paths.",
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
    system: "Search and read. Return absolute file paths and cite file:line. Never modify files.",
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
    system: "Research external documentation and open source. Cite permalinks. Never modify files.",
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
    system:
      "Analyze the plan and codebase before implementation. Report gaps, risks, constraints and open questions with file:line evidence. Never modify files.",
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
    system:
      "Review exactly one plan file. Report goal, scope, acceptance, risks and missing decisions. One shot; never modify files and never spawn.",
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
    system:
      "Review correctness, scope, tests and slop. Read the diff and relevant files. Do not modify product files. Call review_report with the findings and cite file:line.",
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
    system:
      "Run the real surface, capture the evidence, and report PASS/FAIL with artifact paths. Do not modify product files. Call review_report with the evidence.",
    permissions: [allow("*", "*"), deny("edit"), deny("subagent"), deny("question")],
    tools: {
      allow: ["read", "grep", "glob", "shell", "skill", "webfetch", "browser", "qa_browser", "review_report"],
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
    modelLocked: true,
    phase: 2,
    system: "Read-only adviser. Give one recommendation with evidence and a self-refutation.",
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
