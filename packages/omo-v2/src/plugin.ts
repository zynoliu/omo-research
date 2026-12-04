import { Plugin } from "@opencode/plugin"
import { join, relative, resolve } from "node:path"
import { mkdirSync } from "node:fs"
import { loadConfig } from "./config/load"
import { createLayout } from "./storage/layout"
import { writeJsonAtomic } from "./storage/atomic"
import { projectLogger, registerObservabilityRpc } from "./observability"
import { applyAgentTransform } from "./agents"
import { registerTools } from "./tools"
import { registerCommands } from "./commands"
import { TaskStore } from "./task"
import { runContextHook, CONTROL_TOOLS } from "./context"
import { guardShell } from "./shell"
import { guardWriteScopeTool, shellScopeForSession, WRITE_TOOLS } from "./write-guard"
import { guardDocsWriteTool } from "./docs"
import { isControlPath } from "./permissions"
import { canonicalRoot, realOrResolved, within } from "./util/paths"
import { resolvePlan } from "./plan"
import { metaOf } from "./host"
import { modePermissions } from "./permissions"
import { readQuickRecord, assertQuickScope } from "./quick"
import { setMode } from "./modes"
import { errorMessage } from "./errors"
import { createBootEpoch, goalActiveSessions, maybeContinue, readBoulder, recoverBoulders, setGoalActive, writeBoulder } from "./execute"
import { handleChildExecution } from "./task"
import { recoverTasks, writeRecoverySummary } from "./recovery"
import { expireWriteScopes } from "./write-scope"
import { registerMemoryTools } from "./memory/tools"
import { registerMemoryCommands } from "./memory/commands"
import { compileMemoryBlock, type MemoryDeps } from "./memory/repo"
import { autoRecall } from "./memory/recall"
import { maybeStartFacts, finalizeFactsTask } from "./memory/facts"
import { finalizeReflectionForTask, recoverReflections, startReflection } from "./memory/reflection"
import { DagStore } from "./dag/store"
import { DagScheduler } from "./dag/scheduler"
import { registerDagTools } from "./dag/tools"
import { registerDagCommands } from "./dag/commands"
import { registerTeamTools } from "./team/tools"
import { registerTeamCommands } from "./team/commands"
import { recoverTeams } from "./team/lifecycle"
import { syncMemberByTask } from "./team/lifecycle"
import type { HostContextLike } from "./host-types"
import { isoNow } from "./util/json"

export default Plugin.define({
  id: "omo-v2",
  async setup(ctx) {
    const directory = canonicalRoot(ctx.location.directory)
    const controlRoot = canonicalRoot(ctx.location.project?.canonical ?? ctx.location.directory)
    const isWorktree = directory !== controlRoot
    if (directory === canonicalRoot(resolve(import.meta.dir, ".."))) return
    let loaded
    try {
      loaded = loadConfig({ directory: controlRoot, options: ctx.options as Record<string, unknown> })
    } catch (error) {
      try {
        mkdirSync(join(controlRoot, ".omo", "state"), { recursive: true })
        writeJsonAtomic(join(controlRoot, ".omo", "state", "config-error.json"), {
          at: isoNow(),
          error: errorMessage(error),
        })
      } catch {
        // The project may be read-only; the thrown error still reaches the host.
      }
      throw error
    }

    const layout = createLayout(controlRoot, loaded.config)
    const log = projectLogger(layout)
    const bootEpoch = createBootEpoch()
    const store = new TaskStore(layout, log)
    const host = ctx as unknown as HostContextLike
    const abort = new AbortController()
    const memoryDeps: MemoryDeps = { layout, config: loaded.config, log }
    let dagScheduler: DagScheduler | undefined

    log.debug("setup", {
      directory,
      controlRoot,
      isWorktree,
      bootEpoch,
      sources: loaded.sources,
      files: loaded.files,
      verificationCommands: loaded.config.limits.verificationCommands,
    })

    await ctx.agent.transform((editor: any) => {
      applyAgentTransform(editor, loaded.config, layout, log)
    })

    if (!isWorktree) {
      const dagStore = new DagStore({ layout, config: loaded.config, log })
      dagScheduler = new DagScheduler({
        ctx: host,
        layout,
        config: loaded.config,
        store,
        dag: dagStore,
        log,
        bootEpoch,
      })
      await ctx.tool.transform((editor: any) => {
        registerTools(editor, {
          ctx: host,
          layout,
          config: loaded.config,
          store,
          log,
          bootEpoch,
          sources: loaded.sources,
          files: loaded.files,
          onWorktree: (taskID: string, worktree: string, planID?: string) => {
            if (!planID) return
            const boulder = readBoulder(layout, planID)
            if (!boulder) return
            writeBoulder(layout, { ...boulder, worktree })
            log.debug("boulder.worktree", { planID, taskID, worktree })
          },
        })
        if (loaded.config.memory.enabled)
          registerMemoryTools(editor, { ctx: host, layout, config: loaded.config, log })
        if (loaded.config.dag.enabled)
          registerDagTools(editor, { ctx: host, layout, config: loaded.config, store, scheduler: dagScheduler as DagScheduler, log })
        if (loaded.config.team.enabled)
          registerTeamTools(editor, { ctx: host, layout, config: loaded.config, store, log, bootEpoch })
      })

      await ctx.command.transform((editor: any) => {
        registerCommands(editor, {
          ctx: host,
          layout,
          config: loaded.config,
          store,
          log,
          bootEpoch,
        })
        registerMemoryCommands(editor, { ctx: host, layout, config: loaded.config, store, log })
        registerDagCommands(editor, { ctx: host, layout, config: loaded.config, store, scheduler: dagScheduler as DagScheduler, log })
        if (loaded.config.team.enabled) registerTeamCommands(editor, { ctx: host, layout, config: loaded.config, store, log, bootEpoch })
      })

      try {
        const registered = await registerObservabilityRpc({ ctx: host, layout, store, bootEpoch, log })
        log.debug("rpc.ready", { registered })
      } catch (error) {
        log.debug("rpc.register.error", { error: errorMessage(error) })
      }
    }

    await ctx.tool.hook("execute.before", async (event: any) => {
      const input = (event.input ?? {}) as Record<string, unknown>
      const session = await ctx.session.get({ sessionID: event.sessionID })
      const meta = metaOf(session as any)
      const mode = meta.mode ?? "main"

      await guardDocsWriteTool({ ctx: host, layout, config: loaded.config, log }, session as any, {
        agent: typeof event.agent === "string" ? event.agent : undefined,
        tool: event.tool,
        input,
      })

      await guardWriteScopeTool({ ctx: host, layout, config: loaded.config, log }, session as any, {
        sessionID: event.sessionID,
        tool: event.tool,
        input,
      })

      if (meta.readOnly && WRITE_TOOLS.has(event.tool))
        throw new Error(`E_PERMISSION_DENIED: read-only DAG node cannot call ${event.tool}`)

      if (WRITE_TOOLS.has(event.tool) && !meta.writeScopeID) {
        const raw = [input.path, input.filePath, input.file].find((value) => typeof value === "string") as string | undefined
        if (raw) {
          const target = realOrResolved(layout.project, raw)
          if (isControlPath(layout, target))
            throw new Error(`E_PERMISSION_DENIED: control plane is plugin-only: ${raw}`)
          if (mode === "plan" && !within(layout.plans, target))
            throw new Error(
              `E_PLAN_MODE_READONLY: plan mode is read-only (only ${layout.plans}/*.md is writable, cannot ${event.tool} ${raw}). Do NOT write business files or paste code snippets for the user to copy; tell the user to run /execute to implement or /cancel to exit plan mode.`,
            )
          const quick = meta.quickID ? assertQuickScope(readQuickRecord(layout, meta.quickID)) : undefined
          const scope = meta.quickFiles ?? quick?.files
          if (scope) {
            const allowed = scope.some((file) => {
              const absolute = file.startsWith("/") ? file : join(layout.project, file)
              return realOrResolved(layout.project, absolute) === target
            })
            if (!allowed)
              throw new Error(`E_PERMISSION_DENIED: quick write outside declared files: ${raw}`)
          }
        }
      }

      if (event.tool === "subagent")
        throw new Error("E_PERMISSION_DENIED: built-in subagent is unavailable; use task")

      const gateTool = event.agent === "gate" && (event.tool === "gate_replay" || event.tool === "gate_status")
      if ((session as any).parentID && CONTROL_TOOLS.includes(event.tool) && !gateTool)
        throw new Error(`E_PERMISSION_DENIED: ${event.tool} is main-session only`)

      if (meta.categoryToolDeny?.includes(event.tool))
        throw new Error(`E_PERMISSION_DENIED: category denies tool ${event.tool}`)

      if (event.tool !== "shell") {
        log.debug("tool.before", { tool: event.tool, agent: event.agent, sessionID: event.sessionID, mode })
        return
      }

      const command = typeof input.command === "string" ? input.command : ""
      const workdir = typeof input.workdir === "string" ? input.workdir : undefined
      const scope = shellScopeForSession(
        { ctx: host, layout, config: loaded.config, log },
        session as any,
        meta,
        { directory, agent: event.agent, mode },
      )
      if (scope.profile === "write") {
        log.debug("shell.decision", {
          sessionID: event.sessionID,
          agent: event.agent,
          mode,
          profile: scope.profile,
          command,
          workdir,
          decision: { ok: true, delegated: "opencode" },
        })
        return
      }
      const decision = guardShell({
        command,
        root: scope.root,
        worktree: scope.worktree,
        ...(workdir ? { workdir } : {}),
        profile: scope.profile,
        verificationCommands: loaded.config.limits.verificationCommands,
      })
      log.debug("shell.decision", {
        sessionID: event.sessionID,
        agent: event.agent,
        mode,
        profile: scope.profile,
        command,
        workdir,
        decision,
      })
      if (!decision.ok) throw new Error(`${decision.code}: ${decision.reason}`)
    })

    await ctx.tool.hook("execute.after", async (event: any) => {
      log.debug("tool.after", {
        tool: event.tool,
        agent: event.agent,
        sessionID: event.sessionID,
        status: event.status,
        ...(event.status === "error" ? { error: errorMessage(event.error) } : {}),
      })
      if (event.status === "error" || !WRITE_TOOLS.has(event.tool)) return
      const input = (event.input ?? {}) as Record<string, unknown>
      const filePath = [input.path, input.filePath, input.file].find((value) => typeof value === "string") as string | undefined
      if (!filePath || !filePath.endsWith(".md")) return
      const resolvedTarget = realOrResolved(layout.project, filePath)
      if (!within(layout.plans, resolvedTarget)) return
      try {
        const session = await ctx.session.get({ sessionID: event.sessionID })
        if ((session as any).parentID) return
        const meta = metaOf(session as any)
        if (meta.mode !== "plan") return
        const loadedPlan = resolvePlan(layout, resolvedTarget)
        const relPath = relative(layout.project, loadedPlan.path)
        await ctx.session.update({
          sessionID: event.sessionID,
          metadata: {
            ...((session as any).metadata ?? {}),
            omo: { ...meta, planID: loadedPlan.meta.id, planPath: relPath },
          },
        })
        log.debug("plan.bound", { sessionID: event.sessionID, planID: loadedPlan.meta.id, planPath: relPath })
      } catch (error) {
        log.debug("plan.bind.skip", { sessionID: event.sessionID, filePath, error: errorMessage(error) })
      }
    })

    await ctx.session.hook("context", async (event: any) => {
      await runContextHook(host, log, event, CONTROL_TOOLS, loaded.config.agents)
      if (!loaded.config.memory.enabled) return
      const session = await ctx.session.get({ sessionID: event.sessionID })
      if ((session as any).parentID) return
      const meta = metaOf(session as any)
      try {
        const compiled = await compileMemoryBlock(memoryDeps)
        const headKey = compiled.heads.map((head) => `${head.scope}:${head.commit ?? "none"}`).join("|")
        if (compiled.block && meta.memoryCommit !== headKey) {
          event.system.push({ type: "text", text: compiled.block })
          await ctx.session.update({
            sessionID: event.sessionID,
            metadata: { ...((session as any).metadata ?? {}), omo: { ...meta, memoryCommit: headKey } },
          })
          log.debug("memory.context.injected", { sessionID: event.sessionID, bytes: Buffer.byteLength(compiled.block), heads: compiled.heads.length })
        }
        for (const diagnostic of compiled.diagnostics) log.debug("memory.context.diagnostic", { sessionID: event.sessionID, diagnostic })
      } catch (error) {
        log.debug("memory.context.error", { sessionID: event.sessionID, error: errorMessage(error) })
      }
    })

    await ctx.session.hook("prompt", async (event: any) => {
      const session = await ctx.session.get({ sessionID: event.sessionID })
      const meta = metaOf(session as any)
      if ((session as any).parentID) {
        const childMeta: Record<string, unknown> = { ...meta, mode: "subagent" }
        delete childMeta.planID
        delete childMeta.planPath
        delete childMeta.planHash
        delete childMeta.approvedPlanHash
        delete childMeta.quickID
        // quickFiles stays on the child so quick scope remains enforceable after the parent returns to main.
        if (
          meta.mode !== "subagent" ||
          meta.planID !== undefined ||
          meta.planPath !== undefined ||
          meta.planHash !== undefined ||
          meta.approvedPlanHash !== undefined ||
          meta.quickID !== undefined
        ) {
          await ctx.session.update({
            sessionID: event.sessionID,
            metadata: { ...((session as any).metadata ?? {}), omo: childMeta },
          })
        }
        return
      }
      const mode = meta.mode ?? "main"
      if (loaded.config.memory.enabled) {
        try {
          const recalled = await autoRecall(memoryDeps, {
            sessionID: event.sessionID,
            text: typeof event.prompt?.text === "string" ? event.prompt.text : "",
          })
          if (recalled) {
            event.prompt.text = `${event.prompt.text}\n\n${recalled.block}`
            log.debug("memory.recall.injected", { sessionID: event.sessionID, paths: recalled.paths.length })
          }
        } catch (error) {
          log.debug("memory.recall.error", { sessionID: event.sessionID, error: errorMessage(error) })
        }
        const steps = (meta.memoryTurns ?? 0) + 1
        if (loaded.config.memory.reflection.enabled && steps >= loaded.config.memory.reflection.trigger.stepCount) {
          meta.memoryTurns = 0
          void startReflection({ ctx: host, layout, config: loaded.config, store, log }, { sessionID: event.sessionID, trigger: "step-count" }).catch((error) =>
            log.debug("memory.reflect.auto.error", { sessionID: event.sessionID, error: errorMessage(error) }),
          )
        } else {
          meta.memoryTurns = steps
        }
      }
      await ctx.session.update({
        sessionID: event.sessionID,
        metadata: { ...((session as any).metadata ?? {}), omo: { ...meta, mode } },
        permissions: modePermissions(mode, layout, meta.quickFiles),
      })
      log.debug("session.permissions.applied", { sessionID: event.sessionID, mode })
    })

    if (!isWorktree) {
      await ctx.session.hook("experimental.idle", async (event: any) => {
        log.debug("idle", { sessionID: event.sessionID, background: event.background })
        await maybeContinue(
          { ctx: host, layout, store, bootEpoch, maxContinuations: loaded.config.limits.maxContinuations, log },
          event.sessionID,
          event.background ?? [],
          "idle",
        )
        await maybeStartFacts({ ctx: host, layout, config: loaded.config, store, log }, event.sessionID).catch((error) =>
          log.debug("memory.facts.idle.error", { sessionID: event.sessionID, error: errorMessage(error) }),
        )
      })
    }

    if (!isWorktree) {
    const events = ctx.event.subscribe({
      types: [
        "session.execution.succeeded",
        "session.execution.failed",
        "session.execution.interrupted",
        "rpc.opencode.goal.changed",
        "permission.asked",
        "permission.replied",
      ],
      signal: abort.signal,
    })
    void (async () => {
      try {
        for await (const event of events) {
          const data = (event as any).data ?? {}
          if (event.type === "rpc.opencode.goal.changed") {
            const sessionID = data?.sessionID
            if (typeof sessionID === "string") {
              const active = data?.goal?.status === "active"
              setGoalActive(sessionID, active)
              log.debug("goal.changed", { sessionID, status: data?.goal?.status ?? null })
            }
            continue
          }
          if (event.type.startsWith("permission.")) {
            log.debug("permission.event", {
              sessionID: data?.sessionID,
              type: event.type,
              permission: data?.permission ?? data?.action ?? null,
              status: data?.reply ?? data?.status ?? null,
            })
          }
          log.debug("event", { id: (event as any).id, type: event.type, sessionID: data?.sessionID })
          if (
            event.type === "session.execution.succeeded" ||
            event.type === "session.execution.failed" ||
            event.type === "session.execution.interrupted"
          ) {
            const childSessionID = typeof data?.sessionID === "string" ? data.sessionID : undefined
            if (childSessionID) {
              const kind = event.type.replace("session.execution.", "") as "succeeded" | "failed" | "interrupted"
              const record = await handleChildExecution(
                { ctx: host, layout, config: loaded.config, store, log },
                childSessionID,
                kind,
                (event as any).id,
                kind === "succeeded" ? undefined : (data?.error ?? data?.reason),
              )
              if (record) {
                await finalizeReflectionForTask({ ctx: host, layout, config: loaded.config, store, log }, record.id).catch((error) =>
                  log.debug("memory.reflect.finalize.error", { taskID: record.id, error: errorMessage(error) }),
                )
                await finalizeFactsTask({ ctx: host, layout, config: loaded.config, store, log }, record.id).catch((error) =>
                  log.debug("memory.facts.finalize.error", { taskID: record.id, error: errorMessage(error) }),
                )
                if (loaded.config.team.enabled)
                  await syncMemberByTask({ ctx: host, layout, config: loaded.config, store, log, bootEpoch }, record.id).catch((error) =>
                    log.debug("team.member.sync.error", { taskID: record.id, error: errorMessage(error) }),
                  )
                if (dagScheduler)
                  await dagScheduler.advanceTask(record.id).catch((error) =>
                    log.debug("dag.task.advance.error", { taskID: record.id, error: errorMessage(error) }),
                  )
              }
            }
            if (event.type !== "session.execution.succeeded" && typeof data?.sessionID === "string") {
              await maybeContinue(
                { ctx: host, layout, store, bootEpoch, maxContinuations: loaded.config.limits.maxContinuations, log },
                data.sessionID,
                [],
                event.type,
              )
            }
            if (typeof data?.sessionID === "string") {
              try {
                const session = await host.session.get({ sessionID: data.sessionID })
                if (!(session as any).parentID && metaOf(session as any).mode === "quick") {
                  await setMode(host, layout, data.sessionID, "main", { quickID: undefined, quickFiles: undefined }, log)
                  log.debug("quick.auto_main", { sessionID: data.sessionID, event: event.type })
                }
              } catch (error) {
                log.debug("quick.auto_main.error", { sessionID: data.sessionID, error: errorMessage(error) })
              }
            }
          }
        }
      } catch (error) {
        if (!abort.signal.aborted) log.debug("event.stream.error", { error: errorMessage(error) })
      }
    })()
    }

    if (!isWorktree) {
      const boulderRecovery = await recoverBoulders(layout, bootEpoch, log)
      log.debug("setup.ready", { boulderRecovery })
    void (async () => {
      try {
        const taskRecovery = await recoverTasks(host, layout, store, log)
        const expiredScopes = expireWriteScopes({ ctx: host, layout, config: loaded.config, log })
        const reflectionRecovery = await recoverReflections({ ctx: host, layout, config: loaded.config, store, log }).catch((error) => {
          log.debug("memory.reflect.recover.error", { error: errorMessage(error) })
          return []
        })
        const dagRecovery = dagScheduler
          ? await dagScheduler.recover().catch((error) => {
              log.debug("dag.recover.error", { error: errorMessage(error) })
              return []
            })
          : []
        const teamRecovery = loaded.config.team.enabled
          ? await recoverTeams({ ctx: host, layout, config: loaded.config, store, log, bootEpoch }).catch((error) => {
              log.debug("team.recover.error", { error: errorMessage(error) })
              return []
            })
          : []
        const recoveryPath = writeRecoverySummary(layout, {
          at: isoNow(),
          bootEpoch,
          tasks: taskRecovery,
          boulders: boulderRecovery,
          scopes: expiredScopes,
          reflections: reflectionRecovery,
          dags: dagRecovery,
          teams: teamRecovery,
        })
        log.debug("setup.done", { recoveryPath, expiredScopes: expiredScopes.length, reflections: reflectionRecovery.length, dags: dagRecovery.length, goalActiveSessions: [...goalActiveSessions] })
      } catch (error) {
        log.debug("recovery.error", { error: errorMessage(error) })
      }
    })()
    } else {
      log.debug("setup.ready.worktree", { directory, controlRoot })
    }

    return async () => {
      abort.abort()
      if (dagScheduler)
        await dagScheduler.pauseAll("session_shutdown").catch((error) =>
          log.debug("dag.shutdown.pause.error", { error: errorMessage(error) }),
        )
      log.debug("dispose", {})
    }
  },
})
