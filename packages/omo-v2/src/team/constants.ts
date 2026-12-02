export const TEAM_MEMBER_TOOLS = [
  "team_status",
  "team_send_message",
  "team_task_create",
  "team_task_list",
  "team_task_get",
  "team_task_update",
  "team_shutdown_approve",
  "team_shutdown_reject",
] as const

export const TEAM_MAIN_TOOLS = [
  "team_create",
  "team_delete",
  "team_prune",
  "team_list",
  "team_shutdown_request",
  ...TEAM_MEMBER_TOOLS,
] as const

export const TEAM_TOOLS = [...TEAM_MAIN_TOOLS] as string[]

export const TEAM_SAFE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/
export const TEAM_SAFE_RUN_ID = /^team_[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/
