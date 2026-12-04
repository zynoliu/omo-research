import type { PermissionRule } from "./types"

export type HostSessionLike = {
  id: string
  parentID?: string | null
  projectID?: string
  location?: { directory: string }
  agent?: string
  model?: { providerID: string; id: string; variant?: string }
  metadata?: Record<string, unknown> | null
  permissions?: PermissionRule[] | null
  title?: string
  outcome?: "succeeded" | "failed" | "interrupted"
  tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } }
  cost?: number
  time?: { created?: number; updated?: number; busy?: number; idle?: number }
}

export type HostContextLike = {
  location: {
    directory: string
    project?: { id: string; directory: string; canonical: string }
  }
  options: Record<string, unknown>
  session: {
    create: (input: {
      parentID?: string
      title?: string
      agent?: string
      model?: { providerID: string; id: string; variant?: string }
      metadata?: Record<string, unknown>
      permissions?: PermissionRule[]
    }) => Promise<HostSessionLike>
    prompt: (input: {
      sessionID: string
      text: string
      resume?: boolean
      delivery?: "steer" | "queue"
      metadata?: Record<string, unknown>
    }) => Promise<unknown>
    synthetic: (input: { sessionID: string; text: string; metadata?: Record<string, unknown> }) => Promise<unknown>
    interrupt: (input: { sessionID: string }) => Promise<unknown>
    update: (input: {
      sessionID: string
      metadata?: Record<string, unknown>
      permissions?: PermissionRule[]
    }) => Promise<unknown>
    get: (input: { sessionID: string }) => Promise<HostSessionLike>
    context: (input: { sessionID: string }) => Promise<unknown>
    move?: (input: { sessionID: string; directory: string; delivery?: "steer" | "queue" }) => Promise<unknown>
    list?: (input?: { parentID?: string; directory?: string }) => Promise<HostSessionLike[]>
  }
  worktree?: {
    create: (input: {
      projectID: string
      from?: string
      branch?: string
      directory?: string
      name?: string
    }) => Promise<{ directory: string }>
    remove: (input: { projectID: string; directory: string; force: boolean }) => Promise<void>
    list: (input: { projectID: string }) => Promise<Array<{ directory: string; type: "root" | "worktree" }>>
  }
  rpc?: {
    register: (
      definition: unknown,
      handlers: Record<string, (input: any, call?: any) => Promise<unknown>>,
    ) => Promise<unknown>
  }
  permission: {
    assert: (input: {
      sessionID: string
      action: string
      resources: string[]
      save?: string[]
      message?: string
      source?: { type: "tool"; messageID: string; id: string }
    }) => Promise<void>
  }
  event: {
    subscribe: (options?: { types?: string[]; signal?: AbortSignal }) => AsyncIterable<{
      id: string
      type: string
      data?: any
    }>
  }
}
