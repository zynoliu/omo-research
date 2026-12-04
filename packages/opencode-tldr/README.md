# opencode-tldr (TLDR — Too Lazy; Done Right)

面向 OpenCode V2（支持 OpenCode `v2.x`，已在 `v2.4.2` 完整验证）的工程编排插件，主调度 Agent 为 **Root**：在不 fork 宿主的前提下，把 Intent Gate、`ulw-plan` 按需访谈与 A/B/C 评审闭环、`ulw-execute` 严格证据与五道门、任务状态机、WriteScope 与恢复语义完整落到 OpenCode V2 公开插件 API 上。

## 能力

- 单入口 **Root**（内部配置键 `agents.root`）：隐藏宿主内置 `build` 和 `plan`，可见 primary 只有 `Root`，内置 Intent Gate 与用户语言自动对齐，命令提示前缀统一为 `(tldr)`。
- 模式：`main`、`plan`、`execute`、`review`、`quick`，写入 session metadata，命令层切换权限。
- 计划与评审：`/plan <request>` 先探索仓库，遇欠指定需求先澄清访谈，写入持久化草稿 `.tldr/drafts/<slug>.md`（含理想状态、现状差距与 `awaiting-approval`）经用户确认后再落盘 `.tldr/plans/<slug>.md`（含并行 `Wave` 与 `F1–F4` 终验波次）；支持 Option A（直接 `/execute`）、Option B（轻量正交并行评审）、Option C（多轮对抗 `hyperplan` 评审，Bounded Convergence 上限 5 轮）。`/execute` 自动审批最新计划，无需先手动 `/approve`。
- 任务：`task` 工具通过公开 `session.create({parentID})` + `session.prompt({resume:true})` 创建子会话；TaskRecord 状态机与 TaskEvent 可重放。child 结束后停在 `waiting`，main 必须用 `task_complete` 绑定同 task 的 PASS ledger 才进入 `succeeded`，或用 `task_fail` 记 `failed`。
- 评审角色：`plan-consultant`、`plan-reviewer`、`code-reviewer`、`qa`、`gate` 全部是只读 subagent；`review_report` 把报告写到 `.tldr/artifacts/reviews`。`/review` 进入真正只读的 review 模式并启动 `code-reviewer`，报告落盘后才能作为 plan task 的 merge 输入。
- Docs：`docs` subagent 只读源码、只写文档路径；与 executor 的写权限边界不同，因此按 tool 边界使用独立 agent，而不是 writing category。
- 执行：per-plan boulder、lease、bootEpoch、idle/failure/interrupt continuation、task-running 守卫、goal RPC 仲裁。
- 证据：严格 ledger（PASS 必须有 artifact summary 与可重放命令）、失败 attempt 保留、`test/no-false-success.ts` 重放。
- 权限：控制面对模型文件工具 deny；shell argv 守卫；内置 `subagent` 不可用，只能走 `task`。
- 恢复：完整对账 `running`/`waiting`/`spawning`/终态；terminal child 只回 `waiting`，missing child 标 `lost`，busy 保持 `running`，idle 回 `waiting`。反向 orphan 会从带 `omo.taskID`/`spawnToken` 的项目内 child 重建 `orphan` TaskRecord；worktree 先写 `.recovery` 快照并保留 dirty 状态；旧 bootEpoch/过期 lease 只标 boulder `resumeRequired`，不自动续跑、不自动成功。
- Team：`team.enabled=false` 默认关闭。开启后 main 用 `/team` + `team_create` 创建最多 4 个成员，成员都是普通 TaskRecord child；写成员强制 host worktree 和 `kind: "team"` WriteScope，读成员可以直接运行。邮箱用文件 inbox + `.delivering-` + processed，按 messageID 去重，投递复用 `sendTask`。成员终态只从 TaskRecord 派生，团队任务板不是证据；`/team-prune` 归档并清理已关闭团队目录。
- TUI 视图：`/omo-plan`、`/omo-ledger`、`/omo-artifacts`、`/omo-team` 以 `ui.dialog.show` 打开只读四标签视图，支持 `1-4`/`Tab` 切换、`r` 刷新、`n`/`p` 分页，数据来自插件 RPC，`esc` 关闭。

## 一键安装（推荐）

支持 OpenCode `v2.x`（已在 `v2.4.2` 完整验证）。安装脚本会自动检测/补齐 `bun`、交互式勾选配套 MCP（`context7`、`grep_app`、`ast-grep`、`codegraph`；LSP 直接使用 OpenCode 内置能力）与 Skill（`visual-explainer`、`effective-html`、`ponytail`、`eli5`、`init-deep`、`mermaid-diagram`、`excalidraw-diagram`、`playwright-cli`、`terminal-browser`，全部默认选中，可取消），并备份后增量更新 `opencode.jsonc`：

```bash
# 交互式安装（默认全选，可按编号取消）
curl -fsSL https://raw.githubusercontent.com/zynoliu/tldr/main/install.sh | bash

# 非交互全默认安装 / 试跑 / 卸载
curl -fsSL https://raw.githubusercontent.com/zynoliu/tldr/main/install.sh | bash -s -- --yes
bunx opencode-tldr install --dry-run
bunx opencode-tldr uninstall
```

## 安装（手动 / 本地开发）

1. 确认宿主版本：

```bash
opencode --version   # 期望 v2.4.2
```

2. 在 OpenCode 配置的 `plugin` 中加入本包绝对路径（`opencode.jsonc`；若需在 UI 中使用 `todowrite` 同步任务进度，建议开启 `experimental.todo`）：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["/absolute/path/to/packages/opencode-tldr"],
  "experimental": {
    "todo": true
  }
}
```

3. （可选）提供 TLDR 配置。`limits.verificationCommands` 为可选配置；单模型场景只需指定 `agents.root.model` 即可启动：

```jsonc
// ~/.tldr/tldr.jsonc（全局）或项目 .tldr/tldr.jsonc（只能收窄）
{
  "schemaVersion": 1,
  "agents": {
    "root": {
      "model": { "providerID": "opencode-go", "id": "iceman-contributor-free" }
    }
  }
}
```

4. 加载检查：

```bash
cd /your/project
opencode --standalone debug agents
```

期望：`main` 是唯一可见 primary；`build`、`plan` 不可见；`executor`、`docs`、`explore`、`librarian`、`oracle`、`plan-consultant`、`plan-reviewer`、`code-reviewer`、`qa`、`gate` 存在。若仍看到 `build`/`plan` 可见，说明插件没有成功 setup，先看 `.tldr/state/config-error.json`。

## 最小使用

在 TUI 中：

```text
/plan Add retry to fetch.ts
# 1. 探索代码库；仅在需求存在真实歧义/开放分叉时先访谈澄清
# 2. 写入 .tldr/plans/<slug>.md 后给出 A(/execute) / B(正交评审) / C(hyperplan 评审)
/execute
/tasks
```

`/plan` 模式下仅 `.tldr/drafts/*.md` 与 `.tldr/plans/*.md` 可写，写入任何业务文件会被 `E_PLAN_MODE_READONLY` 明确拦截并提示运行 `/execute` 或 `/cancel`；同时禁止模型在聊天中直接吐出业务代码让用户复制粘贴。`/execute` 支持直接传入 `<slug>`、`planID` 或 `.md` 路径（也支持 `--worktree` 隔离执行）；若新会话存在多份未完成计划且未指定参数会抛出 `E_PLAN_AMBIGUOUS` 提示选择，同一主工作区已有活跃计划执行时第二会话需走 `--worktree`（否则报 `E_WORKSPACE_BUSY`）。`/approve` 仍保留作为可选的预批准命令。

如需使用 TUI 图形访谈表单，可通过 `/plan-form` 逐题打开七问弹窗，提交后同样写入草稿计划。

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

- `.tldr/tasks`、`.tldr/approvals`、`.tldr/boulder`、`.tldr/ledger`、`.tldr/state`、`.tldr/locks` 对模型 `write/edit/patch` deny；`tool.execute.before` 再做 realpath 守卫。
- shell 权限对齐宿主：所有通过 `shell` 工具发起的命令均交由 OpenCode 原生权限系统控制，插件不再在 `tool.execute.before` 中维护第二套命令拦截；仅插件内部直接 `Bun.spawn` 的自动化重放与记录（`gate_replay`、`command_record`）保留安全校验。
- 内置 `subagent` 从工具面移除并在 `execute.before` 硬拒；`task` 自己 `permission.assert("subagent")`。
- 子会话权限显式传入，不依赖宿主继承；executor 不能继续 spawn。
- 项目级 `.tldr/tldr.jsonc` 只能加 deny/ask，不能放宽安全字段。

## Phase 2 review

- `/review <target>` 把 main 切到 review 模式，权限是 `basePermissions`：`edit *` 硬 deny，不保留 plan 目录的写白名单；main 只读。命令同时创建一个 depth 1 的 `code-reviewer` 子会话，要求它先读 diff 或明确目标，再调用 `review_report`。
- `review_report` 只接受 reviewer 角色（`code-reviewer`、`qa`、`gate`），内容为空返回 `E_EVIDENCE_MISSING`；报告写 `.tldr/artifacts/reviews/<id>.md`，main 可直接读取。worktree merge 只接受绑定 task/plan/item 的 sidecar 报告。
- `plan-consultant` 和 `plan-reviewer` 没有 `task` 工具，只能读和报告；`qa` 只有受限执行/report；`gate` 只保留 `gate_replay`/`gate_status`/`review_report`，没有 shell。子会话实际 toolsAfter 按 agent `tools.allow`/`tools.deny` 过滤，`execute` 不暴露；gate 子会话是 control-tool 白名单的受控例外，深度 1。
- plan task 的 `worktree_merge` 要求同一 task 的 PASS evidence、全部五门 PASS、至少一次成功 replay，以及 reviewer 角色写出的 sidecar 报告绑定同一 task/plan/item；quick 或无 plan worktree 禁止 merge。缺失返回 `E_GATE_FAILED`/`E_EVIDENCE_MISSING`。

## Phase 2 plan interview

- `/plan <request>` 进入 plan 模式并写 `.tldr/state/plan-interview-<sessionID>.json`，固定七问：goal、nonGoals、constraints、currentState、approach、acceptance、risks。
- main 用 `plan_interview` 提交七项答案；工具只在 plan 模式可用，把草稿写到 `.tldr/plans/<slug>.md`，JSON frontmatter 里的 `planHash = sha256(canonicalJson(intent))`。同一组答案跨项目得到同一 hash；`currentState` 写进 objective 和 item description。
- `plan_interview` 不写 approval、不执行 boulder；`/approve` 仍是唯一批准入口，`/execute` 校验项目内 approval 的 hash。UI 或模型不能从访谈直接跳到执行。

## Phase 2 observability

- 日志是本地 JSONL：`at`/`time`、`level`、`event`/`kind`，以及调用方传入的 `sessionID`、`taskID`、`agent`、`category`、`tool`、`status`、`durationMs`；错误自动带 `errorCode`。
- `prompt`/`promptPreview`/`request`/`content` 等 prompt 字段统一写成 `[redacted prompt]`；token、Authorization、API key、password、secret 环境值按 key 和值双重脱敏。
- RPC id `opencode-tldr` 暴露 `status`、`tasks`、`task`、`plan`、`boulder`、`mode`，输入必须带项目内 `sessionID`；任务输出省略 prompt，只返回状态、result 摘要、evidence 和 replay。
- 插件不发送遥测；日志只写项目 `.tldr/logs/plugin.jsonl` 和调用方显式设置的 `TLDR_LOG`。

## Phase 2 worktree

- `task({ worktree: true })` 通过宿主 `ctx.worktree.create` 创建隔离工作树，child 用 `session.move` 移入；`TaskRecord.worktree` 和 `Boulder.worktree` 记录路径。
- 控制面以 `ctx.location.project.canonical` 为主项目根；worktree 位置不会创建第二个 `.tldr`。
- main 用 `worktree_read`/`worktree_status` 验证；`ledger_append` 接受 worktree 内的 artifact 和 cwd，merge 后仍可重放。
- `task_complete` 绑定 PASS evidence 后，`worktree_merge` 提交并合并；`worktree_cleanup` 只删除 clean worktree，dirty worktree 保留 status/diff/untracked 快照并拒绝删除。
- 五道门：gate 1/2/5 自动评估，gate 3 manual QA 和 gate 4 adversarial QA 必须用真实 surface/artifact 或命令日志记录；`plan_item_update done` 要求五门 PASS 且至少一次 `gate_replay`。plan task 的 `worktree_merge` 还要求全部五门、至少一次成功 replay 和绑定 task/plan/item 的 reviewer report。
- `gate_replay` 只接受 ledger 记录的 argv；ledger append 和 replay 都校验 argv，拒绝解释器、shell、破坏性命令和外部路径；在干净 worktree 中用 `sandbox-exec` 禁止联网，缺少 sandbox 时 fail closed；重放失败使 gate 报告 FAIL，不能保留 PASS。
- `command_record` 用白名单子进程 env 执行验证命令，返回真实 envHash/outputSha256/receiptID；带 envHash 的 ledger command 必须引用匹配 receipt。QA 的浏览器验收直接使用宿主原生 `browser` 工具或项目内的 Playwright。

## Phase 3 P3.1 WriteScope

- `WriteScope` 绑定一个宿主 worktree 与 run/parent/project/node/TTL/`maxTasks`；记录和 receipt 写在 `.tldr/scopes/`，该目录属于控制面，模型 `write/edit/patch` 被 deny。
- 只对内部门开放：`spawnTask` 的第四个参数 `SpawnInternals` 携带 `writeScopeID`/`runID`/`nodeID`/`worktreePath`；公开 `task` 工具 schema 不新增任何 scope、root 或路径字段。
- DAG 写节点必须 `write: true` 且 `worktree: true`；`admitDagWriteNode` 固定按 worktree -> scope -> child 顺序 admission，失败不 spawn 且保留 worktree 供审计。`dag_start` 工具与调度器属于 P3.3。
- 运行时三层：scoped child 的 permissions 先 deny，再放行 worktree 绝对/相对写路径，并 deny 项目 raw/canonical/relative 路径；宿主对相对工具路径的匹配需要 `edit *`/`**` relative allow，项目和控制面 deny 仍在最后，`tool.execute.before` 是精确 worktree 边界。`tool.execute.before` 解析 `write`/`edit`/`patch` 目标，没有可解析目标时 fail closed，越界返回 `E_WRITE_SCOPE_PATH`，控制面先返回 `E_PERMISSION_DENIED`；scoped shell 以 worktree 为 root 并使用 `write` profile（允许项目内常见测试与构建命令，禁止破坏性命令、shell 元字符与路径逃逸）。
- `sendTask`/`resumeTask` 要求 scope 仍 active；`revokeWriteScopeAndCancelTasks` 撤销 scope 并中断其未完成任务，worktree 保留；setup 恢复只把过期 scope 标 `expired`，不自动关闭 active scope。

## Phase 3 P3.2 Memory

- memory 默认关闭；显式开启后使用项目 store `<project>/.tldr/memory/repo` 和可选用户 store `~/.tldr/memory/user/repo`。两个都是独立 git repo，不配置 remote，不发送遥测；项目 store 自动加入项目 `.gitignore`。
- 每次写入先校验路径、frontmatter（description 必填）、大小和 secret，再在 memory-write 锁内检查 repo clean，写文件、`git add` 受影响路径、单次 commit，并在 `runtime/receipts/` 写 receipt。dirty、secret、路径逃逸、超限、read_only 均由错误码拒绝。
- memory 工具 main-only，默认关闭时完全不注册：`memory`（create/str_replace/insert/delete/rename/update_description/apply_patch）、`memory_apply_patch`、`memory_search`、`memory_read`、`memory_status`。搜索和读取只读 committed HEAD，excerpt 和正文都做 secret redact。
- 编译块只在 commit 变化时注入 system prompt：`system/` 编译正文，`reference/`、`people/`、`skills/*/SKILL.md` 只编译路径和 description；过期文件跳过；项目 store 优先，同名用户文件加 diagnostic。
- 自动召回默认关闭；开启后按 stopword 过滤、逐词词法检索、参考 header 和第二人称/命令式 gate，最多注入 `recall.maxItems` 条，并写 surfaced ledger。
- reflection 在 memory repo 的独立 git worktree 中运行。worktree 位于项目控制面之外，由 memory runtime 先注册，再创建 `kind: "memory"` 的 WriteScope；`createWriteScope` 只接受注册表 active、runID 匹配、且确实是该 memory repo worktree 的路径。子会话写入受 scope 的 permissions/tool hook/shell guard 约束，完成后校验、commit、merge；冲突保留 worktree。facts 只把脱敏摘要交给只读 child，落盘文件只含事实文本和 digest；dream 只产出维护报告，不自动删除。

## Phase 3 P3.3 DAG

- `dag.enabled` 默认 false。开启后提供 main-only 工具：`dag_start`、`dag_status`、`dag_node_output`、`dag_retry`、`dag_send`、`dag_amend`、`dag_pause`、`dag_resume`、`dag_cancel`、`dag_list`。`dag_start` 不接受调用方传入 writeScope、allowedRoots、worktree 或路径。
- 定义校验 node id、category XOR agent、依赖存在/无环、prompt 大小和 secret；`write: true` 必须同时 `worktree: true`，否则在产生任何副作用前返回 `E_DAG_WRITE_SCOPE_REQUIRED`。
- 运行记录 `.tldr/dag/runs/<runID>.json`，WAL `.tldr/dag/events/<runID>.jsonl`，结果 `.tldr/dag/results/<runID>/<nodeID>.txt`。每个边界事件先追加 WAL，再原子写 checkpoint；恢复从 checkpoint 重放 WAL，忽略最后一条撕裂行，checkpoint 比 WAL 新时记录 diagnostic。
- 调度使用依赖前沿；`maxParallelNodes` 同时受 `limits.maxParallelTasks` 约束。读节点以 `dagReadOnly` 运行：不借用 plan gate，但 child permissions 和工具 hook 双重 deny edit，shell 固定 read-only profile。写节点按 host worktree -> `kind: "dag"` WriteScope -> child 顺序 admission，复用 active scope 支持 retry，scope 失败使节点和 run 失败但保留 worktree。
- 失败策略为 continue-independent：失败节点的下游 skipped，独立节点继续；run 终态 failed 不自动关闭 active scope，便于显式 retry；completed/cancelled 关闭 scope。user_stop pause 停止 admission、保留 child、要求匹配的 pauseSeq；session shutdown 只停 admission，重启后 reattach。
- 节点 completed 只表示 child 正常结束，**不表示工作已验证**；main 仍需读结果、跑验证、写 PASS ledger 和五道门。控制面 `.tldr/dag` 对模型文件工具 deny。

## Phase 3 P3.4 Docs

- `docs` 是普通 subagent，不在 primary roster 里；它只读源码，只写 `docs/**`、`README.md`、`CHANGELOG.md`、`AGENTS.md`，产品源码、测试、配置和控制面都写不了。
- `docs.enabled` 默认 true，`docs.category` 默认 `writing`；项目级只能把 `docs.enabled` 设为 false 或把 category 指向已知 category。关闭后 `task({ agent: "docs" })` 返回 `E_ROUTE_NO_TARGET`。
- docs 任务必须 `worktree: true`，否则 `spawnTask` 在创建 child 前返回 `E_DOCS_WORKTREE_REQUIRED`；仍走现有 plan/quick gate、TaskRecord、ledger 和 worktree merge，不获得通用写权限。
- 第一层是 agent permissions：`edit *` deny，再 allow 文档路径，控制面 deny 最后覆盖；第二层是 `tool.execute.before` 的 `guardDocsWriteTool`，按 child 的 worktree cwd 解析真实路径，越界、symlink 逃逸和控制面写入返回 `E_PERMISSION_DENIED`。
- docs 的 shell 是 `verify` profile：只允许只读命令和 `limits.verificationCommands` 的 exact argv；`bun run build`、`bun x`、`mkdir` 等返回 `E_SHELL_POLICY`。
- docs 子会话的工具面无 `task`、`subagent`、`browser`、`question`；需要改源码时停止并报告 main，不越权。

## Phase 4 Team

`team.enabled=false` 时团队工具和命令不注册。开启后：

- `/team <request>` 创建 planning TeamRecord，`team_create` 创建成员。成员是一个普通 `TaskRecord` child；不能继续 spawn，深度仍为 1，没有第二个 primary。
- 写成员自动获得 host worktree 和 `kind: "team"` 的 WriteScope（runID=teamRunID，nodeID=成员名，maxTasks=1）；写越界由 P3.1 的 permissions / tool hook / shell guard 三层拒绝。读成员不带 scope。
- 邮箱写在 `.tldr/team/<run>/inbox/<member>/`，发送时按 messageID 去重；投递用现有 `sendTask`，不新开 session；`.delivering-` 在恢复时按 child context 判断 ack 或 requeue。
- 成员状态由 TaskRecord 派生：child 成功只到 `waiting`，main 写 PASS ledger 并 `task_complete` 后才是 `completed`。团队任务板 completed 只表示成员声称完成。
- `/team-status`、`/team-list`、`/team-close`、`/team-cancel`、`/team-prune` 管理生命周期与归档清理；关闭前要求任务终态、无 active 成员，写 `closure.json`；归档写 `.tldr/team/archive/<run>.json`。
- `.tldr/team` 属于控制面，模型文件工具 deny。

## Phase 4 TUI 视图

真实 2.4.2 的 `ui.router` 可以渲染插件页，但插件页没有返回入口；宿主按键在插件页上不生效。因此视图用 `ui.dialog.show` 覆盖层实现，支持弹窗内 `1-4`/`Tab` 切换标签、`r` 刷新、`n`/`p` 翻页，`esc` 由宿主 dialog 栈关闭：

- `/omo-plan`：plan、progress、items、五门状态。
- `/omo-ledger`：ledger attempts、commands、artifact summaries、replay。
- `/omo-artifacts`：artifact path、sha256、bytes、exists、文本预览。
- `/omo-team`：团队列表、活动团队成员状态/邮箱/任务板与已归档团队收据。

视图只读，数据只来自 `opencode-tldr` RPC，不直接读项目文件，不提供 approve/execute/replay/delete 入口。

## 不包含

team 的嵌套与 depth 2、跨设备同步、TUI 写操作、todo-runner、完整 dashboard TUI、npm 发布；独立的计划访谈 TUI 表单和三个只读视图已包含在 `opencode-tldr/tui`。

## 文档

- [配置](docs/configuration.md)
- [命令](docs/commands.md)
- [故障排查](docs/troubleshooting.md)
- [Smoke test](docs/smoke-test.md)

## Skill 与命令清单

- **Skill**：`opencode-tldr` **不自带、也不向宿主注入任何 Skill**（核心工作流已在插件模式指令与代理提示词中内嵌）。OpenCode 里出现的其他 Skill 均来自你本地的用户/项目配置。
  - 第三方 Skill 建议优先搭配垂直领域/代码质量规范类（如 `ponytail`、`design-taste-frontend`、`unslop`），以**纯 `SKILL.md` 形式**加载，避免以第二插件形式或叠加另一套 plan/execute 编排框架与 `opencode-tldr` 冲突。
- **核心命令**（10 个）：`/plan`、`/execute`（支持 `<slug|id|path>` 与 `--worktree`）、`/cancel`、`/stop-continuation`、`/review`、`/quick`、`/approve`、`/status`、`/tasks`、`/task`。
- **TUI 命令**（6 个）：`/omo`、`/omo-plan`、`/omo-ledger`、`/omo-artifacts`、`/omo-team`、`/plan-form`。
- **可选模块命令**：
  - Memory：`/memory-status`、`/memory-search`、`/memory-forget`、`/reflect`、`/dream`、`/memory-facts`
  - DAG：`/dag-status`、`/dag-list`、`/dag-pause`、`/dag-resume`、`/dag-cancel`
  - Team（仅 `team.enabled: true` 时注册）：`/team`、`/team-status`、`/team-list`、`/team-close`、`/team-cancel`、`/team-prune`

## 推荐接入的 MCP

`opencode-tldr` 不自动向宿主注入外部 MCP，建议在 `opencode.jsonc` 按需接入与插件互补的 MCP：

- **强推必装（远程免部署）**：
  - `context7`：`https://mcp.context7.com/mcp`（查询最新官方文档）
  - `grep_app`：`https://mcp.grep.app`（跨开源仓库检索实现）
- **中大型项目推荐**：对应语言的 **LSP MCP**、**`ast-grep` MCP**、**CodeGraph MCP**（提升 `/plan` 影响半径分析与重构准确率）。
- **无需重复装**：文件读写/Git/终端类 MCP（直接使用宿主原生工具）；如需完整 E2E 自动化测试，可在项目内安装 Playwright（通过 `shell` 运行）或按需接入 Playwright MCP。

## 测试

```bash
cd packages/opencode-tldr
bun test
bun test/no-false-success.ts <project> <plan-slug>
```

`bun test` 覆盖 config、router、permissions、shell、plan、task、terminal、evidence、worktree、gates、recovery、review roles、memory、DAG 和 docs。`no-false-success` 读取项目 ledger 与 TaskRecord，任何 PASS 缺 artifact/命令、`succeeded` 缺 result/evidence/evidenceID，或任务假成功都会以非零退出。
