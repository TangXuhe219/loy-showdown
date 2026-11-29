# -*- coding: utf-8 -*-
"""手动记录 × 协议施放事件 对位挖掘器（CORR-RECOG-021 立项 · 2026-10-12）。

目的：用户手动记录的 timeline（哪只精灵用了什么技能，金标准）与协议施放事件
（技能施放事件：[(簇, skillId)] / 回合动作 0x1322 skill=Some(id)，带时间戳）做
**时间对位**，批量产出 id→名 定案（skill_id_alias.json 的 774 条 unresolved 随使用收敛）
与归属候选（id→精灵）。

对位算法（锚定-消歧-投票，纯离线）：
  1. 逐局（header/result 分界）按回合记录切窗口：(上一回合 commit, 本回合 commit]；
  2. **锚定**：窗口内恰 1 个施放 id × 恰 1 个记录技能名 ⇒ 直接配对（高置信）；
  3. **消歧**：多对多窗口用已知配对做减法（已知 A=X 则 B=Y），迭代至不动点；
  4. **投票**：同一 id 多次指向同名 ⇒ 置信升级；指向不同名 ⇒ 冲突（一 id 一名铁律，
     记入 conflicts，不写入）。

置信分级（对齐 docs/data/skill_id_alias.md 口径）：
  high   = 多次一致（≥2 票）；
  medium = 单次锚定/消歧推理（1 票）；
  冲突/等票多解 ⇒ 只报告不写入。

用法（从仓库根运行）：
  python tools/mine_manual_records.py             # 报告（不写入）
  python tools/mine_manual_records.py --apply     # high 置信无冲突条目写入 skill_id_alias.json

写入方式对齐 tools/build_skill_names_from_game.py（仓库过审惯用法：Path.write_text）。
"""
import argparse
import glob
import json
import os
import re
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
LOG_DIR = Path(os.path.expandvars(r'%LOCALAPPDATA%\com.loyshowdown.desktop\logs'))
ALIAS_OUT = REPO / 'desktop' / 'web' / 'packages' / 'desktop-app' / 'public' / 'data' / 'skill_id_alias.json'
REPORT_OUT = REPO / 'docs' / 'data' / 'skill_id_mining_report.json'

TS_RE = re.compile(r'\[(\d{4}-\d{2}-\d{2})\]\[(\d{2}:\d{2}:\d{2})\]')
ROUND_RE = re.compile(r'\[manual-log\] round (\{.*\})\s*$')
BOUND_RE = re.compile(r'\[manual-log\] (?:header|result) (\{.*\})\s*$')
CAST_RE = re.compile(r'技能施放事件：\[(.*)\]\s*$')
CAST_TUPLE_RE = re.compile(r'\((\d+), Some\((\d+)\)')
ACT_RE = re.compile(r'回合动作（0x1322）：.*skill=Some\((\d+)\)')
# CORR-RECOG-021 横幅双子源：①F-43① 仲裁行=id↔横幅名**直对**（显示侧已裁定视觉为准）；
# ②横幅原始 OCR 行「使出了Y」段 ±3s 锚定施放 id（OCR 有噪声，靠多次一致收敛）。
F43_RE = re.compile(r'协议×视觉仲裁（F-43①）：#(\d+) 映射「[^」]*」≠ 横幅「([^」]+)」')
BANNER_RAW_RE = re.compile(r'横幅原始OCR 变化(?:（watcher）)?：ally="([^"]*)" enemy="([^"]*)"')
SKILL_SEG_RE = re.compile(r'使出了([★食☆*冷會ォ]?\s*\d*\s*[^！!，,。]+)')
STAR_PREFIX_RE = re.compile(r'^[★食☆*冷會ォ]\s*\d*\s*')
ROUND_GAP_S = 150  # 回合窗口最大回溯（秒）
BANNER_ANCHOR_S = 3  # 横幅原文 × 施放事件对位窗口（秒）


def parse_ts(line: str):
    m = TS_RE.search(line[:30])
    if not m:
        return None
    try:
        return datetime.strptime(f'{m.group(1)} {m.group(2)}', '%Y-%m-%d %H:%M:%S').timestamp()
    except ValueError:
        return None


def timeline_skill_names(round_obj: dict):
    """回合记录里的技能名（kind='skill' 且无箭头前缀 = 纯技能；返回 (pet, name)）。

    排除项（首轮实测污染源）：「换人」是动作不是技能名（技能池头部固定条目，
    混入后把一堆 id 错配成"换人"）；箭头复合文本（换人→X/进化→X/共鸣→X）同理。
    """
    out = []
    for e in round_obj.get('timeline') or []:
        if e.get('kind') != 'skill':
            continue
        text = (e.get('text') or '').strip()
        if not text or '→' in text or '☠' in text or '✦' in text:
            continue
        if text in ('换人',):  # 技能池头部动作条目，非技能名（首轮实测污染源）
            continue
        if len(text) < 2 or text.isdigit():
            continue  # 单字/纯数字非技能名
        out.append(((e.get('pet') or '').strip(), name_snap(text)))
    return out


def load_logs():
    lines = []
    for fp in sorted(glob.glob(os.path.join(str(LOG_DIR), 'assistant.log*'))):
        try:
            lines.extend(Path(fp).read_text(encoding='utf-8', errors='replace').splitlines())
        except OSError:
            continue
    return lines


def load_vocab():
    """技能名词表（text_templates.json skill_name 553 词 + 现表名）——OCR 噪声归一用。"""
    words = set()
    p = REPO / 'assets' / 'seed_data' / 'text_templates.json'
    try:
        d = json.loads(p.read_text(encoding='utf-8'))
        for t in d.get('templates', []):
            if t.get('category') == 'skill_name' and t.get('text'):
                words.add(t['text'].strip())
    except (OSError, json.JSONDecodeError):
        pass
    return words


VOCAB = load_vocab()


def name_snap(name: str) -> str:
    """OCR 噪声归一到词表（实战样本驱动：「有热身/有1热身/有的身」→「热身」、
    「量灭」→「湮灭」、"有3下注"→「下注」）：
    ①词表命中原样；②名内含词表词 ⇒ 最长者归一（消「有X/有N X」前缀垃圾）；
    ③编辑距离 ≤1 单候选 ⇒ 归一（消形近字）；否则原样（低置信，靠票数说话）。"""
    n = name.strip()
    if not n or n in VOCAB:
        return n
    hits = [w for w in VOCAB if w in n]
    if hits:
        return max(hits, key=len)
    close = [w for w in VOCAB if abs(len(w) - len(n)) <= 1 and lev(n, w) <= 1]
    if len(close) == 1:
        return close[0]
    return n


def lev(a: str, b: str) -> int:
    m, n = len(a), len(b)
    dp = list(range(n + 1))
    for i in range(1, m + 1):
        prev, dp[0] = dp[0], i
        for j in range(1, n + 1):
            cur = dp[j]
            dp[j] = min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] != b[j - 1]))
            prev = cur
    return dp[n]


def name_sane(name: str) -> bool:
    """候选名健全闸（OCR 碎片拒收；实战样本驱动）：
    「司应对」「有应对|防」类碎片拒收——「应对」非开头/含竖线问号/过长均非技能名。
    「应对！X」「下注·暗」类真名放行。"""
    if len(name) < 2 or len(name) > 10:
        return False
    if any(ch in name for ch in '|？｜\\/'):
        return False
    if name.isdigit():
        return False
    if '应对' in name and not name.startswith('应对'):
        return False
    if name in ('应对', '应对！'):  # 类别标记/断段，非技能名
        return False
    return True


def mine(lines):
    rounds = []
    casts = []
    bounds = []
    f43_pairs = []   # 源A：F-43① 仲裁行直对 (id, 横幅名)——显示侧已裁定视觉为准，记 2 票
    banner_raw = []  # 源B：横幅原文「使出了Y」段 (t, Y)——±3s 锚定施放 id
    for line in lines:
        t = parse_ts(line)
        if t is None:
            continue
        m = ROUND_RE.search(line)
        if m:
            try:
                obj = json.loads(m.group(1))
            except json.JSONDecodeError:
                continue
            rounds.append({'t': t, 'skills': timeline_skill_names(obj)})
            continue
        if BOUND_RE.search(line):
            bounds.append(t)
            continue
        m = F43_RE.search(line)
        if m:
            name = m.group(2).strip()
            if name_sane(name):
                f43_pairs.append((int(m.group(1)), name_snap(name)))
            continue
        m = BANNER_RAW_RE.search(line)
        if m:
            for seg in SKILL_SEG_RE.findall(f'{m.group(1)} {m.group(2)}'):
                name = STAR_PREFIX_RE.sub('', seg).strip()
                if name_sane(name) and name != '换人':
                    banner_raw.append((t, name_snap(name)))
            continue
        m = CAST_RE.search(line)
        if m:
            ids = [int(sid) for _, sid in CAST_TUPLE_RE.findall(m.group(1))]
            if ids:
                casts.append({'t': t, 'ids': ids})
            continue
        m = ACT_RE.search(line)
        if m:
            casts.append({'t': t, 'ids': [int(m.group(1))]})
    rounds.sort(key=lambda r: r['t'])
    casts.sort(key=lambda c: c['t'])
    bounds = sorted(set(bounds))

    # 窗口对位：每回合 (上一回合/边界, 本回合] 内的施放 id 多重集
    windows = []
    for i, r in enumerate(rounds):
        lo = rounds[i - 1]['t'] if i > 0 else r['t'] - ROUND_GAP_S
        for b in bounds:  # 边界截断（防跨局串窗）
            if lo < b <= r['t']:
                lo = b
        lo = max(lo, r['t'] - ROUND_GAP_S)
        ids = []
        for c in casts:
            if lo < c['t'] <= r['t']:
                ids.extend(c['ids'])
        names = [n for _, n in r['skills']]
        if ids and names:
            windows.append({'t': r['t'], 'ids': ids, 'names': names, 'pets': r['skills']})

    # 与现表对照分类（先取表——作为消歧种子，见下）
    try:
        alias_doc = json.loads(ALIAS_OUT.read_text(encoding='utf-8'))
        existing = {**alias_doc.get('aliases', {}), **alias_doc.get('overrides', {})}
    except (OSError, json.JSONDecodeError):
        existing = {}

    # 锚定 + 消歧迭代（**现表种子**：已知 id 的名字在窗口里先做减法）
    pairs = {}
    votes = defaultdict(Counter)
    pet_votes = defaultdict(Counter)
    anchor_wins = 0
    seeded = {int(k): v for k, v in existing.items() if str(k).isdigit() and v}

    # 二段式：①严格 1:1 锚定；②残差窗口共现投票（top ≥2 票且 ≥2× 次名才收——
    # 首轮实测纯 1:1 锚定 506 窗仅 6 对，774 条待解 id 恰好都在多对多窗口里，
    # 需共现统计破局但带边距闸防「聚能类高频 id 污染」）。
    cooc: dict[int, Counter] = defaultdict(Counter)
    for _ in range(8):
        changed = False
        for w in windows:
            ids = list(w['ids'])
            names = list(w['names'])
            for pid, pname in list({**seeded, **pairs}.items()):
                if pid in ids and pname in names:
                    ids.remove(pid)
                    names.remove(pname)
            if len(ids) == 1 and len(names) == 1:
                pid, pname = ids[0], names[0]
                votes[pid][pname] += 1
                if pid not in pairs:
                    pairs[pid] = pname
                    changed = True
                    anchor_wins += 1
                for pet, nm in w['pets']:
                    if nm == pname and pet:
                        pet_votes[(pid, pname)][pet] += 1
                continue
            # ②残差共现计数（整窗一次性记，迭代轮里不重复记——靠外层 flag 防重）
            if not w.get('counted'):
                w['counted'] = True
                for pid in set(ids):
                    if pid in seeded or pid in pairs:
                        continue
                    for nm in set(names):
                        if nm in seeded.values() or nm in pairs.values():
                            continue
                        cooc[pid][nm] += 1
        # 从共现表提强证据配对（≥2 票且 ≥2× 次名）
        for pid, cnt in cooc.items():
            if pid in pairs or pid in seeded:
                continue
            ranked = cnt.most_common()
            if ranked and ranked[0][1] >= 2 and (len(ranked) == 1 or ranked[0][1] >= ranked[1][1] * 2):
                pairs[pid] = ranked[0][0]
                votes[pid][ranked[0][0]] += ranked[0][1]
                changed = True
        if not changed:
            break

    # 横幅双子源（CORR-RECOG-021）：
    # 源A F-43① 直对（显示侧已裁定「视觉为准」⇒ 2 票/条）；
    # 源B 原文±3s 锚定（OCR 有噪，仅 1:1 唯一命中才记 1 票——宁缺勿错）。
    for pid, pname in f43_pairs:
        votes[pid][pname] += 2
        if pid not in pairs and pid not in seeded:
            pairs[pid] = pname
    banner_anchor_wins = 0
    for t, pname in banner_raw:
        near = {pid for c in casts if abs(c['t'] - t) <= BANNER_ANCHOR_S for pid in c['ids']}
        near = {p for p in near if p not in seeded and p not in pairs}
        if len(near) == 1:
            pid = next(iter(near))
            votes[pid][pname] += 1
            banner_anchor_wins += 1

    # 冲突判定（一 id 一名铁律）
    conflicts = {}
    resolved = {}
    for pid, cnt in votes.items():
        ranked = cnt.most_common()
        if len(ranked) > 1 and ranked[0][1] == ranked[1][1]:
            conflicts[str(pid)] = {n: c for n, c in ranked}
            continue
        name, n = ranked[0]
        if len(ranked) > 1 and n < ranked[1][1] * 2:
            conflicts[str(pid)] = {n2: c2 for n2, c2 in ranked}
            continue
        resolved[pid] = {
            'name': name,
            'votes': n,
            'confidence': 'high' if n >= 2 else 'medium',
            'rivals': {n2: c2 for n2, c2 in ranked[1:]},
        }

    # 与现表对照分类（existing 已在锚定前装载为消歧种子）
    confirmed, override_cand = [], []
    for pid, info in sorted(resolved.items()):
        cur = existing.get(str(pid), '')
        rec = {'id': pid, 'name': info['name'], 'votes': info['votes'],
               'confidence': info['confidence'], 'current': cur or '（未收录）'}
        (confirmed if cur == info['name'] else override_cand).append(rec)

    # 归属候选（id→精灵；同名多宠=共享技能标注不传播）
    attribution = []
    for (pid, pname), cnt in pet_votes.items():
        if pid not in resolved or resolved[pid]['name'] != pname:
            continue
        ranked = cnt.most_common()
        attribution.append({'id': pid, 'name': pname,
                            'pets': {p: c for p, c in ranked},
                            'unique': len(ranked) == 1})

    return {
        'stats': {
            'log_lines': len(lines),
            'rounds': len(rounds),
            'cast_events': len(casts),
            'windows': len(windows),
            'anchor_pairs': anchor_wins,
            'f43_direct': len(f43_pairs),
            'banner_anchored': banner_anchor_wins,
            'votes_total': sum(sum(c.values()) for c in votes.values()),
        },
        'confirmed': confirmed,
        'override_candidates': override_cand,
        'conflicts': conflicts,
        'attribution': sorted(attribution, key=lambda a: -sum(a['pets'].values()))[:60],
    }


def apply_writes(report):
    try:
        doc = json.loads(ALIAS_OUT.read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError) as e:
        print(f'别名表读取失败，不写入：{e}')
        return
    doc.setdefault('overrides', {})
    doc.setdefault('aliases', {})
    doc.setdefault('unresolved', {})
    n = 0
    for rec in report['override_candidates']:
        if rec['confidence'] != 'high':
            continue
        # 写侧闸（对齐 Rust skill_alias_observe / CORR-RECOG-021）：
        # **只填缺口，不覆盖现表**——观测源（挖掘）不得推翻既有名；
        # 覆盖现表仅限人工修正通道（面板改名 → manual_correction_set_skill_name）。
        # **词表门槛**：缺口填补须名 ∈ 词表（553 技能名词表）——「有2水地」「夜府社息」
        # 类 OCR 碎片永不自动定案（宁缺勿错，留报告等人裁）。
        if rec['current'] != '（未收录）':
            continue
        if rec['name'] not in VOCAB:
            continue
        key = str(rec['id'])
        doc['unresolved'].pop(key, None)
        doc.get('conflicts', {}).pop(key, None)
        doc['overrides'][key] = rec['name']
        doc['aliases'][key] = rec['name']
        n += 1
    doc.setdefault('stats', {})
    doc['stats']['unresolved'] = len(doc['unresolved'])
    doc['stats']['overrides'] = len(doc['overrides'])
    doc['stats']['aliases'] = len(doc['aliases'])
    ALIAS_OUT.parent.mkdir(parents=True, exist_ok=True)
    ALIAS_OUT.write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'已写入 {n} 条定案（仅 high，冲突/medium 不写）→ {ALIAS_OUT}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--apply', action='store_true', help='high 置信无冲突条目写入别名表')
    args = ap.parse_args()
    report = mine(load_logs())
    s = report['stats']
    print(f"日志 {s['log_lines']} 行 / 回合记录 {s['rounds']} / 施放事件 {s['cast_events']} / 对位窗口 {s['windows']}")
    print(f"锚定配对 {s['anchor_pairs']} · 总投票 {s['votes_total']}")
    print(f"\n== 与现表一致（确认）{len(report['confirmed'])} 条 ==")
    for r in report['confirmed'][:10]:
        print(f"  #{r['id']} = {r['name']}（票{r['votes']}）")
    print(f"\n== 可写入定案（新增/覆盖）{len(report['override_candidates'])} 条 ==")
    for r in report['override_candidates'][:25]:
        print(f"  [{r['confidence']:6s}] #{r['id']} → {r['name']}（票{r['votes']}，现表={r['current']}）")
    print(f"\n== 冲突（一 id 多名，不写入）{len(report['conflicts'])} 条 ==")
    for pid, names in list(report['conflicts'].items())[:10]:
        print(f"  #{pid}: {names}")
    print(f"\n== 归属候选（id→精灵）前 15 ==")
    for a in report['attribution'][:15]:
        tag = '唯一' if a['unique'] else '共享'
        print(f"  [{tag}] #{a['id']} {a['name']} → {a['pets']}")
    REPORT_OUT.parent.mkdir(parents=True, exist_ok=True)
    REPORT_OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'\n完整报告 → {REPORT_OUT}')
    if args.apply:
        apply_writes(report)


if __name__ == '__main__':
    main()
