"""修正虫蛊（gameSkillId=7130330）的 power_value 和 power_type。

根因：数据导入时遗漏了该技能的 power_value，导致 category=physical 但 power_value=null。
引擎走 calculateDamage 时 basePowerZone = 0 + 0 = 0 → 抛"基础威力区必须大于 0"。

修正：参考同名技能 7130280（magical 版，power_value=100），
7130330（physical 版）的 power_value 同样应为 100（用户确认 2026-07-31）。

注意：若未来重新导入数据包，此修正可能被覆盖。
若数据包源数据（SKILL_CONF.json）也有此遗漏，需在导入器层面补全。
"""
import sqlite3
import shutil
from pathlib import Path
from datetime import datetime

DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'
BACKUP_DIR = Path(__file__).resolve().parent.parent / 'tools' / 'backups'

TARGET_GAME_SKILL_ID = 7130330
EXPECTED_POWER_VALUE = 100
EXPECTED_POWER_TYPE = 'fixed'


def main():
    if not DB_PATH.exists():
        print(f'❌ 数据库不存在: {DB_PATH}')
        return

    # ── 1. 备份 ──
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    backup_path = BACKUP_DIR / f'loy_showdown_{timestamp}_pre_chong_gu_fix.sqlite'
    shutil.copy2(DB_PATH, backup_path)
    print(f'✅ 已备份: {backup_path.name}')

    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    try:
        # ── 2. 修正前确认 ──
        cur.execute(
            'SELECT game_skill_id, skill_uid, name, type, category, '
            'power_type, power_value, description '
            'FROM skills WHERE game_skill_id = ?',
            (TARGET_GAME_SKILL_ID,))
        row = cur.fetchone()
        if row is None:
            print(f'❌ 未找到 gameSkillId={TARGET_GAME_SKILL_ID} 的技能')
            return

        before = dict(row)
        print(f'\n── 修正前 ──')
        print(f'  name: {before["name"]}')
        print(f'  game_skill_id: {before["game_skill_id"]}')
        print(f'  category: {before["category"]}')
        print(f'  power_type: {before["power_type"]!r}')
        print(f'  power_value: {before["power_value"]!r}')
        print(f'  description: {before["description"]}')

        # 校验修正前确实是脏数据
        if before['power_value'] is not None:
            print(f'\n⚠️  power_value 已为 {before["power_value"]}，无需修正')
            return

        # ── 3. 执行修正 ──
        cur.execute(
            'UPDATE skills SET power_value = ?, power_type = ? '
            'WHERE game_skill_id = ?',
            (EXPECTED_POWER_VALUE, EXPECTED_POWER_TYPE, TARGET_GAME_SKILL_ID))
        affected = cur.rowcount
        conn.commit()
        print(f'\n✅ 已修正 {affected} 行')

        # ── 4. 修正后确认 ──
        cur.execute(
            'SELECT game_skill_id, name, category, power_type, power_value '
            'FROM skills WHERE game_skill_id = ?',
            (TARGET_GAME_SKILL_ID,))
        after = dict(cur.fetchone())
        print(f'\n── 修正后 ──')
        print(f'  name: {after["name"]}')
        print(f'  game_skill_id: {after["game_skill_id"]}')
        print(f'  category: {after["category"]}')
        print(f'  power_type: {after["power_type"]!r}')
        print(f'  power_value: {after["power_value"]!r}')

        # ── 5. 交叉验证：与同名 7130280 对比 ──
        cur.execute(
            'SELECT game_skill_id, name, category, power_type, power_value '
            'FROM skills WHERE game_skill_id = 7130280')
        ref = dict(cur.fetchone())
        print(f'\n── 参照（同名 magical 版）──')
        print(f'  name: {ref["name"]}')
        print(f'  game_skill_id: {ref["game_skill_id"]}')
        print(f'  category: {ref["category"]}')
        print(f'  power_type: {ref["power_type"]!r}')
        print(f'  power_value: {ref["power_value"]!r}')

        print(f'\n✅ 修正完成。power_value={after["power_value"]} '
              f'(参照值={ref["power_value"]})')

    finally:
        conn.close()


if __name__ == '__main__':
    main()
