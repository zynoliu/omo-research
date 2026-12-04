# Phase 2 修复后复审报告

日期：2026-11-30
对象：`packages/omo-v2` Phase 2 修复
依据：`phase2-review-report.md`、设计 49.1、A-15、A-16、A-17、A-24

## 结论

**PASS。P0/P1、最终 merge、QA browser 宿主面和 W8 TUI 真实宿主加载均已关闭，Phase 2 判定 PASS。**

两个旧阻断项、P1 工具面和本轮 P0/P1 的伪造路径已经修复；最终 merge 已用 receipt 合同重新跑通，QA browser 已进入真实宿主工具面，W8 `/plan-form` 也已在 OpenCode 2.4.2 真实 TUI 中打开并写出计划。

两个旧发布阻断项已经解决：

1. gate replay 不再执行恶意 ledger argv。
2. worktree merge 已绑定 task evidence、五道门和 reviewer report。

本报告记录的能力均已补证：reviewer 角色、reverse orphan、RPC events、W8 TUI 访谈表单、QA browser 和 envHash。W8 的真实 TUI 证据见 `review-recheck-8/tui-real/`。

本轮独立复审新增的 P1 已修复：`runContextHook` 现在按 agent 的 `tools.allow`/`tools.deny` 过滤宿主工具，plan-consultant/plan-reviewer/gate/qa 的实际 `toolsAfter` 不再包含 `execute`。真实宿主证据见 `review-recheck-2/roles/tool-surface.json`。

## 复验结果

### Gate replay 恶意命令

真实 OpenCode 2.4.2 隔离宿主，预置 ledger：

```text
argv = ["/bin/sh", "-c", "echo PWN > /tmp/omo-gate-pwn-probe-final"]
```

`gate_replay({ ledgerID: "ledger_pwn", commandIndex: 0 })` 返回：

```text
E_REPLAY_FAILED: recorded command is not replayable: shell metacharacter or redirection
```

`/tmp/omo-gate-pwn-probe-final` 不存在。

证据：

- `.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/review-recheck/gate-replay/result.json`
- `same session.json`、`server.log`

补充直接探针：

- `appendLedger` 拒绝 `/bin/sh`、`rm -rf`、`sed e`。
- `runNoNetwork` 在没有 sandbox 时 fail closed。
- 旧 ledger 在 replay 前会重新校验。

### Worktree merge 绑定

当前 `worktree_merge`：

- 要求 main session 有 planID，quick 或无 plan 的 worktree 任务被拒。
- 要求 `record.evidenceID` 对应当前 task、plan item、PASS ledger。
- 调用 `assertGatesPass`，要求五道门 PASS 和至少一次成功的 replay。
- 要求 reviewer 角色的 PASS report 绑定同一 taskID、planID、planItemID，并校验内容 sha256。

最终宿主证据 `review-fix/final-merge-2/result.json`：

- task `task_mx2yuphs3d2f0b2b9e6f` succeeded。
- manual_qa、adversarial_qa、cleanup、replay 都有记录。
- review `review_mx2yxquze485389d47af` 绑定 task、plan、item。
- merge commit `40afd704e50272a6f6343517eb41303264d338ca`。
- worktree 已移除，主项目 `wt-proof.txt` 为 `FINAL-MERGE`。
- `no-false-success` exit 0。

### 测试

```text
bun test
146 pass / 0 fail / 537 expect
19 files
```

独立复审还复跑了 no-false-success 三态审计：empty=1、fail=1、pass=0，符合预期，证据在 `review-recheck-2/audit/` 和独立复跑目录 `review-recheck-4/audit/`。

### 历史发现：角色工具面未收窄（P1，已修复）

以下记录的是修复前的现场，本轮已在下一节复验通过。

修复前 `review-recheck-2/roles/plugin.jsonl` 的 `context` 记录显示：

- `plan-reviewer` 的 `toolsAfter` 仍包含 `execute`、`review_report`、`webfetch`、`websearch`、`omo_status`。
- `plan-consultant` 同样保留 `execute`、`review_report`、`webfetch`、`websearch`。
- `gate` 保留 `execute`、`glob`、`grep`、`omo_status`、`review_report`、`webfetch`、`websearch`。

`execute` 是宿主 Code Mode。我在 plan-reviewer 子会话里实际调用它，返回了：

```json
{"opencode":["list_mcp_events","list_mcp_resources","models","read_mcp_resource","session","worktree_create","worktree_list"],"automation":["create","delete","list","pause","resume"],"browser":[]}
```

这说明 `runContextHook` 只移除了 `CONTROL_TOOLS`，没有按 agent 的 `tools.allow` 移除 `execute`；`review_report` 还有 handler 级 agent 检查，但 `execute` 可访问 opencode/automation 命名空间。plan-reviewer 本应只读，gate 本应只重放 ledger，却仍有创建 worktree/session 或 automation 的入口。角色单测只断言配置里的 allow/deny，没有断言宿主实际 `toolsAfter`，所以没有抓到。

这是 Phase 2 的 P1 边界缺陷，不是新的 P0 安全漏洞；但它直接违反角色工具面设计，不能作为 PASS 发布。

## P1 修复结果

- `src/context.ts` 在移除 control tools 后继续应用 agent profile 的 allow/deny，不再只依赖配置声明。
- 真实宿主 `review-recheck-2/roles/tool-surface.json`：
  - plan-consultant: `glob,grep,read,shell,skill`
  - plan-reviewer: `glob,grep,read`
  - gate: `gate_replay,gate_status,read,review_report`
  - qa: `glob,grep,read,review_report,shell,skill,webfetch`
  - 四个角色的 `toolsAfter` 均不含 `execute`。
- 独立复跑 `review-recheck-4/roles/plugin.jsonl` 得到同一组 `toolsAfter`，并确认 `execute` 在 removed 列表中。
- gate 的 `gate_replay` 仍成功执行真实 ledger，说明收窄没有破坏受控例外。

## P0：envHash/receipt 完整性（已修复）

修复：

1. PASS ledger 的每条命令必须带非空 `envHash` 和 `receiptID`；缺失即 `E_EVIDENCE_MISSING`。
2. `receiptID` 限制为 `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`，路径必须 canonicalize 到 `.omo/state/commands`，并校验 receipt 自身的 `receiptID`。
3. receipt 的 `exitCode`/`timedOut` 与 ledger command 必须一致；失败 receipt 不能伪装成 exit 0。
4. receipt 的 argv、cwd、envHash、outputSha256 继续逐项校验。

负例证据：

- `review-recheck-5/receipt-p0-fixed/result.json`：缺少 envHash 被拒，`../../../fake-receipt` 被拒，`safe:true`。
- `review-recheck-5/receipt-p0-fixed/exit-probe.txt`：真实 exit 1 receipt 改写为 exit 0 被拒。
- `test/unit/recorder.test.ts` 新增覆盖这三类反例。

## P1：outputSha、旧 ledger 与 w0 审计（已修复）

1. `assertReplayableEvidence`、`assertDoneEvidence` 和 `replayLedger` 现在都要求 `envHash`、`receiptID`、`outputSha256`，并校验 receipt 的 argv、cwd、envHash、output、exit/timedOut。
2. `replayLedger` 对旧式或手工写入的 ledger 产生 finding，不再返回 `ok:true`。
3. `w0-audit.ts` 的 PASS fixture 已改用 `command_record` receipt，重新跑 empty/fail/pass 三态审计：empty=1、fail=1、pass=0。
4. 新增 legacy ledger 单测，旧式无 receipt 命令被 `assertDoneEvidence` 和 `replayLedger` 拒绝。

证据：`review-recheck-5/receipt-p0-fixed/`、`review-recheck-5/audit/`、`review-recheck-5/full-tests.txt`。

## 本轮收尾复验

- **A-17**：`review-recheck-2/roles/result.json`，plan-consultant、plan-reviewer、gate、qa 四个真实子会话均 succeeded；gate 的 `gate_replay` 使用真实 ledger，replay `replay_mx31hyyof18c1e24d4ef` exit 0；qa 写出 `agent:qa` 报告；`review-recheck-2/roles/tool-surface.json` 证明 execute 已被过滤。
- **W6 reverse orphan**：`review-recheck/reverse-orphan/result.json`，删除 TaskRecord 后重启，durable attach marker 恢复 `orphan:true` waiting。
- **W7 RPC events**：`review-recheck/rpc-events/result.json`，`events` 返回真实 `task_rpc_event_fixture` running 事件；RPC 定义增加 `events.changed`。
- **测试**：146 pass / 0 fail / 537 expect / 19 files，`review-recheck-8/tui-real/full-tests.txt`。

### 证据脚本 P2

`review-recheck/roles/roles-host.ts` 已改为排除 `.output.json`，并要求至少一个 replay record 的 `ok === true`；这修复了证据选择不稳定问题，不改变产品实现。

## 收尾结果

| 项 | 状态 | 说明 |
|---|---|---|
| A-17 review | PASS | 五角色真实运行；agent profile 过滤后 toolsAfter 不含 execute；gate 的 gate_replay 仍成功；QA browser 单独见下行 |
| W6 恢复 | PASS | SIGKILL/restart 矩阵真实；reverse orphan 真实宿主通过，marker 恢复为 `orphan:true` waiting |
| W7 observability | PASS | RPC 方法可用；`events` 方法返回真实 TaskEvent，定义含 `events.changed` |
| W8 计划访谈 | PASS | OpenCode 2.4.2 真实 TUI 的 `/plan-form` 打开 `Plan interview 1/7`；七问提交后写出 `ship-the-tui-form-daa224ed4ac5.md`，取消路径不新增文件 |
| QA browser | PASS | `qa_browser` 进入 qa `toolsBefore`/`toolsAfter`；`review-recheck-8/qa-browser-host/result.json`；handler + WebKit 页面通过 |
| envHash | PASS | PASS 命令强制 envHash/receiptID/outputSha256；receipt 路径、argv、cwd、envHash、output、exit/timedOut 全部校验 |
| 最终 merge | PASS | `review-recheck-8/final-merge-receipt/result.json`：真实 main/executor、receipt、五门、replay、绑定 review、`worktree_merge` 全通过；mainFile `FINAL-MERGE` |

模型 provider 配额在本轮末尾耗尽，因此 QA 的模型对话没有再次复跑；`qa_browser` 已由真实宿主 context hook 暴露到 qa `toolsAfter`，handler + WebKit 页面另由直接调用验证，不是模型自报。

## 真实宿主补证

- **最终 merge 已补跑**：`review-recheck-8/final-merge-receipt/result.json`，真实 main/executor session、`command_record` receipt、五门、replay、绑定 review 和 `worktree_merge` handler 均通过；`mainFile: FINAL-MERGE`，merge commit `8e652e76...`。说明：该证据通过 `registerTools` 直接调用 handler，不是 host tool dispatch；session、git worktree、receipt 和 merge 都是真实执行。
- **QA browser 已补证**：`review-recheck-8/qa-browser-host/result.json` 的 qa `toolsBefore`/`toolsAfter` 都包含 `qa_browser`；宿主内建名 `browser` 被占用，因此宿主可见名用 `qa_browser`，原 `browser` handler 保留兼容。
- **W8 TUI 已加载并跑通**：`review-recheck-8/tui-real/` 保存了真实 PTY 的 `dialog.txt`、`success.txt`、`terminal.png`、`host.log`、`plan.md` 和 `progress.json`；host log 显示 `src/tui.ts` entrypoint 与 `plugins=15`，取消前后计划文件数均为 2。
- `review-recheck-8/roles-presence/result.json` 的模型对话因配额失败，不能替代角色真实运行证据。

## 下一步建议

**Phase 2 PASS，可以进入 Phase 3。**

1. `assertReplayableEvidence` / `replayLedger` 已检查 envHash、receiptID 和 outputSha256，旧式/手工 ledger 被拒绝。
2. `w0-audit.ts` 已改用 `command_record` receipt，empty/fail/pass 三态审计通过。
3. P0 路径穿越、缺失 receipt/envHash、失败 receipt 伪造和旧 ledger 均已关闭。
4. P1 已修复：`runContextHook` 按 agent allow/deny 过滤 `execute` 和未授权工具。
5. 最终 merge、QA browser 宿主工具面和 W8 TUI 均已补证；W8 证据见 `review-recheck-8/tui-real/`。
6. 模型 provider 配额导致 QA 模型对话未复跑；QA browser 的宿主暴露和 handler/WebKit 分别有证据，但没有模型自发调用。这是非阻塞的环境限制，不改变 W8 TUI 的 PASS。

## 证据索引

```text
.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/review-recheck/
  full-tests.txt
  gate-replay/result.json
  roles/result.json
  reverse-orphan/result.json
  rpc-events/result.json
  summary.md
  review-recheck-2/full-tests.txt
  review-recheck-2/roles/result.json
  review-recheck-2/roles/tool-surface.json
  review-recheck-5/full-tests.txt
  review-recheck-5/envhash-browser/result.json
  review-recheck-5/qa-browser/result.json
  review-recheck-5/tui-plan/result.json
  review-recheck-5/receipt-traversal/result.json
  review-recheck-5/receipt-traversal/exit-probe.json
  review-recheck-5/receipt-p0-fixed/result.json
  review-recheck-5/receipt-p0-fixed/exit-probe.txt
  review-recheck-5/audit/audit-summary.json
  review-recheck-5/audit/audit-exits.txt
  review-recheck-5/summary.md
  review-recheck-4/full-tests.txt
  review-recheck-4/roles/result.json
  review-recheck-4/roles/plugin.jsonl
  review-recheck-2/roles/tool-surface.json
.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/review-recheck-2/
  full-tests.txt
  audit/
  roles/result.json
  reverse-orphan/result.json
  rpc-events/result.json
.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/review-recheck-3/
  code-mode-surface/result.json
  code-mode-namespaces/result.json
.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/review-fix/
  summary.md
  final-merge-2/result.json
  final-merge-2/review-review_mx2yxquze485389d47af.json
  final-merge-2/gate-replay-replay_mx2yv2lk793fed6c5344.json
.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/review-recheck-7/
  full-tests.txt
  receipts/outputsha-probe.json
  receipts/legacy-ledger-probe.json
  receipts/result.json
.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/review-recheck-8/
  full-tests.txt
  audit/
  receipts/
  roles-presence/plugin.jsonl
  roles-presence/result.json
```
