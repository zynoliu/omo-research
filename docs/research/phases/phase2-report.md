# Phase 2 Report

## 结论

**PASS。三次 gate review 与 review-recheck 复验均未发现代码 blocker；最终 merge、P0/P1、envHash、QA browser 宿主工具面和 W8 TUI 真实宿主加载均已补证。** 第一次 gate review 判定 BLOCK，指出 `plan_item_update done` 未绑定 succeeded task、gate 5 在合并后未清理且无快照时仍 PASS、W5/W6 真实宿主覆盖被夸大、报告路径缺失。前两项已修复并补测试，报告路径已补齐；后续 gate review 与 review-recheck 见 `phase2-recheck-report.md`。

## 范围与基线

- 目标包：`packages/omo-v2`。
- 宿主：OpenCode `v2.4.2`，Bun `1.4.4`，macOS arm64。
- 设计基线：`opencode-v2-design-1.0.md`，Revision 1.1；交接：`phase2-handoff.md`。
- 工作方式：隔离 `OPENCODE_CONFIG_DIR`、临时项目、真实 server/session；不修改用户真实配置或 session，不创建 git commit。
- Phase 1 基线：91 pass；Phase 2 最终：146 pass / 537 expect / 19 files。

## Workstream 状态

| Workstream | 状态 | 核心结果 | 证据 |
|---|---|---|---|
| W0 基线 | PASS | 91 单测、leaf symlink、no-false-success 正反例；最终代码的 executor write-hook 仍拒绝控制面 symlink | `phase2-evidence/w0-baseline/`、`phase2-evidence/w0-write-hook/` |
| W1 Task 终态 | PASS | child succeeded 只到 waiting；main-only task_complete/task_fail；succeeded 绑定同 task PASS evidence、artifact、exit 0 | `phase2-evidence/w1-terminal/` |
| W2 Quick 声明 | PASS | `/quick --files` 在声明层拒绝 canonical 控制面 alias；写入 hook 仍是第二层 | `phase2-evidence/w2-quick/` |
| W3 Worktree | PASS | host worktree、child move、隔离、dirty snapshot、server merge、clean removal、两任务隔离 | `phase2-evidence/w3-worktree/` |
| W4 五道门 | PASS | 门 1-5、真实 QA 记录、独立 replay worktree、sandbox 禁网、临时命令拒绝 | `phase2-evidence/w4-gates/` |
| W5 Review 角色 | PASS（范围有界） | 五个角色注册与工具面、`/review` 真正只读并写报告；真实宿主只覆盖 code-reviewer，另外三个角色只有单测 | `phase2-evidence/w5-review/` |
| W6 Recovery | PASS | running/waiting/spawning/终态、busy/idle/missing 矩阵、反向 orphan、worktree 快照；真实 SIGKILL 重启矩阵覆盖 running/idle、waiting、spawning recent/old、missing、terminal、child-succeeded、reverse orphan | `phase2-evidence/w6-recovery/`、`phase2-evidence/w6-matrix/` |
| W7 Observability | PASS | 结构化 JSONL（含 `ts`、tokens 支持）、prompt/secret 脱敏、六方法 RPC、真实宿主 RPC 调用 | `phase2-evidence/w7-observability/` |
| W8 Plan Interview | PASS | 七问访谈、稳定 planHash、草稿计划、批准前 execute 拒绝；真实 TUI `/plan-form` 打开七问并写出计划，取消不新增文件 | `phase2-evidence/w8-plan-interview/`、`phase2-evidence/review-recheck-8/tui-real/` |
| QA browser | PASS | `qa_browser` 进入真实 qa `toolsBefore`/`toolsAfter`；handler + WebKit 页面通过 | `phase2-evidence/review-recheck-8/qa-browser-host/result.json` |
| Final regression | PASS | 146 pass / 0 fail / 537 expect；no-false-success empty/fail/pass；leaf 新声明拒绝；write-hook 二次层拒绝 | `phase2-evidence/review-recheck-8/tui-real/full-tests.txt`、`phase2-evidence/w0-write-hook/` |

## 验收

| 验收项 | 状态 | 证据 |
|---|---|---|
| A-09 Task 完成 | PASS | W1：executor task -> waiting -> ledger PASS -> task_complete -> succeeded；失败路径 task_fail -> failed；no-false-success exit 0 |
| A-15 Worktree | PASS | W3：隔离、worktree artifact、dirty snapshot、merge、clean removal；两任务同文件不污染 |
| A-16 五道门 | PASS | W4：门 3/4 真实 surface/artifact；门 5；gate_status PASS；plan_item_update done；失败 replay 整体 FAIL |
| A-17 Review | PASS（code-reviewer 真实宿主；另外三角色单测） | W5：`/review` main 保持只读，code-reviewer 任务 waiting，报告 `.omo/artifacts/reviews/*.md`；plan-consultant/plan-reviewer/gate 未跑真实模型 |
| A-24 Gate replay | PASS | W4：只接受 ledgerID/commandIndex，独立 worktree，禁网，输出与 exit 落 replay record；临时命令拒绝 |
| Recovery 不假成功 | PASS | W6：真实 SIGKILL 后 task 仍 running/keep busy，不写 succeeded；child 不变，extra task 0；dirty worktree 快照保留 |
| Recovery 反向 orphan | PASS（单测） | W6：项目内 child 无 TaskRecord 时创建 `orphan:true` waiting；跨项目 child 跳过 |
| Observability | PASS | W7：30 行日志，8 条 rpc.call，六方法注册，promptLeak=false；单测 secret/prompt 脱敏 |
| Plan interview | PASS | W8：七问、planHash 与 session 一致、批准前 `E_PLAN_NOT_APPROVED`、批准后 execute 成功 |
| Quick 控制面 | PASS | W2 + final leaf：leaf symlink 在声明层返回 `E_CONFIG_INVALID`，`.omo/tasks/pwn.json` 不存在 |
| Phase 1 边界 | PASS | 134 单测覆盖 control path、symlink、shell、category、artifact、main edit deny、no-false-success |

## Phase 2 退出标准

| 1.1 退出标准 | 状态 | 证据 |
|---|---|---|
| 1 A-09 终态 | PASS | W1 |
| 2 A-15 worktree | PASS | W3 |
| 3 A-16 五道门 | PASS | W4 |
| 4 A-24 gate replay | PASS | W4 |
| 5 A-17 review | PASS | W5 角色、工具面和只读证据；QA browser 的 `qa_browser` 已进入真实宿主工具面 |
| 6 Recovery 完整矩阵 | PASS | W6 busy 真实宿主 + W6 matrix 真实 SIGKILL/重启矩阵 + 单测 |
| 7 Observability | PASS | W7 |
| 8 Phase 1 回归 91+ | PASS | final 146 pass / 537 expect |
| 9 Quick 声明层 | PASS | W2 + final leaf |
| 10 文档和 smoke | PASS | README、commands、W5/W7 plugin load；W8 `/plan-form` 已在真实 OpenCode 2.4.2 TUI 打开并写计划 |

## 测试历史

| 阶段 | pass | fail | expect | files |
|---|---:|---:|---:|---:|
| W0 baseline | 91 | 0 | 258 | 9 |
| W1 terminal | 98 | 0 | 285 | 10 |
| W2 quick | 102 | 0 | 293 | 10 |
| W3 worktree | 111 | 0 | 330 | 11 |
| W4 gates | 117 | 0 | 351 | 12 |
| W5 review roles | 121 | 0 | 396 | 13 |
| W6 recovery | 126 | 0 | 435 | 14 |
| W7 observability | 129 | 0 | 463 | 15 |
| W8 plan interview | 132 | 0 | 477 | 16 |
| Gate fixes | 133 | 0 | 479 | 16 |
| Audit gaps | 134 | 0 | 484 | 16 |

W8 真实 TUI 后的最终全量测试见 `phase2-evidence/review-recheck-8/tui-real/full-tests.txt`：**146 pass / 0 fail / 537 expect / 19 files**。`final-regression/audit-exits.txt`：empty 1, fail 1, pass 0（pass 现在带 succeeded task fixture）。`final-regression/leaf-final/result.json`：`E_CONFIG_INVALID`、`pwnExists:false`、`pass:true`。`w0-write-hook/result.json`：executor write 被拒，`pwnExists:false`、`pass:true`。

## 关键真实宿主证据

- **W1**：task succeeded 绑定 `ledger_mx2rutn669f03300f0f3`；失败 task 保留 error/attempt；no-false-success 两路径 exit 0。
- **W3**：task `task_mx2t62px694f4aa1d2b4`，worktree 隔离，dirty snapshot `?? wt-proof.txt`，merge commit，clean removal；两任务同文件不污染。
- **W4**：task `task_mx2trtn72d68f1300c34`，ledger `ledger_mx2ts0u389a500c5bdbf`，manual/adversarial gate 记录引用 worktree artifact，replay exit 0，plan item done。
- **W5**：`/review` main mode review，写 `review-report.md`，写文件被拒，产品文件不变；code-reviewer `task_mx2tzhyy44125aac5d02` 报告落盘。
- **W6**：真实 SIGKILL 后新 pid 重启，task `task_mx2ujpyq2592a00721e8` 仍 running，recovery `keep/child_busy`，child 不变，worktree dirty snapshot 保留，extra task 0。
- **W7**：六 RPC 全部返回；status waiting=1；plan/boulder null；mode main -> plan -> main；rpcCalls=8，registered 六方法，structured=true，promptLeak=false。
- **W8**：真实 OpenCode 2.4.2 TUI `/plan-form` 打开 `Plan interview 1/7`，七问提交写出 `ship-the-tui-form-daa224ed4ac5.md`，planHash `e93b9f78...`；取消前后计划数均为 2。证据见 `phase2-evidence/review-recheck-8/tui-real/`。

## 未验证项与限制

- review-recheck-2 的五角色已有真实子会话；模型对话在 review-recheck-8 因配额失败，不能作为全量真实模型证据。
- qa 的 `qa_browser` 在真实宿主 `toolsBefore`/`toolsAfter` 中可见；内建 `browser` 名被占用，保留了原始 handler 兼容。
- W6 busy 分支由 `w6-recovery` 真实 kill 覆盖；`w6-matrix` 真实 kill/restart 覆盖 running/idle、waiting、spawning recent/old、missing、terminal、child-succeeded、reverse orphan。stale lease 仍只有单测。
- reverse orphan 已在 review-recheck 真实宿主删除 TaskRecord 后重启通过。
- stale lease 的 10 分钟真实场景只有 `recoverBoulders` 单测。
- 最终 merge 已在 `review-recheck-8/final-merge-receipt/result.json` 用 receipt、五门、replay、review 和真实 `worktree_merge` 重跑通过；旧 `final-merge-2` 仅作历史记录。
- W7 的 plan/boulder 非空输出、RPC 错误映射仍未真实覆盖；RPC events 已在 review-recheck/rpc-events 返回真实 TaskEvent。
- W8 已在真实 OpenCode 2.4.2 TUI 通过：`/plan-form` 打开 `Plan interview 1/7`，七问提交写出 `ship-the-tui-form-daa224ed4ac5.md`，取消路径不新增计划。证据见 `review-recheck-8/tui-real/`；main 在 plan 模式仍可手工写计划文件，approval gate 仍生效。
- `tokens` 字段没有宿主 usage 数据源，日志不伪造。
- 未创建 git commit，未发布 npm，未实现 team/DAG/memory。

## 清理

最终清理在 `final-regression/cleanup.json`：删除全部 Phase 2 临时 env、test session、test worktree；无 server 进程；唯一保留的 session 是用户 `System ready check`。固定 OpenCode 源码 checkout 只作为只读参考保留。

## 第二次 Gate Review

第二次 reviewer verdict：**PASS，0 blockers**。报告：`.omo/evidence/phase2-gate-review.md`。复现的最终回归：133 pass / 0 fail / 479 expect / 16 files；audit empty=1, fail=1, pass=0；leaf pass=true；cleanup 无 server/worktree。

Reviewer 的非阻塞 notes：gate cleanup 从 item 的最新 ledger 取 task，后加无 taskID 的 PASS 仍可能绕过 worktree 检查；gate 单测覆盖 `.dirty` 但未覆盖 `.pre-merge`/receipt 分支；`gates.ts` 有一处冗余赋值；部分模块超过 250 pure LOC。W8 当时没有独立 UI 表单，已由本轮真实 TUI `/plan-form` 关闭。

## 第三次 Gate Review（audit-gap）

第三次 reviewer verdict：**PASS，0 blockers**。报告：`.omo/evidence/phase2-audit-gap-gate-review.md`。确认 `plan-reviewer` one-shot、`ts`/tokens、orphan metadata scoping、报告同步；`bun test` 134 pass / 0 fail / 484 expect / 16 files。非阻塞 note：没有 metadata-less child 不被收养的负例单测；one-shot guards 有重复代码。

## 第一次 Gate Review 与修复

第一次 reviewer verdict：**BLOCK**。已修复：

1. `plan_item_update done` 现在要求 evidence 的 taskID 对应一个 `succeeded` TaskRecord，且 `task.evidenceID === ledgerID`；`test/no-false-success.ts` 增加同一交叉检查，W0 pass fixture 现在是 succeeded task。测试见 `final-regression/gate-worktree-tests.txt`、`final-regression/unit-tests-final.txt`。
2. gate 5 现在要求 `worktreeRemovedAt` 或 `.dirty`/`.pre-merge` 快照；快照默认后缀改为 `.dirty`，不再与 merge receipt `<taskID>.json` 冲突。新增单测 `a merged worktree needs a cleanup receipt or a dirty snapshot`。
3. `phase2-report.md` 和 `phase2-delta.md` 已放到 `.omo/ulw-research/20261129-v2-pre-design/phase2/`。
4. W5/W6 的表述改为真实范围，不再把三角色或完整 recovery 矩阵宣称为真实宿主验证。

W8 已闭合；模型 provider 配额使 review-recheck-8 的 QA 模型对话失败，但 QA browser 宿主暴露和 handler/WebKit 分别有证据，属于非阻塞环境限制。Phase 2 最终状态为 PASS，详见 `phase2-recheck-report.md`。
