"""A 类特性图标补全：从 pak FeatureIcon 复制图标 + 填充 DB traits.icon_id。

对应规范：temp_references/docs/特性图标补全与发版规范.md §2.1

A 类 = 24 个特性，pak JSON 有 icon_id 但 DB traits.icon_id 为 NULL。
处理：
  1. 从 pak FeatureIcon/{icon_id}.webp 复制到 assets/images/icons/traits/trait_{拼音}.webp
  2. 单事务更新 DB traits.icon_id = 'assets/images/icons/traits/trait_{拼音}.webp'

共用图标处理：偏振/完全偏振共用 200074、悼亡/盛宴共用 200140、破空/顺风共用 200124
  → 两个特性复制为不同拼音文件（内容相同），DB 各自指向自己的拼音文件

用法：
    python tools/fix_trait_icons_a_class.py --dry-run    # 预览
    python tools/fix_trait_icons_a_class.py --execute     # 执行
"""
import argparse
import os
import shutil
import sqlite3
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8')

PROJ = Path(__file__).resolve().parent.parent
PAK_FEATURE_DIR = PROJ / 'temp_references' / 'github_references' / 'pak-public-kit' / 'output' / 'assets' / 'webp' / 'Game' / 'NewRoco' / 'Modules' / 'System' / 'BattleUI' / 'Raw' / 'Atlas' / 'FeatureIcon'
TRAITS_DIR = PROJ / 'assets' / 'images' / 'icons' / 'traits'
DB_PATH = PROJ / '.dev_data' / 'loy_showdown.sqlite'

# A 类清单：(特性名, icon_id, 拼音)
A_CLASS = [
    ('三鼓作气', '200096', 'sanguzuoqi'),
    ('偏振', '200074', 'pianzhen'),
    ('完全偏振', '200074', 'wanquanpianzhen'),  # 与"偏振"共用 icon_id
    ('先知', '200222', 'xianzhi'),
    ('全神贯注', '200149', 'quanshenguanzhu'),
    ('养分内循环', '200080', 'yangfenneixunhuan'),
    ('地脉馈赠', '200102', 'dimaikuizeng'),
    ('坠星', '200106', 'zhuixing'),
    ('大捞一笔', '200155', 'dalaoyibi'),
    ('夺目', '200075', 'duomu'),
    ('宝剑王牌', '200208', 'baojianwangpai'),
    ('御驾亲征', '200212', 'yujiaqinzheng'),
    ('悼亡', '200140', 'daowang'),
    ('盛宴', '200140', 'shengyan'),  # 与"悼亡"共用 icon_id
    ('抓到你了', '200116', 'zhuadaonile'),
    ('水翼推进', '200110', 'shuiyituijin'),
    ('浪潮', '200107', 'langchao'),
    ('游弋', '200174', 'youyi'),
    ('溶解腐蚀', '200111', 'rongjiefushi'),
    ('爆燃', '200146', 'baoran'),
    ('破空', '200124', 'pokong'),
    ('顺风', '200124', 'shunfeng'),  # 与"破空"共用 icon_id
    ('虫群突袭', '200132', 'chongquntuxi'),
    ('超级电池', '200169', 'chaojidianchi'),
]


def run(dry_run: bool) -> int:
    print('=' * 70)
    print(f'A 类特性图标补全 — {"预览模式" if dry_run else "执行模式"}')
    print(f'A 类特性数: {len(A_CLASS)}')
    print('=' * 70)

    # ── 1. 复制图标文件 ──
    print('\n[1] 复制图标文件 (pak FeatureIcon → assets/images/icons/traits/)')
    TRAITS_DIR.mkdir(parents=True, exist_ok=True)
    copied = 0
    skipped_exist = 0
    failed = 0
    for name, icon_id, pinyin in A_CLASS:
        src = PAK_FEATURE_DIR / f'{icon_id}.webp'
        dst = TRAITS_DIR / f'trait_{pinyin}.webp'
        if not src.exists():
            print(f'  [FAIL] pak 源缺失: {name} -> {icon_id}.webp')
            failed += 1
            continue
        if dst.exists():
            skipped_exist += 1
            continue
        if not dry_run:
            shutil.copy2(src, dst)
        copied += 1
    print(f'  复制: {copied}, 已存在跳过: {skipped_exist}, 失败: {failed}')

    if failed > 0:
        print('\n[警告] 部分图标源缺失，DB 填充将跳过这些特性')

    # ── 2. 填充 DB traits.icon_id（单事务）──
    print('\n[2] 填充 DB traits.icon_id (单事务)')
    if not DB_PATH.exists():
        print(f'  [ERROR] 数据库不存在: {DB_PATH}')
        return 1

    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()
    updated = 0
    no_change = 0
    not_found = 0
    try:
        for name, icon_id, pinyin in A_CLASS:
            src = PAK_FEATURE_DIR / f'{icon_id}.webp'
            if not src.exists():
                continue  # 源缺失，跳过
            asset_path = f'assets/images/icons/traits/trait_{pinyin}.webp'
            # 只更新 icon_id 为 NULL 或空的记录
            cur.execute(
                'UPDATE traits SET icon_id = ? '
                'WHERE trait_name = ? AND (icon_id IS NULL OR icon_id = "")',
                (asset_path, name)
            )
            if cur.rowcount > 0:
                updated += cur.rowcount
            else:
                # 检查是特性不存在还是 icon_id 已有值
                cur.execute(
                    'SELECT icon_id FROM traits WHERE trait_name = ?', (name,)
                )
                row = cur.fetchone()
                if row is None:
                    not_found += 1
                else:
                    no_change += 1
        if dry_run:
            conn.rollback()
            print(f'  [预览] 将更新: {updated}, 无需更新: {no_change}, 特性不存在: {not_found}')
            print(f'  [预览] 事务已回滚（预览模式不实际写入）')
        else:
            conn.commit()
            print(f'  已更新: {updated}, 无需更新(已有icon_id): {no_change}, 特性不存在: {not_found}')
            print(f'  事务已提交')
    except Exception as e:
        conn.rollback()
        print(f'  [ERROR] 事务回滚: {e}')
        return 1
    finally:
        conn.close()

    # ── 3. 验证 ──
    print('\n[3] 验证')
    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()
    cur.execute('SELECT COUNT(*) FROM traits WHERE icon_id IS NULL OR icon_id = ""')
    remaining_null = cur.fetchone()[0]
    print(f'  DB icon_id NULL 剩余: {remaining_null}（原 61，预期降至 {61 - updated}）')

    # 验证所有 A 类特性 icon_id 指向的文件存在
    cur.execute('SELECT trait_name, icon_id FROM traits WHERE icon_id IS NOT NULL AND icon_id != ""')
    missing_files = []
    for name, icon_id in cur.fetchall():
        if not (PROJ / icon_id.replace('/', os.sep)).exists():
            missing_files.append((name, icon_id))
    conn.close()

    if missing_files:
        print(f'  [警告] {len(missing_files)} 个 icon_id 指向缺失文件:')
        for name, p in missing_files[:10]:
            print(f'    {name} -> {p}')
    else:
        print(f'  所有非空 icon_id 指向文件均存在 ✓')

    print('\n' + '=' * 70)
    if dry_run:
        print('预览完成。如确认，执行: python tools/fix_trait_icons_a_class.py --execute')
    else:
        print('A 类补全完成。')
    print('=' * 70)
    return 0


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='A 类特性图标补全')
    parser.add_argument('--dry-run', action='store_true', help='预览模式')
    parser.add_argument('--execute', action='store_true', help='执行模式')
    args = parser.parse_args()
    if not args.dry_run and not args.execute:
        parser.print_help()
        sys.exit(1)
    sys.exit(run(args.dry_run))
