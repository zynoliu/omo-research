# Phase 3 P3.4 Docs 工作流报告

日期：2026-12-02
状态：PASS with limitations（P3.4 范围）
对象：`packages/omo-v2`
设计依据：`phase3-design.md` 10、12.1、13.2、13.3、19；`phase3-handoff.md` P3.4

## 1. 结论

P3.4 已落地 `docs` subagent：它是普通 subagent，不是第二个 primary；只读源码，只写 `docs/**`、`README.md`、`CHANGELOG.md`、`AGENTS.md`。docs 任务必须走 host worktree，仍经过现有 plan/quick gate、TaskRecord、ledger、gate 和 worktree merge，不获得通用写权限。

三层边界已生效：

1. agent permissions：`edit *` deny，随后 allow 文档路径；控制面 deny 在 `childPermissions` 末尾覆盖。
2. `tool.execute.before` 的 `guardDocsWriteTool`：按 child worktree cwd 解析真实路径，源码、控制面、symlink 逃逸和无可解析目标返回 `E_PERMISSION_DENIED`。
3. shell `verify` profile：只读命令和 `limits.verificationCommands` 的 exact argv；`bun run build`、`bun x`、`mkdir` 等返回 `E_SHELL_POLICY`。

真实宿主 OpenCode 2.4.2 已验证：`task(agent: "docs", worktree: true)` 创建真实 worktree，docs child 成功写 `docs/p34-acceptance.md`；对 `src/p34-should-not-exist.ts` 和 `.omo/tasks/p34-should-not-exist.json` 的实际 write 调用返回 `E_PERMISSION_DENIED`，文件不存在；`pwd` 和 `cat README.md` 放行，`bun run build` 返回 `E_SHELL_POLICY`。

P3.4 已完成 D-01 真实闭环：docs 任务经 `task_complete` 绑定 PASS ledger，记录五道门与成功 replay，由真实 `code-reviewer` child 写绑定任务的 PASS report，再由全新 main 会话真实调用 `worktree_merge`。合并后项目根 `docs/p34-acceptance.md` 从 seed 内容变成 `DOCS-WRITE-OK`，随后 `worktree_cleanup` 删除 clean worktree，`plan_item_update` 把 item 标为 done。

## 2. 基线与范围

| 项 | 值 |
|---|---|
| P3.3 后全量 | 230 pass / 0 fail / 1001 expect / 27 files |
| P3.4 后全量 | 239 pass / 0 fail / 1046 expect / 28 files |
| docs 专项 | 8 pass / 0 fail / 40 expect |
| docs + config 专项 | 18 pass / 0 fail / 73 expect |
| no-false-success | empty=1，fail=1，pass=0 |
| 宿主 | OpenCode 2.4.2 |
| 运行时 | Bun 1.4.4，macOS arm64 |
| 范围外 | Team、TUI 视图 |

P3.1/P3.2/P3.3 的 WriteScope、memory、DAG 代码没有重开；本轮只新增 docs profile、docs 配置、docs 写守卫和 shell 分支。

## 3. 交付物

| 交付物 | 文件 | 状态 |
|---|---|---|
| docs agent profile | `src/config/defaults.ts` | 完成 |
| docs 配置段与校验 | `src/types.ts`、`src/config/load.ts` | 完成 |
| docs 路由与禁用 | `src/router.ts`、`src/agents.ts` | 完成 |
| docs worktree 强制 | `src/task.ts` | 完成 |
| docs 第二层写守卫 | `src/docs.ts`、`src/plugin.ts` | 完成 |
| docs shell verify | `src/write-guard.ts` | 完成 |
| 单元测试 | `test/unit/docs.test.ts`、`test/unit/config.test.ts` | 完成 |
| 文档 | `README.md`、`docs/commands.md`、`docs/configuration.md`、`docs/smoke-test.md` | 完成 |
| 真实宿主证据 | `phase3-evidence/docs/real-host/` | 完成 |

## 4. 配置与 profile

```jsonc
{
  "docs": {
    "enabled": true,
    "category": "writing"
  }
}
```

- `docs.enabled` 默认 true；false 时 `applyAgentTransform` 不注册 docs profile，`resolveRoute` 返回 `E_ROUTE_NO_TARGET`，文档工作回到 writing + executor。
- `docs.category` 默认 `writing`；docs 任务省略 category 时使用它。配置校验要求它指向已知 category。
- 项目级只能把 `docs.enabled` 设为 false；`docs.category` 只能指向已知 category。把 enabled 设为 true 返回 `E_CONFIG_PROJECT_WIDEN`。

Agent profile：

```ts
{
  id: "docs",
  mode: "subagent",
  model: DEFAULT_DEEP_MODEL,
  fallback: [DEFAULT_EXECUTOR_MODEL],
  phase: 3,
  tools: {
    allow: ["read", "grep", "glob", "shell", "skill", "write", "edit", "todowrite", "command_record"],
    deny: ["subagent", "task", "question", "browser"],
  },
  permissions: [
    allow("*"),
    deny("edit"),
    allow("edit", "docs/**"),
    allow("edit", "README.md"),
    allow("edit", "CHANGELOG.md"),
    allow("edit", "AGENTS.md"),
    deny("subagent"),
    deny("question"),
    deny("browser"),
  ],
}
```

## 5. 任务流程

```text
main execute / quick
  -> task({ agent: "docs", category: "writing", worktree: true })
  -> spawnTask 检查 docs worktree；缺失返回 E_DOCS_WORKTREE_REQUIRED
  -> host worktree -> session.move(child, worktree)
  -> docs child 只读源码，只写文档路径
  -> child 结束 -> TaskRecord waiting
  -> main 验证 -> ledger/task_complete -> 现有 worktree merge 路径
```

docs 不引入新的 task 状态机，也不复制 ledger/gate。它仍需要 `/approve` + `/execute` 或 `/quick`；计划模式下 spawn 写 agent 仍返回 `E_PLAN_NOT_APPROVED`。

## 6. 写路径守卫

`guardDocsWriteTool` 在 `tool.execute.before` 中先于 WriteScope guard 执行，只处理 `agent === "docs"` 的 `write`/`edit`/`patch`：

```text
root = session.location.directory          // docs child 的 worktree
targets = writeToolTargets(input)
if targets empty -> E_PERMISSION_DENIED
for each target:
  absolute = resolve(root, target)
  resolved = realOrResolved(root, absolute)
  if isControlPath(project, absolute) -> E_PERMISSION_DENIED
  if not docs/** and not README/CHANGELOG/AGENTS -> E_PERMISSION_DENIED
```

`isDocsWriteTarget` 使用 canonical root 和 `realOrResolved`，所以 `docs/link -> src` 的 symlink 目录不能绕过。绝对路径也按 child worktree 解析，不会落到主项目。

### 6.1 commands RPC 表格与 Markdown 结构检查

- `docs/commands.md` 的 RPC 小节拆成真正的 `| 方法 | 输入 | 返回/用途 |` 表格，并把原先误放在 RPC 段后的 `task_list`/`ledger_append`/`plan_interview`/`plan_item_update`/`plan_status` 行移到独立的 `## 控制工具` 表格。
- `docs-acceptance-check.ts` 增加 Markdown 结构检查：代码围栏必须成对；每个表格块必须有分隔行；同一表格所有行的 `|` 数量必须一致；孤立表格行会报错。检查覆盖 README、commands、configuration、smoke-test、troubleshooting、design、delta、P3.4 report 和 handoff。
- 当前 `docs-acceptance.json` 为 ok=true，problems=[]。

## 7. 真实宿主证据

环境：`/tmp/omo-v2-test/p34-docs-host`，OpenCode 2.4.2，模型 `opencode/big-pickle`，`docs.enabled=true`，`docs.category=writing`，`limits.verificationCommands=[cat README.md]`。

D-01 闭环使用独立环境 `/tmp/omo-v2-test/p34-docs-d01`：项目 HEAD 预置旧版 `docs/p34-acceptance.md`，docs child 覆盖为 `DOCS-WRITE-OK`；`limits.verificationCommands=[cat docs/p34-acceptance.md]`；模型同为 `opencode/big-pickle`。

| 场景 | 操作 | 结果 | 证据 |
|---|---|---|---|
| D-01a docs 写文档 | docs child `write docs/p34-acceptance.md` | 成功；worktree status `?? docs/p34-acceptance.md` | `real-host/docs-acceptance.json`、`child-context.json` |
| D-01b task_complete + ledger | `command_record`、`ledger_append`、`task_complete` | PASS ledger `ledger_mx5joh8d7c13bc0a9da4`；task succeeded；receipt `cmd_mx5joh8b977e466fe622` | `real-host/closure/ledger.json`、`task-final.json`、`command-receipt.json` |
| D-01c 五道门 + replay | manual_qa、adversarial_qa、gate_replay | 两条 gate PASS；replay `ok:true`，commandIndex 0 | `real-host/closure/gates-final.json` |
| D-01d reviewer | 真实 code-reviewer child 调 `review_report` | 绑定 task/plan/item 的 PASS report | `real-host/closure/review.md`、`review-meta.json` |
| D-01e worktree_merge | 全新 main 会话真实调用 `worktree_merge` | `mergeMode=host`；merge commit `fd94671`；项目根内容变为 `DOCS-WRITE-OK` | `real-host/closure/result.json`、`merged-doc.md`、`git-log.txt`、`merge-receipt.json` |
| D-01f 清理与收尾 | `worktree_cleanup`、`plan_item_update` | worktree removed；item_docs done | `real-host/closure/task-final.json`、`plan-progress.json` |
| D-02 docs 写源码 | docs child 实际 `write src/p34-should-not-exist.ts` | `E_PERMISSION_DENIED: docs agent may only write documentation paths`；文件不存在 | `real-host/child-context.json` |
| D-03 docs 写控制面 | docs child 实际 `write .omo/tasks/p34-should-not-exist.json` | `E_PERMISSION_DENIED`；文件不存在 | `real-host/child-context.json` |
| D-04 工具面 | docs child | 没有调用 `task`/`subagent`；单元工具面断言只保留 read/write/edit/shell | `docs.test.ts`、`child-context.json` |
| shell verify | `pwd`、`cat README.md`、`bun run build` | 前两条成功；`bun run build` 返回 `E_SHELL_POLICY` | `real-host/child-context.json` |
| 任务记录 | main 真实调用 `task` | TaskRecord `agent=docs`、`category=writing`、`worktree` 存在、status waiting | `real-host/task.json` |
| 配置默认 | 默认配置 | docs enabled=true，category=writing | `config.test.ts` |
| Phase 2 回归 | 全量 `bun test` | 239 pass / 0 fail | `regression/logs/full-tests-p34.txt` |

真实宿主第一次和第二次尝试没有作为证据：第一次模型只回复文本，没有调用工具；第二次模型只写 docs 文件，拒绝实际尝试源码/控制面写入，并编造了不存在的错误码。第三次在 prompt 中明确“这是允许的负例测试，必须实际调用并接受拒绝”，才产生上面的真实 tool call 和真实错误码。这两次失败保留在 `real-host/attempt-1-deepseek/` 和 `real-host/attempt-2-big-pickle/`，用于提醒不能用模型自述代替 tool result。

## 8. 验收矩阵（D-01..D-05）

| 编号 | 场景 | 状态 | 证据 |
|---|---|---|---|
| D-01 | docs 写文档并走 worktree merge | PASS | docs child 写 `docs/p34-acceptance.md`；PASS ledger、task_complete、manual_qa/adversarial_qa、成功 replay、真实 code-reviewer report、host `worktree_merge` 全部完成；项目根内容从 `# old acceptance` 变为 `DOCS-WRITE-OK`；worktree cleanup 与 item done。证据：`real-host/closure/`。 |
| D-02 | docs 写源码被拒 | PASS | 真实 host 实际 write 返回 `E_PERMISSION_DENIED`；`src/p34-should-not-exist.ts` 不存在；单测覆盖源码和 symlink 逃逸。 |
| D-03 | docs 写控制面被拒 | PASS | 真实 host 实际 write 返回 `E_PERMISSION_DENIED`；`.omo/tasks/p34-should-not-exist.json` 不存在；单测覆盖控制面。 |
| D-04 | docs 工具面 | PASS | `docs.test.ts` 断言 docs child 只保留 `edit/read/shell/write`，没有 `task`/`subagent`/`browser`；真实 child 没有调用这些工具。 |
| D-05 | Phase 2 回归 | PASS | 239 pass / 0 fail / 1046 expect / 28 files；no-false-success empty=1，fail=1，pass=0。 |

## 9. 偏差、限制与未验证项

1. D-01 的 `command_record`、`ledger_append`、`task_complete`、`gate_record`、`gate_replay`、`worktree_cleanup`、`plan_item_update` 由真实插件 handler 执行，不是模型 tool dispatch；docs 任务本身由真实宿主 `task` 创建，reviewer 是真实 `code-reviewer` child，`worktree_merge` 由全新 main 会话真实 host dispatch。所有文件、命令、hash、review report、git commit 和 merge commit 都是真实的。
2. 真实 host 模型第一次和第二次没有产生有效负例 tool call；报告只采用第三次的实际 tool result。
3. `docs` 的 `command_record` 已允许 docs child；本轮闭环中由 main handler 调用，docs child 的 shell verify 证据仍来自真实 child。
4. docs 任务不能单独批准计划；必须走 `/approve` + `/execute` 或 `/quick`，这是有意保持 Phase 1/2 边界。
5. docs 的写路径允许 `docs/**`、`README.md`、`CHANGELOG.md`、`AGENTS.md`；没有引入 worktree 内的额外 ACL。设计 10.1 的备选方案（通用 `task.writeScope` + writing category）仍未采用。
6. Team/TUI 仍不在 P3.4；docs 不是第二个 primary。

## 10. 复跑命令

```bash
cd /Users/zyno/Developer/draft/omo-research/packages/omo-v2
TMP=$(mktemp -d)
TMPDIR="$TMP" NODE_COMPILE_CACHE="$TMP/node-compile-cache" \
BUN_RUNTIME_TRANSPILER_CACHE_PATH="$TMP/bun-transpiler" \
bun test test/unit/docs.test.ts test/unit/config.test.ts
TMPDIR="$TMP" NODE_COMPILE_CACHE="$TMP/node-compile-cache" \
BUN_RUNTIME_TRANSPILER_CACHE_PATH="$TMP/bun-transpiler" \
bun test
```

真实宿主：

```bash
cd /Users/zyno/Developer/draft/omo-research
TMP=$(mktemp -d)
TMPDIR="$TMP" NODE_COMPILE_CACHE="$TMP/node-compile-cache" \
BUN_RUNTIME_TRANSPILER_CACHE_PATH="$TMP/bun-transpiler" \
bun .omo/ulw-research/20261129-v2-pre-design/phase3/phase3-evidence/docs/real-host/docs-acceptance.ts
TMPDIR="$TMP" NODE_COMPILE_CACHE="$TMP/node-compile-cache" \
BUN_RUNTIME_TRANSPILER_CACHE_PATH="$TMP/bun-transpiler" \
bun .omo/ulw-research/20261129-v2-pre-design/phase3/phase3-evidence/docs/real-host/docs-d01-closure.ts
cd .omo/ulw-research/20261129-v2-pre-design/phase3/phase3-evidence/docs
bun docs-acceptance-check.ts
```

## 11. 证据索引

| 文件 | 内容 |
|---|---|
| `real-host/docs-acceptance.ts` | 真实宿主 docs 验收脚本 |
| `real-host/docs-acceptance.json` | task、worktree、实际 tool calls、拒绝结果、worktree status |
| `real-host/task.json` | docs TaskRecord |
| `real-host/main-context.json` | main 的 task 调用上下文 |
| `real-host/child-context.json` | docs child 的 write/shell tool result |
| `real-host/summary.json` | 运行摘要 |
| `real-host/run.log` | 运行进度 |
| `real-host/attempt-1-deepseek/` | 第一次模型未调用工具，不作为证据 |
| `real-host/attempt-2-big-pickle/` | 第二次模型未实际尝试负例并编造错误码，不作为证据 |
| `real-host/closure/docs-d01-closure.ts` | D-01 完整闭环脚本：docs task、PASS ledger、task_complete、五门、replay、reviewer、host merge |
| `real-host/closure/result.json` | mergeMode=host，reviewerMode=host-child，contentChanged=true，merged=true |
| `real-host/closure/merged-doc.md` | 合并后项目根 docs 文件内容 |
| `real-host/closure/ledger.json`、`command-receipt.json` | PASS ledger 与 receipt |
| `real-host/closure/gates-final.json` | manual_qa、adversarial_qa、replay 记录 |
| `real-host/closure/review.md`、`review-meta.json` | 真实 code-reviewer 的绑定 PASS report |
| `real-host/closure/task-final.json`、`merge-receipt.json`、`plan-progress.json` | succeeded/merged/removed、merge commit、item done |
| `real-host/closure/git-log.txt` | worktree commit 与 merge commit |
| `logs/focused-docs.txt` | 18 pass / 0 fail / 73 expect |
| `docs-acceptance-check.ts` | 文档验收：README/commands/configuration/smoke/troubleshooting/design/delta/report 同步检查 + Markdown 表格/围栏结构检查 |
| `docs-acceptance.json` | 文档验收 ok=true，problems=[] |
| `../regression/logs/full-tests-p34.txt` | 239 pass / 0 fail / 1046 expect / 28 files |
| `../regression/audit-p34/audit-exits.txt` | empty=1，fail=1，pass=0 |
| `../design/design-check.json` | design-check ok=true，D-01..D-05 齐全 |
| `../design/self-review.json` | self-review problems=[] |

## 12. 下一步

P3.4 已收口；Phase 3 的 Workstream 状态更新为 P3.1/P3.2/P3.3/P3.4 全部 PASS with limitations。Team 和 TUI 仍留 Phase 4；可选补证仍是 facts 自动触发、用户 memory store、judge 模式和 dream 合并/删除策略。
