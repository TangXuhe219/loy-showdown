#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""逐回合六域语料提取器（ADR-359 · round_facts/v1）。

把 `assistant.log` 里的 `[round-facts] <ledgerId>|<json>` 行拆成
`_tmp_round_facts/<ledgerId>.jsonl`，供 1.1.0 门槛 #7（引擎对齐第二批）与离线审计使用。

为什么走日志：本批选择**零 Rust 改动**的落地方式（不新增账本侧车命令）。代价与登记：
日志轮转/清空后不可回溯；若将来需要按 ledger 强归档，再落 `battle_ledger/<id>/round_facts.jsonl`
（ADR-359「不做」节已登记）。

用法：
    python tools/verify/round_facts_from_log.py                 # 提取到 _tmp_round_facts/
    python tools/verify/round_facts_from_log.py --check         # 只校验可解析率，不写文件
    python tools/verify/round_facts_from_log.py --log 别的日志 --out 别的目录
退出码：0 成功；2 环境错误（日志缺失）；--check 下解析失败率 >0 返回 1。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
DEFAULT_LOG = Path(os.environ.get('LOCALAPPDATA', '')) / 'com.loyshowdown.desktop' / 'logs' / 'assistant.log'
DEFAULT_OUT = REPO / '_tmp_round_facts'

LINE_RE = re.compile(r'\[round-facts\]\s+(\S+?)\|(\{.*\})\s*$')


def iter_lines(log_path: Path):
    with log_path.open('r', encoding='utf-8', errors='replace') as f:
        for lineno, line in enumerate(f, 1):
            m = LINE_RE.search(line)
            if not m:
                continue
            ledger_id, raw = m.group(1), m.group(2)
            try:
                obj = json.loads(raw)
            except json.JSONDecodeError:
                yield lineno, ledger_id, None
                continue
            yield lineno, ledger_id, obj


def main() -> int:
    ap = argparse.ArgumentParser(description='round_facts/v1 提取器（ADR-359）')
    ap.add_argument('--log', default=str(DEFAULT_LOG))
    ap.add_argument('--out', default=str(DEFAULT_OUT))
    ap.add_argument('--check', action='store_true', help='只校验可解析率，不写文件')
    args = ap.parse_args()

    log_path = Path(args.log)
    if not log_path.is_file():
        print(f'缺日志：{log_path}', file=sys.stderr)
        return 2
    out_dir = Path(args.out)

    groups: dict[str, dict[str, dict]] = {}
    seen = parsed = bad = 0
    bad_samples: list[tuple[int, str]] = []
    for lineno, ledger_id, obj in iter_lines(log_path):
        seen += 1
        if obj is None:
            bad += 1
            if len(bad_samples) < 5:
                bad_samples.append((lineno, ledger_id))
            continue
        parsed += 1
        typ = obj.get('type')
        key = f"{typ}:{obj.get('round')}" if typ == 'round' else 'settle'
        groups.setdefault(ledger_id, {})[key] = obj

    print(json.dumps({
        'log': str(log_path),
        'lines_matched': seen,
        'parsed': parsed,
        'bad': bad,
        'ledgers': len(groups),
        'round_lines': sum(1 for g in groups.values() for k in g if k.startswith('round:')),
        'settle_lines': sum(1 for g in groups.values() if 'settle' in g),
        'bad_samples': bad_samples,
    }, ensure_ascii=False))

    if args.check:
        if seen == 0:
            print('未找到 [round-facts] 行（本机尚未跑过第51包或日志已轮转）', file=sys.stderr)
            return 2
        return 1 if bad > 0 else 0

    out_dir.mkdir(parents=True, exist_ok=True)
    written = 0
    for ledger_id, rows in groups.items():
        safe = re.sub(r'[^A-Za-z0-9_.-]', '_', ledger_id) or 'unknown'
        path = out_dir / f'{safe}.jsonl'
        ordered = sorted(
            rows.values(),
            key=lambda o: (0 if o.get('type') == 'settle' else 1, o.get('round') or 0),
        )
        with path.open('w', encoding='utf-8', newline='\n') as f:
            for obj in ordered:
                f.write(json.dumps(obj, ensure_ascii=False, sort_keys=True) + '\n')
                written += 1
    print(f'[ok] 写出 {written} 行 → {out_dir}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
