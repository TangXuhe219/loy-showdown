"""查询 28 个问题技能的元数据，用于定位图标原始来源。

输出每个技能的：
- name: 技能名
- game_skill_id: 游戏内技能 ID（pak-public-kit 中可能按此命名）
- skill_uid: 内容哈希（数据库主键之一）
- icon_url: Bwiki 原始图标 URL（如有，可直接下载）
- icon_local_path: 本地路径
- bwiki_link: Bwiki 技能页面 URL（用于抓取图标）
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
q = ','.join('?' * len(NAMES))
cur.execute(
    f'SELECT name, game_skill_id, skill_uid, icon_url, icon_local_path '
    f'FROM skills WHERE name IN ({q}) ORDER BY name',
    NAMES,
)
rows = cur.fetchall()
conn.close()

print(f'找到 {len(rows)} / {len(NAMES)} 个技能\n')
print(f'{"name":<10}{"game_skill_id":<14}{"skill_uid":<20}{"icon_url":<80}{"icon_local_path"}')
print('-' * 180)
for r in rows:
    name, gid, uid, url, local = r
    print(f'{str(name or ""):<10}{str(gid or ""):<14}{str(uid or ""):<20}{str(url or ""):<80}{str(local or "")}')

# 检查缺失的技能名
found = {r[0] for r in rows}
missing = [n for n in NAMES if n not in found]
if missing:
    print(f'\n[WARN] 数据库中未找到的技能: {missing}')
