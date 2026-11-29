"""ADR-297 P2：专名错误率基线 / A-B 对照工具（开发工具，非产品代码）。

**为什么在仓库里**：提示词与解码参数属于「随源码版本化的代码」（12-factor F2），
放临时目录会导致「上次用的哪组参数、哪个 prompt」无法复现。这里只留**薄壳**：
解码参数 + 输出格式；术语表与 prompt 的构建唯一实现在 `core/voice-terms`
（`voice_terms_gen` / `voice_prompt`），本脚本不复制任何选词逻辑。

## 用法

    # 裸模型（基线）
    python tools/asr/asr_baseline.py audio.m4a

    # 手写词表：每行一个术语（换行分隔，脚本拼成「词、词、词。」）
    python tools/asr/asr_baseline.py audio.m4a --terms-file terms.txt

    # 直接给 prompt 原文（由 core/voice-terms 的 voice_prompt 产出）
    python tools/asr/asr_baseline.py audio.m4a --prompt "星陨印记、恶魔狼、棋祈督。"

    # 机器可读（逐段 token 置信指标，用于三态判定）
    python tools/asr/asr_baseline.py audio.m4a --json

## 解码参数为什么这么定（实测口径，改动须同步 ADR-297 §10）

- `condition_on_previous_text=False`：碎片之间没有上下文关系；开着会让上一片的幻觉
  传染下一片（实测「只有游戏 BGM 没人说话」时整段被编成无意义短语）。
- `vad_filter=True`：2~5s 碎片里静音占比高，VAD 切掉静音能显著减少空段幻觉。
- `language="zh"` 固定：不猜语种（猜错会整段崩）。
- 逐段输出 `avg_logprob` / `no_speech_prob`：**三态判定**要用（说清楚了 / 说了但没听清 /
  根本没人说话），不能只用文本长度判断（L1-019 禁止用单一近似替代真实状态）。

## 输出

文本模式：`[起-止] 文本` + 末尾一行 `[hit] 专名命中 N/M`（给了 `--expect` 才有）。
JSON 模式：`{"model":…, "prompt":…, "segments":[{start,end,text,avg_logprob,no_speech_prob}], "hits":{…}}`
"""
from __future__ import annotations

import argparse
import json
import os
import sys

os.environ.setdefault("PYTHONIOENCODING", "utf-8")
# Windows 控制台常是 GBK：显式重配 stdout，避免个别符号直接抛 UnicodeEncodeError
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

DEFAULT_MODEL_DIR = os.environ.get("FW_MODEL_DIR") or os.path.join(
    os.environ.get("TEMP", "."), "fw-large-v3"
)


def read_prompt(args: argparse.Namespace) -> tuple[str | None, str]:
    """返回 (prompt, 来源描述)。三种来源互斥，`--prompt` 优先级最高。"""
    if args.prompt:
        return args.prompt.strip(), "--prompt"
    if args.terms_file:
        with open(args.terms_file, "r", encoding="utf-8") as f:
            terms = [ln.strip() for ln in f if ln.strip() and not ln.startswith("#")]
        if not terms:
            return None, "空词表（按裸模型处理）"
        return "、".join(terms) + "。", f"{len(terms)} 个术语"
    return None, "无（裸模型）"


def load_model(model_dir: str, device: str = "cpu", compute_type: str = "int8"):
    """加载 faster-whisper 模型（大模型加载慢，A/B 驱动脚本应复用同一实例）。"""
    from faster_whisper import WhisperModel

    return WhisperModel(model_dir, device=device, compute_type=compute_type)


def transcribe(model, audio: str, prompt: str | None, hotwords: str | None = None) -> dict:
    """跑一次转写，返回逐段结果 + 音频信息（解码参数见模块文档，改动须同步 ADR-297 §10）。

    `prompt` → faster-whisper 的 `initial_prompt`（**当成前文**喂给模型，超长时保留尾部）；
    `hotwords` → faster-whisper 专用热词通道（`sot_prev` + 词表，超长时保留**头部**）。
    两者语义不同，实测对照见 ADR-297 §10。
    """
    segments, info = model.transcribe(
        audio,
        language="zh",
        vad_filter=True,
        initial_prompt=prompt,
        hotwords=hotwords,
        condition_on_previous_text=False,
    )
    rows = []
    for s in segments:
        rows.append(
            {
                "start": round(s.start, 2),
                "end": round(s.end, 2),
                "text": s.text.strip(),
                "avg_logprob": round(float(s.avg_logprob), 4),
                "no_speech_prob": round(float(s.no_speech_prob), 4),
            }
        )
    return {
        "language": info.language,
        "duration": round(info.duration, 2),
        "segments": rows,
    }


def score_hits(rows: list[dict], expect: list[str]) -> dict[str, bool]:
    full = "".join(r["text"] for r in rows)
    return {term: term in full for term in expect}


def main() -> int:
    ap = argparse.ArgumentParser(description="Whisper 中文碎片转写基线/对照工具")
    ap.add_argument("audio", help="音频文件（m4a/wav/mp3 均可，faster-whisper 内部解码）")
    ap.add_argument("--model-dir", default=DEFAULT_MODEL_DIR, help="faster-whisper 模型目录")
    ap.add_argument("--prompt", default=None, help="initial_prompt 原文")
    ap.add_argument("--terms-file", default=None, help="每行一个术语的文本文件")
    ap.add_argument(
        "--expect",
        default=None,
        help="逗号分隔的期望专名，用于统计命中（人工参考稿，不由脚本推断）",
    )
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--compute-type", default="int8")
    args = ap.parse_args()

    if not os.path.isdir(args.model_dir):
        print(f"[fatal] 模型目录不存在: {args.model_dir}", file=sys.stderr)
        return 2

    prompt, prompt_desc = read_prompt(args)
    model = load_model(args.model_dir, args.device, args.compute_type)
    result = transcribe(model, args.audio, prompt)
    rows = result["segments"]

    hits = {}
    if args.expect:
        hits = score_hits(rows, [t.strip() for t in args.expect.split(",") if t.strip()])

    if args.json:
        print(
            json.dumps(
                {
                    "audio": args.audio,
                    "model_dir": args.model_dir,
                    "prompt": prompt,
                    "prompt_source": prompt_desc,
                    "language": result["language"],
                    "duration": result["duration"],
                    "condition_on_previous_text": False,
                    "vad_filter": True,
                    "segments": rows,
                    "hits": hits,
                    "hit_count": sum(1 for v in hits.values() if v),
                    "hit_total": len(hits),
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0

    print(f"[prompt] {prompt_desc}")
    if prompt:
        print(f"[prompt-raw] {prompt}")
    print(f"[lang={result['language']} dur={result['duration']:.1f}s]")
    for r in rows:
        print(
            f"[{r['start']:6.2f}-{r['end']:6.2f}] {r['text']}  "
            f"(lp={r['avg_logprob']:.2f} ns={r['no_speech_prob']:.2f})"
        )
    if hits:
        print(
            f"[hit] 专名命中 {sum(1 for v in hits.values() if v)}/{len(hits)}: "
            + "、".join(f"{k}={'v' if v else 'x'}" for k, v in hits.items())
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
