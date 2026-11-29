# -*- coding: utf-8 -*-
"""从 unluac listing（ProtoCMD.lua）+ all.pb 生成 opcode → 消息全名映射。

- 常量表模式：[表名, 键, 值, 键, 值, ...]
- 消息名规则：ZONE_LOGIN_REQ -> .Next.ZoneLoginReq；ZONE_GM_X -> .Next.ZoneGmX
- 校验：生成名必须出现在 listing 的 `.Next.*` 常量集合里
- 未命中项单独报告，不静默丢弃（L1-019）

用法：
    python tools/gen_opmsg_from_listing.py \
        --listing <ProtoCMD.lua> --pb <all.pb> --out <opmsg.json>
"""
from __future__ import annotations

import argparse
import json
import re

from google.protobuf import descriptor_pb2

CONST_RE = re.compile(r'\.constant\s+(\S+)\s+(.*)$')
NEXT_RE = re.compile(r'^L?"(\.Next\.[A-Za-z0-9_.]+)"$')


def parse_listing(path: str):
    """返回 ([(opcode_name, value)], set(message_name))。"""
    pairs, msgs = [], set()
    pending_name = None
    for line in open(path, encoding='utf-8', errors='replace'):
        m = CONST_RE.match(line.rstrip('\n'))
        if not m:
            continue
        val = m.group(2).strip()
        nm = re.fullmatch(r'"([A-Z0-9_]+)"', val)
        if nm:
            pending_name = nm.group(1)
            continue
        num = re.fullmatch(r'-?\d+', val)
        if num and pending_name is not None:
            pairs.append((pending_name, int(num.group(0))))
            pending_name = None
            continue
        mm = NEXT_RE.match(val)
        if mm:
            msgs.add(mm.group(1))
            pending_name = None
            continue
        if num:
            pending_name = None
    return pairs, msgs


def to_message_name(op: str) -> str:
    """ZONE_LOGIN_REQ -> .Next.ZoneLoginReq"""
    body = op.split('_')[1:]
    return '.Next.Zone' + ''.join(p.capitalize() for p in body)


def load_enums(pb_path: str):
    d = descriptor_pb2.FileDescriptorSet()
    d.ParseFromString(open(pb_path, 'rb').read())
    out = {}
    for f in d.file:
        for e in f.enum_type:
            if e.name in ('ZoneSvrCmd', 'ZoneSvrGmCmd'):
                out[e.name] = {v.name: v.number for v in e.value}
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--listing', required=True)
    ap.add_argument('--pb', required=True)
    ap.add_argument('--out', required=True)
    args = ap.parse_args()

    pairs, msgs = parse_listing(args.listing)
    enums = load_enums(args.pb)
    print(f'listing: {len(pairs)} opcode pairs, {len(msgs)} message names')
    print('enums:', {k: len(v) for k, v in enums.items()})

    resolved, unresolved = {}, []
    for op, val in pairs:
        cand = to_message_name(op)
        if cand in msgs:
            resolved[val] = cand
        else:
            unresolved.append((op, val, cand))

    print(f'resolved {len(resolved)} / {len(pairs)}; unresolved {len(unresolved)}')
    for u in unresolved[:10]:
        print('  miss', u)

    # 与 all.pb 枚举交叉校验：值必须存在于枚举里
    enum_vals = {}
    for name, vals in enums.items():
        for k, v in vals.items():
            enum_vals.setdefault(v, []).append(f'{name}.{k}')
    bad = [(v, m) for v, m in resolved.items() if v not in enum_vals]
    print('resolved values not in all.pb enums:', len(bad))
    for b in bad[:5]:
        print('  bad', b)

    payload = {
        '_provenance': {
            'source': 'ProtoCMD.lua (unluac listing) + all.pb',
            'rule': 'ZONE_X_Y -> .Next.ZoneXY; ZONE_GM_X -> .Next.ZoneGmX',
            'pairs': len(pairs),
            'resolved': len(resolved),
            'unresolved': len(unresolved),
        },
        'opmsg': {str(k): v for k, v in sorted(resolved.items())},
        'unresolved': [{'opcode_name': o, 'value': v, 'expected': c} for o, v, c in unresolved],
    }
    with open(args.out, 'w', encoding='utf-8', newline='\n') as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=1)
    print('wrote', args.out)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
