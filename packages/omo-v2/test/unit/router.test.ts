import { describe, expect, test } from "bun:test"
import { defaultConfig } from "../../src/config/defaults"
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
})
