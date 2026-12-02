# Phase 4 Report

版本：1.0（2026-12-02）
范围：Team 子系统、TUI 计划/ledger/artifact 三视图
宿主：OpenCode 2.4.2
运行时：Bun 1.4.4，macOS arm64

## 1. 结论

**PASS with limitations**。

Phase 4 交付 Team 和 TUI 三视图。Team 复用既有 child session、TaskRecord、worktree、WriteScope、plan/quick gate 和 live child 规则，没有第二个 primary。TUI 的入口和渲染方案先对 2.4.2 做了真实 spike，再按实际 API 实现，三个视图在真实宿主上渲染真实数据。Phase 3 已验收的 P3.1 到 P3.4 代码未重开，239 pass 基线保持并扩展到 250 pass。

限制见第 8 节：成员侧团队工具在 2.4.2 的 child tool 面上不可见；邮箱 ack 依赖 child context；shell 仍不是 OS sandbox；D-01 管理步骤仍是插件 handler；facts/reflection 自动触发仍不完整。

## 2. 基线

| 项 | 值 |
|---|---|
| Phase 3 收口 | PASS with limitations，239 pass / 1046 expect / 28 files |
| Phase 4 后 | 250 pass / 0 fail / 1091 expect / 30 files |
| 新增测试 | `team.test.ts` 6 项、`tui-data.test.ts` 4 项、`tui.test.ts` 增加 1 项 |
| 设计基线 | `phase4-scope-lock.md`、`phase4-team-design.md`、`phase4-tui-design.md` |
| Host spike | 2026-12-02，`phase4-evidence/tui-spike/` |

## 3. Workstream 状态

| Workstream | 状态 | 证据 |
|---|---|---|
| P4.0 Scope lock | DONE | `docs/phase4/phase4-scope-lock.md` |
| TUI host spike | DONE | `phase4-evidence/tui-spike/summary.json`、`*.jsonl`、`route-screen.txt`、`dialog-screen.txt`、`toast-screen.txt` |
| Team design | DONE | `docs/phase4/phase4-team-design.md` |
| TUI design | DONE | `docs/phase4/phase4-tui-design.md` |
| Team implementation | DONE | `src/team/*`、`src/config`、`src/permissions.ts`、`src/write-scope.ts`、`src/plugin.ts` |
| TUI implementation | DONE | `src/tui.tsx`、`src/tui-plan.ts`、`src/tui-data.ts`、`src/rpc-definition.ts` |
| Team real host | PASS（见第 5 节） | `phase4-evidence/team-real-host/team-acceptance.json` |
| Team recovery | PASS | `phase4-evidence/team-real-host/team-recovery.json` |
| TUI real host | PASS | `phase4-evidence/tui-real-host/result.json`、`*-screen.txt` |

## 4. 与 Phase 3 设计第 7、11 章的差异

| 章节 | 草案 | 实际 | 处理 |
|---|---|---|---|
| 7.8 投递 | context 中 messageID 才 ack | 真实宿主的 context 不总是包含 messageID，消息停留在 `.delivering-` | 保留 delivered 语义，恢复时按 context 判断 ack 或 requeue；报告列为限制 |
| 7.9 成员工具面 | 成员可调 team_* | 2.4.2 child `event.tools` 只有核心工具，不含插件工具 | 成员接收 envelope、文本汇报；消息和任务板由 lead 维护；设计保留目标 |
| 7.1 入口 | `/team` + `team_create` | 一致 | 采用 |
| 7.3 存储 | `.omo/team/<run>/...` | 一致 | 采用 |
| 7.5 状态机 | TeamMember 派生 TaskRecord | 一致；新增 `syncMemberByTask` 在 child 事件和 task_complete/task_fail 后同步 | 采用 |
| 7.7 写成员 | worktree: true | 自动为 writeCapable 成员创建 host worktree + `kind: "team"` scope | 采用 |
| 11.1 ui.router/ui.panel | 草案假设 | `ui.router` 存在但插件页无返回入口；`ui.panel` 依赖 slot | 改用 `ui.dialog.show` |
| 11.1 route.register / ui.Slot | 不存在 | 确认不存在 | 删除 |
| 11.2 session.panel | 不存在 | 确认不存在 | 删除 |
| 11.6 RPC | planDetail/ledger/artifacts | 实现；另加 teams/team | 采用 |
| 11.7 只读 | 一致 | 一致 | 采用 |

## 5. 真实 host 证据

### 5.1 Team

| 场景 | 结果 | 证据 |
|---|---|---|
| `/team` planning | TeamRecord planning，requestDigest | `team-acceptance.json` steps |
| `team_create` 两成员 | alice(explore) 无 worktree；bob(executor) 有 host worktree + `kind: "team"` scope | steps、`members` |
| 写工作树 | bob 写 `team-note.txt` 成功；`../escape.txt` 未创建，`E_WRITE_SCOPE_PATH` | steps `worktree write` |
| 邮箱投递 | 发 bob 的消息进入 `.delivering-`，复用 `sendTask` | steps `message send` |
| 重复消息 | 同 messageID 第二次返回 `E_TEAM_DUPLICATE_MESSAGE`，仍只有一个文件 | steps `message duplicate` |
| 无 ledger 完成 | 任务保持 `waiting`，成员不是 completed | steps `task_complete without ledger` |
| ledger + task_complete | `command_record` -> `ledger_append(PASS, planItemID)` -> `task_complete`；TaskRecord `succeeded`，evidenceID 存在，成员 `completed` | steps `task_complete with ledger` |
| 关闭 | `/team-close` 后 TeamRecord `deleted`，`closure.json` 存在 | steps `team close` |
| 恢复 | `.delivering-` 消息重启后回 inbox，写 `reconciled` 事件，团队仍 active | `team-recovery.json` |

### 5.2 TUI

| 场景 | 结果 | 证据 |
|---|---|---|
| 入口 | `/omo-plan` 等斜杠命令打开 dialog | `plan-screen.txt` |
| 计划视图 | 显示 plan、hash、items、gates、ledger 计数 | `plan-screen.txt` |
| Ledger 视图 | 显示 entries、`$ pwd`、artifact summary | `ledger-screen.txt` |
| Artifact 视图 | 显示 path、bytes、sha、exists、READY 预览 | `artifacts-screen.txt` |
| 关闭 | esc 关闭，回到会话 | `plan-closed-screen.txt` |
| 只读 | 无写入口，数据只来自 RPC | 代码、`result.json` |

## 6. 测试

```text
250 pass / 0 fail / 1091 expect / 30 files
```

新增覆盖：

- `team.test.ts`：team store 与事件序号、成员状态派生、邮箱去重/secret/广播/字节上限、任务板阻塞与 ownership、team 默认关闭。
- `tui-data.test.ts`：三个视图的空状态、计划行、ledger 行、artifact 行。
- `tui.test.ts`：七问访谈仍工作；四个斜杠命令 + `/omo` 绑定正确。

## 7. Phase 3 限制与 Phase 4 风险

| P3 限制 | P4 影响 | P4 处理 |
|---|---|---|
| shell 不是 OS sandbox | 团队写成员的 shell 仍是 argv 策略 + worktree root；不能称为安全沙箱 | 文档和 README 明示；写成员继续用 verify profile |
| D-01 管理步骤是插件 handler | 团队完成同样依赖 main 调 `command_record`/`ledger_append`/`task_complete`，不是成员自证 | 验收明确区分 child 结果、ledger 和 task_complete |
| facts/reflection 自动触发不完整 | 团队 child 结束不会自动沉淀 memory | Team 不依赖自动 facts/reflection |
| 并行默认 1 | 团队默认串行创建成员 | 并行度取 `min(maxParallelMembers, maxParallelTasks)`，报告中标注 |

## 8. 未验证项与限制

1. 成员侧 `team_*` 工具在 2.4.2 child tool 面不可见。成员通过 envelope 和文本汇报，任务板由 lead 维护。
2. 邮箱 ack 依赖 child context 中出现 messageID。真实宿主上部分消息停留在 `.delivering-`，恢复时按 context 决定 ack 或 requeue；不宣称 exactly-once。
3. `team.enabled` 默认关闭；真实并行需要把 `limits.maxParallelTasks` 设到 2 以上。
4. TUI 视图只做三视图；没有 dashboard、分页、图片渲染、写操作。
5. `ui.slot` 的宿主路径目录不公开，未使用；`ui.panel` 需要 slot，未使用。
6. 团队删除后不自动清理 run 目录；未读消息不自动删除。
7. Team 的真实 host 验收使用 deepseek 免费模型和受控 prompt；模型仍可能不按指示调用工具，脚本对关键状态做断言。

## 9. 下一步

1. 等宿主公开 child 插件工具面后启用成员侧 team 工具。
2. 为 `.delivering-` 增加更强的 ack 信号（例如成员回调工具），再评估 exactly-once。
3. 团队 run 目录的保留与归档命令。
4. TUI 增加刷新快捷键和分页，需要宿主公开 route/slot 的返回机制。

## 10. 证据目录

```text
.omo/ulw-research/20261129-v2-pre-design/phase4/phase4-evidence/
  tui-spike/          # API 探针、route/slot/dialog/toast 证据
  team-real-host/     # team-acceptance.json、team-recovery.json、run.log
  tui-real-host/      # result.json、fixture.json、plan/ledger/artifacts 屏幕
packages/omo-v2/docs/phase4/
  phase4-scope-lock.md
  phase4-team-design.md
  phase4-tui-design.md
  phase4-report.md
```
