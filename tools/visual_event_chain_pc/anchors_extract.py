"""B3-6 阶段入口：锚点对 `(t_pkt, t_frame)` 提取（销 1-1 遗留「每场 ≥3 全 pending」）。

锚源（ADR-041 §7.2 PC 侧适配版）：
- **A′ 采集起点对锚**：协议侧最早帧 `t_wall` ↔ 分片录制起点 `t_start_wall`（`*_parts.ndjson`）。
  两者为**不同进程的启动时刻**（精度受启动抖动限制）⇒ 仅作粗对齐，登记近似；
  视觉侧已按 §6.3 归一（−28800s）后与包钟同面。
- **B 事件配对（主来源）**：协议 `0x1316`（阵容快照，窗内）× 视觉横幅事件时刻，最近邻配对
  （复用 `stage4_reconcile.pair_nearest`；启发式，登记近似）。

产物：`<video基名>_anchors.ndjson`（campaign 目录惯例命名），每行 =
`{schema, t_pkt, t_frame, method, source, provenance}`（`t_pkt` / `t_frame` 为 µs，与
`turn_align.AlignAnchor` 同键同单位）。**DoD 判定 = 非空且 ≥3 对**（`turn_align` 求解硬约束）；
不足 ⇒ `anchors_sufficient=false` + 实数如实落盘（**禁硬凑**，L1-019）。

合规：✅ 符合 L1-016（口径取自 ADR-041 §7 / turn_align 契约）、L1-019（近似登记、不足不凑）、
      L2-008（单组件 ≤200 行）、L2-011（配对复用 stage4 单一实现）。
"""

from __future__ import annotations

import json
from dataclasses import fields as dc_fields
from pathlib import Path
from typing import Any, Optional

from . import CHAIN_NAME, CHAIN_VERSION, InputError
from . import atomic, anchor_content, clock, stage4_reconcile

#: 锚点产物 schema 标识（与 turn_align.AlignAnchor 键同源；本链自有产物，登记实施记录 §九）
ANCHORS_SCHEMA = "align_anchor/v1"
#: DoD：锚点对数下限（`turn_align.fit_linear_1d` 中心化最小二乘 ≥3 点才成立）
ANCHORS_MIN = 3


def _import_align_anchor() -> Any:
    """取 `turn_align.AlignAnchor`（锚点键名真相源；dataclass 字段名即产物键）。"""
    from protocol import turn_align  # noqa: E402  tools/ 已在 sys.path

    return turn_align.AlignAnchor


#: 锚点键名（T-7：取自真相源 dataclass 字段，禁复制字面量副本；顺序 = t_pkt, t_frame）
ANCHOR_FIELD_PKT, ANCHOR_FIELD_FRAME = (f.name for f in dc_fields(_import_align_anchor()))
METHOD_A_PRIME = "a_prime_capture_start"
METHOD_B_PAIR = "b_event_pair"
METHOD_B_CONTENT = "b_event_pair_content"
#: A′ 覆盖窗放宽（µs）：协议最早帧须落在录制起点附近才可作起点对锚（超出 ⇒ 不采信，不硬凑）
A_PRIME_MAX_SKEW_S = 3600.0


def _load_parts_t_start(parts_ndjson: Optional[Path], video_stem: str) -> tuple[float, str]:
    """从 `*_parts.ndjson` 取分片录制起点 `t_start_wall`（秒；局部 POSIX）。

    优先取 `file` 字段命中 `<video_stem>` 的行；无命中则要求**单分片**文件（多分片必须逐片
    建 Recording，§6.4，禁混取），否则抛（不猜，L1-019）。
    """
    if parts_ndjson is None:
        raise InputError("输入非法（B3-6）：缺少 --parts-ndjson（A′ 起点对锚无帧钟真值）")
    target = Path(parts_ndjson)
    if not target.is_file():
        raise InputError(f"输入非法（B3-6）：parts ndjson 不存在 {target}")
    rows: list[dict[str, Any]] = []
    for line_no, raw in enumerate(target.read_text(encoding="utf-8-sig").splitlines(), start=1):
        text = raw.strip()
        if not text.startswith("{"):
            continue
        try:
            item = json.loads(text)
        except json.JSONDecodeError as exc:
            raise InputError(f"parts ndjson 损坏（{target.name} 第 {line_no} 行）：{exc}") from exc
        if isinstance(item, dict) and item.get("t_start_wall") is not None:
            rows.append(item)
    matched = [row for row in rows if Path(str(row.get("file") or "")).stem == video_stem]
    if matched:
        return float(matched[0]["t_start_wall"]), str(target)
    if len(rows) == 1:
        return float(rows[0]["t_start_wall"]), str(target)
    raise InputError(
        f"输入非法（B3-6）：parts ndjson 无 <video_stem={video_stem}> 命中行且非单分片"
        f"（{len(rows)} 片）；多分片须逐片对齐（§6.4，禁混取）"
    )


def run_anchors(
    out_dir: Path, *, protocol_ndjson: Optional[Path] = None, verify_out: Optional[Path] = None,
    parts_ndjson: Optional[Path] = None, pair_window_s: float = 10.0,
) -> dict[str, Any]:
    """跑 B3-6：A′ + B 类锚点提取 → 写 `<video基名>_anchors.ndjson` + 审计（含 DoD 判定）。"""
    out = Path(out_dir)
    visual_path = out / "visual_events.ndjson"
    if not visual_path.is_file():
        raise InputError(f"输入非法（B3-6）：视觉事件产物不存在 {visual_path}（须先跑 B3-3）")
    visual_rows = [
        json.loads(line)
        for line in visual_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    visual_times = sorted(
        int(row["t_frame"]) for row in visual_rows if row.get("t_frame") is not None
    )
    if not visual_times:
        raise InputError("输入非法（B3-6）：visual_events 无可用 t_frame（无从建锚，不猜）")

    protocol, protocol_source = stage4_reconcile.load_protocol_events(protocol_ndjson, verify_out)
    visual_session = next(
        (str(row.get("session")) for row in visual_rows if row.get("session")), None
    )
    if not visual_session:
        raise InputError("输入非法（B3-6）：visual_events 无 session（无法对 parts 分片定位，不猜）")
    anchors: list[dict[str, Any]] = []

    # ---- A′ 采集起点对锚（粗对齐；近似登记）----
    protocol_first = min((e[stage4_reconcile.FIELD_T_WALL] for e in protocol), default=None)
    if protocol_first is not None:
        t_start_wall_s, parts_source = _load_parts_t_start(parts_ndjson, Path(visual_session).stem)
        t_start_utc_us = clock.to_utc_us(int(round(t_start_wall_s * 1_000_000)))
        skew_s = abs(t_start_utc_us - protocol_first) / 1_000_000.0
        if skew_s <= A_PRIME_MAX_SKEW_S:
            anchors.append({
                "schema": ANCHORS_SCHEMA,
                ANCHOR_FIELD_PKT: protocol_first,
                ANCHOR_FIELD_FRAME: t_start_utc_us,
                "method": METHOD_A_PRIME,
                "source": protocol_source,
                "provenance": {
                    "parts_ndjson": parts_source,
                    "video": visual_session,
                    "t_start_wall_s": t_start_wall_s,
                    "skew_s": round(skew_s, 3),
                    "debt": "起点对锚=两进程启动时刻配对，精度受启动抖动限制，仅作粗对齐"
                            "（ADR-041 §7.2 A′，L1-019）",
                },
            })

    # ---- B 事件配对（主来源；启发式登记）----
    protocol_times = [e[stage4_reconcile.FIELD_T_WALL] for e in protocol]
    window_us = int(pair_window_s * 1_000_000)
    lineup_times = [e[stage4_reconcile.FIELD_T_WALL] for e in protocol if e.get(stage4_reconcile.FIELD_MSG_TYPE) == stage4_reconcile.LINEUP_MSG_TYPE]
    pairs = stage4_reconcile.pair_nearest(visual_times, lineup_times, window_us)
    for t_pkt, t_frame in pairs:
        anchors.append({
            "schema": ANCHORS_SCHEMA,
            ANCHOR_FIELD_PKT: t_pkt,
            ANCHOR_FIELD_FRAME: t_frame,
            "method": METHOD_B_PAIR,
            "source": protocol_source,
            "provenance": {
                "pairing": "0x1316 阵容快照 × 视觉横幅事件最近邻（窗宽内可能错配；"
                           "收敛路径=E-14/M3 键匹配，L1-019）",
                "window_s": pair_window_s,
            },
        })

    # ---- B′ 内容级配对（2026-09-20 增补：技能 id×100 相等 / 换人显示名交集）----
    # 注意：须喂**完整会话行**（含 payload）；load_protocol_events 返回的是裁剪行。
    full_rows: list[dict[str, Any]] = []
    if protocol_ndjson is not None and Path(protocol_ndjson).is_file():
        full_rows = [
            json.loads(line)
            for line in Path(protocol_ndjson).read_text(encoding="utf-8-sig").splitlines()
            if line.strip()
        ]
    content_pairs = anchor_content.pair_content(visual_rows, full_rows) if full_rows else []
    for hit in content_pairs:
        anchors.append({
            "schema": ANCHORS_SCHEMA,
            ANCHOR_FIELD_PKT: hit["t_pkt"],
            ANCHOR_FIELD_FRAME: hit["t_frame"],
            "method": METHOD_B_CONTENT,
            "source": protocol_source,
            "provenance": {
                "basis": hit["basis"],
                "delta_us": hit["delta_us"],
                "pairing": "内容级（0x1322 skill_id×100 相等 / 0x1324 显示名交集；协议领先横幅 "
                           "1.0~3.5s 实测；窗宽=用户拍板容差 ±8s）；名字为昵称层级不作身份"
                           "（CORR-RECOG-010）",
            },
        })

    out_name = Path(protocol_source).stem + "_anchors.ndjson"
    atomic.write_ndjson_atomic(
        out / out_name, [json.dumps(a, ensure_ascii=False, separators=(",", ":")) for a in anchors]
    )
    audit: dict[str, Any] = {
        "stage": "B3-6",
        "anchors_file": out_name,
        "n_anchors": len(anchors),
        "anchors_sufficient": len(anchors) >= ANCHORS_MIN,
        "anchors_min": ANCHORS_MIN,
        "by_method": {
            METHOD_A_PRIME: sum(1 for a in anchors if a["method"] == METHOD_A_PRIME),
            METHOD_B_PAIR: sum(1 for a in anchors if a["method"] == METHOD_B_PAIR),
            METHOD_B_CONTENT: sum(1 for a in anchors if a["method"] == METHOD_B_CONTENT),
        },
        "visual_events": len(visual_times),
        "protocol_lineup_in_scope": len(lineup_times),
        "content_delta_s": (
            [round(min(hit["delta_us"] for hit in content_pairs) / 1e6, 2),
             round(max(hit["delta_us"] for hit in content_pairs) / 1e6, 2)]
            if content_pairs else None
        ),
        "note": "" if len(anchors) >= ANCHORS_MIN else
                "锚点不足 DoD（≥3）：如实登记，禁硬凑（L1-019）；收敛路径=带 key 重采语料"
                "（流量采集起点早于进匹配，0x1002 在窗）+ 分片级对齐",
    }
    atomic.write_json_atomic(out / "anchors_audit.json", audit)
    return audit
