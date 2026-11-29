# -*- coding: utf-8 -*-
"""能量数字区域重标定探测（ADR-100 收尾批）。

方法：JSONL field 帧（战斗中，myHp 非 null）↔ window 截图对齐（±300ms）→ 裁能量周边
大区域 → 亮前景连通域探测 → **多帧位置统计**（数字每帧变值但位置稳定，背景纹理
帧间漂移）→ 输出数字区域的稳定比例范围，供标定档更新。
"""
import bisect
import glob
import json
import os
from collections import defaultdict

import numpy as np
from PIL import Image
from scipy.ndimage import uniform_filter, label, find_objects

CAP = os.path.expandvars(r'%TEMP%\loy_showdown_window_captures')
# 探测窗口（比现标定大得多：ally 图标 0.1823 附近左右扫；enemy 0.8256 附近）
WINDOWS = {
    'ally': (0.150, 0.330, 0.090, 0.150),   # left0, left1, top0, top1
    'enemy': (0.790, 0.900, 0.090, 0.150),
}


def load_field_times() -> list:
    p = os.path.expandvars(r'%APPDATA%\com.loyshowdown.desktop\assistant_vision_trace.jsonl')
    ts = []
    for line in open(p, encoding='utf-8'):
        try:
            r = json.loads(line)
        except Exception:
            continue
        if r.get('kind') == 'field' and (r.get('my') or {}).get('hp') not in (None,):
            ts.append(r['t'])
    return ts


def main() -> None:
    wins = sorted(int(os.path.basename(fp)[7:-4]) for fp in glob.glob(os.path.join(CAP, 'window_*.jpg')))
    ts = load_field_times()
    print(f'战斗 field 帧 {len(ts)}，window {len(wins)} 张')
    # 均匀抽 12 帧
    step = max(1, len(ts) // 12)
    picked = ts[::step][:12]

    stats = defaultdict(list)  # side -> [(cx_ratio, cy_ratio, w_px, h_px)]
    for t in picked:
        i = bisect.bisect_left(wins, t)
        cands = [w for w in wins[max(0, i - 2):i + 3] if abs(w - t) <= 400]
        if not cands:
            continue
        w_ms = min(cands, key=lambda x: abs(x - t))
        img = Image.open(os.path.join(CAP, f'window_{w_ms}.jpg')).convert('L')
        W, H = img.size
        a = np.asarray(img, dtype=np.float32)
        for side, (l0, l1, t0, t1) in WINDOWS.items():
            x0, x1, y0, y1 = int(l0 * W), int(l1 * W), int(t0 * H), int(t1 * H)
            crop = a[y0:y1, x0:x1]
            bg = uniform_filter(crop, size=21)
            fg = (crop - bg > 15) & (crop > 90)  # 亮前景（数字白/黄亮色）
            lab, n = label(fg)
            for sl in find_objects(lab):
                h = sl[0].stop - sl[0].start
                w = sl[1].stop - sl[1].start
                if not (6 <= h <= 42 and 3 <= w <= 40):  # 数字字形尺寸
                    continue
                if (fg[sl] == 0).all():
                    continue
                cx = (sl[1].start + sl[1].stop) / 2 / crop.shape[1]
                cy = (sl[0].start + sl[0].stop) / 2 / crop.shape[0]
                stats[side].append((l0 + cx * (l1 - l0), t0 + cy * (t1 - t0), w, h))

    for side, rows in stats.items():
        if not rows:
            print(f'{side}: 无候选域')
            continue
        xs = sorted(r[0] for r in rows)
        ys = sorted(r[1] for r in rows)
        ws = sorted(r[2] for r in rows)
        hs = sorted(r[3] for r in rows)
        # 众数聚类：x 直方图找主簇（数字串中心）
        hist = defaultdict(int)
        for x in xs:
            hist[round(x, 2)] += 1
        top = sorted(hist.items(), key=lambda kv: -kv[1])[:5]
        print(f'{side}: 候选 {len(rows)} 个 | x 众数Top: {[(round(k,3),v) for k,v in top]}')
        print(f'   x 中位={np.median(xs):.4f} y 中位={np.median(ys):.4f} 宽中位={np.median(ws):.0f}px 高中位={np.median(hs):.0f}px')


if __name__ == '__main__':
    main()
