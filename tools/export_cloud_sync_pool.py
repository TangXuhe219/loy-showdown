#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""云同步阵容 → 匿名训练池导出器（ADR-089 W6，2026-10-06 新增）。

与 build_stress_pool.py（广场池）互补：本脚本把「已云同步但未发布广场」的阵容
（user_saved_teams，此前零消费方）纳入训练/评测池，opt-out 用户整批排除。

取数模式（二选一）：
  A. 直连（需 psycopg2，推荐复用 deploy/pg-init/02-create-metabase-user.sql 的只读账号）：
     python tools/export_cloud_sync_pool.py --dsn postgresql://readonly:***@host:5432/loy
  B. 离线 dump（服务器上产出 JSON 后取回本地，零额外依赖）：
     docker exec <pg容器> psql -U <user> -d <db> -At -c \
       "SELECT json_agg(row_to_json(t)) FROM (SELECT team_build_spec_json \
        FROM user_saved_teams \
        WHERE account_id NOT IN (SELECT id FROM users WHERE data_training_opt_out = 1)) t" \
       > cloud_sync_dump.json
     python tools/export_cloud_sync_pool.py --dump cloud_sync_dump.json

opt-out 排除在 SQL 层完成（脱敏第一道闸；查询为固定字面量，无任何输入拼接）；
导出产物不含 account_id / username / team_uid / 队名（label 泛化为「云同步·N」，脱敏第二道闸）。

管道：SavedTeamSpec → 按宠物名反查种子库补全（pet_forms 六维 + skills 详情，
与 build_stress_pool 同一逻辑）→ 质量过滤（满 6 只且每只技能可解析）→
按搭配签名去重（同搭配多人使用只留一队，频次作排序信号）→
产出 self-play `--teams-file` 直接可吃的 TeamsFileEntry[] + L1-019 口径 manifest。

已知近似（L1-019 显式登记，manifest 同步记录；收敛路径见 manifest deviations）：
  - IV 不消费：v1 与广场池同口径（图鉴六维满级），用户真实个体值不进池；
  - nature_name 为 SavedTeamSpec 前缀口径（如「开朗」），非完整性格名。
"""

import argparse
import json
import sqlite3
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def safe(rel: str) -> Path:
    """规范化并校验路径，限制在仓库根目录内（禁越界，对齐 build_stress_pool.safe）。"""
    q = (ROOT / rel).resolve()
    if not q.is_relative_to(ROOT):
        raise SystemExit('路径越界被拒: ' + str(q))
    return q


def load_forms(db):
    """form_uid 主索引 + pet_name 次索引（spec 只有名字，无种子库 form_uid）。"""
    forms = {}
    by_name = {}
    for row in db.execute("SELECT form_uid, pet_name, form_name, primary_type, secondary_type, trait_name, hp, attack, magic_attack, defense, magic_defense, speed FROM pet_forms"):
        keys = ('form_uid', 'pet_name', 'form_name', 't1', 't2', 'trait',
                'hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed')
        f = dict(zip(keys, row))
        forms[f['form_uid']] = f
        by_name.setdefault(f['pet_name'], []).append(f)
    return forms, by_name


def load_skills(db):
    """技能名 → SnapSkill（与 build_stress_pool.load_skills 同实现，语义同源）。"""
    dedup = {}
    for r in db.execute("SELECT name, type, category, cost_base, power_value, priority, max_hits, has_effects, transmission, has_burst, counter_type, is_combo, is_interrupt, is_charge_skill, is_swift, is_common, qiao_bian_scope, game_skill_id FROM skills ORDER BY name ASC, game_skill_id ASC"):
        dedup[r[0]] = r
    out = {}
    for name, r in dedup.items():
        (n, type_, category, cost, power, priority, max_hits, has_fx, trans,
         burst, counter, combo, interrupt, charge, swift, common, qbs) = r[:17]
        out[name] = {
            'name': n, 'power': power or 0, 'type': type_ or 'normal',
            'category': category or 'status', 'priority': priority or 0,
            'energy_cost': cost or 0, 'max_hits': max_hits,
            'has_additional_effects': (has_fx or 0) == 1, 'transmission': trans or 0,
            'has_burst': (burst or 0) == 1, 'counter_type': counter or 'none',
            'is_combo': (combo or 0) == 1, 'is_interrupt': (interrupt or 0) == 1,
            'is_charge_skill': (charge or 0) == 1, 'is_swift': (swift or 0) == 1,
            'is_common': (common or 0) == 1,
            'qiao_bian_scope': json.loads(qbs) if qbs else None,
        }
    return out


def fetch_rows_via_dsn(dsn: str):
    """直连模式：固定字面量查询（opt-out 排除在 SQL 层；无用户输入参与 SQL 构造）。"""
    try:
        import psycopg2  # 延迟导入：离线模式零依赖
    except ImportError:
        raise SystemExit('直连模式需要 psycopg2（pip install psycopg2-binary）；或改用 --dump 离线模式')
    with psycopg2.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT team_build_spec_json FROM user_saved_teams WHERE account_id NOT IN (SELECT id FROM users WHERE data_training_opt_out = 1)")
            return [r[0] for r in cur.fetchall()]


def fetch_rows_via_dump(path: str):
    """离线 dump 模式：psql json_agg 产物（嵌套单元素数组或逐行对象数组均兼容）。"""
    raw = json.loads(Path(path).read_text(encoding='utf-8'))
    if isinstance(raw, list) and len(raw) == 1 and isinstance(raw[0], list):
        raw = raw[0]  # json_agg 嵌套形态
    rows = []
    for item in raw:
        spec = item.get('team_build_spec_json') if isinstance(item, dict) else item
        if isinstance(spec, str):
            spec = json.loads(spec)
        rows.append(spec)
    return rows


def build_pet(entry, by_name, skills):
    """SavedPetBuildEntrySpec → SnapPet（名字反查；查不到/无技能 → None，调用方过滤）。"""
    candidates = by_name.get(entry.get('pet_name') or '')
    if not candidates:
        return None
    # form_name 精确匹配优先（同名多形态），否则取首条（主形态）。
    form_name = entry.get('form_name')
    form = next((f for f in candidates if form_name and f['form_name'] == form_name), None)
    if form is None:
        form = candidates[0]
    carried = [skills[n] for n in (entry.get('skill_ids') or []) if n in skills]
    if not carried:
        return None
    st = (form['hp'], form['attack'], form['magic_attack'],
          form['defense'], form['magic_defense'], form['speed'])
    t = [form['t1']] + ([form['t2']] if form['t2'] else [])
    blood = entry.get('bloodline')
    return {
        'name': form['pet_name'], 'form_uid': form['form_uid'], 'types': t,
        'trait_name': form['trait'], 'level': 100, 'hp': st[0],
        'skills': carried,
        'attack': st[1], 'magic_attack': st[2], 'defense': st[3],
        'magic_defense': st[4], 'speed': st[5],
        'nature_name': entry.get('nature_name'),
        'bloodline_element': blood,
        'bloodline_type': None if not blood else ('leader' if blood == 'leader' else 'type'),
        'has_branch_evolution': False, 'leader_forms': None, 'leader_form_infos': [],
        'ball_type': None, 'devolution_chain': [],
        'initial_evolution_index': None, 'is_placeholder': False,
        'base_stats': {'hp': st[0], 'attack': st[1], 'magic_attack': st[2],
                       'defense': st[3], 'magic_defense': st[4], 'speed': st[5]},
    }


def signature(pets):
    """搭配签名：形态 uid + 技能名集合（性格/血脉不参与去重——同阵容不同血脉保留多样性）。"""
    parts = sorted(
        p['form_uid'] + '|' + ','.join(sorted(s['name'] for s in p['skills']))
        for p in pets
    )
    return ';'.join(parts)


def main():
    parser = argparse.ArgumentParser(description='云同步阵容 → 匿名训练池（ADR-089 W6）')
    parser.add_argument('--dsn', help='生产 PG 只读 DSN（需 psycopg2；opt-out 排除在 SQL 层）')
    parser.add_argument('--dump', help='离线 dump JSON 路径（服务器 psql json_agg 产物，见文件头命令）')
    parser.add_argument('--limit', type=int, default=120, help='池容量（去重后 Top-N 搭配）')
    parser.add_argument('--seed-db', default='.dev_data/loy_showdown.sqlite',
                        help='种子库（pet_forms/skills 反查源，与 build_stress_pool 同源）')
    args = parser.parse_args()

    if not args.dsn and not args.dump:
        parser.error('必须提供 --dsn 或 --dump 之一（见文件头取数说明）')

    db = sqlite3.connect(str(safe(args.seed_db)))
    _, by_name = load_forms(db)
    skills = load_skills(db)
    db.close()

    specs = fetch_rows_via_dsn(args.dsn) if args.dsn else fetch_rows_via_dump(args.dump)
    print('[cloud-pool] 取数完成（opt-out 已排除）:', len(specs), '支队伍')

    # 质量过滤 + 去重（同搭配签名只留一队，频次入排序）。
    by_sig = {}
    freq = Counter()
    skipped_unresolvable = 0
    skipped_not_full = 0
    for spec in specs:
        if not isinstance(spec, dict):
            skipped_unresolvable += 1
            continue
        entries = spec.get('pets') or []
        pets = [p for p in (build_pet(e, by_name, skills) for e in entries) if p]
        if len(pets) != 6:
            skipped_not_full += 1
            continue
        sig = signature(pets)
        freq[sig] += 1
        if sig not in by_sig:
            by_sig[sig] = (pets, spec.get('resonance_magic'))

    ranked = sorted(by_sig.items(), key=lambda kv: freq[kv[0]], reverse=True)
    pool = ranked[:args.limit]
    entries_out = [
        {
            'source': 'cloud_sync',
            'pets': pets,
            'resonance_magic': magic,
            # 脱敏：不携带 team_name/team_uid/account；label 泛化（同广场池 label 仅展示用）。
            'label': '云同步·%03d' % (i + 1),
            'targets': None,
        }
        for i, (_, (pets, magic)) in enumerate(pool)
    ]

    out_path = safe('tools/lineup_stress/cloud_sync_pool.json')
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(entries_out, ensure_ascii=False), encoding='utf-8')

    manifest = {
        # L1-019 口径登记：来源/排除条件/过滤规则/导出时间/已知近似全部落 manifest。
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'source_table': 'user_saved_teams.team_build_spec_json',
        'exclusion': 'users.data_training_opt_out = 1 的账号整批排除（SQL 层）',
        'fetch_mode': 'dsn' if args.dsn else 'dump',
        'rows_fetched': len(specs),
        'pool_size': len(entries_out),
        'distinct_compositions': len(by_sig),
        'skipped_unresolvable': skipped_unresolvable,
        'skipped_not_full_six': skipped_not_full,
        'quality_filter': '满 6 只且每只宠物名可反查种子库 + ≥1 技能可解析',
        'dedup': 'form_uid+技能名集合签名；同搭配多人使用只留一队，频次排序',
        'deidentification': '产物不含 account_id/username/team_uid/team_name；label 泛化为「云同步·N」',
        'sort_basis': '同搭配使用频次（降频）',
        'deviations': [
            'IV 不消费：v1 与广场池同口径（图鉴六维满级）；收敛路径 = self-play TeamsFileEntry '
            '扩 iv 字段后启用 SavedTeamSpec.iv_*',
            'nature_name 为 spec 前缀口径（如「开朗」）非完整名；收敛路径 = 导出端补全 NATURES 全名映射',
        ],
    }
    manifest_path = safe('tools/lineup_stress/cloud_sync_pool_manifest.json')
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')

    print('[cloud-pool] 产出', len(entries_out), '队 →', str(out_path))
    print('[cloud-pool] 去重前有效搭配', len(by_sig), '｜不满 6 只跳过', skipped_not_full,
          '｜反查失败跳过', skipped_unresolvable)
    print('[cloud-pool] Top-5 使用频次:', [freq[sig] for sig, _ in pool[:5]])
    print('[cloud-pool] 口径 manifest →', str(manifest_path))


if __name__ == '__main__':
    main()
