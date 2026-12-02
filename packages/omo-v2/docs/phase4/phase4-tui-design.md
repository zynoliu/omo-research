# Phase 4 TUI 设计

版本：1.0（2026-12-02）
范围：Phase 4 TUI 计划、ledger、artifact 三视图
依据：2026-12-02 OpenCode 2.4.2 真实 spike（`phase4-evidence/tui-spike/`）

## 1. 结论

第 11 章的 `ui.router`、`ui.panel`、`session.panel` 是草案。真实 2.4.2 的事实是：

- 模块入口是 `export default { id, setup(context) }`，不是 `{ tui(api) }`。
- `ui.router.register({ name, render })`、`ui.router.navigate(target)`、`ui.router.current()` 存在且可用。
- `api.route` 不存在；`route.register` 不存在。
- `ui.ui.Slot` 不存在；`ui.slot(claim)` 存在，但 claim 的 placement 只能是 `replace | before | prepend | append | after`，target 是宿主内部 UI 路径，路径目录不公开。
- `ui.panel` 存在，但只在 session 路由下有效，并且需要 slot claim 才能承载内容。
- `ui.dialog.alert/confirm/prompt/select` 存在，返回 Promise。
- `ui.toast.show` 存在。
- `api.client.rpc(definition)` 可以调用服务端 `ctx.rpc.register` 的 RPC，已完成真实 round trip。
- `.tsx` 可编译，`solid-js` 和 `solid-js/store` 可 import。

因此 Phase 4 的 TUI 方案是：

1. 入口：`keymap.layer` 斜杠命令 + `ui.dialog.show(view)` 覆盖层。
2. 渲染：TSX + `solid-js` 信号。
3. 数据：`api.client.rpc(OMO_RPC)`，不直接读项目文件。
4. 只读：没有写入口，写操作只显示命令提示。

为什么不用 `ui.router` 页面：真实 spike 证明 `ui.router.register` 和 `navigate({ type: "plugin" })` 能渲染整页，但插件页上没有任何返回入口。宿主自带按键（esc、q、ctrl+p）在插件页上都不生效，插件的 `bind` 在 `mode: "global"` 层也不触发，页面变成死胡同。`ui.dialog.show` 是宿主 dialog 栈的一等入口，宿主自己为它绑定 `escape` 关闭；因此三个视图以 dialog 覆盖层呈现，esc 关闭后可继续使用会话。

## 2. 入口

```text
/omo-plan      -> ui.dialog.show(PlanView)
/omo-ledger    -> ui.dialog.show(LedgerView)
/omo-artifacts -> ui.dialog.show(ArtifactView)
/omo           -> 打开 omo-plan
```

命令通过 `keymap.layer(factory)` 注册，`slash.name` 使用上面的名字。命令运行时读取 `ui.router.current()`：

- `{ type: "session", sessionID }`：记录 sessionID，打开视图。
- 其他：toast 提示先打开一个会话，不打开视图。

视图顶部显示标题、会话，底部提示 `read-only | esc close`。关闭由宿主 dialog 层完成，插件不写 session metadata。

不使用的方案及理由：

- `ui.router` 全页：spike 证明可渲染，但没有返回入口；宿主按键不响应，插件 `bind` 在 global 层不触发。
- `ui.panel.open`：只在 session 路由下有效，且需要 slot claim。
- `ui.slot`：target 是宿主内部路径，2476 个候选名全部不匹配。

## 3. 页面结构

```
src/tui.tsx
  setup(context)
    - 读取 context.ui / context.client / context.data
    - 注册三条 route
    - 注册 keymap layer（4 条 slash 命令）
  OmoPlanView(sessionID)
  OmoLedgerView(sessionID)
  OmoArtifactView(sessionID)
  shared: useRpcView / StatusLine / EmptyState / ErrorState
```

三个视图共享：

- `createSignal<ViewState>`：`idle | loading | ready | empty | error`。
- `onMount` 调用 RPC，`refresh()` 重新调用。
- 错误显示 `omo-v2 RPC unavailable: <reason>`，不 fallback 到文件读取。
- 主题使用 `context.theme`，不硬编码颜色。

## 4. 计划视图

RPC：`planDetail({ sessionID, planID? })`。

显示：

- 顶部：plan id、title、slug、status、planHash 前 16 位、boulder 状态、resumeRequired。
- 进度：items 总数、done、failed、blocked、pending。
- 列表：item id、title、status、attempts、evidenceIDs、五门状态。
- 详情：选中 item 的 acceptance、description、最近 ledger、artifacts、gates。
- 空状态：`No plan. Run /plan.`
- 错误状态：RPC 不可用、session 不属于项目、plan 文件损坏时显示具体错误。

只读：不提供 approve、execute、cancel 按钮；只显示命令提示。

## 5. Ledger 视图

RPC：`ledger({ sessionID, planID?, itemID?, limit? })`。

显示：

- 过滤器：plan、item、verdict、attempt。
- 表格：ledgerID、item、attempt、verdict、summary、createdAt。
- 详情：commands 的 argv、cwd、exitCode、envHash 前 8 位、receiptID、outputSha256 前 8 位；artifactSummaries 的 path、sha256 前 8 位、bytes；gates 1 到 5；replay 记录。
- 空状态：`No evidence yet.`
- 错误状态：ledger 文件损坏、receipt 缺失、artifact 缺失时显示具体路径和错误。

只读：不提供 replay、merge、cleanup 按钮。

## 6. Artifact 视图

RPC：`artifacts({ sessionID, planID?, itemID?, taskID?, limit? })`。

显示：

- 列表：artifactID、path、kind、bytes、sha256 前 8 位、exists、expiresAt。
- 详情：文本 preview（最多 64 KiB，过 secret redact）；图片只显示路径和元数据；二进制显示不可预览。
- 缺失：file missing 标红，显示期望路径和 hash。
- 过滤：plan、item、task、kind。
- 空状态：`No artifacts.`

只读：不提供删除、pin、下载按钮。

## 7. RPC 契约

在 `OBSERVABILITY_RPC` 增加三个方法，TUI 与服务端共用同一个定义对象。

```ts
planDetail: {
  input: { sessionID: string; planID?: string }
  output: {
    plan: PlanMeta | null
    planHash: string | null
    progress: PlanProgress | null
    boulder: { status, currentItemID, resumeRequired, stopReason } | null
    items: Array<{ id, title, status, attempts, evidenceIDs, gates }>
    ledgerCount: number
  }
}

ledger: {
  input: { sessionID: string; planID?: string; itemID?: string; limit?: number }
  output: {
    entries: Array<{ id, planItemID?, attempt, verdict, summary, createdAt, commands, artifactSummaries, gates, replays }>
    count: number
  }
}

artifacts: {
  input: { sessionID: string; planID?: string; itemID?: string; taskID?: string; limit?: number }
  output: {
    artifacts: Array<{ artifactID, summaryPath, kind, bytes, sha256, exists, expiresAt?, preview?, previewTruncated? }>
    count: number
  }
}
```

所有方法先做项目作用域检查，输出过 redact，不返回完整 transcript。

## 8. 只读边界与错误状态

- TUI 不调用写 RPC，不写文件，不改 session metadata。
- 需要写时只显示命令文本，例如 `Run /approve to approve this plan.`。
- 数据缺失显示空状态，不用假数据填充。
- RPC 不可用显示具体原因。
- 面板关闭、session 切换、项目切换时取消订阅，不泄漏状态。
- 主题跟随 `context.theme`。
- 宽度小于 80 列使用单列布局。

## 9. 与第 11 章草案的差异

| 草案 | 实际 | 处理 |
|---|---|---|
| `ui.router.register(page)` | 存在，可渲染，但插件页无返回入口 | 不用 |
| `ui.panel.open/close/current` | 存在，但依赖 session 路由和 slot | 不用 |
| `session.panel` slot | 不存在 | 删除 |
| `ui.slot(claim)` | 存在，placement 是 replace/before/prepend/append/after | 不用 |
| `ui.Slot` 组件 | 不存在 | 删除 |
| `route.register` | 不存在 | 删除 |
| `keymap.layer` | 存在 | 采用 |
| `ui.dialog.prompt` Promise | 存在 | 采用（错误确认、返回确认） |
| `ui.toast.show` | 存在 | 采用 |
| `client.rpc(definition)` | 存在 | 采用 |

## 10. 失败路径

- RPC 不可用：显示错误，不 fallback 到直接读文件。
- session 不属于项目：显示 scope error。
- plan 文件损坏：显示 plan error 和路径。
- ledger artifact 缺失：标红，不隐藏。
- TUI 插件加载失败：不影响 server 插件；用户仍可用命令。
- 视图渲染异常：显示错误边界，不阻塞 TUI。
- 没有当前 session：toast 提示，不打开视图。

## 11. 验收

| 场景 | 前置 | 操作 | 期望 | 证据 |
|---|---|---|---|---|
| T-01 计划视图 | 有 plan/progress | `/omo-plan` | 显示 plan、items、gates，与文件一致 | TUI 截图、plan 文件 |
| T-02 ledger 视图 | 有 ledger | `/omo-ledger` | 显示 attempts、commands、artifacts | TUI 截图、ledger 文件 |
| T-03 artifact 视图 | 有 artifact | `/omo-artifacts` | 显示 path、sha256、bytes、exists | TUI 截图、artifact |
| T-04 空状态 | 无 plan | 打开视图 | 显示 No plan，不崩溃 | TUI 截图 |
| T-05 错误状态 | RPC 停 | 打开视图 | 显示 RPC unavailable，不伪造 | TUI 截图 |
| T-06 只读 | 任意视图 | 查找写入口 | 无写操作，只有命令提示 | 代码审查、TUI |
| T-07 回归 | 完整仓库 | `bun test` | 不低于 239 pass | full-tests.txt |

## 12. 变更记录

- 2026-12-02：初版。按 2.4.2 spike 删除 route.register、ui.Slot、session.panel；采用 `keymap.layer` 斜杠命令 + `ui.dialog.show` 覆盖层与 `client.rpc`（`ui.router` 插件页因无返回入口弃用）。
