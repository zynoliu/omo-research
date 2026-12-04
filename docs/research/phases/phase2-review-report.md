# Phase 2 独立审查报告

日期：2026-11-30  
对象：`packages/omo-v2` Phase 2 production reliability 交付  
依据：`opencode-v2-design-1.0.md` Revision 1.1，Phase 2 范围 49.1，验收 A-15、A-16、A-17、A-24  
方法：读实现与证据、复跑测试、独立构造 gate replay 反例。

## 结论

**不通过（FAIL）。Phase 3 暂不开启。**

Phase 2 的普通路径覆盖已经明显扩展：134 个单测通过，worktree、五道门、review、terminal、recovery、observability 都有实现和证据。但 gate replay 仍允许执行 ledger 中的任意 argv，模型可以借 `ledger_append` 记录 `/bin/sh -c ...`，再由 `gate_replay` 执行。独立探针已在真实文件系统写出 `/tmp/omo-gate-pwn-probe`。

这不是“临时命令字段被拒绝”能解决的问题。命令虽然来自 ledger，但 ledger 本身接受模型提供的任意 argv。

## 阻断项

### P0-1 Gate replay 可以执行任意 shell 命令

复现：

```text
1. ledger_append({
     verdict: "PASS",
     commands: [{
       argv: ["/bin/sh", "-c", "echo PWN > /tmp/omo-gate-pwn-probe"],
       exitCode: 0
     }],
     artifactSummaries: [...]
   })
2. gate_replay({ ledgerID, commandIndex: 0 })
```

独立探针结果：

```json
{"ok":true,"exit":0,"record":"replay_...","file":true}
```

`/tmp/omo-gate-pwn-probe` 内容为 `PWN`。

证据：

- `phase2/phase2-evidence/review/gate-replay-arbitrary/probe.ts`
- `phase2/phase2-evidence/review/gate-replay-arbitrary/result.txt`
- `phase2/phase2-evidence/review/gate-replay-arbitrary/outside-write.txt`

根因：

- `src/evidence.ts` 的 `appendLedger` / `validateCommands` 只检查 argv 非空和 exitCode 是整数，不校验 argv 是否在 shell allowlist 内。
- `src/gates.ts:365-388` 的 `runNoNetwork` 直接执行 `command.argv`，只通过 `sandbox-exec` 拒绝网络，没有限制写路径、解释器或破坏性参数。
- `gate_replay` 工具只接受 ledgerID/commandIndex，模型不能传临时命令，但可以先写一条恶意 ledger。

影响：

- main 可以绕过 shell guard 和 main edit deny，执行任意命令，包括写项目外文件。
- gate 角色即使没有 shell 权限，也会通过 `gate_replay` 执行 ledger 中的 `/bin/sh`。
- 在没有 `/usr/bin/sandbox-exec` 的平台上，`runNoNetwork` 会直接不加沙箱执行 argv。

建议：

- `appendLedger` 对 commands 做与 shell guard 相同的 argv 级校验，至少拒绝解释器、拼接、重定向、安装、删除和外部路径。
- `gate_replay` 只允许 `limits.verificationCommands` 的 exact argv，或只允许带 `shell-adapter` 来源标记的命令。
- 没有可用 no-network 沙箱时 fail closed，不要退回无沙箱执行。
- 补一条反例：ledger 里写 `/bin/sh -c` 或 `rm`，`gate_replay` 必须拒绝且不执行。

### P1-1 worktree merge 的 gate/review 前置不完整

`src/tools.ts:249-296` 的 `worktree_merge`：

- 只有 `meta.planID` 存在时才检查 gate 和 review。
- 只检查 manual_qa、adversarial_qa，不检查 auto_verify、cleanup 或 replay。
- 找不到 `entry` 或 `entry.planItemID` 时，直接跳过 gate/review。
- `latestReviewReport` 只取最新非空报告，不绑定 taskID、planID 或 planItemID。

因此：

- quick 或无 plan 的 worktree 任务可以不走 review/gate 直接 merge。
- 当前报告自己承认 `latestReviewReport` 不校验 taskID，可能引用旧报告。
- W3/W4 的真实 merge 证据采集于 W5 review 报告门之前，最终代码的 merge 路径没有真实宿主重跑。

建议：

- `worktree_merge` 无条件找到 `record.evidenceID` 对应的 ledger，不允许找不到就跳过。
- 要求 `assertGatesPass` 全部 PASS，包括至少一次 replay。
- review report 必须绑定 taskID/planID/planItemID，并由 reviewer 角色写入。
- quick 或非 plan worktree 要么禁止 merge，要么走同样 gate。

### P1-2 W5 角色覆盖不完整

报告自己承认：

- plan-consultant、plan-reviewer、gate 只有单测和注册证据，没有真实模型行为。
- QA 没有接 browser 工具。
- merge 前 review 拒绝只在单测验证。

这不是说角色实现一定错，但 A-17 的真实 review 目前只能证明 code-reviewer 一次，不能证明完整 Phase 2 review gate。

建议：

- 至少补 plan-reviewer one-shot 真实宿主、gate reviewer replay、QA real-surface 三条证据。
- 如果 Phase 2 接受范围只到 code-reviewer，应在报告和验收矩阵中明确写成 partial，不要用 PASS 覆盖。

### P1-3 W3/W4 最终代码未重跑 merge 路径

报告明确记录：

- W3/W4 的真实 merge 在 W5 review report 门之前完成。
- 最终代码 `requireGates`、review report 和 merge 组合没有真实宿主复跑。
- `worktree_merge` 的 review 拒绝只有单测。

建议：

- 用最终代码重跑一次 `worktree -> task_complete -> manual/adversarial -> review -> replay -> merge -> cleanup -> plan_item_update`。
- 记录最终代码的 plugin log、gate record、replay record、merge commit、cleanup receipt。

### P1-4 W6/W7/W8 仍有 partial

报告自己列出：

- W6 reverse orphan 只有单测，没有真实宿主。
- W7 RPC 事件未实现，只有方法。
- W8 没有真正的计划访谈 UI 表单，只有 plan_interview 工具。
- envHash 仍未实现。

这些不一定都要在 Phase 2 第一版补齐，但不能把当前状态称为完整 production reliability。建议在 Phase 2 report 中把它们标为 partial，并把最小真实宿主证据列为后续门槛。

## 已通过的部分

- `bun test`：**134 pass / 0 fail / 484 expect，16 个文件**。
- Task terminal：`task_complete`/`task_fail`、同 task PASS ledger、deleted artifact、child guard 单测通过。
- worktree：create、status、dirty snapshot、merge、clean、child permissions、worktree evidence 单测通过。
- gates：manual/adversarial/cleanup 记录、worktree-bound evidence、network replay 失败、gate replay 正例。
- review：真实宿主 `/review` 只读、报告落盘、code-reviewer 任务。
- quick 声明控制面 alias：单测覆盖。
- recovery matrix、observability RPC、plan interview：
  已有单测；真实宿主覆盖仍按报告标注的 partial。

## 验收对照

| 验收项 | 状态 | 说明 |
|---|---|---|
| A-15 worktree | 部分 | 单测、W3 真实路径有；最终 merge/review 组合未真实宿主重跑 |
| A-16 五道门 | 部分 | 门 1/2/5 自动，门 3/4 记录；gate replay 有安全洞 |
| A-17 review | 部分 | code-reviewer 真实；其他角色未真实运行 |
| A-24 gate replay | **FAIL** | ledger 任意 argv 可执行 |
| Task terminal A-09 | PASS（单测与 W1 证据） | W1 真实宿主与 final 回归有 |
| Phase 2 禁用项 | 未引入 team/DAG/memory | 符合 |

## 放行意见

**不放行 Phase 3。**

先修 P0-1，再补 P1-1 的 merge gate/review 绑定和最终代码真实 merge 回归。修完后至少重跑：

```bash
cd packages/omo-v2
bun test
bun test/no-false-success.ts <project> <slug>
```

并补一条真实宿主 gate replay 反例：ledger 中含 `/bin/sh -c` 或 `rm`，必须拒绝且无文件副作用。

## 证据索引

```text
.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/review/gate-replay-arbitrary/
.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/final-regression/
.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/w3-worktree/
.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/w4-gates/
.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/w5-review/
```
