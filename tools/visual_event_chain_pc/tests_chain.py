#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""视觉事件链构造向量单测（B3-5；stdlib + assert 先例，`python tools/visual_event_chain_pc/tests_chain.py`）。

覆盖（规范 §二 B3-5「构造向量：无横幅/空 ROI/档位缺失/坏帧——不崩、显式计数」）：
- `banner_parse`：五类句式 / S0 白名单噪声 / 繁体折叠 / G5 应对剥离与星级变体 / G6 模糊匹配 / 空文本；
- `banner_timeline`：blocks 分行合成 / 相邻窗口去重 / 空 blocks；
- `stage3_events`：构造 stage2 行 → 双产物形状 + schema 校验 + 预期缺口豁免 + 三桶计数；
- `stage4_reconcile`：最近邻配对 / 窗外不配对 / 时序差分布；
- `anchors_extract`：A′ 起点对锚 / DoD ≥3 判定 / 锚点不足如实登记（不硬凑）；
- 几何与帧钟边界：档位 `trusted=False`、窗口越界抛、繁简真相源可载、未知区域 key 抛。

字段名一律取自各模块常量与 `ndjson_schema`（T-7）；阈值 / 类名不硬编码副本（L1-016/018）。

合规：✅ 符合 L2-004（可脱机单测）、L1-019（负样本显式断言）、L2-008（单组件 ≤200 行）。
"""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOLS_DIR))

from tools.visual_event_chain_pc import (  # noqa: E402
    InputError, banner_parse, banner_timeline, ndjson_schema,
)
from tools.visual_event_chain_pc import anchors_extract, stage3_events, stage4_reconcile  # noqa: E402
from tools.visual_event_chain_pc import clock, frames, regions, text_fold  # noqa: E402

PASS = 0


def check(name: str, condition: bool) -> None:
    global PASS
    if not condition:
        raise AssertionError(f"断言失败：{name}")
    PASS += 1


def check_raises(name: str, exc_type: type, fn, *args, **kwargs) -> None:
    try:
        fn(*args, **kwargs)
    except exc_type:
        check(name, True)
        return
    except Exception as exc:  # noqa: BLE001
        raise AssertionError(f"{name}：抛出了 {type(exc).__name__} 而非 {exc_type.__name__}: {exc}") from exc
    raise AssertionError(f"{name}：未抛出 {exc_type.__name__}")


def _skill_event(raw: str) -> banner_parse.BannerEvent:
    event = banner_parse.parse("MY", raw)
    assert event.name == "UseSkill", f"期望 UseSkill，实际 {event.name}（raw={raw!r}）"
    return event


def test_banner_parse() -> None:
    event = _skill_event("幻影灵菇使出了★4折射!")
    check("技能句式字段", (event.pet, event.star, event.skill_name, event.is_counter)
          == (None, 4, "折射", False))
    counter = _skill_event("裴卡裘卡使出了★2应对!猛撞!")
    check("应对剥离", (counter.skill_name, counter.is_counter) == ("猛撞", True))
    variant = _skill_event("迪莫使出了食3闪耀!")
    check("星级OCR变体", (variant.star, variant.skill_name) == (3, "闪耀"))
    switch = banner_parse.parse("MY", "小明召唤了花衣蝶！")
    check("换人句式", switch.name == "Switch" and switch.player_name == "小明")
    check("特性句式", banner_parse.parse("MY", "特性:司").trait_name == "司")
    check("投降句式", banner_parse.parse("ENEMY", "对手已逃跑...").name == "Surrendered")
    check("白名单噪声", banner_parse.parse("MY", "血量12345").dropped_as_noise)
    unknown = banner_parse.parse("MY", "力竭横幅文本")
    check("疑似新句式保留", unknown.name == "Unknown" and not unknown.dropped_as_noise)
    check("空文本噪声", banner_parse.parse("MY", "   ").dropped_as_noise)
    check("多行取非噪声", banner_parse.parse("MY", "血量12345\n花衣蝶使出了★1火苗!").name == "UseSkill")
    check("繁体折叠命中", banner_parse.parse("MY", "花衣蝶召喚了!").name == "Switch")
    medal = _skill_event("完美的幻影灵菇使出了★4折射!")
    check("原文保留", medal.raw == "完美的幻影灵菇使出了★4折射!")


def test_banner_timeline() -> None:
    blocks = [
        {"text": "花衣蝶", "left": 10, "top": 0, "width": 60, "height": 20, "confidence": 90},
        {"text": "使出了★1火苗!", "left": 80, "top": 2, "width": 200, "height": 20, "confidence": 80},
    ]
    text = banner_timeline.blocks_to_text(blocks)
    check("同行合并", text == "花衣蝶使出了★1火苗!")
    check("空blocks", banner_timeline.blocks_to_text([]) == "")
    event = banner_parse.parse("MY", text)
    row = banner_timeline.banner_row(event, t_ms=1000, blocks=blocks)
    check("行side大写", row["side"] == "MY")
    check("行event名", row["event"] == "UseSkill")
    check("detail键存在", "isCounter" in row["detail"] and "skillName" in row["detail"])
    check("confidence均值", 0 < row["confidence"] <= 1)
    dedup = banner_timeline.BannerDedup()
    check("首个接受", dedup.accept(dict(row)))
    check("窗内同签名去重", not dedup.accept(dict(row, tMs=1500)))
    check("窗外接受", dedup.accept(dict(row, tMs=5000)))
    check("去重计数", dedup.dropped == 1)


def _make_stage2_products(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    pts = (0, 500_000, 1_000_000)
    refs = frames.build_frame_index(pts, t_start_wall_us=1_789_598_787_551_940)
    frames.write_frame_index(out / "frame_index.ndjson", refs)
    rows = []
    for ref in refs:
        rows.append({
            "frame_id": ref.frame_id, "pts_us": ref.pts_us, "region_key": "ally_skill_banner",
            "blank": False, "blocks": [
                {"text": "花衣蝶", "left": 0, "top": 0, "width": 50, "height": 20, "confidence": 88},
                {"text": "使出了★1火苗!", "left": 60, "top": 0, "width": 180, "height": 20, "confidence": 76},
            ],
        })
    (out / "banner_ocr.ndjson").write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n", encoding="utf-8")
    audit2 = {"source": {"path": "gameplay_t.mp4", "width": 2560, "height": 1440, "duration_s": 1.0},
              "window_rect": {"x": 0, "y": 0, "w": 1920, "h": 1200},
              "frames": {"selected": len(pts), "step_us": 500_000}}
    (out / "ocr_audit.json").write_text(json.dumps(audit2), encoding="utf-8")


def test_stage3(tmp: Path) -> None:
    out = tmp / "s3"
    _make_stage2_products(out)
    stage3_events.run_stage3(out)
    analysis = json.loads((out / "analysis_rec.json").read_text(encoding="utf-8"))
    for key in ("video", "width", "height", "durationMs", "stepMs", "frames", "partial",
                "sceneTransitions", "bannerSequence", "lineups"):
        check(f"analysis_rec 必填 {key}", key in analysis)
    check("相邻窗去重后单条", len(analysis["bannerSequence"]) == 1)
    check("tMsBasis 声明", analysis["bannerSequence"][0]["tMsBasis"] == "explicit_pts_ms")
    events = [json.loads(line) for line in
              (out / "visual_events.ndjson").read_text(encoding="utf-8").splitlines() if line.strip()]
    check("visual_events 行数", len(events) == 1)
    record = events[0]
    check("kind 映射", record["kind"] == "skill_use")
    check("side 映射小写", record["side"] == "my")
    check("turn/slot 不伪造", "turn" not in record and "slot" not in record)
    check("t_frame=µs 口径", record["t_frame_unit"] == "us")
    bucket, _issues = ndjson_schema.classify_sunset_event(record)
    check("三桶=contract_incomplete", bucket == "contract_incomplete")


def test_stage4_and_anchors(tmp: Path) -> None:
    out = tmp / "s4"
    out.mkdir(parents=True)
    t0 = 1_789_570_007_000_000
    rows = [
        {"session": "g1_part001", "kind": "skill_use", "side": "my", "t_frame": t0},
        {"session": "g1_part001", "kind": "switch_pet", "side": "enemy", "t_frame": t0 + 5_000_000},
    ]
    (out / "visual_events.ndjson").write_text(
        "\n".join(ndjson_schema.to_ndjson_line(r) for r in rows) + "\n", encoding="utf-8")
    proto = tmp / "proto.ndjson"
    proto.write_text(
        "\n".join(json.dumps({"schema": 1, "t_wall": t_wall, "msg_type": msg, "kind": "unknown"})
                  for t_wall, msg in [(t0 - 2_000_000, 0x1316), (t0 + 4_000_000, 0x1316),
                                      (t0 + 900_000_000, 0x1316)]) + "\n", encoding="utf-8")
    report = stage4_reconcile.run_reconcile(out, protocol_ndjson=proto, pair_window_s=10)
    check("窗内0x1316=2", report["counts"]["lineup_snapshots_in_window"] == 2)
    diff = report["pairing"]["diff_stats"]
    check("配对2条", diff["pairs"] == 2)
    check("时序差秒级", diff["sub_hour_scale"])

    parts = tmp / "g1_parts.ndjson"
    parts.write_text(json.dumps(
        {"part": 1, "file": "g1_part001.mp4",
         "t_start_wall": (t0 + 28_800_000_000) / 1_000_000 + 70}), encoding="utf-8")
    anchors = anchors_extract.run_anchors(out, protocol_ndjson=proto, parts_ndjson=parts, pair_window_s=10)
    check("锚点含A′+B", (anchors["by_method"]["a_prime_capture_start"],
                         anchors["by_method"]["b_event_pair"]) == (1, 2))
    check("DoD 达标路径", anchors["n_anchors"] == 3 and anchors["anchors_sufficient"] is True)
    # 不足路径：窗宽收窄到 1s ⇒ B 类只剩 1 对 ⇒ n=2 < 3 ⇒ 如实登记不足（禁硬凑）
    narrow = anchors_extract.run_anchors(out, protocol_ndjson=proto, parts_ndjson=parts, pair_window_s=1)
    check("锚点不足如实", narrow["n_anchors"] == 2 and narrow["anchors_sufficient"] is False
          and "禁硬凑" in narrow["note"])
    lines = [json.loads(line) for line in
             (out / "proto_anchors.ndjson").read_text(encoding="utf-8").splitlines() if line.strip()]
    check("锚点键名", all("t_pkt" in a and "t_frame" in a for a in lines))


def test_boundaries() -> None:
    match = regions.match_calib_geometry(1921, 1201)
    check("1921x1201 落 1.60 档", match.trusted and match.entry.family == "pc_1.60")
    check_raises("档位不受信", InputError, lambda: _require_trusted(
        regions.match_calib_geometry(1919, 999)))
    check_raises("窗口越界抛", InputError, regions.validate_window_rect,
                 regions.WindowRect(x=1832, y=395, w=1921, h=1201), 3000, 1500)
    check_raises("缺失mp4抛", Exception, clock.probe_pts_us, Path("Z:/definitely_missing.mp4"))
    check("繁简折叠表可载", len(text_fold.load_table()) > 0)
    check("折叠幂等", banner_parse.fold("无敌战神DQ") == "无敌战神DQ")
    check("折叠繁体", banner_parse.fold("無敵戰神") == "无敌战神")
    check_raises("未知区域key抛", InputError, banner_parse.region_side, "unknown_banner")


def _require_trusted(match) -> None:
    if not match.trusted:
        raise InputError("档位不受信")


def test_contract_guards() -> None:
    """T-7 漂移守护：事件名 ⊇ 归一映射真相源键；detail 键集 ⊆ schema 文件 detail 键域。"""
    check("事件名漂移守护", set(ndjson_schema.VISUAL_EVENT_TO_KIND) <= set(banner_timeline.EVENT_NAMES))
    schema = json.loads((Path(stage3_events.SCHEMA_DIR) / "analysis_rec.schema.json")
                        .read_text(encoding="utf-8"))
    detail_keys = set(schema["properties"]["bannerSequence"]["items"]["properties"]["detail"]
                      ["properties"].keys())
    all_keys = set().union(*banner_timeline._DETAIL_NULL_KEYS.values())
    check("detail 键 ⊆ schema 键域", all_keys <= detail_keys)


def main() -> int:
    with tempfile.TemporaryDirectory() as tmp_name:
        tmp = Path(tmp_name)
        test_banner_parse()
        test_banner_timeline()
        test_stage3(tmp / "t3")
        test_stage4_and_anchors(tmp / "t4")
        test_boundaries()
        test_contract_guards()
    print(f"视觉事件链单测全绿：{PASS} 项断言通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
