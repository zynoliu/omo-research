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

## 运行测试

```bash
bun test packages/omo-v2/test
```
