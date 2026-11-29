"""一次性数据修复脚本：清理 pets.json 中的零宽字符 + 删除霹雳迪迪脏 form。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

问题 1（霹雳迪迪 2 形态）的根因：
- pets.json 中 pet_id=370 存在两个 form：
  - form_id=523: pet_name='\u200b\u200b霹雳迪迪'（含 2 个零宽空格），trait=NULL, skills=[]
  - form_id=524: pet_name='霹雳迪迪'（干净），trait=安可, skills=44
- form 523 是脏数据（在 text_normalizer.py 完善前生成的残留）
- 导入脚本（import_pet_forms.py / import_bindata_to_db.py）已接入 normalizer，
  但 pets.json 本身未重新生成，需一次性清理

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
本脚本执行的操作
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. 加载 assets/seed_data/pets.json
2. 对所有文本字段调用 text_normalizer.normalize_text（仅零宽字符清理）：
   - pet.name（精灵家族名）
   - form.pet_name, form.form_name, form.description
   - form.trait.name, form.trait.description
   注意：本脚本**不做**拉丁罗马数字转换（normalize_pet_name），
   避免影响资源映射（权杖-V/圣剑-X 等资源文件名可能用 Latin V/X）。
   罗马数字不一致是另一个独立问题，不在本次修复范围。
3. 删除 pet_id=370 下 form_id=523 的整个 form 对象（脏数据）
4. 保存回 pets.json（保留原格式：UTF-8 + ensure_ascii=False + indent=2）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全保证
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 删除 form 523 前已验证：无任何 form 的 evolves_from_id 指向 523
- 仅做零宽字符清理（normalize_text），不做罗马数字转换，不影响资源映射
- 零宽字符清理绝对安全（U+200B/200C/200D/FEFF 不承载语义）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
使用方式
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    python tools/cleanup_zero_width_and_pili_didi.py [--dry-run]

    --dry-run: 仅打印将要做的事，不实际修改文件

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
审计记录
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 创建日期：2026-07-29
- 触发 bug：霹雳迪迪显示 2 个形态，其中一个无技能数据
- 关联规范文档：docs/bugs/BUGFIX_影狸下黑手_过载回路_霹雳迪迪_规范_v1.md
"""
import json
import sys
import os

# 添加 tools 目录到 path 以便导入 text_normalizer
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
# 仅导入 normalize_text（零宽字符清理），不导入 normalize_pet_name（含罗马数字转换）
# 避免影响权杖-V/圣剑-X 等资源文件名映射
from text_normalizer import normalize_text


# ══════════════════════════════════════════════════════════════
# 配置
# ══════════════════════════════════════════════════════════════

PETS_JSON_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    'assets', 'seed_data', 'pets.json'
)

# 待删除的脏 form（pet_id=370, form_id=523）
DIRTY_PET_ID = 370
DIRTY_FORM_ID = 523


# ══════════════════════════════════════════════════════════════
# 清理逻辑
# ══════════════════════════════════════════════════════════════

def normalize_pet(pet):
    """规范化一个 pet 对象的所有文本字段，返回是否被修改。"""
    modified = False

    # pet.name（精灵家族名）— 仅零宽字符清理（不做罗马数字转换，避免影响资源映射）
    original_name = pet.get('name', '')
    cleaned_name = normalize_text(original_name)
    if cleaned_name != original_name:
        print(f'  [pet_id={pet.get("id")}] name 规范化: {repr(original_name)} → {repr(cleaned_name)}')
        pet['name'] = cleaned_name
        modified = True

    # 遍历所有 form
    for form in pet.get('forms', []):
        if normalize_form(form, pet.get('id')):
            modified = True

    return modified


def normalize_form(form, pet_id):
    """规范化一个 form 对象的所有文本字段，返回是否被修改。"""
    modified = False

    # form.pet_name — 仅零宽字符清理
    original = form.get('pet_name', '')
    cleaned = normalize_text(original)
    if cleaned != original:
        print(f'  [pet_id={pet_id} form_id={form.get("id")}] pet_name 规范化: {repr(original)} → {repr(cleaned)}')
        form['pet_name'] = cleaned
        modified = True

    # form.form_name — 仅零宽字符清理
    original = form.get('form_name', '') or ''
    cleaned = normalize_text(original)
    if cleaned != original:
        print(f'  [pet_id={pet_id} form_id={form.get("id")}] form_name 规范化: {repr(original)} → {repr(cleaned)}')
        form['form_name'] = cleaned
        modified = True

    # form.description — 仅零宽字符清理
    original = form.get('description', '') or ''
    cleaned = normalize_text(original)
    if cleaned != original:
        print(f'  [pet_id={pet_id} form_id={form.get("id")}] description 规范化（零宽字符去除）')
        form['description'] = cleaned
        modified = True

    # form.trait.name / form.trait.description — 仅零宽字符清理
    trait = form.get('trait')
    if trait:
        original = trait.get('name', '') or ''
        cleaned = normalize_text(original)
        if cleaned != original:
            print(f'  [pet_id={pet_id} form_id={form.get("id")}] trait.name 规范化: {repr(original)} → {repr(cleaned)}')
            trait['name'] = cleaned
            modified = True

        original = trait.get('description', '') or ''
        cleaned = normalize_text(original)
        if cleaned != original:
            print(f'  [pet_id={pet_id} form_id={form.get("id")}] trait.description 规范化（零宽字符去除）')
            trait['description'] = cleaned
            modified = True

    return modified


def remove_dirty_form(pets):
    """删除 pet_id=370 下 form_id=523 的脏 form，返回是否删除成功。"""
    for pet in pets:
        if pet.get('id') != DIRTY_PET_ID:
            continue
        forms = pet.get('forms', [])
        original_count = len(forms)
        pet['forms'] = [f for f in forms if f.get('id') != DIRTY_FORM_ID]
        if len(pet['forms']) < original_count:
            print(f'  [pet_id={DIRTY_PET_ID}] 删除脏 form_id={DIRTY_FORM_ID}'
                  f'（form 数量: {original_count} → {len(pet["forms"])}）')
            return True
        else:
            print(f'  [pet_id={DIRTY_PET_ID}] 未找到 form_id={DIRTY_FORM_ID}（可能已被删除）')
            return False
    print(f'  未找到 pet_id={DIRTY_PET_ID}')
    return False


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def main():
    dry_run = '--dry-run' in sys.argv

    print(f'=== 清理 pets.json（零宽字符 + 霹雳迪迪脏 form）===')
    print(f'文件路径: {PETS_JSON_PATH}')
    print(f'模式: {"DRY-RUN（不写入）" if dry_run else "实际执行"}')
    print()

    # 1. 加载
    with open(PETS_JSON_PATH, encoding='utf-8') as f:
        data = json.load(f)
    pets = data['pets']
    print(f'加载 {len(pets)} 个精灵家族')
    print()

    # 2. 规范化所有文本字段
    print('--- 步骤 1: 规范化文本字段 ---')
    normalized_count = 0
    for pet in pets:
        if normalize_pet(pet):
            normalized_count += 1
    print(f'规范化完成: {normalized_count} 个精灵家族被修改')
    print()

    # 3. 删除脏 form
    print('--- 步骤 2: 删除霹雳迪迪脏 form ---')
    removed = remove_dirty_form(pets)
    print()

    # 4. 保存
    if dry_run:
        print('--- DRY-RUN 模式: 不写入文件 ---')
    else:
        print('--- 步骤 3: 保存文件 ---')
        with open(PETS_JSON_PATH, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        print(f'已保存到 {PETS_JSON_PATH}')
    print()

    # 5. 验证
    print('--- 步骤 4: 验证 ---')
    import re
    zwsp = re.compile(r'[\u200b\u200c\u200d\u2060\ufeff]')
    remaining_issues = 0
    for pet in pets:
        if zwsp.search(pet.get('name', '')):
            print(f'  [警告] pet_id={pet.get("id")} name 仍含零宽字符: {repr(pet.get("name"))}')
            remaining_issues += 1
        for form in pet.get('forms', []):
            for field in ('pet_name', 'form_name', 'description'):
                val = form.get(field, '') or ''
                if zwsp.search(val):
                    print(f'  [警告] pet_id={pet.get("id")} form_id={form.get("id")} {field} 仍含零宽字符')
                    remaining_issues += 1
    if remaining_issues == 0:
        print('  全部清理完成，无残留零宽字符')
    else:
        print(f'  仍有 {remaining_issues} 处零宽字符残留')
    print()

    # 验证霹雳迪迪
    for pet in pets:
        if pet.get('id') == DIRTY_PET_ID:
            forms = pet.get('forms', [])
            print(f'  霹雳迪迪（pet_id={DIRTY_PET_ID}）当前 form 数量: {len(forms)}')
            for f in forms:
                trait = f.get('trait')
                trait_name = trait.get('name') if trait else 'NULL'
                print(f'    form_id={f.get("id")} pet_name={repr(f.get("pet_name"))} '
                      f'trait={trait_name} skills={len(f.get("skills", []))}')


if __name__ == '__main__':
    main()
