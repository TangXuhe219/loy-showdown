#!/usr/bin/env python3
"""V42 系悬浮助手实机验收日志对账工具。

扫描 assistant.log，按 V42~V42o 锚点字样（全部自源码确认，非记忆）输出逐项判定，
取代「肉眼看日志」。判据 = 载荷级（数量/内容），非「日志出现过」——映射方法论
[[verify-payload-not-wiring]]：例如「引擎真值注入」必须 applied>0 才算 PASS。

用法:
    python tools/assistant_v42_log_check.py                 # 默认日志路径，按会话期统计
    python tools/assistant_v42_log_check.py --log <path>    # 指定日志
    python tools/assistant_v42_log_check.py --all           # 全文统计（不限本会话）
    python tools/assistant_v42_log_check.py --selftest      # 内置夹具自检

退出码: 0=通过  1=存在失败/告警项  2=仅启动期（未见对局锚点，可能还没打完一局）
"""

from __future__ import annotations

import argparse
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

DEFAULT_LOG = Path(r"C:\Users\Administrator\AppData\Local\com.loyshowdown.desktop\logs\assistant.log")

# 会话起点锚：识别引擎就绪 = 每次启动必打（V42o 自证），以其最后一次出现为本会话起点。
SESSION_START_ANCHOR = "识别引擎就绪（Rust 掩码管线）"

# 日志行前缀：[2026-09-23][15:49:43][loy::assistant][INFO] …
LINE_TS = re.compile(r"^\[(\d{4}-\d{2}-\d{2})\]\[(\d{2}:\d{2}:\d{2})\]")


@dataclass
class Anchor:
    key: str
    phase: str  # startup / game / manual / verify / negative
    expect: str  # 期望说明
    pattern: str  # 正则（在行内搜）
    critical: bool = True  # False = 条件项（出现才算，未出现不扣）


ANCHORS = [
    Anchor("识别引擎就绪", "startup", "启动即有；掩码>0 且 use_masked=true",
           r"识别引擎就绪（Rust 掩码管线）：掩码=(\d+) 同源=(\d+) 附加=(.+?) use_masked=(\w+)"),
    Anchor("速度索引就绪", "startup", "启动即有；条数>0",
           r"图鉴速度索引就绪 (\d+) 条"),
    Anchor("真值馈送启动", "startup", "≥2 次（主窗+浮窗各一；=1 则浮窗侧未启动，V40 老坑）",
           r"协议真值馈送 V42 启动"),
    Anchor("首发名单就绪", "game", "我方 6 / 敌方 6（0x3bc 12 只）",
           r"首发名单就绪（0x3bc·Rust 读面）：我方 (\d+) 只\[.*\] / 敌方 (\d+) 只"),
    Anchor("协议名单就绪", "game", "0x132c 名单条数>0（后到；缺帧不阻塞名单基）",
           r"协议名单就绪（(\d+) 只）"),
    Anchor("引擎真值注入", "game", "出现且 applied>0（=0 等于没注入）",
           r"引擎真值注入：(.+?)（名单/HP/阵亡 → 会话）"),
    Anchor("回合收束", "game", "每回合一条；回合号随局递增不卡 0（F-72⑦：回合号唯一推进途径=收束，turnAdvance 日志已删）；动作数>0 为佳（0=动作全归属不到）",
           r"回合收束 → 回合 (\d+)（上回合动作 (\d+) 条"),
    Anchor("收尾对账", "verify", "结算/停止时出现；一致=12 槽、差异=0 为过",
           r"收尾对账：名单一致 (\d+) 槽；差异 (\d+) 条"),
    Anchor("收尾对账-跳过", "verify", "变体：本局无首发面板载荷（列 WARN）",
           r"收尾对账：本局无首发面板载荷（跳过）", critical=False),
    Anchor("收尾对账-异常", "verify", "变体：对账自身抛异常（FAIL）",
           r"收尾对账异常："),
    Anchor("人工归属", "manual", "条件项：点了「归属？技能X」才出现；出现=人工兜底被验",
           r"人工归属：(.+?)（写入自愈缓存"),
    Anchor("先后手人工", "manual", "条件项：点了「上回合先手？」才出现",
           r"先后手人工[:：]"),
    # 告警面
    Anchor("TS降级路径", "negative", "不应出现（出现=识别引擎不可用，训练成果不参与）",
           r"头像匹配走 TS 降级路径（(.+)）——训练闭环附加索引在本路径不参与"),
    Anchor("渲染崩溃", "negative", "#310+TeamEditPage=已知已定位；其余=新崩溃须带组件栈上报",
           r"上次会话渲染崩溃（(.+?)）：(.{0,200})"),
]

CAPTURE_STATS = re.compile(
    r"\[protocol-capture\] 统计 iface=(\S+) 总帧=(\d+) 命中=(\d+).*?"
    r"0x1316命中=(\d+) 白名单产出=(\d+) 0x131a命中=(\d+) 回合观测产出=(\d+) "
    r"0x3bc命中=(\d+) 首发阵容产出=(\d+) 0x1324命中=(\d+) 阵亡产出=(\d+)")


@dataclass
class Hit:
    ts: str = ""
    excerpt: str = ""
    groups: tuple = ()
    count: int = 0


def scan(lines: list[str]) -> dict[str, Hit]:
    hits: dict[str, Hit] = {}
    for line in lines:
        m = LINE_TS.match(line)
        ts = f"{m.group(1)} {m.group(2)}" if m else "?"
        for a in ANCHORS:
            am = re.search(a.pattern, line)
            if not am:
                continue
            h = hits.setdefault(a.key, Hit())
            h.count += 1
            h.ts = ts
            h.excerpt = line.strip()[:220]
            h.groups = am.groups()
    return hits


def parse_capture(lines: list[str]) -> tuple[str, str, dict[str, int]] | None:
    for line in reversed(lines):
        m = CAPTURE_STATS.search(line)
        if m:
            iface = m.group(1)
            g = [int(x) for x in m.groups()[1:]]
            ts = LINE_TS.match(line)
            keys = ["总帧", "命中", "0x1316命中", "白名单产出", "0x131a命中",
                    "回合观测产出", "0x3bc命中", "首发阵容产出", "0x1324命中", "阵亡产出"]
            stats = dict(zip(keys, g))
            # 关键产出 = 各帧型实际解析产出（总「命中」含重复帧，不作判据）
            OUT_KEYS = ["0x1316命中", "白名单产出", "0x131a命中", "回合观测产出",
                        "0x3bc命中", "首发阵容产出", "0x1324命中", "阵亡产出"]
            stats["关键产出合计"] = sum(stats[k] for k in OUT_KEYS)
            return (f"{ts.group(1)} {ts.group(2)}" if ts else "?"), iface, stats
    return None


def judge(hits: dict[str, Hit]) -> tuple[list[str], list[str], list[str]]:
    """返回 (pass_lines, warn_lines, fail_lines)。判据=载荷级。"""
    ok: list[str] = []
    warn: list[str] = []
    bad: list[str] = []

    h = hits.get("识别引擎就绪")
    if h and h.groups:
        masked, same, extra, use_masked = h.groups
        if int(masked) > 0 and use_masked == "true":
            ok.append(f"识别引擎就绪：掩码={masked} 同源={same} 附加={extra} use_masked={use_masked}")
        else:
            bad.append(f"识别引擎就绪但载荷异常：掩码={masked} use_masked={use_masked}")
    else:
        bad.append("识别引擎就绪：未见（app 未启动或日志非本会话）")

    h = hits.get("速度索引就绪")
    if h and h.groups and int(h.groups[0]) > 0:
        ok.append(f"速度索引就绪：{h.groups[0]} 条")
    else:
        warn.append("速度索引就绪：未见（速度区间不可用）")

    h = hits.get("真值馈送启动")
    if h and h.count >= 2:
        ok.append(f"真值馈送启动 ×{h.count}（主窗+浮窗都生效）")
    elif h and h.count == 1:
        bad.append("真值馈送启动仅 ×1：浮窗侧未启动（V40「接了个寂寞」老坑回归）")
    else:
        bad.append("真值馈送启动：未见")

    h = hits.get("首发名单就绪")
    if h and h.groups:
        my, enemy = int(h.groups[0]), int(h.groups[1])
        if my == 6 and enemy == 6:
            ok.append(f"首发名单就绪：我方 {my} / 敌方 {enemy}")
        else:
            warn.append(f"首发名单就绪不完整：我方 {my} / 敌方 {enemy}（期望 6/6）")
    else:
        bad.append("首发名单就绪：未见（0x3bc 未到——对局未开打或协议链断）")

    h = hits.get("协议名单就绪")
    if h and h.groups and int(h.groups[0]) > 0:
        ok.append(f"协议名单就绪：{h.groups[0]} 只（0x132c）")
    else:
        warn.append("协议名单就绪：未见（0x132c 未到——名单基仍在，不影响收尾对账）")

    # F-72⑦：回合号唯一推进途径 = 回合收束（turnAdvance 日志与 hint 公式已删）。
    h = hits.get("回合收束")
    if h and h.groups:
        if int(h.groups[0]) >= 1:
            ok.append(f"回合收束推进：最终 回合{h.groups[0]}·上回合动作 {h.groups[1]} 条（共 {h.count} 次收束）")
        else:
            bad.append("回合收束：最终回合号卡 0（回合状态机未推进）")
    elif h:
        ok.append("回合收束：出现（未解析数量）")
    else:
        bad.append("回合收束：未见（回合号可能卡 0——收束是唯一推进途径）")

    h = hits.get("引擎真值注入")
    if h:
        applied = None
        m = re.search(r"applied\D*(\d+)", h.excerpt)
        if m:
            applied = int(m.group(1))
        if applied is None:
            warn.append(f"引擎真值注入：出现但未解析出 applied（人工看一行）：{h.excerpt[:120]}")
        elif applied > 0:
            ok.append(f"引擎真值注入：applied={applied}")
        else:
            bad.append("引擎真值注入：applied=0（注入空转）")
    else:
        bad.append("引擎真值注入：未见（军师吃的是影子状态）")

    h = hits.get("收尾对账")
    if h and h.groups:
        same, diff = int(h.groups[0]), int(h.groups[1])
        if diff == 0 and same >= 6:
            ok.append(f"收尾对账：一致 {same} 槽 / 差异 0 —— 全对")
        else:
            warn.append(f"收尾对账：一致 {same} 槽 / 差异 {diff} 条（差异即视觉/协议/name 层待收敛点，逐条看）")
    elif hits.get("收尾对账-跳过"):
        warn.append("收尾对账：跳过（本局无首发面板载荷——面板没出过？）")
    elif hits.get("收尾对账-异常"):
        bad.append("收尾对账：自身异常（看 [verify] 收尾对账异常 行）")
    else:
        warn.append("收尾对账：未见（局未正常收尾，或 app 提前关了）")

    h = hits.get("人工归属")
    if h:
        ok.append(f"人工归属（兜底被触发并自愈）：{h.groups[0] if h.groups else ''}")
    h = hits.get("先后手人工")
    if h:
        ok.append("先后手人工：已点选")

    h = hits.get("TS降级路径")
    if h:
        bad.append(f"TS 降级路径出现 ×{h.count}：{h.groups[0] if h.groups else ''}（识别引擎不可用！）")

    h = hits.get("渲染崩溃")
    if h:
        msg = (h.groups[1] if len(h.groups) > 1 else "")
        if "#310" in msg and "TeamEditPage" in h.excerpt:
            warn.append(f"渲染崩溃 ×{h.count}：React #310 @TeamEditPage——已知已定位（主窗路由，非助手域，不阻塞验收）")
        else:
            bad.append(f"渲染崩溃 ×{h.count}（新形态！须上报）：{h.excerpt[:160]}")
    return ok, warn, bad


def run(log_path: Path, scan_all: bool) -> int:
    if not log_path.exists():
        print(f"[FAIL] 日志不存在：{log_path}")
        return 1
    text = log_path.read_text(encoding="utf-8", errors="replace")
    lines = text.splitlines()
    scope = lines
    scope_note = "全文"
    if not scan_all:
        start_idx = max((i for i, ln in enumerate(lines) if SESSION_START_ANCHOR in ln), default=None)
        if start_idx is not None:
            scope = lines[start_idx:]
            scope_note = f"本会话（自行 {start_idx + 1} · 识别引擎就绪起）"

    print(f"== V42 实机验收日志对账 ==")
    print(f"日志: {log_path}（{len(lines)} 行）  范围: {scope_note}")
    hits = scan(scope)
    ok, warn, bad = judge(hits)

    # 未打局（无任何对局期锚点）时，纯「对局期未见」类失败降级为 PEND（退出码 2），避免误报。
    game_started = hits.get("首发名单就绪") is not None
    GAME_LABELS = ("首发名单就绪", "协议名单就绪", "回合协议推进",
                   "引擎真值注入", "回合收束", "收尾对账")
    pend: list[str] = []
    if not game_started:
        still_bad: list[str] = []
        for s in bad:
            if any(s.startswith(lbl) for lbl in GAME_LABELS):
                pend.append(s)
            else:
                still_bad.append(s)
        bad = still_bad

    print("\n-- 通过 --")
    for s in ok:
        print(f"[PASS] {s}")
    print("\n-- 告警（不阻塞，需人工判读）--")
    for s in warn:
        print(f"[WARN] {s}")
    if pend:
        print("\n-- 未打局（对局期锚点全缺；打完一局再跑）--")
        for s in pend:
            print(f"[PEND] {s}")
    print("\n-- 失败 --")
    for s in bad:
        print(f"[FAIL] {s}")

    cap = parse_capture(scope if not scan_all else lines)
    if cap:
        ts, iface, stats = cap
        print(f"\n-- 协议捕获（最后统计 @ {ts}）--")
        print(f"iface={iface}  " + " ".join(f"{k}={v}" for k, v in stats.items()))
        if game_started and stats.get("关键产出合计", 0) == 0:
            bad.append("协议捕获关键产出=0 但对局锚点在——捕获链可疑（查网卡/流量）")
        elif stats.get("总帧", 0) == 0:
            warn.append("捕获总帧=0：pcap 通道没在收包（查网卡 GUID）")

    print("\n判定: ", end="")
    if bad:
        print(f"失败（{len(bad)} 项）")
        return 1
    if not game_started:
        print("仅启动期（未见对局锚点——打完一局再跑）")
        return 2
    print("通过（对局锚点齐备，无失败项）")
    return 0


SELFTEST_LINES = [
    "[2026-09-24][12:00:00][loy::assistant][INFO] [recognition] 识别引擎就绪（Rust 掩码管线）：掩码=1053 同源=1053 附加=无(+0/跳过0) use_masked=true 来源=bundled:x",
    "[2026-09-24][12:00:00][loy::assistant][INFO] [speed] 图鉴速度索引就绪 1053 条（速度未知时按种族值给区间）",
    "[2026-09-24][12:00:01][loy::assistant][INFO] [proto-truth] 协议真值馈送 V42 启动（名单/技能池/出战/动作/魔法全量轮询）",
    "[2026-09-24][12:00:02][loy::assistant][INFO] [proto-truth] 协议真值馈送 V42 启动（名单/技能池/出战/动作/魔法全量轮询）",
    "[2026-09-24][12:05:00][loy::assistant][INFO] [proto-truth] 首发名单就绪（0x3bc·Rust 读面）：我方 6 只[水灵、棋绮后] / 敌方 6 只[鸭吉吉、迪莫]",
    "[2026-09-24][12:06:00][loy::assistant][INFO] [proto-truth] 协议名单就绪（12 只）：a、b",
    "[2026-09-24][12:07:00][loy::assistant][INFO] [proto-truth] 回合号按协议推进 → 回合 1（0x131a turnHint=2）",
    "[2026-09-24][12:07:01][loy::assistant][INFO] [engine] 引擎真值注入：{applied: 12, skipped: 0}（名单/HP/阵亡 → 会话）",
    "[2026-09-24][12:08:00][loy::assistant][INFO] [proto-truth] 回合收束 → 回合 1（上回合动作 2 条：我方x使用了【天洪】 / 敌方y使用了【贮藏】）",
    "[2026-09-24][12:09:00][loy::assistant][INFO] [proto-truth] 人工归属：天洪→我方（写入自愈缓存，同技能后续自动套用）",
    "[2026-09-24][12:20:00][loy::assistant][INFO] [verify] 收尾对账：名单一致 12 槽；差异 0 条（无）",
    "[2026-09-24][12:21:00][loy_showdown_desktop_lib::assistant_protocol_capture][INFO] [protocol-capture] 统计 iface='\\\\Device\\\\NPF_{GUID}' 总帧=1000 命中=50 畸形=0 ps_recv=Some(1000) ps_drop=Some(0) ps_ifdrop=Some(0) | flows=1 key_adoptions=1 0x1316命中=1 白名单产出=12 0x131a命中=5 回合观测产出=5 0x3bc命中=1 首发阵容产出=12 0x1324命中=3 阵亡产出=2 不可解密=0 连续不可解密=0 解密调用错=0 帧钟反查错=0",
]


def selftest() -> int:
    print("== selftest：全通过夹具 ==")
    hits = scan(SELFTEST_LINES)
    ok, warn, bad = judge(hits)
    assert not bad, f"不应有失败项: {bad}"
    assert len(ok) >= 8, f"通过项不足: {ok}"
    cap = parse_capture(SELFTEST_LINES)
    assert cap and cap[1].endswith("{GUID}'") and cap[2]["关键产出合计"] == 41, f"捕获解析错: {cap}"
    for s in ok:
        print(f"[PASS] {s}")
    print(f"[PASS] 协议捕获 iface={cap[1][-12:]} 关键产出合计={cap[2]['关键产出合计']}")

    print("\n== selftest：异常夹具（applied=0 + 降级 + 仅×1启动 + 差异对账）==")
    bad_lines = [
        "[2026-09-24][13:00:00][loy::assistant][INFO] [recognition] 识别引擎就绪（Rust 掩码管线）：掩码=1053 同源=1053 附加=无(+0/跳过0) use_masked=true 来源=x",
        "[2026-09-24][13:00:01][loy::assistant][INFO] [proto-truth] 协议真值馈送 V42 启动（名单/技能池/出战/动作/魔法全量轮询）",
        "[2026-09-24][13:01:00][loy::assistant][INFO] [recognition] 头像匹配走 TS 降级路径（引擎未就绪（非 Tauri 上下文 / 模板资产缺失））——训练闭环附加索引在本路径不参与",
        "[2026-09-24][13:02:00][loy::assistant][INFO] [engine] 引擎真值注入：{applied: 0, skipped: 12}（名单/HP/阵亡 → 会话）",
        "[2026-09-24][13:20:00][loy::assistant][INFO] [verify] 收尾对账：名单一致 9 槽；差异 3 条：槽2 圣火迪莫≠迪莫",
        "[2026-09-24][13:21:00][loy::assistant][INFO] [crash] 上次会话渲染崩溃（t）：Minified React error #310; ...｜组件栈： at ds (http://tauri.localhost/assets/TeamEditPage-De3auPf4.js:16:9964)",
    ]
    hits2 = scan(bad_lines)
    ok2, warn2, bad2 = judge(hits2)
    joined = " | ".join(bad2 + warn2)
    assert any("applied=0" in s for s in bad2), f"applied=0 应判失败: {bad2}"
    assert any("TS 降级" in s for s in bad2), f"降级应判失败: {bad2}"
    assert any("仅 ×1" in s for s in bad2), f"启动×1 应判失败: {bad2}"
    assert any("差异 3" in s for s in warn2), f"对账差异应判告警: {warn2}"
    assert any("#310" in s and "已知" in s for s in warn2), f"#310 应判已知告警: {warn2}"
    for s in bad2:
        print(f"[FAIL→预期] {s}")
    for s in warn2:
        print(f"[WARN→预期] {s}")
    print("\nselftest 全绿")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="V42 实机验收日志对账")
    ap.add_argument("--log", type=Path, default=DEFAULT_LOG)
    ap.add_argument("--all", action="store_true", help="全文统计（不限本会话）")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()
    if args.selftest:
        return selftest()
    return run(args.log, args.all)


if __name__ == "__main__":
    sys.exit(main())
