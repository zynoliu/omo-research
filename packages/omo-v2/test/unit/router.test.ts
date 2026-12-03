import { describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig } from "../../src/config/defaults"
import { loadConfig } from "../../src/config/load"
import { resolveRoute } from "../../src/router"

const directory = "/tmp/omo-router-test"

describe("route resolution", () => {
  test("category model wins for an unlocked agent and variant is carried", () => {
    const config = defaultConfig(directory)
    config.categories["deep-low"].model = { providerID: "google", id: "gemini-3.6-flash" }
    config.categories["deep-low"].variant = "high"
    const resolved = resolveRoute({ agent: "executor", category: "deep-low" }, config)
    expect(resolved.model).toEqual({ providerID: "google", id: "gemini-3.6-flash", variant: "high" })
    expect(resolved.promptAppend).toContain("One goal")
  })

  test("modelLocked agent keeps its own model", () => {
    const config = defaultConfig(directory)
    const resolved = resolveRoute({ agent: "oracle", category: "ultrabrain" }, config)
    expect(resolved.model.providerID).toBe("openai")
    expect(resolved.model.id).toBe("gpt-5.2")
  })

  test("category only routes to the executor role", () => {
    const config = defaultConfig(directory)
    const resolved = resolveRoute({ category: "quick" }, config)
    expect(resolved.agent.id).toBe("executor")
    expect(resolved.category?.id).toBe("quick")
  })

  test("category cannot widen agent tools", () => {
    const config = defaultConfig(directory)
    config.categories.quick.tools = { allow: ["read", "write", "browser"] }
    const resolved = resolveRoute({ agent: "explore", category: "quick" }, config)
    expect(resolved.tools.allow).not.toContain("write")
    expect(resolved.tools.allow).not.toContain("browser")
  })

  test("an allow-only category does not change the agent's write capability", () => {
    const config = defaultConfig(directory)
    config.categories.quick.tools = { allow: ["read"] }
    const resolved = resolveRoute({ agent: "executor", category: "quick" }, config)
    expect(resolved.tools.allow).toEqual(["read"])
    expect(resolved.writeCapable).toBe(true)
  })

  test("no agent and no category is E_ROUTE_NO_TARGET", () => {
    const config = defaultConfig(directory)
    expect(() => resolveRoute({}, config)).toThrow("E_ROUTE_NO_TARGET")
  })

  test("primary agent cannot be spawned as a subagent", () => {
    const config = defaultConfig(directory)
    expect(() => resolveRoute({ agent: "main" }, config)).toThrow("E_ROUTE_NO_TARGET")
  })

  test("unknown category is E_ROUTE_NO_TARGET", () => {
    const config = defaultConfig(directory)
    expect(() => resolveRoute({ agent: "executor", category: "nope" }, config)).toThrow("E_ROUTE_NO_TARGET")
  })

  test("unconfigured agents and categories inherit main.model from global config", () => {
    const root = mkdtempSync(join(tmpdir(), "omo-router-inherit-"))
    const globalFile = join(root, "global.jsonc")
    const projectDir = join(root, "project")
    mkdirSync(join(projectDir, ".omo"), { recursive: true })
    writeFileSync(
      globalFile,
      JSON.stringify({
        schemaVersion: 1,
        main: { model: { providerID: "opencode-go", id: "iceman-contributor-free" } },
        limits: { verificationCommands: [{ argv: ["bun", "test"] }] },
      }),
      "utf8",
    )
    const { config } = loadConfig({
      directory: projectDir,
      env: { OMO_V2_CONFIG_GLOBAL: globalFile },
    })
    expect(resolveRoute({ agent: "executor" }, config).model).toEqual({
      providerID: "opencode-go",
      id: "iceman-contributor-free",
    })
    expect(resolveRoute({ category: "deep-low" }, config).model).toEqual({
      providerID: "opencode-go",
      id: "iceman-contributor-free",
    })
    expect(resolveRoute({ agent: "oracle" }, config).model).toEqual({
      providerID: "opencode-go",
      id: "iceman-contributor-free",
    })
  })

  test("explicitly configured subagent model wins over main.model while keeping fallback", () => {
    const root = mkdtempSync(join(tmpdir(), "omo-router-explicit-"))
    const globalFile = join(root, "global.jsonc")
    const projectDir = join(root, "project")
    mkdirSync(join(projectDir, ".omo"), { recursive: true })
    writeFileSync(
      globalFile,
      JSON.stringify({
        schemaVersion: 1,
        main: { model: { providerID: "opencode-go", id: "iceman-contributor-free" } },
        agents: { executor: { model: { providerID: "openai", id: "gpt-5.2" } } },
        limits: { verificationCommands: [{ argv: ["bun", "test"] }] },
      }),
      "utf8",
    )
    const { config } = loadConfig({
      directory: projectDir,
      env: { OMO_V2_CONFIG_GLOBAL: globalFile },
    })
    const resolved = resolveRoute({ agent: "executor" }, config)
    expect(resolved.model).toEqual({ providerID: "openai", id: "gpt-5.2" })
    expect(resolved.modelChain.some((m) => m.providerID === "opencode-go" && m.id === "iceman-contributor-free")).toBe(true)
  })

  test("parentModel is preferred for unconfigured defaults and unavailableModels skips failed providers", () => {
    const config = defaultConfig(directory)
    const withParent = resolveRoute(
      {
        agent: "executor",
        category: "quick",
        parentModel: { providerID: "opencode-go", id: "iceman-contributor-free" },
      },
      config,
    )
    expect(withParent.model).toEqual({ providerID: "opencode-go", id: "iceman-contributor-free" })

    const withUnavailable = resolveRoute(
      {
        agent: "executor",
        parentModel: { providerID: "opencode-go", id: "iceman-contributor-free" },
        unavailableModels: new Set(["opencode-go/iceman-contributor-free"]),
      },
      config,
    )
    expect(withUnavailable.model).toEqual({ providerID: "google", id: "gemini-3.5-flash-lite" })
  })
})
