export function memberProtocol(input: {
  teamRunID: string
  name: string
  lead: string
  taskSummary?: string
}): string {
  return [
    `<team_member team="${input.teamRunID}" name="${input.name}" lead="${input.lead}">`,
    `You are member "${input.name}" of team ${input.teamRunID}. The lead is the main session.`,
    "You cannot spawn subagents. Use team_task_list and team_task_get to read the board, and team_task_update to claim or update your own task.",
    "Report progress to the lead with team_send_message ({ to: \"lead\" }); use team_send_message to peers when needed.",
    input.taskSummary ? `Your assignment: ${input.taskSummary}` : "Your assignment is in the message above this block.",
    "When the work is done, send one final message to the lead with what changed, the exact commands and results, and any artifact paths.",
    "A waiting child is not success. The lead verifies your work and records evidence.",
    "</team_member>",
  ].join("\n")
}

export function envelope(message: {
  messageID: string
  from: string
  kind: string
  createdAt: string
  correlationID?: string
  summary?: string
  body: string
}): string {
  const summary = message.summary ? ` summary="${message.summary.replace(/"/g, "'")}"` : ""
  const correlation = message.correlationID ? ` correlationId="${message.correlationID}"` : ""
  return [
    `<peer_message from="${message.from}" timestamp="${message.createdAt}" messageId="${message.messageID}" kind="${message.kind}"${correlation}${summary}>`,
    message.body,
    "</peer_message>",
    `messageId=${message.messageID}`,
  ].join("\n")
}
