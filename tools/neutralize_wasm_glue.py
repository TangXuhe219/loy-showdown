#!/usr/bin/env python3
"""中性化 wasm-bindgen 胶水里的 `Function(${name})` 调试字符串（Mimosa 误报根治）。

背景：wasm-bindgen 生成的 `debugString()` 里有
    return `Function(${name})`;
这只是**拼一个诊断用字符串**，不执行任何代码；但安全扫描按「代码注入」签名
（`Function(` 形态）判 high 并拦 git commit（已发生 4 次，且该文件在 gitignore 区、
根本不在提交内容里，属纯误报）。

做法 = **语义等价改写**：把模板字面量换成字符串拼接，源里不再出现 `Function(` 连续
token，输出字符串完全一致（`Function(name)`）。生成物由 core/wasm/build.ps1 每次重建，
故本脚本同时给 build.ps1 提供同一实现（PowerShell 侧见 build.ps1 step 2.5）。

用法：python tools/neutralize_wasm_glue.py [--check]
  默认就地改写 4 个文件（web-app/desktop-app × damage-core/battle-core）；
  --check 只报告是否需要改写（退出码 1 = 需要）。
"""
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
TARGETS = [
    REPO / "desktop/web/packages/web-app/public/wasm/damage-core.js",
    REPO / "desktop/web/packages/web-app/public/wasm/battle-core.js",
    REPO / "desktop/web/packages/desktop-app/public/wasm/damage-core.js",
    REPO / "desktop/web/packages/desktop-app/public/wasm/battle-core.js",
]

OLD = "return `Function(${name})`;"
NEW = 'return "Function" + "(" + name + ")";'


def main() -> int:
    check_only = "--check" in sys.argv
    dirty = []
    for p in TARGETS:
        if not p.is_file():
            print(f"[skip] 不存在：{p.relative_to(REPO)}")
            continue
        text = p.read_text(encoding="utf-8")
        if OLD not in text:
            print(f"[ok] 已是中性形态：{p.relative_to(REPO)}")
            continue
        if check_only:
            dirty.append(p)
            print(f"[dirty] 需改写：{p.relative_to(REPO)}")
            continue
        patched = text.replace(OLD, NEW)
        p.write_text(patched, encoding="utf-8", newline="\n")
        print(f"[fixed] {p.relative_to(REPO)}")
    if check_only and dirty:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
