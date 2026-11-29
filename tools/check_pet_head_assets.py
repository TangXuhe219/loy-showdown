"""精灵头像/立绘「映射表 ↔ 资产文件」一致性闸（Android + 资产盘）。

## 背景（2026-11-10 事故）

ADR-321 把头像映射表切到 **conf 真值图标**（`headicon_conf_<conf>.webp` /
`headicon_256_conf_<conf>.webp`），改动只把新图标补进了 **Web 端**
`desktop/web/packages/web-app/public/assets/images/icons/pets/`，
仓库根 `assets/images/icons/pets/`（Android APK 的打包源）一张都没补。

后果：`PetHeadImage` 的 `resolveHeadAssetPath` 只查映射表、**不查文件是否存在**，
映射命中就返回路径 → Coil 加载失败 → 透明 → 底层爪子透出。
实机 1.0.27+32（2026-11-10 04:24 构建）上 **589/712（82%）** 的形态全部变占位爪。

## 判据

三张映射表（`core/data/.../constants/`）里每个 value 都必须在对应资产目录存在
`<value>.webp`；缺失即 FAIL（退出码 1）。资产目录本身被 .gitignore（不入库），
所以「换机器 / 干净 worktree 构建」时缺失是常态 —— 本脚本就是那道闸。

## 用法

    python tools/check_pet_head_assets.py            # 只检查（CI / 出包前）
    python tools/check_pet_head_assets.py --fix      # 从 Web public 补拷缺失图标
    python tools/check_pet_head_assets.py --json     # 机器可读

`--fix` 只从 Web public 拷贝（同一份 pak 产出，避免二次裁剪）；Web 也没有的键
仍报 FAIL —— 说明映射表写了不存在的图标，需回到 pak 侧补建，不能靠猜。
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
from dataclasses import dataclass, field
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
CONST_DIR = REPO / "android/core/data/src/main/java/com/loyshowdown/core/data/constants"
WEB_PUBLIC = REPO / "desktop/web/packages/web-app/public/assets/images"


@dataclass
class MapSpec:
    """一张映射表 → 资产目录 + 文件名前缀。"""

    kotlin: str
    asset_dir: str  # 相对仓库根
    web_dir: str  # 相对 Web public
    prefix: str = ""
    entries: dict[str, str] = field(default_factory=dict)


SPECS = [
    MapSpec("PetHeadAssetMap.kt", "assets/images/icons/pets/head", "icons/pets/head"),
    MapSpec("PetHeadBigAssetMap.kt", "assets/images/icons/pets/head_big", "icons/pets/head_big"),
    # 立绘：映射表存 pinyin，组件拼 `JL_{pinyin}.webp`
    MapSpec("PetAssetMap.kt", "assets/images/sprites/pets", "sprites/pets", prefix="JL_"),
]

# Kotlin 源里的条目形态：`"名字|形态类型|形态名" to "文件名"`
ENTRY_RE = re.compile(r'"([^"]+)"\s+to\s+"([^"]+)"')


def load_entries(spec: MapSpec) -> dict[str, str]:
    src = CONST_DIR / spec.kotlin
    if not src.is_file():
        raise SystemExit(f"[gate] 映射表不存在: {src}")
    return dict(ENTRY_RE.findall(src.read_text(encoding="utf-8")))


def check(fix: bool) -> dict:
    report: dict = {"ok": True, "maps": [], "fixed": 0}
    for spec in SPECS:
        entries = load_entries(spec)
        asset_dir = REPO / spec.asset_dir
        asset_dir.mkdir(parents=True, exist_ok=True)
        present = set(asset_dir.iterdir())
        missing: list[str] = []
        unrecoverable: list[str] = []
        for value in sorted(set(entries.values())):
            name = f"{spec.prefix}{value}.webp"
            if (asset_dir / name).exists():
                continue
            missing.append(value)
            if not fix:
                unrecoverable.append(value)
                continue
            src = REPO / "desktop/web/packages/web-app/public/assets/images" / spec.web_dir / name
            if src.is_file():
                shutil.copy2(src, asset_dir / name)
                report["fixed"] += 1
            else:
                unrecoverable.append(value)
        if missing and not fix:
            report["ok"] = False
        if unrecoverable:
            report["ok"] = False
        report["maps"].append(
            {
                "map": spec.kotlin,
                "asset_dir": spec.asset_dir,
                "entries": len(entries),
                "missing": len(missing),
                "unrecoverable": unrecoverable[:20],
                "unrecoverable_total": len(unrecoverable),
            }
        )
    return report


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="精灵头像/立绘映射表 ↔ 资产一致性闸")
    ap.add_argument("--fix", action="store_true", help="从 Web public 补拷缺失图标")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    args = ap.parse_args(argv)

    report = check(fix=args.fix)
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        for m in report["maps"]:
            flag = "OK  " if m["missing"] == 0 and m["unrecoverable_total"] == 0 else "FAIL"
            print(
                f"[{flag}] {m['map']}: 条目={m['entries']} 缺失={m['missing']} "
                f"补不到={m['unrecoverable_total']} -> {m['asset_dir']}"
            )
            for v in m["unrecoverable"]:
                print(f"         补不到: {v}")
        if args.fix:
            print(f"[fix] 已从 Web public 补拷 {report['fixed']} 张")
        print("[gate]", "PASS" if report["ok"] else "FAIL（缺失图标会让精灵头像落占位爪）")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
