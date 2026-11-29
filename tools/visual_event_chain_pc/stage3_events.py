"""B3-3 阶段入口：`banner_ocr.ndjson` → 横幅事件序列 → `analysis_rec.json` + `visual_events.ndjson`。

链路：stage2 的逐（帧, 区域）OCR 行 → `banner_timeline.blocks_to_text` 合成区域文本 →
`banner_parse.parse`（Android Kotlin 语义）→ 噪声丢弃 / 相邻窗口去重 → 产物两件：

- `analysis_rec.json`：上游原始态（side 大写 / event PascalCase / detail null 键不省略），
  10 项必填对齐 `schemas/analysis_rec.schema.json`；`width/height` = **裁剪后窗口**宽高
  （B3-R1：区域比例以窗口为基准），源视频宽高另记 `sourceWidth/Height`（契约溯源要求）；
  `tMs` = 显式 PTS 毫秒（`tMsBasis` 诊断字段声明口径，区别于 Android 的 stepMs 名义刻度）。
- `visual_events.ndjson`：下游归一出口——**归一逻辑复用 `tools/visual_event_export.py`**
  （单一实现，L2-011），`t_frame` 写**微秒**（PTS 归一真 UTC；`t_frame_unit` / `t_frame_source`
  诊断字段声明口径，满足 ADR-041 §3.2「PC 侧必须声明为 µs」）；`turn` / `slot` 两链均不可得
  ⇒ **不写**（B-07 零伪造），由 `classify_sunset_event` 判 `contract_incomplete` 留痕。

场景门控降级（ADR-041 §5.4 / G-2）：PC 侧无 `battle_result` / `starter_select` 区域依据 ⇒
门控②不实现，`sceneTransitions` 恒为 `[{tMs:0, scene:"unknown"}]`（不冒充场景判定）；
空白门控①已在 stage2 前置、噪声丢弃③由白名单承担。

合规：✅ 符合 L1-012（契约先行 / schema 校验）、L1-016（归一逻辑复用单源）、L1-019
      （预期缺口显式豁免并计数、不伪造）、L2-008（单组件 ≤200 行）、L2-011（复用导出骨架）。
"""

from __future__ import annotations

import copy
import json
from collections import Counter
from pathlib import Path
from typing import Any, Optional

import jsonschema

from . import (
    ANALYSIS_REC_NAME,
    BANNER_OCR_NAME,
    CHAIN_DEBTS,
    CHAIN_NAME,
    CHAIN_VERSION,
    CLOCK_DOMAIN_LOCAL,
    CLOCK_DOMAIN_UTC,
    EPOCH_CORRECTION_US,
    OCR_AUDIT_NAME,
    PTS_SOURCE_EXPLICIT,
    VISUAL_EVENTS_NAME,
    InputError,
)
from . import atomic, banner_parse, banner_timeline, frames

#: 产物 schema 标识（审计登记用）
ANALYSIS_REC_SCHEMA = "analysis_rec/v1"
#: schema 文件目录（真相源；校验用）
SCHEMA_DIR = Path(__file__).resolve().parents[1] / "protocol" / "schemas"
#: `visual_events` 的**预期** required 缺口（ADR-041 §3.2：两链 turn/slot 均不可得 ⇒
#: 必然不满足 required 属预期，由 classify_sunset_event 留痕；**仅这两个键**可豁免）
EXPECTED_GAPS = frozenset({"turn", "slot"})
#: 诊断字段名（analysis_rec bannerSequence 元素的附加口径声明；additionalProperties: true）
FIELD_T_MS_BASIS = "tMsBasis"
FIELD_T_FRAME_UTC_US = "tFrameUtcUs"


def _load_jsonl(path: Path, label: str) -> list[dict[str, Any]]:
    """读 NDJSON 产物（损坏行 ⇒ 抛，不静默跳过，L1-019）。"""
    target = Path(path)
    if not target.is_file():
        raise InputError(f"输入非法（B3-3）：{label} 不存在 {target}")
    rows: list[dict[str, Any]] = []
    for line_no, raw in enumerate(target.read_text(encoding="utf-8").splitlines(), start=1):
        text = raw.strip()
        if not text:
            continue
        try:
            item = json.loads(text)
        except json.JSONDecodeError as exc:
            raise InputError(f"{label} 损坏（{target.name} 第 {line_no} 行）：{exc}") from exc
        if not isinstance(item, dict):
            raise InputError(f"{label} 损坏（{target.name} 第 {line_no} 行）：非 JSON 对象")
        rows.append(item)
    if not rows:
        raise InputError(f"输入非法（B3-3）：{label} 为空 {target}")
    return rows


def _load_schema(name: str) -> dict[str, Any]:
    return json.loads((SCHEMA_DIR / name).read_text(encoding="utf-8"))


def _validate_visual_record(record: dict[str, Any]) -> list[str]:
    """`visual_events` 单行校验：返回**预期缺口**键集（⊆ EXPECTED_GAPS）；其余违例抛。

    豁免口径 = schema description 原文（「必然不满足 required … 不是 schema 校验失败」）；
    预期缺口之外的任何违例（type / enum / 非预期缺键）都是硬失败（禁静默，L1-019）。
    """
    schema = _load_schema("visual_events.schema.json")
    relaxed = copy.deepcopy(schema)
    relaxed.pop("required", None)
    jsonschema.validate(record, relaxed)
    missing = [key for key in schema.get("required", ()) if key not in record]
    unexpected = [key for key in missing if key not in EXPECTED_GAPS]
    if unexpected:
        raise InputError(f"visual_events 记录缺失非预期必填键：{unexpected}（禁静默）")
    return missing


def run_stage3(out_dir: Path, *, session: Optional[str] = None) -> dict[str, Any]:
    """跑 B3-3：横幅事件化 + 双产物落盘 + schema 校验，返回审计字典（已落盘）。"""
    out = Path(out_dir)
    rows = _load_jsonl(out / BANNER_OCR_NAME, "stage2 产物")
    audit2 = json.loads((out / OCR_AUDIT_NAME).read_text(encoding="utf-8"))
    refs = {ref.frame_id: ref for ref in frames.read_frame_index(out / "frame_index.ndjson")}

    dedup = banner_timeline.BannerDedup()
    banners: list[dict[str, Any]] = []
    noise_dropped = parse_failures = 0
    for row in rows:
        blocks: list[dict[str, Any]] = row.get("blocks") or []
        text = banner_timeline.blocks_to_text(blocks)
        event = banner_parse.parse(banner_parse.region_side(str(row.get("region_key"))), text)
        if event.name == "Unknown" and event.dropped_as_noise:
            noise_dropped += 1
            continue
        if event.name == "Unknown":
            parse_failures += 1  # 命中白名单但句法未匹配 ⇒ 疑似新句式（落盘供诊断）
        ref = refs.get(int(row.get("frame_id", -1)))
        if ref is None:
            raise InputError(f"帧索引缺 frame_id={row.get('frame_id')}（stage2 与 stage1 产物不一致）")
        candidate = banner_timeline.banner_row(event, t_ms=ref.pts_us // 1000, blocks=blocks)
        candidate[FIELD_T_MS_BASIS] = "explicit_pts_ms"
        candidate[FIELD_T_FRAME_UTC_US] = ref.t_frame_utc_us  # 诊断：归一真 UTC µs（供 visual_events.t_frame）
        if dedup.accept(candidate):
            banners.append(candidate)

    # session id 口径对齐 visual_event_export.session_id_from_analysis：源视频名**去扩展名**
    session_id = session or Path(str(audit2.get("source", {}).get("path") or out.name)).stem
    payload = _build_analysis_rec(audit2, rows, banners)
    _validate_analysis_rec(payload)
    atomic.write_json_atomic(out / ANALYSIS_REC_NAME, payload)
    export = _write_visual_events(out, session_id, banners)

    audit: dict[str, Any] = {
        "stage": "B3-3",
        "analysis_rec": {"schema": ANALYSIS_REC_SCHEMA, "banners": len(banners),
                         "required": "10/10 满足（jsonschema 校验过）"},
        "visual_events": export,
        "dedup": {"dropped": dedup.dropped, "window_ms": banner_timeline.BANNER_DEDUP_WINDOW_MS},
        "noise_dropped": noise_dropped,
        "parse_failures": parse_failures,
        "session_id": session_id,
        "debt": list(CHAIN_DEBTS),
    }
    atomic.write_json_atomic(out / "stage3_audit.json", audit)
    return audit


def _build_analysis_rec(
    audit2: dict[str, Any], rows: list[dict[str, Any]], banners: list[dict[str, Any]]
) -> dict[str, Any]:
    """组装 `analysis_rec`（10 必填 + 诊断字段；元数据取自 stage2 审计，不重算）。"""
    source = audit2.get("source") or {}
    window = audit2.get("window_rect") or {}
    frames_info = audit2.get("frames") or {}
    step_us = int(frames_info.get("step_us") or 0)
    payload: dict[str, Any] = {
        "video": Path(str(source.get("path") or "")).name or "unknown.mp4",
        "width": int(window.get("w") or 0),
        "height": int(window.get("h") or 0),
        "durationMs": int(round(float(source.get("duration_s") or 0) * 1000)),
        "stepMs": step_us // 1000,
        "frames": int(frames_info.get("selected") or 0),
        "partial": False,
        # 场景门控降级（G-2）：PC 侧无场景检测区域依据 ⇒ 恒 unknown（不冒充判定）
        "sceneTransitions": [{"tMs": 0, "scene": "unknown",
                              "textPreview": "PC 链无场景检测区域依据（G-2 债）"}],
        "bannerSequence": banners,
        "lineups": [],
        "generator": f"{CHAIN_NAME}/{CHAIN_VERSION}",
        "clockDomain": {"visual": CLOCK_DOMAIN_LOCAL, "protocol": CLOCK_DOMAIN_UTC},
        "epochCorrectionUs": EPOCH_CORRECTION_US,
        "ptsSource": PTS_SOURCE_EXPLICIT,
        "sourceWidth": int(source.get("width") or 0),
        "sourceHeight": int(source.get("height") or 0),
        "debt": list(CHAIN_DEBTS),
    }
    return payload


def _validate_analysis_rec(payload: dict[str, Any]) -> None:
    """`analysis_rec` schema 校验（10 必填必须满足；违例即抛）。"""
    jsonschema.validate(payload, _load_schema("analysis_rec.schema.json"))


def _write_visual_events(out: Path, session_id: str, banners: list[dict[str, Any]]) -> dict[str, Any]:
    """归一并落盘 `visual_events.ndjson`（复用 `visual_event_export` 归一逻辑，单一实现）。"""
    from visual_event_export import build_event_record, summarize  # noqa: E402  tools/ 已在 sys.path

    from . import ndjson_schema

    records: list[dict[str, Any]] = []
    gap_rows = 0
    event_counter: Counter = Counter()
    for banner in banners:
        event_counter[str(banner.get("event"))] += 1
        # build_event_record 的 t_frame 值域由产出方声明：本链写归一真 UTC **微秒**
        #（帧墙钟 − 28800s，ADR-041 §6.3），非 Android 的 ms 名义刻度 ⇒ 另附口径诊断字段。
        record = build_event_record(
            session_id, str(banner.get("event")), banner.get("side"),
            banner.get(FIELD_T_FRAME_UTC_US), banner.get("raw"), "analysis_rec",
        )
        record["t_frame_unit"] = "us"
        record["t_frame_source"] = PTS_SOURCE_EXPLICIT
        if _validate_visual_record(record):
            gap_rows += 1
        records.append(record)
    atomic.write_ndjson_atomic(out / VISUAL_EVENTS_NAME, [ndjson_schema.to_ndjson_line(r) for r in records])
    summary = summarize(records, event_counter)
    return {
        "schema": "visual_events/v1（schemas/visual_events.schema.json 校验过；预期缺口已豁免）",
        "rows": len(records),
        "expected_gap_rows": gap_rows,
        "summary": summary,
    }
