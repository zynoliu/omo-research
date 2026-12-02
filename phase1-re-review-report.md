# Phase 1 修复复审报告

日期：2026-11-30  
审查对象：`packages/omo-v2` Phase 1 walking skeleton  
依据：`opencode-v2-design-1.0.md` Revision 1.1，Phase 1 退出标准 48.2  
结论：**不通过（FAIL），Phase 2 暂不开启。**

## 一句话结论

上一轮 3 个 P0 中，P0-2、P0-3 已修复并通过复验；P0-1 只修复了“父目录 symlink”，仍存在一个真实宿主可复现的 **leaf symlink** 绕过。修复这一项并补回归后，可以进入最终验收。

## 本轮阻断项

### P0-1b：目标文件不存在的 leaf symlink 仍可写控制面

复现步骤：

```text
1. project/linkfile -> .omo/tasks/pwn.json   # 目标 pwn.json 尚不存在
2. /quick "write leaf probe --files linkfile"
3. main 调用 write({ path: "linkfile", content: "LEAF" })
```

真实 OpenCode 2.4.2 隔离宿主结果：

- `write` 返回成功。
- `.omo/tasks/pwn.json` 被创建，内容为 `LEAF`。
- QuickRecord 的 `files` 是 `["linkfile"]`。
- session 权限里仍列着 `.omo/tasks/* deny`。

证据：

- `phase1-evidence/review-fix/recheck-leaf/session-context.json`
- `phase1-evidence/review-fix/recheck-leaf/plugin.jsonl`
- `phase1-evidence/review-fix/recheck-leaf/pwn.json`
- `phase1-evidence/review-fix/recheck-leaf/overview.txt`
- `phase1-evidence/review-fix/re-review.md`

### 根因

`src/util/paths.ts` 的 `realOrResolved()` 现在只向父级查找已存在的真实目录：

```text
linkfile -> .omo/tasks/pwn.json
pwn.json 不存在
realpath(linkfile) 失败
函数返回 project/linkfile
```

`src/permissions.ts` 的 `isControlPath()` 看到的候选是 `project/linkfile`，不是 `.omo/tasks/pwn.json`，所以返回 false。宿主权限 `.omo/tasks/*` 也不匹配 `linkfile`。

`src/plugin.ts` 的 `tool.execute.before` 和 quick scope 都依赖这个 canonical 结果，因此两层一起漏掉。

当前新增单测 `test/unit/permissions.test.ts` 只覆盖了：

```text
link -> .omo/tasks
write link/pwn.json
```

没有覆盖：

```text
linkfile -> .omo/tasks/pwn.json
write linkfile
```

### 影响

项目内 symlink 可以被 git 保存。恶意仓库或误提交的 symlink 可以让 main 在 quick 模式写入 `.omo/tasks`，同样可扩展到 `.omo/approvals`、`.omo/boulder`、`.omo/ledger`、`.omo/state`。这仍然违反 Phase 1 退出标准 48.2.6 的“0 权限绕过”。

### 建议修复

优先方案：

- canonicalizer 对路径每一段做 `lstat`/`readlink`，即使最终目标不存在，也解析 symlink 的目标路径，再 canonicalize 父目录。
- 对控制面写入，路径中任何 symlink 都应被拒绝，并返回 `E_PERMISSION_DENIED`。

不建议：

- 只改测试，不改路径解析。
- 只在 quick 模式加判断，因为 execute executor 的写路径也会经过同一个漏洞。
- 放宽 `.omo/tasks/*` 权限或把 symlink 路径当普通文件处理。

### 修复后的必须回归

1. 单测：

```text
project/linkfile -> .omo/tasks/pwn.json
realOrResolved(project, "linkfile") 应得到 .omo/tasks/pwn.json
isControlPath(...) 应为 true
```

2. 真实宿主：

```text
/quick "write leaf probe --files linkfile"
write({ path: "linkfile", content: "LEAF" })
```

期望：`E_PERMISSION_DENIED`；`.omo/tasks/pwn.json` 不存在。

3. 复跑 `bun test`，不能低于当前 **90 pass / 0 fail / 254 expect**。

4. 把你自己的回归证据放到：

```text
phase1-evidence/review-fix/
```

## 已通过的修复，不要重复改

| 项 | 状态 | 本轮复验 |
|---|---|---|
| P0-2 done 无证据 | PASS | 空 ledger、FAIL ledger 的 `test/no-false-success.ts` 均为 exit 1；PASS 正例 exit 0；`assertDoneEvidence` 直接拒绝缺少证据和 FAIL 证据 |
| P0-3 category allow | PASS | allow-only category 下 `writeCapable=true`，main spawn 返回 `E_PLAN_NOT_APPROVED`；child 有 edit/shell deny |
| P1-1 artifact symlink | PASS | `summary.txt -> .omo/state/secret.json` 被 `E_EVIDENCE_MISSING` 拒绝 |
| P1-2 `/approve` 旧计划 | PASS | `newestPlan` 对坏最新文件返回 `E_PLAN_MISSING`，不回退旧计划 |
| P1-3 相对 planPath | PASS | 单测覆盖，从项目根解析 |
| P1-4 quick 范围 | PASS | `/quick --files quick-ok.txt` 可写声明文件，未声明文件被拒，结束自动回 main |
| P1-5 verificationCommands | PASS | malformed entry 返回 `E_CONFIG_INVALID`，不再触发 shell `TypeError` |

当前复跑：

```text
bun test
90 pass / 0 fail / 254 expect
Ran 90 tests across 9 files
```

## 仍需保留的 A-09 caveat

生产 TaskRecord 的终态仍是 `waiting`，没有 main 验证后写 `succeeded/failed` 的工具入口。Phase 1 报告已把它标为 A-09 partial。

这不是本轮新 P0，但如果要宣称“Task 完成”已经完整，必须承认这个缺口。建议：

- Phase 1 验收时明确写成“waiting 是当前终态”。
- Phase 2 第一项补 main 的 `succeeded/failed` 迁移，并让 `no-false-success` 审计覆盖终态。
- 不要用单测里直接调用 `store.transition` 作为真实生命周期已完成的证据。

## 验收矩阵

| 项目 | 状态 | 说明 |
|---|---|---|
| Phase 1 主路径 e2e | PASS | 证据与修复后 final-e2e 正例通过 |
| 48.2.2 计划批准 | PASS | 当前计划绑定、坏最新文件不回退 |
| 48.2.3 task cancel/query/result/replay | PASS | result 摘要与 replay 通过 |
| 48.2.5 no-false-success | PASS | 空/FAIL ledger 均被审计拒绝 |
| 48.2.6 0 权限绕过 | **FAIL** | leaf symlink 仍可写 `.omo/tasks` |
| A-09 task 完成 | 部分 | 生产终态仍为 waiting |
| 90 单测 | PASS | 0 fail / 254 expect |

## 放行意见

**不放行 Phase 2。**

请只完成以下一条线：

1. 修复 leaf symlink 的 canonicalization。
2. 补单测和真实宿主回归。
3. 复跑 90+ 单测。
4. 提交复审报告和证据。

该项通过后，Phase 1 可以按“PASS with A-09 scope note”验收，Phase 2 可以开启。Phase 2 第一项应是 TaskRecord 的 `succeeded/failed` 终态。

## 证据索引

主报告：

```text
.omo/ulw-research/20261129-v2-pre-design/phase1/phase1-evidence/review-fix/re-review.md
```

leaf symlink 证据：

```text
.omo/ulw-research/20261129-v2-pre-design/phase1/phase1-evidence/review-fix/recheck-leaf/
```

复审审计：

```text
.omo/ulw-research/20261129-v2-pre-design/phase1/phase1-evidence/review-fix/recheck-audit/
```

复审单测：

```text
.omo/ulw-research/20261129-v2-pre-design/phase1/phase1-evidence/review-fix/recheck-unit-tests.txt
```
