"""回填 `seed_rust.db` 的 `pet_forms.sprite_url`，使 Android 按形态正确加载多形态精灵立绘。

实际实现效果：
- 扫描 `assets/images/sprites/pets/JL_*.webp` 本地资源（真实 Android 打包目录）
- 对每条 pet_forms 构造候选拼音（default / leader / variant 分型推导），
  命中资源后写入 `sprite_url = images/sprites/pets/JL_<拼音>.webp`
- leader 形态不使用 `_shouling` OVERRIDE，改用 `_leader` 后缀 + 基种名推导（对齐资源实际命名）
- 罗马数字归一化（Ⅹ→X，-X→X），对齐 7.1 规范
- 单事务执行，异常回滚；仅在值变化时 UPDATE（避免无谓写入）
- 仅改 sprite_url 一列，不触碰红线字段（pokedex_no / pet_name / form_name / primary_type / secondary_type）
- 写库前自动备份 seed_rust.db -> `.dev_data/seed_backups/seed_rust.db.bak_<时间戳>`
  （**不写进 assets/**：该目录被 APK 直接打进安装包，见 B40）

用法：
- `python tools/backfill_seed_rust_sprite_url.py`                  默认目标 assets/seed_data/seed_rust.db
- `python tools/backfill_seed_rust_sprite_url.py --db <path>`      指定目标库（如 .dev_data/loy_showdown.sqlite）
- `python tools/backfill_seed_rust_sprite_url.py --dry-run`        只打印将更新/未匹配清单，不写库

背景：2026-08-31 诊断发现普通形态（如"鸭吉吉·燃了鸭"）sprite_url 全为 NULL，
立绘只能回退 PetAssetMap 名字映射（每精灵仅默认形态一条），导致多形态立绘共用同一张、
形态切换不生效。本脚本按 form_name 反查拼音回填，使各形态立绘独立。
"""
from __future__ import annotations

import argparse
import re
import shutil
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
DB_PATH = PROJECT_ROOT / 'assets' / 'seed_data' / 'seed_rust.db'
SPRITES_DIR = PROJECT_ROOT / 'assets' / 'images' / 'sprites' / 'pets'
# 实际写入 Android 消费端的相对路径（PetSpriteImage 组装为 file:///android_asset/<path>）
SPRITE_URL_PREFIX = 'images/sprites/pets'

# 拼音覆盖（与 PetAssetMap / verify_pinyin_overrides.py 对齐的 A 类差异精灵名）。
OVERRIDES = {
    '魔力猫': 'molimiao', '海豹船长': 'haibaochuangzhang', '爆焰喷喷': 'baoyanpengpeng',
    '学院呱呱': 'xueyuanguagua', '帕尔萨斯': 'paersasi2', '徘徊爪爪': 'paihuaizhuazhua',
    '小鼠獭': 'xiaoshulan', '幽冥眼': 'youmingzhiyan', '瑰眼仔': 'guiyankungchong',
    '秩序鱿墨': 'zhixumoyu', '蓝珠天鹅': 'lanzhutianer', '雷鸣小子': 'leimingwang',
    '春兔': 'chuntuxiaozi', '治愈兔': 'zhiyuhuowa', '奇丽果': 'qilihua_boss',
    # 以下 leader override 不在此处应用（leader 走 _leader 后缀推导，见 candidates）
    '圣剑骑士': 'shengjianX_shouling', '伊兰龙': 'yilanyalong_shouling',
    '千棘海针': 'qianjikui_shouling', '恶魔狼王': 'emolang_shouling',
}
# leader 形态专用：这些名字即使匹配到 override 也不用（资源多为 _leader 后缀）。
LEADER_OVERRIDES = {
    '鸭吉吉国王': 'yajiji_leader', '圣剑骑士': 'shengjianqishi',
    '伊兰龙': 'yilanyalong_leader', '恶魔狼王': 'emolangwang',
    '千棘海针': 'qianjihaizhen',
}

ROMAN = {
    'Ⅰ': '1', 'Ⅱ': '2', 'Ⅲ': '3', 'Ⅳ': '4', 'Ⅴ': '5',
    'Ⅵ': '6', 'Ⅶ': '7', 'Ⅷ': '8', 'Ⅸ': '9', 'Ⅹ': 'X',
    'Ⅺ': '11', 'Ⅻ': '12',
}


def try_import_pypinyin():
    try:
        from pypinyin import lazy_pinyin, Style
        return lazy_pinyin, Style
    except ImportError:
        print('[ERROR] pypinyin 未安装，请运行: pip install pypinyin')
        sys.exit(1)


def normalize_roman(name: str) -> str:
    """罗马数字归一化：Ⅹ->X，-X -> X（对齐 7.1 规范）。"""
    if not name:
        return name
    out = name
    for r, a in ROMAN.items():
        out = out.replace(r, a)
    out = re.sub(r'[-—·\s]+', '', out)
    return out


def to_pinyin(name: str, lazy_pinyin, Style) -> str:
    if not name:
        return ''
    return ''.join(lazy_pinyin(normalize_roman(name), style=Style.NORMAL)).lower()


def pet_py(name: str, lazy_pinyin, Style, apply_override: bool):
    if apply_override:
        return OVERRIDES.get(name, to_pinyin(name, lazy_pinyin, Style))
    return to_pinyin(name, lazy_pinyin, Style)


def main() -> None:
    parser = argparse.ArgumentParser(description='回填 pet_forms.sprite_url（本地 webp 相对路径）')
    parser.add_argument('--db', default=str(DB_PATH), help='目标 sqlite 库路径（默认 seed_rust.db）')
    parser.add_argument('--dry-run', action='store_true', help='只打印将更新/未匹配清单，不写库')
    args = parser.parse_args()

    db_path = Path(args.db).resolve()
    lazy_pinyin, Style = try_import_pypinyin()

    if not db_path.exists():
        print(f'[ERROR] DB 不存在: {db_path}')
        sys.exit(1)
    if not SPRITES_DIR.exists():
        print(f'[ERROR] 资源目录不存在: {SPRITES_DIR}')
        sys.exit(1)
    print(f'[INFO] 目标库: {db_path}')

    # ── 1. 扫描 JL_*.webp 资源，建立「基名(pinyin) -> 实际文件名」映射 ──
    res_by_base: dict[str, str] = {}
    for f in sorted(SPRITES_DIR.glob('JL_*.webp')):
        py = f.stem[3:]  # 去掉 JL_ 前缀
        base = re.sub(r'_f\d+$', '', py)
        # 普通（无 _fN 亮晶晶后缀）优先覆盖，避免映射到 shiny 资源
        if base not in res_by_base or base == py:
            res_by_base[base] = f.name

    print(f'[INFO] 资源文件唯一基名数: {len(res_by_base)}')

    # ── 2. 读取 pet_forms ──
    # seed_rust.db 有自增主键 id；dev 库 (.dev_data/loy_showdown.sqlite) 无 id 列、仅 form_uid。
    # 故按可用性择一定位键，同一脚本可双库通用。
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    cols = {r[1] for r in cur.execute('PRAGMA table_info(pet_forms)').fetchall()}
    pk = 'id' if 'id' in cols else 'form_uid'
    print(f'[INFO] 定位键: {pk}')
    cur.execute(
        f"SELECT {pk} AS pk, form_uid, pokedex_no, pet_name, form_name, form_type, sprite_url "
        "FROM pet_forms"
    )
    rows = cur.fetchall()
    print(f'[INFO] pet_forms 总数: {len(rows)}')

    # pokedex_no -> 非 leader 形态的 pet_name（供 leader 基种名推导）
    base_name_by_pno: dict[int, str] = {}
    for r in rows:
        if r['form_type'] != 'leader':
            base_name_by_pno.setdefault(r['pokedex_no'], r['pet_name'])

    # ── 3. 逐行构造候选拼音并匹配 ──
    def candidates(pet_name, form_name, form_type, pno):
        form_py = to_pinyin(form_name, lazy_pinyin, Style)
        if form_type == 'variant':
            pet_p = pet_py(pet_name, lazy_pinyin, Style, True)
            c = []
            if form_py:
                c += [f'{pet_p}_{form_py}', f'{pet_p}_{form_py}_shouling']
            c += [pet_p]
            return c
        if form_type == 'default':
            return [pet_py(pet_name, lazy_pinyin, Style, True)]
        # leader：优先 LEADER_OVERRIDES，再 _leader / _shouling / 基种名推导
        if pet_name in LEADER_OVERRIDES:
            c = [LEADER_OVERRIDES[pet_name]]
        else:
            pet_p = pet_py(pet_name, lazy_pinyin, Style, False)
            c = []
            if form_py:
                c += [f'{pet_p}_{form_py}', f'{pet_p}_{form_py}_shouling']
            c += [f'{pet_p}_leader', f'{pet_p}_shouling', pet_p]
        bname = base_name_by_pno.get(pno)
        if bname and bname != pet_name:
            bpy = pet_py(bname, lazy_pinyin, Style, True)
            c += [f'{bpy}_leader', f'{bpy}_shouling', bpy]
        return c

    updates: dict[str, tuple[str, str]] = {}
    matched = 0
    unmatched = 0
    unm_detail = []
    for r in rows:
        cands = candidates(r['pet_name'], r['form_name'], r['form_type'], r['pokedex_no'])
        hit = next((c for c in cands if c in res_by_base), None)
        if not hit:
            unmatched += 1
            if len(unm_detail) < 40:
                unm_detail.append(
                    f"#{r['pokedex_no']} {r['pet_name']}/{r['form_name']} [{r['form_type']}] "
                    f"cands={cands[:6]}"
                )
            continue
        matched += 1
        # res_by_base[hit] 已是完整文件名（如 JL_yajiji_ranleya.webp），
        # 直接拼接前缀即可，勿再加 JL_ 前缀（此前双重前缀写成 JL_JL_* 的 Bug）。
        new_url = f'{SPRITE_URL_PREFIX}/{res_by_base[hit]}'
        if r['sprite_url'] != new_url:
            updates[r['pk']] = (new_url, r['form_uid'])
    # 以 {定位键: (new_url, form_uid)} 去重；匹配段与迁移段可能命中同一行，避免重复 UPDATE
    print(f'\n[STAT] 匹配成功: {matched}  未匹配: {unmatched}  需更新: {len(updates)}')
    for d in unm_detail:
        print('   [UNMATCH]', d)

    # ── 3.5 迁移旧 .png 路径 → 现有 .webp 资源 ──
    # 旧目录 assets/sprites/pets/JL_*.png 在打包目录中一律为 images/sprites/pets/JL_*.webp；
    # 对仍带 .png 的遗留行，若同名 .webp 存在则改写，否则原样保留（不破坏已有非空值）。
    LEGACY_PREFIX = 'assets/sprites/pets/'
    migrated = 0
    for r in rows:
        old = r['sprite_url']
        if not old or not old.endswith('.png'):
            continue
        base = old.split('/')[-1]
        webp_name = base[:-len('.png')] + '.webp'
        if webp_name not in res_by_base.values():
            continue
        new_url = f'{SPRITE_URL_PREFIX}/{webp_name}'
        if old != new_url:
            updates[r['pk']] = (new_url, r['form_uid'])
            migrated += 1
    if migrated:
        print(f'[MIGRATE] 旧 .png → 现有 .webp 改写: {migrated} 条')

    # ── 4. 备份 + 单事务更新 ──
    if args.dry_run:
        items = list(updates.items())
        print(f'\n[DRY-RUN] 不写库，将更新的前 60 条（共 {len(items)} 条）：')
        for pk_val, (new_url, fuid) in items[:60]:
            print(f'   {pk}={pk_val} {fuid} -> {new_url}')
        if len(items) > 60:
            print(f'   ... 其余 {len(items) - 60} 条省略')
    elif updates:
        # 2026-11-04（B40）：备份写到仓库根 `.dev_data/seed_backups/`，**不写进 assets/**
        # ——`android/app/build.gradle.kts` 用 `assets.srcDir("../../assets")` 直引目录，
        # 同目录的 `*.bak_*` 会被一并打进 APK（ADR-063 D2 已约定备份放 `.dev_data/`；
        # 历史上本脚本写同目录，累计 6 个备份让安装包白涨约 33MB）。
        bak_dir = Path(__file__).resolve().parents[1] / '.dev_data' / 'seed_backups'
        bak_dir.mkdir(parents=True, exist_ok=True)
        bak = bak_dir / f'{db_path.stem}.bak_{datetime.now():%Y%m%d_%H%M%S}{db_path.suffix}'
        shutil.copy2(db_path, bak)
        print(f'\n[INFO] 已备份 DB -> {bak}')
        try:
            conn.execute('BEGIN')
            for pk_val, (new_url, _fuid) in updates.items():
                cur.execute(f"UPDATE pet_forms SET sprite_url = ? WHERE {pk} = ?", (new_url, pk_val))
            conn.commit()
            print(f'[OK] 已更新 {len(updates)} 条 sprite_url')
        except Exception as e:  # noqa: BLE001
            conn.rollback()
            print(f'[ERROR] 更新失败，已回滚: {e}')
            sys.exit(1)
    else:
        print('\n[INFO] 无变化，跳过更新')

    # ── 5. 验证填充率 ──
    cur.execute(
        "SELECT COUNT(*) AS c FROM pet_forms WHERE sprite_url IS NOT NULL AND sprite_url != ''"
    )
    filled = cur.fetchone()['c']
    total = len(rows)
    print(f'\n[VERIFY] sprite_url 填充率: {filled}/{total} ({filled / total * 100:.1f}%)')
    conn.close()


if __name__ == '__main__':
    main()
