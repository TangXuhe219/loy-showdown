"""临时脚本：处理用户 2026-07-26 新识别的 3 个图标。

新识别：
1. 暗涌印记 r20_c2 → custom dark_surge.icon_path = mark_anyongyinji.png
2. 引电 r18_c10 → custom electric_induction.icon_path = debuff_yindian.png
3. 中毒印记 r10_c9 → 待用户确认（与现有 r2_c4 相似度 4/64）

操作：
- 从 _missing_*.png / _grid_*.png 复制到 assets/icons/buffs/ 并重命名为拼音标准名
- 更新种子库 term_glossaries.icon_path
- 更新 import_custom_terms.py 中对应字面量
- 追加 confirmed_matches.json 的 _new_terms

仅处理 1 和 2（无歧义）。中毒印记 r10_c9 暂不处理，待用户确认。
"""
import json
import sqlite3
import shutil
from datetime import datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ICON_DIR = PROJECT_ROOT / 'temp_references' / 'icon_identification'
RAW_DIR = ICON_DIR / 'raw'
ASSETS_DIR = PROJECT_ROOT / 'assets' / 'icons' / 'buffs'
SEED_DB = PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'
CONFIRMED_JSON = ICON_DIR / 'confirmed_matches.json'
IMPORT_PY = PROJECT_ROOT / 'tools' / 'import_custom_terms.py'

# 无歧义的 2 个新识别
NEW_IDENTIFICATIONS = [
    {
        'position': 'r20_c2',
        'source_file': ICON_DIR / '_missing_r20_c2.png',  # 从 contact_sheet 切出
        'target_filename': 'mark_anyongyinji.png',  # 暗涌印记拼音
        'uid': 'dark_surge',
        'term': '暗涌印记',
        'group': 'mark',
        'icon_id': None,
        'note': '用户识别 2026-07-26：暗涌印记图标（从 contact_sheet r20_c2 切出，raw 目录原无此文件）',
    },
    {
        'position': 'r18_c10',
        'source_file': ICON_DIR / '_missing_r18_c10.png',  # 从 contact_sheet 切出
        'target_filename': 'debuff_yindian.png',  # 引电拼音
        'uid': 'electric_induction',
        'term': '引电',
        'group': 'debuff',
        'icon_id': None,
        'note': '用户识别 2026-07-26：引电视为减益（非印记），从 contact_sheet r18_c10 切出',
    },
]


def copy_icon_to_assets(item: dict) -> None:
    """把源图标复制到 assets/icons/buffs/ 并重命名为拼音标准名。"""
    src = item['source_file']
    dst = ASSETS_DIR / item['target_filename']
    if not src.exists():
        raise FileNotFoundError(f'源文件不存在: {src}')
    shutil.copy2(src, dst)
    print(f'  ✓ 复制: {src.name} → {dst.name}')


def update_seed_db(item: dict) -> None:
    """更新种子库 term_glossaries.icon_path。"""
    conn = sqlite3.connect(SEED_DB)
    cur = conn.cursor()
    try:
        cur.execute(
            'UPDATE term_glossaries SET icon_path = ?, updated_at = ? '
            'WHERE uid = ?',
            (item['target_filename'], int(datetime.now().timestamp()), item['uid']),
        )
        if cur.rowcount == 0:
            print(f'  ⚠️ uid={item["uid"]} 不在数据库中')
        else:
            print(f'  ✓ DB: {item["uid"]}.icon_path = {item["target_filename"]}')
        conn.commit()
    finally:
        conn.close()


def update_import_custom_terms(item: dict) -> None:
    """更新 import_custom_terms.py 中对应 uid 的 icon_path 字面量。"""
    content = IMPORT_PY.read_text(encoding='utf-8')
    # 找到 'uid': 'xxx', 后面的 'icon_path': None, 替换为 'icon_path': 'xxx.png',
    # 由于字面量 None 难以精确匹配，用更具体的方式：定位 uid 块后替换
    # 简单方案：直接搜索 uid 行号，在其后找 icon_path 行替换
    lines = content.split('\n')
    updated = False
    for i, line in enumerate(lines):
        if f"'uid': '{item['uid']}'" in line:
            # 在后续 20 行内找 'icon_path': None,
            for j in range(i, min(i + 30, len(lines))):
                if "'icon_path': None" in lines[j]:
                    lines[j] = lines[j].replace(
                        "'icon_path': None",
                        f"'icon_path': '{item['target_filename']}'",
                    )
                    updated = True
                    print(f'  ✓ import_custom_terms.py 行 {j+1}: icon_path = {item["target_filename"]}')
                    break
            break
    if updated:
        IMPORT_PY.write_text('\n'.join(lines), encoding='utf-8')
    else:
        print(f'  ⚠️ 未找到 {item["uid"]} 的 icon_path: None 行（可能已更新）')


def update_confirmed_matches(item: dict) -> None:
    """追加到 confirmed_matches.json 的 _new_terms。"""
    data = json.loads(CONFIRMED_JSON.read_text(encoding='utf-8'))
    if '_new_terms' not in data:
        data['_new_terms'] = {}
    data['_new_terms'][item['position']] = {
        'term': item['term'],
        'group': item['group'],
        'icon_id': item['icon_id'],
        'note': item['note'],
        'standard_name': item['target_filename'].replace('.png', ''),
        'uid': item['uid'],
    }
    CONFIRMED_JSON.write_text(
        json.dumps(data, ensure_ascii=False, indent=2),
        encoding='utf-8',
    )
    print(f'  ✓ confirmed_matches.json: _new_terms.{item["position"]} 追加')


def main():
    print('═══ 处理 2 个新识别（暗涌印记 + 引电）═══\n')
    for item in NEW_IDENTIFICATIONS:
        print(f'── {item["term"]} ({item["position"]}) → {item["target_filename"]} ──')
        copy_icon_to_assets(item)
        update_seed_db(item)
        update_import_custom_terms(item)
        update_confirmed_matches(item)
        print()

    print('═══ 完成 ═══')
    print('注意：中毒印记 r10_c9 暂未处理（与 r2_c4 相似度 4/64，待用户确认）')


if __name__ == '__main__':
    main()
