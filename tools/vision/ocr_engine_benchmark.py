# -*- coding: utf-8 -*-
"""PP-OCRv5 rec mobile vs server 离线对比（真实横幅 ROI 样本 + 协议真值锚）。

背景（2026-10-12 博士命题）：不训练模型，换现成更强识别模型（PaddleOCR 全量 / slim），
权衡速度，考察管线内部预处理支持。本脚本产出对比数据支撑选型。

样本与真值：
- ROI 图 = `%TEMP%/loy_banner_rois/roi_{ms}_{seq}_{id}.png`（2026-10-12 源头修复后的
  新式命名：OCR 确认有字才落盘，图与文本同帧同源）。
- 图 → JSONL banner 行（±200ms 最近邻）拿生产 mobile 当时的 raw 文本；
  图 → 附近 field 行（±8s）拿协议快照（mySkills / myActive / enemyActive）。
- 真值锚定（与模型输出无关的独立口径）：
  * 技能段闭集命中：raw 含「使出了」的样本，识别输出的技能段 == 协议技能池
    （mySkills 过滤「未收录/赋予效果用」）任一条 → 命中。真名必在池内，
    两模型对同一闭集打分，公平。
  * 精灵名召回：出战名段对 {myActive, enemyActive} 取最大字符重叠（对称）。
  * 锚点词：「使出了」是否完整保留。
- 子集偏置声明：锚定子集以「生产 mobile 读出使出了」筛选，偏易样本；两模型
  在同一子集上比较，相对结论不受影响（绝对值偏乐观）。

预处理变体（回答「内部支持什么预处理」）：
- raw        生产原样（整图等比缩到高 48 + 归一化）——PaddleOCR rec 内部预处理仅此
- tight      墨迹包围盒紧裁剪（±2px 边距）后再喂——艺术字上下留白大时的关键变体
- tight_gray tight + 灰度化（去颜色噪声）
- tight_bin  tight + Otsu 二值化（艺术字描边/渐变的暴力归一）

用法（脚本零写盘：报告走 stderr，JSON 走 stdout 末行，由调用方落盘）：
  python tools/vision/ocr_engine_benchmark.py 2> report.md | tail -n 1 > results.json
  python tools/vision/ocr_engine_benchmark.py --limit 50   # 快速抽样
"""
import argparse
import bisect
import glob
import json
import os
import re
import sys
import time
import warnings
from collections import Counter, defaultdict

import numpy as np
from PIL import Image

warnings.filterwarnings('ignore')

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MOBILE_ONNX = os.path.join(REPO, 'assets', 'data', 'ch_PP-OCRv5_rec_mobile.onnx')
SERVER_ONNX = os.path.join(REPO, 'temp_references', 'font_benchmark', 'ocr_engine_cmp',
                           'ch_PP-OCRv5_rec_server.onnx')
ROI_DIR = os.path.expandvars(r'%TEMP%\loy_banner_rois')
JSONL = os.path.expandvars(r'%APPDATA%\com.loyshowdown.desktop\assistant_vision_trace.jsonl')

REC_INPUT_H = 48
REC_NORM_DIV = 127.5  # px/127.5 - 1.0 ≡ PaddleOCR (px/255-0.5)/0.5
CTC_BLANK = 0
DICT_LEN_WITHOUT_SPACE = 18383
INGK_DEV = 40.0  # 与 native_ocr.rs BLANK_INK_DEV 同口径（墨迹判定）
POOL_FILTER = ('未收录', '赋予效果用')
MARKER = '使出了'


def load_dict(session) -> list:
    meta = session.get_modelmeta()
    raw = meta.custom_metadata_map.get('character')
    if not raw:
        raise RuntimeError('模型元数据缺少 character 字典')
    dic = raw.split('\n')
    if len(dic) == DICT_LEN_WITHOUT_SPACE:
        dic.append(' ')
    return dic


class RecEngine:
    """单模型推理（预处理 → onnxruntime → CTC 贪心解码），与 native_ocr.rs 同口径。"""

    def __init__(self, path: str):
        import onnxruntime as ort
        self.sess = ort.InferenceSession(path, providers=['CPUExecutionProvider'])
        self.input_name = self.sess.get_inputs()[0].name
        self.dict = load_dict(self.sess)

    def rec(self, crop: np.ndarray) -> tuple:
        # crop: HxWx3 uint8 (RGB)。等比缩到高 48 → 归一化 → CHW。
        h, w = crop.shape[:2]
        tw = max(1, round(REC_INPUT_H * w / max(h, 1)))
        img = Image.fromarray(crop).resize((tw, REC_INPUT_H), Image.BILINEAR)
        a = np.asarray(img, dtype=np.float32) / REC_NORM_DIV - 1.0
        data = a.transpose(2, 0, 1)[None]
        out = self.sess.run(None, {self.input_name: data})[0][0]  # [steps, classes]
        text, probs = [], []
        prev = CTC_BLANK
        for step in out:
            best = int(step.argmax())
            if best != CTC_BLANK and best != prev:
                if best - 1 < len(self.dict):
                    text.append(self.dict[best - 1])
                    probs.append(float(step[best]))
            prev = best
        conf = float(np.mean(probs)) if probs else 0.0
        return ''.join(text).strip(), conf


def ink_bbox(crop: np.ndarray, margin: int = 2):
    """墨迹包围盒：灰度偏离均值 ≥40 的像素（与 native_ocr.rs 预检同判据）。"""
    gray = crop.astype(np.float32) @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    mask = np.abs(gray - gray.mean()) >= INGK_DEV
    if not mask.any():
        return None
    ys, xs = np.where(mask)
    y0 = max(0, int(ys.min()) - margin); y1 = min(crop.shape[0], int(ys.max()) + 1 + margin)
    x0 = max(0, int(xs.min()) - margin); x1 = min(crop.shape[1], int(xs.max()) + 1 + margin)
    return crop[y0:y1, x0:x1]


def otsu(gray: np.ndarray) -> np.ndarray:
    hist, _ = np.histogram(gray, bins=256, range=(0, 255))
    total = hist.sum()
    sum_all = float(np.dot(np.arange(256), hist))
    sum_b = w_b = 0.0
    best_t, best_var = 0, -1.0
    for t_ in range(256):
        w_b += hist[t_]
        if w_b == 0:
            continue
        w_f = total - w_b
        if w_f == 0:
            break
        sum_b += t_ * hist[t_]
        m_b = sum_b / w_b
        m_f = (sum_all - sum_b) / w_f
        var = w_b * w_f * (m_b - m_f) ** 2
        if var > best_var:
            best_var, best_t = var, t_
    return (gray > best_t).astype(np.uint8) * 255


def variants(crop: np.ndarray) -> dict:
    out = {'raw': crop}
    tight = ink_bbox(crop)
    if tight is not None and tight.shape[0] >= 8 and tight.shape[1] >= 8:
        out['tight'] = tight
        gray = tight.astype(np.float32) @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
        out['tight_gray'] = np.repeat(gray[:, :, None], 3, axis=2).astype(np.uint8)
        out['tight_bin'] = np.repeat(otsu(gray)[:, :, None], 3, axis=2)
    return out


def load_jsonl():
    rows = []
    with open(JSONL, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if line:
                try:
                    rows.append(json.loads(line))
                except Exception:
                    continue
    return rows


def build_samples(limit: int):
    rows = load_jsonl()
    banners = sorted((r for r in rows if r.get('kind') == 'banner'), key=lambda r: r['t'])
    fields = sorted((r for r in rows if r.get('kind') == 'field'
                     and (r.get('proto') or {}).get('mySkills')), key=lambda r: r['t'])
    b_ts = [r['t'] for r in banners]
    f_ts = [r['t'] for r in fields]

    files = sorted(glob.glob(os.path.join(ROI_DIR, 'roi_*.png')))
    samples = []
    for fp in files:
        name = os.path.basename(fp)
        # 2026-10-13 起文件名带场景段：roi_{场景}_{ms}_{seq}_{id}.png（此前 roi_{ms}_{seq}_{id}）。
        # 场景段可选捕获，新旧格式都解析；更早的旧式命名（样本脏，v4 已证伪）仍跳过。
        m = re.match(r'roi_(?:[A-Za-z0-9_-]+?)_(\d{10,})_\d+_(.+)\.png$', name) or \
            re.match(r'roi_(\d{10,})_\d+_(.+)\.png$', name)
        if not m:
            continue
        ms, rid = int(m.group(1)), m.group(2)
        # 最近 banner 行（±200ms）
        i = bisect.bisect_left(b_ts, ms)
        cand = sorted(((abs(b_ts[j] - ms), j) for j in (i - 1, i, i + 1) if 0 <= j < len(b_ts)))
        if not cand or cand[0][0] > 200:
            continue
        brow = banners[cand[0][1]]
        # 最近 field 行（±8s）拿协议快照
        j0 = bisect.bisect_left(f_ts, ms)
        fcand = sorted(((abs(f_ts[j] - ms), j) for j in range(max(0, j0 - 4), min(len(f_ts), j0 + 4))))
        proto = {}
        if fcand and fcand[0][0] <= 8000:
            proto = fields[fcand[0][1]].get('proto') or {}
        pool = [s for s in (proto.get('mySkills') or [])
                if s and not any(f in s for f in POOL_FILTER)]
        samples.append({
            'file': fp, 'ms': ms, 'id': rid, 'raw': brow.get('raw', ''),
            'my_active': proto.get('myActive') or '', 'enemy_active': proto.get('enemyActive') or '',
            'pool': pool,
        })
        if limit and len(samples) >= limit:
            break
    return samples


def split_banner(raw: str):
    """按「使出了」切出（精灵段, 技能段）；无标记返回 (raw, '')。兼容「使了」变体。"""
    for sep in (MARKER, '使了', '使出', '使'):
        if sep in raw:
            a, b = raw.split(sep, 1)
            return a, b.strip('！!。，,. 、~')
    return raw, ''


def overlap_cnt(pred: str, truth: str) -> float:
    """truth 字符被 pred 覆盖的召回率（Counter 交集，与 truth 长度归一）。"""
    if not truth:
        return 0.0
    cp, ct = Counter(pred), Counter(truth)
    return sum((cp & ct).values()) / max(len(truth), 1)


def char_sim(pred: str, truth: str) -> float:
    return overlap_cnt(pred, truth)


def score_text(pred_text: str, sample: dict) -> dict:
    pet_seg, skill_seg = split_banner(pred_text)
    pool = sample['pool']
    exact = 1 if (skill_seg and pool and skill_seg in pool) else 0
    best_sim, best_skill = 0.0, ''
    if skill_seg and pool:
        for s in pool:
            v = char_sim(skill_seg, s)
            if v > best_sim:
                best_sim, best_skill = v, s
    pets = [p for p in (sample['my_active'], sample['enemy_active']) if p]
    pet_recall = max((overlap_cnt(pet_seg, p) for p in pets), default=0.0)
    marker = 1 if MARKER in pred_text else 0
    return {'exact': exact, 'best_sim': best_sim, 'best_skill': best_skill,
            'pet_recall': pet_recall, 'marker': marker}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--models', default='mobile,server')
    ap.add_argument('--variants', default='raw,tight,tight_gray,tight_bin')
    args = ap.parse_args()

    models = {}
    for name in args.models.split(','):
        path = MOBILE_ONNX if name == 'mobile' else SERVER_ONNX
        if not os.path.exists(path):
            print(f'[skip] 模型不存在: {path}')
            continue
        models[name] = RecEngine(path)
        print(f'[load] {name}: {os.path.basename(path)}')
    if not models:
        sys.exit('无可用模型')

    samples = build_samples(args.limit)
    print(f'[samples] {len(samples)} 个 ROI（含真值锚）')
    anchored = [s for s in samples if MARKER in s['raw'] and s['pool']]
    print(f'[samples] 技能段可锚定子集: {len(anchored)}（raw 含「使出了」且协议技能池非空）')

    want_variants = args.variants.split(',')
    agg = defaultdict(lambda: defaultdict(list))
    lat = defaultdict(list)
    detail = []
    for si, s in enumerate(samples):
        crop = np.asarray(Image.open(s['file']).convert('RGB'))
        for vname, vcrop in variants(crop).items():
            if vname not in want_variants:
                continue
            for mname, eng in models.items():
                t0 = time.perf_counter()
                text, conf = eng.rec(vcrop)
                dt = (time.perf_counter() - t0) * 1000
                lat[(mname, vname)].append(dt)
                sc = score_text(text, s)
                key = (mname, vname)
                agg[key]['conf'].append(conf)
                agg[key]['marker'].append(sc['marker'])
                agg[key]['pet_recall'].append(sc['pet_recall'])
                if MARKER in s['raw'] and s['pool']:
                    agg[key]['exact'].append(sc['exact'])
                    agg[key]['best_sim'].append(sc['best_sim'])
                detail.append({'file': os.path.basename(s['file']), 'id': s['id'],
                               'raw': s['raw'], 'pred': text, 'conf': round(conf, 3),
                               'model': mname, 'variant': vname,
                               **{k: (round(v, 3) if isinstance(v, float) else v)
                                  for k, v in sc.items()}})
        if (si + 1) % 100 == 0:
            print(f'  ...{si + 1}/{len(samples)}')

    # ── 生产复现校验：offline-mobile/raw 与 JSONL raw 是否一致 ──
    repro = []
    if 'mobile' in models:
        for s in samples[:200]:
            crop = np.asarray(Image.open(s['file']).convert('RGB'))
            text, _ = models['mobile'].rec(crop)
            repro.append(text == s['raw'].strip())

    def mean(x):
        return float(np.mean(x)) if x else float('nan')

    lines = ['# PP-OCRv5 rec mobile vs server 离线对比（真实横幅 ROI）', '',
             f'- 样本：{len(samples)}（新式 ROI 同帧同源），技能段可锚定 {len(anchored)}',
             f'- 复现校验（offline-mobile/raw vs 生产 JSONL raw，n={len(repro)}）：'
             f'{sum(repro)}/{len(repro)} 一致',
             f'- 模型：{", ".join(models)}；预处理变体：{", ".join(want_variants)}', '',
             '| 模型 | 预处理 | 技能段闭集精确命中 | 技能段最好相似 | 精灵名召回 | 「使出了」保留 | 平均置信 | 耗时ms(中位) |',
             '|---|---|---|---|---|---|---|---|']
    order = [(m, v) for m in models for v in want_variants]
    for key in order:
        if key not in agg:
            continue
        a = agg[key]
        med = float(np.median(lat[key])) if lat[key] else float('nan')
        lines.append('| {} | {} | {:.1%} ({}/{}) | {:.3f} | {:.3f} | {:.1%} | {:.2f} | {:.1f} |'.format(
            key[0], key[1],
            mean(a['exact']), int(np.sum(a['exact'])), len(a['exact']),
            mean(a['best_sim']) if a['best_sim'] else float('nan'),
            mean(a['pet_recall']), mean(a['marker']),
            mean(a['conf']), med))
    # 报告 → stderr（调用方 2> report.md 落盘）
    print('\n'.join(lines), file=sys.stderr)

    summary = {f'{m}|{v}': {k: (float(np.mean(x)) if x else None)
                            for k, x in agg[(m, v)].items()}
               for (m, v) in order if (m, v) in agg}
    lat_med = {f'{m}|{v}': float(np.median(lat[(m, v)])) for (m, v) in order if (m, v) in lat}
    # JSON → stdout 末行（调用方 tail -n 1 > results.json 落盘）
    print(json.dumps({'summary': summary, 'latency_ms_median': lat_med,
                      'repro_rate': (sum(repro) / len(repro)) if repro else None,
                      'detail': detail}, ensure_ascii=False, separators=(',', ':')))


if __name__ == '__main__':
    main()
