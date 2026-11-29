#!/usr/bin/env python3
"""实机验证判读 · A 局（回归基线）/ B 局（改动专项）三态裁决。

背景（为什么不是"看完一局凭感觉"）：
  2026-11-06 F-188 事故——为修「面板整局不出现」加了"在局证据去重"，反而把
  首发界面停留 >20s 判成新局，导致显示会话关闭/名单全清/回合动态全错。
  教训：① 改状态机边界必须可机械判定；② 有状态链被误重置的破坏面 ≫ 单帧识别错。

本工具只输出**日志/快照里有什么**，不做推测（L1-019）：
  - 有样本且全部满足 → PASS
  - 有样本且任一硬项不满足 → FAIL
  - **分母为 0（没采到）→ UNVERIFIED，且必须打印 0/0 与缺什么**（ADR-308 D3）

用法：
  # A 局：正常局（不干预打到自然结束）
  python tools/release/verify_realdevice.py --scenario a --log evidence/a/logcat.txt

  # B 局：长局（刻意拖到 40~55 回合）
  python tools/release/verify_realdevice.py --scenario b --log evidence/b/logcat.txt \
      --baseline evidence/a/baseline.json --json evidence/b/report.json

  # 有决策快照时（Android 落库导出 JSONL）：--snapshots evidence/x/snapshots.jsonl

判据来源：
  A 局 = ADR-300 acceptance A1/A6/A7/A8（可机械判的部分）
  B 局 = ADR-298 §4 验收阈值 + 本轮 D1/D5/D4 专项
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

# ── 日志行格式（唯一定义处；改日志格式必须同步这里） ──
RE_ROSTER = re.compile(r"roster=(\d+)/(\d+)")
# Windows 侧军师搜索诊断（assistantBattleMirror.diagLog）：
#   [搜索] sims=142 动作数=18 best=use_skill:2｜撞击=40/Q0.55 ...
RE_SEARCH = re.compile(r"\[搜索\]\s*sims=(\d+|未透出)\s*动作数=(\d+)\s*best=(\S+)")
# Android 侧决策上下文缓存（FloatingBattleEngineManager.cacheDecisionContext）
RE_CTX = re.compile(
    r"决策上下文已缓存:.*?turn=([-\d]+|null)\s+合法=(\d+)\s+决策点一致=(true|false)"
    r"(?:\s+建议停发=(\S+))?"
)
# 引擎/裁判回合上限日志（D1）
RE_TURN_CAP = re.compile(r"达到规则回合上限\s*(\d+)")
# 终局
RE_SETTLE = re.compile(r"0x132c|battle_settle|结算|settle", re.I)
# ADR-306 通道健康原因码
RE_CHANNEL = re.compile(r"capture_zero|protocol_drift|battle_lag")
# 协议回合号（日志里常见的 turn 行）
RE_TURN = re.compile(r"\bturn=(\d+)")


@dataclass
class Check:
    key: str
    name: str
    status: str  # PASS / FAIL / UNVERIFIED
    detail: str
    hard: bool = True  # FAIL 是否阻断

    def as_dict(self) -> dict:
        return {"key": self.key, "name": self.name, "status": self.status,
                "detail": self.detail, "hard": self.hard}


@dataclass
class Report:
    scenario: str
    checks: list[Check] = field(default_factory=list)
    metrics: dict = field(default_factory=dict)

    def verdict(self) -> str:
        if any(c.status == "FAIL" and c.hard for c in self.checks):
            return "FAIL"
        if any(c.status == "UNVERIFIED" for c in self.checks):
            return "UNVERIFIED"
        return "PASS"


def read_lines(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8", errors="replace").splitlines()


def scan(lines: list[str]) -> dict:
    """单遍扫描出所有判据需要的原始事实（不做判断）。"""
    roster_timeline: list[tuple[int, int, int]] = []  # (line_no, have, total)
    search: list[tuple[int, int, str]] = []  # (sims or -1, action_count, best)
    ctx: list[dict] = []  # Android 决策上下文
    turn_caps: list[int] = []
    channels: dict[str, int] = {}
    max_turn = -1
    settle_lines = 0
    for i, line in enumerate(lines, 1):
        m = RE_ROSTER.search(line)
        if m:
            roster_timeline.append((i, int(m.group(1)), int(m.group(2))))
        m = RE_SEARCH.search(line)
        if m:
            sims = -1 if m.group(1) == "未透出" else int(m.group(1))
            search.append((sims, int(m.group(2)), m.group(3)))
        m = RE_CTX.search(line)
        if m:
            ctx.append({
                "turn": None if m.group(1) == "null" else int(m.group(1)),
                "legal": int(m.group(2)),
                "same_point": m.group(3) == "true",
                "reason": m.group(4),
            })
        m = RE_TURN_CAP.search(line)
        if m:
            turn_caps.append(int(m.group(1)))
        for code in RE_CHANNEL.findall(line):
            channels[code] = channels.get(code, 0) + 1
        m = RE_TURN.search(line)
        if m:
            max_turn = max(max_turn, int(m.group(1)))
        if RE_SETTLE.search(line):
            settle_lines += 1
    return {
        "roster": roster_timeline,
        "search": search,
        "ctx": ctx,
        "turn_caps": turn_caps,
        "channels": channels,
        "max_turn": max_turn,
        "settle_lines": settle_lines,
    }


def check_roster(facts: dict) -> Check:
    """A1 出战身份：末次 roster 完整（6/6 或该格式满员）。"""
    tl = facts["roster"]
    if not tl:
        return Check("A1", "出战身份/首发名单", "UNVERIFIED", "日志无 roster 行（0/0 样本）")
    _, have, total = tl[-1]
    ok = total > 0 and have == total
    detail = f"末次 roster={have}/{total}（共 {len(tl)} 次变化）"
    return Check("A1", "出战身份/首发名单", "PASS" if ok else "FAIL", detail)


def check_advice_legal(facts: dict, snapshots: list[dict] | None) -> Check:
    """A7 建议合法：快照 best_action_id ∈ legal_actions。"""
    if snapshots:
        rows = [s for s in snapshots if (s.get("advice") or {}).get("issued")]
        if not rows:
            return Check("A7", "建议 ∈ 合法集", "UNVERIFIED",
                         f"快照共 {len(snapshots)} 条，其中 advice.issued=0/0")
        bad = []
        for s in rows:
            legal_ids = {a.get("action_id") for a in (s.get("legal_actions") or [])}
            best = (s.get("advice") or {}).get("best_action_id")
            if best and best not in legal_ids:
                bad.append((s.get("turn"), best))
        if bad:
            return Check("A7", "建议 ∈ 合法集", "FAIL",
                         f"{len(bad)}/{len(rows)} 越界，例：{bad[:3]}")
        return Check("A7", "建议 ∈ 合法集", "PASS",
                     f"{len(rows)}/{len(rows)} 全部在合法集内")
    # 无快照时退到 Android 日志（决策上下文行）
    ctx = facts["ctx"]
    if not ctx:
        return Check("A7", "建议 ∈ 合法集", "UNVERIFIED",
                     "无快照且无决策上下文日志（0/0）")
    mismatch = [c for c in ctx if not c["same_point"]]
    empty_legal = [c for c in ctx if c["legal"] == 0]
    if mismatch or empty_legal:
        return Check("A7", "建议 ∈ 合法集", "FAIL",
                     f"决策点不一致 {len(mismatch)}/{len(ctx)}，"
                     f"合法集为空 {len(empty_legal)}/{len(ctx)}")
    return Check("A7", "建议 ∈ 合法集", "PASS", f"{len(ctx)}/{len(ctx)} 决策点一致且合法集非空")


def check_decision_point_reason(facts: dict) -> Check:
    """D4-1：decision_point_mismatch 出现次数必须 0。"""
    ctx = facts["ctx"]
    if not ctx:
        return Check("D4-1", "决策点不一致停发", "UNVERIFIED", "无决策上下文日志（0/0）")
    hits = [c for c in ctx if c["reason"] == "decision_point_mismatch"]
    return Check("D4-1", "决策点不一致停发",
                 "FAIL" if hits else "PASS",
                 f"停发 {len(hits)}/{len(ctx)} 次"
                 + ("（建议/合法集不同拍）" if hits else ""))


def check_search_sims(facts: dict) -> Check:
    """D5-1 / ADR-298 §4：sims ≥ 动作数（否则价值表不完整）。"""
    rows = facts["search"]
    if not rows:
        return Check("D5-1", "搜索预算 sims ≥ 动作数", "UNVERIFIED",
                     "日志无 `[搜索]` 行（0/0；Android 侧无此日志，需 Windows）")
    starved = [(s, n) for s, n, _ in rows if s >= 0 and s < n]
    unknown = [1 for s, _, _ in rows if s < 0]
    if unknown:
        return Check("D5-1", "搜索预算 sims ≥ 动作数", "UNVERIFIED",
                     f"{len(unknown)}/{len(rows)} 行 sims 未透出")
    if starved:
        return Check("D5-1", "搜索预算 sims ≥ 动作数", "FAIL",
                     f"{len(starved)}/{len(rows)} 局 sims<动作数，例：{starved[:3]}")
    return Check("D5-1", "搜索预算 sims ≥ 动作数", "PASS", f"{len(rows)}/{len(rows)} 满足")


def check_switch_ratio(facts: dict, baseline: dict | None) -> Check:
    """D5-2：换人建议占比不得比基线高 20pp（防 D5 反向加剧换人）。"""
    rows = facts["search"]
    if not rows:
        return Check("D5-2", "换人建议占比", "UNVERIFIED", "无搜索日志（0/0）")
    switch = sum(1 for _, _, best in rows if best.startswith("switch_pet"))
    ratio = switch / len(rows)
    base = (baseline or {}).get("switch_ratio")
    if base is None:
        return Check("D5-2", "换人建议占比", "PASS",
                     f"{switch}/{len(rows)} = {ratio:.0%}（无基线，仅记录）", hard=False)
    delta = ratio - base
    ok = delta <= 0.20
    return Check("D5-2", "换人建议占比", "PASS" if ok else "FAIL",
                 f"{ratio:.0%} vs 基线 {base:.0%}（Δ{delta:+.0%}，红线 +20pp）")


def check_turn_cap(facts: dict) -> Check:
    """D1-1：回合上限判定不得早于规则上限（>50 才允许判终局）。"""
    caps = facts["turn_caps"]
    max_turn = facts["max_turn"]
    if not caps:
        # 没触发上限本身是正常（多数局 <50 回合）
        if max_turn < 0:
            return Check("D1-1", "回合上限 50 判定时机", "UNVERIFIED",
                         "日志既无上限行也无 turn 行（0/0）")
        return Check("D1-1", "回合上限 50 判定时机", "PASS",
                     f"未触达上限，局内最大 turn={max_turn}")
    early = [c for c in caps if c <= 50]
    if early:
        return Check("D1-1", "回合上限 50 判定时机", "FAIL",
                     f"{len(early)} 次在 turn≤50 就判终局（规则理解错，D1 需回滚）")
    return Check("D1-1", "回合上限 50 判定时机", "PASS",
                 f"{len(caps)} 次上限判定均在 turn>50")


def check_channel(facts: dict) -> Check:
    """A8 通道：无 capture_zero；其他原因码必须被看到（不是静默）。"""
    ch = facts["channels"]
    if not ch:
        return Check("A8", "采集通道健康", "PASS", "本局无异常原因码")
    if "capture_zero" in ch:
        return Check("A8", "采集通道健康", "FAIL",
                     f"capture_zero ×{ch['capture_zero']}（适配器零包，数据源缺失）")
    detail = ", ".join(f"{k}×{v}" for k, v in sorted(ch.items()))
    return Check("A8", "采集通道健康", "PASS", f"有异常但已如实上报：{detail}")


def check_settle(facts: dict) -> Check:
    """A9 终局：日志可判部分（是否出现结算帧）。完整一致性需人工/scorecard。"""
    if facts["settle_lines"] == 0:
        return Check("A9", "终局一致", "UNVERIFIED", "未见结算帧（0/0）")
    return Check("A9", "终局一致", "PASS",
                 f"结算帧 ×{facts['settle_lines']}（与面板一致性需人工确认）", hard=False)


def load_snapshots(path: Path | None) -> list[dict] | None:
    if not path:
        return None
    out = []
    for line in read_lines(path):
        line = line.strip()
        if not line:
            continue
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return out


def main() -> int:
    p = argparse.ArgumentParser(description="实机验证判读（A 回归基线 / B 改动专项）")
    p.add_argument("--scenario", required=True, choices=["a", "b"])
    p.add_argument("--log", required=True, help="logcat.txt 或 assistant.log")
    p.add_argument("--snapshots", default=None, help="决策快照 JSONL（Android 导出）")
    p.add_argument("--baseline", default=None, help="A 局产出的 baseline.json（B 局用）")
    p.add_argument("--json", default=None, help="报告输出路径")
    args = p.parse_args()

    log_path = Path(args.log)
    if not log_path.is_file():
        print(f"✗ 日志不存在：{log_path}", file=sys.stderr)
        return 2
    lines = read_lines(log_path)
    facts = scan(lines)
    snaps = load_snapshots(Path(args.snapshots) if args.snapshots else None)
    baseline = json.loads(Path(args.baseline).read_text(encoding="utf-8")) if args.baseline else None

    rep = Report(scenario=args.scenario)
    rep.checks.append(check_roster(facts))
    rep.checks.append(check_advice_legal(facts, snaps))
    rep.checks.append(check_channel(facts))

    if args.scenario == "a":
        rep.checks.append(check_settle(facts))
    else:
        rep.checks.append(check_turn_cap(facts))
        rep.checks.append(check_search_sims(facts))
        rep.checks.append(check_switch_ratio(facts, baseline))
        rep.checks.append(check_decision_point_reason(facts))

    # 基线指标（A 局产出，供 B 局对比）
    rows = facts["search"]
    rep.metrics = {
        "scenario": args.scenario,
        "log": str(log_path),
        "lines": len(lines),
        "roster_events": len(facts["roster"]),
        "search_samples": len(rows),
        "switch_ratio": (
            sum(1 for _, _, b in rows if b.startswith("switch_pet")) / len(rows)
            if rows else None
        ),
        "sims_min": min((s for s, _, _ in rows if s >= 0), default=None),
        "sims_median": (
            sorted(s for s, _, _ in rows if s >= 0)[len([1 for s in rows if s[0] >= 0]) // 2]
            if any(s >= 0 for s, _, _ in rows) else None
        ),
        "max_turn": facts["max_turn"],
        "turn_caps": facts["turn_caps"],
        "decision_ctx": len(facts["ctx"]),
        "channels": facts["channels"],
        "verdict": rep.verdict(),
    }

    title = "A 局 · 回归基线" if args.scenario == "a" else "B 局 · 改动专项"
    print(f"=== {title} ===")
    # 纯 ASCII 标记：Windows 控制台默认 GBK，emoji 会 UnicodeEncodeError
    tag = {"PASS": "[PASS]", "FAIL": "[FAIL]", "UNVERIFIED": "[ ?  ]"}
    for c in rep.checks:
        print(f"{tag[c.status]} [{c.key}] {c.name}: {c.status}  {c.detail}")
    print(f"\n总体: {rep.verdict()}")
    if rep.verdict() == "UNVERIFIED":
        print("（UNVERIFIED = 该判据没有样本，不能当通过——ADR-308 D3）")

    if args.json:
        out = Path(args.json)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(
            json.dumps({"scenario": args.scenario, "verdict": rep.verdict(),
                        "checks": [c.as_dict() for c in rep.checks],
                        "metrics": rep.metrics}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        print(f"报告已写入：{out}")

    return 0 if rep.verdict() != "FAIL" else 1


if __name__ == "__main__":
    raise SystemExit(main())
