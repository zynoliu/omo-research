# Phase 1 接手说明

## 1. 当前状态

Phase 0 已完成，结论 **GO（P0-11 修复后）**。

- 设计：`opencode-v2-design-1.0.md` 和 `.html`，版本 Revision 1.1，post-Phase 0。
- Phase 0 报告：`.omo/ulw-research/20261129-v2-pre-design/phase0/phase0-report.md`
- Phase 0 delta：`.omo/ulw-research/20261129-v2-pre-design/phase0/phase0-delta.md`
- P0-11 结果：`.omo/ulw-research/20261129-v2-pre-design/phase0/phase0-evidence/p0-11-summary.md`
- 证据目录：`.omo/ulw-research/20261129-v2-pre-design/phase0/phase0-evidence/`

Phase 0 已确认的宿主事实：

1. 公开 `session.create({parentID})` 加 `session.prompt({resume:true})` 可以创建子会话并产生完成结果，不需要内置 subagent 的 Job。
2. 回执触发源是 child `session.execution.succeeded/failed/interrupted`，结果用 `session.context` 读；`session.synthetic` 不是公开信号。
3. `ctx.storage` 持久但全局，不是项目作用域；批准和 lease 以项目内受保护文件为权威，storage 只做项目前缀缓存。
4. goal 仲裁使用 `rpc.opencode.goal.changed`，不是 `goal.created/updated/completed` session 事件。
5. 内置 `subagent` 必须从 main/executor 工具面移除；只保留 `task`。
6. 控制面 `.omo/tasks/approvals/boulder/ledger` 必须对模型 `write/edit/patch` deny。
7. shell 必须拒绝 `git branch -D`、`sed w/W`、`git diff --ext-diff/--textconv/--paginate`。
8. `/execute` 后 main edit deny，写操作委派 executor。

## 2. 这个会话的目标

开始 Phase 1 walking skeleton，不是 Phase 2。

Phase 1 只做：

- E1 Plugin foundation
- E1b Router / Prompt / Permission
- E2 Planning
- E3 Task
- E4 Execute
- E5 Evidence / No-false-success
- E6 Recovery（minimal）
- E7 Docs

不做：

- worktree
- team
- DAG
- memory
- todo-runner
- 完整 TUI
- Phase 2 五道门完整化

## 3. 开工前必读

按顺序读：

1. `opencode-v2-design-1.0.md`
   - Part II 14、16、17、19
   - Part III 27、29、31
   - Part IV 34 到 50
   - 47.7 Phase 0 结果
   - 51.2 开放问题
2. `phase0/phase0-report.md`
3. `phase0/phase0-delta.md`
4. `phase0/phase0-evidence/p0-11-summary.md`
5. `phase0/phase0-evidence/p0-11b-*.jsonl`、`p0-11d-*.jsonl`
6. `parity-matrix.json`、`skill-inventory.json`、`skill-mcp-inventory.json`
7. 本地 skill `opencode-v2-plugin-spike`，按它的隔离配置启动

读完后用不超过 10 行复述：

- 当前结论是 GO，不是 CONDITIONAL。
- 默认 adapter 是 `SessionTaskAdapter`。
- 批准权威是项目文件，storage 只做缓存。
- 内置 subagent 不可见。
- 控制面不可写。
- Phase 1 只做 E1 到 E7，不做 Phase 2。
- P0-11 残余两项留给 E5/E6。

复述完直接建 todo 开工，不要重新做设计评审。

## 4. Phase 1 的第一个里程碑

先做 **E1 + E1b**，不要先铺业务功能。

### E1 Plugin foundation

- 插件在 V2 2.4.2 隔离配置中稳定加载。
- config loader：global、project、plugin options、env 的优先级。
- project 级只能收窄安全字段。
- `verificationCommands` 为空返回 `E_CONFIG`。
- 原子写、lock、`.omo` 目录初始化。

### E1b Router / Prompt / Permission

- `SessionTaskAdapter`：`session.create({parentID})` + `prompt(resume:true)`。
- 隐藏 `build` 和 `plan`，只保留 main。
- 从 main/executor 工具面移除内置 `subagent`。
- `task` 自己 assert `subagent`。
- 控制面 `.omo/tasks/approvals/boulder/ledger` 对 `write/edit/patch` deny。
- shell argv 策略：拒绝 `git branch` 写参数、`sed w/W`、`git diff --ext-diff/--textconv/--paginate`。
- 子会话权限显式传 `agent.permissions + category.denies + mode.childDenies`。
- category `variant` 映射 reasoningEffort；provider quota 映射 `E_MODEL_QUOTA`。
- 回归测试：P0-11 的四条边界必须继续通过。

E1b 的退出标准：

- `debug agents` 可见 primary 只有 main。
- main 直接调用内置 `subagent` 不可用。
- built-in write 写控制面被拒。
- `git branch -D`、`sed w` 被拒。
- `/execute` 后 main edit deny，executor 可写。
- 单测和集成测试通过，证据落盘。

## 5. 后续顺序

E1b 通过后：

1. E2 Planning：计划意图文件、PlanProgress、`/approve`、项目内 ApprovalRecord、hash 规范化。
2. E3 Task：SessionTaskAdapter、TaskRecord 状态机、child execution 事件、result 摘要、cancel/resume、task-running 守卫。
3. E4 Execute：per-plan boulder、lease、bootEpoch、execute loop、lastDiffHash、goal RPC 仲裁。
4. E5 Evidence / No-false-success：严格 ledger、artifact summary/raw、失败 attempt、P0-11 回归、父会话 background-result 原文。
5. E6 Recovery（minimal）：激活扫描、spawnToken 反查、orphan 不假成功、旧 bootEpoch boulder 快照。
6. E7 Docs：本地安装、配置、命令、故障排查、smoke test。

E2 和 E3 可以在 E1b 后并行；E4 必须等两者稳定。

## 6. Phase 1 退出标准

1. 真实任务端到端完成。
2. `/approve` 只认项目内 `.omo/approvals` 的匹配记录。
3. 任务可取消、可查询、有 result 摘要；TaskRecord 状态可重放。
4. orphan 可识别，不假成功；完整崩溃对账留 Phase 2。
5. 证据合同可验证；`test/no-false-success` 重放 ledger 通过。
6. P0-11 回归全部通过：内置 subagent、控制面写入、shell 绕过、execute main edit deny。
7. `verificationCommands` 至少一条，空数组返回 `E_CONFIG`。
8. 本地安装可用；npm 发布不属于 Phase 1 退出条件。

## 7. 证据与报告

统一放在：

`.omo/ulw-research/20261129-v2-pre-design/phase1/`

至少产出：

- `phase1-report.md`
- `phase1-evidence/`
- `phase1-delta.md`

报告格式：

```md
# Phase 1 Report

## 结论
PASS / CONDITIONAL / FAIL

## Epic 状态
| Epic | 状态 | 证据 | 说明 |

## 验收
| 验收项 | 状态 | 证据 |

## 与 1.1 的差异
## 未验证项
## 下一步
```

每完成一个 Epic，立刻写证据和一行结论，不要最后补。

## 8. 约束

- 不自动创建 git commit；先交付报告和证据。
- 不修改用户真实配置、真实 session、真实项目；用隔离 `OPENCODE_CONFIG_DIR` 和临时项目。
- 不把 Phase 0 测试探针 `omo2_write_probe` 等带进生产工具面。
- 不把 `BuiltinSubagentAdapter` 当默认；默认是 `SessionTaskAdapter`。
- 不恢复 `session.synthetic` 作为回执信号。
- 不把 `ctx.storage` 当项目作用域。
- 不引入 todo-runner、worktree、team、DAG、memory。
- 如果 P0-11 的任一边界回退，停止合并并报告。
- 如果宿主 API 与设计冲突，先记录证据和选项，不要静默改架构。

## 9. 停止规则

- E1/E1b 两天内无法稳定加载或权限边界不成立：停止，写阻塞报告。
- SessionTaskAdapter 无法拿到回执或 result：停止，不要用轮询或假 success 掩盖。
- 控制面或 shell 边界回退：停止，修边界后再继续。
- 不要把 “fixture 能跑” 当成 Phase 1 完成。

## 10. 第一件事

读完材料后，先输出：

1. 10 行以内的现状复述。
2. E1/E1b 的 todo。
3. 隔离环境和证据目录。
4. 第一条测试：main 工具面没有内置 `subagent`，控制面 built-in write 被拒。

然后直接开始 E1。
