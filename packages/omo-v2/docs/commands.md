# 命令

命令由插件注册，通过 TUI 或 `POST /api/session/<sid>/command` 调用。命令是硬入口：可以改模式、改权限、写状态。

| 命令 | 参数 | 前置 | 效果 | 失败 |
|---|---|---|---|---|
| `/plan [request]` | 可选请求 | 不在 execute | 进入 plan 模式，写七问访谈状态，edit 只允许计划目录；main 用 `plan_interview` 提交答案；TUI 插件另提供 `/plan-form` 七问表单 | — |
| `/approve` | 无 | 有可解析计划 | 写 `.omo/approvals/<planID>.json`，标 progress approved | `E_PLAN_MISSING` |
| `/execute` | 无 | 批准 hash 匹配 | 进入 execute，获取 boulder lease，注入第一项 | `E_PLAN_NOT_APPROVED`、`E_PLAN_HASH_MISMATCH`、`E_BOULDER_OWNED` |
| `/cancel` | 无 | 任意模式 | 暂停 boulder，回 main，恢复 main 权限 | — |
| `/quick <request> --files <path1,path2>` | 请求 + 声明文件 | main | 进入 quick，写 QuickRecord，edit 只允许声明文件；一次请求结束自动回 main | `E_CONFIG_INVALID`（空请求、缺 `--files`、文件越界、控制面 canonical target 或计划文件）；工具 hook 仍保留 `E_PERMISSION_DENIED` 作为第二层 |
| `/review [target]` | 可选 | main | 进入真正只读 review（`edit *` deny，不留 planDir 白名单），并 spawn 一个 depth 1 的 `code-reviewer`；报告写 `.omo/artifacts/reviews` | `E_PERMISSION_DENIED` |
| `/tasks` | 无 | — | 列出 TaskRecord | — |
| `/task <id>` | taskID | — | 查看 result 摘要与 replay 状态 | `E_TASK_NOT_FOUND` |
| `/stop-continuation` | 无 | 有 active boulder | 只暂停 boulder，不停宿主 goal | `E_PLAN_MISSING` |
| `/status` | 无 | — | 输出 mode/plan/boulder/task 计数 | — |

## Quick 流程

```text
/quick "write hello.txt" --files hello.txt
# main 只可编辑 hello.txt；验证后调用 ledger_append
# 该次请求结束后自动回 main
```

- `--files` 是必填的项目相对/绝对路径列表；路径会先 canonicalize。越界、计划文件，以及 canonical target 落在 `.omo/tasks`、`approvals`、`boulder`、`ledger`、`state`、`locks`、`quick`、`artifacts`、`notepads`、`logs` 或 plan progress sidecar 的 alias，都会在声明阶段返回 `E_CONFIG_INVALID`。工具 hook 保留同一 canonical 拒绝作为第二层防线，symlink 别名不例外。
- quick 的 edit 权限是 allowlist：未声明文件即使在 quick 模式也会被 `E_PERMISSION_DENIED` 拒绝。
- `ledger_append` 在 quick 模式写入 `quick-<id>` ledger，并把 ledgerID 追加到 QuickRecord 的 `evidenceIDs`。
- QuickRecord 记录 request digest、scope、files、verification；一次用户请求结束（succeeded/failed/interrupted）后自动回 main。

## Review 流程

```text
/review review the uncommitted diff in fetch.ts
# main: mode=review, edit * deny
# task: agent=code-reviewer, parent=main, depth=1
# code-reviewer -> review_report({ kind: "review", subject, content })
# report: .omo/artifacts/reviews/review_<id>.md
```

- `code-reviewer` 必须先读 diff 或明确目标，再写报告；报告为空返回 `E_EVIDENCE_MISSING`。
- `plan-consultant`、`plan-reviewer` 只读且没有 `task` 工具；`plan-reviewer` one-shot，不 spawn。`qa` 只做受限执行和 report；`gate` 只保留 `gate_replay`/`gate_status`/`review_report`。
- plan task 合并前先 `/review <target>`，再 `/execute` 继续；`worktree_merge` 要求同一 task 的 PASS evidence、全部五门、至少一次成功 replay，以及绑定 task/plan/item 的 reviewer sidecar 报告。缺失返回 `E_GATE_FAILED`/`E_EVIDENCE_MISSING`。

## 计划流程

```text
/plan Add retry to fetch.ts
# main 调 plan_interview，提交 goal/nonGoals/constraints/currentState/approach/acceptance/risks
# 草稿写 .omo/plans/<slug>.md
/approve
/execute
```

- 计划文件只存意图：`id`、`slug`、`title`、`objective`、`nonGoals`、`constraints`、`acceptance`、`risks`、`items`、`decisions`、`openQuestions`。
- `planHash = sha256(canonicalJson(intent))`，忽略 Markdown 格式、空白、decision 时间字段；进度与批准不在计划文件里。
- 修改 intent 后旧批准失效，`/execute` 返回 `E_PLAN_HASH_MISMATCH`，需要重新 `/approve`。
- `id`/`slug`/item `id` 必须是路径安全 token：`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`。

## 执行流程

`/execute` 注入 `Boulder continuation 0`，main 按计划项调用 `task`：

```text
task({ agent: "executor", category: "quick", description, prompt })
  -> session.create({ parentID }) + session.prompt({ resume: true })
  -> child session.execution.succeeded
  -> TaskRecord running -> waiting，result 摘要落盘
main 验证 diff/命令/artifact
  -> ledger_append({ taskID, verdict: "PASS", artifactSummaries, commands })
  -> task_complete({ taskID, ledgerID })   // waiting -> succeeded，证据必须同 task 且可重放
  -> plan_item_update({ itemID, status: "done", evidenceID })

失败路径：
  -> ledger_append({ taskID, verdict: "FAIL", ... })
  -> task_fail({ taskID, code, message })  // waiting -> failed，保留 result/error/attempt
  -> plan_item_update({ itemID, status: "failed" })

Worktree 路径：
  -> task({ ..., worktree: true })           // host worktree + session.move
  -> worktree_read/status                    // main 验证
  -> ledger_append({ taskID, artifactSummaries, commands })  // worktree artifact/cwd
  -> task_complete                            // 绑定 PASS evidence
  -> worktree_cleanup                         // succeeded 未 merge 时拒绝；dirty 快照并拒绝
  -> gate_record manual_qa/adversarial_qa      // 真实 surface/artifact 或命令日志
  -> gate_replay({ ledgerID, commandIndex })   // 干净 worktree、禁网、输出捕获
  -> worktree_merge                           // 五门 + replay + 绑定 review report 后提交并合并
  -> worktree_cleanup                         // clean worktree 删除并留 receipt
  -> gate_status -> plan_item_update done      // 五门 PASS 且 replay 通过
```

- `main` 不直接写业务文件；executor 子会话有写权限。
- idle 时若还有 pending item、没有 running/spawning task、goal 未活跃、签名未重复，注入下一轮 continuation。
- 同一签名再次触发会 pause `no_progress`；达到 `maxContinuations` 会 pause。
- `/cancel` 暂停 boulder；另一个会话可以重新 `/execute` 获取 lease。
- 旧 bootEpoch 的 boulder 标 `resumeRequired`，不会自动续跑，需要用户再次 `/execute`。

## 任务控制

| 工具 | 行为 |
|---|---|
| `task` | spawn 或向已有 child 发 follow-up；`worktree: true` 在宿主 worktree 中运行 |
| `task_output` | 读 TaskRecord/result/replay，不返回完整 transcript |
| `task_send` | 向 child 发消息；waiting -> running |
| `task_cancel` | 先标 cancelled，再 interrupt child |
| `task_resume` | waiting/failed/cancelled -> running，prompt 继续 |
| `task_complete` | main-only：waiting -> succeeded；必须绑定同 task 的 PASS ledger，artifact summary 非空且命令 exitCode 全 0 |
| `task_fail` | main-only：waiting -> failed；保留 result、error 和 attempt |
| `worktree_read` | main-only：读取 task worktree 内的文件，带路径和 symlink 检查 |
| `worktree_status` | main-only：返回 worktree 的 git status/diff/untracked |
| `worktree_merge` | main-only：succeeded、同 task PASS evidence、全部五门 PASS、至少一次成功 replay，且 reviewer PASS 报告绑定 task/plan/item 后提交并合并 worktree；quick/无 plan 拒绝；冲突保留 worktree |
| `worktree_cleanup` | main-only：clean worktree 删除并留 receipt；dirty worktree 快照 status/diff/untracked 并拒绝删除 |
| `gate_record` | main-only：记录 gate 1-5 的 PASS/FAIL；manual_qa 需 surface/steps/artifact 或命令日志，adversarial_qa 需 reproduction |
| `gate_status` | main/gate：自动评估 gate 1/2/5，汇总 gate 3/4 和 replay |
| `gate_replay` | main/gate：只重放 ledger 中记录且通过 argv 校验的命令；干净 worktree、禁网、无 sandbox fail closed、捕获输出、写 replay record |
| `command_record` | main/executor：用白名单子进程 env 执行验证命令，返回真实 `envHash`、`outputSha256`、`receiptID`；ledger 可校验 receipt |
| `browser` | qa-only：`Bun.WebView` 打开 data/project file/loopback URL，返回渲染 title/text，可存截图 |
| `review_report` | `code-reviewer`、`qa`、`gate`：写非空报告到 `.omo/artifacts/reviews`，返回 main 可读路径 |

## RPC

```bash
curl -u opencode:<pw> -X POST \
  'http://127.0.0.1:<port>/api/rpc/omo-v2/status?location[directory]=/absolute/project' \
  -H 'content-type: application/json' \
  -d '{"input":{"sessionID":"ses_..."}}'
```

可用方法：`status`、`tasks`、`task`、`plan`、`boulder`、`mode`、`events`。`events` 接受 `since`/`limit`，返回项目内 TaskEvent 快照并脱敏；定义包含 `events.changed`。RPC 与命令层共用项目作用域；非本项目 session 返回错误。
| `task_list` | 列出任务 |
| `ledger_append` | 追加一次 attempt；PASS 必须有 artifact summary 与命令 |
| `plan_interview` | main-only，plan 模式：把七问答案写成草稿计划，计算稳定 planHash；不批准、不执行；TUI 插件另提供 `/plan-form` |
| `plan_item_update` | 只写 progress，不改 planHash |
| `plan_status` | 读计划、进度、boulder、ledger、no-false-success |

控制工具只允许 main 会话；子会话调用返回 `E_PERMISSION_DENIED`。

## Memory

`memory.enabled=false` 时 memory 工具完全不注册；以下命令仍可解释，但会返回 `E_MEMORY_DISABLED`。

| 命令 | 参数 | 效果 |
|---|---|---|
| `/memory-status` | 无 | 显示 scope、repo、HEAD、dirty、文件计数和最后 receipt |
| `/memory-search <query>` | query | 在 committed HEAD 上做词法搜索 |
| `/memory-forget <path> confirm` | path + 字面 `confirm` | 用户确认后删除并 commit；缺 `confirm` 拒绝 |
| `/reflect [focus]` | 可选 | 启动 memory reflection worktree + memory WriteScope 的受限 child |
| `/dream` | 无 | 产出过期/重复维护报告，不自动删除 |
| `/memory-facts` | 无 | 从当前会话脱敏摘要提取事实 |

| 工具 | 行为 |
|---|---|
| `memory` | main-only：create/str_replace/insert/delete/rename/update_description/apply_patch；每次写一条 commit + receipt |
| `memory_apply_patch` | main-only：JSON 操作数组一次 commit |
| `memory_search` | main-only：返回 path/description/excerpt/score，不读工作树 |
| `memory_read` | main-only：读 HEAD 正文并 redact secret |
| `memory_status` | main-only：repo/HEAD/dirty/counts/lastReceipt |

## DAG

`dag.enabled=false` 时 `dag_*` 工具不注册，相关命令返回 `E_DAG_DISABLED`。

| 命令 | 参数 | 效果 |
|---|---|---|
| `/dag-status [runID]` | 可选 | 单个 run 的节点/状态/错误，或列出全部 run |
| `/dag-list [status]` | 可选 | 按状态列出 run |
| `/dag-pause <runID>` | runID | user_stop 暂停；保留 child |
| `/dag-resume <runID> <pauseSeq>` | runID + seq | 恢复；seq 不匹配返回 `E_DAG_PAUSE_STALE` |
| `/dag-cancel <runID>` | runID | 取消所有非终态节点并保留 WAL/worktree |

`dag_start` 的 `definition` 可以是对象，也可以是 JSON 字符串；字符串会在 handler 内解析。`dag_start` 不接受 `writeScope`、`allowedRoots`、`worktree` 或路径参数。节点完成后用 `dag_node_output` 读结果；节点 completed 不是验证成功，main 仍需写 ledger 和过五道门。

## 自动化

```bash
opencode serve --port 0
# server listening on http://127.0.0.1:<port>
# server password <pw>
```

Basic auth 用户名 `opencode`，密码是启动时打印的字符串。

```bash
curl -u opencode:<pw> -X POST http://127.0.0.1:<port>/api/session \
  -H 'content-type: application/json' \
  -d '{"location":{"directory":"/tmp/project"},"agent":"main"}'

curl -u opencode:<pw> -X POST http://127.0.0.1:<port>/api/session/<sid>/command \
  -H 'content-type: application/json' -d '{"name":"approve","text":""}'

curl -u opencode:<pw> -X POST http://127.0.0.1:<port>/api/experimental/session/<sid>/wait
```

`opencode run "/plan ..."` 不会触发命令；前导斜杠会作为普通文本发给模型。
