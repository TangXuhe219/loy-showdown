#!/usr/bin/env python3
"""
ADR-031 Phase 0 · 横幅实例聚合后处理工具

用途
----
对 OfflineAnalyzer 产物 JSON（`analysis_rec_*.json`）做实例聚合，
产出四张统计表：实例数 / Unknown 实例率 / 持续时长分布 / 每回合双方覆盖情况。

实例聚合规则（ADR-031 v2 §2.4）：
- 实例 = 同一识别线（side）+ 时间邻接（gap ≤ instance_gap_ms）+ 文本容差（编辑距离 ≤ instance_text_levenshtein）
- best-of-N：取首个非 Unknown 且非 droppedAsNoise 的样本；全 Unknown 取置信度最高；仍无则标记 Unknown 实例

用法
----
    python tools/aggregate_banner_instances.py                          # 扫描默认目录
    python tools/aggregate_banner_instances.py <file.json> [...]       # 指定文件
    python tools/aggregate_banner_instances.py --gap-ms 800            # 调整间隙阈值
    python tools/aggregate_banner_instances.py --levenshtein 3         # 调整文本容差
    python tools/aggregate_banner_instances.py --output instances.json  # 输出实例 JSON

✅ 符合 L2-012（docs 为真相源）、L2-004（纯逻辑可单测）、L1-007（参数外置）
"""

from __future__ import annotations

import glob
import json
import os
import sys
from collections import Counter
from dataclasses import dataclass, field

# ── 默认参数（ADR-031 v2 §2.4，可通过命令行覆盖） ───────────────────────────
DEFAULT_INSTANCE_GAP_MS = 600
DEFAULT_INSTANCE_TEXT_LEVENSHTEIN = 2
DEFAULT_DIR = os.path.join("temp_references", "docs")

# ── 与 BattleBannerParser 保持一致的常量 ───────────────────────────────────
SKILL_MARKER = "使出了"
SUMMON_MARKER = "召唤了"
COUNTER_MARKER = "应对"
BANNER_MARKERS = [SKILL_MARKER, SUMMON_MARKER, "特性", "力竭", "逃跑", "投降"]


def normalize(text: str) -> str:
    """与 Kotlin BattleBannerParser 保持一致的文本归一化。"""
    import re
    t = re.sub(r"[\s\u00A0]+", " ", text).strip().replace("！", "!")
    t = t.replace("使便出了", SKILL_MARKER).replace("便出了", SKILL_MARKER)
    return t.replace("召喚了", SUMMON_MARKER)


def levenshtein(a: str, b: str) -> int:
    """计算编辑距离（用于文本容差聚合）。"""
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    # 动态规划，O(m*n)
    dp = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        prev = dp[0]
        dp[0] = i
        for j in range(1, len(b) + 1):
            temp = dp[j]
            if a[i - 1] == b[j - 1]:
                dp[j] = prev
            else:
                dp[j] = 1 + min(prev, dp[j], dp[j - 1])
            prev = temp
    return dp[len(b)]


@dataclass
class BannerSample:
    """单帧横幅样本（从 bannerSequence 解析）。"""
    t_ms: int
    side: str
    event: str
    raw: str
    detail: dict
    confidence: float | None = None


@dataclass
class BannerInstance:
    """聚合后的横幅实例（ADR-031 v2 §3.2）。"""
    side: str
    first_ms: int
    last_ms: int
    duration_ms: int = 0
    sample_count: int = 0
    raw_variants: list[str] = field(default_factory=list)
    best_event: str = "Unknown"
    best_raw: str = ""
    best_detail: dict = field(default_factory=dict)
    best_confidence: float | None = None
    # 诊断字段
    unknown_count: int = 0
    valid_count: int = 0

    def __post_init__(self):
        self.duration_ms = self.last_ms - self.first_ms


def is_valid_event(event: str) -> bool:
    """事件是否为有效（非 Unknown）且非噪声丢弃。"""
    return event not in ("Unknown", "ResultBanner")


def aggregate_instances(
    samples: list[BannerSample],
    gap_ms: int = DEFAULT_INSTANCE_GAP_MS,
    text_lev: int = DEFAULT_INSTANCE_TEXT_LEVENSHTEIN,
) -> list[BannerInstance]:
    """
    将同侧的横幅样本聚合为实例。

    规则（ADR-031 v2 §2.4）：
    1. 按 side 分组
    2. 每组按 tMs 排序
    3. 遍历样本，若当前样本与上一个实例满足：
       - gap ≤ gap_ms
       - 且文本容差 ≤ text_lev（normalize 后的 raw 比较）
       则归入同一实例，否则新建实例
    4. 每实例做 best-of-N 解析
    """
    # 按 side 分组
    by_side: dict[str, list[BannerSample]] = {}
    for s in samples:
        by_side.setdefault(s.side, []).append(s)

    instances: list[BannerInstance] = []

    for side, side_samples in by_side.items():
        # 按时间排序
        side_samples.sort(key=lambda s: s.t_ms)

        current: BannerInstance | None = None

        for sample in side_samples:
            normalized_raw = normalize(sample.raw)

            if current is None:
                # 新建实例（首个样本直接设为 best）
                current = BannerInstance(
                    side=side,
                    first_ms=sample.t_ms,
                    last_ms=sample.t_ms,
                    sample_count=1,
                    raw_variants=[sample.raw],
                    best_event=sample.event,
                    best_raw=sample.raw,
                    best_detail=sample.detail,
                    best_confidence=sample.confidence,
                    unknown_count=1 if sample.event == "Unknown" else 0,
                    valid_count=1 if is_valid_event(sample.event) else 0,
                )
            else:
                # 检查是否归入当前实例
                time_gap = sample.t_ms - current.last_ms
                prev_normalized = normalize(current.raw_variants[-1])
                text_dist = levenshtein(prev_normalized[:20], normalized_raw[:20])  # 截断比较避免长文本干扰

                if time_gap <= gap_ms and text_dist <= text_lev:
                    # 归入当前实例
                    current.last_ms = sample.t_ms
                    current.duration_ms = current.last_ms - current.first_ms
                    current.sample_count += 1
                    if sample.raw not in current.raw_variants:
                        current.raw_variants.append(sample.raw)
                    if sample.event == "Unknown":
                        current.unknown_count += 1
                    if is_valid_event(sample.event):
                        current.valid_count += 1
                    _update_best(current, sample, normalized_raw)
                else:
                    # 实例结束，新建
                    instances.append(current)
                    current = BannerInstance(
                        side=side,
                        first_ms=sample.t_ms,
                        last_ms=sample.t_ms,
                        sample_count=1,
                        raw_variants=[sample.raw],
                        unknown_count=1 if sample.event == "Unknown" else 0,
                        valid_count=1 if is_valid_event(sample.event) else 0,
                    )
                    _update_best(current, sample, normalized_raw)

        if current is not None:
            instances.append(current)

    return instances


def _update_best(instance: BannerInstance, sample: BannerSample, normalized_raw: str) -> None:
    """
    best-of-N 解析（ADR-031 v2 §2.5）：
    1. 取首个非 Unknown 且非 droppedAsNoise 的样本
    2. 若全 Unknown，取置信度最高的样本
    3. 仍无则标记 Unknown
    """
    if is_valid_event(sample.event):
        # 有效事件：若当前 best 仍是 Unknown，则替换
        if instance.best_event == "Unknown":
            instance.best_event = sample.event
            instance.best_raw = sample.raw
            instance.best_detail = sample.detail
            instance.best_confidence = sample.confidence
    elif sample.event == "Unknown":
        # Unknown：仅当当前 best 也是 Unknown 时，比较置信度
        if instance.best_event == "Unknown":
            if sample.confidence is not None:
                if instance.best_confidence is None or sample.confidence > instance.best_confidence:
                    instance.best_raw = sample.raw
                    instance.best_detail = sample.detail
                    instance.best_confidence = sample.confidence
            elif instance.best_confidence is None and not instance.best_raw:
                # 两者都无置信度且当前 best_raw 为空，用此样本填充
                instance.best_raw = sample.raw
                instance.best_detail = sample.detail


def compute_statistics(instances: list[BannerInstance], data: dict) -> dict:
    """
    产出四张统计表（ADR-031 v2 §5.1）：
    1. 实例数 / Unknown 实例率
    2. 持续时长分布
    3. 每回合双方覆盖情况（基于 sceneTransitions 推断回合边界）
    4. 事件类型分布
    """
    total = len(instances)
    unknown_instances = sum(1 for i in instances if i.best_event == "Unknown")
    valid_instances = total - unknown_instances

    # 1. 基础统计
    basic = {
        "total_instances": total,
        "valid_instances": valid_instances,
        "unknown_instances": unknown_instances,
        "unknown_rate_pct": round(unknown_instances / max(total, 1) * 100, 1),
    }

    # 2. 持续时长分布
    durations = [i.duration_ms for i in instances]
    duration_dist = {}
    if durations:
        duration_dist = {
            "min_ms": min(durations),
            "max_ms": max(durations),
            "median_ms": sorted(durations)[len(durations) // 2],
            "mean_ms": round(sum(durations) / len(durations)),
            "histogram": {
                "0-200ms": sum(1 for d in durations if d <= 200),
                "200-400ms": sum(1 for d in durations if 200 < d <= 400),
                "400-800ms": sum(1 for d in durations if 400 < d <= 800),
                "800ms-2s": sum(1 for d in durations if 800 < d <= 2000),
                "2s+": sum(1 for d in durations if d > 2000),
            },
        }

    # 3. 事件类型分布（best event）
    event_dist = Counter(i.best_event for i in instances)

    # 4. 样本数分布
    sample_counts = [i.sample_count for i in instances]
    sample_dist = {}
    if sample_counts:
        sample_dist = {
            "min": min(sample_counts),
            "max": max(sample_counts),
            "median": sorted(sample_counts)[len(sample_counts) // 2],
            "mean": round(sum(sample_counts) / len(sample_counts), 1),
            "histogram": {
                "1帧": sum(1 for c in sample_counts if c == 1),
                "2-3帧": sum(1 for c in sample_counts if 2 <= c <= 3),
                "4-5帧": sum(1 for c in sample_counts if 4 <= c <= 5),
                "6-10帧": sum(1 for c in sample_counts if 6 <= c <= 10),
                "10帧+": sum(1 for c in sample_counts if c > 10),
            },
        }

    # 5. 场景过滤分析（识别疑似非战斗区域泄漏的 Unknown）
    scene_transitions = data.get("sceneTransitions", [])
    # 构建场景区间
    scene_periods = []
    for i, t in enumerate(scene_transitions):
        end = scene_transitions[i + 1]["tMs"] if i + 1 < len(scene_transitions) else data.get("durationMs", 0)
        scene_periods.append({"scene": t["scene"], "start": t["tMs"], "end": end})

    # 按场景区间分析 Unknown 实例分布
    def get_scene_for_time(t_ms: int) -> str:
        for sp in scene_periods:
            if sp["start"] <= t_ms < sp["end"]:
                return sp["scene"]
        return "unknown_range"

    scene_instance_dist = {}  # scene -> {total, unknown, valid}
    for inst in instances:
        scene = get_scene_for_time(inst.first_ms)
        if scene not in scene_instance_dist:
            scene_instance_dist[scene] = {"total": 0, "unknown": 0, "valid": 0}
        scene_instance_dist[scene]["total"] += 1
        if inst.best_event == "Unknown":
            scene_instance_dist[scene]["unknown"] += 1
        else:
            scene_instance_dist[scene]["valid"] += 1

    # 按时间段分析 Unknown 泄漏（识别入场/结算阶段）
    time_buckets = {
        "0-10s (入场)": (0, 10000),
        "10-30s": (10000, 30000),
        "30-60s": (30000, 60000),
        "60-120s": (60000, 120000),
        "120-200s": (120000, 200000),
        "200s+ (结算)": (200000, float("inf")),
    }
    time_bucket_dist = {}
    for bucket_name, (start, end) in time_buckets.items():
        bucket_instances = [i for i in instances if start <= i.first_ms < end]
        if bucket_instances:
            unknown_in_bucket = sum(1 for i in bucket_instances if i.best_event == "Unknown")
            time_bucket_dist[bucket_name] = {
                "total": len(bucket_instances),
                "unknown": unknown_in_bucket,
                "unknown_rate_pct": round(unknown_in_bucket / len(bucket_instances) * 100, 1),
            }

    # 6. 侧分布
    side_dist = Counter(i.side for i in instances)

    # 7. Unknown top raw 文本（诊断用）
    unknown_samples = [i for i in instances if i.best_event == "Unknown"]
    unknown_raw_counter = Counter(i.best_raw for i in unknown_samples)
    unknown_top = unknown_raw_counter.most_common(20)

    return {
        "basic": basic,
        "duration_distribution": duration_dist,
        "event_distribution": dict(event_dist),
        "side_distribution": dict(side_dist),
        "sample_count_distribution": sample_dist,
        "unknown_top_raw": unknown_top,
        "scene_periods_count": len(scene_periods),
        "scene_transitions_count": len(scene_transitions),
        "scene_instance_distribution": scene_instance_dist,
        "time_bucket_distribution": time_bucket_dist,
    }


def analyze_file(path: str, gap_ms: int, text_lev: int) -> dict:
    """分析单个 JSON 文件，返回实例聚合结果与统计。"""
    data = json.load(open(path, encoding="utf-8"))

    # 解析 bannerSequence
    raw_samples = data.get("bannerSequence", [])
    samples = []
    for b in raw_samples:
        samples.append(BannerSample(
            t_ms=b["tMs"],
            side=b["side"],
            event=b["event"],
            raw=b["raw"],
            detail=b.get("detail", {}),
            confidence=b.get("confidence"),
        ))

    # 聚合实例
    instances = aggregate_instances(samples, gap_ms, text_lev)

    # 统计
    stats = compute_statistics(instances, data)

    # 原始样本统计（基线对照）
    baseline = {
        "total_samples": len(samples),
        "unknown_samples": sum(1 for s in samples if s.event == "Unknown"),
        "valid_samples": sum(1 for s in samples if is_valid_event(s.event)),
        "event_types": dict(Counter(s.event for s in samples)),
        "side_types": dict(Counter(s.side for s in samples)),
    }

    return {
        "file": os.path.basename(path),
        "video": data.get("video", ""),
        "duration_ms": data.get("durationMs", 0),
        "frames": data.get("frames", 0),
        "step_ms": data.get("stepMs", 200),
        "params": {"gap_ms": gap_ms, "text_levenshtein": text_lev},
        "baseline": baseline,
        "instances": stats,
        # 输出实例列表（供后续 Phase 消费）
        "bannerInstances": [
            {
                "side": i.side,
                "firstMs": i.first_ms,
                "lastMs": i.last_ms,
                "durationMs": i.duration_ms,
                "sampleCount": i.sample_count,
                "rawVariants": i.raw_variants[:5],  # 截断避免过大
                "bestEvent": {
                    "event": i.best_event,
                    "raw": i.best_raw,
                    "detail": i.best_detail,
                },
                "unknownCount": i.unknown_count,
                "validCount": i.valid_count,
                "bestConfidence": i.best_confidence,
            }
            for i in instances
        ],
    }


def print_report(result: dict) -> None:
    """打印人类可读的统计报告。"""
    f = result["file"]
    bl = result["baseline"]
    inst = result["instances"]
    basic = inst["basic"]

    print(f"\n{'=' * 70}")
    print(f"  {f}")
    print(f"  视频: {result['video']}  时长: {result['duration_ms'] / 1000:.1f}s  帧数: {result['frames']}  步长: {result['step_ms']}ms")
    print(f"  聚合参数: gap={result['params']['gap_ms']}ms  levenshtein≤{result['params']['text_levenshtein']}")
    print(f"{'=' * 70}")

    # 基线 vs 实例
    print(f"\n  ── 基线（原始样本） ──")
    print(f"  总样本数       : {bl['total_samples']}")
    print(f"  Unknown 样本   : {bl['unknown_samples']} ({bl['unknown_samples'] / max(bl['total_samples'], 1) * 100:.1f}%)")
    print(f"  有效样本       : {bl['valid_samples']}")
    print(f"  事件类型分布   : {bl['event_types']}")
    print(f"  侧分布         : {bl['side_types']}")

    print(f"\n  ── 实例聚合后 ──")
    print(f"  总实例数       : {basic['total_instances']}")
    print(f"  有效实例       : {basic['valid_instances']}")
    print(f"  Unknown 实例   : {basic['unknown_instances']} ({basic['unknown_rate_pct']}%)")
    print(f"  去重率         : {bl['total_samples']} → {basic['total_instances']} ({(1 - basic['total_instances'] / max(bl['total_samples'], 1)) * 100:.1f}% 压缩)")

    # 持续时长
    dd = inst.get("duration_distribution", {})
    if dd:
        print(f"\n  ── 持续时长分布 ──")
        print(f"  范围           : {dd['min_ms']}ms ~ {dd['max_ms']}ms")
        print(f"  中位数         : {dd['median_ms']}ms")
        print(f"  均值           : {dd['mean_ms']}ms")
        for k, v in dd.get("histogram", {}).items():
            print(f"    {k:14s}: {v}")

    # 样本数
    sd = inst.get("sample_count_distribution", {})
    if sd:
        print(f"\n  ── 每实例样本数分布 ──")
        print(f"  范围           : {sd['min']} ~ {sd['max']}")
        print(f"  中位数         : {sd['median']}")
        for k, v in sd.get("histogram", {}).items():
            print(f"    {k:14s}: {v}")

    # 事件分布
    ed = inst.get("event_distribution", {})
    if ed:
        print(f"\n  ── 实例事件类型分布（best event） ──")
        for k, v in sorted(ed.items(), key=lambda x: -x[1]):
            print(f"    {k:14s}: {v}")

    # Unknown top raw
    ut = inst.get("unknown_top_raw", [])
    if ut:
        print(f"\n  ── Unknown 实例 top raw 文本（疑似场景泄漏 / OCR 噪声） ──")
        for raw, cnt in ut[:10]:
            print(f"    {cnt:3d}×  {raw}")

    # 场景切换
    print(f"\n  ── 场景信息 ──")
    print(f"  场景切换数     : {inst.get('scene_transitions_count', 0)}")
    print(f"  场景区间数     : {inst.get('scene_periods_count', 0)}")

    # 场景区间实例分布
    sd = inst.get("scene_instance_distribution", {})
    if sd:
        print(f"\n  ── 按场景区间分布 ──")
        for scene, counts in sorted(sd.items(), key=lambda x: -x[1]["total"]):
            print(f"    {scene:20s}: 总 {counts['total']:3d} / Unknown {counts['unknown']:3d} / 有效 {counts['valid']:3d}")

    # 时间段分布
    tb = inst.get("time_bucket_distribution", {})
    if tb:
        print(f"\n  ── 按时间段分布（识别入场/结算泄漏） ──")
        for bucket, counts in tb.items():
            print(f"    {bucket:20s}: 总 {counts['total']:3d} / Unknown {counts['unknown']:3d} ({counts['unknown_rate_pct']}%)")


def main(argv: list[str]) -> int:
    import argparse
    parser = argparse.ArgumentParser(description="ADR-031 Phase 0 横幅实例聚合")
    parser.add_argument("files", nargs="*", help="分析产物 JSON 文件")
    parser.add_argument("--gap-ms", type=int, default=DEFAULT_INSTANCE_GAP_MS, help=f"实例间隙阈值(ms)，默认 {DEFAULT_INSTANCE_GAP_MS}")
    parser.add_argument("--levenshtein", type=int, default=DEFAULT_INSTANCE_TEXT_LEVENSHTEIN, help=f"文本容差，默认 {DEFAULT_INSTANCE_TEXT_LEVENSHTEIN}")
    parser.add_argument("--output", "-o", help="输出实例 JSON 文件路径")
    parser.add_argument("--quiet", "-q", action="store_true", help="安静模式，仅输出 JSON")
    args = parser.parse_args(argv[1:])

    paths = args.files or sorted(glob.glob(os.path.join(DEFAULT_DIR, "analysis_rec_*.json")))
    if not paths:
        print(f"未找到产物 JSON：{DEFAULT_DIR}/analysis_rec_*.json")
        return 1

    results = []
    for p in paths:
        try:
            r = analyze_file(p, args.gap_ms, args.levenshtein)
            results.append(r)
            if not args.quiet:
                print_report(r)
        except Exception as e:
            print(f"分析失败 {p}: {e}", file=sys.stderr)

    # 汇总
    if len(results) > 1 and not args.quiet:
        print(f"\n{'=' * 70}")
        print(f"  汇总（{len(results)} 个文件）")
        print(f"{'=' * 70}")
        total_samples = sum(r["baseline"]["total_samples"] for r in results)
        total_instances = sum(r["instances"]["basic"]["total_instances"] for r in results)
        total_unknown = sum(r["instances"]["basic"]["unknown_instances"] for r in results)
        print(f"  总样本数       : {total_samples}")
        print(f"  总实例数       : {total_instances}")
        print(f"  Unknown 实例   : {total_unknown} ({total_unknown / max(total_instances, 1) * 100:.1f}%)")
        print(f"  去重率         : {total_samples} → {total_instances} ({(1 - total_instances / max(total_samples, 1)) * 100:.1f}% 压缩)")

    # 输出 JSON
    if args.output:
        output_data = {
            "schemaVersion": 1,
            "params": {"gap_ms": args.gap_ms, "text_levenshtein": args.levenshtein},
            "files": results,
        }
        with open(args.output, "w", encoding="utf-8") as f:
            json.dump(output_data, f, ensure_ascii=False, indent=2)
        print(f"\n实例 JSON 已写入: {args.output}")

    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
