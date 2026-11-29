#!/usr/bin/env python3
"""观战流程手势录制解析器（ADR-411 M1b 校准）——把 getevent 原始流解析成点击/滑动序列。

录制由操作员终端执行（仓内零 subprocess）：
  adb -s <serial> shell getevent -lt /dev/input/event7 > record.txt     # 录制期间手动走一遍观战流程
  python -I tools/spectate/tap_record_parse.py --raw record.txt --out taps.jsonl

输入：`getevent -lt` 文本（触摸屏节点；本机实测 synaptics_tcm_touch = event7，
ABS_MT_POSITION_X/Y 满量程 119999/266999 ⇒ raw/100 = 自然竖屏像素）。
输出：JSONL，按发生顺序的 tap / swipe：
  {"i":0,"type":"tap","x":..,"y":..,"t_ms":..}                    # 自然竖屏像素
  {"i":1,"type":"swipe","x1":..,"y1":..,"x2":..,"y2":..,"dur_ms":..}
另附横屏两向变换（游戏横屏 2670x1200；注入坐标须在当前显示系，二向待回放校准确认）：
  {"disp90":[x,y],"disp270":[x,y]}

路径围栏：--raw/--out 必须是当前工作目录（仓库根）内的相对或绝对路径，禁 `..`。
约束：纯解析、只读输入；无法识别的行跳过并计数（L1-019）。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

AXIS_SCALE = 100.0  # raw / 100 = 自然竖屏像素（max 119999→1200 / 266999→2670 实测）
TAP_MAX_MOVE_PX = 24.0
TAP_MAX_DUR_MS = 400.0

LINE_RE = re.compile(
    r"\[\s*(?P<t>[0-9.]+)\]\s+(?:(?P<dev>\S+):\s+)?(?P<kind>EV_\w+)\s+(?P<code>\S+)\s+(?P<val>\S+)"
)


def _val_of(raw: str) -> int | None:
    """值列：`-l` 输出是 DOWN/UP 标签；不带 -l 是十六进制。无法识别返回 None。"""
    if raw == "DOWN":
        return 1
    if raw == "UP":
        return 0
    try:
        return int(raw, 16)
    except ValueError:
        return None


def confined_path(p: str, root: Path) -> Path:
    """路径围栏：禁 ..；解析后必须落在 root 内（绝对路径同样校验）。"""
    if ".." in Path(p).parts:
        raise SystemExit("路径禁止 `..`：" + p)
    cand = Path(p)
    resolved = cand.resolve() if cand.is_absolute() else (root / cand).resolve()
    root_res = root.resolve()
    if resolved != root_res and root_res not in resolved.parents:
        raise SystemExit("路径越出允许目录（需在仓库根内）：" + str(resolved))
    return resolved


def parse_events(path: Path) -> tuple[list[dict], int]:
    """返回 (触摸分组序列, 无法识别行数)。每项 = {down_s, up_s, points[(s,x,y)]}。

    时长用**浮点秒**计算（先取整到 ms 再相减会把亚秒时长抹成 0——合成样本实测踩到）。
    """
    events: list[dict] = []
    skipped = 0
    with path.open(encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.rstrip("\n")
            if not line.strip():
                continue
            m = LINE_RE.search(line)
            if not m:
                skipped += 1
                continue
            t_s = float(m.group("t"))
            kind, code = m.group("kind"), m.group("code")
            val = _val_of(m.group("val"))
            if val is None:
                continue  # 非数值/非 DOWN-UP 标签（如 BTN_TOOL_FINGER 的标签行）不参与手势
            if kind == "EV_KEY" and code in ("BTN_TOUCH", "0001") and val == 0:
                events.append({"type": "up", "t_s": t_s})
            elif kind == "EV_ABS" and code in ("ABS_MT_POSITION_X", "0035", "ABS_X", "0000"):
                events.append({"type": "x", "t_s": t_s, "v": val})
            elif kind == "EV_ABS" and code in ("ABS_MT_POSITION_Y", "0036", "ABS_Y", "0001"):
                events.append({"type": "y", "t_s": t_s, "v": val})
            elif kind == "EV_KEY" and code in ("BTN_TOUCH", "0001") and val != 0:
                events.append({"type": "down", "t_s": t_s})
            else:
                continue
    groups: list[dict] = []
    cur: dict | None = None
    last_x = last_y = None
    for ev in events:
        if ev["type"] == "down":
            cur = {"down_s": ev["t_s"], "up_s": None, "points": []}
            last_x = last_y = None
        elif ev["type"] == "x":
            last_x = ev["v"]
        elif ev["type"] == "y":
            last_y = ev["v"]
            if cur is not None and last_x is not None:
                cur["points"].append((ev["t_s"], last_x / AXIS_SCALE, last_y / AXIS_SCALE))
        elif ev["type"] == "up":
            if cur is not None:
                cur["up_s"] = ev["t_s"]
                groups.append(cur)
                cur = None
    if cur is not None:
        cur["up_s"] = cur["points"][-1][0] if cur["points"] else cur["down_s"]
        groups.append(cur)
    return groups, skipped


def disp_transforms(x: float, y: float, portrait_w: int, portrait_h: int) -> dict:
    """自然竖屏像素 → 横屏显示系（portrait_h x portrait_w）两向候选；回放校准确认。"""
    rot90 = [round(y), round(portrait_w - 1 - x)]  # 逆时针 90°
    rot270 = [round(portrait_h - 1 - y), round(x)]  # 顺时针 90°
    return {"rot90": rot90, "rot270": rot270}


def to_gestures(groups: list[dict], portrait_w: int, portrait_h: int) -> list[dict]:
    out: list[dict] = []
    for g in groups:
        pts = g["points"]
        if not pts:
            continue
        x0, y0 = pts[0][1], pts[0][2]
        x1, y1 = pts[-1][1], pts[-1][2]
        dur = max(0, round((g["up_s"] - g["down_s"]) * 1000.0))
        moved = ((x1 - x0) ** 2 + (y1 - y0) ** 2) ** 0.5
        if moved <= TAP_MAX_MOVE_PX and dur <= TAP_MAX_DUR_MS:
            item = {"type": "tap", "x": round(x0), "y": round(y0), "t_ms": round(g["down_s"] * 1000)}
        else:
            item = {
                "type": "swipe",
                "x1": round(x0),
                "y1": round(y0),
                "x2": round(x1),
                "y2": round(y1),
                "dur_ms": dur,
                "t_ms": round(g["down_s"] * 1000),
            }
        px = item.get("x", item.get("x1"))
        py = item.get("y", item.get("y1"))
        # 防御性夹取到竖屏边界内（真实硬件本就在量程内；挡异常样本产生越界坐标）
        px = max(0, min(portrait_w - 1, px))
        py = max(0, min(portrait_h - 1, py))
        if item["type"] == "tap":
            item["x"], item["y"] = px, py
        else:
            item["x1"] = px
            item["y1"] = py
        tr = disp_transforms(px, py, portrait_w, portrait_h)
        item["disp90"] = tr["rot90"]
        item["disp270"] = tr["rot270"]
        item["i"] = len(out)
        out.append(item)
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="getevent 手势录制解析（ADR-411 M1b）")
    ap.add_argument("--raw", required=True, help="getevent -lt 的文本输出（仓库根内路径）")
    ap.add_argument("--out", required=True, help="输出 JSONL（仓库根内路径）")
    ap.add_argument("--portrait-w", type=int, default=1200)
    ap.add_argument("--portrait-h", type=int, default=2670)
    args = ap.parse_args()

    root = Path(os.getcwd())
    raw_path = confined_path(args.raw, root)
    out_path = confined_path(args.out, root)

    groups, skipped = parse_events(raw_path)
    gestures = to_gestures(groups, args.portrait_w, args.portrait_h)
    with out_path.open("w", encoding="utf-8") as fh:
        for g in gestures:
            fh.write(json.dumps(g, ensure_ascii=False) + "\n")
    taps = sum(1 for g in gestures if g["type"] == "tap")
    print(
        "gestures=%d (tap=%d swipe=%d) skipped_lines=%d -> %s"
        % (len(gestures), taps, len(gestures) - taps, skipped, out_path)
    )
    for g in gestures:
        print(" ", json.dumps(g, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
