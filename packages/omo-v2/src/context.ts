import type { Logger } from "./log"
import type { HostContextLike } from "./host-types"
import type { AgentProfile } from "./types"
import { getSession, metaOf } from "./host"
import { modeInstruction } from "./prompt"
import { TEAM_MEMBER_TOOLS } from "./team/constants"

export const CONTROL_TOOLS = [
  "task_output",
  "task_send",
  "task_cancel",
  "task_resume",
  "task_complete",
  "task_fail",
  "worktree_read",
  "worktree_status",
  "worktree_merge",
  "worktree_cleanup",
  "gate_record",
  "gate_status",
  "gate_replay",
  "task_list",
  "plan_item_update",
  "plan_interview",
  "ledger_append",
  "plan_status",
  "memory",
  "memory_apply_patch",
  "memory_search",
  "memory_read",
  "memory_status",
  "dag_start",
  "dag_status",
  "dag_node_output",
  "dag_retry",
  "dag_send",
  "dag_amend",
  "dag_pause",
  "dag_resume",
  "dag_cancel",
  "dag_list",
  "team_create",
  "team_delete",
  "team_prune",
  "team_list",
  "team_shutdown_request",
]

export type ContextEvent = {
  sessionID: string
  agent: string
  system: Array<{ type: string; text?: string }>
  tools: Record<string, unknown>
  messages: unknown[]
  options: unknown
}

export async function runContextHook(
  ctx: HostContextLike,
  log: Logger,
  event: ContextEvent,
  controlTools: string[] = CONTROL_TOOLS,
  agentProfiles?: Record<string, AgentProfile>,
): Promise<void> {
  const session = await getSession(ctx, event.sessionID)
  const meta = metaOf(session)
  const mode = session.parentID ? "subagent" : (meta.mode ?? "main")
  const instruction = modeInstruction(mode)
  if (instruction) event.system.push({ type: "text", text: instruction })
  if (meta.categoryPromptAppend) event.system.push({ type: "text", text: meta.categoryPromptAppend })

  const before = Object.keys(event.tools).sort()
  const remove = new Set<string>(["subagent", ...(meta.categoryToolDeny ?? [])])
  if (mode === "subagent") {
    remove.add("task")
    for (const tool of controlTools) {
      if (event.agent === "gate" && (tool === "gate_replay" || tool === "gate_status")) continue
      remove.add(tool)
    }
    if (!meta.teamRunID) for (const tool of TEAM_MEMBER_TOOLS) remove.add(tool)
    if (meta.categoryToolAllow) {
      for (const tool of Object.keys(event.tools)) {
        if (!meta.categoryToolAllow.includes(tool)) remove.add(tool)
      }
    }
    const profile = agentProfiles?.[event.agent]
    if (profile?.tools) {
      const allow = profile.tools.allow
      const deny = profile.tools.deny
      for (const tool of Object.keys(event.tools)) {
        if (deny?.includes(tool)) remove.add(tool)
        else if (allow && !allow.includes(tool)) remove.add(tool)
      }
    }
  }
  const removed: string[] = []
  for (const tool of remove) {
    if (event.tools[tool]) {
      delete event.tools[tool]
      removed.push(tool)
    }
  }
  log.debug("context", {
    sessionID: event.sessionID,
    agent: event.agent,
    mode,
    category: meta.category,
    categoryToolDeny: meta.categoryToolDeny,
    removed,
    toolsBefore: before,
    toolsAfter: Object.keys(event.tools).sort(),
    systemParts: event.system.length,
    messages: event.messages.length,
  })
}
