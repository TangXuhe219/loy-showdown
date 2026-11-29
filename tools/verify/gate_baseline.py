#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""1.1.0 发版门槛基线量测器（RM-ARCH-013 · 2026-11-14 用户拍板 8 项门槛）。

一次跑出五把尺子的**基线数字**（先量基线，军师达标线由用户按基线定）。
v2（2026-11-14）：首跑戳穿三处测量假象后重写聚合层——伤害探针零样本是「等级未知跳过」
而非无伤害、揭示面在 `skills.equippedIds` 不在 `creatures.carriedSkillIds`、
军师 `alts` 不含 `best`（best∈alts 指标结构性无效，已删）。

| 尺子 | 门槛项 | 本工具实际量到什么（真实口径） | 显式没量什么（L1-019） |
|---|---|---|---|
| ① 回合动态 | #5 | 账本事实表动作「未识别」占比（未解码清单量化，**按账本日期分桶**）；消费链事件累计一致率（perform_events_drain 逐 tick 累加 vs 事实表，±5%） | TS 面板逐 tick 渲染态断言归 ADR-345（panelTruthReplay.test.ts） |
| ② 伤害 | #6a | **协议自洽口径**：伤害块↔HP 差分四分类（battle_replay_gate，语料局 pairs_consistent/pairs_evaluated）；damage_level_probe 的比对/跳过分布如实报（样本覆盖不足即如实说） | 「伤害预测值 vs 实战」完整预测口径（需引擎重放生成预测值）→ 第二批 |
| ③ 敌方配置 | #6b | 揭示覆盖率（skills 答案 `equippedIds` 非空占比）+ 揭示自洽（`equippedIds ⊆ skillIds`） | 「揭示前推断面 vs 揭示面」命中率（需显示侧推断快照）→ 第二批 |
| ④ 引擎对齐 | #7 | 等级域**全分类分布**（f91 真值 vs 引擎阶梯/层数换算，level_state_probe 所有 summary 键）+ 事件序违例（event_order_probe） | HP/能量/技能面/出战/胜负 六域逐回合全量对拍 + 下回合合法动作集预判 → 第二批 |
| ⑤ 军师 | #8 | 决策点数 / 停发率 / 结构矛盾计数 / Q 饱和率 / [搜索] 排序自洽率（附平票注记） | 「军师推荐 vs 引擎深度搜索长期收益最优」一致率（需决策点状态重建）→ 第二批，线由用户按基线定 |

语义判定全部在 Rust 探针（L1-003）；本工具只编排、配对、聚合（L2-011 不重写规则）。
用法：
    python tools/verify/gate_baseline.py
退出码：0 成功（数据源缺失如实登记）；2 环境错误（探针二进制缺失等硬故障）。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from datetime import date, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import run_probes  # 复用既有探针编排（唯一入口约定），不复制其语义

REPO = Path(__file__).resolve().parents[2]
BIN_DIR = REPO / "core" / "target" / "debug"
LEDGER_TS_RE = re.compile(r"ledger_(\d+)_")


def ledger_ts_ms(name: str) -> int | None:
    m = LEDGER_TS_RE.search(name)
    return int(m.group(1)) if m else None


# ── 尺子① 回合动态：账本事实 vs 消费链问答 ───────────────────────────────

def ruler_actions(panel_root: Path) -> dict:
    """动作识别率（按账本日期分桶）+ perform 计数并排（启发式口径）。

    facts 首行 = 账本记录事件（地面真值）。「未识别动作」= 解析层未解码的 0x1322
    动作声明（未解码清单量化）。消费链口径 = facts 施放+阵亡 vs 末 tick
    perform 问答条数；只作并排对照与「口径一致局数」，不冒充逐 tick 断言。
    """
    ticks_dir = panel_root / "ticks"
    out = {"available": False, "games": 0}
    if not ticks_dir.is_dir():
        out["reason"] = f"缺 ticks 目录：{ticks_dir}"
        return out
    out["available"] = True
    buckets: dict[str, dict] = {}
    perf_facts_total = perf_ans_total = perf_match_games = comparable = 0
    unrec_examples: dict[str, int] = {}

    def bucket_of(name: str) -> dict:
        ts = ledger_ts_ms(name)
        key = "未知日期"
        if ts:
            key = "近7天" if (datetime.now().timestamp() * 1000 - ts) <= 7 * 86400_000 else "更早"
        return buckets.setdefault(key, {"games": 0, "actions": 0, "unrecognized": 0,
                                        "casts": 0, "deaths": 0, "turns": 0})

    for tf in sorted(ticks_dir.glob("*.jsonl")):
        lines = tf.read_text(encoding="utf-8", errors="replace").splitlines()
        if not lines:
            continue
        try:
            facts = json.loads(lines[0]).get("facts", {})
        except json.JSONDecodeError:
            continue
        out["games"] += 1
        b = bucket_of(tf.stem)
        b["games"] += 1
        acts = facts.get("battleActions") or []
        casts = facts.get("castEvents") or []
        deaths = facts.get("deaths") or []
        turns = facts.get("turns") or []
        b["actions"] += len(acts)
        b["casts"] += len(casts)
        b["deaths"] += len(deaths)
        b["turns"] += len(turns)
        for a in acts:
            try:
                raw = json.loads(a) if isinstance(a, str) else a
            except json.JSONDecodeError:
                continue
            if raw.get("describe") == "未识别动作":
                b["unrecognized"] += 1
                key = f"msgType={raw.get('msgType')} skillId={raw.get('skillId')}"
                unrec_examples[key] = unrec_examples.get(key, 0) + 1
        last = None
        n_perf = 0
        for ln in lines[1:]:
            try:
                t = json.loads(ln)
            except json.JSONDecodeError:
                continue
            raw = ((t.get("answers") or {}).get("assistant_protocol_perform_events_drain") or {}).get("ok")
            if raw:
                try:
                    v = json.loads(raw)
                    if isinstance(v, list):
                        n_perf += len(v)
                    elif isinstance(v, dict):
                        n_perf += sum(len(x) for x in v.values() if isinstance(x, list))
                except json.JSONDecodeError:
                    pass
            if t.get("answers"):
                last = t
        if last is None or n_perf == 0:
            continue
        comparable += 1
        fact_perf = len(casts) + len(deaths)
        perf_facts_total += fact_perf
        perf_ans_total += n_perf
        if abs(n_perf - fact_perf) <= max(2, fact_perf * 0.05):
            perf_match_games += 1
    out.update({
        "buckets": buckets,
        "unrecognized_examples": dict(sorted(unrec_examples.items(), key=lambda kv: -kv[1])[:8]),
        "perf_count": {"facts_casts_plus_deaths": perf_facts_total, "answers_drain_accumulated": perf_ans_total,
                       "accumulated_match_games": perf_match_games, "comparable_games": comparable,
                       "note": "问答 perform_events_drain 为增量口径：逐 tick 累加后与事实表对照（±5% 容差；"
                               "12/12 抽样验证缺口≈1% 为尾帧未 flush）。逐 tick 渲染态断言归 ADR-345"},
        "turn_regressions": sum(
            int(json.loads(l0).get("facts", {}).get("turnRegressions") or 0)
            for tf in ticks_dir.glob("*.jsonl")
            for l0 in tf.read_text(encoding="utf-8", errors="replace").splitlines()[:1]),
    })
    return out


# ── 尺子③ 敌方配置：揭示覆盖率与自洽（skills.equippedIds 是揭示面） ──────

def ruler_enemy_config(panel_root: Path) -> dict:
    ticks_dir = panel_root / "ticks"
    out = {"available": False, "clusters": 0, "revealed": 0,
           "reveal_subset_of_face": 0, "note": "揭示真值=skills 答案 equippedIds（0x131a 揭示）；"
           "「揭示前推断面 vs 揭示面」命中率需显示侧推断快照，登记第二批"}
    if not ticks_dir.is_dir():
        out["reason"] = f"缺 ticks 目录：{ticks_dir}"
        return out
    out["available"] = True
    for tf in sorted(ticks_dir.glob("*.jsonl")):
        lines = tf.read_text(encoding="utf-8", errors="replace").splitlines()
        seen: dict = {}
        for ln in lines[1:]:
            try:
                t = json.loads(ln)
            except json.JSONDecodeError:
                continue
            raw = ((t.get("answers") or {}).get("assistant_protocol_skills") or {}).get("ok")
            if not raw:
                continue
            try:
                rows = json.loads(raw)
            except json.JSONDecodeError:
                continue
            if not isinstance(rows, list):
                continue
            for r in rows:
                key = (r.get("playerId"), r.get("cluster"))
                rec = seen.setdefault(key, {"equipped": [], "skills": []})
                if r.get("equippedIds"):
                    rec["equipped"] = r["equippedIds"]
                if r.get("skillIds"):
                    rec["skills"] = r["skillIds"]
        for rec in seen.values():
            out["clusters"] += 1
            if rec["equipped"]:
                out["revealed"] += 1
                if set(rec["equipped"]) <= set(rec["skills"]):
                    out["reveal_subset_of_face"] += 1
    return out


# ── 尺子④② 既有 Rust 探针聚合（run_probes 唯一入口） ──────────────────────

def ruler_probes(ledger_root: Path) -> dict:
    if not ledger_root.is_dir():
        return {"available": False, "reason": f"缺账本根：{ledger_root}"}
    targets = run_probes.ledger_dirs(ledger_root)
    agg: dict = {"available": True, "sessions": len(targets)}
    sums: dict[str, dict] = {"level": {}, "event": {}, "damage_level": {}}
    errors = []
    for t in targets:
        for probe_bin, key in (("level_state_probe", "level"), ("event_order_probe", "event"),
                               ("damage_level_probe", "damage_level")):
            res = run_probes.run_probe(probe_bin, "ledger", t)
            if res["exit"] == 2:
                errors.append(f"{t.name}/{probe_bin}: {(res.get('error') or res.get('stderr', ''))[:100]}")
                continue
            s = (res.get("report") or {}).get("summary") or {}
            for k, v in s.items():
                if isinstance(v, (int, float)):
                    sums[key][k] = sums[key].get(k, 0) + int(v)
    # 语料局：battle_replay_gate 伤害↔HP 差分 + 能耗一致性（报告在 games[].probes）
    gate = {"available": False}
    corpus = REPO / "_tmp_corpus"
    gate_bin = BIN_DIR / ("battle_replay_gate.exe" if os.name == "nt" else "battle_replay_gate")
    if corpus.is_dir() and gate_bin.is_file():
        req = json.dumps({"mode": "root", "path": str(corpus)})
        p = subprocess.run([str(gate_bin), "stdin"], input=req, capture_output=True,
                           text=True, encoding="utf-8", errors="replace", cwd=str(REPO))
        try:
            gj = json.loads((p.stdout or "").strip() or "{}")
            dmg = {"pairs_evaluated": 0, "pairs_consistent": 0, "findings_total": 0}
            ene = {"findings_total": 0, "classifications": {}}
            for g in gj.get("games") or []:
                pr = g.get("probes") or {}
                ds = ((pr.get("damage_hp_differential") or {}).get("stats")) or {}
                for k in ("pairs_evaluated", "pairs_consistent"):
                    dmg[k] += int(ds.get(k) or 0)
                dmg["findings_total"] += int((pr.get("damage_hp_differential") or {}).get("findings_total") or 0)
                ene["findings_total"] += int((pr.get("energy_cost_consistency") or {}).get("findings_total") or 0)
            cls = (gj.get("probes_summary") or {}).get("classification") or {}
            ene["classifications"] = cls
            gate = {"available": True, "games": len(gj.get("games") or []),
                    "damage_hp_differential": dmg, "energy_cost_consistency": ene}
        except json.JSONDecodeError:
            gate = {"available": False, "reason": "battle_replay_gate 输出非 JSON"}
    elif not corpus.is_dir():
        gate = {"available": False, "reason": "缺 _tmp_corpus（gitignored 本地语料）"}
    agg.update({"level": sums["level"], "event": sums["event"], "damage_level": sums["damage_level"],
                "gate_corpus": gate, "errors": errors[:5]})
    return agg


# ── 尺子⑤ 军师：日志基线 ────────────────────────────────────────────────

ADV_LINE = re.compile(r"军师回合建议已产出：.*?turn=(\d+).*?best=([^｜]*?)\s+alts=\[([^\]]*)\]\s*动作数=(\d+)")
SEARCH_LINE = re.compile(r"\[搜索\]\s*sims=(\S+)\s*动作数=(\d+)\s*best=([^｜]*)｜(.*)")
# ADR-358/359：自审计与逐回合语料（只读日志；口径见 ruler_audit 注释）。
AUDIT_FINDING = re.compile(r"\[audit\]\s+(info|warn)\s+([A-Za-z0-9_]+)")
AUDIT_SUMMARY = re.compile(r"\[audit\]\s*本局自审计[：:]\s*(.*)$")
ROUND_FACTS_LINE = re.compile(r"\[round-facts\]\s+(\S+?)\|(\{.*\})\s*$")


def ruler_advisor(log_path: Path) -> dict:
    """停发率 / 结构矛盾 / Q 饱和 / 排序自洽。

    结构事实：`alts` 是备选列表**不含** best（best∈alts 指标结构性无效，v1 曾误用）。
    排序自洽 = [搜索] 行「首行=最高Q」；Q 平票时该口径偏严，读数注意。
    """
    out = {"available": False, "decision_points": 0, "stopped": 0,
           "contradiction_best_without_actions": 0, "contradiction_actions_without_best": 0,
           "search_lines": 0, "first_is_max_q": 0,
           "q_total": 0, "q_saturated": 0,
           "note": "alts 不含 best（备选语义）；排序自洽口径在 Q 平票时偏严"}
    if not log_path.is_file():
        out["note"] = f"缺军师日志：{log_path}"
        return out
    out["available"] = True
    for line in log_path.read_text(encoding="utf-8", errors="replace").splitlines():
        m = ADV_LINE.search(line)
        if m:
            out["decision_points"] += 1
            best, n_actions = m.group(2).strip(), int(m.group(4))
            if n_actions == 0 and best not in ("-", ""):
                out["contradiction_best_without_actions"] += 1
            if n_actions > 0 and best in ("-", ""):
                out["contradiction_actions_without_best"] += 1
            if best in ("-", "") or n_actions == 0:
                out["stopped"] += 1
            continue
        s = SEARCH_LINE.search(line)
        if s:
            out["search_lines"] += 1
            pairs = re.findall(r"([^=｜/\s]+)=([0-9]+)/Q([0-9.]+)", s.group(4))
            if pairs:
                qs = [float(q) for _n, _v, q in pairs]
                for q in qs:
                    out["q_total"] += 1
                    if q >= 0.999 or q <= 0.001:
                        out["q_saturated"] += 1
                if qs[0] >= max(qs):
                    out["first_is_max_q"] += 1
    n = out["decision_points"]
    out["stop_rate"] = round(out["stopped"] / n, 4) if n else None
    out["first_is_max_rate"] = round(out["first_is_max_q"] / out["search_lines"], 4) if out["search_lines"] else None
    out["q_saturation_rate"] = round(out["q_saturated"] / out["q_total"], 4) if out["q_total"] else None
    return out


# ── 汇总输出 ────────────────────────────────────────────────────────────

def ruler_audit(log_path: Path) -> dict:
    """自审计与逐回合语料（ADR-358/359）。

    - 审计命中：`[audit] (info|warn) <id> ...` 与结算汇总 `[audit] 本局自审计：…`；
    - 逐回合语料：`[round-facts] <ledgerId>|{json}`（round_facts/v1）——
      六域可比回合计数 + 施放↔行对拍的未归因差额（`unexplained`）。

    全部只读日志，不依赖账本/探针；日志轮转导致覆盖不足时如实登记（不冒充已量）。
    """
    out = {
        "available": False, "audit_findings": {}, "audit_summaries": 0,
        "summary_zero_finding": 0, "summary_with_finding": 0,
        "round_facts_ledgers": 0, "round_lines": 0, "settle_lines": 0,
        "comparable": {"hp": 0, "energy": 0, "level": 0, "active": 0, "skill_face": 0},
        "parity": {"expected": 0, "rows": 0, "attributed": 0, "unexplained": 0,
                   "pending_retry": 0, "tail_flush": 0, "batch_exception": 0},
        "note": "",
    }
    if not log_path.is_file():
        out["note"] = f"缺日志：{log_path}"
        return out
    out["available"] = True
    ledgers: set[str] = set()
    last_parity_by_ledger: dict[str, dict] = {}
    for line in log_path.read_text(encoding="utf-8", errors="replace").splitlines():
        m = AUDIT_FINDING.search(line)
        if m:
            sev, aid = m.group(1), m.group(2)
            cur = out["audit_findings"].setdefault(aid, {"info": 0, "warn": 0})
            cur[sev] += 1
            continue
        s = AUDIT_SUMMARY.search(line)
        if s:
            out["audit_summaries"] += 1
            if s.group(1).strip().startswith("零发现"):
                out["summary_zero_finding"] += 1
            else:
                out["summary_with_finding"] += 1
            continue
        f = ROUND_FACTS_LINE.search(line)
        if not f:
            continue
        ledger_id, raw = f.group(1), f.group(2)
        try:
            obj = json.loads(raw)
        except json.JSONDecodeError:
            continue
        ledgers.add(ledger_id)
        if obj.get("type") == "settle":
            out["settle_lines"] += 1
            continue
        out["round_lines"] += 1
        dom = obj.get("domains") or {}
        for side in ("my", "enemy"):
            if (dom.get("hp") or {}).get(side):
                out["comparable"]["hp"] += 1
            if (dom.get("energy") or {}).get(side):
                out["comparable"]["energy"] += 1
            if (dom.get("level") or {}).get(side):
                out["comparable"]["level"] += 1
            if ((dom.get("active") or {}).get(side) or {}).get("name"):
                out["comparable"]["active"] += 1
            faces = [x for x in ((dom.get("skillFace") or {}).get(side) or []) if x.get("complete")]
            if faces:
                out["comparable"]["skill_face"] += 1
        par = obj.get("parity") or {}
        if par:
            last_parity_by_ledger[ledger_id] = par
    out["round_facts_ledgers"] = len(ledgers)
    # 对拍取**每局最后一条累计快照**（parity 是局级累计，不是逐回合增量）。
    for par in last_parity_by_ledger.values():
        expected = int(par.get("logicalEt1") or 0)
        rows = int(par.get("csRows") or 0)
        attributed = (int(par.get("dropActionSeen") or 0) + int(par.get("dropRetryBudgetExceeded") or 0)
                      + int(par.get("dropRetryQueueOverflow") or 0) + int(par.get("dropRetryPendingAtEnd") or 0))
        out["parity"]["expected"] += expected
        out["parity"]["rows"] += rows
        out["parity"]["attributed"] += attributed
        out["parity"]["unexplained"] += max(0, expected - rows - attributed)
        out["parity"]["pending_retry"] += int(par.get("pendingRetry") or 0)
        out["parity"]["tail_flush"] += int(par.get("tailFlushLoss") or 0)
        out["parity"]["batch_exception"] += int(par.get("dropBatchException") or 0)
    return out


def build_report(args) -> dict:
    ledger_root = Path(args.ledger_root) if args.ledger_root else Path(
        os.environ.get("APPDATA", "")) / "com.loyshowdown.desktop" / "battle_ledger"
    advisor = Path(args.advisor_log) if args.advisor_log else Path(
        os.environ.get("LOCALAPPDATA", "")) / "com.loyshowdown.desktop" / "logs" / "assistant.log"
    panel_root = Path(args.panel_replay)
    return {
        "schema": "gate_baseline/v2",
        "date": date.today().isoformat(),
        "ruler_actions": ruler_actions(panel_root),
        "ruler_enemy_config": ruler_enemy_config(panel_root),
        "ruler_probes": ruler_probes(ledger_root),
        "ruler_advisor": ruler_advisor(advisor),
        "ruler_audit": ruler_audit(advisor),
        "registered_gaps": [
            "#5 显示层逐 tick 渲染态断言归 ADR-345 panelTruthReplay.test.ts（本基线为聚合计数口径）",
            "#6a 伤害预测值 vs 实战完整预测口径（需引擎重放生成预测值）→ 第二批；91 账本局→语料转换器（差分四分类扩样本 + ADR-329 1d-1 语料保全）→ 第二批",
            "#6b 揭示前推断面 vs 揭示面命中率（需显示侧推断快照）→ 第二批",
            "#7 六域逐回合**已落 live 语料**（round_facts/v1：日志 + tools/verify/round_facts_from_log.py）；仍缺「下回合合法动作集预判」→ 第二批（路径=载荷→protocol_apply 重放）",
            "#8 军师推荐 vs 引擎深度搜索长期收益最优一致率（需决策点状态重建）→ 第二批，达标线由用户按基线定",
            "#审计 日志轮转后历史不可回溯 → 若需按 ledger 强归档，后续批出 Rust 账本侧车（ADR-359 不做节）",
        ],
    }


def to_markdown(rep: dict) -> str:
    a, e, p, d = rep["ruler_actions"], rep["ruler_enemy_config"], rep["ruler_probes"], rep["ruler_advisor"]
    lines = [
        f"# 1.1.0 发版门槛基线（{rep['date']} · gate_baseline/v2）",
        "",
        "> 由 `tools/verify/gate_baseline.py` 生成（勿手改）。先量基线：军师达标线待用户按基线裁定。",
        "> 每个数字的口径见工具头注释；量不到的在文末「登记缺口」，不冒充已量。",
        "",
        "## ① 回合动态（门槛#5）",
    ]
    if a.get("available"):
        lines.append(f"- 覆盖：{a['games']} 局（面板回放 ADR-345）")
        for name, b in sorted(a.get("buckets", {}).items()):
            rate = round(b["unrecognized"] / b["actions"], 4) if b["actions"] else None
            lines.append(f"- 【{name}】{b['games']} 局：动作 {b['actions']}（**未识别 {b['unrecognized']} = {rate}**）"
                         f" / 施放 {b['casts']} / 阵亡 {b['deaths']} / 回合 {b['turns']}")
        if a.get("unrecognized_examples"):
            lines.append("- 未识别清单（top）：" + "；".join(f"{k} ×{v}" for k, v in a["unrecognized_examples"].items()))
        pc = a.get("perf_count", {})
        lines.append(f"- 消费链事件累计（drain 累加 vs 事实表，±5%）：facts 施放+阵亡 {pc.get('facts_casts_plus_deaths')} "
                     f"vs 累加 {pc.get('answers_drain_accumulated')}；一致 {pc.get('accumulated_match_games')}/{pc.get('comparable_games')} 局")
        lines.append(f"- 回合回退违例：{a.get('turn_regressions')}")
    else:
        lines.append(f"- 不可用：{a.get('reason')}")
    lines += ["", "## ② 伤害（门槛#6a）"]
    g = p.get("gate_corpus", {}) if p.get("available") else {}
    if g.get("available"):
        dm = g["damage_hp_differential"]
        rate = round(dm["pairs_consistent"] / dm["pairs_evaluated"], 4) if dm["pairs_evaluated"] else None
        lines.append(f"- 协议自洽口径（伤害块↔HP 差分，{g['games']} 语料局）："
                     f"一致 {dm['pairs_consistent']}/{dm['pairs_evaluated']}（{rate}），findings {dm['findings_total']}")
        ene = g["energy_cost_consistency"]
        lines.append(f"- 能耗一致性 findings {ene['findings_total']}（四分类累计：{json.dumps(ene['classifications'], ensure_ascii=False)}）")
    else:
        lines.append(f"- 语料局差分：不可用（{g.get('reason', '未跑')}）")
    dm2 = p.get("damage_level", {}) if p.get("available") else {}
    if dm2:
        lines.append(f"- damage_level_probe（等级→伤害响应）：比对 {dm2.get('comparisons', 0)} / 命中 {dm2.get('match', 0)}"
                     f" / 漂移 {dm2.get('damageDrift', 0)} / **等级未知跳过 {dm2.get('skippedLevelUnknown', 0)}**"
                     f"（样本覆盖不足即如实报，不判绿）")
    lines += ["", "## ③ 敌方配置揭示（门槛#6b）"]
    if e.get("available"):
        rate = round(e["revealed"] / e["clusters"], 4) if e["clusters"] else None
        sub = round(e["reveal_subset_of_face"] / e["revealed"], 4) if e["revealed"] else None
        lines.append(f"- 技能面簇 {e['clusters']}：**终局**已揭示 equippedIds {e['revealed']}（{rate}）；"
                     f"揭示⊆技能面（自洽）{e['reveal_subset_of_face']}/{e['revealed']}（{sub}）")
        lines.append(f"- 注：{e.get('note', '')}（分母=技能面簇，终局口径；揭示『前』的推断命中率不在本行）")
    else:
        lines.append(f"- 不可用：{e.get('reason')}")
    lines += ["", "## ④ 引擎对齐（门槛#7 · 两真域先量，全分类如实）"]
    if p.get("available"):
        lines.append(f"- 等级域（f91 真值 vs 引擎阶梯/层数换算，覆盖 {p['sessions']} 账本局）："
                     + " / ".join(f"{k}={v}" for k, v in sorted(p["level"].items())))
        lines.append("  - 注：points 与已列分类之和的差额 = 未构成可比对照的点（探针未单列计数，第二批补计数器）；勿把 points 直接当一致率分母")
        ev = p["event"]
        lines.append(f"- 事件序（换人/阵亡链）：" + " / ".join(f"{k}={v}" for k, v in sorted(ev.items()) if k != "sessions"))
        if p.get("errors"):
            lines.append(f"- 探针错误样本：{p['errors']}")
    else:
        lines.append(f"- 不可用：{p.get('reason')}")
    lines += ["", "## ⑤ 军师（门槛#8 · 先量基线）"]
    if d.get("available"):
        lines += [
            f"- 决策点 {d['decision_points']}：停发 {d['stopped']}（停发率 {d['stop_rate']}）",
            f"- 结构矛盾：动作数=0 却有 best {d['contradiction_best_without_actions']}；"
            f"动作数>0 却无 best {d['contradiction_actions_without_best']}",
            f"- [搜索] 行 {d['search_lines']}：排序自洽（首行=最高Q）{d['first_is_max_rate']}（Q 平票时偏严）；"
            f"**Q 饱和率 {d['q_saturation_rate']}**（Q≈0/1 占比，饱和即估值不可信）",
            f"- 注：{d.get('note', '')}",
        ]
    else:
        lines.append(f"- 不可用：{d.get('note')}")
    # ⑥ 自审计与逐回合语料（ADR-358/359）
    u = rep.get("ruler_audit") or {}
    lines += ["", "## ⑥ 自审计与六域语料（ADR-358/359 · 只读日志）"]
    if u.get("available"):
        lines.append(
            f"- 结算汇总 {u['audit_summaries']} 局：零发现 {u['summary_zero_finding']} / 有命中 {u['summary_with_finding']}"
        )
        if u.get("audit_findings"):
            top = sorted(u["audit_findings"].items(), key=lambda kv: -(kv[1]["warn"] + kv[1]["info"]))[:10]
            lines.append("- 命中项（warn/info）：" + "；".join(
                f"{k} {v['warn']}/{v['info']}" for k, v in top
            ))
        else:
            lines.append("- 命中项：无（本日志窗内未出现 [audit] 发现行）")
        c = u.get("comparable") or {}
        lines.append(
            f"- 六域可比回合：HP {c.get('hp', 0)} / 能量 {c.get('energy', 0)} / 等级 {c.get('level', 0)}"
            f" / 出战 {c.get('active', 0)} / 技能面 {c.get('skill_face', 0)}"
            f"（覆盖 {u['round_facts_ledgers']} 局 / {u['round_lines']} 回合行 / 结算 {u['settle_lines']} 行）"
        )
        p = u.get("parity") or {}
        lines.append(
            f"- 施放↔行对拍：应成行 {p.get('expected', 0)} / 实际 {p.get('rows', 0)}"
            f" / 已归因丢 {p.get('attributed', 0)} / **未归因 {p.get('unexplained', 0)}**"
            f"（重试残留 {p.get('pending_retry', 0)} / 结算尾丢 {p.get('tail_flush', 0)} / 批次异常 {p.get('batch_exception', 0)}）"
        )
    else:
        lines.append(f"- 不可用：{u.get('note')}")
    lines += ["", "## 登记缺口（L1-019，均未冒充已量）"]
    lines += [f"- {x}" for x in rep["registered_gaps"]]
    lines += ["", "## 复跑", "```", "python tools/verify/gate_baseline.py", "```", ""]
    return "\n".join(lines)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="1.1.0 发版门槛基线量测器")
    ap.add_argument("--panel-replay", default=str(REPO / "_tmp_panel_replay"))
    ap.add_argument("--ledger-root", default=None, help="缺省 %APPDATA%/com.loyshowdown.desktop/battle_ledger")
    ap.add_argument("--advisor-log", default=None, help="缺省 %LOCALAPPDATA%/com.loyshowdown.desktop/logs/assistant.log")
    ap.add_argument("--out-md", default=str(REPO / "docs" / "verify" / f"基线_1.1.0门槛_{date.today().isoformat()}.md"))
    ap.add_argument("--out-json", default=str(REPO / "docs" / "verify" / f"基线_1.1.0门槛_{date.today().isoformat()}.json"))
    ap.add_argument("--json-only", action="store_true")
    args = ap.parse_args(argv)

    suffix = ".exe" if os.name == "nt" else ""
    missing = [n for n in ("level_state_probe", "event_order_probe", "damage_level_probe")
               if not (BIN_DIR / f"{n}{suffix}").is_file()]
    if missing:
        print(f"缺少探针二进制 {missing}（先 cargo build --manifest-path core/Cargo.toml -p boundary-common --bins）",
              file=sys.stderr)
        return 2

    rep = build_report(args)
    js = json.dumps(rep, ensure_ascii=False, indent=2)
    Path(args.out_json).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out_json).write_text(js, encoding="utf-8")
    if args.json_only:
        print(js)
    else:
        md = to_markdown(rep)
        Path(args.out_md).write_text(md, encoding="utf-8")
        print(md)
        print(f"[ok] 报告：{args.out_md}\n[ok] 机读：{args.out_json}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
