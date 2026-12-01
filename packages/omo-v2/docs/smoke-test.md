# Smoke test

目标：从零在一个临时项目里证明插件加载、单 main、计划批准与一次执行。

前置：OpenCode `v2.4.2`；本包路径已知（下称 `$PLUGIN`）。

## 1. 临时配置与项目

```bash
RUN=$(mktemp -d /tmp/omo-v2-smoke-XXXXXX)
mkdir -p "$RUN/config" "$RUN/project"
PLUGIN=/absolute/path/to/packages/omo-v2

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

## 6. 清理

```bash
# 停掉 serve 进程
kill <serve-pid>
rm -rf "$RUN"
```

不要在真实项目或真实 `~/.omo` 上做 smoke test；上面的 `OPENCODE_CONFIG_DIR` 与 `OMO_V2_CONFIG_GLOBAL` 保证隔离。
