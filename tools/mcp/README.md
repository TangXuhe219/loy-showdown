# MCP：验证队列（loy-verify）

> **一句话**：让其他会话不用读文档就知道「该验什么、验完了往哪写」——一个查询工具 + 一个回填工具。
> **上游**：ADR-318（P0 三件套之一）、`docs/verify/README.md`（判据与所有权）。
> **状态**：P0（2026-11-09），stdio 起步；`claim`（租约）按 ADR-318 §三 排到 P1。

## 工具

| 工具 | 作用 | 副作用 |
|---|---|---|
| `verify_queue` | 列每车每站还差哪些判据（含「独占局」标记） | 无（只读） |
| `verify_record` | 回填一条判读结论 | 追加一行 `docs/verify/results.jsonl`（幂等） |

两者都直接调用 `tools/verify/plan.py` 的函数，**不复制业务逻辑**；`verify_record` 的幂等键与 CLI 一致
（`sha256(item|check|build|result|date)[:16]`），所以 MCP 与 CLI 混用不会写重。

## 自测（不需要真客户端）

```bash
# 协议层：initialize / tools/list / tools/call / 通知不回包
python tools/mcp/verify_server.py --selftest

# 端到端：把三段 JSON-RPC 打进去，stdout 必须只有 JSON-RPC
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"verify_queue","arguments":{}}}' \
  | python tools/mcp/verify_server.py
```

## 注册（ZCode）

ZCode 的 MCP 配置在用户级 `config.json` 的 **`mcp.servers`** 下（现有 `node_repl` 就在同层），
每个 server 的键是 `command` / `args` / `env`。**合并**进去，别覆盖已有的 `node_repl`：

```json
{
  "mcp": {
    "servers": {
      "loy-verify": {
        "command": "python",
        "args": ["D:/VScodeWorkspace/loy_showdown/tools/mcp/verify_server.py"],
        "env": {}
      }
    }
  }
}
```

- 改配置属于用户侧动作（会写到仓库外），本仓库不代为修改。
- 其他客户端（Claude Desktop / Codex 等）同样按「stdio server + command/args」登记，路径换成绝对路径即可。
- 注册后让客户端重启/重连，先调 `tools/list` 确认能看到 `verify_queue` / `verify_record`。

## 边界

- **不做**：任务分配、租约、通知、权限、评论——按 ADR-318 §二 D2 全部 park。
- **不猜**：`verify_record` 只写你给的结论；判据是否成立由人和 `verify_realdevice.py` 决定，MCP 不替你判。
- **stdout 纪律**：stdout 只出 JSON-RPC（一行一条），任何日志必须走 stderr，否则客户端解析失败。
