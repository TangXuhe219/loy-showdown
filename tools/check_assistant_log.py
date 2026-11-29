
# -*- coding: utf-8 -*-
"""悬浮助手日志不变量检查（回归闸）：回合连续性 / 引擎步进对齐 / 换人行重复 / 名单合法性。
用法: python check_assistant_log.py <log> [--since HH:MM] [--until HH:MM]
只读分析，不改任何东西。
"""
import re, sys, io
from collections import defaultdict
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

line_re = re.compile(r'^\[(\d{4}-\d{2}-\d{2})\]\[(\d{2}:\d{2}:\d{2})\]\[[^\]]+\]\[([^\]]+)\] (.*)$')
close_re = re.compile(r'回合收束 → 回合 (\d+)（上回合动作 (\d+) 条：?(.*)）?')
step_re = re.compile(r'收束驱动（ADR-132 P1）：R(\d+) .*?→ 引擎回合 (\d+)→(\d+)')
roster_re = re.compile(r'首发名单就绪（0x3bc·Rust 读面）：我方 (\d+) 只\[(.*?)\] / 敌方 (\d+) 只\[(.*?)\]')

def bad_name(n):
    n = n.strip()
    if not n: return False
    if len(n) > 5: return True
    if re.search(r'[，。！？、,.!?…]', n): return True
    return False

def main():
    path = sys.argv[1]
    since = until = date_only = None
    for i, a in enumerate(sys.argv):
        if a == '--since': since = sys.argv[i+1]
        if a == '--until': until = sys.argv[i+1]
        if a == '--date': date_only = sys.argv[i+1]
    rounds, steps, rosters, overshoot = [], [], [], 0
    dup_switches, skipped = [], 0
    game = 0
    prev_close = None
    with open(path, encoding='utf-8', errors='replace') as f:
        for ln, line in enumerate(f, 1):
            m = line_re.match(line.rstrip('\n'))
            if not m: continue
            d, t, _, msg = m.groups()
            if date_only and d != date_only: continue
            if since and t < since: continue
            if until and t > until: continue
            mm = close_re.search(msg)
            if mm:
                n = int(mm.group(1)); acts = mm.group(3) or ''
                if prev_close is not None and n <= prev_close:
                    game += 1
                rounds.append((game, ln, t, n, acts))
                prev_close = n
                # duplicate switch rows: same side + same target
                seen = {}
                for part in [p.strip() for p in acts.split(' / ') if p.strip()]:
                    if '（换人' not in part: continue
                    side = '我' if part.startswith('我方') else ('敌' if part.startswith('敌方') else '?')
                    tm = re.search(r'→\s*(.+?)（', part)
                    if not tm: continue
                    to = tm.group(1).strip()
                    key = (side, to)
                    if key in seen:
                        dup_switches.append((ln, t, n, part))
                    seen[key] = True
            ms = step_re.search(msg)
            if ms:
                r, b, a = (int(x) for x in ms.groups())
                steps.append((ln, t, r, b, a))
            mr = roster_re.search(msg)
            if mr:
                rosters.append((ln, t, mr.group(4)))
            if '收束驱动超推但不再丢弃' in msg: overshoot += 1
            if '收束驱动跳过' in msg: skipped += 1

    print(f'log={path} rounds={len(rounds)} steps={len(steps)} games={game+1}')
    # 1) round continuity
    print('\n== 1) 回合连续性 ==')
    bad = 0
    last = None
    cur_game = None
    for g, ln, t, n, _ in rounds:
        if cur_game is not None and g != cur_game:
            last = None  # 新局：连续性重新起算
        cur_game = g
        if last is not None and n != last + 1:
            print(f'  [L{ln} {t}] 回合跳变 {last} -> {n} (game {g})')
            bad += 1
        last = n
    print(f'  跳变 {bad} 处')
    # 2) engine step alignment
    print('\n== 2) 引擎步进对齐（期望 after=before+1 且 after=R+1）==')
    bad = 0
    for ln, t, r, b, a in steps:
        if a != b + 1:
            print(f'  [L{ln} {t}] R{r}: 步进 {b}->{a} 不是 +1')
            bad += 1
        elif a != r + 1:
            print(f'  [L{ln} {t}] R{r}: 引擎 {b}->{a}，期望 {r}->{r+1}（错位 {a-(r+1):+d}）')
            bad += 1
    print(f'  错位 {bad} 处；超推留痕 {overshoot} 次；跳过 {skipped} 次')
    # 3) duplicate switches
    print('\n== 3) 换人行重复 ==')
    for ln, t, n, part in dup_switches:
        print(f'  [L{ln} {t}] 回合{n}: {part}')
    print(f'  重复 {len(dup_switches)} 处')
    # 4) roster validity
    print('\n== 4) 名单合法性 ==')
    bad = 0
    for ln, t, enemy in rosters:
        names = [x.strip() for x in enemy.split('、') if x.strip()]
        bads = [n for n in names if bad_name(n)]
        if bads:
            print(f'  [L{ln} {t}] 敌方名单含非法名: {bads}')
            bad += 1
    print(f'  非法名单 {bad} 处')

if __name__ == '__main__':
    main()
