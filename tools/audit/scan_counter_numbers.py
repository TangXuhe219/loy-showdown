#!/usr/bin/env python3
"""应对数值核验器(T2′ 任务2):触发效果的**数值**是否与官方文本一致。

方法:同一技能的「触发回合」与「未触发回合」的伤害中位数之比 ⇒ 实测倍率,
与官方文本声明的倍率(威力变为N倍 / 翻倍 / 伤害翻倍 / 连击数翻倍)对照。
仅覆盖伤害类可数值核验的技能;增益类(热身/盛开/地陷加防等)只出样本量。

用法: python tools/audit/scan_counter_numbers.py --logs <dir> --out <md>
"""
import argparse
import re
import sqlite3
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

USE_RE = re.compile(r'^\s*p(\d)\s+\S+\s+使用\s+([^（(]+)（')
TURN_RE = re.compile(r'═══\s*行动回合\s*(\d+)')
DMG_RE = re.compile(r'造成\s*(-?\d+)\s*伤害')
# 伤害行含 HP 上下文:「造成 N 伤害 (目标 HP:after/max)」
DMG_CTX_RE = re.compile(r'造成\s*(-?\d+)\s*伤害\s*\(([^)]+?)\s*HP:(\d+)/(\d+)\)')
COUNTER_OK = re.compile(r'应对成功')# 文本 → 期望倍率(仅可数值核验者)
MULT_PATTERNS = [
    (re.compile(r'威力变为\s*(\d+(?:\.\d+)?)\s*倍'), lambda m: float(m.group(1))),
    (re.compile(r'威力翻倍|伤害翻倍|连击数翻倍|技能威力翻倍'), lambda m: 2.0),
]


def safe(rel: str) -> Path:
    q = Path(rel).resolve()
    if not q.is_relative_to(ROOT):
        raise SystemExit(f'路径越界被拒: {q}')
    return q


def expected_mult(desc: str):
    for pat, fn in MULT_PATTERNS:
        m = pat.search(desc)
        if m:
            return fn(m)
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--logs', required=True)
    ap.add_argument('--out', required=True)
    args = ap.parse_args()
    logs_dir = safe(args.logs)
    out_path = safe(args.out)

    db = sqlite3.connect(str(safe('.dev_data/loy_showdown.sqlite')))
    targets = {}
    for name, desc, ct in db.execute(
            "SELECT name, description, counter_type FROM skills WHERE counter_type != 'none'"):
        k = expected_mult(desc or '')
        if k:
            targets[name] = (k, ct, (desc or '')[:70])
    db.close()

    samples = defaultdict(lambda: {'t': [], 'u': []})  # skill → 触发/未触发伤害样本
    for log_path in sorted(logs_dir.glob('game_*.log')):
        if log_path.name.endswith('.replay.log'):
            continue
        text = log_path.read_text(encoding='utf-8')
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
            # 归因修正(v2):触发标记按**技能名逐条匹配**——「应对成功」行格式
            # 「⚡ 应对成功！p2 精灵（技能名）…」含技能名,避免块级误标对手触发。
            triggered_skills = {m.group(1) for m in
                                (re.search(r'应对成功[^（]*（([^）]+)）', l) for l in block) if m}
            usages = []   # (skill, start_idx)
            for i, line in enumerate(block):
                m = USE_RE.match(line)
                if m and m.group(2).strip() in targets:
                    usages.append((m.group(2).strip(), i))
            for j, (skill, start) in enumerate(usages):
                end = usages[j + 1][1] if j + 1 < len(usages) else len(block)
                # v3 关键修正:排除**被封顶样本**——致死/打到 0 血时日志伤害
                # 被目标剩余血量截断(实锤:技巧打击×10 打 80 血目标记录 80),
                # 若计入会把大倍率样本压回 ≈1×(2026-09-25 实弹发现)。
                total, capped = 0, False
                for l in block[start:end]:
                    m = DMG_CTX_RE.search(l)
                    if m:
                        dmg, hp_after = int(m.group(1)), int(m.group(3))
                        if hp_after == 0:
                            capped = True   # 该次命中封顶 → 整次行动不可用
                        else:
                            total += dmg
                    elif DMG_RE.search(l) and '造成' in l:
                        m2 = DMG_RE.search(l)
                        if m2:  # 无 HP 上下文的伤害行(旧格式兜底)
                            total += int(m2.group(1))
                if total > 0 and not capped:
                    samples[skill]['t' if skill in triggered_skills else 'u'].append(total)

    lines = ['# 应对数值核验报告(T2′ 任务2)\n',
             '> 判定口径:实测倍率 = 触发回合伤害中位 / 未触发回合伤害中位;',
             '> 允差 ±35%(样本含不同防守方/克制/印记,中位数已大幅抑制噪声)。\n',
             '| 技能 | 文本声明 | 期望倍数 | 触发样本 | 未触发样本 | 实测倍率 | 判定 |',
             '|---|---|---|---|---|---|---|']
    n_flag = 0
    for skill, (k, ct, desc) in sorted(targets.items()):
        t, u = samples[skill]['t'], samples[skill]['u']
        if len(t) < 5 or len(u) < 5:
            lines.append(f'| {skill} | {desc} | {k}× | {len(t)} | {len(u)} | (样本不足) | ➖ |')
            continue
        mt = sorted(t)[len(t) // 2]
        mu = sorted(u)[len(u) // 2]
        ratio = mt / mu if mu else 0.0
        ok = abs(ratio / k - 1) <= 0.35
        if not ok:
            n_flag += 1
        lines.append(f'| {skill} | {desc} | {k}× | {len(t)}(中位{mt}) | {len(u)}(中位{mu}) | '
                     f'{ratio:.2f}× | {"✅" if ok else "⚠️ 待人工"} |')
    lines.append(f'\n**待人工核验 {n_flag} 条**(文本语义与实测倍率偏差>35%或样本不足)。\n')
    out_path.write_text('\n'.join(lines), encoding='utf-8')
    print(f'数值核验 → {out_path}')
    print(f'  覆盖技能 {len(targets)} 个;待人工 {n_flag} 条')


if __name__ == '__main__':
    main()
