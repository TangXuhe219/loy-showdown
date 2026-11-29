#!/usr/bin/env python3
"""悬浮助手「报错快照」机制审计（ADR-171/172）。

输入 = 悬浮助手 🐞 报错按钮产出的 JSON（`assistant_report_issue` 落盘文件、上传
`type=assistant_report` 的载荷，或 `tools/pull_assistant_reports.py` 拉取的目录）。

输出一份 Markdown 机制工作清单：

- 会话轨迹（最近 5 回合五段证据是否齐全 / 阶段标记）；
- **按阶段归因**：动作真值 → 状态真值 → 机制 → 伤害公式 → 面板推断；
- 错误簇（阶段 + 签名 + 报告数/用户数/版本 + 复现样例）；
- 未映射效果、敌方信念矛盾、协议动作行、引擎快照；
- 下一批机制工作项（按影响面排序）。

只读、无第三方依赖；缺字段一律标 `-`，不猜（L1-019）。

用法：
    python tools/assistant_mechanism_audit.py --report path/to/report.json
    python tools/assistant_mechanism_audit.py --dir reports/2026-10-20/reports
    python tools/assistant_mechanism_audit.py --dir reports/2026-10-20/reports --json-out clusters.json
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# 依赖链阶段（顺序即根因优先级：越靠前越底层）。
STAGE_ORDER = {"action": 1, "state": 2, "mechanism": 3, "formula": 4, "panel": 5}
STAGE_LABEL = {
    "action": "1 动作真值",
    "state": "2 状态真值",
    "mechanism": "3 机制",
    "formula": "4 伤害公式",
    "panel": "5 面板推断",
}
FLAG_STAGE = {
    "action": "action",
    "state": "state",
    "mechanism": "mechanism",
    "damage": "formula",
    "panel": "panel",
}
MAX_TABLE_ROWS = 60


def _get(obj: Any, *keys: str, default: Any = None) -> Any:
    cur = obj
    for key in keys:
        if cur is None:
            return default
        if isinstance(cur, dict):
            cur = cur.get(key)
        elif isinstance(cur, list) and key.isdigit():
            idx = int(key)
            cur = cur[idx] if 0 <= idx < len(cur) else None
        else:
            return default
    return cur if cur is not None else default


def _as_list(value: Any) -> list[Any]:
    if isinstance(value, list):
        return value
    if isinstance(value, dict):
        return list(value.values())
    return []


def load_reports(path: Path) -> list[tuple[Path, dict[str, Any]]]:
    if path.is_dir():
        files = sorted(
            p
            for p in path.rglob("*.json")
            if "report" in p.name.lower() or "assistant" in p.name.lower() or p.stem.isdigit()
        )
        out: list[tuple[Path, dict[str, Any]]] = []
        for f in files:
            try:
                data = json.loads(f.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError) as exc:
                print(f"[skip] {f}: {exc}", file=sys.stderr)
                continue
            if isinstance(data, dict) and (
                "mechanismCoverage" in data
                or "overlayView" in data
                or "protocolTruth" in data
                or "sessionTrace" in data
            ):
                out.append((f, data))
        return out
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("报告根节点必须是对象")
    return [(path, data)]


def report_label(path: Path, rep: dict[str, Any]) -> str:
    fid = _get(rep, "_feedback", "id")
    return f"#{fid}" if fid is not None else path.stem


def collect_unmapped(reports: list[tuple[Path, dict[str, Any]]]) -> list[dict[str, Any]]:
    merged: dict[tuple[int, str], dict[str, Any]] = {}
    for _path, rep in reports:
        rows = _get(rep, "mechanismCoverage", "unmappedEffects", default=[])
        for row in _as_list(rows):
            if not isinstance(row, dict):
                continue
            rid = row.get("id")
            if not isinstance(rid, int) or rid <= 0:
                continue
            side = row.get("side") if row.get("side") in ("my", "enemy") else "my"
            key = (rid, side)
            entry = merged.setdefault(
                key,
                {
                    "id": rid,
                    "base": row.get("base", rid // 10),
                    "name": row.get("name") or "",
                    "side": side,
                    "stacks": row.get("stacks", 1),
                    "pets": [],
                    "firstSeenAt": row.get("firstSeenAt") or "-",
                    "lastSeenAt": row.get("lastSeenAt") or "-",
                    "reports": 0,
                },
            )
            entry["reports"] += 1
            if row.get("name") and not entry["name"]:
                entry["name"] = row["name"]
            entry["stacks"] = max(entry["stacks"], row.get("stacks", 1))
            for pet in _as_list(row.get("pets")):
                if isinstance(pet, str) and pet and pet not in entry["pets"]:
                    entry["pets"].append(pet)
    return sorted(merged.values(), key=lambda r: (r["side"], r["id"]))


def collect_beliefs(reports: list[tuple[Path, dict[str, Any]]]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for path, rep in reports:
        slots = rep.get("beliefsBySlot")
        if isinstance(slots, dict):
            iterable = slots.items()
        else:
            iterable = enumerate(_as_list(slots))
        for slot, belief in iterable:
            if not isinstance(belief, dict):
                continue
            contradictions = int(belief.get("contradictions") or 0)
            rejected = int(belief.get("rejected") or 0)
            applied = int(belief.get("applied") or 0)
            has = bool(belief.get("hasBelief"))
            if has and contradictions == 0 and rejected == 0:
                continue
            rows.append(
                {
                    "report": report_label(path, rep),
                    "slot": slot,
                    "pet": belief.get("petName") or "-",
                    "hasBelief": has,
                    "applied": applied,
                    "contradictions": contradictions,
                    "rejected": rejected,
                    "reason": belief.get("lastReason") or "-",
                    "solutions": belief.get("solutions", "-"),
                }
            )
        cur = _get(rep, "overlayView", "enemy", "belief")
        if isinstance(cur, dict):
            contradictions = int(cur.get("contradictions") or 0)
            rejected = int(cur.get("rejected") or 0)
            if contradictions or rejected or not cur.get("hasBelief"):
                rows.append(
                    {
                        "report": report_label(path, rep),
                        "slot": "active",
                        "pet": cur.get("petName") or "-",
                        "hasBelief": bool(cur.get("hasBelief")),
                        "applied": int(cur.get("applied") or 0),
                        "contradictions": contradictions,
                        "rejected": rejected,
                        "reason": cur.get("lastReason") or "-",
                        "solutions": cur.get("solutions", "-"),
                    }
                )
    return rows


def collect_trace(reports: list[tuple[Path, dict[str, Any]]]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for path, rep in reports:
        trace = rep.get("sessionTrace") if isinstance(rep.get("sessionTrace"), dict) else {}
        turns = trace.get("turns") if isinstance(trace.get("turns"), list) else []
        meta = trace.get("meta") if isinstance(trace.get("meta"), dict) else {}
        build = rep.get("build") if isinstance(rep.get("build"), dict) else {}
        damage = sum(len(t.get("damage") or []) for t in turns if isinstance(t, dict))
        flags: list[str] = []
        for t in turns:
            if isinstance(t, dict):
                for f in _as_list(t.get("flags")):
                    if isinstance(f, str) and f not in flags:
                        flags.append(f)
        rows.append(
            {
                "report": report_label(path, rep),
                "turns": len(turns),
                "damage": damage,
                "flags": flags,
                "schema": trace.get("schema") or "-",
                "appVersion": build.get("appVersion") or meta.get("appVersion") or "-",
                "engineRev": build.get("engineRev") or meta.get("engineRev") or "-",
                "parserRev": build.get("parserRev") or meta.get("parserRev") or "-",
                "droppedTurns": trace.get("droppedTurns", 0),
                "droppedDamage": trace.get("droppedDamage", 0),
            }
        )
    return rows


def _stage_of_flag(flag: str) -> str | None:
    return FLAG_STAGE.get(flag.split("_", 1)[0])


def trace_signatures(rep: dict[str, Any]) -> list[tuple[str, str, str]]:
    """返回该报告命中的 (stage, signature, example)。同签名去重。"""
    hits: list[tuple[str, str, str]] = []
    seen: set[tuple[str, str]] = set()

    def push(stage: str, sig: str, example: str) -> None:
        key = (stage, sig)
        if key in seen:
            return
        seen.add(key)
        hits.append((stage, sig, example))

    trace = rep.get("sessionTrace") if isinstance(rep.get("sessionTrace"), dict) else {}
    for turn in _as_list(trace.get("turns")):
        if not isinstance(turn, dict):
            continue
        for flag in _as_list(turn.get("flags")):
            if not isinstance(flag, str):
                continue
            stage = _stage_of_flag(flag)
            if not stage:
                continue
            detail = ""
            if flag == "damage_observed_vs_predicted":
                names: list[str] = []
                for d in _as_list(turn.get("damage")):
                    if not isinstance(d, dict):
                        continue
                    observed = d.get("observed")
                    predicted = d.get("predicted")
                    if not isinstance(observed, (int, float)) or not isinstance(predicted, (int, float)):
                        continue
                    if predicted <= 0:
                        continue
                    if abs(observed - predicted) > max(1, round(predicted * 0.02)):
                        name = str(d.get("skill") or "?")
                        if name not in names:
                            names.append(name)
                if names:
                    detail = ":" + ",".join(names[:4])
            elif flag == "state_hp_exceeds_max":
                sides: list[str] = []
                state = turn.get("state") if isinstance(turn.get("state"), dict) else {}
                for side_key, side in state.items():
                    if isinstance(side, dict) and side.get("hpMax", 0) > 0 and side.get("hp", 0) > side["hpMax"]:
                        sides.append(str(side_key))
                if sides:
                    detail = ":" + ",".join(sides)
            elif flag == "action_unattributed":
                pending = _get(turn, "protocol", "pendingUnattributed", default=0)
                if isinstance(pending, int) and pending > 0:
                    detail = f":{pending}"
            push(stage, f"{flag}{detail}", f"R{turn.get('roundNo', '?')} {flag}{detail}")

    # 未映射效果（无轨迹的报告也要归因到机制阶段）。
    for row in _as_list(_get(rep, "mechanismCoverage", "unmappedEffects", default=[])):
        if not isinstance(row, dict):
            continue
        rid = row.get("id")
        if not isinstance(rid, int):
            continue
        example = f"#{rid}"
        if row.get("name"):
            example += f"({row['name']})"
        if row.get("pets"):
            example += f" {','.join(str(p) for p in row['pets'][:3])}"
        push("mechanism", f"unmapped:{rid}", example)

    # 信念矛盾/拒收（无轨迹时的公式阶段证据；有轨迹时与 damage_belief_* 互相印证）。
    slots = rep.get("beliefsBySlot")
    iterable = slots.values() if isinstance(slots, dict) else _as_list(slots)
    for b in iterable:
        if not isinstance(b, dict):
            continue
        reason = str(b.get("lastReason") or "")
        if b.get("contradictions"):
            push("formula", f"belief_contradiction:{reason or 'unknown'}", f"{b.get('petName', '-')} contradiction×{b['contradictions']}")
        if b.get("rejected"):
            push("formula", f"belief_rejected:{reason or 'unknown'}", f"{b.get('petName', '-')} rejected×{b['rejected']}")
    return hits


def diagnose_reports(reports: list[tuple[Path, dict[str, Any]]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for path, rep in reports:
        hits = trace_signatures(rep)
        stages = sorted({s for s, _sig, _ex in hits}, key=lambda s: STAGE_ORDER[s])
        out.append(
            {
                "report": report_label(path, rep),
                "file": str(path),
                "rootStage": stages[0] if stages else None,
                "stages": stages,
                "signatures": [{"stage": s, "signature": sig, "example": ex} for s, sig, ex in hits],
            }
        )
    return out


def cluster_reports(reports: list[tuple[Path, dict[str, Any]]]) -> list[dict[str, Any]]:
    clusters: dict[tuple[str, str], dict[str, Any]] = {}
    for path, rep in reports:
        label = report_label(path, rep)
        reporter = _get(rep, "_feedback", "reporter_display_name")
        build = rep.get("build") if isinstance(rep.get("build"), dict) else {}
        version = str(build.get("appVersion") or "-")
        for stage, sig, example in trace_signatures(rep):
            key = (stage, sig)
            c = clusters.setdefault(
                key,
                {
                    "stage": stage,
                    "signature": sig,
                    "reports": [],
                    "users": set(),
                    "versions": set(),
                    "examples": [],
                },
            )
            if label not in c["reports"]:
                c["reports"].append(label)
            c["users"].add(str(reporter) if reporter else label)
            c["versions"].add(version)
            if example and len(c["examples"]) < 3:
                c["examples"].append(example)
    rows: list[dict[str, Any]] = []
    for c in clusters.values():
        rows.append(
            {
                "stage": c["stage"],
                "signature": c["signature"],
                "reportCount": len(c["reports"]),
                "userCount": len(c["users"]),
                "versions": sorted(c["versions"]),
                "reports": c["reports"][:8],
                "examples": c["examples"],
            }
        )
    rows.sort(key=lambda r: (STAGE_ORDER[r["stage"]], -r["reportCount"], r["signature"]))
    return rows


def collect_actions(reports: list[tuple[Path, dict[str, Any]]]) -> list[str]:
    lines: list[str] = []
    for _path, rep in reports:
        truth = rep.get("protocolTruth") or {}
        for act in _as_list(truth.get("roundActions")):
            if isinstance(act, dict):
                text = act.get("text") or act.get("line") or act.get("summary")
                if text:
                    lines.append(str(text))
        for cast in _as_list(truth.get("casts")):
            if isinstance(cast, dict):
                text = cast.get("text") or cast.get("name")
                if text:
                    lines.append(str(text))
    seen: set[str] = set()
    out: list[str] = []
    for line in lines:
        if line not in seen:
            seen.add(line)
            out.append(line)
    return out


def collect_field_side(reports: list[tuple[Path, dict[str, Any]]]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for path, rep in reports:
        snap = rep.get("engineSnapshot") or {}
        sides = snap.get("sides")
        if isinstance(sides, dict):
            iterable = sides.items()
        else:
            iterable = enumerate(_as_list(sides))
        for side_key, side in iterable:
            if not isinstance(side, dict):
                continue
            pets = _as_list(side.get("pets"))
            current = side.get("current_idx", side.get("currentIdx", 0))
            try:
                current_idx = int(current)
            except (TypeError, ValueError):
                current_idx = 0
            active = pets[current_idx] if 0 <= current_idx < len(pets) else {}
            rows.append(
                {
                    "report": report_label(path, rep),
                    "side": side_key,
                    "active": _get(active, "name", default="-"),
                    "hp": _get(active, "hp", "current_hp", "currentHp", default="-"),
                    "hpMax": _get(active, "max_hp", "maxHp", default="-"),
                    "alive": sum(
                        1
                        for p in pets
                        if isinstance(p, dict) and not p.get("fainted", p.get("is_fainted", False))
                    ),
                    "roster": len(pets),
                }
            )
    return rows


def _table(header: list[str], rows: list[list[Any]], limit: int = MAX_TABLE_ROWS) -> list[str]:
    out = ["| " + " | ".join(header) + " |", "|" + "|".join("---" for _ in header) + "|"]
    for row in rows[:limit]:
        out.append("| " + " | ".join(str(c) if c is not None else "-" for c in row) + " |")
    if len(rows) > limit:
        out.append(f"| … 另有 {len(rows) - limit} 行（截断） |" + " |" * (len(header) - 1))
    return out


def render(
    reports: list[tuple[Path, dict[str, Any]]],
    unmapped: list[dict[str, Any]],
    beliefs: list[dict[str, Any]],
    traces: list[dict[str, Any]],
    diagnoses: list[dict[str, Any]],
    clusters: list[dict[str, Any]],
    actions: list[str],
    sides: list[dict[str, Any]],
) -> str:
    out: list[str] = ["# 悬浮助手机制审计（ADR-171/172）", ""]
    out.append(f"- 报告数：{len(reports)}")
    out.append(f"- 带会话轨迹：{sum(1 for t in traces if t['turns'] > 0)}")
    out.append(f"- 未映射效果（id×侧）：{len(unmapped)}")
    unresolved = [b for b in beliefs if b["contradictions"] or b["rejected"] or not b["hasBelief"]]
    out.append(f"- 敌方信念异常槽：{len(unresolved)}")
    out.append(f"- 错误簇：{len(clusters)}")
    out.append("")

    out.append("## 一、阶段归因（第一条失败阶段 = 根因）")
    out.append("")
    if not diagnoses:
        out.append("（无）")
    else:
        rows = []
        for d in diagnoses:
            root = STAGE_LABEL.get(d["rootStage"], "无标记") if d["rootStage"] else "无标记"
            sigs = "；".join(s["signature"] for s in d["signatures"][:4]) or "-"
            rows.append([d["report"], root, sigs])
        out.extend(_table(["报告", "根因阶段", "签名（前 4）"], rows))
    out.append("")

    out.append("## 二、错误簇（按阶段 + 影响面排序）")
    out.append("")
    if not clusters:
        out.append("（无）")
    else:
        rows = [
            [
                STAGE_LABEL.get(c["stage"], c["stage"]),
                c["signature"],
                c["reportCount"],
                c["userCount"],
                ",".join(c["versions"]),
                "；".join(c["examples"]),
            ]
            for c in clusters
        ]
        out.extend(_table(["阶段", "签名", "报告数", "用户数", "版本", "复现样例"], rows))
    out.append("")

    out.append("## 三、会话轨迹（最近 5 回合五段证据）")
    out.append("")
    if not traces:
        out.append("（无）")
    else:
        rows = [
            [
                t["report"],
                t["turns"],
                t["damage"],
                ",".join(t["flags"][:6]) or "-",
                t["appVersion"],
                t["parserRev"],
                t["droppedTurns"],
                t["droppedDamage"],
            ]
            for t in traces
        ]
        out.extend(_table(["报告", "回合", "伤害条", "阶段标记", "版本", "解析器", "丢回合", "丢伤害"], rows))
    out.append("")

    out.append("## 四、未映射效果（协议看到 / 引擎没实现）")
    out.append("")
    if not unmapped:
        out.append("（无）")
    else:
        rows = [
            [r["id"], r["name"] or "-", r["side"], r["stacks"], "、".join(r["pets"]) or "-", r["reports"], r["firstSeenAt"]]
            for r in unmapped
        ]
        out.extend(_table(["id", "名称", "侧", "层数", "宠物", "报告数", "首见"], rows))
    out.append("")

    out.append("## 五、敌方信念异常（矛盾 / 拒收 / 无解）")
    out.append("")
    if not unresolved:
        out.append("（无）")
    else:
        rows = [
            [b["report"], b["slot"], b["pet"], b["solutions"], b["applied"], b["contradictions"], b["rejected"], b["reason"]]
            for b in unresolved
        ]
        out.extend(_table(["报告", "槽", "宠物", "解数", "应用", "矛盾", "拒收", "原因"], rows))
    out.append("")

    out.append("## 六、协议动作行（报错时刻可见）")
    out.append("")
    if not actions:
        out.append("（无）")
    else:
        for line in actions[-30:]:
            out.append(f"- {line}")
    out.append("")

    out.append("## 七、引擎快照（出战 / 血量 / 存活）")
    out.append("")
    if not sides:
        out.append("（无）")
    else:
        rows = [[r["report"], r["side"], r["active"], r["hp"], r["hpMax"], f"{r['alive']}/{r['roster']}"] for r in sides]
        out.extend(_table(["报告", "侧", "出战", "HP", "HP上限", "存活/名单"], rows))
    out.append("")

    out.append("## 八、下一批机制工作项（建议排序）")
    out.append("")
    if not clusters and not unmapped and not unresolved:
        out.append("（无自动可推导项）")
    else:
        for c in clusters[:20]:
            out.append(
                f"- [{STAGE_LABEL.get(c['stage'], c['stage'])}] `{c['signature']}`："
                f"{c['reportCount']} 份报告 / {c['userCount']} 用户 / 版本 {','.join(c['versions'])}"
            )
        if not clusters:
            for row in unmapped:
                pets = "、".join(row["pets"]) if row["pets"] else "-"
                out.append(f"- [3 机制] 未映射效果 #{row['id']} {row['name'] or ''}（{pets}）")
            for reason, count in Counter(
                f"信念异常：{b['reason']}" for b in unresolved if b["reason"] not in ("", "-")
            ).items():
                out.append(f"- [4 伤害公式] {reason}（{count} 槽）")
    out.append("")
    return "\n".join(out)


def main() -> int:
    parser = argparse.ArgumentParser(description="悬浮助手报错快照机制审计（ADR-171/172）")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--report", type=Path, help="单个报错快照 JSON")
    source.add_argument("--dir", type=Path, help="扫描目录下的报错 JSON")
    parser.add_argument("--out", type=Path, help="Markdown 输出路径（缺省打印到 stdout）")
    parser.add_argument("--json-out", type=Path, help="聚类/归因 JSON 输出（供自动化消费）")
    args = parser.parse_args()

    path = args.report or args.dir
    reports = load_reports(path)
    if not reports:
        print(f"未找到可识别的报告：{path}", file=sys.stderr)
        return 2

    unmapped = collect_unmapped(reports)
    beliefs = collect_beliefs(reports)
    traces = collect_trace(reports)
    diagnoses = diagnose_reports(reports)
    clusters = cluster_reports(reports)
    actions = collect_actions(reports)
    sides = collect_field_side(reports)
    markdown = render(reports, unmapped, beliefs, traces, diagnoses, clusters, actions, sides)

    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(
            json.dumps(
                {
                    "generatedAt": datetime.now(timezone.utc).isoformat(),
                    "reportCount": len(reports),
                    "clusters": clusters,
                    "diagnoses": diagnoses,
                    "unmappedEffects": unmapped,
                    "beliefAnomalies": beliefs,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
        print(f"已写出聚类 JSON：{args.json_out}")

    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(markdown, encoding="utf-8")
        print(f"已写出：{args.out}")
    else:
        print(markdown)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
