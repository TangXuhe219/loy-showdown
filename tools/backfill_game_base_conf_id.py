"""回填 game_base_conf_id（阵容码 baseConfId）到种子数据面 + 各库映射面。

背景（2026-09-24 阵容广场「复制阵容码」缺槽修复）：
- 阵容码导出读 pets.json 的 form.game_base_conf_id（lineupCodeService.exportLineupCode）；
  该字段 173/621 形态为空 → 导出丢槽（用户实测：精灵「火羽」无 game_base_conf_id，
  槽位未编码；实为数据缺口，非剪贴板问题）。
- 真实游戏阵容码实证（web-app/tests/lineup-code-import-regression.test.ts USER_CODE
  解码 3141/3013/3179/3400/3753/3527 全部对上 pak 同名条目）：阵容码 baseConfId
  空间 == pak Pets.json 的 id 空间（3xxx/8xxx/10xxxx）。
- game_pet_id_maps 中 69 行 gid == packet_form_id（本地包内序号空间），系历史
  混入，不在本工具修复范围（登记数据债）；本工具写入前一律做 pak 空间校验。

来源分级（确定性匹配，禁止拼音/模糊匹配——L1-019）：
  R1 pak（zh 名, 形态）精确唯一命中 → 写入（游戏配置直证）
  R1b 同键多 ID（同名同形别名，如火羽 3080/8701）→ 取 implemented=true 的
     正典 ID（既有赋值 30 组先例一致：迪莫3004/恶魔狼3011/记忆石3050…；
     火羽 8701 有实锤定性「测试 id 错误，真正=3080」，见
     tools/fix_avatar_pollution_batch.py:66 与 pseudo_skill_id_tracker.md）；
     多个 true → 排除兄弟形态已占用 ID 后唯一则取，仍歧义 → 不写
  R2 map 值 ∩ pak 同名（形态不兼容时的佐证路径）→ 同名唯一则写入
  均不中（含仅更名容忍的弱匹配）→ 不写，输出 unresolved 清单
     （登记数据债；UI 侧缺槽明示兜底）
  守卫：与 map 单值冲突时，若结论为 implemented 正典而 map 值为
     implemented=false（测试/副本 ID 模式，先例：火羽 8701）→ 照写并告警
     待清理 map 行；其余冲突、或目标 gid 在 map 已属其他形态 → 不写/不补
     map 行并告警（map 串号清理另行登记）。

写入面（双面幂等，对齐 fix_lineup_mappings.py 先例）：
  - assets/seed_data/pets.json（真相源）+ web-app / desktop-app 的 public/data 副本
  - .dev_data/loy_showdown.sqlite、assets/seed_data/seed.db、seed_rust.db
    的 pet_forms.game_pet_id（export_db_to_packet_v37 导出 game_base_conf_id 的来源列）
  - game_pet_id_maps 补行（导入反查闭环；is_player_version=0）

单事务执行、异常回滚、已有值不覆盖、一致时跳过写入。
用法：python tools/backfill_game_base_conf_id.py [--dry-run]
"""
from __future__ import annotations

import json
import sqlite3
import sys
import time
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PAK_JSON = ROOT / 'temp_references' / 'github_references' / 'pak-public-kit' / 'output' / 'data' / 'Pets.json'
SEED_JSON = ROOT / 'assets' / 'seed_data' / 'pets.json'
JSON_COPIES = [
    ROOT / 'desktop' / 'web' / 'packages' / 'web-app' / 'public' / 'data' / 'pets.json',
    ROOT / 'desktop' / 'web' / 'packages' / 'desktop-app' / 'public' / 'data' / 'pets.json',
]
DB_FACES = [
    ROOT / '.dev_data' / 'loy_showdown.sqlite',
    ROOT / 'assets' / 'seed_data' / 'seed.db',
    ROOT / 'assets' / 'seed_data' / 'seed_rust.db',
]

sys.stdout.reconfigure(encoding='utf-8')


def normalize(text: str | None) -> str:
    if not text:
        return ''
    return ''.join(ch for ch in unicodedata.normalize('NFKC', text) if unicodedata.category(ch) != 'Cf').strip()


def form_alias_set(form_name: str, form_type: str) -> set[str]:
    """本地形态名 → 允许命中的 pak 形态名集合（精确别名，无模糊）。"""
    names = {form_name}
    if form_name.endswith('的样子'):
        names.add(form_name[:-3] + '形态')
    elif form_name.endswith('形态'):
        names.add(form_name[:-2] + '的样子')
    if form_type == 'default':
        # 默认形态具名（平常/本来的样子）与 pak "default" 互指
        names.update({'default', '平常的样子', '本来的样子'})
    return names


class PakEntry:
    __slots__ = ('gid', 'name', 'form', 'is_leader', 'implemented')

    def __init__(self, gid, name, form, is_leader, implemented):
        self.gid = gid
        self.name = name
        self.form = form
        self.is_leader = bool(is_leader)
        self.implemented = bool(implemented)


def load_pak() -> tuple[dict[int, PakEntry], dict[str, list[PakEntry]]]:
    data = json.loads(PAK_JSON.read_text(encoding='utf-8'))
    by_id: dict[int, PakEntry] = {}
    by_name: dict[str, list[PakEntry]] = {}
    for item in data:
        zh = normalize((item.get('localized', {}).get('zh', {}) or {}).get('name', ''))
        if not zh:
            continue
        e = PakEntry(item['id'], zh, normalize(item.get('form', 'default')) or 'default',
                     item.get('is_leader_form', False), item.get('implemented', False))
        by_id[e.gid] = e
        by_name.setdefault(zh, []).append(e)
    return by_id, by_name


def resolve(name: str, form_name: str, form_type: str, map_gids: list[int],
            by_id: dict[int, PakEntry], by_name: dict[str, list[PakEntry]],
            used_ids: set[int]):
    """返回 (gid | None, 来源标签, 警告 | None)。used_ids = 同名兄弟形态已占用 ID。"""
    leader = form_type == 'leader'
    aliases = form_alias_set(form_name, form_type)
    same_name = by_name.get(name, [])
    compat = [e for e in same_name if e.form in aliases and e.is_leader == leader]
    if not compat:
        # 首领标记不对齐时降级只看形态（本地 form_type 与 pak is_leader 偶有口径差）
        compat = [e for e in same_name if e.form in aliases]

    picked = None
    label = ''
    if len(compat) == 1:
        picked, label = compat[0].gid, 'pak-key-unique'
    elif len(compat) > 1:
        ids = sorted({e.gid for e in compat})
        true_set = sorted({e.gid for e in compat if e.implemented})
        if len(true_set) == 1:
            picked, label = true_set[0], 'pak-key-implemented'
        else:
            pool = true_set or ids
            free = [g for g in pool if g not in used_ids]
            if len(free) == 1:
                picked, label = free[0], 'pak-key-sibling-free'
            else:
                return None, '', f'pak 同名同形多候选歧义（true={true_set or "无"}）: {ids}'

    map_pak = [g for g in map_gids if g in by_id]
    map_named = [g for g in map_pak if by_id[g].name == name]
    if picked is None:
        if len(map_named) == 1:
            picked, label = map_named[0], 'map-pak-name'
        elif len(map_named) > 1:
            ids = sorted(map_named)
            true_set = sorted({g for g in map_named if by_id[g].implemented})
            if len(true_set) == 1:
                picked, label = true_set[0], 'map-pak-name-implemented'
            else:
                return None, '', f'map∩pak 同名多候选歧义: {ids}'
        elif len(map_pak) == 1 and by_id[map_pak[0]].name == name:
            picked, label = map_pak[0], 'map-pak-name'

    if picked is None:
        if map_gids and not map_pak:
            return None, '', f'仅存非 pak 空间 map 值 {map_gids}（疑似 packet_form_id 污染）'
        if map_pak:
            renamed = {g: by_id[g].name for g in map_pak}
            return None, '', f'仅更名容忍弱匹配 {renamed}，无确证不写（登记数据债）'
        return None, '', 'pak 无同名条目且 map 无有效佐证'

    warn = None
    if len(map_gids) == 1 and map_gids[0] in by_id and map_gids[0] != picked:
        map_e, my_e = by_id[map_gids[0]], by_id[picked]
        if my_e.implemented and not map_e.implemented:
            warn = (f'map 单值 {map_gids[0]}(implemented=false) 疑似测试/副本 ID'
                    f'（先例：火羽 8701 测试 id → 3080），按正典 {picked} 写入，map 行待清理')
        else:
            return None, '', f'结论 {picked} 与 map 单值 {map_gids[0]} 冲突，需人工裁定'
    return picked, label, warn


def main() -> int:
    dry_run = '--dry-run' in sys.argv
    t0 = time.time()
    print(f'[{"DRY" if dry_run else "RUN"}] 回填 game_base_conf_id（pak 空间校验，禁模糊匹配）')

    by_id, by_name = load_pak()
    print(f'[INFO] pak 条目: {len(by_id)}')

    raw = json.loads(SEED_JSON.read_text(encoding='utf-8'))
    families = raw['pets'] if isinstance(raw, dict) else raw

    # map 表（以 .dev_data 为参照面；补行时逐库判重）
    dev = sqlite3.connect(DB_FACES[0])
    maps: dict[str, list[int]] = {}
    gid_owner: dict[int, str] = {}
    for gid, uid in dev.execute('SELECT game_base_conf_id, local_pet_form_uid FROM game_pet_id_maps'):
        maps.setdefault(uid, []).append(gid)
        gid_owner.setdefault(gid, uid)
    dev.close()

    fills: list[tuple[str, str, str, int, str]] = []   # (uid, name, form_name, gid, label)
    unresolved: list[tuple[str, str, str, str]] = []   # (name, form_name, uid, reason)
    warnings: list[str] = []
    already = 0

    # 同名兄弟形态已占用 ID（同名不同形态互斥占位，如化蝶 3138/3472）
    used_by_name: dict[str, set[int]] = {}
    for family in families:
        for form in family.get('forms', []):
            gid = form.get('game_base_conf_id')
            if gid is not None:
                used_by_name.setdefault(normalize(form.get('pet_name')), set()).add(gid)

    for family in families:
        for form in family.get('forms', []):
            uid = form.get('form_uid') or form.get('formUid') or ''
            name = normalize(form.get('pet_name'))
            form_name = normalize(form.get('form_name')) or 'default'
            form_type = form.get('form_type') or 'default'
            cur_gid = form.get('game_base_conf_id')
            if cur_gid is not None:
                already += 1
                continue
            gid, label, warn = resolve(name, form_name, form_type, maps.get(uid, []),
                                       by_id, by_name, used_by_name.get(name, set()))
            if gid is None:
                unresolved.append((name, form_name, uid, warn or '未解析'))
                continue
            if gid in gid_owner and gid_owner[gid] != uid:
                warn_prefix = f'map 行归属冲突：gid {gid} 已属 {gid_owner[gid]}，跳过 map 补行'
                warn = f'{warn_prefix}；{warn}' if warn else warn_prefix
            form['game_base_conf_id'] = gid
            used_by_name.setdefault(name, set()).add(gid)
            fills.append((uid, name, form_name, gid, label))
            if warn:
                warnings.append(f'{name}({form_name}): {warn}')

    print(f'[INFO] 已有值跳过: {already} | 本次可回填: {len(fills)} | 未解: {len(unresolved)}')
    by_rule: dict[str, int] = {}
    for *_, label in fills:
        by_rule[label] = by_rule.get(label, 0) + 1
    print(f'[INFO] 命中分布: {by_rule}')
    for uid, name, fn, gid, label in fills[:10]:
        print(f'  + {name}({fn}) → {gid}  [{label}]')
    if len(fills) > 10:
        print(f'  … 其余 {len(fills) - 10} 条同上')
    for w in warnings:
        print(f'  ⚠ {w}')
    for name, fn, uid, reason in unresolved:
        print(f'  ✗ {name}({fn}) {uid}: {reason}')

    if dry_run:
        print('[DRY] 不写入。')
        return 0

    # ── 写 JSON 面（真相源 + 运行时副本）──
    texts = []
    for path in [SEED_JSON, *JSON_COPIES]:
        if not path.exists():
            print(f'[WARN] 副本缺失跳过: {path}')
            continue
        texts.append((path, path.read_text(encoding='utf-8')))
    SEED_JSON.write_text(json.dumps(raw, ensure_ascii=False), encoding='utf-8')
    for path in JSON_COPIES:
        if path.exists():
            path.write_text(json.dumps(raw, ensure_ascii=False), encoding='utf-8')
    print(f'[OK] JSON 面已写入: pets.json ×{1 + sum(1 for p in JSON_COPIES if p.exists())}')

    # ── 写 DB 面（pet_forms.game_pet_id + game_pet_id_maps 补行）──
    total_col = total_map = 0
    for db_path in DB_FACES:
        if not db_path.exists():
            print(f'[WARN] 库缺失跳过: {db_path}')
            continue
        conn = sqlite3.connect(db_path)
        conn.execute('BEGIN')
        try:
            cols = [r[1] for r in conn.execute('PRAGMA table_info(pet_forms)')]
            col_updates = 0
            if 'game_pet_id' in cols:
                for uid, name, fn, gid, _ in fills:
                    cur = conn.execute(
                        'UPDATE pet_forms SET game_pet_id = ? '
                        'WHERE form_uid = ? AND game_pet_id IS NULL',
                        (gid, uid),
                    )
                    col_updates += cur.rowcount
            map_updates = 0
            for uid, name, fn, gid, _ in fills:
                exists = conn.execute(
                    'SELECT 1 FROM game_pet_id_maps '
                    'WHERE game_base_conf_id = ? AND local_pet_form_uid = ? LIMIT 1',
                    (gid, uid),
                ).fetchone()
                if exists:
                    continue
                owner = conn.execute(
                    'SELECT local_pet_form_uid FROM game_pet_id_maps '
                    'WHERE game_base_conf_id = ? LIMIT 1',
                    (gid,),
                ).fetchone()
                if owner and owner[0] != uid:
                    continue  # gid 已属其他形态：串号清理另行登记，勿加剧
                conn.execute(
                    'INSERT INTO game_pet_id_maps '
                    '(game_base_conf_id, local_pet_form_uid, is_player_version) VALUES (?, ?, 0)',
                    (gid, uid),
                )
                map_updates += 1
            conn.commit()
            total_col += col_updates
            total_map += map_updates
            print(f'[OK] {db_path.name}: game_pet_id +{col_updates} / map +{map_updates}')
        except Exception as exc:  # noqa: BLE001
            conn.rollback()
            print(f'[FAIL] {db_path.name}: {exc}（已回滚）')
            return 1
        finally:
            conn.close()

    print(f'[DONE] 列回填 {total_col} 行 / map 补行 {total_map} 行 / 耗时 {time.time() - t0:.1f}s')
    print(f'[DONE] 未解 {len(unresolved)} 条 → 登记数据债（docs/数据债台账.md）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
