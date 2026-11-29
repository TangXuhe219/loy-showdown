#!/usr/bin/env python3
"""从 fingerprint_spec.json 生成客户端 color_fingerprint.g.dart（codegen）。

单一事实源（2026-08-09 评审 #1）：
- fingerprint_spec.json 是所有颜色指纹参数的唯一来源（bins / S / V / center /
  框架色掩码表 / 开关）
- Python 侧 color_fingerprint.py 启动时读取 spec；
- 本脚本从同一 spec 生成 Dart part 文件 color_fingerprint.g.dart，
  color_fingerprint.dart 通过 `part` 引用，不再手写任何参数。
- 两端都不再维护重复常量 → 参数漂移在源头消失。

用法：
    python generate_fingerprint_constants.py
    # 输出：lib/services/image_recognition/color_fingerprint.g.dart

⚠️ 改动 fingerprint_spec.json 后必须重跑本脚本并回归 golden 测试：
    - python tools/ml/avatar_trainer/verify_fingerprint_golden.py

⚠️ 现状（2026-09-11）：本脚本输出现仍指向已随 Flutter 参考端移除的 Dart 客户端
（lib/services/image_recognition/color_fingerprint.g.dart），当前无消费方。
Phase 2 将把输出目标改为 Rust Core 常量 + TS，届时删除 Dart 分支；
在此之前本脚本仅保留以维持 spec → codegen 的既有链路，请勿依赖其 Dart 产物。
"""

import json
import os

SPEC_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                         'fingerprint_spec.json')

# 输出路径（相对脚本目录 → 项目 lib 下）
# ⚠️ 失效路径：lib/ 已随 Flutter 参考端移除；Phase 2 改指 Rust/TS 后删除此分支。
OUT_PATH = os.path.abspath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    '../../..', 'lib', 'services', 'image_recognition',
    'color_fingerprint.g.dart'))


def _fmt(v):
    """浮点格式化：整数输出为 x.0（Dart 需要 double 字面量）。"""
    return f'{v:.1f}' if float(v).is_integer() else f'{v}'


def main():
    with open(SPEC_PATH, encoding='utf-8') as f:
        spec = json.load(f)

    lines = [
        '// GENERATED CODE - DO NOT MODIFY BY HAND.',
        '// 由 tools/ml/avatar_trainer/generate_fingerprint_constants.py 从',
        '// fingerprint_spec.json 生成（单一事实源，2026-08-09 评审 #1）。',
        '// 改动参数请编辑 fingerprint_spec.json 后重跑该脚本。',
        "part of 'color_fingerprint.dart';",
        '',
        f'/// 色相分箱数（来自 fingerprint_spec.json）。',
        f'const int hueHistogramBins = {int(spec["hue_bins"])};',
        '',
        f'/// 饱和度下限（来自 fingerprint_spec.json）。',
        f'const double hueHistogramSMin = {_fmt(spec["s_min"])};',
        '',
        f'/// 明度下限（来自 fingerprint_spec.json）。',
        f'const double hueHistogramVMin = {_fmt(spec["v_min"])};',
        '',
        f'/// 中心裁剪比例（来自 fingerprint_spec.json）。',
        f'const double colorFingerprintCenterRatio = {_fmt(spec["center_ratio"])};',
        '',
        f'/// 框架色掩码开关（来自 fingerprint_spec.json）。',
        f'const bool frameColorMaskEnabled = {str(spec["frame_color_mask_enabled"]).lower()};',
        '',
        '/// 页面框架色排除表（来自 fingerprint_spec.json）。',
        'const List<FrameColorMask> frameColorMasks = [',
    ]
    for m in spec['frame_color_masks']:
        v_max = _fmt(m['v_max'])
        lines.append(
            f'  FrameColorMask(name: \'{m["name"]}\', '
            f'hMin: {_fmt(m["h_min"])}, hMax: {_fmt(m["h_max"])}, '
            f'sMin: {_fmt(m["s_min"])}, vMin: {_fmt(m["v_min"])}, '
            f'vMax: {v_max}),'
        )
    lines.extend(['];', ''])

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))
    print(f'已生成: {OUT_PATH}')


if __name__ == '__main__':
    main()
