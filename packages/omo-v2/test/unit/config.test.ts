import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig } from "../../src/config/load"
import { errorCode } from "../../src/errors"

function project(): string {
  return mkdtempSync(join(tmpdir(), "omo-config-"))
}

function writeJsonc(path: string, value: unknown) {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2))
}

const VERIFY = JSON.stringify([["bun", "test"]])

describe("config loading", () => {
  test("defaults plus env overrides are recorded with their sources", () => {
    const directory = project()
    const loaded = loadConfig({
      directory,
      env: {
        OMO_V2_CONFIG_GLOBAL: join(directory, "missing-global.jsonc"),
        OMO_V2_VERIFICATION_COMMANDS: VERIFY,
        OMO_V2_PROFILE: "env-profile",
      },
    })
    expect(loaded.config.profile).toBe("env-profile")
    expect(loaded.config.limits.verificationCommands).toEqual([{ argv: ["bun", "test"] }])
    expect(loaded.sources).toEqual(["defaults", "env"])
  })

  test("global then project then options then env, later wins", () => {
    const directory = project()
    const globalPath = join(directory, "global.jsonc")
    writeJsonc(globalPath, { profile: "global", limits: { verificationCommands: [{ argv: ["bun", "test"] }] } })
    mkdirSync(join(directory, ".omo"), { recursive: true })
    writeFileSync(
      join(directory, ".omo", "omo-v2.jsonc"),
      JSON.stringify({ profile: "project" }),
      { flag: "w" },
    )
    const loaded = loadConfig({
      directory,
      options: { profile: "options" },
      env: { OMO_V2_CONFIG_GLOBAL: globalPath, OMO_V2_PROFILE: "env" },
    })
    expect(loaded.config.profile).toBe("env")
    expect(loaded.sources).toEqual(["defaults", "global", "project", "options", "env"])
  })

  test("empty verificationCommands is E_CONFIG", () => {
    const directory = project()
    const env = { OMO_V2_CONFIG_GLOBAL: join(directory, "missing.jsonc") }
    const code = (run: () => unknown) => {
      try {
        run()
        return "none"
      } catch (error) {
        return errorCode(error)
      }
    }
    expect(code(() => loadConfig({ directory, env }))).toBe("E_CONFIG")
    expect(code(() => loadConfig({ directory, env: { ...env, OMO_V2_VERIFICATION_COMMANDS: "[]" } }))).toBe("E_CONFIG")
    expect(
      code(() => loadConfig({ directory, env, options: { limits: { verificationCommands: [] } } })),
    ).toBe("E_CONFIG")
  })

  test("malformed verificationCommands entries are E_CONFIG_INVALID", () => {
    const directory = project()
    const env = { OMO_V2_CONFIG_GLOBAL: join(directory, "missing.jsonc") }
    const code = (run: () => unknown) => {
      try {
        run()
        return "none"
      } catch (error) {
        return errorCode(error)
      }
    }
    expect(code(() => loadConfig({ directory, env, options: { limits: { verificationCommands: [{}] } } }))).toBe(
      "E_CONFIG_INVALID",
    )
    expect(
      code(() => loadConfig({ directory, env, options: { limits: { verificationCommands: [{ argv: [] }] } } })),
    ).toBe("E_CONFIG_INVALID")
    expect(
      code(() =>
        loadConfig({ directory, env, options: { limits: { verificationCommands: [{ argv: ["bun", 1] }] } } }),
      ),
    ).toBe("E_CONFIG_INVALID")
  })

  test("project may add deny but not allow rules", () => {
    const directory = project()
    const base = join(directory, "global.jsonc")
    writeJsonc(base, { limits: { verificationCommands: [{ argv: ["bun", "test"] }] } })
    mkdirSync(join(directory, ".omo"), { recursive: true })
    writeFileSync(
      join(directory, ".omo", "omo-v2.jsonc"),
      JSON.stringify({ agents: { executor: { permissions: [{ action: "shell", resource: "*", effect: "deny" }] } } }),
    )
    const loaded = loadConfig({ directory, env: { OMO_V2_CONFIG_GLOBAL: base } })
    expect(loaded.config.agents.executor.permissions).toContainEqual({ action: "shell", resource: "*", effect: "deny" })
    expect(loaded.config.agents.executor.permissions).toContainEqual({ action: "*", resource: "*", effect: "allow" })

    writeFileSync(
      join(directory, ".omo", "omo-v2.jsonc"),
      JSON.stringify({ agents: { executor: { permissions: [{ action: "edit", resource: ".omo/plans/*", effect: "allow" }] } } }),
    )
    expect(() => loadConfig({ directory, env: { OMO_V2_CONFIG_GLOBAL: base } })).toThrow("E_CONFIG_PROJECT_WIDEN")
  })

  test("memory and dag defaults stay off and project config cannot widen them", () => {
    const directory = project()
    const env = { OMO_V2_CONFIG_GLOBAL: join(directory, "missing.jsonc"), OMO_V2_VERIFICATION_COMMANDS: JSON.stringify([["bun", "test"]]) }
    const defaults = loadConfig({ directory, env }).config
    expect(defaults.memory.enabled).toBe(false)
    expect(defaults.memory.scope).toBe("project")
    expect(defaults.dag.enabled).toBe(false)
    expect(defaults.memory.sync.enabled).toBe(false)

    const base = join(directory, "global.jsonc")
    writeJsonc(base, { limits: { verificationCommands: [{ argv: ["bun", "test"] }] } })
    mkdirSync(join(directory, ".omo"), { recursive: true })
    const projectEnv = { OMO_V2_CONFIG_GLOBAL: base }
    writeFileSync(join(directory, ".omo", "omo-v2.jsonc"), JSON.stringify({ memory: { enabled: false } }))
    expect(loadConfig({ directory, env: projectEnv }).config.memory.enabled).toBe(false)
    writeFileSync(join(directory, ".omo", "omo-v2.jsonc"), JSON.stringify({ memory: { enabled: true } }))
    expect(() => loadConfig({ directory, env: projectEnv })).toThrow("E_CONFIG_PROJECT_WIDEN")
    writeFileSync(join(directory, ".omo", "omo-v2.jsonc"), JSON.stringify({ memory: { scope: "both" } }))
    expect(() => loadConfig({ directory, env: projectEnv })).toThrow("E_CONFIG_PROJECT_WIDEN")
    writeFileSync(join(directory, ".omo", "omo-v2.jsonc"), JSON.stringify({ dag: { enabled: true } }))
    expect(() => loadConfig({ directory, env: projectEnv })).toThrow("E_CONFIG_PROJECT_WIDEN")
  })

  test("docs defaults on and project config can only disable it", () => {
    const directory = project()
    const env = { OMO_V2_CONFIG_GLOBAL: join(directory, "missing.jsonc"), OMO_V2_VERIFICATION_COMMANDS: JSON.stringify([["bun", "test"]]) }
    const defaults = loadConfig({ directory, env }).config
    expect(defaults.docs).toEqual({ enabled: true, category: "writing" })
    expect(defaults.docs.category in defaults.categories).toBe(true)

    const base = join(directory, "global.jsonc")
    writeJsonc(base, { limits: { verificationCommands: [{ argv: ["bun", "test"] }] } })
    mkdirSync(join(directory, ".omo"), { recursive: true })
    const projectEnv = { OMO_V2_CONFIG_GLOBAL: base }
    writeFileSync(join(directory, ".omo", "omo-v2.jsonc"), JSON.stringify({ docs: { enabled: false } }))
    expect(loadConfig({ directory, env: projectEnv }).config.docs.enabled).toBe(false)
    writeFileSync(join(directory, ".omo", "omo-v2.jsonc"), JSON.stringify({ docs: { enabled: true } }))
    expect(() => loadConfig({ directory, env: projectEnv })).toThrow("E_CONFIG_PROJECT_WIDEN")
    writeFileSync(join(directory, ".omo", "omo-v2.jsonc"), JSON.stringify({ docs: { category: "missing" } }))
    expect(() => loadConfig({ directory, env: projectEnv })).toThrow("E_CONFIG_INVALID")
  })

  test("memory sync is unsupported and memory bounds are validated", () => {
    const directory = project()
    const env = { OMO_V2_CONFIG_GLOBAL: join(directory, "missing.jsonc") }
    const code = (run: () => unknown) => {
      try {
        run()
        return "none"
      } catch (error) {
        return errorCode(error)
      }
    }
    expect(
      code(() =>
        loadConfig({
          directory,
          env,
          options: { limits: { verificationCommands: [{ argv: ["bun", "test"] }] }, memory: { sync: { enabled: true } } },
        }),
      ),
    ).toBe("E_CONFIG_MEMORY_SYNC_UNSUPPORTED")
    expect(
      code(() =>
        loadConfig({
          directory,
          env,
          options: { limits: { verificationCommands: [{ argv: ["bun", "test"] }] }, memory: { recall: { maxItems: 9 } } },
        }),
      ),
    ).toBe("E_CONFIG_INVALID")
    expect(
      code(() =>
        loadConfig({
          directory,
          env,
          options: { limits: { verificationCommands: [{ argv: ["bun", "test"] }] }, dag: { maxNodesPerRun: 65 } },
        }),
      ),
    ).toBe("E_CONFIG_INVALID")
  })

  test("project cannot raise verification commands or disable approval", () => {
    const directory = project()
    const base = join(directory, "global.jsonc")
    writeJsonc(base, { limits: { verificationCommands: [{ argv: ["bun", "test"] }] } })
    mkdirSync(join(directory, ".omo"), { recursive: true })
    writeFileSync(
      join(directory, ".omo", "omo-v2.jsonc"),
      JSON.stringify({ limits: { verificationCommands: [{ argv: ["rm", "-rf", "/"] }] } }),
    )
    expect(() => loadConfig({ directory, env: { OMO_V2_CONFIG_GLOBAL: base } })).toThrow("E_CONFIG_PROJECT_WIDEN")

    writeFileSync(join(directory, ".omo", "omo-v2.jsonc"), JSON.stringify({ plan: { requireApproval: false } }))
    expect(() => loadConfig({ directory, env: { OMO_V2_CONFIG_GLOBAL: base } })).toThrow("E_CONFIG_PROJECT_WIDEN")
  })

  test("storage root escaping the project is E_CONFIG", () => {
    const directory = project()
    expect(() =>
      loadConfig({
        directory,
        options: {
          storage: { root: "../outside" },
          limits: { verificationCommands: [{ argv: ["bun", "test"] }] },
        },
        env: { OMO_V2_CONFIG_GLOBAL: join(directory, "missing.jsonc") },
      }),
    ).toThrow("E_CONFIG")
  })
})
