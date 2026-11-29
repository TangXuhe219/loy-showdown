#!/usr/bin/env python3
"""颜色调优 HTML 报告生成器（Windows/开发机）— 失败案例可视化排查。

输入：
  --samples <dir>        样本目录（index.json + 槽位裁剪图，消费
                         eval_color_thresholds.py 输出 samples_eval.json
                         中的相对路径）
  --gallery gallery.json  参考集（供失败卡片展示真实/候选条目的颜色指纹）
  --samples-eval samples_eval.json  eval 导出的逐样本数据（含全量得分数组）
  --report color_threshold_report.json  可选：eval 的汇总报告（展示
                         建议阈值 P1 / 最优权重）
  --out <dir>            输出目录（生成 color_threshold_report.html）

报告内容（自包含单文件 HTML，零外部资源，SVG 图表 + base64 内嵌图）：
  1. 概览区：样本量 / 参数对比（当前 vs 建议）/ 四类样本计数
  2. 分布与曲线区：正负颜色余弦分布直方图、阈值-召回/剪枝曲线、
     权重-准确率曲线（纯 SVG 绘制，不依赖 matplotlib）
  3. 失败案例区（核心）：按「召回失败 / 形态误判 / 精灵误判」分组，
     每例卡片 = 裁剪图 + 真值 + Top-5 候选得分表 + 查询/真实/Top1
     三者 12-bin 色相直方图对比
  4. 明细表：全量样本（真值 / 预测 / 各类得分，可按列排序）

分类口径（与客户端当前参数 meta.current_threshold / current_w 一致）：
  - 召回失败：真实条目颜色余弦 < 阈值（会被 Stage -1 预过滤剔除）
  - 形态误判：精灵对、形态错（form_exact 样本）
  - 精灵误判：精灵都错
  - 正确 / 精灵对但形态未评估

用法：
  python color_eval_report.py \
      --samples ./training_data/samples/ \
      --gallery ./training_data/samples/model/gallery.json \
      --samples-eval ./color_eval/samples_eval.json \
      --report ./color_eval/color_threshold_report.json \
      --out ./color_eval/
"""

import argparse
import base64
import html
import json
import os
import sys

import numpy as np

from color_fingerprint import HUE_BINS

# 失败类别（中英对照，用于 badge 与分组）
CATEGORIES = {
    'recall_fail': '召回失败',
    'form_wrong': '形态误判',
    'pet_wrong': '精灵误判',
    'pet_correct_form_na': '精灵对·形态未评估',
    'correct': '正确',
}
CAT_ORDER = ['recall_fail', 'form_wrong', 'pet_wrong', 'pet_correct_form_na', 'correct']
CAT_COLORS = {
    'recall_fail': '#e53935',   # 红：最严重
    'form_wrong': '#fb8c00',    # 橙
    'pet_wrong': '#8e24aa',     # 紫
    'pet_correct_form_na': '#9e9e9e',  # 灰
    'correct': '#43a047',       # 绿
}


# ── 加载 ───────────────────────────────────────────────────────

def load_entries(gallery_path):
    """gallery.json → 条目列表（保持原始顺序，供 true_idx / argmax 定位）。"""
    with open(gallery_path, encoding='utf-8') as f:
        raw = json.load(f)
    entries_raw = raw.get('entries', raw) if isinstance(raw, dict) else raw
    return [{
        'pet_name': (e.get('pet_name') or '').strip(),
        'form': (e.get('form') or '').strip(),
        'color_hist': [float(v) for v in e.get('color_hist', [])],
    } for e in entries_raw]


def load_samples_eval(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def classify(rec, entries, thr, w):
    """按当前参数（预过滤 + 融合）给样本分类。"""
    if not rec['prefilter_pass']:
        return 'recall_fail'
    cos_all = rec['cos_all']
    color_all = np.asarray(rec['color_all'], dtype=np.float64)
    if cos_all is not None:
        fused = w * np.asarray(cos_all, dtype=np.float64) + (1 - w) * color_all
    else:
        fused = color_all
    top = entries[int(np.argmax(fused))]
    if top['pet_name'] == rec['pet']:
        if rec['form_exact'] and top['form'] == rec['form']:
            return 'correct'
        if rec['form_exact']:
            return 'form_wrong'
        return 'pet_correct_form_na'
    return 'pet_wrong'


# ── SVG 图表 ───────────────────────────────────────────────────

def svg_line_chart(series, width=720, height=260, xlabel='', ylabel=''):
    """多折线图。series = [(name, color, [(x, y), ...]), ...]"""
    pts_all = [p for _, _, pts in series for p in pts]
    if not pts_all:
        return '<p class="note">无数据</p>'
    xs = [p[0] for p in pts_all]
    ys = [p[1] for p in pts_all]
    x0, x1 = min(xs), max(xs)
    y0, y1 = min(ys), max(ys)
    if x1 == x0:
        x1 = x0 + 1
    if y1 == y0:
        y1 = y0 + 1
    y0 = max(0.0, y0)
    y1 = min(1.0, max(y1, 0.05))  # 准确率/召回区间 [0,1] 内显示
    pad_l, pad_r, pad_t, pad_b = 42, 14, 14, 30

    def tx(x):
        return pad_l + (x - x0) / (x1 - x0) * (width - pad_l - pad_r)

    def ty(y):
        return height - pad_b - (y - y0) / (y1 - y0) * (height - pad_t - pad_b)

    out = [f'<svg viewBox="0 0 {width} {height}" class="chart">']
    # 水平网格 + 0 基准
    for gy in np.linspace(y0, y1, 5):
        out.append(f'<line x1="{pad_l}" y1="{ty(gy):.1f}" x2="{width - pad_r}" '
                   f'y2="{ty(gy):.1f}" stroke="#e0e0e0" stroke-width="1"/>')
        out.append(f'<text x="{pad_l - 6}" y="{ty(gy) + 4:.1f}" text-anchor="end" '
                   f'class="axis">{gy:.2f}</text>')
    # 垂直网格
    for gx in np.linspace(x0, x1, 6):
        out.append(f'<line x1="{tx(gx):.1f}" y1="{pad_t}" x2="{tx(gx):.1f}" '
                   f'y2="{height - pad_b}" stroke="#f0f0f0" stroke-width="1"/>')
        out.append(f'<text x="{tx(gx):.1f}" y="{height - pad_b + 16}" '
                   f'text-anchor="middle" class="axis">{gx:.2f}</text>')
    # 折线
    for name, color, pts in series:
        d = 'M' + ' L'.join(f'{tx(x):.1f},{ty(y):.1f}' for x, y in pts)
        out.append(f'<polyline points="{d[1:]}" fill="none" stroke="{color}" '
                   f'stroke-width="2"/>')
    out.append(f'<text x="{pad_l}" y="14" class="legend">{html.escape(xlabel)}'
               f'{" · " + html.escape(ylabel) if ylabel else ""}</text>')
    out.append('</svg>')
    return '\n'.join(out)


def svg_hist_overlay(pos, neg, thr=None, p1=None, width=720, height=260):
    """正（绿）/负（红）颜色余弦分布直方图叠加 + 阈值/P1 竖线。"""
    bins = 40
    pb = np.zeros(bins)
    nb = np.zeros(bins)
    for v in pos:
        pb[min(int(v * bins), bins - 1)] += 1
    for v in neg:
        nb[min(int(v * bins), bins - 1)] += 1
    maxc = max(float(pb.max()), float(nb.max()), 1.0)
    pad_l, pad_r, pad_t, pad_b = 42, 14, 14, 30
    bw = (width - pad_l - pad_r) / bins
    out = [f'<svg viewBox="0 0 {width} {height}" class="chart">']
    for i in range(bins):
        x = pad_l + i * bw
        h_p = pb[i] / maxc * (height - pad_t - pad_b)
        h_n = nb[i] / maxc * (height - pad_t - pad_b)
        out.append(f'<rect x="{x:.1f}" y="{height - pad_b - h_p:.1f}" width="{bw - 1:.1f}" '
                   f'height="{h_p:.1f}" fill="#43a047" fill-opacity="0.45"/>')
        out.append(f'<rect x="{x:.1f}" y="{height - pad_b - h_n:.1f}" width="{bw - 1:.1f}" '
                   f'height="{h_n:.1f}" fill="#e53935" fill-opacity="0.45"/>')
    for x, color, label in ((thr, '#1565c0', '当前阈值'),
                            (p1, '#6a1b9a', 'P1 建议')):
        if x is None:
            continue
        px = pad_l + x * (width - pad_l - pad_r)
        out.append(f'<line x1="{px:.1f}" y1="{pad_t}" x2="{px:.1f}" '
                   f'y2="{height - pad_b}" stroke="{color}" stroke-width="2" '
                   f'stroke-dasharray="5 3"/>')
        out.append(f'<text x="{px:.1f}" y="12" fill="{color}" class="axis" '
                   f'text-anchor="middle">{label} {x:.2f}</text>')
    out.append('<text x="10" y="16" fill="#43a047" class="legend">正样本(真实对)</text>'
               '<text x="10" y="32" fill="#e53935" class="legend">负样本(错误对)</text>')
    out.append('</svg>')
    return '\n'.join(out)


def hue_bars(hist, width=720, height=64, label=''):
    """12-bin 色相直方图条形图（每个 bin 按其真实色相着色）。"""
    if not hist or len(hist) != HUE_BINS:
        return '<p class="note">无颜色指纹</p>'
    maxv = max(hist) if max(hist) > 0 else 1.0
    bw = width / HUE_BINS
    out = [f'<svg viewBox="0 0 {width} {height}" class="chart hbars">']
    for i, v in enumerate(hist):
        h = max(2.0, v / maxv * (height - 14))
        hue_deg = i / HUE_BINS * 360.0
        out.append(f'<rect x="{i * bw:.1f}" y="{height - 14 - h:.1f}" '
                   f'width="{bw - 1:.1f}" height="{h:.1f}" '
                   f'fill="hsl({hue_deg:.0f}, 70%, 55%)"/>')
        out.append(f'<text x="{i * bw + bw / 2:.1f}" y="{height - 2}" '
                   f'text-anchor="middle" class="axis" font-size="9">{v:.2f}</text>')
    out.append(f'<text x="0" y="10" class="legend">{html.escape(label)}</text>')
    out.append('</svg>')
    return '\n'.join(out)


# ── HTML 组装 ──────────────────────────────────────────────────

def img_b64(path):
    if not path or not os.path.exists(path):
        return None
    try:
        with open(path, 'rb') as f:
            return 'data:image/png;base64,' + base64.b64encode(f.read()).decode()
    except Exception:
        return None


def escape(v):
    return html.escape(str(v) if v is not None else '')


def candidate_row(c, is_top=False):
    hit = '✓命中' if c['is_true'] else '✗'
    cls = 'hit' if c['is_true'] else 'miss'
    return (f'<tr class="{cls}{" top" if is_top else ""}">'
            f'<td>{escape(c["pet_name"])}'
            f'{"（" + escape(c["form"]) + "）" if c["form"] else ""}</td>'
            f'<td>{escape(c["cos"])}</td>'
            f'<td>{escape(c["color"])}</td>'
            f'<td>{escape(c["fused"])}</td>'
            f'<td>{hit}</td></tr>')


def build_report(args):
    data = load_samples_eval(args.samples_eval)
    meta = data['meta']
    samples = data['samples']
    thr = float(meta['current_threshold'])
    w = float(meta['current_w'])
    has_emb = bool(meta['has_embedding'])

    entries = load_entries(args.gallery)
    if len(entries) != int(meta['entries']):
        print(f'[WARN] gallery 条目数 {len(entries)} 与 samples_eval meta '
              f'({meta["entries"]}) 不一致，报告可能错位', flush=True)

    # 可选汇总报告（建议参数）
    suggested = None
    if args.report and os.path.exists(args.report):
        with open(args.report, encoding='utf-8') as f:
            suggested = json.load(f)

    # 逐样本分类 + 真实/候选直方图
    cats = {k: [] for k in CATEGORIES}
    for r in samples:
        # 绝对路径（samples_eval 存相对路径，报告用 --samples 解析）
        r['_path_abs'] = os.path.join(args.samples, r['path'])
        c = classify(r, entries, thr, w)
        r['_cat'] = c
        cats[c].append(r)

    pos = [r['true_color'] for r in samples if r['true_color'] is not None]
    neg = []
    for r in samples:
        for i, v in enumerate(r['color_all']):
            if i != r['true_idx']:
                neg.append(float(v))
    if len(neg) > 20000:
        neg = np.random.RandomState(42).choice(neg, 20000, replace=False).tolist()

    # 曲线数据（从全量数组重算，不依赖 eval 内部实现）
    thr_curve = []
    for t in np.arange(0.0, 0.801, 0.02):
        rec = np.mean([1.0 if r['true_color'] is None
                       else (1.0 if r['true_color'] >= t else 0.0)
                       for r in samples])
        kept = np.mean([
            np.mean([1.0 if not entries[i]['color_hist'] else
                     (1.0 if v >= t else 0.0)
                     for i, v in enumerate(r['color_all'])])
            for r in samples
        ])
        thr_curve.append((round(float(t), 2), round(float(rec), 4),
                          round(float(kept), 4)))
    w_curve_pet, w_curve_form = [], []
    form_samples = [r for r in samples if r['form_exact']]
    for ww in np.arange(0.0, 1.001, 0.05):
        pet_hit = 0
        for r in samples:
            if r['cos_all'] is not None:
                fused = ww * np.asarray(r['cos_all']) + (1 - ww) * np.asarray(r['color_all'])
            else:
                fused = np.asarray(r['color_all'])
            top = entries[int(np.argmax(fused))]
            if top['pet_name'] == r['pet']:
                pet_hit += 1
        w_curve_pet.append((round(float(ww), 2), round(pet_hit / len(samples), 4)))
        if form_samples:
            fh = 0
            for r in form_samples:
                if r['cos_all'] is not None:
                    fused = ww * np.asarray(r['cos_all']) + (1 - ww) * np.asarray(r['color_all'])
                else:
                    fused = np.asarray(r['color_all'])
                top = entries[int(np.argmax(fused))]
                if top['pet_name'] == r['pet'] and top['form'] == r['form']:
                    fh += 1
            w_curve_form.append((round(float(ww), 2), round(fh / len(form_samples), 4)))

    # ── 概览区 ──
    p1 = suggested.get('color', {}).get('positive_p1') if suggested else None
    best_w = (suggested.get('fusion', {}) or {}).get('best_w_form') if suggested else None
    params = [('当前预过滤阈值', f'{thr:.2f}'), ('当前融合权重', f'{w:.2f}')]
    if p1 is not None:
        params.append(('建议阈值(P1)', f'{p1:.3f}'))
    if best_w is not None:
        params.append(('建议权重(形态级最优)', f'{best_w:.2f}'))
    kpis = [('样本总数', len(samples)),
            ('召回失败', len(cats['recall_fail'])),
            ('形态误判', len(cats['form_wrong'])),
            ('精灵误判', len(cats['pet_wrong'])),
            ('正确', len(cats['correct']))]

    h = []
    h.append('<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8">')
    h.append('<title>颜色调优报告</title><style>'
             'body{font-family:"Microsoft YaHei",sans-serif;margin:24px;color:#222;'
             'background:#fafafa}'
             'h1{font-size:22px} h2{font-size:18px;border-bottom:2px solid #ddd;'
             'padding-bottom:6px;margin-top:36px}'
             '.kpis{display:flex;gap:12px;flex-wrap:wrap}'
             '.kpi{background:#fff;border:1px solid #e0e0e0;border-radius:8px;'
             'padding:10px 16px;min-width:90px}'
             '.kpi b{display:block;font-size:22px}'
             '.kpi span{font-size:12px;color:#666}'
             '.kpi.warn b{color:#e53935}'
             '.params{display:flex;gap:12px;flex-wrap:wrap;margin:8px 0}'
             '.param{background:#fff;border:1px solid #e0e0e0;border-radius:8px;'
             'padding:8px 14px;font-size:13px}'
             '.param.suggest{background:#e8f5e9;border-color:#43a047}'
             '.chart{width:100%;max-width:720px;background:#fff;'
             'border:1px solid #eee;border-radius:8px;margin:6px 0}'
             '.legend{font-size:12px;fill:#555} .axis{font-size:10px;fill:#777}'
             '.cards{display:flex;flex-direction:column;gap:14px}'
             '.card{background:#fff;border:1px solid #e0e0e0;border-radius:10px;'
             'padding:14px}'
             '.badge{display:inline-block;color:#fff;border-radius:4px;'
             'padding:2px 8px;font-size:12px;margin-right:8px}'
             '.card-head{font-size:13px;color:#555;margin-bottom:10px}'
             '.card-body{display:flex;gap:14px;flex-wrap:wrap}'
             '.crop{width:150px;height:auto;border:1px solid #ccc;border-radius:6px;'
             'background:#fff}'
             'table{border-collapse:collapse;font-size:12px;width:100%;max-width:640px}'
             'th,td{border:1px solid #e0e0e0;padding:3px 8px;text-align:left}'
             'th{background:#f5f5f5;cursor:pointer}'
             'tr.hit{background:#e8f5e9} tr.miss{background:#fdecea}'
             'tr.top td{font-weight:bold}'
             '.hist-blk{margin-top:10px}'
             '.detail{background:#fff;border:1px solid #e0e0e0;border-radius:8px;'
             'padding:10px;max-height:560px;overflow:auto}'
             '.detail table{max-width:100%}'
             '.note{color:#999;font-size:12px}'
             '</style></head><body>')

    h.append('<h1>精灵头像识别 · 颜色预过滤/融合权重调优报告</h1>')
    h.append('<div class="params">' + ''.join(
        f'<div class="param{" suggest" if "建议" in k else ""}">{escape(k)}: '
        f'<b>{escape(v)}</b></div>' for k, v in params) + '</div>')
    h.append('<div class="kpis">' + ''.join(
        f'<div class="kpi{" warn" if k in ("召回失败", "形态误判", "精灵误判") and v > 0 else ""}">'
        f'<b>{v}</b><span>{escape(k)}</span></div>' for k, v in kpis) + '</div>')
    if not has_emb:
        h.append('<p class="note">未加载 embedding 模型（eval 未提供 --onnx），'
                 '融合曲线仅反映颜色通道。</p>')

    # ── 分布与曲线区 ──
    h.append('<h2>分布与曲线</h2>')
    h.append('<p class="note">正样本=真实对颜色余弦（应尽量靠近 1）；'
             '负样本=错误对颜色余弦（分布越靠 0，预过滤越有效）。</p>')
    h.append(svg_hist_overlay(pos, neg, thr=thr, p1=p1))
    h.append('<p class="note">阈值-召回曲线：召回应 ≥99%（阈值 ≤ P1）；'
             '候选保留比越低剪枝越强。</p>')
    h.append(svg_line_chart([
        ('召回', '#1565c0', [(t, r) for t, r, _ in thr_curve]),
        ('候选保留比', '#fb8c00', [(t, k) for t, _, k in thr_curve]),
    ], xlabel='预过滤阈值', ylabel='比率'))
    h.append('<p class="note">权重-准确率曲线：w=1.0 为纯 embedding，'
             'w=0 为纯颜色；形态级取最高点对应权重。</p>')
    h.append(svg_line_chart([
        ('精灵级 Top-1', '#43a047', w_curve_pet),
        ('形态级 Top-1', '#8e24aa', w_curve_form),
    ], xlabel='w（embedding 权重）', ylabel='准确率'))

    # ── 失败案例区 ──
    h.append('<h2>失败案例</h2>')
    h.append('<div class="cards">')
    shown = 0
    for cat in CAT_ORDER:
        if cat in ('correct', 'pet_correct_form_na'):
            continue
        items = cats[cat]
        if not items:
            continue
        h.append(f'<h3 style="color:{CAT_COLORS[cat]}">'
                 f'{CATEGORIES[cat]}（{len(items)} 例）</h3>')
        for r in items[:20]:  # 每类最多展示 20 例，避免 HTML 过大
            shown += 1
            crop_src = img_b64(os.path.join(args.samples, r['path']))
            # 真实条目 / Top1 候选的 12-bin 直方图（取 gallery 指纹）
            true_hist = entries[r['true_idx']]['color_hist']
            cos_all = r['cos_all']
            if cos_all is not None:
                fused = w * np.asarray(cos_all) + (1 - w) * np.asarray(r['color_all'])
            else:
                fused = np.asarray(r['color_all'])
            top_i = int(np.argmax(fused))
            top_hist = entries[top_i]['color_hist']

            head_bits = [f'<span class="badge" style="background:{CAT_COLORS[cat]}">'
                         f'{CATEGORIES[cat]}</span>',
                         f'真值: <b>{escape(r["pet"])}'
                         f'{"（" + escape(r["form"]) + "）" if r["form"] else ""}</b>']
            if r['true_color'] is not None:
                head_bits.append(
                    f'真实颜色余弦: <b>{r["true_color"]:.3f}</b>'
                    f'（{"预过滤剔除!" if not r["prefilter_pass"] else "通过预过滤"}）')
            else:
                head_bits.append('真实条目无色指纹')
            if r['true_cos'] is not None:
                head_bits.append(f'真实 embedding 余弦: {r["true_cos"]:.3f}')

            img_html = (f'<img class="crop" src="{crop_src}" alt="crop">'
                        if crop_src else '<p class="note">裁剪图缺失</p>')
            cand_html = ('<table><tr><th>候选</th><th>cos</th><th>color</th>'
                         '<th>fused</th><th>命中</th></tr>'
                         + ''.join(candidate_row(c, is_top=i == 0)
                                   for i, c in enumerate(r['candidates']))
                         + '</table>')
            hist_html = ('<div class="hist-blk">'
                         + hue_bars(hist_of_query(r), width=240, label='查询直方图')
                         + hue_bars(true_hist, width=240,
                                    label=f'真实条目 {r["pet"]}'
                                          f'{("（" + r["form"] + "）") if r["form"] else ""}')
                         + hue_bars(top_hist, width=240,
                                    label=f'Top1 候选 {entries[top_i]["pet_name"]}'
                                          f'{("（" + entries[top_i]["form"] + "）") if entries[top_i]["form"] else ""}')
                         + '</div>')

            h.append(f'<div class="card"><div class="card-head">'
                     + ' · '.join(head_bits) + '</div>'
                     f'<div class="card-body">{img_html}{cand_html}</div>{hist_html}</div>')
    if shown == 0:
        h.append('<p class="note">无失败样本（召回失败 / 形态误判 / 精灵误判均为 0）。</p>')
    h.append('</div>')

    # ── 明细表 ──
    h.append('<h2>全量样本明细（点击表头排序）</h2>')
    h.append('<div class="detail"><table id="detail"><thead><tr>'
             '<th data-k="cat">类别</th><th data-k="pet">真值</th>'
             '<th data-k="tc">真实颜色</th><th data-k="tcos">真实cos</th>'
             '<th data-k="top">Top1</th><th data-k="fused">Top1 fused</th>'
             '<th data-k="path">路径</th></tr></thead><tbody>')
    for r in samples:
        cos_all = r['cos_all']
        fused = (w * np.asarray(cos_all) + (1 - w) * np.asarray(r['color_all'])
                 if cos_all is not None else np.asarray(r['color_all']))
        top = entries[int(np.argmax(fused))]
        true_color_txt = ('' if r['true_color'] is None
                          else f'{r["true_color"]:.3f}')
        true_cos_txt = '' if r['true_cos'] is None else f'{r["true_cos"]:.3f}'
        h.append(f'<tr><td style="color:{CAT_COLORS[r["_cat"]]}">'
                 f'{CATEGORIES[r["_cat"]]}</td>'
                 f'<td>{escape(r["pet"])}'
                 f'{"（" + escape(r["form"]) + "）" if r["form"] else ""}</td>'
                 f'<td>{true_color_txt}</td>'
                 f'<td>{true_cos_txt}</td>'
                 f'<td>{escape(top["pet_name"])}'
                 f'{"（" + escape(top["form"]) + "）" if top["form"] else ""}</td>'
                 f'<td>{fused.max():.3f}</td>'
                 f'<td class="note">{escape(r["path"])}</td></tr>')
    h.append('</tbody></table></div>')

    # 表格排序小脚本（纯前端，无外部依赖）
    h.append('<script>'
             'const data=[...document.querySelectorAll("#detail tbody tr")];'
             'document.querySelectorAll("#detail th").forEach(th=>{'
             'th.onclick=()=>{const k=th.dataset.k;'
             'const dir=th.dataset.dir==="asc"?"desc":"asc";'
             'document.querySelectorAll("#detail th").forEach(x=>delete x.dataset.dir);'
             'th.dataset.dir=dir;'
             'data.sort((a,b)=>{let av=a.children[th.cellIndex].textContent,'
             'bv=b.children[th.cellIndex].textContent;'
             'const an=parseFloat(av),bn=parseFloat(bv);'
             'const cmp=(isNaN(an)||isNaN(bn))?av.localeCompare(bv,"zh"):(an-bn);'
             'return dir==="asc"?cmp:-cmp;});'
             'const tb=document.querySelector("#detail tbody");'
             'data.forEach(tr=>tb.appendChild(tr));};});'
             '</script>')
    h.append('</body></html>')

    os.makedirs(args.out, exist_ok=True)
    out_path = os.path.join(args.out, 'color_threshold_report.html')
    with open(out_path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(h))
    print(f'[INFO] HTML 报告已生成: {out_path}（失败案例 {shown} 例展示）')
    return out_path


def hist_of_query(r):
    """查询图直方图（从裁剪图重算，供卡片对比第一行）。"""
    from color_fingerprint import color_histogram
    try:
        return color_histogram(r['_path_abs'])
    except Exception:
        return []


def main():
    parser = argparse.ArgumentParser(description='颜色调优 HTML 报告生成器')
    parser.add_argument('--samples', required=True, help='样本目录（index.json 所在）')
    parser.add_argument('--gallery', required=True, help='gallery.json 路径')
    parser.add_argument('--samples-eval', required=True,
                        help='eval_color_thresholds.py 导出的 samples_eval.json')
    parser.add_argument('--report', default=None,
                        help='可选：eval 的 color_threshold_report.json（建议参数）')
    parser.add_argument('--out', default='./color_eval/', help='输出目录')
    args = parser.parse_args()

    if not os.path.exists(args.samples_eval):
        print(f'[ERROR] samples_eval.json 不存在: {args.samples_eval}', flush=True)
        sys.exit(1)
    build_report(args)


if __name__ == '__main__':
    main()
