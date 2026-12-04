import type { HostSession, OmoSessionMeta } from "./types"
import type { Logger } from "./log"
import { fail } from "./errors"

export type HostSessionApi = {
  get: (input: { sessionID: string }) => Promise<HostSession>
  update: (input: {
    sessionID: string
    metadata?: Record<string, unknown>
    permissions?: Array<{ action: string; resource: string; effect: "allow" | "deny" | "ask" }>
  }) => Promise<void>
}

export function metaOf(session: HostSession | undefined): OmoSessionMeta {
  const omo = session?.metadata?.tldr
  return omo && typeof omo === "object" ? (omo as OmoSessionMeta) : {}
}

// One owner for "is this a child of another session": the host sets parentID for every
// spawned session, while omo mode marks the ones this plugin created. The stored value
// "subagent" is outside the Mode union (types.ts), so widen before comparing.
export function isChildSession(session: HostSession | undefined): boolean {
  if (!session) return false
  const mode: string | undefined = metaOf(session).mode
  return Boolean(session.parentID) || mode === "subagent"
}

export async function getSession(ctx: { session: HostSessionApi }, sessionID: string): Promise<HostSession> {
  return ctx.session.get({ sessionID })
}

/** Control-plane tools are main-session only; child sessions get a hard refusal. */
export async function assertMainSession(
  ctx: { session: HostSessionApi },
  log: Logger | undefined,
  context: { sessionID: string },
  tool = "control",
): Promise<void> {
  const session = await getSession(ctx, context.sessionID)
  if (isChildSession(session)) {
    log?.debug("control.denied", { sessionID: context.sessionID, tool })
    fail("E_PERMISSION_DENIED", "control-plane tools are main-session only")
  }
}

export async function updateSessionPermissions(
  ctx: { session: HostSessionApi },
  sessionID: string,
  permissions: Array<{ action: string; resource: string; effect: "allow" | "deny" | "ask" }>,
  log?: Logger,
): Promise<void> {
  await ctx.session.update({ sessionID, permissions })
  log?.debug("session.permissions", { sessionID, permissions })
}

export async function updateSessionMeta(
  ctx: { session: HostSessionApi },
  sessionID: string,
  patch: OmoSessionMeta,
  permissions?: Array<{ action: string; resource: string; effect: "allow" | "deny" | "ask" }>,
): Promise<HostSession> {
  const session = await getSession(ctx, sessionID)
  const metadata = { ...(session.metadata ?? {}), tldr: { ...metaOf(session), ...patch } }
  await ctx.session.update({ sessionID, metadata, ...(permissions ? { permissions } : {}) })
  return { ...session, metadata }
}

export async function lastAssistantUsage(
  ctx: { session: { context: (input: { sessionID: string }) => Promise<unknown> } },
  sessionID: string,
): Promise<{ inputTokens?: number; outputTokens?: number; cost?: number } | undefined> {
  const messages = (await ctx.session.context({ sessionID })) as Array<{
    type?: string
    tokens?: { input?: number; output?: number }
    cost?: number
  }>
  const assistant = [...messages].reverse().find((message) => message?.type === "assistant" && message.tokens)
  if (!assistant?.tokens) return undefined
  return {
    ...(assistant.tokens.input !== undefined ? { inputTokens: assistant.tokens.input } : {}),
    ...(assistant.tokens.output !== undefined ? { outputTokens: assistant.tokens.output } : {}),
    ...(assistant.cost !== undefined ? { cost: assistant.cost } : {}),
  }
}

export async function lastAssistantText(
  ctx: { session: { context: (input: { sessionID: string }) => Promise<unknown> } },
  sessionID: string,
): Promise<string> {
  const messages = (await ctx.session.context({ sessionID })) as Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>
  const textOf = (message: { content?: Array<{ type?: string; text?: string }> } | undefined) =>
    (message?.content ?? [])
      .filter((part) => part?.type === "text")
      .map((part) => part.text ?? "")
      .join("\n\n")
  // A resumed run can end on a tool-only assistant message; the run's answer is the last
  // assistant message that actually carries text.
  const assistant = [...messages].reverse().find((message) => message?.type === "assistant" && textOf(message).trim().length > 0)
  return textOf(assistant)
}
