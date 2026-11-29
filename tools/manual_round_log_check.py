#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""人工对局记录 × assistant.log 自动对账（悬浮助手验证数据闭环 · 2026-09-23）。

用法：
    python tools/manual_round_log_check.py <对局记录.txt> [assistant.log 路径]

记录格式见 temp_references/docs/悬浮助手_人工对局记录模板_20260923.md（半结构化，容错解析）。
对账面（按日志实际有的观测）：
  ① 死亡：用户记录（回合+侧+名） × 协议死讯（seam「协议阵亡观测 +N：a→b」行 +
     Rust「协议阵亡观测：N 条」行）→ 逐条对齐 + **本局簇模式裁决**（哪个簇=我方）。
  ② 敌方精灵：用户记录（场上/名单） × 敌方揭示日志行。
  ③ 操作：用户记录 × 日志观测面声明（横幅漏采期间无对账面，如实标注）。

纪律（L1-019）：日志没有的观测面明确说「无观测面」，不编造对账结论；
用户记录可能含错，簇裁决按多数证据投票并在报告标注分歧条目。
"""
from __future__ import annotations

import io
import json
import os
import re
import sys
from dataclasses import dataclass, field


@dataclass
class Death:
    turn: str
    side: str  # 'my' | 'enemy'（用户视角）
    name: str


@dataclass
class Round:
    no: str
    my_pet: str = ''
    enemy_pet: str = ''
    my_action: str = ''
    enemy_action: str = ''
    deaths: list = field(default_factory=list)
    lives: str = ''


@dataclass
class ManualLog:
    my_roster: list = field(default_factory=list)
    enemy_roster: list = field(default_factory=list)
    first_move: str = '?'
    result: str = ''
    rounds: list = field(default_factory=list)

    @property
    def deaths(self) -> list:
        out = []
        for r in self.rounds:
            out.extend(r.deaths)
        return out


def parse_manual_log_lines(log_path: str) -> ManualLog | None:
    """解析记录窗落盘的 [manual-log] JSON 行（V16 记录窗产物，优先于文本模板）。"""
    m = ManualLog()
    rounds: dict = {}
    undone = set()
    header_ts = None
    with io.open(log_path, encoding='utf-8', errors='replace') as f:
        for line in f:
            sm = re.search(r'\[manual-log\] (header|round|result|undo) (\{.*\})', line)
            if not sm:
                continue
            kind, payload = sm.group(1), json.loads(sm.group(2))
            if kind == 'header':
                header_ts = line
                m.my_roster = [x for x in (payload.get('my') or []) if x]
                m.enemy_roster = [x for x in (payload.get('enemy') or []) if x]
            elif kind == 'round':
                no = str(payload.get('round'))
                r = rounds.get(no) or Round(no=no)
                r.my_pet = payload.get('myPet') or ''
                r.my_action = payload.get('mySkill') or ''
                r.enemy_pet = payload.get('enemyPet') or ''
                r.enemy_action = payload.get('enemySkill') or ''
                if payload.get('firstMove'):
                    m.first_move = payload['firstMove']
                for d in payload.get('deaths') or []:
                    r.deaths.append(Death(turn=no, side=d.get('side') or 'my', name=d.get('name') or '?'))
                rounds[no] = r
            elif kind == 'undo':
                undone.add(str(payload.get('round')))
            elif kind == 'result':
                m.result = payload.get('result') or ''
    m.rounds = [rounds[k] for k in sorted(rounds, key=lambda x: int(x)) if k not in undone]
    return m if m.rounds else None


def parse_manual(text: str) -> ManualLog:
    m = ManualLog()
    cur: Round | None = None
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith('#'):
            continue
        low = line.lower()
        if low.startswith('我方'):
            m.my_roster = re.split(r'[\s,，、]+', line.split(':', 1)[-1].split('：', 1)[-1].strip())
            m.my_roster = [x for x in m.my_roster if x and x != '未知']
        elif low.startswith('敌方'):
            names = re.split(r'[\s,，、]+', line.split(':', 1)[-1].split('：', 1)[-1].strip())
            m.enemy_roster = [x for x in names if x and x != '未知']
        elif low.startswith('先手'):
            v = line.split(':', 1)[-1].split('：', 1)[-1].strip()
            m.first_move = 'my' if '我' in v else ('enemy' if '敌' in v else '?')
        elif low.startswith('结算'):
            m.result = line.split(':', 1)[-1].split('：', 1)[-1].strip()
        else:
            rm = re.match(r'[Rr](\d+)\s*(.*)', line)
            if not rm:
                continue
            no, rest = rm.group(1), rm.group(2)
            if cur is None or cur.no != no:
                cur = next((r for r in m.rounds if r.no == no), None)
                if cur is None:
                    cur = Round(no=no)
                    m.rounds.append(cur)
            if rest.startswith('场上'):
                pm = re.search(r'我[=\s]([^\s]+).*敌[=\s]([^\s]+)', rest)
                if pm:
                    cur.my_pet, cur.enemy_pet = pm.group(1), pm.group(2)
            elif rest.startswith('操作'):
                am = re.search(r'我[=\s]([^\s]+).*敌[=\s]([^\s]+)', rest)
                if am:
                    cur.my_action, cur.enemy_action = am.group(1), am.group(2)
            elif rest.startswith('死亡'):
                for sm in re.finditer(r'(我|敌)[=\s]([^\s]+)', rest):
                    d = Death(turn=no, side='my' if sm.group(1) == '我' else 'enemy', name=sm.group(2))
                    cur.deaths.append(d)
    return m


@dataclass
class ProtoDeath:
    ts: str
    dead_id: int
    killer_id: int
    digested: str  # 消化结果（如「my=水灵」；空=挂起/未消化）


def parse_log(log_path: str, start_ts: str | None = None) -> tuple:
    """抽取协议死讯（seam 行优先）+ 本局窗口起始（最后一次「版本指纹」时刻）。"""
    deaths: list = []
    window_ts: str | None = None
    with io.open(log_path, encoding='utf-8', errors='replace') as f:
        for line in f:
            fm = re.search(r'\[(\d\d:\d\d:\d\d)\].*版本指纹', line)
            if fm:
                window_ts = fm.group(1)
            if start_ts and re.match(r'\[2026-\d\d-\d\d\]\[', line):
                t = re.search(r'\[(\d\d:\d\d:\d\d)\]', line)
                if t and t.group(1) < start_ts:
                    continue
            sm = re.search(
                r'\[([\d:]+)\].*协议阵亡观测 \+\d+（缓存 \d+）：(\d+)→(\d+)', line)
            if sm:
                deaths.append(ProtoDeath(ts=sm.group(1), dead_id=int(sm.group(3)), killer_id=int(sm.group(2)), digested=''))
                continue
            dm = re.search(r'死讯消化 \d+ 条（[^）]+）：(\S+)', line)
            if dm and deaths:
                deaths[-1].digested = dm.group(1).rstrip('（').split('（')[0]
    # 窗口裁剪：只保留最后一次版本指纹之后的死讯（跨日日志同日比较够用；跨日需人工核对）。
    if window_ts:
        deaths = [d for d in deaths if d.ts >= window_ts]
    return deaths, window_ts


def cluster_of(pid: int) -> str:
    return 'high' if pid >= 100 else 'low'


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    manual_path = sys.argv[1]
    log_path = sys.argv[2] if len(sys.argv) > 2 else os.path.expandvars(
        r'%LOCALAPPDATA%\com.loyshowdown.desktop\logs\assistant.log')
    manual = None
    if os.path.exists(log_path):
        manual = parse_manual_log_lines(log_path)
    if manual is None:
        manual = parse_manual(io.open(manual_path, encoding='utf-8').read())
    else:
        print('（记录窗 [manual-log] 行已解析，文本文件仅作参考）')
    if not manual.rounds:
        print('!! 记录文件未解析出任何回合（检查格式：行首 R1/R2…）')
        return 1

    # 定位日志中本局窗口：找「版本指纹」在记录局附近的最后一次（用户打局前启动）——
    # 简化：全部日志死讯都参与，报告里打印时间戳供人工核对窗口。
    proto, window_ts = parse_log(log_path)
    if window_ts:
        print(f'本局窗口：最后一次版本指纹 @ {window_ts} 之后的死讯（跨日日志请人工核对）')

    print('=' * 72)
    print(f'人工记录：{len(manual.rounds)} 回合 / 死亡 {len(manual.deaths)} 条 / 先手={manual.first_move} / 结算={manual.result}')
    print(f'我方名单：{"、".join(manual.my_roster) or "-"}')
    print(f'敌方名单：{"、".join(manual.enemy_roster) or "（未知）"}')
    print(f'协议死讯（日志全量 {len(proto)} 条，含历史局——按时间戳核对）：')
    for d in proto[-12:]:
        print(f'   {d.ts}  阵亡id={d.dead_id}({cluster_of(d.dead_id)}) ←击杀id={d.killer_id}({cluster_of(d.killer_id)})  消化={d.digested or "-"}')

    print('-' * 72)
    print('① 死亡对账（用户记录 × 协议死讯，按时间顺序配对）：')
    n = min(len(manual.deaths), len(proto))
    if n == 0:
        if manual.deaths:
            print('   用户记录有死亡但日志无死讯条目——本局流量采集窗口可能错过（检查 key_ready）。')
        else:
            print('   双方均无死亡记录。')
    votes = {'low': 0, 'high': 0}
    for i in range(n):
        ud, pd = manual.deaths[i], proto[i]
        # 裁决：用户说死亡侧 X；死亡 id 簇 C ⇒ 「簇 C = 侧 X」投票
        votes[cluster_of(pd.dead_id)] += 1 if ud.side == 'my' else 0
        other = 'high' if cluster_of(pd.dead_id) == 'low' else 'low'
        votes[other] += 1 if ud.side == 'enemy' else 0
        ok = '✓' if ((ud.side == 'my' and 'my=' in pd.digested) or (ud.side == 'enemy' and 'enemy=' in pd.digested)) else '✗'
        print(f'   [{ok}] R{ud.turn} 用户:{ud.side}={ud.name}  ↔  协议:阵亡id{pd.dead_id}({cluster_of(pd.dead_id)}) @{pd.ts} 消化={pd.digested or "-"}')
    if len(manual.deaths) != len(proto):
        print(f'   !! 数量不一致：用户 {len(manual.deaths)} 条 vs 协议 {len(proto)} 条（历史局死讯混入或本局漏采）')
    if votes['low'] or votes['high']:
        verdict = 'low' if votes['low'] >= votes['high'] else 'high'
        print(f'   ⇒ 簇模式裁决（多数投票）：**{verdict} 簇 = 我方**（low=1-6 先手 / high=401+ 后手）')

    print('-' * 72)
    print('② 敌方精灵对账：用户敌方名单/出场 × 日志「敌方揭示」行（见日志，人工核对窗口）。')
    print('③ 操作对账：当前横幅漏采期无动作观测面（0x131a f44 动作真值解码中）——')
    print('   你的操作记录先积累，动作抽取落地后回溯对账。')
    print('=' * 72)
    return 0


if __name__ == '__main__':
    sys.exit(main())
