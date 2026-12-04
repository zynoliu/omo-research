import type { TeamDeps } from "./deps"
import { teamStore } from "./deps"
import { getSession, metaOf } from "../host"
import { errorMessage } from "../errors"
import { cancelTeam, closeTeam, openTeamRequest, pruneTeams, teamSnapshot } from "./lifecycle"

export type TeamCommandDeps = TeamDeps

type Invocation = { sessionID: string; prompt?: { text?: string } }

function textOf(input: Invocation): string {
  return (input.prompt?.text ?? "").trim()
}

async function notify(deps: TeamDeps, sessionID: string, text: string): Promise<void> {
  await deps.ctx.session.synthetic({ sessionID, text })
}

export function registerTeamCommands(editor: { add: (definition: unknown) => void }, deps: TeamCommandDeps): void {
  const add = (name: string, description: string, execute: (input: Invocation) => Promise<void>) =>
    editor.add({ name, description: `(omo-v2) ${description}`, execute: (input: Invocation) => execute(input) })
  const store = teamStore(deps)

  add("team", "Open a team: record the request and wait for team_create.", async (input) => {
    try {
      const record = await openTeamRequest(deps, input.sessionID, textOf(input) || "team")
      await notify(deps, input.sessionID, `Team ${record.id} is planning. Call team_create with members. Request digest ${record.requestDigest.slice(0, 12)}.`)
    } catch (error) {
      await notify(deps, input.sessionID, errorMessage(error))
    }
  })

  add("team-status", "Show the active team, members, task board and mailbox.", async (input) => {
    try {
      const session = await getSession(deps.ctx, input.sessionID)
      const meta = metaOf(session)
      const requested = textOf(input)
      const teamID = requested || meta.teamRunID
      if (!teamID) return notify(deps, input.sessionID, "E_TEAM_NOT_FOUND: no team in this session")
      const snapshot = teamSnapshot(deps, teamID)
      const lines = [
        `Team ${snapshot.team.id} (${snapshot.team.status}) name=${snapshot.team.name}`,
        ...snapshot.members.map((member) => `- ${member.name}: ${member.status} task=${member.taskID ?? "none"} unread=${member.mailbox.unread} processed=${member.mailbox.processed}`),
        ...snapshot.tasks.map((task) => `- task ${task.id} [${task.status}] ${task.subject}${task.owner ? ` owner=${task.owner}` : ""}`),
      ]
      await notify(deps, input.sessionID, lines.join("\n"))
    } catch (error) {
      await notify(deps, input.sessionID, errorMessage(error))
    }
  })

  add("team-list", "List team runs in this project.", async (input) => {
    try {
      const teams = store.listTeams()
      if (teams.length === 0) return notify(deps, input.sessionID, "No teams.")
      await notify(deps, input.sessionID, teams.map((team) => `${team.id} ${team.status} members=${team.members.length} ${team.name}`).join("\n"))
    } catch (error) {
      await notify(deps, input.sessionID, errorMessage(error))
    }
  })

  add("team-close", "Close the active team after the closure contract is satisfied.", async (input) => {
    try {
      const session = await getSession(deps.ctx, input.sessionID)
      const meta = metaOf(session)
      const requested = textOf(input)
      const result = await closeTeam(deps, input.sessionID, { ...(requested ? { teamRunID: requested } : {}) })
      await notify(deps, input.sessionID, `Team ${result.team.id} deleted. closure=${JSON.stringify(result.closure)}`)
    } catch (error) {
      await notify(deps, input.sessionID, errorMessage(error))
    }
  })

  add("team-cancel", "Cancel every member and mark the team failed; the mailbox is preserved.", async (input) => {
    try {
      const session = await getSession(deps.ctx, input.sessionID)
      const meta = metaOf(session)
      const requested = textOf(input)
      const team = await cancelTeam(deps, input.sessionID, requested || meta.teamRunID)
      await notify(deps, input.sessionID, `Team ${team.id} terminated as ${team.status}. Mailbox and board preserved.`)
    } catch (error) {
      await notify(deps, input.sessionID, errorMessage(error))
    }
  })

  add("team-prune", "Archive and remove deleted team run directories (--force, --dry-run, --include-failed).", async (input) => {
    try {
      const tokens = textOf(input).split(/\s+/).filter(Boolean)
      const force = tokens.includes("--force")
      const dryRun = tokens.includes("--dry-run")
      const includeFailed = tokens.includes("--include-failed")
      const teamRunID = tokens.find((token) => !token.startsWith("--"))
      const result = await pruneTeams(deps, input.sessionID, {
        ...(teamRunID ? { teamRunID } : {}),
        ...(force ? { force: true } : {}),
        ...(dryRun ? { dryRun: true } : {}),
        ...(includeFailed ? { includeFailed: true } : {}),
      })
      await notify(
        deps,
        input.sessionID,
        `${dryRun ? "[dry-run] " : ""}pruned=${result.pruned.length} skipped=${result.skipped.length}${result.pruned.length > 0 ? ` ids=${result.pruned.map((item) => item.teamRunID).join(",")}` : ""}`,
      )
    } catch (error) {
      await notify(deps, input.sessionID, errorMessage(error))
    }
  })
}
