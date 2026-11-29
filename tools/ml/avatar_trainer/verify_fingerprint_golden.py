#!/usr/bin/env python3
"""颜色指纹跨语言 golden 校验（Python(spec) ↔ Rust(生产实现)）。

## 判据（全部通过 → 退出码 0）

1. **配置同源**：golden 内嵌的 `config`（bins / s_min / v_min / center_ratio）
   必须逐字段等于 `fingerprint_spec.json` —— 直接检出 Rust 硬编码参数偏离 spec；
2. **掩码同源**：golden 内嵌的 `frame_masks` 必须逐条等于 spec 的 `frame_color_masks`
   （名称 + 6 个区间值）；
3. **直方图一致**：Python 侧按 spec 实现（`color_fingerprint.py`）算出的 12-bin
   直方图与 golden 的 `histogram` 逐 bin 差 ≤ 1e-3 —— 检出裁剪 / 分箱 / 掩码口径漂移。

⚠️ golden 由 Rust 生产实现产出（`cargo run -p battle-ai --example dump_fingerprint`），
本脚本是「被检对象」（Python 侧实现）与「规范源」（spec）的双向对照。
golden 会记录产出时的 `code_revision`；若与当前 HEAD 不同，本脚本会打印 WARN
提示「golden 可能滞后于代码」，但不判失败（指纹无关的提交也会造成差异）。

## 用法

```text
python tools/ml/avatar_trainer/verify_fingerprint_golden.py
# 退出码 0 = 一致；非 0 = 漂移（需检查实现，或按下方流程刷新 golden）

# 刷新 golden（改了 fixture / spec / Rust 实现后必须做）：
python tools/ml/avatar_trainer/generate_fingerprint_fixture.py
cargo run -p battle-ai --example dump_fingerprint -- \
    tools/ml/avatar_trainer/eval_set/fingerprint_fixture/fingerprint_fixture.png \
    tools/ml/avatar_trainer/eval_set/fingerprint_fixture/fingerprint_golden.json
```

依赖：Python 侧 `Pillow`（与 `color_fingerprint.py` 同）；无需 Rust 工具链（读现成 golden）。
"""

import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SPEC_PATH = os.path.join(HERE, 'fingerprint_spec.json')
FIXTURE_DIR = os.path.join(HERE, 'eval_set', 'fingerprint_fixture')
FIXTURE_PNG = os.path.join(FIXTURE_DIR, 'fingerprint_fixture.png')
GOLDEN_JSON = os.path.join(FIXTURE_DIR, 'fingerprint_golden.json')

TOL_HIST = 1e-3
TOL_CFG = 1e-9


def _current_revision():
    """当前工作区 HEAD（短哈希）；不可得时返回 None。"""
    try:
        out = subprocess.run(
            ['git', 'rev-parse', '--short', 'HEAD'],
            cwd=HERE, capture_output=True, text=True, timeout=10,
        )
        if out.returncode == 0:
            return out.stdout.strip() or None
    except (OSError, subprocess.SubprocessError):
        pass
    return None


def main():
    sys.path.insert(0, HERE)
    from color_fingerprint import color_histogram

    if not os.path.exists(FIXTURE_PNG):
        print(f'[ERROR] fixture 缺失：{FIXTURE_PNG}')
        print('        先运行 generate_fingerprint_fixture.py')
        sys.exit(1)
    if not os.path.exists(GOLDEN_JSON):
        print(f'[ERROR] golden 缺失：{GOLDEN_JSON}')
        print('        先运行: cargo run -p battle-ai --example dump_fingerprint -- '
              f'"{FIXTURE_PNG}" "{GOLDEN_JSON}"')
        sys.exit(1)

    with open(SPEC_PATH, encoding='utf-8') as f:
        spec = json.load(f)
    with open(GOLDEN_JSON, encoding='utf-8') as f:
        golden = json.load(f)

    failures = []

    # ── 1. 配置同源（Rust 硬编码 vs spec）──
    cfg = golden.get('config', {})
    for key, spec_key in (('bins', 'hue_bins'), ('s_min', 's_min'),
                          ('v_min', 'v_min'), ('center_ratio', 'center_ratio')):
        g = float(cfg.get(key, float('nan')))
        s = float(spec[spec_key])
        if abs(g - s) > TOL_CFG:
            failures.append(f'config.{key}: golden={g} spec.{spec_key}={s}')

    # ── 2. 掩码同源 ──
    g_masks = golden.get('frame_masks', [])
    s_masks = spec['frame_color_masks']
    fields = ('name', 'h_min', 'h_max', 's_min', 'v_min', 'v_max')
    if len(g_masks) != len(s_masks):
        failures.append(f'frame_masks 条数: golden={len(g_masks)} spec={len(s_masks)}')
    else:
        for i, (gm, sm) in enumerate(zip(g_masks, s_masks)):
            for k in fields:
                gv, sv = gm.get(k), sm[k]
                if isinstance(sv, str):
                    if gv != sv:
                        failures.append(f'frame_masks[{i}].{k}: golden={gv} spec={sv}')
                elif abs(float(gv) - float(sv)) > TOL_CFG:
                    failures.append(f'frame_masks[{i}].{k}: golden={gv} spec={sv}')

    # ── 3. 直方图一致（Python(spec) vs golden）──
    hist = color_histogram(FIXTURE_PNG, frame_color_mask=True)
    g_hist = golden.get('histogram', [])
    if len(g_hist) != len(hist):
        failures.append(f'histogram 长度: golden={len(g_hist)} python={len(hist)}')
    else:
        for i, (g, h) in enumerate(zip(g_hist, hist)):
            if abs(g - h) > TOL_HIST:
                failures.append(f'histogram[{i}]: golden={g} python={h:.4f}')

    # ── 结果 ──
    rev = golden.get('code_revision', 'unknown')
    cur = _current_revision()
    if cur and rev not in ('unknown', cur):
        print(f'[WARN] golden 产出修订 {rev} ≠ 当前 HEAD {cur}，golden 可能滞后于代码'
              '（若指纹参数/实现已改，请按文件头流程刷新）')

    if failures:
        for line in failures:
            print(f'[FAIL] {line}')
        print('[FAIL] Python(spec) 与 Rust golden 漂移：检查两侧实现，或按文件头流程刷新 golden')
        sys.exit(1)

    print(f'[OK] 配置 / 掩码 / 直方图三方一致（{len(hist)} bins，golden 修订 {rev}）')


if __name__ == '__main__':
    main()
