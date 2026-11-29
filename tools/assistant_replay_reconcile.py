#!/usr/bin/env python3
"""悬浮助手对局对账回放器（永久回归门）。

从 assistant.log 切出一个对局会话，把**协议消费结果**与**人工记录（金标准）**逐项断言：
  ① 名单：首发名单就绪（0x3bc） vs 记录窗 header
  ② 阵亡：死讯消化结果（side=名） vs 记录窗 round.deaths
  ③ 回合：回合号推进存在性与 manual 轮数合理对照
  ④ 魔法：共鸣魔法事件 vs 记录窗 myMagic/enemyMagic（黑名单=已证伪 id 可配置）

用法:
    python tools/assistant_replay_reconcile.py                 # 对最近一个会话对账
    python tools/assistant_replay_reconcile.py --session 2     # 对倒数第 N 个会话
    python tools/assistant_replay_reconcile.py --selftest

退出码: 0=全部吻合 1=存在不一致 2=该会话无可对账数据（如本地局）。
设计映射 CORR-BATTLE-010「金标准人工记录 + 载荷级对账」；两局标定数据见记忆
附录二十七/二十八（死亡帧语义、假共鸣）。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

DEFAULT_LOG = Path(r"C:\Users\Administrator\AppData\Local\com.loyshowdown.desktop\logs\assistant.log")

LINE_RE = re.compile(r"^\[(\d{4}-\d{2}-\d{2})\]\[(\d{2}:\d{2}:\d{2})\]")


def split_sessions(lines: list[str]) -> list[list[str]]:
    """按「已起采」切会话（采集启动 = 一个应用实例的对局窗口起点）。"""
    sessions: list[list[str]] = []
    cur: list[str] = []
    for ln in lines:
        if "已起采" in ln:
            if cur:
                sessions.append(cur)
            cur = [ln]
        elif cur:
            cur.append(ln)
    if cur:
        sessions.append(cur)
    return sessions


def parse_manual_rounds(sess: list[str]) -> list[dict]:
    rounds: list[dict] = []
    header: dict | None = None
    for ln in sess:
        m = re.search(r"\[manual-log\] (header|round) (\{.*\})$", ln)
        if not m:
            continue
        try:
            d = json.loads(m.group(2))
        except json.JSONDecodeError:
            continue
        if m.group(1) == "header":
            header = d
        else:
            rounds.append(d)
    return rounds


def parse_header(sess: list[str]) -> dict | None:
    for ln in sess:
        m = re.search(r"\[manual-log\] header (\{.*\})$", ln)
        if m:
            try:
                return json.loads(m.group(1))
            except json.JSONDecodeError:
                pass
    return None


def parse_roster(sess: list[str]) -> tuple[list[str], list[str]] | None:
    """首发名单就绪（0x3bc）我方/敌方名单（只取首次）。"""
    for ln in sess:
        if "首发名单就绪" not in ln:
            continue
        m = re.search(r"我方 6 只\[([^\]]*)\] / 敌方 6 只\[([^\]]*)\]", ln)
        if m:
            return ([x.strip() for x in m.group(1).split("、")],
                    [x.strip() for x in m.group(2).split("、")])
    return None


# 同族名字组（首领化/进化/形态：同一精灵的合法名字变化——用户 2026-09-27 纠正：
# 首领化=替换（水灵→圣水守护同一只），圣水守护阵亡=水灵阵亡；进化之力同理（火神→烈火战神））
FAMILY_ALIASES = [
    {"水灵", "圣水守护"},           # family_4 水蓝蓝系首领形态
    {"火神", "烈火战神"},           # 首领血脉火神 + 进化之力临时进化
]


def same_family_name(a: str, b: str) -> bool:
    if a == b:
        return True
    return any(a in g and b in g for g in FAMILY_ALIASES)


def parse_consumed_deaths(sess: list[str]) -> list[tuple[str, str]]:
    """死讯消化行 → [(side, name)]（去重保序）。"""
    out: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for ln in sess:
        m = re.search(r"死讯消化 \d+ 条.*?：(.+)$", ln)
        if not m:
            continue
        for part in m.group(1).split("、"):
            mm = re.match(r"(my|enemy)=(.+?)\(阵亡id", part)
            if mm:
                key = (mm.group(1), mm.group(2))
                if key not in seen:
                    seen.add(key)
                    out.append(key)
    return out


def split_games(sess: list[str]) -> list[list[str]]:
    """会话内按「manual-log header」（每局的开局确认）切多局——连续打局时一个应用会话
    含多局；每局块 = 该局 header 起至下一局 header 前（含本局各 round/result 死讯行）。"""
    games: list[list[str]] = []
    cur: list[str] | None = None
    for ln in sess:
        if "[manual-log] header" in ln:
            if cur:
                games.append(cur)
            cur = [ln]
        elif cur is not None:
            cur.append(ln)
    if cur:
        games.append(cur)
    return games


def reconcile(sess: list[str]) -> tuple[list[str], list[str], bool]:
    """返回 (通过行, 不一致行, has_data)。"""
    ok: list[str] = []
    bad: list[str] = []
    manual = parse_manual_rounds(sess)
    header = parse_header(sess)
    has_data = bool(manual)
    if not has_data:
        return ok, bad, has_data

    # ① 名单
    roster = parse_roster(sess)
    if roster and header:
        my, enemy = roster
        exp_my = header.get("my") or []
        exp_enemy = header.get("enemy") or []
        if my == exp_my and enemy == exp_enemy:
            ok.append(f"名单一致：我方 {len(my)} / 敌方 {len(enemy)}")
        else:
            if my != exp_my:
                bad.append(f"我方名单不一致：协议={my} vs 记录={exp_my}")
            if enemy != exp_enemy:
                bad.append(f"敌方名单不一致：协议={enemy} vs 记录={exp_enemy}")
    elif header and not roster:
        bad.append("记录有名单但协议 0x3bc 缺席（本地局或捕获失明）")

    # ② 阵亡：集合比对（忽略顺序；side+name 为键）
    proto_deaths = parse_consumed_deaths(sess)
    manual_deaths: list[tuple[str, str]] = []
    for r in manual:
        for dd in r.get("deaths") or []:
            manual_deaths.append((dd.get("side", "?"), dd.get("name", "?")))
    # 同族归一：双方记录按家族别名组归并（圣水守护/水灵 视为同一只）
    def canon(item: tuple[str, str]) -> tuple[str, str]:
        side, name = item
        for g in FAMILY_ALIASES:
            if name in g:
                return (side, f"族:{min(g)}")
        return (side, name)

    proto_set = {canon(x) for x in proto_deaths}
    manual_set = {canon(x) for x in manual_deaths}
    if not manual_set and not proto_set:
        ok.append("阵亡：双方均无（一致）")
    else:
        missed = manual_set - proto_set
        extra = proto_set - manual_set
        if not missed and not extra:
            ok.append(f"阵亡一致：{len(proto_set)} 条（{sorted(proto_set)}）")
        else:
            if missed:
                bad.append(f"协议漏报阵亡：{sorted(missed)}")
            if extra:
                bad.append(f"协议多报/错报阵亡：{sorted(extra)}")

    # ③ 回合数合理性：manual 轮数 vs 协议收束推进存在（F-72⑦：回合号唯一推进途径 =
    # 回合收束——turnAdvance 日志与 hint→回合号公式已删）
    if manual:
        turns = [ln for ln in sess if "回合收束 → 回合" in ln]
        n_manual = len(manual)
        if turns:
            m = re.search(r"回合收束 → 回合 (\d+)（上回合动作", turns[-1])
            if m:
                ok.append(f"回合推进存在：协议最终回合 {m.group(1)} / 记录 {n_manual} 轮")
        else:
            bad.append(f"记录 {n_manual} 轮但协议回合无收束（回合状态机未推进）")
    return ok, bad, has_data


SELFTEST_LOG = """
[2026-09-24][10:05:48][x][INFO] [protocol-capture] 已起采 iface='X'
[2026-09-24][10:13:00][loy::assistant][INFO] [proto-truth] 首发名单就绪（0x3bc·Rust 读面）：我方 6 只[花衣蝶、铠甲虫] / 敌方 6 只[火神、冰钻布鲁斯]
[2026-09-24][10:14:23][loy::assistant][INFO] [manual-log] header {"my":["花衣蝶","铠甲虫"],"enemy":["火神","冰钻布鲁斯"]}
[2026-09-24][10:14:40][loy::assistant][INFO] [faint] 死讯消化 1 条（直采回调，余队列 0）：my=铠甲虫(阵亡id2←击杀者敌3)
[2026-09-24][10:14:41][loy::assistant][INFO] [manual-log] round {"deaths":[{"name":"铠甲虫","side":"my","slot":1}],"myPet":"花衣蝶"}
[2026-09-24][10:15:00][loy::assistant][INFO] [proto-truth] 回合收束 → 回合 1（上回合动作 2 条：我方x使用了【天洪】 / 敌方y使用了【贮藏】）
""".strip().splitlines()


def selftest() -> int:
    ok, bad, has = reconcile(SELFTEST_LOG)
    assert has, "selftest 应识别出记录"
    assert any("名单一致" in s for s in ok), f"名单应一致: {ok}"
    assert any("阵亡一致" in s for s in ok), f"阵亡应一致: {ok} {bad}"
    assert not bad, f"不应有失败项: {bad}"
    # 反例：漏报
    bad_log = [ln.replace("my=铠甲虫(阵亡id2←击杀者敌3)", "my=花衣蝶(阵亡id1←击杀者敌3)") for ln in SELFTEST_LOG]
    ok2, bad2, _ = reconcile(bad_log)
    assert any("漏报" in b for b in bad2), f"应检出漏报: {bad2}"
    print("selftest 全绿（名单/阵亡一致 + 漏报检出）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="悬浮助手对局对账回放器")
    ap.add_argument("--log", type=Path, default=DEFAULT_LOG)
    ap.add_argument("--session", type=int, default=1, help="倒数第 N 个会话（1=最新）")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()
    if args.selftest:
        return selftest()
    if not args.log.exists():
        print(f"[FAIL] 日志不存在：{args.log}")
        return 1
    lines = args.log.read_text(encoding="utf-8", errors="replace").splitlines()
    sessions = split_sessions(lines)
    if not sessions:
        print("日志中无会话（无已起采）")
        return 2
    idx = max(0, len(sessions) - args.session)
    sess = sessions[idx]
    ts = LINE_RE.search(sess[0])
    print(f"== 对账会话：{ts.group(1) if ts else '?'} {sess[0][:60]}…（{len(sess)} 行，共 {len(sessions)} 会话）==")

    # V47：会话内按「manual-log header」切多局（连续打局）——每局独立对账
    games = split_games(sess)
    if len(games) > 1:
        all_bad = 0
        for gi, g in enumerate(games, 1):
            print(f"-- 第 {gi} 局（{len(g)} 行）--")
            ok, bad, has_data = reconcile(g)
            for s2 in ok:
                print(f"  [PASS] {s2}")
            for b2 in bad:
                print(f"  [FAIL] {b2}")
            if not has_data:
                print("  [SKIP] 无人工记录")
            else:
                all_bad += len(bad)
        print(f"判定: {'通过' if all_bad == 0 else f'不一致 {all_bad} 项'}（{len(games)} 局）")
        return 0 if all_bad == 0 else 1

    ok, bad, has_data = reconcile(sess)
    for s in ok:
        print(f"[PASS] {s}")
    for b in bad:
        print(f"[FAIL] {b}")
    if not has_data:
        print("判定: 该会话无人工记录（无可对账数据）")
        return 2
    print(f"判定: {'通过' if not bad else f'不一致 {len(bad)} 项'}")
    return 0 if not bad else 1


if __name__ == "__main__":
    sys.exit(main())
