"""一次性修复脚本：修正"相位移动"(id=7070290) category 从 physical 改为 defense。

修复原因（2026-07-28）：
该技能描述为"减伤50%...应对攻击...传动1"，是防御技能而非物攻技能。
原数据 category=physical 导致：
1. 被 _validateSkill 校验（物攻技能必须有威力）
2. power=null 被加载为 0，触发"技能原始威力必须大于0"异常

修复后 category=defense，防御技能不校验 power，与"掩护"等防御技能一致。
"""
import json

SKILLS_PATH = 'assets/seed_data/skills.json'

with open(SKILLS_PATH, encoding='utf-8') as f:
    data = json.load(f)

fixed = False
for skill in data['skills']:
    if skill.get('id') == 7070290:
        old_cat = skill['category']
        skill['category'] = 'defense'
        print(f'Fixed: {skill["name"]} (id={skill["id"]}) category: {old_cat} -> defense')
        fixed = True
        break

if not fixed:
    print('ERROR: skill 7070290 not found!')
    exit(1)

with open(SKILLS_PATH, 'w', encoding='utf-8') as f:
    json.dump(data, f, ensure_ascii=False, indent=2)

print('Done')
