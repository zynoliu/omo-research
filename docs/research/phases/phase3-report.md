# Phase 3 Report

## 结论

**PASS with limitations**（P3.1、P3.2、P3.3、P3.4 范围，2026-12-01 复核后）

复核说明：P3.2/P3.3 在首次交付时被标记为 CONDITIONAL，原因是 A-20.3、A-20.5、A-20.14、A-19.10 仍为 PARTIAL，并存在 memory scope=none、reflection 失败 scope、DAG spawn/retry scope、terminal send、中文召回等缺陷。本轮已逐项修复并补真实 host、第二 session、真实 reflection 和真实 SIGKILL 证据，详见 1.1 和各工作流报告。

Phase 3 已完成 WriteScope、Memory、DAG、Docs 四个工作流；Team 和 TUI 按 scope lock 留在 Phase 4。Phase 2 的权限、控制面、plan/quick gate、ledger、worktree、gate、recovery、reviewer 边界没有回退。

## 基线与范围

| 项 | 值 |
|---|---|
| 目标包 | `packages/omo-v2` |
| 宿主 | OpenCode 2.4.2 |
| 运行时 | Bun 1.4.4，macOS arm64 |
| Phase 2 基线 | 146 pass / 537 expect / 19 files |
| P3.1 后 | 174 pass / 727 expect / 22 files |
| P3.2 + P3.3 后 | 230 pass / 0 fail / 1001 expect / 27 files |
| P3.4 后 | 239 pass / 0 fail / 1046 expect / 28 files |
| no-false-success | empty=1，fail=1，pass=0 |
| 设计基线 | `phase3-design.md` Revision 1.1 + scope lock |
| 范围 | WriteScope、Memory、DAG、Docs、回归和证据 |
| 范围外 | Team、TUI 计划/ledger/artifact 视图 |

## Workstream 状态

| Workstream | 状态 | 证据 | 说明 |
|---|---|---|---|
| P3.1 WriteScope | PASS with limitations | `phase3-evidence/write-scope/phase3-writescope-report.md` | 174 pass；admission seam、三层守卫、A-WS.1..12；`dag_start` 和 memory reflection 当时未接 |
| P3.2 Memory | PASS with limitations | `phase3-evidence/memory/phase3-memory-report.md` | 28 专项 pass；真实 host create/search/read/secret、第二 session 召回、真实 reflection merged、scope mirror |
| P3.3 DAG | PASS with limitations | `phase3-evidence/dag/phase3-dag-report.md` | 26 专项 pass；真实 host dag_start、写节点、worktree guard、shell 限制、SIGKILL reattach |
| P3.4 Docs | PASS with limitations | `phase3-evidence/docs/phase3-docs-report.md` | docs subagent；真实 host 写 docs 成功、源码/控制面 `E_PERMISSION_DENIED`、shell `E_SHELL_POLICY`；D-01 完整 merge 闭环完成；239 pass |
| Team | Phase 4 | `phase3-design.md` 7 | 不属于 Phase 3 |
| TUI 视图 | Phase 4 | `phase3-design.md` 11 | Phase 3 只保留 `/plan-form` |

## 复核修复（2026-12-01）

| 复核阻断项 | 修复/证据 | 状态 |
|---|---|---|
| memory `scope=none` 写入崩溃 | `writeStore` 明确拒绝；`memory.test.ts`、`memory-tools.test.ts` | CLOSED |
| reflection 失败路径不关闭 scope | `endReflection` 统一 revoke/close；missing worktree、dirty、recovery missing task 测试 | CLOSED |
| DAG 写节点 spawn 失败后丢 scope | `failNode` 保留 `writeScopeID`，retry 复用 active scope | CLOSED |
| cancelled 写节点 retry 使用 closed scope | retry 检测 stale scope 并创建新 worktree/scope | CLOSED |
| 终态 run 仍允许 `dag_send` | `E_DAG_STATE`；单元回归 | CLOSED |
| 中文 prompt 召回失效 | Unicode/CJK bigram 分词；中文 auto recall 测试 | CLOSED |
| 真实 reflection 子会话 `E_WRITE_SCOPE` | 宿主 controlRoot 是 memory repo；scope mirror 到 `<memory repo>/.omo/scopes`，`.git/info/exclude` 忽略 `.omo/`，guard 绑定 `scope.projectRoot`；真实 reflection merged commit `d47ebd9` | CLOSED |
| A-20.3 跨会话 | 第二真实 main session 搜索命中 | CLOSED |
| A-20.5 prompt 不落盘 | 真实 reflection marker 不在 repo/run；只含 digest/preview | CLOSED |
| A-20.14 真实 reflection | 真实 `/reflect` merged，scope closed，worktree 清理 | CLOSED |
| A-19.10 真实 SIGKILL | A 复用、B reattach 同 task、无重复 A；cancel/retry 到 completed | CLOSED |

## 验收

| 验收项 | 状态 | 证据 |
|---|---|---|
| A-WS.1..12 WriteScope | PASS | `write-scope/phase3-writescope-report.md`，174 pass 基线 |
| A-20 Memory | PASS with limitations | `memory/phase3-memory-report.md`；A-20.3/5/14 已补真实 host |
| A-19 DAG | PASS with limitations | `dag/phase3-dag-report.md`；A-19.10 已补真实 SIGKILL |
| Phase 2 回归 | PASS | `regression/logs/full-tests-p34.txt` 239 pass / 0 fail |
| no-false-success | PASS | `regression/audit/audit-exits.txt` empty=1，fail=1，pass=0 |
| 真实 host dag_start | PASS | `dag/real-host/dag-acceptance.json` |
| 真实 host 写节点 admission | PASS | `dag/real-host/verification.json`：scope dag，usedTasks=1，worktree 一致，唯一 task |
| 真实 host worktree guard | PASS | `dag/real-host/dag-run-result.json`：inside 成功，escape `E_WRITE_SCOPE_PATH` |
| 真实 host shell 限制 | PASS | `dag/real-host/dag-run-result.json`：pwd 放行，cat/bun run/bun x/mkdir `E_SHELL_POLICY` |
| 真实 host memory | PASS | `memory/real-host/memory-acceptance.json`：commit、receipt、search；secret 拒绝 |
| 第二 session 召回 | PASS | `memory/real-host/second-session-context.json` |
| 真实 reflection | PASS | `memory/real-host/reflection-run.json`：merged commit `d47ebd9`，scope closed |
| 真实 SIGKILL | PASS | `dag/real-host/sigkill-recovery.json`：reattach 同 task，无重复 A，cancel/retry completed |
| 真实 host docs 写文档 | PASS | `docs/real-host/docs-acceptance.json`：docs task、worktree、`docs/p34-acceptance.md` 成功 |
| 真实 host docs 写源码/控制面 | PASS | `docs/real-host/child-context.json`：实际 write 返回 `E_PERMISSION_DENIED`，文件不存在 |
| 真实 host docs shell | PASS | `docs/real-host/child-context.json`：pwd/cat 放行，bun run build `E_SHELL_POLICY` |
| 真实 host docs D-01 closure | PASS | `docs/real-host/closure/result.json`：PASS ledger、task_complete、五门、replay、真实 code-reviewer、host `worktree_merge`；项目根 `DOCS-WRITE-OK` |
| 控制面 | PASS | `.omo/scopes`、`.omo/dag`、`.omo/memory` 加入 deny；单元和真实 host 证据 |

## P2 遗留项

Phase 2 结论为 PASS，但以下遗留项带入 Phase 3，收尾时确认如下：

| P2 遗留项 | 状态 | 说明 |
|---|---|---|
| 最终 merge receipt 是 `registerTools` 直接 handler 证据，不是 host tool dispatch | 保留 | session、git worktree、receipt、五门、replay、merge 都是真实执行；Phase 3 DAG 已用真实 host tool dispatch 覆盖 `dag_start`，不把 P2 merge 改写成 dispatch |
| QA 模型对话因 provider 配额未复跑 | 保留 | `qa_browser` 有宿主工具面和 WebKit handler 证据，但没有模型自发调用；Phase 3 真实验收改用可用 free 模型 |
| roles-presence 模型对话因配额失败 | 保留 | 角色 presence 沿用先前真实运行，不替代角色工具面证据 |
| `final-merge-receipt/error.txt` 是旧失败尝试 | 保留 | 以 `result.json` 为准；不要用旧 error.txt 反推当前失败 |
| P2 证据目录在 `.omo/`，被 gitignore | 保留 | Phase 2 报告和 handoff 是提交内摘要；Phase 3 把设计、memory/DAG 报告复制到 `packages/omo-v2/docs/phase3/` |
| Phase 2 的批准、控制面、权限、ledger、worktree、gate、recovery 边界 | 未回退 | Phase 3 全量 239 pass；P2 相关测试保持 |

## 真实 host 证据

| 场景 | 结果 | 证据 |
|---|---|---|
| Memory create/search/read | commit、receipt、命中、读取 | `memory/real-host/memory-acceptance.json` |
| 第二 session 召回 | 第二个 main session 命中 | `memory/real-host/second-session-context.json` |
| 真实 reflection | merged commit `d47ebd9`，scope closed | `memory/real-host/reflection-run.json` |
| prompt 不落盘 | marker 不在 repo/run | `memory/real-host/second-session-and-reflection.json` |
| DAG dag_start/admission | run completed，scope closed，唯一 task 2 | `dag/real-host/dag-acceptance.json`、`verification.json` |
| worktree guard/shell | inside 成功，escape `E_WRITE_SCOPE_PATH`，cat/bun/mkdir `E_SHELL_POLICY` | `dag/real-host/dag-run-result.json` |
| 真实 SIGKILL | A 复用、B reattach 同 task、无重复 A；cancel/retry completed | `dag/real-host/sigkill-recovery.json` |
| Docs task/worktree | docs child 写 docs 成功；源码/控制面拒绝；shell verify | `docs/real-host/docs-acceptance.json`、`child-context.json` |

## 与 1.1 的差异

- 1.1 的 Team/TUI 计划视图不再是 Phase 3 验收项，统一推迟到 Phase 4。
- 非计划写入从“借用 plan gate”改为 per-worktree WriteScope；DAG 写节点和 memory reflection 各自创建 host/memory worktree 和 scope。
- Memory reflection worktree 的 `createWriteScope` 认可从“host worktree list”扩展为“host 或 memory runtime 管理的 worktree”；memory 用注册表加 git worktree 校验，DAG 仍只接受 host worktree。
- DAG pause 拆分为 user_stop 和 session_shutdown；user_stop 需显式 pauseSeq resume，session_shutdown 重启后自动 resume admission 并 reattach。
- DAG 新增 `dagReadOnly` 内部 spawn 模式：读节点不借用 plan gate，但 child permissions 和 tool hook 双重 deny edit，shell 固定 read-only。
- 真实宿主发现 `definition` 可能以 JSON 字符串传入，handler 兼容对象和字符串。
- 真实宿主发现插件在 worktree 创建时重载，产生两个 scheduler 实例；新增 module-wide advance queue 和 `advance-<runID>` 文件锁，recovery 使用 try-lock 跳过 live run。
- failed DAG run 不自动关闭 active scope，保留给 retry；completed/cancelled 才关闭。这是对 6.6.4 “run 终态关闭”的有意例外，已在 DAG 报告记录。
- Docs 从 writing category + executor 改为独立 subagent；新增 `docs.enabled` / `docs.category` 配置，任务必须 worktree，缺少返回 `E_DOCS_WORKTREE_REQUIRED`；第二层 `guardDocsWriteTool` 和 shell verify 组成 docs-only 边界。

## 未验证项

1. 真实 SIGKILL 已执行：A 结果复用、B reattach 同 taskID、无重复 A；reattached child 在宿主重启后未自行结束，使用 cancel/retry 到终态。
2. facts 自动触发没有在真实宿主跑完整会话结束到写入；A-20.13 使用单元快照和真实 host facts 工具面。
3. judge 模式没有真实 judge；当前 lexical 执行并记录 mode。
4. 用户 memory store 没有真实 host 写入；只有单元路径验证。
5. dream 只产出维护报告，不自动合并/删除。
6. Team/TUI 未实现；docs 的独立 agent 与真实 host merge 闭环已完成。
7. 默认 `limits.maxParallelTasks=1`，DAG 默认串行；并行验收环境把它设为 4。
8. memory reflection worktree 的 controlRoot 是 memory repo，scope mirror 是该宿主实例边界的结果；DAG host worktree 不受影响。
9. docs D-01 的 management 步骤（record/ledger/task_complete/gate/replay/cleanup/plan update）由真实插件 handler 执行，不是模型 tool dispatch；docs 任务由真实 host `task` 创建，reviewer 是真实 child，`worktree_merge` 是 host dispatch。

## 下一步

1. 可选补证：facts 自动触发的真实会话、用户 memory store 真实写入、judge 模式、dream 合并/删除策略。
2. Phase 4 Team 和 TUI 视图。

P3.1/P3.2/P3.3/P3.4 已验收，不再修改代码；后续只做可选补证和 Phase 4。

## 证据目录

```text
.omo/ulw-research/20261129-v2-pre-design/phase3/
  phase3-design.md          # 6.6、8、9 已记录实现状态
  phase3-delta.md
  phase3-report.md          # 本文件
  phase3-evidence/
    write-scope/            # P3.1
    memory/                 # P3.2
      phase3-memory-report.md
      real-host/
    dag/                    # P3.3
      phase3-dag-report.md
      real-host/
    docs/                   # P3.4
      phase3-docs-report.md
      real-host/
      real-host/closure/    # D-01 merge 闭环：ledger、gates、review、merge、project doc
    regression/
      logs/full-tests-p34.txt  # 239 pass / 0 fail / 1046 expect / 28 files
      logs/focused-memory.txt  # 28 pass
      logs/focused-dag.txt     # 26 pass
      audit-p34/audit-exits.txt # empty=1，fail=1，pass=0
```
