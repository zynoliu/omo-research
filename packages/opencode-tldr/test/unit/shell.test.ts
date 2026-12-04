import { describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { guardShell } from "../../src/shell"

const root = mkdtempSync(join(tmpdir(), "omo-shell-"))
mkdirSync(join(root, "sub"), { recursive: true })
writeFileSync(join(root, "README.md"), "hello")
try {
  symlinkSync("/etc/passwd", join(root, "slink"))
} catch {
  // Symlink creation can fail on restricted filesystems; the path-escape cases still run.
}

const readOnly = (command: string) => guardShell({ command, root, profile: "read-only" })

describe("shell guard", () => {
  test("read-only allowlist accepts status, diff and sed -n", () => {
    expect(readOnly("git status --short")).toEqual({ ok: true })
    expect(readOnly("git diff")).toEqual({ ok: true })
    expect(readOnly("git check-ignore node_modules")).toEqual({ ok: true })
    expect(readOnly("sed -n s/a/b/ README.md")).toEqual({ ok: true })
    expect(readOnly("find . -name *.txt")).toEqual({ ok: true })
  })

  test("P0-11 regressions are denied", () => {
    expect(readOnly("git branch -D test")).toMatchObject({ ok: false, code: "E_SHELL_POLICY" })
    expect(readOnly("git diff --ext-diff")).toMatchObject({ ok: false, code: "E_SHELL_POLICY" })
    expect(readOnly("git diff --textconv")).toMatchObject({ ok: false, code: "E_SHELL_POLICY" })
    expect(readOnly("sed 1w out.txt README.md")).toMatchObject({ ok: false, code: "E_SHELL_POLICY" })
    expect(readOnly("sed -i s/a/b/ README.md")).toMatchObject({ ok: false, code: "E_SHELL_POLICY" })
  })

  test("destructive and interpreter commands are denied", () => {
    for (const command of ["rm -rf .", "mv README.md x", "tee out.txt", "bash -c echo hi", "find . -exec rm {} +", "find . -delete", "rg --pre ./hook pattern ."]) {
      expect(readOnly(command)).toMatchObject({ ok: false, code: "E_SHELL_POLICY" })
    }
  })

  test("path escape and symlink escape are denied", () => {
    expect(readOnly("cat ../../etc/passwd")).toMatchObject({ ok: false })
    expect(readOnly("cat /etc/passwd")).toMatchObject({ ok: false })
    expect(readOnly("cat slink")).toMatchObject({ ok: false })
  })

  test("shell metacharacters are denied", () => {
    for (const command of ["git status; rm -rf .", "cat README.md | tee x", "echo $(whoami)", "git log > out.txt"]) {
      expect(readOnly(command)).toMatchObject({ ok: false })
    }
  })

  test("write profile allows bun test but denies install", () => {
    const write = (command: string) => guardShell({ command, root, profile: "write" })
    expect(write("bun test")).toEqual({ ok: true })
    expect(write("bun run typecheck")).toEqual({ ok: true })
    expect(write("bun install")).toMatchObject({ ok: false })
    expect(write("bun add left-pad")).toMatchObject({ ok: false })
    expect(write("git commit -m x")).toMatchObject({ ok: false })
  })

  test("verify profile accepts the exact verification argv only", () => {
    const verificationCommands = [{ argv: ["bun", "test"] }]
    const verify = (command: string) =>
      guardShell({ command, root, profile: "verify", verificationCommands })
    expect(verify("bun test")).toEqual({ ok: true })
    expect(verify("bun test extra")).toMatchObject({ ok: false })
    expect(verify("bun test; rm -rf .")).toMatchObject({ ok: false })
    expect(verify("rm -rf .")).toMatchObject({ ok: false })
  })
})
