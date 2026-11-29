#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
normalize_radius.py — 把数字直写的 borderRadius 换成令牌（ADR-274 §9.34）

为什么做：`borderRadius: 8` 这类写法既绕过 tokens（L1-007），又拿不到主题的圆角倍率。
替换后统一走 `borderRadius.md`（其值已是 `var(--loy-radius-md, 8px)`），
于是圆角随主题切换、且只有一处真相源。

映射：按「值 → 令牌键」精确匹配；无对应令牌的值用最近令牌并记入日志（附原值）。
跳过：`'50%'` / `var(...)` / 模板串 / 注释行 / `borderRadius` 变量声明本身。

用法：
  python tools/normalize_radius.py            # dry-run
  python tools/normalize_radius.py --apply --log docs/radius-normalize-log.md
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
ROOTS = [
    REPO / "desktop/web/packages/shared-ui/src",
    REPO / "desktop/web/packages/web-app/src",
    REPO / "desktop/web/packages/desktop-app/src",
]
TOKENS = json.loads((REPO / "packages/design-tokens/tokens.json").read_text(encoding="utf-8"))
RADIUS = {k: float(v["value"]) for k, v in TOKENS["borderRadius"].items() if isinstance(v, dict)}

# 精确值 → 令牌键（同值多键时优先语义键）
PREFERRED = {
    4: "sm", 6: "r6", 8: "md", 10: "r10", 12: "lg", 14: "r14", 16: "xl",
    18: "r18", 20: "xxl", 24: "xxxl", 28: "card", 999: "round", 9999: "full",
}
BY_VALUE = {}
for key, val in RADIUS.items():
    BY_VALUE.setdefault(val, PREFERRED.get(val, key))
for val, key in PREFERRED.items():
    BY_VALUE[val] = key

RADIUS_RE = re.compile(r"(borderRadius\s*:\s*)(\d+(?:\.\d+)?)(\s*[,}\n])")
SHARED_IMPORT_RE = re.compile(r"import \{([^}]*)\} from '@loyshowdown/shared-ui';")


def nearest_key(value: float) -> tuple[str, float]:
    if value in BY_VALUE:
        return BY_VALUE[value], value
    key = min(BY_VALUE, key=lambda v: (abs(v - value), v))
    return BY_VALUE[key], key


def ensure_import(text: str) -> tuple[str, bool]:
    """确保文件里能从 shared-ui 取到 borderRadius；无该 import 语句则不动（交由 tsc 暴露）。"""
    if re.search(r"\bborderRadius\b(?!\s*:)", text.split("from '@loyshowdown/shared-ui'")[0][-400:] or ""):
        pass
    m = SHARED_IMPORT_RE.search(text)
    if not m:
        return text, False
    names = [n.strip() for n in m.group(1).replace("\n", " ").split(",") if n.strip()]
    if any(n == "borderRadius" or n.startswith("borderRadius as") for n in names):
        return text, True
    names.append("borderRadius")
    new_import = "import { " + ", ".join(names) + " } from '@loyshowdown/shared-ui';"
    return text[: m.start()] + new_import + text[m.end():], True


def main() -> int:
    apply = "--apply" in sys.argv
    log_path = Path(sys.argv[sys.argv.index("--log") + 1]) if "--log" in sys.argv else None
    changes: list[tuple[str, int, float, str]] = []
    skipped: list[tuple[str, int, str]] = []
    files_touched = 0

    for root in ROOTS:
        for p in sorted(root.rglob("*")):
            if p.suffix not in (".ts", ".tsx") or "generated" in p.name:
                continue
            text = p.read_text(encoding="utf-8")
            rel = p.relative_to(REPO).as_posix()
            out = []
            local = 0
            for idx, line in enumerate(text.split("\n"), 1):
                if line.lstrip().startswith(("//", "*", "/*")) or "@theme-fixed" in line:
                    out.append(line)
                    continue

                def sub(m: re.Match) -> str:
                    nonlocal local
                    raw = m.group(2)
                    value = float(raw)
                    if value == 0:
                        return m.group(0)
                    key, mapped = nearest_key(value)
                    local += 1
                    changes.append((rel, idx, value, key))
                    return f"{m.group(1)}borderRadius.{key}{m.group(3)}"

                new = RADIUS_RE.sub(sub, line)
                if "borderRadius:" in line and local and new == line:
                    skipped.append((rel, idx, line.strip()[:80]))
                out.append(new)

            if local:
                new_text = "\n".join(out)
                injected, ok = ensure_import(new_text)
                if not ok:
                    skipped.append((rel, 0, "未找到 shared-ui import，跳过整文件"))
                    changes = [c for c in changes if c[0] != rel]
                    continue
                files_touched += 1
                if apply:
                    p.write_text(injected, encoding="utf-8", newline="\n")

    print(f"{'已写入' if apply else 'dry-run'}：{len(changes)} 处 / {files_touched} 文件")
    if skipped:
        print(f"跳过 {len(skipped)} 处（无匹配/无 import）")
    if log_path:
        lines = ["# 圆角令牌化变更日志\n",
                 "| 文件 | 行 | 原值 | 令牌 |", "|---|---:|---:|---|"]
        for rel, ln, old, key in changes:
            lines.append(f"| `{rel}` | {ln} | {old:g} | `{key}` |")
        log_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        print("日志：", log_path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
