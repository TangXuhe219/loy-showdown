# -*- coding: utf-8 -*-
"""真值锚字体判定 v3（ADR-100 前置）。

v1/v2 教训：vision_pulse ROI 环形落盘被覆盖+空帧污染；region 小图模糊且索引语义不明。
v3 = 全窗截图 window_{ms}.jpg（文件名毫秒时间戳、原始分辨率）↔ JSONL gate-pass 横幅
精确对齐（±600ms）→ 按标定比例裁 ally/enemy 横幅 ROI → 文字性过滤（std/块数）→
双字体字形 NCC 重组 → 与 OCR 真值算字符相似度。先导出验证样本（视觉确认管道正确）
再批量判定。
"""
import glob
import json
import os
import sys
import unicodedata
from collections import Counter

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from font_glyph_benchmark import load_regions, tight_crop, segment_chars, load_vocab, build_coarse_matrix, match_block_fast
from truth_anchor_verdict import char_sim
from font_glyph_benchmark import FONTS

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), 'temp_references', 'font_benchmark', 'aligned')


def main() -> None:
    export_only = '--export' in sys.argv
    cap_dir = os.path.expandvars(r'%TEMP%\loy_showdown_window_captures')
    wins = sorted(int(os.path.basename(fp)[:-4].split('_')[1]) for fp in glob.glob(os.path.join(cap_dir, 'window_*.jpg')))
    print(f'全窗截图 {len(wins)} 张')

    p = os.path.expandvars(r'%APPDATA%\com.loyshowdown.desktop\assistant_vision_trace.jsonl')
    banners = []
    for line in open(p, encoding='utf-8'):
        try:
            r = json.loads(line)
        except Exception:
            continue
        if r.get('kind') == 'banner' and r.get('gate') == 'gate-pass' and len(r.get('raw', '')) >= 8 and '使出了' in r['raw']:
            banners.append((r['t'], r['raw']))
    print(f'高置信横幅 {len(banners)} 条')

    regions = load_regions()
    os.makedirs(OUT_DIR, exist_ok=True)

    # 对齐 + 裁剪 + 文字性过滤
    import bisect
    samples = []
    for t, raw in banners:
        i = bisect.bisect_left(wins, t)
        cands = [w for w in wins[max(0, i - 2):i + 3] if abs(w - t) <= 800]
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
            if roi.size == 0 or float(roi.std()) < 20:
                continue
            blocks = segment_chars(roi)
            if len(blocks) < 4:
                continue  # 横幅句至少 8 字，切不出 4 块=无字或切分失败
            samples.append({'t': t, 'truth': raw, 'key': key, 'win': w, 'roi': roi})
            if export_only and len(samples) <= 12:
                Image.fromarray(roi.astype(np.uint8)).save(os.path.join(OUT_DIR, f'{len(samples):02d}_{key}_{raw[:10]}.png'))
    print(f'对齐+过滤后样本 {len(samples)} 个')
    if export_only:
        for s in samples[:12]:
            print(f"  {s['key']} truth「{s['truth'][:20]}」 win={s['win']} Δ={s['win']-s['t']}ms")
        return

    # 双字体判定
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

    result = {f: {'sims': [], 'top': []} for f in FONTS}
    for s in samples:
        roi = s['roi']
        for fname in FONTS:
            seq = []
            for x0, x1 in segment_chars(roi):
                ch, _ = match_block_fast(roi[:, x0:x1], coarse_by_font[fname], glyphs[fname])
                if ch:
                    seq.append(ch)
            if len(seq) < 3:
                continue
            rec = ''.join(seq)
            sim = char_sim(rec, s['truth'])
            result[fname]['sims'].append(sim)
            result[fname]['top'].append((sim, s['truth'], rec))

    print('\n===== 判定 =====')
    for fname, r in result.items():
        sims = r['sims']
        print(f'{fname}: n={len(sims)} 平均相似={np.mean(sims) if sims else 0:.3f}')
        r['top'].sort(key=lambda x: -x[0])
        for sim, truth, rec in r['top'][:6]:
            print(f'   sim={sim:.2f} 真「{truth[:16]}」→「{rec[:16]}」')
    ts = np.mean(result['tangyuan']['sims']) if result['tangyuan']['sims'] else 0
    rs = np.mean(result['roco']['sims']) if result['roco']['sims'] else 0
    print(f'\n结论：横幅字体更可能是 {"糖圆体" if ts > rs else "roco"}（{ts:.3f} vs {rs:.3f}）')


if __name__ == '__main__':
    main()
