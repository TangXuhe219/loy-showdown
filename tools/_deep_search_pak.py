"""深度搜索 pak-public-kit 全目录，查找 28 个技能的图标。

pak-public-kit 中的图标可能存在多个位置：
- SkillIcon 目录（按 game_skill_id 命名）
- 其他 Atlas 目录
- BuffIcon / XueMai 等图集

搜索策略：
1. 按 game_skill_id 完整匹配
2. 按 game_skill_id 去掉前缀匹配（如 7001090 -> 001090）
3. 按 skill_uid 匹配
4. 在所有 .webp/.png 文件名中搜索
"""
import sqlite3
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'

NAMES = [
    '暗箱操作', '超维投射', '超新星馈赠', '持续高温', '虫击', '导电撞击',
    '防反', '肥皂泡', '复写', '光之矛', '借用', '激怒', '快速移动', '雷暴',
    '泥浆铠甲', '取念', '闪光', '水刃', '偷袭', '无畏之心', '械斗', '血气',
    '虚假破产', '应激反应', '硬门', '远程访问', '增程电池', '折射',
]

conn = sqlite3.connect(DB_PATH)
cur = conn.cursor()
cur.execute('SELECT name, game_skill_id, skill_uid FROM skills')
id_map = {name: (gid, uid) for name, gid, uid in cur.fetchall()}
conn.close()

pak_root = (
    PROJECT_ROOT
    / 'temp_references'
    / 'github_references'
    / 'pak-public-kit'
    / 'output'
    / 'assets'
    / 'webp'
)

print(f'pak-public-kit webp 根目录: {pak_root}')
total_files = sum(1 for _ in pak_root.rglob('*') if _.is_file() and _.suffix in ('.webp', '.png'))
print(f'总图片文件数: {total_files}')

# 建立文件名索引
all_files = {}
for p in pak_root.rglob('*'):
    if p.is_file() and p.suffix in ('.webp', '.png'):
        all_files[p.stem] = p

print(f'文件名索引: {len(all_files)} 个')

# 搜索每个技能
print('\n=== 按 game_skill_id 搜索 ===')
for name in NAMES:
    gid, uid = id_map.get(name, (None, None))
    if gid is None:
        continue
    gid_str = str(gid)
    # 完整匹配
    if gid_str in all_files:
        print(f'  [完整匹配] {name} ({gid_str}): {all_files[gid_str].relative_to(pak_root)}')
        continue
    # 去掉首位（如 7001090 -> 001090）
    alt = gid_str[1:]
    if alt in all_files:
        print(f'  [去首位匹配] {name} ({gid_str} -> {alt}): {all_files[alt].relative_to(pak_root)}')
        continue
    # 去掉前两位（如 7001090 -> 01090）
    alt2 = gid_str[2:]
    if alt2 in all_files:
        print(f'  [去前两位匹配] {name} ({gid_str} -> {alt2}): {all_files[alt2].relative_to(pak_root)}')
        continue

# 列出 pak-public-kit 中所有包含 "Skill" 的目录
print('\n=== 包含 Skill 的目录 ===')
for d in pak_root.rglob('*'):
    if d.is_dir() and 'skill' in d.name.lower():
        file_count = sum(1 for _ in d.iterdir() if _.is_file())
        print(f'  {d.relative_to(pak_root)} ({file_count} 个文件)')

# 列出 SkillIcon 目录中所有以 7 开头的文件名
skill_icon_dir = pak_root / 'Game' / 'NewRoco' / 'Modules' / 'System' / 'BattleUI' / 'Raw' / 'Atlas' / 'SkillIcon'
if skill_icon_dir.exists():
    seven_files = sorted([p.stem for p in skill_icon_dir.iterdir() if p.is_file() and p.stem.startswith('7')])
    print(f'\n=== SkillIcon 中以 7 开头的文件（{len(seven_files)} 个） ===')
    print(f'  {seven_files}')
