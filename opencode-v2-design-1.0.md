# OpenCode V2 插件 1.0 详细设计

> 状态：Draft 1.0  
> 日期：2026-11-29  
> 设计基线：Native-first  
> 宿主：OpenCode 2.4.2  
> 实现：`packages/omo-v2` 兄弟包薄适配  
> 关联材料：`opencode-v2-pre-design.html`、`parity-matrix.json`、`skill-inventory.json`、`skill-mcp-inventory.json`

## 0. 文档定位

这份 1.0 文档把前面讨论过的决策写成可执行的详细设计。它覆盖 Phase 0 和 Phase 1 的决策、接口、状态和验收；Phase 2、Phase 3 给出架构边界和接口预留，不展开到每个函数。

已定决策：

- **设计模型**：Native-first。并集只用于能力清单，不用于设计语义。
- **实现形态**：B，兄弟包薄适配。复用 OmO 的 host-neutral 包，V2 宿主原语做任务底座，fazulfi fork 只做参考。
- **入口**：一个 main primary。plan 是 main 的模式，不是第二个 primary，也不是 subagent。
- **计划访谈**：main 加载 `ulw-plan` 风格 skill 做访谈；planner 是可选的分析 subagent，不做访谈。
- **执行**：2A，main 的 execute 模式加 `ulw-execute` 风格 skill、boulder、`experimental.idle` 续跑。默认不建 todo-runner agent。

建议的第一步：

- **Phase 0 feasibility spike**：一次性 demo，验证宿主机制，不承诺代码沿用。是否先做由评审确认。

## 1. 目标与非目标

### 1.1 目标

1. 一个 main 编排者，保留 Intent Gate、计划访谈、委派、只读验证和最终交付。
2. 全量劳动力层：Native 7 个 task agent 加 OpenCode 并集角色，按阶段激活。
3. Native 级任务底座：状态、通知、恢复、隔离、证据、取消、续跑。
4. 计划与执行分离：`/plan` 进计划模式，`/execute` 进执行模式，plan gate 可见。
5. Category 作为模型、变体、推理档、prompt 增量，不是独立 agent。
6. 工具权限硬边界：permissions 优先，context filtering 只做请求级呈现。
7. 先端到端，再可靠，再完整。

### 1.2 非目标

1. 不做四个 primary 的角色菜单。
2. 不在 Phase 1 做完整 TUI。
3. 不在 Phase 1 做 team、DAG、memory。
4. 不重写 V2 的 child session、Job、worktree、storage。
5. 不追求跨宿主（Native/Senpi）双运行时。
6. 不把 OpenCode 插件的行为当作设计语义。

### 1.3 成功标准

1. 一个真实小任务从 `/plan` 到 `/execute` 完成：计划文件、审批、委派、diff、验证、checkbox、证据都可观察。
2. 计划模式不能写 `.omo/plans` 以外的业务文件，不能绕过 shell 守卫。
3. Category 能解析出预期模型、变体、prompt 增量和工具收窄。
4. 子任务能 spawn、收集、取消、查询、续跑。
5. 重启后不会把 running 当成成功，orphan 能被识别。
6. 子 agent 的自述不被当作完成证据，main 能独立验证。

## 2. 设计原则

1. **Native-first**：入口、计划、执行、任务生命周期、验证纪律以 Native 为准。
2. **宿主拥有循环**：OmO 不实现自己的模型/工具循环，只通过 V2 插件 API 注入策略。
3. **一个 main**：所有人类对话和最终决策留在 main；子 agent 只做有界工作。
4. **能力并集，按阶段激活**：矩阵保留全部能力，默认激活 Native 核心。
5. **权限是硬边界**：工具策略先写 permissions，再用 context 做请求级呈现。
6. **证据优先**：PASS 必须指向非空 artifact；没有证据就不算完成。
7. **薄适配**：任务底座用宿主原语，插件只做索引、控制面、证据和恢复。
8. **实验接口隔离**：`experimental.idle`、`experimental.model.resolve` 等包在 adapter 层，pin 版本。

## 3. 总体架构

```text
用户
  -> /plan /execute /review /goal 等命令
  -> main primary
       -> plan 模式（访谈、计划文件、plan gate）
       -> execute 模式（boulder、五道门、续跑）
  -> task 工具（agent + category 解析）
  -> V2 child session + Job + background-result
  -> executor / explore / librarian / reviewer
  -> main 只读验证
  -> 证据账本 + artifact
```

### 3.1 分层

| 层 | 职责 | 不做什么 |
|---|---|---|
| 命令层 | `/plan`、`/execute`、`/review`、`/goal`、`/stop-continuation` | 不直接改业务代码 |
| main 层 | 对话、访谈、决策、委派、验证、综合 | 不执行重活，不写业务代码（quick 例外） |
| 模式层 | plan、execute、review、quick 的 instructions/permissions | 不是第二个 primary |
| 劳动力层 | agent roster、category 解析、task 包装 | 不拥有宿主循环 |
| 底座层 | V2 child session、Job、worktree、storage、artifact | 不重复造任务引擎 |
| 证据层 | task record、boulder、ledger、artifact、QA 报告 | 不把自述当证据 |

### 3.2 模块

```text
packages/omo-v2/
  src/
    plugin.ts              # Plugin.define, setup, cleanup
    commands/              # /plan /execute /review /goal /stop-continuation
    modes/                 # plan/execute/review/quick state and instructions
    agents/                # main, plan, planner, consultant, reviewer, executor...
    categories/            # category registry, model chain, prompt delta, tools
    routing/               # agent + category resolution, gates, fallback
    task/                  # task tool, control tools, records, notification, recovery
    plan/                  # plan file, plan gate, approval
    execute/               # boulder, notepad, ledger, five gates, continuation
    prompt/                # layers, placement, context injection, compaction
    permissions/           # agent permissions, shell guard, tool filtering
    storage/               # boulder, task index, mode state
    skills/                # skill registration and loading
    mcp/                   # MCP registration, allowlist
    observability/         # task status, logs, events
    adapters/              # V2 experimental API isolation
  test/
  prototype/               # Phase 0 only, not imported by src
```

### 3.3 依赖边界

- 只使用 `@opencode/plugin`、`@opencode/client`、`@opencode/schema` 的公开入口。
- 不 import `@opencode-ai/plugin` 或 `@opencode-ai/sdk` 的 V1 入口。
- 复用 OmO 的 `prompts-core`、`model-core`、`delegate-core`、`config`、`shared-skills`，通过 workspace 依赖。
- 如果某个包和 Senpi/V1 耦合太深，按 SUL 复制必要模块并保留声明，不硬接。
- `prototype/` 不被 `src/` import；Phase 0 结束后归档或删除。

## 4. 入口与模式

### 4.1 一个 main primary

- 只注册一个可见 primary：`main`。
- 内置 `plan` primary 隐藏或移除，不暴露为第二个入口。
- `plan` 是 main 的模式，不是 agent。
- 子 agent 全部是 `mode: subagent`，不出现在 primary 选择器。

### 4.2 命令

| 命令 | 作用 | 状态 |
|---|---|---|
| `/plan` | 进入 plan 模式，加载 plan skill，切只读权限 | phase 1 |
| `/execute` | 退出 plan 模式，进入 execute 模式 | phase 1 |
| `/review` | 进入 review 模式，调 code-reviewer/qa/gate | phase 2 |
| `/goal` | 单目标循环，复用 V2 goal 或插件实现 | phase 2 |
| `/stop-continuation` | 停止 boulder/goal 的自动续跑 | phase 2 |

### 4.3 模式状态机

```text
idle/main
  --/plan--> plan (sticky)
  --/execute--> execute
  --/plan--> plan
execute
  --done--> idle/main
  --blocked--> paused
  --/stop-continuation--> idle/main
plan
  --/execute--> execute
  --cancel--> idle/main
```

状态写入 session metadata 或插件 storage，TUI 必须可见。命令写状态，关键字只读状态并注入指令。

### 4.4 关键字

- `plan`、`execute`、`ulw`、`team`、`hyperplan` 作为软入口，只注入指令。
- 不改变 permissions，不绕过 plan gate。
- detector 要剥离代码块、引号、否定、路径、长标识符。
- 关键字与命令冲突时，命令优先。

## 5. 计划

### 5.1 访谈

- main 在 plan 模式加载 `ulw-plan` 风格 skill。
- skill 定义：问题顺序、停止条件、决策记录格式、计划模板、何时委派 planner、何时进 review。
- main 拥有访谈和最终计划，planner 不做访谈。

### 5.2 计划文件

- 路径：`.omo/plans/<slug>.md`。
- 所有权：main 写、main 改、main 批准。
- planner 只写自己的草案或返回文本，不写最终计划。
- plan-reviewer 只评审最终计划文件。

### 5.3 计划子 agent

| 角色 | 职责 | 不做什么 |
|---|---|---|
| planner（可选） | 代码库分析、方案对比、草案、open questions | 不访谈用户，不写最终计划 |
| plan-consultant | 计划前缺口分析、风险、必须问的问题 | 不写文件，不 spawn |
| plan-reviewer | 只评审最终计划，one-shot | 不读内联计划，不改文件 |

Native 基线没有 planner。planner 是 OpenCode 参考角色，默认不激活；如果它的输出只是文本分析和问题列表，可以并入 plan-consultant。

### 5.4 Plan gate

spawn plan-consultant 或 plan-reviewer 必须同时满足：

1. 用户明确请求计划。
2. 本会话触碰过 `.omo/plans/*.md`。
3. 尚未执行 `/execute`。

不满足时拒绝 spawn，并返回原因。plan gate 检查命令/状态，不检查关键字。

Phase 1 的 plan gate 先用于 `/execute` 批准：计划未批准时不能进入执行。plan-consultant 和 plan-reviewer 在 Phase 2 接入，gate 条件不变。

### 5.5 Plan 模式权限

- `edit` 只允许 `.omo/plans/*`。
- `write` 只允许 `.omo/plans/*`。
- `shell` 只允许只读白名单：`git status`、`git log`、`git diff`、`git show`、`ls`、`find`、`rg`、`cat`、`jq`、`pwd`、`wc` 等。
- 禁止 `rm`、`mv`、`cp`、`chmod`、`npm install`、`bun install`、`git commit`、`git push`、重定向写入。
- 所有 shell 调用经过 `tool.execute.before` 守卫；拒绝时返回明确错误。

## 6. 执行

### 6.1 入口

- `/execute` 切到 execute 模式，加载 `ulw-execute` 风格 skill。
- main 读 boulder 和计划，建立 todo。
- 每个计划项：解析 category/agent，spawn executor，收集结果，main 验证，勾选，写证据。

### 6.2 Boulder、notepad、ledger

- `boulder`：`.omo/boulder.json`，记录 active plan、当前项、status、session ids、worktree path。
- `notepad`：记录 learnings、decisions、issues、problems，委派前读，委派后写。
- `ledger`：证据账本，记录每个 PASS 的 artifact、命令、diff、风险。

### 6.3 五道门

每个计划项必须经过：

1. 计划重读：确认当前项和验收标准。
2. 自动验证：诊断、类型检查、构建、测试。
3. Manual QA：真实 surface 跑一遍，保留 artifact。
4. 对抗 QA：尝试反例、边界、回滚。
5. 清理回执：临时进程、端口、worktree、截图、日志清理。

Phase 1 先做 1、2、5 的最小版；3、4 在 Phase 2 完整化。

### 6.4 续跑

- 使用 `ctx.session.hook("experimental.idle")`。
- 读取 boulder 和计划 checklist。
- 还有未完成项、状态 active/paused、plan 可解析时，注入下一条 continuation。
- 连续继续有上限；重复签名停止；失败/中断不触发 idle 的场景单独处理。
- 重启后服务恢复，boulder 状态不自动假装成功。

### 6.5 为什么不建 todo-runner agent

Native 没有 todo-runner。执行循环由 main 加载 skill 主持，扩展组件负责续跑和状态。Atlas 是 OpenCode 的 conductor，只作为参考。

默认不建 todo-runner agent。只有 main 的上下文成本被实测证明是瓶颈时，才考虑 Atlas 式 conductor：

- subagent conductor 需要 `experimental.subagent_depth=2`。
- conductor 不能直接问用户，open questions 返回 main。
- conductor 是偏离 Native 的可选方案，不是默认。

### 6.6 隔离

- Phase 1：读任务可并行，写任务串行；或使用单个 worktree。
- Phase 2：并行写任务使用 worktree；child session 与 worktree 的组合需要 spike。
- merge、清理、保留 patch/branch 的规则在 Phase 2 定义。

## 7. 劳动力层

### 7.1 默认激活与可选

| 类别 | 角色 | 默认 |
|---|---|---|
| 核心 | main | 是 |
| 核心 | plan 模式 | 是 |
| 核心 | executor | 是 |
| 核心 | explore、librarian | 是 |
| 核心 | plan-consultant、plan-reviewer | Phase 2 |
| 核心 | code-reviewer、qa-executor、gate-reviewer | Phase 2 |
| 可选 | planner | 否，可并入 plan-consultant |
| 可选 | oracle | 按需 |
| 可选 | multimodal-looker | 按需 |
| 可选 | deep-executor | 按需，只有需要自主多步/spawn 时 |
| 可选 | todo-runner | 不建 agent；execute 模式 |
| 可选 | docs | 不建 agent；writing category + executor |

### 7.2 角色契约

每个角色必须有：

1. 唯一触发条件。
2. 输入 artifact。
3. 输出 artifact。
4. 工具面。
5. 停止条件。
6. 验收标准。

如果两个角色只差 prompt 或模型，合并成 category；如果差工具面、生命周期、spawn 权限或审批门，保留为 agent。

### 7.3 Category

Category 是路由和修饰层，不是 agent。

| 字段 | 决定者 | 冲突规则 |
|---|---|---|
| 角色身份、prompt 主体 | agent | agent 优先，category 只追加 |
| 工具面 | agent permissions | category 只能收窄，deny 优先 |
| 生命周期、能否 spawn | agent | agent 优先，受 depth 限制 |
| 模型链 | category | category 链优先，agent model 为链尾 |
| 变体、推理档 | category | category 优先，provider 不支持时失败或降级 |
| prompt 增量 | category | 追加在角色 prompt 之后，不替换 |
| 采样参数 | category | category 优先，agent request 放 provider 特定设置 |
| requiresModel、门控 | category | 解析阶段完成，失败走 fallback 或报错 |
| 任务 brief | main | 与 category 增量分开，放 user message |

### 7.4 Agent 加 Category 解析

```text
task({
  agent?: string,
  category?: string,
  description: string,
  prompt: string,
  model?: string,
  sessionID?: string
})
```

解析顺序：

1. 只给 agent：用 agent 默认模型、prompt、工具、生命周期。
2. 只给 category：解析到通用 executor，category 提供模型、变体、推理、prompt 增量、工具收窄。
3. agent 加 category：agent 决定角色、工具、生命周期；category 决定模型链、变体、推理、prompt 增量；工具只收窄。
4. 都不给：报错，不默认落到 main。
5. 模型链解析失败：先 fallback，仍失败则报错，不静默换模型。
6. requiresModel 不满足：拒绝 spawn，返回明确原因。

### 7.5 重叠处理

| 重叠 | 处理 |
|---|---|
| main / plan | plan 是 main 模式，不是第二入口 |
| main / executor | main 只做单文件、位置明确、可逆的 quick；其余走 executor |
| executor / deep-executor | 只差 prompt/model 就合并为 executor 加 deep category；需要 spawn 才保留 |
| executor / todo-runner | todo-runner 不建 agent；execute 模式 |
| planner / plan-consultant | planner 只出草案/分析；否则并入 consultant |
| oracle / code-reviewer / gate-reviewer | 顾问、代码质量、最终验收，触发和输出不同 |
| docs / writing + executor | 先合并，出现独立文档工具链再拆 |

## 8. 任务底座

### 8.1 V2 原语

- `ctx.session.create({ parentID, agent, model, title })`：创建子会话。
- 内置 `subagent` 工具：spawn、follow-up、background result。
- `Job` 表与 `SubagentJob`：持久化、恢复、取消。
- `<background-result kind="subagent">`：子会话完成通知。
- `experimental.idle`：父会话空闲时的续跑入口。
- `ctx.worktree`：隔离。
- `ctx.storage`：插件状态。

### 8.2 Task 工具

| 工具 | 作用 |
|---|---|
| `task` | spawn 或续跑子任务，支持 agent/category |
| `task_send` | 向运行中或已完成的子任务发 follow-up |
| `task_output` | 读取子任务状态和最后输出 |
| `task_cancel` | 取消子任务 |
| `task_resume` | 恢复可恢复的子任务 |
| `task_list` | 列出当前会话的子任务 |

`task` 优先包装 V2 的 child session + background result 路径。Phase 0 要验证：不经过内置 `subagent` 工具，直接 `session.create({ parentID })` + `session.prompt` 是否也会产生完成通知。如果不产生，就用内置 `subagent` 作为 spawn 路径，或补一个内部 adapter。

### 8.3 TaskRecord

```ts
type TaskRecord = {
  id: string
  parentSessionID: string
  childSessionID?: string
  agent: string
  category?: string
  description: string
  status: "queued" | "running" | "waiting" | "succeeded" | "failed" | "cancelled" | "lost"
  createdAt: number
  updatedAt: number
  notificationID?: string
  worktree?: string
  evidence?: Evidence
  error?: string
}
```

TaskRecord 是索引和展示层，不是生命周期唯一来源。child session 和 Job 是生命周期来源；插件记录用于控制面、恢复和证据。

### 8.4 通知

- 子会话完成时，父会话收到 `<background-result kind="subagent">`。
- main 被唤醒后读结果，更新 TaskRecord，决定继续、重试、取消或升级。
- 通知失败时，TaskRecord 保持 running/waiting，启动时对账。

### 8.5 恢复

启动时：

1. 读取 TaskRecord 和 V2 session/Job 状态。
2. session 仍活跃：恢复等待，不重复 spawn。
3. session 已结束但 record running：标记 lost，要求 main 复核。
4. session 已结束且 record 成功：保留证据。
5. session 不存在：标记 lost，清理 worktree。

Phase 1 只做最小 orphan 检测；Phase 2 做完整对账。

### 8.6 证据合同

```ts
type Evidence = {
  changedFiles: string[]
  commands: { command: string; exitCode: number; outputPath?: string }[]
  artifacts: string[]
  risks: string[]
  verdict: "PASS" | "FAIL" | "BLOCKED"
}
```

PASS 必须至少有一个非空 artifact；没有 artifact 的 PASS 不接受。

## 9. 提示词拼装

### 9.1 层

1. 模型核心：按 provider/model 选核心提示词。
2. 宿主转换：把工具名、权限、任务系统映射到 V2。
3. 模型核心 frame：保存工具、权限、上下文，按运行时模型重建。
4. Agent 角色 prompt：身份、工作流、工具策略。
5. Category 增量：为什么选这个分类、完成是什么样。
6. 上下文注入：AGENTS.md、rules、memory、skills。
7. 模式注入：plan、execute、review、ultrawork。
8. 任务 brief：main 写的六段式任务说明。

### 9.2 放置

- 稳定前缀：模型核心、宿主转换、角色 prompt、category 增量放 system。
- 易变上下文：AGENTS.md、rules、memory、skills、任务 brief 放 user 或 system 的动态段。
- Category 增量在角色 prompt 之后、上下文注入之前。
- 任务 brief 在 user message，不重复 category 增量。
- 同一角色换模型时，模型核心和 frame 重建，角色和 category 不重复。

### 9.3 压缩与缓存

- 使用 V2 compaction；boulder、notepad、ledger 持久化，不依赖会话历史。
- 压缩后重新注入 active plan 和 objective。
- 稳定前缀保持缓存；不要把日期、环境、当前任务放在最前面。
- Phase 1 记录每个 agent/category 的 prompt token 估算；Phase 2 做预算。

## 10. 工具与权限

### 10.1 权限模型

- Agent 的 `permissions` 是硬边界。
- Session 可以在 agent 规则之上追加 permissions。
- 权限顺序：默认 → agent → session → 插件守卫。agent/session 规则是 last-match-wins；插件 `restrict`/deny 层是单调 deny，不能被上层覆盖。
- 工具过滤用 `SessionContext.tools` 做请求级呈现，不替代 permissions。

### 10.2 只读 shell

- Plan 和 reviewer 使用只读命令白名单。
- 通过 `tool.execute.before` 检查命令；shell hook 做二次守卫。
- 禁止重定向写入、管道写入、`tee`、`dd`、`rm`、`mv`、`cp`、`chmod`、`git commit`、`git push`。
- 需要写时用 `edit`/`write` 专用工具，并经过 plan 目录或业务权限。

### 10.3 Code Mode

- Code Mode 的目录可能包含未在 `event.tools` 展示的工具。
- 不能只靠删除 `context.tools` 当安全边界。
- 硬边界写在 permissions；不能用的工具要在 snapshot 前 deny。

### 10.4 破坏性操作

- `rm -rf`、`git reset --hard`、`git clean -fd`、`git push --force`、发布、部署、发送消息、删除数据必须经过权限门和用户确认。
- 自动继续只适用于可逆操作。

### 10.5 Spawn 深度

- V2 默认 `experimental.subagent_depth=1`。
- executor 不能再 spawn。
- plan-consultant、plan-reviewer、code-reviewer、qa、gate 默认不 spawn。
- 如果启用 Atlas 式 conductor，需要 depth 2，并在 UI 标明。

## 11. 配置与分发

### 11.1 插件加载

开发：

```jsonc
{
  "plugins": ["/absolute/path/to/omo-v2"]
}
```

生产：

```jsonc
{
  "plugins": [
    { "package": "omo-v2", "options": { "profile": "default" } }
  ]
}
```

### 11.2 `omo-v2.jsonc`

```jsonc
{
  "version": 1,
  "profile": "default",
  "main": { "model": "provider/model#variant", "fallback": ["provider/model"] },
  "plan": { "model": "provider/model#variant" },
  "categories": {
    "deep-high": {
      "model": "provider/model#variant",
      "fallback": ["provider/model"],
      "prompt_append": "...",
      "tools": { "deny": ["browser"] }
    }
  },
  "agents": {
    "executor": { "model": "provider/model", "permissions": [] }
  },
  "skills": { "disabled": [] },
  "mcp": { "disabled": [] }
}
```

### 11.3 配置面

- 使用 `plugins` 的 options 加独立 `omo-v2.jsonc`。
- 不新增顶层 `[opencode-v2]`。
- V1 配置由 V2 自动归一化，不重写用户文件。
- 配置 schema 版本化，未来迁移有 `version`。

### 11.4 分发

- 首选 `packages/omo-v2` 在 OmO monorepo 内，复用 workspace 包。
- 如果 monorepo 耦合不可接受，拆分独立 repo，vendor 必要包。
- 版本 pin V2 2.4.2；实验 API 在 adapter 层。
- 许可证：OmO 复用部分按 SUL，OpenCode 部分 MIT；分发保留声明，修改版标注。

## 12. 技能与 MCP

### 12.1 技能

- 复用 OmO 的 `shared-skills` 和 Native 的 `ulw-plan`、`ulw-execute`、`ulw-loop`、`mass-ulw`、`ulw-research`、`hyperplan` 等。
- 通过 `ctx.skill.transform` 注册；技能路径、触发方式、默认启用写进 inventory。
- Phase 1 只启用计划、执行、调试、评审相关技能；其他按需。

### 12.2 MCP

- 内置 `context7`、`grep_app` 第一批迁移。
- `websearch` 用 V2 宿主能力，不重复注入。
- `lsp` 单独 spike，确认 V2 LSP 宿主面和 OmO lsp MCP 是否重叠。
- skill MCP 和用户 MCP 按需加载，默认不进常驻工具面。
- MCP env/headers 使用 allowlist，不把 secret 写进配置 dump。

### 12.3 Inventory

- 技能清单：`skill-inventory.json`。
- MCP 清单：`skill-mcp-inventory.json`。
- 每个宿主的实际打包清单按构建产物复核。

## 13. 可观测与 UX

### 13.1 命令

- Phase 1：`/plan`、`/execute`、`/stop-continuation`。
- Phase 2：`/review`、`/goal`、`/task`、`/tasks`。
- 命令写状态，TUI 显示当前模式。

### 13.2 任务状态

- 最小：`task_list`、`task_output`、`task_cancel`。
- Phase 2：TUI 任务列表、状态徽标、通知、失败原因。

### 13.3 计划审批

- main 展示计划摘要、风险、验收标准。
- `/execute` 是显式批准。
- 未批准的计划不能被 executor 执行。

### 13.4 日志与证据

- 结构化日志：sessionID、taskID、agent、category、tool、status、duration、tokens。
- 证据路径写进 ledger；PASS 指向 artifact。
- 不把完整 prompt 和 secret 写进日志。

## 14. 安全与信任

1. 子 agent 自述不可信；main 读 diff、跑命令、看 artifact。
2. Prompt injection：仓库内容、网页、MCP 输出都视为不可信；工具权限和 plan gate 不因文本改变。
3. MCP：env/headers allowlist；默认不加载未知 server。
4. Secrets：不进 memory、不进日志、不进任务 brief。
5. 破坏性操作：权限门加用户确认。
6. Worktree：清理和 merge 前检查未提交改动。
7. Memory：个人数据本地存储，跨项目提示可关闭。
8. 供应链：插件依赖 pin 版本，安装前审计。

## 15. 阶段计划

### Phase 0：Feasibility Spike

时间盒：2 到 3 天。

范围：

- 插件在 V2 2.4.2 加载。
- 一个 main primary。
- `/plan` 切 main 模式，`/execute` 切回。
- 一个 plan skill 和计划文件。
- 一个 category 解析器。
- 一个 executor subagent。
- task 包装：spawn、output、cancel、status。
- 最小 execute loop。
- 权限 deny/ask 和工具过滤。
- 可选：worktree + child session 或重启 orphan 检测，二选一。

验收：

1. 单文件代码修改从 `/plan` 到 `/execute` 完成，证据齐全。
2. 任务 cancel 或服务重启后，不把 running 当成功。
3. plan 模式不能写 `.omo/plans` 以外的业务文件。
4. category 解析出预期 model/variant/prompt，tools 只收窄。

产出：

- `prototype/` 下的一次性 demo。
- 能力/缺口报告。
- Harvest list：可带走的 API 模式、schema、测试 harness、prompt 片段。
- Discard list：硬编码、单文件 hack、假状态、绕过权限的捷径。
- Go/no-go 和设计修正。

### Phase 1：Walking Skeleton

范围：

- 一个 main primary，plan/execute 模式。
- `ulw-plan` 风格 skill，计划文件，plan gate（Phase 1 先用于 `/execute` 批准）。
- agent/category registry。
- task 包装和 TaskRecord。
- 一个通用 executor，explore/librarian。
- 最小 execute loop：计划项 → executor → 验证 → 勾选 → 证据。
- 最小 boulder/notepad。
- permissions、只读 shell、证据合同。
- 最小 orphan 检测。

退出标准：

1. 真实任务端到端完成。
2. 计划模式权限正确。
3. 子任务可 spawn、收集、取消。
4. category 解析正确。
5. 重启 orphan 可识别。
6. 证据合同可验证。

### Phase 2：Native 执行纪律

- 完整 boulder/notepad/ledger。
- 五道门完整化。
- worktree 隔离。
- 崩溃对账。
- observability。
- plan-consultant、plan-reviewer、code-reviewer、qa、gate 接入。
- 可选 Atlas 式 conductor。

### Phase 3：团队、DAG、记忆

- team：lead/member、邮箱、生命周期。
- DAG：WAL、checkpoint、依赖前沿、暂停恢复。
- memory：git-backed、facts/reflection/dream、召回。
- 全部按 Native 语义，V2 插件层实现。

## 16. 验收测试

### 16.1 Phase 0

| 场景 | 操作 | 通过标准 |
|---|---|---|
| 插件加载 | `opencode --standalone debug agents` | `main` 出现，内置 plan 不暴露为第二入口 |
| 计划模式 | `/plan` 后请求编辑业务文件 | 被拒绝，错误明确 |
| 计划模式 shell | `/plan` 后运行 `git status` / `rm` | 前者允许，后者拒绝 |
| 执行 | `/execute` 后委派一个 executor | 子会话创建，结果返回，main 验证 |
| Category | `task({category:"deep-high"})` | 模型、变体、prompt、工具符合矩阵 |
| 取消 | 运行中 `task_cancel` | 子会话中断，状态 cancelled |
| 重启 | 运行中 kill 服务再启动 | 不把 running 当成功，orphan 标记 |

### 16.2 Phase 1

| 场景 | 操作 | 通过标准 |
|---|---|---|
| 端到端 | 真实小任务 | 计划、审批、执行、验证、证据齐全 |
| 计划门 | 计划未批准时 `/execute` | 拒绝或要求批准 |
| 任务控制 | spawn/send/output/cancel/resume | 状态正确，通知正确 |
| 权限 | executor 调被 deny 的工具 | 调用被拒，不能绕过 |
| 证据 | executor 返回 PASS 但无 artifact | 不接受 PASS |

### 16.3 Phase 2/3

- worktree 并行写任务，merge 和清理正确。
- 五道门逐项通过，失败有 artifact。
- plan-consultant/reviewer 只在 gate 条件满足时 spawn。
- team 生命周期和邮箱。
- DAG 暂停/恢复/重试。
- memory 写入、召回、隐私开关。

## 17. 风险与开放问题

| 风险 | 影响 | 缓解 |
|---|---|---|
| V2 实验 API 变化 | idle/model.resolve 改名或语义变化 | adapter 隔离，pin 2.4.2，升级跑 parity |
| child session 完成通知依赖内置 subagent | task 工具可能无法直接复用 | Phase 0 验证；必要时包装内置 subagent 或 fork |
| plan 模式权限 | session permissions 和 context filtering 可能不完全 | Phase 0 验证；必要时 tool guard 加 shell 守卫 |
| worktree + child session | 组合行为未验证 | Phase 0/2 spike |
| category 跨 provider fallback | 请求中只能同 provider | spawn 前解析链，失败新开 child |
| SUL 许可证 | 分发和修改限制 | 个人使用；分发保留声明；商业使用先读 LICENSE |
| 上游漂移 | OmO 和 V2 快速变化 | 薄适配，减少 fork，pin 版本 |
| 安全 | prompt injection、MCP、memory | 权限硬边界、allowlist、证据验证 |

## 18. 决策记录

| 决策 | 结论 | 状态 |
|---|---|---|
| 设计基线 | Native-first | 已定 |
| 实现形态 | B，兄弟包薄适配 | 已定 |
| 入口 | 一个 main，plan 是模式 | 已定 |
| 计划访谈 | main 加 skill | 已定 |
| 执行 | 2A，main execute 模式 | 已定 |
| todo-runner | 不建 agent | 已定 |
| Phase 0 | 做 feasibility spike | 建议 |
| Category | agent 加 category 可组合，Native 语义 | 已定 |
| docs | writing category + executor | 建议 |
| roster 激活 | Native 核心默认，OpenCode 独有按需 | 建议 |

## 19. 参考

- `opencode-v2-pre-design.html`：V2 能力矩阵、spike、fork/reuse、parity matrix、skill/MCP 附录。
- `parity-matrix.json`：角色、category、workflow、阶段、验收。
- `skill-inventory.json`、`skill-mcp-inventory.json`：技能和 MCP 清单。
- OpenCode v2.4.2 `fc31a48`：插件 API、session、agent、permission、job、subagent、plan、goal。
- OmO `1a3f88cf`：Native 架构、ulw-plan、ulw-execute、boulder、agent/category 事实。
- fazulfi/omo-v2 `port/v2`：V2 移植参考和测试 oracle。
