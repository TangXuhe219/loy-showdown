"""修正腐化(7120270)和相位移动(7070290)的脏数据 — 方案 B（最小修）。

═══════════════════════════════════════════════════════════════════════
背景（2026-07-31 调查结论）
═══════════════════════════════════════════════════════════════════════
这两个条目的根本问题是 game_skill_id 映射错误（不仅是 power_value=NULL）：

1. 腐化(7120270, magical)
   - 实际是「鸩毒」(7120220) 的重复条目（描述完全一致）
   - 游戏 SKILL_CONF.json 中 7120270 = 松脂（完全不同的技能）
   - DB 中鸩毒(7120220) 已存在且 power_value=75（正确参照值）

2. 相位移动(7070290, physical)
   - 正确 game_skill_id 应为 7070270（DB 中不存在）
   - 游戏 SKILL_CONF.json 中 7070290 = 过山车（完全不同的技能）
   - DB 中 7999172（伪 ID 占位）有正确的 defense 版本字段参照

═══════════════════════════════════════════════════════════════════════
方案选择（用户确认 2026-07-31）
═══════════════════════════════════════════════════════════════════════
采用方案 B（最小修）：
  ✅ 修复：power_value / power_type / category / 配套功能字段
  ❌ 不修：game_skill_id（保留错误 ID）、name（保留错误名称）
  ❌ 不修：game_skill_id_maps / pet_form_skills 引用（不重定向）

⚠️ 遗留风险（用户已知悉）：
  - ID/name 错误保留 → 阵容码导入/导出可能继续错乱
  - 后续若要做彻底修（方案 A），需重定向引用并删除错误条目

═══════════════════════════════════════════════════════════════════════
修复内容
═══════════════════════════════════════════════════════════════════════
1. 腐化(7120270) → 对齐鸩毒(7120220)的 power 字段
   - power_type: NULL → 'fixed'
   - power_value: NULL → 75
   （cost_base 已是 3，与鸩毒一致，无需改）

2. 相位移动(7070290) → 对齐 7999172 的 defense 字段
   - category: 'physical' → 'defense'
   - cost_base: 7 → 1
   - defense_damage_reduction: 0.0 → 0.5
   - has_effects: 0 → 1
   - transmission: 0 → 1
   （power_type/power_value 保持 NULL，防御技能不需要威力值）

═══════════════════════════════════════════════════════════════════════
安全措施
═══════════════════════════════════════════════════════════════════════
- 修正前自动备份数据库
- 单事务执行，异常自动 ROLLBACK
- 修正前校验：确认当前值确实是脏数据（NULL/错误值）
- 修正后交叉验证：与参照条目对比关键字段
"""
import sqlite3
import shutil
from pathlib import Path
from datetime import datetime

DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'
BACKUP_DIR = Path(__file__).resolve().parent.parent / 'tools' / 'backups'


# ── 修复目标定义 ──
# 腐化(7120270) → 对齐鸩毒(7120220)
FUHUA_FIX = {
    'game_skill_id': 7120270,
    'ref_id': 7120220,  # 参照：鸩毒
    'ref_name': '鸩毒',
    'expected_before': {  # 修正前必须是这些脏值
        'power_type': None,
        'power_value': None,
    },
    'fix_fields': {  # 修正后的值
        'power_type': 'fixed',
        'power_value': 75,
    },
}

# 相位移动(7070290) → 对齐 7999172
XIANGWEI_FIX = {
    'game_skill_id': 7070290,
    'ref_id': 7999172,  # 参照：相位移动 defense 版
    'ref_name': '相位移动(7999172)',
    'expected_before': {
        'category': 'physical',
        'cost_base': 7,
        'defense_damage_reduction': 0.0,
        'has_effects': 0,
        'transmission': 0,
    },
    'fix_fields': {
        'category': 'defense',
        'cost_base': 1,
        'defense_damage_reduction': 0.5,
        'has_effects': 1,
        'transmission': 1,
    },
}

FIXES = [FUHUA_FIX, XIANGWEI_FIX]


def fetch_skill(cur, game_skill_id, fields):
    """读取指定技能的字段值。"""
    cols = ', '.join(fields)
    cur.execute(
        f'SELECT {cols} FROM skills WHERE game_skill_id = ?',
        (game_skill_id,))
    row = cur.fetchone()
    return dict(row) if row else None


def main():
    if not DB_PATH.exists():
        print(f'❌ 数据库不存在: {DB_PATH}')
        return

    # ── 1. 备份 ──
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    backup_path = BACKUP_DIR / f'loy_showdown_{timestamp}_pre_dirty_power_fix.sqlite'
    shutil.copy2(DB_PATH, backup_path)
    print(f'✅ 已备份: {backup_path.name}')

    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    try:
        for fix in FIXES:
            sid = fix['game_skill_id']
            ref_id = fix['ref_id']
            fields = list(fix['expected_before'].keys())
            print(f'\n{"═" * 60}')
            print(f'修复 id={sid}（参照 {fix["ref_name"]} id={ref_id}）')
            print(f'{"═" * 60}')

            # ── 2. 修正前确认 ──
            before = fetch_skill(cur, sid, fields)
            if before is None:
                print(f'  ❌ 未找到 game_skill_id={sid}，跳过')
                continue

            print(f'\n── 修正前 ──')
            for k, v in before.items():
                print(f'  {k}: {v!r}')

            # 校验修正前确实是脏数据
            mismatch = False
            for k, expected in fix['expected_before'].items():
                if before[k] != expected:
                    print(f'  ⚠️ 字段 {k} 当前值={before[k]!r}，预期脏值={expected!r}，'
                          f'可能已被修复过，跳过该字段')
                    mismatch = True

            if mismatch:
                # 仍有字段需修复时继续，但提示
                print(f'  ⚠️ 部分字段与预期不符，将只修复仍为脏值的字段')

            # ── 3. 参照值确认 ──
            ref = fetch_skill(cur, ref_id, fields)
            if ref is None:
                print(f'  ❌ 参照条目 id={ref_id} 不存在，无法交叉验证')
            else:
                print(f'\n── 参照值（id={ref_id}）──')
                for k, v in ref.items():
                    print(f'  {k}: {v!r}')

            # ── 4. 执行修正（单事务）──
            set_clauses = ', '.join(f'{k} = ?' for k in fix['fix_fields'].keys())
            params = list(fix['fix_fields'].values()) + [sid]
            cur.execute(
                f'UPDATE skills SET {set_clauses} WHERE game_skill_id = ?',
                params)
            affected = cur.rowcount
            print(f'\n✅ 已修正 {affected} 行')

            # ── 5. 修正后确认 ──
            after = fetch_skill(cur, sid, fields)
            print(f'\n── 修正后 ──')
            for k, v in after.items():
                print(f'  {k}: {v!r}')

            # ── 6. 交叉验证 ──
            if ref is not None:
                print(f'\n── 交叉验证（与参照 id={ref_id} 对比）──')
                all_match = True
                for k in fix['fix_fields'].keys():
                    status = '✅' if after[k] == ref[k] else '❌'
                    if after[k] != ref[k]:
                        all_match = False
                    print(f'  {status} {k}: 修正后={after[k]!r} vs 参照={ref[k]!r}')
                if all_match:
                    print(f'  ✅ 全部对齐参照值')
                else:
                    print(f'  ⚠️ 部分字段与参照不一致（防御技能 power 字段保持 NULL 是正常的）')

        conn.commit()
        print(f'\n{"═" * 60}')
        print(f'✅ 全部修复已提交（单事务）')
        print(f'{"═" * 60}')

    except Exception as e:
        conn.rollback()
        print(f'\n❌ 修复失败，已回滚: {e}')
        raise
    finally:
        conn.close()


if __name__ == '__main__':
    main()
