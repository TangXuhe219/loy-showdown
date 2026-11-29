#!/usr/bin/env python3
"""面板字段消费审计（P2.4，2026-11-03）。

## 为什么需要

面板反复出错的头号结构性原因是「**产出但未消费**」与「**消费但无来源**」：
Windows 的 `hpConfidence` 在 DTO 里有定义、`sideFromJson` 从不解析；Android 的
`SkillCell.power` 连契约都没进却被 `skillCellOf` 收下丢弃；`iconKey`/`sourceText`
字段存在、组件从不读。这类缺陷不会报错，只会在实机上表现为「面板看着不对」。

本脚本把契约字段与两端实际消费点做机械对拍，输出两列：
- **产出未消费**：契约里有、两端都没引用（几乎总是漏渲染）；
- **消费无来源**：消费端引用了、契约里没有（几乎总是本地造字段）。

## 用法

```
python tools/panel_field_audit.py               # 报告（退出码恒 0）
python tools/panel_field_audit.py --strict      # 有「产出未消费」即退出 1（可接闸）
python tools/panel_field_audit.py --json        # 机读输出
```

契约来源 = `core/protocol-wire/src/panel_truth.rs` 的结构体字段（单一真相源）。
消费端 = Android `overlay/**/*.kt` + 桌面 `overlay|lib/**/*.ts(x)`。

只做「字段名出现过没有」级别的事实对拍，不做类型检查——目的是把「漏渲染/造字段」
从「实机发现」提前到「提交前可见」。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONTRACT = ROOT / "core/protocol-wire/src/panel_truth.rs"
CONSUMERS = [
    ROOT / "android/app/src/main/kotlin/com/loyshowdown/app/overlay",
    ROOT / "desktop/web/packages/desktop-app/src/overlay",
    ROOT / "desktop/web/packages/desktop-app/src/lib",
]

# 契约里不是「呈现字段」的名字（序列化元数据/内部量），不参与审计。
IGNORED = {"schema", "gaps", "epoch", "slot", "slots"}


def contract_fields() -> list[str]:
    """从 Rust 结构体里取 camelCase 字段名（只取 PanelSnapshot/PanelSide/PanelSlot/Sourced）。"""
    src = CONTRACT.read_text(encoding="utf-8")
    fields: set[str] = set()
    for struct_name in ("PanelSnapshot", "PanelSide", "PanelSlot", "Sourced"):
        m = re.search(rf"pub struct {struct_name}\b[^{{]*{{(.*?)\n}}", src, re.S)
        if not m:
            continue
        body = m.group(1)
        for line in body.splitlines():
            line = line.strip()
            if not line.startswith("pub "):
                continue
            name = line[len("pub "):].split(":", 1)[0].strip()
            if name:
                fields.add(to_camel(name))
    return sorted(fields)


def to_camel(snake: str) -> str:
    parts = snake.split("_")
    return parts[0] + "".join(p.capitalize() for p in parts[1:])


def consumer_corpus() -> dict[str, list[str]]:
    """返回 {文件相对路径: 文本}——只读，不执行。"""
    out: dict[str, list[str]] = {}
    for base in CONSUMERS:
        if not base.exists():
            continue
        for pattern in ("**/*.kt", "**/*.ts", "**/*.tsx"):
            for path in base.glob(pattern):
                if any(seg in path.parts for seg in ("node_modules", "build", "dist")):
                    continue
                try:
                    out[str(path.relative_to(ROOT))] = [path.read_text(encoding="utf-8", errors="replace")]
                except OSError:
                    continue
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="PanelSnapshot 字段消费审计")
    ap.add_argument("--strict", action="store_true", help="有产出未消费即退出 1")
    ap.add_argument("--json", action="store_true", help="机读输出")
    args = ap.parse_args()

    fields = [f for f in contract_fields() if f not in IGNORED]
    corpus = consumer_corpus()
    joined = "\n".join("\n".join(v) for v in corpus.values())

    produced_unconsumed = [
        f for f in fields
        # 字段名作为标识符出现即可（含 JSON key 字符串）
        if not re.search(rf"\b{re.escape(f)}\b", joined)
    ]

    # 「消费无来源」只能做启发式：找 panelSnapshot 消费点里出现的疑似字段集合。
    # 这里保守地只对 PanelSnapshot 明确消费文件做检查，避免误报。
    suspicious: list[dict[str, str]] = []
    for rel, chunks in corpus.items():
        text = "\n".join(chunks)
        if "panelSnapshot" not in text and "PanelSnapshot" not in text:
            continue
        for m in re.finditer(r"panelSnapshot\.([A-Za-z_][A-Za-z0-9_]*)", text):
            name = m.group(1)
            if name in fields or name in IGNORED:
                continue
            suspicious.append({"file": rel, "field": name})

    result = {
        "contract": str(CONTRACT.relative_to(ROOT)),
        "fieldCount": len(fields),
        "producedUnconsumed": produced_unconsumed,
        "consumedWithoutContract": suspicious,
        "consumerFiles": len(corpus),
    }

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(f"契约字段 {len(fields)} 个（{result['contract']}），扫描消费文件 {len(corpus)} 个")
        print()
        print("【产出未消费】契约有、两端都没引用：")
        for f in produced_unconsumed or ["（无）"]:
            print(f"  - {f}")
        print()
        print("【消费无来源】消费点引用、契约没有：")
        if suspicious:
            for s in suspicious:
                print(f"  - {s['field']}  ← {s['file']}")
        else:
            print("  （无）")
        print()
        print("提示：P2.3 未完成前，「产出未消费」为预期非零——本脚本是进度尺，不是红灯。")

    if args.strict and produced_unconsumed:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
