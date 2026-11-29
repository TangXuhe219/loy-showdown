# -*- coding: utf-8 -*-
"""三局视觉×协议对账复盘（ADR-100 收尾批 · 2026-10-12）。

数据源：assistant_vision_trace.jsonl（ADR-098 识别流，三局）。产出量化画像：
分维度一致率 / 横幅 gate 三态与可救比例 / HP·能量质量基线（修复前留档，供修复后对比）。
"""
import json
import os
from collections import Counter

import numpy as np

P = os.path.expandvars(r'%APPDATA%\com.loyshowdown.desktop\assistant_vision_trace.jsonl')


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


def main() -> None:
    rows = []
    for line in open(P, encoding='utf-8'):
        try:
            rows.append(json.loads(line))
        except Exception:
            continue
    frames = [r for r in rows if r.get('kind') == 'field']
    banners = [r for r in rows if r.get('kind') == 'banner']
    print(f'== 总量：帧 {len(frames)} / 横幅 {len(banners)} ==')

    # 按局分段（帧间隔 >90s 断局）
    frames.sort(key=lambda r: r['t'])
    games = []
    for f in frames:
        if games and f['t'] - games[-1][-1]['t'] < 90_000:
            games[-1].append(f)
        else:
            games.append([f])
    print(f'局数（按帧间隔>90s 切分）：{len(games)}，各局帧数 {[len(g) for g in games]}')

    # ① 分维度一致率（全帧）
    def rate(cond):
        base = [f for f in frames if cond(f) is not None]
        return f"{sum(1 for f in base if cond(f))}/{len(base)}" if base else '-'

    my_name = rate(lambda f: ((f['my'] or {}).get('name') or '').strip() != '' and (f.get('proto') or {}).get('myActive') or None)
    print('我方出战名非空帧中严格一致：', my_name)
    en = rate(lambda f: ((f['enemy'] or {}).get('name') or '').strip() != '' and (f.get('proto') or {}).get('enemyActive') or None)
    print('敌方出战名非空帧中严格一致：', en)

    # HP/能量质量基线（修复前）
    hps = Counter()
    ens = Counter()
    for f in frames:
        hps[(f['my'] or {}).get('hp')] += 1
        ens[(f['my'] or {}).get('energy')] += 1
    tot = len(frames)
    print(f"myHp≤10 的帧（个位假值）：{sum(v for k, v in hps.items() if k is not None and k <= 10)}/{tot}")
    print(f"myHp>9999 的帧（万血）：{sum(v for k, v in hps.items() if k is not None and k > 9999)}/{tot}")
    print(f"myEnergy==1 的帧：{ens.get(1, 0)}/{tot}")

    # ② 技能集合级命中（精确 ∈ 协议池 / 模糊 lev≤2 / 未命中）
    exact = fuzzy = miss = 0
    for f in frames:
        proto = set(s.strip() for s in (f.get('proto') or {}).get('mySkills', []) if s.strip() and '未收录' not in s)
        for s in (f['my'] or {}).get('skills', []):
            s = s.strip()
            if not s:
                continue
            if s in proto:
                exact += 1
            elif proto and min((lev(s, p) for p in proto), default=99) <= 2:
                fuzzy += 1
            else:
                miss += 1
    t = exact + fuzzy + miss
    print(f'视觉技能条目：精确∈协议池 {exact}/{t} = {exact/max(t,1)*100:.0f}%；模糊可救(lev≤2) {fuzzy}；未命中 {miss}')

    # ③ 横幅 gate 三态 + 锚点词 + 技能段可救比例
    gate = Counter(b.get('gate') for b in banners)
    print(f'横幅 gate 分布：{dict(gate)}')
    gp = [b for b in banners if b.get('gate') == 'gate-pass']
    anchor = sum(1 for b in gp if any(m in b['raw'] for m in ('使出了', '召唤了', '力竭', '特性')))
    print(f'gate-pass 含锚点词：{anchor}/{len(gp)}')
    # 技能段与时间邻近协议池的字符重叠（ADR-099 模糊对齐可救面）
    import bisect
    fts = [f['t'] for f in frames]
    pools = []
    for f in frames:
        pools.append(set(s for s in (f.get('proto') or {}).get('mySkills', []) if s and '未收录' not in s))
    saveable = 0
    tried = 0
    for b in gp:
        if '使出了' not in b['raw']:
            continue
        seg = b['raw'].split('使出了', 1)[1].strip('！!。，')
        if len(seg) < 2:
            continue
        i = bisect.bisect_left(fts, b['t'])
        near = pools[max(0, i - 30):i + 30]
        if not near:
            continue
        tried += 1
        best = 0
        for pool in near:
            for s in pool:
                inter = len(set(seg) & set(s))
                best = max(best, inter / max(len(set(s)), 1))
        if best >= 0.5:
            saveable += 1
    print(f'技能段样本（含「使出了」且邻近有协议池）：{tried}，字符重叠≥50%（闭集对齐可救面）：{saveable}/{tried} = {saveable/max(tried,1)*100:.0f}%')


if __name__ == '__main__':
    main()
