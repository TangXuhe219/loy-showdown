"""
PNG 立绘 → WebP 转换脚本（一次性体积优化工具）

背景：
- assets/sprites/pets/ 下有 754 个 PNG 立绘（337 MB），与 assets/images/sprites/pets/
  的 614 个 webp 立绘存在 288 个重叠（同一精灵两套格式）。
- 代码加载顺序为 webp → png 回退，PNG 仅作为 webp 缺失时的兜底。
- 本脚本将 320 个"仅 PNG"的立绘转为 webp 输出到 assets/images/sprites/pets/，
  转换完成后整个 assets/sprites/pets/ 目录可删除，回退链简化为 webp → 数据包目录 → 占位图。

实际实现效果：
- 扫描 assets/sprites/pets/*.png
- 对每个 PNG，若同名 webp 已存在于 assets/images/sprites/pets/，跳过（288 个重叠）
- 否则用 Pillow 转 webp（quality=85 method=6，视觉无损，保留 alpha 通道）
- 输出文件名：JL_{拼音}[_yise].webp（与 PNG basename 一致）
- 详细日志：开始/结束/处理行数/成功失败计数/总耗时/体积对比

使用方式：
    python tools/convert_sprites_png_to_webp.py

注意：
- 此为一次性脚本，转换完成后可保留供回溯。
- 不会修改原 PNG 文件，原 PNG 由后续删除步骤处理。
- 异色文件（_yise 后缀）一并处理。
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

from PIL import Image

# ============================================================
# 配置
# ============================================================
PROJECT_ROOT = Path(__file__).resolve().parent.parent
PNG_DIR = PROJECT_ROOT / "assets" / "sprites" / "pets"
WEBP_DIR = PROJECT_ROOT / "assets" / "images" / "sprites" / "pets"

# WebP 编码参数：
# - quality=85：视觉无损（人眼几乎无法分辨），体积比 PNG 小 60-80%
# - method=6：最高质量压缩（最慢，但一次性脚本可接受）
# - lossless=False：有损压缩（体积更小，立绘视觉差异不可见）
WEBP_QUALITY = 85
WEBP_METHOD = 6


def convert_one(png_path: Path, webp_path: Path) -> tuple[bool, int, int]:
    """转换单个 PNG → WebP。

    Returns:
        (success, png_size, webp_size)
    """
    try:
        png_size = png_path.stat().st_size
        # PIL 自动处理 RGBA / 调色板 / 灰度等模式
        with Image.open(png_path) as img:
            # 显式转换 RGBA 以确保 alpha 通道保留（部分 PNG 是 P 模式）
            if img.mode not in ("RGBA", "RGB"):
                img = img.convert("RGBA")
            img.save(
                webp_path,
                format="WEBP",
                quality=WEBP_QUALITY,
                method=WEBP_METHOD,
                lossless=False,
            )
        webp_size = webp_path.stat().st_size
        return True, png_size, webp_size
    except Exception as e:
        print(f"  [ERROR] 转换失败 {png_path.name}: {e}", file=sys.stderr)
        return False, 0, 0


def main() -> int:
    start_time = time.time()
    print("=" * 60)
    print("[INFO] PNG → WebP 立绘转换开始")
    print(f"[INFO] PNG 源目录 : {PNG_DIR}")
    print(f"[INFO] WebP 输出目录: {WEBP_DIR}")
    print(f"[INFO] 编码参数 : quality={WEBP_QUALITY} method={WEBP_METHOD}")
    print("=" * 60)

    # 前置检查
    if not PNG_DIR.exists():
        print(f"[ERROR] PNG 目录不存在: {PNG_DIR}", file=sys.stderr)
        return 1
    WEBP_DIR.mkdir(parents=True, exist_ok=True)

    png_files = sorted(PNG_DIR.glob("*.png"))
    print(f"[INFO] 扫描到 PNG 文件: {len(png_files)} 个")

    # 已存在的 webp 集合（用于跳过重叠）
    existing_webp_basenames = {
        f.stem for f in WEBP_DIR.glob("*.webp")
    }
    print(f"[INFO] 已存在 WebP 文件: {len(existing_webp_basenames)} 个")

    total = len(png_files)
    converted = 0
    skipped_overlap = 0
    failed = 0
    total_png_size = 0
    total_webp_size = 0

    for i, png_path in enumerate(png_files, start=1):
        basename = png_path.stem  # e.g. "JL_aijiaopapa" 或 "JL_anyeluzhu_yise"
        webp_path = WEBP_DIR / f"{basename}.webp"

        # 跳过重叠（webp 已存在）
        if basename in existing_webp_basenames:
            skipped_overlap += 1
            if i % 50 == 0 or i == total:
                print(f"  [SKIP] ({i}/{total}) 重叠跳过: {basename}.webp 已存在")
            continue

        # 转换
        ok, png_size, webp_size = convert_one(png_path, webp_path)
        if ok:
            converted += 1
            total_png_size += png_size
            total_webp_size += webp_size
            if i % 20 == 0 or i == total:
                ratio = (1 - webp_size / png_size) * 100 if png_size > 0 else 0
                print(
                    f"  [OK] ({i}/{total}) {basename}.webp "
                    f"{png_size/1024:.0f}KB → {webp_size/1024:.0f}KB "
                    f"(节省 {ratio:.1f}%)"
                )
        else:
            failed += 1

    elapsed = time.time() - start_time

    print("=" * 60)
    print(f"[INFO] 转换完成，耗时 {elapsed:.1f}s")
    print(f"[INFO] 总计 PNG: {total}")
    print(f"[INFO] 成功转换: {converted}")
    print(f"[INFO] 重叠跳过: {skipped_overlap}")
    print(f"[INFO] 失败    : {failed}")
    if converted > 0:
        print(
            f"[INFO] 转换体积: "
            f"{total_png_size/1024/1024:.2f}MB → {total_webp_size/1024/1024:.2f}MB "
            f"(节省 {(total_png_size-total_webp_size)/1024/1024:.2f}MB, "
            f"压缩率 {(1-total_webp_size/total_png_size)*100:.1f}%)"
        )
    print("=" * 60)

    return 0 if failed == 0 else 2


if __name__ == "__main__":
    sys.exit(main())
