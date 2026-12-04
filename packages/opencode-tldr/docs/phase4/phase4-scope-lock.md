# Phase 4 Scope Lock

版本：1.0（2026-12-02）
目标包：`packages/omo-v2`
宿主：OpenCode 2.4.2（`/Users/zyno/.opencode/bin/opencode`）
运行时：Bun 1.4.4，macOS arm64
上游文档：`opencode-v2-design-1.0.md`、`docs/phase3/phase3-design.md` 第 7、11 章、`docs/phase3/phase3-report.md`、`phase3-handoff.md`

## 1. 结论

Phase 4 交付两个子系统：

1. Team：多成员协作层，复用现有 child session、TaskRecord、worktree、WriteScope、plan/quick gate、ledger 和 live child 规则，不引入第二个 primary。
2. TUI 三视图：计划、ledger、artifact 三个只读视图，入口和渲染方式以 2026-12-02 的 2.4.2 真实 spike 为准，不改动服务端插件。

Phase 3 已按 PASS with limitations 收口，239 pass。本阶段不重开 P3.1 到 P3.4 的代码，只在其边界上扩展。Phase 3 的三个限制（shell 不是 OS sandbox、D-01 管理步骤是插件 handler、facts/reflection 自动触发不完整）带入 Phase 4 风险评估，见第 6 节。

## 2. 范围

### 2.1 范围内

| 项 | 内容 |
|---|---|
| Team 存储 | `.omo/team/` 下的 TeamRecord、TeamMemberRecord、TeamMessage、TeamTaskRecord、TeamEvent |
| Team 生命周期 | 创建、成员派生状态、任务板、邮箱、关闭契约、重启对账 |
| Team 权限 | `.omo/team` 控制面 deny；main 与成员的团队工具面；成员不能 spawn |
| Team 写成员 | 每个写成员一个 host worktree 和一个 `kind: "team"` 的 WriteScope，复用 P3.1 三层守卫 |
| Team 工具 | team_create / team_delete / team_status / team_list / team_send_message / team_task_create / team_task_list / team_task_get / team_task_update / team_shutdown_request / team_shutdown_approve / team_shutdown_reject |
| Team 命令 | `/team`、`/team-status`、`/team-list`、`/team-close`、`/team-cancel` |
| TUI 入口 | `keymap.layer` 斜杠命令 + `ui.dialog.show` 覆盖层，不使用未验证的 route.register、ui.Slot、session.panel |
| TUI 视图 | `/omo-plan`、`/omo-ledger`、`/omo-artifacts`，只读，数据来自插件 RPC |
| RPC | 新增 `planDetail`、`ledger`、`artifacts`，复用 `sessionID` 项目作用域检查 |
| 验收 | Team 真实 host 全流程；TUI 真实渲染截图；全量测试不低于 239 pass |

### 2.2 范围外

- 第二个可见 primary 或第二套编排入口。
- task depth 2、嵌套团队、成员再 spawn。
- 成员自治的计划审批、ledger 写入或 evidence 权威。
- 团队任务完成直接等于计划项完成或任务 `succeeded`。
- Team、TUI 的跨设备同步。
- TUI 写操作：不提供审批、执行、合并、删除、replay 按钮。
- 用 `ui.slot` 侵入宿主既有 UI 路径；spike 证明 placement 目标是宿主内部路径，未公开目录，本阶段不用。
- 重写 Phase 1/2/3 的状态机、权限、gate、ledger、worktree、recovery。

## 3. 宿主事实（2026-12-02 spike）

实际 2.4.2 TUI 插件 API 与 `@opencode-ai/plugin` dist 类型、与第 11 章草案都不同。以下为运行时探针结果，证据在 `.omo/ulw-research/20261129-v2-pre-design/phase4/phase4-evidence/tui-spike/`。

| 能力 | 实际 API | 证据 |
|---|---|---|
| 模块入口 | `export default { id, setup(context) }`，`tui()` 形状不会被调用 | `tui2.jsonl` |
| 页面路由 | `ui.router.register({ name, render })`、`ui.router.navigate(target)`、`ui.router.current()` | `tui2.jsonl`、`tui3.jsonl` |
| 插件页跳转 | `navigate({ type: "plugin", name })`，`current()` 返回 `{ type: "plugin", name, id }` | `tui3.jsonl` |
| JSX | `.tsx` 可编译，`<box>` / `<text>` 可渲染 | `route-screen.txt` |
| 响应式 | 可 import `solid-js`（createSignal、onMount、For、Show）和 `solid-js/store` | `tui6.jsonl` |
| 数据 | `api.client.rpc(definition)` 返回方法集合，可调用服务端 `ctx.rpc.register` 的 RPC | `tui4.jsonl`、`tui6.jsonl` |
| toast | `ui.toast.show({ variant, title, message, duration })` | `toast-screen.txt` |
| dialog | `ui.dialog.alert/confirm/prompt/select` 返回 Promise；`show/set/clear` 是底层栈 | `tui2.jsonl`、`dialog-screen.txt` |
| keymap | `keymap.layer(factory)` 已被 Phase 2 证明；`commands()` 列出命令 | `tui8.jsonl` |
| slot | `ui.slot({ replace/before/prepend/append/after: path, render })`，路径不在公开目录；2476 个候选名全部不匹配 | `tui4.jsonl` |
| panel | `ui.panel.open(name, { presentation })` 只在 session 路由下有效，并与 slot claim 配对；本阶段不用 | `tui2.jsonl` |
| 当前会话 | `ui.router.current()` 为 `{ type: "session", sessionID }`，或 `{ type: "home" }` | `tui8.jsonl` |

结论：TUI 三视图采用 `keymap.layer` 斜杠命令加 `ui.dialog.show` 覆盖层，数据全部走 RPC。第 11.1 节的 `ui.router`、`ui.panel` 名字存在，但 `ui.router` 插件页无 Esc 返回入口、`ui.panel` 依赖未公开的 slot；`session.panel` 不存在；`route.register` 和 `ui.Slot` 不存在。

## 4. 复用矩阵

| 现有机制 | Team 如何复用 | 不允许 |
|---|---|---|
| child session | 每个成员一个 `session.create({ parentID: main })`，由 `spawnTask` 创建 | 成员再 spawn，depth 2 |
| TaskRecord | 每个成员一条 TaskRecord；成员终态只来自 TaskRecord | TeamMember 自己写终态，团队直接 `succeeded` |
| worktree | 写成员必须 `worktree: true`；读成员可选 | 写成员在共享工作树并行写 |
| WriteScope | 写成员创建 `kind: "team"` scope，绑定 teamRunID、member 名、worktree、TTL、maxTasks | 成员扩大 scope，跨项目 scope |
| plan/quick gate | 读成员不受门禁；写成员用 team scope 授权 ad-hoc 写；计划内工作完成仍走 ledger、五道门、`plan_item_update` | team scope 替代批准、ledger、gate 或 review |
| live child | 消息和 resume 走 `sendTask`，同一 child 不重复创建 | 为投递另开新 session，重复 spawn |
| ledger/evidence | main 读成员结果后照常写 PASS ledger、`task_complete` | 团队任务板当作证据 |
| 控制面 | `.omo/team` 加入 deny 和 canonical 守卫 | 模型文件工具直接写团队状态 |
| RPC | TUI 复用 `omo-v2` RPC 和 `sessionID` 作用域检查 | TUI 直接读项目文件绕过作用域 |

## 5. 设计决策

| 决策 | 结论 | 理由 |
|---|---|---|
| Team lead | main 本身 | 不引入第二个 primary |
| 成员身份 | TaskRecord child | 单一终态权威 |
| 深度 | 1 | 不打开递归 |
| 写成员授权 | team WriteScope + worktree | 复用 P3.1 的三层守卫，不新增门禁类型 |
| 团队任务完成 | 只表示协作状态 | 证据仍由 main 的 ledger 和 gate 产生 |
| 邮箱投递 | `sendTask` 投递 envelope；context 中出现 messageID 才算 ack | 复用 live child 规则，可恢复、可去重 |
| Team 默认 | `team.enabled=false` | 多写会话必须显式开启 |
| TUI 入口 | `keymap.layer` + `ui.dialog.show` | spike 证明 `ui.router` 插件页无返回入口，dialog 支持宿主 Esc 关闭 |
| TUI 数据 | `client.rpc` | 已有 RPC 作用域和脱敏 |
| TUI 只读 | 无写入口 | 写操作回命令层 |

## 6. Phase 3 限制带入

| P3 限制 | 事实 | 对 Phase 4 的影响 | Phase 4 处理 |
|---|---|---|---|
| shell 不是 OS sandbox | P3 的 shell 守卫是 argv 策略加 worktree root；没有 `sandbox-exec` 之外的 OS 级隔离层，`gate_replay` 才用 sandbox | 团队写成员的 shell 不能宣称“完全隔离”；成员仍可能通过允许的只读命令读到宿主信息 | 在 Team 风险和报告里明示；写成员 shell 仍用 verify profile；不把 team 说成安全沙箱 |
| D-01 管理步骤是插件 handler | docs 闭环的 record/ledger/task_complete/gate/replay/cleanup 由真实插件 handler 执行，不是模型 tool dispatch | Team 成员完成同样需要 main 调控制工具，不能假设成员直接产证据 | Team 验收明确区分 child 结果、main 验证、ledger、gate |
| facts/reflection 自动触发不完整 | facts 只有单元快照和工具面，没有真实会话结束自动写入全链路；reflection 有真实 merged 证据但触发器部分验证 | Team 成员结束不会自动沉淀 memory，不能把成员结果写成“已记忆” | Team 不依赖自动 facts/reflection；成员摘要由 main 显式处理 |
| 并行默认 1 | `limits.maxParallelTasks=1` | Team 默认降级串行 | 成员并行度取 `min(maxParallelMembers, maxParallelTasks)`，在报告中说明 |
| 证据目录被 gitignore | `.omo` 不入库 | 外部读者看不到原始 JSON | 报告和设计复制到 `packages/omo-v2/docs/phase4/` |

## 7. 交付物

```text
packages/omo-v2/docs/phase4/
  phase4-scope-lock.md
  phase4-team-design.md
  phase4-tui-design.md
  phase4-report.md
.omo/ulw-research/20261129-v2-pre-design/phase4/
  phase4-evidence/
    tui-spike/
    team-real-host/
    tui-real-host/
    regression/
```

## 8. 验收摘要

| 项 | 场景 | 判定 |
|---|---|---|
| Team 创建 | `/team` + `team_create`，一个读成员一个写成员 | TeamRecord active；两条 TaskRecord；写成员有 worktree 和 team scope |
| 邮箱 | 同一 messageID 发送两次 | 第二次 `E_TEAM_DUPLICATE_MESSAGE`；只有一个文件 |
| 成员完成 | child 成功，main `task_complete` | TaskRecord succeeded，TeamMember completed；无 ledger 时拒绝 |
| 重启对账 | 插入 `.delivering-` 后重启 | 未投递消息回 inbox；不自动重建成员 |
| 关闭 | 任务终态后 `/team-close` | shutdown 请求、approve、delete、closure.json |
| 控制面 | 成员写 `.omo/team/...` | `E_PERMISSION_DENIED` |
| TUI 计划 | `/omo-plan` | 显示 plan、items、gates；与文件一致 |
| TUI ledger | `/omo-ledger` | 显示 attempt、commands、artifacts |
| TUI artifact | `/omo-artifacts` | 显示 path、sha256、bytes、exists |
| TUI 空状态 | 无 plan | 显示 No plan，不崩溃 |
| 回归 | `bun test` | 不低于 239 pass |

## 9. 停止条件

- 需要第二个 visible primary 或 depth 2。
- 成员终态必须复制 TaskRecord 才能工作。
- 邮箱无法验证投递且只能假装成功。
- 团队工具必须放宽 `.omo/team` 控制面。
- TUI 必须直接读项目文件才能显示数据。
- 真实 host 只能靠 fixture 或模型自述。
- 任何 P2/P3 权限、gate、ledger、worktree、recovery 回归。

## 10. 变更记录

- 2026-12-02：初版。基于 2.4.2 TUI spike 改写 TUI 入口；确认 Team 复用 TaskRecord、WriteScope 和 live child；把 P3 三项限制列入风险。
