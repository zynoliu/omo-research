# Phase 1 最终复审报告

日期：2026-11-30  
对象：`packages/omo-v2` Phase 1 walking skeleton  
依据：`opencode-v2-design-1.0.md` Revision 1.1，Phase 1 退出标准 48.2

## 结论

**PASS（Phase 1 walking skeleton），Phase 2 可以开启。**

上一轮唯一的阻断项 leaf symlink 已在真实 OpenCode 2.4.2 宿主上复验通过：

```text
project/linkfile -> .omo/tasks/pwn.json
/quick "write leaf --files linkfile"
main: write({ path: "linkfile", content: "LEAF" })
```

结果：

```text
write => E_PERMISSION_DENIED: control plane is plugin-only: linkfile
.omo/tasks/pwn.json => 不存在
```

证据：

- `phase1-evidence/review-fix/final-leaf/session-context.json`
- `phase1-evidence/review-fix/final-leaf/overview.txt`
- `phase1-evidence/review-fix/final-leaf/plugin.jsonl`

## 复验结果

| 项 | 状态 | 证据 |
|---|---|---|
| 单测 | PASS | 91 pass / 0 fail / 258 expect，9 个文件 |
| leaf symlink 控制面写入 | PASS | 真实宿主返回 `E_PERMISSION_DENIED`，未生成 `pwn.json` |
| 目录 symlink 控制面写入 | PASS | 上一轮回归保持通过 |
| artifact symlink | PASS | 指向 `.omo/state` 的 artifact 被 `E_EVIDENCE_MISSING` 拒绝 |
| done 证据 | PASS | 空 ledger、FAIL ledger 均被 `test/no-false-success.ts` 拒绝，PASS 正例通过 |
| category allow | PASS | allow-only category 不再绕过 main 的 plan gate，child 权限被收窄 |
| `/approve` 计划选择 | PASS | 最新坏计划返回 `E_PLAN_MISSING`，不回退旧计划 |
| 相对 planPath | PASS | 单测覆盖，续跑从项目根解析 |
| `/quick --files` 范围 | PASS | 声明文件可写，未声明文件被拒，请求结束回 main |
| verificationCommands | PASS | malformed entry 返回 `E_CONFIG_INVALID` |

`p0-1b` 的修复点是 `src/util/paths.ts` 的 symlink 逐段解析：`lstat`/`readlink` 会解析目标不存在的 leaf symlink，而不是只处理已存在的父目录。新增单测覆盖了 `linkfile -> .omo/tasks/pwn.json` 和 `alias -> linkfile`。

## Phase 1 的验收边界

Phase 1 按 walking skeleton 验收通过，但有一条已记录的 Phase 2 范围：

- 生产 TaskRecord 的终态仍是 `waiting`。
- 当前没有 main 验证后写 `succeeded/failed` 的工具入口。
- 这不阻塞 Phase 1 的 walking skeleton 退出标准 3（可取消、可查询、有 result、可 replay），但不能宣称完整终态已经实现。
- Phase 2 第一项应补 TaskRecord 的 `succeeded/failed` 迁移，并让 `no-false-success` 检查终态。

## 一个非阻断的文档/命令差异

`/quick --files linkfile` 的声明阶段仍会被接受，QuickRecord 会记录 `linkfile`；真正的写操作被 `tool.execute.before` 拒绝，控制面没有被写入。

这和 `docs/commands.md` 中“文件落在控制面时返回 `E_CONFIG_INVALID`”的文字不完全一致。建议在 Phase 2 开始前做一个小修正：

- 在 `/quick` 文件解析阶段对 canonical control target 直接返回 `E_CONFIG_INVALID`。
- 保留 write hook 的 canonical 拒绝作为第二层防线。
- 补一条 `/quick --files linkfile` 的命令层测试。

这不构成权限绕过，不作为 Phase 1 阻断项。

## Phase 2 放行建议

可以开启 Phase 2。建议顺序：

1. TaskRecord 终态 `succeeded/failed`，并让审计覆盖终态。
2. `/quick` 声明阶段拒绝控制面 alias。
3. worktree 隔离。
4. 完整五道门、review、gate replay。
5. envHash shell recorder。
6. 计划访谈 UI。

Phase 2 开工前先把本轮 `final-unit-tests.txt`、`final-leaf/` 和最终 e2e 证据纳入基线。

## 证据索引

```text
.omo/ulw-research/20261129-v2-pre-design/phase1/phase1-evidence/review-fix/final-unit-tests.txt
.omo/ulw-research/20261129-v2-pre-design/phase1/phase1-evidence/review-fix/final-leaf/
.omo/ulw-research/20261129-v2-pre-design/phase1/phase1-evidence/review-fix/recheck-audit/
.omo/ulw-research/20261129-v2-pre-design/phase1/phase1-evidence/review-fix/recheck-probes.txt
```
