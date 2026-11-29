"""
update_bwiki_assets.py — 从 Bwiki 下载资源(精灵立绘/异色立绘/精灵头像/技能图标/属性图标)

与 update_bwiki_data.py(核心数据抓取)分工协作:
    - update_bwiki_data.py:   抓取精灵/技能/属性数据并写入 SQLite
    - update_bwiki_assets.py: 仅下载资源文件(图片),不抓取业务数据

资源目录布局(与 bwiki_common.py 常量一致):
    assets/sprites/pets/           精灵立绘 + 异色立绘
    assets/icons/pets/head/        精灵头像图标
    assets/icons/skills/           技能图标(按技能拼音命名)
    assets/icons/type/large/       属性图标(大图)
    assets/icons/type/small/       属性图标(小图)

文件命名(统一拼音命名,与 bwiki_common.normalize_pinyin() 保持一致):
    - 立绘:  JL_{精灵拼音}.png 或 JL_{精灵拼音}_{形态拼音}.png
    - 异色:  上述文件名加 _yise 后缀(如 JL_xueyingwawa_yise.png)
    - 头像:  headicon_{精灵拼音}.png(异色: headicon_{精灵拼音}_yise.png)
    - 技能:  JN_{技能拼音}.png(如「放电」→ JN_fangdian.png)
    - 属性:  {type_en}.png

    拼音命名避免了中文文件名在 Flutter 资源加载、跨平台路径处理中的适配问题,
    与 pak-public-kit 的命名风格(headicon_、_yise)保持一致。

事务保护:每个下载阶段(立绘/头像/技能图标/属性图标)使用独立事务,
        异常时回滚,单条记录失败不中断整体流程。

依赖:
    pip install requests beautifulsoup4 lxml pypinyin
"""
import argparse
import logging
import os
import random
import sqlite3
import sys
import time
from datetime import datetime

# 添加 tools 目录到 path,确保 import bwiki_common 成功
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from bwiki_common import (
    setup_logging, create_session, fetch_page,
    download_file, find_pet_sprites, find_skill_icons, find_type_icons,
    find_pet_head_icon, normalize_pinyin,
    migrate_schema, ErrorStats,
    DEFAULT_DB, PROJECT_ROOT, ASSETS_DIR, SPRITES_DIR,
    ICONS_SKILL_DIR, ICONS_TYPE_LARGE_DIR, ICONS_TYPE_SMALL_DIR,
    REQUEST_DELAY_MIN, REQUEST_DELAY_MAX,
)
from bwiki_cache import BwikiCache

# ── 精灵头像图标目录 ──
# 与 collect_all_assets.py / import_assets_from_pak.py 的输出目录一致,
# 但命名规则不同:本脚本按精灵拼音命名(headicon_{py}.png),
# 而 pak-public-kit 导入按图鉴编号命名。
ICONS_PET_HEAD_DIR = os.path.join(ASSETS_DIR, 'icons', 'pets', 'head')


# ══════════════════════════════════════════════════════════════
# 资源下载函数
# ══════════════════════════════════════════════════════════════

def download_pet_sprites(cur, session, logger, errors, force=False,
                         pokedex_filter=None,
                         delay_min=REQUEST_DELAY_MIN,
                         delay_max=REQUEST_DELAY_MAX,
                         cache=None):
    """下载精灵立绘 + 异色立绘。

    流程:
        1. 查询 pet_forms 表所有记录(或按 pokedex_filter 过滤)
        2. 对每条记录:
           a. 抓取 bwiki_link 页面 HTML（cache 命中时从缓存读取，避免重复抓取）
           b. 调用 find_pet_sprites(html) 提取立绘 URL
           c. 按命名规则构造文件名
           d. 调用 download_file(url, dest, force, logger, cache) 下载
              （cache 命中时从缓存复制，避免重复下载）
           e. 更新 pet_forms 表的 sprite_url/shiny_sprite_url/
              sprite_local_path/shiny_sprite_local_path 字段

    文件名规则(统一拼音命名,与 bwiki_common.normalize_pinyin() 一致):
        - 有形态: JL_{精灵拼音}_{形态拼音}.png
        - 无形态: JL_{精灵拼音}.png
        - 异色:   上述文件名加 _yise 后缀(与 pak-public-kit 命名一致)

    local_path 格式: assets/sprites/pets/{filename}

    事务保护:由调用方统一 commit/rollback,本函数内部不提交。
             单条记录处理失败仅记录错误并继续,不中断整体流程。
    反爬延迟:每条记录处理后等待 random.uniform(delay_min, delay_max) 秒。
             （cache 命中时跳过网络请求,不延迟）

    缓存支持（cache 非 None 时启用）:
    - 页面 HTML: 从 dry-run 缓存读取（fetch_page 自动命中）
    - 资源文件: 下载后写入缓存,后续运行从缓存复制（download_file 自动处理）
    """
    cur.execute(
        'SELECT id, pokedex_no, pet_name, form_name, bwiki_link, has_shiny '
        'FROM pet_forms ORDER BY pokedex_no, form_type, pet_name'
    )
    rows = cur.fetchall()

    # 应用 pokedex_no 过滤(--pokedex-no 参数)
    # 用于单独下载指定编号的精灵立绘,跳过其他全部
    if pokedex_filter:
        before = len(rows)
        rows = [r for r in rows if r[1] in pokedex_filter]
        logger.info(f'过滤后:{before} → {len(rows)} 行(仅处理指定 pokedex_no)')

    total = len(rows)
    logger.info(f'待处理记录:{total} 条')

    downloaded = 0      # 成功下载的文件数(立绘 + 异色)
    skipped = 0         # 跳过的记录数(无 bwiki_link 等)

    for i, (fid, pno, pname, fname, bwiki_link, has_shiny) in enumerate(rows, 1):
        logger.info(f'[{i}/{total}] {pname}({fname or "default"})...')

        if not bwiki_link:
            logger.warning(f'  无 bwiki_link,跳过')
            errors.skipped += 1
            skipped += 1
            continue

        # ── 重置网络使用跟踪（用于判断是否需要反爬延迟）──
        # cache 非 None 时，fetch_page/download_file 会在发起网络请求时置 True
        # cache 为 None 时，统一视为使用了网络（保守策略，保留延迟）
        if cache is not None:
            cache.reset_network_tracker()

        # ── 抓取页面 HTML（cache 命中时从缓存读取）──
        html = fetch_page(session, bwiki_link, logger, cache=cache)
        if not html:
            errors.fetch_failed += 1
            logger.warning(f'  抓取页面失败,跳过')
            continue

        # ── 提取立绘 URL ──
        sprites = find_pet_sprites(html)

        # ── 构造文件名(统一拼音命名)──
        # 命名规则: JL_{精灵拼音}[_{形态拼音}].png
        # 异色后缀: _yise(与 pak-public-kit 命名一致)
        # 拼音命名避免了中文文件名在 Flutter 资源加载、跨平台路径处理中的适配问题
        pet_py = normalize_pinyin(pname)
        if fname:
            form_py = normalize_pinyin(fname)
            sprite_filename = f'JL_{pet_py}_{form_py}.png'
            shiny_filename = f'JL_{pet_py}_{form_py}_yise.png'
        else:
            sprite_filename = f'JL_{pet_py}.png'
            shiny_filename = f'JL_{pet_py}_yise.png'

        sprite_local = None
        shiny_local = None
        sprite_url_original = None
        shiny_url_original = None

        # ── 下载立绘（cache 命中时从缓存复制）──
        if sprites['url']:
            sprite_url_original = sprites['url']
            dest = os.path.join(SPRITES_DIR, sprite_filename)
            if download_file(sprite_url_original, dest, force, logger, cache=cache):
                sprite_local = f'assets/sprites/pets/{sprite_filename}'
                downloaded += 1
        else:
            errors.sprite_not_found += 1
            logger.warning(f'  未找到精灵立绘')

        # ── 下载异色立绘（cache 命中时从缓存复制）──
        if sprites['shiny_url']:
            shiny_url_original = sprites['shiny_url']
            dest = os.path.join(SPRITES_DIR, shiny_filename)
            if download_file(shiny_url_original, dest, force, logger, cache=cache):
                shiny_local = f'assets/sprites/pets/{shiny_filename}'
                downloaded += 1
        elif has_shiny:
            errors.shiny_not_found += 1
            logger.warning(f'  has_shiny=1 但未找到异色立绘')

        # ── 更新 DB(空值不覆盖:保留已有 URL/路径)──
        # 仅当本次解析到非空值时才更新对应字段,
        # 避免因本次抓取失败而覆盖之前已下载的有效路径。
        updates = {}
        if sprite_url_original is not None:
            updates['sprite_url'] = sprite_url_original
        if shiny_url_original is not None:
            updates['shiny_sprite_url'] = shiny_url_original
        if sprite_local is not None:
            updates['sprite_local_path'] = sprite_local
        if shiny_local is not None:
            updates['shiny_sprite_local_path'] = shiny_local

        if updates:
            set_parts = [f'{col}=?' for col in updates.keys()]
            set_values = list(updates.values()) + [fid]
            sql = f'UPDATE pet_forms SET {", ".join(set_parts)} WHERE id=?'
            cur.execute(sql, set_values)
            logger.debug(f'  更新 pet_forms: {len(updates)} 个字段')

        # ── 请求间延迟(反爬)──
        # 仅在实际发起网络请求时延迟（cache 命中或文件已存在时跳过）
        # cache 为 None 时保守视为使用了网络（保留原有延迟行为）
        if cache is None or cache.was_network_used():
            delay = random.uniform(delay_min, delay_max)
            logger.debug(f'  等待 {delay:.1f}s (反爬) ...')
            time.sleep(delay)
        else:
            logger.debug(f'  缓存命中，跳过反爬延迟')

    logger.info(f'立绘下载完成:下载 {downloaded} 个文件,跳过 {skipped} 条记录')


def download_pet_head_icons(cur, session, logger, errors, force=False,
                            pokedex_filter=None,
                            delay_min=REQUEST_DELAY_MIN,
                            delay_max=REQUEST_DELAY_MAX,
                            cache=None):
    """下载精灵头像图标。

    流程:
        1. 查询 pet_forms 表所有记录(或按 pokedex_filter 过滤)
        2. 对每条记录:
           a. 抓取 bwiki_link 页面 HTML（cache 命中时从缓存读取,
              若 download_pet_sprites 已执行过则页面已在缓存中,不会重复抓取）
           b. 调用 find_pet_head_icon(html) 提取头像 URL
              （从 .sprite-another-img img[alt*="Head_"] 提取）
           c. 按命名规则构造文件名
           d. 调用 download_file(url, dest, force, logger, cache) 下载
           e. 更新 pet_forms 表的 icon_url 字段(存储 Bwiki 原始 URL)

    文件名规则(统一拼音命名,与 bwiki_common.normalize_pinyin() 一致):
        - headicon_{精灵拼音}.png
        - 异色头像: headicon_{精灵拼音}_yise.png
          注意:Bwiki 页面仅提供普通头像,异色头像需从 pak-public-kit 获取,
          本函数不下载异色头像(留作未来扩展)。

    local_path 格式: assets/icons/pets/head/{filename}
    icon_url 字段: 存储 Bwiki 原始头像 URL(与 sprite_url 存储原始立绘 URL 一致)

    事务保护:由调用方统一 commit/rollback,本函数内部不提交。
             单条记录处理失败仅记录错误并继续,不中断整体流程。
    反爬延迟:每条记录处理后等待 random.uniform(delay_min, delay_max) 秒。
             （cache 命中时跳过网络请求,不延迟）

    缓存支持（cache 非 None 时启用）:
    - 页面 HTML: 从 dry-run 缓存读取（fetch_page 自动命中,
      若 download_pet_sprites 已执行则页面已在缓存中）
    - 资源文件: 下载后写入缓存,后续运行从缓存复制（download_file 自动处理）
    """
    cur.execute(
        'SELECT id, pokedex_no, pet_name, form_name, form_type, bwiki_link, icon_url, game_pet_id '
        'FROM pet_forms ORDER BY pokedex_no, form_type, pet_name'
    )
    rows = cur.fetchall()

    # 应用 pokedex_no 过滤(--pokedex-no 参数)
    if pokedex_filter:
        before = len(rows)
        rows = [r for r in rows if r[1] in pokedex_filter]
        logger.info(f'过滤后:{before} → {len(rows)} 行(仅处理指定 pokedex_no)')

    total = len(rows)
    logger.info(f'待处理记录:{total} 条')

    downloaded = 0      # 成功下载的头像文件数
    skipped = 0         # 跳过的记录数(无 bwiki_link 等)
    not_found = 0       # 未找到头像 URL 的记录数

    for i, (fid, pno, pname, fname, ftype, bwiki_link, cur_icon_url, game_pet_id) in enumerate(rows, 1):
        logger.info(f'[{i}/{total}] {pname}({fname or "default"})...')

        if not bwiki_link:
            logger.warning(f'  无 bwiki_link,跳过')
            errors.skipped += 1
            skipped += 1
            continue

        # ── 重置网络使用跟踪（用于判断是否需要反爬延迟）──
        if cache is not None:
            cache.reset_network_tracker()

        # ── 抓取页面 HTML（cache 命中时从缓存读取）──
        html = fetch_page(session, bwiki_link, logger, cache=cache)
        if not html:
            errors.fetch_failed += 1
            logger.warning(f'  抓取页面失败,跳过')
            continue

        # ── 提取头像 URL（expected_id 校验头图错配，仅 default 形态，2026-08-08 根因修复）──
        head_icon_url = find_pet_head_icon(
            html, expected_id=game_pet_id if ftype == 'default' else None,
        )
        if not head_icon_url:
            not_found += 1
            logger.warning(f'  未找到精灵头像')
            continue

        # ── 构造文件名(统一拼音命名)──
        # 命名规则: headicon_{精灵拼音}.png
        # 与 pak-public-kit 的 headicon_ 命名风格一致
        pet_py = normalize_pinyin(pname)
        head_filename = f'headicon_{pet_py}.png'

        # ── 下载头像（cache 命中时从缓存复制）──
        dest = os.path.join(ICONS_PET_HEAD_DIR, head_filename)
        if download_file(head_icon_url, dest, force, logger, cache=cache):
            downloaded += 1
            logger.debug(f'  头像已下载: {head_filename}')
        else:
            errors.download_failed += 1
            logger.warning(f'  头像下载失败: {head_filename}')
            # 下载失败仍更新 icon_url,保留原始 URL 供后续重试
            if cur_icon_url != head_icon_url:
                cur.execute(
                    'UPDATE pet_forms SET icon_url=? WHERE id=?',
                    (head_icon_url, fid)
                )
            continue

        # ── 更新 DB icon_url 字段(存储 Bwiki 原始 URL)──
        # 与 sprite_url 存储原始立绘 URL 的模式一致:
        # icon_url = Bwiki 原始头像 URL,本地路径由命名规则推导(headicon_{py}.png)
        if cur_icon_url != head_icon_url:
            cur.execute(
                'UPDATE pet_forms SET icon_url=? WHERE id=?',
                (head_icon_url, fid)
            )
            logger.debug(f'  更新 pet_forms.icon_url')

        # ── 请求间延迟(反爬)──
        if cache is None or cache.was_network_used():
            delay = random.uniform(delay_min, delay_max)
            logger.debug(f'  等待 {delay:.1f}s (反爬) ...')
            time.sleep(delay)
        else:
            logger.debug(f'  缓存命中，跳过反爬延迟')

    logger.info(
        f'头像下载完成:下载 {downloaded} 个文件,'
        f'未找到 {not_found} 条,跳过 {skipped} 条记录'
    )


def download_skill_icons(cur, session, logger, force=False, cache=None):
    """下载技能图标(按技能拼音命名)。

    流程:
        1. 查询 skills 表所有有 icon_url 的记录
        2. 对每条记录:
           a. 文件名: JN_{normalize_pinyin(skill_name)}.png
              (如「放电」→ JN_fangdian.png,与精灵立绘 JL_、
               头像 headicon_、特性图标 trait_ 命名格式一致,避免中文适配问题)
           b. 调用 download_file(icon_url, dest, force, logger, cache) 下载
              （cache 命中时从缓存复制，避免重复下载）
           c. 更新 skills 表的 icon_local_path 字段
              local_path 格式: os.path.relpath(dest, PROJECT_ROOT)
              即 assets/icons/skills/{filename}

    事务保护:由调用方统一 commit/rollback,本函数内部不提交。
    断点续传:icon_local_path 已一致且文件存在(大小>0)时完全跳过,
             除非 --force 强制重新下载。
    注意:命名规则从中文迁移到拼音后,旧的中文名文件不会自动删除,
         且 cur_local_path 不匹配时会触发重新下载(符合迁移预期)。

    缓存支持（cache 非 None 时启用）:
    - 资源文件: 下载后写入缓存,后续运行从缓存复制（download_file 自动处理）
    """
    # 注意:原查询 `icon_url != ?` 传入 None 作为参数,在 SQLite 中
    # `column != NULL` 永远返回 NULL(falsy),导致 WHERE 子句为 false,
    # 返回 0 行。`icon_url IS NOT NULL` 已处理 NULL 值,只需再排除空字符串。
    cur.execute(
        'SELECT id, name, icon_url, icon_local_path FROM skills '
        'WHERE icon_url IS NOT NULL AND icon_url != ?',
        ('',)
    )
    rows = cur.fetchall()

    total = len(rows)
    logger.info(f'待处理技能:{total} 条(有 icon_url)')

    downloaded = 0
    skipped = 0

    for skill_db_id, skill_name, icon_url, cur_local_path in rows:
        dest = os.path.join(
            ICONS_SKILL_DIR, f'JN_{normalize_pinyin(skill_name)}.png'
        )
        # Flutter 资源路径使用正斜杠(/),Windows 上 os.path.relpath 返回反斜杠(\),
        # 必须转换,否则 Flutter 端 AssetImage 无法加载资源。
        # 对比:download_pet_sprites 中手动构造 f'assets/sprites/pets/{filename}'
        # 天然使用正斜杠,无此问题。
        rel_path = os.path.relpath(dest, PROJECT_ROOT).replace('\\', '/')

        # icon_local_path 已一致且文件存在 → 完全跳过
        if (cur_local_path == rel_path
                and os.path.exists(dest)
                and os.path.getsize(dest) > 0):
            skipped += 1
            continue

        if download_file(icon_url, dest, force, logger, cache=cache):
            # 路径不一致时更新 DB
            if cur_local_path != rel_path:
                cur.execute(
                    'UPDATE skills SET icon_local_path=? WHERE id=?',
                    (rel_path, skill_db_id)
                )
            downloaded += 1

    logger.info(f'技能图标下载完成:下载 {downloaded} 个,跳过 {skipped} 个')


def download_type_icons(session, logger, force=False, db_path=DEFAULT_DB, cache=None):
    """下载属性图标(大图 + 小图)。

    流程:
        1. 从一个精灵页面提取属性图标 URL(调用 find_type_icons(html))
           选择 pet_forms 表中第一个有 bwiki_link 的记录作为来源页面
           （cache 命中时从缓存读取页面 HTML，避免重复抓取）
        2. 对每个属性:
           a. 大图: {ICONS_TYPE_LARGE_DIR}/{type_en}.png
           b. 小图: {ICONS_TYPE_SMALL_DIR}/{type_en}.png
           c. 调用 download_file(url, dest, force, logger, cache) 下载
              （cache 命中时从缓存复制，避免重复下载）

    不需要写 DB(属性图标不存储路径)。
    断点续传:download_file 已支持(文件存在且大小>0 跳过,除非 --force)。

    缓存支持（cache 非 None 时启用）:
    - 页面 HTML: 从 dry-run 缓存读取（fetch_page 自动命中）
    - 资源文件: 下载后写入缓存,后续运行从缓存复制（download_file 自动处理）
    """
    # ── 从 pet_form_manual_overrides 选取一个精灵页面作为属性图标来源 ──
    # v37 schema 迁移后 bwiki_link 已从 pet_forms 迁至 pet_form_manual_overrides；
    # 旧查询仍读 pet_forms.bwiki_link，运行时报 "no such column: bwiki_link"，
    # 属性图标整批下载被静默跳过。
    conn = sqlite3.connect(db_path, timeout=30)
    try:
        cur = conn.cursor()
        cur.execute(
            "SELECT bwiki_link FROM pet_form_manual_overrides "
            "WHERE bwiki_link IS NOT NULL AND bwiki_link != '' "
            'ORDER BY bwiki_link LIMIT 1'
        )
        row = cur.fetchone()
    finally:
        conn.close()

    if not row:
        logger.warning('未找到任何精灵 bwiki_link,跳过属性图标下载')
        return

    bwiki_link = row[0]
    logger.info(f'属性图标来源页面: {bwiki_link}')

    # ── 抓取页面 HTML（cache 命中时从缓存读取）──
    html = fetch_page(session, bwiki_link, logger, cache=cache)
    if not html:
        logger.error('抓取精灵页面失败,跳过属性图标下载')
        return

    # ── 提取属性图标 URL ──
    type_icons = find_type_icons(html)
    logger.info(f'提取到属性图标: {len(type_icons)} 种')

    if not type_icons:
        logger.warning('未从页面提取到任何属性图标,跳过下载')
        return

    # ── 下载大图 + 小图（cache 命中时从缓存复制）──
    downloaded = 0
    for type_en, urls in type_icons.items():
        if urls.get('large_url'):
            dest = os.path.join(ICONS_TYPE_LARGE_DIR, f'{type_en}.png')
            if download_file(urls['large_url'], dest, force, logger, cache=cache):
                downloaded += 1
        if urls.get('small_url'):
            dest = os.path.join(ICONS_TYPE_SMALL_DIR, f'{type_en}.png')
            if download_file(urls['small_url'], dest, force, logger, cache=cache):
                downloaded += 1

    logger.info(f'属性图标下载完成: {downloaded} 个文件')


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='从 Bwiki 下载资源(精灵立绘/异色立绘/精灵头像/技能图标/属性图标)'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument('--force', action='store_true', help='强制重新下载已有文件')
    parser.add_argument('--pokedex-no', default=None,
                        help='只下载指定图鉴编号的立绘和头像(逗号分隔)')
    parser.add_argument('--only', choices=['sprites', 'heads', 'skills', 'types'],
                        help='只下载指定类型资源')
    parser.add_argument('--no-cache', action='store_true',
                        help='绕过缓存，直接从 Bwiki 抓取页面和下载资源。'
                             '默认从 dry-run 缓存读取页面 HTML，下载的资源也写入缓存。')
    parser.add_argument('--delay-min', type=float, default=REQUEST_DELAY_MIN,
                        help=f'请求间最小延迟(秒),默认 {REQUEST_DELAY_MIN}')
    parser.add_argument('--delay-max', type=float, default=REQUEST_DELAY_MAX,
                        help=f'请求间最大延迟(秒),默认 {REQUEST_DELAY_MAX}')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='DEBUG 级别日志')
    args = parser.parse_args()

    logger = setup_logging(verbose=args.verbose, logger_name='update_bwiki_assets')
    start_time = time.time()

    logger.info('=' * 60)
    logger.info(f'update_bwiki_assets.py 启动 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'数据库: {args.db}')
    logger.info(f'force: {args.force}, only: {args.only}')

    # ── 前置检查 ──
    if not os.path.exists(args.db):
        logger.error(f'数据库不存在: {args.db}')
        sys.exit(1)

    # ── 确保资源目录存在 ──
    for d in [SPRITES_DIR, ICONS_PET_HEAD_DIR,
              ICONS_SKILL_DIR, ICONS_TYPE_LARGE_DIR, ICONS_TYPE_SMALL_DIR]:
        os.makedirs(d, exist_ok=True)
    logger.info(f'资源目录已就绪: {ASSETS_DIR}')

    # ── schema 迁移(确保 sprite_local_path 等字段存在)──
    # 使用独立连接,迁移完成后立即关闭,避免与后续下载连接的锁冲突
    conn_migrate = sqlite3.connect(args.db, timeout=10)
    try:
        migrate_schema(conn_migrate.cursor(), logger)
        conn_migrate.commit()
    except Exception as e:
        logger.error(f'schema 迁移失败: {e}')
        conn_migrate.rollback()
        sys.exit(1)
    finally:
        conn_migrate.close()

    # ── 解析 pokedex_no 过滤 ──
    pokedex_filter = None
    if args.pokedex_no:
        pokedex_filter = set(
            int(x.strip()) for x in args.pokedex_no.split(',') if x.strip()
        )
        logger.info(f'pokedex_no 过滤: {sorted(pokedex_filter)}')

    errors = ErrorStats()
    session = create_session()
    logger.info('HTTP session 已创建')

    # ── 初始化缓存（--no-cache 时禁用）──
    # 缓存作用：
    # 1. 页面 HTML：从 dry-run 缓存读取（fetch_page 自动命中），避免重复抓取页面
    # 2. 资源文件：下载后写入缓存（download_file 自动处理），后续运行从缓存复制
    cache = None if args.no_cache else BwikiCache(logger=logger)
    if cache is not None:
        logger.info(f'缓存目录: {cache.cache_dir}')
        if cache.is_valid():
            logger.info('检测到有效缓存，页面 HTML 将从缓存读取（跳过网络请求）')
        else:
            logger.info('缓存无效或不存在，页面 HTML 将从 Bwiki 抓取并写入缓存')

    # ── 按类型执行下载 ──
    # 每个阶段使用独立事务,异常回滚,单条失败不中断

    if not args.only or args.only == 'sprites':
        logger.info('-' * 40)
        logger.info('阶段 1:下载精灵立绘')
        conn = sqlite3.connect(args.db, timeout=30)
        try:
            download_pet_sprites(
                conn.cursor(), session, logger, errors,
                force=args.force, pokedex_filter=pokedex_filter,
                delay_min=args.delay_min, delay_max=args.delay_max,
                cache=cache,
            )
            conn.commit()
        except Exception as e:
            conn.rollback()
            logger.error(f'立绘下载失败,已回滚: {e}')
        finally:
            conn.close()

    if not args.only or args.only == 'heads':
        logger.info('-' * 40)
        logger.info('阶段 2:下载精灵头像')
        conn = sqlite3.connect(args.db, timeout=30)
        try:
            download_pet_head_icons(
                conn.cursor(), session, logger, errors,
                force=args.force, pokedex_filter=pokedex_filter,
                delay_min=args.delay_min, delay_max=args.delay_max,
                cache=cache,
            )
            conn.commit()
        except Exception as e:
            conn.rollback()
            logger.error(f'头像下载失败,已回滚: {e}')
        finally:
            conn.close()

    if not args.only or args.only == 'skills':
        logger.info('-' * 40)
        logger.info('阶段 3:下载技能图标')
        conn = sqlite3.connect(args.db, timeout=30)
        try:
            download_skill_icons(conn.cursor(), session, logger, force=args.force, cache=cache)
            conn.commit()
        except Exception as e:
            conn.rollback()
            logger.error(f'技能图标下载失败,已回滚: {e}')
        finally:
            conn.close()

    if not args.only or args.only == 'types':
        logger.info('-' * 40)
        logger.info('阶段 4:下载属性图标')
        download_type_icons(session, logger, force=args.force, db_path=args.db, cache=cache)

    # ── 统计报告 ──
    elapsed = time.time() - start_time
    logger.info('-' * 40)
    logger.info('统计报告')
    logger.info(f'错误统计: {errors}')
    logger.info(f'总耗时: {elapsed:.1f}s')
    logger.info('=' * 60)
    logger.info('任务完成')


if __name__ == '__main__':
    main()
