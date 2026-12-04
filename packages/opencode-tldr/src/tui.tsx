import { For, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import type { Context } from "@opencode/plugin/tui"
import { OMO_RPC } from "./rpc-definition"
import { artifactLines, ledgerLines, NO_SESSION, paginateLines, planLines, RPC_UNAVAILABLE, tabBar, teamLines } from "./tui-data"
import { handleOverlayKey, runInterview, TUI_VIEWS, tuiCommands, type TuiViewKind } from "./tui-plan"

let activeSession: string | undefined

function captureSession(context: any): string | undefined {
  try {
    const current = context.ui?.router?.current?.()
    if (current?.type === "session" && typeof current.sessionID === "string") activeSession = current.sessionID
  } catch {
    return activeSession
  }
  return activeSession
}

async function loadLines(context: any, kind: TuiViewKind, sessionID: string): Promise<string[]> {
  const client = context.client.rpc(OMO_RPC)
  if (kind === "plan") return planLines(await client.planDetail({ sessionID }))
  if (kind === "ledger") return ledgerLines(await client.ledger({ sessionID, limit: 200 }))
  if (kind === "artifacts") return artifactLines(await client.artifacts({ sessionID, limit: 200 }))
  const [listData, detailData] = await Promise.all([
    client.teams({ sessionID }),
    client.team({ sessionID }).catch(() => null),
  ])
  return teamLines(listData, detailData)
}

function View(context: any, initialKind: TuiViewKind, sessionID: string) {
  const [tab, setTab] = createSignal<TuiViewKind>(initialKind)
  const [lines, setLines] = createSignal<string[]>(["loading..."])
  const [page, setPage] = createSignal<number>(0)
  const [error, setError] = createSignal<string | null>(null)

  const paged = createMemo(() => paginateLines(lines(), page()))

  const refresh = async (targetTab = tab()) => {
    try {
      const next = await loadLines(context, targetTab, sessionID)
      setLines(next)
      setError(null)
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : JSON.stringify(cause)
      setLines([])
      setError(`${RPC_UNAVAILABLE}${reason}`)
    }
  }

  onMount(() => {
    void refresh(initialKind)
    const emitter = context.renderer?.keyInput ?? context.renderer?._keyHandler
    const onKey = (key: any) => {
      const action = handleOverlayKey(key, { tab: tab(), page: paged().page, totalPages: paged().totalPages })
      if (!action) return
      if (action.action === "tab") {
        setTab(action.tab)
        setPage(0)
        setLines(["loading..."])
        void refresh(action.tab)
      } else if (action.action === "refresh") {
        void refresh(tab())
      } else if (action.action === "page") {
        setPage(action.page)
      }
    }
    try {
      emitter?.on?.("keypress", onKey)
    } catch {}
    onCleanup(() => {
      try {
        emitter?.off?.("keypress", onKey)
      } catch {}
    })
  })

  return (
    <box flexDirection="column" padding={1}>
      <text>{`${TUI_VIEWS[tab()].title}  session=${sessionID}`}</text>
      <text>{tabBar(tab())}</text>
      <text>{`read-only | 1-4/tab views | r refresh | n/p page (${paged().page + 1}/${paged().totalPages}) | esc close`}</text>
      {error() ? <text>{error()}</text> : null}
      <For each={paged().slice}>{(line) => <text>{line}</text>}</For>
    </box>
  )
}

function open(context: any, kind: TuiViewKind): void {
  const sessionID = captureSession(context)
  if (!sessionID) {
    try {
      context.ui.toast.show({ variant: "warning", title: "OmO", message: NO_SESSION, duration: 5000 })
    } catch {}
    return
  }
  try {
    context.ui.dialog.set({ size: "xlarge" })
    context.ui.dialog.show(() => View(context, kind, sessionID), () => undefined)
  } catch (error) {
    try {
      context.ui.toast.show({ variant: "error", title: "OmO", message: error instanceof Error ? error.message : String(error), duration: 6000 })
    } catch {}
  }
}

async function runInterviewLocal(context: Context): Promise<void> {
  await runInterview(context)
}

export default {
  id: "opencode-tldr.tui",
  setup(context: Context) {
    context.keymap.layer(() => ({
      mode: "global",
      priority: 100,
      commands: tuiCommands({
        interview: () => void runInterviewLocal(context),
        open: (kind) => open(context, kind),
      }),
    }))
  },
}
