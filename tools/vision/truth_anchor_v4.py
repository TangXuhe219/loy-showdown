# -*- coding: utf-8 -*-
"""真值锚字体判定 v4（ADR-100 前置 · 用现有数据收口）。

v3 失败根因：truth 池混入 OCR 场景幻觉文本（选人界面纹理被读成含 marker 的乱码），
对齐追的是幻觉帧。v4 改进：**协议技能池交叉验证筛锚**——横幅 OCR 的「使出了」后段
须与时间邻近 field 帧的协议技能池（proto.mySkills）字符重叠 ≥40% 才算可信锚
（幻觉乱码过不了这一关）。对齐窗口收紧 ±300ms，先视觉抽检再批量。
不依赖用户再打局（exe 版本风险归零）。
"""
import bisect
import glob
import json
import os
import sys
import unicodedata
from collections import Counter

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from font_glyph_benchmark import (FONTS, load_regions, load_vocab, segment_chars, tight_crop,
                                  build_coarse_matrix, match_block_fast)


def overlap(a: str, b: str) -> float:
    ca, cb = set(a), set(b)
    return len(ca & cb) / max(len(cb), 1)


def load_anchored_banners() -> list:
    """协议技能池交叉验证的可信横幅锚：[(t, raw)]。"""
    p = os.path.expandvars(r'%APPDATA%\com.loyshowdown.desktop\assistant_vision_trace.jsonl')
    rows = []
    for line in open(p, encoding='utf-8'):
        try:
            rows.append(json.loads(line))
        except Exception:
            continue
    fields = sorted(r['t'] for r in rows if r.get('kind') == 'field' and (r.get('proto') or {}).get('mySkills'))
    ts = [r['t'] for r in rows]
    out = []
    for r in rows:
        if r.get('kind') != 'banner' or r.get('gate') != 'gate-pass':
            continue
        raw = r.get('raw', '')
        if '使出了' not in raw or len(raw) < 10:
            continue
        seg = raw.split('使出了', 1)[1]
        if len(seg) < 2:
            continue
        # 时间邻近 field 帧的技能池（±8s 内最近一帧）
        i = bisect.bisect_left(ts, r['t'])
        near = None
        for j in range(max(0, i - 40), min(len(rows), i + 40)):
            if rows[j].get('kind') == 'field':
                d = abs(rows[j]['t'] - r['t'])
                if d <= 8000 and (near is None or d < near[0]):
                    near = (d, rows[j])
        if not near:
            continue
        skills = (near[1].get('proto') or {}).get('mySkills') or []
        best = max((overlap(seg, s) for s in skills if s and '未收录' not in s), default=0)
        if best >= 0.4:
            out.append((r['t'], raw, best))
    return out


def main() -> None:
    export_only = '--export' in sys.argv
    anchors = load_anchored_banners()
    print(f'协议交叉验证可信锚 {len(anchors)} 条（重叠分布 Top5: {[round(a[2],2) for a in sorted(anchors,key=lambda x:-x[2])[:5]]}）')
    if not anchors:
        print('无可信锚——放弃')
        return

    cap_dir = os.path.expandvars(r'%TEMP%\loy_showdown_window_captures')
    wins = sorted(int(os.path.basename(fp)[7:-4]) for fp in glob.glob(os.path.join(cap_dir, 'window_*.jpg')))
    regions = load_regions()
    out_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), 'temp_references', 'font_benchmark', 'v4')
    os.makedirs(out_dir, exist_ok=True)

    samples = []
    for t, raw, ov in anchors:
        i = bisect.bisect_left(wins, t)
        cands = [w for w in wins[max(0, i - 2):i + 3] if abs(w - t) <= 300]
        if not cands:
            continue
        w = min(cands, key=lambda x: abs(x - t))
        img = Image.open(os.path.join(cap_dir, f'window_{w}.jpg')).convert('L')
        W, H = img.size
        a = np.asarray(img, dtype=np.float32)
        for key in ('banner_ally', 'banner_enemy'):
            r = regions[key]
            x0, y0 = int(r['left_ratio'] * W), int(r['top_ratio'] * H)
            rw, rh = int(r['width_ratio'] * W), int(r['height_ratio'] * H)
            roi = a[y0:y0 + rh, x0:x0 + rw]
            if roi.size == 0 or float(roi.std()) < 25:
                continue
            blocks = segment_chars(roi)
            if len(blocks) < 5:
                continue  # 锚文本 ≥10 字
            samples.append({'t': t, 'truth': raw, 'key': key, 'roi': roi, 'w': w})
            if export_only and len(samples) <= 10:
                Image.fromarray(roi.astype(np.uint8)).save(os.path.join(out_dir, f'{len(samples):02d}_{key}.png'))
    print(f'对齐+过滤后样本 {len(samples)} 个')
    if export_only:
        for s in samples[:10]:
            print(f"  {s['key']} 「{s['truth'][:22]}」 Δ={s['w']-s['t']}ms")
        return

    words = load_vocab()
    chars = sorted({ch for w in words for ch in w if not unicodedata.combining(ch)})
    glyphs = {}
    for fname, fpath in FONTS.items():
        glyphs[fname] = {}
        for size in (44, 56, 72, 88):
            from PIL import ImageDraw, ImageFont
            font = ImageFont.truetype(fpath, size)
            for ch in chars:
                im = Image.new('L', (size * 2 + 8, size * 2 + 8), 255)
                ImageDraw.Draw(im).text((4, 4), ch, font=font, fill=0)
                arr = np.asarray(im, dtype=np.float32)
                mask = arr < 250
                if not mask.any():
                    continue
                ys, xs = np.where(mask)
                glyphs[fname].setdefault(ch, {})[size] = arr[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    coarse_by_font = {f: build_coarse_matrix(g) for f, g in glyphs.items()}

    def char_sim(a_: str, b_: str) -> float:
        ca, cb = Counter(a_), Counter(b_)
        return sum((ca & cb).values()) / max(len(b_), 1)

    result = {f: {'sims': [], 'top': []} for f in FONTS}
    for s in samples:
        roi = s['roi']
        for fname in FONTS:
            seq = []
            for x0, x1 in segment_chars(roi):
                ch, _ = match_block_fast(roi[:, x0:x1], coarse_by_font[fname], glyphs[fname])
                if ch:
                    seq.append(ch)
            if len(seq) < 4:
                continue
            rec = ''.join(seq)
            sim = char_sim(rec, s['truth'])
            result[fname]['sims'].append(sim)
            result[fname]['top'].append((sim, s['truth'], rec))

    print('\n===== 判定 =====')
    for fname, r in result.items():
        sims = r['sims']
        print(f'{fname}: n={len(sims)} 平均字符相似={np.mean(sims) if sims else 0:.3f}')
        r['top'].sort(key=lambda x: -x[0])
        for sim, truth, rec in r['top'][:6]:
            print(f'   sim={sim:.2f} 真「{truth[:16]}」→「{rec[:16]}」')
    ts_ = np.mean(result['tangyuan']['sims']) if result['tangyuan']['sims'] else 0
    rs_ = np.mean(result['roco']['sims']) if result['roco']['sims'] else 0
    verdict = '糖圆体(tangyuan)' if ts_ > rs_ + 0.02 else ('roco' if rs_ > ts_ + 0.02 else '无显著区分（域差卡住，需归一化调参）')
    print(f'\n结论：{verdict}（{ts_:.3f} vs {rs_:.3f}）')


if __name__ == '__main__':
    main()
