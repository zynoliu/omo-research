# 配置

## 来源与优先级

从低到高：

1. 内置 defaults（`src/config/defaults.ts`）
2. 全局 `~/.omo/tldr.jsonc`（可用 `TLDR_CONFIG_GLOBAL` / `OMO_V2_CONFIG_GLOBAL` 覆盖路径，兼容旧版 `omo-v2.jsonc`）
3. 项目 `.omo/tldr.jsonc`（可用 `TLDR_CONFIG_PROJECT` / `OMO_V2_CONFIG_PROJECT` 覆盖路径，兼容旧版 `omo-v2.jsonc`）
4. 插件 options（OpenCode 配置里的 `{ package, options }` 形式）
5. 环境变量

数组默认 replace（项目 permissions 例外，见下）。

支持的环境变量：

| 变量 | 作用 |
|---|---|
| `TLDR_CONFIG_GLOBAL` / `OMO_V2_CONFIG_GLOBAL` | 全局配置路径 |
| `TLDR_CONFIG_PROJECT` / `OMO_V2_CONFIG_PROJECT` | 项目配置路径 |
| `OMO_V2_PROFILE` | profile 名 |
| `OMO_V2_MAIN_MODEL` | `provider/model[#variant]` |
| `OMO_V2_PLAN_DIR` | 计划目录（必须在项目内） |
| `OMO_V2_REQUIRE_APPROVAL` | `true`/`false`；Phase 1 必须 true |
| `OMO_V2_STORAGE_ROOT` | `.omo` 根（必须在项目内） |
| `OMO_V2_MAX_CONTINUATIONS` | 续跑上限 |
| `OMO_V2_SUBAGENT_DEPTH` | 子 agent 深度 |
| `OMO_V2_VERIFICATION_COMMANDS` | JSON 数组，如 `[["bun","test"]]` |
| `OMO_V2_LOG` | 额外 JSONL 日志路径 |

## 最小配置

```jsonc
{
  "schemaVersion": 1,
  "limits": {
    "verificationCommands": [{ "argv": ["bun", "test"] }]
  }
}
```

`limits.verificationCommands` 为空时插件返回 `E_CONFIG`，不会注册命令或工具。这是 Phase 1 的有意前置条件：没有验证命令就没有可重放的证据。

## 完整字段

```jsonc
{
  "schemaVersion": 1,
  "profile": "phase1",
  "storage": {
    "root": ".omo",
    "retentionDays": 30,
    "maxTaskRecords": 200,
    "maxArtifactBytes": 52428800
  },
  "main": {
    "model": { "providerID": "google", "id": "gemini-3.5-flash-lite" },
    "fallback": [{ "providerID": "google", "id": "gemini-3.5-flash-lite" }],
    "system": "可选，覆盖 main 的 system prompt"
  },
  "plan": {
    "planDir": ".omo/plans",
    "requireApproval": true
  },
  "categories": {
    "quick": {
      "model": { "providerID": "google", "id": "gemini-3.5-flash-lite" },
      "promptAppend": "Minimal overhead.",
      "tools": { "deny": ["subagent", "browser"] }
    }
  },
  "agents": {
    "executor": {
      "model": { "providerID": "google", "id": "gemini-3.5-flash-lite" },
      "permissions": [
        { "action": "*", "resource": "*", "effect": "allow" },
        { "action": "subagent", "resource": "*", "effect": "deny" }
      ]
    }
  },
  "skills": { "disabled": [] },
  "mcp": { "disabled": [], "allowlist": ["context7", "grep_app"] },
  "limits": {
    "maxParallelTasks": 1,
    "maxContinuations": 20,
    "taskTTLHours": 168,
    "subagentDepth": 1,
    "verificationCommands": [{ "argv": ["bun", "test"] }]
  },
  "writeScope": {
    "enabled": true,
    "maxTasks": 4,
    "ttlMinutes": 120
  },
  "docs": {
    "enabled": true,
    "category": "writing"
  },
  "team": {
    "enabled": false,
    "maxMembers": 4,
    "maxParallelMembers": 2,
    "maxMessages": 1000,
    "maxMessageBytes": 32768,
    "maxUnreadBytes": 262144,
    "maxWallClockMinutes": 120
  }
}
```

模型名是示例；以 `opencode models` 的实际可用模型为准。`variant` 是宿主 reasoning 档的表达，没有独立的 `reasoning` 字段。

## 项目级收窄

项目 `.omo/tldr.jsonc` 只能收窄安全字段，违反返回 `E_CONFIG_PROJECT_WIDEN`：

- `agents.*.permissions`：只能追加 `deny`/`ask`，不能新增 `allow`；追加的规则会与全局/默认权限合并，base 的 `* allow` 保留。
- `mcp.allowlist`：只能删除，不能新增。
- `plan.requireApproval`：只能 `true`，不能关闭。
- `limits.verificationCommands`：只能删除，不能新增。
- `limits.maxParallelTasks` / `subagentDepth`：不能调高。
- `writeScope`：只能 `enabled: false`；`maxTasks` / `ttlMinutes` 只能调低，不能调高。
- `dag`：不能 `enabled: true`；`maxNodesPerRun` / `maxRunsPerSession` / `maxParallelNodes` / `maxPromptBytes` / `maxResultBytes` 只能调低。
- `docs`：`enabled` 只能设 false，不能开启；`category` 必须指向已知 category。
- `team`：不能 `enabled: true`；`maxMembers` / `maxParallelMembers` / `maxMessages` / `maxMessageBytes` / `maxUnreadBytes` / `maxWallClockMinutes` 只能调低。
- `memory`：不能 `enabled: true`；`scope` 只能收窄（`both` → `project`/`user`/`none`，`project`/`user` → `none`）；`facts`/`reflection`/`dream`/`recall` 不能 `enabled: true`；`sync.enabled` 不能开启。
- `main.model` / `plan.model` / `agents.*.model` / `fallback` / `modelLocked`：项目级不可写。

`plan.planDir` 与 `storage.root` 可以由项目级设置，但解析后必须在项目根内。

## 权限 action

逻辑 action 到宿主 key：`write`/`patch` → `edit`，`shell` → `shell`，`subagent` → `subagent`，`task` → `subagent`，其余同名。未知 action 在配置校验时报 `E_CONFIG_INVALID`。

## 模式权限

| 模式 | edit | shell | 说明 |
|---|---|---|---|
| main | deny | read-only | 写操作委派 task/executor |
| plan | 只允许 `.omo/plans/*`，progress sidecar deny | read-only | 计划文件由 main 写 |
| execute | deny | verify allowlist | main 验证；executor 子会话可写 |
| review | deny | read-only | 只读评审 |
| quick | allow | read-only | 显式 `/quick`，写 agent spawn 需要 QuickRecord |

控制面 `.omo/tasks|approvals|boulder|ledger|state|locks|quick|artifacts|notepads|logs|scopes|dag|memory` 在所有模式最后 deny。

## DAG

| 字段 | 默认 | 范围 | 说明 |
|---|---|---|---|
| `dag.enabled` | `false` | boolean | 关闭时 `dag_start` 返回 `E_DAG_DISABLED`，工具不注册 |
| `dag.maxNodesPerRun` | `64` | 1..64 | 每个 run 的最大节点数 |
| `dag.maxRunsPerSession` | `8` | 1..16 | 同一 main session 的活跃 run 上限 |
| `dag.maxParallelNodes` | `2` | 1..8 | resident 上限；实际 min(此值, `limits.maxParallelTasks`) |
| `dag.maxPromptBytes` | `262144` | >0 | 单节点 prompt 字节上限 |
| `dag.maxResultBytes` | `262144` | >0 | 结果文件截断上限 |
| `dag.retentionDays` | `7` | — | 终态 run 保留 |

## Docs

| 字段 | 默认 | 说明 |
|---|---|---|
| `docs.enabled` | `true` | false 时不注册 `docs` profile，`task({ agent: "docs" })` 返回 `E_ROUTE_NO_TARGET`，文档工作回到 writing + executor |
| `docs.category` | `writing` | docs 任务省略 category 时使用；必须指向已知 category |

docs 任务的写法：

```ts
task({ agent: "docs", category: "writing", description, prompt, worktree: true })
```

- 必须 `worktree: true`；缺少时返回 `E_DOCS_WORKTREE_REQUIRED`。
- 只允许写 `docs/**`、`README.md`、`CHANGELOG.md`、`AGENTS.md`；写 `src/**`、测试、配置或 `.omo/**` 返回 `E_PERMISSION_DENIED`。
- shell 使用 `verify` profile：只读命令和 `limits.verificationCommands` 的 exact argv；普通 `bun run`、`bun x`、`mkdir`、`rm` 拒绝。
- docs 仍走 plan/quick gate、TaskRecord、ledger、gate 和 worktree merge；docs agent 本身没有 `task`/`subagent` 工具，不能继续派发。

## Memory

| 字段 | 默认 | 说明 |
|---|---|---|
| `memory.enabled` | `false` | 关闭时零 memory block、零 memory 工具、零网络 |
| `memory.scope` | `project` | `project`/`user`/`both`/`none`；`both` 读两个 store，写默认 project |
| `memory.projectDir` | `.omo/memory` | 项目 store 根；repo 在 `<root>/repo`，runtime 在 `<root>/runtime` |
| `memory.userDir` | `~/.omo/memory/user` | 用户 store 根；显式启用 user/both 时使用 |
| `memory.maxFileBytes` | `262144` | 单 memory 文件上限 |
| `memory.facts.enabled` | `false` | idle 后提取事实；输入按 event caps 脱敏 |
| `memory.reflection.enabled` | `false` | step-count/compaction 自动 reflection；`/reflect` 手动不受此开关限制 |
| `memory.dream.enabled` | `false` | idle/shutdown 自动 dream；手动 `/dream` 可用 |
| `memory.recall.enabled` | `false` | 自动召回；显式 `memory_search` 始终可用 |
| `memory.recall.mode` | `lexical` | `judge` 预留；当前实现 lexical 并记录模式 |
| `memory.recall.maxItems` | `2` | 每 turn 最多注入条数，1..5 |
| `memory.sync.enabled` | `false` | 只支持 false；true 返回 `E_CONFIG_MEMORY_SYNC_UNSUPPORTED` |

memory repo 是不配置 remote 的独立 git repo；每次写入一条 commit，HEAD 是权威，dirty 时拒绝读写。

## WriteScope

WriteScope 是 DAG 写节点和 memory reflection 使用的、run 级、单 worktree 的写入授权。它不是 plan approval 的替代品，也不能让计划任务绕过 `/approve`：scope 校验先于 plan/quick 分支，plan 任务仍然需要批准。

| 字段 | 默认 | 范围 | 说明 |
|---|---|---|---|
| `writeScope.enabled` | `true` | boolean | `false` 时创建 scope 返回 `E_WRITE_SCOPE` |
| `writeScope.maxTasks` | `4` | 整数 1..8 | 一个 scope 允许的 spawn/retry 次数；用尽后返回 `E_WRITE_SCOPE` |
| `writeScope.ttlMinutes` | `120` | 整数 1..1440 | scope 有效期；过期后返回 `E_WRITE_SCOPE_EXPIRED` |

内部创建时传入的 `ttlMinutes` / `maxTasks` 不能高于配置值，也不能低于 1；越界返回 `E_WRITE_SCOPE`。项目级只能关闭或调低配置，调高或重新启用返回 `E_CONFIG_PROJECT_WIDEN`。

WriteScope 记录保存在 `<storage.root>/scopes/<scopeID>.json`，receipt 在 `<scopeID>/receipt.json`，锁在 `scopes/locks/<scopeID>.lock`。`.omo/scopes` 属于控制面，模型文件工具不能写入；scope 由 DAG admission、memory reflection 或 Phase 4 `/team` 在内部创建，`task` 工具没有 scope/root/path 参数。

scoped child 的 session cwd 必须 canonicalize 到 scope worktree；cwd 或 metadata 不一致返回 `E_WRITE_SCOPE`。scoped child 的 permissions 先 `edit * deny`，再放行 worktree 绝对/相对写路径；宿主的相对工具路径不会展开绝对 worktree allow，因此补 `edit *`/`**` relative allow 和项目 raw/canonical/relative deny，控制面 deny 仍最后。`tool.execute.before` 仍是精确 worktree 边界。scoped child 的 shell 使用 `verify` profile，只允许 `limits.verificationCommands` 的 exact argv 和只读命令；`bun run`、`bun x` 只有作为 exact verification command 才可执行，普通 `write` profile 的 `mkdir`/`bun run`/`bun x` 不会放行。
