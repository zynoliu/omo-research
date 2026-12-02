# Phase 2 接手说明

## 1. 当前状态

Phase 1 walking skeleton 已验收通过，Phase 2 可以开启。

- 最终复审报告：`phase1-final-review-report.md`
- 设计基线：`opencode-v2-design-1.0.md` 和 `.html`，Revision 1.1
- Phase 1 报告：`.omo/ulw-research/20261129-v2-pre-design/phase1/phase1-report.md`
- Phase 1 delta：`.omo/ulw-research/20261129-v2-pre-design/phase1/phase1-delta.md`
- Phase 1 最终单测：`.omo/ulw-research/20261129-v2-pre-design/phase1/phase1-evidence/review-fix/final-unit-tests.txt`
- Phase 1 leaf symlink 复验：`.omo/ulw-research/20261129-v2-pre-design/phase1/phase1-evidence/review-fix/final-leaf/`
- 当前代码：`packages/omo-v2`
- 当前测试：**91 pass / 0 fail / 258 expect，9 个文件**

Phase 1 已冻结、不能回退的边界：

1. 一个可见 primary，只有 main；plan 是 main 的模式。
2. 执行走 2A，main execute 加 boulder 加 idle 续跑。
3. 默认 task adapter 是 `SessionTaskAdapter`，公开 `session.create({parentID})` 加 `prompt(resume:true)`。
4. 回执来源是 child `session.execution.succeeded/failed/interrupted`，结果从 `session.context` 读。
5. 批准权威是项目内 `.omo/approvals`，`ctx.storage` 只做项目前缀缓存。
6. 内置 `subagent` 不可见，并 hard deny；只能走 `task`。
7. 控制面 `.omo/tasks/approvals/boulder/ledger/state/locks/quick/artifacts/notepads/logs` 对模型文件工具 deny。
8. 控制面路径必须做 symlink 逐段 canonicalization；目标不存在的 leaf symlink 也必须解析。
9. main 在 main/plan/execute 默认 edit deny；只有 `/quick` 通过 QuickRecord 和声明文件放行。
10. shell 使用 argv 级策略，拒绝 `git branch` 写参数、`sed w/W`、`git diff --ext-diff/--textconv/--paginate`、解释器和重定向。

## 2. 这个会话的目标

做 Phase 2，production reliability，不是 Phase 3。

Phase 2 范围：

- TaskRecord 终态 `succeeded/failed`，补 A-09 缺口。
- `/quick` 声明阶段拒绝控制面 alias。
- worktree 隔离。
- 五道门完整化，重点是 Phase 1 没做的 manual QA 和 adversarial QA。
- 受限 gate replay。
- `plan-consultant`、`plan-reviewer`、`code-reviewer`、`qa`、`gate` 角色。
- 完整崩溃恢复对账。
- observability。
- envHash shell recorder。
- 计划访谈 UI。

不做：

- team、DAG、memory。
- 第二个编排 agent 或 todo-runner 默认化。
- 完整 Phase 3 的团队邮箱、DAG WAL、长期记忆。
- 修改宿主循环。
- 在 Phase 2 开始前重做 Phase 1 架构评审。

Phase 2 的第一目标不是“功能更多”，而是“完成声明更可信”。任何一项如果只能靠模型自述通过，都还没有达到 Phase 2。

## 3. 开工前必读

按顺序读：

1. `phase1-final-review-report.md`
2. `opencode-v2-design-1.0.md`
   - 第 10.3、10.4 节：Phase 2 成功指标和发布范围
   - 第 15.3、15.4 节：Plan 执行状态和 gate
   - 第 19.2、19.4 节：shell、路径和威胁模型
   - 第 31 节：激活扫描和对账表
   - 第 38.4 节：五道门
   - 第 39.3 节：Task 通知和终态
   - 第 41.5 节：gate replay
   - 第 49.1 节：Phase 2 范围
   - 第 50 节：A-15、A-16、A-17、A-24
   - 第 51.1 节：风险
3. `.omo/ulw-research/20261129-v2-pre-design/phase1/phase1-report.md`
4. `.omo/ulw-research/20261129-v2-pre-design/phase1/phase1-delta.md`
5. `phase1-evidence/review-fix/final-leaf/`、`recheck-audit/`、`recheck-probes.txt`
6. `packages/omo-v2/README.md`、`docs/*.md`
7. 本地 skill `opencode-v2-plugin-spike`，按它的隔离配置启动宿主

读完后用不超过 10 行复述：

- Phase 1 是 PASS，不是 CONDITIONAL。
- 当前无 P0；A-09 和 quick 声明是 Phase 2 收尾项。
- 默认 adapter、批准权威、控制面边界和 symlink 修复不能回退。
- Phase 2 做 worktree、五道门、gate replay、review/QA、恢复、observability。
- Phase 2 不做 team、DAG、memory。

复述完直接建 todo，不要重新做 Phase 1 评审。

## 4. 第一个里程碑

先做 **W0 基线 + W1 Task 终态 + W2 quick 声明**，不要先做 worktree。

### W0 基线

- 复跑 `bun test`，必须保持 91 pass 以上。
- 复跑 leaf symlink 真实宿主回归：`linkfile -> .omo/tasks/pwn.json`，写 `linkfile` 必须 `E_PERMISSION_DENIED`，文件不存在。
- 复跑 no-false-success 正反例：空 ledger、FAIL ledger 必须 exit 1；同 plan/item 的 PASS ledger exit 0。
- 记录当前最终 e2e 和 Phase 1 证据路径。

### W1 TaskRecord 终态

设计依据：39.3。

当前缺口：

- child 结束后 TaskStore 只到 `waiting`。
- 没有 main 验证后写 `succeeded/failed` 的入口。
- 单测里的 `store.transition(..., "succeeded")` 不代表真实生命周期。

要求：

- 增加 main-only 的终态入口，建议显式 `task_complete`/`task_fail`，或在受控工具中完成，不允许 child 自己写终态。
- `succeeded` 必须绑定同 task 的 PASS 证据，artifact 非空、命令 exitCode 全 0。
- `failed` 必须保留错误和 attempt，不覆盖历史。
- `waiting` 保留为 main 复核状态，不自动成功。
- `no-false-success` 检查 `succeeded` 的 result、证据和 replay。
- cancel、late event、duplicate notification、resume 的既有单测不能回退。

验收：

1. 真实 executor 完成后，main 验证并写 `succeeded`。
2. 失败任务写 `failed`，不是 waiting 假完成。
3. `test/no-false-success` 能拒绝 succeeded without evidence。
4. TaskRecord replay 通过。

### W2 Quick 声明层

当前 `/quick --files linkfile` 会在声明阶段接受控制面 alias，实际写入被 write hook 拒绝。写入边界是对的，但和 `docs/commands.md` 的 `E_CONFIG_INVALID` 文案不一致。

要求：

- `/quick` 解析 `--files` 时对 canonical control target 直接返回 `E_CONFIG_INVALID`。
- 保留 `tool.execute.before` 的 canonical 拒绝作为第二层防线。
- 补命令层测试和真实宿主回归。
- 不改变声明的正常文件路径语义。

## 5. Phase 2 工作流

### W3 Worktree 隔离

设计依据：49.1、A-15、51.1 的 worktree 风险。

先做 spike，不先开并行：

1. 验证宿主 `session.create` 能否把 child 的 `location.directory` 指向 worktree。
2. 验证 executor 的 shell、write、read 都在 worktree。
3. 验证 main 的验证路径能读 worktree，但控制面仍在主项目 `.omo`。
4. 验证 worktree 的 base commit、dirty 状态、未跟踪文件、merge、清理。

要求：

- 每个任务声明自己的 worktree，boulder/task 记录 `worktree`。
- dirty worktree 不自动删除；保留 diff、status 和未跟踪文件，等用户决定。
- 合并前必须经过 review 和 gate。
- 清理必须有 receipt，不跟随 symlink。
- 并行数在 spike 通过前保持 1。

验收：

- 两个任务写同一文件不互相污染。
- merge 后主项目得到预期改动。
- dirty worktree 保留。
- 清理 receipt 完整。

### W4 五道门

设计依据：38.4、41.5、A-16、A-24。

Phase 1 已做门 1 计划重读、门 2 自动验证、门 5 清理回执。Phase 2 补：

- 门 3 Manual QA：真实 surface 跑一遍，截图、日志或 API 响应。
- 门 4 Adversarial QA：反例、边界、回滚，记录复现。
- Gate replay：只接受 ledger 中已有的 argv，不接受模型临时构造命令；clean replay worktree；默认无网络；捕获输出和退出码；追加 replay 记录。
- Gate reviewer 只读，不写产品代码，不用通用 shell。

验收：

- A-16 的每一项都有 PASS/FAIL 和证据。
- A-24 能独立复现 ledger 命令。
- 临时命令、网络、写产品代码被拒。
- gate replay 失败不会把 ledger PASS 保留成成功。

### W5 Review 与角色

设计依据：41.1、41.5、49.1、A-17。

要接入：

- `plan-consultant`：只读，查缺口和风险，不 spawn。
- `plan-reviewer`：one-shot，只读，输出 OKAY/REJECT。
- `code-reviewer`：报告和 artifact，不改产品代码。
- `qa`：受限执行和 browser/test，不改产品代码。
- `gate`：只走 gate replay。

同时修 Phase 1 遗留：

- `/review` 当前权限沿用 plan 的 planDir 写权限，不是完整只读。Phase 2 要改为真正只读，并输出报告 artifact。
- reviewer 不能继承 execute 的写权限。
- 所有角色仍使用 main-only 控制工具规则和深度 1。

验收：

- `/review` 不改产品代码，报告落盘。
- code review 有 diff 或明确目标。
- plan consultant 不写最终计划。
- plan reviewer 只读且 one-shot。
- QA 和 gate 的 evidence 能被 main 读取。

### W6 Recovery

设计依据：31。

当前 Phase 1 是 minimal recovery。Phase 2 补完整对账：

- running/waiting/spawning 全状态扫描。
- child 缺失、outcome succeeded、outcome failed、busy、idle 的矩阵。
- reverse orphan：有 child、无 TaskRecord 时创建 orphan 记录。
- worktree 快照和 dirty 保留。
- 旧 bootEpoch boulder 和 stale lease 只标 resumeRequired，不自动续跑。
- 恢复动作写 recovery summary 和事件。
- 不自动重跑、不自动批准、不自动把 running 当成功。

验收：

- 真实 kill 后重启，任务不会被标成功。
- missing child 标 lost 或 waiting，按矩阵。
- 不重复 spawn。
- orphan worktree 不自动删除。

### W7 Observability

设计依据：44。

- 日志字段：时间、level、sessionID、taskID、agent、category、tool、event、status、duration、tokens、errorCode。
- 事件：task、plan、boulder、mode、permission、goal、recovery。
- RPC：status、tasks、task、plan、boulder、mode。
- secret 脱敏：API key、Authorization、env 值、prompt 内容不落日志。
- 不默认遥测。

### W8 计划访谈 UI

设计依据：35.2.1、49.1。

- `/plan` 访谈问题表单。
- 目标、非目标、约束、现行状态、方案、验收、风险。
- 计划写入 `.omo/plans`，planHash 稳定。
- 不在 UI 中绕过 plan gate。

## 6. Phase 2 退出标准

1. A-09 终态：真实任务可由 main 写 `succeeded/failed`，证据绑定和 replay 通过。
2. A-15 worktree：隔离、merge、dirty 保留、清理 receipt 全部通过。
3. A-16 五道门：1 到 5 全有证据，门 3 和 4 不是模型自述。
4. A-24 gate replay：独立 worktree 复现 ledger argv，临时命令和网络被拒。
5. A-17 review：`/review` 只读，报告和 artifact 落盘。
6. Recovery：完整对账矩阵通过，不假成功，不重复 spawn。
7. Observability：日志、事件、RPC 可用且脱敏。
8. Phase 1 回归：91+ 单测通过；leaf symlink、no-false-success、category、artifact、shell、main edit deny 全部保持。
9. Quick 声明层：控制面 alias 返回 `E_CONFIG_INVALID`。
10. 文档和 smoke test 更新。

## 7. 证据与报告

统一放在：

`.omo/ulw-research/20261129-v2-pre-design/phase2/`

至少产出：

- `phase2-report.md`
- `phase2-evidence/`
- `phase2-delta.md`

报告格式：

```md
# Phase 2 Report

## 结论
PASS / CONDITIONAL / FAIL

## Workstream 状态
| Workstream | 状态 | 证据 | 说明 |

## 验收
| 验收项 | 状态 | 证据 |

## 与 1.1 的差异
## 未验证项
## 下一步
```

每完成一个 workstream，立刻写证据和结论，不要最后补。真实宿主证据优先于单测。

## 8. 约束

- 不自动创建 git commit；先交付报告和证据。
- 不修改用户真实配置、真实 session、真实项目；使用隔离 `OPENCODE_CONFIG_DIR` 和临时项目。
- 不把 Phase 1 测试探针带进生产工具面。
- 不把 `BuiltinSubagentAdapter` 当默认；默认是 `SessionTaskAdapter`。
- 不把 `session.synthetic` 当回执信号。
- 不把 `ctx.storage` 当项目作用域。
- 不引入 team、DAG、memory。
- 不为通过 worktree 测试而放宽 symlink、控制面或 shell 边界。
- 不删除 dirty worktree。
- 不把 gate replay 做成通用 shell。
- 不把 failed/cancelled/lost 自动改成 succeeded。

## 9. 停止规则

- worktree 与 child session 隔离无法成立：停止，写阻塞报告。
- gate replay 不能独立复现 ledger argv：停止，不要用模型自述代替。
- Task 终态无法绑定 evidence：停止，不要放行 succeeded。
- 任何 Phase 1 边界回退：停止，先修回归。
- 任何控制面 symlink、shell、category allow 绕过：停止。
- 不要拿 fixture 能跑当 Phase 2 完成。

## 10. 第一件事

读完材料后，先输出：

1. 10 行以内的现状复述。
2. W0、W1、W2 的 todo。
3. 隔离环境、worktree spike 方案和证据目录。
4. 第一条测试：复跑 91 测试、leaf symlink、no-false-success 正反例。

然后直接开始 W0，不要先铺 worktree 或 reviewer 功能。
