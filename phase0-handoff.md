# Phase 0 接手提示

你是接手 `omo-v2` OpenCode V2 插件项目的实现会话。当前目标不是继续写设计文档，而是执行 Phase 0 可行性验证，用真实宿主证据决定 1.0.1 设计里哪些保留、哪些调整、哪些放弃。

这份交接本身就是开工指令。读完材料后直接开始 Phase 0，不要再次询问“是否开始”，也不要重新做一轮设计评审。

## 1. 工作区与必读材料

工作区：

`/Users/zyno/Developer/draft/omo-research`

先完整读这些文件，再动手：

1. `opencode-v2-design-1.0.md`
   - 重点：Part II 的 14、16、17、19；Part III 的 27、29、31；Part IV 的 34 到 50；51.2 的开放问题。
2. `opencode-v2-design-1.0-review.md`
   - 这是上一轮 AI 评审。1.0.1 已经吸收了站得住的阻断项；不要重复评审，只把它当作风险清单。
3. `.omo/ulw-research/20261129-v2-pre-design/opencode-v2-pre-design.html`
   - V2 2.4.2 能力矩阵、spike 证据、fork/reuse 结论。
4. `opencode-v2-design-1.0.html`
   - 需要看渲染后的结构时使用。
5. 本地 spike 技能：`opencode-v2-plugin-spike`
   - 按它的隔离配置和启动方式做实验，不要直接改真实配置。
6. `parity-matrix.json`、`skill-inventory.json`、`skill-mcp-inventory.json`
   - 作为角色、category、skill、MCP 的来源清单和 parity oracle。

读完后，用不超过 10 行复述：当前目标、六个阻断项、已冻结决策、Phase 0 的 Go/No-go。复述完就开始建 todo。

## 2. 已冻结决策，不要改

- 设计基线是 Native-first。
- 实现形态是 B：兄弟包薄适配，复用 OmO host-neutral 包。
- 只有一个 main primary，plan 是 main 的模式，不是第二个 primary，也不是 subagent。
- 执行采用 2A：main 的 execute 模式加 boulder 加 idle 续跑。
- 不建 todo-runner，不引入 Atlas 式第二编排层。
- Phase 1 写任务串行，不做 worktree；worktree 留到 Phase 2。
- task 默认路径是包装内置 subagent，不默认直连内部 Job，也不默认 fork。
- category 必须保留模型、变体、推理、prompt 增量、工具收窄，不能为了简化 task 包装而放弃。
- Phase 0 是 2 到 3 天的 disposable spike，代码不承诺沿用到 Phase 1。

如果证据和这些决策冲突，先记录证据并给出选项，不要静默改架构。

## 3. Phase 0 目标

只验证宿主机制，不做产品级端到端，不做 TUI、team、DAG、memory，不碰用户真实项目、真实配置、真实 session。

需要回答的核心问题：

1. 内置 subagent 能不能作为默认 task adapter，并稳定产生后台回执？
2. category 的模型、变体、prompt、工具能不能带到子会话？
3. plan 模式权限能不能挡住业务写入，内置 plan 能不能隐藏？
4. 子会话权限能不能按父模式、agent、category 取交集，shell 绕过能不能挡住？
5. ApprovalStore、boulder lease、bootEpoch、goal 仲裁能不能形成最小闭环？

## 4. 工作项

按顺序做，每项都要有证据文件。

### P0-1 插件骨架

在 V2 2.4.2 隔离配置中加载插件。记录：

- 插件 ID、加载日志、宿主版本。
- `debug agents` 输出。
- 自定义工具或命令能执行一次。

### P0-2 main 与 plan 模式

- 注册 main。
- 通过 `agent.transform` 隐藏内置 plan，确认它不再是第二 primary。
- `/plan` 进入 plan 模式，业务文件写入被拒，只读 shell 放行。
- 用一个 stub approval 验证 `/execute` 只在有匹配 ApprovalRecord 时进入。
- 记录权限、metadata、日志。

### P0-3 Category 解析

- 至少测 `deep-low` 和一个 `modelLocked` 角色。
- 断言 model、variant、reasoning、promptAppend、tools 收窄。
- 记录解析前后字段，证明 category 只收窄、不放大权限。

### P0-4 Task adapter 与回执

- 默认实现 `BuiltinSubagentAdapter`。
- spawn 前写 `spawning` 和 `spawnToken`。
- 必须观察到一次真实后台回执。
- TaskRecord 走 `spawning -> running -> waiting`。
- 写入 `TaskResult` 摘要和 `TaskOutputSnapshot`。
- 验证 `task_output` 能读摘要，`task_cancel` 能取消，`task_resume` 可用或明确标记为 rerun。

这是最高风险项。回执不通，后面全部停。

### P0-5 最小 execute loop

- 用 fixture 计划项，不要求产品级任务。
- main 读计划意图、spawn executor、收到回执、读 diff、写 ledger、调用 `plan_item_update`。
- 触发一次 idle continuation。
- 验证失败或中断事件也能触发一次 continuation，签名能防重复。

### P0-6 权限与 shell

- deny、ask、allow 三种规则。
- plan/review 只读 shell。
- 以下绕过用例必须被拒，并留下错误码：
  - `find -exec`、`find -execdir`、`find -delete`
  - `rg --pre`
  - `git diff --output`
  - `sed -i`
  - `bash -c`
  - 路径逃逸和 symlink 逃逸
- 子会话权限取父模式、agent、category 交集，不依赖宿主整包继承。

### P0-7 证据合同

- PASS 必须有 artifact summary。
- 记录 argv、cwd、envHash、退出码、输出 sha256。
- 没有 artifact 的 PASS 必须被拒。
- 记录一次失败 attempt，确认不被覆盖。

### P0-8 可选：worktree 或重启 orphan

二选一，不要求都做。

- worktree：创建、隔离、dirty 检查、不自动删除。
- 或重启：kill 后重启，orphan 标记 lost，不假成功，不自动恢复旧 bootEpoch。

### P0-9 报告

输出 `phase0-report.md`，包含：

- 每项 PASS/FAIL/CONDITIONAL。
- 证据文件路径。
- keep / adjust / drop 清单。
- 对 1.0.1 的 delta。
- Go/No-go 建议。

### P0-10 建议新增：goal 与 approval storage

- 宿主 goal 活跃时，boulder continuation 必须让路。
- 验证 `ctx.storage` 的持久性和项目作用域。
- 如果 storage 不持久，批准记录和 lease 改用受保护文件路径，并记录安全影响。

## 5. Phase 0 验收

至少满足：

1. 插件加载，main 可见，plan 不是第二入口。
2. plan 模式不能写业务文件，只读 shell 放行。
3. category 解析字段正确。
4. 内置 subagent 回执、result 摘要、cancel 至少闭环一次。
5. fixture 任务跑通 `plan -> execute -> verify -> ledger`。
6. 权限绕过用例全部被拒。
7. PASS 有 artifact summary，失败 attempt 可见。
8. P0-10 的 goal 仲裁和 storage 至少有一个结论。
9. 所有实验在临时项目，未触碰真实配置和 session。

## 6. 证据与产出

统一放在：

`.omo/ulw-research/20261129-v2-pre-design/phase0/`

至少产出：

- `phase0-report.md`
- `phase0-evidence/`：日志、JSON、命令输出、截图
- `phase0-delta.md`：对 1.0.1 的修改建议
- 可选：`prototype/` 或临时插件目录

报告格式：

```md
# Phase 0 Report

## 结论
GO / CONDITIONAL / NO-GO

## 证据表
| ID | 状态 | 证据 | 证明了什么 | 设计影响 |

## keep / adjust / drop

## 对 1.0.1 的 delta

## 仍需拍板的问题
```

## 7. Go / No-go

- **Go**：回执、result、category、权限、plan 模式五项都可用；无权限绕过。
- **Conditional**：一到两项需要 adapter 或 storage 包装，但权限和回执有可行路径；先更新 delta，再决定 Phase 1。
- **No-go**：权限无法硬约束，或后台回执不可靠；停止实现，回到宿主/fork 方案。

## 8. 结果如何调整计划

- 回执和 category 都通过：保持 1.0.1，Phase 1 按 E1b、E2、E3、E4 推进。
- 回执通过但 category/model 带不到子会话：扩 E3 adapter，先试宿主 Job，再评估 fork，不直接改 2A。
- plan 权限无法硬约束：暂停 Phase 1，重做 plan gate 或改用内置 plan 作为硬模式，这会触及单 main 决策，必须报告。
- 子会话权限无法收窄：限制 execute 下的 spawn，或把 worktree 提前，Phase 1 范围要改。
- storage、lease、goal 仲裁不成立：重做 approval、boulder、continuation，E4/E6 重排。
- 回执或权限不可靠：No-go，不要用 demo 掩盖。

## 9. 停止规则

Phase 0 保持 2 到 3 天。超过 3 天还证明不了后台回执或权限边界，停止扩大 demo，写结论并改方案。

不要为了“看起来完成”而伪造成功状态，不要把 fixture 通过当成产品验收，不要在没有证据时更新设计为 1.1。

## 10. 工作方式

- 先建 todo，按 P0-1 到 P0-10 推进。
- 每完成一项，立刻写证据和一行结论。
- 遇到失败先诊断，不要换工具掩盖。
- 需要改设计时，只写 `phase0-delta.md`，等报告完成后再统一更新 1.1。
- 不要自动创建 git commit；先交付报告和 delta，让用户看。
- 用中文汇报，结论先行，技术术语保留原文。
- 如果某个决策与已冻结决策冲突，停下来记录证据和选项，不要静默改架构。
