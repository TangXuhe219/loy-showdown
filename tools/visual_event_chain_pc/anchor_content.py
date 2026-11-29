# -*- coding: utf-8 -*-
"""内容级锚点配对（B3-6 增补 · `b_event_pair_content`）——视觉事件 × 协议动作按**内容相等**配对。

与既有 `b_event_pair`（0x1316 最近邻 · 启发式）的区别：本方法用**内容等值**作配对键，非纯时刻邻近：
- **技能**：协议 `0x1322` type=1 子消息 field#1 = **skill_id × 100**（2026-09-20 双流破译，
  逐字节实证：702062000=力量增效 7020620×100、713015000=虫击 7130150×100）；视觉侧横幅技能名
  经 `skills.json` 换算 id 后 ×100 与之相等才配对。
- **换人**：协议 `0x1324` 载荷含显示名（昵称层级）且出现在视觉 Switch 的 `raw` 中。

时刻关系（实测）：协议确认**领先**视觉横幅 1.0~3.5s（服务器确认 → 客户端播放）；窗宽默认 8s
（用户 2026-09-20 拍板的滞后容差 = ±1 回合 或 ±8 秒取先到）。

名字边界（CORR-RECOG-010）：横幅/0x1324 名字都是**显示名（昵称层级）**、一局内无实体唯一性——
本模块只把它作换人配对的**交集过滤**，不产生任何「名字 → 精灵」身份断言。

合规：✅ 符合 L1-016（键名/配对语义单源）、L1-019（配对依据与窗宽显式、不足不凑）、
      L2-004（纯函数可脱机单测）、L2-008（≤200 行）、L2-011（复用 banner_parse 解析）。
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Optional

from . import banner_parse

#: 换人配对窗（秒）：0x1324 与 Switch 横幅实测 ±0.5s 内，放宽到 3s 容 OCR 抖动
SWITCH_WINDOW_S = 3.0
#: 协议 0x1322 / 0x1324
MSG_ACTION, MSG_SWITCH = 0x1322, 0x1324
_SUMMON_RE = re.compile(r"召唤了\s*([!！。.]*[^\s!！。.][^!！。.]*)")
_ZH_RE = re.compile(r"[\u4e00-\u9fffA-Za-z0-9]{2,12}")


def load_skill_name_to_id() -> dict[str, int]:
    """横幅技能名 → skills.json id（库外名不在表中 ⇒ 该事件不参与技能配对，不猜）。"""
    path = Path(__file__).resolve().parents[2] / "assets" / "seed_data" / "skills.json"
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    rows = data["skills"] if isinstance(data, dict) and "skills" in data else data
    return {x["name"]: int(x["id"]) for x in rows if isinstance(x, dict) and x.get("name") and x.get("id")}


def _varint(buf: bytes, i: int) -> tuple[Optional[int], int]:
    v, shift = 0, 0
    while i < len(buf):
        x = buf[i]
        v |= (x & 0x7F) << shift
        i += 1
        if not (x & 0x80):
            return v, i
        shift += 7
    return None, i


def _decode_sub(blob_hex: str) -> dict[int, int]:
    """0x1322 type=1 的子消息（field#2 内嵌 len 前缀结构）解成 {字段号: varint 值}。"""
    b = bytes.fromhex(blob_hex)
    if len(b) < 4 or b[0] >> 3 != 1 or b[2] >> 3 != 2:
        return {}
    ln, i = _varint(b, 3)
    if ln is None:
        return {}
    sub, out, j = b[i:i + ln], {}, 0
    while j < len(sub):
        tag = sub[j]
        fn, wt = tag >> 3, tag & 7
        j += 1
        if wt != 0:
            break
        v, j = _varint(sub, j)
        if v is None:
            break
        out[fn] = v
    return out


def extract_protocol_actions(protocol_rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """协议侧动作清单：[{t_wall, kind: skill|switch, skill_id / names}]（仅 0x1322 type=1 与 0x1324）。"""
    out: list[dict[str, Any]] = []
    for row in protocol_rows:
        t = row.get("t_wall")
        if t is None:
            continue
        mt = row.get("msg_type")
        if mt == MSG_ACTION:
            f2 = next((f for f in (row.get("payload") or {}).get("fields", []) if f.get("number") == 2), None)
            if not f2:
                continue
            sub = _decode_sub(f2.get("value_hex") or "")
            if sub.get(1) != 1:  # type=1 才是动作提交（type=0 为高频状态确认）
                continue
            # 实测键：sub{1: skill_id×100, 2: 3, 8: 换人标记?}；取 sub1 原值（×100 后）作键
            if 1 in sub:
                out.append({"t_wall": int(t), "kind": "skill", "skill_x100": int(sub[1])})
        elif mt == MSG_SWITCH:
            names = set()
            for f in (row.get("payload") or {}).get("fields", []):
                try:
                    text = bytes.fromhex(f.get("value_hex") or "").decode("utf-8", "ignore")
                except Exception:
                    continue
                names.update(m for m in _ZH_RE.findall(text) if len(m) >= 2)
            if names:
                out.append({"t_wall": int(t), "kind": "switch", "names": names})
    return out


def pair_content(
    visual_rows: list[dict[str, Any]],
    protocol_rows: list[dict[str, Any]],
    *,
    skill_window_s: float = 8.0,
) -> list[dict[str, Any]]:
    """内容配对：每条视觉事件至多配一条协议动作（先按内容筛候选、再取窗内最近）。

    `protocol_rows` 须为**完整会话行**（含 payload；`stage4_reconcile.load_protocol_events`
    的返回是裁剪行〔仅 t_wall/msg_type/kind〕，不能喂本函数）。
    """
    skill2id = load_skill_name_to_id()
    actions = extract_protocol_actions(protocol_rows)
    used: set[int] = set()
    anchors: list[dict[str, Any]] = []

    def take(t_frame: int, cands: list[int], lo_us: int, hi_us: int) -> Optional[dict[str, Any]]:
        best_i, best_dt = None, None
        for i in cands:
            if i in used:
                continue
            dt = t_frame - actions[i]["t_wall"]
            if lo_us <= dt <= hi_us and (best_dt is None or abs(dt) < abs(best_dt)):
                best_i, best_dt = i, dt
        if best_i is None:
            return None
        used.add(best_i)
        a = actions[best_i]
        return {"t_pkt": a["t_wall"], "t_frame": t_frame, "delta_us": best_dt, "action": a}

    for row in visual_rows:
        t_frame = row.get("t_frame")
        if t_frame is None:
            continue
        raw = str(row.get("raw") or "")
        if row.get("visual_event") == "UseSkill":
            event = banner_parse.parse("MY", raw)
            sid = skill2id.get(event.skill_name or "")
            if sid is None:
                continue
            cands = [i for i, a in enumerate(actions) if a["kind"] == "skill" and a["skill_x100"] == sid * 100]
            hit = take(int(t_frame), cands, 0, int(skill_window_s * 1_000_000))
            if hit:
                anchors.append({**hit, "basis": f"skill_id={sid}（{event.skill_name}）×100 相等"})
        elif row.get("visual_event") == "Switch":
            m = _SUMMON_RE.search(raw)
            if not m:
                continue
            shown = m.group(1).strip()
            cands = [i for i, a in enumerate(actions) if a["kind"] == "switch"
                     and any(n in shown or shown in n for n in a["names"])]
            hit = take(int(t_frame), cands, -int(SWITCH_WINDOW_S * 1_000_000), int(SWITCH_WINDOW_S * 1_000_000))
            if hit:
                anchors.append({**hit, "basis": f"显示名交集（{shown}；昵称层级，CORR-RECOG-010）"})
    return anchors
