# -*- coding: utf-8 -*-
"""Game Bar 录像收纳与几何推导（`m1_verify_game.py --adopt` 的实现体）。

拆分理由（L2-008 行数预算 + 变化原因不同）：清点脚本只管「产物齐不齐」，本模块只管
「把系统自带录屏的产物收进来、并把时基与几何算出来」——前者随判据变，后者随录制器变。

三条口径（皆实测，禁猜，L1-019）
------------------------------
- **起点时刻**：Game Bar 的 `creation_time` 实测 = **停止/收尾时刻**（2026-09-20：
  creation_time 22:08:45.000Z ≈ 按下停止的 22:08:44.95Z）⇒ 起点须由
  `creation_time − duration` **反推**（±1s 级）。这是与 ffmpeg 路径（起录前记墙钟，±0.2s）
  的差异，登记为近似而非等价。
- **几何**：Game Bar 录的是**游戏窗口**（含标题栏/边框；窗口高于 1440 像素时下采样——
  2026-09-20 实测 1779→1440、宽同比）。客户区在录像内的偏移由开火时探针记下的
  `win_rect / client_origin / client_size` **真值**换算，不猜边框宽度。
- 推导自相矛盾（缺探针 / 无尺寸）⇒ 如实写 `geometry_note` 报「待人工核」，**不填近似值**。

为什么录屏换用 Game Bar（2026-09-20 用户要求「手动开始/手动结束 + 热键/可视化」）
------------------------------------------------------------------------------
窗口级录制 ⇒ **不被遮挡影响**（campaign_20260916_2243 整场报废那类事故绝缘）、文件小得多
（窗口分辨率而非 4K 桌面）、且与在线链（WGC 窗口级抓帧）同为「窗口」语义（L1-016 收敛）。
代价：含标题栏 ⇒ 离线链须按本模块算出的裁剪偏移先裁客户区；起点时刻靠反推（±1s）。

合规：✅ 符合 L1-019（近似与依据显式）、L2-004（只读；ffprobe 与拷入 campaign 之外无副作用）、
      L2-008（≤200 行）。
"""

from __future__ import annotations

import json
import shutil
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

#: Game Bar 录像默认落盘目录
CAPTURES_DIR = Path.home() / "Videos" / "Captures"


def probe_dimensions(path: Path) -> tuple[int, int] | None:
    """录像真实像素尺寸（用于推导客户区裁剪）；失败返回 None，不猜。"""
    try:
        r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0",
                            "-show_entries", "stream=width,height", "-of", "csv=p=0", str(path)],
                           capture_output=True, text=True, timeout=60)
        w, h = r.stdout.strip().split(",")[:2]
        return int(w), int(h)
    except Exception:
        return None


def probe_duration(path: Path) -> float | None:
    """真实视频时长（秒）；失败返回 None，不猜。"""
    try:
        r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                            "-of", "default=nw=1:nk=1", str(path)],
                           capture_output=True, text=True, timeout=60)
        return float(r.stdout.strip())
    except Exception:
        return None


def probe_creation_time(path: Path) -> str | None:
    """容器自述的创建时刻（Game Bar 写的是停止时刻，见模块头注）。"""
    try:
        r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format_tags=creation_time",
                            "-of", "default=nw=1:nk=1", str(path)],
                           capture_output=True, text=True, timeout=60)
        return r.stdout.strip() or None
    except Exception:
        return None


def adopt_gamebar_recording(cdir: Path, tag: str, winprobe: dict | None = None) -> dict | None:
    """把 Game Bar 最新录像收进 campaign（`${tag}.mp4`），并落 `${tag}_recording.json`。

    `winprobe` = 开火时探针写的窗口证据（含 `target.win_rect / client_origin / client_size`）。
    """
    if not CAPTURES_DIR.is_dir():
        return None
    cands = sorted((p for p in CAPTURES_DIR.glob("*.mp4")), key=lambda p: p.stat().st_mtime)
    if not cands:
        return None
    src = cands[-1]
    dst = cdir / f"{tag}.mp4"
    if not dst.exists() or dst.stat().st_mtime < src.stat().st_mtime:
        shutil.copy2(src, dst)

    dims, dur, created = probe_dimensions(dst), probe_duration(dst), probe_creation_time(dst)
    rec: dict = {
        "source": str(src), "adopted": str(dst),
        "width": dims[0] if dims else None, "height": dims[1] if dims else None,
        "duration_s": dur, "creation_time_utc": created,
        "derivation": "start = creation_time - duration（Game Bar 口径，±1s 近似，L1-019）",
        "adopted_at_utc": datetime.now(timezone.utc).isoformat(),
    }
    if created and dur:
        try:
            rec["derived_start_utc"] = (datetime.fromisoformat(created.replace("Z", "+00:00"))
                                        - timedelta(seconds=dur)).isoformat()
        except Exception:
            rec["derived_start_utc"] = None

    if winprobe and dims:
        tgt = winprobe.get("target") or {}
        cw, ch = tgt.get("client_size") or (0, 0)
        x0, y0, ww, wh = tgt.get("win_rect") or (0, 0, 0, 0)
        cx, cy = tgt.get("client_origin") or (0, 0)
        mw, mh = dims

        def near(a: float, b: float) -> bool:
            return bool(b) and abs(a - b) / b <= 0.02

        # 客户区在窗内的四边距（左/上/右/下）——**按边算裁剪**而不是「尺寸×比例」：
        # 后者在宽高比例略有不一致时（实测差 0.6%）会算出越过帧边界的高度（如 1449 > 1440）。
        left, top = cx - x0, cy - y0
        right = x0 + ww - (cx + cw) if ww else 0
        bottom = y0 + wh - (cy + ch) if wh else 0

        def crop_from(scale: float, with_frame: bool) -> list[int]:
            lft = round(left * scale) if with_frame else 0
            tp = round(top * scale) if with_frame else 0
            rgt = round(right * scale) if with_frame else 0
            btm = round(bottom * scale) if with_frame else 0
            return [lft, tp, mw - lft - rgt, mh - tp - btm]

        if cw and ch and near(mw, cw) and near(mh, ch):
            # 1:1 客户区（游戏窗预期落在这一支：客户区 1920x1200 < 1440 高度上限 ⇒ 不下采样）
            rec["captured_region"] = "客户区（1:1）"
            rec["crop_in_recording"] = crop_from(1.0, with_frame=False)
        elif cw and ch and ww and wh and near(mw, ww) and near(mh, wh):
            rec["captured_region"] = "整个窗口（含标题栏/边框）"
            rec["crop_in_recording"] = crop_from(mw / ww, with_frame=True)
        else:
            # 下采样：实测 2026-09-20「客户区 1779 高 → 录像 1440 高，宽同比」（0.8094×）。
            # 只能靠「录像尺寸 ÷ 同窗真值」判定是哪一支；两者都比不出 ⇒ 一律待人工核，不猜。
            for label, (rw, rh) in (("客户区", (cw, ch)), ("整个窗口", (ww, wh))):
                if rw and rh and near(mw / rw, mh / rh):
                    s = mw / rw
                    rec["scale_est"] = [round(mw / rw, 4), round(mh / rh, 4)]
                    rec["captured_region"] = f"{label}（下采样 {s:.3f}×）"
                    rec["crop_in_recording"] = crop_from(s, with_frame=label.startswith("整个"))
                    rec["geometry_note"] = "录像被下采样（OCR 锐度可能下降；裁剪已按比例换算）"
                    break
            else:
                rec["captured_region"] = None
                rec["geometry_note"] = "录像尺寸与探针真值（客户区/整窗）都对不上 ⇒ 几何待人工核"
    else:
        rec["geometry_note"] = "无探针 JSON（--adopt 前先跑一次开火自检）⇒ 几何待人工核"

    (cdir / f"{tag}_recording.json").write_text(
        json.dumps(rec, ensure_ascii=False, indent=2), encoding="utf-8")
    return rec
