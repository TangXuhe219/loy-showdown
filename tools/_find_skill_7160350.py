"""精确定位 7160350：
- 在 SkillIconIndex.json 找其图标信息
- 在 PetSkillIndex.json 的 entries 中找哪些精灵学了这个技能
- 在 PetSkillIndex.json 的 skills 字段中找技能名
- 列出 moves.json 中所有缺失的 7XXXXX ID（即 SkillIconIndex 有但 moves.json 没有的）
"""
import json
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8')

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / 'temp_references' / 'github_references' / 'pak-public-kit' / 'output' / 'data'

# ── SkillIconIndex.json 中找 7160350 ──
print('=== SkillIconIndex.json 中 7160350 的完整信息 ===')
with open(DATA_DIR / 'SkillIconIndex.json', encoding='utf-8') as f:
    skill_icons = json.load(f)
print(f'SkillIconIndex 类型: {type(skill_icons).__name__}, 共 {len(skill_icons)} 条')
# 找 7160350
target = None
for item in skill_icons:
    if item.get('id') == 7160350:
        target = item
        break
if target:
    print(f'找到 7160350:')
    print(json.dumps(target, ensure_ascii=False, indent=2))

# ── PetSkillIndex.json 的 skills 字段中找 7160350 ──
print('\n=== PetSkillIndex.json 中 skills 字段结构 ===')
with open(DATA_DIR / 'PetSkillIndex.json', encoding='utf-8') as f:
    pet_skill_idx = json.load(f)
print(f'顶层 keys: {list(pet_skill_idx.keys())}')

skills_field = pet_skill_idx.get('skills', [])
print(f'skills 字段类型: {type(skills_field).__name__}, 共 {len(skills_field)} 条')
if skills_field:
    print(f'第 1 条样例:')
    print(json.dumps(skills_field[0], ensure_ascii=False, indent=2)[:1500])

# 在 skills 中找 7160350
print('\n--- 在 PetSkillIndex.skills 中找 7160350 ---')
target_skill = None
for sk in skills_field:
    if sk.get('id') == 7160350:
        target_skill = sk
        break
if target_skill:
    print(json.dumps(target_skill, ensure_ascii=False, indent=2))
else:
    print('未找到 7160350')
    # 看 skills 字段里 ID 的范围
    ids = [sk.get('id') for sk in skills_field if isinstance(sk.get('id'), int)]
    if ids:
        print(f'skills 字段中 ID 范围: {min(ids)} ~ {max(ids)}')
        # 7 开头的 ID
        ids_7 = sorted([i for i in ids if 7000000 <= i <= 7999999])
        print(f'7 开头 ID 数量: {len(ids_7)}')
        if ids_7:
            print(f'最小 5 个 7 开头 ID: {ids_7[:5]}')
            print(f'最大 5 个 7 开头 ID: {ids_7[-5:]}')

# ── 在 PetSkillIndex.entries 中找哪些精灵学了 7160350 ──
print('\n=== PetSkillIndex.entries 中哪些精灵学了 7160350 ===')
entries = pet_skill_idx.get('entries', [])
print(f'entries 共 {len(entries)} 条')
print(f'第 1 条样例:')
print(json.dumps(entries[0], ensure_ascii=False, indent=2)[:800])

pets_with_target = []
for entry in entries:
    all_ids = set()
    for k in ['move_pool_ids', 'move_stone_ids', 'legacy_move_ids']:
        v = entry.get(k, [])
        if isinstance(v, list):
            all_ids.update(v)
    if 7160350 in all_ids:
        pets_with_target.append(entry)
print(f'\n含 7160350 的精灵共 {len(pets_with_target)} 个:')
for e in pets_with_target[:20]:
    pet_id = e.get('pet_id')
    # 找精灵中文名
    with open(DATA_DIR / 'Pets.json', encoding='utf-8') as f:
        pets = json.load(f)
    pet_name = '?'
    for p in pets:
        if p.get('id') == pet_id:
            pet_name = p.get('localized', {}).get('zh', {}).get('name', '?')
            break
    # 标识 7160350 在哪个字段
    loc = []
    for k in ['move_pool_ids', 'move_stone_ids', 'legacy_move_ids']:
        if 7160350 in (e.get(k) or []):
            loc.append(k)
    print(f'  pet_id={pet_id} ({pet_name}), 7160350 在 {loc}')

# ── 找出 SkillIconIndex 有但 moves.json 没有的 7 开头技能 ID ──
print('\n=== SkillIconIndex 有但 moves.json 没有的 7 开头技能 ===')
with open(DATA_DIR / 'moves.json', encoding='utf-8') as f:
    moves = json.load(f)
move_ids = set(mv.get('id') for mv in moves if isinstance(mv.get('id'), int))
icon_ids = set(item.get('id') for item in skill_icons if isinstance(item.get('id'), int))

missing_in_moves = sorted(icon_ids - move_ids)
print(f'moves.json 共 {len(move_ids)} 个 ID')
print(f'SkillIconIndex 共 {len(icon_ids)} 个 ID')
print(f'SkillIconIndex 有但 moves.json 缺失的 ID 共 {len(missing_in_moves)} 个:')
for mid in missing_in_moves[:50]:
    print(f'  {mid}')
if len(missing_in_moves) > 50:
    print(f'  ... 还有 {len(missing_in_moves) - 50} 个')
