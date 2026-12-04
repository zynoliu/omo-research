# omo-research

基于 **OpenCode v2.4.2** 公开插件 API 实现的 **OmO V2** 插件及其架构调研归档仓库（不 fork 宿主）。

## 仓库结构

```text
.
├── README.md                   # 仓库总览（本文件）
├── packages/
│   └── omo-v2/                 # OmO V2 插件核心包（源码、单元测试、文档、调试脚本）
│       ├── README.md           # omo-v2 插件详细说明与配置指南
│       ├── src/                # 插件实现（modes, plan, execute, gates, task, team, tui 等）
│       ├── test/               # 单元测试与无虚假成功审计测试
│       ├── docs/               # 命令、配置、排障、阶段文档
│       └── script/             # 本地联调与测试脚本
└── docs/
    └── research/               # 架构调研与演进历史归档
        ├── design/             # OmO 架构分析与 OpenCode V2 设计稿（MD / HTML）
        ├── phases/             # Phase 0–3 交接、评审与阶段报告
        └── inventory/          # 能力对齐矩阵与技能/MCP 清单
```

## 快速开始

1. 确认宿主版本为 `opencode v2.4.2`：

```bash
opencode --version
```

2. 在 `opencode.jsonc` 中引入本地插件包（如需 UI 任务列表同步，建议同时开启 `experimental.todo`）：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["/absolute/path/to/omo-research/packages/omo-v2/src/index.ts"],
  "experimental": {
    "todo": true
  }
}
```

3. （可选）配置 `~/.omo/omo-v2.jsonc` 或项目内 `.omo/omo-v2.jsonc` 指定模型（支持仅配置 `agents.main.model` 的单模型模式，不再强制配置 `verificationCommands`）：

```jsonc
{
  "schemaVersion": 1,
  "agents": {
    "main": {
      "model": { "providerID": "opencode-go", "id": "iceman-contributor-free" }
    }
  }
}
```

4. 在项目中运行 `/plan <需求>` 开始规划：
   - 需求欠指定时会先用中文/用户语言进行探索与澄清访谈；
   - 规划完成后在 `.omo/plans/<slug>.md` 落盘，并提供 **A（`/execute` 直接执行）**、**B（轻量正交评审）**、**C（多轮对抗 `hyperplan` 评审，上限 5 轮）** 三条路径；
   - 输入 `/execute` 自动批准当前计划并委派执行、记录命令/门禁证据、推进 boulder 直至完成。

更多细节与安全/门禁设计请参阅 [packages/omo-v2/README.md](packages/omo-v2/README.md)。

## 插件 Skill 与斜杠命令速查

> **关于 Skill**：`omo-v2` 本身**不注册也不内置任何 `SKILL.md` / 插件 Skill**（规划、执行与评审协议已内嵌于插件模式提示词中）。在 OpenCode 中看到的其他 Skill 均来自用户或项目自身配置，并非 `omo-v2` 注入。

### 第三方 Skill 搭配建议

- **推荐搭配（垂直/代码规范类，不抢流程控制权）**：例如极简反过度设计（如 `ponytail`）、前端审美/去 AI 味（如 `design-taste-frontend`、`unslop`）或特定语言/框架规范类 Skill。建议以**纯 `SKILL.md` / 规则**形式按需加载，**避免再以第二个 OpenCode 插件的形式叠加**，以免与 `omo-v2` 的命令和上下文冲突。
- **不建议叠加（通用工作流/多代理编排类）**：避免同时启用同样接管 plan/execute/todo/subagent 循环的框架型 Skill，防止与 `omo-v2` 内置状态机和门禁规则互相覆盖。

| 分类 | 命令 | 说明 |
| --- | --- | --- |
| **核心工作流** | `/plan [需求]` | 进入只读规划模式：探索 -> 按需访谈 -> `.omo/drafts/` 草稿确认 -> 落盘 `.omo/plans/`（含 `Wave` + `F1–F4`） |
| | `/execute [slug\|id\|path] [--worktree]` | 自动批准并执行计划（多未完成计划时防误触，并发修改主工作区时可加 `--worktree` 隔离） |
| | `/cancel` | 退出当前模式、暂停 boulder 并释放租约 |
| | `/stop-continuation` | 暂停 boulder 自动续跑（仍留在 `execute` 模式） |
| | `/review [目标]` | 进入只读 `review` 模式并派发 `code-reviewer` 检查 |
| | `/quick --files <路径> <需求>` | 声明限定文件范围的轻量快速修改 |
| | `/approve` | 可选的手动预批准命令（`/execute` 会自动批准） |
| | `/status` / `/tasks` / `/task <id>` | 查看模式、计划/boulder 状态及子任务记录 |
| **TUI 视图** | `/omo`、`/omo-plan`、`/omo-ledger`、`/omo-artifacts`、`/omo-team` | 打开只读四标签状态弹窗（`1-4`/`Tab` 切换，`r` 刷新，`esc` 关闭） |
| | `/plan-form` | 打开七问交互式规划表单弹窗 |
| **可选扩展** | `/memory-*`、`/reflect`、`/dream` | 记忆模块命令（`memory.enabled: false` 默认关闭） |
| | `/dag-*` | DAG 调度命令（`dag.enabled: false` 默认关闭） |
| | `/team`、`/team-*` | 团队协同命令（仅 `team.enabled: true` 时注册） |

## 推荐接入的 MCP

`omo-v2` 遵循 OpenCode v2 插件规范，不直接注入外部 MCP Server；建议在 `opencode.jsonc` 按需接入以下与插件能力互补（不重复）的 MCP：

```jsonc
{
  "mcp": {
    "context7": { "type": "remote", "url": "https://mcp.context7.com/mcp" },
    "grep_app": { "type": "remote", "url": "https://mcp.grep.app" }
  }
}
```

- **强推必装**：`context7`（最新三方库官方 API 文档）、`grep_app`（GitHub 开源仓库检索）。
- **中大型仓库推荐**：对应语言的 **LSP MCP**（精准定义/引用/类型诊断）、**`ast-grep` MCP**（语法树结构搜索与重构）、**CodeGraph MCP**（跨模块调用链与影响面分析）。
- **无需重复装**：基础文件/Git/终端类 MCP（OpenCode 原生工具已覆盖）及额外浏览器 MCP（直接用 OpenCode 宿主自带能力 + `qa_browser`）。

## 运行测试

```bash
bun test packages/omo-v2/test
```
