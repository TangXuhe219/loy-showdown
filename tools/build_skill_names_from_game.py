#!/usr/bin/env python3
"""技能/特性 id→名权威表生成器（V49 · 2026-11-10 官方名接管）。

**数据源（单一基线）**
  当前版本 pak 的 `SKILL_CONF.json`（`RocoDataRows`）——游戏自己的配置，id 空间与
  实机帧一致（7140091 = 应对！斩断、7700006 = 愿力冲击（废弃）均经实机取证）。

**为什么不再用 refimpl 数据提取**
  旧版 `refimpl_data.sqlite` 的 `entity.kind='skill'` id 与协议 id **不是同一个空间**：
  它的 904 个 id 虽全部被当前 SKILL_CONF 覆盖（无覆盖贡献），但同名率仅 30.3%
  （7140090 旧库记「电离爆破」，实机帧与当前配置均为「斩断」）。旧口径
  「refimpl 基线 + SKILL_CONF 只填空」因此保留了 630 条错名，最严重的是「应对触发形态」
  ——199 个「应对！X」里 83 个名字与当前配置不一致，客户端正好用 aliases 给
  「图鉴未收录」的触发形态补名 ⇒ 应对成功时显示错名。

**合并口径（2026-11-10 用户拍板「修」）**
  1. SKILL_CONF 为唯一名字基线；refimpl 不再参与命名（缺 SKILL_CONF 直接失败，不降级）。
  2. 人工 `overrides` 只保留「SKILL_CONF 未收录」的 id（观测到的新 id）；与官方名
     撞号的旧定案移入 `supersededOverrides` 留痕，并在 `provenance` 标 `supersededBy`。
  3. `conflicts`/`unresolved` 中已被官方名解释的 id 移入 `resolvedConflicts`/剪除，
     避免客户端加载侧继续拦截官方名（协议帧里这些 id 会退化成「【技能id】」）。
  4. `counterPairs` 由 SKILL_CONF 重算：同名 + 描述/威力/能耗一致优先 + id 最近；
     愿力族按槽位 +100 对齐。禁止用 id+1 推（199 对里 25 对不是 +1）。

产物：
  - `assets/seed_data/skill_id_alias.json`（入库单一真相源，各端 sync 复制）
  - 桌面工作副本 `desktop/web/packages/desktop-app/public/data/skill_id_alias.json`

重跑时机：游戏赛季更新 / pak 配置刷新 / 有新的人工认定。
"""

from __future__ import annotations

import json
import os
import re
import sys
from datetime import datetime
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / 'tools'))
from protocol.skill_conf_pairs import (  # noqa: E402 —— 先插 sys.path 再导入
    build_counter_pairs,
    is_skill_row,
    load_rows,
    usable_names,
)

LOG = Path(os.environ.get('LOCALAPPDATA', '')) / 'com.loyshowdown.desktop' / 'logs' / 'assistant.log'
OUT = REPO / 'assets' / 'seed_data' / 'skill_id_alias.json'
OUT_MIRROR = REPO / 'desktop' / 'web' / 'packages' / 'desktop-app' / 'public' / 'data' / 'skill_id_alias.json'
# 当前版本 pak 技能配置（协议 id 空间）。换赛季改这里或设 LOY_SKILL_CONF。
SKILL_CONF = Path(os.environ.get('LOY_SKILL_CONF', r'D:\pak_assets\1.112.0.136\config\SKILL_CONF.json'))


def observed_ids_from_log() -> set[int]:
    ids: set[int] = set()
    # `LOY_SKIP_LOG_OBS=1` 跳过日志扫描——纯数据源重建时不把本机历史 id 灌进 unresolved。
    if os.environ.get('LOY_SKIP_LOG_OBS') == '1':
        return ids
    if not LOG.exists():
        return ids
    txt = LOG.read_text(encoding='utf-8', errors='replace')
    for m in re.finditer(r'Some\((\d{4,10})\)', txt):
        ids.add(int(m.group(1)))
    for m in re.finditer(r'技能#(\d{4,10})', txt):
        ids.add(int(m.group(1)))
    return ids


def _variant_equivalent(conf_name: str, ov_name: str) -> bool:
    """人工名与官方名是否只是显示变体（不计为冲突）。"""
    if conf_name == ov_name:
        return True
    # 「应对！X」：显示名归一到 X 是设计内（counterPairs 另管归属）
    if conf_name == f'应对！{ov_name}':
        return True
    # 明/暗分支：pak 记 X·明 / X·暗，override 可能写裸名或带后缀
    if conf_name.startswith(f'{ov_name}·') or ov_name.startswith(f'{conf_name}·'):
        return True
    # 愿力冲击系别变体：pak 裸名「愿力冲击」，override 写「愿力冲击（火系）」
    if conf_name == '愿力冲击' and ov_name.startswith('愿力冲击（'):
        return True
    return False


def main() -> int:
    if not SKILL_CONF.exists():
        print(f'[FAIL] 缺少当前版本 SKILL_CONF：{SKILL_CONF}')
        print('       本表只认游戏当前配置（refimpl 旧数据提取 id 空间与协议不一致，已禁用）。')
        print('       设 LOY_SKILL_CONF=<path>/config/SKILL_CONF.json 后重跑。')
        return 2

    rows = load_rows(SKILL_CONF)
    names = usable_names(rows)
    if not names:
        print(f'[FAIL] SKILL_CONF 无可用名字：{SKILL_CONF}')
        return 2
    skill_count = sum(1 for r in rows.values() if is_skill_row(r))
    counter = build_counter_pairs(rows)
    observed = observed_ids_from_log()

    aliases = {str(i): n for i, n in names.items()}
    unresolved: dict[str, str] = {}
    for i in sorted(observed):
        if i not in names:
            unresolved[str(i)] = '观测到但当前 pak 未收录（新赛季/新技能？）——待人工认定'

    # ---- 旧文件：保留人工认定与审计痕迹 ----
    overrides: dict[str, str] = {}
    superseded_overrides: dict[str, dict] = {}
    resolved_conflicts: dict[str, str] = {}
    conflicts: dict[str, str] = {}
    provenance: dict[str, dict] = {}
    pruned_unresolved = 0
    prev_path = OUT if OUT.exists() else (OUT_MIRROR if OUT_MIRROR.exists() else None)
    if prev_path is not None:
        try:
            old = json.loads(prev_path.read_text(encoding='utf-8'))
        except Exception as e:  # noqa: BLE001 —— 旧文件损坏不阻断重建
            print(f'[WARN] 旧文件解析失败（忽略）：{e}')
            old = {}
        provenance = old.get('provenance', {}) or {}
        # overrides：只有「当前配置未收录」的 id 还生效；撞号的一律官方名接管。
        for k, v in (old.get('overrides') or {}).items():
            try:
                i = int(k)
            except (TypeError, ValueError):
                continue
            official = names.get(i)
            if official is None:
                overrides[k] = v
            elif not _variant_equivalent(official, v):
                superseded_overrides[k] = {
                    'name': v,
                    'reason': f'官方名「{official}」接管（2026-11-10 用户拍板，取代 ADR-325「只填空不覆盖」）',
                }
        # 旧 conflicts：官方名已能解释的 ⇒ 不再拦截加载侧。
        for k, v in (old.get('conflicts') or {}).items():
            try:
                i = int(k)
            except (TypeError, ValueError):
                continue
            official = names.get(i)
            if official is None:
                conflicts[k] = v
            else:
                resolved_conflicts[k] = f'{v} -> 官方名「{official}」接管'
        # 旧 unresolved：已被当前配置收录的 ⇒ 剪除（否则加载侧继续拦截官方名）。
        for k, v in (old.get('unresolved') or {}).items():
            try:
                i = int(k)
            except (TypeError, ValueError):
                continue
            if i not in names:
                unresolved.setdefault(str(k), v)
            elif str(k) not in unresolved:
                pruned_unresolved += 1

    # provenance 降级：官方名接管的历史定案标 supersededBy（保留原 tier/证据作审计）。
    for k in superseded_overrides:
        entry = provenance.get(k)
        if isinstance(entry, dict):
            entry['supersededBy'] = 'SKILL_CONF'
            entry['supersededAt'] = datetime.now().strftime('%Y-%m-%d')

    # 保留下来的 overrides（SKILL_CONF 未收录的新 id）进 aliases。
    for k, v in overrides.items():
        aliases[k] = v

    traits = {str(i): n for i, n in names.items() if 200000 <= i < 300000}

    out = {
        '_policy': (
            '合并策略（2026-11-10 用户拍板「官方名接管」，取代 ADR-325「只填空不覆盖」）：'
            '①唯一名字基线 = 当前版本 pak SKILL_CONF.json（协议 id 空间，与实机帧一致）；'
            '②refimpl 旧数据提取 id 空间与协议不一致（同名率 30.3%），不再参与命名；'
            '③人工 overrides 仅保留 SKILL_CONF 未收录的新 id，撞号的移入 supersededOverrides 留痕；'
            '④显示按游戏原名（含「应对！X」），归属按 counterPairs 归一到基础技能；'
            '⑤生成器 tools/build_skill_names_from_game.py，赛季更新后重跑。'
        ),
        'schema': 3,
        'updated': datetime.now().strftime('%Y-%m-%d %H:%M'),
        'source': f'current pak SKILL_CONF.json ({SKILL_CONF.name}) + observed log ids',
        'stats': {
            'skills': skill_count,
            'aliases': len(aliases),
            'traits': len(traits),
            'counterPairs': len(counter),
            'unresolved': len(unresolved),
            'overrides': len(overrides),
            'supersededOverrides': len(superseded_overrides),
            'resolvedConflicts': len(resolved_conflicts),
            'prunedUnresolved': pruned_unresolved,
        },
        'traits': dict(sorted(traits.items(), key=lambda kv: int(kv[0]))),
        'aliases': dict(sorted(aliases.items(), key=lambda kv: int(kv[0]))),
        'counterPairs': dict(sorted(((str(k), v) for k, v in counter.items()), key=lambda kv: int(kv[0]))),
        'overrides': overrides,
        'conflicts': conflicts,
        'unresolved': dict(sorted(unresolved.items(), key=lambda kv: int(kv[0]))),
        # 官方名接管的审计面（并列新键，消费端不读也能工作）。
        'supersededOverrides': superseded_overrides,
        'resolvedConflicts': resolved_conflicts,
        'provenance': dict(sorted(provenance.items(), key=lambda kv: int(kv[0]))),
    }

    OUT.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(out, ensure_ascii=False, indent=2)
    OUT.write_text(payload, encoding='utf-8')
    try:
        OUT_MIRROR.parent.mkdir(parents=True, exist_ok=True)
        OUT_MIRROR.write_text(payload, encoding='utf-8')
    except OSError as e:
        print(f'[WARN] 桌面工作副本写入失败（不影响入库产物）：{e}')

    st = out['stats']
    print(f"OK: aliases={st['aliases']} skills={st['skills']} traits={st['traits']} "
          f"counterPairs={st['counterPairs']} unresolved={st['unresolved']} "
          f"overrides={st['overrides']} superseded={st['supersededOverrides']} → {OUT}")
    return 0


if __name__ == '__main__':
    sys.exit(main())
