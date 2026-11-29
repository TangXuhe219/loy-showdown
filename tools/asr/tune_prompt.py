"""ADR-297 P2：`initial_prompt` 长度 / 形态悬崖探测（校准工具，非产品代码）。

## 为什么需要这个工具

首轮 A/B 出现**负结果**：同一条 18s 录音，手写 11 词 prompt（37 字）正常，
生成词表 prompt（135 字、30 词）整段退化成「请不吝点赞 订阅 转发 打赏支持…」
（Whisper 在长前导文本上的经典重复幻觉）。这说明 prompt 有一个**长度/形态悬崖**，
而 ADR-297 §5 把「专名识别」列为必做项——所以必须先把悬崖测出来，再定预算策略。

## 用法

    python tools/asr/tune_prompt.py <audio> \
      --context "星陨印记,先发,幻系,恶魔狼,棋祈督,大象" \
      --mech "中毒,印记,先手,聚能,共鸣,魔力,冻结,吸血,..." \
      --expect "棋祈督,大象,恶魔狼,先发,幻系,十层星陨印记"

输出每个变体的：命中数 / prompt 字数 / 段数 / 最长段跨度 / 文本。
**判读**：命中数下降 + 出现超长段（跨度远大于录音里的单句）或重复短语 = 退化。

## 结果去向

结论写进 `docs/adr/ADR-297-*.md` §10（P2 实施记录），不要只留在这个脚本的注释里。
"""
from __future__ import annotations

import argparse
import json
import os
import sys

os.environ.setdefault("PYTHONIOENCODING", "utf-8")
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import asr_baseline as base  # noqa: E402


def csv(raw: str) -> list[str]:
    return [t.strip() for t in raw.split(",") if t.strip()]


def join(terms: list[str], lead: str | None = None, sep: str = "、") -> str:
    s = sep.join(terms)
    if lead:
        s = lead + s
    return s + "。"


def main() -> int:
    ap = argparse.ArgumentParser(description="prompt 长度/形态悬崖探测")
    ap.add_argument("audio")
    ap.add_argument("--model-dir", default=base.DEFAULT_MODEL_DIR)
    ap.add_argument("--context", default="", help="本局上下文词（逗号分隔）")
    ap.add_argument("--mech", default="", help="机制词池（逗号分隔，按顺序递增使用）")
    ap.add_argument("--expect", default="", help="人工参考稿专名（逗号分隔）")
    ap.add_argument(
        "--variants-file",
        default=None,
        help='JSON: [{"label":"…","prompt":"…"}]；给出时忽略 --context/--mech 的内建矩阵',
    )
    ap.add_argument("--full", action="store_true", help="打印完整转写文本（默认截断 70 字）")
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--compute-type", default="int8")
    args = ap.parse_args()

    expect = csv(args.expect)
    ctx = csv(args.context)
    mech = csv(args.mech)

    if args.variants_file:
        with open(args.variants_file, "r", encoding="utf-8") as f:
            raw = json.load(f)
        # 每条 {"label":…, "prompt":…} 或 {"label":…, "hotwords":…}
        variants = [(v["label"], v.get("prompt") or None, v.get("hotwords") or None) for v in raw]
    else:
        variants = [("P0 裸模型", None, None)]
        if ctx:
            variants.append(("P1 上下文词", join(ctx), None))
            for k in (6, 12, len(mech)):
                if k <= len(mech) and k > 0:
                    variants.append((f"P ctx+{k}机制", join(ctx + mech[:k]), None))
            variants.append(("P 全量+引导语", join(ctx + mech, lead="口述中可能出现的游戏术语："), None))
            variants.append(("P 全量+空格分隔", join(ctx + mech, sep=" "), None))
            variants.append(("H 全量热词", None, " ".join(ctx + mech)))

    model = base.load_model(args.model_dir, args.device, args.compute_type)
    print(f"{'变体':20s} {'命中':>5s} {'字数':>4s} {'段数':>4s} {'最长段跨度':>10s}  文本")
    for label, prompt, hotwords in variants:
        result = base.transcribe(model, args.audio, prompt, hotwords)
        hits = base.score_hits(result["segments"], expect) if expect else {}
        text = "".join(s["text"] for s in result["segments"])
        span = max((s["end"] - s["start"] for s in result["segments"]), default=0.0)
        n = f"{sum(hits.values())}/{len(hits)}" if hits else "-"
        shown = text if args.full else text[:70]
        nchars = len(prompt or hotwords or "")
        print(
            f"{label:20s} {n:>5s} {nchars:>4d} "
            f"{len(result['segments']):>4d} {span:10.1f}  {shown}"
        )
        if hits and not all(hits.values()):
            print("    未命中: " + "、".join(k for k, v in hits.items() if not v))
        if hotwords:
            print(f"    hotwords[{nchars}字]: {hotwords}")
        elif prompt and nchars > 60:
            print(f"    prompt[{nchars}字]: {prompt}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
