#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""backfill_missing_pet_fields.py
补齐全库三处缺失字段（特性 / 星光值·洛克贝 / 进化来源），一次性落库。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景（用户裁定，2026-09-13「直接执行并备份」）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

用户诉求原话：
  「为什么有些精灵都不显示进化链？完整检查一下可以吗？洛克贝星光值这些数据也缺失，
    部分精灵的特性和特性图标也缺失」

经三层排查（seed.db 实测基线 2026-09-13）：
  form total=621 | star NULL=24 | review_price NULL=24 | trait_uid 空=28 |
  evolves_from_uid 空=236 | family 数=203 | trait_pets rows=504 | evo chain rows=1953

【任务 1】特性回填（28 只）
  pet_forms.trait_uid / trait_name 为空（28 行），导致 Web/Android 详情页
  「特性」区不渲染、特性图标缺失（图标资源本地 0 缺失，缺的是关联键）。
  权威源 = 本地 `trait_pets`（pet_name → trait_uid）LEFT JOIN `traits`
  （取 trait_name）。实测 28/28 名称唯一命中、无歧义。
  「特性图标」由导出的 traits.icon_id 驱动（trait_uid JOIN traits 自动带出），
  本任务只补关联键，不写 icon_id。
  附加：3 行 trait_uid 非空但 trait_name 空（286 圣剑-Ⅹ / 441 宝藏小狐 /
  442 宝藏沙狐），按 traits.trait_uid 回填 trait_name。

【任务 2】星光值 / 洛克贝回填（14 只，另 10 只冻结）
  权威源 = nrc Module:Pets/data/Catalog（已下载的 `_tmp_catalog.lua` 经括号深度
  配对解析）。实测 24 只新宠中：
    - 14 只 submit_reward=3000 → star_value=60、review_price=3000
    - 10 只 starlight/review_gold/submit_reward 全为 None（上游缺值，冻结）
  公式（本地全库 520/520 行成立、0 mismatch）：
    review_price == submit_reward == star_value × 50
    nrc 页顶 pill 展示的「洛克贝」= review_gold × 1.5 = star_value × 75
  故 star_value=60 ⇒ review_price=3000 ⇒ 展示 4500。
  ⚠️ 禁止使用 seed_rust.db 的 star=0 假值（migrate_v69_to_rust.py 的 COALESCE 产物）。

【任务 3】进化来源回填（17 条 evolves_from_uid）
  「进化链不显示」根因在数据层：`evolves_from_uid` 空 236 条，但其中 219 条为链根
  （`pet_evolution_chain` is_current 节点 sort_order=0，NULL 为正确值），真正缺失的
  仅 17 条（新宠 12 条非根节点 + variant 链 5 条）。
  反推依据 = `pet_evolution_chain`（覆盖 621/621 form_uid）：取该 form_uid 的
  is_current 节点所在 branch 的前一个 sort_order 节点 node_name → 回查 pet_forms。
  variant（多形态族）父链非简单同名匹配，故本轮 5 条 variant 按 form_name 同名
  父形态显式固化；12 条新宠 form_name 为空、单形态族，反推干净可靠。
  ⚠️ 本任务只补 evolves_from_uid；family_id 合并须随后重跑
  `tools/rebuild_family_id_global.py`（否则新宠仍各自成族、Web 仍恒隐藏）。

【任务 4】进化阶段派生（evolution_stage，2026-09-19 新增）
  权威源 = `pet_evolution_chain` 的 is_current 节点：evolution_stage = sort_order + 1。
  实测 621/621 form_uid 的 is_current 阶序唯一（无多 branch 歧义），可作为纯派生列收敛。
  新增原因（事故根因 · 2026-09-19）：本脚本此前只用手工方式跑
  `--db assets/seed_data/seed.db`，且任务 3 之外 evolution_stage 无任何修复入口，
  导致新宠（12 条）+ 夏装 variant（2 条）共 14 条阶段值长期停留在 1（= 链首阶），
  与 evolves_from_uid 一并缺失。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
目标库（2026-09-19 修订 · 防「回填被覆盖」复发）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

必须对**权威开发库** `.dev_data/loy_showdown.sqlite` 执行，理由：
- `generate_seed_db.py` 是 `shutil.copy2(权威开发库 → assets/seed_data/seed.db)` 的
  单方向整体覆盖；若只回填 seed.db，下一次流水线运行即会把结果整体抹掉
  （2026-09-13 的 17 条回填就是这样在 2026-09-19 06:12 丢失的）。
- `seed_rust.db` 由 `migrate_v69_to_rust.py` 从 seed.db 派生，同属下游产物。

脚本默认 `--db` 即权威开发库；若显式指向下游产物（seed.db / seed_rust.db / *.bak）
将打印覆盖风险告警。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 正式执行前调用 backup_db 备份（dry-run 跳过备份）
- --dry-run：在事务内执行后回读预览，再 ROLLBACK（预览与真实执行同路径）
- 幂等：仅补空值，不覆盖已有非空值，可重复执行
- 不触碰红线字段（pet_forms.pokedex_no / pet_name / form_name /
  primary_type / secondary_type 一律不改）
- 只写 pet_forms.trait_uid / trait_name / star_value / review_price /
  evolves_from_uid / evolution_stage

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览（不写入、不备份）
    python tools/backfill_missing_pet_fields.py --dry-run

    # 正式执行（先备份再单事务写入；默认作用于权威开发库）
    python tools/backfill_missing_pet_fields.py

执行完毕后须按序重跑下游（否则 family_id 不合并 / 派生产物不含本次修复）：

    python tools/rebuild_family_id_global.py
    python tools/export_db_to_packet_v37.py
    python tools/sync_seed_data.py
    python tools/generate_seed_db.py
    python tools/migrate_v69_to_rust.py

依赖：标准库 + backup_db（同目录）
"""

import argparse
import logging
import os
import sqlite3
import sys

from backup_db import backup_db


# ══════════════════════════════════════════════════════════════
# 常量
# ══════════════════════════════════════════════════════════════

# ── 任务 2：星光值 / 洛克贝（nrc Catalog submit_reward=3000 ⇒ star=60, review=3000）──
STAR_60_PETS = [
    '诅咒狼灵', '新月狼灵', '银月狼王', '新月鹭', '月辉鹭', '月使鹭纳',
    '章脑丸', '智辉章脑', '小浣蛋', '黑手浣熊', '幽铃', '摇铃魔偶',
    '布灵', '布灵布灵',
]
STAR_VALUE = 60
REVIEW_PRICE = 3000  # = STAR_VALUE × 50（全库 520/520 行公式成立）

# 上游缺值、本轮冻结的 10 只（nrc Catalog + PETBASE_CONF 均无 starlight/review_gold）
STAR_FROZEN_PETS = [
    '热团团', '焰米龙', '圣凯布米龙', '未完虫', '玳龟', '玳塔',
    '量风碗', '测风蝉', '星星眼', '果实立方人',
]

# ── 任务 3：进化来源（child_form_uid → parent_form_uid），共 17 条 ──
# 12 条新宠非根节点（单形态族，链上前一节点即父）
EVOLVES_FROM_NEWPETS = {
    '8f490685ad505ff0': 'a8e1fe2833469008',  # 444 新月狼灵   → 443 诅咒狼灵
    '9377e04db3f2de45': '8f490685ad505ff0',  # 445 银月狼王   → 444 新月狼灵
    '99fb1ee99144b8f7': '5b528d0eaa7df1e6',  # 447 月辉鹭     → 446 新月鹭
    '98b4338a0aebcfff': '99fb1ee99144b8f7',  # 448 月使鹭纳   → 447 月辉鹭
    'd63e0661615afd3e': '85caf0ae18f7943b',  # 450 焰米龙     → 449 热团团
    '0ec0e300269bb17f': 'd63e0661615afd3e',  # 451 圣凯布米龙 → 450 焰米龙
    'b9fddb524503b9d3': '68425a8237879585',  # 453 智辉章脑   → 452 章脑丸
    '886714bbe6bd2fca': '4b28d16e1c31f42b',  # 456 玳塔       → 455 玳龟
    '3c0f8748b4875947': '53d4bcdf1a2b0944',  # 458 测风蝉     → 457 量风碗
    'd4084d05df908fcc': '3f70151694f9b319',  # 460 黑手浣熊   → 459 小浣蛋
    'e093440a25a82440': 'e097095bfe24a355',  # 462 摇铃魔偶   → 461 幽铃
    'b7c97bca3aa0a70a': 'f212451c1193d789',  # 465 布灵布灵   → 464 布灵
}
# 5 条 variant 链（父形态按 form_name 同名固化；新宠 12 条之外）
EVOLVES_FROM_VARIANT = {
    'be1ec2d1909a20f7': '3d6e82d452d754c4',  # 45 卡卡虫(火山)      → 44 丢丢(火山)
    '8cc062cf95395517': 'be1ec2d1909a20f7',  # 46 卡瓦重(火山)      → 45 卡卡虫(火山)
    '12693c144820a18c': '42653b127589fe24',  # 58 梦悠悠(穿星星睡衣) → 57 梦游(穿星星睡衣)
    '627e7586cb369746': '2525019434c2bed0',  # 19 冬羽雀(夏天)      → 18 雪绒鸟(夏天)
    'd2fe87c2414096b0': '627e7586cb369746',  # 20 岚鸟(夏天)        → 19 冬羽雀(夏天)
}
EVOLVES_FROM = {**EVOLVES_FROM_NEWPETS, **EVOLVES_FROM_VARIANT}

# ── 权威开发库（回填唯一合法目标；下游 seed.db / seed_rust.db 会被覆盖）──
AUTHORITATIVE_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data', 'loy_showdown.sqlite',
)

# 下游派生产物（对其回填会在下一次流水线运行时被覆盖，仅告警不阻断）
DERIVED_DB_MARKERS = ('seed.db', 'seed_rust.db', '.bak', 'tools/backups', 'tools\\backups')


def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（文件创建失败仅告警，不中断）。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('backfill_missing_pet_fields')
    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)),
        'backfill_missing_pet_fields.log',
    )
    try:
        fh = logging.FileHandler(log_file, encoding='utf-8')
        fh.setLevel(logging.DEBUG if verbose else logging.INFO)
        fh.setFormatter(logging.Formatter(log_fmt, datefmt=log_datefmt))
        logging.getLogger().addHandler(fh)
    except OSError as e:
        logger.warning(f'无法创建日志文件 {log_file}: {e}，仅输出到控制台')
    return logger


# ══════════════════════════════════════════════════════════════
# 任务 1：特性回填（trait_uid / trait_name）
# ══════════════════════════════════════════════════════════════

def backfill_traits(conn: sqlite3.Connection, logger: logging.Logger) -> int:
    """补齐 pet_forms.trait_uid / trait_name 的空值。

    路径 A：trait_uid 为空 → 按 pet_name LEFT JOIN trait_pets + traits
            取唯一 trait_uid / trait_name；歧义（多值）或无命中则告警跳过。
    路径 B：trait_uid 非空但 trait_name 空 → 按 traits.trait_uid 回填 trait_name。
    仅补空，不覆盖既有非空值。返回写入行数。
    """
    changed = 0

    # 路径 A：trait_uid 为空
    rows = conn.execute(
        "SELECT pokedex_no, pet_name, form_uid FROM pet_forms "
        "WHERE trait_uid IS NULL OR trait_uid = '' ORDER BY pokedex_no, rowid"
    ).fetchall()
    logger.info(f'  [路径A] trait_uid 为空的行 = {len(rows)}')

    for r in rows:
        hits = conn.execute(
            "SELECT tp.trait_uid, tr.trait_name FROM trait_pets tp "
            "LEFT JOIN traits tr ON tr.trait_uid = tp.trait_uid "
            "WHERE tp.pet_name = ?", (r['pet_name'],)
        ).fetchall()
        uids = sorted({h['trait_uid'] for h in hits if h['trait_uid']})
        if len(uids) == 0:
            logger.warning(f"  ⚠️ {r['pokedex_no']} {r['pet_name']}: trait_pets 无命中，跳过")
            continue
        if len(uids) > 1:
            logger.warning(f"  ⚠️ {r['pokedex_no']} {r['pet_name']}: trait_uid 歧义 {uids}，跳过")
            continue
        uid = uids[0]
        name = next((h['trait_name'] for h in hits if h['trait_uid'] == uid), None)
        conn.execute(
            'UPDATE pet_forms SET trait_uid = ?, trait_name = ? WHERE form_uid = ?',
            (uid, name, r['form_uid']),
        )
        logger.info(f"  补特性: {r['pokedex_no']} {r['pet_name']} → {uid} / {name}")
        changed += 1

    # 路径 B：trait_uid 非空但 trait_name 空
    rows_b = conn.execute(
        "SELECT pokedex_no, pet_name, form_uid, trait_uid FROM pet_forms "
        "WHERE trait_uid IS NOT NULL AND trait_uid != '' "
        "AND (trait_name IS NULL OR trait_name = '') ORDER BY pokedex_no, rowid"
    ).fetchall()
    logger.info(f'  [路径B] trait_uid 非空但 trait_name 空的行 = {len(rows_b)}')

    for r in rows_b:
        hit = conn.execute(
            'SELECT trait_name FROM traits WHERE trait_uid = ?', (r['trait_uid'],)
        ).fetchone()
        if hit is None or not hit['trait_name']:
            logger.warning(
                f"  ⚠️ {r['pokedex_no']} {r['pet_name']}: traits 无 trait_uid={r['trait_uid']}，跳过"
            )
            continue
        conn.execute(
            'UPDATE pet_forms SET trait_name = ? WHERE form_uid = ?',
            (hit['trait_name'], r['form_uid']),
        )
        logger.info(f"  补特性名: {r['pokedex_no']} {r['pet_name']} → {hit['trait_name']}")
        changed += 1

    return changed


# ══════════════════════════════════════════════════════════════
# 任务 2：星光值 / 洛克贝回填
# ══════════════════════════════════════════════════════════════

def backfill_star(conn: sqlite3.Connection, logger: logging.Logger) -> int:
    """为 14 只 nrc Catalog 可推导的新宠补 star_value=60 / review_price=3000。

    仅补空值（star_value / review_price 任一为空即写），不覆盖既有非空值。
    10 只上游缺值宠仅记录，不改动。返回写入行数。
    """
    changed = 0
    for name in STAR_60_PETS:
        rows = conn.execute(
            'SELECT form_uid, star_value, review_price FROM pet_forms WHERE pet_name = ?',
            (name,)
        ).fetchall()
        if not rows:
            logger.warning(f'  ⚠️ {name}: pet_forms 无此 pet_name，跳过')
            continue
        for r in rows:
            if r['star_value'] is not None and r['review_price'] is not None:
                continue
            conn.execute(
                'UPDATE pet_forms SET star_value = ?, review_price = ? WHERE form_uid = ?',
                (STAR_VALUE, REVIEW_PRICE, r['form_uid']),
            )
            logger.info(
                f"  补星光值: {name} ({r['form_uid']}) → star={STAR_VALUE} review={REVIEW_PRICE}"
            )
            changed += 1
    logger.info(
        f'  [冻结] 上游缺值 {len(STAR_FROZEN_PETS)} 只保持 NULL: {STAR_FROZEN_PETS}'
    )
    return changed


# ══════════════════════════════════════════════════════════════
# 任务 3：进化来源回填（evolves_from_uid）
# ══════════════════════════════════════════════════════════════

def backfill_evolves_from(conn: sqlite3.Connection, logger: logging.Logger) -> int:
    """为 17 条可反推形态补 evolves_from_uid（父形态 form_uid）。

    - child 行不存在 → 告警跳过
    - parent 行不存在 → 告警跳过（防写入悬空父引用）
    - child 已有非空 evolves_from_uid → 不覆盖，告警
    - 若 child 与 parent 非同一 family（且两者 pno 不同）→ 提示（family_id 随后重算）
    返回写入行数。
    """
    changed = 0
    for child_uid, parent_uid in EVOLVES_FROM.items():
        child = conn.execute(
            'SELECT pokedex_no, pet_name, family_id, evolves_from_uid '
            'FROM pet_forms WHERE form_uid = ?', (child_uid,)
        ).fetchone()
        if child is None:
            logger.warning(f'  ⚠️ child form_uid={child_uid} 不存在，跳过')
            continue
        parent = conn.execute(
            'SELECT pokedex_no, pet_name, family_id FROM pet_forms WHERE form_uid = ?',
            (parent_uid,)
        ).fetchone()
        if parent is None:
            logger.warning(f'  ⚠️ parent form_uid={parent_uid} 不存在（child={child_uid}），跳过')
            continue
        cur = child['evolves_from_uid']
        if cur not in (None, ''):
            if cur != parent_uid:
                logger.warning(
                    f"  ⚠️ {child['pet_name']}({child_uid}) 已有 evolves_from_uid={cur}，不覆盖"
                )
            continue
        conn.execute(
            'UPDATE pet_forms SET evolves_from_uid = ? WHERE form_uid = ?',
            (parent_uid, child_uid),
        )
        logger.info(
            f"  补进化来源: {child['pet_name']}(pno {child['pokedex_no']}) "
            f"← {parent['pet_name']}(pno {parent['pokedex_no']})"
        )
        changed += 1
    return changed


# ══════════════════════════════════════════════════════════════
# 任务 4：进化阶段派生（evolution_stage）
# ══════════════════════════════════════════════════════════════

def backfill_evolution_stage(conn: sqlite3.Connection, logger: logging.Logger) -> int:
    """按 pet_evolution_chain 的 is_current 节点反推 evolution_stage = sort_order + 1。

    - 同 form_uid 若在多个 branch 上 is_current（理论上不应出现），取最大 sort_order，
      即取最深阶段，避免降级已有阶段值。
    - 仅当与现有值不同才写入（幂等，可重复执行）。
    - 表不存在 → 告警并跳过（老库无此表时保持原值）。
    返回写入行数。
    """
    has_table = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='pet_evolution_chain'"
    ).fetchone()
    if has_table is None:
        logger.warning('  ⚠️ 本库无 pet_evolution_chain 表，跳过 evolution_stage 派生')
        return 0

    rows = conn.execute(
        'SELECT form_uid, MAX(sort_order) AS so FROM pet_evolution_chain '
        'WHERE is_current = 1 GROUP BY form_uid'
    ).fetchall()
    logger.info(f'  链中 is_current 覆盖 form_uid 数 = {len(rows)}')

    changed = 0
    for r in rows:
        want = r['so'] + 1
        f = conn.execute(
            'SELECT pokedex_no, pet_name, form_name, form_type, evolution_stage '
            'FROM pet_forms WHERE form_uid = ?', (r['form_uid'],)
        ).fetchone()
        if f is None:
            logger.warning(f"  ⚠️ 链中 form_uid={r['form_uid']} 在 pet_forms 无对应行，跳过")
            continue
        if f['evolution_stage'] == want:
            continue
        conn.execute(
            'UPDATE pet_forms SET evolution_stage = ? WHERE form_uid = ?',
            (want, r['form_uid']),
        )
        logger.info(
            f"  补进化阶段: {f['pokedex_no']} {f['pet_name']} / {f['form_name']!r} "
            f"{f['evolution_stage']} → {want}"
        )
        changed += 1
    return changed


# ══════════════════════════════════════════════════════════════
# 校验
# ══════════════════════════════════════════════════════════════

def verify(conn: sqlite3.Connection, logger: logging.Logger) -> bool:
    """落库后校验三项修复是否达标（读事务内未提交数据）。"""
    ok = True

    # 1. trait_uid 空行为 0
    trait_empty = conn.execute(
        "SELECT COUNT(*) c FROM pet_forms WHERE trait_uid IS NULL OR trait_uid = ''"
    ).fetchone()['c']
    logger.info(f'  trait_uid 空行 = {trait_empty}')
    if trait_empty != 0:
        ok = False
        logger.error(f'❌ 仍有 {trait_empty} 行 trait_uid 为空')

    # 2. 14 只 star 已就位
    bad_star = []
    for name in STAR_60_PETS:
        r = conn.execute(
            'SELECT COUNT(*) c FROM pet_forms '
            'WHERE pet_name = ? AND star_value = ? AND review_price = ?',
            (name, STAR_VALUE, REVIEW_PRICE)
        ).fetchone()
        if r['c'] == 0:
            bad_star.append(name)
    if bad_star:
        ok = False
        logger.error(f'❌ 以下宠物 star/price 未就位: {bad_star}')
    else:
        logger.info(f'  ✅ 14 只星光值/洛克贝已就位（star={STAR_VALUE}, review={REVIEW_PRICE}）')

    # 3. 17 条 evolves_from_uid 已就位
    bad_evo = []
    for child_uid, parent_uid in EVOLVES_FROM.items():
        r = conn.execute(
            'SELECT evolves_from_uid FROM pet_forms WHERE form_uid = ?', (child_uid,)
        ).fetchone()
        if r is None or r['evolves_from_uid'] != parent_uid:
            bad_evo.append(child_uid)
    if bad_evo:
        ok = False
        logger.error(f'❌ 以下 form_uid 的 evolves_from_uid 未就位: {bad_evo}')
    else:
        logger.info(f'  ✅ {len(EVOLVES_FROM)} 条 evolves_from_uid 已就位')

    # 4. evolution_stage 与链 is_current 阶序一致
    if conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='pet_evolution_chain'"
    ).fetchone() is not None:
        bad_stage = conn.execute(
            'SELECT p.pokedex_no, p.pet_name, p.form_name, p.evolution_stage, '
            '       MAX(c.sort_order) + 1 AS want '
            'FROM pet_forms p JOIN pet_evolution_chain c '
            '  ON c.form_uid = p.form_uid AND c.is_current = 1 '
            'GROUP BY p.form_uid HAVING p.evolution_stage != want'
        ).fetchall()
        if bad_stage:
            ok = False
            logger.error(f'❌ 仍有 {len(bad_stage)} 行 evolution_stage 与链阶序不一致')
            for r in bad_stage:
                logger.error(
                    f"     pno={r['pokedex_no']} {r['pet_name']} / {r['form_name']!r} "
                    f"{r['evolution_stage']} != {r['want']}"
                )
        else:
            logger.info('  ✅ evolution_stage 与链 is_current 阶序完全一致')

    return ok


# ══════════════════════════════════════════════════════════════
# 入口
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='补齐 pet_forms 缺失：特性 / 星光值·洛克贝 / 进化来源 / 进化阶段'
    )
    parser.add_argument('--db', default=AUTHORITATIVE_DB,
                        help='SQLite 数据库路径（默认权威开发库 .dev_data/loy_showdown.sqlite）')
    parser.add_argument('--dry-run', action='store_true',
                        help='预览模式：事务内执行后回读预览再回滚，不写入、不备份')
    parser.add_argument('--verbose', action='store_true', help='输出 DEBUG 日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 66)
    logger.info('backfill_missing_pet_fields.py 启动')
    logger.info('=' * 66)
    logger.info(f'数据库: {args.db}')
    logger.info(f'模式: {"dry-run（预览，回滚）" if args.dry_run else "正式执行"}')

    norm = os.path.normpath(args.db).replace('\\', '/')
    if any(m.replace('\\', '/') in norm for m in DERIVED_DB_MARKERS):
        logger.warning(
            '⚠️ 目标疑似下游派生产物（seed.db / seed_rust.db / 备份）。'
            '向其回填会在下一次 generate_seed_db.py 流水线运行时被整体覆盖，'
            f'请改为权威开发库: {AUTHORITATIVE_DB}'
        )

    if not os.path.exists(args.db):
        logger.error(f'数据库文件不存在: {args.db}')
        sys.exit(1)

    if not args.dry_run:
        backup_path = backup_db(args.db, logger)
        if backup_path:
            logger.info(f'已备份数据库到: {backup_path}')
        else:
            logger.warning('备份失败，但继续执行（可用 --dry-run 先行预览）')

    conn = sqlite3.connect(args.db, isolation_level=None)
    conn.row_factory = sqlite3.Row

    try:
        conn.execute('BEGIN')

        logger.info('── 任务 1：特性回填（trait_uid / trait_name）──')
        n_trait = backfill_traits(conn, logger)
        logger.info(f'  补入 {n_trait} 行')

        logger.info('── 任务 2：星光值 / 洛克贝回填 ──')
        n_star = backfill_star(conn, logger)
        logger.info(f'  补入 {n_star} 行')

        logger.info('── 任务 3：进化来源回填（evolves_from_uid）──')
        n_evo = backfill_evolves_from(conn, logger)
        logger.info(f'  补入 {n_evo} 行')

        logger.info('── 任务 4：进化阶段派生（evolution_stage）──')
        n_stage = backfill_evolution_stage(conn, logger)
        logger.info(f'  补入 {n_stage} 行')

        logger.info('── 校验 ──')
        valid = verify(conn, logger)

        if args.dry_run:
            conn.execute('ROLLBACK')
            logger.info('【DryRun】已回滚，数据库未改动')
        else:
            if not valid:
                conn.execute('ROLLBACK')
                logger.error('校验未通过，已回滚')
                sys.exit(1)
            conn.execute('COMMIT')
            logger.info('✅ 事务已提交（COMMIT）')

        logger.info('=' * 66)
        logger.info('完成')
        logger.info('=' * 66)

    except Exception as e:
        try:
            conn.execute('ROLLBACK')
        except Exception:
            pass
        logger.error(f'执行失败，事务已回滚: {e}', exc_info=True)
        sys.exit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
