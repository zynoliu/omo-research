import { For, createSignal, onMount } from "solid-js"
import type { Context } from "@opencode/plugin/tui"
import { OMO_RPC } from "./rpc-definition"
import { artifactLines, ledgerLines, NO_SESSION, planLines, RPC_UNAVAILABLE } from "./tui-data"
import { runInterview, TUI_VIEWS, tuiCommands, type TuiViewKind } from "./tui-plan"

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
  if (kind === "ledger") return ledgerLines(await client.ledger({ sessionID, limit: 60 }))
  return artifactLines(await client.artifacts({ sessionID, limit: 60 }))
}

function View(context: any, kind: TuiViewKind, sessionID: string) {
  const view = TUI_VIEWS[kind]
  const [lines, setLines] = createSignal<string[]>(["loading..."])
  const [error, setError] = createSignal<string | null>(null)
  const refresh = async () => {
    try {
      setLines(await loadLines(context, kind, sessionID))
      setError(null)
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : JSON.stringify(cause)
      setLines([])
      setError(`${RPC_UNAVAILABLE}${reason}`)
    }
  }
  onMount(() => {
    void refresh()
  })
  return (
    <box flexDirection="column" padding={1}>
      <text>{`${view.title}  session=${sessionID}`}</text>
      <text>read-only | esc close</text>
      {error() ? <text>{error()}</text> : null}
      <For each={lines()}>{(line) => <text>{line}</text>}</For>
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
  id: "omo-v2.tui",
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
