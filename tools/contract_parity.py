#!/usr/bin/env python3
"""页模型契约对拍（P3.2，2026-11-04）。

## 为什么需要

ADR-206 §3 规定「Kotlin `PageModels.kt` 与 TS `pageModel.ts` 字段名逐字一致」，
但这条规定此前**没有任何机械校验**。实际已经漂移过一次：`SkillCell.power` 在 Kotlin
侧被 `skillCellOf` 收下、契约里却不存在（Android 技能格因此只能显示伤害数字）。

## 用法

```
python tools/contract_parity.py            # 报告（有漂移退出 1）
python tools/contract_parity.py --json
```

只做**字段名集合**对拍（类型不做强校验）——目的是让「加字段只改一端」在提交前失败。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
KT = ROOT / "android/app/src/main/kotlin/com/loyshowdown/app/overlay/PageModels.kt"
TS = ROOT / "desktop/web/packages/desktop-app/src/overlay/pageModel.ts"

# 只对拍两端都有的「页模型」类型（其余类型单端独有，不比较）。
PAIRS = ["SkillCell", "SkillCellDamage", "SkillCellDefense", "InferencePet"]


def kotlin_fields(src: str, name: str) -> set[str]:
    m = re.search(rf"data class {name}\s*\((.*?)\n\)", src, re.S)
    if not m:
        return set()
    out: set[str] = set()
    for line in m.group(1).splitlines():
        line = line.strip()
        if not line.startswith("val "):
            continue
        out.add(line[len("val "):].split(":", 1)[0].strip())
    return out


def ts_fields(src: str, name: str) -> set[str]:
    m = re.search(rf"export interface {name}\s*\{{(.*?)\n\}}", src, re.S)
    if not m:
        return set()
    out: set[str] = set()
    for line in m.group(1).splitlines():
        line = line.strip()
        # 跳过注释与空行；取 `field?:` / `field:`
        if not line or line.startswith(("/", "*")):
            continue
        mm = re.match(r"([A-Za-z_][A-Za-z0-9_]*)\??\s*:", line)
        if mm:
            out.add(mm.group(1))
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="PageModels Kotlin ↔ TS 字段对拍")
    ap.add_argument("--json", action="store_true")
    ap.add_argument(
        "--contract",
        action="store_true",
        help="附带执行 ADR-264 D3 契约指纹校验（生成物是否最新 + 本地 wasm 产物是否陈旧）",
    )
    args = ap.parse_args()

    kt_src = KT.read_text(encoding="utf-8")
    ts_src = TS.read_text(encoding="utf-8")
    report: dict[str, dict[str, list[str]]] = {}
    drift = False
    for name in PAIRS:
        kt = kotlin_fields(kt_src, name)
        ts = ts_fields(ts_src, name)
        only_kt = sorted(kt - ts)
        only_ts = sorted(ts - kt)
        report[name] = {"kotlinOnly": only_kt, "tsOnly": only_ts, "fields": len(kt)}
        if only_kt or only_ts:
            drift = True

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(f"对拍 {len(PAIRS)} 个页模型类型（Kotlin ↔ TS）")
        for name, info in report.items():
            status = "OK" if not info["kotlinOnly"] and not info["tsOnly"] else "DRIFT"
            print(f"  [{status}] {name}（{info['fields']} 字段）")
            if info["kotlinOnly"]:
                print(f"      仅 Kotlin 有：{', '.join(info['kotlinOnly'])}")
            if info["tsOnly"]:
                print(f"      仅 TS 有：{', '.join(info['tsOnly'])}")
        print()
        print("约定：字段名两端逐字一致（ADR-206 §3）；新增字段必须同批改两端。")

    # ADR-264 D3：契约指纹校验（不改变字段对拍语义，只追加两道闸）。
    # 直接导入生成器函数而非起子进程（无 shell 拼参，也避免工具链差异）。
    if args.contract:
        import importlib.util

        gen_path = ROOT / "tools/gen_contract_hash.py"
        spec = importlib.util.spec_from_file_location("gen_contract_hash", gen_path)
        if spec and spec.loader:
            gen = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(gen)
            ffi_h, wasm_h, combined, ffi_n, wasm_n, ffi_sk, wasm_sk, ffi_m, wasm_m = gen.compute()
            fresh = gen.OUT.exists() and gen.OUT.read_text(
                encoding="utf-8", errors="replace"
            ).strip() == gen.render(ffi_h, wasm_h, combined, ffi_n, wasm_n).strip()
            print()
            print(f"  [{'OK' if fresh else 'FAIL'}] 契约指纹生成物最新性（{combined}）")
            if not fresh:
                print("      fix: python tools/gen_contract_hash.py --write")
                drift = True
            artifact_rc = gen.check_artifact(combined)
            if artifact_rc != 0:
                print("  [FAIL] wasm 产物陈旧（重建后再发版）")
                drift = True

    return 1 if drift else 0


if __name__ == "__main__":
    sys.exit(main())
