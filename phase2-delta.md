# Phase 2 Delta against Design Revision 1.1

设计基线：`opencode-v2-design-1.0.md`（Revision 1.1）。本文只记录实现与 1.1 的差异，不改写设计正文。

## 1. 已实现且与 1.1 对齐

| 设计 | 实现 |
|---|---|
| 14.1 插件启动 | `setup` 顺序加载配置、agents、tools、commands、hooks，最后恢复；RPC 注册在 tools/commands 之后 |
| 14.2 `/plan` | 显式命令，plan 模式，权限只到 planDir；计划文件与 progress sidecar 分离 |
| 14.3 `/execute` | ApprovalRecord hash 校验、boulder lease、bootEpoch、continuation |
| 14.4 Task spawn | 默认 `SessionTaskAdapter`，`session.create({parentID})` + `session.prompt({resume:true})`，child 结束只到 waiting，main 才能 task_complete |
| 14.5 Review | `/review` 只读，code-reviewer 报告 artifact；plan-consultant/plan-reviewer/qa/gate 角色注册 |
| 14.6 恢复 | running/waiting/spawning/终态扫描，missing/lost/waiting 矩阵，反向 orphan，worktree 快照 |
| 15 Task 状态 | spawning/running/waiting/succeeded/failed/cancelled/lost，main-only 终态 |
| 16.5 RPC | id `omo-v2`，status/tasks/task/plan/boulder/mode |
| 21 可观测性 | at/time、level、event、sessionID、taskID、agent、category、tool、status、durationMs、errorCode，本地 JSONL |
| 41.1 角色矩阵 | 五角色只读或受限，reviewer 不继承执行写权限，深度 1 |
| 41.5 Gate replay | 只接受 ledgerID/commandIndex，干净 worktree，sandbox-exec 禁网，捕获输出 |
| 49.1 Phase 2 | worktree、五门、恢复、observability、评审角色、计划访谈 |

## 2. 有意差异

| 差异 | 1.1 的写法 | 当前实现 | 原因 / 影响 |
|---|---|---|---|
| `/review` 启动时机 | main 收集 diff 后依次调用 code-reviewer、qa-executor、gate-reviewer | 命令进入 review 后立即 spawn code-reviewer；qa/gate 可作为独立角色或 `/review` 后续任务使用 | 让报告 artifact 尽早落盘；main 仍负责汇总。qa/gate 没有强制串行编排 |
| `reviewPermissions` | Phase 1 沿用 plan 的 planDir 写白名单 | 改为 `basePermissions`，review 模式没有任何 edit allow | Phase 1 遗留缺陷，W5 必须真正只读 |
| merge 前的 review report | 设计要求 review 和 gate | plan task 的 `worktree_merge` 额外要求 `.omo/artifacts/reviews` 有非空报告 | 强制 code review 留痕；报告未绑定到具体 task，任意非空报告即可满足 |
| recovery busy 分支 | 14.6 写 busy/outcome running `keep waiting` | 记录保持 `running`，action `keep`，reason `child_busy` | W6 真实宿主 child 在 server SIGKILL 后仍 busy；保持 running 才能继续观察，不假成功。与“keep waiting”的文字顺序相反 |
| recovery worktree | 14.6 说 mark lost 时 snapshot worktree | 所有带 worktree 的活跃/终态任务在 reconciliation 时都写 `.recovery` 快照 | 确保 restart 前后 dirty/untracked 状态可审计；对终态任务会重复写快照 |
| orphan 范围 | reverse scan child sessions without TaskRecord | 只采纳 parent session 属于当前 canonical project 的 child | 第一次实现发现 `session.list()` 返回全机所有项目；跨项目采纳会污染任务面，W6 已修 |
| plan 访谈 | 14.2 是 main 与用户对话后 main 写计划 | `/plan` 写七问状态；`plan_interview` 工具写 JSON frontmatter 草稿并计算 hash | 七问可审计、可测试；`currentState` 设计里没有独立字段，折叠进 objective 和 item description |
| RPC events | 16.5 有 `events: { changed }` | 只注册六个方法，`events: {}` | 事件目前只写日志和 TaskEvent；TUI/CLI 的 RPC 事件订阅尚未实现 |
| observability tokens | 21.1 字段列表包含 tokens | logger 支持调用方传入，但当前 task 日志没有 usage/tokens 数据源 | 需要宿主 usage 接入；不伪造 token 数 |
| QA browser | 41.1 qa-executor 可跑 test/browser | qa 的 `qa_browser` handler 已接入，WebKit 页面通过；真实宿主 `toolsBefore`/`toolsAfter` 均列出 `qa_browser` | 内建 `browser` 名被占用，宿主可见名改为 `qa_browser` |
| gate 角色 | gate-reviewer 只走 gate replay | gate 拥有 read/gate_replay/gate_status/review_report，没有 shell | 与“仅 gate-replay”一致；review_report 用于写 gate 报告 |
| 计划文件格式 | 1.1 示例是 YAML frontmatter | 访谈工具写 JSON frontmatter，解析器两者都支持 | JSON 避免 YAML 字符串转义和 hash 稳定性的歧义 |
| Task terminal evidence | 1.1 要求 ledger PASS | 额外要求 artifactSummaries 64-hex sha256、非零 bytes、至少一条 exit 0 命令 | W1 的 no-false-success 强化，属于 Phase 2 对 1.1 的收紧 |
| worktree_merge 前置 | 1.1 只写 review 和 gate | 额外要求 task_complete 已绑定 PASS evidence，plan task 还要 gate3/4 PASS 和 review report | W3/W4/W5 的收紧；W3/W4 真实宿主证据早于 review report 前置 |
| `latestReviewReport` | 1.1 无 | 取 reviews 目录最新非空 md，不校验 taskID | 避免把报告内容当结构化关联；代价是可能引用旧报告 |

## 3. 未实现或未验证

- 独立 UI 表单：`/plan-form` 已在 OpenCode 2.4.2 真实 TUI 打开并写出计划，证据见 `review-recheck-8/tui-real/`。
- qa 的 browser 真实宿主 surface：`qa_browser` 已进入 qa `toolsBefore`/`toolsAfter`；原始 `browser` handler 保留兼容。
- gate、plan-consultant、plan-reviewer 的真实模型行为：只做了角色注册、工具面和单测。
- RPC 的 `plan`/`boulder` 非空输出、RPC 错误映射、RPC events。
- recovery 的 missing/terminal/idle 分支只有 fake session 单测；真实 kill 落在 busy 分支。
- 反向 orphan 的真实宿主删除 TaskRecord 场景；只有单测。
- stale lease 的真实 10 分钟场景；只有 `recoverBoulders` 单测。
- plan task 最终 merge 已在 `review-recheck-8/final-merge-receipt/result.json` 用 receipt、五门、replay、review 和真实 `worktree_merge` 重跑通过；旧 `final-merge-2` 仅作历史记录。
- W8 `omo-v2/tui` 真实 TUI 加载和 `/plan-form` 已验证；QA browser 也已补证。Phase 2 PASS。
- 没有 git commit；没有发布 npm；没有团队、DAG、memory。

## 4. 第一次 Gate Review 后的收紧

| 收紧 | 原因 | 实现 |
|---|---|---|
| `plan_item_update done` 必须绑定 succeeded task | 防止 PASS ledger + gates 但 task 仍 waiting 的假完成 | `src/tools.ts` 检查 evidence.taskID 对应 TaskRecord.status=succeeded 且 task.evidenceID=ledgerID；`test/no-false-success.ts` 做同一交叉检查 |
| gate 5 必须有 cleanup receipt 或 dirty snapshot | 合并后 worktree 仍存在且无快照时不能自动 PASS | `src/gates.ts` 要求 `worktreeRemovedAt` 或 `.dirty`/`.pre-merge` 快照；缺失即 FAIL |
| dirty snapshot 不与 merge receipt 冲突 | 默认 `<taskID>.json` 同时被 snapshot 和 merge receipt 使用，会误判 | `snapshotWorktree` 默认后缀改为 `.dirty`；merge receipt 仍是 `<taskID>.json` |
| Gate 5 测试 | 防止回归 | `a merged worktree needs a cleanup receipt or a dirty snapshot` |
| 报告路径 | Handoff §7 要求 phase2 目录 | `phase2-report.md`、`phase2-delta.md` 同时放入 `.omo/ulw-research/20261129-v2-pre-design/phase2/` |

这些收紧不改变 Phase 2 的产品方向，只补上第一次 gate review 指出的 A-09 和 A-16 漏洞。

## 5. 后续审计加固

| 加固 | 当前实现 | 证据 |
|---|---|---|
| W0 第二层 write hook | 最终代码用正常 quick 声明 + executor 写 `linkfile -> .omo/tasks/pwn.json`，child context 返回 `E_PERMISSION_DENIED`，pwn 不存在 | `phase2-evidence/w0-write-hook/` |
| W6 真实恢复矩阵 | SIGKILL/restart 后真实覆盖 running/idle、waiting、spawning recent/old、missing、terminal、child-succeeded、reverse orphan；无新 task，无 running-as-success | `phase2-evidence/w6-matrix/` |
| W5 plan-reviewer one-shot | `sendTask` 和 `resumeTask` 对 plan-reviewer 硬拒绝；单测覆盖 | `test/unit/roles.test.ts` |
| W7 ts/tokens | 日志增加 `ts`，task transition 在 host 提供 usage 时写 `tokens {input,output}`；logger 单测覆盖；prompt/token 脱敏不回归 | `src/log.ts`、`src/task.ts`、`test/unit/observability.test.ts` |
| 全量回归 | audit-gap 后 134 pass / 0 fail / 484 expect / 16 files | `phase2-evidence/audit-gaps/full-tests-2.txt` |

## 6. 风险状态

| 1.1 风险 | 当前状态 |
|---|---|
| 公开 child session 回执 | 默认 SessionTaskAdapter，W1/W3/W6 真实宿主通过 |
| 控制面文件可写 | symlink、leaf、quick 声明、write hook 多层，W2/W0/final leaf 通过 |
| shell 写参数 | argv guard 和 gate replay 禁网，unit/W4 |
| storage 全局 | 未使用全局 storage 作为项目权威 |
| plan 模式权限 | review 已收紧；plan 仍允许 planDir 写，符合设计 |
| worktree + child session | W3/W6 真实宿主通过；最终 merge report 前置未重跑真实宿主 |
| prompt injection | prompt/secret 日志脱敏；模型侧仍依赖权限硬边界 |
| team/DAG/memory | 仍属 Phase 3，不在本次 |
