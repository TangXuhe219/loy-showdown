#!/usr/bin/env python3
"""颜色预过滤阈值与融合权重调优分析器（Windows/开发机运行）。

输入：
  --samples <dir>      样本目录（index.json + 各 shot 目录下的 slot_N.png，
                       采集器 collect_color_samples.py 或 fetch_samples.py 产物）
  --gallery gallery.json  参考集（每条目含 embedding + color_hist）
  --onnx embedding_model.onnx  主干模型（onnxruntime 推理查询 embedding，
                       可省略——省略时只分析颜色部分，融合分析不可用）

输出（控制台摘要 + {out}/color_threshold_report.json）：
  1. 正 / 负「颜色余弦」分布（P1/P5/P10/均值）→ 预过滤阈值建议
  2. 预过滤评估：各阈值下的召回率（真实对保留比例）与候选压缩比
  3. 融合权重网格搜索（w = 0..1 步长 0.05）→ 精灵级 / 形态级 Top-1 准确率
  4. 融合 vs 纯 embedding 对比（准确率差异 + 形态纠错案例数）

调优原则（2026-08-08 用户确认「先预过滤再融合」）：
  - 预过滤阈值：取正样本颜色余弦的 P1 分位（接受 ≤1% 召回损失，召回优先），
    再权衡候选压缩比；阈值越低剪枝越弱、越安全
  - 融合权重：取形态级 Top-1 准确率最高的 w（embedding 主、颜色次，
    当前实现 0.7/0.3）；若颜色无法提升形态准确率则维持 embedding-only

用法：
  python eval_color_thresholds.py \
      --samples ./training_data/samples/ \
      --gallery ./training_data/samples/model/gallery.json \
      --onnx ./training_data/samples/model/embedding_model.onnx \
      --out ./color_eval/
"""

import argparse
import json
import os
import sys

import numpy as np

from color_fingerprint import HUE_BINS, color_histogram, histogram_cosine

# 与客户端/训练一致的输入尺寸（不 import train_embedding —— 其顶层 import
# torch 会拖入重型依赖；分析器只依赖 numpy + PIL，onnxruntime 可选）
INPUT_SIZE = 48


def load_samples(data_root):
    """解析 fetch_samples / collect_color_samples 产物的 index.json。

    格式与 train_embedding.load_sample_entries 一致（避免 import torch）：
    {batches: [{dir, slots: ["slot_3.png"...], samples: [{slot, pet_name, form}]}]}
    """
    index_path = os.path.join(data_root, 'index.json')
    with open(index_path, encoding='utf-8') as f:
        index = json.load(f)
    entries = []
    for batch in index.get('batches', []):
        batch_dir = os.path.join(data_root, batch.get('dir', ''))
        slot_files = {}
        for name in batch.get('slots', []):
            parts = name.replace('.png', '').split('_')
            if len(parts) >= 2 and parts[0] == 'slot':
                slot_files[int(parts[1])] = name
        for s in sorted(batch.get('samples', []), key=lambda x: x.get('slot', 0)):
            slot = s.get('slot')
            fname = slot_files.get(slot)
            if not fname:
                continue
            path = os.path.join(batch_dir, fname)
            if not os.path.exists(path):
                continue
            entries.append({
                'path': path,
                'pet_name': (s.get('pet_name') or '').strip(),
                'form': (s.get('form') or '').strip(),
            })
    return entries

# 融合权重网格（与客户端 embeddingScoreWeight 对应，w 越大 embedding 权重越高）
WEIGHT_GRID = [round(w, 2) for w in np.arange(0.0, 1.001, 0.05)]
# 当前生产配置（客户端 avatar_embedding_service.dart 常量）
CURRENT_THRESHOLD = 0.30
CURRENT_W = 0.70


def load_gallery(gallery_path):
    """gallery.json → (entries, index_by_key, index_by_pet)。

    entries 保留原始顺序用于逐条目评分；index_by_key[(pet, form)] 与
    index_by_pet[pet]（同精灵任一条目，用于无精确形态匹配时的兜底）。
    """
    with open(gallery_path, encoding='utf-8') as f:
        raw = json.load(f)
    entries_raw = raw.get('entries', raw) if isinstance(raw, dict) else raw
    entries = []
    index_by_key = {}
    index_by_pet = {}
    for e in entries_raw:
        pet = (e.get('pet_name') or '').strip()
        form = (e.get('form') or '').strip()
        emb = [float(v) for v in e.get('embedding', [])]
        color = [float(v) for v in e.get('color_hist', [])]
        idx = len(entries)
        entries.append({
            'pet_name': pet,
            'form': form,
            'embedding': emb,
            'color_hist': color,
            'index': idx,
        })
        index_by_key[(pet, form)] = idx
        index_by_pet.setdefault(pet, idx)
    return entries, index_by_key, index_by_pet


def build_embedder(onnx_path):
    """加载 ONNX 主干 → 查询图灰度 48×48 → L2 归一化 embedding 的函数。

    预处理与客户端 _embed / 训练验证完全一致（convert('L') 即
    ITU-R 601 灰度，与客户端 0.299/0.587/0.114 公式等价）。
    """
    if not onnx_path or not os.path.exists(onnx_path):
        print(f'[WARN] 未提供 --onnx（{onnx_path}），跳过 embedding 分析', flush=True)
        return None
    try:
        import onnxruntime as ort
    except ImportError:
        print('[WARN] 未安装 onnxruntime，跳过 embedding 分析'
              '（pip install onnxruntime）', flush=True)
        return None
    session = ort.InferenceSession(onnx_path, providers=['CPUExecutionProvider'])
    input_name = session.get_inputs()[0].name
    print(f'[INFO] ONNX 模型加载成功: {onnx_path}', flush=True)

    from PIL import Image

    def embed(path):
        im = Image.open(path).convert('L').resize(
            (INPUT_SIZE, INPUT_SIZE), Image.BICUBIC)
        arr = np.asarray(im, dtype=np.float32) / 255.0
        out = session.run(None, {input_name: arr[None, None, ...]})[0][0]
        norm = float(np.linalg.norm(out))
        return out / norm if norm > 0 else out

    return embed


def _dot(a, b):
    return float(np.dot(np.asarray(a, dtype=np.float64),
                        np.asarray(b, dtype=np.float64)))


def score_samples(samples, entries, index_by_key, index_by_pet, embed):
    """为每条样本计算真实条目得分 + 全量条目得分（返回可评估记录列表）。

    记录字段：
      path / pet / form / form_exact（真实条目是否精确匹配形态）
      true_idx / true_cos / true_color
      cos_all[E] / color_all[E]（全条目得分，用于网格搜索与剪枝统计）
    """
    records = []
    skipped = 0
    for s in samples:
        path = s['path']
        pet = (s.get('pet_name') or '').strip()
        form = (s.get('form') or '').strip()
        true_idx = index_by_key.get((pet, form))
        form_exact = true_idx is not None
        if true_idx is None:
            true_idx = index_by_pet.get(pet)
        if true_idx is None:
            skipped += 1
            print(f'[WARN] gallery 无此精灵条目，跳过: {pet}|{form} ({path})')
            continue

        # 查询颜色指纹（与客户端 computeHueHistogram 一致）
        qcolor = color_histogram(path)
        color_all = np.array([
            histogram_cosine(qcolor, e['color_hist'])
            if e['color_hist'] and len(e['color_hist']) == len(qcolor) else 0.0
            for e in entries
        ], dtype=np.float64)

        if embed is not None:
            qemb = embed(path)
            cos_all = np.array([_dot(qemb, e['embedding']) for e in entries],
                               dtype=np.float64)
        else:
            cos_all = None

        records.append({
            'path': path,
            'pet': pet,
            'form': form,
            'form_exact': form_exact,
            'true_idx': true_idx,
            # 真实条目无色指纹时 true_color=None（不参与正样本分布，
            # 但客户端预过滤会恒保留该条目，recall 视为命中）
            'true_color': None if not entries[true_idx]['color_hist']
                          else float(color_all[true_idx]),
            'true_cos': None if cos_all is None else float(cos_all[true_idx]),
            'cos_all': cos_all,
            'color_all': color_all,
        })
    print(f'[INFO] 可评估样本 {len(records)} 条（跳过 {skipped} 条，'
          f'其中形态精确匹配 {sum(r["form_exact"] for r in records)} 条）',
          flush=True)
    return records


def percentile(values, p):
    if not values:
        return None
    return float(np.percentile(np.asarray(values), p))


def analyze_color(records, entries):
    """正/负颜色余弦分布 + 预过滤召回/剪枝曲线。"""
    pos = [r['true_color'] for r in records if r['true_color'] is not None]
    neg = []
    for r in records:
        for i, v in enumerate(r['color_all']):
            if i != r['true_idx']:
                neg.append(float(v))
    # 负样本全量可能过大（样本×条目），抽样 2 万条控制内存与打印
    if len(neg) > 20000:
        rng = np.random.RandomState(42)
        neg = rng.choice(neg, 20000, replace=False).tolist()

    def recall(t):
        # 真实条目无色指纹（None）→ 客户端恒保留，视为命中
        vals = []
        for r in records:
            if r['true_color'] is None:
                vals.append(1.0)
            else:
                vals.append(1.0 if r['true_color'] >= t else 0.0)
        return float(np.mean(vals))

    def kept_fraction(t):
        # 候选压缩比：与客户端一致——无色指纹条目恒保留，其余按阈值剪枝
        fracs = []
        for r in records:
            kept = np.mean([
                1.0 if not e['color_hist'] else (1.0 if v >= t else 0.0)
                for v, e in zip(r['color_all'], entries)
            ])
            fracs.append(kept)
        return float(np.mean(fracs))

    curve = []
    for t in np.arange(0.0, 0.801, 0.05):
        curve.append({
            'threshold': round(float(t), 2),
            'recall': round(recall(t), 4),
            'kept_fraction': round(kept_fraction(t), 4),
        })
    return {
        'positive_p1': percentile(pos, 1),
        'positive_p5': percentile(pos, 5),
        'positive_p10': percentile(pos, 10),
        'positive_mean': percentile(pos, 50),
        'negative_mean': percentile(neg, 50),
        'negative_p95': percentile(neg, 95),
        'current_threshold': CURRENT_THRESHOLD,
        'recall_at_current': round(recall(CURRENT_THRESHOLD), 4),
        'kept_fraction_at_current': round(kept_fraction(CURRENT_THRESHOLD), 4),
        'curve': curve,
    }


def analyze_fusion(records, entries):
    """融合权重网格搜索：精灵级 / 形态级 Top-1 准确率。

    [records] 可评估记录；[entries] gallery 条目列表（用于取 argmax 后的条目）。
    """
    form_records = [r for r in records if r['form_exact']]
    pet = []
    form = []
    for w in WEIGHT_GRID:
        pet_hit = 0
        form_hit = 0
        for r in records:
            fused = w * r['cos_all'] + (1 - w) * r['color_all']
            top_entry = entries[int(np.argmax(fused))]
            if top_entry['pet_name'] == r['pet']:
                pet_hit += 1
                # 形态级只在真实条目精确匹配形态的子集上评估
                if r['form_exact'] and top_entry['form'] == r['form']:
                    form_hit += 1
        pet.append({'w': w, 'pet_acc': round(pet_hit / len(records), 4)})
        form.append({
            'w': w,
            'form_acc': round(form_hit / len(form_records), 4)
            if form_records else None,
        })
    return pet, form, len(form_records)


def main():
    parser = argparse.ArgumentParser(description='颜色阈值/权重调优分析器')
    parser.add_argument('--samples', required=True, help='样本目录（含 index.json）')
    parser.add_argument('--gallery', required=True, help='gallery.json 路径')
    parser.add_argument('--onnx', default=None, help='embedding_model.onnx（可省略）')
    parser.add_argument('--out', default='./color_eval/', help='报告输出目录')
    args = parser.parse_args()

    if not os.path.exists(os.path.join(args.samples, 'index.json')):
        print(f'[ERROR] 样本目录缺少 index.json: {args.samples}', flush=True)
        sys.exit(1)
    if not os.path.exists(args.gallery):
        print(f'[ERROR] gallery.json 不存在: {args.gallery}', flush=True)
        sys.exit(1)

    samples = load_samples(args.samples)
    print(f'[INFO] 样本 {len(samples)} 条', flush=True)
    entries, index_by_key, index_by_pet = load_gallery(args.gallery)
    print(f'[INFO] gallery 条目 {len(entries)} 条（按 (精灵,形态) 聚类）', flush=True)
    embed = build_embedder(args.onnx)

    records = score_samples(samples, entries, index_by_key, index_by_pet, embed)
    if len(records) < 3:
        print('[ERROR] 可评估样本不足 3 条，无法得出可靠结论', flush=True)
        sys.exit(1)

    report = {'samples_evaluated': len(records)}

    # ── 1. 颜色分布 + 预过滤评估 ──
    color = analyze_color(records, entries)
    report['color'] = color
    print('\n═══ 颜色预过滤评估 ═══')
    print(f"  真实对颜色余弦: P1={color['positive_p1']:.3f} "
          f"P5={color['positive_p5']:.3f} P10={color['positive_p10']:.3f} "
          f"中位={color['positive_mean']:.3f}")
    print(f"  错误对颜色余弦: 中位={color['negative_mean']:.3f} "
          f"P95={color['negative_p95']:.3f}")
    print(f"  当前阈值 {CURRENT_THRESHOLD}: 召回={color['recall_at_current']:.3f} "
          f"候选保留比={color['kept_fraction_at_current']:.3f}")
    print(f"  [建议] 预过滤阈值 = P1 = {color['positive_p1']:.3f} "
          f"（召回 ≥ 99%，剪枝力度见 curve）")

    # ── 2. 融合权重网格搜索 ──
    if embed is not None:
        pet_curve, form_curve, n_form = analyze_fusion(records, entries)
        report['fusion'] = {
            'current_w': CURRENT_W,
            'pet_curve': pet_curve,
            'form_curve': form_curve,
            'form_evaluable': n_form,
        }
        best_pet = max(pet_curve, key=lambda x: x['pet_acc'])
        cur_pet = next(x for x in pet_curve if abs(x['w'] - CURRENT_W) < 1e-9)
        emb_pet = next(x for x in pet_curve if x['w'] == 1.0)
        report['fusion']['best_w_pet'] = best_pet['w']
        report['fusion']['best_pet_acc'] = best_pet['pet_acc']
        print('\n═══ 融合权重网格搜索（精灵级 / 形态级 Top-1）═══')
        print(f"  当前 w={CURRENT_W}: 精灵级={cur_pet['pet_acc']:.3f}")
        print(f"  纯 embedding (w=1.0): 精灵级={emb_pet['pet_acc']:.3f}")
        if n_form > 0:
            best_form = max(form_curve, key=lambda x: x['form_acc'])
            cur_form = next(x for x in form_curve if abs(x['w'] - CURRENT_W) < 1e-9)
            emb_form = next(x for x in form_curve if x['w'] == 1.0)
            report['fusion']['best_w_form'] = best_form['w']
            report['fusion']['best_form_acc'] = best_form['form_acc']
            print(f"  当前 w={CURRENT_W}: 形态级={cur_form['form_acc']:.3f}")
            print(f"  纯 embedding (w=1.0): 形态级={emb_form['form_acc']:.3f}")
            print(f"  [建议] 形态级最优 w={best_form['w']:.2f} "
                  f"（准确率 {best_form['form_acc']:.3f}）；"
                  f"精灵级最优 w={best_pet['w']:.2f} "
                  f"（准确率 {best_pet['pet_acc']:.3f}）")
        else:
            best_form = None
            print(f"  [建议] 精灵级最优 w={best_pet['w']:.2f} "
                  f"（准确率 {best_pet['pet_acc']:.3f}）；无形态精确匹配样本，"
                  f"无法评估形态级")
        # 形态纠错案例数：embedding 判对精灵但形态错，融合后纠正
        fix = 0
        if best_form is not None:
            for r in records:
                if not r['form_exact']:
                    continue
                emb_top = entries[int(np.argmax(r['cos_all']))]
                fused_top = entries[int(np.argmax(
                    best_form['w'] * r['cos_all'] + (1 - best_form['w']) * r['color_all']))]
                if emb_top['pet_name'] == r['pet'] and emb_top['form'] != r['form'] \
                        and fused_top['pet_name'] == r['pet'] and fused_top['form'] == r['form']:
                    fix += 1
        report['fusion']['form_correction_cases'] = fix
        print(f"  形态纠错案例（embedding 对精灵错形态 → 融合纠正）: {fix} 例")
    else:
        print('\n[INFO] 未加载 embedding 模型，跳过融合权重分析（提供 --onnx 可启用）')

    # ── 3. 逐样本数据导出（供 color_eval_report.py 生成 HTML 报告）──
    # 存储每样本的全量得分数组（cos_all / color_all），报告工具纯展示
    # 即可重算分布/曲线/失败分类，无需重跑 embedding 推理。
    # 文件体积：条目 E × 样本 S × 2 数组，round 4 位小数（开发机工具可接受）。
    samples_eval = []
    for r in records:
        cos_all = r['cos_all']
        if cos_all is not None:
            fused = CURRENT_W * cos_all + (1 - CURRENT_W) * r['color_all']
        else:
            fused = r['color_all']  # 无 embedding 时融合退化为纯颜色排序
        order = np.argsort(-fused)
        samples_eval.append({
            'path': os.path.relpath(r['path'], args.samples),
            'pet': r['pet'],
            'form': r['form'],
            'form_exact': r['form_exact'],
            'true_idx': r['true_idx'],
            'true_color': r['true_color'],
            'true_cos': r['true_cos'],
            # 客户端预过滤判定：真实条目无色指纹恒保留（None→True）
            'prefilter_pass': r['true_color'] is None
                              or r['true_color'] >= CURRENT_THRESHOLD,
            # 当前权重下的 Top-5 候选（报告卡片直接展示，无需再算）
            'candidates': [
                {
                    'pet_name': entries[int(i)]['pet_name'],
                    'form': entries[int(i)]['form'],
                    'cos': None if cos_all is None
                           else round(float(cos_all[i]), 4),
                    'color': round(float(r['color_all'][i]), 4),
                    'fused': round(float(fused[i]), 4),
                    'is_true': int(i) == r['true_idx'],
                }
                for i in order[:5]
            ],
            'cos_all': None if cos_all is None
                       else [round(float(v), 4) for v in cos_all],
            'color_all': [round(float(v), 4) for v in r['color_all']],
        })

    os.makedirs(args.out, exist_ok=True)
    samples_eval_path = os.path.join(args.out, 'samples_eval.json')
    with open(samples_eval_path, 'w', encoding='utf-8') as f:
        json.dump({
            'meta': {
                'current_threshold': CURRENT_THRESHOLD,
                'current_w': CURRENT_W,
                'hue_bins': HUE_BINS,
                'entries': len(entries),
                'has_embedding': embed is not None,
            },
            'samples': samples_eval,
        }, f, ensure_ascii=False, indent=1)
    print(f'[INFO] 逐样本数据已导出: {samples_eval_path} '
          f'（{len(samples_eval)} 条，供 color_eval_report.py 生成 HTML）')

    out_path = os.path.join(args.out, 'color_threshold_report.json')
    with open(out_path, 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print(f'\n[INFO] 报告已写入: {out_path}')


if __name__ == '__main__':
    main()
