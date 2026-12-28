#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""round_facts 幽灵回合对拍与重导（ADR-583 P4 · ADR-582 语义）。

背景：ADR-582 前，在线 TS 采集链把 et=1 特性行按「计行动」上报 ⇒ 开局入场特性即可
凑齐 bothActed 收束出只含特性行的**幽灵回合 1**，整局回合 +1 错位（详见 ADR-582）。
旧 round_facts/v1 语料（`_tmp_round_facts/`，经 `round_facts_from_log.py` 从日志提取）
因此携带幽灵回合分组。本工具把「账本离线重算（现行语义，ADR-583 `ledger_recompute`）」
与「旧在线提取语料」对拍，量化幽灵存量并（`--write`）导出修正口径的回合分组。

用法（两步）：
    cargo run -p protocol-wire --bin ledger_recompute -- <battle_ledger 根> > recompute.jsonl
    python tools/verify/round_facts_recompute.py --recompute recompute.jsonl [--facts-dir _tmp_round_facts] [--write out_dir]

对拍口径：
- 幽灵回合判据（旧语料侧）= 该回合 actions **全部**为 `kind == 'trait'`（ADR-582 签名）；
- 修正口径（重算侧）= `replay_rounds` 边界权威分组（只在 TurnHint 收束）+ ADR-582
  「Cast+isTrait 不计行动」组合门 ⇒ 幽灵回合自然消失、后续回合号 -1 对齐；
- 本工具**不改**在线语料文件；`--write` 产出的修正行带 `recomputed: true` 标记与
  `round_facts/v1` 行同形（domains 观测域不可从账本重建 ⇒ 置 null，消费方按缺省处理）。

退出码：0 正常；2 输入缺失。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
DEFAULT_FACTS = REPO / '_tmp_round_facts'


def side_token(tok: str) -> str:
    """c2s/s2c → my/enemy；其余原样（空 = unknown）。"""
    if tok == 'c2s':
        return 'my'
    if tok == 's2c':
        return 'enemy'
    return tok or 'unknown'


def load_recompute(path: Path) -> dict:
    """ledger_recompute JSONL → {ledgerId: parsed line}。"""
    out: dict = {}
    with path.open('r', encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            obj = json.loads(line)
            lid = obj.get('ledgerId') or ''
            if lid:
                out[lid] = obj
    return out


def load_old_facts(facts_dir: Path) -> dict:
    """_tmp_round_facts/<ledgerId>.jsonl → {ledgerId: [round 行…]}（settle 行跳过）。"""
    out: dict = {}
    for p in sorted(facts_dir.glob('*.jsonl')):
        lid = p.stem
        rounds = []
        with p.open('r', encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if obj.get('type') == 'round':
                    rounds.append(obj)
        if rounds:
            out[lid] = sorted(rounds, key=lambda o: o.get('round') or 0)
    return out


def is_ghost_round(round_line: dict) -> bool:
    """ADR-582 签名：整回合只有特性行（无任何 skill/switch/magic/faint）。"""
    acts = round_line.get('actions') or []
    if not acts:
        return False
    return all((a.get('kind') == 'trait') for a in acts)


def renumber_after_ghosts(old_rounds: list) -> dict:
    """旧回合号 → 修正回合号（每个前置幽灵回合 -1；与 P3 迁移同口径）。"""
    shift = 0
    mapping: dict = {}
    for rl in old_rounds:
        r = rl.get('round')
        if is_ghost_round(rl):
            shift += 1
            mapping[r] = None  # 幽灵回合本身：并入下一回合（无独立修正号）
        else:
            mapping[r] = r - shift
    return mapping


def corrected_line(lid: str, r: dict) -> dict:
    """重算回合 → round_facts/v1 形状的修正行（观测域不可重建 ⇒ null）。"""
    acts = []
    for a in r.get('actions') or []:
        kind = a.get('kind') or ''
        is_trait = bool(a.get('isTrait'))
        bucket = 'trait' if (kind == 'cast' and is_trait) else kind
        acts.append({
            'side': side_token(a.get('side') or ''),
            'kind': bucket,
            'text': a.get('describe') or '',
            'isTrait': is_trait,
        })
    return {
        'schema': 'round_facts/v1',
        'type': 'round',
        'ledgerId': lid,
        'round': r.get('round'),
        'reason': str(r.get('reason') or '').lower() or None,
        'actions': acts,
        'domains': None,
        'recomputed': True,
        'source': 'ledger_replay_adr583',
    }


def main() -> int:
    ap = argparse.ArgumentParser(description='round_facts 幽灵回合对拍与重导（ADR-583 P4）')
    ap.add_argument('--recompute', required=True, help='ledger_recompute 输出 JSONL')
    ap.add_argument('--facts-dir', default=str(DEFAULT_FACTS), help='旧在线提取语料目录')
    ap.add_argument('--write', default=None, help='写出修正口径回合分组的目录（不传=只对拍）')
    args = ap.parse_args()

    rc_path = Path(args.recompute)
    if not rc_path.is_file():
        print(f'缺重算输出：{rc_path}（先跑 cargo run -p protocol-wire --bin ledger_recompute -- <battle_ledger 根>）', file=sys.stderr)
        return 2
    facts_dir = Path(args.facts_dir)
    if not facts_dir.is_dir():
        print(f'缺旧语料目录：{facts_dir}', file=sys.stderr)
        return 2

    recompute = load_recompute(rc_path)
    old_facts = load_old_facts(facts_dir)

    both = sorted(set(recompute) & set(old_facts))
    # 重算侧覆盖分类：roundCount==0 = 账本只含 header/raw/end（无可解码事件记录，
    # raw 帧上传后本地已删）⇒ 不可重算（RM-TRUTH-002 已登记的「更早账本」类）。
    zero_round_ledgers = [lid for lid, o in recompute.items() if not o.get('roundCount')]
    report = {
        'recomputeLedgers': len(recompute),
        'recomputableLedgers': len(recompute) - len(zero_round_ledgers),
        'zeroRoundLedgers': len(zero_round_ledgers),
        'oldFactsLedgers': len(old_facts),
        'compared': len(both),
        'recomputeOnly': len(recompute) - len(both),
        'oldOnly': len(old_facts) - len(both),
        'ghostRounds': 0,
        'ledgersWithGhost': 0,
        'roundCountMismatch': [],
        'perLedger': [],
    }
    if args.write:
        Path(args.write).mkdir(parents=True, exist_ok=True)

    for lid in both:
        old_rounds = old_facts[lid]
        ghosts = [g for g in old_rounds if is_ghost_round(g)]
        rc_rounds = recompute[lid].get('rounds') or []
        rc_count = recompute[lid].get('roundCount', len(rc_rounds))
        old_count = len(old_rounds)
        entry = {
            'ledgerId': lid,
            'oldRoundCount': old_count,
            'recomputedRoundCount': rc_count,
            'ghostRounds': [g.get('round') for g in ghosts],
        }
        report['perLedger'].append(entry)
        report['ghostRounds'] += len(ghosts)
        if ghosts:
            report['ledgersWithGhost'] += 1
        # ADR-583 边界权威重放允许与在线收束有 ±1 的口径差（终局空选择轮留痕等），
        # 这里只登记「幽灵消除后仍不收敛」的 >1 差异供人工看。
        if abs(old_count - len(ghosts) - rc_count) > 1:
            report['roundCountMismatch'].append(entry)
        if args.write:
            safe = re.sub(r'[^A-Za-z0-9_.-]', '_', lid) or 'unknown'
            out_path = Path(args.write) / f'{safe}.recomputed.jsonl'
            with out_path.open('w', encoding='utf-8', newline='\n') as f:
                for r in rc_rounds:
                    f.write(json.dumps(corrected_line(lid, r), ensure_ascii=False, sort_keys=True) + '\n')

    print(json.dumps(report, ensure_ascii=False, indent=1))
    if args.write:
        print(f'[ok] 修正口径回合分组已写出 → {args.write}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
