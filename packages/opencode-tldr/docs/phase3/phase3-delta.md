# Phase 3 Delta

> 对象：`opencode-v2-design-1.0.md` Revision 1.1
> 日期：2026-12-01（2026-12-01 scope 更新）
> 配套：`phase3-design.md`
> 结论：Phase 3 设计是对 1.1 的扩展和细化，不推翻 Phase 1/2 的边界。2026-12-01 确认后，Phase 3 范围是 DAG、Memory、Docs 和 WriteScope；Team 与 TUI 推迟到 Phase 4。

## 1. 基线与来源

| 项 | 值 |
|---|---|
| 设计基线 | `opencode-v2-design-1.0.md` Revision 1.1 |
| 宿主 | OpenCode 2.4.2 |
| 运行时 | Bun 1.4.4，macOS arm64 |
| Phase 2 基线 | 146 pass / 0 fail / 537 expect / 19 files |
| no-false-success | empty=1，fail=1，pass=0 |
| Native 语义 oracle | v5.1.84，commit `8dbccd12842f42c62d4ec0e2592c144ca6e25bd7` |

### 1.1 Native oracle 的替换

1.1 的设计文档写 Native 语义 oracle 是 `1a3f88cf`。这个 commit 不是可 fetch 的 ref；本次设计取 `v5.1.84`（`8dbccd1`），它是设计文档的发布基线，也是桌面 bundle 的 `omoRef`。

影响：

- 计数、版本和目录名以 v5.1.84 代码为准。
- 如果实现时发现 `1a3f88cf` 与 v5.1.84 的语义差异，以 v5.1.84 为准，并补一条 delta。
- team/DAG/memory 的核心语义在两者之间没有发现冲突。

## 1.2 2026-12-01 范围更新（已确认）

用户确认后，Phase 3 范围缩小为 DAG、Memory、Docs 和 WriteScope：

- **Team 移到 Phase 4**：不实现 team-mode、mailbox、team task board、team lifecycle；A-18 不作为 Phase 3 退出条件。`phase3-design.md` 第 7 章保留为 Phase 4 附录。
- **TUI 计划/ledger/artifact 推迟**：Phase 3 不实现 `ui.panel`、`session.panel`；只保留 `/plan-form` 和命令输出。第 11 章保留为 Phase 4 附录。
- **新增 per-worktree WriteScope**：DAG 写节点和 memory reflection 不再借用 plan gate；每个写节点或 reflection 绑定一个 host worktree，使用 child permissions、tool hook 和 worktree-rooted shell guard；详见 `phase3-design.md` 6.6。
- **DAG pause 按 Native 拆分**：session shutdown 停止 admission 并保留 child；user stop 保留 child，不自动 resume。
- **Phase 3 顺序**：P3.0 基线、WriteScope、Memory、DAG、Docs、全量回归。

这四条覆盖本 delta 中 Team/TUI 的旧范围，旧细节仅作为 Phase 4 参考。

### 1.3 WriteScope（1.1 没有的能力）

| 项 | 1.1 | Phase 3 | 原因 |
|---|---|---|---|
| 非计划写入授权 | 只能借用 plan gate 或 quick | 新增 per-worktree WriteScope | DAG/memory 不是计划项 |
| 授权单位 | plan approval / QuickRecord | scope 绑定 run + node + parent + project + 单个 host worktree + TTL + maxTasks | 可审计、可撤销；不做子路径 ACL |
| 创建者 | main / 命令 | 只能 main；由 `dag_start` 或 memory reflection 创建 | 子会话不能扩权 |
| 子会话 | 继承 plan/quick | 只能消费 scope；不能创建、延长、扩大 | 防止递归授权 |
| 生命周期 | 无 | active → closed/revoked/expired | 过期和撤销可见 |
| 强制点 | plan gate / quick list | `TaskRecord.writeScopeID` + `spawnTask` + `childPermissions` + `tool.execute.before` + `guardShell` | 多层校验 |
| 与 plan gate | 替代 | 不替代；plan 任务仍要 `/approve` 或 `/quick` | 不绕过 Phase 2 |
| 存储 | 无 | `.omo/scopes/<scopeID>.json` + receipt，控制面 deny | 审计与清理 |
| 负例 | 无 | 伪造、跨项目、跨 run、过期、撤销、子会话创建、worktree 越界、shell 逃逸、maxTasks 用尽 | 宿主证据 |

WriteScope 的详细数据模型、生命周期和 A-WS 验收见 `phase3-design.md` 6.6 与 19.4。

## 2. 与 1.1 的差异总表

| 1.1 位置 | 1.1 当前内容 | Phase 3 设计 | 类型 |
|---|---|---|---|
| 10.3/10.4 | Phase 3 只写 team、DAG、memory 三个名字 | 给出四个能力面、成功标准和退出条件 | 细化 |
| 15.2 Task 状态 | TaskRecord 状态机 | TeamMember/DagNode 派生 TaskRecord，不新增 Task 状态 | 扩展 |
| 15.3 Plan 执行 | boulder + PlanProgress | DAG 不替代 boulder；DAG 不自动写 progress | 明确边界 |
| 15.4 Plan gate | 批准/quick | Phase 3 工具不绕过 gate | 不变 |
| 31 恢复 | TaskRecord 对账 | 增加 DAG/memory 对账表；Team 对账留 Phase 4 | 扩展 |
| 38 执行 | boulder/notepad/ledger/五门 | DAG 节点完成不是成功；main 仍走 ledger/五门 | 明确 |
| 39 任务 | TaskRecord + child session | DAG node 复用 TaskRecord；depth 1；Team 留 Phase 4 | 扩展 |
| 41 工具 | 角色工具矩阵 | 增加 DAG/memory/docs/WriteScope 工具面；Team 留 Phase 4 | 扩展 |
| 44 TUI | Phase 3 计划/ledger/artifact 视图 | Phase 4 推迟；Phase 3 只保留 `/plan-form` | 范围调整 |
| 49.2 Phase 3 | team/DAG/memory + docs 可选 | Phase 3 只做 DAG/memory/docs + WriteScope；Team 与 TUI 推迟 Phase 4 | 范围调整 |
| 50 A-18/19/20 | 一行验收 | Phase 3 只验收 A-WS/A-19/A-20；A-18 留 Phase 4 | 细化 |
| 51.2 开放问题 | O-1..O-10 | 新增 WriteScope TTL/maxTasks、DAG 身份、memory scope 等开放问题 | 扩展 |
| 17.4 Roster | Phase 3 行是子系统，不是角色 | 保持；docs 是唯一新增 subagent | 一致 |

## 3. Team 的差异（Phase 4 参考，不属于 Phase 3）

> 本节只作为 Phase 4 的差异参考，不进入 Phase 3 设计、实现和验收。Phase 3 的报告必须把 Team 标为 Phase 4。

### 3.1 lead 与入口

| 项 | 1.1 / Native | Phase 3 | 原因 |
|---|---|---|---|
| lead | Native 当前会话 | main 本身 | 保持一个 primary |
| 入口 | Native `team_create` + 配置 | `/team` + `team_create` | 显式、可审计 |
| 默认启用 | Native 配置开启 | `team.enabled=false` | 多写会话必须显式 |
| 关键字 | `team` 关键字注入提示 | 关键字只提示，不创建 | 不绕过入口 |
| 模式 | Native team runtime | 不新增 Mode；TeamRecord + session teamID | 不改变 ModeState |

影响：

- Mode 联合类型不变，Phase 2 的权限表不变。
- `team` 关键字仍按 35.3 只注入提示；不会因为用户说“team”就 spawn。
- `team_create` 需要 planning TeamRecord；单独调用返回 `E_TEAM_NOT_OPEN`。

### 3.2 成员与 depth

| 项 | Native | Phase 3 | 原因 |
|---|---|---|---|
| 成员 | child session | TaskRecord + SessionTaskAdapter | 复用 Phase 2 |
| 成员状态 | RuntimeState member status | TeamMember 派生 TaskRecord | 单一终态权威 |
| depth | 未明确提高 | 1 | 不开递归 |
| 嵌套团队 | 禁止 | 禁止 | 一致 |
| 成员 spawn | Native team runtime | `task` 同一 adapter | 不新建引擎 |
| 成员工具 | 团队工具 | 受限 team 工具，无 task/控制工具 | 权限 |

影响：

- 不需要新的 task adapter。
- 不需要提高 `limits.subagentDepth`。
- TeamMember 不写 TaskRecord 终态；`task_complete` 仍是唯一 succeeded 入口。

### 3.3 规模与并行

| 项 | Native | Phase 3 | 原因 |
|---|---|---|---|
| 成员上限 | 8 | 4 | child session 成本 |
| 并行成员 | 4 | 2 | 写冲突 |
| 写成员 | 可选 worktree | 必须 worktree | 隔离 |
| 消息上限 | 32 KiB | 32 KiB | 一致 |
| 未读上限 | 256 KiB | 256 KiB | 一致 |
| 消息数/run | 10000 | 1000 | 成本 |
| wall clock | 120 分钟 | 120 分钟 | 一致 |
| 成员 turn | 500 | 200 | 成本 |

影响：

- 项目级配置只能降低上限，不能提高。
- 用户如果需要更大团队，用全局配置显式提高，并知道成本。

### 3.4 存储

| 项 | Native | Phase 3 | 原因 |
|---|---|---|---|
| 根 | `~/.omo/runtime/<runID>` | `<project>/.omo/team/<runID>` | 项目作用域 |
| 任务板 | `tasks/<n>.json` | 同左 | 一致 |
| 邮箱 | `inboxes/<member>` | `inbox/<member>` | 命名 |
| 状态 | `state.json` | `team.json` | 命名 |
| 锁 | state.lock | run.lock + inbox lock + claim lock | 更细 |
| 索引 | 无 | `index.json` 可重建 | TUI/列表 |

影响：

- `.omo/team` 加入控制面 deny。
- 清理按项目走；删除项目即删除团队状态。
- 跨项目团队不支持；这是非目标。

### 3.5 消息确认

| 项 | Native | Phase 3 | 原因 |
|---|---|---|---|
| 去重 | messageID | messageID | 一致 |
| 保留位 | `.delivering-` | 同左 | 一致 |
| ack | processed | 同左 | 一致 |
| 确认 | context 存在 messageID | 同左 | 避免丢失 |
| backpressure | 256 KiB | 同左 | 一致 |
| secret | 无同等 gate | 写入前 secret 扫描，默认拒绝；`team.maskSecrets=true` 才 mask | 隐私 |
| 广播 | lead-only | 同左 | 一致 |
| 关闭回执 | `state.json` 删除 | `closure.json` 记录 `TeamClosure` | 可审计 |

影响：

- 团队消息 body 默认拒绝含 secret 的消息；开启 mask 后 `redacted=true`。
- 日志不记 body。
- 如果宿主 context 读取不稳定，退回较弱 ack 需要用户接受，写入风险。

### 3.6 任务板

| 项 | Native | Phase 3 | 原因 |
|---|---|---|---|
| 状态 | pending/claimed/in_progress/completed/deleted | 增加 blocked/failed/cancelled | 失败可见 |
| 依赖 | blockedBy | 同左 | 一致 |
| claim | pending only | 同左 | 一致 |
| 跨 owner | 拒绝 | 同左 | 一致 |
| 证据 | 无 | 仍无；计划证据走 ledger | 职责分离 |

影响：

- 团队任务完成不是成功声明；计划项完成仍要 ledger。
- TUI 可以显示团队任务，但不把它当 evidence。

## 4. DAG 的差异

### 4.1 节点身份

| 项 | 1.1 / Native | Phase 3 | 原因 |
|---|---|---|---|
| 节点 | Native 独立 DagNode | 独立 DagNodeRecord + TaskRecord 引用 | 调度语义 |
| 节点 ID | safe token | safe token `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` | 路径安全 |
| run key | parentSession + runKey | 同左 | 幂等 |
| fingerprint | 定义/节点 | 同左；排除 skill 内容 | 可复用 |
| TaskRecord | 引用 | 同左 | 单一生命周期 |

影响：

- TaskRecord 不新增 DAG 字段。
- DAG 不复制 child 生命周期；节点状态是调度状态。

### 4.2 调度与失败

| 项 | Native | Phase 3 | 原因 |
|---|---|---|---|
| 调度 | 依赖前沿 | 同左 | 一致 |
| 波 | 信息分组 | 同左 | 一致 |
| 失败策略 | continue-independent | 同左 | 一致 |
| 下游 | skipped | 同左 | 显式 |
| run 失败 | 任一节点 failed | 同左 | 一致 |
| 节点完成 | child 成功 | 同左，但不表示验证通过 | 不假成功 |
| 自动 merge | 无 | 无 | 一致 |
| 自动 progress | 无 | 无 | 一致 |
| 写节点隔离 | 可选 worktree | 强制 host worktree，per-node WriteScope | 复用已验证边界 |

影响：

- DAG run completed 不是“工作成功”；报告/TUI 必须标注 review required。
- plan-bound DAG 仍需 main 写 ledger、过五门、plan_item_update。

### 4.3 WAL 与 checkpoint

| 项 | Native | Phase 3 | 原因 |
|---|---|---|---|
| WAL | `events/<runID>.jsonl` | 同左 | 一致 |
| checkpoint | `runs/<runID>.json` | 同左 | 一致 |
| 写序 | WAL 后 checkpoint | 同左 | 一致 |
| 锁 | run/key/task-owner/session | 同左 | 一致 |
| 结果 | `results/<runID>/<node>.txt` | 同左 | 一致 |
| 撕裂 | 忽略尾部 | 同左 | 一致 |
| 去重 | terminal skipDuplicate | 同左 | 一致 |

影响：

- `.omo/dag` 加入控制面 deny。
- 结果文件路径 containment 检查。
- 保留 7 天。

### 4.4 暂停与恢复

| 项 | Native | Phase 3 | 原因 |
|---|---|---|---|
| user_stop | 不自动恢复 | 同左 | 人工控制 |
| session_shutdown | 可恢复 | 同左 | 一致 |
| pressure | 可恢复 | 同左 | 一致 |
| pauseSeq | 有 | 同左 | 幂等 |
| lease | holder PID | 同左 + bootEpoch | 宿主重启 |
| 自动重投 | 最多 3 | 同左 | 一致 |
| 恢复结果复用 | 有 | 同左 | 不重复成功 |

影响：

- user_stop 后必须显式 `dag_resume`；这是用户可感知的行为。
- session_shutdown 后激活可以自动恢复；需要真实 SIGKILL 证据。

### 4.5 规模

| 项 | Native | Phase 3 | 原因 |
|---|---|---|---|
| 节点/run | 64 | 64 | 一致 |
| 活跃 run/session | 16 | 8 | 单机资源 |
| 并行节点 | session resident cap | 2，且不超过 `limits.maxParallelTasks`（若启用） | 成本/冲突 |
| prompt 上限 | 256 KiB | 256 KiB | 一致 |
| 结果上限 | 未明确 | 256 KiB | 控制面 |
| 保留 | 7 天 | 7 天 | 一致 |

影响：

- DAG 默认关闭；项目级不能提高上限。
- 写节点必须 worktree；每个写节点一个 scope，读节点可选 worktree。

### 4.6 mass-ulw

| 项 | 1.1 | Phase 3 | 原因 |
|---|---|---|---|
| mass-ulw | 技能存在，无 DAG 映射 | 给出 define/start/node/retry/send/amend/cancel 映射 | 可执行 |
| 入口 | 不明确 | `dag_*` 工具；不新增 primary | 一个 main |
| plan 入口 | 保留 | 保留 | 兼容 |
| 结果语义 | 未定义 | 节点完成不是成功；main 仍验证 | 不假成功 |

影响：

- mass-ulw skill 可以继续用，但底层 DAG 由插件提供。
- 不依赖 skill 的 SDK 直接执行。

## 5. Memory 的差异

### 5.1 存储根与作用域

| 项 | Native | Phase 3 | 原因 |
|---|---|---|---|
| 根 | `~/.omo/memory/agents/<id>` | 项目 `.omo/memory` + 用户 `~/.omo/memory/user` | 分层 |
| 默认 scope | 单 identity | `project` | 隐私 |
| 项目 repo | 无 | `<project>/.omo/memory/repo` | 项目事实 |
| 用户 repo | 有 | `~/.omo/memory/user/repo` | 跨项目 |
| 项目 repo git | 外层 repo | 独立 git repo，产品 gitignore | 不污染 |
| 跨项目共享 | 默认有 | 仅用户级显式 | 隐私 |

影响：

- 项目删除即删除项目 memory；用户 memory 保留。
- 编译块分项目/用户两段；同名项目优先。
- 不需要 per-identity 的 slug/hash 目录。

### 5.2 默认值

| 项 | Native | Phase 3 | 原因 |
|---|---|---|---|
| memory.enabled | true | false | 隐私 |
| facts.enabled | true | false | 成本/隐私 |
| reflection.enabled | true | false | 成本/隐私 |
| dream.enabled | true | false | 成本/隐私 |
| recall.enabled | true | false | 可控 |
| sync.enabled | true | false | 非目标 |

影响：

- 默认零 memory prompt、零 memory 工具、零网络。
- 启用需要全局/options/env；项目级不能打开。
- 这直接满足设计 9 和 NFR-4。

### 5.3 写入与隐私

| 项 | Native | Phase 3 | 原因 |
|---|---|---|---|
| 锁 | memory-write | 同左 | 一致 |
| clean repo | 有 | 同左 | 一致 |
| 单次 commit | 有 | 同左 | 一致 |
| path 限制 | system/reference/people/skills | 同左 | 一致 |
| frontmatter | description | 同左 | 一致 |
| read_only | 有 | 同左 | 一致 |
| secret | 扫描/脱敏 | 写入拒绝/脱敏 | 更严 |
| 单文件 | 未明确 | 256 KiB | 控制面 |
| prompt | 可含摘要 | 只存 digest/摘要 | 更严 |
| 日志 | 脱敏 | 只元数据 | 更严 |

影响：

- 含 secret 的写入直接失败，不静默截断。
- facts/reflection 输入有事件 caps。
- memory 工具 main-only；子会话不写。

### 5.4 召回

| 项 | Native | Phase 3 | 原因 |
|---|---|---|---|
| 显式工具 | memory_search | memory_search/memory_read | 一致 |
| 自动 | nudge | 可选自动 | 默认关 |
| judge | 默认开 | 默认 lexical，judge 可选 | 成本/可复现 |
| 注入 | recalled-memory | 同左 | 一致 |
| cap | 2 | 2 | 一致 |
| surfaced | 有 | 同左 | 一致 |
| system 注入 | 否 | 否 | 一致 |
| secret | gate | gate | 一致 |
| 编译块 | system prompt，含 system 正文和外部路径列表 | 同左；项目/用户两段 | 分层 |

影响：

- 自动召回关闭时零开销。
- judge 失败回退 lexical，不阻塞 turn。
- 召回不是批准；header 明确 reference only。

### 5.5 维护

| 项 | Native | Phase 3 | 原因 |
|---|---|---|---|
| facts | 队列/水位/退避 | 同左 | 一致 |
| reflection | step/compaction/manual/dream | 同左 | 一致 |
| reflection worktree | 有 | 同左；scope 绑定该 worktree，child permissions、hook、shell 三层守卫 | 更严 |
| dream | idle/shutdown/pressure/manual | 同左 | 一致 |
| 自动删除 | 有限 | 默认不删 | 保守 |
| 保留 | 7/14/30 | 同左 | 一致 |
| 并发 | 1 active + 1 pending | 同左 | 一致 |

影响：

- 默认关闭意味着维护不运行；用户显式开启。
- 冲突保留 worktree，不自动覆盖。

## 6. Docs 的差异

| 项 | 1.1 | Phase 3 | 原因 |
|---|---|---|---|
| docs | writing category + executor；O-3 未决 | 独立 docs subagent | docs-only 写边界 |
| 工具面 | executor 全量写 | 只写文档路径 | 权限 |
| shell | executor 可写 | docs `verify` profile：只允许 verificationCommands，其余只读 | 权限 |
| worktree | 可选 | 写 docs 必须 | 隔离 |
| 证据 | 现有 | 现有 ledger/artifact | 一致 |
| 备选 | 无 | 后续如需 docs 子路径 ACL，再评估通用 `task.writeScope` | 开放问题 |

影响：

- 新增一个 subagent 行，不是 primary。
- docs 不能改产品源码；第二层 hook 兜底。
- WriteScope 的 worktree 边界不能代替 docs 的文档路径边界；docs 继续保留自己的 permissions 和 hook。
- 实现细节：缺 worktree 返回 `E_DOCS_WORKTREE_REQUIRED`；`docs.enabled` 默认 true，项目级只能关闭；`docs.category` 默认 writing；shell 走 `verify`，第二层是 `guardDocsWriteTool`。

## 7. TUI 的差异（Phase 4 参考，不属于 Phase 3）

> 本节只作为 Phase 4 的差异参考，不进入 Phase 3 设计、实现和验收。Phase 3 只保留 `/plan-form` 和命令输出。

| 项 | 1.1 | Phase 3 | 原因 |
|---|---|---|---|
| Phase 4 TUI | 计划/ledger/artifact 视图 | 推迟；2.4.2 先做 route/slot spike | 延后 |
| 数据源 | 未定义 | omo-v2 RPC（新增方法） | 项目作用域 |
| 写操作 | 未定义 | 只读；写回命令 | 权限 |
| 入口 | 未定义 | `/omo`、`/omo-plan`、`/omo-ledger`、`/omo-artifacts` | 一致 |
| 包 | `src/tui.ts` + `./tui` | 同左 | 复用 |
| 错误状态 | 未定义 | RPC 不可用/空/缺失明确显示 | 不伪造 |
| 证据 | 截图/终端 | 同左 | 一致 |

影响：

- Phase 4 新增 RPC 方法 `planDetail`、`ledger`、`artifacts`。
- TUI 不直接读文件；不绕过 redaction。
- 不新增第二个 TUI 插件。
- `.omo/team`、Team mailbox 和 Team task board 属于 Phase 4，不在 Phase 3 的目录和验收中。

## 8. 数据与存储的差异

### 8.1 新增目录

| 目录 | 用途 | 控制面 deny |
|---|---|---|
| `.omo/scopes` | WriteScope 记录和 receipt | 是 |
| `.omo/dag` | DAG WAL、checkpoint、结果 | 是 |
| `.omo/memory` | 项目 memory repo + runtime | 是 |
| `~/.omo/memory/user` | 用户 memory repo + runtime | 不适用（项目外） |

### 8.2 新增布局字段

`Layout` 增加：

```ts
type Layout = {
  // existing...
  team: string
  dag: string
  memory: string
  memoryRuntime: string
  memoryUser: string
}
```

### 8.3 新增数据实体

- TeamRecord、TeamMemberRecord、TeamMessage、TeamTaskRecord、TeamEvent。
- DagRunRecord、DagNodeRecord、DagEvent、DagKeyRecord、DagResult。
- MemoryFile、FactRecord、ReflectionRun、DreamRun、RecallLedgerEntry、MemoryWriteReceipt。

### 8.4 不改变的数据

- TaskRecord、TaskEvent、PlanMeta、PlanProgress、ApprovalRecord、Boulder、LedgerEntry、Evidence、Artifact、QuickRecord、AgentProfile、CategoryProfile。
- Phase 1/2 的 schemaVersion 保持 1。
- 不新增 Task 状态。

## 9. 接口与配置的差异

### 9.1 新增命令

`/dag-status`、`/dag-pause`、`/dag-resume`、`/dag-cancel`、`/dag-list`；`/memory-status`、`/memory-search`、`/memory-forget`、`/reflect`、`/dream`。Phase 4 再加 `/team*` 和 `/omo*` 视图命令。

### 9.2 新增工具

`dag_*`、`memory*`、`record_agreement`（可选）；`docs` 使用现有 task。WriteScope 是内部能力，由 `dag_start` 和 memory reflection 创建，不作为通用 main 工具。Phase 4 再加 `team_*`。

### 9.3 新增 RPC

`writeScope`、`dags`、`dag`、`dagEvents`、`memory`、`memorySearch`、`memoryTimeline`。Phase 4 再加 `planDetail`、`ledger`、`artifacts`、`teams`、`team`、`teamEvents`。

### 9.4 新增配置

`writeScope`、`dag`、`memory`、`docs` 四个 Phase 3 段；`team`、`tui` 保留为 Phase 4 配置草案，默认关闭。默认值见 design 12.1。

### 9.5 项目级收窄

writeScope/dag/memory 的 enabled 只能由全局/options/env 打开；项目级只能关闭。上限只能降低。memory.scope 只能收窄。违反 `E_CONFIG_PROJECT_WIDEN`。Team 是 Phase 4。

## 10. 权限与隐私的差异

| 项 | 1.1 | Phase 3 | 原因 |
|---|---|---|---|
| 控制面 | tasks/approvals/boulder/ledger/state/locks/quick/artifacts/notepads/logs | 增加 scopes/dag/memory；team 留 Phase 4 | 新存储 |
| 团队工具 | 无 | Phase 4；Phase 3 不注册 team_* | 范围 |
| DAG 工具 | 无 | main-only | 新能力 |
| WriteScope | 无 | main 创建；child 只能消费 | 新能力 |
| Memory 工具 | 无 | main-only 写/读 | 隐私 |
| Docs 写入 | executor 全量 | docs 只写文档 | 边界 |
| TUI | 无 | Phase 4；Phase 3 只保留 `/plan-form` | 范围 |
| 日志 | 脱敏 | Phase 3 增加 writeScopeID/DAG/memory 字段；team 字段留 Phase 4；仍不记正文 | 一致 |
| 遥测 | 不默认 | 不发 | 一致 |
| Secret | 日志/artifact | 增加 memory 写入扫描；team 留 Phase 4 | 更严 |

## 11. 验收的差异

1.1 的 A-18/A-19/A-20 是一行验收。Phase 3 只拆 A-19/A-20 和 WriteScope；A-18 留 Phase 4。

- A-WS：12 个 WriteScope 场景（A-WS.1-A-WS.12，见 design 19.4）。
- A-19：A-19.1 到 A-19.17、A-19.8a/8b 和 A-19.18 Phase 2 回归；见 design 8.13。TUI 场景不进入 Phase 3。
- A-20：18 个 Memory 场景。
- A-18：Team，Phase 4，不作为 Phase 3 退出条件。
- R-01..R-13：Phase 2 回归和范围声明。

每个场景有前置、操作、期望、证据。验收不靠模型自述。

## 12. 未改变的部分

以下 1.1 内容不变：

1. 一个可见 primary，只有 main。
2. plan 是 main 的模式。
3. execute 是 main 的模式，boulder + idle continuation。
4. SessionTaskAdapter 是默认 task adapter。
5. 批准权威是 `.omo/approvals`。
6. 控制面 deny 和 canonicalize。
7. main edit deny，quick 例外。
8. shell argv 级策略。
9. dirty worktree 保留。
10. gate replay 受限。
11. reviewer 工具面按 allow/deny 过滤。
12. PASS 必须绑定 receipt/envHash/outputSha256。
13. recovery 不自动成功、不自动重跑。
14. no-false-success 三态审计。
15. Phase 2 的 146 测试。

## 13. 迁移

### 13.1 配置

- schemaVersion 保持 1。
- 新段有默认值；旧配置不需要迁移。
- 项目级旧配置如果包含未知新段字段，忽略并 warning。
- memory 默认关闭；旧用户升级后不会自动开启。

### 13.2 数据

- 新目录 `.omo/scopes`、`.omo/dag`、`.omo/memory` 按需创建；`.omo/team` 属于 Phase 4。
- 旧项目没有这些目录，按空处理。
- 不迁移 Phase 2 的 TaskRecord/ledger/plan/boulder。
- 不改变 Phase 2 文件格式。

### 13.3 回滚

- 关闭 writeScope/dag/memory 配置即可停止新能力；不影响 Phase 2。
- 删除 `.omo/scopes`、`.omo/dag`、`.omo/memory` 不影响 Phase 2 数据；`.omo/team` 是 Phase 4。
- docs agent 关闭后回到 executor；TUI 是 Phase 4，Phase 3 不影响 server。

## 14. 开放问题

### 14.1 已确认

1. **Team**：Phase 4，不是 Phase 3 必需。
2. **TUI**：Phase 4，Phase 3 保持 `/plan-form` 和命令输出。
3. **WriteScope**：Phase 3 采用 per-worktree WriteScope，每个 DAG 写节点或 memory reflection 绑定一个 host worktree；不借用 plan gate，不做任意子路径 ACL。
4. **DAG pause**：session_shutdown 停 admission 并保留 child；user_stop 保留 child 且不自动 resume。
5. **DAG 与计划**：DAG 不自动写 PlanProgress，不自动 merge；main 仍走 ledger、五门、plan_item_update。

### 14.2 Phase 3 设计内部开放问题

1. WriteScope 每个 worktree 的默认 TTL 120 分钟和 4 次 spawn 预算是否足够？
2. DAG 写节点和 memory reflection 是否都强制 host worktree，还是允许只读节点选择 worktree？
3. DAG 节点是独立实体加 TaskRecord 引用，还是 TaskRecord 的视图？
4. DAG 节点完成是否需要 `dag_verify` 绑定 ledger，还是 main 手动验证？
5. DAG plan-bound 是否提供 progress 建议（只建议，不写入）？
6. Memory 默认 scope 是否用 `project`，还是 `both`？
7. Memory 自动召回在 Phase 3 是否默认 lexical 开启（cap 1），还是完全关闭？
8. Memory judge 是否在 Phase 3 实现，还是 Phase 4？
9. Docs 是否需要在 docs worktree 内追加文档路径 ACL，还是继续使用 docs agent 的 permissions 和 tool hook？
10. Memory 项目 store 是否需要在 `.omo/memory` 外层再加一个 `.gitignore`，还是只依赖产品 `.gitignore`？
11. DAG definition 是否允许在 `.omo/dag` 存完整 prompt（resume/retry 需要），还是只存 digest 并要求 main 重新提交？
12. DAG 的并行是否显式受 `limits.maxParallelTasks` 约束，还是由 DAG resident cap 约束？

### 14.3 待验证的宿主事实

1. `session.create` 的 child 是否支持多个 DAG 节点并行；`limits.maxParallelTasks` 是否实际生效。
2. `session.resume` 在 child 完成后是否可靠。
3. `worktree.create` 对多个并发节点是否稳定。
4. `ctx.permission.assert` 对 docs 的 edit 资源 glob 是否按预期匹配。
5. Memory 自动召回“用户消息”注入是否能用 `session.synthetic` 或宿主 hook 实现。

这些事实在 P3.1/P3.2/P3.3/P3.4 的第一个 spike 中验证；未验证前不写正式实现。

## 15. 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| WriteScope 过期/跨项目/worktree 逃逸 | 非计划写入失去边界 | scope 绑定 run/parent/worktree/TTL；child permissions + tool hook + shell guard；负例测试 |
| WriteScope 子会话扩权 | 越权写 | 只允许 main 创建；child 只能消费 |
| DAG WAL 半写 | 恢复失败 | run lock + atomic rename + replay |
| DAG 自动重投循环 | 资源浪费 | execAttempt 3 上限 |
| DAG 完成被当成功 | 假成功 | 明确不是成功；main 验证 |
| Memory secret 漏检 | 隐私 | 扫描 + 拒绝 + redact |
| Memory dirty/冲突 | 写失败 | 拒绝写、保留 worktree |
| Memory 召回注入 | injection | 参考 header + gate |
| Docs 权限匹配偏差 | 写源码 | permissions + hook 双层 |
| Team（Phase 4）邮箱确认依赖 context | 重复/丢失 | reservation + context 校验 + 重投 |
| TUI（Phase 4）API 变化 | 视图失效 | 先做 2.4.2 `route`/`ui.Slot` spike |
| 子系统复杂度 | 维护成本 | 单一写者 + WAL + 状态机 |

## 16. 结论

Phase 3 设计没有推翻 1.1 的架构和 Phase 1/2 的边界。2026-12-01 用户确认后，Phase 3 范围锁定为 DAG、Memory、Docs 和 WriteScope；Team 与 TUI 推迟到 Phase 4。所有有意的差异集中在：

1. 存储放到项目 `.omo`，而不是全局。
2. 默认关闭，而不是默认开启。
3. 规模收紧，而不是放大。
4. 召回默认确定性，而不是默认 LLM judge。
5. docs 用独立 agent，而不是 writing category。
6. 非计划写入使用 per-worktree WriteScope，而不是 plan gate；worktree 是运行时边界，不做任意子路径 ACL。
7. TUI 只读且推迟到 Phase 4。

Phase 3 按 P3.0、WriteScope、Memory、DAG、Docs、全量回归执行；Team 和 TUI 不阻塞 Phase 3。
