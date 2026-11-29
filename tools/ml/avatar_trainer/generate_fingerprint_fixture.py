#!/usr/bin/env python3
"""生成颜色指纹「跨语言 golden」测试的 fixture 合成图。

## 这套 harness 要解决什么

颜色指纹参数（bins / S 下限 / V 下限 / 中心裁剪比例 / 框架色掩码表）的
**单一真相源是 `fingerprint_spec.json`**（L1-018）。但当前消费方有两套独立实现：

- Python 侧 `color_fingerprint.py`：启动时**读 spec**（真·消费真相源）；
- Rust 侧 `core/battle-ai/src/image_recognition/color_fingerprint.rs`：
  参数**仍为硬编码**（`HueHistogramConfig::default()` / `default_frame_masks()`），
  计划 Phase 2 改为由 spec codegen 生成。

两侧口径一旦漂移，离线指纹（训练/采集）与在线识别（引擎）不齐 → 预过滤静默失效。
本 harness 把该红线**可执行化**：

    fixture.png（本脚本产出，确定性合成图）
        ├─→ Rust  `examples/dump_fingerprint.rs`      → fingerprint_golden.json（记录生产实现的输出）
        └─→ Python `verify_fingerprint_golden.py`     → 读 spec 算一份，与 golden 逐 bin 比对

⚠️ golden 由 **Rust 生产实现**产出（它才是引擎真源），Python 是「被检对象」。
两侧不一致即说明有人改了其中一侧而没同步另一侧 → 退出码非 0。

## 复现 / 更新流程

```text
python tools/ml/avatar_trainer/generate_fingerprint_fixture.py        # 1. 产出 fixture.png
cargo run -p battle-ai --example dump_fingerprint -- \
    tools/ml/avatar_trainer/eval_set/fingerprint_fixture/fingerprint_fixture.png \
    tools/ml/avatar_trainer/eval_set/fingerprint_fixture/fingerprint_golden.json   # 2. 刷新 golden
python tools/ml/avatar_trainer/verify_fingerprint_golden.py           # 3. 校验（退出码 0 = 一致）
```

## fixture 设计（120×80，RGB）

- 左上：左青（命中 leftTeal 区间）
- 右上：右橙（命中 rightOrange）
- 左下：血条绿（命中 hpGreen）
- 右下：高亮黄（命中 highlightYellow）
- 中间：槽位黑（s≈0，被全局 S 下限先剔除；覆盖 slotDark 邻域）
- 其余（主体区）：**3 条竖向色带**，分别落在 bin 0 / 3 / 8

主体区之所以要「多色带」而非单一色：单色主体在中心裁剪窗口变化时直方图**不变**
（仍为单 bin = 1.0），无法检出 `center_ratio` / 裁剪口径漂移；多色带使各 bin 计数
随裁剪窗口移动而改变 → 裁剪、分箱、掩码三类口径漂移都能在 golden 上显形。

**为什么是 120×80**：中心裁剪（ratio=0.7）后为 84×56，`width*0.7` 与 `height*0.7`
在 Python（`int(w*ratio)`）与 Rust（`(w as f64 * ratio) as u32`）下取整结果一致
（84.0 / 56.0 恰为整数），使两侧裁剪窗口相同，比对只反映「分箱 / 掩码 / 计数」口径差异。

**颜色为什么避开掩码端点**：Python 的掩码区间取**两端闭**（`h_min <= h <= h_max`），
Rust 取**右开**（`h >= h_min && h < h_max`）。fixture 各色相刻意落在区间内部、
远离端点（如左青取 0.56，区间 [0.545, 0.570]；血条绿取 0.24，区间 [0.225, 0.255]），
使该口径差异在 fixture 上不被放大——端点差异属**已知近似债**，另见方案登记。
"""

import colorsys
import os

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
SPEC_PATH = os.path.join(HERE, 'fingerprint_spec.json')
# fixture 与 golden 同放评测资产目录（eval_set/ 之外只有脚本，评测输入统一收敛到此）。
FIXTURE_DIR = os.path.join(HERE, 'eval_set', 'fingerprint_fixture')
FIXTURE_PNG = os.path.join(FIXTURE_DIR, 'fingerprint_fixture.png')

W, H = 120, 80


def hsv_to_rgb(h, s, v):
    r, g, b = colorsys.hsv_to_rgb(h, s, v)
    return tuple(round(x * 255) for x in (r, g, b))


def build_fixture():
    im = Image.new('RGB', (W, H))
    px = im.load()
    # 左上：左青（spec leftTeal [0.545,0.570]，取 0.56 落区间内部）
    c1 = hsv_to_rgb(0.56, 0.6, 0.5)
    # 右上：右橙（spec rightOrange [0.060,0.085]，取 0.07）
    c2 = hsv_to_rgb(0.07, 0.7, 0.6)
    # 左下：血条绿（spec hpGreen [0.225,0.255]，取 0.24）
    c3 = hsv_to_rgb(0.24, 0.6, 0.6)
    # 右下：高亮黄（spec highlightYellow [0.115,0.155]，取 0.13）
    c4 = hsv_to_rgb(0.13, 0.5, 0.8)
    # 中间：槽位黑（s≈0，被全局 S 下限剔除）
    c5 = (40, 40, 40)
    # 主体区 3 条竖向色带（均远离框架色掩码区间；h*12 取整分别落 bin 0 / 3 / 8）
    body_a = hsv_to_rgb(0.02, 0.8, 0.8)   # 红 → bin 0
    body_b = hsv_to_rgb(0.30, 0.7, 0.7)   # 绿 → bin 3
    body_c = hsv_to_rgb(0.72, 0.6, 0.6)   # 紫 → bin 8
    for y in range(H):
        for x in range(W):
            if x < 30 and y < 20:
                px[x, y] = c1
            elif x >= 90 and y < 20:
                px[x, y] = c2
            elif x < 30 and y >= 60:
                px[x, y] = c3
            elif x >= 90 and y >= 60:
                px[x, y] = c4
            elif 45 <= x < 75 and 30 <= y < 50:
                px[x, y] = c5
            elif x < 50:
                px[x, y] = body_a
            elif x < 80:
                px[x, y] = body_b
            else:
                px[x, y] = body_c
    return im


def main():
    os.makedirs(FIXTURE_DIR, exist_ok=True)
    im = build_fixture()
    im.save(FIXTURE_PNG)
    print(f'fixture: {FIXTURE_PNG}')
    print(f'spec   : {SPEC_PATH}')
    print('下一步：用 Rust 生产实现刷新 golden ——')
    print('  cargo run -p battle-ai --example dump_fingerprint -- '
          f'"{FIXTURE_PNG}" "{os.path.join(FIXTURE_DIR, "fingerprint_golden.json")}"')


if __name__ == '__main__':
    main()
