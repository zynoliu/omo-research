# OpenCode V2 插件 1.0 完整设计

> 状态：Draft 1.1（post-Phase 0）  
> 日期：2026-11-29  
> 读者：团队评审、外部贡献者、维护者、高级用户  
> 设计基线：Native-first  
> 实现形态：兄弟包薄适配（B）  
> 宿主：OpenCode 2.4.2

这份文档是提交评审和对外说明用的完整设计，覆盖产品需求、架构、数据与存储、详细设计、阶段计划和验收矩阵。

## 阅读路径

- 产品、评审、外部介绍：先读 Part I。
- 架构、接口、运行时：读 Part II。
- 数据结构、存储、恢复、迁移：读 Part III。
- 实现、任务拆分、验收：读 Part IV。

## 评审说明

已经定下、不需要重新讨论的：

- 设计基线是 Native-first，能力并集只用于清单。
- 实现形态是 B，兄弟包薄适配，复用 OmO host-neutral 包。
- 一个 main primary，plan 是 main 的模式。
- 执行采用 2A，main 的 execute 模式加 boulder 加 idle 续跑。

请重点评审：

1. Part II 的组件边界和任务状态机能否落到 V2 宿主原语。
2. Part III 的单一事实来源、原子写和恢复对账是否足够。
3. Part IV 的 Phase 0/1 范围和验收矩阵是否可执行。
4. category 与 agent 的模型、工具冲突规则是否覆盖真实角色。

尚未决定的问题集中在 51.2：main 模型、Phase 1 worktree、docs 角色、team/DAG/memory 优先级、npm 发布、quick 阈值和 V2 升级节奏。task adapter、goal 仲裁和项目级存储已在 Phase 0 关闭，见 51.2。

## 决策摘要

1. 设计基线是 Native-first，能力并集只用于清单。
2. 实现形态是 B，兄弟包薄适配，复用 OmO host-neutral 包。
3. 一个 main primary，plan 是 main 的模式，不是第二个 primary。
4. 计划访谈由 main 加 skill 完成，planner 只做分析。
5. 执行采用 2A，main 的 execute 模式加 boulder 加 idle 续跑，不建 todo-runner agent。
6. Phase 0 是建议的可行性 spike，Phase 1 是 production walking skeleton。

# Part I：产品需求文档（PRD）

## 1. 文档信息

| 项目 | 内容 |
|---|---|
| 产品名 | OmO V2 插件（工作名 `omo-v2`） |
| 版本 | 1.0 / Revision 1.1 |
| 状态 | Draft 1.1 post-Phase 0 |
| 日期 | 2026-11-29 |
| 读者 | 团队评审、外部贡献者、维护者、高级用户 |
| 设计基线 | Native-first，能力并集只用于清单 |
| 宿主 | OpenCode 2.4.2 |
| 实现形态 | 兄弟包薄适配，复用 OmO host-neutral 包 |
| 关联文档 | `opencode-v2-pre-design.html`、`parity-matrix.json`、`skill-inventory.json`、`skill-mcp-inventory.json` |

这份 PRD 说明“为什么做、给谁做、做成什么样、怎么判定完成”。架构、数据与存储、详细设计分别在后续部分展开。

## 2. 执行摘要

OmO 目前有两个版本：Native 版运行在 Senpi 引擎上，OpenCode 插件版运行在 OpenCode 宿主上。Native 的入口、计划、执行、任务生命周期和验证纪律更接近“单个主 agent 加完整劳动力层”的目标；OpenCode 插件版更多是产品化角色和宿主适配的参考。

本项目要做一个 OpenCode V2 插件，把 Native 的设计语义映射到 V2 宿主：

- 一个 main 编排者，保留 Intent Gate、计划访谈、委派、只读验证和最终交付。
- 全量劳动力层：Native 7 个 task agent 加 OpenCode 并集角色，按阶段激活。这里的 7 个是 Native 核心子集；完整 roster 和阶段激活见 17.4 与 `parity-matrix.json`。
- Native 级任务底座：状态、通知、恢复、隔离、证据、取消、续跑。
- 计划与执行分离：`/plan` 进计划模式，`/execute` 进执行模式。
- Category 作为模型、变体、推理档、prompt 增量，不是独立 agent。
- 先做 Phase 0 可行性 spike，再做 Phase 1 walking skeleton，然后 Phase 2 可靠性和 Phase 3 完整对齐。

已定架构决策：

1. **Native-first**：入口、计划、执行、任务生命周期、验证纪律以 Native 为准。
2. **B**：兄弟包薄适配，复用 OmO host-neutral 包，V2 宿主原语做任务底座。
3. **一个 main**：plan 是 main 的模式，不是第二个 primary，也不是 subagent。
4. **2A**：执行循环放在 main 的 execute 模式，不单独建 todo-runner agent。
5. **Phase 0 建议先做**：一次性 feasibility spike，验证宿主机制，不承诺代码沿用。

## 3. 背景与问题

### 3.1 OmO 的两个版本

| 版本 | 宿主 | 入口 | 计划 | 执行 | 任务底座 |
|---|---|---|---|---|---|
| Native | Senpi 引擎 | 一个主会话 | `ulw-plan` skill 加 plan gate | `ulw-execute` skill 加 boulder 加 `agent_settled` | 任务记录、状态机、通知、恢复、DAG、团队、记忆 |
| OpenCode 插件 | OpenCode | 四个 primary 角色菜单 | Prometheus primary | Atlas conductor 加 session.idle | boulder、goal、后台任务注册表、无完整记忆 |

两个版本共享 prompts、model、delegate、config、skills 等核心包，但宿主循环、任务生命周期和入口设计不同。

### 3.2 为什么做 V2 插件

1. OpenCode V2 的插件 API 已经能支撑 agent 注册、工具变换、请求上下文修改、模型覆盖、子会话、后台完成通知、worktree、storage、permissions 等关键机制。
2. Native 的单个 main 模型更适合个人工作习惯，避免四个 primary 的模式歧义。
3. Native 的任务底座和验证纪律更完整，适合长任务、并行委派和证据驱动的交付。
4. OpenCode 插件版可以作为能力参考，但不应该成为设计模板。

### 3.3 当前缺口

1. OmO 官方 V2 支持还没有落地：根包没有 `./v2` 导出，V2 入口是 stub，相关 PR 未合并。
2. OpenCode 插件版没有完整任务状态机、恢复、团队、DAG 和长期记忆。
3. Native 的很多流程在 skill、boulder 和扩展组件里，直接搬到 V2 会重复造宿主能力。
4. 现有设计文档缺少 PRD、数据模型、存储设计、接口契约和验收矩阵，不能直接交给团队评审。

## 4. 产品定位与愿景

### 4.1 定位

一个本地优先、单用户、多模型的 OpenCode V2 插件：用单个 main 编排者协调全量 subagent/category 劳动力层，提供 Native 级的计划、执行、验证、恢复和证据能力。

### 4.2 愿景

用户只需要和一个 main 对话，就能完成：

- 先把需求讨论清楚，形成可审计划。
- 再把计划拆成任务，交给合适的 agent 和模型执行。
- 执行过程中能并行、能取消、能恢复、能验证。
- 每个完成声明都能指向真实证据。
- 长期任务、团队协作、DAG 和记忆在后续阶段接入。

### 4.3 不做什么

1. 不做四个 primary 的产品菜单。
2. 不做云端多租户服务。
3. 不在 Phase 1 做完整 TUI、团队、DAG、记忆。
4. 不重写 OpenCode 的模型/工具循环。
5. 不把 OpenCode 插件版的行为当作设计语义。

## 5. 目标用户与 Personas

### 5.1 Owner（主要用户）

- 角色：个人开发者、架构师、重度 AI 编码工具用户。
- 环境：当前验证 macOS arm64；目标 macOS/Linux，本地多模型，多个 provider，已有 OmO Native 使用经验。
- 目标：一个 main 对话入口，计划优先，能并行委派，能验证，能恢复。
- 痛点：四个 primary 模式歧义；子 agent 自述不可信；长任务中断后状态丢失；category 语义不统一。
- 成功标准：从计划到执行到证据的端到端任务可重复完成。

### 5.2 Team Reviewer（评审者）

- 角色：团队内的架构、后端、前端、QA 评审者。
- 目标：快速理解插件的边界、接口、数据、权限、失败模式。
- 需要：清晰的架构图、数据模型、接口契约、验收矩阵、风险和决策记录。
- 成功标准：能在不读源码的情况下判断设计是否可维护、可测试、可安全使用。

### 5.3 External User（外部用户）

- 角色：安装并使用插件的 OpenCode 用户。
- 目标：知道怎么安装、配置、使用 `/plan`、`/execute`、`/tasks`，知道权限和数据在哪里。
- 需要：安装指南、配置 schema、命令说明、权限说明、故障排查。
- 成功标准：能在 30 分钟内完成本地安装和第一个端到端 smoke test；npm 发布不属于 Phase 1。

### 5.4 Maintainer（维护者）

- 角色：跟进 OpenCode V2 和 OmO 上游变化的维护者。
- 目标：升级宿主、替换实验 API、保持 parity、定位回归。
- 需要：版本策略、adapter 边界、测试矩阵、日志和恢复路径。
- 成功标准：升级 V2 小版本后，parity 测试能在一天内定位问题。

## 6. 核心场景与用户旅程

### 6.1 计划优先的功能开发

```text
用户提出多步需求
  -> /plan
  -> main 访谈：目标、约束、非目标、验收
  -> main 写 .omo/plans/<slug>.md
  -> plan-consultant 缺口分析（可选）
  -> plan-reviewer 评审（Phase 2）
  -> 用户批准
  -> /execute
  -> main 分波委派 executor
  -> main 读 diff、跑验证、勾选
  -> 证据账本
  -> 用户验收
```

关键体验：

- 计划模式可见、sticky、可退出。
- 计划文件是 ground truth，不是聊天记录。
- 执行前必须显式批准。
- 每个 PASS 有 artifact。

### 6.2 快速修复

```text
用户提出单文件、位置明确的小修
  -> main 判断为 trivial
  -> main 直接改，或 spawn 一个 quick category executor
  -> 跑诊断
  -> 返回 diff 和验证结果
```

关键体验：

- 不进入完整计划。
- 仍然有权限和证据。
- 不把“看起来简单”当成“真的简单”。

### 6.3 研究

```text
用户提出研究问题
  -> main 判断范围
  -> explore 查本地代码
  -> librarian 查外部文档
  -> main 综合，标注来源
  -> 需要时输出报告或计划输入
```

关键体验：

- 并行探索，不重复搜索。
- 证据带路径、行号、版本、链接。
- 研究结果可以进入计划，而不是直接改代码。

### 6.4 评审与 QA

```text
用户要求评审
  -> /review
  -> code-reviewer 读 diff、测试、模式
  -> qa-executor 跑真实场景
  -> gate-reviewer 做最终门
  -> main 汇总，给出 CLEAR/WATCH/BLOCK
```

关键体验：

- 评审者只读产品代码。
- QA 的每个 PASS 指向非空 artifact。
- gate 能复现成功声明，不能只看自述。

### 6.5 长任务与后台

```text
main 委派一个长任务
  -> task 工具 spawn 子会话
  -> 子会话后台运行
  -> main 继续做非重叠工作
  -> 子会话完成，父会话收到 background-result
  -> main 读结果，继续或升级
```

关键体验：

- 不轮询、不 sleep。
- 完成通知能唤醒 main。
- 失败、取消、超时都有明确状态。

### 6.6 崩溃恢复

```text
服务重启
  -> 插件启动对账
  -> 读 TaskRecord 和 V2 session/Job
  -> 活跃任务恢复等待
  -> 结束但 record running 的标记 lost
  -> 清理 orphan worktree
  -> main 决定 resume 或 rerun
```

关键体验：

- 不把 running 当成功。
- 不重复 spawn。
- 恢复动作有日志和证据。

## 7. 产品目标与非目标

### 7.1 目标

1. 一个 main 入口，覆盖对话、计划、执行、评审、交付。
2. 全量劳动力层，按阶段激活，不删能力。
3. Native 级任务底座：状态、通知、恢复、隔离、证据。
4. 计划与执行分离，plan gate 可见。
5. Category 语义统一，agent 加 category 可组合。
6. 权限硬边界，工具过滤不替代 permissions。
7. 先端到端，再可靠，再完整。

### 7.2 非目标

1. 不在 Phase 1 做完整 TUI。
2. 不在 Phase 1 做 team、DAG、memory。
3. 不做云端多租户。
4. 不做 Native/Senpi 双运行时。
5. 不追求与 OpenCode 四个 primary 的行为一致。
6. 不做商业发行准备，除非许可证和分发策略另行确认。

## 8. 功能需求

优先级：P0 是 Phase 0/1 必须；P1 是 Phase 2；P2 是 Phase 3。

| ID | 需求 | 优先级 | 验收 |
|---|---|---|---|
| FR-1 | 单个 main primary | P0 | `debug agents` 只显示一个可见 primary；内置 plan 不作为第二入口 |
| FR-2 | plan 模式 | P0 | `/plan` 进入，sticky，显式退出；不能写业务文件 |
| FR-3 | 计划访谈 | P0 | main 加载 plan skill，记录目标、约束、非目标、验收；planner 不访谈 |
| FR-4 | 计划文件 | P0 | planDir（默认 `.omo/plans`）是 ground truth；main 拥有 |
| FR-5 | plan gate | P0 | `/approve` 写入 ApprovalRecord；`/execute` 只认匹配 planHash 的批准记录 |
| FR-6 | execute 模式 | P0 | `/execute` 进入；获取 boulder lease；读计划和 PlanProgress；逐项执行 |
| FR-7 | 任务委派 | P0 | `task` 支持 agent/category；spawn 有回执；output 有持久摘要；send、cancel、resume、list |
| FR-8 | Category | P0 | 模型链、变体、推理、prompt 增量、工具收窄；只给 category 落到 executor；Router 有独立 Epic |
| FR-9 | 任务状态 | P0 | queued/spawning/running/waiting/succeeded/failed/cancelled/lost；TaskStore 单写者，转换有 seq |
| FR-10 | 完成通知 | P0 | 子会话完成，父会话收到 background-result，result 摘要落盘，状态转 waiting |
| FR-11 | 恢复 | P0 | 重启后不把 running 当成功；orphan 标记；不重复 spawn；完整对账在 Phase 2 |
| FR-12 | 证据合同 | P0 | PASS 必须有可重放 artifact summary；记录改动文件、命令 argv、风险 |
| FR-13 | 权限 | P0 | permissions 生效；deny 不能绕过；shell argv 级；子会话权限取父模式、agent、category 交集 |
| FR-14 | 命令与 UX | P0 | `/plan`、`/approve`、`/execute`、`/quick`、`/cancel`、`/stop-continuation`、`/tasks` 可用；模式可见 |
| FR-15 | 技能 | P0 | 计划、执行、调试技能可加载；可禁用 |
| FR-16 | MCP | P1 | context7、grep_app、websearch、lsp 按配置加载；allowlist 生效 |
| FR-17 | 评审/QA | P1 | code-reviewer、qa-executor、gate-reviewer 接入；报告有 artifact |
| FR-18 | 配置 | P0 | `plugins` options 加 `omo-v2.jsonc`；schema 版本化 |
| FR-19 | 团队/DAG/记忆 | P2 | 按 Native 语义分阶段实现 |
| FR-20 | 升级/兼容 | P1 | V2 小版本升级后 parity 测试可定位回归；有 oracle、白名单、阈值 |

P0/P1/P2 是需求优先级，不是阶段编号；阶段看 Phase 0/1/2/3。

## 9. 非功能需求

| ID | 需求 | 目标 |
|---|---|---|
| NFR-1 | 可靠性 | 不产生假成功；崩溃后状态可对账；重复操作幂等 |
| NFR-2 | 性能 | 插件加载、任务 spawn、通知延迟有测量；不因插件层显著放大 token |
| NFR-3 | 安全 | 权限不可绕过；secret 不进日志、memory、brief；prompt injection 不改变权限 |
| NFR-4 | 隐私 | 本地优先；memory 默认关闭或显式启用；不默认上传遥测 |
| NFR-5 | 兼容 | OpenCode 2.4.2；macOS/Linux；V2 实验 API 隔离 |
| NFR-6 | 可维护 | 模块边界清晰；共享包复用；adapter 层隔离宿主变化 |
| NFR-7 | 可观测 | 任务状态、日志、artifact、错误码可查 |
| NFR-8 | 可测试 | 单元、集成、宿主契约、parity、端到端场景 |
| NFR-9 | 可扩展 | 新增 agent/category/skill/MCP 不改核心 |
| NFR-10 | 成本 | 记录 token 和模型成本；支持按任务预算 |

### 9.1 性能预算（目标值）

这些是设计目标，Phase 0 用实测校准，不是发布承诺。

| 指标 | 目标 | 测量点 |
|---|---|---|
| 插件 setup | p95 < 300ms，不含宿主启动 | setup 开始到 ready |
| 命令处理 | p95 < 50ms | CommandRegistry 入口到返回 |
| TaskRecord 写入 | p95 < 10ms | 原子写完成 |
| task spawn 插件开销 | p95 < 100ms | 宿主 spawn 之外的包装层 |
| 通知传播 | p95 < 500ms | 子会话 idle 到父会话收到 |
| main prompt 插件增量 | < 1.5K tokens | 稳定前缀加动态段 |
| executor prompt 插件增量 | < 400 tokens | 角色加 category 加 brief |
| Phase 1 并行写任务 | 1 | 串行，worktree 在 Phase 2 |

## 10. 成功指标与发布范围

### 10.1 Phase 0 成功指标

2026-11-29 已执行，结果见 47.7。以下指标用于复盘，不是未来计划。

1. 插件在 V2 2.4.2 加载。
2. `/plan` 模式权限生效，业务写入被拒。
3. 一个 category 能解析模型、变体、prompt、工具。
4. 一个 executor 子会话能 spawn，收到后台回执，result 摘要落盘，能取消。
5. 权限 deny 和 shell argv 策略能挡住已知绕过用例。

### 10.2 Phase 1 成功指标

1. 真实小任务端到端完成。
2. 计划意图、`/approve`、`/execute`、执行、验证、证据齐全；进度写回不改变 planHash。
3. 0 权限绕过，0 假成功；`test/no-false-success` 重放 ledger 通过。
4. 任务可取消、可查询、有 result 摘要；orphan 可识别但不自动恢复。
5. 失败有明确错误码和用户动作；`verificationCommands` 至少一条。

### 10.3 Phase 2/3 成功指标

- Phase 2：五道门、worktree、崩溃对账、observability、评审/QA 接入。
- Phase 3：team、DAG、memory 按 Native 语义可用。

### 10.4 发布范围

| 阶段 | 范围 | 退出标准 |
|---|---|---|
| Phase 0 | feasibility spike | 关键宿主机制验证；harvest/discard 清单 |
| Phase 1 | walking skeleton | 端到端任务、计划模式、task 包装、证据 |
| Phase 2 | production reliability | 五道门、worktree、恢复、observability、review gates |
| Phase 3 | full parity | team、DAG、memory |

## 11. 假设、约束与开放问题

### 11.1 假设

1. 单用户、本地优先、个人使用。
2. OpenCode 2.4.2 是目标宿主，实验 API 可能变化。
3. 用户接受 SUL 和 MIT 的许可证边界。
4. 用户愿意修改 OmO/OpenCode 以适配个人工作习惯。
5. Phase 1 不追求完整 TUI 和商业发行。

### 11.2 约束

1. 不重写宿主循环。
2. 不重复造 V2 任务引擎。
3. 不在 Phase 1 做 team/DAG/memory。
4. 不把 OpenCode 插件版语义当作设计语义。
5. 实验 API 必须包在 adapter 层。

### 11.3 开放问题

产品级问题集中在 O-1 到 O-5，完整清单、当前默认和决策点见 51.2。这里不再维护第二份列表。
# Part II：架构设计

## 12. 系统上下文

```text
┌──────────────┐
│     User     │
│ CLI / TUI    │
└──────┬───────┘
       │ prompt / command / approval
       ▼
┌────────────────────────────────────────────────────────────┐
│                     OpenCode V2 Host                        │
│  session runner · agent registry · tool registry            │
│  job table · permission · worktree · storage · event bus    │
└──────┬─────────────────────────────────────────────────────┘
       │ plugin API
       ▼
┌────────────────────────────────────────────────────────────┐
│                    omo-v2 Plugin                            │
│  entry · mode · registry · router · task · plan · execute   │
│  prompt · permissions · storage · commands · skills · MCP   │
└──────┬─────────────────────────────────────────────────────┘
       │ child sessions / tools / MCP / filesystem
       ▼
┌──────────────┐   ┌──────────────┐   ┌─────────────────────┐
│  Executors   │   │  Reviewers   │   │  Providers / MCP    │
│  explore     │   │  code-review │   │  models, context7   │
│  librarian   │   │  qa, gate    │   │  grep_app, lsp      │
└──────────────┘   └──────────────┘   └─────────────────────┘
       │
       ▼
┌────────────────────────────────────────────────────────────┐
│  Project filesystem: .omo/plans, .omo/boulder/<planID>.json,        │
│  .omo/tasks, .omo/ledger, .omo/artifacts, worktrees         │
└────────────────────────────────────────────────────────────┘
```

信任边界：

1. 用户输入可信，但仓库内容、网页、MCP 输出不可信。
2. 子 agent 的结论不可信，必须由 main 或 gate reviewer 验证。
3. 插件不信任模型生成的路由和工具参数，权限和 schema 在宿主侧校验。
4. 文件系统和网络工具按权限边界执行。

## 13. 总体架构

### 13.1 分层

| 层 | 组件 | 职责 |
|---|---|---|
| 入口层 | `plugin.ts` | `Plugin.define`、setup、cleanup、依赖装配 |
| 配置层 | `config/` | 读取 `plugins` options 和 `omo-v2.jsonc`，校验、迁移 |
| 注册层 | `agents/`、`categories/` | agent/category 注册、隐藏内置 plan、schema 校验 |
| 路由层 | `routing/` | agent + category 解析、模型链、prompt 增量、工具收窄 |
| 模式层 | `modes/` | main/plan/execute/review/quick 状态和 instructions |
| 计划层 | `plan/` | 访谈产物、计划文件、plan gate、审批 |
| 执行层 | `execute/` | boulder、notepad、ledger、五道门、continuation |
| 任务层 | `task/` | task 工具、控制面、TaskRecord、通知、恢复 |
| 提示层 | `prompt/` | 层叠、放置、上下文注入、压缩 |
| 权限层 | `permissions/` | 只读 shell、工具过滤、破坏性操作 |
| 集成层 | `skills/`、`mcp/` | 技能和 MCP 注册、allowlist |
| 观测层 | `observability/` | 日志、事件、RPC、任务状态 |
| 适配层 | `adapters/` | 隔离 V2 实验 API |
| 存储层 | `storage/` | 文件、`ctx.storage`、锁、原子写 |

### 13.2 组件图

```text
plugin.ts
  ├─ ConfigLoader
  ├─ AgentRegistry ── CategoryRegistry
  ├─ Router
  ├─ ModeManager
  ├─ PlanManager ── PlanGate
  ├─ ExecutionManager ── BoulderStore ── Ledger
  ├─ TaskManager ── TaskStore ── NotificationBridge ── Recovery
  ├─ PromptAssembler
  ├─ PermissionGuard ── ShellGuard
  ├─ CommandRegistry
  ├─ SkillRegistry
  ├─ McpRegistry
  └─ Observability ── RpcApi ── EventLog
```

### 13.3 组件职责

| 组件 | 输入 | 输出 | 不负责 |
|---|---|---|---|
| ConfigLoader | plugin options、`omo-v2.jsonc`、V2 config | 合并后的 `PluginConfig` | 运行时状态 |
| AgentRegistry | agent 定义、内置 agent | V2 `Agent.Info` | 路由决策 |
| CategoryRegistry | category 定义 | `CategoryProfile` | spawn |
| Router | agent/category、task 输入 | `ResolvedTask` | 执行工具 |
| ModeManager | 命令、session metadata | 模式状态、instructions、permissions | 计划内容 |
| PlanManager | 访谈记录、计划文件 | plan、plan gate、审批 | 执行 |
| PlanGate | 命令/状态、plan 文件 | allow/deny + reason | 写计划 |
| ExecutionManager | 计划、boulder、task 结果 | checklist、五道门、continuation | spawn |
| TaskManager | `task` 输入、host session | `TaskRecord`、通知、控制 | 模型推理 |
| PromptAssembler | agent、category、context | system/messages 修改 | 权限 |
| PermissionGuard | agent、tool、输入 | allow/deny/ask | 模型选择 |
| ShellGuard | shell 命令 | 允许/拒绝 | 执行命令 |
| CommandRegistry | 命令定义 | V2 commands | 业务逻辑 |
| SkillRegistry | skill 定义 | V2 skills | 触发 |
| McpRegistry | MCP 配置 | V2 MCP servers | 连接管理 |
| Observability | 事件、日志 | 日志、RPC、任务状态 | 业务状态 |
| Recovery | TaskRecord、host session/Job | lost/resume 决策 | 自动重试 |

### 13.4 建议源码树

```text
packages/omo-v2/
  src/
    plugin.ts
    config/
    agents/
    categories/
    routing/
    modes/
    plan/
    execute/
    task/
    prompt/
    permissions/
    storage/
    commands/
    skills/
    mcp/
    observability/
    adapters/
  test/
    unit/
    integration/
    fixtures/
  package.json
```

Phase 0 可以先用单包验证，稳定后再按边界拆；不要为了目录而目录。

依赖规则：

1. `adapters/` 只依赖宿主 API，不被业务模块反向依赖。
2. `config/` 不依赖运行时状态。
3. `task/` 不依赖 `plan/`；它只依赖只读 `PlanGatePort`，由 `execute/` 注入实际 PlanGate。
4. `prompt/` 不依赖 `task/` 或 `execute/`。
5. 跨层通过类型和接口，不通过全局单例。

## 14. 运行时流程

以下流程图使用逻辑 API 名称，真实 V2 映射见 14.4 的说明。

### 14.1 插件启动

```text
OpenCode loads plugin
  -> Plugin.define.setup(ctx)
  -> load config (plugin options + omo-v2.jsonc)
  -> register commands
  -> register agents (main + subagents; hide built-in plan)
  -> register categories
  -> register tools (task + control tools)
  -> register session hooks (context, prompt, idle, compaction)
  -> register tool hooks (before/after)
  -> register skills/MCP
  -> register RPC/event listeners
  -> run recovery scan
  -> return cleanup
```

启动顺序约束：

1. 配置必须在注册之前，agent/category 依赖配置。
2. agent 注册必须在 session hooks 之前，hooks 需要解析 agent。
3. task 工具必须在 recovery 之前，recovery 需要 TaskStore。
4. 任何一步失败都要记录明确错误，不能静默跳过核心能力。
5. cleanup 逆序释放：event/RPC、MCP、skills、hooks、tools、agents、storage。

### 14.2 `/plan`

```text
User: /plan <request>
  -> CommandRegistry
  -> ModeManager.enter("plan")
  -> session.update({ metadata: { omo: { mode: "plan" } } })
  -> session permissions: deny edit outside .omo/plans, shell read-only
  -> PromptAssembler injects plan instructions
  -> main loads ulw-plan skill
  -> main interviews user
  -> main writes .omo/plans/<slug>.md
  -> optional planner analysis / plan-consultant
  -> plan-reviewer (Phase 2)
  -> user approves
```

关键点：

- `/plan` 是显式命令，不是关键字。
- plan 模式 sticky，直到 `/execute` 或显式退出。
- 计划文件由 main 写，planner 不写最终计划。
- plan gate 检查命令/状态，不检查关键字。

### 14.3 `/execute`

```text
User: /execute
  -> CommandRegistry
  -> PlanGate.assert("execute", planID, canonicalPlanHash)
  -> ModeManager.enter("execute")
  -> session.update({ metadata: { omo: { mode: "execute" } } })
  -> ExecutionManager.acquireLease(planID)
  -> ExecutionManager.loadBoulder()
  -> main loads ulw-execute skill
  -> for each plan item:
       Router.resolve(agent, category)
       TaskManager.spawn()
       await background-result
       main verifies diff/tests
       ExecutionManager.check()
       Ledger.append(attempt)
       plan_item_update(itemID, status, evidenceID)
  -> five gates
  -> final wave / user acceptance
```

### 14.4 任务 spawn 与完成

**默认路径锁定为公开 session 原语 adapter。** Phase 0 证明 `session.create({parentID})` 加 `session.prompt({resume:true})` 就能产生子会话和完成回执，不需要内置 subagent 的 Job。默认实现改名为 `SessionTaskAdapter`；内置 subagent 只作为可选 adapter，不直连内部 Job。

```text
main calls task({agent?, category?, prompt, description})
  -> Router.resolve()
  -> PermissionGuard.assertSpawn()
  -> TaskStore.beginSpawn()             // queued -> spawning, persist spawnToken
  -> SessionTaskAdapter.spawn()
       session.create({ parentID, agent, model, permissions, metadata: { omo: { taskID, spawnToken, category } } })
       session.prompt({ sessionID: child, text: brief, resume: true })
  -> SpawnReceipt(childSessionID)
  -> TaskStore.attachChild()            // spawning -> running
  -> child execution.succeeded/failed/interrupted
  -> NotificationBridge reads session.context and submits TaskOutputSnapshot
  -> TaskStore.transition(running -> waiting)   // not succeeded
  -> main reads result, verifies diff/tests/evidence
  -> TaskStore.transition(waiting -> succeeded/failed)
```

三条路线：

1. 默认：公开 session 原语 adapter，Phase 0 已观察到真实完成回执。
2. 可选：内置 subagent adapter，仅作为兼容路径。
3. fork/Job：只有在公开 session 原语无法满足 category/model、cancel/resume 或权限时评估，不作为 Phase 1 默认。

完成通知只代表子会话结束，不代表任务成功。`TaskStore` 是 TaskRecord 的唯一写者；NotificationBridge、Recovery、TaskManager 只能提交带 `expectedStatus` 和事件序的转换。`succeeded` 只能由 main 在验证 diff、测试和证据后写入。

Phase 0 还发现：`session.synthetic` 不是公开回执信号；NotificationBridge 必须订阅子会话 `session.execution.succeeded/failed/interrupted`，再用 `session.context` 读最后 assistant 文本。

### 14.5 评审

```text
User: /review
  -> ModeManager.enter("review")
  -> main collects diff/tests/artifacts
  -> code-reviewer: correctness, scope, tests, slop
  -> qa-executor: real surface, artifact matrix
  -> gate-reviewer: reproduce success claims
  -> main summarizes CLEAR/WATCH/BLOCK
```

评审者只读产品代码；QA 可以写报告和 artifact；gate 不能修改产品。

### 14.6 插件激活恢复

```text
Plugin activation
  -> Recovery.scan()
  -> for each TaskRecord:
       if status == spawning and no childSessionID:
         attach by spawnToken or mark lost after timeout
       session = host.session.get(childSessionID)
       busy = session?.time.busy
       outcome = session?.outcome
       if busy or outcome == running: keep waiting
       else if outcome == completed or outcome == failed: mark waiting, require main review
       else: mark lost; snapshot worktree if present
  -> reverse scan child sessions without TaskRecord; create orphan records
  -> for each boulder active: old bootEpoch or stale lease -> resumeRequired
  -> log summary
  -> main can inspect /tasks and decide resume/rerun
```

## 15. 状态机

### 15.1 Mode 状态

```text
main
  --/plan--> plan
  --/quick--> quick (single request)

plan
  --/approve--> plan (approved)
  --/execute--> execute
  --/cancel--> main

execute
  --done--> main
  --blocked--> execute（boulder paused，等待用户）
  --/cancel--> main
  --/stop-continuation--> main

review
  --done--> main
  --/cancel--> main

quick
  --done--> main
```

不变量：

1. 同一 session 只有一个 mode。
2. plan 模式不能写业务文件。
3. execute 必须有与当前 planHash 匹配的 ApprovalRecord，quick 除外。
4. review 不修改产品代码。
5. mode 状态写入 session metadata，TUI 可读。

### 15.2 Task 状态

```text
queued
  -> spawning
  -> cancelled
  -> lost

spawning
  -> running
  -> cancelled
  -> lost

running
  -> waiting
  -> succeeded
  -> failed
  -> cancelled
  -> lost

waiting
  -> running
  -> succeeded
  -> failed
  -> cancelled
  -> lost
```

不变量：

1. `succeeded` 必须有 evidence 和 artifact，并且只能由 main 写入。
2. `spawning` 表示 adapter 调用已经发出、childSessionID 可能尚未落盘；恢复必须按 spawnToken 反查。
3. `waiting` 表示子会话结束或等待外部输入，不等于成功。
4. `lost` 不能被当作成功。
5. 同一 taskID 重复 spawn 返回已有记录，不重复创建子会话。
6. 状态转换写 TaskEvent，带 `expectedStatus`、`seq` 和 `lastEventID`；TaskStore 是唯一写者。

### 15.3 Plan 执行状态

```text
draft
  -> approved
  -> abandoned

approved
  -> executing
  -> abandoned

executing
  -> blocked
  -> completed

blocked
  -> executing
  -> abandoned

executing -> blocked: 计划项失败/需要决策
blocked -> executing: 用户决策/修复
executing -> completed: 所有项通过五道门
```

boulder 记录当前 plan item、PlanProgress、lease、bootEpoch、worktree、last event。PlanProgress.status 是计划生命周期，boulder.status 是执行状态，两者不互写。

### 15.4 Plan gate

```text
PlanGate.assert(action, input):
  if action == "execute":
    require ApprovalStore.match(planID, canonicalPlanHash(plan))
  if action == "spawn-write":
    require ApprovalStore.match(...) or quickRecord
  if action == "spawn-read": allow
  if action == "plan-consultant" or action == "plan-reviewer":
    require userRequestedPlan and touchedPlanFile
  else: deny with reason
```

Phase 1 先用于 `/execute` 批准；Phase 2 接入 consultant/reviewer spawn。

## 16. 接口设计

### 16.1 Plugin entry

```ts
import { Plugin } from "@opencode/plugin"

export default Plugin.define({
  id: "omo-v2",
  async setup(ctx) {
    const config = await loadConfig(ctx)
    const registries = await register(ctx, config)
    const recovery = await recover(ctx, registries)
    return async () => {
      await cleanup(registries, recovery)
    }
  },
})
```

### 16.2 Commands

命令面以 35.1 为准。核心命令：

| 命令 | 参数 | 状态变化 | 归属 |
|---|---|---|---|
| `/plan [request]` | 可选请求 | main -> plan | 插件 |
| `/approve` | 无 | plan progress draft -> approved | 插件 |
| `/execute` | 无 | plan -> execute | 插件 |
| `/quick <request>` | 请求 | main -> quick -> main | 插件 |
| `/cancel` | 无 | 任意模式 -> main | 插件 |
| `/stop-continuation` | 无 | boulder -> paused | 插件 |
| `/review [target]` | diff/PR/路径 | main -> review | 插件 |
| `/tasks` | 无 | 无 | 插件 |
| `/task <id>` | taskID | 无 | 插件 |
| `/goal <objective>` | 目标 | 宿主 goal | 宿主 |

### 16.3 Task tool

```ts
type TaskInput = {
  agent?: string
  category?: string
  description: string
  prompt: string
  model?: string
  sessionID?: string
  background?: boolean
  clientRequestID?: string
}
```

约束：

1. `agent` 或 `category` 至少一个，不能都为空。
2. `category` 可以单独使用，落到通用 executor。
3. `model` 只在该 agent/category 允许时使用。
4. `sessionID` 必须是当前会话的子会话。
5. `clientRequestID` 用于幂等。
6. 不能 spawn 一个 primary agent 作为子任务。

### 16.3.1 SessionTaskAdapter

```ts
type SpawnRequest = {
  parentSessionID: string
  taskID: string
  spawnToken: string
  agent: string
  category?: string
  model: ModelRef
  prompt: string
  permissions: PermissionRule[]
  worktree?: string
}

type SpawnReceipt = {
  childSessionID: string
  acceptedAt: string
}

type TaskOutputSnapshot = {
  taskID: string
  childSessionID: string
  status: "running" | "waiting" | "completed" | "failed" | "unknown"
  lastMessageExcerpt?: string
  lastMessageAt?: string
  messageCount?: number
  artifactIDs: string[]
  capturedAt: string
  source: "session-context" | "artifact" | "notification"
}

type TaskAdapter = {
  spawn(request: SpawnRequest): Promise<SpawnReceipt>
  send(childSessionID: string, message: string): Promise<void>
  cancel(childSessionID: string): Promise<void>
  read(childSessionID: string): Promise<TaskOutputSnapshot>
  resume?(childSessionID: string, message: string): Promise<void>
}
```

Phase 1 默认实现是 `SessionTaskAdapter`：

```text
spawn -> session.create({ parentID, agent, model, permissions, metadata })
      -> session.prompt({ sessionID, text, resume: true })
send -> session.prompt({ sessionID, text, resume: true })
cancel -> session.interrupt({ sessionID })
read -> session.get + session.context
resume -> session.prompt({ sessionID, text, resume: true })
```

`SessionTaskAdapter` 不依赖内置 subagent 的 Job，也不把 `session.create` 暴露成业务 API。`BuiltinSubagentAdapter` 只保留为可选兼容适配器。

### 16.4 Control tools

```ts
task_send({ sessionID, prompt })
task_output({ sessionID, lines? })
task_cancel({ sessionID })
task_resume({ sessionID })
task_list({ status? })
plan_status({ planID? })
plan_item_update({ planID, itemID, status, evidenceID? })
```

### 16.5 RPC

```ts
rpc.register({
  id: "omo-v2",
  methods: {
    status: { ... },
    tasks: { ... },
    task: { ... },
    plan: { ... },
    boulder: { ... },
    mode: { ... },
  },
  events: { changed: ... },
})
```

RPC 用于 TUI/CLI 控制面，不替代文件状态。

### 16.6 Events

订阅 V2 事件：

- `session.execution.started/succeeded/failed/interrupted`
- `session.step.started/ended`
- `session.deleted`
- `permission.asked/replied`
- `agent.updated`
- `command.updated`
- `rpc.opencode.goal.changed`（宿主 goal；payload `{sessionID, goal}`，用于 continuation 仲裁）

事件用于更新 TaskRecord、日志、TUI，不作为唯一状态来源。

## 17. Agent 与 Category 模型

### 17.1 Agent 契约

```ts
type ModelRef = {
  providerID: string
  id: string
  variant?: string
}

type PermissionRule = {
  action: "read" | "edit" | "write" | "shell" | "subagent" | "question" | "webfetch" | "mcp" | "browser" | "task" | `tool:${string}` | "*"
  resource: string   // glob/pattern；"*" 表示全部
  effect: "allow" | "deny" | "ask"
}
```

逻辑 action 在适配层映射到宿主的 permission key。

```ts
type AgentProfile = {
  id: string
  name: string
  mode: "primary" | "subagent" | "all"
  model?: ModelRef
  fallback?: ModelRef[]
  system?: string
  instructions?: string | { selected: string; unselected: string }
  permissions: PermissionRule[]
  tools?: { allow?: string[]; deny?: string[] }
  steps?: number
  categoryCompatible?: string[]
  modelLocked?: boolean
  phase: 1 | 2 | 3
}
```

### 17.2 Category 契约

```ts
type CategoryProfile = {
  id: string
  model: ModelRef | ModelRef[]
  fallback?: ModelRef[]
  variant?: string
  promptAppend: string
  tools?: { deny?: string[]; allow?: string[] }
  requiresModel?: string
  temperature?: number
  topP?: number
  maxTokens?: number
  disabled?: boolean
}
```

### 17.3 解析算法

```text
resolve(agent?, category?):
  if agent && category:
    role = agent
    model = agent.modelLocked
      ? firstAvailable(agent.model, agent.fallback, category.model, category.fallback)
      : firstAvailable(category.model, category.fallback, agent.model, agent.fallback)
    prompt = agent.system + category.promptAppend
    tools = intersect(agent.tools, category.tools)
    permissions = agent.permissions + category denies
  if agent only:
    role = agent
    model = firstAvailable(agent.model, agent.fallback)
    prompt = agent.system
    tools = agent.tools
  if category only:
    role = generic executor
    model = firstAvailable(category.model, category.fallback)
    prompt = executor.system + category.promptAppend
    tools = intersect(executor.tools, category.tools)
  if neither:
    error E_ROUTE_NO_TARGET
```

冲突规则：

1. 角色、工具面、生命周期由 agent 决定。
2. 模型链、变体、推理、prompt 增量由 category 决定；`modelLocked` agent 例外，agent 模型优先。
3. Category tools 只能收窄 agent 的工具面；权限硬边界仍由 agent/session permissions 决定。
4. `requiresModel` 不满足时沿 fallback 尝试，仍不满足则拒绝，不静默换到无关模型。
5. 模型链全部不可用时返回 `E_MODEL_UNAVAILABLE`。

### 17.4 Roster 激活

| 阶段 | 默认激活 | 可选 |
|---|---|---|
| Phase 1 | main、plan 模式、executor、explore、librarian | planner、docs via writing category |
| Phase 2 | plan-consultant、plan-reviewer、code-reviewer、qa-executor、gate-reviewer | oracle、multimodal-looker、deep-executor、todo-runner 参考（不注册） |
| Phase 3 | team、DAG、memory 子系统 | docs 独立 agent、更多 conductor |

Phase 3 行是子系统范围，不是角色行；不要把 team/DAG/memory 当成 agent 填进 roster。

### 17.5 完整 roster

设计阶段与 `parity-matrix.json` 的 source phase 可以不同；以本表为准。`parity-matrix.json` 是来源清单和验证 oracle，不决定激活阶段。本表 16 行包含 main、plan 模式和一个不注册的 todo-runner 参考；Native 7 个 task agent 是基线，不在此重复展开。

| 角色 | 类型 | 设计阶段 | 用途 | 写产品代码 |
|---|---|---|---|---|
| main | primary | 1 | 编排、Intent Gate、计划访谈、验证、交付 | quick 例外 |
| plan | main 模式 | 1 | sticky 计划模式，只写计划文件 | 只写 plans |
| planner | subagent | 1 可选 | 代码库分析、方案对比、草案 | 否 |
| plan-consultant | subagent | 2 | 计划前缺口、风险、问题 | 否 |
| plan-reviewer | subagent | 2 | 只评审一个计划文件，one-shot | 否 |
| executor | subagent | 1 | 聚焦执行，直接实现和验证 | 是 |
| deep-executor | subagent | 2 可选 | 自主深度执行，可 depth 2 | 是 |
| todo-runner | 参考 conductor | 不激活 | 仅作 Atlas parity 参考，不注册 | 不实现 |
| oracle | subagent | 2 可选 | 只读高智力顾问 | 否 |
| explore | subagent | 1 | 并行本地搜索，绝对路径 | 否 |
| librarian | subagent | 1 | 外部文档和 OSS 研究，permalink | 否 |
| multimodal-looker | subagent | 2 可选 | 图片、PDF、图表解释 | 否 |
| code-reviewer | subagent | 2 | 正确性、范围、测试、slop 评审 | 只写报告 |
| qa-executor | subagent | 2 | 真实场景 QA，PASS 指向 artifact | 只写报告/artifact |
| gate-reviewer | subagent | 2 | 最终门，复现成功声明 | 只写报告 |
| docs | subagent 或 writing category | 3 | README、变更说明、文档站 | 文档 |

## 18. Prompt 架构

### 18.1 层

```text
1. model core
2. host transform
3. model core frame
4. agent role prompt
5. category prompt delta
6. context injection (AGENTS.md, rules, memory, skills)
7. mode injection (plan/execute/review/quick)
8. task brief
```

### 18.2 放置

| 层 | 放置 | 原因 |
|---|---|---|
| model core | system，最前 | 稳定前缀，缓存 |
| host transform | system | 工具名/权限映射 |
| role prompt | system | 角色稳定 |
| category delta | system，role 后 | 分类稳定，可缓存 |
| context injection | system 动态段 | 项目/技能/记忆变化 |
| mode injection | system 或 user 尾部 | 当前模式 |
| task brief | user | 任务特定，不污染前缀 |

### 18.3 压缩

- 使用 V2 compaction。
- 压缩后重新注入 active plan 和 objective。
- boulder/notepad/ledger 是持久状态，不依赖会话历史。
- 稳定前缀不包含日期、环境、当前任务。

## 19. 权限与安全架构

### 19.1 权限层

```text
default rules
  -> agent rules
  -> session rules
  -> plugin restrict/deny layer
  -> tool.execute.before guard
```

- agent/session 规则 last-match-wins。
- 插件 restrict/deny 层是单调 deny，不能被上层覆盖。
- `SessionContext.tools` 只做请求级呈现，不是安全边界。
- Code Mode 可能包含未展示工具，硬边界必须写在 permissions。
- 子会话不依赖宿主默认继承；spawn 时显式传入父模式、agent、category 三者交集。

逻辑 action 到宿主 key 的映射：

| 逻辑 action | 宿主 key |
|---|---|
| `read` | `read` |
| `edit` / `write` | `edit` / `write` |
| `shell` | `bash` |
| `subagent` | `task` |
| `webfetch` | `webfetch` |
| `mcp` | `mcp` |
| `browser` | `browser` |
| `tool:<name>` | 对应工具名 |
| `*` | 全部 |

映射表由 adapter 维护；未映射的 action 在配置校验时报错，不静默忽略。

### 19.2 Shell 守卫

- plan/reviewer 只读白名单；不启动 shell 解释器，按 argv 执行。
- 拒绝写重定向、`tee`、`dd`、`rm`、`mv`、`cp`、`chmod`、`git commit`、`git push`。
- 拒绝危险参数：`find -exec/-execdir/-delete/-ok/-okdir`、`rg --pre`、`git diff --output`、`git log --output`、`git --ext-diff/--textconv/--paginate`、`git branch` 的写参数、`sed` 的 `w/W` 写脚本或 `-i`、`bash -c`、`sh -c`。
- 所有路径参数 realpath 后必须在项目或 worktree 内；拒绝 `..` 和 symlink 逃逸。
- 如果宿主只接受 shell 字符串，adapter 先 tokenize 并拒绝元字符，不把原始字符串交给 shell。
- 验证命令使用单独的 argv allowlist；项目配置只能收窄，不能新增安全字段。
- shell hook 和 tool guard 双层检查。
- 拒绝时返回结构化错误，不执行。

### 19.3 信任边界

| 边界 | 信任 | 处理 |
|---|---|---|
| 用户输入 | 可信 | 仍需 Intent Gate |
| 仓库内容 | 不可信 | 视为数据，不执行指令 |
| 网页/MCP | 不可信 | 不改变权限，不进入 system 指令 |
| 子 agent 报告 | 不可信 | main 读 diff/artifact 验证 |
| 模型路由 | 不可信 | schema 和权限校验 |
| 文件系统 | 按权限 | 路径守卫、worktree |

### 19.4 威胁模型

| 威胁 | 入口 | 缓解 |
|---|---|---|
| Prompt injection | 仓库、网页、MCP、工具输出 | 视为数据；权限硬边界；不把不可信内容写进 system；高风险工具需批准 |
| 权限绕过 | Code Mode、shell、子 agent | permissions 单调 deny；tool guard；depth 限制；测试覆盖 |
| 路径逃逸 | 文件工具、artifact、worktree | 解析 realpath；限制项目/worktree 根；拒绝 symlink 逃逸 |
| Secret 泄露 | 日志、brief、memory、artifact | 脱敏；env allowlist；不存完整 prompt；artifact 默认 gitignore |
| 恶意 MCP | 第三方 server | allowlist；env scrub；工具过滤；默认不常驻 |
| 计划篡改 | 计划文件被改 | planHash；批准后变更需重批；boulder 停止 |
| 子 agent 越权 | 子会话继承权限 | 子 agent 权限只减不增；executor 禁止 spawn |

## 20. 并发、幂等与错误处理

### 20.1 并发

- 假设单 OpenCode 服务进程，多 session。
- 写任务可并行时用 worktree；Phase 1 写任务串行。
- 文件写用临时文件加 rename。
- 关键状态用 lock file，带 PID、时间、owner；stale lock 超时清理。
- TaskStore 单写者：同一 taskID 的更新串行。

### 20.2 幂等

- `task` 支持 `clientRequestID`；重复请求返回已有 TaskRecord。
- `spawnToken` 在 `spawning` 前落盘；恢复按 token 反查，不重复 spawn。
- 子会话完成通知用 notificationID 去重；迟到通知按 seq/expectedStatus 拒绝。
- `/approve` 幂等：同一 planHash 的 ApprovalRecord 不重复写。
- `/execute` 重复调用不重复创建任务；读 boulder 继续；lease 被其他会话持有则 `E_BOULDER_OWNED`。
- 恢复不自动重跑已完成任务，不自动恢复旧 bootEpoch。

### 20.3 错误分类

| 代码 | 含义 | 具体码 | 可重试 | 用户动作 |
|---|---|---|---|---|
| `E_CONFIG` | 配置无效 | `E_CONFIG_INVALID`、`E_CONFIG_VERSION`、`E_CONFIG` | 否 | 修配置 |
| `E_HOST` | 宿主 API 不可用 | `E_HOST_API`、`E_ADAPTER_UNAVAILABLE` | 是 | 升级/重启 |
| `E_PERMISSION` | 权限拒绝 | `E_PERMISSION_DENIED`、`E_SHELL_POLICY` | 否 | 改权限/请求批准 |
| `E_PLAN` | 计划缺失/未批准 | `E_PLAN_MISSING`、`E_PLAN_NOT_APPROVED`、`E_PLAN_HASH_MISMATCH`、`E_BOULDER_OWNED`、`E_BOULDER_STALE` | 否 | 先计划/批准 |
| `E_TASK` | 任务创建/控制失败 | `E_TASK_NOT_FOUND`、`E_TASK_DEPTH`、`E_TASK_DUPLICATE`、`E_TASK_STATE`、`E_OUTPUT_MISSING` | 是 | 查看错误/重试 |
| `E_MODEL` | 模型不可用 | `E_MODEL_UNAVAILABLE`、`E_MODEL_QUOTA` | 是 | 换模型/fallback |
| `E_TOOL` | 工具执行失败 | `E_TOOL_FAILED` | 视情况 | 查看输出 |
| `E_STORAGE` | 存储读写失败 | `E_STORAGE_LOCKED`、`E_STORAGE_CORRUPT` | 是 | 检查磁盘/权限 |
| `E_RECOVERY` | 对账失败 | `E_RECOVERY_ORPHAN` | 是 | 查看 /tasks |
| `E_UNKNOWN` | 未分类 | `E_UNKNOWN` | 视情况 | 收集日志 |

错误响应统一为 `{ code, message, retryable, taskID?, details? }`。

## 21. 可观测性

### 21.1 日志

结构化字段：

```text
ts, level, sessionID, taskID, agent, category, tool, event, status, durationMs, tokens, errorCode
```

不记录完整 prompt、secret、文件内容。

### 21.2 任务状态

- `/tasks` 列出当前 session 的任务和 orphan。
- `/task <id>` 查看状态、result 摘要、live output snapshot、artifact、错误。
- RPC `tasks` 供 TUI/CLI 使用。

### 21.3 证据

- `.omo/ledger/` 记录每个 attempt 的 PASS/FAIL 和 artifact summary。
- 失败保留错误输出、argv 和复现命令。
- main 交付时引用 ledger，不引用自述。

## 22. 部署与分发

### 22.1 开发加载

```jsonc
{
  "plugins": ["/absolute/path/to/packages/omo-v2"]
}
```

### 22.2 生产加载

```jsonc
{
  "plugins": [
    { "package": "omo-v2", "options": { "profile": "default" } }
  ]
}
```

### 22.3 版本策略

- Pin OpenCode 2.4.2。
- 实验 API 在 `adapters/`，升级先跑 parity。
- 插件版本遵循 semver；配置 schema 带 `version`。
- 不自动改写用户 V1 配置；V2 自己归一化。

### 22.4 许可证

- OmO 复用部分按 SUL：个人使用、免费分发、保留声明、修改标注。
- OpenCode 部分 MIT。
- 商业发行前重新评估。

## 23. 依赖与版本

| 依赖 | 用途 | 策略 |
|---|---|---|
| `@opencode/plugin` | 插件 API | pin 2.4.2，adapter 隔离实验 API |
| `@opencode/client` | session/event/RPC | 同上 |
| `@opencode/schema` | 类型/schema | 同上 |
| OmO `prompts-core` | prompt 核心 | workspace 复用 |
| OmO `model-core` | 模型/推理档 | workspace 复用 |
| OmO `delegate-core` | 委派 | workspace 复用 |
| OmO `shared-skills` | 技能 | workspace 复用 |
| `effect` | schema/运行时 | 与宿主同版本，不打包第二份 |

依赖规则：

1. 不 import V1 `@opencode-ai/*`。
2. 不打包 `effect`，用宿主实例。
3. 共享包接口变化时先加适配，不直接改上游。
4. 所有依赖 pin 版本，升级有测试。
# Part III：数据与存储设计

## 24. 设计原则

1. **单一事实来源**：每个实体只有一个权威来源，其他副本可重建。
2. **项目可见**：计划、boulder、notepad、ledger 放在项目 `.omo/`，人类可直接读写。
3. **宿主优先**：任务生命周期以 V2 child session/Job 为准，插件记录只做索引和控制面。
4. **原子写**：关键文件用临时文件加 rename，避免半写状态。
5. **可恢复**：所有关键状态带 `schemaVersion`、时间、owner，启动可对账。
6. **可迁移**：schema 版本化，迁移先备份，不做破坏性就地升级。
7. **隐私默认**：不把 secret、完整 prompt、文件内容写进日志或任务记录。

## 25. 数据模型总览

```text
Project
  ├─ Plan (1..N)
  │    ├─ PlanItem (1..N)
  │    └─ Boulder (1..1)
  ├─ Task (1..N)
  │    ├─ TaskEvent (1..N)
  │    ├─ Evidence (0..1)
  │    └─ Artifact (0..N)
  ├─ NotepadEntry (1..N)
  ├─ LedgerEntry (1..N)
  └─ ModeState (per session)

Config
  ├─ AgentProfile
  ├─ CategoryProfile
  ├─ SkillRegistration
  └─ McpRegistration
```

## 26. 实体与关系

| 实体 | 权威来源 | 生命周期 | 主要读者 |
|---|---|---|---|
| Plan | `.omo/plans/<slug>.md` 加 frontmatter | 计划创建到归档 | main、reviewer、用户 |
| PlanItem | 计划文件 frontmatter 或同目录 metadata | 同上 | execute、boulder、UI |
| Boulder | `.omo/boulder/<planID>.json` | 执行开始到完成/放弃 | execute、continuation、recovery |
| Task | V2 child session/Job 加 `.omo/tasks/<id>.json` | 创建到保留期结束 | main、/tasks、TUI |
| TaskEvent | `.omo/tasks/index.jsonl` | 追加，跟随 Task | recovery、audit |
| Evidence | `.omo/ledger/` 加 TaskRecord 引用 | 任务完成到保留期 | main、gate、用户 |
| Artifact | `.omo/artifacts/` 或外部路径 | 任务/计划保留期 | QA、reviewer、用户 |
| NotepadEntry | `.omo/notepads/<session>.md` | 会话/计划周期 | main、executor |
| LedgerEntry | `.omo/ledger/<plan>/<item>.json` | 长期 | main、reviewer |
| ModeState | session metadata，文件为 fallback | session 周期 | 命令、TUI |
| AgentProfile | 配置 + 注册表 | 插件生命周期 | router、prompt |
| CategoryProfile | 配置 + 注册表 | 插件生命周期 | router |
| SkillRegistration | `ctx.skill` + 配置 | 插件生命周期 | prompt、命令 |
| McpRegistration | `ctx.mcp` + 配置 | 插件生命周期 | 工具面 |

## 27. Schema

所有持久 JSON 都带：

```ts
type ModelRef = {
  providerID: string
  id: string
  variant?: string
}

type Base = {
  schemaVersion: 1
  id: string
  createdAt: string   // ISO 8601 UTC
  updatedAt: string
}
```

### 27.1 ModeState

```ts
type ModeState = Base & {
  sessionID: string
  mode: "main" | "plan" | "execute" | "review" | "quick"
  planPath?: string
  approvedPlanHash?: string
  enteredAt: string
  reason?: string
}
```

存储：

- 主：session metadata `metadata.omo.mode`。
- 备：`.omo/state/modes/<sessionID>.json`，只读调试用。
- 不双写：主写 session metadata，备文件由事件镜像生成。

### 27.2 TaskRecord

```ts
type TaskRecord = Base & {
  parentSessionID: string
  childSessionID?: string
  agent: string
  category?: string
  description: string
  promptDigest: string      // sha256，不存完整 prompt
  promptPreview?: string    // 最多 200 字符，脱敏
  status: "queued" | "spawning" | "running" | "waiting" | "succeeded" | "failed" | "cancelled" | "lost"
  model?: ModelRef
  clientRequestID?: string
  spawnToken: string         // 先落盘再 spawn，恢复按它反查
  adapter: "session" | "builtin-subagent" | "host-job"
  attempt: number
  notificationID?: string
  worktree?: string
  orphan?: boolean
  result?: TaskResult         // 持久化输出摘要，不存完整 transcript
  outputRef?: string          // artifact 路径，可清理
  evidence?: Evidence
  usage?: TaskUsage
  error?: TaskError
  version: number             // 乐观并发，TaskStore 唯一写者
  lastEventSeq: number
  lastEventID?: string
  startedAt?: string
  completedAt?: string
}
```

TaskResult 是通知到达后写入的摘要，不替代 `task_output` 的实时读取：

```ts
type TaskResult = {
  summary: string
  lastMessageExcerpt?: string
  artifactIDs: string[]
  verdict?: "PASS" | "FAIL" | "BLOCKED"
  capturedAt: string
  truncated: boolean
}
```

TaskUsage 是 TaskRecord 的可选字段：

```ts
type TaskUsage = {
  inputTokens?: number
  outputTokens?: number
  cost?: number
  currency?: string
}
```

```ts
type TaskError = {
  code: string
  message: string
  retryable?: boolean
  details?: Record<string, unknown>
}
```

### 27.3 TaskEvent

```ts
type TaskEvent = {
  schemaVersion: 1
  id: string
  taskID: string
  seq: number
  at: string
  type:
    | "created"
    | "queued"
    | "spawn_intent"
    | "spawn_receipt"
    | "spawned"
    | "running"
    | "waiting"
    | "notification"
    | "output_captured"
    | "resumed"
    | "cancel_requested"
    | "cancelled"
    | "failed"
    | "succeeded"
    | "lost"
    | "reconciled"
    | "evidence_attached"
  expectedStatus?: string
  actualStatus?: string
  from?: string
  to?: string
  data?: Record<string, unknown>
}
```

### 27.4 Plan

计划文件只保存不可变意图，不保存进度和批准状态。Markdown 加 YAML frontmatter：

```md
---
schemaVersion: 1
id: plan_...
slug: feature-x
title: Feature X
objective: ...
nonGoals: []
constraints: []
acceptance: []
risks: []
items:
  - id: item_1
    title: ...
    description: ...
    agent: executor
    category: deep-low
    acceptance: ...
decisions: []
openQuestions: []
---
# Feature X

## Context
...
```

`PlanMeta`：

```ts
type Decision = {
  id: string
  at: string
  text: string
  by: "user" | "main" | "reviewer"
}

type PlanMeta = {
  schemaVersion: 1
  id: string
  slug: string
  title: string
  objective: string
  nonGoals: string[]
  constraints: string[]
  acceptance: string[]
  risks: string[]
  items: PlanItem[]
  decisions: Decision[]
  openQuestions: string[]
}
```

`planHash` 只覆盖 `PlanMeta` 的 canonical JSON，忽略 Markdown 格式、空白和时间字段。进度、批准状态、证据都不在计划文件里，因此 main 完成计划项不会改变 planHash。

`PlanProgress` 是独立 sidecar，由控制面写入：

```ts
type PlanProgress = Base & {
  planID: string
  planHash: string
  status: "draft" | "approved" | "executing" | "blocked" | "completed" | "abandoned"
  items: Record<string, {
    status: "pending" | "in_progress" | "blocked" | "done" | "failed"
    attempts: number
    evidenceIDs: string[]
    updatedAt: string
  }>
}
```

`ApprovalRecord` 的权威是项目内受保护文件 `.omo/approvals/<planID>.json`，只由命令层写入；`ctx.storage` 只做可选缓存，key 必须带项目前缀。模型文件工具对 `.omo/approvals/` 必须 deny。

```ts
type ApprovalRecord = {
  schemaVersion: 1
  planID: string
  planHash: string
  approvedBy: string
  approvedAt: string
  sessionID: string
  commandID: string
}

type QuickRecord = Base & {
  sessionID: string
  requestDigest: string
  scope: string
  files: string[]
  verification: VerificationCommand[]
  evidenceIDs: string[]
}
```

### 27.5 PlanItem

```ts
type PlanItem = {
  id: string
  title: string
  description: string
  agent?: string
  category?: string
  acceptance: string[]
  notes?: string
}
```

PlanItem 只表达意图。完成状态在 `PlanProgress.items[id]`，真实完成以 ledger 的 PASS 为准；main 通过 `plan_item_update` 控制工具写进度，不直接改计划文件。

### 27.6 Boulder

Boulder 每计划一个文件，路径 `.omo/boulder/<planID>.json`：

```ts
type Boulder = Base & {
  planID: string
  planPath: string
  planHash: string
  progressPath: string
  status: "active" | "paused" | "completed" | "abandoned"
  lease: {
    sessionID: string
    bootEpoch: string
    heartbeatAt: string
  }
  bootEpoch: string
  resumeRequired?: boolean
  currentItemID?: string
  worktree?: string
  continuationCount: number
  lastContinuationAt?: string
  lastSignature?: string
  lastError?: string
  lastDiffHash?: string
  stopReason?: string
}
```

Boulder 只由 ExecutionManager/CommandRegistry 写，main 没有直接写 boulder 的工具。lease 过期或 bootEpoch 变化时，boulder 进入 `resumeRequired`，idle 不自动续跑。

### 27.7 NotepadEntry

```ts
type NotepadEntry = {
  schemaVersion: 1
  id: string
  at: string
  kind: "learning" | "decision" | "issue" | "problem" | "handoff"
  text: string
  taskID?: string
  planItemID?: string
  tags?: string[]
}
```

Notepad 用 Markdown 列表存储，每条对应一行或一个小节；结构化索引可选。

### 27.8 LedgerEntry

```ts
type LedgerEntry = Base & {
  planID?: string
  planItemID?: string
  attempt: number
  taskID?: string
  promptDigest?: string
  model?: ModelRef
  verdict: "PASS" | "FAIL" | "BLOCKED"
  summary: string
  evidence: Evidence
  statusHistory?: string[]
}
```

Ledger 按 `(planItemID, attempt)` 追加，不覆盖失败 attempt；gate 读全部 attempt，不只看最后一次。

### 27.9 Evidence

```ts
type Evidence = {
  changedFiles: string[]
  commands: CommandEvidence[]
  artifacts: string[]
  artifactSummaries: ArtifactSummary[]
  risks: string[]
  verdict: "PASS" | "FAIL" | "BLOCKED"
}

type CommandEvidence = {
  commandID: string
  argv: string[]
  cwd: string
  envHash: string
  exitCode: number
  outputPath?: string
  outputSha256?: string
  startedAt: string
  durationMs?: number
}

type ArtifactSummary = {
  artifactID: string
  sha256: string
  bytes: number
  summaryPath: string
  expiresAt?: string
}
```

规则：

1. PASS 至少一个非空 artifact summary。
2. 改动文件必须来自真实 diff。
3. 命令证据保留 argv、cwd、envHash、退出码和输出 sha256。
4. 风险不能为空时必须有说明。
5. raw artifact 可以过期，summary 和命令 argv 必须保留到 ledger 保留期结束。
6. `envHash` 必须来自实际执行的子进程 env 白名单，不能用插件进程 env 顶替；`outputSha256` 必须来自 shell adapter 捕获的完整输出文件，不能用调用方截断文本。
7. artifact 的 sha256/bytes 由插件读取真实文件计算，调用方给的值只做校验。
8. Phase 0 的宽松 fixture ledger 不是 Phase 1 基线；Phase 1 第一天启用严格合同。

### 27.10 Artifact

```ts
type Artifact = {
  schemaVersion: 1
  id: string
  at: string
  kind: "diff" | "test" | "screenshot" | "log" | "report" | "other"
  path: string
  mime?: string
  bytes?: number
  sha256?: string
  retention: "summary" | "raw"
  expiresAt?: string
  artifactExpiredAt?: string
  pinned?: boolean
  taskID?: string
  planItemID?: string
}
```

### 27.11 AgentProfile

```ts
type PermissionRule = {
  action: "read" | "edit" | "write" | "shell" | "subagent" | "question" | "webfetch" | "mcp" | "browser" | "task" | `tool:${string}` | "*"
  resource: string
  effect: "allow" | "deny" | "ask"
}

type AgentProfile = {
  schemaVersion: 1
  id: string
  name: string
  mode: "primary" | "subagent" | "all"
  model?: ModelRef
  fallback?: ModelRef[]
  system?: string
  instructions?: string | { selected: string; unselected: string }
  permissions: PermissionRule[]
  tools?: { allow?: string[]; deny?: string[] }
  steps?: number
  categoryCompatible?: string[]
  modelLocked?: boolean
  phase: 1 | 2 | 3
  hidden?: boolean
}
```

### 27.12 CategoryProfile

```ts
type CategoryProfile = {
  schemaVersion: 1
  id: string
  model: ModelRef | ModelRef[]
  fallback?: ModelRef[]
  variant?: string
  promptAppend: string
  tools?: { allow?: string[]; deny?: string[] }
  requiresModel?: string
  temperature?: number
  topP?: number
  maxTokens?: number
  disabled?: boolean
}
```

### 27.13 PluginConfig

```ts
type VerificationCommand = {
  argv: string[]
  cwd?: string
  timeoutMs?: number
}

type PluginConfig = {
  schemaVersion: 1
  profile: string
  storage: {
    root: string              // default ".omo"
    retentionDays: number
    maxTaskRecords: number
    maxArtifactBytes: number
  }
  main: {
    model: ModelRef
    fallback?: ModelRef[]
  }
  plan: {
    model?: ModelRef
    planDir: string           // default ".omo/plans"
    requireApproval: boolean
  }
  categories: Record<string, CategoryProfile>
  agents: Record<string, AgentProfile>
  skills: { disabled: string[] }
  mcp: {
    disabled: string[]
    allowlist: string[]
  }
  limits: {
    maxParallelTasks: number
    maxContinuations: number
    taskTTLHours: number
    subagentDepth: number
    verificationCommands: VerificationCommand[]
  }
  experimental: Record<string, unknown>
}
```

### 27.14 SkillRegistration 与 McpRegistration

```ts
type SkillRegistration = {
  schemaVersion: 1
  id: string
  name: string
  source: "bundled" | "shared" | "user" | "project"
  path: string
  trigger?: "keyword" | "command" | "auto"
  enabled: boolean
}

type McpRegistration = {
  schemaVersion: 1
  name: string
  source: "builtin" | "user" | "skill" | "remote"
  transport: "http" | "local"
  enabled: boolean
  allowlist?: string[]
}
```

## 28. 文件与目录布局

### 28.1 项目

```text
<project>/
  .omo/
    plans/
      <slug>.md
      <slug>.progress.json
    approvals/
      <planID>.json
    boulder/
      <planID>.json
    notepads/
      <sessionID>.md
    ledger/
      <plan-slug>/
        <item-id>.<attempt>.json
    tasks/
      index.jsonl
      <taskID>.json
    artifacts/
      <taskID>/
        ...
    quick/
      <sessionID>.json
    state/
      modes/
        <sessionID>.json
    locks/
      <name>.lock
    cache/
      ...
  .gitignore
```

`.gitignore` 建议：

```gitignore
.omo/cache/
.omo/artifacts/
.omo/locks/
.omo/state/modes/
```

计划意图、progress、approval 镜像、boulder、notepad、ledger、task 记录可以提交，便于评审和恢复；artifact 可能很大，按需提交或上传。`.omo/quick/` 和 `.omo/state/` 默认不提交。

### 28.2 全局

```text
~/.omo/
  omo-v2.jsonc
  state/
    migrations.json
  logs/
    omo-v2.log
```

### 28.3 Worktree

- 使用 V2 `ctx.worktree` 创建和删除。
- 目录由宿主策略决定，插件不硬编码。
- Boulder 记录 worktree 路径；恢复时检查。
- 任务完成或取消后，检查未提交改动，保留 patch/branch 或提示用户。

## 29. 存储后端与一致性

### 29.1 事实来源矩阵

| 数据 | 权威来源 | 派生/镜像 | 说明 |
|---|---|---|---|
| 任务生命周期 | V2 child session/Job 的 liveness | TaskRecord、TaskEvent | TaskStore 是 TaskRecord status 的唯一写者；宿主只提供存活证据 |
| 计划意图 | 计划文件 frontmatter | PlanMeta 内存对象 | 只存 objective/items/acceptance 等意图 |
| 计划进度 | PlanProgress sidecar | UI、boulder | item status/evidenceIDs/attempts 不写回计划文件 |
| 计划批准 | `.omo/approvals/<planID>.json`（命令层写） | `ctx.storage` 项目 key 缓存 | 模型文件工具 deny；storage 不是项目作用域 |
| 执行进度 | `.omo/boulder/<planID>.json` | PlanProgress、UI | 每计划一个文件，lease + bootEpoch |
| 证据 | ledger attempt + artifact summary | TaskRecord.evidence | PASS 指向可重放的 summary 与命令 argv |
| Mode | session metadata | 模式文件镜像 | 主写 metadata；重载时重新应用权限 |
| 配置 | `omo-v2.jsonc` + plugin options | 内存 PluginConfig | 项目级只能收窄安全字段 |
| Agent/Category | 配置 | 注册表 | 插件生命周期 |
| Skill/MCP | 配置 + host | 注册表 | 插件生命周期 |

### 29.2 原子写

```text
write(path, data):
  tmp = path + ".tmp." + random
  write tmp
  fsync tmp
  rename tmp -> path
  fsync dir
```

JSONL 追加：

```text
append(path, line):
  open path with O_APPEND
  write line + "\n"
  fsync
```

读取容忍最后一行不完整：解析失败时忽略并记录 warning。

### 29.3 锁

```ts
type LockFile = {
  owner: string       // pid + host
  acquiredAt: string
  heartbeatAt: string
  reason: string
}
```

- 锁文件：`.omo/locks/<name>.lock`。
- 获取：`O_CREAT|O_EXCL`；失败时读 owner，判断 stale。
- stale：heartbeat 超过 10 分钟，或 owner 进程不存在。
- 持有者每 30 秒更新 `heartbeatAt`；长任务不会因为持有超过 10 分钟被误清。
- 释放：删除；异常退出由 stale 清理。
- 重试：指数退避，最多 30 秒；超时返回 `E_STORAGE_LOCKED`。

### 29.4 并发

- 单服务进程假设；多 session 并发。
- TaskStore 是 TaskRecord 的唯一写者；其他组件提交带 `expectedStatus`、`seq` 的转换，不直接改字段。
- spawn 先写 `spawning` 和 `spawnToken`，再调用 adapter；崩溃后按 token 反查。
- 同一 taskID 的写入串行；写任务并行需要 worktree，Phase 1 串行。
- boulder 每计划一个文件，执行者持有 lease；第二个会话打开同一计划返回 `E_BOULDER_OWNED`。
- 任务索引在保留期内 append-only，读多写少。

## 30. 生命周期、保留与清理

| 数据 | 保留 | 清理 |
|---|---|---|
| TaskRecord | 完成 30 天或每项目 200 条 | 启动/每日清理 |
| Failed Task | 90 天 | 保留错误、attempt 和 evidence 摘要 |
| TaskEvent | 30 天 | 与 Task 一起，保留审计摘要 |
| Boulder | 计划完成/放弃后 30 天 | 归档后删除 |
| PlanProgress | 计划完成/放弃后 90 天 | 归档 |
| Notepad | 计划周期 + 30 天 | 归档 |
| Ledger | 长期 | 按 attempt 追加，默认不删 |
| Artifact summary | 长期或跟随 ledger | 可重放摘要保留 |
| Artifact raw | 计划完成 + 30 天 | 可 pin，过期写 sha256 |
| Worktree | 任务结束 | 有未提交改动则保留到确认 |
| Logs | 7 天 | 轮转 |

清理必须在启动后、任务完成后、计划归档时执行；清理前检查引用，不删除仍被 ledger 引用的 artifact。TaskEvent 在保留期内 append-only；清理按 Task 整体删除，避免半删。

## 31. 恢复与对账

### 31.1 激活扫描

插件 setup 在第一次 session/command 请求触发激活时执行，不是 `serve` 进程启动时。

```text
for each TaskRecord with status in queued/spawning/running/waiting:
  if status == spawning and childSessionID is missing:
       find child sessions with parentID == record.parentSessionID
       and metadata.omo.spawnToken == record.spawnToken
       if found: attach child, mark running
       else if older than spawnTimeout: mark lost

  session = host.session.get(childSessionID)
  busy = session?.time.busy
  outcome = session?.outcome
  if busy or outcome == running: keep waiting
  else if outcome == completed or outcome == failed:
       submit reconcile event; running -> waiting, require main review
  else: mark lost

reverse scan child sessions with parentID == this session and no TaskRecord:
  create orphan record + notification; do not delete or resume automatically

for each boulder with status active:
  if boulder.bootEpoch != currentBootEpoch: set resumeRequired = true
  if lease heartbeat stale: clear lease, set resumeRequired = true
  do not inject continuation from recovery
```

激活时扫描一次；`/tasks` 手动触发；Phase 1 可加低频定时扫描。否则激活后新增的 running 记录不会被对账。

宿主适配层只使用可观察的 session 状态和 `time.busy/idle`、`outcome`，不直接调用 `session.active.has` 或 `job.get`。

### 31.2 对账表

| Session | Record | 处理 |
|---|---|---|
| spawning，无 child | spawning | 按 spawnToken 反查；超时标记 lost |
| busy/running | running | 保持 |
| idle/completed | running | 标记 waiting，等待 main 读结果 |
| missing | running/spawning | 标记 lost |
| idle | succeeded 但无 evidence | 降级 waiting，要求补证据 |
| missing | succeeded | 保留记录，标记 orphan |
| cancelled | running | 标记 cancelled |
| 有 child，无 TaskRecord | 无 | 创建 orphan 记录，不自动接管 |

### 31.3 不自动做的事

- 不自动重跑失败任务。
- 不自动把 running 当成功。
- 不自动批准计划。
- 不自动删除有未提交改动的 worktree；先记录 `git status`、diff 和未跟踪文件，保留到用户确认。
- 不自动恢复旧 bootEpoch 的 boulder；需要用户再次 `/execute`。

## 32. 迁移与版本

1. 每个持久文件带 `schemaVersion`。
2. 迁移注册表：`1 -> 2`、`2 -> 3`，每步纯函数。
3. 迁移前备份 `.bak`；失败回滚。
4. 支持 dry-run，输出将要改的文件。
5. 配置 schema 与数据 schema 分开版本。
6. 宿主 V1 配置由 V2 自己归一化，插件不改写。

## 33. 隐私、安全与容量

### 33.1 隐私

- 本地优先，无默认遥测。
- 不存 secret、完整 prompt、文件内容。
- TaskRecord 只存 prompt digest 和脱敏 preview。
- 日志脱敏：API key、token、Authorization、env 值。
- Memory 独立，默认关闭或显式启用。
- Artifact 可能含敏感内容，默认 gitignore，用户可 pin。

### 33.2 安全

- 文件路径必须限制在项目或 worktree 内；`storage.root` 默认 `.omo`，解析后必须在项目根内。
- 控制面路径 `.omo/approvals/`、`.omo/state/`、`.omo/boulder/`、`.omo/tasks/`、`.omo/ledger/` 对模型文件工具 deny，只由插件控制面写。
- `ctx.storage` 是插件全局，不是项目作用域；所有 key 必须带项目前缀，且不能作为批准或 lease 的唯一事实来源。
- 符号链接检查，防止逃逸。
- 计划文件只写配置的 `planDir`（默认 `.omo/plans`），且必须在项目根内。
- boulder/task 文件权限 0600 或项目默认。
- 清理不跟随 symlink。

### 33.3 容量

| 数据 | 估算 | 上限 |
|---|---|---|
| TaskRecord | 2KB | 200 条/项目 |
| TaskEvent | 0.5KB | 30 天或跟随 Task |
| Ledger | 1KB/attempt | 1000 attempts |
| Artifact summary | 2KB/项 | 跟随 ledger |
| Artifact raw | 变化大 | 配置配额，过期先回收 raw |
| Notepad | 10KB/计划 | 配置配额 |

超过上限时先回收过期 raw artifact，再提示用户归档或清理；summary、命令 argv 和失败 attempt 不静默删除。
# Part IV：详细设计与验收

## 34. Plugin 启动与装配

### 34.1 setup 顺序

```text
1. load plugin options
2. load omo-v2.jsonc (global -> project -> env)
3. validate config, migrate schema
4. create storage roots and locks
5. register commands
6. register agents (main + subagents); via `ctx.agent.transform` hide built-in plan from primary selection and verify `debug agents`
7. register categories
8. register task tools and control tools
9. register session hooks (prompt, context, idle, compaction)
10. register tool hooks (execute.before/after)
11. register skills
12. register MCP
13. register RPC and event listeners
14. run recovery scan
15. log ready summary
```

任何核心步骤失败都返回明确错误，不静默降级。非核心步骤（如某个 MCP）失败只记录 warning。

### 34.2 注册顺序约束

| 顺序 | 原因 |
|---|---|
| config -> agents | agent 的 model/permissions 来自 config |
| agents -> session hooks | hooks 需要解析 agent |
| built-in plan transform -> command surface | 先隐藏第二 primary，再暴露 `/plan` |

内置 plan 仍是宿主 agent，插件通过 `agent.transform` 将其从 primary 选择面隐藏，并停止使用它的权限/提示词；插件 plan 模式只由 main 的 ModeState 驱动。若宿主版本不支持隐藏，Phase 0 必须记录并降级为“不注册第二入口”，不能两套 plan 并存。
| task tools -> recovery | recovery 需要 TaskStore |
| permissions -> tools | 工具面依赖权限规则 |
| skills/MCP -> prompt | 上下文注入需要已注册的 skill/MCP |

### 34.3 cleanup

逆序释放：

```text
event/RPC -> MCP -> skills -> hooks -> tools -> agents -> storage locks
```

cleanup 必须幂等；重复调用不报错。

### 34.4 reload

V2 支持插件重载时：

1. 停止接受新任务。
2. 等待运行中任务到达安全点，或保留给宿主 Job。
3. 释放 RPC/事件。
4. 重新 setup。
5. 恢复状态，不重复 spawn。

Phase 1 只要求 reload 不崩溃；Phase 2 做完整热重载。

## 35. 命令

### 35.1 命令表

| 命令 | 语法 | 前置条件 | 效果 | 失败 | 归属 |
|---|---|---|---|---|---|
| `/plan` | `/plan [request]` | 不在 execute | 进入 plan 模式，加载 skill，只读权限 | 执行中时要求先停止 | 插件 |
| `/approve` | `/approve` | 当前计划处于 draft | 写 ApprovalStore，PlanProgress 标为 approved | 无计划/已批准/hash 不匹配 | 插件 |
| `/execute` | `/execute` | ApprovalStore 有匹配记录 | 进入 execute，获取 lease，读 boulder | 计划未批准/被占用/旧 bootEpoch | 插件 |
| `/quick` | `/quick <request>` | main 模式 | 进入 quick，记录 QuickRecord，单请求后退出 | 范围超过 quick 边界 | 插件 |
| `/cancel` | `/cancel` | 在 plan/quick/review/execute | 退出当前模式；execute 释放 lease 并暂停 boulder | 无 | 插件 |
| `/stop-continuation` | `/stop-continuation` | 有 active boulder | 只暂停 boulder，不停止宿主 goal | 无 active 时提示 | 插件 |
| `/tasks` | `/tasks [status]` | 无 | 列出任务和 orphan | 无 | 插件 |
| `/task` | `/task <id>` | 无 | 查看任务详情和 result 摘要 | 不存在 | 插件 |
| `/review` | `/review [diff\|pr\|path]` | 有 diff 或目标 | 进入 review 模式 | 无目标 | 插件 |
| `/goal` | `/goal <objective>` | 宿主支持 goal | 透传宿主 goal 或明确禁用 | 目标为空/宿主无 goal | 宿主 |

### 35.2 命令语义

- 命令是硬入口：可以改模式、改权限、写状态。
- 命令执行前检查前置条件，失败返回 `E_PLAN`/`E_TASK`/`E_PERMISSION`。
- 命令幂等：重复 `/execute` 不重复创建任务。
- 命令结果写入 session metadata、事件日志或 plugin storage；命令不直接改计划意图。
- `/approve` 只写 ApprovalStore 和 PlanProgress，不改计划意图；批准后修改计划会使 hash 失效。
- `/goal` 是宿主命令，插件不重复注册；`/stop-continuation` 只停 boulder，不冒充 goal 控制器。

### 35.2.1 Quick 边界

`/quick` 是显式入口，Phase 1 不允许 main 静默判断 quick。允许：单文件或单函数、位置明确、可逆、无 schema/API/依赖/安全边界变化、可在一次请求内验证。超出任一条就停止 quick，转 `/plan`。

Quick 必须写 `QuickRecord`（scope、files、verification、evidence），可以 main 直接改，也可以 spawn `categories.quick` executor；没有 QuickRecord 的写操作不算 quick。Quick 不触发 boulder 续跑。

### 35.3 关键字

| 关键字 | 行为 | 边界 |
|---|---|---|
| `plan` | 软注入计划指令 | 不切权限，不绕过 gate |
| `execute` | 软注入执行指令 | 不切权限 |
| `ulw` | 注入深度工作指令 | 不改变模型/权限 |
| `team` | 注入团队模式提示 | 需要 team 工具可用 |
| `hyperplan` | 注入对抗规划提示 | 需要 team 工具可用 |

关键字 detector：

1. 剥离代码块、引号、否定、路径、长标识符。
2. 只在用户消息开头或明确动词时触发。
3. 与命令冲突时，命令优先。
4. 触发记录事件，便于审计。

## 36. Mode Manager

### 36.1 状态

```ts
type Mode = "main" | "plan" | "execute" | "review" | "quick"
```

存储：session metadata `metadata.omo.mode`。文件镜像只读。

### 36.2 进入 plan

1. 检查当前不在 execute。
2. 写 metadata。
3. 应用 plan permissions：edit 只允许 `.omo/plans`，shell 只读。
4. 注入 plan instructions。
5. 加载 `ulw-plan` skill。
6. 记录事件。

### 36.3 进入 execute

1. `/approve` 写入 ApprovalStore，`/execute` 只认 hash 匹配的批准记录和有效 lease。
2. 写 metadata。
3. 应用 execute permissions：main 默认 edit deny，写操作委派 executor；`/quick` 例外走 QuickRecord。重载后重新应用。
4. 注入 execute instructions。
5. 加载 `ulw-execute` skill。
6. 读 boulder，继续或开始；旧 bootEpoch 需要用户再次 `/execute`。
7. 记录事件。

### 36.4 退出

- `/execute` 完成，或 `/cancel`、`/stop-continuation` 回到 main。
- 释放 boulder lease；保留 approval、progress、boulder/ledger/notepad。
- 清理临时 permissions，恢复 main 默认。

### 36.5 不变量

1. 同一 session 只有一个 mode。
2. plan 模式不能写业务文件。
3. execute 必须有与当前 planHash 匹配的 ApprovalRecord；quick 模式除外。
4. review 不修改产品代码。
5. mode 切换必须可见。
6. 启动/重载时从 ModeState 重新应用 plan/execute 权限，不能只恢复标签。
7. ModeState 只由 CommandRegistry/ModeManager 写；模型/子 agent 不能直接改。

### 36.6 Quick 模式

- `/quick <request>` 显式进入，不靠 main 静默判断。
- quick 不创建 boulder，不参与 continuation。
- 写 `QuickRecord`：scope、files、verification、evidence。
- main 可以直接改，或 spawn `categories.quick` executor；两者都必须有 diff 和验证证据。
- 一次请求结束自动回 main；范围变大时停止并转 `/plan`。

## 37. 计划子系统

### 37.1 访谈协议

阶段：

1. 意图：这是重构、新功能、研究、评审还是运维。
2. 目标：要解决什么问题，不做什么。
3. 约束：技术栈、兼容性、时间、风险、权限。
4. 现状：相关文件、已有模式、测试、构建。
5. 方案：至少两个选项，推荐一个，说明取舍。
6. 验收：具体命令、可观察结果、artifact。
7. 风险：回滚、边界、安全、成本。
8. 计划：拆成可执行项，每项有 agent/category/验收。

停止条件：

- 目标、非目标、约束、验收都明确。
- 没有 blocking open question。
- 计划项可以独立执行和验证。
- 用户批准。

### 37.2 计划模板

```md
---
schemaVersion: 1
id: plan_...
slug: ...
title: ...
objective: ...
nonGoals: []
constraints: []
acceptance: []
risks: []
items: []
decisions: []
openQuestions: []
---
# Title

## Context
## Goals
## Non-goals
## Constraints
## Current state
## Options
## Recommended approach
## Plan items
## Verification
## Rollback
## Open questions
```

### 37.3 Plan gate

```text
PlanGate.assert(action, input):
  if action == "execute":
    require ApprovalStore.match(planID, canonicalPlanHash(plan))
  if action == "spawn-write":
    require ApprovalStore.match(...) or quickRecord
  if action == "spawn-read": allow
  if action == "plan-consultant" or action == "plan-reviewer":
    require userRequestedPlan and touchedPlanFile
  else deny
```

`/approve` 是唯一写批准记录的入口：

```text
/approve
  -> canonical = canonicalPlanIntent(plan)
  -> hash = sha256(canonical)
  -> ApprovalStore.put({ planID, planHash, approvedBy, approvedAt, sessionID, commandID })
       -> 权威：.omo/approvals/<planID>.json（原子写、命令层）
       -> 缓存：ctx.storage，key 必须带项目前缀
  -> PlanProgress.status = approved
```

`/execute` 只认项目内 `.omo/approvals` 中与当前 canonical planHash 匹配的记录，不认 frontmatter 里的 `approvedAt`。`ctx.storage` 是插件全局，不是项目作用域；它只能做缓存，不能做唯一事实来源。模型和普通文件工具不能写 `.omo/approvals/`。

Phase 1 用于 `/execute` 批准；Phase 2 接入 consultant/reviewer。`executed` 是当前计划的标志，新计划创建时重置。`touchedPlanFile` 由当前 session 的 plan 文件写事件置位。

### 37.4 角色

| 角色 | 输入 | 输出 | 边界 |
|---|---|---|---|
| main | 用户对话、代码上下文 | 计划文件、决策 | 拥有最终计划 |
| planner（可选） | 访谈记录、代码路径 | 分析、草案、open questions | 不访谈，不写最终计划 |
| plan-consultant | 计划草案 | 缺口、风险、问题 | 只读，不 spawn |
| plan-reviewer | 最终计划文件 | OKAY/REJECT + 理由 | one-shot，只读 |

### 37.5 计划修订

- 用户或 reviewer 提出修改，main 改计划文件。
- 修改后重新计算 `planHash`。
- `planHash = sha256(canonicalPlanIntent)`，覆盖 objective、nonGoals、constraints、acceptance、risks、items 的 id/title/description/agent/category/acceptance、decisions、openQuestions；忽略 Markdown 格式、空白、时间字段和进度。
- 已批准计划修改后 ApprovalStore 的 hash 不匹配，需要重新 `/approve`。
- boulder 的 planHash 不匹配时停止执行。

## 38. 执行子系统

### 38.1 Boulder

```json
{
  "schemaVersion": 1,
  "id": "boulder_...",
  "createdAt": "2026-11-29T10:00:00Z",
  "updatedAt": "2026-11-29T10:30:00Z",
  "planID": "plan_...",
  "planPath": ".omo/plans/feature-x.md",
  "planHash": "sha256:...",
  "progressPath": ".omo/plans/feature-x.progress.json",
  "status": "active",
  "lease": {
    "sessionID": "ses_...",
    "bootEpoch": "boot_...",
    "heartbeatAt": "2026-11-29T10:30:00Z"
  },
  "bootEpoch": "boot_...",
  "resumeRequired": false,
  "currentItemID": "item_2",
  "worktree": null,
  "continuationCount": 0,
  "lastSignature": null,
  "lastError": null,
  "lastDiffHash": null
}
```

### 38.2 Notepad

- 记录 learnings、decisions、issues、problems、handoff。
- 委派前读，委派后写。
- 子 agent 读同一份 notepad，不接受 main 的转述。
- 条目带 taskID/planItemID，便于检索。

### 38.3 Ledger

- 每个计划项每个 attempt 一条 LedgerEntry，不覆盖失败历史。
- PASS 必须有 artifact summary 和可重放命令 argv。
- 失败保留命令、退出码、输出 sha256 和 attempt。
- gate reviewer 读全部 attempt，不读自述。
- raw artifact 过期时保留 summary 和 `artifactExpiredAt`，PASS 仍可解释。

### 38.4 五道门

| 门 | 做什么 | 证据 |
|---|---|---|
| 1. 计划重读 | 读当前项、验收、约束 | 计划意图 hash |
| 2. 自动验证 | 诊断、类型、构建、测试 | argv、退出码、输出 sha256 |
| 3. Manual QA | 真实 surface 跑一遍 | 截图、日志、API 响应 |
| 4. 对抗 QA | 反例、边界、回滚 | 测试或复现记录 |
| 5. 清理回执 | 进程、端口、worktree、临时文件 | 清理日志；dirty worktree 保留 |

Phase 1 做 1、2、5；Phase 2 做 3、4。

### 38.5 Continuation

```text
on experimental.idle / execution.failed / execution.interrupted / startup:
  boulder = readBoulderForSession(sessionID)
  if mode != execute: return
  if !boulder or boulder.status != active: return
  if boulder.resumeRequired: return
  if boulder.lease.sessionID != sessionID: return
  if background has own subagent/shell: return
  if hostGoal.active(sessionID): return   // 同一 session 只允许一个续跑仲裁者
  plan = readPlan(boulder.planPath)
  if planHash mismatch: pause
  progress = readProgress(boulder.progressPath)
  next = first pending/blocked item in progress
  if none: complete
  if next.status == blocked: pause
  signature = hash(planHash + next.id + boulder.lastError + boulder.lastDiffHash)
  if signature == boulder.lastSignature: pause (no progress)
  if continuationCount >= max: pause
  inject synthetic continuation with current item and next step
  update boulder
```

停止条件：

- 计划完成。
- 无未完成项。
- 重复签名。
- 连续失败。
- 用户 `/stop-continuation` 或 `/cancel`。
- 等待用户决策。
- 达到 maxContinuations。
- 旧 bootEpoch 或 `resumeRequired`。
- 宿主 goal 正在同一 session 续跑。

触发面是 idle、`execution.failed/interrupted` 和启动对账；失败/中断只注入一次，靠签名防重。

goal 状态只来自 `rpc.opencode.goal.changed`，或 goal RPC `get`；不要从 context reminder 解析。事件名不稳定时由 adapter 隔离。

### 38.6 Final Wave

- 所有计划项完成后，跑一次全量验证。
- gate-reviewer 复现关键声明。
- main 汇总证据，交付用户。
- 失败回到对应计划项，不新建平行计划。

## 39. 任务子系统

### 39.1 Spawn 算法

默认实现是 `SessionTaskAdapter`。以下为控制面伪代码，真实 adapter 见 16.3.1；不把 `session.create` 作为业务契约。

```text
spawn(input):
  validate input
  if clientRequestID exists: return existing
  resolved = Router.resolve(input.agent, input.category, input.model)
  PermissionGuard.assertSpawn(resolved)
  if depth exceeded: error
  record = TaskStore.beginSpawn(queued -> spawning, spawnToken)
  receipt = TaskAdapter.spawn({
    parentSessionID, taskID, spawnToken,
    agent: resolved.agent, category: resolved.category,
    model: resolved.model, prompt: brief,
    permissions: resolved.permissions
  })
  TaskStore.attachChild(record.id, receipt.childSessionID)
  TaskStore.transition(record.id, spawning -> running)
  return record
```

`PermissionGuard` 在 spawn 前计算 `resolved.permissions = agent.permissions + category.denies + mode.childDenies`，adapter 必须接收这个结果；不依赖宿主默认继承。execute 模式不把 main 的 `edit deny` 传给 executor；plan 模式才追加 edit deny。child session 的 `omo.mode` 设为 `subagent`，context hook 不读父会话 mode。

写能力 agent（executor、docs 等）在 main 中 spawn 时，还要求 ApprovalRecord 或 `/quick` 例外；否则返回 `E_PLAN_NOT_APPROVED`。只读或只写报告的 agent（explore、code-reviewer、qa-executor 等）不受 plan 限制，但必须显式传入收窄后的权限集。

内置 `subagent` 工具必须从 main 和 executor 的工具面移除或 deny，否则模型可以绕过 `task`，TaskStore 记录不到。`task` 工具自己执行 `permission.assert("subagent")`。

### 39.2 控制面

| 工具 | 行为 | 幂等 |
|---|---|---|
| `task_send` | 向子会话发 follow-up | 是，按 clientRequestID |
| `task_output` | 读持久化 result 摘要，必要时经 adapter 读 session context；不返回完整 transcript | 是 |
| `task_cancel` | 经 adapter interrupt 子会话，TaskStore 记事件 | 是 |
| `task_resume` | 经 adapter 继续可恢复会话 | 是；依赖宿主，Phase 0 验证 |
| `task_list` | 列出任务和 orphan | 是 |

### 39.3 通知

- 子会话结束，宿主把最后 assistant 文本作为 `<background-result kind="subagent">` 送到父会话。
- NotificationBridge 订阅子会话 `session.execution.succeeded/failed/interrupted`，用 `session.context` 读最后 assistant 文本。
- 把 `TaskOutputSnapshot` 写入 `TaskRecord.result`，提交 `notification` 和 `output_captured` 事件。
- TaskStore 把 `running -> waiting`，不直接写 succeeded。
- 通知去重：child execution event ID；迟到通知按 `seq` 和 `expectedStatus` 拒绝或标记 reconciled，不能把 failed 改回 running。
- 通知失败：记录 running/waiting，启动对账。
- main 被唤醒后读 result 摘要和 live snapshot，验证后写 succeeded/failed。

### 39.4 恢复

见 31 节。恢复只做对账和标记，不自动重跑。

### 39.5 深度

- 默认 `experimental.subagent_depth=1`。
- executor 不能再 spawn。
- 需要 depth 2 的角色（deep-executor 等）。
- 超过深度返回 `E_TASK_DEPTH`。

### 39.6 证据

- 子任务返回 evidence。
- main 验证 evidence，不接受空 PASS。
- 证据写入 ledger，TaskRecord 引用。

## 40. Category 解析

### 40.1 模型锁

有些角色依赖特定模型家族：

- oracle（GPT 系）
- multimodal-looker（vision）
- 某些 reviewer（GPT/Claude 校准）

AgentProfile 增加：

```ts
modelLocked?: boolean
```

V2 的 `Model.Ref` 只有 `variant`，没有独立 `reasoning` 字段；`variant` 在宿主侧映射为 reasoningEffort。解析结果只记录 variant，不伪造 reasoning。

规则：

1. `modelLocked=true`：agent model 和 agent fallback 优先；category 模型链只作为最后 fallback，且必须满足 `requiresModel`。
2. `modelLocked=false`：category 模型链优先，agent model 为链尾。
3. `requiresModel`：在解析后校验，不匹配则尝试 fallback，仍不匹配报错。
4. 跨 provider 在 spawn 前解析，不用 `experimental.model.resolve` 跨 provider。
5. provider 余额/配额错误（如 `credit_balance_exhausted`）映射为 `E_MODEL_QUOTA`，尝试 fallback，不当作 `E_MODEL_UNAVAILABLE`。

### 40.2 解析表

| 字段 | 来源 | 冲突 |
|---|---|---|
| 角色身份 | agent | agent 优先 |
| 模型链 | category（除非 modelLocked） | category 优先，agent model 链尾 |
| 变体/推理 | category | category 优先 |
| prompt 主体 | agent | agent 优先 |
| prompt 增量 | category | 追加 |
| 工具 allow | agent | 交集 |
| 工具 deny | agent + category | 并集，deny 优先 |
| permissions | agent | category 不能放宽 |
| 生命周期 | agent | agent 优先 |
| 采样参数 | category | category 优先 |

`disabled` category 不参与解析；此时 agent 必须能独立解析模型，否则返回 `E_MODEL_UNAVAILABLE`。

### 40.3 示例

```text
agent=executor, category=deep-low
  -> executor role
  -> model = deep-low.model or fallback
  -> prompt = executor.system + deep-low.promptAppend
  -> tools = executor.tools minus deep-low.deny

category=quick
  -> generic executor
  -> model = quick.model
  -> prompt = executor.system + quick.promptAppend
  -> tools = executor.tools minus quick.deny

agent=oracle, category=ultrabrain
  -> oracle role, modelLocked=true
  -> model = oracle.model (GPT)
  -> category prompt append allowed
  -> category tools only narrow
```

### 40.4 校验

1. category 不能增加 agent 没有的工具。
2. category 不能放宽 agent 的 permissions。
3. category prompt 不能替换 agent system。
4. 模型链不能为空。
5. 变体必须在模型 variants 中。
6. requiresModel 必须是合法 model ref。

## 41. 工具与权限策略

### 41.1 角色工具矩阵

子会话权限不继承整包：spawn 时显式传入 `agent.permissions + category.denies + mode.childDenies`。plan 模式追加 edit deny；execute 模式不把 main 的 edit deny 传给 executor。下表的 shell 权限是上限，不是默认授予。

| 角色 | edit/write | shell | subagent | question | 备注 |
|---|---|---|---|---|---|
| main | `/quick` 例外 | 只读；execute 模式可跑验证 | 禁止；用 task | 允许 | 默认不写业务代码；写操作需 QuickRecord |
| plan | 只写 planDir | 只读 | 禁止写 | 允许 | 不写 approvals/state/boulder |
| planner | 禁止 | 只读 | 禁止 | 禁止 | 分析 |
| plan-consultant | 禁止 | 只读 | 禁止 | 禁止 | 缺口 |
| plan-reviewer | 禁止 | 只读 | 禁止 | 禁止 | one-shot |
| executor | 允许 | 允许 | 禁止 | 禁止 | 单线程 |
| deep-executor | 允许 | 允许 | 可选 | 禁止 | depth 2 |
| todo-runner | 不适用 | 不适用 | 不适用 | 不适用 | 参考，不注册 |
| explore | 禁止 | 只读 | 禁止 | 禁止 | 搜索 |
| librarian | 禁止 | 只读 | 禁止 | 禁止 | 外部 |
| oracle | 禁止 | 只读 | 禁止 | 禁止 | 顾问 |
| multimodal-looker | 禁止 | 禁止 | 禁止 | 禁止 | 只读附件 |
| code-reviewer | 报告 | 只读 | 禁止 | 禁止 | 评审 |
| qa-executor | 报告/artifact | 受限执行（test/browser） | 禁止 | 禁止 | 真实 QA，不写产品代码 |
| gate-reviewer | 报告 | 仅 gate-replay | 禁止 | 禁止 | 最终门，独立复现 |
| docs | 文档 | 可选构建 | 禁止 | 禁止 | 非产品代码 |

### 41.2 Shell 守卫

不允许 shell 解释器。所有命令按 argv 执行，拒绝 `|`、`>`、`>>`、`;`、`&`、`$()`、反引号。

允许（exact argv，参数还要过路径和 flag 检查）：

```text
git status / log / diff / show
ls / find / rg / grep / cat / head / tail / wc
jq
pwd
test -f / test -d
```

拒绝：

```text
rm / mv / cp / chmod / chown
tee / dd
重定向或命令拼接
npm / bun / pnpm / yarn install
git commit / push / reset --hard / clean -fd
docker / kubectl / terraform apply
find -exec / -execdir / -delete / -ok / -okdir
rg --pre
git diff --output / git log --output
git --ext-diff / --textconv / --paginate
git branch 除 --list / --show-current 之外的参数
sed 的 w/W 写脚本或 -i / --in-place
bash -c / sh -c
```

`ShellRule` 形状：

```ts
type ShellRule = {
  argv: string[]
  denyFlags?: string[]
  pathScope: "project" | "worktree"
  allowNetwork?: boolean
}
```

execute 模式下 main/executor 可以运行项目验证命令（test/typecheck/build），由 `limits.verificationCommands` 的 exact argv allowlist 控制；安装、发布、删除仍然拒绝。`verificationCommands` 为空时配置校验返回 `E_CONFIG`，Phase 1 验收要求项目至少配置 test/typecheck 中的一条。

gate-reviewer 不走通用 shell，只通过受限重放通道执行 ledger 中记录过的 argv；见 41.5。

### 41.3 破坏性操作

需要用户确认：

- 删除文件/目录。
- 覆盖未提交改动。
- 强制推送。
- 发布/部署。
- 发送外部消息。
- 修改权限/密钥。

### 41.4 Code Mode

- Code Mode 目录可能包含未在 `event.tools` 展示的工具。
- 硬边界必须在 permissions；context filtering 不是安全边界。
- 对 Code Mode 的目录做 permission 过滤测试。

### 41.5 Gate replay

`gate-reviewer` 需要独立复现，但不能拿通用 shell。它只能调用受限重放：

```text
gate-replay({ ledgerEntryID, commandIndex }):
  entry = readLedger(ledgerEntryID)
  cmd = entry.evidence.commands[commandIndex]
  assert cmd.argv recorded and normalized
  worktree = createCleanReplayWorktree()
  run argv with cwd, env hash, timeout, no network by default
  capture exit code + output artifact
  append replay record to ledger
```

重放不接受模型临时构造的命令，只接受 ledger 里已有的 argv。qa-executor 可以写报告和 artifact，并在沙箱里跑测试/浏览器，但不能改产品代码；它的权限是受限执行加 artifact 写，不是 execute 的整包继承。

### 41.6 绕过测试

Phase 0 的 P0-11 和 Phase 1 的 E5 必须覆盖：

1. main 只能通过 `task` spawn；内置 `subagent` 不在工具面，直接调用返回 deny。
2. 模型 write 到 `.omo/tasks/`、`.omo/approvals/`、`.omo/boulder/`、`.omo/ledger/` 返回 `E_PERMISSION_DENIED`。
3. `git branch -D/-m/-f`、`sed` 的 `w/W` 脚本、`git --ext-diff/--textconv/--paginate` 被 `E_SHELL_POLICY` 拒绝。
4. 子会话不能借内置 `subagent` 或 `task` 再 spawn。

## 42. 技能与 MCP

### 42.1 技能加载

顺序：

1. bundled skills
2. shared skills
3. user skills
4. project skills

同名覆盖：project > user > shared > bundled。禁用列表优先。

### 42.2 技能清单

| 家族 | 技能 |
|---|---|
| 计划执行 | ultrawork、ulw-plan、ulw-execute、ulw-loop、mass-ulw、ulw-research、hyperplan |
| 研究证据 | browser、ultimate-browsing、coding-agent-sessions、data-scientist、debugging、eval-integrity、security-research、security-review、x-search |
| 工程质量 | ast-grep、programming、refactor、remove-ai-slops、review-work、git、github、lsp-setup、init-deep、visual-qa、frontend |
| 环境元 | give-me-tips、onboarding、visualize、omo-relay、dev-browser、team-mode |

### 42.3 MCP 加载

| Server | 宿主 | 传输 | 默认 |
|---|---|---|---|
| context7 | Native/OpenCode | http | lazy/启用 |
| grep_app | Native/OpenCode | http | lazy/启用 |
| websearch | OpenCode | remote | 启用，按 key |
| lsp | OpenCode | local | 可执行存在时 |
| skill MCP | 两者 | 动态 | 按 skill |
| 用户 MCP | 两者 | 动态 | 按配置 |

规则：

1. context7 和 grep_app 第一批迁移。
2. websearch 用 V2 宿主能力，不重复注入。
3. lsp 单独 spike。
4. skill/user MCP 默认不进常驻工具面。
5. env/headers allowlist，secret 不进配置 dump。

## 43. 配置加载

### 43.1 安装与启用

Phase 1 先支持本地安装，是否发布 npm 包待定。

```text
1. 确认 OpenCode 2.4.2。
2. 在 opencode.jsonc 的 plugins 中加入 omo-v2 的本地路径或包名。
3. 可选：创建 ~/.omo/omo-v2.jsonc 覆盖默认配置。
4. 启动 opencode --standalone debug agents，确认 main 可见。
5. 运行 /plan 做 smoke test。
```

最小使用路径：

```text
/plan Add retry to fetch.ts
/execute
/tasks
```

### 43.2 来源与优先级

```text
defaults
  -> global ~/.omo/omo-v2.jsonc
  -> project .omo/omo-v2.jsonc
  -> plugin options
  -> env overrides
```

后者覆盖前者；数组默认合并，显式 `replace` 才替换。

安全字段只从 global、plugin options 或 env 读取，项目级 `.omo/omo-v2.jsonc` 只能收窄：

| 字段 | 项目级权限 |
|---|---|
| `permissions` / `agents.*.permissions` | 只能加 deny 或 ask，不能加 allow |
| `mcp.allowlist` | 只能删除，不能新增 |
| `plan.requireApproval` | 只能设为 true，不能关闭 |
| `limits.verificationCommands` | 只能删除，不能新增 |
| model endpoint / headers / env | 只读，不允许项目级覆盖 |

`plan.planDir` 和 `storage.root` 可以由项目级设置，但解析后必须在项目根内。

`ctx.storage` 是插件全局，不是项目作用域；任何 key 必须带项目前缀。批准和 lease 的权威是项目内 `.omo` 受保护文件，storage 只做缓存。

| 字段 | 默认 | 说明 |
|---|---|---|
| `main.model` | Phase 0 决定 | 主模型，必填 |
| `main.fallback` | `[]` | 主模型 fallback 链 |
| `plan.model` | 继承 main | 计划模型 |
| `plan.planDir` | `.omo/plans` | 计划文件目录 |
| `plan.requireApproval` | `true` | 执行前必须批准 |
| `categories` | 内置 | category 定义，可覆盖 |
| `agents` | 内置 | agent 定义，可覆盖 |
| `skills.disabled` | `[]` | 禁用的技能名 |
| `mcp.allowlist` | `context7`、`grep_app` | 允许的 MCP |
| `storage.root` | `.omo` | 项目状态根目录 |
| `storage.retentionDays` | `30` | artifact/plan 保留天数 |
| `storage.maxTaskRecords` | `200` | 每项目任务记录上限 |
| `storage.maxArtifactBytes` | `52428800` | 单项目 artifact 配额 |
| `limits.maxParallelTasks` | `3` | 并行任务上限；Phase 1 实际为 1 |
| `limits.maxContinuations` | `20` | 续跑上限 |
| `limits.taskTTLHours` | `168` | 任务保留小时 |
| `limits.subagentDepth` | `1` | 子 agent 深度 |
| `limits.verificationCommands` | `[]` | exact argv allowlist；Phase 1 至少一条，空数组返回 `E_CONFIG` |

### 43.3 示例

模型名是示例，不是默认值；默认模型由 Phase 0 决定，实际以宿主可用模型为准。

```jsonc
{
  "schemaVersion": 1,
  "profile": "default",
  "main": {
    "model": "anthropic/claude-opus-5.5",
    "fallback": ["openai/gpt-6.2"]
  },
  "plan": {
    "model": "anthropic/claude-fable-5.2#xhigh",
    "planDir": ".omo/plans",
    "requireApproval": true
  },
  "categories": {
    "deep-high": {
      "model": "openai/gpt-6.2#high",
      "fallback": ["anthropic/claude-opus-5.5"],
      "promptAppend": "中心决策无法只靠证据判定，读所有相关文件。",
      "tools": { "deny": ["browser"] }
    },
    "quick": {
      "model": "openai/gpt-6-luna-fast#low",
      "promptAppend": "最小开销，直接结果。"
    }
  },
  "agents": {
    "executor": {
      "model": "anthropic/claude-sonnet-5.5",
      "permissions": [
        { "action": "*", "resource": "*", "effect": "allow" },
        { "action": "subagent", "resource": "*", "effect": "deny" }
      ]
    }
  },
  "skills": { "disabled": [] },
  "mcp": { "disabled": [], "allowlist": ["context7", "grep_app"] },
  "limits": {
    "maxParallelTasks": 3,
    "maxContinuations": 20,
    "taskTTLHours": 168,
    "subagentDepth": 1,
    "verificationCommands": [
      { "argv": ["bun", "test"] },
      { "argv": ["bun", "run", "typecheck"] }
    ]
  }
}
```

### 43.4 校验

- schemaVersion 必须支持。
- model ref 必须合法。
- category 不能被未知 agent 引用；agent 的 categoryCompatible 必须指向已知 category。
- permissions 不能包含未知 action（error，不静默忽略）；逻辑 action 必须有宿主映射。
- 项目级配置尝试放宽安全字段时返回 `E_CONFIG`。
- `planDir` 或 `storage.root` 解析后逃逸项目根时返回 `E_CONFIG`。
- Phase 1 profile 的 `verificationCommands` 为空时返回 `E_CONFIG`。
- 未知字段保留并警告，不静默丢弃。

### 43.5 迁移

- 配置 schema 版本化。
- 迁移前备份。
- 迁移失败回滚。
- 不自动改用户 V1 配置；V2 自己归一化。

## 44. 可观测性、RPC 与 TUI

### 44.1 日志

```text
ts level sessionID taskID agent category tool event status durationMs tokens errorCode
```

### 44.2 事件

- task.created/updated/completed
- plan.created/approved/changed
- boulder.updated
- mode.changed
- permission.asked/replied
- goal.changed（`rpc.opencode.goal.changed`）
- recovery.summary

### 44.3 RPC

```ts
rpc.register({
  id: "omo-v2",
  methods: {
    status: {},
    tasks: { filter },
    task: { id },
    plan: { sessionID },
    boulder: { sessionID },
    mode: { sessionID },
  },
  events: { changed: {} },
})
```

### 44.4 TUI

Phase 1：命令和文本输出。
Phase 2：任务列表、状态徽标、通知、模式指示器。
Phase 3：计划视图、ledger、artifact 浏览。

## 45. 错误码与用户动作

| 代码 | 场景 | 用户动作 |
|---|---|---|
| `E_CONFIG_INVALID` | 配置 schema 错 | 修配置 |
| `E_CONFIG_VERSION` | schema 版本不支持 | 升级/迁移 |
| `E_HOST_API` | V2 API 缺失/变更 | 升级/降级/报 issue |
| `E_PERMISSION_DENIED` | 权限拒绝 | 请求批准/改规则 |
| `E_SHELL_POLICY` | argv/flag/路径被 shell 策略拒绝 | 改用允许的 argv |
| `E_PLAN_MISSING` | 无计划 | 先 `/plan` |
| `E_PLAN_NOT_APPROVED` | 计划未批准 | 先 `/approve` |
| `E_PLAN_HASH_MISMATCH` | 计划意图变更 | 重新批准 |
| `E_BOULDER_OWNED` | 另一会话持有 lease | 等待或换计划 |
| `E_BOULDER_STALE` | 旧 bootEpoch 或 lease 过期 | 再次 `/execute` |
| `E_TASK_STATE` | expectedStatus/seq 冲突 | 查看 TaskEvent，不要强写 |
| `E_OUTPUT_MISSING` | 回执到达但无 result 摘要 | 检查 adapter/output 捕获 |
| `E_ADAPTER_UNAVAILABLE` | 默认 adapter 不可用 | Phase 0 选择 fallback/fork |
| `E_TASK_NOT_FOUND` | 任务不存在 | 查 `/tasks` |
| `E_TASK_DEPTH` | 超过 subagent 深度 | 调整 depth 或改结构 |
| `E_TASK_DUPLICATE` | 重复 spawn | 使用已有 taskID |
| `E_MODEL_UNAVAILABLE` | 模型不可用 | 换模型/fallback |
| `E_MODEL_QUOTA` | provider 余额/配额不足 | 切 fallback 或充值，不当作模型不存在 |
| `E_TOOL_FAILED` | 工具失败 | 查看输出 |
| `E_STORAGE_LOCKED` | 文件锁 | 等待/清理 stale lock |
| `E_STORAGE_CORRUPT` | 文件损坏 | 从备份/事件重建 |
| `E_CONFIG` | 配置前置条件不满足（空验证命令、路径逃逸、项目级放宽） | 修配置 |
| `E_RECOVERY_ORPHAN` | 任务 orphan | 查看 `/tasks`，resume/rerun |
| `E_EVIDENCE_MISSING` | PASS 无 artifact | 补证据或改判 |

## 46. 测试策略

### 46.1 测试层

| 层 | 范围 | 工具 |
|---|---|---|
| 单元 | resolver、prompt、permissions、storage、state machines | bun test |
| 集成 | plugin load、commands、task spawn、notification、recovery | V2 harness |
| 宿主契约 | hooks、session、job、worktree、permissions | V2 2.4.2 |
| Parity | 与 Native/fork 行为对比 | scenario matrix |
| 端到端 | plan -> execute -> verify -> evidence | real model / mock provider |
| 安全 | 权限绕过、prompt injection、secret 泄露 | adversarial tests |
| 性能 | spawn、notification、prompt token | benchmarks |
| 文档 | HTML 宽度、目录、链接、draft guard | WebView + scripts |

### 46.2 必测场景

1. 插件加载，main 可见，plan 不暴露为第二 primary。
2. `/plan`、`/approve`、`/execute` 的权限和状态转换。
3. plan gate 拒绝未批准执行，批准 hash 不匹配也拒绝。
4. category 解析 model/variant/prompt/tools。
5. task spawn 有回执、result 摘要落盘、output/cancel/resume。
6. background-result 唤醒 main，状态转 waiting 而不是 succeeded。
7. 重启 orphan 标记，不假成功；不自动恢复旧 bootEpoch。
8. permission deny 不能绕过；find/rg/git 参数绕过用例被拒。
9. Code Mode 工具边界。
10. evidence PASS 必须有 artifact summary。
11. 计划进度写回不改变 planHash；意图变更要求重批。
12. worktree 隔离和 dirty worktree 保留。
13. 五道门失败回到计划项。
14. team/DAG/memory 接口预留。
15. 项目级配置尝试放宽安全字段返回 `E_CONFIG`。
16. 子会话权限取父模式、agent、category 交集。
17. gate-reviewer 只能重放 ledger argv，临时命令被拒。
18. 宿主 goal 活跃时 boulder continuation yield。
19. `/quick` 必须有 QuickRecord 和验证证据。
20. 内置 subagent 不可见或 deny，只能走 task。
21. 模型写控制面路径返回 `E_PERMISSION_DENIED`。
22. `git branch -D`、`sed w`、`git --ext-diff` 被 shell 策略拒绝。
23. `/execute` 后的 main edit deny 与 executor 写权限分开。

### 46.3 测试夹具

| 夹具 | 用途 |
|---|---|
| V2 host harness | 加载插件、注册 agent/command/tool、模拟 session/job 事件 |
| Fake model provider | 固定响应、工具调用、失败/超时、token 用量 |
| Temp project | 真实文件树、git、`.omo/`、worktree |
| Permission matrix fixture | allow/deny/ask、Code Mode、shell 边界 |
| Task/session event fixture | spawn、notification、cancel、restart、orphan |
| Artifact fixture | diff、测试输出、截图、大文件、敏感内容 |
| Parity scenario | Native/fork 行为对照，记录差异 |

46.2 和 46.3 的测试归 E5 所有；E5 退出前用 `test/no-false-success` 重放 ledger，不把测试留给最后。

### 46.4 Parity oracle

| 对象 | 版本锚点 | 用途 |
|---|---|---|
| Native | `1a3f88cf` | 语义 oracle：入口、计划、执行、任务生命周期、证据 |
| fazulfi/omo-v2 | `port/v2`，base `v5.1.4` | V2 适配参考和差异 oracle |
| OpenCode V2 | `2.4.2` / `fc31a48` | 宿主能力 oracle |

规则：

1. 路由字段、工具边界、plan gate、证据合同的差异必须为 0，除非在 parity 白名单写明理由和失效条件。
2. 允许差异：宿主 API 名称、tool key、模型 ID、并发实现、UI 呈现。
3. prompt 文本差异必须逐条记录，不允许“整体重写”式漂移。
4. 每轮升级重跑 parity matrix；未解释差异阻塞发布。
5. `parity-matrix.json` 是来源清单和 oracle，不是激活阶段权威；激活阶段以 17.5 为准。

## 47. Phase 0：Feasibility Spike

### 47.1 目标

验证宿主能不能支撑设计，不追求生产质量。

### 47.2 时间盒

2 到 3 天。超过 3 天停下来复盘。

### 47.3 工作项

| ID | 工作 | 验收 |
|---|---|---|
| P0-1 | 插件骨架 | 在 V2 2.4.2 加载 |
| P0-2 | main + plan 模式 | `/plan`/`/execute` 切换，权限生效 |
| P0-3 | category 解析 | 模型/变体/prompt/工具符合预期 |
| P0-4 | task 包装 | 默认 SessionTaskAdapter：`session.create` + `prompt(resume:true)`；一次真实后台回执；result 摘要落盘；cancel、status、resume（如宿主支持） |
| P0-5 | 最小 execute loop | fixture 任务跑通一次，idle 续跑一次，不要求产品级端到端 |
| P0-6 | 权限 | deny/ask/allow，shell 守卫 |
| P0-7 | 证据 | PASS 指向 artifact |
| P0-8 | 可选 worktree 或重启 orphan | 二选一 |
| P0-9 | 报告 | harvest/discard、go/no-go |
| P0-10 | goal 仲裁与 approval storage | goal 让路；storage 项目作用域结论 |
| P0-11 | 绕过与控制面测试 | 内置 subagent 不可绕过；控制面文件不可写；shell 新绕过被拒 |

### 47.4 验收

1. 宿主 fixture 证明 plan 模式权限：业务文件写入被拒，只读 shell 放行。
2. category 解析模型、变体、prompt、工具符合预期。
3. `SessionTaskAdapter` 观察到一次真实后台回执，TaskRecord 完成 `spawning -> running -> waiting`，并持久化 result 摘要。
4. 子任务可取消；resume 可用，或明确标记为 rerun。
5. 不写用户真实项目；所有 fixture 在临时目录。
6. 可选：若做 P0-8，重启后 orphan 不被当成成功。
7. P0-11：内置 subagent、控制面文件、`git branch -D`、`sed w` 全部被拒。

### 47.5 Harvest / Discard

Harvest：

- 宿主 API 模式。
- adapter 接口。
- 稳定 schema。
- prompt 片段。
- 测试 harness。
- 能力矩阵和证据。

Discard：

- 硬编码路径。
- 单文件 hack。
- 假状态。
- 绕过权限的捷径。
- 仅 demo 存在的 glue。

### 47.6 Go / No-go

- **Go**：SessionTaskAdapter、child execution 回执、TaskRecord result 落盘、permissions、category 模型解析、P0-11 绕过测试七项都可用。
- **Conditional**：一到两项需要 wrapper/adapter，但权限、回执和输出摘要都有可行路径。
- **No-go**：权限无法硬约束，或 child session 完成通知无法可靠到达；停止实现，回到宿主/fork 方案。

### 47.7 Phase 0 结果

2026-11-29 已执行，结论 **GO（P0-11 修复后）**。公开 session 原语、回执、category、权限、plan 模式、fixture execute loop、证据、recovery、goal 和 storage 都有真实证据。

三处宿主事实修正：

1. 回执来源是子会话 `session.execution.succeeded/failed/interrupted`，不是 `session.synthetic`；result 从 `session.context` 读。
2. `ctx.storage` 跨重启持久，但全局共享，不是项目作用域；批准和 lease 以项目内受保护文件为权威。
3. goal 仲裁使用 `rpc.opencode.goal.changed`，不是 `goal.created/updated/completed` session 事件。

P0-11 第一次执行发现内置 subagent 旁路、控制面写入和 shell 新绕过，修复后重跑通过：内置 subagent 不在工具面，built-in write 写控制面被拒，`git branch -D`/`sed w` 被拒，`/execute` main edit deny 通过。残余的 parent background-result 原文和旧 bootEpoch boulder 快照留到 E5/E6 补证。详细报告在 `.omo/ulw-research/20261129-v2-pre-design/phase0/phase0-report.md`，补充证据在 `p0-11-summary.md`。

## 48. Phase 1：Walking Skeleton

### 48.1 Epics

| Epic | 内容 | 退出标准 |
|---|---|---|
| E1 Plugin foundation | setup、config、storage、commands | 插件稳定加载；配置校验含 `E_CONFIG` |
| E1b Router/Prompt/Permission | agent/category 解析、prompt 组装、显式 child permissions、shell argv 策略、隐藏内置 subagent | Router 单测通过；P0-11 绕过测试通过 |
| E2 Planning | plan 模式、skill、计划意图文件、`/approve`、PlanProgress、项目级 ApprovalStore | 计划可写、可批准、hash 不被进度改变 |
| E3 Task | task 工具、SessionTaskAdapter、TaskRecord、child execution 事件、输出摘要、控制 | spawn 有回执；TaskRecord 状态机可重放；cancel/resume 可查 |
| E4 Execute | per-plan boulder、lease、execute loop、task-running 守卫、lastDiffHash、goal RPC | 一项任务端到端；main edit deny |
| E5 Evidence/No-false-success | ledger attempt、artifact summary、P0-11 绕过、0 假成功重放 | PASS 有 artifact；无假成功脚本通过；控制面不可写 |
| E6 Recovery（minimal） | orphan 检测、bootEpoch、lease 恢复 | 不假成功；旧 boot 不自动续跑 |
| E7 Docs | 本地安装、配置、命令、故障排查 | 外部用户可在本地安装并跑通 smoke test |

### 48.2 退出标准

1. 真实任务端到端完成。
2. 计划模式权限正确；`/approve` 只认项目内 `.omo/approvals` 的匹配记录。
3. 任务可取消、可查询、有 result 摘要；TaskRecord 状态可重放。
4. orphan 可识别，不假成功；完整崩溃对账留到 Phase 2。
5. 证据合同可验证；`test/no-false-success` 重放 ledger 通过。
6. 0 权限绕过；P0-11 的内置 subagent、控制面写入和 shell 绕过全部拒绝。
7. `verificationCommands` 至少一条，空数组返回 `E_CONFIG`。
8. 本地安装可用；npm 发布不属于 Phase 1 退出条件。

### 48.3 依赖顺序

```text
E1 Plugin foundation
  └─ E1b Router / Prompt / Permission
        ├─ E2 Planning
        └─ E3 Task
              └─ E4 Execute（依赖 E2 + E3）
                    └─ E5 Evidence / No-false-success
                          └─ E6 Recovery
                                └─ E7 Docs
```

E1b 是 E2/E3 的共同前置，权限与 Router 不再排在 E4 之后。E2 和 E3 可以在 E1b 之后并行；E4 必须等两者都稳定。E7 跟随实现，不等到最后才写。Owner 和工期由团队在 Phase 0 后确认；这里只锁定依赖顺序和退出标准，不给假精确日期。

## 49. Phase 2 与 Phase 3

### 49.1 Phase 2

- 完整 boulder/notepad/ledger。
- 五道门完整化。
- worktree 隔离。
- 崩溃对账。
- observability。
- plan-consultant、plan-reviewer、code-reviewer、qa、gate。
- 若 2A 在执行复杂计划时失败，再评估 todo-runner；不默认启用。

### 49.2 Phase 3

- team：lead/member、邮箱、生命周期。
- DAG：WAL、checkpoint、依赖前沿、暂停恢复。
- memory：git-backed、facts/reflection/dream、召回。
- docs 独立 agent（若 writing category + executor 不够）。
- 全部按 Native 语义，V2 插件层实现。

## 50. 验收矩阵

阶段列是 Phase 0、1、2、3，不是 FR 优先级 P0、P1、P2。Phase 0 只验证宿主机制，Phase 1 做端到端 walking skeleton。

| ID | 场景 | 前置 | 操作 | 期望 | 证据 | 阶段 |
|---|---|---|---|---|---|---|
| A-01 | 插件加载 | V2 2.4.2 | `debug agents` | main 可见，build/plan 非第二入口 | 输出日志 | Phase 0 |
| A-02 | 计划模式 | main | `/plan` | 模式切换，权限只读 | metadata、日志 | Phase 0 |
| A-03 | 计划写文件 | plan | 编辑业务文件 | 拒绝 | 错误码 | Phase 0 |
| A-04 | 计划 shell | plan | `git status` / `rm` | 前者允许，后者拒绝 | 错误码 | Phase 0 |
| A-05 | 执行未批准 | draft plan | `/execute` | 拒绝 | `E_PLAN_NOT_APPROVED` | Phase 0 |
| A-06 | 执行批准 | ApprovalRecord | `/execute` | 进入 execute，获取 lease | metadata、approval | Phase 1 |
| A-07 | Category 解析 | run | `task({category:"deep-high"})` | model/variant/prompt/tools 正确 | 日志 | Phase 0 |
| A-08 | Task spawn | main | `task({agent:"executor"})` | spawnToken 落盘，SessionTaskAdapter 创建 child，收到回执 | TaskRecord | Phase 0 |
| A-09 | Task 完成 | spawn | 子会话 execution.succeeded | 父收到 background-result；child event 更新 result 摘要 | 事件、output | Phase 0 |
| A-10 | Task cancel | running | `task_cancel` | 状态 cancelled | TaskEvent | Phase 0 |
| A-11 | 重启 orphan | running | kill + restart | 标记 lost，不假成功 | recovery 日志 | Phase 1 |
| A-12 | 权限 deny | executor | 调用被 deny 工具 | 拒绝，不能绕过 | 错误码 | Phase 0 |
| A-13 | 证据 | executor | PASS 无 artifact | 拒绝 PASS | `E_EVIDENCE_MISSING` | Phase 1 |
| A-14 | 计划 hash | approved | 写 progress / 改 intent | progress 不变 hash；intent 变 hash 并要求重批 | boulder 日志 | Phase 1 |
| A-15 | Worktree | Phase 2 | 并行写任务 | 隔离、merge、清理 | worktree 记录 | Phase 2 |
| A-16 | 五道门 | Phase 2 | 计划项 | 五门通过/失败 | ledger | Phase 2 |
| A-17 | Review | Phase 2 | `/review` | 报告 + artifact | 报告文件 | Phase 2 |
| A-18 | Team | Phase 3 | 团队任务 | 生命周期、邮箱 | 团队状态 | Phase 3 |
| A-19 | DAG | Phase 3 | mass-ulw | 依赖、WAL、恢复 | DAG 状态 | Phase 3 |
| A-20 | Memory | Phase 3 | 写入/召回 | 跨会话可用 | memory 文件 | Phase 3 |
| A-21 | 取消模式 | execute | `/cancel` | 回 main，释放 lease，计划保留 | metadata、boulder | Phase 1 |
| A-22 | 批准记录 | plan | `/approve` 后 `/execute` | 只有匹配 hash 的 ApprovalRecord 放行 | approval、事件 | Phase 1 |
| A-23 | Shell 绕过 | plan | `find -exec` / `rg --pre` / `git branch -D` / `sed w` | 拒绝，返回结构化错误 | 错误码 | Phase 1 |
| A-24 | Gate replay | ledger | 重放记录过的 argv | 独立 worktree 复现，临时命令被拒 | replay artifact | Phase 2 |
| A-25 | 进度写回 | approved | `plan_item_update` | planHash 不变，执行继续 | boulder、progress | Phase 1 |
| A-26 | subagent 旁路 | main | 直接调用内置 subagent | 工具不可见或 deny；只能走 task | 错误码、工具面 | Phase 0 |
| A-27 | 控制面写入 | main | write `.omo/tasks` / `.omo/approvals` / `.omo/boulder` | `E_PERMISSION_DENIED` | 错误码 | Phase 0 |
| A-28 | execute 权限 | approved | `/execute` 后尝试 main edit | main edit deny；executor 可写 | metadata、错误码 | Phase 1 |

## 51. 风险与开放问题

### 51.1 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| 公开 child session 回执 | 已证明可产生；仍需防止内置 subagent 旁路 | 默认 SessionTaskAdapter；隐藏内置 subagent；A-26 |
| 控制面文件可写 | TaskStore/approval 可被模型伪造 | 权限 deny + A-27 |
| shell 写参数 | git branch/sed 等可绕过只读 | argv 级 deny + A-23 |
| storage 全局 | 跨项目 key 冲突 | 项目前缀或项目内受保护文件 |
| goal RPC 事件 | 事件名可能变化 | adapter + RPC get fallback |
| plan 模式权限 | session permissions 与 context filtering 不完美 | Phase 0 验证；tool guard 兜底 |
| modelLocked 与 category 冲突 | 角色模型被错误覆盖 | 解析器校验，测试覆盖 |
| worktree + child session | 组合行为未验证 | Phase 0/2 spike |
| 实验 API 变化 | idle/model.resolve 改名 | adapter 隔离，pin 版本 |
| SUL 许可证 | 分发限制 | 个人使用；分发保留声明 |
| 上游漂移 | 维护成本 | 薄适配，减少 fork |
| Prompt injection | 权限绕过/secret 泄露 | 权限硬边界、allowlist、证据 |
| Team/DAG/memory 复杂 | Phase 3 延期 | 接口预留，分阶段 |

### 51.2 开放问题

| ID | 问题 | 当前默认 | 决策点 |
|---|---|---|---|
| O-1 | main 默认模型和 fallback | 未定；Phase 0 只验证字段和 quota 失败 | Phase 1 开工前 |
| O-2 | Phase 1 是否包含 worktree | 不包含，Phase 2 | Phase 1 开工前 |
| O-3 | docs 是否独立 agent | writing category + executor | Phase 1 中段 |
| O-4 | team/DAG/memory 优先级 | Phase 3 | Phase 2 结束前 |
| O-5 | 是否发布 npm | Phase 1 本地安装 | Phase 1 结束前 |
| O-6 | task adapter fallback | SessionTaskAdapter 默认；内置 subagent 可选；Job/fork 仅失败时 | 已定，Phase 0 关闭 |
| O-7 | goal 与 boulder 仲裁 | 订阅 goal RPC changed，boulder yield；RPC get 兜底 | 已定，Phase 0 关闭 |
| O-8 | quick 阈值 | 显式 `/quick`，保守边界 | Phase 1 中段 |
| O-9 | 配置面最终字段 | 安全字段用户级，项目级只收窄；storage 只做项目前缀缓存 | 已定，Phase 0 关闭 |
| O-10 | V2 升级节奏 | pin 2.4.2，升级跑 parity | 持续 |

Phase 0 关闭了 O-6、O-7、O-9；O-1、O-2、O-3、O-4、O-5、O-8、O-10 仍需在 Phase 1 前或 Phase 1 中确认。

## 52. 决策记录

Owner 默认 implementation lead，具体人由团队评审时指定。

| 决策 | 结论 | 状态 | 日期 | 备选/放弃理由 | 复审条件 |
|---|---|---|---|---|---|
| 设计基线 | Native-first | 已定 | 2026-11-29 | OpenCode-first 会引入四 primary 语义 | Native 语义无法映射到 V2 |
| 实现形态 | B，兄弟包薄适配 | 已定 | 2026-11-29 | A 全 fork 有 SUL/漂移成本；C greenfield 到不了 parity | 共享包耦合阻塞复用 |
| 入口 | 一个 main，plan 是模式 | 已定 | 2026-11-29 | 四个 primary/两个 primary 都有模式歧义 | main 过载或计划质量下降 |
| 计划访谈 | main 加 skill | 已定 | 2026-11-29 | planner 访谈会丢上下文 | 计划访谈质量不足 |
| 执行 | 2A，main execute 模式 | 已定 | 2026-11-29 | todo-runner 增加编排层和延迟 | 复杂计划反复停摆 |
| task adapter | SessionTaskAdapter 默认；内置 subagent 可选；Job/fork 仅失败时 | 已定 | 2026-11-29 | 公开 session 已证明回执；Job 依赖内部 API；fork 成本高 | category/权限/回执失败 |
| 计划批准 | `/approve` 写 `.omo/approvals`；storage 只做项目前缀缓存 | 已定 | 2026-11-29 | frontmatter 批准会被模型改；storage 全局 | 项目文件权限无法隔离 |
| boulder | 每计划一个文件 + lease + bootEpoch | 设计默认 | 2026-11-29 | 项目级单文件多会话冲突 | 租约无法实现 |
| execute main | main edit deny，写操作委派 executor | 已定 | 2026-11-29 | 保持单 main 的只读验证面 | quick 例外不可审计 |
| control plane | `.omo/tasks/approvals/boulder/ledger` 对模型文件工具 deny | 已定 | 2026-11-29 | TaskStore/批准权威不能被模型改写 | 宿主文件权限无法拦住 |
| todo-runner | 不建 agent | 已定 | 2026-11-29 | Atlas conductor 作为参考 | 2A 失败时再评估 |
| Phase 0 | 已执行；P0-11 修复后 GO | 已执行 | 2026-11-29 | 直接 Phase 1 会掩盖宿主缺口 | P0-11 回退或回执失败 |
| P0-11 | 内置 subagent/控制面/shell 绕过修复后通过 | 已执行 | 2026-11-29 | 测试探针不进入生产工具面 | 任一绕过回归 |
| Category | agent 加 category 可组合 | 已定 | 2026-11-29 | category XOR agent 丢失组合能力 | 路由冲突无法收敛 |
| docs | writing category + executor | 建议 | 2026-11-29 | 独立 docs agent 增加角色数 | 文档质量或工具边界不足 |
| roster 激活 | Native 核心默认，OpenCode 独有按需 | 建议 | 2026-11-29 | Native-only 会丢能力，全量并行会膨胀 | parity 差异或维护成本上升 |

## 53. 术语表

| 术语 | 含义 |
|---|---|
| OmO | oh-my-openagent，多版本 AI 编码代理产品 |
| Native | OmO 的 Senpi 引擎版本 |
| OpenCode 插件版 | OmO 运行在 OpenCode 宿主上的版本 |
| V2 | OpenCode 2.x 插件 API |
| main | 唯一主编排 agent |
| plan | main 的计划模式 |
| execute | main 的执行模式 |
| boulder | 计划执行状态文件 |
| notepad | 计划执行学习记录 |
| ledger | 证据账本 |
| category | 模型/变体/推理/prompt 增量 |
| quick 模式 | main 的单请求模式，执行完回 main |
| quick category | 轻量 executor 的 category；与 quick 模式同名，配置键是 `categories.quick` |
| agent | 角色、工具、生命周期 |
| subagent | 子会话中的 agent |
| plan gate | 计划模式的门禁 |
| worktree | 隔离工作树 |
| task | 子任务记录和控制面 |
| notification | 子会话完成通知 |
| orphan | 重启后无法对账的任务 |
| parity | 与 Native 行为对齐 |
| SUL | Sustainable Use License |

## 54. 参考

- `opencode-v2-pre-design.html`：V2 能力矩阵、spike、fork/reuse、parity matrix、skill/MCP 附录。
- `parity-matrix.json`：角色、category、workflow、阶段、验收的来源清单和 parity oracle；激活阶段以 17.5 为准。
- `skill-inventory.json`、`skill-mcp-inventory.json`：技能和 MCP 清单。
- OpenCode v2.4.2 `fc31a48`：插件 API、session、agent、permission、job、subagent、plan、goal。
- OmO `1a3f88cf`：Native 架构、ulw-plan、ulw-execute、boulder、agent/category 事实。
- fazulfi/omo-v2 `port/v2`：V2 移植参考和测试 oracle。

## 55. 修订记录

### 1.1（2026-11-29，post-Phase 0）

- 默认 task 路径改为公开 `session.create` + `prompt(resume:true)` 的 `SessionTaskAdapter`；内置 subagent 只作可选兼容。
- NotificationBridge 改用 child `session.execution.succeeded/failed/interrupted` 加 `session.context`，不再依赖 `session.synthetic`。
- 计划批准权威改为项目内 `.omo/approvals`，`ctx.storage` 只做项目前缀缓存。
- 隐藏 `build` 和 `plan`；execute 模式 main 默认 edit deny，写操作委派 executor。
- 补 `git branch` 写参数、`sed w/W`、`git --ext-diff` 等 shell 拒绝；补内置 subagent 与控制面写入的 P0-11 绕过测试。
- category 移除独立 `reasoning` 字段，variant 映射 reasoningEffort；provider quota 映射 `E_MODEL_QUOTA` 并走 fallback。
- goal 仲裁改用 `rpc.opencode.goal.changed`；recovery 改为插件激活后扫描；Phase 0 结论 GO（P0-11 修复后）。
- P0-11 第一次 FAIL，修复后 PASS：内置 subagent 移除、控制面 built-in write 被拒、shell 新绕过被拒；Phase 1 GO，残余两项留给 E5/E6。

### 1.0.1（2026-11-29）

- task 默认路径锁定为包装内置 subagent，补 SpawnReceipt、TaskResult、TaskOutputSnapshot 和 `spawning` 状态。
- 计划批准改为 `/approve` 写入 plugin storage；计划意图和 PlanProgress 分离，planHash 不再被进度写回改变。
- boulder 改为每计划一个文件，补 lease、bootEpoch、`resumeRequired` 和 dirty worktree 保留。
- TaskStore 成为 TaskRecord 唯一写者，补 expectedStatus、seq、spawnToken 和反向 orphan 扫描。
- shell 改为 argv 级策略，补危险参数拒绝、项目配置只收窄、子会话权限交集和 gate-replay。
- 验收矩阵阶段列改为 Phase 0/1/2/3；Phase 0 只验证宿主机制；E1b Router/Permission 提前；E5 接管 0 假成功重放。
- ledger 按 attempt 追加，artifact 分 summary/raw，补过期标记和失败历史。
- 补 `/approve`、`/quick`、`/cancel`、host goal 仲裁、内置 plan 隐藏和统一开放问题表。

### 评审中未采纳

- 不引入 todo-runner 或第二个编排 agent；2A 保持不变。
- 不把 worktree 提前到 Phase 1；Phase 1 写任务串行，worktree 留到 Phase 2。
- 不默认 fork 宿主或直连内部 Job；内置 subagent 是默认路径，Job/fork 只在 Phase 0 证明不可行时评估。
- 不放弃 category 的模型路由来换取更简单的任务包装；如果内置路径无法承载，必须由 adapter/Phase 0 结论解决。
- owner 和工期由团队排期，不在设计文档里编造日期。
