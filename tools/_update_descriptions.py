"""更新数据库中4个实体的描述（用户确认 2026-07-26 v49）。

更新内容：
1. 攻击印记（term_glossaries.desc_1018）：
   - 旧：持有此印记的精灵受到的攻击伤害提升
   - 新：印记效果，全技能威力+10%

2. 契约的形状（traits.trait_uid=c463526ce7bac5ac）：
   - 旧：根据捕捉所用的咕噜球，入场时获得不同效果。
   - 新：补充13种咕噜球的完整效果

3. 稀兽花宝（traits.trait_uid=22b2843f945e00b9）：
   - 旧：根据自己的血脉，入场时获得不同效果。
   - 新：补充18种血脉的完整效果

4. 折射（skills.skill_uid=a5a4afb0e0415eaa）：
   - 旧：造成魔伤，携带其他系别技能会给本技能带来不同效果。
   - 新：补充17种系别的追加效果

同步范围：seed 数据库 + runtime 数据库
"""
import sqlite3
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEED_DB = ROOT / '.dev_data' / 'loy_showdown.sqlite'
RUNTIME_DB = Path.home() / 'AppData' / 'Roaming' / 'com.loyshowdown' / 'Loy Showdown' / 'loy_showdown.sqlite'

# ── 新描述内容 ──

# 1. 攻击印记描述
ATTACK_MARK_DESC = (
    '<desc_id=1018>攻击印记</>：印记效果，持有此印记的精灵全技能威力+10%。'
    '常驻全队，由特定技能或特性施加。'
)

# 2. 契约的形状特性描述（13种咕噜球效果）
CONTRACT_SHAPE_DESC = (
    '根据捕捉所用的咕噜球，入场时获得不同效果：\n'
    '普通球：攻防速+5%；\n'
    '高级球：攻防速+10%；\n'
    '国王球：攻防速+15%；\n'
    '美妙球：降低对手30%双攻，自身技能威力提升20；\n'
    '调温球：对手获得4层灼烧，1层冻结；\n'
    '光合球：入场恢复9%生命且增加40%魔攻；\n'
    '网兜球：能耗-1，连击数+1；\n'
    '绝缘球：入场提升50点速度，对手获得1层中毒；\n'
    '淘沙球：对手速度-40，物防降低40%，连击数-2；\n'
    '变幻球：增加自身30%双防，对手获得1层星陨；\n'
    '暗星球：获得30%吸血，扣除对面1点能量；\n'
    '好战球：降低对手40%魔防，增加自身40%物攻；\n'
    '捕光球/织梦棱镜球：无效果；\n'
    '棱镜球：其他球种随机一种并且阉割一半效果。'
)

# 3. 稀兽花宝特性描述（18种血脉效果）
RARE_BEAST_DESC = (
    '根据自己的血脉，入场时获得不同效果：\n'
    '电：自身+100点速度；\n'
    '光：自身+80%魔攻；\n'
    '冰：敌方获得2层冰冻；\n'
    '普：自身技能威力+40；\n'
    '虫：敌方-80%物防；\n'
    '翼：自身+3连击；\n'
    '幽：扣除敌方2能量；\n'
    '草：回复自身20%生命；\n'
    '水：自身技能能耗-2；\n'
    '萌：敌方-60%双攻；\n'
    '龙：敌方-80%魔防；\n'
    '毒：敌方获得2层中毒；\n'
    '地：敌方-60速，-3层连击；\n'
    '幻：敌方获得2层星陨；\n'
    '恶：自身+50%吸血；\n'
    '机：自动+60%双防；\n'
    '火：敌方获得6层灼烧；\n'
    '武：自身+80%物攻。'
)

# 4. 折射技能描述（17种系别追加效果）
REFRACTION_DESC = (
    '造成魔伤，携带其他系别技能会给本技能带来不同效果。\n'
    '本技能光属性不附加效果，据其他系别技能追加效果：\n'
    '光系：30%魔攻；\n'
    '水系：全技能减少1点能耗；\n'
    '电系：+20速度；\n'
    '草系：恢复15%生命值；\n'
    '火系：4层灼烧（对手）；\n'
    '普通系：+10技能威力；\n'
    '幻系：1层星陨（对手）；\n'
    '恶系：+30%吸血；\n'
    '冰系：2层冻结（对手）；\n'
    '翼系：连击+1；\n'
    '武系：+30%物攻；\n'
    '虫系：-40%物防（对手）；\n'
    '龙系：-40%魔防（对手）；\n'
    '幽系：-2点能量（对手）；\n'
    '机械系：+30%物防；\n'
    '萌系：-30%双攻（对手）；\n'
    '毒系：2层中毒（对手）；\n'
    '地系：速度-40，连击-2（对手）。'
)


def update_database(db_path: Path, logger):
    """更新单个数据库文件。"""
    if not db_path.exists():
        logger(f'  数据库不存在，跳过: {db_path}')
        return False

    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    now = int(time.time())
    updated_count = 0

    try:
        # 1. 更新攻击印记（term_glossaries）
        cur.execute(
            "UPDATE term_glossaries SET description = ?, updated_at = ? "
            "WHERE uid = 'desc_1018'",
            (ATTACK_MARK_DESC, now)
        )
        if cur.rowcount > 0:
            logger(f'  ✓ 攻击印记（desc_1018）描述已更新，影响 {cur.rowcount} 行')
            updated_count += cur.rowcount
        else:
            logger(f'  ✗ 攻击印记（desc_1018）未找到记录')

        # 2. 更新契约的形状（traits）
        cur.execute(
            "UPDATE traits SET description = ? WHERE trait_uid = 'c463526ce7bac5ac'",
            (CONTRACT_SHAPE_DESC,)
        )
        if cur.rowcount > 0:
            logger(f'  ✓ 契约的形状特性描述已更新，影响 {cur.rowcount} 行')
            updated_count += cur.rowcount
        else:
            logger(f'  ✗ 契约的形状特性未找到记录')

        # 3. 更新稀兽花宝（traits）
        cur.execute(
            "UPDATE traits SET description = ? WHERE trait_uid = '22b2843f945e00b9'",
            (RARE_BEAST_DESC,)
        )
        if cur.rowcount > 0:
            logger(f'  ✓ 稀兽花宝特性描述已更新，影响 {cur.rowcount} 行')
            updated_count += cur.rowcount
        else:
            logger(f'  ✗ 稀兽花宝特性未找到记录')

        # 4. 更新折射技能（skills）
        cur.execute(
            "UPDATE skills SET description = ? WHERE skill_uid = 'a5a4afb0e0415eaa'",
            (REFRACTION_DESC,)
        )
        if cur.rowcount > 0:
            logger(f'  ✓ 折射技能描述已更新，影响 {cur.rowcount} 行')
            updated_count += cur.rowcount
        else:
            logger(f'  ✗ 折射技能未找到记录')

        conn.commit()
        conn.close()
        return updated_count > 0

    except Exception as e:
        conn.rollback()
        conn.close()
        logger(f'  ✗ 更新失败: {e}')
        return False


def verify_database(db_path: Path, logger):
    """验证更新后的描述。"""
    if not db_path.exists():
        return

    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

    logger('\n  --- 验证更新结果 ---')

    cur.execute(
        "SELECT uid, term, description FROM term_glossaries WHERE uid = 'desc_1018'"
    )
    row = cur.fetchone()
    if row:
        logger(f'  攻击印记: {row[2][:80]}...')

    cur.execute(
        "SELECT trait_uid, trait_name, description FROM traits "
        "WHERE trait_uid = 'c463526ce7bac5ac'"
    )
    row = cur.fetchone()
    if row:
        logger(f'  契约的形状: {row[2][:80]}...')

    cur.execute(
        "SELECT trait_uid, trait_name, description FROM traits "
        "WHERE trait_uid = '22b2843f945e00b9'"
    )
    row = cur.fetchone()
    if row:
        logger(f'  稀兽花宝: {row[2][:80]}...')

    cur.execute(
        "SELECT skill_uid, name, description FROM skills "
        "WHERE skill_uid = 'a5a4afb0e0415eaa'"
    )
    row = cur.fetchone()
    if row:
        logger(f'  折射: {row[2][:80]}...')

    conn.close()


def main():
    print('=' * 70)
    print('更新数据库描述（攻击印记 / 契约的形状 / 稀兽花宝 / 折射）')
    print('=' * 70)

    print('\n[1] 更新 seed 数据库:')
    print(f'  路径: {SEED_DB}')
    if update_database(SEED_DB, print):
        verify_database(SEED_DB, print)

    print('\n[2] 更新 runtime 数据库:')
    print(f'  路径: {RUNTIME_DB}')
    if update_database(RUNTIME_DB, print):
        verify_database(RUNTIME_DB, print)

    print('\n' + '=' * 70)
    print('更新完成。请 hot restart 应用查看效果。')
    print('=' * 70)


if __name__ == '__main__':
    main()
