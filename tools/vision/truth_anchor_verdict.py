# -*- coding: utf-8 -*-
"""真值锚字体判定 v2（ADR-100 前置）。

v1 教训：vision_pulse 的 ROI 环形落盘槽位被覆盖 + mtime 语义错位 + 空帧/场景帧污染，
时间对齐失效。v2 改用**区域小图 region_{ms}_{i}.jpg**（capture_window_regions 产物，
文件名即毫秒时间戳、非环形）与 JSONL gate-pass 横幅精确对齐（±600ms），
重组结果与 OCR 真值文本算字符相似度——正确字体应显著更高。不依赖任何人记忆。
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
from font_glyph_benchmark import FONTS, tight_crop, segment_chars, load_vocab, build_coarse_matrix, match_block_fast


def char_sim(a: str, b: str) -> float:
    ca, cb = Counter(a), Counter(b)
    return sum((ca & cb).values()) / max(len(b), 1)


def load_banners() -> list:
    p = os.path.expandvars(r'%APPDATA%\com.loyshowdown.desktop\assistant_vision_trace.jsonl')
    out = []
    for line in open(p, encoding='utf-8'):
        try:
            r = json.loads(line)
        except Exception:
            continue
        if r.get('kind') == 'banner' and r.get('gate') == 'gate-pass' and len(r.get('raw', '')) >= 8 and '使出了' in r['raw']:
            out.append((r['t'], r['raw']))
    return out


def main() -> None:
    cap_dir = os.path.expandvars(r'%TEMP%\loy_showdown_window_captures')
    regions = []
    for fp in glob.glob(os.path.join(cap_dir, 'region_*.jpg')):
        base = os.path.basename(fp)[:-4]  # region_{ms}_{i}
        try:
            _, ms, idx = base.split('_')
            regions.append((int(ms), int(idx), fp))
        except ValueError:
            continue
    regions.sort()
    print(f'区域小图 {len(regions)} 张（索引分布: {Counter(i for _, i, _ in regions)}）')

    banners = load_banners()
    print(f'高置信横幅 {len(banners)} 条')

    # 对齐：每条横幅找 ±600ms 内的区域图，逐索引都留（0/1/2 中文字在那个索引由内容验证）
    pairs = []
    for t, raw in banners:
        near = [(abs(ms - t), idx, fp) for ms, idx, fp in regions if abs(ms - t) <= 600]
        if near:
            near.sort()
            pairs.append((raw, [fp for _, _, fp in near[:3]]))
    pairs = pairs[-40:]
    print(f'对齐横幅 {len(pairs)} 条')

    words = load_vocab()
    chars = sorted({ch for w in words for ch in w if not unicodedata.combining(ch)})
    glyphs = {}
    for fname, fpath in FONTS.items():
        glyphs[fname] = {}
        for size in (44, 56, 72, 88):
            from PIL import ImageDraw, ImageFont
            font = ImageFont.truetype(fpath, size)
            for ch in chars:
                img = Image.new('L', (size * 2 + 8, size * 2 + 8), 255)
                ImageDraw.Draw(img).text((4, 4), ch, font=font, fill=0)
                a = np.asarray(img, dtype=np.float32)
                mask = a < 250
                if not mask.any():
                    continue
                ys, xs = np.where(mask)
                glyphs[fname].setdefault(ch, {})[size] = a[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    coarse_by_font = {f: build_coarse_matrix(g) for f, g in glyphs.items()}

    result = {f: {'sims': [], 'best_samples': []} for f in FONTS}
    for truth, fps in pairs:
        for fp in fps:
            roi = np.asarray(Image.open(fp).convert('L'), dtype=np.float32)
            if float(roi.std()) < 12:
                continue  # 空帧
            blocks = segment_chars(roi)
            if len(blocks) < 2:
                continue
            for fname in FONTS:
                seq, scores = [], []
                for x0, x1 in blocks:
                    ch, sc = match_block_fast(roi[:, x0:x1], coarse_by_font[fname], glyphs[fname])
                    if ch:
                        seq.append(ch)
                        scores.append(sc)
                if len(seq) < 2:
                    continue
                rec = ''.join(seq)
                sim = char_sim(rec, truth)
                result[fname]['sims'].append(sim)
                result[fname]['best_samples'].append((sim, truth, rec, fp))

    print('\n===== 判定（平均字符相似度 / 分数）=====')
    for fname, r in result.items():
        sims = r['sims']
        print(f'{fname}: n={len(sims)} 平均相似={np.mean(sims) if sims else 0:.3f} 中位={np.median(sims) if sims else 0:.3f}')
        r['best_samples'].sort(key=lambda x: -x[0])
        for sim, truth, rec, fp in r['best_samples'][:5]:
            print(f'   sim={sim:.2f} 真值「{truth[:16]}」重组「{rec[:16]}」 {os.path.basename(fp)}')

    ts = np.mean(result['tangyuan']['sims']) if result['tangyuan']['sims'] else 0
    rs = np.mean(result['roco']['sims']) if result['roco']['sims'] else 0
    print(f'\n结论：横幅字体更可能是 {"糖圆体(tangyuan)" if ts > rs else "roco-kingdom-sans"}（相似度 {ts:.3f} vs {rs:.3f}）')


if __name__ == '__main__':
    main()
