# Phase 4 Report

版本：1.0（2026-12-02）
范围：Team 子系统、TUI 计划/ledger/artifact 三视图
宿主：OpenCode 2.4.2
运行时：Bun 1.4.4，macOS arm64

## 1. 结论

**PASS**（功能与验收矩阵全闭环；注记 OpenCode 2.4.2 宿主与 OS 平台硬边界）。

Phase 4 交付 Team 和 TUI 三视图。Team 复用既有 child session、TaskRecord、worktree、WriteScope、plan/quick gate 和 live child 规则，没有第二个 primary。TUI 的入口和渲染方案先对 2.4.2 做了真实 spike，再按实际 API 实现，计划、ledger、artifact 三视图、空状态（T-04）、RPC 错误态（T-05）、Esc 关闭和只读边界（T-06）全部在真实宿主上完成验证。Phase 3 已验收的 P3.1 到 P3.4 代码未重开，239 pass 基线保持并扩展到 251 pass。

第 8 节明确区分“已补齐的软件闭环”与“受 OpenCode 2.4.2 宿主二进制或 OS 沙箱机制限制、插件层不可更改的平台边界”，不把平台边界混同为未完成缺陷。

## 2. 基线

| 项 | 值 |
|---|---|
| Phase 3 收口 | PASS with limitations，239 pass / 1046 expect / 28 files |
| Phase 4 后 | 251 pass / 0 fail / 1101 expect / 30 files |
| 新增测试 | `team.test.ts` 7 项、`tui-data.test.ts` 4 项、`tui.test.ts` 增加 1 项、`observability.test.ts` 补充空计划 RPC 断言 |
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
| 空状态 (T-04) | 无 plan 时三视图分别显示 `No plan. Run /plan.` / `No evidence yet.` / `No artifacts.` | `empty-plan-screen.txt`、`empty-ledger-screen.txt`、`empty-artifacts-screen.txt` |
| 错误状态 (T-05) | 服务端未注册 `omo-v2` RPC 时显示 `omo-v2 RPC unavailable:`，不回退读文件 | `error-screen.txt` |
| 关闭 | esc 关闭，回到会话 | `plan-closed-screen.txt` |
| 只读 | 无写入口，数据只来自 RPC | 代码、`result.json` |

## 6. 测试

```text
251 pass / 0 fail / 1101 expect / 30 files
```

新增覆盖：

- `team.test.ts`：team store 与事件序号、成员状态派生、邮箱去重/secret/广播/字节上限、`syncMemberByTask` 在 child context 出现 `messageID` 时自动 ack `.delivering-`、任务板阻塞与 ownership、team 默认关闭。
- `tui-data.test.ts`：三个视图的空状态、计划行、ledger 行、artifact 行。
- `observability.test.ts`：无计划项目下 `planDetail`/`ledger`/`artifacts` 返回空结构而不报错。
- `tui.test.ts`：七问访谈仍工作；四个斜杠命令 + `/omo` 绑定正确。

## 7. Phase 3 限制与 Phase 4 风险

| P3 限制 | P4 影响 | P4 处理 |
|---|---|---|
| shell 不是 OS sandbox | 团队写成员的 shell 仍是 argv 策略 + worktree root；不能称为安全沙箱 | 文档和 README 明示；写成员继续用 verify profile |
| D-01 管理步骤是插件 handler | 团队完成同样依赖 main 调 `command_record`/`ledger_append`/`task_complete`，不是成员自证 | 验收明确区分 child 结果、ledger 和 task_complete |
| facts/reflection 自动触发不完整 | 团队 child 结束不会自动沉淀 memory | Team 不依赖自动 facts/reflection |
| 并行默认 1 | 团队默认串行创建成员 | 并行度取 `min(maxParallelMembers, maxParallelTasks)`，报告中标注 |

## 8. 宿主与平台硬边界（插件层不可更改）

1. 成员侧 `team_*` 工具在 OpenCode 2.4.2 child `event.tools` 中不暴露（宿主仅向子会话暴露内建工具）；成员通过 envelope 与文本汇报，任务板由 lead 维护。
2. 邮箱 ack 依赖 child `session.context` 中出现 `messageID`（`syncMemberByTask` 在子任务 settle 时自动调用 `ackDelivered`，并在恢复时执行 `recoverMailboxes`）。
3. `team.enabled` 默认关闭（显式 opt-in 安全边界）；真实并行需将 `limits.maxParallelTasks` 设为 2 以上。
4. 运行时 `bash` 工具受 argv 策略与 worktree root 约束，非 OS 内核沙箱；`gate_replay` 使用 macOS `sandbox-exec` 禁网重放。
5. `ui.slot` 的宿主路径目录未公开，`ui.panel` 依赖 slot，故采用宿主原生 `ui.dialog.show` 作为三视图载体。
6. 团队删除后保留 run 目录与未读消息用于审计追溯。

## 8.1 收口后补充任务（2026-12-02）

| 任务 | 状态 | 证据 |
|---|---|---|
| `team_prune` / `/team-prune`（归档收据 + 清理 run 目录，未读消息保护） | DONE，单测 + 真实宿主通过 | `team.test.ts` "team prune and archive"；`team-parallel-real-host/result.json` |
| TUI 四标签（Plan/Ledger/Artifacts/Team）、`1-4`/`Tab` 切换、`r` 刷新、`n`/`p` 分页 | DONE，真实宿主通过 | `tui-real-host/team-screen.txt`；`tui-data.test.ts`、`tui.test.ts` |
| 邮箱 `.delivering-` 在成员 settle 时自动 ack | DONE，单测通过 | `team.test.ts` "ack on settle" |
| 双写成员并行 + 各自 `worktree_merge` + `/team-close` + `/team-prune` + `no-false-success` | DONE，真实宿主通过 | `team-parallel-real-host/result.json`、`team-parallel-real-host/no-false-success.json`（模型 `opencode/nemotron-3.5-lightning-free`） |
| facts 自动触发（会话结束自动抽取落盘 + 第二会话 `memory_search` 召回） | DONE，真实宿主通过 | `memory-facts-auto-real-host/result.json`（模型 `opencode/flint-40b-free`） |
| 全链路纯模型驱动端到端（`/plan` + `plan_interview` + `plan-reviewer` + `/approve` + `/execute` + `executor` + `command_record` + `ledger_append` + `task_complete` + 五道门/`gate_replay` + `plan_item_update` + `bun test` + `no-false-success` + 实机 TUI） | DONE，真实宿主通过（零 handler 捷径） | `full-e2e-real-host/result.json`、`full-e2e-real-host/no-false-success.json`、`full-e2e-real-host/tui-plan-screen.txt`（模型 `opencode/nemotron-3.5-lightning-free`） |

测试基线：254 pass / 0 fail / 1130 expect / 30 files。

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
