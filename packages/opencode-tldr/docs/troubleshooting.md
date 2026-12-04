# 故障排查

## 插件没有加载

症状：`debug agents` 仍然显示 `build` 和 `plan` 两个可见 primary，或 `task`/`ledger_append` 不存在。

处理：

1. 确认 `opencode --version` 是 `v2.4.2`，并且用 `--standalone` 走隔离 server。
2. 确认 `opencode.jsonc` 的 `plugins` 指向本包绝对路径。
3. 看项目 `.tldr/state/config-error.json`。Phase 1 在 config 校验失败时写这个文件并抛出错误。
4. 确认 `limits.verificationCommands` 至少一条。

## 常见错误码

| 错误 | 场景 | 处理 |
|---|---|---|
| `E_CONFIG` | verificationCommands 为空、路径逃逸、requireApproval=false | 修 `tldr.jsonc` |
| `E_CONFIG_INVALID` | 未知 permission action、非法 model ref、JSONC 解析失败 | 修配置 |
| `E_CONFIG_PROJECT_WIDEN` | 项目级配置试图加 allow、加 MCP、关闭批准、加验证命令 | 只保留 deny/ask 或删除项 |
| `E_PLAN_MISSING` | 没有计划文件、frontmatter 不合法、id/slug 不是安全 token | 写合法计划文件 |
| `E_PLAN_NOT_APPROVED` | `/execute` 时没有匹配批准 | 先 `/approve` |
| `E_PLAN_HASH_MISMATCH` | 计划 intent 改了 | 重新 `/approve` |
| `E_BOULDER_OWNED` | 另一个会话持有 lease | 等对方 `/cancel`，或在那个会话继续 |
| `E_BOULDER_STALE` | 旧 bootEpoch 或 lease 过期 | 再次 `/execute`；必要时 `/cancel` 后重试 |
| `E_TASK_NOT_FOUND` | taskID 不存在 | `/tasks` 查看 |
| `E_TASK_STATE` | 状态机拒绝（如 cancel 已 cancelled、resume 已 running） | 先看 `/task <id>` 与 TaskEvent |
| `E_TASK_DEPTH` | 子会话再 spawn | 由 main 编排，不要嵌套 |
| `E_OUTPUT_MISSING` | 回执到达但没有 result 摘要 | 看 child session 是否真的结束 |
| `E_MODEL_UNAVAILABLE` | 模型不可用 | 换模型/fallback |
| `E_MODEL_QUOTA` | provider 余额/配额不足 | 切 fallback 或充值，不是模型不存在 |
| `E_PERMISSION_DENIED` | 控制面写入、main 写业务文件、子会话调控制工具、docs 写非文档路径 | 用 `task`/`/quick` 或对应命令；docs 只写 `docs/**`、`README.md`、`CHANGELOG.md`、`AGENTS.md` |
| `E_SHELL_POLICY` | shell argv/flag/路径被拒 | 改用允许的只读命令或配置的 verificationCommands |
| `E_STORAGE_LOCKED` | 文件锁被占用 | 等 stale 清理或检查 `.tldr/locks` |
| `E_STORAGE_CORRUPT` | 持久 JSON 损坏 | 从备份/事件重建 |
| `E_RECOVERY_ORPHAN` | 重启后 child 结果需要 main 复核 | `/tasks` 查看，不要当成功 |
| `E_WRITE_SCOPE` | scope 不存在、伪造 ID、绑定不一致、child cwd/metadata 与 scope worktree 不一致、已 revoked/closed、`maxTasks` 用尽、创建时未注册或指向项目根 | 不要把 scope 传给 `task`；由内部 admission 重新创建合法 scope |
| `E_WRITE_SCOPE_EXPIRED` | scope TTL 已过，或 TTL 内已过期才被消费 | 新建 scope；不要把过期 scope 当成仍有效 |
| `E_WRITE_SCOPE_PATH` | 写目标或 patch 目标解析后落在 scope worktree 之外（含 symlink 逃逸） | 只写 scope worktree 内的路径；不要用 symlink 绕过 |
| `E_DAG_WRITE_SCOPE_REQUIRED` | DAG 写节点没声明 `worktree: true`，或调用方传入 `writeScope`/`allowedRoots`/`worktree` | 写节点必须声明 `worktree: true`；scope 由 main 内部创建 |
| `E_DOCS_WORKTREE_REQUIRED` | docs 任务没有 `worktree: true` | docs 只写 worktree 内的文档；由 main 用 `task({ agent: "docs", ..., worktree: true })` 重新派发 |
| `E_ROUTE_NO_TARGET` | `docs.enabled=false` 时调用 docs agent，或 agent/category 未知 | 打开 docs 或改用 `agent: "executor"` + `category: "writing"` |
| `E_EVIDENCE_MISSING` | PASS 没有 artifact summary、空文件、hash 不符、命令失败 | 补真实 artifact/命令或改判 FAIL |

## shell 被拒

Phase 1 的 shell 是 argv 级守卫，不是 shell 解释器：

- 拒绝 `|`、`>`、`;`、`&`、`$()`、反引号。
- 拒绝 `rm`、`mv`、`cp`、`chmod`、`tee`、`dd`、`bash -c`、`sh -c`。
- 拒绝 `find -exec/-execdir/-delete`、`rg --pre`、`git diff --output`、`git --ext-diff/--textconv/--paginate`。
- 拒绝 `git branch` 写参数、`sed w/W`、`sed -i`。
- 所有路径 token realpath 后必须在项目或 worktree 内。

需要跑验证时，把命令写进 `limits.verificationCommands`（exact argv）。execute 模式下 main 只允许这些 argv；executor 子会话有更宽的写 shell，但仍拒绝上面的破坏性参数。scoped WriteScope child 使用 `verify` profile，只允许 exact verificationCommands 和只读命令；`bun run`/`bun x` 只有作为 exact verification command 才可执行，普通脚本命令会被 `E_SHELL_POLICY` 拒绝。docs child 同样使用 `verify` profile；它没有 executor 的写 shell。

## 计划模式写不了业务文件

这是设计行为。plan 模式只允许 `.tldr/plans/*`，progress sidecar 也 deny。业务写入在 `/execute` 后由 executor 子会话完成。

## `/execute` 后 main 写不了文件

这是设计行为。execute 模式 main 是 `edit * deny`；写操作通过 `task` 委派 executor。需要单次小改时用 `/quick "<request>" --files <path>`，它写 QuickRecord、只放行声明文件，并在一次请求后回 main。

## 任务一直 waiting

`waiting` 表示 child 结束或等待输入，不等于成功。用 `/task <id>` 看 result、error 和 replay；需要继续时 `task_resume`，需要放弃时 `task_cancel`。

## 重启后 boulder 不动

旧 bootEpoch 的 boulder 会标 `resumeRequired`，idle 不自动续跑。再次 `/execute` 是用户确认继续的动作；不想继续就 `/cancel`。

## 插件反复 setup/dispose

开发期修改 `packages/opencode-tldr/src/*.ts` 时，宿主可能热重载插件并生成新 bootEpoch，刚创建的 boulder 会被标 `resumeRequired`。这不是生产崩溃：改完源码后重新 `/execute` 即可。生产使用固定版本的包不会在运行中改源码。

## 仍然无法定位

1. 看 `.tldr/logs/plugin.jsonl`（或 `TLDR_LOG` 指定的文件）。
2. 看 `.tldr/state/recovery-<bootEpoch>.json`。
3. 看 `/tasks`、`/task <id>`、`/status`。
4. 用 `bun test` 与 `bun test/no-false-success.ts <project> <slug>` 复现证据问题。
