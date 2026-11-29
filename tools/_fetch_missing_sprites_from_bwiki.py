"""一次性脚本：从 Bwiki 下载 24 个缺失的精灵立绘并转换为 WebP。

背景：
- verify_sprite_webp_coverage.py 确认 24 个普通立绘缺失 webp（J-L 段，转换脚本失败遗留）
- restore_missing_sprites.py 确认 pak-public-kit 中也找不到这 24 个
- DB 的 pet_forms.sprite_url 字段存的是本地路径（如 assets/sprites/pets/JL_xxx.png），
  不是 Bwiki URL，无法直接下载
- 5 个 variant 形态（鸭吉吉×3 + 月亮砣×2）的 bwiki_link 存在 pet_form_manual_overrides 表
- 19 个 default/leader 形态需用精灵名构造 Bwiki 主页 URL

实际实现效果：
1. 从 pet_asset_map.dart 反向映射获取每个 assetName 对应的 (pet_name, form_name)
2. 获取 Bwiki 页面 URL：
   - variant 形态：从 pet_form_manual_overrides 表查 bwiki_link
   - default/leader 形态：构造 https://wiki.biligame.com/rocom/{pet_name}
3. fetch_page 抓取页面 HTML（带重试 + 反爬退避）
4. find_pet_sprites 提取立绘 URL（缩略图 → 全尺寸）
5. download_file 下载 PNG 到 assets/sprites/pets/JL_xxx.png
6. PIL 转 WebP（quality=85 method=6，视觉无损）到 assets/images/sprites/pets/JL_xxx.webp
7. 验证 webp 文件可正常打开
8. 反爬延迟：每个精灵处理后等待 REQUEST_DELAY_MIN~MAX 秒随机抖动

事务保护：单条记录失败不中断整体流程，最终汇总报告。
日志埋点（规则 19/20）：
- #MAIN_SUCCESS：每个精灵下载+转换成功 / 整体流程完成
- #BIZ_EXCEPTION：页面无立绘 URL / 文件下载失败（业务异常，跳过）
- #SYS_ERROR：网络异常 / PIL 转换异常（系统异常，记录但继续）

使用方式：
    python tools/_fetch_missing_sprites_from_bwiki.py
    python tools/_fetch_missing_sprites_from_bwiki.py --force  # 强制重新下载
"""

from __future__ import annotations

import argparse
import logging
import os
import random
import re
import sqlite3
import sys
import time
from pathlib import Path
from urllib.parse import quote

from PIL import Image

# 添加 tools 目录到 path，确保 import bwiki_common 成功
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from bwiki_common import (
    setup_logging, create_session, fetch_page,
    download_file, find_pet_sprites, normalize_pinyin,
    DEFAULT_DB, PROJECT_ROOT, ASSETS_DIR,
    REQUEST_DELAY_MIN, REQUEST_DELAY_MAX,
)

# ══════════════════════════════════════════════════════════════
# 配置
# ══════════════════════════════════════════════════════════════

ASSET_MAP_FILE = os.path.join(PROJECT_ROOT, "lib", "data", "pet_asset_map.dart")
PNG_DIR = os.path.join(ASSETS_DIR, "sprites", "pets")          # 临时 PNG 目录
WEBP_DIR = os.path.join(ASSETS_DIR, "images", "sprites", "pets")  # 最终 WebP 目录

# WebP 编码参数（与 convert_sprites_png_to_webp.py 一致，保证视觉无损）
WEBP_QUALITY = 85
WEBP_METHOD = 6

# 24 个缺失的 assetName（由 verify_sprite_webp_coverage.py 确认）
MISSING_ASSET_NAMES = [
    "JL_yadanzong", "JL_yajiji_jijijiya", "JL_yajiji_jinshideyangzi",
    "JL_yajiji_pengsongdeyangzi", "JL_yanweita", "JL_yemianmolimao",
    "JL_yesulu", "JL_yingli", "JL_yishijuxiang", "JL_yishizhe",
    "JL_yishizhixing", "JL_yiwofeng", "JL_youaitiantian",
    "JL_youaixingfei", "JL_youyingshu", "JL_yuanhaoyu",
    "JL_yueliangtuo_shangxiandeyangzi", "JL_yueliangtuo_xiaxiandeyangzi",
    "JL_yuniwuze", "JL_yuxiangjujiaozhu", "JL_zhangweihuoniao",
    "JL_zhangyanmo", "JL_zhuiweiyang", "JL_zuanshiwo",
]


# ══════════════════════════════════════════════════════════════
# 辅助函数
# ══════════════════════════════════════════════════════════════

def parse_sprite_asset_map_reverse(content: str) -> dict[str, str]:
    """解析 petSpriteAssetMap，返回 {assetName: 中文key}（反向映射）。

    key 格式: 'pet_name|form_type|form_name'
    """
    match = re.search(r"petSpriteAssetMap\s*=\s*\{(.*?)\};", content, re.DOTALL)
    if not match:
        return {}
    body = match.group(1)
    entries = re.findall(r"'([^']+)':\s*'([^']+)'", body)
    reverse: dict[str, str] = {}
    for key, value in entries:
        if value not in reverse:
            reverse[value] = key
    return reverse


def get_bwiki_link(cur: sqlite3.Cursor, pet_name: str, form_name: str) -> str | None:
    """获取精灵形态的 Bwiki 页面 URL。

    策略：
    1. variant 形态（form_name 非空）：从 pet_form_manual_overrides 表查 bwiki_link
    2. default/leader 形态（form_name 为空）：构造 https://wiki.biligame.com/rocom/{pet_name}
    """
    if form_name:
        # variant 形态：查 overrides 表
        cur.execute(
            "SELECT bwiki_link FROM pet_form_manual_overrides "
            "WHERE pet_name=? AND form_name=? AND bwiki_link IS NOT NULL "
            "AND bwiki_link != '' LIMIT 1",
            (pet_name, form_name),
        )
        row = cur.fetchone()
        if row and row[0]:
            return row[0]
        # overrides 表没有，回退到构造 URL（带形态名后缀）
        # Bwiki 形态页 URL 格式: https://wiki.biligame.com/rocom/{pet_name}（{form_name}）
        return f"https://wiki.biligame.com/rocom/{quote(pet_name)}（{quote(form_name)}）"

    # default 形态：构造主页 URL
    return f"https://wiki.biligame.com/rocom/{quote(pet_name)}"


def convert_png_to_webp(png_path: str, webp_path: str, logger: logging.Logger) -> bool:
    """将 PNG 转换为 WebP（quality=85 method=6，视觉无损，保留 alpha 通道）。

    Returns:
        True=转换成功；False=转换失败。
    """
    try:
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
        # 验证 webp 可打开
        with Image.open(webp_path) as verify_img:
            verify_img.verify()
        return True
    except Exception as e:
        logger.error(f"  #SYS_ERROR WebP 转换失败 {png_path}: {e}")
        return False


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def main() -> int:
    parser = argparse.ArgumentParser(
        description="从 Bwiki 下载 24 个缺失精灵立绘并转换为 WebP"
    )
    parser.add_argument("--force", action="store_true",
                        help="强制重新下载（即使 PNG/WebP 已存在）")
    parser.add_argument("-v", "--verbose", action="store_true",
                        help="DEBUG 级别日志")
    args = parser.parse_args()

    logger = setup_logging(verbose=args.verbose,
                           logger_name="_fetch_missing_sprites")
    start_time = time.time()

    logger.info("=" * 60)
    logger.info(f"#MAIN_SUCCESS 缺失立绘下载流程启动 "
                f"{time.strftime('%Y-%m-%d %H:%M:%S')}")
    logger.info(f"缺失总数: {len(MISSING_ASSET_NAMES)}")
    logger.info(f"PNG 临时目录: {PNG_DIR}")
    logger.info(f"WebP 输出目录: {WEBP_DIR}")
    logger.info(f"force={args.force}")
    logger.info("=" * 60)

    # 前置检查
    if not os.path.exists(ASSET_MAP_FILE):
        logger.error(f"#SYS_ERROR asset map 文件不存在: {ASSET_MAP_FILE}")
        return 1
    if not os.path.exists(DEFAULT_DB):
        logger.error(f"#SYS_ERROR 数据库不存在: {DEFAULT_DB}")
        return 1

    # 确保目录存在
    os.makedirs(PNG_DIR, exist_ok=True)
    os.makedirs(WEBP_DIR, exist_ok=True)

    # 解析 asset_map 反向映射
    content = Path(ASSET_MAP_FILE).read_text(encoding="utf-8")
    reverse_map = parse_sprite_asset_map_reverse(content)
    logger.info(f"petSpriteAssetMap 反向映射条目数: {len(reverse_map)}")

    # 连接 DB（只读模式，避免锁冲突）
    conn = sqlite3.connect(DEFAULT_DB, timeout=30)
    cur = conn.cursor()

    # 创建 HTTP session
    session = create_session()
    logger.info("HTTP session 已创建（含完整 Headers + Referer）")

    # 统计
    total = len(MISSING_ASSET_NAMES)
    succeeded = 0
    failed: list[str] = []
    skipped = 0

    for i, asset_name in enumerate(MISSING_ASSET_NAMES, 1):
        webp_target = os.path.join(WEBP_DIR, f"{asset_name}.webp")
        png_target = os.path.join(PNG_DIR, f"{asset_name}.png")

        # 已存在跳过（除非 --force）
        if not args.force and os.path.exists(webp_target) and os.path.getsize(webp_target) > 0:
            logger.info(f"[{i}/{total}] [SKIP] {asset_name}.webp 已存在")
            skipped += 1
            continue

        # 反查中文名
        key = reverse_map.get(asset_name, "?")
        parts = key.split("|")
        pet_name = parts[0] if parts else "?"
        form_name = parts[2] if len(parts) > 2 else ""
        logger.info(f"[{i}/{total}] {asset_name} "
                    f"(pet={pet_name}, form={form_name or 'default'})")

        # 获取 bwiki_link
        bwiki_link = get_bwiki_link(cur, pet_name, form_name)
        if not bwiki_link:
            logger.warning(f"  #BIZ_EXCEPTION 无法获取 bwiki_link，跳过")
            failed.append(asset_name)
            continue
        logger.debug(f"  bwiki_link: {bwiki_link}")

        try:
            # ── 抓取页面 HTML ──
            html = fetch_page(session, bwiki_link, logger)
            if not html:
                logger.warning(f"  #BIZ_EXCEPTION 页面抓取失败，跳过")
                failed.append(asset_name)
                continue

            # ── 提取立绘 URL ──
            sprites = find_pet_sprites(html)
            if not sprites["url"]:
                logger.warning(f"  #BIZ_EXCEPTION 页面未找到立绘 URL，跳过")
                failed.append(asset_name)
                continue
            logger.debug(f"  立绘 URL: {sprites['url'][:80]}...")

            # ── 下载 PNG ──
            if not download_file(sprites["url"], png_target, args.force, logger):
                logger.warning(f"  #BIZ_EXCEPTION PNG 下载失败，跳过")
                failed.append(asset_name)
                continue
            png_size_kb = os.path.getsize(png_target) / 1024
            logger.debug(f"  PNG 已下载: {png_size_kb:.0f} KB")

            # ── 转换 WebP ──
            if not convert_png_to_webp(png_target, webp_target, logger):
                failed.append(asset_name)
                continue
            webp_size_kb = os.path.getsize(webp_target) / 1024
            ratio = (1 - webp_size_kb / png_size_kb) * 100 if png_size_kb > 0 else 0
            logger.info(f"  #MAIN_SUCCESS {asset_name}.webp "
                        f"{png_size_kb:.0f}KB → {webp_size_kb:.0f}KB "
                        f"(节省 {ratio:.1f}%)")
            succeeded += 1

        except Exception as e:
            logger.error(f"  #SYS_ERROR 处理异常: {e}", exc_info=True)
            failed.append(asset_name)

        # ── 反爬延迟 ──
        if i < total:
            delay = random.uniform(REQUEST_DELAY_MIN, REQUEST_DELAY_MAX)
            logger.debug(f"  等待 {delay:.1f}s (反爬) ...")
            time.sleep(delay)

    conn.close()

    # ── 统计报告 ──
    elapsed = time.time() - start_time
    logger.info("=" * 60)
    logger.info(f"#MAIN_SUCCESS 缺失立绘下载流程完成")
    logger.info(f"总耗时: {elapsed:.1f}s")
    logger.info(f"成功: {succeeded} / 跳过: {skipped} / 失败: {len(failed)}")
    if failed:
        logger.warning(f"失败列表 ({len(failed)} 个):")
        for name in failed:
            logger.warning(f"  - {name}")
    logger.info("=" * 60)

    return 0 if not failed else 2


if __name__ == "__main__":
    sys.exit(main())
