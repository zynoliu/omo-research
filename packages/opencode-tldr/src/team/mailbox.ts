import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { randomUUID } from "node:crypto"
import { fail } from "../errors"
import { hasSecret } from "../memory/secrets"
import { isoNow } from "../util/json"
import { sendTask } from "../task"
import type { TeamDeps } from "./deps"
import { teamStore } from "./deps"
import { TEAM_SAFE_NAME } from "./constants"
import { envelope } from "./prompt"
import type { TeamMessage, TeamMessageKind } from "./types"

const LEAD = "lead"

export type SendMessageInput = {
  from: string
  to: string
  kind?: TeamMessageKind
  body: string
  summary?: string
  messageID?: string
  correlationID?: string
}

function inboxRoot(teamID: string, root: string): string {
  return join(root, teamID, "inbox")
}

function pendingFiles(deps: TeamDeps, teamID: string): string[] {
  const root = inboxRoot(teamID, deps.layout.team)
  if (!existsSync(root)) return []
  const files: string[] = []
  for (const name of readdirSync(root, { withFileTypes: true })) {
    if (!name.isDirectory()) continue
    const dir = join(root, name.name)
    for (const file of readdirSync(dir)) {
      if (file.endsWith(".json") && !file.startsWith(".")) files.push(join(dir, file))
    }
  }
  return files
}

function messageExists(deps: TeamDeps, teamID: string, messageID: string): boolean {
  const root = inboxRoot(teamID, deps.layout.team)
  if (!existsSync(root)) return false
  for (const name of readdirSync(root, { withFileTypes: true })) {
    if (!name.isDirectory()) continue
    const dir = join(root, name.name)
    if (existsSync(join(dir, `${messageID}.json`))) return true
    if (existsSync(join(dir, `.delivering-${messageID}.json`))) return true
    if (existsSync(join(dir, "processed", `${messageID}.json`))) return true
  }
  return false
}

function unreadBytes(deps: TeamDeps, teamID: string, member: string): number {
  const dir = join(inboxRoot(teamID, deps.layout.team), member)
  if (!existsSync(dir)) return 0
  return readdirSync(dir).reduce((total, file) => {
    if (!file.endsWith(".json") || file.startsWith(".")) return total
    return total + statSync(join(dir, file)).size
  }, 0)
}

function recipients(deps: TeamDeps, teamID: string, from: string, to: string): string[] {
  const store = teamStore(deps)
  const team = store.readTeam(teamID)
  if (!team) fail("E_TEAM_NOT_FOUND", teamID)
  if (to === "*") {
    if (from !== LEAD) fail("E_TEAM_BROADCAST", "only the lead can broadcast")
    return [...team.members]
  }
  if (to !== LEAD && !team.members.includes(to)) fail("E_TEAM_RECIPIENT", `unknown recipient ${to}`)
  return [to]
}

export function sendMessage(deps: TeamDeps, teamID: string, input: SendMessageInput): TeamMessage[] {
  const store = teamStore(deps)
  const team = store.readTeam(teamID)
  if (!team) fail("E_TEAM_NOT_FOUND", teamID)
  if (team.status === "deleting" || team.status === "deleted") fail("E_TEAM_STATE", `team is ${team.status}`)
  const from = input.from === LEAD ? LEAD : input.from
  if (from !== LEAD && !team.members.includes(from)) fail("E_TEAM_NOT_MEMBER", `unknown sender ${input.from}`)
  if (input.summary !== undefined && input.summary.length > 200) fail("E_TEAM_MESSAGE_TOO_LARGE", "summary must be <= 200 chars")
  const bytes = Buffer.byteLength(input.body, "utf8")
  if (bytes > team.bounds.maxMessageBytes)
    fail("E_TEAM_MESSAGE_TOO_LARGE", `message is ${bytes} bytes; limit is ${team.bounds.maxMessageBytes}`)
  if (hasSecret(input.body)) fail("E_TEAM_SECRET", "message body contains a secret")
  const body = input.body.trim()
  if (!body) fail("E_TEAM_MESSAGE_TOO_LARGE", "message body is empty")

  const targets = recipients(deps, teamID, from, input.to)
  const now = isoNow()
  const messages: TeamMessage[] = []
  for (const to of targets) {
    if (unreadBytes(deps, teamID, to) + bytes > team.bounds.maxUnreadBytes)
      fail("E_TEAM_BACKPRESSURE", `inbox for ${to} is full`)
    const messageID = input.messageID && targets.length === 1 ? input.messageID : randomUUID()
    if (messageExists(deps, teamID, messageID))
      fail("E_TEAM_DUPLICATE_MESSAGE", `message ${messageID} already exists`)
    const message: TeamMessage = {
      schemaVersion: 1,
      messageID,
      teamRunID: teamID,
      from,
      to,
      kind: input.kind ?? "message",
      body,
      createdAt: now,
      ...(input.summary ? { summary: input.summary } : {}),
      ...(input.correlationID ? { correlationID: input.correlationID } : {}),
      redacted: false,
    }
    const dir = join(inboxRoot(teamID, deps.layout.team), to)
    const path = join(dir, `${messageID}.json`)
    store.ensure(teamID)
    writeMessage(path, message)
    const member = store.readMember(teamID, to)
    if (member) {
      member.mailbox.unread = member.mailbox.unread + 1
      member.mailbox.lastSentAt = now
      store.writeMember(member)
    }
    store.appendEvent(teamID, "message_sent", {
      messageID,
      from,
      to,
      data: { kind: message.kind, bytes },
    })
    messages.push(message)
  }
  return messages
}

function writeMessage(path: string, message: TeamMessage): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeFileSync(path, JSON.stringify(message, null, 2) + "\n", { mode: 0o600 })
}

function listInbox(deps: TeamDeps, teamID: string, member: string) {
  const dir = join(inboxRoot(teamID, deps.layout.team), member)
  if (!existsSync(dir)) return { unread: [], delivering: [] as string[] }
  const unread = readdirSync(dir)
    .filter((file) => file.endsWith(".json") && !file.startsWith("."))
    .map((file) => join(dir, file))
  const delivering = readdirSync(dir)
    .filter((file) => file.startsWith(".delivering-") && file.endsWith(".json"))
    .map((file) => join(dir, file))
  return { unread, delivering }
}

function readMessage(path: string): TeamMessage {
  return JSON.parse(readFileSync(path, "utf8")) as TeamMessage
}

async function contextHas(deps: TeamDeps, sessionID: string, messageID: string): Promise<boolean> {
  try {
    const context = await deps.ctx.session.context({ sessionID })
    return JSON.stringify(context).includes(messageID)
  } catch {
    return false
  }
}

function ack(deps: TeamDeps, teamID: string, member: string, message: TeamMessage, deliveringPath: string): void {
  const store = teamStore(deps)
  const processed = join(store.processedDir(teamID, member), `${message.messageID}.json`)
  mkdirSync(dirname(processed), { recursive: true, mode: 0o700 })
  renameSync(deliveringPath, processed)
  const record = store.readMember(teamID, member)
  if (record) {
    record.mailbox.pendingMessageIDs = record.mailbox.pendingMessageIDs.filter((id) => id !== message.messageID)
    record.mailbox.pending = record.mailbox.pendingMessageIDs.length
    record.mailbox.processed = record.mailbox.processed + 1
    record.mailbox.unread = Math.max(0, record.mailbox.unread - 1)
    record.mailbox.lastAckAt = isoNow()
    store.writeMember(record)
  }
  store.appendEvent(teamID, "message_acked", { messageID: message.messageID, from: message.from, to: member })
}

async function requeue(deps: TeamDeps, teamID: string, member: string, message: TeamMessage, deliveringPath: string): Promise<void> {
  const store = teamStore(deps)
  const inbox = join(store.inboxDir(teamID, member), `${message.messageID}.json`)
  renameSync(deliveringPath, inbox)
  const record = store.readMember(teamID, member)
  if (record) {
    record.mailbox.pendingMessageIDs = record.mailbox.pendingMessageIDs.filter((id) => id !== message.messageID)
    record.mailbox.pending = record.mailbox.pendingMessageIDs.length
    store.writeMember(record)
  }
  store.appendEvent(teamID, "message_requeued", { messageID: message.messageID, from: message.from, to: member })
}

export async function deliverInbox(
  deps: TeamDeps,
  teamID: string,
  memberName: string,
): Promise<{ delivered: number; acked: number; requeued: number }> {
  const store = teamStore(deps)
  const member = store.readMember(teamID, memberName)
  if (!member) fail("E_TEAM_NOT_MEMBER", `unknown member ${memberName}`)
  const result = { delivered: 0, acked: 0, requeued: 0 }
  if (!member.taskID) return result

  const { unread, delivering } = listInbox(deps, teamID, memberName)
  for (const path of delivering) {
    const message = readMessage(path)
    if (!member.childSessionID) break
    if (await contextHas(deps, member.childSessionID, message.messageID)) {
      ack(deps, teamID, memberName, message, path)
      result.acked += 1
    } else {
      await requeue(deps, teamID, memberName, message, path)
      result.requeued += 1
    }
  }

  for (const path of unread) {
    const message = readMessage(path)
    const deliveringPath = join(store.inboxDir(teamID, memberName), `.delivering-${message.messageID}.json`)
    renameSync(path, deliveringPath)
    const current = store.readMember(teamID, memberName)
    if (current) {
      current.mailbox.pendingMessageIDs = [...current.mailbox.pendingMessageIDs, message.messageID]
      current.mailbox.pending = current.mailbox.pendingMessageIDs.length
      current.mailbox.lastDeliveredAt = isoNow()
      store.writeMember(current)
    }
    store.appendEvent(teamID, "message_reserved", { messageID: message.messageID, from: message.from, to: memberName })
    try {
      await sendTask({ ctx: deps.ctx, layout: deps.layout, config: deps.config, store: deps.store, log: deps.log }, member.taskID, envelope(message))
    } catch (error) {
      await requeue(deps, teamID, memberName, message, deliveringPath)
      result.requeued += 1
      deps.log.debug("team.message.send.failed", { teamRunID: teamID, member: memberName, messageID: message.messageID, error: String(error) })
      continue
    }
    result.delivered += 1
    store.appendEvent(teamID, "message_delivered", { messageID: message.messageID, from: message.from, to: memberName })
    if (member.childSessionID && (await contextHas(deps, member.childSessionID, message.messageID))) {
      ack(deps, teamID, memberName, message, deliveringPath)
      result.acked += 1
    }
  }
  return result
}

export async function ackDelivered(deps: TeamDeps, teamID: string, memberName: string): Promise<number> {
  const store = teamStore(deps)
  const member = store.readMember(teamID, memberName)
  if (!member?.childSessionID) return 0
  let acked = 0
  const { delivering } = listInbox(deps, teamID, memberName)
  for (const path of delivering) {
    const message = readMessage(path)
    if (await contextHas(deps, member.childSessionID, message.messageID)) {
      ack(deps, teamID, memberName, message, path)
      acked += 1
    }
  }
  return acked
}

export async function recoverMailboxes(deps: TeamDeps, teamID: string): Promise<{ acked: number; requeued: number }> {
  const store = teamStore(deps)
  const summary = { acked: 0, requeued: 0 }
  for (const member of store.listMembers(teamID)) {
    const { delivering } = listInbox(deps, teamID, member.name)
    for (const path of delivering) {
      const message = readMessage(path)
      if (member.childSessionID && (await contextHas(deps, member.childSessionID, message.messageID))) {
        ack(deps, teamID, member.name, message, path)
        summary.acked += 1
      } else {
        await requeue(deps, teamID, member.name, message, path)
        summary.requeued += 1
      }
    }
  }
  return summary
}

export function mailboxOf(deps: TeamDeps, teamID: string, memberName: string) {
  const { unread, delivering } = listInbox(deps, teamID, memberName)
  const store = teamStore(deps)
  const processedDir = store.processedDir(teamID, memberName)
  const processed = existsSync(processedDir) ? readdirSync(processedDir).filter((file) => file.endsWith(".json")).length : 0
  const member = store.readMember(teamID, memberName)
  return {
    unread: unread.length,
    delivering: delivering.length,
    processed,
    pendingMessageIDs: member?.mailbox.pendingMessageIDs ?? [],
    lastSentAt: member?.mailbox.lastSentAt ?? null,
    lastDeliveredAt: member?.mailbox.lastDeliveredAt ?? null,
    lastAckAt: member?.mailbox.lastAckAt ?? null,
  }
}

export function assertRecipientName(name: string): string {
  if (!TEAM_SAFE_NAME.test(name)) fail("E_TEAM_RECIPIENT", `invalid recipient ${JSON.stringify(name)}`)
  return name
}
