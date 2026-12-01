# Phase 3 Report

## 结论

**PASS with limitations**（P3.1、P3.2、P3.3 范围）

Phase 3 已完成 WriteScope、Memory、DAG 三个子系统；Team 和 TUI 按 scope lock 留在 Phase 4，docs 独立 agent 属于 P3.4，尚未开始。Phase 2 的权限、控制面、plan/quick gate、ledger、worktree、gate、recovery、reviewer 边界没有回退。

## 基线与范围

| 项 | 值 |
|---|---|
| 目标包 | `packages/omo-v2` |
| 宿主 | OpenCode 2.4.2 |
| 运行时 | Bun 1.4.4，macOS arm64 |
| Phase 2 基线 | 146 pass / 537 expect / 19 files |
| P3.1 后 | 174 pass / 727 expect / 22 files |
| P3.2 + P3.3 后 | 223 pass / 0 fail / 967 expect / 27 files |
| no-false-success | empty=1，fail=1，pass=0 |
| 设计基线 | `phase3-design.md` Revision 1.1 + scope lock |
| 范围 | WriteScope、Memory、DAG、回归和证据 |
| 范围外 | Team、TUI 计划/ledger/artifact 视图、docs 独立 agent |

## Workstream 状态

| Workstream | 状态 | 证据 | 说明 |
|---|---|---|---|
| P3.1 WriteScope | PASS with limitations | `phase3-evidence/write-scope/phase3-writescope-report.md` | 174 pass；admission seam、三层守卫、A-WS.1..12；`dag_start` 和 memory reflection 当时未接 |
| P3.2 Memory | PASS with limitations | `phase3-evidence/memory/phase3-memory-report.md` | 24 专项 pass；真实 host create/search/read/secret；reflection worktree 注册表 |
| P3.3 DAG | PASS with limitations | `phase3-evidence/dag/phase3-dag-report.md` | 23 专项 pass；真实 host dag_start、写节点、worktree guard、shell 限制 |
| P3.4 Docs | 未开始 | 无 | 按 handoff 在 DAG 之后；Phase 3 报告不宣称完成 |
| Team | Phase 4 | `phase3-design.md` 7 | 不属于 Phase 3 |
| TUI 视图 | Phase 4 | `phase3-design.md` 11 | Phase 3 只保留 `/plan-form` |

## 验收

| 验收项 | 状态 | 证据 |
|---|---|---|
| A-WS.1..12 WriteScope | PASS | `write-scope/phase3-writescope-report.md`，174 pass 基线 |
| A-20 Memory | PASS with limitations | `memory/phase3-memory-report.md`；A-20.3/5/14 为 PARTIAL |
| A-19 DAG | PASS with limitations | `dag/phase3-dag-report.md`；A-19.10 为 PARTIAL |
| Phase 2 回归 | PASS | `regression/logs/full-tests.txt` 223 pass / 0 fail |
| no-false-success | PASS | `regression/audit/audit-exits.txt` empty=1，fail=1，pass=0 |
| 真实 host dag_start | PASS | `dag/real-host/dag-acceptance.json` |
| 真实 host 写节点 admission | PASS | `dag/real-host/verification.json`：scope dag，usedTasks=1，worktree 一致，唯一 task |
| 真实 host worktree guard | PASS | `dag/real-host/dag-run-result.json`：inside 成功，escape `E_WRITE_SCOPE_PATH` |
| 真实 host shell 限制 | PASS | `dag/real-host/dag-run-result.json`：pwd 放行，cat/bun run/bun x/mkdir `E_SHELL_POLICY` |
| 真实 host memory | PASS | `memory/real-host/memory-acceptance.json`：commit、receipt、search；secret 拒绝 |
| 控制面 | PASS | `.omo/scopes`、`.omo/dag`、`.omo/memory` 加入 deny；单元和真实 host 证据 |

## 与 1.1 的差异

- 1.1 的 Team/TUI 计划视图不再是 Phase 3 验收项，统一推迟到 Phase 4。
- 非计划写入从“借用 plan gate”改为 per-worktree WriteScope；DAG 写节点和 memory reflection 各自创建 host/memory worktree 和 scope。
- Memory reflection worktree 的 `createWriteScope` 认可从“host worktree list”扩展为“host 或 memory runtime 管理的 worktree”；memory 用注册表加 git worktree 校验，DAG 仍只接受 host worktree。
- DAG pause 拆分为 user_stop 和 session_shutdown；user_stop 需显式 pauseSeq resume，session_shutdown 重启后自动 resume admission 并 reattach。
- DAG 新增 `dagReadOnly` 内部 spawn 模式：读节点不借用 plan gate，但 child permissions 和 tool hook 双重 deny edit，shell 固定 read-only。
- 真实宿主发现 `definition` 可能以 JSON 字符串传入，handler 兼容对象和字符串。
- 真实宿主发现插件在 worktree 创建时重载，产生两个 scheduler 实例；新增 module-wide advance queue 和 `advance-<runID>` 文件锁，recovery 使用 try-lock 跳过 live run。
- failed DAG run 不自动关闭 active scope，保留给 retry；completed/cancelled 才关闭。这是对 6.6.4 “run 终态关闭”的有意例外，已在 DAG 报告记录。

## 未验证项

1. 真实 SIGKILL 后的进程级恢复。单元覆盖 reattach、WAL 撕裂、无 task 重投；真实 kill/restart 未执行。
2. facts 和 reflection 的自动触发没有在真实宿主跑完整会话结束到写入；“/reflect”和工具面有单元验证，真实 host 只验证 memory create/search/read/secret。
3. judge 模式没有真实 judge；当前 lexical 执行并记录 mode。
4. 用户 memory store 没有真实 host 写入；只有单元路径验证。
5. dream 只产出维护报告，不自动合并/删除。
6. Team/TUI 未实现；docs 独立 agent 未开始。
7. 默认 `limits.maxParallelTasks=1`，DAG 默认串行；并行验收环境把它设为 4。

## 下一步

1. P3.4 docs 独立 agent：只在 writing category 加 executor 不足时新增；docs 只写文档路径。
2. P3.5 全量回归和 Phase 3 最终收口，补齐真实 SIGKILL、facts/reflection 自动触发和用户 store 的真实宿主证据。
3. Phase 4 Team 和 TUI 视图。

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
    regression/
      logs/full-tests.txt   # 223 pass / 0 fail / 967 expect / 27 files
      focused-memory.txt    # 24 pass
      focused-dag.txt       # 23 pass
      audit/audit-exits.txt # empty=1，fail=1，pass=0
```
