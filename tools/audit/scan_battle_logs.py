#!/usr/bin/env python3
"""T2′ 预筛器 v2(CORR-BATTLE-010):机器筛可疑局,人只看可疑的。

v2 关键校准(修正 v1 的假警报):
- 「应对」从「带了就报警」改为**逐回合期望匹配**——同回合内一方用出应对技能、
  且对手使用了匹配类别(应对状态→status / 应对防御→defense / 应对攻击→物理或魔法),
  则本回合**应**出现「应对成功」;没有 = 嫌疑(局+回合+技能点名)。
- 其余启发式保留:0 威力直伤 / 攻击技恒伤0 / 伤害离群 / 怪异关键词 / 覆盖普查。

输出:可疑清单 md(按规则分组) + 应对专项统计表(每技能 使用/应触发/实触发)。
"""
import argparse
import json
import re
import sqlite3
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

USE_RE = re.compile(r'^\s*p(\d)\s+\S+\s+使用\s+([^（(]+)（')
TURN_RE = re.compile(r'═══\s*行动回合\s*(\d+)')
DMG_RE = re.compile(r'造成\s*(-?\d+)\s*伤害')
WEIRD_RE = re.compile(r'panic|NaN|异常|失败')
COUNTER_OK = re.compile(r'应对成功')
EXPECT_CATEGORY = {
    'counter_status': {'status'},
    'counter_defense': {'defense'},
    'counter_attack': {'physical', 'magical'},
}


def safe(rel: str) -> Path:
    q = Path(rel).resolve()
    if not q.is_relative_to(ROOT):
        raise SystemExit(f'路径越界被拒: {q}')
    return q


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--logs', required=True)
    ap.add_argument('--out', required=True)
    args = ap.parse_args()
    logs_dir = safe(args.logs)
    out_path = safe(args.out)

    db = sqlite3.connect(str(safe('.dev_data/loy_showdown.sqlite')))
    skill_meta = {r[0]: {'power': r[1] or 0, 'category': r[2] or 'status', 'counter': r[3] or 'none'}
                  for r in db.execute('SELECT name, power_value, category, counter_type FROM skills')}
    db.close()

    suspects = defaultdict(list)
    dmg_by_skill = defaultdict(list)
    used_skills, used_traits = set(), set()
    counter_stat = defaultdict(lambda: {'used': 0, 'expected': 0, 'triggered': 0})
    miss_turns = []
    n_games = 0

    for log_path in sorted(logs_dir.glob('game_*.log')):
        if log_path.name.endswith('.replay.log'):
            continue
        game = log_path.stem
        replay_path = log_path.with_suffix('.replay.json')
        labels = ''
        if replay_path.exists():
            try:
                rj = json.loads(replay_path.read_text(encoding='utf-8'))
                labels = f"{rj.get('team0', {}).get('label')}/{rj.get('team1', {}).get('label')}"
            except Exception:
                pass
        text = log_path.read_text(encoding='utf-8')
        n_games += 1

        blocks, cur = [], []
        for line in text.splitlines():
            if TURN_RE.search(line):
                if cur:
                    blocks.append(cur)
                cur = [line]
            else:
                cur.append(line)
        if cur:
            blocks.append(cur)

        for block in blocks:
            turn_no = TURN_RE.search(block[0]).group(1)
            side_skills = defaultdict(list)
            for line in block:
                m = USE_RE.match(line)
                if m:
                    side, skill = int(m.group(1)), m.group(2).strip()
                    side_skills[side].append(skill)
                    used_skills.add(skill)
                for kw in re.findall(r'特性【([^】]+)】|「([^」]+)」特性触发', line):
                    n = next((g for g in kw if g), None)
                    if n:
                        used_traits.add(n)
                if WEIRD_RE.search(line):
                    suspects['怪异关键词'].append((game, f'{labels} {line.strip()[:80]}'))
            triggered = any(COUNTER_OK.search(l) for l in block)
            for side, uses in side_skills.items():
                opp = 1 - side
                opp_cats = {skill_meta.get(s, {}).get('category', 'status')
                            for s in side_skills.get(opp, [])}
                for skill in uses:
                    ct = skill_meta.get(skill, {}).get('counter', 'none')
                    if ct == 'none':
                        continue
                    st = counter_stat[skill]
                    st['used'] += 1
                    if triggered:
                        st['triggered'] += 1
                    need = EXPECT_CATEGORY.get(ct, set())
                    if opp_cats & need:
                        st['expected'] += 1
                        if not triggered:
                            miss_turns.append(
                                (game, turn_no, labels,
                                 f'p{side} {skill}({ct}) ← 对手出 {"、".join(sorted(opp_cats & need))} 却无「应对成功」'))

        last_used, per_game_last = None, {}
        for line in text.splitlines():
            m = USE_RE.match(line)
            if m:
                last_used = m.group(2).strip()
            dm = DMG_RE.search(line)
            if dm and last_used:
                d = int(dm.group(1))
                meta = skill_meta.get(last_used, {'power': 0, 'category': 'status'})
                if meta['power'] == 0 and meta['category'] in ('status', 'defense') and d > 0:
                    suspects['0威力技能造成伤害'].append((game, f'{labels} {last_used} → {d} 伤害'))
                if meta['power'] > 0 and d == 0:
                    per_game_last[last_used] = per_game_last.get(last_used, 0) + 1
                dmg_by_skill[last_used].append(d)
        for skill, cnt in per_game_last.items():
            if cnt >= 3:
                suspects['攻击技伤害恒0'].append((game, f'{labels} {skill} ×{cnt} 次 0 伤'))

    for skill, ds in sorted(dmg_by_skill.items()):
        if len(ds) < 20:
            continue
        med = sorted(ds)[len(ds) // 2]
        if med > 0 and max(ds) > 5 * med and max(ds) - min(ds) > 3 * med:
            suspects['同名技能伤害离群'].append(
                ('batch', f'{skill}: min={min(ds)} med={med} max={max(ds)} n={len(ds)}'))

    all_targets = set()
    for lf_name in ('tools/ml/training_data/review/lineups_v1.json',
                    'tools/ml/training_data/review/lineups_counter.json'):
        lf = safe(lf_name)
        if lf.exists():
            for team in json.loads(lf.read_text(encoding='utf-8')):
                all_targets.update(team.get('targets', '').split('/'))
    never_used = sorted(t for t in all_targets if t and t not in used_skills and t not in used_traits)

    with out_path.open('w', encoding='utf-8') as f:
        f.write(f'# T2′ 预筛报告 v2(批 {n_games} 局;检测器已校准,替代 v1)\n\n')
        f.write('> v1 的「应对零触发 5xx」为**假警报**(把「带技能」当「应触发」)。\n')
        f.write('> v2 改为逐回合期望匹配:应对技能用出 + 对手同回合使用匹配类别 → 应有「应对成功」。\n\n')
        f.write('## 应对专项统计(每技能:使用 / 应触发 / 实触发)\n\n')
        f.write('| 技能 | 类别 | 使用 | 应触发 | 实触发 | 判定 |\n|---|---|---|---|---|---|\n')
        for skill, st in sorted(counter_stat.items(), key=lambda kv: -kv[1]['expected']):
            ct = skill_meta.get(skill, {}).get('counter', '?')
            verdict = '✅' if (st['expected'] == 0 or st['triggered'] >= st['expected']) else f"⚠️ 漏 {st['expected'] - st['triggered']}"
            f.write(f"| {skill} | {ct} | {st['used']} | {st['expected']} | {st['triggered']} | {verdict} |\n")
        if not counter_stat:
            f.write('| (本批未观测到应对技能使用) | | | | | |\n')
        f.write(f'\n### 应触发而未触发清单({len(miss_turns)} 条,人工优先审)\n\n')
        for game, turn, labels, detail in miss_turns[:40]:
            f.write(f'- `{game}` 回合{turn} [{labels}] {detail}\n')
        if len(miss_turns) > 40:
            f.write(f'- …共 {len(miss_turns)} 条\n')

        f.write('\n## 其余可疑清单\n\n')
        for rule in ['0威力技能造成伤害', '攻击技伤害恒0', '同名技能伤害离群', '怪异关键词']:
            items = suspects.get(rule, [])
            f.write(f'### {rule}({len(items)})\n\n')
            for g, d in items[:20]:
                f.write(f'- `{g}` {d}\n')
            if len(items) > 20:
                f.write(f'- …共 {len(items)} 条\n')
            f.write('\n')
        f.write('## 覆盖普查\n\n')
        f.write(f'- 露面技能 {len(used_skills)} 种 / 特性 {len(used_traits)} 种\n')
        f.write(f'- 阵容目标未露面 {len(never_used)} 个\n')
        f.write('\n## 高频伤害一览(抽样用)\n\n')
        for skill, ds in sorted(dmg_by_skill.items(), key=lambda kv: -len(kv[1]))[:15]:
            med = sorted(ds)[len(ds) // 2]
            f.write(f'- {skill}: n={len(ds)} med={med} min={min(ds)} max={max(ds)}\n')

    print(f'批 {n_games} 局 → {out_path}')
    print(f'  应对技能观测 {len(counter_stat)} 种 | 应触发未触发 {len(miss_turns)} 条')
    for rule, items in suspects.items():
        print(f'  {rule}: {len(items)}')
    print(f'  未露面目标: {len(never_used)}')


if __name__ == '__main__':
    main()
