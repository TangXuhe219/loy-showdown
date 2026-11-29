"""将旧目录的标准头像 PNG 转换为 WebP 并复制到新目录。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

精灵小头像资源分布在两个目录：
1. assets/icons/pets/head/        — 475 个 PNG（Bwiki 下载的旧资源）
2. assets/images/icons/pets/head/  — 1025 个 WebP（数据提取的新资源）

问题：206 个精灵仅有 PNG 标准头像，缺少 WebP 版本。
UI 加载逻辑（pet_avatar_row.dart _buildHeadStandard）：
  webp → 失败 → png 兜底
虽然能加载到 PNG，但每次都走 errorBuilder 回退路径，
且 generate_asset_map_dart.py 扫描的是 webp 目录，
导致这些精灵在 petHeadAssetMap 中缺少映射。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
处理策略
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

将 assets/icons/pets/head/*.png 中在 assets/images/icons/pets/head/
缺少对应 .webp 的文件，用 Pillow 转换为 WebP 格式（质量 85），
复制到 assets/images/icons/pets/head/ 目录。

同理处理高清头像目录（head_big），但 head_big 的 PNG 源文件
通常不存在（Bwiki 仅提供标准头像），故仅处理标准头像。

依赖：Pillow (PIL) — pip install Pillow
"""
import sys
from pathlib import Path

try:
    from PIL import Image
except ImportError:
    print('[ERROR] 需要 Pillow 库：pip install Pillow', file=sys.stderr)
    sys.exit(1)

PROJECT = Path(r"d:\VScodeWorkspace\loy_showdown")

# 旧目录（PNG 源）
PNG_DIR = PROJECT / "assets" / "icons" / "pets" / "head"
# 新目录（WebP 目标）
WEBP_DIR = PROJECT / "assets" / "images" / "icons" / "pets" / "head"
# 高清头像目录（仅检查是否有 PNG 源可转换）
HEAD_BIG_PNG_DIR = PROJECT / "assets" / "icons" / "pets" / "head_big"
HEAD_BIG_WEBP_DIR = PROJECT / "assets" / "images" / "icons" / "pets" / "head_big"


def convert_png_to_webp(png_path, webp_path, quality=85):
    """将 PNG 转换为 WebP 格式。"""
    img = Image.open(png_path)
    # 处理 RGBA 透明通道
    if img.mode in ('RGBA', 'LA') or (img.mode == 'P' and 'transparency' in img.info):
        img = img.convert('RGBA')
    else:
        img = img.convert('RGB')
    webp_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(webp_path, 'WEBP', quality=quality, method=6)


def main():
    print("=" * 60)
    print("PNG → WebP 头像转换")
    print("=" * 60)

    # ── 标准头像转换 ──
    print(f"\n[1] 标准头像目录")
    print(f"    PNG 源: {PNG_DIR}")
    print(f"    WebP 目标: {WEBP_DIR}")

    if not PNG_DIR.exists():
        print(f"    [SKIP] PNG 目录不存在")
    else:
        png_files = list(PNG_DIR.glob("*.png"))
        # 过滤掉 _bak.png 备份文件
        png_files = [f for f in png_files if not f.name.endswith("_bak.png")]
        print(f"    PNG 文件数: {len(png_files)}")

        converted = 0
        skipped = 0
        failed = 0
        for png in png_files:
            webp_name = png.stem + ".webp"
            webp_path = WEBP_DIR / webp_name
            if webp_path.exists():
                skipped += 1
                continue
            try:
                convert_png_to_webp(png, webp_path)
                converted += 1
            except Exception as e:
                print(f"    [FAIL] {png.name}: {e}")
                failed += 1

        print(f"    转换: {converted}, 跳过(已存在): {skipped}, 失败: {failed}")

    # ── 高清头像转换（如果有 PNG 源）──
    print(f"\n[2] 高清头像目录")
    print(f"    PNG 源: {HEAD_BIG_PNG_DIR}")
    print(f"    WebP 目标: {HEAD_BIG_WEBP_DIR}")

    if not HEAD_BIG_PNG_DIR.exists():
        print(f"    [SKIP] 高清头像 PNG 目录不存在（通常 Bwiki 仅提供标准头像）")
    else:
        png_files = list(HEAD_BIG_PNG_DIR.glob("*.png"))
        png_files = [f for f in png_files if not f.name.endswith("_bak.png")]
        print(f"    PNG 文件数: {len(png_files)}")

        converted = 0
        skipped = 0
        for png in png_files:
            webp_path = HEAD_BIG_WEBP_DIR / (png.stem + ".webp")
            if webp_path.exists():
                skipped += 1
                continue
            try:
                convert_png_to_webp(png, webp_path)
                converted += 1
            except Exception as e:
                print(f"    [FAIL] {png.name}: {e}")

        print(f"    转换: {converted}, 跳过(已存在): {skipped}")

    # ── 验证魔力猫 ──
    print(f"\n[3] 验证魔力猫资源")
    magicat_files = {
        "标准头像 webp": WEBP_DIR / "headicon_molimao.webp",
        "标准头像 png": PNG_DIR / "headicon_molimao.png",
        "首领 webp": WEBP_DIR / "headicon_yemianmolimao.webp",
        "首领 png": PNG_DIR / "headicon_yemianmolimao.png",
    }
    for desc, path in magicat_files.items():
        exists = path.exists()
        size = path.stat().st_size if exists else 0
        print(f"    {desc}: {'存在' if exists else '缺失'} ({size} bytes)")

    print("\n[完成] 转换结束。请运行 generate_asset_map_dart.py 重新生成映射。")


if __name__ == '__main__':
    main()
