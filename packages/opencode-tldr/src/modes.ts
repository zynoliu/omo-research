import { writeJsonAtomic } from "./storage/atomic"
import type { Layout } from "./storage/layout"
import { modePath } from "./storage/layout"
import { isoNow } from "./util/json"
import type { HostSession, Mode, OmoSessionMeta } from "./types"
import type { Logger } from "./log"
import { getSession, metaOf } from "./host"
import { modePermissions } from "./permissions"

export type ModeContext = {
  session: {
    get: (input: { sessionID: string }) => Promise<HostSession>
    update: (input: {
      sessionID: string
      metadata?: Record<string, unknown>
      permissions?: Array<{ action: string; resource: string; effect: "allow" | "deny" | "ask" }>
    }) => Promise<void>
  }
}

export async function setMode(
  ctx: ModeContext,
  layout: Layout,
  sessionID: string,
  mode: Mode,
  patch: OmoSessionMeta = {},
  log?: Logger,
): Promise<OmoSessionMeta> {
  const session = await getSession(ctx, sessionID)
  const omo: OmoSessionMeta = { ...metaOf(session), ...patch, mode }
  const permissions = modePermissions(mode, layout, omo.quickFiles)
  await ctx.session.update({
    sessionID,
    metadata: { ...(session.metadata ?? {}), tldr: omo },
    permissions,
  })
  writeJsonAtomic(modePath(layout, sessionID), {
    schemaVersion: 1,
    id: `mode_${sessionID}`,
    createdAt: isoNow(),
    updatedAt: isoNow(),
    sessionID,
    mode,
    ...(omo.planPath ? { planPath: omo.planPath } : {}),
    ...(omo.planHash ? { approvedPlanHash: omo.planHash } : {}),
    enteredAt: isoNow(),
    reason: "command",
  })
  log?.debug("mode.set", { sessionID, mode, omo, permissions })
  return omo
}

export async function readMode(ctx: ModeContext, sessionID: string): Promise<Mode> {
  const session = await getSession(ctx, sessionID)
  return metaOf(session).mode ?? "root"
}
