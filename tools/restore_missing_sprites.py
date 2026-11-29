"""
缺失精灵立绘恢复脚本

背景：
- PNG → WebP 转换过程中 58 个文件失败（[ERROR] 输出到 stderr 未捕获）
- 验证脚本确认 30 个普通立绘缺失 webp（在 petSpriteAssetMap 中但无 webp 文件）
- 其中 6 个能在 pak-public-kit 中找到 webp，24 个需从 Bwiki 重新下载

实际实现效果：
1. 从 pet_asset_map.dart 反查 30 个缺失 assetName 对应的精灵中文名（便于日志追溯）
2. 优先从 pak-public-kit 的 HBPhoto 目录复制 webp（图鉴立绘，与 UI 展示场景一致）
3. HBPhoto 无则用 Pet1024 目录（1024x1024 立绘）
4. 复制后验证文件可正常打开
5. 输出仍缺失的文件列表（需 Bwiki 下载）

使用方式：
    python tools/restore_missing_sprites.py
"""

from __future__ import annotations

import re
import shutil
import sys
from pathlib import Path

from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ASSET_MAP_FILE = PROJECT_ROOT / "lib" / "data" / "pet_asset_map.dart"
WEBP_DIR = PROJECT_ROOT / "assets" / "images" / "sprites" / "pets"
PAK_KIT = PROJECT_ROOT / "temp_references" / "github_references" / "pak-public-kit"

# pak-public-kit 中立绘 webp 的候选目录（按优先级排序）
# - HBPhoto：图鉴照片，完整立绘，与 UI 展示场景一致
# - Pet1024：1024x1024 立绘
# 注意：Pet256 是头像，PetOutline1024 是带轮廓立绘，不适合作为立绘源
PAK_CANDIDATE_DIRS = [
    "output/assets/webp/Game/NewRoco/Modules/System/Handbook/Raw/HBPhoto",
    "output/assets/webp/Game/NewRoco/Modules/System/Common/Icon/Pet1024",
    "temp/assets/webp/Game/NewRoco/Modules/System/Handbook/Raw/HBPhoto",
    "temp/assets/webp/Game/NewRoco/Modules/System/Common/Icon/Pet1024",
]

# 30 个缺失的 assetName（由 verify_sprite_webp_coverage.py 确认）
MISSING_ASSET_NAMES = [
    "JL_yadanzong", "JL_yajiji_jijijiya", "JL_yajiji_jinshideyangzi",
    "JL_yajiji_pengsongdeyangzi", "JL_yanweita", "JL_yaoyaoxiaozi",
    "JL_yayanmo", "JL_yemianmolimao", "JL_yesulu", "JL_yeyanmo",
    "JL_yeyoumo", "JL_yingli", "JL_yinxuekuangshou", "JL_yishijuxiang",
    "JL_yishizhe", "JL_yishizhixing", "JL_yiwofeng", "JL_youaitiantian",
    "JL_youaixingfei", "JL_youyingshu", "JL_yuanhaoyu",
    "JL_yueliangtuo_shangxiandeyangzi", "JL_yueliangtuo_xiaxiandeyangzi",
    "JL_yuniwuze", "JL_yuxiangjujiaozhu", "JL_zhangweihuoniao",
    "JL_zhangyanmo", "JL_zhuiweiyang", "JL_zuanshiwo", "JL_zujianyuanjian",
]


def parse_sprite_asset_map(content: str) -> dict[str, str]:
    """解析 petSpriteAssetMap，返回 {assetName: 中文key}（反向映射）。"""
    match = re.search(r"petSpriteAssetMap\s*=\s*\{(.*?)\};", content, re.DOTALL)
    if not match:
        return {}
    body = match.group(1)
    entries = re.findall(r"'([^']+)':\s*'([^']+)'", body)
    # 反向映射：assetName -> 中文key（一个 assetName 可能对应多个 key，取第一个）
    reverse: dict[str, str] = {}
    for key, value in entries:
        if value not in reverse:
            reverse[value] = key
    return reverse


def find_in_pak(asset_name: str) -> Path | None:
    """在 pak-public-kit 候选目录中查找 asset_name 的 webp 文件。"""
    filename = f"{asset_name}.webp"
    for sub_dir in PAK_CANDIDATE_DIRS:
        candidate = PAK_KIT / sub_dir / filename
        if candidate.exists() and candidate.stat().st_size > 0:
            return candidate
    return None


def main() -> int:
    print("=" * 60)
    print("[INFO] 缺失精灵立绘恢复开始")
    print(f"[INFO] 缺失总数: {len(MISSING_ASSET_NAMES)}")
    print("=" * 60)

    # 反查中文名
    content = ASSET_MAP_FILE.read_text(encoding="utf-8")
    reverse_map = parse_sprite_asset_map(content)

    restored = 0
    still_missing: list[str] = []

    for asset_name in MISSING_ASSET_NAMES:
        target = WEBP_DIR / f"{asset_name}.webp"
        if target.exists():
            print(f"  [SKIP] {asset_name} 已存在（二次确认）")
            continue

        chinese_key = reverse_map.get(asset_name, "?")
        pak_path = find_in_pak(asset_name)

        if pak_path:
            try:
                shutil.copy2(pak_path, target)
                # 验证可打开
                with Image.open(target) as img:
                    img.verify()
                size_kb = target.stat().st_size / 1024
                print(
                    f"  [OK] {asset_name} ({chinese_key}) <- {pak_path.parent.name} "
                    f"({size_kb:.0f} KB)"
                )
                restored += 1
            except Exception as e:
                print(f"  [ERROR] {asset_name} 复制失败: {e}", file=sys.stderr)
                still_missing.append(asset_name)
        else:
            still_missing.append(asset_name)
            print(f"  [MISS] {asset_name} ({chinese_key}) pak-public-kit 中未找到")

    print("")
    print("=" * 60)
    print(f"[INFO] 恢复完成: {restored} 个")
    print(f"[INFO] 仍缺失: {len(still_missing)} 个")
    if still_missing:
        print("[INFO] 仍缺失列表（需 Bwiki 下载）:")
        for name in still_missing:
            chinese = reverse_map.get(name, "?")
            print(f"  - {name} ({chinese})")
    print("=" * 60)

    return 0 if not still_missing else 2


if __name__ == "__main__":
    sys.exit(main())
