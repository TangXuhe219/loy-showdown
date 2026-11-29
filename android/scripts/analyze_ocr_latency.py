# analyze_ocr_latency.py — 子项 A：OCR 时延基线汇总（ADR-034 §八 V0）
#
# 输入：run_ocr_latency_bench.ps1 取回的 bench.jsonl（真机实测行级记录）
# 输出：
#   - 控制台关键指标表（P50/P90/均值/min/max、拷贝量、空文本率）
#   - report.md（落盘，供回填 ADR-034 附录 [PENDING]）
#
# 指标口径：
#   whole  整屏 OCR（现状基线，对应 ADR-034 痛点②）
#   roi    单区域 OCR（按标定文本 ROI 裁剪后）
#   MlKitException 行（elapsed≈0）→ 极小/越界 ROI 触发 ML Kit 异常，视为无效调用
#
# ✅ 符合 L2-004（纯测量分析，可脱离平台单测）

import argparse
import json
import statistics
from collections import defaultdict
from pathlib import Path

# ---------- 解析 ----------

def load_records(path: Path):
    recs = []
    with path.open("r", encoding="utf-8-sig") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            try:
                recs.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    return recs

# ---------- 统计 ----------

def pct(vals, p):
    if not vals:
        return None
    s = sorted(vals)
    k = (len(s) - 1) * (p / 100.0)
    lo = int(k)
    hi = min(lo + 1, len(s) - 1)
    frac = k - lo
    return s[lo] * (1 - frac) + s[hi] * frac

def stats_of(vals):
    vals = [v for v in vals if v is not None]
    if not vals:
        return None
    return {
        "n": len(vals),
        "min": min(vals),
        "max": max(vals),
        "mean": statistics.fmean(vals),
        "p50": pct(vals, 50),
        "p90": pct(vals, 90),
    }

def fmt_num(x, suffix="ms"):
    if x is None:
        return "-"
    return f"{x:.1f}{suffix}"

def fmt_int(x):
    return "-" if x is None else f"{int(x):,}"

# ---------- 主流程 ----------

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--jsonl", type=Path, default=Path(__file__).parent.parent / "bench.jsonl")
    ap.add_argument("--out-md", type=Path, default=Path(__file__).parent.parent / "report.md")
    args = ap.parse_args()

    recs = load_records(args.jsonl)
    whole = [r for r in recs if r.get("mode") == "whole"]
    roi = [r for r in recs if r.get("mode") == "roi"]

    # 整屏时延
    whole_ms = stats_of([r["elapsed_ms"] for r in whole])
    # ROI 时延（含异常 0ms，但单独统计）
    roi_ok = [r for r in roi if r.get("error") == ""]
    roi_err = [r for r in roi if r.get("error") != ""]
    roi_ms = stats_of([r["elapsed_ms"] for r in roi])
    roi_ok_ms = stats_of([r["elapsed_ms"] for r in roi_ok])
    err_ms = stats_of([r["elapsed_ms"] for r in roi_err])

    # 拷贝量（字节）
    whole_bytes = [r["bytes"] for r in whole]
    roi_bytes = [r["bytes"] for r in roi]
    whole_b = stats_of(whole_bytes)
    roi_b = stats_of(roi_bytes)

    # 空文本率 / 无效触发率近似
    def blank_rate(rows):
        if not rows:
            return None
        return sum(1 for r in rows if r.get("is_blank")) / len(rows)

    whole_blank = blank_rate(whole)
    roi_blank = blank_rate(roi)
    roi_err_rate = len(roi_err) / len(roi) if roi else None

    # 按场景聚合每帧 ROI 拷贝量（对同一 scene 的 ROI 求和）
    scene_bytes = defaultdict(int)
    for r in roi:
        scene_bytes[r.get("scene", "unknown")] += r["bytes"]

    # ---------- 控制台输出 ----------
    def bar(t):
        print("=" * 72)
        print(t)
        print("=" * 72)

    bar("OCR 时延基线（真机 192.168.0.110:42217 · ML Kit 中文 · V0）")
    print(f"记录数：whole={len(whole)}  roi={len(roi)}(ok={len(roi_ok)}, err={len(roi_err)})")

    bar("① 整屏 OCR（现状基线 · 对应痛点②）")
    if whole_ms:
        print(f"  样本数        {whole_ms['n']}")
        print(f"  P50           {fmt_num(whole_ms['p50'])}")
        print(f"  P90           {fmt_num(whole_ms['p90'])}")
        print(f"  均值          {fmt_num(whole_ms['mean'])}")
        print(f"  min/max       {fmt_num(whole_ms['min'])} / {fmt_num(whole_ms['max'])}")

    bar("② 单区域 ROI OCR")
    if roi_ms:
        print(f"  记录数        {roi_ms['n']}（异常 {len(roi_err)}）")
        if roi_ok_ms:
            print(f"  [OK]   P50    {fmt_num(roi_ok_ms['p50'])}")
            print(f"  [OK]   P90    {fmt_num(roi_ok_ms['p90'])}")
            print(f"  [OK]   均值   {fmt_num(roi_ok_ms['mean'])}")
            print(f"  [OK]   min/max {fmt_num(roi_ok_ms['min'])} / {fmt_num(roi_ok_ms['max'])}")
        if err_ms:
            print(f"  [MlKitExc] 计数 {err_ms['n']}  均时延 {fmt_num(err_ms['mean'])}（≈0 即异常直抛）")
        print(f"  P90（全量含异常） {fmt_num(roi_ms['p90'])}")

    bar("③ 跨语言拷贝量（Bitmap.byteCount）")
    if whole_b:
        print(f"  整屏   P50 {fmt_int(whole_b['p50'])} B  {fmt_int(whole_b['mean'])} B(均值)  →  {whole_b['mean']/1048576:.2f} MiB")
    if roi_b:
        print(f"  ROI    P50 {fmt_int(roi_b['p50'])} B  {fmt_int(roi_b['mean'])} B(均值)  max {fmt_int(roi_b['max'])} B")
        if whole_b and whole_b["mean"]:
            red = (1 - roi_b["mean"] / whole_b["mean"]) * 100
            print(f"  降幅   均值口径 {red:.1f}%（整屏→ROI）")

    bar("④ 无效触发率（零真值下以 OCR 空文本率近似）")
    if whole_blank is not None:
        print(f"  整屏 OCR 空文本率   {whole_blank*100:.1f}%")
    if roi_blank is not None:
        print(f"  ROI OCR 空文本率    {roi_blank*100:.1f}%")
    if roi_err_rate is not None:
        print(f"  ROI 调用异常率(MlKitExc) {roi_err_rate*100:.1f}%（极小/越界 ROI）")

    bar("⑤ 按场景聚合每帧 ROI 拷贝量（估算）")
    for sc in sorted(scene_bytes):
        print(f"  {sc:<20} {scene_bytes[sc]:>10,} B   ({scene_bytes[sc]/1024:.1f} KB)")

    # ---------- 落盘 report.md ----------
    def cell(v): return str(v) if v is not None else "-"

    def ms_cell(v): return f"{v:.0f}" if v is not None else "-"

    md = []
    md.append("# 子项 A — OCR 时延基线报告（V0）")
    md.append("")
    md.append("> 依据 ADR-034 §八 V0 · 真机 192.168.0.110:42217（23127PN0CC）· ML Kit 中文 OCR · 零真值基线")
    md.append("")
    md.append(f"- 整屏样本数：{len(whole)}，单区域 ROI：{len(roi)}（正常 {len(roi_ok)} / 异常 {len(roi_err)}）")
    md.append("")
    md.append("## ① 整屏 OCR（现状基线）")
    md.append("")
    md.append("| 指标 | P50 | P90 | 均值 | min | max |")
    md.append("|---|---|---|---|---|---|")
    if whole_ms:
        md.append(f"| 整屏耗时(ms) | {ms_cell(whole_ms['p50'])} | {ms_cell(whole_ms['p90'])} | {ms_cell(whole_ms['mean'])} | {ms_cell(whole_ms['min'])} | {ms_cell(whole_ms['max'])} |")
    md.append("")
    md.append("## ② 单区域 ROI OCR")
    md.append("")
    md.append("| 范围 | 记录数 | P50(ms) | P90(ms) | 均值(ms) | min(ms) | max(ms) |")
    md.append("|---|---|---|---|---|---|---|")
    if roi_ok_ms:
        md.append(f"| ROI(正常) | {roi_ok_ms['n']} | {ms_cell(roi_ok_ms['p50'])} | {ms_cell(roi_ok_ms['p90'])} | {ms_cell(roi_ok_ms['mean'])} | {ms_cell(roi_ok_ms['min'])} | {ms_cell(roi_ok_ms['max'])} |")
    if err_ms:
        md.append(f"| ROI(MlKitExc) | {err_ms['n']} | {ms_cell(err_ms['p50'])} | {ms_cell(err_ms['p90'])} | {ms_cell(err_ms['mean'])} | - | - |")
    md.append("")
    md.append("## ③ 跨语言拷贝量（Bitmap.byteCount）")
    md.append("")
    md.append("| 范围 | P50(B) | 均值(B) | max(B) | 换算 |")
    md.append("|---|---|---|---|---|")
    if whole_b:
        md.append(f"| 整屏 | {fmt_int(whole_b['p50'])} | {fmt_int(whole_b['mean'])} | {fmt_int(whole_b['max'])} | {whole_b['mean']/1048576:.2f} MiB |")
    if roi_b:
        red = (1 - roi_b["mean"] / whole_b["mean"]) * 100 if whole_b and whole_b["mean"] else 0
        md.append(f"| ROI | {fmt_int(roi_b['p50'])} | {fmt_int(roi_b['mean'])} | {fmt_int(roi_b['max'])} | 降幅 {red:.1f}% |")
    md.append("")
    md.append("## ④ 无效触发率（OCR 空文本率近似）")
    md.append("")
    md.append("| 范围 | 空文本率 |")
    md.append("|---|---|")
    if whole_blank is not None:
        md.append(f"| 整屏 | {whole_blank*100:.1f}% |")
    if roi_blank is not None:
        md.append(f"| ROI | {roi_blank*100:.1f}% |")
    if roi_err_rate is not None:
        md.append(f"| ROI 调用异常率(MlKitExc) | {roi_err_rate*100:.1f}% |")
    md.append("")
    md.append("## ⑤ 按场景聚合每帧 ROI 拷贝量（估算）")
    md.append("")
    md.append("| 场景 | 合计(B) | 换算(KB) |")
    md.append("|---|---|---|")
    for sc in sorted(scene_bytes):
        md.append(f"| {sc} | {scene_bytes[sc]:,} | {scene_bytes[sc]/1024:.1f} |")
    md.append("")
    md.append("---")
    md.append("> ⚠️ 本报告为阶段零 V0 基线（零真值）。命中率/CER 待 Desktop 生成 truth.json 后回填（子项 B）。")
    md.append("> 合规：✅ 符合 L2-004（纯测量分析）· ADR-034 §八 V0")

    args.out_md.write_text("\n".join(md), encoding="utf-8")
    print()
    bar(f"report.md 已落盘：{args.out_md.resolve()}")

if __name__ == "__main__":
    main()
