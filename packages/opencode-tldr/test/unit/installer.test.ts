import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { applyOpenCodeConfigPatch, parseJsonc } from "../../src/installer/jsonc"
import { MCP_CATALOG, SKILL_CATALOG } from "../../src/installer/catalog"
import { defaultAgents } from "../../src/config/defaults"
import {
  checkPrerequisites,
  parseOpencodeMajorVersion,
  parseToggleInput,
  runInstaller,
  type CommandRunner,
} from "../../src/installer/index"

describe("installer jsonc", () => {
  test("parses JSONC with comments and trailing commas and preserves existing plugins/mcps", () => {
    const raw = `{
      // user comment
      "$schema": "https://opencode.ai/config.json",
      "plugin": ["other-plugin",], /* block comment */
      "experimental": {
        "customFlag": true,
      },
      "mcp": {
        "custom-mcp": { "type": "remote", "url": "https://example.com/mcp" },
      },
    }`

    const updated = applyOpenCodeConfigPatch(raw, {
      addPlugin: "/abs/packages/opencode-tldr/src/plugin.ts",
      enableTodo: true,
      mcpSet: {
        context7: { type: "remote", url: "https://mcp.context7.com/mcp", enabled: true },
      },
    })

    const parsed = parseJsonc(updated)
    expect(parsed.plugin).toEqual(["other-plugin", "/abs/packages/opencode-tldr/src/plugin.ts"])
    expect(parsed.experimental).toEqual({ customFlag: true, todo: true })
    expect((parsed.mcp as Record<string, unknown>)["custom-mcp"]).toBeDefined()
    expect((parsed.mcp as Record<string, unknown>).context7).toBeDefined()

    // Idempotent on second run
    const twice = applyOpenCodeConfigPatch(updated, {
      addPlugin: "/abs/packages/opencode-tldr/src/plugin.ts",
      enableTodo: true,
      mcpSet: {
        context7: { type: "remote", url: "https://mcp.context7.com/mcp", enabled: true },
      },
    })
    expect(parseJsonc(twice).plugin).toEqual(["other-plugin", "/abs/packages/opencode-tldr/src/plugin.ts"])
  })
})

describe("installer version and selection", () => {
  test("accepts any opencode v2.x version and rejects v1.x", () => {
    expect(parseOpencodeMajorVersion("opencode v2.4.2")).toBe(2)
    expect(parseOpencodeMajorVersion("opencode v2.0.0-beta.1")).toBe(2)
    expect(parseOpencodeMajorVersion("opencode v1.9.9")).toBe(1)

    const v2Runner: CommandRunner = (cmd) => {
      if (cmd[0] === "which") return { ok: true, code: 0, stdout: "/usr/local/bin/opencode", stderr: "" }
      if (cmd[0] === "opencode") return { ok: true, code: 0, stdout: "opencode v2.1.0\n", stderr: "" }
      return { ok: false, code: 1, stdout: "", stderr: "" }
    }
    expect(checkPrerequisites(v2Runner).ok).toBe(true)

    const v1Runner: CommandRunner = (cmd) => {
      if (cmd[0] === "which") return { ok: true, code: 0, stdout: "/usr/local/bin/opencode", stderr: "" }
      if (cmd[0] === "opencode") return { ok: true, code: 0, stdout: "opencode v1.4.0\n", stderr: "" }
      return { ok: false, code: 1, stdout: "", stderr: "" }
    }
    const v1Res = checkPrerequisites(v1Runner)
    expect(v1Res.ok).toBe(false)
  })

  test("default catalog selects all items and parseToggleInput unchecks by index", () => {
    expect(defaultAgents.root.name).toBe("Root")
    expect(MCP_CATALOG.every((item) => item.defaultSelected)).toBe(true)
    expect(SKILL_CATALOG.every((item) => item.defaultSelected)).toBe(true)
    expect(SKILL_CATALOG.some((item) => item.id === "onboarding")).toBe(false)

    const keptAll = parseToggleInput(MCP_CATALOG, "")
    expect(keptAll.map((i) => i.id)).toEqual(MCP_CATALOG.map((i) => i.id))

    const unchecked = parseToggleInput(MCP_CATALOG, "3, 5")
    expect(unchecked.map((i) => i.id)).toEqual(["context7", "grep_app", "lsp"])

    expect(parseToggleInput(MCP_CATALOG, "none")).toEqual([])
  })
})

describe("installer end-to-end with mocked runner", () => {
  test("installs available MCPs, skips missing-dep MCPs with warning, backs up config, and uninstalls cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omo-installer-"))
    const configPath = join(dir, "opencode.jsonc")
    const omoConfigPath = join(dir, ".tldr", "tldr.jsonc")
    const skillsDir = join(dir, "skills")
    const pluginEntry = "/tmp/opencode-tldr/src/plugin.ts"

    writeFileSync(configPath, `{\n  // keep me\n  "plugin": ["existing-plugin"]\n}\n`, "utf8")

    const runner: CommandRunner = (cmd) => {
      if (cmd[0] === "which") {
        const bin = cmd[1]
        if (bin === "git" || bin === "opencode" || bin === "npx") {
          return { ok: true, code: 0, stdout: `/usr/bin/${bin}\n`, stderr: "" }
        }
        return { ok: false, code: 1, stdout: "", stderr: "not found" }
      }
      if (cmd[0] === "opencode" && cmd[1] === "--version") {
        return { ok: true, code: 0, stdout: "opencode v2.5.0\n", stderr: "" }
      }
      if (cmd[0] === "git" && cmd[1] === "clone") {
        const target = cmd[cmd.length - 1]!
        const skillDir = cmd.some((arg) => arg.includes("oh-my-openagent"))
          ? join(target, "packages/shared-skills/skills/init-deep")
          : cmd.some((arg) => arg.includes("terminal-browser"))
            ? join(target, ".claude/skills/verify")
            : target
        const { mkdirSync } = require("node:fs")
        mkdirSync(skillDir, { recursive: true })
        writeFileSync(join(skillDir, "SKILL.md"), "# skill\n", "utf8")
        return { ok: true, code: 0, stdout: "", stderr: "" }
      }
      return { ok: false, code: 1, stdout: "", stderr: "unavailable" }
    }

    const res = await runInstaller({
      yes: true,
      configPath,
      tldrConfigPath: omoConfigPath,
      skillsDir,
      pluginEntry,
      runner,
    })

    expect(res.ok).toBe(true)
    expect(existsSync(`${configPath}.bak`)).toBe(true)
    expect(existsSync(omoConfigPath)).toBe(true)

    const updated = parseJsonc(readFileSync(configPath, "utf8"))
    expect(updated.plugin).toEqual(["existing-plugin", pluginEntry])
    const mcp = updated.mcp as Record<string, unknown>
    expect(mcp.context7).toBeDefined()
    expect(mcp.grep_app).toBeDefined()
    expect(mcp.codegraph).toBeDefined()
    // ast-grep & lsp were missing binaries in mocked runner, so skipped without aborting
    expect(mcp["ast-grep"]).toBeUndefined()
    expect(mcp.lsp).toBeUndefined()
    expect(res.warnings.some((w) => w.includes("ast-grep"))).toBe(true)
    expect(res.warnings.some((w) => w.includes("lsp"))).toBe(true)

    expect(existsSync(join(skillsDir, "visual-explainer", "SKILL.md"))).toBe(true)
    expect(existsSync(join(skillsDir, "terminal-browser", "SKILL.md"))).toBe(true)

    const un = await runInstaller({
      uninstall: true,
      configPath,
      pluginEntry,
      runner,
    })
    expect(un.ok).toBe(true)
    const afterUninstall = parseJsonc(readFileSync(configPath, "utf8"))
    expect(afterUninstall.plugin).toEqual(["existing-plugin"])
  })
})
