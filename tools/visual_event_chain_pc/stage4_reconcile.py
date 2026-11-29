"""B3-4 阶段入口：墙钟归一留痕 + 同场「mp4 × pcap」对账报告（M1 双流互证的视觉侧交付物）。

钟面口径（ADR-041 §6.3 / §6.3.1，实测闭合）：视觉帧墙钟 = 录制起始 `t_start_wall`（局部 POSIX，
UTC+8）+ 显式 PTS；协议 `t_wall` = pcap 帧时间戳（真 UTC）⇒ 两流**不同源**，归一 = 视觉侧
**加 `EPOCH_CORRECTION_US`（−28800s）**（stage1 已在 `t_frame_utc_us` 落实），本模块只**留痕**
并在归一后做差（验收判据：配对时序差须落**秒级**；出现小时级差 = 归一缺失/错误）。

协议侧输入二选一：
- `--protocol-ndjson`：`tools/protocol --replay` 的 **session 契约产物**（含 `t_wall` / `msg_type`，
  结构化，优先）；
- `--verify-out`：`tools/protocol_verify` 文本输出（解析 `t_wall=` 命中行）。

配对口径（**启发式，登记近似**，ADR-041 §7.2 B 类）：`turn` / `slot` 两链均不可得 ⇒ 退化为
「事件类型 + 时间邻近」——协议 `0x1316`（阵容快照）与视觉横幅事件按最近邻配对，窗宽
`--pair-window-s`（默认 10s）。窗宽内可能错配 ⇒ 已知偏差登记；收敛路径 = E-14 / M3 补齐后改键匹配。

合规：✅ 符合 L1-016（钟面口径取自 ADR-041 不自造）、L1-019（启发式配对显式登记、
      时序差不硬凑）、L2-008（单组件 ≤200 行）、L2-004（可脱机单测）。
"""

from __future__ import annotations

import json
import statistics
from pathlib import Path
from typing import Any, Optional, Sequence

from . import (
    BANNER_RECON_NAME, CHAIN_NAME, CHAIN_VERSION, CLOCK_DOMAIN_LOCAL, CLOCK_DOMAIN_UTC,
    EPOCH_CORRECTION_US, InputError, ndjson_schema,
)
from . import atomic

#: 协议侧阵容快照 msg_type（0x1316；与 protocol-wire lineup::LINEUP_MSG_TYPE 同值）
LINEUP_MSG_TYPE = 0x1316
#: 对账报告 schema 标识（本链自有产物，登记实施记录 §九）
RECON_SCHEMA = "banner_reconcile/v1"
#: 跨产物字段名（T-7：能取自 `ndjson_schema` 常量的一律取用；`msg_type` 真相源模块本身
#: 亦无常量（validate 内联），故此处具名定义并登记实施记录）
FIELD_T_FRAME = ndjson_schema.SUNSET_EVENT_OPTIONAL_FIELDS[0]  # "t_frame"（visual_events 可选字段）
FIELD_T_WALL = ndjson_schema.SESSION_EVENT_REQUIRED_FIELDS[1]  # "t_wall"（session 必填字段）
FIELD_KIND = ndjson_schema.SESSION_EVENT_REQUIRED_FIELDS[6]  # "kind"（session 必填字段）
FIELD_MSG_TYPE = "msg_type"


def load_protocol_events(
    ndjson: Optional[Path], verify_out: Optional[Path]
) -> tuple[list[dict[str, Any]], str]:
    """读协议侧事件：`(t_wall, msg_type)` 列表 + 来源标识（两输入皆缺 ⇒ 抛，不猜）。"""
    if ndjson is not None:
        target = Path(ndjson)
        if not target.is_file():
            raise InputError(f"输入非法（B3-4）：协议 ndjson 不存在 {target}")
        events: list[dict[str, Any]] = []
        for line_no, raw in enumerate(target.read_text(encoding="utf-8-sig").splitlines(), start=1):
            text = raw.strip()
            if not text.startswith("{"):
                continue  # 采集期 stdout 落盘混排行（G-8 形态）⇒ 跳过并计数由调用方审计
            try:
                item = json.loads(text)
            except json.JSONDecodeError as exc:
                raise InputError(f"协议 ndjson 损坏（{target.name} 第 {line_no} 行）：{exc}") from exc
            t_wall = item.get(FIELD_T_WALL)
            if not isinstance(t_wall, int) or isinstance(t_wall, bool):
                continue
            events.append({
                FIELD_T_WALL: t_wall,
                FIELD_MSG_TYPE: item.get(FIELD_MSG_TYPE),
                FIELD_KIND: item.get(FIELD_KIND),
            })
        events.sort(key=lambda e: e[FIELD_T_WALL])
        if not events:
            raise InputError(
                f"协议 ndjson 解析出 0 事件：{target}（非 session 契约产物 / G-8 形态？"
                "protocol-verify 文本输出须用 --verify-out）"
            )
        return events, str(target)
    if verify_out is not None:
        target = Path(verify_out)
        if not target.is_file():
            raise InputError(f"输入非法（B3-4）：protocol-verify 输出不存在 {target}")
        events = []
        for raw in target.read_text(encoding="utf-8").splitlines():
            marker = "t_wall="
            idx = raw.find(marker)
            if idx < 0 or not raw.lstrip().startswith("["):
                continue
            digits = ""
            for char in raw[idx + len(marker):]:
                if char.isdigit():
                    digits += char
                else:
                    break
            if digits:
                events.append({FIELD_T_WALL: int(digits), FIELD_MSG_TYPE: LINEUP_MSG_TYPE,
                               FIELD_KIND: None})
        events.sort(key=lambda e: e[FIELD_T_WALL])
        return events, str(target)
    raise InputError("输入非法（B3-4）：须给 --protocol-ndjson 或 --verify-out 之一（不猜）")


def pair_nearest(
    visual_times: Sequence[int], protocol_times: Sequence[int], window_us: int
) -> list[tuple[int, int]]:
    """最近邻配对（启发式）：每条协议时刻取窗内最近视觉时刻（一对一贪心，按协议序）。

    返回 `(t_pkt, t_frame)` 对；窗内无视觉事件 ⇒ 不配对（不硬凑，L1-019）。
    """
    pairs: list[tuple[int, int]] = []
    used: set[int] = set()
    for t_pkt in protocol_times:
        best: Optional[tuple[int, int]] = None  # (差值, 视觉时刻)
        for index, t_frame in enumerate(visual_times):
            if index in used:
                continue
            gap = abs(t_frame - t_pkt)
            if gap <= window_us and (best is None or gap < best[0]):
                best = (gap, index)
        if best is not None:
            used.add(best[1])
            pairs.append((t_pkt, visual_times[best[1]]))
    return pairs


def _diff_stats(pairs: Sequence[tuple[int, int]]) -> dict[str, Any]:
    """配对时序差分布（`t_frame − t_pkt`，µs → 秒；含验收判据量级标记）。"""
    diffs_s = sorted((t_frame - t_pkt) / 1_000_000.0 for t_pkt, t_frame in pairs)
    if not diffs_s:
        return {"pairs": 0}
    return {
        "pairs": len(diffs_s),
        "unit": "s",
        "min": round(diffs_s[0], 3),
        "median": round(statistics.median(diffs_s), 3),
        "max": round(diffs_s[-1], 3),
        "sub_hour_scale": all(abs(value) < 3600 for value in diffs_s),
    }


def run_reconcile(
    out_dir: Path, *, protocol_ndjson: Optional[Path] = None, verify_out: Optional[Path] = None,
    pair_window_s: float = 10.0,
) -> dict[str, Any]:
    """跑 B3-4：读双侧事件 → 窗覆盖 + 配对 + 时序差分布 → 写 `banner_reconcile.json`。"""
    out = Path(out_dir)
    protocol, protocol_source = load_protocol_events(protocol_ndjson, verify_out)
    visual_path = out / "visual_events.ndjson"
    if not visual_path.is_file():
        raise InputError(f"输入非法（B3-4）：视觉事件产物不存在 {visual_path}（须先跑 B3-3）")
    visual_rows = [
        json.loads(line)
        for line in visual_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    visual_times = sorted(int(row[FIELD_T_FRAME]) for row in visual_rows if row.get(FIELD_T_FRAME) is not None)

    protocol_times = [e[FIELD_T_WALL] for e in protocol]
    window_us = int(pair_window_s * 1_000_000)
    if visual_times and protocol_times:
        # 覆盖窗 = 视觉事件首末时刻（放宽 5min：横幅只在战斗中出现，窗首末≠录屏首末，登记口径）
        lo, hi = visual_times[0] - 300_000_000, visual_times[-1] + 300_000_000
        in_window = [e for e in protocol if lo <= e[FIELD_T_WALL] <= hi]
    else:
        in_window = []
    lineup_times = [e[FIELD_T_WALL] for e in in_window if e.get(FIELD_MSG_TYPE) == LINEUP_MSG_TYPE]
    pairs = pair_nearest(visual_times, lineup_times, window_us)

    report: dict[str, Any] = {
        "schema": RECON_SCHEMA,
        "generator": f"{CHAIN_NAME}/{CHAIN_VERSION}",
        "clock_domain": {
            "visual": CLOCK_DOMAIN_LOCAL,
            "protocol": CLOCK_DOMAIN_UTC,
            "epoch_correction_us": EPOCH_CORRECTION_US,
            "note": "视觉侧局部 POSIX 加 EPOCH_CORRECTION_US 归一到协议真 UTC（ADR-041 §6.3，留痕）",
        },
        "protocol_source": protocol_source,
        "counts": {
            "visual_events": len(visual_times),
            "protocol_events_total": len(protocol),
            "protocol_events_in_visual_window": len(in_window),
            "lineup_snapshots_in_window": len(lineup_times),
        },
        "pairing": {
            "method": "nearest_within_window（启发式；turn/slot 不可得，ADR-041 §7.2 B 类退化）",
            "window_s": pair_window_s,
            "debt": "已知偏差=窗宽内可能错配；收敛路径=E-14/M3 补齐后改键匹配（L1-019）",
            "diff_stats": _diff_stats(pairs),
        },
        "debt": ["协议侧输入若为采集期 stdout 落盘（G-8 形态），非契约行已跳过；"
                 "结构化对照须以 --replay session 契约产物为准"],
    }
    atomic.write_json_atomic(out / BANNER_RECON_NAME, report)
    return report
