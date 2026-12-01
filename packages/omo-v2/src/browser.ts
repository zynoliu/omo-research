import { mkdirSync } from "node:fs"
import { join } from "node:path"
import type { Layout } from "./storage/layout"
import { fail } from "./errors"
import { isoNow, randomId } from "./util/json"
import { realOrResolved, within } from "./util/paths"

export type BrowserSurfaceInput = {
  url: string
  selector?: string
  screenshot?: boolean
}

export type BrowserSurfaceResult = {
  at: string
  url: string
  title: string
  text: string
  screenshotPath: string | null
  width: number
  height: number
}

function allowedUrl(layout: Layout, url: string): void {
  if (!/^(data:|file:|https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$))/i.test(url))
    fail("E_PERMISSION_DENIED", "browser URL must be data:, project file:, or loopback http(s)")
  if (/^file:/i.test(url)) {
    const path = url.replace(/^file:\/\//i, "")
    if (!within(layout.project, realOrResolved(layout.project, path)))
      fail("E_PERMISSION_DENIED", "browser file URL escapes the project")
  }
}

export async function browserSurface(layout: Layout, input: BrowserSurfaceInput): Promise<BrowserSurfaceResult> {
  allowedUrl(layout, input.url)
  const View = (Bun as any).WebView
  if (typeof View !== "function") fail("E_ADAPTER_UNAVAILABLE", "Bun.WebView is unavailable")
  const width = 1000
  const height = 700
  const view = new View({ width, height })
  try {
    await view.navigate(input.url)
    const title = String(await view.evaluate("document.title"))
    const text = String(
      input.selector
        ? await view.evaluate(`document.querySelector(${JSON.stringify(input.selector)})?.innerText ?? ""`)
        : await view.evaluate("document.body?.innerText ?? \"\""),
    )
    let screenshotPath: string | null = null
    if (input.screenshot) {
      screenshotPath = join(layout.state, "browser", `${randomId("shot")}.png`)
      mkdirSync(join(layout.state, "browser"), { recursive: true })
      await Bun.write(screenshotPath, await view.screenshot())
    }
    return { at: isoNow(), url: input.url, title, text, screenshotPath, width, height }
  } finally {
    await view.close?.()
  }
}
