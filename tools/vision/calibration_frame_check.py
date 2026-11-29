# -*- coding: utf-8 -*-
"""合并后标定档 × 真实完整帧 离线 A/B 校验（2026-10-12 标定双更新事故的验证闭环）。

不进游戏、不重启助手：直接拿 `%TEMP%/loy_showdown_window_captures` 的对局完整帧，
按「合并后标定档」与「合并前备份档」分别裁关键识别区域 → PP-OCRv5 mobile 读数
（与生产 native_ocr 同模型同口径）→ 落盘裁片供目检。

判读口径：
- 能量区（ally_pet_energy）：旧档 left=0.1341（错位，ADR-100 修复前）vs 新档 0.238。
  新裁片应含能量数字字形、旧裁片应错位（背景/血条边缘）。
- 技能名/伤害槽（skill_N_*）：新档裁片应框住文字墨迹。
- 主横幅（ally/enemy_skill_banner）：两侧一致，作 OCR 基线参照。

用法：
  python tools/vision/calibration_frame_check.py            # 默认 6 帧全关键区域
  python tools/vision/calibration_frame_check.py --frames 3 # 快速抽样
"""
import argparse
import bisect
import glob
import json
import os
import sys

import numpy as np
from PIL import Image

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(REPO, 'tools', 'vision'))
from ocr_engine_benchmark import RecEngine, ink_bbox  # noqa: E402

CAP = os.path.expandvars(r'%TEMP%\loy_showdown_window_captures')
JSONL = os.path.expandvars(r'%APPDATA%\com.loyshowdown.desktop\assistant_vision_trace.jsonl')
NEW_CFG = os.path.join(REPO, 'assets', 'config', 'regions_pc_1_78(2560x1440).json')
OLD_CFG = os.path.expandvars(
    r'%TEMP%\region_profile_backup\20261012_214709\config__regions_pc_1_78(2560x1440).json')
OUT = os.path.expandvars(r'%TEMP%\calib_check')

# (region id, 是否做新旧 A/B)。A/B 只对两侧真正不同的区域有意义。
CHECK = [
    ('ally_pet_energy', True),
    ('battle7_ally_pet_energy', True),
    ('ally_hp_percent', True),
    ('enemy_hp_percent', True),
    ('ally_skill_banner', False),
    ('enemy_skill_banner', False),
    ('skill_1_name', True),
    ('skill_1_damage', True),
    ('skill_4_name', True),
    ('skill_4_damage', True),
    ('battle7_skill_1_name', True),
    ('battle7_skill_7_name', True),
]


def load_field_times() -> list:
    ts = []
    for line in open(JSONL, encoding='utf-8'):
        try:
            r = json.loads(line)
        except Exception:
            continue
        if r.get('kind') == 'field' and (r.get('my') or {}).get('hp') is not None:
            ts.append(r['t'])
    return ts


def pick_frames(n: int) -> list:
    wins = sorted(int(os.path.basename(fp)[7:-4]) for fp in glob.glob(os.path.join(CAP, 'window_*.jpg')))
    ts = load_field_times()
    step = max(1, len(ts) // max(n, 1))
    out = []
    for t in ts[::step][:n]:
        i = bisect.bisect_left(wins, t)
        cands = [w for w in wins[max(0, i - 2):i + 3] if abs(w - t) <= 400]
        if cands:
            out.append(min(cands, key=lambda x: abs(x - t)))
    return out


def crop_by_ratio(img: np.ndarray, region: dict) -> np.ndarray:
    H, W = img.shape[:2]
    x0 = int(region['left_ratio'] * W)
    y0 = int(region['top_ratio'] * H)
    x1 = x0 + int(region['width_ratio'] * W)
    y1 = y0 + int(region['height_ratio'] * H)
    return img[max(0, y0):max(0, y1), max(0, x0):max(0, x1)]


def rec_best(engine: RecEngine, crop: np.ndarray) -> tuple:
    """raw 与 tight 两变体各读一次，取置信高者。"""
    best = ('', 0.0, 'raw')
    t, c = engine.rec(crop)
    if c > best[1]:
        best = (t, c, 'raw')
    tight = ink_bbox(crop)
    if tight is not None and tight.size:
        t, c = engine.rec(tight)
        if c > best[1]:
            best = (t, c, 'tight')
    return best


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--frames', type=int, default=6)
    ap.add_argument('--no-ocr', action='store_true', help='只出裁片不跑 OCR')
    args = ap.parse_args()

    new_cfg = json.load(open(NEW_CFG, encoding='utf-8'))['regions']
    old_cfg = json.load(open(OLD_CFG, encoding='utf-8'))['regions']

    engine = None
    if not args.no_ocr:
        engine = RecEngine(os.path.join(REPO, 'assets', 'data', 'ch_PP-OCRv5_rec_mobile.onnx'))

    frames = pick_frames(args.frames)
    print(f'抽取战斗帧 {len(frames)} 张: {frames}')
    ab_regions = [rid for rid, ab in CHECK if ab and new_cfg.get(rid) != old_cfg.get(rid)]
    print(f'新旧档真实不同的 A/B 区域: {ab_regions}\n')

    summary = []
    for ms in frames:
        fp = os.path.join(CAP, f'window_{ms}.jpg')
        img = np.asarray(Image.open(fp).convert('RGB'))
        fdir = os.path.join(OUT, str(ms))
        os.makedirs(fdir, exist_ok=True)
        for rid, _ab in CHECK:
            for tag, cfg in (('new', new_cfg), ('old', old_cfg)):
                region = cfg.get(rid)
                if region is None:
                    continue
                if tag == 'old' and rid not in ab_regions:
                    continue  # 两侧一致的区域只出一张（new）
                crop = crop_by_ratio(img, region)
                if crop.size == 0:
                    print(f'[{ms}] {rid}({tag}): 空裁片！')
                    continue
                cp = os.path.join(fdir, f'{rid}_{tag}.png')
                Image.fromarray(crop).save(cp)
                if engine:
                    t, c, var = rec_best(engine, crop)
                    line = f'[{ms}] {rid}({tag}) {crop.shape[1]}x{crop.shape[0]} → "{t}" conf={c:.2f} ({var})'
                    summary.append((ms, rid, tag, t, c))
                else:
                    line = f'[{ms}] {rid}({tag}) → {cp}'
                print(line)
        print()

    if engine:
        print('=== 汇总（每区域取最高置信读数） ===')
        by_region = {}
        for ms, rid, tag, t, c in summary:
            key = (rid, tag)
            if key not in by_region or c > by_region[key][1]:
                by_region[key] = (t, c, ms)
        for (rid, tag), (t, c, ms) in sorted(by_region.items()):
            print(f'{rid:28s} [{tag:3s}] "{t}"  conf={c:.2f}  (frame {ms})')
    print(f'\n裁片目录: {OUT}')


if __name__ == '__main__':
    main()
