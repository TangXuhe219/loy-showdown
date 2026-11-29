#!/usr/bin/env python3
"""场景锚点分解诊断脚本 —— 回答「用户明明在首发界面，为何被判非首发」（2026-08-27）。

背景：
  手动识别被判非预期场景时，设备端 LineupRecognitionViewModel 会强制导出诊断样本
  （trigger=manual_diag）：shot.png + result.json + ocr_debug.json（OCR 全局/区域原文）。
  本脚本对这些失败帧做「锚点分解」：逐个核对 Rust SceneDetector 用到的每个锚点，
  在本帧 OCR 原文里的真实命中情况，把失败根因归到三类之一：
    A. 文本归一化问题 —— 关键字被 OCR 拆断（空格/标点插入），contains 直查失败；
    B. OCR 错字 —— 关键字近似命中（编辑距离 ≤N 的窗口，如「碓认首发」）；
    C. 锚点完全缺失 —— 全文无任何相关文本（截屏时序偏移 / 整页漏识 / 真不在该界面）。

关于「锚点是否过多」（用户提问）的直接回答机制：
  脚本从 scene_detector.rs 提取锚点常量（唯一真相源，防两端契约分叉）并列出全部
  锚点及其判定优先级——当前 starter_select 仅 1 个全局文本锚点（"确认首发"），
  不存在「锚点过多」；若失败帧显示该唯一锚点未命中，即锁定为 A/B/C 三类之一。

用法：
  # 1) 先从真机拉取诊断样本（debug 包可直接 run-as 访问私有目录）：
  #    adb exec-out run-as com.loyshowdown.app tar -cf - files/recog_verify > rv.tar
  #    mkdir _recog_verify && tar -xf rv.tar -C _recog_verify
  #    （或 adb pull 单台设备目录后传入）
  # 2) 运行分析：
  python tools/analyze_scene_anchors.py --samples _recog_verify/files/recog_verify
  python tools/analyze_scene_anchors.py --samples <dir> --out report.md

设计要点（对齐工程规则）：
  - 锚点常量唯一真相源 = scene_detector.rs，脚本运行时解析，绝不复制字符串（F4/F8 契约统一）。
  - 判定流程 = Rust detect_with_regions 优先级的逐步复刻（step trace 全程可见，F8 掌控控制流）。
  - 仅标准库、离线批处理（L1-015 / L2-004）；读写显式 utf-8（Git 编码安全红线）。

退出码：0 正常 / 1 参数或输入错误。

合规：✅ 符合 L2-004（纯函数可单测）、L3-003（结构化诊断规范）、12-factor F9（压缩错误进上下文）
"""
from __future__ import annotations

import argparse
import glob
import json
import re
import sys
from pathlib import Path

# ── 锚点常量解析（scene_detector.rs 为唯一真相源） ──────────────────────────

# 匹配形如 const NAME: &str = "..."; 的常量定义
CONST_RE = re.compile(r'const\s+(\w+)\s*:\s*&str\s*=\s*"([^"]*)"')

REQUIRED_CONSTS = [
    ("STARTER_SELECT_KEYWORD", "首发选择 · 全局文本关键字"),
    ("BATTLE_LEVEL_KEYWORD", "对战场景 · 全局文本关键字"),
    ("SKILL_5_REGION_ID", "4/7 技能区分 · 区域 id"),
    ("RESULT_WINNER_REGION_ID", "结算界面 · 胜利方名区域 id"),
]


def parse_detector_constants(rs_path: Path) -> dict[str, str]:
    """从 scene_detector.rs 提取锚点常量（缺失即报错，防止静默用错契约）。"""
    src = rs_path.read_text(encoding="utf-8")
    found = dict(CONST_RE.findall(src))
    missing = [name for name, _ in REQUIRED_CONSTS if name not in found]
    if missing:
        raise SystemExit(f"[error] {rs_path} 缺少锚点常量: {missing}（scene_detector 是否重构过？请同步脚本）")
    return found


def detector_trace_priority(consts: dict[str, str]) -> str:
    """生成判定优先级说明（人工核对用，与 detect_with_regions 保持同步）。"""
    return (
        f"Rust 判定优先级（detect_with_regions，2026-08-27 归一化+模糊版）：\n"
        f"  1) normalize(global_text) contains \"{consts['STARTER_SELECT_KEYWORD']}\"\n"
        f"     或 fuzzy ≤1 编辑距离窗口 ≈ \"{consts['STARTER_SELECT_KEYWORD']}\" → starter_select\n"
        f"  2) normalize(global_text) contains \"{consts['BATTLE_LEVEL_KEYWORD']}\""
        f" → battle_7skills（region \"{consts['SKILL_5_REGION_ID']}\" 非空）/ battle_4skills\n"
        f"     （对战关键字无模糊容错：防误吸 40/50/100级）\n"
        f"  3) region \"{consts['RESULT_WINNER_REGION_ID']}\" 非空 → battle_result\n"
        f"  4) 否则 unknown"
    )


# ── 文本归一化与模糊匹配 ────────────────────────────────────────────────

# OCR 常见干扰字符：空白 + 中英文标点（MLKit 可能在字间插空格/换行）
NOISE_RE = re.compile(
    r"[\s\u3000·.。,，:：;；!！?？|｜\"'`~～「」『』()（）\[\]【】<>《》_-]+"
)


def normalize_cn(text: str) -> str:
    """去除空白与标点的归一化文本（用于判断关键字是否被拆断而非漏识）。"""
    return NOISE_RE.sub("", text)


def edit_distance(a: str, b: str) -> int:
    """标准 DP 编辑距离（关键字 ≤5 字符，性能无压力）。"""
    if len(a) < len(b):
        a, b = b, a
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def fuzzy_windows(text: str, keyword: str, max_dist: int) -> list[tuple[int, str, int]]:
    """在 text 上滑窗寻找与 keyword 编辑距离 ≤ max_dist 的窗口。

    与 Rust 端 `fuzzy_contains` 同步（2026-08-27）：窗口长度取 keyword 长度 ± max_dist，
    使缺字/多字变体也纳入容错（固定长度窗会对「确认首」类缺字形态漏报）。

    返回 [(pos, window, dist)] 按 dist 升序、位置升序，同位置留最小距离。
    在归一化文本上执行（排除纯空白干扰），d==0 已是精确命中，不进模糊清单。
    """
    norm = normalize_cn(text)
    n = len(keyword)
    lo = max(1, n - max_dist)
    hi = min(n + max_dist, len(norm))
    hits: dict[int, tuple[str, int]] = {}
    for wlen in range(lo, hi + 1):
        for i in range(0, len(norm) - wlen + 1):
            win = norm[i : i + wlen]
            d = edit_distance(win, keyword)
            if d <= max_dist and d > 0:  # d==0 已是精确命中，不进模糊清单
                if i not in hits or d < hits[i][1]:
                    hits[i] = (win, d)
    return sorted(((i, w, d) for i, (w, d) in hits.items()), key=lambda t: (t[2], t[0]))


def partial_substring_checks(text: str, keyword: str) -> list[str]:
    """检查关键字的全部连续子串（长度≥2）哪些出现在原文——定位「识别了一半」。"""
    hits = []
    for length in range(len(keyword) - 1, 1, -1):
        for start in range(0, len(keyword) - length + 1):
            seg = keyword[start : start + length]
            if seg in normalize_cn(text):
                hits.append(seg)
        if hits:
            break  # 只报最长命中的那一级，避免刷屏
    return hits


# ── Rust 判定流程复刻 ───────────────────────────────────────────────────

def simulate_rust_detection(
    global_text: str,
    region_texts: dict[str, str],
    consts: dict[str, str],
) -> tuple[str, list[str]]:
    """逐分支复刻 detect_with_regions 优先级，返回 (scene, 步骤trace)。

    2026-08-27 与 Rust 端同步：锚点在「归一化文本」上匹配（去空白/标点，
    对应 Rust `normalize_for_anchor`）；首发关键字额外带编辑距离 ≤1 模糊兜底
    （对应 `STARTER_FUZZY_MAX_EDITS=1`，救单字错识/缺字）；对战关键字仅归一化
    contains 不做模糊（短词模糊会误吸 40/50/100级）。
    """
    trace: list[str] = []
    starter_kw = consts["STARTER_SELECT_KEYWORD"]
    battle_kw = consts["BATTLE_LEVEL_KEYWORD"]
    norm = normalize_cn(global_text)

    if starter_kw in norm:
        trace.append(f"步骤1 命中: 归一化文本含 \"{starter_kw}\" → starter_select")
        return "starter_select", trace
    fuzzies = fuzzy_windows(global_text, starter_kw, 1)
    if fuzzies:
        _, win, dist = fuzzies[0]
        trace.append(
            f"步骤1 模糊命中: 近似窗口\"{win}\"(编辑距离={dist}) ≈ \"{starter_kw}\" → starter_select"
        )
        return "starter_select", trace
    trace.append(f"步骤1 未命中: 归一化文本不含 \"{starter_kw}\"（亦无 ≤1 编辑距离窗口）")

    if battle_kw in norm:
        s5 = (region_texts.get(consts["SKILL_5_REGION_ID"]) or "").strip()
        scene = "battle_7skills" if s5 else "battle_4skills"
        trace.append(
            f"步骤2 命中: 归一化文本含 \"{battle_kw}\"；region skill_5="
            f"{'非空→'+scene if s5 else '空→battle_4skills'}"
        )
        return scene, trace
    trace.append(f"步骤2 未命中: 归一化文本不含 \"{battle_kw}\"")

    winner = (region_texts.get(consts["RESULT_WINNER_REGION_ID"]) or "").strip()
    if winner:
        trace.append(f"步骤3 命中: region winner=\"{winner[:20]}\" → battle_result")
        return "battle_result", trace
    trace.append("步骤3 未命中: region winner 为空")

    trace.append("步骤4 所有锚点均未命中 → unknown")
    return "unknown", trace


# ── 单样本锚点分解 ──────────────────────────────────────────────────────

def load_json(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return None


def keyword_report(tag: str, keyword: str, global_text: str, max_dist: int) -> list[str]:
    """单个全局文本关键字锚点的命中详情（用户问的「哪些被正确识别到了」）。"""
    lines: list[str] = []
    raw_hit = keyword in global_text
    norm_hit = keyword in normalize_cn(global_text)
    flag = "✓ RAW 命中" if raw_hit else ("△ 归一化后命中（关键字被空白/标点拆断！）" if norm_hit else "✗ 未命中")
    lines.append(f"    [{tag}] 关键字 \"{keyword}\": {flag}")

    if not raw_hit:
        if norm_hit:
            # 找出被拆断的位置证明
            lines.append(f"        归一化文本片段: …{normalize_cn(global_text)[:80]}…")
        partials = partial_substring_checks(global_text, keyword)
        if partials:
            lines.append(f"        部分子串命中: {partials}")
        fuzzies = fuzzy_windows(global_text, keyword, max_dist)
        for _, win, dist in fuzzies[:5]:
            lines.append(f"        近似窗口(\"{win}\", 编辑距离={dist}) ← 疑似 OCR 错字")
    return lines


def analyze_sample(sample_dir: Path, consts: dict[str, str], max_dist: int) -> dict | None:
    """分析单样本，返回结构化结果；无 ocr_debug.json 的样本返回 None。"""
    dbg = load_json(sample_dir / "ocr_debug.json")
    if dbg is None:
        return None
    result = load_json(sample_dir / "result.json") or {}
    meta = load_json(sample_dir / "meta.json") or {}

    global_text = dbg.get("global_text", "")
    region_texts = dbg.get("region_texts", {}) or {}
    reported_scene = result.get("scene_type", "?")
    trigger = meta.get("trigger", "?")
    expected_hint = meta.get("expected_scene")  # 设备端如有则一并参考

    sim_scene, trace = simulate_rust_detection(global_text, region_texts, consts)

    rep: list[str] = []
    rep.append(f"  trigger={trigger}  画面判定={reported_scene}"
               + (f"  期望={expected_hint}" if expected_hint else ""))
    rep.append(f"  OCR global_text({len(global_text)}字): "
               + (global_text[:120].replace("\n", "⏎") + ("…" if len(global_text) > 120 else "") if global_text else "(空！整页无文本)"))
    rep.append("  ── 锚点逐一分解 ──")
    rep += keyword_report("锚点1 首发关键字", consts["STARTER_SELECT_KEYWORD"], global_text, max_dist)
    rep += keyword_report("锚点2 对战关键字", consts["BATTLE_LEVEL_KEYWORD"], global_text, max_dist)

    s5 = region_texts.get(consts["SKILL_5_REGION_ID"], "")
    win = region_texts.get(consts["RESULT_WINNER_REGION_ID"], "")
    rep.append(f"    [锚点3 区域] {consts['SKILL_5_REGION_ID']}: "
               + (f"非空 \"{s5[:20]}\"" if (s5 or "").strip() else "空"))
    rep.append(f"    [锚点4 区域] {consts['RESULT_WINNER_REGION_ID']}: "
               + (f"非空 \"{win[:20]}\"" if (win or "").strip() else "空"))
    rep.append("  ── 模拟 Rust 判定 ──")
    rep += [f"    {t}" for t in trace]
    agree = "一致" if sim_scene == reported_scene else "★不一致★（设备端与本地逻辑分叉，查版本）"
    rep.append(f"  模拟={sim_scene} vs 设备端上报={reported_scene} → {agree}")

    return {
        "dir": sample_dir,
        "trigger": trigger,
        "reported": reported_scene,
        "simulated": sim_scene,
        "agree": sim_scene == reported_scene,
        "report_lines": rep,
        "global_text": global_text,
        "region_texts": region_texts,
    }


def failure_hypothesis(info: dict, consts: dict[str, str], max_dist: int) -> str:
    """对 manual_diag 失败帧（判非首发）给出根因归类建议（A/B/C 三类）。"""
    if info["reported"] == "starter_select":
        return ""  # 非失败帧不给建议
    kw = consts["STARTER_SELECT_KEYWORD"]
    gt = info["global_text"]
    if kw in gt:
        return ""  # 应已判首发，属于不一致分支
    if kw in normalize_cn(gt):
        return ("A·文本归一化：关键字被空白/标点拆断导致 contains 失败"
                "→ 建议 Rust detect 前 normalize（归一化文本后再匹配）")
    fuzzies = fuzzy_windows(gt, kw, max_dist)
    if fuzzies and fuzzies[0][2] <= 1:
        return (f"B·OCR 错字：最近窗口 \"{fuzzies[0][1]}\"（距离={fuzzies[0][2]}）"
                f"→ 建议关键字容错匹配，或改用区域锚点/NCC 兜底")
    if partial_substring_checks(gt, kw):
        return ("B-·部分识别：仅有子串命中 → 打开 shot.png 确认按钮遮挡/半透明/"
                "悬浮窗遮挡等采集侧问题")
    return ("C·锚点全缺失：全文无任何首发相关文本 → 核对截图时刻画面是否真在首发界面"
            "（截屏时序偏移？画面切换中？），或 OCR 引擎整页漏识")


# ── 主流程 ──────────────────────────────────────────────────────────────

def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    ap = argparse.ArgumentParser(description="场景锚点分解诊断（scene_detector 锚点 vs OCR 原文逐项核对）")
    ap.add_argument("--samples", required=True, help="recog_verify 导出目录（adb pull 后的根目录）")
    ap.add_argument("--detector", default=str(repo_root / "core/battle-ai/src/image_recognition/scene_detector.rs"),
                    help="scene_detector.rs 路径（锚点唯一真相源）")
    ap.add_argument("--max-edit-distance", type=int, default=2, help="OCR 错字模糊匹配的编辑距离阈值（默认 2）")
    ap.add_argument("--only-diag", action="store_true", help="仅分析 trigger=manual_diag 的诊断帧")
    ap.add_argument("--out", help="将完整报告写入 markdown 文件")
    args = ap.parse_args()

    try:
        sys.stdout.reconfigure(encoding="utf-8")  # Windows 控制台中文安全输出
    except AttributeError:
        pass

    rs_path = Path(args.detector)
    if not rs_path.exists():
        print(f"[error] 找不到 {rs_path}")
        return 1
    consts = parse_detector_constants(rs_path)

    print("=" * 72)
    print("场景锚点分解诊断报告")
    print("=" * 72)
    print(detector_trace_priority(consts))
    print(f"结论前置：starter_select 场景当前共 1 个锚点（全局文本），"
          f"不存在『锚点过多』——失败必为该锚点未命中，看下方逐帧分解。\n")

    sample_root = Path(args.samples)
    if not sample_root.exists():
        print(f"[error] 样本目录不存在: {sample_root}")
        return 1

    debug_files = sorted(glob.glob(str(sample_root / "**" / "ocr_debug.json"), recursive=True))
    if not debug_files:
        print("[warn] 目录下没有任何 ocr_debug.json —— 只有 manual_diag 强制采样帧"
              "或验证模式开启时的样本才带此文件。请在首发界面用浮窗点球重新触发一次手动识别。")
        return 1

    infos: list[dict] = []
    hypothesis_counter: dict[str, int] = {}
    for dbg_path in debug_files:
        sample_dir = Path(dbg_path).parent
        info = analyze_sample(sample_dir, consts, args.max_edit_distance)
        if info is None:
            continue
        if args.only_diag and info["trigger"] != "manual_diag":
            continue
        infos.append(info)
        print("-" * 72)
        print(f"样本 {len(infos)}: {sample_dir.relative_to(sample_root)}")
        print("\n".join(info["report_lines"]))
        hypo = failure_hypothesis(info, consts, args.max_edit_distance)
        if hypo:
            print(f"  ▶ 根因归类: {hypo}")
            key = hypo.split("：")[0].split("·")[0]
            hypothesis_counter[key] = hypothesis_counter.get(key, 0) + 1

    # 汇总
    print("=" * 72)
    total = len(infos)
    diag_frames = [i for i in infos if i["trigger"] == "manual_diag"]
    agree_n = sum(1 for i in infos if i["agree"])
    print(f"汇总: 共 {total} 个带 OCR 证据的样本 | manual_diag 失败帧 {len(diag_frames)}"
          f" | 判定逻辑设备端/本地一致率 {agree_n}/{total}")
    by_scene: dict[str, int] = {}
    for i in infos:
        by_scene[i["reported"]] = by_scene.get(i["reported"], 0) + 1
    print(f"画面判定分布: {by_scene}")
    if hypothesis_counter:
        print(f"失败帧根因分布: {hypothesis_counter}")
    print("\n下一步建议（对应 todo anchor-optimize）:")
    print("  - A 类占比高 → 在 Rust recognizeScene 入口对 OCR 文本做归一化后再匹配（一处收敛改动）")
    print("  - B 类占比高 → 给 starter_select 增加第二锚点（如首发确认按钮区域 OCR / NCC 模板）实现多锚点冗余")
    print("  - C 类占比高 → 核对截屏时机（画面切换动画期间截屏会拿到过渡帧）")

    if args.out:
        out_lines = ["# 场景锚点分解诊断报告", "", f"detector: `{rs_path}`", "",
                     detector_trace_priority(consts), ""]
        for info in infos:
            out_lines += [f"## {Path(info['dir']).name}", "```", *info["report_lines"], "```", ""]
        Path(args.out).write_text("\n".join(out_lines), encoding="utf-8")
        print(f"\n报告已写入: {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
