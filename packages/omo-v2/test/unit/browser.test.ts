import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createLayout } from "../../src/storage/layout"
import { defaultConfig } from "../../src/config/defaults"
import { browserSurface } from "../../src/browser"

describe("QA browser surface", () => {
  test("navigates a real headless page and captures the rendered text and screenshot", async () => {
    if (typeof (Bun as any).WebView !== "function") return
    const project = mkdtempSync(join(tmpdir(), "omo-browser-"))
    const layout = createLayout(project, defaultConfig(project))
    const result = await browserSurface(layout, {
      url: "data:text/html,<html><head><title>QA</title></head><body><h1>HELLO</h1></body></html>",
      selector: "h1",
      screenshot: true,
    })
    expect(result.title).toBe("QA")
    expect(result.text).toBe("HELLO")
    expect(result.screenshotPath).toBeTruthy()
    expect(existsSync(result.screenshotPath as string)).toBe(true)
  })
})
