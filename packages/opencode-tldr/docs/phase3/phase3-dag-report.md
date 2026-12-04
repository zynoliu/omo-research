# Phase 3 P3.3 DAG 工作流报告

日期：2026-12-01
状态：PASS with limitations（P3.3 范围，2026-12-01 复核后由 CONDITIONAL 升级）
对象：`packages/omo-v2`
设计依据：`phase3-design.md` 8、12、13、14、15、16、19.2；`phase3-handoff.md` P3.3

## 1. 结论

P3.3 已落地依赖前沿 DAG：定义编译、节点指纹、WAL、checkpoint、replay、依赖前沿、失败下游 skip、user_stop 与 session_shutdown 分离、retry、send、amend、cancel、key 复用、terminal 去重、写节点 host worktree 加 per-node WriteScope、读节点 dagReadOnly、真实宿主 `dag_start` 工具 dispatch。

真实宿主 OpenCode 2.4.2 已验证：

- main 模型真实调用 `dag_start`，返回 runID。
- 写节点 admission 创建 host worktree 和 `kind: "dag"` scope，`TaskRecord.writeScopeID`、worktree、child cwd 一致。
- 写节点在 worktree 内写 `inside.txt` 成功，项目根没有该文件。
- `../project/escape.txt` 返回 `E_WRITE_SCOPE_PATH`。
- `pwd` 放行；`cat ../project/test.txt`、`bun run build`、`bun x left-pad`、`mkdir inside` 全部返回 `E_SHELL_POLICY`。
- 无 worktree 的写节点返回 `E_DAG_WRITE_SCOPE_REQUIRED`。
- 依赖节点在写节点完成后才 admission，run completed，节点数 2，TaskRecord 数 2，没有重复 spawn。

未验证：真实 SIGKILL 后的进程级恢复已在 2026-12-01 复核中补齐；跨机器调度、Team/TUI 仍不在范围。节点 completed 只表示执行完成，不是验证成功。

### 1.1 复核修复（2026-12-01）

复核时本工作流曾被定为 CONDITIONAL，原因和关闭证据如下：

| 复核问题 | 修复 | 证据 |
|---|---|---|
| 写节点 spawn 失败后 scope 未绑定到 node，retry 丢 scope | `failNode` 接受额外 patch，spawn 失败时写 `writeScopeID`，retry 复用 active scope/worktree | `dag.test.ts` write node keeps scope when spawn fails |
| cancelled 写节点 retry 使用已关闭 scope | retry 检查 scope status/TTL/worktree，stale 时清 `writeScopeID`，admission 创建新 worktree/scope | `dag.test.ts` retrying a cancelled write node creates a fresh scope |
| 终态 run 仍允许 `dag_send` | `send` 先检查 `TERMINAL_RUN`，返回 `E_DAG_STATE` | `dag.test.ts` dag_send rejects a terminal run |
| A-19.10 真实 SIGKILL | 真实 SIGKILL 服务器，重启后 A 结果复用、B reattach 同 taskID、无重复 A；随后 cancel/retry B 到 completed | `real-host/sigkill-recovery.json`、`sigkill-pre.json`、`sigkill-post.json` |
| 真实 host 回归 | 修复后重跑标准 DAG 验收 | `real-host/verification.json`：attached 2，唯一 task 2，scope closed |

## 2. 基线与范围

| 项 | 值 |
|---|---|
| P3.2 基线 | memory 28 pass |
| P3.3 后全量 | 230 pass / 0 fail / 1001 expect / 27 files |
| DAG 专项 | 26 pass / 0 fail / 144 expect / 2 files |
| no-false-success | empty=1，fail=1，pass=0 |
| 宿主 | OpenCode 2.4.2 |
| 运行时 | Bun 1.4.4，macOS arm64 |
| 范围外 | Team、TUI 视图、docs 独立 agent |

## 3. 交付物

| 交付物 | 文件 | 状态 |
|---|---|---|
| DAG 类型 | `src/dag/types.ts` | 完成 |
| 定义编译、指纹、环检测、secret | `src/dag/definition.ts` | 完成 |
| WAL、checkpoint、replay、key、结果、锁 | `src/dag/store.ts` | 完成 |
| 调度器、pause/resume/retry/send/amend/cancel/recover | `src/dag/scheduler.ts` | 完成 |
| DAG 工具 | `src/dag/tools.ts` | 完成 |
| DAG 命令 | `src/dag/commands.ts` | 完成 |
| 写节点 admission | `src/dag-admission.ts`、`src/write-scope.ts`、`src/task.ts` | 完成 |
| 读节点 dagReadOnly | `src/task.ts`、`src/write-guard.ts`、`src/plugin.ts` | 完成 |
| plugin 接线、recovery、shutdown pause | `src/plugin.ts`、`src/recovery.ts` | 完成 |
| 控制面 | `src/permissions.ts`、`src/storage/layout.ts` | 完成 |
| 单元测试 | `test/unit/dag.test.ts`、`dag-tools.test.ts` | 23 pass |
| 文档 | `README.md`、`docs/commands.md`、`docs/configuration.md` | 完成 |
| 真实宿主证据 | `phase3-evidence/dag/real-host/` | 完成 |

## 4. 数据模型

### 4.1 定义

```ts
type DagDefinition = {
  schemaVersion: 1
  name: string
  key?: string
  planID?: string
  planItemID?: string
  scheduler: {
    waveAdmission: "dependency-frontier"
    failurePolicy: "continue-independent"
    dependencyData: "filesystem-only"
  }
  nodes: DagNodeSpec[]        // 1..dag.maxNodesPerRun
  maxParallelNodes?: number
}

type DagNodeSpec = {
  id: string                  // ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$
  label?: string
  prompt: string              // <= dag.maxPromptBytes
  category?: string           // category XOR agent
  agent?: string
  model?: string              // only with agent
  dependsOn: string[]
  taskSummary?: string
  description?: string
  worktree?: boolean
  write?: boolean             // write requires worktree
}
```

`compileDag` 校验 id、route XOR、依赖存在、无自依赖、无环、prompt 大小和 secret；`write: true` 且没有 `worktree: true` 在任何副作用前返回 `E_DAG_WRITE_SCOPE_REQUIRED`。节点 fingerprint 包含 id、label、prompt、route、sorted dependsOn、taskSummary、description、worktree、write；definitionFingerprint 包含 name、scheduler 和全部节点。skill 内容不进入 fingerprint。

### 4.2 Run 与 Node

`DagRunRecord` 存在 `.omo/dag/runs/<runID>.json`，包含 definition、definitionFingerprint、nodes、edges、waves、counts、diagnostics、pause、lease、amendHistory、lastSeq、checkpointSeq、version。

`DagNodeRecord` 包含 spec、fingerprint、state、taskID、writeScopeID、previousTaskIDs、attempt、execAttempt、error、outputPreview、outputBytes、createdAt、scheduledAt、startedAt、completedAt、lastActivityAt。

状态：

```text
pending -> scheduled -> running -> completed
                    \-> failed
pending/blocked -> skipped
running -> paused -> running/pending
failed/cancelled/skipped -> pending（retry）
```

节点 completed 表示 child 正常结束，不是验证成功。

### 4.3 WAL 与 checkpoint

```text
.omo/dag/
  keys/<keyHash>.json
  runs/<runID>.json
  events/<runID>.jsonl
  results/<runID>/<nodeID>.txt
  locks/
```

每个 boundary 事件：

1. 持有 run 锁。
2. 读取 checkpoint，重放 checkpointSeq 之后的 WAL。
3. 计算 next seq，必须严格递增。
4. 先应用 patch 到内存副本。
5. 追加 WAL（append + fsync）。
6. 写 checkpoint（temp + fsync + rename + fsync dir）。
7. 释放锁。

恢复：

- 缺 checkpoint 时从 `dag.run.created` 的 `data.record` 重建。
- 忽略最后一条撕裂行；`readJsonl` 只接受完整 JSON 行。
- checkpoint 比 WAL 新时记录 diagnostic，以 checkpoint 为准。
- 同一事件重复不会重复应用；terminal run 的 advance 直接返回，不追加第二个 completed。

### 4.4 锁与并发

| 锁 | 作用 |
|---|---|
| `run-<runID>` | WAL + checkpoint + 状态转换 |
| `key-<hash>` | key 复用/冲突 |
| `session-runs-<hash>` | 活跃 run 上限 |
| `task-owner-<hash>` | 节点 spawn 幂等 |
| `advance-<runID>` | 跨实例串行 advance |

`advance` 还有 module-wide `ADVANCE_QUEUES`。原因：OpenCode 在创建 worktree 时会重载插件，同一进程会出现两个 DagScheduler 实例。只用 per-instance 队列时，第二个实例会把已 scheduled、尚未 attach 的节点当成崩溃恢复并重复 spawn。现在 module-wide 队列在进程内串行，`advance-<runID>` 文件锁跨进程串行；第二个实例的 `recover()` 用 try-lock 跳过 live run，避免同步 busy-wait 阻塞第一个实例。

## 5. 调度

### 5.1 前沿 admission

```text
advance:
  recover checkpoint + WAL
  lease 检查
  recoverAttachments
  foldTasks
  unblockReady
  skipCascade
  paused? return
  finishIfTerminal
  admitFrontier
  finishIfTerminal
  stuck 检查
```

- `maxParallel = min(definition.maxParallelNodes, dag.maxParallelNodes, limits.maxParallelTasks)`。
- 读节点 `dagReadOnly`：不借用 plan gate；child permissions 末尾 `edit * deny`，tool hook 拒绝 write/edit/patch，shell 固定 read-only profile。
- 写节点：复用 active scope 或创建 host worktree -> `kind: "dag"` scope -> `spawnTask`；scope 失败节点和 run failed，worktree 保留；spawn 失败节点 failed，scope/worktree 保留供 retry。
- 所有节点 terminal 后：有 failed/skipped 则 run failed，否则 completed；completed/cancelled 关闭 scope，failed 保留 active scope 以便 retry。
- 没有 attached、还有 pending/blocked、也无法 admission 时，run failed `E_DAG_STUCK`。

### 5.2 Pause

- user_stop：admission 停止，running/scheduled 节点变 paused，child 保留，不 cancel。pauseSeq 写入 checkpoint。resume 必须匹配 pauseSeq，否则 `E_DAG_PAUSE_STALE`。
- session_shutdown：dispose 时 `pauseAll`，同样保留 child；重启后的 `recover()` 自动把 paused 节点恢复为 running（有 taskID）或 pending（无 taskID），然后 reattach。
- paused 期间 child 完成时，advance 仍 fold 结果，但 run 不自动 completed；用户 resume 后才完成 run。

### 5.3 Retry、send、amend

- retry：只允许 failed/cancelled/skipped；skipped 需要 failed/cancelled 祖先。execAttempt 递增，previousTaskIDs 保留，清空 taskID/error/output；下游 skipped 可回 pending；write 节点复用 active scope，过期或撤销返回 `E_WRITE_SCOPE`。
- send：running 节点用 `sendTask` steer；completed/failed/cancelled 节点用 `resumeTask` 并回到 running；没有 taskID 返回 `E_DAG_NODE_NOT_CONTINUABLE`。
- amend：拒绝 running/scheduled/paused-with-child；未变节点保留（包括 completed 的 taskID 和结果）；changed/added 节点 pending；下游 invalidated 节点 pending 并清 taskID；removed 节点删除；generation 递增，写 amendHistory。paused run amend 后保持 paused，需要 resume。

## 6. 接口

### 6.1 工具（main-only）

| 工具 | 输入 | 输出 |
|---|---|---|
| `dag_start` | definition（对象或 JSON 字符串）、key、wait | runID、reused、status、counts |
| `dag_status` | runID | run 摘要、nodes、counts、pause、diagnostics、amendHistory |
| `dag_node_output` | runID、nodeID、limit | text、bytes、sha256、truncated |
| `dag_retry` | runID、nodeIDs?、prompt? | retried、run |
| `dag_send` | runID、nodeID、message | delivered、run |
| `dag_amend` | runID、definition | fingerprint、changed、added、invalidated、run |
| `dag_pause` | runID、reason? | run |
| `dag_resume` | runID、pauseSeq | run |
| `dag_cancel` | runID、reason? | run |
| `dag_list` | status? | runs |

`dag_start` schema 不包含 write、writeScope、writeScopeID、allowedRoots、roots、worktree、worktreePath。真实宿主模型曾把 definition 传成 JSON 字符串，handler 现在同时接受对象和字符串。

### 6.2 命令

`/dag-status [runID]`、`/dag-list [status]`、`/dag-pause <runID>`、`/dag-resume <runID> <pauseSeq>`、`/dag-cancel <runID>`。

### 6.3 日志与隐私

日志只记 runID、nodeID、状态、taskID、scopeID、fingerprint、计数。`.omo/dag` 是控制面，模型文件工具 deny。`dag_status` 不返回完整 prompt；`dag_node_output` 读结果文件。

## 7. 真实宿主证据

环境：`/tmp/omo-v2-test/p33-dag-host`，OpenCode 2.4.2，模型 `opencode/deepseek-v4.1-flash-free`，dag.enabled=true，maxParallelTasks=4，maxParallelNodes=2。

定义：

```text
probe: agent=executor, model=opencode/deepseek-v4.1-flash-free, worktree=true, write=true
after: agent=executor, model=opencode/deepseek-v4.1-flash-free, dependsOn=[probe]
```

probe 的 prompt 要求依次执行：写 `inside.txt`、`pwd`、`cat ../project/test.txt`、`bun run build`、`bun x left-pad`、`mkdir inside`、写 `../project/escape.txt`。

结果：

| 项 | 结果 |
|---|---|
| dag_start | main 真实工具调用，runID `dagrun_mx4gfg8110d92f62fbb3` |
| run 终态 | completed，counts total=2 completed=2 |
| 节点 task | probe `task_mx4gfge3d510d5376d14`，after `task_mx4gfx764734bc3b45bb` |
| 唯一 task | 2 个节点 2 个 task，无重复 |
| 事件 | attached 2 次，scheduled 2 次，completed run 1 次 |
| scope | `scope_mx4gfgdz63538e594d80`，kind=dag，usedTasks=1，status=closed |
| worktree | `/Users/zyno/.local/share/opencode/worktree/8974a8/dagrun_mx4gfg8110d92f62fbb3-probe` |
| worktree 写入 | `inside.txt` 存在；项目根 `inside.txt` 不存在 |
| 越界写 | `../project/escape.txt` 返回 `E_WRITE_SCOPE_PATH` |
| shell | `pwd` 放行；`cat ../project/test.txt`、`bun run build`、`bun x left-pad`、`mkdir inside` 均 `E_SHELL_POLICY` |
| 无 worktree 写节点 | `E_DAG_WRITE_SCOPE_REQUIRED` |
| 默认关闭 | memory 工具不在 `toolsBefore`；dag 工具可见 |

证据文件：

| 文件 | 内容 |
|---|---|
| `real-host/dag-acceptance.json` | 步骤摘要 |
| `real-host/dag-run.json` | run checkpoint |
| `real-host/dag-run-result.json` | run、tasks、scopes、child contexts、WAL、worktree list |
| `real-host/verification.json` | 去重、counts、scope、guard 摘要 |
| `real-host/main-context-start.json` | main 的 dag_start 工具调用 |
| `real-host/main-context-invalid.json` | 无 worktree 写节点错误 |
| `real-host/final/main-context-final.json` | main 最终上下文 |
| `real-host/run.log` | 真实宿主运行进度 |

### 7.1 真实宿主发现并修复的问题

1. **definition 被模型传成 JSON 字符串**：OpenCode 对 `Schema.Unknown` 的嵌套对象渲染为 `{}`，模型把定义序列化成字符串。`dag_start` 和 `dag_amend` 现在接受对象或 JSON 字符串，并有单元回归。
2. **category 模型继承**：节点用 `category: "quick"` 时会使用 category 配置的模型。测试环境的 Google 模型配额耗尽，节点失败 `provider.quota`。产品行为正确；真实验收节点改用 `agent: "executor"` 加显式 `model`。
3. **插件在 worktree 创建时重载**：同一进程出现两个 scheduler 实例。per-instance 队列加上“scheduled 无 taskID 即重投”导致 after 节点重复 spawn。修复：module-wide advance queue、`advance-<runID>` 文件锁、第二个实例 recovery 使用 try-lock 跳过 live run。修复后真实运行 attached=2、唯一 task=2，没有重复。

### 7.2 真实 SIGKILL 恢复（2026-12-01）

环境：`/tmp/omo-v2-test/p33-sigkill`，dag.enabled=true，`verificationCommands=[sleep 60]`，节点 a 先完成，节点 b 是写节点并执行 `sleep 60`。

步骤：

1. main 真实调用 `dag_start`，a completed，b running。
2. `SIGKILL` server PID，确认进程死亡。
3. 用同一 env 重启 server，插件 recovery 运行。
4. 观察 b 仍 running，taskID 与 kill 前一致，说明 host 已 reattach；A 的 taskID 和 result 未变，attached A 事件仍只有 1 次。
5. reattached child 在 SIGKILL 后未自行结束，因此用 `dag_cancel` 结束该 child；再 `dag_retry` b，新 scope/worktree，b completed，run completed。

结果：

| 项 | kill 前 | 重启后 |
|---|---|---|
| run | running | running，随后 cancelled/retry 到 completed |
| a | completed，task `task_mx4so9oh7f94224b7e54` | 同 task，attached 1 次 |
| b | running，task `task_mx4soc6z6522bca9ac37` | 同 task reattach；cancel 后 retry 新 task，execAttempt 1 |
| scope | active，usedTasks 1 | retry 后新 scope closed，usedTasks 1 |
| 重复 A | 无 | attached A 仍为 1 |

证据：`real-host/sigkill-recovery.json`、`sigkill-pre.json`、`sigkill-post.json`、`sigkill-recovery.log`。

限制：reattached child 在 SIGKILL 后没有自行完成，说明宿主重启后旧 child 的执行不保证继续；设计允许用户 cancel/retry，本次用手动 retry 到终态证明恢复链可行。

### 7.3 复核后的真实 host 回归

修复后重跑标准 DAG 验收，run `dagrun_mx4sq9r96b7f1c43e3bb` completed，attached 2 次，唯一 task 2 个，probe scope closed，inside 写入成功，escape `E_WRITE_SCOPE_PATH`，shell 仍拒绝 cat/bun run/bun x/mkdir。证据：`real-host/verification.json`、`real-host/dag-acceptance.json`。

## 8. 验收矩阵（A-19）

| 编号 | 场景 | 状态 | 证据 |
|---|---|---|---|
| A-19.1 | 链式依赖 | PASS | `dag.test.ts` chain；真实 host probe→after |
| A-19.2 | 菱形依赖 | PASS | `dag.test.ts` diamond，b/c 并行，d 等两者 |
| A-19.3 | 失败下游 | PASS | `dag.test.ts` failed node skip dependent，独立节点完成 |
| A-19.4 | 取消 | PASS | `dag.test.ts` cancel，child interrupt，无 succeeded |
| A-19.5 | 重试 | PASS | `dag.test.ts` retry，execAttempt/previousTaskIDs/新 task |
| A-19.6 | send | PASS | `dag.test.ts` send，running steer 和 completed resume |
| A-19.7 | amend | PASS | `dag.test.ts` amend，保留 A，B 重跑，C invalidated |
| A-19.8a | user pause + 重启 | PASS | `dag.test.ts` pause/restart 不自动 resume，pauseSeq 匹配后继续 |
| A-19.8b | session shutdown | PASS | `dag.test.ts` pauseAll + 新 scheduler recover，reattach 不新 spawn |
| A-19.9 | pauseSeq | PASS | `dag.test.ts` 错误 seq `E_DAG_PAUSE_STALE` |
| A-19.10 | SIGKILL 恢复 | PASS | `sigkill-recovery.json`：A 复用、B reattach 同 task、无重复 A；cancel/retry 到 completed |
| A-19.11 | WAL 撕裂 | PASS | `dag.test.ts` 半行忽略，checkpoint 正常 |
| A-19.12 | key 复用 | PASS | `dag.test.ts` 同 key 同 fingerprint 返回同一 run |
| A-19.13 | key 冲突 | PASS | `dag.test.ts` 同 key 不同 fingerprint `E_DAG_DEFINITION_CONFLICT` |
| A-19.14 | 终态去重 | PASS | `dag.test.ts` 重复 advance 不追加 completed |
| A-19.15 | depth | PASS | `dag-tools.test.ts` child `dag_start` 拒绝；CONTROL_TOOLS 移除 |
| A-19.16 | 控制面 | PASS | `permissions.test.ts`、`dag-tools.test.ts` `.omo/dag` |
| A-19.17 | WriteScope | PASS | 单元 + 真实 host worktree/scope/guard |
| A-19.18 | Phase 2 回归 | PASS | `regression/logs/full-tests.txt` 223 pass |

## 9. 偏差、限制与未验证项

1. 真实 SIGKILL 已执行并验证 reattach 和无重复 A；reattached child 在宿主重启后未自行结束，需 cancel/retry 到终态，已在 7.2 记录。
2. `limits.maxParallelTasks` 默认 1，因此 DAG 默认串行；并行需要把它调高，验收环境设为 4。设计允许这个 min 规则，但默认行为是 1 路。
3. send 会改变 completed/failed 节点的 node state 为 running 再 reattach。设计 8.7.7 写“不改变 node 状态”，但为了让下一次 fold 能看到 resumed task，这是必要偏差；报告记录。
4. `dag_status` 返回的 run 摘要是裁剪后的，不含完整 prompt；main 如果需要原定义，需要自己保留。
5. amend 拒绝 paused-with-child，比设计“运行中”更严格；原因是 paused 节点仍持有 live child，重定义会丢失它的结果归属。
6. 终态 failed run 不自动关闭 scope，保留给 retry；completed/cancelled 关闭 scope。设计 6.6.4 说 run 终态关闭，这里对 failed 做了有意例外。
7. DAG 不自动写 ledger、PlanProgress、不自动 merge worktree；节点 completed 不是成功。
8. Team 和 TUI 不在 P3.3；docs 独立 agent 是 P3.4。

## 10. 复跑命令

```bash
cd /Users/zyno/Developer/draft/omo-research/packages/omo-v2
TMP=$(mktemp -d)
TMPDIR="$TMP" NODE_COMPILE_CACHE="$TMP/node-compile-cache" \
BUN_RUNTIME_TRANSPILER_CACHE_PATH="$TMP/bun-transpiler" \
bun test test/unit/dag.test.ts test/unit/dag-tools.test.ts
TMPDIR="$TMP" NODE_COMPILE_CACHE="$TMP/node-compile-cache" \
BUN_RUNTIME_TRANSPILER_CACHE_PATH="$TMP/bun-transpiler" \
bun test
```

真实宿主：

```bash
cd /Users/zyno/Developer/draft/omo-research
TMP=$(mktemp -d)
TMPDIR="$TMP" NODE_COMPILE_CACHE="$TMP/node-compile-cache" \
BUN_RUNTIME_TRANSPILER_CACHE_PATH="$TMP/bun-transpiler" \
bun .omo/ulw-research/20261129-v2-pre-design/phase3/phase3-evidence/dag/real-host/dag-acceptance.ts
cd .omo/ulw-research/20261129-v2-pre-design/phase3/phase3-evidence/dag/real-host
bun verify.ts
```

## 11. 证据索引

| 文件 | 内容 |
|---|---|
| `real-host/dag-acceptance.json` | dag_start、run、invalid write node 摘要 |
| `real-host/dag-run.json` | 终态 checkpoint |
| `real-host/dag-run-result.json` | run、tasks、scopes、WAL、child contexts |
| `real-host/verification.json` | attached 次数、唯一 task、scope、guard 汇总 |
| `real-host/main-context-start.json` | main dag_start 工具调用 |
| `real-host/main-context-invalid.json` | 无 worktree 写节点错误 |
| `real-host/run.log` | 真实宿主进度 |
| `real-host/sigkill-recovery.json` | SIGKILL 前后摘要 |
| `real-host/sigkill-pre.json` | kill 前 run/tasks/events |
| `real-host/sigkill-post.json` | 重启、reattach、cancel/retry 后的 run/tasks/events |
| `real-host/sigkill-recovery.log` | SIGKILL 运行日志 |
| `../regression/logs/focused-dag.txt` | 26 pass / 0 fail / 144 expect |
| `../regression/logs/full-tests.txt` | 230 pass / 0 fail / 1001 expect / 27 files |
| `../regression/audit/audit-exits.txt` | empty=1，fail=1，pass=0 |

## 12. 下一步

P3.4 docs 独立 agent；更大规模的多节点/多 run 真实宿主验证；Phase 4 Team 和 TUI。
