# omo-v2

OpenCode V2 的 OmO 插件 Phase 1 walking skeleton。目标是把 OmO 的计划、执行、任务、证据与恢复语义落到 OpenCode V2 的公开插件 API 上，不 fork 宿主。

当前支持 OpenCode **2.4.2**（`opencode v2.4.2`）。

## 能力

- 单入口 `main`：隐藏宿主内置 `build` 和 `plan`，可见 primary 只有 `main`。
- 模式：`main`、`plan`、`execute`、`review`、`quick`，写入 session metadata，命令层切换权限。
- 计划：YAML frontmatter 计划文件、canonical `planHash`、项目内 `.omo/approvals/<planID>.json` 批准权威。
- 任务：`task` 工具通过公开 `session.create({parentID})` + `session.prompt({resume:true})` 创建子会话；TaskRecord 状态机与 TaskEvent 可重放。child 结束后停在 `waiting`，main 必须用 `task_complete` 绑定同 task 的 PASS ledger 才进入 `succeeded`，或用 `task_fail` 记 `failed`。
- 评审角色：`plan-consultant`、`plan-reviewer`、`code-reviewer`、`qa`、`gate` 全部是只读 subagent；`review_report` 把报告写到 `.omo/artifacts/reviews`。`/review` 进入真正只读的 review 模式并启动 `code-reviewer`，报告落盘后才能作为 plan task 的 merge 输入。
- 执行：per-plan boulder、lease、bootEpoch、idle/failure/interrupt continuation、task-running 守卫、goal RPC 仲裁。
- 证据：严格 ledger（PASS 必须有 artifact summary 与可重放命令）、失败 attempt 保留、`test/no-false-success.ts` 重放。
- 权限：控制面对模型文件工具 deny；shell argv 守卫；内置 `subagent` 不可用，只能走 `task`。
- 恢复：完整对账 `running`/`waiting`/`spawning`/终态；terminal child 只回 `waiting`，missing child 标 `lost`，busy 保持 `running`，idle 回 `waiting`。反向 orphan 会从带 `omo.taskID`/`spawnToken` 的项目内 child 重建 `orphan` TaskRecord；worktree 先写 `.recovery` 快照并保留 dirty 状态；旧 bootEpoch/过期 lease 只标 boulder `resumeRequired`，不自动续跑、不自动成功。

## 安装（本地）

1. 确认宿主版本：

```bash
opencode --version   # 期望 v2.4.2
```

2. 在 OpenCode 配置的 `plugins` 中加入本包绝对路径（`opencode.jsonc`）：

```jsonc
{
  "plugins": ["/absolute/path/to/packages/omo-v2"]
}
```

3. 提供 OmO 配置。Phase 1 要求至少一条验证命令，否则插件以 `E_CONFIG` 拒绝加载：

```jsonc
// ~/.omo/omo-v2.jsonc（全局）或项目 .omo/omo-v2.jsonc（只能收窄）
{
  "schemaVersion": 1,
  "limits": {
    "verificationCommands": [{ "argv": ["bun", "test"] }]
  }
}
```

4. 加载检查：

```bash
cd /your/project
opencode --standalone debug agents
```

期望：`main` 是唯一可见 primary；`build`、`plan` 不可见；`executor`、`explore`、`librarian`、`oracle`、`plan-consultant`、`plan-reviewer`、`code-reviewer`、`qa`、`gate` 存在。若仍看到 `build`/`plan` 可见，说明插件没有成功 setup，先看 `.omo/state/config-error.json`。

## 最小使用

在 TUI 中：

```text
/plan Add retry to fetch.ts
# 回答七问：main 调 plan_interview，写草稿 .omo/plans/<slug>.md
# 或使用 TUI 表单命令 /plan-form
/approve
/execute
/tasks
```

TUI 图形表单是同一插件包的 `./tui` 入口。服务端入口加载后，OpenCode 2.4.2 会从 server plugin 的 `features.tui` 自动发现它，不需要把 TUI 入口再列一遍。`/plan-form` 逐题打开七个 dialog，提交后写同一份草稿计划。没有 TUI 时仍可使用 `/plan` + `plan_interview`。

`/plan` 只允许写计划目录；`/execute` 只认与当前 canonical `planHash` 匹配的项目内批准记录。执行模式下 `main` 不能直接写业务文件，写操作通过 `task` 委派 `executor`。

## 自动化

`opencode run "/plan ..."` 会把前导斜杠当普通文本。脚本里用 HTTP API：

```bash
opencode serve --port 0
# 启动时打印 URL 与 password；Basic auth 用户名 opencode
curl -u opencode:<password> -X POST http://127.0.0.1:<port>/api/session/<sid>/command \
  -H 'content-type: application/json' -d '{"name":"approve","text":""}'
```

仓库内的 `script/harness.ts` 封装了这套流程，仅用于开发与测试，不作为生产 API。

## 安全边界

- `.omo/tasks`、`.omo/approvals`、`.omo/boulder`、`.omo/ledger`、`.omo/state`、`.omo/locks` 对模型 `write/edit/patch` deny；`tool.execute.before` 再做 realpath 守卫。
- shell 拒绝 `git branch` 写参数、`sed w/W`、`sed -i`、`git diff --ext-diff/--textconv/--paginate`、`find -exec/-delete`、`rg --pre`、命令拼接/重定向、路径与 symlink 逃逸。
- 内置 `subagent` 从工具面移除并在 `execute.before` 硬拒；`task` 自己 `permission.assert("subagent")`。
- 子会话权限显式传入，不依赖宿主继承；executor 不能继续 spawn。
- 项目级 `.omo/omo-v2.jsonc` 只能加 deny/ask，不能放宽安全字段。

## Phase 2 review

- `/review <target>` 把 main 切到 review 模式，权限是 `basePermissions`：`edit *` 硬 deny，不保留 plan 目录的写白名单；main 只读。命令同时创建一个 depth 1 的 `code-reviewer` 子会话，要求它先读 diff 或明确目标，再调用 `review_report`。
- `review_report` 只接受 reviewer 角色（`code-reviewer`、`qa`、`gate`），内容为空返回 `E_EVIDENCE_MISSING`；报告写 `.omo/artifacts/reviews/<id>.md`，main 可直接读取。worktree merge 只接受绑定 task/plan/item 的 sidecar 报告。
- `plan-consultant` 和 `plan-reviewer` 没有 `task` 工具，只能读和报告；`qa` 只有受限执行/report；`gate` 只保留 `gate_replay`/`gate_status`/`review_report`，没有 shell。子会话实际 toolsAfter 按 agent `tools.allow`/`tools.deny` 过滤，`execute` 不暴露；gate 子会话是 control-tool 白名单的受控例外，深度 1。
- plan task 的 `worktree_merge` 要求同一 task 的 PASS evidence、全部五门 PASS、至少一次成功 replay，以及 reviewer 角色写出的 sidecar 报告绑定同一 task/plan/item；quick 或无 plan worktree 禁止 merge。缺失返回 `E_GATE_FAILED`/`E_EVIDENCE_MISSING`。

## Phase 2 plan interview

- `/plan <request>` 进入 plan 模式并写 `.omo/state/plan-interview-<sessionID>.json`，固定七问：goal、nonGoals、constraints、currentState、approach、acceptance、risks。
- main 用 `plan_interview` 提交七项答案；工具只在 plan 模式可用，把草稿写到 `.omo/plans/<slug>.md`，JSON frontmatter 里的 `planHash = sha256(canonicalJson(intent))`。同一组答案跨项目得到同一 hash；`currentState` 写进 objective 和 item description。
- `plan_interview` 不写 approval、不执行 boulder；`/approve` 仍是唯一批准入口，`/execute` 校验项目内 approval 的 hash。UI 或模型不能从访谈直接跳到执行。

## Phase 2 observability

- 日志是本地 JSONL：`at`/`time`、`level`、`event`/`kind`，以及调用方传入的 `sessionID`、`taskID`、`agent`、`category`、`tool`、`status`、`durationMs`；错误自动带 `errorCode`。
- `prompt`/`promptPreview`/`request`/`content` 等 prompt 字段统一写成 `[redacted prompt]`；token、Authorization、API key、password、secret 环境值按 key 和值双重脱敏。
- RPC id `omo-v2` 暴露 `status`、`tasks`、`task`、`plan`、`boulder`、`mode`，输入必须带项目内 `sessionID`；任务输出省略 prompt，只返回状态、result 摘要、evidence 和 replay。
- 插件不发送遥测；日志只写项目 `.omo/logs/plugin.jsonl` 和调用方显式设置的 `OMO_V2_LOG`。

## Phase 2 worktree

- `task({ worktree: true })` 通过宿主 `ctx.worktree.create` 创建隔离工作树，child 用 `session.move` 移入；`TaskRecord.worktree` 和 `Boulder.worktree` 记录路径。
- 控制面以 `ctx.location.project.canonical` 为主项目根；worktree 位置不会创建第二个 `.omo`。
- main 用 `worktree_read`/`worktree_status` 验证；`ledger_append` 接受 worktree 内的 artifact 和 cwd，merge 后仍可重放。
- `task_complete` 绑定 PASS evidence 后，`worktree_merge` 提交并合并；`worktree_cleanup` 只删除 clean worktree，dirty worktree 保留 status/diff/untracked 快照并拒绝删除。
- 五道门：gate 1/2/5 自动评估，gate 3 manual QA 和 gate 4 adversarial QA 必须用真实 surface/artifact 或命令日志记录；`plan_item_update done` 要求五门 PASS 且至少一次 `gate_replay`。plan task 的 `worktree_merge` 还要求全部五门、至少一次成功 replay 和绑定 task/plan/item 的 reviewer report。
- `gate_replay` 只接受 ledger 记录的 argv；ledger append 和 replay 都校验 argv，拒绝解释器、shell、破坏性命令和外部路径；在干净 worktree 中用 `sandbox-exec` 禁止联网，缺少 sandbox 时 fail closed；重放失败使 gate 报告 FAIL，不能保留 PASS。
- `command_record` 用白名单子进程 env 执行验证命令，返回真实 envHash/outputSha256/receiptID；带 envHash 的 ledger command 必须引用匹配 receipt。QA 的 `qa_browser` 工具用 `Bun.WebView` 提供真实渲染 surface（`browser` 是宿主保留名，原始 handler 保留兼容）。

## 不包含

team、DAG、memory、todo-runner、完整 dashboard TUI、npm 发布；独立的计划访谈 TUI 表单已包含在 `omo-v2/tui`。

## 文档

- [配置](docs/configuration.md)
- [命令](docs/commands.md)
- [故障排查](docs/troubleshooting.md)
- [Smoke test](docs/smoke-test.md)

## 测试

```bash
cd packages/omo-v2
bun test
bun test/no-false-success.ts <project> <plan-slug>
```

`bun test` 覆盖 config、router、permissions、shell、plan、task、terminal、evidence、worktree、gates、recovery 和 review roles。`no-false-success` 读取项目 ledger 与 TaskRecord，任何 PASS 缺 artifact/命令、`succeeded` 缺 result/evidence/evidenceID，或任务假成功都会以非零退出。
