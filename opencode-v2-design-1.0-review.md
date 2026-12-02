# OpenCode V2 插件 1.0 设计评审结论

- 评审对象：`opencode-v2-design-1.0.html` / `.md`（2,870 行 / 66,444 字）
- 日期：2026-11-29
- 方法：5 位评审员 × 3 轮对抗评审（独立发现、交叉攻击、防守与收敛），40 条独立发现
- 结论：**修订后复审（REVISE）**
- 配套报告：`opencode-v2-design-1.0-review.html`（自包含 HTML，含完整发现登记册与互攻记录）

## 一句话结论

设计的方向、文档结构和证据意识已经达到团队评审的基线，但当前 1.0 不能进入 Phase 1 实现。6 个阻断/高风险项集中在任务完成与输出契约、计划批准与哈希权威、执行状态与恢复、权限边界、Phase 门禁、证据保留。它们不是文字瑕疵，而是继续实现会返工或产生错误结果的机制缺口。

## 记分牌

| 维度 | 评分 | 判断 |
|---|---|---|
| 产品范围 | 3/5 | 方向成立，Phase 范围与验收标签需收窄 |
| 宿主事实 | 2/5 | 默认 spawn 路径未证明，输出契约未定义 |
| 状态与存储 | 2/5 | 计划哈希、状态所有权、恢复与多会话 |
| 安全边界 | 2/5 | shell 参数、项目配置、action 词表、子会话继承 |
| 交付与验收 | 2/5 | Phase 门禁与验收矩阵不可执行 |

## 阻断与高风险项

### B1 任务完成与输出契约未闭环（阻断）

§39.1 把 `session.create` 加 `session.prompt` 写成默认 spawn 算法，但完成通知由内置 subagent 的 Job 链路产生。插件 Context 没有 `job` 与 `subagents`，只有包装内置 subagent 或 adapter 到宿主 Job 才能拿到回执。§14.4 列了三条路却没有选，P0-4 也不要求回执。`task_output` 的读取视图是下一次请求的投影，TaskRecord 没有 output 字段。

- 证据：§14.4、§39.1、§39.2、§39.3、§47.3 P0-4、§47.6；预设计 2.4.2 能力矩阵的“子会话与 subagent”行；宿主 `packages/plugin/src/promise/plugin.ts`、`packages/core/src/tool/plugin/subagent.ts`。
- 后果：Phase 0 最可能出现的结局是子会话能创建、父会话收不到完成回执，TaskRecord 停在 running。2A 的 idle 续跑、`/tasks` 和 task 控制面都建在这个假设上。
- 最小修复：把默认 spawn 路径写成唯一契约（包装内置 subagent、adapter 到 Job/SubagentJob、或 fork）；P0-4 改成必须观察到一次后台回执；TaskRecord 增加 output/result 摘要与等待语义。

### B2 计划批准与哈希权威自相矛盾（阻断）

planHash 覆盖 frontmatter，`PlanItem.status` 与 `evidenceIDs` 又在 frontmatter 里，main 完成时回写会改变 hash；canonical 未定义，A-14 只测了反向。更严重的是 execute 模式允许 main 写计划，main 可以同时改计划和 `boulder.planHash`，篡改检测由被检测者维护。`approvedAt` 也写在模型可写的 frontmatter，没有独立 `/approve`。

- 证据：§27.4、§27.5、§36.3、§37.5、§38.5；§14.3 的 `assertApproved` 与 §15.4/§37.3 的 `assertSpawnable` 是两个函数。
- 后果：若每项完成回写，第一项后下一次 idle 就 pause；若只在整个计划完成时回写，§38.5 每次读到同一批 pending 项，续跑无法推进。两种读法都停机。若 main 重算 hash，批准后的计划不再是不可变事实。
- 最小修复：planHash 只覆盖不可变计划意图（objective、items 的 id/title/acceptance），进度字段移出计划文件或排除出 hash；增加命令层 `/approve`，批准记录存到模型不可写的位置；`/execute` 只认这条记录；boulder 只由命令层写。

### B3 执行状态、恢复与多会话有多个作者（阻断）

TaskRecord.status 的 7 个值里有 4 个（waiting、succeeded、lost、cancelled）由插件写，§29.1 却把整个 status 判给宿主；NotificationBridge、Recovery、main 三个写者没有 expectedStatus 与事件序。spawn 在 `session.create` 后才写 childSessionID，崩溃留下孤儿子会话；boulder 无 boot epoch，重启后 active 会被 idle 自动续跑；boulder 是项目级单文件，两个窗口会互相覆盖；续跑只有 idle 触发，失败/中断不触发，签名用不存在的 `lastError`/`lastDiff`。

- 证据：§14.4、§14.6、§15.2、§20.1、§27.2、§28.1、§29.1、§31.1、§31.2、§38.5、§39.1；宿主 goal 插件的 `processBoot` 是现成对照。
- 后果：崩溃恢复无法判断谁写了最终状态；孤儿子会话继续写工作区却不受记录约束；重启后 boulder 在用户未同意时继续写；两个窗口同时 execute 会整体覆盖对方的 planPath、planHash、currentItemID；失败或中断后 execute 静默停摆。
- 最小修复：TaskStore 单写者，其他组件提交带 expectedStatus 与事件序的转换；先落 spawn intent 加 spawnToken 再 create，恢复按父会话反查子会话；boulder 改 per-plan 文件加租约加 boot epoch；续跑触发面补 `execution.failed/interrupted` 与启动对账，`lastError`/`lastDiff` 落库。

### B4 权限边界按名字而不是参数与角色（阻断）

shell 白名单只到命令名，`find -exec/-delete`、`rg --pre`、`git diff --output` 可绕过；项目配置可覆盖 `verificationCommands`、`mcp.allowlist`、`plan.requireApproval`；action 词表缺 `read`、MCP、browser、工具名，逻辑词与宿主键没有映射表；子会话继承父 permissions 是整包复制，execute 模式下只读子 agent 会继承宽松规则，qa-executor 还豁免 approved plan；gate-reviewer 要复现但 shell 只读。

- 证据：§17.1、§19.1、§19.2、§19.3、§36.2、§39.1、§41.1、§41.2、§41.4、§43.2、§43.4；宿主 permission 的 action 词表与 `session.create` 的 permissions 继承。
- 后果：plan/review 的只读可以被一条合法命令绕过；clone 一个带 `.omo/omo-v2.jsonc` 的仓库就能改验证命令或关审批；execute 模式下只读 reviewer 可能拿到写权限；gate 无法独立复现成功声明。
- 最小修复：shell 改 argv 级策略并限制项目根外路径；项目配置只允许收窄，安全字段只从用户级读取；action 词表补 `read` 与工具名，逻辑词到宿主键列映射表；spawn 显式传 permissions 为父模式、agent、category 的交集；gate 给受限重放通道。

### B5 Phase 门禁与验收矩阵不可执行（阻断）

§50 自造了图例中不存在的 P3，A-15 与 A-18..A-20 越界；Phase 0 的验收可观测量与 Phase 1 E4/指标 1 相同，恢复同时计入 Phase 1 E6 与 Phase 2 崩溃对账；P0-8 可选与 A-11 必过冲突；0 假成功有 §27.9 定义，但没有 Phase 1 Epic 拥有测试与重放；E2/E3 退出需要权限，E5 排在后面；FR-8 Router 无 Epic；§41.2 要求至少一条验证命令，§48.2 没引用。

- 证据：§8、§10.1、§10.2、§27.9、§38.4、§41.2、§46.2、§46.3、§47.3、§47.4、§48.1、§48.2、§48.3、§50。
- 后果：同一个 gate 评审可以得出两套结论；Phase 0 通过不能推出 Phase 1 退出；没有 Epic 拥有的测试不会被执行；新项目首次 `/execute` 的第二道门可能没有命令可跑。
- 最小修复：阶段列由 FR 单向推导并补 P3；Phase 0 只留宿主机制证据；恢复只归一个阶段；§46.2/§46.3 挂到 E5 退出并用只读脚本重放 ledger；Router 单列 Epic；§48.2 引用 §41.2 的验证命令前置并加 `E_CONFIG`。

### B6 证据保留、失败史与 worktree 清理（高风险）

artifact 保留期与“不删被引用”的 veto 互斥，导致被 PASS 引用的 artifact 永不过期、配额无回收；artifact 默认 gitignore，ledger 建议提交，仓库里的 PASS 不可重放；ledger 每个 item 一条，不是 attempt 序列，gate 只看到最后一次；恢复对 lost 任务 `cleanup worktree` 与“不删未提交改动”冲突；TaskEvent/TaskRecord 的 prompt digest、模型与状态历史 7 天后丢失。

- 证据：§14.6、§27.2、§27.8、§27.9、§28.1、§30、§31.3、§33.3、§38.3。
- 后果：证据链要么容量无界，要么审计在 7 天后断；失败 attempt 在交付物里不可见；崩溃恢复可能删掉用户未提交的修复。
- 最小修复：ledger 按 `(planItemID, attempt)` 追加；artifact 分可提交摘要与可清理原始输出，删除写 `artifactExpiredAt` 与 sha256；被 ledger 引用的 artifact 按 retention 加 pin 计算；lost 任务先落 `git status` 与 diff，worktree 保留到用户确认。

## 维度发现摘要

### 产品范围

- **P1 阶段列与图例对不上**：§8 把 P0/P1/P2 按阶段定义，§50 又把同一组字母当纯阶段列并自造 P3；A-15 与 A-18..A-20 越界。
- **P2 Phase 0/1 验收重叠**：Phase 0 的可观测量与 Phase 1 E4/指标 1 相同；恢复同时计入 E6 与 Phase 2 崩溃对账；§47.5 的 harvest 与“不承诺代码沿用”矛盾。
- **P3 0 假成功没有 Epic 拥有测试**：§27.9 有定义，§46.2/§46.3 有场景与夹具，但没有 Phase 1 Epic 拥有它们，也没有重放规则。
- **P5 quick 没有定义触发者与阈值**：§15.1 画了迁移，§41.1 给写权限，§39.1 用同一个例外放行写能力 agent，但没有 `/quick`，没有进入流程，阈值仍是开放问题。
- **P6 命令面两张表不一致**：§16.2 六条不含 `/goal` 与 `/cancel`，§35.1 九条含，§35.2 又把该表定义为硬入口；`/goal` 的归属未写。
- **P7 全量劳动力层不可证伪**：没有枚举基准，Native 7 无处可查，roster 把 team/DAG/memory 三个子系统填进角色阶段。
- **P8 外部用户安装标准依赖未决定的分发渠道**：30 分钟安装、E7 外部用户可安装，与本地路径、npm 未定、非商业发行冲突。

### 宿主事实

- **H2 task_output 缺可持久化的输出契约**：`ctx.session.context` 能读消息，但该视图是下一次请求的投影；TaskRecord 没有 output 字段，`experimental.session.wait` 返回 void。
- **H3 §31 伪代码用了插件拿不到的方法名**：`session.active.has` 与 `job.get` 不在 SessionDomain 的 Pick 里；可用信号是 `Session.Info.outcome` 与 `time.busy/idle`。
- **H4 boulder 与宿主 goal 没有仲裁规则**：宿主 2.4.2 已注册 goal 命令与 idle 续跑；§35.1 把 `/goal` 与 `/stop-continuation` 混进插件命令表，却没有写归属与仲裁。
- **H5 两套 plan 实现并存**：§13.1 只写隐藏内置 plan；内置 plan 是 primary agent，用 `agent.transform` 注册 edit deny 与 `session.agent.selected` 提醒；按 metadata 判定的 plan 模式与按 agent 身份判定的内置 plan 会并存。
- **H7 子会话继承父模式**：`session.create` 默认继承 permissions 与 metadata；execute 模式下 spawn 的只读 reviewer 会继承父会话的宽松规则，子会话 context hook 还会读到父 `omo.mode`。

### 状态与存储

- **S2 状态权威矩阵与实际写入者不符**：7 个状态里 4 个由插件写，§29.1 却把整个 status 判给宿主；三个写者没有 expectedStatus 与事件序；宿主按 `childSessionID` 加 `startedAt` 代际去重。
- **S3 孤儿子会话没有反向扫描**：spawn 在 `session.create` 后才写 childSessionID；§31.1 只遍历 TaskRecord。
- **S4 cancel 与 stop-continuation 没有持久状态**：`/cancel` 只退模式，§38.5 只看 boulder active，不检查 mode；main 模式下任意一次 idle 都会注入续跑。
- **S5 boulder 缺 boot epoch**：重启后 active 会被 idle 自动续跑；§31.1 不扫 boulder。
- **S6 boulder 是项目级单文件**：mode 在 per-session metadata，两个会话同时 execute 会写同一个 `.omo/boulder.json`。
- **S7 保留期与引用 veto 导致容量无界**：被 PASS 引用的 artifact 永不过期，`maxArtifactBytes` 没有回收路径；artifact gitignore 使 ledger 的 PASS 不可重放。
- **S8 ledger 不是 attempt 序列**：每个 item 一条，gate 只看到最后一次；失败 TaskRecord 30 天后删除，交付物只剩 PASS。

### 安全边界

- **X4 批准事实仍由模型写**：`assertApproved` 存在，但批准状态写在 main 可改的 frontmatter；没有 `/approve`；两个 gate 函数没有统一。
- **X5 action 词表缺 read、MCP、browser 与工具名**：§43.4 拒绝未知 action；plan 模式只下发 edit 与 shell。
- **X6 子会话继承是整包复制**：plan 模式下继承 deny 是安全属性；execute 模式下只读子 agent 会继承宽松规则；qa-executor 的 approved-plan 豁免仍在。
- **X7 gate-reviewer 缺受限重放通道**：要复现成功声明，却只有只读 shell；门 4 的 qa 证据不能替代 gate 的独立复现。
- **X8 恢复与未提交 worktree 冲突**：`cleanup worktree` 与“不删未提交改动”无条件对撞；TaskEvent/TaskRecord 7 天后丢失 prompt digest 与状态历史。

### 交付与验收

- **D3 验收矩阵阶段列无法由文档自身推出**：§8 图例写 P1=Phase 2，§50 却把 P1 当阶段列；两种读法都冲突。
- **D4 E5 顺序与 Router 孤儿 Epic**：E5 排在 E2/E3/E4 之后，但 E2/E3 退出已要求权限；FR-8 Router 没有 Epic；§13.4 禁止 task 依赖 plan，§39.1 又要求 approved plan 检查。
- **D5 没有 owner、估算与统一决策台账**：Epic、阶段、风险都没有 owner 与工期；开放问题三处登记不同；§52 决策表没有 owner、日期、备选、失效条件。
- **D6 Parity 没有 oracle，矩阵权威冲突**：§46.3 没有对照版本、差异白名单与阈值；§17.5 与 §54 对同一份 parity-matrix 的权威说法相反；矩阵的 execute 还是 phase 2、owner 是 todo-runner 加 executor。
- **D8 验证命令有要求、无强制**：§41.2 要求至少一条 test/typecheck，但空数组不返回 `E_CONFIG`，只静默降级；§48.2 没有引用；性能预算没有 Phase 0 测量项。

## 站得住的部分

- Native-first、一个 main、plan 作为模式、执行 2A：入口收敛和单一编排者的方向是对的。
- 宿主能力矩阵和 Phase 0 go/no-go：先把 V2 2.4.2 的插件加载、权限、子会话、idle 续跑列成矩阵，再做设计，方法正确。
- 权限、证据、计划门三条支柱：权限硬边界、PASS 必须有 artifact、未批准不能执行，抓住了 Native 的核心纪律。
- 文档结构：PRD、架构、数据与存储、详细设计、验收矩阵五段式，达到了团队评审和外部读者理解项目所需的完整度。
- Category 与 agent 的组合规则：角色、工具面、生命周期由 agent 决定，模型链、变体、prompt 增量由 category 决定，边界清楚。
- 分阶段激活：Phase 1 只放核心角色，Phase 2 加评审与 QA，Phase 3 加 team/DAG/memory，方向合理。

## 被驳倒的指控

这些条目在交叉攻击中被撤回或收窄，不进入阻断项。保留它们是为了说明评审边界，避免下一轮重复争论。

- “task_output 完全没有读路径”：撤回。`SessionDomain` 含 `context`，能读消息；真正缺的是持久化 output 与等待语义。
- “plan 模式 spawn qa-executor 拿到完整 shell”：撤回。子会话默认继承父 permissions，plan 模式下继承的是 deny；风险在 execute 模式只读 agent 继承宽松规则。
- “§15.4 的 gate 根本不检查 /execute”：撤回。§14.3 有 `assertApproved`；缺陷是没有 `/approve`，批准事实仍由模型写。
- “迟到的通知可以把 failed 改回 running”：撤回。failed 是终态；真实缺口是新代通知不被去重与转换所有权未定义。
- “ledger 会悬空，失败证据不可能保留”：撤回。ledger 内嵌 Evidence，Failed Task 保留 30 天；真实缺口是 attempt 序列与容量无界。
- “P0/P1/P2 一名三义”：收窄。P0-1..P0-9 是工作项命名空间；真实碰撞是 §50 的阶段列与图例。
- “三个阶段没有唯一能力差”：收窄。只有 Phase 0 验收重叠与恢复双计。
- “quick 可以绕过 plan gate”：收窄。更准确是 quick 没有定义触发者与阈值，例外不可审查。
- “两个 idle hook 必然双跑”：撤回。本文没有 Goal 实体与第二个 hook；真实问题是命令表归属与仲裁规则。
- “Go 可以被内置 subagent 绕开”：收窄。包装内置 subagent 是合法路径；Go 判据没有要求后台回执由插件 task 发起。
- “A-07 只能靠真实模型验收”：撤回。`Router.resolve` 是纯函数，Fake provider 加日志可断言；parity oracle 仍缺。
- “第二道门依赖默认空 allowlist”：收窄。§41.2 已要求至少一条验证命令；缺口是有要求、无强制。
- “三天做不出 walking skeleton”：撤回工期判断。保留：九项中至少五项 pre-design 自认未跑，P0-8 与 A-11 冲突。
- “worktree 与 todo-runner 的三态打脸”：撤回。worktree 归属已定，todo-runner 是条件回退；两个小结论并入 D5。

## 修订清单

### P0 进入 Phase 1 前

1. 锁定 task 完成与输出契约：2.4.2 实机 fixture 证明父会话收到后台回执；TaskRecord 有 output 摘要；P0-4 以回执为 PASS。
2. 重写批准与哈希：planHash 不因进度写回变化；`/approve` 记录在模型不可写处；`/execute` 只认这条记录；boulder 只由命令层写。
3. 给执行状态定唯一作者：TaskStore 单写者带 expectedStatus；spawn intent 先落盘；boulder per-plan 加租约加 boot epoch；失败/中断触发续跑有测试。
4. 把权限边界改成参数级与角色级：find/git/rg 绕过用例全部被拒；项目配置只收窄；action 词表补 read 与工具名；子会话权限取交集；gate 有受限重放。
5. 重做 Phase 门禁与验收矩阵：阶段列由 FR 单向推导；Phase 0 只留宿主机制证据；§46.2/§46.3 挂到 E5；Router 有 Epic；§41.2 前置有 `E_CONFIG`。
6. 修证据链与 worktree 清理：ledger 按 attempt 追加；artifact 有摘要与过期字段；lost 任务保留未提交 worktree；被引用历史不随 TTL 删除。

### P1 Phase 1 退出前

7. 处理 goal 与 plan 的宿主重叠：命令表加来源列；`/goal` 的宿主/插件归属写清；内置 plan 的接管方式写清；A-01 可判定。
8. 补 gate 的独立验证：gate 能重放 ledger 记录过的验证命令 argv，并在独立 worktree 执行。
9. 补 Router Epic 与依赖规则：Router/Prompt 有 Epic；§13.4 改成 task 通过只读接口查 plan gate；E2/E3 的 P0 权限用例有归属。
10. 统一错误码、标签与 parity：§20.3 与 §45 一一映射；FR 优先级与阶段标签分离；parity oracle 有版本、白名单、阈值。

### P2 提交团队评审前

11. 补 owner、估算与决策台账：每个 Epic 有 owner 与工期；决策表有日期、备选、失效条件；开放问题收敛成一份。
12. 修文档排版与配套清单：§19.4 回到 §19 之后；§40.2 采样参数行回到表内；parity-matrix 出 errata。

## 仍需拍板的问题

1. **task 工具保留自定义接口，还是直接复用内置 subagent？** 建议先用 Phase 0 证明包装路径；如果必须依赖 internal Job，改用内置 subagent，category 只做模型解析。
2. **boulder 是每计划一个文件，还是每项目一个文件？** 建议每计划一个文件加锁；第二个会话打开同一计划报 `E_BOULDER_OWNED`。
3. **项目级 `.omo/omo-v2.jsonc` 是否允许改安全字段？** 建议只允许收窄；权限、allowlist、approval、模型端点只从用户级配置读取。
4. **Phase 1 是否提前包含 worktree？** 建议不。Phase 1 写任务串行，worktree 留到 Phase 2。
5. **是否发布 npm？** 建议 Phase 1 先回答；如果不发布，External User 与 E7 退出标准要改写。
6. **是否复用内置 goal？** 建议复用或明确停用；不要两者并存。boulder 是计划执行状态，goal 是目标循环，共用一个 idle 仲裁者。

## 会议记录

| 评审员 | 维度 | 路由 | 实际模型 |
|---|---|---|---|
| product-scope | 产品范围与 PRD | unspecified-low | DeepSeek V4.1 Flash / medium |
| host-evidence | 宿主事实与 API | deep-low | DeepSeek V4.1 Flash / medium |
| state-storage | 状态、存储与恢复 | unspecified-high | DeepSeek V4.1 Flash / medium |
| security-boundary | 权限与安全边界 | ultrabrain | DeepSeek V4.1 Flash / max |
| delivery-verification | 交付、验收与测试 | artistry | DeepSeek V4.1 Flash / high |

5 位评审员 × 3 轮，40 条独立发现；6 个阻断/高风险项；29 条登记发现；14 条被驳回或合并。证据口径：设计条款用 §x.y 和 Markdown 行号；宿主能力以预设计里的 V2 2.4.2 矩阵为主，本地 2.2.7 源码只用于识别版本敏感契约。凡不能落到 2.4.2 实机或源码证据的，报告中标记为未验证，并进入 Phase 0 检查项。
