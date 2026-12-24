# decision_trace_upload/v1 —— 对局决策数据自动后台上传契约

> 2026-12-25 · B 轨产品化数据回流（ADR-530 / ADR-531 / ADR-536）。客户端 -> 服务端。

## 1. 前置与同意（缺一即 403，客户端静默跳过）

1. 已登录（`Authorization: Bearer <token>`）；
2. 隐私政策已同意，且同意时间不早于 v2 生效点（北京时间 2026-12-25 00:00 =
   `2026-12-24T16:00:00Z`）——旧用户须先经全文重同意门刷新 `privacy_consent_at`；
3. 「上传对局记录帮助改进 AI」总开关开启（服务端 `battle_summary_upload_opt_in != 0`；
   新注册用户默认开启，设置页由用户控制）。

## 2. 请求

`POST /analytics/decision-traces`，`Content-Type: application/json`，body：

```json
{
  "schema": "decision_trace_upload/v1",
  "rows": [ { "schema": "realtime_decision_sample/v1", ... },
            { "schema": "decision_trace_overlay/v1", ... } ]
}
```

- `rows`：1..=500 行；单请求 <= 4MB；单行 <= 512KB；
- 行 schema 仅允许 `realtime_decision_sample/v1` 与 `decision_trace_overlay/v1`；
- 每行必须含非空 `sessionId`（<=128 字符）；
- **禁止键**（递归扫描，命中整批 400）：`truth` / `truth_*` / `hiddenTruth` / `hidden_*` /
  `true_*` / `hidden_skills` / `hidden_lead` / `enemy_hidden_config` / `uid` / `playerId` /
  `myPlayerId` / `nickname` / `accountId` 等；客户端扫描样本时主动剥离顶层 `myPlayerId`。
- `decision_trace_overlay/v1` 允许晚到：以新批次追加，同一 session 多批在离线导出时合并。

## 3. 响应

- `200 {"accepted":true,"duplicate":false,"rows":N,"sha256":"...","receivedAt":"..."}`；
- 相同账号下相同 rows 规范化内容 -> `{"accepted":true,"duplicate":true,...}`（幂等）；
- `400`：schema/字段/禁用键/超限；`403`：未同意 / 未重同意 / 上传开关关闭；
  `413`：请求体超限。

## 4. 存储与离线回流

- 服务端：`$DECISION_TRACE_DIR/<account>/<sha256>.jsonl` + `<sha256>.meta.json`
  （默认 `./data/decision_traces`，容器内 `/app/data/decision_traces` 持久卷）；
- 导出：`deploy/scripts/loy_export.sh decision_traces` -> NAS 备份；
- 本地整理：`python tools/ml/export_decision_traces.py --input <dir> --out-dir <dir>` -> 去重合并的
  `decision_samples.jsonl` / `decision_trace_overlays.jsonl` / `manifest.json`；
- 合成：`python tools/ml/build_decision_trace_v1.py --input ... --overlay ...` -> `decision_trace/v1`；
- 分析：`python tools/ml/analyze_decision_trace.py ...`（候选假设，不自动改产品行为）。

## 5. 客户端游标与重试（Windows 主窗）

- 本地 `app_data_dir/decision_trace_upload_state.json` 保存 `samplesOffset` / `overlaysOffset`（字节）；
- 扫描只读完整行，不跨未写完尾行；`decision_trace_upload_scan` 返回本批 rows + 下一游标 + `hasMore`；
- 上传成功后 `decision_trace_upload_ack` 单调推进游标；失败或未登录/未同意/开关关时保留游标；
- 触发：启动 3s 后 + 每 30s + 网络恢复 + 对局结算 / LLM 侧车追加；不阻塞对局、失败静默。
