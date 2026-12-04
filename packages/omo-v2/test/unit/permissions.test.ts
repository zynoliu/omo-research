import { describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createLayout } from "../../src/storage/layout"
import { defaultConfig } from "../../src/config/defaults"
import { childPermissions, controlPathDeny, isControlPath, planPermissions, quickPermissions, toolAllowDenyRules } from "../../src/permissions"
import { canonicalRoot, realOrResolved } from "../../src/util/paths"

describe("permission resources", () => {
  test("resolves a symlinked parent even when the target tail does not exist", () => {
    const project = mkdtempSync(join(tmpdir(), "omo-perm-"))
    const config = defaultConfig(project)
    const layout = createLayout(project, config)
    mkdirSync(join(project, ".omo", "tasks"), { recursive: true })
    symlinkSync(join(project, ".omo", "tasks"), join(project, "link"))
    const target = realOrResolved(layout.project, "link/pwn.json")
    expect(target).toBe(join(canonicalRoot(project), ".omo", "tasks", "pwn.json"))
    expect(isControlPath(layout, target)).toBe(true)
  })

  test("resolves a dangling leaf symlink to its canonical target", () => {
    const project = mkdtempSync(join(tmpdir(), "omo-perm-"))
    const layout = createLayout(project, defaultConfig(project))
    const target = join(layout.tasks, "pwn.json")
    symlinkSync(target, join(project, "linkfile"))
    symlinkSync("linkfile", join(project, "alias"))
    expect(realOrResolved(layout.project, "linkfile")).toBe(target)
    expect(realOrResolved(layout.project, "alias")).toBe(target)
    expect(isControlPath(layout, "linkfile")).toBe(true)
    expect(isControlPath(layout, "alias")).toBe(true)
  })
  test("use project-relative globs so the host edit tool can match them", () => {
    const project = mkdtempSync(join(tmpdir(), "omo-perm-"))
    const config = defaultConfig(project)
    const layout = createLayout(project, config)
    expect(planPermissions(layout)).toContainEqual({ action: "edit", resource: ".omo/plans/*", effect: "allow" })
    expect(planPermissions(layout)).toContainEqual({ action: "edit", resource: ".omo/plans/*.progress.json", effect: "deny" })
    expect(controlPathDeny(layout)).toContainEqual({ action: "edit", resource: ".omo/tasks/*", effect: "deny" })
  })

  test("a category allowlist becomes hard deny rules for the other host actions", () => {
    const rules = toolAllowDenyRules(["read"])
    expect(rules).toContainEqual({ action: "edit", resource: "*", effect: "deny" })
    expect(rules).toContainEqual({ action: "shell", resource: "*", effect: "deny" })
    expect(rules).not.toContainEqual({ action: "read", resource: "*", effect: "deny" })
  })

  test("quick files are an edit allowlist and quick children inherit it", () => {
    const project = mkdtempSync(join(tmpdir(), "omo-perm-"))
    const layout = createLayout(project, defaultConfig(project))
    const rules = quickPermissions(layout, ["hello.txt"])
    const denyAll = rules.findIndex((rule) => rule.action === "edit" && rule.resource === "*" && rule.effect === "deny")
    const allowFile = rules.findIndex((rule) => rule.action === "edit" && rule.resource === "hello.txt")
    expect(denyAll).toBeGreaterThanOrEqual(0)
    expect(allowFile).toBeGreaterThan(denyAll)
    expect(rules).toContainEqual({ action: "edit", resource: ".omo/tasks/*", effect: "deny" })
    const child = childPermissions([{ action: "*", resource: "*", effect: "allow" }], layout, "quick", undefined, [
      "hello.txt",
    ])
    expect(child).toContainEqual({ action: "edit", resource: "hello.txt", effect: "allow" })
    expect(child).toContainEqual({ action: "edit", resource: ".omo/tasks/*", effect: "deny" })
  })

  test("plan mode allows only the plan directory and denies every control path after it", () => {
    const project = mkdtempSync(join(tmpdir(), "omo-perm-"))
    const layout = createLayout(project, defaultConfig(project))
    expect(planPermissions(layout)).toEqual([
      { action: "*", resource: "*", effect: "allow" },
      { action: "edit", resource: "*", effect: "deny" },
      { action: "edit", resource: ".omo/drafts/*", effect: "allow" },
      { action: "edit", resource: ".omo/plans/*", effect: "allow" },
      { action: "edit", resource: ".omo/plans/*.progress.json", effect: "deny" },
      { action: "edit", resource: ".omo/tasks/*", effect: "deny" },
      { action: "edit", resource: ".omo/approvals/*", effect: "deny" },
      { action: "edit", resource: ".omo/boulder/*", effect: "deny" },
      { action: "edit", resource: ".omo/ledger/*", effect: "deny" },
      { action: "edit", resource: ".omo/state/*", effect: "deny" },
      { action: "edit", resource: ".omo/locks/*", effect: "deny" },
      { action: "edit", resource: ".omo/quick/*", effect: "deny" },
      { action: "edit", resource: ".omo/artifacts/*", effect: "deny" },
      { action: "edit", resource: ".omo/notepads/*", effect: "deny" },
      { action: "edit", resource: ".omo/logs/*", effect: "deny" },
      { action: "edit", resource: ".omo/scopes/*", effect: "deny" },
      { action: "edit", resource: ".omo/dag/*", effect: "deny" },
      { action: "edit", resource: ".omo/memory/*", effect: "deny" },
      { action: "edit", resource: ".omo/team/*", effect: "deny" },
    ])
  })
})
