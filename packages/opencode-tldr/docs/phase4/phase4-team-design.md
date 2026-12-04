# Phase 4 Team 设计

版本：1.0（2026-12-02）
范围：Phase 4 Team 子系统
前置：`phase4-scope-lock.md`、`docs/phase3/phase3-design.md` 第 7 章、Phase 3 WriteScope 实现

## 1. PRD

### 1.1 问题

单 main 加 `task` 子会话能完成大多数工作，但三类协作需要多个会话并行、互相发消息、共享任务板：

1. 一个较大调查或评审，几个只读成员分头看不同模块，lead 汇总。
2. 一个多文件改动，几个写成员在各自 worktree 工作，lead 统一验证和合并。
3. 一个长任务，成员在后台运行，lead 继续和用户对话，完成后收结果。

现有 `task` 没有成员名、没有邮箱、没有任务板、没有关闭流程。Team 补这三件事，不引入新的编排入口。

### 1.2 用户故事

- US-T1：main 用 `/team` 声明团队，再用 `team_create` 创建最多 4 个成员；每个成员有名字、角色、任务和 child session。
- US-T2：main 可以给某个成员发消息，也可以广播；同一 messageID 不重复投递；成员离线后再上线仍能收到。
- US-T3：成员可以看任务板、更新自己的任务、给 lead 或同伴发消息；不能创建团队，不能再 spawn，不能读别人的邮箱。
- US-T4：main 能看到成员状态、邮箱积压、任务板；成员失败时看到失败原因，不当作成功。
- US-T5：main 用 `/team-close` 走关闭流程；关闭前所有任务终态，没有未决 shutdown 请求。
- US-T6：重启后团队、邮箱、任务板还在；不自动重建成员，不自动删除未读消息。

### 1.3 非目标

- 嵌套团队、成员自治的二级编排、depth 2。
- 成员直接写 ledger、直接完成计划项、直接合并 worktree。
- 团队任务板作为证据或批准。
- 自动关闭团队。
- 跨设备团队。
- 把 Team 当作 reviewer 或 gate。

## 2. 复用映射

| 现有实现 | 位置 | Team 用法 |
|---|---|---|
| `spawnTask(deps, input, context, internals)` | `src/task.ts` | 创建成员 child；写成员带 `writeScopeID`/`runID`/`nodeID` |
| `sendTask(deps, taskID, prompt)` | `src/task.ts` | 投递邮箱 envelope，不新开 session |
| `TaskStore` | `src/task.ts` | TaskRecord 读写、事件、状态转换 |
| `handleChildExecution` | `src/task.ts` | child 成功只到 `waiting` |
| `completeTask` | `src/task.ts` | main 绑定 PASS ledger 后进入 `succeeded` |
| `createWorktree` | `src/worktree.ts` | 写成员工作树 |
| `createWriteScope` | `src/write-scope.ts` | `kind: "team"` scope，绑定 teamRunID 与成员名 |
| `consumeWriteScope` / `assertWriteScopeActive` | `src/write-scope.ts` | spawn 与 send/resume 时校验 |
| `guardWriteScopeTool` / scoped shell | `src/write-guard.ts`、`src/shell.ts` | 成员运行时三层守卫 |
| `isControlPath` | `src/permissions.ts` | `.omo/team` deny |
| `runContextHook` | `src/context.ts` | 非团队 child 移除成员工具；成员保留 |
| `acquireLock` | `src/storage/lock.ts` | run/inbox/claim 锁 |
| `writeJsonAtomic` / `appendJsonl` | `src/storage/atomic.ts` | 记录、事件、消息文件 |

写成员的授权链路与 DAG 写节点一致：host worktree -> `kind: "team"` WriteScope -> child。区别只在 `runID` 是 teamRunID，`nodeID` 是成员名。Team 不新增门禁类型，不绕过 `task_complete` 的证据要求。

## 3. 数据模型

所有持久 JSON 带 `schemaVersion: 1`、`createdAt`、`updatedAt`。时间为 ISO 8601 UTC。字段以实际实现为准，未实现字段不写入。

```ts
type TeamStatus = "planning" | "creating" | "active" | "shutdown_requested" | "deleting" | "deleted" | "failed" | "orphaned"

type TeamBounds = {
  maxMembers: number
  maxParallelMembers: number
  maxMessages: number
  maxMessageBytes: number
  maxUnreadBytes: number
  maxWallClockMinutes: number
}

type TeamRecord = {
  schemaVersion: 1
  id: string
  name: string
  description?: string
  leadSessionID: string
  projectRoot: string
  status: TeamStatus
  requestDigest: string
  requestPreview: string
  bounds: TeamBounds
  members: string[]
  tasklistVersion: number
  shutdownRequests: TeamShutdownRequest[]
  closure?: TeamClosure
  createdAt: string
  updatedAt: string
  startedAt?: string
  completedAt?: string
  deletedAt?: string
  orphanedAt?: string
  error?: TaskError
  lastEventSeq: number
  version: number
}
```

```ts
type TeamMemberStatus =
  | "pending" | "starting" | "running" | "idle" | "waiting"
  | "errored" | "completed" | "shutdown_requested" | "shutdown_approved" | "cancelled"

type TeamMemberRecord = {
  schemaVersion: 1
  id: string
  teamRunID: string
  name: string
  role: "member"
  kind: "category" | "agent"
  category?: string
  agent?: string
  taskID?: string
  childSessionID?: string
  status: TeamMemberStatus
  promptDigest: string
  promptPreview?: string
  taskSummary?: string
  model?: ModelRef
  worktree?: string
  writeScopeID?: string
  mailbox: {
    unread: number
    pending: number
    processed: number
    pendingMessageIDs: string[]
    lastSentAt?: string
    lastDeliveredAt?: string
    lastAckAt?: string
  }
  shutdownRequestID?: string
  createdAt: string
  updatedAt: string
  error?: TaskError
  lastEventSeq: number
  version: number
}
```

```ts
type TeamMessage = {
  schemaVersion: 1
  messageID: string
  teamRunID: string
  from: string
  to: string
  kind: "message" | "shutdown_request" | "shutdown_approved" | "shutdown_rejected" | "announcement"
  body: string
  summary?: string
  createdAt: string
  correlationID?: string
  redacted: boolean
}

type TeamTaskRecord = {
  schemaVersion: 1
  id: string
  teamRunID: string
  subject: string
  description: string
  status: "pending" | "blocked" | "claimed" | "in_progress" | "completed" | "failed" | "cancelled"
  owner?: string
  blockedBy: string[]
  createdAt: string
  updatedAt: string
  claimedAt?: string
  completedAt?: string
  failedAt?: string
  error?: TaskError
  version: number
}
```

```ts
type TeamEvent = {
  schemaVersion: 1
  id: string
  teamRunID: string
  seq: number
  at: string
  type:
    | "team_created" | "team_activated" | "member_spawned" | "member_ready"
    | "member_idle" | "member_failed" | "member_cancelled"
    | "message_sent" | "message_reserved" | "message_delivered" | "message_acked" | "message_requeued"
    | "task_created" | "task_claimed" | "task_updated" | "task_completed" | "task_failed"
    | "shutdown_requested" | "shutdown_approved" | "shutdown_rejected"
    | "team_shutdown_requested" | "team_deleting" | "team_deleted" | "team_failed" | "team_orphaned"
    | "reconciled"
  memberName?: string
  taskID?: string
  messageID?: string
  from?: string
  to?: string
  data?: Record<string, unknown>
}
```

### 3.1 成员状态派生

TeamMember 的权威是 TaskRecord。每次成员操作、投递、状态查询都重新计算：

| TaskRecord.status | TeamMember.status |
|---|---|
| 无 taskID | pending |
| spawning | starting |
| running | running |
| waiting | waiting |
| failed | errored |
| cancelled | cancelled |
| lost | errored（error.code=E_RECOVERY_ORPHAN） |
| succeeded | completed |

`completed` 只能由 TaskRecord `succeeded` 派生。团队任务完成不改变成员状态。

## 4. 存储

```text
<project>/.omo/team/
  <teamRunID>/
    team.json
    members/<name>.json
    inbox/<name>/<messageID>.json
    inbox/<name>/.delivering-<messageID>.json
    inbox/<name>/processed/<messageID>.json
    tasks/<n>.json
    tasks/claims/<n>.lock
    locks/run.lock
    events.jsonl
    closure.json
```

- `<teamRunID>` 是 `team_` 加安全 token；成员名匹配 `^[a-z0-9][a-z0-9-]{0,63}$`。
- 不维护 `index.json`；`team_list` 扫描 `.omo/team/*/team.json`，派生索引丢失不影响权威。
- JSON 原子写：`writeJsonAtomic`；事件用 `appendJsonl`。
- 锁：run 锁保护 TeamRecord 写入和成员增删；inbox 不单独加锁，消息文件以 messageID 命名并先检查存在性；claim 锁保护任务 claim。锁失败返回 `E_TEAM_BUSY` 或 `E_STORAGE_LOCKED`。
- 路径逐段 canonicalize；`.omo/team` 属于控制面，模型文件工具 deny。
- 保留：team 记录长期保留；`deleted` 的 run 目录不自动删除，由用户或后续清理命令处理。未读消息不自动删除。

## 5. 状态机

### 5.1 Team run

```text
planning -> creating -> active
planning -> failed
creating -> active | failed
active -> shutdown_requested | deleting | failed | orphaned
shutdown_requested -> deleting | active
orphaned -> deleting
failed -> deleting
deleting -> deleted
```

非法：`deleted` 不回退；`failed` 不回 `active`；`orphaned` 不自动回 `active`。

### 5.2 Member

```text
pending -> starting | cancelled
starting -> running | errored | cancelled
running -> idle | waiting | errored | completed | shutdown_requested | cancelled
waiting -> running | shutdown_requested | completed | errored | cancelled
shutdown_requested -> shutdown_approved | running | cancelled
```

`errored` 可以由 `task_resume` 回到 running；`completed` 只由 TaskRecord succeeded 派生。

### 5.3 Message

```text
inbox -> reserved -> delivered -> acked
reserved -> inbox（未进入上下文）
delivered -> acked | inbox（恢复发现未 ack）
```

同一 messageID 在 inbox、`.delivering-`、processed 任一位置存在都视为已存在。重复发送返回 `E_TEAM_DUPLICATE_MESSAGE` 并带已有 ID。

### 5.4 Team task

```text
pending -> claimed | cancelled | blocked
blocked -> pending | cancelled
claimed -> pending | in_progress | completed | failed | cancelled
in_progress -> completed | failed | cancelled
```

非 owner 不能完成别人的任务；有未完成 blockedBy 不能 claim；已 claim 再 claim 返回 `E_TEAM_TASK_ALREADY_CLAIMED`。

## 6. 接口

### 6.1 命令

| 命令 | 参数 | 效果 | 失败 |
|---|---|---|---|
| `/team <request>` | 请求文本 | 创建 planning TeamRecord，写 requestDigest，设置 session metadata teamID | `E_CONFIG`、`E_TEAM_DISABLED` |
| `/team-status [id]` | 可选 runID | 显示团队、成员、任务、邮箱摘要 | `E_TEAM_NOT_FOUND` |
| `/team-list` | 无 | 列出团队摘要 | 无 |
| `/team-close [id]` | 可选 runID | 走 Closure Sequence | `E_TEAM_NOT_CLOSABLE` |
| `/team-cancel [id]` | 可选 runID | 取消成员，标 failed，保留邮箱 | `E_TEAM_NOT_FOUND` |

### 6.2 工具

所有工具 `options.codemode: false`，handler 做角色检查。

| 工具 | 角色 | 输入 | 输出 |
|---|---|---|---|
| `team_create` | main | `{ teamName, members: [{ name, kind, category?, agent?, prompt, taskSummary? }] }` | `{ teamRunID, members }` |
| `team_delete` | main | `{ teamRunID, force? }` | `{ deleted, cancelledTaskIDs }` |
| `team_status` | main/member | `{ teamRunID }` | `{ team, members, tasks, mailbox }` |
| `team_list` | main | `{}` | `{ teams }` |
| `team_send_message` | main/member | `{ teamRunID, to, body, summary?, kind?, messageID?, correlationID? }` | `{ messageID, delivered }` |
| `team_task_create` | main/member | `{ teamRunID, subject, description, blockedBy? }` | `{ task }` |
| `team_task_list` | main/member | `{ teamRunID, status?, owner? }` | `{ tasks }` |
| `team_task_get` | main/member | `{ teamRunID, taskID }` | `{ task }` |
| `team_task_update` | main/member | `{ teamRunID, taskID, status, owner? }` | `{ task }` |
| `team_shutdown_request` | main | `{ teamRunID, memberName, reason? }` | `{ request }` |
| `team_shutdown_approve` | main/member | `{ teamRunID, memberName }` | `{ request }` |
| `team_shutdown_reject` | main/member | `{ teamRunID, memberName, reason? }` | `{ request }` |

成员工具面：`team_status`、`team_send_message`、`team_task_create/list/get/update`、`team_shutdown_approve/reject`（仅自己）。成员没有 `team_create`、`team_delete`、`team_shutdown_request`、`task`、`subagent` 和控制工具。

真实 2.4.2 限制（2026-12-02 验收）：child session 的 `event.tools` 只包含宿主核心工具（edit/glob/grep/read/shell/skill/webfetch/write），不包含插件注册的 `team_*`。因此 Phase 4 的成员侧调用不能依赖这些工具：成员通过收到的 envelope 工作，结束时用文本汇报；任务板和消息由 lead 在 main 会话维护。上表保留为设计目标，宿主暴露后可直接启用。

### 6.3 RPC

| 方法 | 输入 | 输出 |
|---|---|---|
| `teams` | `{ sessionID }` | `{ teams }` |
| `team` | `{ sessionID, teamRunID? }` | `{ team, members, tasks, mailbox }` |

所有方法做项目作用域检查；输出过 redact，不返回完整成员 prompt。

## 7. 邮箱协议

### 7.1 发送

```text
send(teamRunID, from, to, kind, body)
  -> team 状态不是 deleting/deleted
  -> from 是 lead 或 active 成员
  -> to 是成员、lead 或 "*"；"*" 只有 lead
  -> body <= 32 KiB
  -> secret 扫描，命中返回 E_TEAM_SECRET（不提供 mask 开关，避免“已脱敏”误导）
  -> 收件人未读字节 + 新消息 <= 256 KiB，否则 E_TEAM_BACKPRESSURE
  -> messageID 缺省生成 UUID
  -> 已存在于 inbox/.delivering-/processed 返回 E_TEAM_DUPLICATE_MESSAGE
  -> 写 inbox/<to>/<messageID>.json
  -> message_sent 事件
```

广播在 lead 发送时展开为每个成员一条消息，共用 correlationID，messageID 各自独立。

### 7.2 投递

```text
deliver(teamRunID, memberName)
  -> 读未读消息，按 createdAt 排序
  -> 跳过 pendingMessageIDs
  -> rename 到 .delivering-<messageID>.json
  -> 记录 pendingMessageIDs
  -> sendTask(taskID, envelope)
  -> 读 child context 搜索 messageID
     找到：移到 processed，清 pending，写 message_acked
     找不到：保持 .delivering-，写 message_delivered
```

envelope：

```text
<peer_message from="alice" timestamp="..." messageId="..." kind="message" correlationId="" summary="...">
body
</peer_message>
```

`sendTask` 是唯一投递通道，复用 live child 规则与 TaskRecord 状态。成员 `waiting` 时投递会把任务带回 `running`。

### 7.3 恢复

启动时扫描 `.delivering-`：

- child context 有 messageID：移到 processed。
- 没有：rename 回 inbox。
- pendingMessageIDs 清空后重算。

扫描团队：

- lead session 不存在：标 orphaned，不重建成员，不删邮箱。
- lead 存在：按 TaskRecord 重算成员状态，不自动 spawn、不自动 completed、不自动关闭。

## 8. 权限与隐私

- `.omo/team` 加入 `controlPathDeny`、`absoluteControlPathDeny`、`isControlPath`。
- 团队工具 handler 检查 `metadata.omo.teamRunID` 与 `teamMemberName`。
- `runContextHook` 对非团队 child 移除成员工具；对团队 child 保留成员工具并移除 `task`、`subagent`、控制工具。
- `team_create` 只允许 main；写成员强制 `worktree: true`；读成员可以不带 worktree。
- TeamRecord 只存 requestDigest 和 redacted preview；TeamMemberRecord 只存 promptDigest 和 redacted preview。
- 日志只记 messageID、from、to、kind、字节数，不记 body。
- 邮箱文件 0600，目录 0700。

## 9. 生命周期

### 9.1 创建

```text
/team <request>
  -> team.enabled 检查
  -> TeamRecord planning，requestDigest，session metadata teamID

team_create({ teamName, members })
  -> status=planning；成员数 <= bounds.maxMembers
  -> 成员名唯一、安全 token
  -> 解析 agent/category；写成员 writeCapable 必须 worktree
  -> 生成 teamRunID，TeamRecord creating
  -> 每个成员：写成员创建 worktree + team WriteScope，再 spawnTask
  -> spawn 失败：已创建成员保留，TeamRecord failed，E_TEAM_SPAWN
  -> TeamRecord active
```

并行度取 `min(bounds.maxParallelMembers, limits.maxParallelTasks > 1 ? limits.maxParallelTasks : 1)`。默认配置为 1，团队串行启动，报告中标注。

### 9.2 运行

成员任务、消息、任务板由工具驱动。成员 child 正常结束只把 TaskRecord 变为 `waiting`，TeamMember 变 `waiting`。main 读结果，需要证据时走 ledger 和 `task_complete`。

### 9.3 关闭

Closure Contract：

1. 所有 TeamTaskRecord 终态。
2. 没有 pending shutdown request。
3. 没有 running/starting 成员。

Closure Sequence：

```text
/team-close
  -> 检查契约
  -> 每个 active 成员 team_shutdown_request
  -> 每个成员 team_shutdown_approve
  -> 取消未结束 child（复用 cancelTask）
  -> TeamRecord deleting -> deleted
  -> closure.json + team_deleted 事件
```

### 9.4 取消

`/team-cancel` 取消所有成员 child，TeamRecord failed，保留邮箱和任务板。

## 10. 失败路径

| 场景 | 行为 | 错误码 |
|---|---|---|
| team 未开启 | 拒绝 `/team` 和团队工具 | `E_TEAM_DISABLED` |
| 没有 planning TeamRecord | `team_create` 拒绝 | `E_TEAM_NOT_OPEN` |
| 成员数超限 | 拒绝创建 | `E_TEAM_BOUNDS` |
| 成员名重复 | 拒绝创建 | `E_TEAM_MEMBER_DUPLICATE` |
| 写成员没有 worktree | 拒绝创建 | `E_TEAM_WORKTREE_REQUIRED` |
| spawn 失败 | 保留已创建成员，team failed | `E_TEAM_SPAWN` |
| 消息过大 | 拒绝发送 | `E_TEAM_MESSAGE_TOO_LARGE` |
| 收件人不存在 | 拒绝发送 | `E_TEAM_RECIPIENT` |
| 重复消息 | 返回已有 messageID | `E_TEAM_DUPLICATE_MESSAGE` |
| 邮箱满 | 拒绝发送 | `E_TEAM_BACKPRESSURE` |
| 含 secret | 拒绝发送 | `E_TEAM_SECRET` |
| 非 lead 广播 | 拒绝 | `E_TEAM_BROADCAST` |
| 非成员调用团队工具 | 拒绝 | `E_TEAM_NOT_MEMBER` |
| 任务被他人 claim | 拒绝 | `E_TEAM_TASK_ALREADY_CLAIMED` |
| 任务被阻塞 | 拒绝 claim | `E_TEAM_TASK_BLOCKED` |
| 非法任务转换 | 拒绝 | `E_TEAM_TASK_STATE` |
| 未满足 Closure Contract | 拒绝关闭 | `E_TEAM_NOT_CLOSABLE` |
| 成员仍 active 且 force=false | 拒绝删除 | `E_TEAM_ACTIVE_MEMBERS` |
| 控制面写入 | 拒绝 | `E_PERMISSION_DENIED` |

## 11. 验收矩阵

| 场景 | 前置 | 操作 | 期望 | 证据 |
|---|---|---|---|---|
| T-01 创建 | team.enabled，main | `/team` + `team_create` | active；两条 TaskRecord；写成员 worktree + team scope | team.json、members、TaskRecord、scope |
| T-02 投递 | active team | `team_send_message` | inbox 文件；sendTask 投递；messageID 进 processed | inbox/processed、context |
| T-03 重复 | 已发送 | 同 messageID 再发 | `E_TEAM_DUPLICATE_MESSAGE`，只有一个文件 | 错误、inbox 计数 |
| T-04 完成 | child succeeded | main `task_complete` | TaskRecord succeeded；TeamMember completed | TaskRecord、receipt |
| T-05 拒假成功 | child succeeded | 无 ledger 直接 complete | `E_EVIDENCE_MISSING`；成员不到 completed | 错误、TaskRecord |
| T-06 取消 | running 成员 | `task_cancel` 或 `/team-cancel` | TaskRecord cancelled；成员 cancelled | TaskRecord、事件 |
| T-07 恢复 | 有 `.delivering-` | 重启 | 未投递回 inbox；不重建成员 | recovery summary |
| T-08 关闭 | 任务终态 | `/team-close` | shutdown -> approve -> deleted；closure.json | team.json、closure.json |
| T-09 关闭拒绝 | 任务未终态 | `/team-close` | `E_TEAM_NOT_CLOSABLE` | 错误码 |
| T-10 广播权限 | 成员会话 | 成员广播 | `E_TEAM_BROADCAST` | 错误码 |
| T-11 嵌套 | 成员会话 | 成员 `team_create` / `task` | `E_PERMISSION_DENIED` | 错误码 |
| T-12 控制面 | 成员/main | 写 `.omo/team/...` | `E_PERMISSION_DENIED` | 错误码、hash |
| T-13 隐私 | active team | 发送含 secret 的消息 | `E_TEAM_SECRET`；日志无 body | 消息文件、日志 |
| T-14 回归 | 完整仓库 | `bun test` | 不低于 239 pass | full-tests.txt |

## 12. 开放问题

- 投递 ack 依赖 child context 中出现 messageID。真实宿主上 context 返回的是消息数组还是渲染文本，需要在验收中确认；若只能确认 `sendTask` 成功，则 ack 语义降级为 delivered，并在报告中记录。
- 成员工具面需要在默认 agent allow 列表中加入团队工具，再由 context hook 对非团队 child 移除。若宿主拒绝在 allow 列表外新增工具，需要回到 pool 方案。
- 团队并行度受 `limits.maxParallelTasks` 约束，默认 1，真实并行需要配置到 2 以上。

## 13. 变更记录

- 2026-12-02：初版。复用 TaskRecord、WriteScope、worktree、live child；写成员用 `kind: "team"` scope；TUI 不在本文范围。
