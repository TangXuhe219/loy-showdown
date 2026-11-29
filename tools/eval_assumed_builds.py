"""敌方假设配装「前后对照」离线评测器（ADR-093 验收工具，2026-10-11）。

核心口径：旧假设（图鉴威力 top-4）与新假设（wiki PVP 携带率 top-4）都是
**精灵身份的确定性函数**——不需要实机打两遍，对**同一批历史实局**离线重放两套
假设，以局内敌方**实际使用过的技能**为真值做**配对比较**（每条技能 = 一个配对
伯努利样本；汇总给命中率 + 配对不一致计数，可套 McNemar）。

真值与归属（显式口径，禁止模糊）：
- 真值 = 结构化回合里 opponentAction.skillId（敌方实际打出的技能）；
- 归属到敌方精灵 = 技能学习面唯一命中（该技能只有名单里一只敌方精灵能学 → 归属；
  多方共修 / 无人可学 → 丢弃该样本并在报告计数，不猜）。
- 敌方精灵名单 = opponentTeamSnapshot 侧（side 1）的精灵名；快照里携带的技能
  **不当真值**（助手局快照含假设填充——正是被测对象本身）。

用法：
  # 1. 从桌面端 WebView2 localStorage(WAL) 提取对局记录
  python tools/eval_assumed_builds.py extract \
      --leveldb "C:/Users/<user>/AppData/Local/com.loyshowdown.desktop/EBWebView/Default/Local Storage/leveldb" \
      --out tools/reports/battle_records_export.json

  # 2. 评测两套假设的配对命中率
  python tools/eval_assumed_builds.py eval \
      --records tools/reports/battle_records_export.json \
      --report tools/reports/assumed_builds_eval.json

数据依赖（均在仓内）：assets/seed_data/pets.json / skills.json / training_reference.json。
"""
from __future__ import annotations

import argparse
import difflib
import json
import re
import struct
import sys
from collections import defaultdict
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
SEED = PROJECT_ROOT / 'assets' / 'seed_data'
OLD_MEANING = 'dex_power_top4'
NEW_MEANING = 'wiki_usage_top4'


# ──────────────────────────── 提取：LevelDB WAL ────────────────────────────

def _iter_log_fragments(data: bytes):
    """LevelDB log 文件（32KB 块；记录头 = checksum4 + len2 + type1）。"""
    block_size = 32768
    pos = 0
    while pos + 7 <= len(data):
        # 记录头不允许跨块：跨块时补零跳到下一块
        if pos % block_size + 7 > block_size:
            pos = (pos // block_size + 1) * block_size
            continue
        _checksum, length, typ = struct.unpack('<IHB', data[pos:pos + 7])
        payload = data[pos + 7:pos + 7 + length]
        pos += 7 + length
        if typ == 0 or length == 0:
            pos = (pos // block_size + 1) * block_size
            continue
        yield typ, payload


def _reassemble_records(data: bytes) -> list[bytes]:
    out: list[bytes] = []
    buf = b''
    for typ, payload in _iter_log_fragments(data):
        buf += payload
        if typ == 1:  # FULL
            out.append(buf)
            buf = b''
        elif typ == 4:  # LAST
            out.append(buf)
            buf = b''
        # FIRST(2)/MIDDLE(3) 继续累积
    return out


def _read_varint(buf: bytes, i: int) -> tuple[int, int]:
    shift = 0
    val = 0
    while i < len(buf):
        b = buf[i]
        i += 1
        val |= (b & 0x7F) << shift
        if not (b & 0x80):
            return val, i
        shift += 7
    raise ValueError('varint 越界')


def _iter_batch_entries(rec: bytes):
    """WriteBatch：seq8 + count4 + [kind1 + klen(varint) + key + vlen(varint) + value]。
    kind 0 = 删除（无 value 字段——不跳过会让后续条目错位）。"""
    if len(rec) < 12:
        return
    i = 12
    while i < len(rec):
        kind = rec[i]
        i += 1
        klen, i = _read_varint(rec, i)
        key = rec[i:i + klen]
        i += klen
        if kind == 0:
            yield kind, key, b''
            continue
        vlen, i = _read_varint(rec, i)
        value = rec[i:i + vlen]
        i += vlen
        yield kind, key, value


def _decode_value(value: bytes):
    """localStorage 值：可选 1 字节 charset 标记（0x00=UTF-16LE / 0x01=UTF-8，实测
    tauri/WebView2 两态）+ JSON 文本。"""
    for skip in (0, 1):
        raw = value[skip:]
        for enc in ('utf-16-le', 'utf-8'):
            if enc == 'utf-16-le' and len(raw) % 2 == 1:
                continue
            try:
                text = raw.decode(enc)
            except UnicodeDecodeError:
                continue
            if text.startswith('[') or text.startswith('{'):
                return text
    return None


def extract_battles(leveldb_dir: Path) -> list[dict]:
    """从 localStorage LevelDB（优先 WAL；.ldb 为 snappy 压缩暂不支持）提取 loy.battles.v1。"""
    best: list[dict] | None = None
    logs = sorted(leveldb_dir.glob('*.log'))
    for log_file in logs:
        data = log_file.read_bytes()
        for rec in _reassemble_records(data):
            try:
                entries = list(_iter_batch_entries(rec))
            except ValueError:
                continue
            for kind, key, value in entries:
                if kind != 1 or not key.endswith(b'loy.battles.v1'):
                    continue
                text = _decode_value(value)
                if not text:
                    continue
                try:
                    arr = json.loads(text)
                except json.JSONDecodeError:
                    continue
                if isinstance(arr, list):
                    best = arr  # WAL 追加序 = 后写覆盖前写
    return best or []


# ──────────────────────────── 评测：配对命中率 ────────────────────────────

def load_seed():
    pets = json.loads((SEED / 'pets.json').read_text(encoding='utf-8'))['pets']
    skills = json.loads((SEED / 'skills.json').read_text(encoding='utf-8'))
    skills = skills.get('skills', skills if isinstance(skills, list) else [])
    training = json.loads((SEED / 'training_reference.json').read_text(encoding='utf-8'))
    return pets, skills, training


def build_indexes(pets, skills, training):
    skill_by_id = {s['id']: s for s in skills}
    skill_by_name: dict[str, list[int]] = defaultdict(list)
    for s in skills:
        skill_by_name[s['name']].append(s['id'])
    # pet_name → 主形态记录
    form_by_name = {}
    learnset_by_name: dict[str, set[int]] = {}
    for fam in pets:
        for form in fam['forms']:
            name = form.get('pet_name')
            if not name:
                continue
            learnset_by_name.setdefault(name, set()).update(
                l.get('skill_id') or l.get('skillId') for l in form.get('skills', []) if (l.get('skill_id') or l.get('skillId'))
            )
            if name not in form_by_name or not (form.get('form_name') or ''):
                form_by_name.setdefault(name, form)
                if not (form.get('form_name') or ''):
                    form_by_name[name] = form
    return skill_by_id, skill_by_name, form_by_name, learnset_by_name, training


def _power_of(s: dict) -> float:
    """威力字段兼容数字 / {type,value} / null（skills.json 契约）。"""
    p = s.get('power')
    if isinstance(p, dict):
        return float(p.get('value') or 0)
    return float(p or 0)


def top4_power(learnset: set[int], skill_by_id) -> set[int]:
    pool = [skill_by_id[i] for i in learnset if i in skill_by_id]
    atk = [s for s in pool if s.get('category') in ('physical', 'magical') and _power_of(s) > 0]
    atk.sort(key=lambda s: (-_power_of(s), s.get('name') or ''))
    return {s['id'] for s in atk[:4]}


def top4_wiki(name: str, learnset: set[int], skill_by_id, training) -> set[int]:
    entry = None
    gid = training.get('by_pet_name', {}).get(name)
    if gid:
        entry = training.get('forms', {}).get(gid)
    scene = (entry or {}).get('scenes', {}).get('pvp') or {}
    usage = {u['id']: u['count'] for u in scene.get('skills', [])}
    if not usage:
        return set()
    pool = [skill_by_id[i] for i in learnset if i in skill_by_id]
    atk = [s for s in pool if s.get('category') in ('physical', 'magical') and _power_of(s) > 0]
    if not any(usage.get(s['id'], 0) > 0 for s in atk):
        return set()
    atk.sort(key=lambda s: (-usage.get(s['id'], 0), -_power_of(s), s.get('name') or ''))
    return {s['id'] for s in atk[:4]}


def parse_snapshot_pets(snapshot: str | None) -> list[str]:
    """opponentTeamSnapshot → 敌方精灵名列表（宽容解析，解析失败返回空）。"""
    if not snapshot:
        return []
    try:
        snap = json.loads(snapshot)
    except json.JSONDecodeError:
        return []
    names: list[str] = []
    # 常见形状：{sides:[{pets:[{spec:{name}}]},{...}]} 或 {sides:[...]}\n
    sides = snap.get('sides') if isinstance(snap, dict) else None
    if isinstance(sides, list) and len(sides) >= 2:
        for pet in sides[1].get('pets', []) or []:
            name = ((pet.get('spec') or {}).get('name')) or pet.get('name')
            if name:
                names.append(name)
    return names


# ──────────────────── 横幅 OCR 动作行解析与形近归一 ────────────────────

def _sim(a: str, b: str) -> float:
    """形近相似度（difflib 序列比；对横幅 OCR 形近字噪声实测优于 bigram）。"""
    return difflib.SequenceMatcher(None, a, b).ratio()


def fuzzy_best(token: str, candidates, threshold: float):
    """形近最佳匹配；低于阈值返回 None。"""
    best = None
    best_score = threshold
    for c in candidates:
        s = _sim(token, c)
        if s >= best_score:
            best, best_score = c, s
    return best


def attribute_use(
    pet_tok: str,
    sk_tok: str,
    learnset_by_name: dict,
    skill_by_id: dict,
    all_pet_names: list[str],
    our_names: set[str],
):
    """（精灵×技能）联合归因：候选精灵与其学习面技能互相消歧，取合计相似度最高。
    返回 (pet_name, skill_id) 或 None（含我方精灵 → ('OWN', None)）。"""
    scored = sorted(all_pet_names, key=lambda n: -_sim(pet_tok, n))
    best = None
    for name in scored[:5]:
        ps = _sim(pet_tok, name)
        if ps < 0.45:
            break
        if name in our_names:
            if best is None:
                return 'OWN', None
            break
        learn = learnset_by_name.get(name, set())
        for sid in learn:
            s = skill_by_id.get(sid)
            if not s:
                continue
            ss = _sim(sk_tok, s.get('name') or '')
            if ss < 0.4:
                continue
            comb = ps + ss
            if best is None or comb > best[0]:
                best = (comb, name, sid)
    return (best[1], best[2]) if best else None


# 动作行（parseBannerText 产物，OCR 噪声）：「<ownerNick>的<petName>使出了[★N|有N应对！]<skill>[!！]」
ACTION_RE = re.compile(r'^(.+?)的([^的]+?)使出了(.+)$')
TIER_RE = re.compile(r'^(?:★\s*\d+|有[0-9之有对应对!！]*|[0-9]+应对[!！]?)+')
USABLE_SKILL_RE = re.compile(r'[一-鿿]{2,8}')


def parse_action_lines(record: dict) -> list[tuple[str, str, str]]:
    """→ [(owner_token, pet_token, skill_token)]（技能侧已剥等级前缀与标点）。"""
    out = []
    for t in record.get('turns') or []:
        for line in t.get('events') or []:
            m = ACTION_RE.match(line.strip())
            if not m:
                continue
            owner, pet, sk = m.group(1), m.group(2), m.group(3)
            sk = TIER_RE.sub('', sk).strip('!！:：.。、 ')
            # 技能名取首个形近汉字段（滤残留噪声尾）
            sm = USABLE_SKILL_RE.search(sk)
            if not sm:
                continue
            out.append((owner, pet, sm.group(0)))
    return out


def load_our_pet_names(teams_path: str | None) -> set[str]:
    """用户已保存队伍里的精灵名（用于把我方精灵从样本里剔除）。"""
    if not teams_path:
        return set()
    try:
        data = json.loads(Path(teams_path).read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError):
        return set()
    names: set[str] = set()

    def walk(node):
        if isinstance(node, dict):
            for k, v in node.items():
                if k in ('name', 'petName', 'pet_name') and isinstance(v, str):
                    names.add(v)
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    walk(data)
    return names


def eval_records(records: list[dict], indexes, our_names: set[str]) -> dict:
    skill_by_id, skill_by_name, form_by_name, learnset_by_name, training = indexes
    all_pet_names = list(learnset_by_name.keys())
    per_pair = []  # (pet, old_hit, new_hit, used_skill)
    skipped = defaultdict(int)
    battles_with_truth = 0
    for rec in records:
        lines = parse_action_lines(rec)
        if not lines:
            skipped['no_action_lines'] += 1
            continue
        used: set[tuple[str, int]] = set()
        for _owner, pet_tok, sk_tok in lines:
            if len(pet_tok.strip()) < 2:
                skipped['pet_token_noise'] += 1
                continue
            got = attribute_use(pet_tok, sk_tok, learnset_by_name, skill_by_id, all_pet_names, our_names)
            if got is None:
                skipped['use_unattributable'] += 1
                continue
            pet, sid = got
            if pet == 'OWN':
                skipped['own_pet'] += 1
                continue
            used.add((pet, sid))
        if not used:
            skipped['battle_no_attributed_uses'] += 1
            continue
        battles_with_truth += 1
        for pet, sid in used:
            learn = learnset_by_name[pet]
            old4 = top4_power(learn, skill_by_id)
            new4 = top4_wiki(pet, learn, skill_by_id, training)
            if not new4:
                skipped['pet_not_in_wiki'] += 1
                continue
            per_pair.append({
                'pet': pet,
                'skill_id': sid,
                'old_hit': int(sid in old4),
                'new_hit': int(sid in new4),
            })
    n = len(per_pair)
    old_hit = sum(p['old_hit'] for p in per_pair)
    new_hit = sum(p['new_hit'] for p in per_pair)
    old_only = sum(1 for p in per_pair if p['old_hit'] and not p['new_hit'])
    new_only = sum(1 for p in per_pair if p['new_hit'] and not p['old_hit'])
    by_pet = defaultdict(lambda: [0, 0, 0])
    for p in per_pair:
        row = by_pet[p['pet']]
        row[0] += 1
        row[1] += p['old_hit']
        row[2] += p['new_hit']
    return {
        'battles_total': len(records),
        'battles_with_truth': battles_with_truth,
        'pairs': n,
        'old_hit_rate': round(old_hit / n, 4) if n else None,
        'new_hit_rate': round(new_hit / n, 4) if n else None,
        'discordant': {'old_only': old_only, 'new_only': new_only},
        'skipped': dict(skipped),
        'by_pet_top15': sorted(
            (
                {'pet': k, 'pairs': v[0], 'old': round(v[1] / v[0], 3), 'new': round(v[2] / v[0], 3)}
                for k, v in by_pet.items()
            ),
            key=lambda r: -r['pairs'],
        )[:15],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='cmd', required=True)

    p_ex = sub.add_parser('extract', help='从 WebView2 localStorage WAL 提取对局记录')
    p_ex.add_argument('--leveldb', required=True, help='EBWebView/Default/Local Storage/leveldb 目录')
    p_ex.add_argument('--out', required=True, help='输出 JSON（BattleRecord 数组）')

    p_ev = sub.add_parser('eval', help='两套假设配对命中率评测')
    p_ev.add_argument('--records', required=True, help='extract 产出的记录 JSON')
    p_ev.add_argument('--report', default='tools/reports/assumed_builds_eval.json')
    p_ev.add_argument('--teams', default=None, help='用户已保存队伍 JSON（剔除我方精灵样本）')

    args = parser.parse_args()
    if args.cmd == 'extract':
        records = extract_battles(Path(args.leveldb))
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(records, ensure_ascii=False), encoding='utf-8')
        with_snap = sum(1 for r in records if r.get('opponentTeamSnapshot'))
        with_turns = sum(1 for r in records if r.get('structuredTurns'))
        print(f'提取 {len(records)} 场（对手快照 {with_snap} · 结构化回合 {with_turns}）→ {out}')
        return 0

    records = json.loads(Path(args.records).read_text(encoding='utf-8'))
    our_names = load_our_pet_names(args.teams)
    result = eval_records(records, build_indexes(*load_seed()), our_names)
    report = Path(args.report)
    report.parent.mkdir(parents=True, exist_ok=True)
    report.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: v for k, v in result.items() if k != 'by_pet_top15'}, ensure_ascii=False, indent=2))
    print(f'→ {report}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
