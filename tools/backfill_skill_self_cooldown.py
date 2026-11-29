#!/usr/bin/env python3
"""补齐 skills 表的「技能自带冷却」字段（`self_cooldown`）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景（2026-09-25）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用户核对「入梦」机制时发现：技能描述写「冷却2回合」，但引擎**没有任何自带冷却
通道**——冷却此前只由特性/效果外部施加（威慑上锁 / 破防 / 壁垒 / 一意孤行），
技能「用完后自己进冷却」这件事整体缺失（写读不对称：数据里也没有承载它的列）。

排查结论（真源取证）：
1. **官方技能表有该字段**：`temp_references/github_references/pak-public-kit/output/
   data/tables/SKILL_CONF.json` 的 `cd_round`（[冷却, ?] 数组）。
   但**大体未填**：1450/1510 行是 [0,0]；非零仅 999/99 哨兵（每场次数限制）与
   愿力冲击族 [4,0]。入梦的官方记录 `cd_round = [0,0]`，官方文本却写「冷却2回合」
   → 官方字段存在但缺数据，**不能直接当数据源**。
2. **官方字段口径与文本差 1**：愿力冲击族 5 条 `cd_round = [4,0]`，官方文本写
   「冷却3回合」→ 字段 = 文本 + 1（字段把「使用当回合」也计入）。故本仓自建列
   `self_cooldown` 存**面板/文本口径**数字（与 `resonance_magics.cooldown` 同口径：
   愿力强化文本 3 → 库内 3），未来若批量导入官方字段须 `cd_round - 1` 换算。
3. **语义口径（用户 2026-09-25 裁定，与威慑/上锁/破防同一套）**：a 回合使用技能，
   自带冷却 N ⇒ a+1 ~ a+N 不可用，**a+N+1 恢复**；与外部施加的冷却**叠加**
   （同一名称键累加），场下不清除、正常计数。引擎侧已由
   `EffectContext::add_skill_cooldown` 单点承载（施加标记 + 回合末递减）。
4. **既有 3 条「冷却」文本不是自带冷却**（本脚本必须排除）：
   - 壁垒「应对攻击：防御技能冷却-1」→ 外部**减**冷却（`reduce_defense_skill_cooldowns`）；
   - 破防「应对防御：额外使被应对技能冷却2回合」→ 冷却写在**被应对方**的技能上
     （`set_countered_skill_cooldown`）；
   - 二者句式均含「…技能冷却…」（带目标名词），判定规则据此排除。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
判定规则（真源 = 官方描述文本，CORR-BATTLE-003）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
对每条技能描述取全部 `冷却(\\d+)回合` 匹配；仅当**紧邻前方 6 字内不含「技能」**
（即冷却不挂在别的技能上）时，视为本技能自带冷却，取该数字。

- 命中：入梦「敌方下回合回复的能量-5，冷却2回合。」→ 2（前方 = 「能量-5，」）
- 排除：破防「…被应对技能冷却2回合」→ 前方含「技能」
- 排除：壁垒「防御技能冷却-1」→ 无「冷却N回合」形态且前方含「技能」

命中集合先打印（含描述全文），与预期集合不符即**中止**（不写半套）。
预期集合由本脚本固定为 {入梦: 2}——官方描述全库仅此一条自带冷却；出现新条目
说明数据面变化，须人工核对后方可放行（改 EXPECTED）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全保证
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- `self_cooldown` 列缺失时按 `ALTER TABLE ADD COLUMN` 补齐（幂等；仅加列，不动既有列）
- 只改 `self_cooldown` 一列；不触碰 name / description 等
- 命中集合先打印供人工核对，与预期不符即**中止**
- 单事务（BEGIN/COMMIT），异常自动 ROLLBACK
- 写入前自动备份目标库（同目录 `*.bak_selfcd_YYYYmmdd_HHMMSS`）
- 幂等：值已正确则跳过（不写无谓 UPDATE）
- 默认 `--dry-run`（仅预览），须显式 `--apply` 才写入
- 写入后立即复核（库内值 == 预期），不通过则报错退出
- JSON 副本同步：skills.json 三份实拷贝同源，按 skill_uid 同写
  （Web/WASM 侧数据源；缺失该字段 → 前端构建器上报 0 → 本地对战自带冷却失效）
- SQL 一律为 `execute()` 处的**内联字面量**，值全部走参数绑定（列名/表名无变量）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    python tools/backfill_skill_self_cooldown.py            # 预览（库 + JSON）
    python tools/backfill_skill_self_cooldown.py --apply    # 写入
    python tools/backfill_skill_self_cooldown.py --db PATH  # 指定库（可多次）
    python tools/backfill_skill_self_cooldown.py --no-json  # 只处理库，不碰 JSON

默认目标：权威开发库 `.dev_data/loy_showdown.sqlite`（生成链上游）、
`assets/seed_data/seed.db`（Android 侧实拷）与 `assets/seed_data/seed_rust.db`
（Rust/Android 当前消费库）。
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent

DEFAULT_DBS = [
    PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite',
    PROJECT_ROOT / 'assets' / 'seed_data' / 'seed.db',
    PROJECT_ROOT / 'assets' / 'seed_data' / 'seed_rust.db',
]

# JSON 实拷贝（同源三份；skills.json 为 Web/WASM 侧数据源）
SKILLS_JSONS = [
    PROJECT_ROOT / 'assets' / 'seed_data' / 'skills.json',
    PROJECT_ROOT / 'loy_pack_workspace' / 'active_pack' / 'skills.json',
    PROJECT_ROOT / 'desktop' / 'web' / 'packages' / 'web-app' / 'public' / 'data' / 'skills.json',
]

# Python 侧字典键名（SQL 内的列名一律写字面量，不用此变量拼接查询文本）
COLUMN = 'self_cooldown'

# 自带冷却命中集合（技能名 → 面板回合数），与官方文本逐条核对得出
EXPECTED = {'入梦': 2}

# `冷却N回合`；「减冷却」（壁垒 -1）与「被应对技能冷却N回合」（破防）由下方语境规则排除
CD_RE = re.compile(r'冷却\s*(\d+)\s*回合')
# 紧邻前方的语境窗口：出现「技能」= 冷却挂在别的技能上，不是自带冷却
CONTEXT_RE = re.compile(r'技能')


def parse_self_cooldown(description: str) -> int | None:
    """从技能描述解析自带冷却（面板回合数）；不命中返回 None。"""
    for m in CD_RE.finditer(description):
        head = description[max(0, m.start() - 6):m.start()]
        if CONTEXT_RE.search(head):
            continue  # 「…被应对技能冷却2回合」/「防御技能冷却1回合」→ 非自带
        return int(m.group(1))
    return None


def scan_skills(conn: sqlite3.Connection) -> list[tuple[str, str, int]]:
    """扫描全部技能描述，返回 [(name, description, cooldown)]（仅命中项）。"""
    cur = conn.execute(
        "SELECT name, description FROM skills "
        "WHERE COALESCE(usage, 'active') != 'passive' ORDER BY name"
    )
    hits = []
    for name, description in cur.fetchall():
        text = description or ''
        cd = parse_self_cooldown(text)
        if cd:
            hits.append((name, text, cd))
    return hits


def has_column(conn: sqlite3.Connection) -> bool:
    """只读探测列是否存在（预览路径不得产生副作用）。"""
    return COLUMN in {r[1] for r in conn.execute('PRAGMA table_info(skills)').fetchall()}


def ensure_column(conn: sqlite3.Connection) -> bool:
    """缺列则 ALTER TABLE 补齐；返回是否新建（仅 apply 路径调用）。"""
    if has_column(conn):
        return False
    conn.execute(
        'ALTER TABLE skills ADD COLUMN self_cooldown INTEGER NOT NULL DEFAULT 0'
    )
    return True


def backup_db(path: Path) -> Path:
    stamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    dst = path.with_name(f'{path.name}.bak_selfcd_{stamp}')
    shutil.copy2(path, dst)
    return dst


def rel(path: Path) -> str:
    return str(path.relative_to(PROJECT_ROOT)) if path.is_relative_to(PROJECT_ROOT) else str(path)


def apply_db(path: Path, hits: list[tuple[str, str, int]], dry_run: bool) -> str:
    """写库；返回结果摘要字符串。"""
    conn = sqlite3.connect(path)
    try:
        if dry_run:
            # 预览路径只读（不 ALTER：autocommit 下 ALTER 会立即落库，预览即副作用）
            col = '已存在' if has_column(conn) else '需补建'
            before = (
                conn.execute(
                    'SELECT COUNT(*) FROM skills WHERE COALESCE(self_cooldown, 0) != 0'
                ).fetchone()[0]
                if has_column(conn) else 0
            )
            return f'[预览] 缺列={col} 当前非零行={before} 将写入={len(hits)} 行'

        created = ensure_column(conn)
        before = conn.execute(
            'SELECT COUNT(*) FROM skills WHERE COALESCE(self_cooldown, 0) != 0'
        ).fetchone()[0]

        if created:
            print(f'   🧱 已补建列 {COLUMN}')
        bkp = backup_db(path)
        print(f'   💾 备份: {bkp.name}')

        conn.execute('BEGIN')
        for name, _desc, cd in hits:
            # 同名多行（种子库存在同名技能）全部写入，语义一致；值走参数绑定
            conn.execute('UPDATE skills SET self_cooldown = ? WHERE name = ?', (cd, name))
        conn.commit()

        # 复核：命中集合在库内逐条对角
        ok = True
        for name, _desc, cd in hits:
            rows = conn.execute(
                'SELECT self_cooldown FROM skills WHERE name = ?', (name,)
            ).fetchall()
            if not rows or any(r[0] != cd for r in rows):
                ok = False
                print(f'   ❌ 复核失败: {name} → {rows}（期望 {cd}）')
        # 反向复核：非命中技能必须为 0
        for name, value in conn.execute(
            'SELECT name, self_cooldown FROM skills '
            'WHERE COALESCE(self_cooldown, 0) != 0'
        ).fetchall():
            if name not in EXPECTED:
                ok = False
                print(f'   ❌ 反向复核失败: {name} = {value}（不在期望集合内）')
        if not ok:
            raise SystemExit('复核不通过（备份见上），请人工介入')

        after = conn.execute(
            'SELECT COUNT(*) FROM skills WHERE COALESCE(self_cooldown, 0) != 0'
        ).fetchone()[0]
        return f'[写入] 缺列补建={created} 非零行 {before} → {after}（目标 {len(hits)}）'
    finally:
        conn.close()


def apply_json(path: Path, by_uid: dict[str, int], by_name: dict[str, int],
               dry_run: bool) -> str:
    """同步 JSON 实拷贝（按 skill_uid 命中，缺失则按 name 兜底）。"""
    if not path.exists():
        return '[跳过] 文件不存在'
    raw = path.read_text(encoding='utf-8')
    data = json.loads(raw)
    skills = data.get('skills', []) if isinstance(data, dict) else data
    changed = 0
    for s in skills:
        want = by_uid.get(s.get('skill_uid', ''), by_name.get(s.get('name', ''), 0))
        if s.get(COLUMN) != want:
            if not dry_run:
                s[COLUMN] = want
            changed += 1
    if dry_run:
        return f'[预览] 需补字段={changed} 条'
    if not changed:
        return '[幂等] 无需改动'
    tail = '\n' if raw.endswith('\n') else ''
    path.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + tail, encoding='utf-8'
    )
    return f'[写入] 字段已补 {changed} 条'


def main() -> int:
    ap = argparse.ArgumentParser(description='补齐 skills.self_cooldown（技能自带冷却）')
    ap.add_argument('--apply', action='store_true', help='实际写入（默认仅预览）')
    ap.add_argument('--db', action='append', default=None, help='目标库（可多次）')
    ap.add_argument('--no-json', action='store_true', help='不处理 JSON 实拷贝')
    args = ap.parse_args()
    dry_run = not args.apply

    dbs = [Path(p) for p in args.db] if args.db else DEFAULT_DBS
    dbs = [p for p in dbs if p.exists()]
    if not dbs:
        print('❌ 无可处理目标库')
        return 1

    # ── 1. 扫描命中集合（真源 = 官方技能描述文本）──
    print('=== 扫描（真源 = 官方技能描述文本）===')
    per_db: dict[Path, list[tuple[str, str, int]]] = {}
    for db in dbs:
        conn = sqlite3.connect(db)
        try:
            hits = scan_skills(conn)
        finally:
            conn.close()
        per_db[db] = hits
        print(f'\n📦 {rel(db)}')
        for name, desc, cd in hits:
            print(f'   ✔ {name}: 冷却{cd}回合 ← 「{desc}」')
        got = {n: c for n, _d, c in hits}
        if got != EXPECTED:
            print('\n❌ 命中集合与预期不符，**中止**')
            print(f'   预期: {EXPECTED}')
            print(f'   实际: {got}')
            print('   说明：技能自带冷却为新引入口径，出现新条目须先人工核对官方文本与机制语义。')
            return 2

    # ── 2. 写库 ──
    print('\n=== 写库 ===')
    for db in dbs:
        print(f'\n📦 {rel(db)}')
        print('   ' + apply_db(db, per_db[db], dry_run))

    # ── 3. 同步 JSON 实拷贝 ──
    if not args.no_json:
        print('\n=== JSON 实拷贝同步（Web/WASM 数据源）===')
        first = per_db[dbs[0]]
        by_name = {n: c for n, _d, c in first}
        by_uid: dict[str, int] = {}
        conn = sqlite3.connect(dbs[0])
        try:
            for name, _d, cd in first:
                for (uid,) in conn.execute(
                    'SELECT skill_uid FROM skills WHERE name = ?', (name,)
                ).fetchall():
                    by_uid[uid] = cd
        finally:
            conn.close()
        for p in SKILLS_JSONS:
            print(f'\n📄 {rel(p)}')
            print('   ' + apply_json(p, by_uid, by_name, dry_run))

    print('\n' + ('（预览完成，加 --apply 写入）' if dry_run else '✅ 完成'))
    return 0


if __name__ == '__main__':
    sys.exit(main())
