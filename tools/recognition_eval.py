#!/usr/bin/env python3
"""识别验证评估脚本 — 产出准确率指标与回归基线（实施规范 v1 §4.4，2026-08-27）。

输入：
  recog_verify 导出目录（Android 真机采集 + Desktop 对照模式标注后的样本集），
  每样本目录含：shot.png / result.json / regions_used.json / meta.json / truth.json（对照模式产出）。

输出：
  - report.md / report.csv —— 本次跑批指标报告
  - recognition_eval_history.jsonl —— 回归基线（append 时间戳 + 指标，改动前后对比防退化）
    其中 `event_dimension` 字段为该行的事件维度摘要（见下）

台账事件维度摘要（任务清单 0-2 ②/⑥，2026-09-14）：
  - `recognition_accuracy` 的「对局事件维度」（按场切片）**由 `tools/sunset_eval.py` 承载**
    （口径唯一真相源 = 协议规范 §2.2.3）；本脚本**不复算**覆盖率 / 门槛，避免双份口径，
    只在 `recognition_eval_history.jsonl` 每行内引用 sunset 台账的最近一场摘要：
    `event_dimension = {available, source, history_file, sessions, latest_session,
    latest_min_coverage, latest_pass, latest_consecutive_pass}`（或 `note`）。
  - 产物名 / 目录取自 `ndjson_schema` 与 `sunset_eval.DEFAULT_OUT_DIR`，本脚本不自造字段名。
  - **当前实际效果**：sunset 台账不存在或为空时 `available=false` 并给出 `note`，**不报错、不阻塞**
    本脚本跑批（两脚本可任意顺序执行）。本摘要**不参与**任何门槛判定（日落门槛只在 sunset_eval 判）。

指标口径（实施规范 v1 §4.4）：
  - 场景识别准确率（含混淆矩阵：starter_select/battle_4skills/battle_7skills/battle_result/unknown）
  - 阵容槽位准确率：按场景（lineup=6 槽 / battle=1 槽）+ 我方/敌方/槽位分组；
    漏识别率以 result.pet_name 空字符串判定（form_id 恒 0 不可用作判定依据，见 ADR-030）
  - 首发识别准确率：lineup_selection 双方首发槽（slot 0）；battle 场景为当前出战单槽
  - 置信度校准：按 confidence 分桶统计判对率，用于定「低置信」阈值
  - 失败样本 Top-K：fixed/missed 槽按 result confidence 降序
  - 区域问题清单：truth.region_issues 按 region id 聚合
  - 任意区域 OCR 文本：truth.region_texts（区域 id → correct/fixed/missed 计数，见 §4.2）

段位例外（truth.tier，用户反馈 2026-08-31）：
  - MasterBelow（大师以下）：敌方不显示精灵 → 敌方槽不参与评估，避免垃圾识别值被误计入漏识别率；
    该段位敌方槽在标注端已不存在，truth.enemy_team 为空。
  - 非 MasterBelow：对局双方槽位正常参与评估。

判定规则（truth.review 语义）：
  - correct：确认正确（result 识别对）
  - fixed：修正（result 识别错，truth.pet_name 为正确精灵名）
  - missed：漏识别（result.pet_name 应非空但为空）
  - low_conf：低置信未修正（无法确定真值，不参与对错判定，单列计数）

✅ 符合 L1-015（离线批量，不影响热路径）、L1-016（口径收敛于 ndjson_schema，不自造）、
   L1-018（阈值 / 类名单一真相源）、L2-004（纯函数可单测）
"""
from __future__ import annotations

import argparse
import collections
import datetime
import glob
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from protocol import ndjson_schema as schema  # noqa: E402  （口径 / 产物命名单一真相源）
from sunset_eval import DEFAULT_OUT_DIR as SUNSET_OUT_DIR  # noqa: E402  （日落产物目录唯一来源）

# ── 常量 ──────────────────────────────────────────────────────

SCENES = ["starter_select", "battle_4skills", "battle_7skills", "battle_result", "unknown"]

# 置信度分桶（评估用于定「低置信」阈值，如 confidence < 0.7 视为低置信）
CONF_BUCKETS = [(0.0, 0.5), (0.5, 0.7), (0.7, 0.85), (0.85, 0.95), (0.95, 1.01)]

HISTORY_FILE = "recognition_eval_history.jsonl"

REVIEW_SIDES = ("my_team", "enemy_team")

# 事件维度切片的 sunset 台账路径（产物名取自 schema，目录取自 sunset_eval，均不自造）
SUNSET_HISTORY_PATH = SUNSET_OUT_DIR / schema.SUNSET_EVAL_HISTORY_FILE


# ── 数据加载 ──────────────────────────────────────────────────

def load_samples(root: str) -> list[dict]:
    """扫描导出目录下所有含 truth.json 的样本，读 result.json 一并加载。"""
    samples: list[dict] = []
    for truth_path in sorted(glob.glob(os.path.join(root, "**", "truth.json"), recursive=True)):
        sample_dir = os.path.dirname(truth_path)
        try:
            truth = json.loads(Path(truth_path).read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError) as e:
            print(f"[warn] 跳过损坏 truth.json: {truth_path} ({e})")
            continue
        result_path = os.path.join(sample_dir, "result.json")
        result = None
        if os.path.exists(result_path):
            try:
                result = json.loads(Path(result_path).read_text(encoding="utf-8"))
            except (json.JSONDecodeError, OSError) as e:
                print(f"[warn] 跳过损坏 result.json: {result_path} ({e})")
        samples.append({"dir": sample_dir, "truth": truth, "result": result})
    return samples


# ── 核心评估（纯函数，可单测） ───────────────────────────────

# 对照页语义（§4.2）：truth.json 只写 fixed/missed/low_conf 的例外槽，
# 「确认正确」的槽不入文件——评估以 result 全量槽位为分母，未出现在 truth 中的槽即 correct。


def evaluate(samples: list[dict]) -> dict:
    """对样本集跑批，返回结构化指标。"""
    n = len(samples)
    scene_correct = 0
    scene_matrix: dict[tuple[str, str], int] = collections.Counter()  # (truth, predicted)
    # 槽位统计：按 (scene, side) 分组；correct/fixed/missed/low_conf/unknown
    slot_stats: dict[tuple[str, str], collections.Counter] = collections.defaultdict(collections.Counter)
    # 首发：lineup 场景 slot0；battle 场景单槽
    starter_total = 0
    starter_correct = 0
    # 置信度校准：桶 → (判对数, 总数)
    conf_buckets: dict[tuple[float, float], list[bool]] = collections.defaultdict(list)
    # 失败样本（fixed/missed）
    failures: list[dict] = []
    # 区域问题
    region_issues: collections.Counter = collections.Counter()
    # 任意区域 OCR 文本真值（region_id → Counter），见 §4.2 region_texts
    region_text_stats: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)

    for s in samples:
        truth = s["truth"]
        result = s["result"]
        if result is None:
            continue
        truth_scene = truth.get("scene_type", "unknown")
        pred_scene = result.get("scene_type", "unknown")
        # 段位真值：大师以下敌方不显示精灵，敌方槽不参与评估（防垃圾识别值被误计入漏识别率）
        tier = truth.get("tier", "Unknown")
        slot_sides = ("my_team",) if tier == "MasterBelow" else REVIEW_SIDES
        scene_matrix[(truth_scene, pred_scene)] += 1
        if truth_scene == pred_scene:
            scene_correct += 1

        for side in slot_sides:
            truth_side = truth.get(side, []) or []
            result_side = result.get(side, []) or []
            truth_by_slot = {t.get("slot", i): t for i, t in enumerate(truth_side)}
            for slot, r in enumerate(result_side):
                t = truth_by_slot.get(slot)
                review = (t or {}).get("review") or "correct"
                rpet = r.get("pet_name", "") or ""
                rconf = r.get("confidence", 0.0) or 0.0
                key = (truth_scene, side)
                if review in ("correct", "fixed", "missed", "low_conf"):
                    slot_stats[key][review] += 1
                else:
                    slot_stats[key]["unknown"] += 1
                # 首发（lineup: slot0；battle 场景单槽）
                if review in ("correct", "fixed", "missed") and is_starter_slot(truth_scene, slot, side):
                    starter_total += 1
                    if review == "correct":
                        starter_correct += 1
                # 置信度校准（仅参与对错判定的槽）
                if review in ("correct", "fixed", "missed"):
                    bucket = next((b for b in CONF_BUCKETS if rconf < b[1]), CONF_BUCKETS[-1])
                    conf_buckets[bucket].append(review == "correct")
                # 失败样本
                if review in ("fixed", "missed"):
                    failures.append({
                        "sample": s["dir"],
                        "side": side,
                        "slot": slot,
                        "review": review,
                        "wrong": rpet,
                        "right": t.get("pet_name", ""),
                        "confidence": round(rconf, 4),
                    })

        for region in truth.get("region_issues", []) or []:
            region_issues[region] += 1

        # 任意区域 OCR 文本真值（§4.2）：对每个区域做对错判定。
        # 全字段对齐（2026-08-31）：recognized 优先从 result.json 的 region_texts 反查（当前识别产物），
        # 老 result 无 region_texts 时回退到 truth.recognized 快照（标定时的反查值），避免陈旧值误导评估。
        result_region_texts = result.get("region_texts", {}) or {}
        for rt in truth.get("region_texts", []) or []:
            rid = rt.get("region_id", "")
            if not rid:
                continue
            corrected = (rt.get("corrected", "") or "").strip()
            recognized = (result_region_texts.get(rid, "") or "").strip()
            if not recognized:
                recognized = (rt.get("recognized", "") or "").strip()
            stat = region_text_stats[rid]
            if not corrected:
                continue  # 无真值，不参与判定
            if recognized == corrected:
                stat["correct"] += 1
            elif not recognized:
                stat["missed"] += 1
            else:
                stat["fixed"] += 1

    # 汇总指标：对错判定的分母只含 correct/fixed/missed；low_conf 无真值，单列计数（规范 §4.4）
    judged = {k: v for k, v in slot_stats.items() if any(c > 0 for c in v.values())}

    def _sum_cat(cat: str) -> int:
        return sum(v.get(cat, 0) for v in judged.values())

    total_correct = _sum_cat("correct")
    total_fixed = _sum_cat("fixed")
    total_missed = _sum_cat("missed")
    total_low_conf = _sum_cat("low_conf")
    total_judged = total_correct + total_fixed + total_missed

    # 任意区域 OCR 文本整体统计
    region_text_correct = 0
    region_text_fixed = 0
    region_text_missed = 0
    for stat in region_text_stats.values():
        region_text_correct += stat.get("correct", 0)
        region_text_fixed += stat.get("fixed", 0)
        region_text_missed += stat.get("missed", 0)
    region_text_judged = region_text_correct + region_text_fixed + region_text_missed

    conf_rows = []
    for bucket in CONF_BUCKETS:
        hits = conf_buckets[bucket]
        if hits:
            conf_rows.append({
                "bucket": f"{bucket[0]:.2f}-{min(bucket[1], 1.0):.2f}",
                "total": len(hits),
                "correct": sum(hits),
                "accuracy": round(sum(hits) / len(hits), 4),
            })

    failures_sorted = sorted(failures, key=lambda f: -f["confidence"])

    return {
        "n_samples": n,
        "n_with_result": sum(1 for s in samples if s["result"] is not None),
        "scene_accuracy": round(scene_correct / n, 4) if n else 0.0,
        "scene_matrix": {f"{a}→{b}": c for (a, b), c in sorted(scene_matrix.items())},
        "slot_total_judged": total_judged,
        "slot_correct": total_correct,
        "slot_fixed": total_fixed,
        "slot_low_conf": total_low_conf,
        "slot_accuracy": round(total_correct / total_judged, 4) if total_judged else 0.0,
        "missed_total": total_missed,
        "missed_rate": round(total_missed / total_judged, 4) if total_judged else 0.0,
        "slot_by_scene_side": {
            f"{scene}|{side}": dict(counter) for (scene, side), counter in sorted(judged.items())
        },
        "starter_accuracy": round(starter_correct / starter_total, 4) if starter_total else 0.0,
        "starter_judged": starter_total,
        "region_text_accuracy": round(region_text_correct / region_text_judged, 4) if region_text_judged else 0.0,
        "region_text_total_judged": region_text_judged,
        "region_text_correct": region_text_correct,
        "region_text_fixed": region_text_fixed,
        "region_text_missed": region_text_missed,
        "region_text_by_region": {k: dict(v) for k, v in sorted(region_text_stats.items())},
        "conf_calibration": conf_rows,
        "failures_top": failures_sorted[:20],
        "failure_count": len(failures_sorted),
        "region_issues": dict(region_issues.most_common()),
    }


def is_starter_slot(scene: str, slot: int, side: str) -> bool:
    """首发槽：starter_select 双方 slot0；battle_4skills/battle_7skills 单槽（当前出战，槽 0）。

    场景名对齐 ffi 实际返回（core/ffi/src/lib.rs:1975-1994）：
    starter_select / battle_4skills / battle_7skills / battle_result / unknown。
    """
    if scene == "starter_select":
        return slot == 0
    return scene in ("battle_4skills", "battle_7skills") and slot == 0


# ── 报告输出 ─────────────────────────────────────────────────

def render_markdown(m: dict) -> str:
    lines = []
    lines.append(f"# 识别验证评估报告（{datetime.datetime.now().strftime('%Y-%m-%d %H:%M')}）")
    lines.append("")
    lines.append(f"- 样本数：{m['n_samples']}（含 result 的 {m['n_with_result']}）")
    lines.append(f"- 场景准确率：**{m['scene_accuracy']:.1%}**")
    lines.append(f"- 阵容槽位准确率：**{m['slot_accuracy']:.1%}**（判定 {m['slot_total_judged']} 槽，正确 {m['slot_correct']}，修正 {m['slot_fixed']}）")
    lines.append(f"- 漏识别率：{m['missed_rate']:.1%}（{m['missed_total']} 槽）")
    lines.append(f"- 低置信未修正（不参与对错判定）：{m['slot_low_conf']} 槽")
    lines.append(f"- 首发识别准确率：{m['starter_accuracy']:.1%}（判定 {m['starter_judged']}）")
    lines.append(f"- 任意区域 OCR 文本准确率：**{m['region_text_accuracy']:.1%}**（判定 {m['region_text_total_judged']} 区域，正确 {m['region_text_correct']}，修正 {m['region_text_fixed']}，漏识别 {m['region_text_missed']}）")
    lines.append(f"- 失败样本：{m['failure_count']}")
    lines.append("")
    lines.append("## 场景混淆矩阵")
    lines.append("")
    lines.append("| truth → predicted | 计数 |")
    lines.append("| --- | --- |")
    for k, v in m["scene_matrix"].items():
        lines.append(f"| {k} | {v} |")
    lines.append("")
    lines.append("## 槽位统计（scene | side）")
    lines.append("")
    lines.append("| 分组 | correct | fixed | missed | low_conf |")
    lines.append("| --- | --- | --- | --- | --- |")
    for k, v in m["slot_by_scene_side"].items():
        lines.append(f"| {k} | {v.get('correct', 0)} | {v.get('fixed', 0)} | {v.get('missed', 0)} | {v.get('low_conf', 0)} |")
    lines.append("")
    lines.append("## 置信度校准")
    lines.append("")
    lines.append("| 桶 | 总数 | 判对 | 准确率 |")
    lines.append("| --- | --- | --- | --- |")
    for r in m["conf_calibration"]:
        lines.append(f"| {r['bucket']} | {r['total']} | {r['correct']} | {r['accuracy']:.1%} |")
    lines.append("")
    lines.append("## 失败样本 Top-20（按识别 confidence 降序）")
    lines.append("")
    lines.append("| 样本 | 侧 | 槽 | 类型 | 识别为 | 真值 | confidence |")
    lines.append("| --- | --- | --- | --- | --- | --- | --- |")
    for f in m["failures_top"]:
        lines.append(f"| {f['sample']} | {f['side']} | {f['slot']} | {f['review']} | {f['wrong'] or '（空）'} | {f['right']} | {f['confidence']} |")
    lines.append("")
    lines.append("## 区域问题聚合")
    lines.append("")
    if m["region_issues"]:
        lines.append("| region id | 标记次数 |")
        lines.append("| --- | --- |")
        for k, v in m["region_issues"].items():
            lines.append(f"| {k} | {v} |")
    else:
        lines.append("（无）")
    lines.append("")
    lines.append("## 任意区域 OCR 文本（region_texts）")
    lines.append("")
    if m["region_text_by_region"]:
        lines.append("| region id | correct | fixed | missed |")
        lines.append("| --- | --- | --- | --- |")
        for k, v in m["region_text_by_region"].items():
            lines.append(f"| {k} | {v.get('correct', 0)} | {v.get('fixed', 0)} | {v.get('missed', 0)} |")
    else:
        lines.append("（无）")
    return "\n".join(lines) + "\n"


def render_csv(m: dict) -> str:
    import csv
    import io
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["metric", "value"])
    w.writerow(["n_samples", m["n_samples"]])
    w.writerow(["scene_accuracy", m["scene_accuracy"]])
    w.writerow(["slot_accuracy", m["slot_accuracy"]])
    w.writerow(["slot_fixed", m["slot_fixed"]])
    w.writerow(["slot_low_conf", m["slot_low_conf"]])
    w.writerow(["missed_rate", m["missed_rate"]])
    w.writerow(["starter_accuracy", m["starter_accuracy"]])
    w.writerow(["failure_count", m["failure_count"]])
    for k, v in m["scene_matrix"].items():
        w.writerow([f"scene_{k}", v])
    for k, v in m["slot_by_scene_side"].items():
        for sub, cnt in v.items():
            w.writerow([f"slot_{k}_{sub}", cnt])
    for r in m["conf_calibration"]:
        w.writerow([f"conf_{r['bucket']}_accuracy", r["accuracy"]])
    for region, cnt in m["region_issues"].items():
        w.writerow([f"region_issue_{region}", cnt])
    w.writerow(["region_text_accuracy", m["region_text_accuracy"]])
    w.writerow(["region_text_total_judged", m["region_text_total_judged"]])
    for region, stat in m["region_text_by_region"].items():
        for sub, cnt in stat.items():
            w.writerow([f"region_text_{region}_{sub}", cnt])
    return buf.getvalue()


def load_event_dimension_summary() -> dict:
    """读取日落台账，返回「事件维度」摘要（**引用**，不复算；0-2 ②/⑥）。

    事件维度 = `recognition_accuracy` 的按场切片，其覆盖率 / 门槛口径的唯一真相源是
    `tools/sunset_eval.py`（协议规范 §2.2.3）。本函数只读它已落盘的台账尾行做摘要，
    **不重算** `coverage_k` / 门槛，避免双份口径（0-2 执行步骤 2）。

    当前实际效果：
      - 台账不存在 / 为空 / 全为坏行 ⇒ 返回 `available=False` + `note`（不抛异常、不阻塞跑批）；
      - 存在多行 ⇒ `sessions` 计有效行数，`latest_*` 取**最后一行**（台账按时间 append）。
    """
    path = SUNSET_HISTORY_PATH
    latest: dict | None = None
    sessions = 0
    if path.is_file():
        for raw in path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(obj, dict):
                latest = obj
                sessions += 1

    if latest is None:
        return {
            "available": False,
            "source": "tools/sunset_eval.py",
            "history_file": str(path),
            "note": f"尚无日落台账（{path.name}）：先跑 tools/sunset_eval.py 产出逐场 JSON 与台账",
        }
    # 键名镜像 tools/sunset_eval.py::append_history 的 row（本脚本不复算其值）——两处须同步改。
    return {
        "available": True,
        "source": "tools/sunset_eval.py",
        "history_file": str(path),
        "sessions": sessions,
        "latest_session": latest.get("session"),
        "latest_min_coverage": latest.get("min_coverage"),
        "latest_pass": latest.get("pass"),
        "latest_consecutive_pass": latest.get("consecutive_pass"),
    }


def append_history(metrics: dict) -> None:
    """回归基线：追加时间戳 + 关键指标（改动前后对比防退化）。"""
    history_path = Path(__file__).resolve().parent / HISTORY_FILE
    row = {
        "ts": datetime.datetime.now().isoformat(timespec="seconds"),
        "n_samples": metrics["n_samples"],
        "scene_accuracy": metrics["scene_accuracy"],
        "slot_accuracy": metrics["slot_accuracy"],
        "missed_rate": metrics["missed_rate"],
        "starter_accuracy": metrics["starter_accuracy"],
        # 事件维度摘要（0-2 ⑥）：只引用 sunset 台账，不在此复算（防双份口径）
        "event_dimension": load_event_dimension_summary(),
    }
    with open(history_path, "a", encoding="utf-8") as f:
        f.write(json.dumps(row, ensure_ascii=False) + "\n")


def main() -> int:
    parser = argparse.ArgumentParser(description="识别验证评估（实施规范 v1 §4.4）")
    parser.add_argument("root", help="recog_verify 导出目录（含 truth.json 的样本集）")
    parser.add_argument("--out-dir", default=".", help="report.md / report.csv 输出目录（默认当前目录）")
    args = parser.parse_args()

    if not os.path.isdir(args.root):
        print(f"错误：目录不存在 {args.root}", file=sys.stderr)
        return 1

    samples = load_samples(args.root)
    if not samples:
        print("未找到含 truth.json 的样本（请先在 Desktop 对照模式标注后放回样本目录）")
        return 0

    metrics = evaluate(samples)
    md = render_markdown(metrics)
    csv_text = render_csv(metrics)

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "report.md").write_text(md, encoding="utf-8")
    (out_dir / "report.csv").write_text(csv_text, encoding="utf-8")
    append_history(metrics)

    print(md)
    print(f"报告已写入 {out_dir / 'report.md'} / report.csv；回归基线已追加 {HISTORY_FILE}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
