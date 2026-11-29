"""ADR-297 P2：三组对照（裸模型 / 手写词表 / 生成词表）。

一次加载模型、跑多组 prompt，避免 3GB 模型重复加载（单次加载 ~30s）。
解码参数与输出格式复用 [`asr_baseline`]，本脚本只负责「组织对照 + 打分」，不复制解码逻辑。

## 用法

    python tools/asr/ab_compare.py <audio> \
      --terms-file tools/asr/fixtures/terms_hand_20261106.txt \
      --prompt-file <voice_prompt 输出> \
      --expect 棋祈督,大象,恶魔狼,先发,幻系,十层星陨印记

## 打分口径（必须诚实标注）

`--expect` 是**人工参考稿**（听录音后确认的说法），不由脚本推断；命中 = 该词以原样
子串出现在任一段转写里。这不是 WER，只回答「专名救回来了没有」——这正是 P2 的必做项
（ADR-297 §5「专名识别为必做项」）。
"""
from __future__ import annotations

import argparse
import os
import sys

os.environ.setdefault("PYTHONIOENCODING", "utf-8")
# Windows 控制台常是 GBK：显式重配 stdout，避免个别符号直接抛 UnicodeEncodeError
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import asr_baseline as base  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description="多组 prompt / 热词对照")
    ap.add_argument("audio")
    ap.add_argument("--model-dir", default=base.DEFAULT_MODEL_DIR)
    ap.add_argument("--terms-file", default=None, help="手写词表（每行一个，走 initial_prompt）")
    ap.add_argument("--prompt-file", default=None, help="散文形态 prompt（voice_prompt --style prose）")
    ap.add_argument("--hotwords-file", default=None, help="热词形态词表（voice_prompt 默认输出）")
    ap.add_argument("--expect", default="", help="逗号分隔的人工参考稿专名")
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--compute-type", default="int8")
    args = ap.parse_args()

    if not os.path.isdir(args.model_dir):
        print(f"[fatal] 模型目录不存在: {args.model_dir}", file=sys.stderr)
        return 2

    expect = [t.strip() for t in args.expect.split(",") if t.strip()]
    # (label, prompt, hotwords)
    variants: list[tuple[str, str | None, str | None]] = [("A 裸模型", None, None)]

    if args.terms_file:
        with open(args.terms_file, "r", encoding="utf-8") as f:
            terms = [ln.strip() for ln in f if ln.strip() and not ln.startswith("#")]
        variants.append((f"B 手写词表({len(terms)})", "、".join(terms) + "。", None))

    if args.prompt_file:
        with open(args.prompt_file, "r", encoding="utf-8") as f:
            variants.append(("C 生成·散文", f.read().strip(), None))

    if args.hotwords_file:
        with open(args.hotwords_file, "r", encoding="utf-8") as f:
            variants.append(("D 生成·热词", None, f.read().strip()))

    model = base.load_model(args.model_dir, args.device, args.compute_type)
    results = []
    for label, prompt, hotwords in variants:
        result = base.transcribe(model, args.audio, prompt, hotwords)
        hits = base.score_hits(result["segments"], expect) if expect else {}
        results.append((label, prompt, hotwords, hits))
        print(f"\n── {label} ────────────────────────────────────────")
        if prompt:
            print(f"[prompt] {prompt}")
        if hotwords:
            print(f"[hotwords] {hotwords}")
        for seg in result["segments"]:
            print(f"[{seg['start']:6.2f}-{seg['end']:6.2f}] {seg['text']}")
        if hits:
            n = sum(1 for v in hits.values() if v)
            print(f"[hit] {n}/{len(hits)} " + "、".join(f"{k}={'v' if v else 'x'}" for k, v in hits.items()))

    print("\n══ 汇总 ══════════════════════════════════════════")
    for label, prompt, hotwords, hits in results:
        n = sum(1 for v in hits.values() if v)
        payload = prompt or hotwords or ""
        print(f"{label:14s} 专名 {n}/{len(hits) if hits else 0}  注入 {len(payload)} 字")
    return 0



if __name__ == "__main__":
    raise SystemExit(main())
