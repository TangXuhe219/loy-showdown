"""B 类特性图标补全：用 Bwiki API 建立 icon_id → 特性名映射，从 pak 复制图标。

对应规范：temp_references/docs/特性图标补全与发版规范.md §2.2

核心思路（基于 Bwiki 探查发现）：
- Bwiki 特性图标文件命名为 `Feature_{icon_id}.png`
- pak FeatureIcon 目录有 37 个无映射图标（icon_id 如 200277、200309、200312）
- 这些图标就是 B 类 37 个特性的图标，只是 pak JSON 没建立 icon_id → 特性名映射
- 用 Bwiki API search 搜索特性名，在 File 命名空间找到 `Feature_{icon_id}.png`，提取 icon_id
- 从 pak `FeatureIcon/{icon_id}.webp` 复制图标（pak webp 质量优于 Bwiki PNG）

流程：
1. 遍历 37 个 B 类特性名
2. 用 Bwiki API search 在 File 命名空间搜索特性名
3. 从搜索结果解析 `Feature_{icon_id}.png`，提取 icon_id
4. 从 pak `FeatureIcon/{icon_id}.webp` 复制到 `assets/images/icons/traits/trait_{拼音}.webp`
5. 单事务填充 DB traits.icon_id

失败兜底：
- Bwiki 搜不到 / 解析不到 icon_id / pak 无对应文件 → 保留兜底首字
- 记录失败清单，不阻塞流程

反爬规范（遵循 codereview.md §4.1）：
- 持久化 Session（完整 Headers + Referer）
- API 请求间隔 2-4 秒随机抖动
- 失败重试 3 次（指数退避）

用法：
    python tools/fix_trait_icons_b_class_bwiki.py --dry-run    # 预览（只搜索不复制）
    python tools/fix_trait_icons_b_class_bwiki.py --execute     # 执行（搜索+复制+填DB）
"""
import argparse
import json
import os
import re
import shutil
import sqlite3
import sys
import time
import random
from pathlib import Path
from urllib.parse import quote

import requests

sys.stdout.reconfigure(encoding='utf-8')

PROJ = Path(__file__).resolve().parent.parent
PAK_FEATURE_DIR = PROJ / 'temp_references' / 'github_references' / 'pak-public-kit' / 'output' / 'assets' / 'webp' / 'Game' / 'NewRoco' / 'Modules' / 'System' / 'BattleUI' / 'Raw' / 'Atlas' / 'FeatureIcon'
TRAITS_DIR = PROJ / 'assets' / 'images' / 'icons' / 'traits'
DB_PATH = PROJ / '.dev_data' / 'loy_showdown.sqlite'

HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept': 'application/json',
    'Referer': 'https://wiki.biligame.com/rocom/',
    'Connection': 'keep-alive',
}
API = 'https://wiki.biligame.com/rocom/api.php'

# B 类 37 个特性清单：(特性名, 拼音)
B_CLASS = [
    ('一意孤行', 'yiyiguxing'),
    ('上锁', 'shangsuo'),
    ('不死鸟', 'businiao'),
    ('光度换算', 'guangduhuansuan'),
    ('冰雪魂魄', 'bingxuehunpo'),
    ('净化', 'jinghua'),
    ('友谊之果', 'youyizhiguo'),
    ('和弦共振', 'hexiangongzhen'),
    ('噼啪噼啪！', 'pipapipa'),  # 去除中文标点 ！
    ('守护之心', 'shouhuzhixin'),
    ('守望者', 'shouwangzhe'),
    ('安眠', 'anmian'),
    ('异类', 'yilei'),
    ('强制过滤', 'qiangzhiguolv'),
    ('扎手', 'zhashou'),
    ('打雪仗', 'daxuezhang'),
    ('扫荡', 'saodang'),
    ('有求必应', 'youqiubiying'),
    ('流沙统治者', 'liushatongzhizhe'),
    ('淬炼火', 'cuilianhuo'),
    ('滋养', 'ziyang'),
    ('滴眼液', 'diyanye'),
    ('点燃', 'dianran'),
    ('爆裂玉米', 'baolieyumi'),
    ('猫精灵的礼物', 'maojinglingdeliwu'),
    ('王子的诺言', 'wangzidenuoyan'),
    ('电子音乐', 'dianziyinyue'),
    ('盘根木', 'pangenmu'),
    ('瞳中倒影', 'tongzhongdaoying'),
    ('草木苏醒时', 'caomusuxingshi'),
    ('莫比乌斯', 'mobiwusi'),
    ('裁决', 'caijue'),
    ('诅咒', 'zuzhou'),
    ('贪得无厌', 'tandewuyan'),
    ('迎宾', 'yingbin'),
    ('长久保存制法', 'changjiubaocunzhifa'),
    ('齐鸣', 'qiming'),
]


def search_feature_icon(name: str, session: requests.Session, logger) -> str | None:
    """用 Bwiki API search 在 File 命名空间搜索特性名，提取 icon_id。

    Returns:
        icon_id 字符串（如 "200309"），未找到返回 None。
    """
    url = f'{API}?action=query&list=search&srsearch={quote(name)}&srlimit=15&srnamespace=6&format=json'
    for attempt in range(3):
        try:
            r = session.get(url, timeout=20)
            r.raise_for_status()
            data = r.json()
            results = data.get('query', {}).get('search', [])
            # 从搜索结果中找 Feature_{icon_id}.png
            for result in results:
                title = result.get('title', '')
                # 匹配 "文件:Feature_200309.png" 或 "File:Feature_200309.png"
                m = re.search(r'Feature[_\s]*(\d+)', title)
                if m:
                    return m.group(1)
            return None
        except requests.HTTPError as e:
            code = e.response.status_code if e.response else 0
            if code in (429, 567):
                wait = random.uniform(5, 10) if code == 429 else random.uniform(10, 20)
                logger.debug(f'  HTTP {code} 反爬 [{attempt+1}/3]: {wait:.0f}s 后重试')
                time.sleep(wait)
            elif attempt < 2:
                time.sleep((attempt + 1) * 2)
        except Exception as e:
            if attempt < 2:
                time.sleep((attempt + 1) * 2)
    return None


def run(dry_run: bool) -> int:
    import logging
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    logger = logging.getLogger('b_class')

    print('=' * 70)
    print(f'B 类特性图标补全 — {"预览模式" if dry_run else "执行模式"}')
    print(f'B 类特性数: {len(B_CLASS)}')
    print('=' * 70)

    session = requests.Session()
    session.headers.update(HEADERS)

    # ── 1. 用 Bwiki API 搜索特性名 → icon_id 映射 ──
    print('\n[1] Bwiki API 搜索特性名 → icon_id 映射')
    mapping = []  # [(特性名, 拼音, icon_id)]
    not_found = []
    for i, (name, pinyin) in enumerate(B_CLASS, 1):
        icon_id = search_feature_icon(name, session, logger)
        if icon_id:
            mapping.append((name, pinyin, icon_id))
            print(f'  [{i}/{len(B_CLASS)}] ✓ {name} -> icon_id={icon_id}')
        else:
            not_found.append((name, pinyin))
            print(f'  [{i}/{len(B_CLASS)}] ✗ {name} -> 未找到')
        # 反爬延迟（API 请求间隔）
        if i < len(B_CLASS):
            delay = random.uniform(2, 4)
            time.sleep(delay)

    print(f'\n  映射成功: {len(mapping)}')
    print(f'  未找到: {len(not_found)}')
    if not_found:
        print(f'  未找到清单: {[n for n, _ in not_found]}')

    # ── 2. 从 pak 复制图标 ──
    print(f'\n[2] 从 pak FeatureIcon 复制图标 ({"预览不复制" if dry_run else "实际复制"})')
    TRAITS_DIR.mkdir(parents=True, exist_ok=True)
    copied = 0
    pak_missing = []
    for name, pinyin, icon_id in mapping:
        src = PAK_FEATURE_DIR / f'{icon_id}.webp'
        dst = TRAITS_DIR / f'trait_{pinyin}.webp'
        if not src.exists():
            pak_missing.append((name, icon_id))
            continue
        if dst.exists() and not dry_run:
            copied += 1
            continue
        if not dry_run:
            shutil.copy2(src, dst)
        copied += 1
    print(f'  复制: {copied}, pak 源缺失: {len(pak_missing)}')
    if pak_missing:
        print(f'  pak 源缺失清单: {pak_missing}')

    # ── 3. 填充 DB traits.icon_id（单事务）──
    print(f'\n[3] 填充 DB traits.icon_id ({"预览不写入" if dry_run else "单事务"})')
    if not dry_run and mapping:
        conn = sqlite3.connect(DB_PATH)
        cur = conn.cursor()
        updated = 0
        try:
            for name, pinyin, icon_id in mapping:
                if not (PAK_FEATURE_DIR / f'{icon_id}.webp').exists():
                    continue
                asset_path = f'assets/images/icons/traits/trait_{pinyin}.webp'
                cur.execute(
                    'UPDATE traits SET icon_id = ? '
                    'WHERE trait_name = ? AND (icon_id IS NULL OR icon_id = "")',
                    (asset_path, name)
                )
                updated += cur.rowcount
            conn.commit()
            print(f'  已更新: {updated}, 事务已提交')
        except Exception as e:
            conn.rollback()
            print(f'  [ERROR] 事务回滚: {e}')
            return 1
        finally:
            conn.close()
    elif dry_run:
        # 预览模式估算
        will_update = sum(1 for _, _, iid in mapping if (PAK_FEATURE_DIR / f'{iid}.webp').exists())
        print(f'  [预览] 将更新: {will_update}')

    # ── 4. 汇总 ──
    print('\n' + '=' * 70)
    print(f'汇总: 映射 {len(mapping)}/{len(B_CLASS)}, 未找到 {len(not_found)}')
    if not dry_run:
        conn = sqlite3.connect(DB_PATH)
        cur = conn.cursor()
        cur.execute('SELECT COUNT(*) FROM traits WHERE icon_id IS NULL OR icon_id = ""')
        remaining = cur.fetchone()[0]
        conn.close()
        print(f'DB icon_id NULL 剩余: {remaining}（A 类后 37，预期降至 {37 - len(mapping) + len(pak_missing)}）')
    print('=' * 70)
    return 0


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='B 类特性图标补全（Bwiki API 映射）')
    parser.add_argument('--dry-run', action='store_true', help='预览模式（只搜索不复制）')
    parser.add_argument('--execute', action='store_true', help='执行模式（搜索+复制+填DB）')
    args = parser.parse_args()
    if not args.dry_run and not args.execute:
        parser.print_help()
        sys.exit(1)
    sys.exit(run(args.dry_run))
