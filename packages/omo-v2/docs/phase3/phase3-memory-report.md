# Phase 3 P3.2 Memory 工作流报告

日期：2026-12-01
状态：PASS with limitations（P3.2 范围，2026-12-01 复核后由 CONDITIONAL 升级）
对象：`packages/omo-v2`
设计依据：`phase3-design.md` 9、12、13、14、15、16、19.3；`phase3-handoff.md` P3.2

## 1. 结论

P3.2 已落地 git-backed memory 子系统：项目 store、用户 store、严格 frontmatter、secret 扫描与脱敏、单 commit 写入协议、receipt、HEAD 搜索/读取/编译、显式 memory 工具和命令、reflection worktree 与 memory WriteScope、facts、dream、自动召回。memory 默认关闭；关闭时工具不注册、编译块为空、无网络请求。

真实宿主 OpenCode 2.4.2 已验证 main 调用的 `memory create`、`memory_search`、`memory_read` 和 secret 拒绝。reflection worktree 的 `createWriteScope` 认可问题已按设计 6.6.2 的“host 或 memory runtime 管理的 worktree”落为注册表加 git worktree 校验，不依赖 host worktree.list。

未完成的限制：judge 模式没有真实 judge，当前 lexical 执行并记录 mode；facts 自动触发没有在真实宿主跑完整会话；用户 store 只有单元验证；dream 只产出维护报告，不自动删除。

### 1.1 复核修复（2026-12-01）

复核时本工作流曾被定为 CONDITIONAL，原因和关闭证据如下：

| 复核问题 | 修复 | 证据 |
|---|---|---|
| `scope=none` 写入可能拿到 undefined store 并崩溃 | `writeStore` 明确拒绝 `scope=none` 和未启用 store，返回 `E_MEMORY_DISABLED` | `memory.test.ts` scope none；`memory-tools.test.ts` scope none |
| reflection 失败路径不关闭 scope | 新增 `endReflection` 统一处理 missing worktree、missing task、dirty、validation、terminal child、recovery；失败 revoke，merged/conflict close | `memory-reflection.test.ts` missing worktree/dirty/recovery missing task |
| 真实 reflection 子会话报 `E_WRITE_SCOPE: write scope not found` | 宿主把 memory repo 当作 memory worktree 的 controlRoot，子实例读 `<memory repo>/.omo/scopes`。现在 scope 创建后 mirror 到 memory repo `.omo/scopes`，并用 `.git/info/exclude` 忽略 `.omo/`；guard 绑定 `scope.projectRoot` 而不是实例 layout.project | 真实 reflection merged commit `d47ebd9`；单元 `writeScopeForSession` memory repo 实例 |
| 中文 prompt 自动召回失效 | `queryForRecall` 改为 Unicode 分词，CJK 去停用字符后生成 bigram | `memory-tools.test.ts` 中文 auto recall |
| A-20.3 跨会话 | 第二个真实 main session 搜索成功 | `real-host/second-session-context.json` |
| A-20.5 prompt 不落盘 | 真实 reflection run 只含 promptDigest/promptPreview，marker 不在 repo/run | `real-host/second-session-and-reflection.json` |
| A-20.14 真实 reflection | 真实 `/reflect` 合并 commit，scope closed，worktree 清理 | `real-host/reflection-run.json`、`second-session-and-reflection.json` |

## 2. 基线与范围

| 项 | 值 |
|---|---|
| WriteScope 基线 | P3.1 PASS with limitations，174 pass |
| P3.2 后全量 | 230 pass / 0 fail / 1001 expect / 27 files |
| memory 专项 | 28 pass / 0 fail / 119 expect / 3 files |
| no-false-success | empty=1，fail=1，pass=0 |
| 宿主 | OpenCode 2.4.2 |
| 运行时 | Bun 1.4.4，macOS arm64 |
| 范围外 | Team、TUI 计划/ledger/artifact 视图、docs 独立 agent |

Phase 2 的权限、控制面、plan/quick gate、ledger、worktree、gate、recovery 边界不变。`.omo/memory` 已加入控制面 deny。

## 3. 交付物

| 交付物 | 文件 | 状态 |
|---|---|---|
| 配置、默认值、项目级收窄 | `src/types.ts`、`src/config/defaults.ts`、`src/config/load.ts` | 完成 |
| 存储布局、控制面 | `src/storage/layout.ts`、`src/permissions.ts` | 完成 |
| secret 扫描与脱敏 | `src/memory/secrets.ts` | 完成 |
| frontmatter 解析/序列化 | `src/memory/frontmatter.ts` | 完成 |
| git repo 协议、写入、搜索、编译、status、fact 写 | `src/memory/repo.ts` | 完成 |
| store 路径 | `src/memory/paths.ts` | 完成 |
| memory 工具 | `src/memory/tools.ts` | 完成 |
| memory 命令 | `src/memory/commands.ts` | 完成 |
| reflection worktree、registry、spawn、merge、recover | `src/memory/reflection.ts`、`src/memory/worktree-registry.ts` | 完成 |
| facts | `src/memory/facts.ts` | 完成 |
| 自动召回 | `src/memory/recall.ts` | 完成 |
| plugin 接线 | `src/plugin.ts`、`src/context.ts`、`src/recovery.ts` | 完成 |
| memory WriteScope 认可 | `src/write-scope.ts` 的 `kind: "memory"` 分支 | 完成 |
| 单元测试 | `test/unit/memory.test.ts`、`memory-reflection.test.ts`、`memory-tools.test.ts` | 24 pass |
| 文档 | `README.md`、`docs/commands.md`、`docs/configuration.md` | 完成 |
| 真实宿主证据 | `phase3-evidence/memory/real-host/` | 完成 |

## 4. 数据模型

### 4.1 Memory store

```text
<project>/.omo/memory/
  repo/
    .git/
    .gitignore          # runtime/, *.tmp, .DS_Store
    README.md           # 初始化提交
    system/
    reference/
    people/
    skills/
  runtime/
    locks/
    receipts/
    reflection/
      worktrees/<runID>.json
      runs/<runID>.json
    facts-queue/
    dream/runs/
    recall/ledger/
```

用户 store 同构，根为 `memory.userDir`（默认 `~/.omo/memory/user`）。项目 store 独立 git repo，不进入产品提交；初始化时如果项目是 git repo 且 `.omo/memory` 未被忽略，会追加 `.omo/memory/` 到项目 `.gitignore`。repo 不配置 remote。

### 4.2 文件

memory 文件是带严格 YAML frontmatter 的 markdown：

```md
---
description: "项目使用 bun test"
kind: "fact" | "decision" | "person" | "project" | "agreement" | "note"
tags: ["bun", "test"]
expires: "2027-01-01T00:00:00.000Z"
read_only: true
provenance: "..."
---
body
```

规则：

- `description` 必填、非空、<= 200 字符。
- 路径只允许 `system/<name>.md`、`reference/<topic>.md`、`people/<name>.md`、`skills/<name>/SKILL.md`。
- 单文件 <= `memory.maxFileBytes`。
- `read_only: true` 只允许用户命令或人工编辑；agent 写入返回 `E_MEMORY_READ_ONLY`。
- 过期文件不再编译，但保留到 retention 清理。

### 4.3 Receipt 与 reflection run

`MemoryWriteReceipt` 写入 `runtime/receipts/<id>.json`，字段：`scope`、`repo`、`commit`、`affectedPaths`、`reason`、`author`、`at`、`bytes`、`secretScan`。git commit 是内容权威，receipt 是审计副本。

`ReflectionRun` 写入 `runtime/reflection/runs/<id>.json`，字段：`scope`、`trigger`、`status`、`sessionID`、`taskID`、`worktree`、`branch`、`writeScopeID`、`startedAt`、`completedAt`、`outcome`、`changedPaths`、`commit`、`error`、`promptDigest`、`promptPreview`。facts 和 dream 各有自己的 run 记录，不混入 reflection。

## 5. 写入与读取协议

### 5.1 写入

```text
writeMemory(scope, reason, operation)
  -> acquire runtime/locks/memory-write.lock
  -> repo status 必须 clean
  -> 读取 HEAD 目标文件，应用操作
  -> 校验路径、frontmatter、大小、secret、read_only
  -> 写文件（0600），git add -A 只加受影响路径
  -> git commit -m "memory: <reason>"
  -> 写 receipt
  -> release lock
```

失败：

| 场景 | 错误码 |
|---|---|
| memory 未启用 | `E_MEMORY_DISABLED` |
| repo dirty | `E_MEMORY_DIRTY` |
| 锁超时 | `E_MEMORY_LOCKED` |
| 路径逃逸/非法 | `E_MEMORY_PATH` |
| 缺 description/非法 frontmatter | `E_MEMORY_FRONTMATTER` |
| secret | `E_MEMORY_SECRET` |
| 超大小 | `E_MEMORY_TOO_LARGE` |
| 操作无变化/目标不存在 | `E_MEMORY_PATCH` |
| read_only 被 agent 修改 | `E_MEMORY_READ_ONLY` |
| git 失败 | `E_MEMORY_GIT` |
| reflection merge 冲突 | `E_MEMORY_MERGE_CONFLICT` |

commit 失败时只恢复本次 affected paths，并 `git reset --mixed HEAD` 清 index，不 reset 整个工作树。

### 5.2 读取

- `memory_search` 只读 committed HEAD，支持多词 AND 和引号短语；路径、description、body 加权；excerpt 最多 400 字符并 redact secret。
- `memory_read` 从 HEAD 读，按行 offset/limit，返回 bytes 和 truncated，正文 redact。
- `memory_status` 返回 repo/HEAD/dirty/branch/files/lastReceipt；dirty 时编译跳过并给 diagnostic。
- 编译块只在 HEAD 变化时注入 system prompt：`system/` 编译正文，`reference/`/`people/`/`skills` 只编译路径和 description；过期跳过；项目 store 优先，同名用户文件跳过并记 diagnostic。

## 6. 接口

### 6.1 工具（main-only，默认关闭时不注册）

| 工具 | 输入 | 输出 |
|---|---|---|
| `memory` | command、scope、reason、file_path、old_path、new_path、old_string、new_string、insert_line、insert_text、description、file_text、input | message、commit、affectedPaths、receiptPath |
| `memory_apply_patch` | scope、reason、patch（JSON 操作数组） | message、commit、affectedPaths |
| `memory_search` | query、scope、limit | results（path、description、excerpt、score） |
| `memory_read` | path、scope、offset、limit | path、text、bytes、truncated |
| `memory_status` | scope | stores、counts、compile diagnostics |

### 6.2 命令

| 命令 | 效果 |
|---|---|
| `/memory-status` | 状态、HEAD、dirty、计数、最后 receipt |
| `/memory-search <query>` | 词法搜索 |
| `/memory-forget <path> confirm` | 用户确认后删除并 commit；缺 confirm 拒绝 |
| `/reflect [focus]` | 手动 reflection |
| `/dream` | 维护报告 |
| `/memory-facts` | 从当前会话脱敏摘要提取事实 |

### 6.3 事件与日志

日志只写 scope、commit、路径数、字节数、耗时，不写正文、prompt 或 secret。`memory.write`、`memory.recall`、`memory.reflect.start`、`memory.reflect.merged`、`memory.facts.start/done`、`memory.dream` 均已接线。

## 7. Memory reflection worktree 与 createWriteScope

### 7.1 问题

P3.1 的 `createWriteScope` 只接受 host `worktree.list` 中的非 root 条目。memory reflection worktree 是 memory repo 的 git worktree，不是项目 repo 的 host worktree，因此 host 列表永远不会包含它。

### 7.2 决定

- memory runtime 在 `<project>/.omo/memory/runtime/reflection/worktrees/<runID>.json` 注册 worktree，字段 `runID`、`repo`、`worktree`、`branch`、`status`、`createdAt`、`updatedAt`。
- reflection worktree 放在项目控制面之外：`$OMO_V2_MEMORY_WORKTREE_ROOT`（测试）或 `~/.omo/omo-v2/memory-worktrees/<projectKey>/<runID>`。原因是 `.omo/memory` 是控制面 deny，child 必须能写 worktree，同时又不能写 `.omo`。
- `createWriteScope(kind: "memory")`：
  - 要求 worktree canonical、存在、非 symlink、不是项目根、且不在项目内。
  - 要求注册表 entry active、runID 匹配、worktree 匹配、repo 是已启用的 memory store。
  - 运行 `git -C <repo> worktree list --porcelain`，确认 worktree 确实是该 repo 的 worktree。
  - `nodeID` 必须等于 `runID`。
- `kind: "dag"` 仍然只接受 host 注册的 worktree，不放松。
- 注册表和控制面均由插件写；模型文件工具无法伪造。

### 7.3 优点与代价

优点：复用 P3.1 的 scope 生命周期、TTL、maxTasks、child permissions、tool hook、shell guard；memory 只在 runtime 加一个注册表，不引入第二套路径 ACL。

代价：多一个注册表文件和 git worktree 校验；worktree 不在项目内，审计时要同时看 registry 和 git worktree list。测试和报告都覆盖了这两个证据。

### 7.4 真实宿主实例边界与 scope mirror

真实 reflection 第一次运行时，子会话的每次 write/edit/shell 都返回 `E_WRITE_SCOPE: write scope not found`。插件日志显示宿主把 memory repo 当成 memory worktree 的 controlRoot：

```text
directory: /Users/.../memory-worktrees/<projectKey>/<runID>
controlRoot: <project>/.omo/memory/repo
isWorktree: true
```

因此子实例的 `layout.scopes` 是 `<memory repo>/.omo/scopes`，而 scope 原本只写在真实项目的 `.omo/scopes`。修复：

1. `startReflection` 创建 scope 后把 record mirror 到 `<memory repo>/.omo/scopes/<id>.json`。
2. `ensureRepo` 在 memory repo 的 `.git/info/exclude` 写 `.omo/` 和 `runtime/`，mirror 不会让 repo dirty。
3. `writeScopeForSession` 用 `scope.projectRoot` 构造 binding，不再要求子实例的 `layout.project` 等于 scope 的真实项目根；parent、cwd、metadata、worktree 仍逐项校验。
4. `endReflection` 在 close/revoke 后同步 mirror 的 status。

DAG 写节点仍使用 host worktree，host 的 controlRoot 保持真实项目，不受这个 seam 影响。

## 8. 真实宿主证据

环境：`/tmp/omo-v2-test/p32-memory-host`，OpenCode 2.4.2，模型 `opencode/deepseek-v4.1-flash-free`，memory.enabled=true，recall.enabled=true。

| 场景 | 操作 | 结果 | 证据 |
|---|---|---|---|
| 写入 | main 调 `memory create` | commit `4d30215`，receipt `memreceipt_mx4gh3hde7158d981791`，文件存在 | `real-host/memory-acceptance.json`、`memory-main-context.json` |
| 召回 | main 调 `memory_search` | 命中 `reference/projects/test-command.md` | `memory-main-context.json` |
| 读取 | main 调 `memory_read` | 返回 frontmatter 和正文 | `memory-main-context.json` |
| secret | main 写 `sk-proj-...` | `E_MEMORY_SECRET`，无文件 | `memory-secret-context.json` |
| 默认关闭 | DAG 环境 memory.enabled=false | `toolsBefore` 无 memory 工具 | `../dag/real-host/` 的 plugin 日志 |

## 9. 验收矩阵（A-20）

| 编号 | 场景 | 状态 | 证据 |
|---|---|---|---|
| A-20.1 | 默认关闭，无工具、无 block | PASS | `memory.test.ts` default-off；DAG 真实 host `toolsBefore` 无 memory |
| A-20.2 | 显式启用写入、commit、receipt | PASS | `memory.test.ts`；真实 host receipt 和 git log |
| A-20.3 | 跨会话召回 | PASS | 第二个真实 main session 命中首个 session 写入的文件；`real-host/second-session-context.json` |
| A-20.4 | secret 拒绝/脱敏 | PASS | 单元 + 真实 host `E_MEMORY_SECRET` |
| A-20.5 | 不存完整 prompt | PASS | 真实 reflection marker 不在 memory repo 和 run；run 只有 promptDigest/promptPreview；facts 单元只写事实和 digest |
| A-20.6 | 删除 | PASS | 单元 delete，commit 后搜索不到 |
| A-20.7 | rename | PASS | 单元 rename，commit 和内容保留 |
| A-20.8 | dirty 拒绝写 | PASS | 单元 `E_MEMORY_DIRTY` |
| A-20.9 | reflection 冲突 | PASS | 单元 `E_MEMORY_MERGE_CONFLICT`，worktree 保留 |
| A-20.10 | 显式召回 | PASS | 单元 + 真实 host `memory_search` |
| A-20.11 | 自动召回 | PASS | `memory-tools.test.ts` gated、limit、ledger 去重 |
| A-20.12 | 过期不编译 | PASS | `memory.test.ts` compiled block |
| A-20.13 | facts | PASS | `memory-reflection.test.ts` digest-only fact 文件 |
| A-20.14 | reflection | PASS | 真实 `/reflect` merged，commit `d47ebd9`，changedPaths 1，scope closed，worktree 清理；单元 merged/conflict/read_only |
| A-20.15 | dream | PASS | 单元维护报告，不删除文件 |
| A-20.16 | 无遥测 | PASS | repo 无 remote；实现无网络调用 |
| A-20.17 | 控制面 | PASS | `permissions.test.ts`、`dag-tools.test.ts` `isControlPath` |
| A-20.18 | Phase 2 回归 | PASS | `regression/logs/full-tests.txt` 230 pass |

## 10. 偏差、限制与未验证项

1. judge 模式未实现真实 judge；`recall.mode=judge` 仍走 lexical，并在 ledger 记录 mode。
2. facts 自动触发依赖 idle settle 计数和只读 child，真实宿主只验证了工具面，没有跑完整会话结束到 facts 写入。
3. reflection 自动触发（step-count/compaction）只接了 step-count 的 turn 计数近似；真实宿主用手动 `/reflect` 验证。
4. 用户 store 只有单元路径验证，没有真实 host user store 写入。
5. dream 只做过期/重复扫描报告，不自动合并、不自动删除；这与设计默认不删除一致，但不是完整 dream 合并。
6. 真实 SIGKILL 后的 memory runtime 恢复未验证；单元覆盖 dirty、lock、reflection 恢复路径。
7. 编译块注入依赖 session metadata 的 `memoryCommit`，同一 commit 不重复注入；host 重载会重新注入一次，未造成重复内容但会多一段相同 block，已在日志中可见。
8. `.omo/memory` 首次初始化会修改项目 `.gitignore`；只在项目是 git repo 且未被忽略时发生。
9. memory reflection worktree 的 controlRoot 是 memory repo，scope mirror 会把 record 复制到 `<memory repo>/.omo/scopes`；这是宿主实例边界的结果，不影响真实项目 scope 的权威状态。

## 11. 复跑命令

```bash
cd /Users/zyno/Developer/draft/omo-research/packages/omo-v2
TMP=$(mktemp -d)
TMPDIR="$TMP" NODE_COMPILE_CACHE="$TMP/node-compile-cache" \
BUN_RUNTIME_TRANSPILER_CACHE_PATH="$TMP/bun-transpiler" \
bun test test/unit/memory.test.ts test/unit/memory-reflection.test.ts test/unit/memory-tools.test.ts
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
bun .omo/ulw-research/20261129-v2-pre-design/phase3/phase3-evidence/memory/real-host/memory-acceptance.ts
```

## 12. 证据索引

| 文件 | 内容 |
|---|---|
| `real-host/second-session-and-reflection.json` | A-20.3、A-20.5、A-20.14 的真实 host 摘要 |
| `real-host/second-session-context.json` | 第二 session 的 memory_search 结果 |
| `real-host/reflection-run.json` | 真实 reflection run、commit、scope |
| `real-host/second-session-and-reflection.log` | 运行日志 |
| `real-host/memory-acceptance.json` | 写入、召回、secret 的结果摘要 |
| `real-host/memory-main-context.json` | main 的 memory create/search/read 工具结果 |
| `real-host/memory-secret-context.json` | secret 拒绝上下文 |
| `real-host/run.log` | 真实宿主运行日志 |
| `../regression/logs/focused-memory.txt` | 28 pass / 0 fail / 119 expect |
| `../regression/logs/full-tests.txt` | 230 pass / 0 fail / 1001 expect / 27 files |
| `../regression/audit/audit-exits.txt` | empty=1，fail=1，pass=0 |

## 13. 下一步

P3.3 DAG 已完成并入本阶段报告。P3.4 docs 独立 agent 仍未开始；judge、facts/reflection 自动触发的真实宿主验证和用户 store 验证列为后续工作。
