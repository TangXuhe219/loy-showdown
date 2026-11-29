# -*- coding: utf-8 -*-
"""
字体字形模板对拍验证台（ADR-100 前置实验 · 2026-10-12）。

目的（用户口径 2026-10-12）：
1. 验证「游戏字体字形级模板匹配」能否根治横幅/技能名的非标准字体识别问题；
2. **不依赖用户记忆的字体对应**——两个候选字体对同一批真实截图都跑，
   分数说话自动纠正（糖圆体 vs roco-kingdom-sans 谁管横幅谁管技能名）。

方法：
- 扫描用户目录的历史游戏截图，按标定档比例 ROI（横幅/技能名）裁剪，
  灰度方差筛出含文字样本（无人看图，全自动）；
- 两字体 × 字号档离线渲染闭集词表的**字形模板**（单字灰度图）；
- 竖直投影切字符 → 每字符块两阶段 NCC（降采样粗筛 + 原分辨率精比）；
- 字形序列重组 → 闭集最近邻（编辑距离）；
- 报告：字体 × ROI 类型 × 字号档的平均匹配分 / 闭集命中率 → 字体判定。

用法：
  python tools/vision/font_glyph_benchmark.py            # 全流程（scan→render→match→report）
  python tools/vision/font_glyph_benchmark.py --scan-only # 只扫样本看有多少
"""
import argparse
import glob
import io
import json
import os
import sys
import unicodedata

import numpy as np
from PIL import Image, ImageDraw, ImageFont

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FONT_DIR = os.path.join(PROJECT_ROOT, 'assets', 'fonts')
FONTS = {
    'tangyuan': os.path.join(FONT_DIR, '猫啃网糖圆体(测试版)0.11.ttf'),
    'roco': os.path.join(FONT_DIR, 'roco-kingdom-sans.ttf'),
}
# 标定档（比例坐标，任意分辨率可换算；2_39 档为最新 PC 标定）。
REGIONS_FILE = os.path.join(PROJECT_ROOT, 'assets', 'config', 'regions_pc_2_39(3440x1440).json')
# 对拍 ROI（横幅=糖圆体候选区 / 技能名=roco 候选区）。
ROI_KEYS = {
    'banner_ally': 'ally_skill_banner',
    'banner_enemy': 'enemy_skill_banner',
    'skill_name_1': 'skill_1_name',
}
SCAN_DIRS = [
    os.path.expandvars(r'%USERPROFILE%\Downloads'),
    os.path.expandvars(r'%USERPROFILE%\Pictures'),
]
WORK_DIR = os.path.join(PROJECT_ROOT, 'temp_references', 'font_benchmark')
MIN_IMG_W = 1200  # 游戏窗口尺寸下限（过滤表情包/小图）
VAR_TEXT_THRESHOLD = 18.0  # ROI 灰度方差>此值视为含文字
# 字号档（横幅/技能名实测高度范围 + 合成验证用大字号；粒度内由等比缩放自适应）
FONT_SIZES = [24, 32, 44, 56, 72]


def _rs(arr: np.ndarray, wh: tuple) -> np.ndarray:
    """高质量灰度缩放（LANCZOS——NEAREST 方块化会把 NCC 分数拉垮）。"""
    return np.asarray(Image.fromarray(arr.astype(np.uint8)).resize(wh, Image.Resampling.LANCZOS), dtype=np.float32)


def load_regions() -> dict:
    d = json.load(io.open(REGIONS_FILE, encoding='utf-8'))
    regs = d.get('regions', d)
    return {k: regs[v] for k, v in ROI_KEYS.items() if v in regs}


def load_vocab() -> list:
    """闭集词表：全量精灵名+技能名（1061 模板词表同源）+ 识别流历史横幅锚词。"""
    words: set = set()
    p = os.path.join(PROJECT_ROOT, 'assets', 'seed_data', 'text_templates.json')
    if os.path.exists(p):
        d = json.load(io.open(p, encoding='utf-8'))
        for t in d.get('templates', []):
            w = (t.get('text') or '').strip()
            if w:
                words.add(w)
    # 用户局识别流里的真实横幅词（OCR 错字不影响——它们只是闭集候选，用于重组命中率）
    trace = os.path.expandvars(r'%APPDATA%\com.loyshowdown.desktop\assistant_vision_trace.jsonl')
    if os.path.exists(trace):
        for line in io.open(trace, encoding='utf-8'):
            try:
                r = json.loads(line)
            except Exception:
                continue
            if r.get('kind') == 'field':
                for s in (r.get('my', {}) or {}).get('skills', []):
                    if s.strip():
                        words.add(s.strip())
    return sorted(words)


def scan_samples(regions: dict) -> list:
    """扫图裁 ROI，方差筛文字样本。"""
    os.makedirs(WORK_DIR, exist_ok=True)
    samples = []
    for d in SCAN_DIRS:
        for p in glob.glob(os.path.join(d, '*.png')) + glob.glob(os.path.join(d, '*.jpg')):
            try:
                img = Image.open(p)
                w, h = img.size
                if w < MIN_IMG_W:
                    continue
                gray = np.asarray(img.convert('L'), dtype=np.float32)
                for key, r in regions.items():
                    x0 = int(r['left_ratio'] * w)
                    y0 = int(r['top_ratio'] * h)
                    rw = max(8, int(r['width_ratio'] * w))
                    rh = max(8, int(r['height_ratio'] * h))
                    roi = gray[y0:y0 + rh, x0:x0 + rw]
                    if roi.size == 0:
                        continue
                    if float(roi.std()) < VAR_TEXT_THRESHOLD:
                        continue
                    fp = os.path.join(WORK_DIR, f'{len(samples):03d}_{key}_{os.path.basename(p)[:24]}.png')
                    Image.fromarray(roi.astype(np.uint8)).save(fp)
                    samples.append({'roi_key': key, 'src': os.path.basename(p), 'roi_path': fp})
            except Exception:
                continue
    return samples


def render_glyphs(words: list) -> dict:
    """两字体渲染闭集去重字形（白底黑字灰度 float32）。返回 {font: {char: {size: arr}}}。
    注意：每个字号独立渲染全部字（首版曾以 `ch in out` 早退导致只有 22px 一档——
    大字号句子匹配小字号放大模板必然低分，已修）。"""
    chars = sorted({ch for w in words for ch in w if not unicodedata.combining(ch)})
    resample = Image.Resampling.LANCZOS
    out: dict = {}
    for fname, fpath in FONTS.items():
        out[fname] = {}
        for size in FONT_SIZES:
            font = ImageFont.truetype(fpath, size)
            for ch in chars:
                img = Image.new('L', (size * 2 + 8, size * 2 + 8), 255)
                ImageDraw.Draw(img).text((4, 4), ch, font=font, fill=0)
                a = np.asarray(img, dtype=np.float32)
                mask = a < 250  # 非白底
                if not mask.any():
                    continue
                ys, xs = np.where(mask)
                crop = a[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
                out[fname].setdefault(ch, {})[size] = crop
    globals()['_RESAMPLE'] = resample
    return out


def ncc(a: np.ndarray, b: np.ndarray) -> float:
    """两同形数组的归一化相关系数（-1~1）。"""
    a = a - a.mean()
    b = b - b.mean()
    den = np.sqrt((a * a).sum() * (b * b).sum())
    return float((a * b).sum() / den) if den > 1e-6 else 0.0


def tight_crop(block: np.ndarray) -> np.ndarray:
    """块的垂直紧裁剪（去上下空白）：块来自整列高度的 ROI，字形垂直居中且四周留白，
    而模板是紧凑字形——不裁剪则等比缩放后垂直错位，NCC 崩（实测根因：
    重组偏向「电/4」类笔画均匀的简单字形即此症状）。"""
    rowact = np.abs(block - block.mean(axis=1, keepdims=True)).sum(axis=1)
    if rowact.max() <= 0:
        return block
    rows = rowact > rowact.max() * 0.08
    ys = np.where(rows)[0]
    if ys.size == 0:
        return block
    b = block[ys.min():ys.max() + 1, :]
    # 水平同样紧裁（列白边）
    colact = np.abs(b - b.mean(axis=0, keepdims=True)).sum(axis=0)
    if colact.max() <= 0:
        return b
    cols = colact > colact.max() * 0.08
    xs = np.where(cols)[0]
    if xs.size == 0:
        return b
    return b[:, xs.min():xs.max() + 1]


def build_coarse_matrix(glyphs: dict) -> tuple:
    """粗筛矩阵：全部字形的 16×16 灰度向量堆成 (N,256) 矩阵 + 字符索引。
    match_block 粗筛一次矩阵乘完成（比逐字形 Python 循环快 ~50×，544 样本可跑）。"""
    reps, chars = [], []
    for ch in sorted(glyphs.keys()):
        tpls = glyphs[ch]
        rep = tpls.get(32)
        if rep is None:
            rep = next(iter(tpls.values()))
        reps.append(_rs(rep, (16, 16)).ravel())
        chars.append(ch)
    m = np.stack(reps)  # (N,256)
    m = m - m.mean(axis=1, keepdims=True)
    n = np.sqrt((m * m).sum(axis=1, keepdims=True))
    m = m / np.maximum(n, 1e-6)
    return m, chars


def match_block_fast(block: np.ndarray, coarse: tuple, glyphs: dict) -> tuple:
    """矩阵粗筛 + 全字号精比。coarse=(矩阵, 字符表)。"""
    m, chars = coarse
    block = tight_crop(block)
    if block.shape[0] < 4 or block.shape[1] < 2:
        return None, 0.0
    bh, bw = block.shape
    v = _rs(block, (16, 16)).ravel()
    v = v - v.mean()
    vn = np.sqrt((v * v).sum())
    if vn < 1e-6:
        return None, 0.0
    v = v / vn
    scores = m @ v
    top = np.argsort(-scores)[:40]
    best_ch, best_s = None, -1.0
    for idx in top:
        ch = chars[idx]
        for tpl in glyphs[ch].values():
            th, tw = tpl.shape
            scale = bh / max(th, 1)
            nw, nh = max(4, int(tw * scale)), bh
            t2 = _rs(tpl, (nw, nh))
            if abs(t2.shape[1] - bw) > max(6, bw):
                continue
            wmin = min(t2.shape[1], bw)
            s = ncc(block[:, :wmin], t2[:, :wmin])
            if s > best_s:
                best_s, best_ch = s, ch
    return best_ch, best_s


def match_block(block: np.ndarray, glyphs: dict, chars: list) -> tuple:
    """单字符块在全部字形模板中找最佳匹配。两阶段：代表字号粗筛 → 原分辨率全字号精比。
    返回 (best_char, best_score)。"""
    block = tight_crop(block)
    if block.shape[0] < 4 or block.shape[1] < 2:
        return None, 0.0
    bh, bw = block.shape
    best_ch, best_s = None, -1.0
    small_block = _rs(block, (16, 16))
    cands = []
    for ch in chars:
        tpls = glyphs.get(ch)
        if not tpls:
            continue
        rep = tpls.get(32)
        if rep is None:
            rep = next(iter(tpls.values()))
        small_tpl = _rs(rep, (16, 16))
        cands.append((ncc(small_block, small_tpl), ch))
    cands.sort(key=lambda t: -t[0])
    for s0, ch in cands[:40]:  # 精比 Top40 字符 × 全字号
        for tpl in glyphs[ch].values():
            th, tw = tpl.shape
            scale = bh / max(th, 1)
            nw, nh = max(4, int(tw * scale)), bh
            t2 = _rs(tpl, (nw, nh))
            if abs(t2.shape[1] - bw) > max(6, bw):
                continue
            wmin = min(t2.shape[1], bw)
            s = ncc(block[:, :wmin], t2[:, :wmin])
            if s > best_s:
                best_s, best_ch = s, ch
    return best_ch, best_s


def segment_chars(roi: np.ndarray) -> list:
    """竖直投影切字符：列像素与列均值之差求和 > 阈值的列为前景。"""
    colact = np.abs(roi - roi.mean(axis=0, keepdims=True)).sum(axis=0)
    th = colact.max() * 0.12
    fg = colact > th
    blocks, start = [], None
    for i, v in enumerate(fg):
        if v and start is None:
            start = i
        elif not v and start is not None:
            if i - start >= 4:
                blocks.append((start, i))
            start = None
    if start is not None and len(fg) - start >= 4:
        blocks.append((start, len(fg)))
    return blocks


def lev(a: str, b: str) -> int:
    m, n = len(a), len(b)
    dp = list(range(n + 1))
    for i in range(1, m + 1):
        prev, dp[0] = dp[0], i
        for j in range(1, n + 1):
            cur = dp[j]
            dp[j] = min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] != b[j - 1]))
            prev = cur
    return dp[n]


def synthetic_benchmark(glyphs: dict, words: list) -> None:
    """合成自证（决定性前置）：用两字体各渲染已知句子 → 全管线匹配。

    判据：
    1. 同字体自匹配分应 ≥0.75（管线正确性 + 字号自适应）；
    2. 同字体 vs 异字体分差应显著（≥0.15）——字形 NCC 区分字体的能力，
       这是「用分数自动纠正字体对应」的前提。
    句子取自实局横幅真值（2026-10-11 用户局 OCR/协议记录）。
    """
    sentences = [
        '铠甲虫王使出了力量增效',
        '棒棒糖味猫猫召唤了完美的次布丁',
        '契约的形状',
        '振奋虫心',
    ]
    print('\n===== 合成自证 =====')
    for fname, fpath in FONTS.items():
        for sent in sentences:
            for size in (28, 44, 64):  # 字号自适应验证（小/中/大）
                img = Image.new('L', (size * len(sent) + 40, size + 40), 255)
                ImageDraw.Draw(img).text((20, 20), sent, font=ImageFont.truetype(fpath, size), fill=0)
                roi = np.asarray(img, dtype=np.float32)
                blocks = segment_chars(roi)
                if not blocks:
                    continue
                line = []
                for target in FONTS:
                    seq, scores = [], []
                    for x0, x1 in blocks:
                        ch, sc = match_block(roi[:, x0:x1], glyphs[target], sorted(glyphs[target].keys()))
                        if ch:
                            seq.append(ch)
                            scores.append(sc)
                    rec = ''.join(seq)
                    exact = rec == sent
                    line.append(f'{target}={"".join(rec)[:14]!r}{"✓" if exact else ""} 分{np.mean(scores):.3f}' if scores else f'{target}=∅')
                tag = '自' if True else ''
                print(f'[{fname}{tag} {size}px] {" | ".join(line)}')


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--scan-only', action='store_true')
    ap.add_argument('--synthetic-only', action='store_true', help='只跑合成自证（跳过样本扫描）')
    ap.add_argument('--roi-dir', help='直接消费已裁剪的 ROI 图目录（vision_pulse 落盘的真横幅样本），文件名 roi_{场景}_{ms}_{seq}_{区域id}.png（2026-10-13 前为 roi_{ms}_{seq}_{id}）')
    ap.add_argument('--limit', type=int, default=40, help='每 ROI 类型参与对拍的样本上限（判定够用）')
    args = ap.parse_args()

    regions = load_regions()
    words = load_vocab()
    print(f'闭集词表 {len(words)} 词')

    if args.roi_dir:
        files = sorted(glob.glob(os.path.join(args.roi_dir, '*.png')), key=os.path.getmtime)
        samples = []
        for fp in files:
            base = os.path.basename(fp)
            parts = base[:-4].split('_', 2)
            key = parts[2] if len(parts) > 2 else base
            samples.append({'roi_key': key, 'src': base, 'roi_path': fp})
        if not samples:
            print('ROI 目录为空')
            sys.exit(1)
        per_key = {}
        for s in samples:
            per_key.setdefault(s['roi_key'], []).append(s)
        print('ROI 样本分布:', {k: len(v) for k, v in per_key.items()})
        if args.scan_only:
            return
    elif not args.synthetic_only:
        samples = scan_samples(regions)
        per_key = {}
        for s in samples:
            per_key.setdefault(s['roi_key'], []).append(s)
        print('样本分布:', {k: len(v) for k, v in per_key.items()})
        if not samples:
            print('未扫到含文字样本——需要带横幅/技能栏的游戏截图')
            sys.exit(1)
        if args.scan_only:
            return

    glyphs = render_glyphs(words)
    chars_by_font = {f: sorted(g.keys()) for f, g in glyphs.items()}
    print('字形数:', {f: len(c) for f, c in chars_by_font.items()})

    # 合成自证先行（决定性：方法与字体区分能力）
    synthetic_benchmark(glyphs, words)
    if '--synthetic-only' in sys.argv:
        return

    # 对拍：每样本 × 每字体 → 平均字形分 + 闭集命中率（每 ROI 类型限量；粗筛矩阵向量化提速）
    coarse_by_font = {f: build_coarse_matrix(g) for f, g in glyphs.items()}
    picked: list = []
    seen_key = {}
    for s in samples:
        if seen_key.get(s['roi_key'], 0) >= args.limit:
            continue
        seen_key[s['roi_key']] = seen_key.get(s['roi_key'], 0) + 1
        picked.append(s)
    report = {f: {} for f in FONTS}
    for s in picked:
        roi = np.asarray(Image.open(s['roi_path']).convert('L'), dtype=np.float32)
        blocks = segment_chars(roi)
        if not blocks:
            continue
        for fname in FONTS:
            seq, scores = [], []
            for x0, x1 in blocks:
                block = roi[:, x0:x1]
                ch, sc = match_block_fast(block, coarse_by_font[fname], glyphs[fname])
                if ch:
                    seq.append(ch)
                    scores.append(sc)
            if not seq:
                continue
            rec = ''.join(seq)
            best_word = min(words, key=lambda w: lev(rec, w)) if words else ''
            hit = best_word if best_word and lev(rec, best_word) <= 2 else ''
            r = report[fname].setdefault(s['roi_key'], {'n': 0, 'score': 0.0, 'hit': 0})
            r['n'] += 1
            r['score'] += float(np.mean(scores))
            r['hit'] += 1 if hit else 0
            print(f"[{fname}] {s['roi_key']} {os.path.basename(s['src'])[:20]} → 重组「{rec}」 词={best_word}{' ✓' if hit else ''} 均分={np.mean(scores):.3f}")

    print('\n===== 字体判定（均分 / 闭集命中率）=====')
    for fname, by_key in report.items():
        for k, r in by_key.items():
            print(f'{fname:9s} {k:12s} n={r["n"]:3d} 均分={r["score"] / max(r["n"], 1):.3f} 命中={r["hit"]}/{r["n"]}')


if __name__ == '__main__':
    main()
