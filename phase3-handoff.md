# Phase 3 接手说明

## 0. 一句话

**Phase 3 已完成：P3.1 WriteScope、P3.2 Memory、P3.3 DAG、P3.4 Docs 均为 PASS with limitations；Team 和 TUI 计划/ledger/artifact 视图按 scope lock 留在 Phase 4。**

> 2026-12-01 范围锁定：Team 和 TUI 计划/ledger/artifact 视图推迟到 Phase 4；Phase 3 只保留 WriteScope、DAG、Memory、Docs 和回归。

> 2026-12-01 收尾：P3.2/P3.3 复审一度定为 CONDITIONAL；六项代码缺陷修复并补齐第二 session、真实 reflection、真实 SIGKILL 和真实 host 回归后，复审通过为 PASS with limitations。不要再修改已验收的 P3.1/P3.2/P3.3 代码。

这一阶段的第一原则仍然是：**不要用模型自述代替真实证据**。Phase 3 的每个能力必须能落到真实宿主、真实文件状态、可重放测试和明确失败路径。

## 1. 当前基线

### 1.1 Phase 3 收尾状态（2026-12-01）

| 工作流 | 状态 | 收尾说明 |
|---|---|---|
| P3.1 WriteScope | PASS with limitations | 174 pass 基线；admission seam、三层守卫、A-WS.1..12 已验收；P3.2 只扩展 `kind: "memory"` 的 worktree 认可，DAG 仍只认 host worktree |
| P3.2 Memory | PASS with limitations | 28 专项 pass；真实 host 写入、第二 session 召回、真实 reflection merge、secret 拒绝；scope=none、reflection 失败 scope、scope mirror、中文召回已修复 |
| P3.3 DAG | PASS with limitations | 26 专项 pass；真实 host dag_start、写节点 admission、worktree guard、shell 限制；真实 SIGKILL reattach、无重复 A |
| P3.4 Docs | PASS with limitations | docs subagent、docs-only 写权限、worktree 强制、shell verify；真实 host 写 docs 成功，源码/控制面拒绝；D-01 PASS ledger、task_complete、五门、reviewer、host worktree_merge 闭环完成 |
| Team / TUI 视图 | Phase 4 | 不进入 Phase 3 验收 |

- 目标包：`packages/omo-v2`
- 宿主：OpenCode `2.4.2`
- 运行时：Bun `1.4.4`，macOS arm64
- 设计基线：`opencode-v2-design-1.0.md`，Revision 1.1；Phase 3 设计：`.omo/ulw-research/20261129-v2-pre-design/phase3/phase3-design.md`，评审副本 `packages/omo-v2/docs/phase3/phase3-design.md`
- 当前测试：**239 pass / 0 fail / 1046 expect / 28 files**
  - memory 专项：28 pass / 119 expect / 3 files
  - DAG 专项：26 pass / 144 expect / 2 files
  - docs 专项：8 pass / 40 expect / 1 file
- no-false-success 三态：empty=1，fail=1，pass=0
  - 证据：`.omo/ulw-research/20261129-v2-pre-design/phase3/phase3-evidence/regression/audit-p34/audit-exits.txt`
- Phase 3 报告：`phase3-report.md`
- Phase 3 证据：`.omo/ulw-research/20261129-v2-pre-design/phase3/phase3-evidence/`
- 已提交：
  - `5367dfd` feat(omo-v2): land the phase 3 memory and DAG subsystems
  - `3cab53a` docs: record the phase 3 handoff and report
  - `32a6e98` fix(omo-v2): close amended write scopes and guard facts finalization
  - `5eec12f` fix(omo-v2): close the phase 3 acceptance blockers

### 1.2 Phase 2 历史基线

Phase 2 已完成并通过复审。以下为进入 Phase 3 时的基线，保留作历史对照：

- Phase 2 最终报告：`phase2-report.md`
- Phase 2 最终复审：`phase2-recheck-report.md`
- Phase 2 基线测试：146 pass / 0 fail / 537 expect / 19 files
- Phase 2 关键证据：
  - 最终 merge receipt：`.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/review-recheck-8/final-merge-receipt/result.json`
  - QA browser 宿主工具面：`.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/review-recheck-8/qa-browser-host/result.json`
  - W8 真实 TUI：`.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/review-recheck-8/tui-real/`

Phase 2 已关闭的安全和证据合同：

- gate replay 只执行 ledger 中已记录的 argv，拒绝恶意 argv 和网络。
- 五道门、worktree、cleanup、review report 有真实证据和绑定。
- PASS ledger 的命令必须带 `envHash`、`receiptID`、`outputSha256`，receipt 路径、identity、exitCode、timedOut 都校验。
- 旧式或手工写入的无 receipt ledger 会在终态和 replay 检查中被拒。
- reviewer 子会话按 agent allow/deny 过滤，`execute` 不再暴露。
- QA 的 `qa_browser` 已进入真实宿主 `toolsBefore`/`toolsAfter`。
- `/plan-form` 已在真实 OpenCode 2.4.2 TUI 打开并提交七问。

已知的限制，不阻塞 Phase 3 启动，但不要把它们说成已验证：

- Phase 2 的最终 merge receipt 证据通过 `registerTools` 直接调用 `worktree_merge` handler，session、git worktree、receipt、gate、replay 和 merge 都是真实的，但不是 host tool dispatch。
- `review-recheck-8` 的 QA 模型对话因 provider 配额没有复跑；`qa_browser` 的宿主暴露和 WebKit handler 分别有证据。
- `review-recheck-8` 的角色 presence 运行也因配额失败，不能替代先前已通过的角色真实运行证据。
- `final-merge-receipt/error.txt` 是较早一次失败尝试留下的，后续 `result.json` 已通过；新会话不要用旧 `error.txt` 反推当前失败。
- Phase 2 证据目录仍在 `.omo/` 下，该目录被仓库 `.gitignore` 忽略；phase2 报告和 handoff 是提交内的可读摘要。

### 1.3 P2 遗留项（带入 Phase 3 并在收尾时确认）

| P2 遗留项 | 影响 | Phase 3 收尾状态 |
|---|---|---|
| 最终 merge receipt 是直接 handler 证据，不是 host tool dispatch | P2 的 merge 结论仍是真实 session/git/receipt，但不是工具调用路径 | 保留为 P2 证据限制；P3 DAG 已用真实 host tool dispatch 覆盖 `dag_start`，不把 P2 merge 改写成 dispatch |
| QA 模型对话因 provider 配额未复跑 | qa_browser 只有宿主暴露和 WebKit handler 证据，没有模型自发调用 | 保留；P3 memory/DAG 真实验收改用可用 free 模型，provider 配额仍是环境风险 |
| roles-presence 模型对话因配额失败 | 角色 presence 证据沿用先前真实运行 | 保留；P3 没有新增角色 roster |
| `final-merge-receipt/error.txt` 是旧失败尝试 | 容易误读当前状态 | 保留并在 P2/P3 报告中标注忽略 |
| P2 证据目录被 gitignore | 外部读者只能看提交内报告 | P3 把完整设计、memory/DAG 报告复制到 `packages/omo-v2/docs/phase3/`，真实 host 原始 JSON 仍留在 `.omo/` |
| Phase 2 的 plan/quick gate、worktree、ledger、gate、recovery 边界 | 任何回退都是 P3 停止条件 | 未回退；P3 全量 239 pass，P2 相关测试保持通过 |

## 2. Phase 3 目标

设计 10.3、10.4、49.2 的目标：

> Phase 3: WriteScope、DAG、memory、docs 按 Native 语义可用。

具体范围：

- **WriteScope**：per-worktree 写入授权，DAG/memory 不借用 plan gate；每个写节点绑定 host worktree。
- **DAG**：WAL、checkpoint、依赖前沿、暂停恢复，接入 mass-ulw 场景。
- **memory**：git-backed、facts/reflection/dream、召回、跨会话可用。
- **docs 独立 agent**：只有在 writing category 加 executor 不足以完成文档工作时才新增。
- **Phase 4**：Team 和 TUI 计划/ledger/artifact 视图，不进入 Phase 3 验收。

Phase 3 不是：

- 第二个编排 agent。
- 把 Team/TUI 当作 Phase 3 必需项。
- 把非计划写入强行塞进 plan gate。
- 修改宿主循环。
- 重写 Phase 1/2 的任务状态机、权限、证据和 gate。
- 默认开启长期记忆或遥测。
- 为了通过 DAG/memory 测试而放宽 symlink、控制面、shell 或 receipt 边界。
- 未设计先写大量代码。

设计文档特别说明：DAG/memory 是子系统范围，不是角色行；Team 是 Phase 4 的协作层。

## 3. 开工前必读

按顺序读：

1. `phase2-recheck-report.md`
2. `phase2-report.md`
3. `phase2-handoff.md`，作为 Phase 2 边界和错误教训
4. `opencode-v2-design-1.0.md`
   - 10.3、10.4：Phase 2/3 成功指标和发布范围
   - 15.2、15.3、15.4：任务、计划执行和 plan gate
   - 31：恢复与对账
   - 38：boulder、notepad、ledger、五道门、continuation
   - 39：task spawn、控制面、通知、恢复、深度、证据
   - 41：工具与权限策略
   - 44：observability、RPC、TUI
   - 49.2：Phase 3 范围
   - 50：A-18、A-19、A-20
   - 51.1、51.2：风险和开放问题
5. `packages/omo-v2/README.md`、`packages/omo-v2/docs/commands.md`、`configuration.md`、`smoke-test.md`
6. Phase 2 证据目录：
   - `.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/review-recheck-8/`
   - `.omo/ulw-research/20261129-v2-pre-design/phase2/phase2-evidence/review-recheck-9/`
7. 本地 skill `opencode-v2-plugin-spike`，按隔离配置启动宿主

读完后用不超过 12 行复述：

- Phase 2 是 PASS，不再重做 Phase 1/2。
- 当前有 146 个测试和 no-false-success 三态审计。
- 下一阶段是 WriteScope、DAG、memory、docs；Team/TUI 推迟到 Phase 4，不是第二个 main。
- Phase 1/2 的批准、控制面、权限、ledger、worktree、gate 边界不能回退。
- Phase 3 先做设计合同，再写代码。

复述完直接建 Phase 3 todo，不要先写实现。

## 4. 不能回退的边界

这些是 Phase 1/2 已锁定的事实，Phase 3 只能扩展，不能悄悄改变：

1. 一个可见 primary，只有 `main`；plan 是 main 的模式。
2. 执行仍走 main execute 加 boulder 加 idle continuation。
3. 默认 task adapter 是 `SessionTaskAdapter`，通过公开 child session 和 prompt/resume 工作。
4. TaskRecord 仍由 main 控制终态；child 成功只到 `waiting`。
5. `succeeded` 必须绑定同 task 的 PASS ledger、artifact summary 和 replayable command。
6. 批准权威仍是项目内 `.omo/approvals`，不是 session metadata、frontmatter 或 `ctx.storage`。
7. 控制面 `.omo/tasks/approvals/boulder/ledger/state/locks/quick/artifacts/notepads/logs` 对模型文件工具 deny。
8. 控制面路径必须逐段 canonicalize，包含目标不存在的 leaf symlink。
9. main 在 main/plan/execute 默认 edit deny；只有 `/quick` 通过 QuickRecord 和声明文件放行。
10. shell 使用 argv 级策略，拒绝解释器、重定向、破坏性参数和路径逃逸。
11. worktree 的 dirty 状态必须保留，不能自动删除。
12. `gate_replay` 不是通用 shell，只重放 ledger 已有 argv，默认禁网。
13. reviewer 子会话按 agent tool allow/deny 过滤，不能通过 `execute` 拿到未授权工具面。
14. PASS command 必须有有效 `command_record` receipt、`envHash` 和 `outputSha256`。
15. Phase 2 的测试基线是 146 pass；Phase 3 的新测试可以增加，但不能让既有测试低于 146 pass。任何回退都是 Phase 3 的停止条件。

## 5. Phase 3 的设计先决条件

设计文档 49.2 只给了子系统名称，没有足够细的 WriteScope/DAG/memory 数据模型、存储、接口和失败语义。

Phase 3 第一步必须写 `phase3-design.md`，至少包含：

- PRD、用户故事、非目标。
- 数据模型和关系。
- 文件与存储布局，原子写、锁、保留和清理。
- 命令、工具、RPC、事件契约。
- 状态机，包含非法转移、重试、取消和崩溃恢复。
- 权限与隐私边界。
- 与 Phase 1/2 的兼容性。
- 依赖顺序和迁移策略。
- 验收矩阵，至少覆盖 WriteScope、A-19 DAG、A-20 Memory；A-18 Team 留 Phase 4。
- 每个工作流的失败路径和停止条件。

设计文档不能只有目录或摘要。用户明确要求过完整的架构、数据/存储设计和详细细节，Phase 3 必须按这个标准交付。

在用户评审并接受设计前，只能做只读调研、fixture 和 spike，不写正式子系统实现。

### 必须先回答的设计问题

#### Team（Phase 4，暂不实现）

- team lead 是 main 本身，还是一个新的 team 角色？
- team member 的生命周期是否复用 TaskRecord，还是新增 TeamMember 状态机？
- 当前 task depth 是 1，team 是否允许 depth 2？如果允许，如何防止第二个编排入口和无限递归？
- 邮箱消息如何持久化、去重、确认和删除？
- team 成员失败、取消、重启后如何恢复？
- team 是否必须显式创建，还是 `/team` 命令触发？
- 团队状态写 `.omo/team/` 还是复用 `.omo/tasks/`？

这些问题不阻塞 Phase 3。

#### DAG

- DAG 节点是 TaskRecord 的视图，还是独立实体？
- DAG 与 boulder、PlanProgress、worktree 的关系是什么？
- WAL 记录的边界是什么，哪些状态可以重放？
- checkpoint 什么时候写，如何避免半写？
- 依赖前沿如何执行，失败节点是否阻塞下游？
- 暂停、恢复、取消、重试和人工干预如何表达？
- mass-ulw 如何映射到 DAG，是否保留手工 plan 入口？
- 如何保证同一节点不重复 spawn、不重复成功？

#### Memory

- 存储根是全局、项目还是两者分层？
- facts、reflection、dream 的写入触发器和权限是什么？
- 召回是显式工具、自动 context injection，还是两者都有？
- 如何避免 prompt、secret、源码大块内容落盘？
- 如何做删除、过期、冲突和人工纠正？
- memory 默认关闭还是显式启用？设计 9 要求隐私优先。
- 跨设备同步是否在 Phase 3 范围？如果不是，明确写入非目标。

#### Docs 与 TUI

- docs 独立 agent 是否真的需要，还是 writing category 加 executor 足够？
- TUI 计划视图、ledger 视图、artifact 浏览分别读哪些数据源？
- 是否复用 `src/tui.ts` 的入口和现有 `packages/omo-v2` package export？
- TUI 只能读，还是允许执行操作？任何写操作必须经过现有命令和权限层。

TUI 问题留到 Phase 4，Phase 3 只保留 `/plan-form`。

## 6. 工作流

### P3.0 基线与设计锁定

目标：确认 Phase 2 基线，产出完整 Phase 3 设计，不写正式实现。

要求：

- 复跑 `bun test`，必须 146 pass 以上。
- 复跑 no-false-success 三态审计。
- 重新核对 Phase 2 关键证据路径。
- 写 `phase3-design.md`。
- 写 `phase3-delta.md`，列出与 1.1 的差异和开放问题。
- 向用户提交设计评审，接受或修正后再进入 P3.1。

输出：

```text
.omo/ulw-research/20261129-v2-pre-design/phase3/
  phase3-design.md
  phase3-delta.md
  phase3-evidence/
```

### P3.1 WriteScope

范围：

- per-worktree WriteScope：每个 DAG 写节点、每个 memory reflection 一个 host worktree 和一个 scope。
- 绑定 run、node、parent session、项目根、worktree、TTL、maxTasks；不做任意 allowedRoots 子路径 ACL。
- 只允许 main 创建，子会话不能创建或扩大。
- 过期、撤销、跨项目、worktree 越界、shell 逃逸拒绝。
- 运行时由 child permissions、tool.execute.before 和 worktree-rooted shell guard 三层约束。

验收：

- 无 worktree 或 scope 的写节点拒绝。
- 有效 worktree scope 放行，worktree 外写入拒绝。
- plan 任务仍走 `/approve` 或 `/quick`，scope 不能绕过。
- 新增测试和 Phase 2 回归全部通过。

### P3.2 Memory

范围：

- git-backed 存储。
- facts、reflection、dream。
- 召回、作用域、删除和过期。
- 隐私、secret 脱敏和用户控制。
- reflection 写入绑定 memory WriteScope。

验收：

- A-20：写入和召回跨会话可用，文件可追溯。
- memory 默认关闭或显式启用，不能静默上传。
- prompt、secret、完整源码大块内容不进入 memory。
- 冲突、删除和人工纠正有路径。
- 不破坏 Phase 2 的权限和日志脱敏。

### P3.3 DAG

范围：

- DAG 节点、依赖、前沿。
- WAL、checkpoint、恢复。
- 暂停、恢复、取消、重试。
- 写节点必须绑定 DAG WriteScope。
- 与 boulder、PlanProgress、TaskRecord、worktree 的映射。
- mass-ulw 场景。

验收：

- A-19：依赖、WAL、恢复有真实状态证据。
- 进程崩溃后可从 checkpoint 继续，不重复成功。
- 失败节点的下游行为明确，不能静默跳过。
- session shutdown 只停 admission，保留 child；user_stop 保留 child，不自动恢复。
- 不引入第二个 main，不修改宿主循环。

### P3.4 Docs

范围：

- docs 独立 agent，仅在设计确认 writing category 加 executor 不足时新增。
- docs 只写文档路径。

验收：

- docs agent 只写文档，不写产品代码。
- 不影响 Phase 2 命令和只读边界。
- 有真实任务和产物证据，不能只写“已实现”。

### Phase 4 candidates

- Team：mailbox、task board、member lifecycle、team recovery。
- TUI：计划、ledger、artifact 视图；先做 2.4.2 route/slot/dialog spike。

## 7. 推荐顺序

1. P3.0 基线、完整设计、用户评审。
2. WriteScope，先建立非计划写入边界。
3. Memory，建立隐私、存储和召回边界。
4. DAG，复用 WriteScope 和 Phase 2 的存储/恢复经验。
5. Docs，最后接入真实文档任务。
6. 全量回归和 Phase 3 报告。

Team 和 TUI 不在 Phase 3；如果用户以后要求，作为 Phase 4。一次只打开一个会改变状态机的子系统。

## 8. Phase 3 退出标准

1. WriteScope 绑定、过期、撤销和 worktree 越界负例通过。
2. A-19 DAG 依赖、WAL、checkpoint、暂停恢复通过。
3. A-20 Memory 写入、召回、删除和隐私通过。
4. DAG/Memory 不引入第二个 primary，不绕过现有权限。
5. Phase 2 回归保持 146 pass 以上；no-false-success 三态通过。
6. Phase 2 的 worktree、gate、ledger、review、recovery、TUI 证据不回退。
7. 文档、命令、配置、smoke test 和故障排查同步更新。
8. Phase 3 报告和证据可独立复现。
9. 没有把 fixture 跑通当成完整功能。
10. 没有遗留 P0；P1 必须明确记录并被用户接受。
11. Team 和 TUI 在 Phase 3 报告中明确标为 Phase 4，不宣称已完成。

### 8.1 收尾判定（2026-12-01）

| # | 退出标准 | 状态 | 证据 |
|---|---|---|---|
| 1 | WriteScope 绑定、过期、撤销、worktree 越界负例 | PASS | P3.1 174 pass 基线；P3.2 memory scope 测试；P3.3 真实 host scope/worktree |
| 2 | A-19 DAG 依赖、WAL、checkpoint、暂停恢复 | PASS | `dag.test.ts` 26 专项；真实 host dag_start/admission；真实 SIGKILL reattach |
| 3 | A-20 Memory 写入、召回、删除、隐私 | PASS | 28 专项；真实 host create/search/read/secret；第二 session；真实 reflection |
| 4 | 不引入第二个 primary，不绕过权限 | PASS | 一个 main；CONTROL_TOOLS/child permissions/control plane 测试 |
| 5 | Phase 2 回归 ≥146 pass；no-false-success 三态 | PASS | 239 pass；empty=1，fail=1，pass=0 |
| 6 | Phase 2 worktree/gate/ledger/review/recovery/TUI 不回退 | PASS | 全量 239 pass；P2 相关测试保持 |
| 7 | 文档、命令、配置、smoke test 同步 | PASS | README、commands、configuration 已更新；smoke test 新增 docs 与 memory/DAG 章节 |
| 8 | 报告和证据可独立复现 | PASS | `phase3-report.md`、memory/DAG 报告、real-host 脚本和 JSON |
| 9 | 不把 fixture 当完整功能 | PASS | PARTIAL 项在报告和 handoff 中显式列出 |
| 10 | 无遗留 P0；P1 记录并被接受 | PASS | 六项复核缺陷 CLOSED；剩余为环境/功能限制，见 1.3 和报告 |
| 11 | Team/TUI 标为 Phase 4 | PASS | `phase3-report.md`、设计第 7/11 章 |

## 9. 证据和报告

统一目录：

```text
.omo/ulw-research/20261129-v2-pre-design/phase3/
```

每个工作流至少产出：

```text
phase3/
  phase3-design.md
  phase3-delta.md
  phase3-report.md
  phase3-evidence/
    write-scope/
    dag/
    memory/
    docs/
```

报告格式：

```md
# Phase 3 Report

## 结论
PASS / CONDITIONAL / FAIL

## 基线与范围
## Workstream 状态
| Workstream | 状态 | 证据 | 说明 |

## 验收
| 验收项 | 状态 | 证据 |

## 与 1.1 的差异
## 未验证项
## 下一步
```

每个 workstream 完成时立刻写证据和结论，不要最后补。真实宿主证据优先于模型自述。

## 10. 约束

- 不自动创建 git commit；先交付报告、设计和证据。

  **2026-12-01 更新**：用户在 ulw 请求中明确要求提交，本阶段已创建 `5367dfd`、`3cab53a`、`32a6e98`、`5eec12f` 四个 commit；后续仍不自动提交，除非用户要求。
- 不修改用户真实配置、真实 session、真实项目；使用隔离 `OPENCODE_CONFIG_DIR` 和临时项目。
- 不把 Phase 2 的 `final-merge-receipt` 直接 handler 证据宣称为 host dispatch；如果需要 host dispatch，补跑。
- 不把模型 provider 自述当作 QA 或 gate 证据。
- 不把 `session.synthetic` 当回执信号。
- 不把 `ctx.storage` 当项目作用域。
- 不把 DAG/memory 注册成普通 agent roster 行；Team 是 Phase 4 的子系统。
- 不把 memory 默认开启。
- 不发送遥测。
- 不为了通过 DAG/memory 测试而放宽 symlink、shell、receipt、控制面或 reviewer 权限。
- 不删除 dirty worktree。
- 不把 failed/cancelled/lost 自动改成 succeeded。
- 不修改宿主循环。

## 11. 停止规则

遇到以下情况立即停止实现，写阻塞报告并询问用户：

- WriteScope 无法绑定 run、node、worktree 和 TTL，子会话能扩大 scope，或 worktree 外写入仍可绕过。
- DAG 需要扩展 task depth，但没有安全边界和递归限制。
- DAG 的 WAL/checkpoint 不能保证不重复 spawn 或不重复成功。
- memory 召回会把 secret、prompt 或完整源码大块内容落盘。
- 任何 Phase 2 权限、gate、ledger、worktree 或 no-false-success 回归。
- 设计仍停留在目录级摘要，无法给出数据模型、接口和失败路径。
- 真实宿主证据无法取得，只能用 fixture 或模型自述。
- 用户没有接受 Phase 3 设计前就要写正式实现。

## 12. 启动说明（已归档）

本节是 Phase 3 启动时的操作说明，已被 2026-12-01 收尾状态取代，不要按 146 pass 基线重新开工。

当前正确起点：

1. 读 `phase3-report.md`、本文件 1.1/1.3/13。
2. 复跑 `cd packages/omo-v2 && bun test`，应保持 239 pass 以上。
3. 复跑 no-false-success 三态审计。
4. P3.4 Docs 已完成；Team/TUI 留 Phase 4。

## 13. 真实 host 证据（2026-12-01）

所有路径相对 `.omo/ulw-research/20261129-v2-pre-design/phase3/phase3-evidence/`。

| 场景 | 结果 | 证据 |
|---|---|---|
| Memory create/search/read | commit、receipt、搜索命中、正文读取 | `memory/real-host/memory-acceptance.json`、`memory-main-context.json` |
| Memory secret | `E_MEMORY_SECRET`，文件不存在 | `memory/real-host/memory-secret-context.json` |
| 第二 session 召回 | 第二个 main session 命中首个 session 写入的文件 | `memory/real-host/second-session-context.json` |
| 真实 reflection | merged commit `d47ebd9`，changedPaths 1，scope closed，worktree 清理 | `memory/real-host/reflection-run.json`、`second-session-and-reflection.json` |
| prompt 不落盘 | 主 session marker 不在 memory repo 和 reflection run；run 只有 promptDigest/promptPreview | `memory/real-host/second-session-and-reflection.json` |
| DAG dag_start | main 真实工具调用，run completed | `dag/real-host/dag-acceptance.json`、`dag-run.json` |
| 写节点 admission | host worktree、`kind: "dag"` scope、`TaskRecord.writeScopeID`、child cwd 一致；scope closed，usedTasks 1 | `dag/real-host/verification.json` |
| worktree guard | worktree 内 `inside.txt` 成功；`../project/escape.txt` 返回 `E_WRITE_SCOPE_PATH` | `dag/real-host/dag-run-result.json` |
| shell 限制 | `pwd` 放行；`cat ../project/test.txt`、`bun run build`、`bun x left-pad`、`mkdir inside` 返回 `E_SHELL_POLICY` | `dag/real-host/dag-run-result.json` |
| 无 worktree 写节点 | `E_DAG_WRITE_SCOPE_REQUIRED` | `dag/real-host/main-context-invalid.json` |
| 真实 SIGKILL | A task 复用，B reattach 同 taskID，attached A=1；cancel/retry B 到 completed | `dag/real-host/sigkill-recovery.json`、`sigkill-pre.json`、`sigkill-post.json` |
| Docs task | docs child 写 `docs/p34-acceptance.md` 成功；源码/控制面 write `E_PERMISSION_DENIED`；shell verify `E_SHELL_POLICY` | `docs/real-host/docs-acceptance.json`、`child-context.json` |
| Docs D-01 closure | PASS ledger、task_complete、五门、replay、真实 reviewer、host `worktree_merge`；项目根 `DOCS-WRITE-OK`；cleanup + item done | `docs/real-host/closure/result.json`、`merged-doc.md`、`merge-receipt.json` |
| 全量回归 | 239 pass / 0 fail / 1046 expect / 28 files；empty=1，fail=1，pass=0 | `regression/logs/full-tests-p34.txt`、`regression/audit-p34/audit-exits.txt` |

## 14. 下一步

1. **可选补证**：judge 模式、facts 自动触发的真实会话、用户 memory store 真实写入、dream 合并/删除策略。
2. **Phase 4**：Team mailbox/task board/member lifecycle；TUI 计划/ledger/artifact 视图；先做 2.4.2 route/slot/dialog spike。

## 15. 收尾记录

- 状态：P3.1/P3.2/P3.3/P3.4 **PASS with limitations**；Team/TUI Phase 4。
- 不再修改已验收的 P3.1/P3.2/P3.3/P3.4 代码。
- 最终测试：239 pass / 0 fail / 1046 expect / 28 files。
- 提交：`5367dfd`、`3cab53a`、`32a6e98`、`5eec12f`。
- 设计/报告评审副本：`packages/omo-v2/docs/phase3/`。
- 真实 host 原始 JSON 和日志留在 `.omo/`，该目录被 gitignore；提交内保留报告和设计副本。
- P2 遗留项见 1.3；没有新的 P0/P1 未记录项。
