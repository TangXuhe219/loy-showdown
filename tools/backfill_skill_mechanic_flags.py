#!/usr/bin/env python3
"""补齐 skills 表的「字段驱动机制」字段（蓄力 / 迅捷 / 巧变范围）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景（2026-09-21）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用户反馈「蓄力技能一回合就释放了」。排查结论：机制本身在引擎侧是完整的，
坏在两处链路 + 数据缺失（本脚本负责数据）：

1. **数据缺失（本脚本）**：
   - `is_charge_skill` 全库只有「升龙咆哮」为 1（4/5 漏标）；
   - `is_swift` **从未被任何环节写入过**（`tools/migrate_v69_to_rust.py` 的
     INSERT 在该位置写死字面量 0，seed_rust.db 的 DDL 有列无值）→ 6/6 全漏标；
   - `qiao_bian_scope` 列 584 行**全为 NULL**（Flutter 期的回填工具
     `update_qiao_bian_scope.py` 未随新架构迁移）→ 11/11 全漏标，
     且引擎侧变形逻辑亦未移植（见 `docs/数据债台账.md` DBT-ENGINE-004）。

2. **字段送不到引擎（另两个链路，已随本批修复补齐）**：
   - 边界快照 DTO `core/boundary-common/src/snapshot.rs::SnapSkill` 曾缺字段
     → 本地对战（Web/Windows WASM、Android FFI、悬浮助手）恒按无标记技能结算；
   - Android `OnlineTeamSpecBuilder` 曾硬编码这些字段为 false → 联机对战同样丢失。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
判定规则（真源 = 官方描述文本，CORR-BATTLE-003）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
【蓄力】`description` **以「蓄力，」开头** → is_charge_skill = 1
  命中：吹炎 / 怨力打击 / 升龙咆哮 / 龙之利爪 / 龙吟（5 条）。
  为什么不用 `tools/migrate_skills_flags.py::parse_is_charge_skill` 的
  「含『蓄力，』」规则：它会把「龙守望」误判——其描述为
  「下次技能无需蓄力，本技能可在蓄力状态下使用。…」，`无需蓄力，` 含子串「蓄力，」。
  「以『蓄力，』开头」同时排除 架势（回血+免蓄力）/ 龙守望 / 龙息环爆 / 龙血。

【迅捷】官方术语 desc_id=1005「通过主动更换精灵的方式入场时，使用第一个能量
  满足要求，**并带有迅捷的技能**」→ 迅捷是**技能自身属性**。判定：
    description 含「迅捷」 且 不含「获得迅捷」 且 不含「迅捷技能」→ is_swift = 1
  命中：翼击 / 龙卷风 / 风墙 / 飞羽 / 羽化加速 / 惊鸿一瞥（6 条）。
  排除项及理由：
  - 「月影交错」：`若上回合双方有精灵使用幻系技能，本技能获得迅捷` → **条件授予**，
    非固有属性（引擎走 `is_swift_granted` 授予通道，不置本列）；
  - 「疾风连袭」：`释放自己释放过的迅捷技能…` → 引用**他人**迅捷技能，非本技能属性。
  注：参考端 `team_adapter.dart` 用朴素 `description.contains('迅捷')` 会把后两者误标，
  本规则是收紧后的口径（文本真源 > 实现近似）。

【巧变范围】官方术语 desc_id=3011「巧变：XX技能」→ qiao_bian_scope（JSON）。
  规则移植自参考端 `lib/application/team_adapter.dart::_parseQiaoBianScope`
  （A 类未复刻机制的形态下限），并补上**描述标记剥离**——参考端原实现直接对
  含 `<desc_id=3011>巧变</>：` 标记的文本做正则，实际**恒不命中**
  （这也是参考端巧变从未生效的原因之一），故本脚本先剥离标记再解析：
    normalized = 去掉 <desc_id=NNN>…</> 外壳（保留名词文本）
    scope 文本 = 正则 `巧变[：:]\\s*([^.，,]+)` 的首个捕获
    special：含「吸血相关」→ vampire；含「冻结相关」→ freeze；含「同系别」→ sameType
    type   ：scope 文本含 `types` 表的 name_zh（按 id 序首个命中）→ name_en
             （如「恶系攻击技能」→ dark；「机械系技能」→ machine）
    category：「攻击」→ attack（物攻+魔攻统称）；「魔攻」→ magical；「物攻」→ physical；
             「防御」→ defense；「状态」→ status
  命中：11 条（同频 / 假冒 / 毒肽 / 清洗 / 飞箭 / 寒潮 / 叠加态 / 守护咒 / 焚尽 /
  杂耍 / 过山车）。存储为 JSON 字符串 `{"type":…, "category":…, "special":…}`
  （null 键省略），列类型 TEXT，与数据包 `skills.json` 的 `qiao_bian_scope`
  对象字段一致（导出工具 json.loads 还原为对象）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全保证
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- `is_swift` 列缺失时按 `ALTER TABLE ADD COLUMN` 补齐（幂等；仅加列，不动既有列）
- 只改 is_charge_skill / is_swift / qiao_bian_scope 三列；不触碰 name / description 等
- 命中集合先打印（含描述全文与解析结果）供人工核对，与预期不符即**中止**（不写半套）
- 单事务（BEGIN/COMMIT），异常自动 ROLLBACK
- 写入前自动备份目标库（同目录 `*.bak_flags_YYYYmmdd_HHMMSS`）
- 幂等：值已正确则跳过（不写无谓 UPDATE）
- 默认 `--dry-run`（仅预览），须显式 `--apply` 才写入
- 写入后立即复核（库内命中集合 == 预期集合），不通过则报错退出

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    python tools/backfill_skill_mechanic_flags.py              # 预览（两个默认库）
    python tools/backfill_skill_mechanic_flags.py --apply      # 写入
    python tools/backfill_skill_mechanic_flags.py --db PATH    # 指定库（可多次）

默认目标：权威开发库 `.dev_data/loy_showdown.sqlite`（生成链上游）
        + 种子库 `assets/seed_data/seed.db`（随 APK 分发，git 跟踪）
写完后须重跑导出链：`export_db_to_packet_v37.py` → `sync_seed_data.py`
→ `migrate_v69_to_rust.py`（seed_rust.db，Rust Core 读它）。
"""

import argparse
import json
import re
import shutil
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DBS = (
    ROOT / '.dev_data' / 'loy_showdown.sqlite',
    ROOT / 'assets' / 'seed_data' / 'seed.db',
)

# ── 期望命中（人工核对锚；集合不符即中止复核）──
CHARGE_EXPECTED = {'吹炎', '怨力打击', '升龙咆哮', '龙之利爪', '龙吟'}
SWIFT_EXPECTED = {'翼击', '龙卷风', '风墙', '飞羽', '羽化加速', '惊鸿一瞥'}
QIAO_BIAN_EXPECTED = {
    '同频', '假冒', '毒肽', '清洗', '飞箭', '寒潮',
    '叠加态', '守护咒', '焚尽', '杂耍', '过山车',
}

# 描述标记外壳：<desc_id=3011>巧变</> → 巧变（保留名词文本，供正则匹配）
_DESC_TAG = re.compile(r'<desc_id=(\d+)>([^<]*)</>')
# 巧变范围文本（移植自参考端 team_adapter.dart::_parseQiaoBianScope）
_QIAO_BIAN = re.compile(r'巧变[：:]\s*([^.，,]+)')
_QIAO_BIAN_SPECIAL = (
    ('吸血相关', 'vampire'),
    ('冻结相关', 'freeze'),
    ('同系别', 'sameType'),
)
# 类别关键词 → 引擎口径（顺序敏感：「攻击」是物攻+魔攻统称）
_QIAO_BIAN_CATEGORY = (
    ('攻击', 'attack'),
    ('魔攻', 'magical'),
    ('物攻', 'physical'),
    ('防御', 'defense'),
    ('状态', 'status'),
)


def is_charge(desc: str) -> bool:
    """蓄力技能：描述以「蓄力，」开头。"""
    return desc.startswith('蓄力，')


def is_swift(desc: str) -> bool:
    """迅捷技能：描述含「迅捷」，但排除条件授予（获得迅捷）与引用他技（迅捷技能）。"""
    return '迅捷' in desc and '获得迅捷' not in desc and '迅捷技能' not in desc


def strip_desc_tags(desc: str) -> str:
    """剥离名词标记外壳，保留名词文本（<desc_id=3011>巧变</> → 巧变）。"""
    return _DESC_TAG.sub(r'\2', desc)


def parse_qiao_bian(desc: str, type_map: tuple) -> tuple:
    """解析巧变范围 → (scope_json_string|None, 解析出的 scope 文本|None)。"""
    if '巧变' not in desc:
        return None, None
    normalized = strip_desc_tags(desc)
    match = _QIAO_BIAN.search(normalized)
    if not match:
        return None, None
    scope_text = match.group(1).strip()

    scope = {}
    for keyword, special in _QIAO_BIAN_SPECIAL:
        if keyword in scope_text:
            scope['special'] = special
            break
    if 'special' not in scope:
        for zh, en in type_map:
            if zh in scope_text:
                scope['type'] = en
                break
        for keyword, category in _QIAO_BIAN_CATEGORY:
            if keyword in scope_text:
                scope['category'] = category
                break

    if not scope:
        return None, scope_text
    # 键序与 Rust QiaoBianScope 字段序一致（type/category/special）
    ordered = {k: scope[k] for k in ('type', 'category', 'special') if k in scope}
    return json.dumps(ordered, ensure_ascii=False), scope_text


def load_type_map(cur: sqlite3.Cursor) -> tuple:
    """types 表（中文名 → 英文名，按 id 序）作为系别解析唯一真相源。"""
    try:
        return tuple((zh, en) for en, zh in
                     cur.execute('SELECT name_en, name_zh FROM types ORDER BY id'))
    except sqlite3.Error:
        return ()


def preview(cur: sqlite3.Cursor, has_swift_col: bool, type_map: tuple):
    """返回 (各字段应命中集合, 待写入[(列, 名, 值)], 已正确[(列, 名)])。"""
    rows = cur.execute(
        "SELECT name, is_charge_skill, "
        f"{'COALESCE(is_swift, 0)' if has_swift_col else '0'}, "
        "COALESCE(qiao_bian_scope, ''), "
        "COALESCE(description, '') FROM skills ORDER BY name"
    ).fetchall()

    charge_hit = {n for n, _, _, _, d in rows if is_charge(d)}
    swift_hit = {n for n, _, _, _, d in rows if is_swift(d)}
    qiao_hit, qiao_unparsed = set(), []
    for name, _, _, _, desc in rows:
        if '巧变' not in desc:
            continue
        js, text = parse_qiao_bian(desc, type_map)
        if js:
            qiao_hit.add(name)
        else:
            qiao_unparsed.append((name, text))

    todo, done = [], []
    for name, c_flag, s_flag, q_flag, desc in rows:
        js, _ = parse_qiao_bian(desc, type_map)
        for col, want, now in (
            ('is_charge_skill', 1 if is_charge(desc) else None, c_flag),
            ('is_swift', 1 if is_swift(desc) else None, s_flag),
            ('qiao_bian_scope', js, q_flag),
        ):
            if want is None:
                continue
            (done if now == want else todo).append((col, name, want))

    print(f'  扫描 {len(rows)} 条：蓄力 {len(charge_hit)} / 迅捷 {len(swift_hit)} / 巧变 {len(qiao_hit)}')
    for title, needle, check in (
        ('蓄力', '蓄力', is_charge),
        ('迅捷', '迅捷', is_swift),
    ):
        print(f'  ── {title}候选（描述全文）──')
        for name, _, _, _, desc in rows:
            if needle in desc:
                mark = f'✓ {title}' if check(desc) else f'· 非{title}'
                print(f'    {mark:8} {name:8} 「{desc[:44]}」')
    print('  ── 巧变候选（解析结果）──')
    for name, _, _, _, desc in rows:
        if '巧变' in desc:
            js, text = parse_qiao_bian(desc, type_map)
            print(f'    {"✓ 巧变" if js else "· 解析失败":8} {name:8} '
                  f'范围「{text}」→ {js}')
    if qiao_unparsed:
        print(f'    ⚠ 含「巧变」但解析失败：{qiao_unparsed}')
    return (charge_hit, swift_hit, qiao_hit), todo, done


def apply_db(db: Path, apply: bool) -> int:
    print(f'\n=== {db} ===')
    if not db.exists():
        print('  [跳过] 文件不存在')
        return 0

    conn = sqlite3.connect(str(db))
    try:
        cur = conn.cursor()
        cols = [r[1] for r in cur.execute('PRAGMA table_info(skills)')]
        if not cols:
            print('  [跳过] 无 skills 表')
            return 0
        has_swift_col = 'is_swift' in cols
        if not has_swift_col:
            print('  [补列] skills 缺 is_swift 列 → ALTER TABLE ADD COLUMN（幂等）')

        hits, todo, done = preview(cur, has_swift_col, load_type_map(cur))

        mismatch = (
            hits[0] != CHARGE_EXPECTED
            or hits[1] != SWIFT_EXPECTED
            or hits[2] != QIAO_BIAN_EXPECTED
        )
        if mismatch:
            print('  [中止] 命中集合与预期不符，请人工复核后再执行：')
            for label, got, want in (
                ('蓄力', hits[0], CHARGE_EXPECTED),
                ('迅捷', hits[1], SWIFT_EXPECTED),
                ('巧变', hits[2], QIAO_BIAN_EXPECTED),
            ):
                print(f'         {label} 多={sorted(got - want)} 少={sorted(want - got)}')
            return 1

        if not todo:
            print(f'  [幂等] 已全部正确（{len(done)} 项），无需写入')
            return 0

        if not apply:
            print(f'  [预览] 待写入 {len(todo)} 项：{sorted((c, n) for c, n, _ in todo)}（加 --apply 执行）')
            return 0

        backup = db.with_name(
            f'{db.name}.bak_flags_{datetime.now().strftime("%Y%m%d_%H%M%S")}'
        )
        shutil.copy2(db, backup)
        print(f'  备份 → {backup.name}')

        cur.execute('BEGIN')
        if not has_swift_col:
            cur.execute('ALTER TABLE skills ADD COLUMN is_swift INTEGER DEFAULT 0')
        for col, name, value in todo:
            cur.execute(f'UPDATE skills SET {col} = ? WHERE name = ?', (value, name))
        conn.commit()

        # 复核（L1-019：不静默，写完必须自证）
        rows = cur.execute(
            "SELECT name, is_charge_skill, COALESCE(is_swift, 0), "
            "COALESCE(qiao_bian_scope, '') FROM skills"
        ).fetchall()
        got_charge = {n for n, c, _, _ in rows if c == 1}
        got_swift = {n for n, _, s, _ in rows if s == 1}
        got_qiao = {n for n, _, _, q in rows if q}
        ok = (got_charge == CHARGE_EXPECTED and got_swift == SWIFT_EXPECTED
              and got_qiao == QIAO_BIAN_EXPECTED)
        print(f'  写入 {len(todo)} 项')
        print(f'  复核：蓄力={sorted(got_charge)}')
        print(f'        迅捷={sorted(got_swift)}')
        print(f'        巧变={sorted(got_qiao)}')
        print('  结果：' + ('通过' if ok else '❌ 不通过（请检查）'))
        return 0 if ok else 1
    except Exception as exc:  # noqa: BLE001 —— 顶层脚本：回滚 + 明确退出码
        conn.rollback()
        print(f'  [失败] {exc}（已回滚，未写入）')
        return 1
    finally:
        conn.close()


def main() -> int:
    parser = argparse.ArgumentParser(
        description='补齐 skills 表字段驱动机制字段（is_charge_skill / is_swift / qiao_bian_scope）'
    )
    parser.add_argument('--db', action='append', default=None,
                        help='目标数据库路径（可多次；默认开发库 + 种子库）')
    parser.add_argument('--apply', action='store_true', help='实际写入（默认仅预览）')
    args = parser.parse_args()

    dbs = [Path(p) for p in args.db] if args.db else list(DEFAULT_DBS)
    print('模式：' + ('写入（--apply）' if args.apply else '预览（--dry-run）'))
    return max(apply_db(db, args.apply) for db in dbs)


if __name__ == '__main__':
    sys.exit(main())
