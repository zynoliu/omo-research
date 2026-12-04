#!/usr/bin/env bun
import { readFileSync, writeFileSync, openSync, existsSync } from "node:fs"
import { join } from "node:path"
import { createEnv, readEnv, envFor, ensureEnv, removeEnv, shellQuote, OPENCODE, type EnvFile } from "./lib/env"

export type ServerInfo = { pid: number; port: number; password: string; url: string; log: string }

function serverPath(name: string) {
  return join(readEnv(name).root, "server.json")
}

export function readServer(name: string): ServerInfo | undefined {
  const path = serverPath(name)
  if (!existsSync(path)) return undefined
  return JSON.parse(readFileSync(path, "utf8")) as ServerInfo
}

async function healthy(server: ServerInfo): Promise<boolean> {
  try {
    const res = await fetch(`${server.url}/api/session?limit=1`, {
      headers: { Authorization: `Basic ${btoa(`opencode:${server.password}`)}` },
      signal: AbortSignal.timeout(2000),
    })
    return res.ok
  } catch {
    return false
  }
}

export async function startServer(name: string, options: { mainSystem?: string; verify?: string[] } = {}): Promise<ServerInfo> {
  const env = ensureEnv(name, options)
  const existing = readServer(name)
  if (existing && (await healthy(existing))) return existing
  const log = join(env.root, "evidence", "server.log")
  const fd = openSync(log, "w")
  const proc = Bun.spawn(["bash", "-lc", `cd ${shellQuote(env.project)} && exec ${shellQuote(OPENCODE)} serve --port 0`], {
    env: envFor(env),
    stdout: fd,
    stderr: fd,
    detached: true,
  })
  proc.unref()
  const deadline = Date.now() + 30_000
  let url = ""
  let password = ""
  while (Date.now() < deadline) {
    const text = readFileSync(log, "utf8")
    const urlMatch = text.match(/server listening on (http:\/\/\S+)/)
    const pwMatch = text.match(/server password (\S+)/)
    if (urlMatch) url = urlMatch[1]
    if (pwMatch) password = pwMatch[1]
    if (url && password) break
    await Bun.sleep(200)
  }
  if (!url || !password) throw new Error(`server did not start; log: ${readFileSync(log, "utf8").slice(-2000)}`)
  const port = Number(new URL(url).port)
  const server: ServerInfo = { pid: proc.pid, port, password, url, log }
  writeFileSync(serverPath(name), JSON.stringify(server, null, 2) + "\n")
  return server
}

export async function stopServer(name: string): Promise<void> {
  const server = readServer(name)
  if (!server) return
  try {
    process.kill(server.pid, "SIGTERM")
  } catch {
    return
  }
  for (let i = 0; i < 50; i += 1) {
    try {
      process.kill(server.pid, 0)
    } catch {
      break
    }
    await Bun.sleep(100)
  }
  try {
    process.kill(server.pid, 0)
    process.kill(server.pid, "SIGKILL")
  } catch {
    return
  }
}

export async function api<T = unknown>(
  server: ServerInfo,
  method: string,
  path: string,
  body?: unknown,
  timeoutMs = 600_000,
): Promise<T> {
  const res = await fetch(`${server.url}${path}`, {
    method,
    headers: {
      Authorization: `Basic ${btoa(`opencode:${server.password}`)}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 2000)}`)
  return (text ? JSON.parse(text) : undefined) as T
}

export async function createSession(name: string, title = "harness"): Promise<string> {
  const env = readEnv(name)
  const server = await startServer(name)
  const configured = process.env.OMO_TEST_MODEL?.split("/")
  const model = configured?.length === 2
    ? { providerID: configured[0], id: configured[1] }
    : { providerID: "google", id: "gemini-3.5-flash-lite" }
  const res = await api<{ data: { id: string } }>(server, "POST", "/api/session", {
    location: { directory: env.project },
    agent: "root",
    model,
    title,
  })
  return res.data.id
}

export async function command(name: string, sessionID: string, name2: string, text = ""): Promise<void> {
  const server = await startServer(name)
  await api(server, "POST", `/api/session/${sessionID}/command`, { name: name2, text })
}

export async function prompt(name: string, sessionID: string, text: string): Promise<void> {
  const server = await startServer(name)
  await api(server, "POST", `/api/session/${sessionID}/prompt`, { text })
}

export async function waitIdle(name: string, sessionID: string): Promise<void> {
  const server = await startServer(name)
  for (let i = 0; i < 20; i += 1) {
    await api(server, "POST", `/api/experimental/session/${sessionID}/wait`)
    await Bun.sleep(300)
    const active = await api<{ data: Record<string, unknown> }>(server, "GET", "/api/session/active")
    if (!(sessionID in active.data)) return
  }
}

export type SessionReply = {
  info: Record<string, unknown>
  messages: Array<{ type: string; content?: Array<{ type: string; text?: string }>; text?: string }>
}

export async function sessionReply(name: string, sessionID: string): Promise<SessionReply> {
  const server = await startServer(name)
  const info = await api<{ data: Record<string, unknown> }>(server, "GET", `/api/session/${sessionID}`)
  const messages = await api<{ data: SessionReply["messages"] }>(server, "GET", `/api/session/${sessionID}/context`)
  return { info: info.data, messages: messages.data }
}

export function textOf(reply: SessionReply): string {
  const assistant = [...reply.messages].reverse().find((message) => message.type === "assistant")
  return (assistant?.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("\n\n")
}

async function main() {
  const [commandName, name, ...rest] = process.argv.slice(2)
  if (commandName === "start") {
    const server = await startServer(name)
    console.log(JSON.stringify(server, null, 2))
    return
  }
  if (commandName === "stop") {
    await stopServer(name)
    console.log("stopped")
    return
  }
  if (commandName === "create-env") {
    const verifyIndex = rest.indexOf("--verify")
    const env = createEnv(name, { verify: verifyIndex >= 0 ? rest[verifyIndex + 1].split(" ") : undefined })
    console.log(JSON.stringify(env, null, 2))
    return
  }
  if (commandName === "remove-env") {
    await stopServer(name)
    removeEnv(name)
    console.log("removed")
    return
  }
  if (commandName === "create") {
    console.log(await createSession(name, rest[0] ?? "harness"))
    return
  }
  if (commandName === "command") {
    await command(name, rest[0], rest[1], rest.slice(2).join(" "))
    console.log("ok")
    return
  }
  if (commandName === "prompt") {
    await prompt(name, rest[0], rest.slice(1).join(" "))
    console.log("ok")
    return
  }
  if (commandName === "wait") {
    await waitIdle(name, rest[0])
    console.log("idle")
    return
  }
  if (commandName === "say") {
    await prompt(name, rest[0], rest.slice(1).join(" "))
    await waitIdle(name, rest[0])
    const reply = await sessionReply(name, rest[0])
    console.log(textOf(reply))
    return
  }
  if (commandName === "get") {
    const reply = await sessionReply(name, rest[0])
    console.log(JSON.stringify(reply, null, 2))
    return
  }
  if (commandName === "api") {
    const server = await startServer(name)
    const [method, path, data] = rest
    const out = await api(server, method, path, data ? JSON.parse(data) : undefined)
    console.log(JSON.stringify(out, null, 2))
    return
  }
  if (commandName === "env") {
    console.log(JSON.stringify(readEnv(name), null, 2))
    return
  }
  console.error("usage: bun script/harness.ts start|stop|create-env|remove-env|create|command|prompt|wait|say|get|api|env <name> ...")
  process.exit(2)
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack : String(error))
    process.exit(1)
  })
}
