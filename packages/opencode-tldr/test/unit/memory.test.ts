import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig } from "../../src/config/defaults"
import { errorCode } from "../../src/errors"
import { createLogger } from "../../src/log"
import { createLayout } from "../../src/storage/layout"
import { compileMemoryBlock, ensureRepo, memoryStatus, memoryStores, readMemoryFile, repoStatus, searchMemory, writeMemory, type MemoryDeps } from "../../src/memory/repo"
import { insertAtLine, parseMemoryFile, replaceOnce, serializeMemoryFile } from "../../src/memory/frontmatter"
import { redactSecrets, scanSecrets } from "../../src/memory/secrets"
import { git } from "../../src/worktree"

const FAKE_KEY = `sk-${"proj"}-${"x".repeat(24)}`

function project(): string {
  return mkdtempSync(join(tmpdir(), "omo-memory-"))
}

function makeDeps(root: string, mutate?: (config: ReturnType<typeof defaultConfig>) => void): MemoryDeps {
  const config = defaultConfig(root)
  config.limits.verificationCommands = [{ argv: ["bun", "test"] }]
  config.memory.enabled = true
  config.memory.userDir = join(root, "user-memory")
  mutate?.(config)
  const layout = createLayout(root, config)
  return { layout, config, log: createLogger() }
}

function codeOf(run: () => Promise<unknown>): Promise<string> {
  return run().then(
    () => "none",
    (error) => errorCode(error),
  )
}

describe("memory secrets", () => {
  test("provider keys, private keys and authorization headers are findings", () => {
    expect(scanSecrets(`key ${FAKE_KEY}`).map((finding) => finding.kind)).toContain("openai_key")
    expect(scanSecrets("-----BEGIN OPENSSH PRIVATE KEY-----").map((finding) => finding.kind)).toContain("private_key")
    expect(scanSecrets("Authorization: Bearer abcdefghijklmnop").map((finding) => finding.kind)).toContain("authorization_header")
    expect(scanSecrets("api_key = \"0123456789abcdef0123456789abcdef\"").map((finding) => finding.kind)).toContain("credential_assignment")
  })

  test("ordinary prose is not a secret and redaction replaces the matched shape", () => {
    expect(scanSecrets("The token budget is 2000 and the password policy is documented.")).toEqual([])
    expect(redactSecrets("Authorization: Bearer abcdefghijklmnop")).toContain("[REDACTED:authorization_header]")
  })
})

describe("memory frontmatter", () => {
  test("parses and serializes the strict subset", () => {
    const text = serializeMemoryFile(
      { description: "Uses Bun 1.4.4", kind: "fact", tags: ["bun", "test"], read_only: true },
      "Body line\n",
    )
    const parsed = parseMemoryFile(text)
    expect(parsed.errors).toEqual([])
    expect(parsed.frontmatter?.description).toBe("Uses Bun 1.4.4")
    expect(parsed.frontmatter?.tags).toEqual(["bun", "test"])
    expect(parsed.frontmatter?.read_only).toBe(true)
    expect(parsed.body).toBe("Body line\n")
  })

  test("missing description, bad kind and bad expiry are errors", () => {
    const parsed = parseMemoryFile("---\nkind: nope\nexpires: tomorrow\n---\nbody\n")
    expect(parsed.errors.some((error) => error.includes("description"))).toBe(true)
    expect(parsed.errors.some((error) => error.includes("kind"))).toBe(true)
    expect(parsed.errors.some((error) => error.includes("expires"))).toBe(true)
    expect(parseMemoryFile("no frontmatter").errors[0]).toContain("---")
  })

  test("replace requires exactly one match and insert validates the line", () => {
    expect(() => replaceOnce("a b a", "a", "x")).toThrow("exactly once")
    expect(replaceOnce("a b", "a", "x")).toBe("x b")
    expect(insertAtLine("a\nb", 2, "x")).toBe("a\nx\nb")
    expect(() => insertAtLine("a", 9, "x")).toThrow()
  })
})

describe("memory repo protocol", () => {
  test("initializes a clean git repo with no remote and a commit", async () => {
    const root = project()
    const deps = makeDeps(root)
    const store = memoryStores(deps)[0]
    await ensureRepo(deps, store)
    const status = await repoStatus(store)
    expect(status.initialized).toBe(true)
    expect(status.dirty).toBe(false)
    expect(status.head).toMatch(/^[0-9a-f]{40}$/)
    expect(existsSync(join(store.repo, ".gitignore"))).toBe(true)
    const remotes = Bun.spawnSync(["git", "remote"], { cwd: store.repo, stdout: "pipe" })
    expect(new TextDecoder().decode(remotes.stdout).trim()).toBe("")
  })

  test("create writes one commit, a receipt and searchable HEAD content", async () => {
    const root = project()
    const deps = makeDeps(root)
    const result = await writeMemory(deps, {
      reason: "record project constraint",
      operation: { command: "create", path: "reference/projects/constraint.md", description: "Tests run with bun test", body: "Use bun test for the whole package.\n" },
    })
    expect(result.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(existsSync(result.receiptPath)).toBe(true)
    expect(existsSync(join(deps.layout.project, ".tldr/memory/repo/reference/projects/constraint.md"))).toBe(true)
    const status = await memoryStatus(deps)
    expect(status.stores[0].files.map((file) => file.path)).toContain("reference/projects/constraint.md")
    const hits = await searchMemory(deps, { query: "bun test" })
    expect(hits[0]?.path).toBe("reference/projects/constraint.md")
    expect(hits[0]?.excerpt).toContain("bun test")
    const read = await readMemoryFile(deps, { path: "reference/projects/constraint.md" })
    expect(read.text).toContain("description")
    expect(read.text).toContain("Use bun test")
  })

  test("create rejects secrets, escapes, duplicates and oversized files", async () => {
    const root = project()
    const deps = makeDeps(root)
    expect(
      await codeOf(() =>
        writeMemory(deps, {
          reason: "secret",
          operation: { command: "create", path: "reference/secret.md", description: "secret", body: `${FAKE_KEY}\n` },
        }),
      ),
    ).toBe("E_MEMORY_SECRET")
    expect(
      await codeOf(() =>
        writeMemory(deps, {
          reason: "escape",
          operation: { command: "create", path: "../escape.md", description: "escape", body: "x" },
        }),
      ),
    ).toBe("E_MEMORY_PATH")
    await writeMemory(deps, {
      reason: "first",
      operation: { command: "create", path: "reference/one.md", description: "one", body: "one\n" },
    })
    expect(
      await codeOf(() =>
        writeMemory(deps, {
          reason: "duplicate",
          operation: { command: "create", path: "reference/one.md", description: "two", body: "two\n" },
        }),
      ),
    ).toBe("E_MEMORY_PATCH")
    const huge = "x".repeat(deps.config.memory.maxFileBytes + 1)
    expect(
      await codeOf(() =>
        writeMemory(deps, {
          reason: "huge",
          operation: { command: "create", path: "reference/huge.md", description: "huge", body: huge },
        }),
      ),
    ).toBe("E_MEMORY_TOO_LARGE")
  })

  test("a dirty repo refuses writes and accepts delete and rename when clean", async () => {
    const root = project()
    const deps = makeDeps(root)
    const store = memoryStores(deps)[0]
    await writeMemory(deps, {
      reason: "first",
      operation: { command: "create", path: "reference/one.md", description: "one", body: "one\n" },
    })
    writeFileSync(join(store.repo, "reference/one.md"), "manual edit")
    expect(
      await codeOf(() =>
        writeMemory(deps, {
          reason: "blocked",
          operation: { command: "create", path: "reference/two.md", description: "two", body: "two\n" },
        }),
      ),
    ).toBe("E_MEMORY_DIRTY")
    Bun.spawnSync(["git", "checkout", "--", "reference/one.md"], { cwd: store.repo })
    const renamed = await writeMemory(deps, {
      reason: "rename",
      operation: { command: "rename", from: "reference/one.md", to: "reference/renamed.md" },
    })
    expect(renamed.affectedPaths.sort()).toEqual(["reference/one.md", "reference/renamed.md"])
    const deleted = await writeMemory(deps, {
      reason: "delete",
      operation: { command: "delete", path: "reference/renamed.md" },
    })
    expect(deleted.affectedPaths).toEqual(["reference/renamed.md"])
    expect(existsSync(join(store.repo, "reference/renamed.md"))).toBe(false)
  })

  test("read_only files are refused for the agent and allowed for the user", async () => {
    const root = project()
    const deps = makeDeps(root)
    const store = memoryStores(deps)[0]
    await ensureRepo(deps, store)
    const path = join(store.repo, "system/persona.md")
    mkdirSync(join(store.repo, "system"), { recursive: true })
    const locked = serializeMemoryFile({ description: "persona", kind: "person", read_only: true }, "original\n")
    writeFileSync(path, locked)
    await git(store.repo, ["add", "system/persona.md"])
    await git(store.repo, ["commit", "-m", "memory: lock"])
    expect(
      await codeOf(() =>
        writeMemory(deps, {
          reason: "agent edit",
          operation: { command: "update_description", path: "system/persona.md", description: "changed" },
        }),
      ),
    ).toBe("E_MEMORY_READ_ONLY")
    const userEdit = await writeMemory(deps, {
      reason: "user edit",
      operation: { command: "update_description", path: "system/persona.md", description: "changed" },
      author: "user",
    })
    expect(userEdit.commit).toMatch(/^[0-9a-f]{40}$/)
  })

  test("the compiled block carries system bodies, projections and expiry rules", async () => {
    const root = project()
    const deps = makeDeps(root)
    await writeMemory(deps, {
      reason: "system",
      operation: { command: "create", path: "system/persona.md", description: "agent persona", body: "Be precise.\n" },
    })
    await writeMemory(deps, {
      reason: "project",
      operation: { command: "create", path: "reference/projects/tool.md", description: "Tool uses Bun", body: "Full body not compiled.\n" },
    })
    await writeMemory(deps, {
      reason: "expired",
      operation: {
        command: "create",
        path: "reference/old.md",
        description: "Old note",
        body: "old\n",
      },
    })
    const store = memoryStores(deps)[0]
    const oldPath = join(store.repo, "reference/old.md")
    const old = readFileSync(oldPath, "utf8")
    writeFileSync(oldPath, old.replace("description: \"Old note\"", "description: \"Old note\"\nexpires: \"2020-01-01T00:00:00.000Z\""))
    await git(store.repo, ["add", "reference/old.md"])
    await git(store.repo, ["commit", "-m", "memory: expire"])
    const compiled = await compileMemoryBlock(deps)
    expect(compiled.block).toContain("<persona>")
    expect(compiled.block).toContain("Be precise.")
    expect(compiled.block).toContain("reference/projects/tool.md: Tool uses Bun")
    expect(compiled.block).not.toContain("Full body not compiled")
    expect(compiled.block).not.toContain("reference/old.md")
  })

  test("default-off config exposes no stores and no compiled block", async () => {
    const root = project()
    const deps = makeDeps(root, (config) => {
      config.memory.enabled = false
    })
    expect(memoryStores(deps)).toEqual([])
    expect((await compileMemoryBlock(deps)).block).toBe("")
    expect(await codeOf(() => writeMemory(deps, {
      reason: "off",
      operation: { command: "create", path: "reference/off.md", description: "off", body: "off\n" },
    }))).toBe("E_MEMORY_DISABLED")
  })

  test("scope none and a disabled write store fail cleanly", async () => {
    const noneRoot = project()
    const none = makeDeps(noneRoot, (config) => {
      config.memory.scope = "none"
    })
    expect(await codeOf(() => writeMemory(none, {
      reason: "none",
      operation: { command: "create", path: "reference/none.md", description: "none", body: "none\n" },
    }))).toBe("E_MEMORY_DISABLED")
    expect(await codeOf(() => writeMemory(none, {
      reason: "none",
      scope: "none",
      operation: { command: "create", path: "reference/none.md", description: "none", body: "none\n" },
    }))).toBe("E_MEMORY_DISABLED")
    const projectRoot = project()
    const projectOnly = makeDeps(projectRoot, (config) => {
      config.memory.scope = "project"
    })
    expect(await codeOf(() => writeMemory(projectOnly, {
      reason: "user",
      scope: "user",
      operation: { command: "create", path: "reference/user.md", description: "user", body: "user\n" },
    }))).toBe("E_MEMORY_DISABLED")
    expect(await codeOf(() => writeMemory(projectOnly, {
      reason: "none",
      scope: "none",
      operation: { command: "create", path: "reference/none.md", description: "none", body: "none\n" },
    }))).toBe("E_MEMORY_DISABLED")
  })
})
