"""
精灵立绘 webp 覆盖率验证脚本

背景：
- assets/sprites/pets/ 的 754 个 PNG 已转为 webp 并合并到 assets/images/sprites/pets/
- 转换脚本报 58 个失败，但 [ERROR] 输出到 stderr 未被捕获
- 需要验证代码实际使用的所有 sprite assetName 是否都有对应 webp

实际实现效果：
- 解析 lib/data/pet_asset_map.dart 中的 petSpriteAssetMap
- 提取所有 value（sprite assetName，如 JL_miaomiao）
- 检查每个 assetName 对应的 webp 是否存在于 assets/images/sprites/pets/
- 同时检查异色版本（_yise 后缀）的覆盖率
- 报告缺失文件列表

使用方式：
    python tools/verify_sprite_webp_coverage.py
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ASSET_MAP_FILE = PROJECT_ROOT / "lib" / "data" / "pet_asset_map.dart"
WEBP_DIR = PROJECT_ROOT / "assets" / "images" / "sprites" / "pets"


def parse_sprite_asset_map(content: str) -> dict[str, str]:
    """解析 petSpriteAssetMap，返回 {key: assetName}。

    petSpriteAssetMap 结构：
        const Map<String, String> petSpriteAssetMap = {
          '一窝蜂|default|': 'JL_yiwofeng',
          ...
        };
    """
    # 匹配 petSpriteAssetMap = { ... };
    match = re.search(
        r"petSpriteAssetMap\s*=\s*\{(.*?)\};",
        content,
        re.DOTALL,
    )
    if not match:
        print("[ERROR] 未找到 petSpriteAssetMap 定义", file=sys.stderr)
        return {}

    body = match.group(1)
    # 匹配 'key': 'value',
    entries = re.findall(r"'([^']+)':\s*'([^']+)'", body)
    return dict(entries)


def main() -> int:
    print("=" * 60)
    print("[INFO] 精灵立绘 webp 覆盖率验证开始")
    print(f"[INFO] asset map: {ASSET_MAP_FILE}")
    print(f"[INFO] webp 目录: {WEBP_DIR}")
    print("=" * 60)

    if not ASSET_MAP_FILE.exists():
        print(f"[ERROR] 文件不存在: {ASSET_MAP_FILE}", file=sys.stderr)
        return 1
    if not WEBP_DIR.exists():
        print(f"[ERROR] 目录不存在: {WEBP_DIR}", file=sys.stderr)
        return 1

    content = ASSET_MAP_FILE.read_text(encoding="utf-8")
    sprite_map = parse_sprite_asset_map(content)
    print(f"[INFO] petSpriteAssetMap 条目数: {len(sprite_map)}")

    # 收集所有需要检查的 assetName（普通 + 异色）
    normal_names = set(sprite_map.values())
    shiny_names = {f"{name}_yise" for name in normal_names}

    # 检查普通版本
    missing_normal: list[str] = []
    present_normal = 0
    for name in sorted(normal_names):
        webp_path = WEBP_DIR / f"{name}.webp"
        if webp_path.exists():
            present_normal += 1
        else:
            missing_normal.append(name)

    # 检查异色版本（缺失是正常的，不是所有精灵都有异色）
    missing_shiny: list[str] = []
    present_shiny = 0
    for name in sorted(shiny_names):
        webp_path = WEBP_DIR / f"{name}.webp"
        if webp_path.exists():
            present_shiny += 1
        else:
            missing_shiny.append(name)

    print("")
    print("=" * 60)
    print("[INFO] 普通立绘覆盖率:")
    print(f"  总计: {len(normal_names)}")
    print(f"  存在: {present_normal}")
    print(f"  缺失: {len(missing_normal)}")
    if missing_normal:
        print("  缺失列表:")
        for name in missing_normal:
            print(f"    - {name}")

    print("")
    print("[INFO] 异色立绘覆盖率（缺失属正常，非所有精灵都有异色）:")
    print(f"  总计: {len(shiny_names)}")
    print(f"  存在: {present_shiny}")
    print(f"  缺失: {len(missing_shiny)}")
    if missing_shiny and len(missing_shiny) <= 20:
        print("  缺失列表（前 20 个）:")
        for name in missing_shiny[:20]:
            print(f"    - {name}")
    elif missing_shiny:
        print(f"  缺失列表（过多，仅显示前 20 个）:")
        for name in missing_shiny[:20]:
            print(f"    - {name}")

    print("")
    print("=" * 60)
    if missing_normal:
        print(f"[WARN] 有 {len(missing_normal)} 个普通立绘缺失 webp，需修复")
        return 2
    else:
        print("[OK] 所有普通立绘 webp 覆盖完整，无缺失")
        print(
            f"[INFO] 异色立绘缺失 {len(missing_shiny)} 个属正常"
            "（非所有精灵都有异色版本，运行时会回退到普通版本）"
        )
        return 0


if __name__ == "__main__":
    sys.exit(main())
