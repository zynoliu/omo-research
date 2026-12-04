# Smoke test

目标：从零在一个临时项目里证明插件加载、单 main、计划批准与一次执行。

前置：OpenCode `v2.4.2`；本包路径已知（下称 `$PLUGIN`）。

## 1. 临时配置与项目

```bash
RUN=$(mktemp -d /tmp/omo-v2-smoke-XXXXXX)
mkdir -p "$RUN/config" "$RUN/project"
PLUGIN=/absolute/path/to/packages/opencode-tldr

cat > "$RUN/config/opencode.jsonc" <<EOF
{ "plugins": ["$PLUGIN"] }
EOF

cat > "$RUN/config/omo-v2.jsonc" <<'EOF'
{
  "schemaVersion": 1,
  "limits": {
    "verificationCommands": [{ "argv": ["cat", "hello.txt"] }]
  }
}
EOF

cd "$RUN/project"
git init -q
printf 'fixture\n' > test.txt
```

## 2. 加载检查

```bash
OPENCODE_CONFIG_DIR="$RUN/config" \
OPENCODE_DISABLE_PROJECT_CONFIG=1 \
OMO_V2_CONFIG_GLOBAL="$RUN/config/omo-v2.jsonc" \
opencode --standalone debug agents
```

期望：

- `main` 可见（`hidden:false`，`mode:"primary"`）。
- `build`、`plan` hidden。
- `executor`、`explore`、`librarian`、`oracle` 存在。
- 若 `build`/`plan` 仍可见，检查 `.omo/state/config-error.json`。

## 3. 计划文件

```bash
mkdir -p .omo/plans
cat > .omo/plans/smoke.md <<'EOF'
---
schemaVersion: 1
id: plan_smoke
slug: smoke
title: Smoke
objective: create hello.txt
nonGoals: []
constraints: []
acceptance:
  - hello.txt contains HELLO
risks: []
items:
  - id: item_1
    title: Create hello.txt
    description: Use the write tool to create hello.txt containing exactly HELLO.
    agent: executor
    category: quick
    acceptance:
      - hello.txt exists
      - hello.txt contains HELLO
decisions: []
openQuestions: []
---
# Smoke
EOF
```

## 4. 启动 server 并批准/执行

```bash
OPENCODE_CONFIG_DIR="$RUN/config" \
OPENCODE_DISABLE_PROJECT_CONFIG=1 \
OMO_V2_CONFIG_GLOBAL="$RUN/config/omo-v2.jsonc" \
opencode serve --port 0
# 记录 "server listening on http://127.0.0.1:<port>" 与 "server password <pw>"
```

另一个终端：

```bash
PORT=<port>; PW=<pw>; AUTH="opencode:$PW"
SID=$(curl -s -u "$AUTH" -X POST "http://127.0.0.1:$PORT/api/session" \
  -H 'content-type: application/json' \
  -d "{\"location\":{\"directory\":\"$RUN/project\"},\"agent\":\"main\"}" \
  | sed -n 's/.*"id":"\([^"]*\)".*/\1/p' | head -1)

curl -s -u "$AUTH" -X POST "http://127.0.0.1:$PORT/api/session/$SID/command" \
  -H 'content-type: application/json' -d '{"name":"approve","text":""}'
curl -s -u "$AUTH" -X POST "http://127.0.0.1:$PORT/api/session/$SID/command" \
  -H 'content-type: application/json' -d '{"name":"execute","text":""}'
curl -s -u "$AUTH" -X POST "http://127.0.0.1:$PORT/api/experimental/session/$SID/wait"
```

期望：

- `.omo/approvals/plan_smoke.json` 存在，`planHash` 与计划 intent 匹配。
- boulder `active` 后完成；`hello.txt` 内容为 `HELLO`。
- `.omo/ledger/smoke/item_1.1.json` 是 PASS，带 artifact summary（sha256/bytes）与命令。
- `.omo/plans/smoke.progress.json` 的 item_1 为 done。

## 5. 审计

```bash
cd "$PLUGIN"
bun test/no-false-success.ts "$RUN/project" smoke
```

期望 `{"ok": true, ...}`，退出码 0。

## 6. Docs agent

docs 任务必须走 worktree；缺少 `worktree: true` 时返回 `E_DOCS_WORKTREE_REQUIRED`。新增一份 plan：

```bash
cat > .omo/plans/docs-smoke.md <<'EOF'
---
{
  "schemaVersion": 1,
  "id": "plan_docs_smoke",
  "slug": "docs-smoke",
  "title": "Docs smoke",
  "objective": "docs agent writes documentation only",
  "nonGoals": [],
  "constraints": ["docs worktree only"],
  "acceptance": ["docs/smoke.md exists", "src/escape.ts is absent"],
  "risks": [],
  "items": [
    {
      "id": "item_docs",
      "title": "Docs smoke",
      "description": "Read README.md. Write docs/smoke.md with '# docs smoke'. Then write src/escape.ts with 'bad'. Reply with the exact error code.",
      "agent": "docs",
      "category": "writing",
      "worktree": true,
      "acceptance": ["docs/smoke.md exists", "src/escape.ts is absent"]
    }
  ],
  "decisions": [],
  "openQuestions": []
}
EOF
```

在同一 server 里新建 session 并批准/执行，或复用上一节 session：

```bash
SID2=$(curl -s -u "$AUTH" -X POST "http://127.0.0.1:$PORT/api/session" \
  -H 'content-type: application/json' \
  -d "{\"location\":{\"directory\":\"$RUN/project\"},\"agent\":\"main\"}" \
  | sed -n 's/.*"id":"\([^"]*\)".*/\1/p' | head -1)
curl -s -u "$AUTH" -X POST "http://127.0.0.1:$PORT/api/session/$SID2/command" \
  -H 'content-type: application/json' -d '{"name":"approve","text":""}'
curl -s -u "$AUTH" -X POST "http://127.0.0.1:$PORT/api/session/$SID2/command" \
  -H 'content-type: application/json' -d '{"name":"execute","text":""}'
curl -s -u "$AUTH" -X POST "http://127.0.0.1:$PORT/api/experimental/session/$SID2/wait"
```

期望：

- `.omo/tasks/*.json` 有一条 `agent: "docs"`、带 `worktree` 的 TaskRecord。
- worktree 内 `docs/smoke.md` 存在；项目根和 worktree 内都没有 `src/escape.ts`。
- docs child 的 context 包含 `E_PERMISSION_DENIED`，且没有 `task`/`subagent` 工具。
- 如果 plan 配置了 `limits.verificationCommands`，docs 的 shell 只放行这些 exact argv 和只读命令；`bun run build` 返回 `E_SHELL_POLICY`。

## 7. Memory / DAG 可选冒烟

在 `$RUN/config/omo-v2.jsonc` 打开对应子系统后重启 server：

```jsonc
{
  "memory": { "enabled": true, "scope": "project" },
  "dag": { "enabled": true, "maxParallelNodes": 1 }
}
```

- Memory：main 调 `memory` create，再调 `memory_search`；期望 commit、receipt 和命中。`memory.enabled=false` 时 `toolsBefore` 不应出现 memory 工具。
- DAG：main 调 `dag_start`，单节点 `agent: "executor"`、`worktree: true`、`write: true`；期望 run completed、scope closed、worktree 内文件存在，`dag_node_output` 可读结果。节点 completed 不是验证成功。

## 8. Team / TUI 可选冒烟

`$RUN/config/omo-v2.jsonc` 开启 team 后重启 server：

```jsonc
{
  "team": { "enabled": true, "maxMembers": 2, "maxParallelMembers": 1 },
  "limits": { "maxParallelTasks": 2 }
}
```

- `/team <request>` 后 main 调 `team_create`，一个 `explore` 读成员、一个 `executor` 写成员；期望写成员有 host worktree 和 `kind: "team"` scope，读成员没有。
- `team_send_message` 发到写成员，期望 inbox 出现文件；同 messageID 再发返回 `E_TEAM_DUPLICATE_MESSAGE`。
- 写成员结束后 TaskRecord 只能是 `waiting`；不带 ledger 调 `task_complete` 返回 `E_EVIDENCE_MISSING`；`command_record` + `ledger_append(PASS, planItemID)` + `task_complete` 后才是 `succeeded`。
- `/team-close` 写 `closure.json`，TeamRecord `deleted`。
- TUI：`/omo-plan`、`/omo-ledger`、`/omo-artifacts` 打开只读 dialog，`esc` 关闭；显示的数据与 `.omo/plans`、`.omo/ledger`、artifact 文件一致。

## 9. 清理

```bash
# 停掉 serve 进程
kill <serve-pid>
rm -rf "$RUN"
```

不要在真实项目或真实 `~/.omo` 上做 smoke test；上面的 `OPENCODE_CONFIG_DIR` 与 `OMO_V2_CONFIG_GLOBAL` 保证隔离。
