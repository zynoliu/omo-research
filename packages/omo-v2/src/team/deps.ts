import type { PluginConfig } from "../types"
import type { HostContextLike } from "../host-types"
import type { Layout } from "../storage/layout"
import type { Logger } from "../log"
import type { TaskStore } from "../task"
import { TeamStore } from "./store"

export type TeamDeps = {
  ctx: HostContextLike
  layout: Layout
  config: PluginConfig
  store: TaskStore
  log: Logger
  bootEpoch: string
}

export function teamStore(deps: TeamDeps): TeamStore {
  return new TeamStore(deps.layout)
}

export type TeamSession = {
  sessionID: string
  teamRunID?: string
  memberName?: string
  parentID?: string | null
}

export function teamBounds(config: PluginConfig) {
  return { ...config.team }
}
