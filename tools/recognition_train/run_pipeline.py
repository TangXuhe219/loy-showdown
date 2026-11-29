#!/usr/bin/env python
"""识别域训练闭环 · 一键流水线（M2+M3 串联，带**发布门**）。

设计基线：`docs/识别域_小头像训练闭环设计_20260923.md` §4（阶段 A→F）。

链路（**同进程内调用**，不起子进程、不拼接任何命令字符串）：
  样本批目录 ──clean──▶ clean/（manifest + 剔分明细 + 待人工）
             ──build──▶ index/（head-templates_template_extra_v<版本>.json/.bin + checksum）
             ──check──▶ 产物自校验（schema/越界/checksum）
             ──gate───▶ 未过门 ⇒ 标记 `releasable: false`（只落盘、不下发）
                        过门   ⇒ 写 `RELEASABLE.json`（版本/门槛结果/checksum，供下发与回滚）

用法：
  python tools/recognition_train/run_pipeline.py \
      --input <样本批目录> --out <输出目录> \
      --baseline <旧指标.json> --candidate <新指标.json> [--epsilon 0.01] [--version 20260923-1]

退出码：0 = 全链通过且产物可发布；1 = 门槛拒绝（产物保留但标不可发布）；2 = 参数/产物错误。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import build_index as m3  # noqa: E402  （同目录工具模块）
import clean_and_gate as m2  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description="识别域训练闭环一键流水线（clean → build → check → gate）")
    ap.add_argument("--input", required=True, type=Path, help="样本批目录（*.json，含 avatar_patches_v1）")
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--baseline", required=True, type=Path, help="旧指标 JSON（species_top1/form_top1）")
    ap.add_argument("--candidate", required=True, type=Path, help="新指标 JSON（同结构）")
    ap.add_argument("--epsilon", type=float, default=0.01)
    ap.add_argument("--version", default="")
    ap.add_argument("--config", type=Path, default=None, help="清洗阈值覆盖 JSON")
    ap.add_argument("--max-per-form", type=int, default=m3.DEFAULT_MAX_PER_FORM)
    a = ap.parse_args()

    if not a.input.exists():
        print(f"[pipeline] 输入目录不存在：{a.input}", file=sys.stderr)
        return 2
    a.out.mkdir(parents=True, exist_ok=True)
    version = a.version or "auto"

    print("[pipeline] 步骤：clean（清洗样本）")
    if a.config is not None:
        m2.load_thresholds(a.config)
    summary_clean = m2.clean(a.input, a.out)

    print("[pipeline] 步骤：build（构建附加模板索引）")
    summary_build = m3.build(a.out / "clean", a.out / "index", version, a.max_per_form)
    if summary_build["entries"] <= 0:
        print("[pipeline] 未产出任何模板条目（样本可能全被清洗剔除）", file=sys.stderr)
        return 2

    others = sorted((a.out / "index").glob("*.json"))
    bins = sorted((a.out / "index").glob("*.bin"))
    if not others or not bins:
        print("[pipeline] 未产出索引产物", file=sys.stderr)
        return 2
    print("[pipeline] 步骤：check（产物自校验）")
    if not m3.check(others[-1], bins[-1]):
        print("[pipeline] 产物校验失败", file=sys.stderr)
        return 2

    print("[pipeline] 步骤：gate（发布门）")
    gate_ok = m2.gate(
        json.loads(a.baseline.read_text(encoding="utf-8")),
        json.loads(a.candidate.read_text(encoding="utf-8")),
        a.epsilon,
    )

    artifact = json.loads(others[-1].read_text(encoding="utf-8"))
    marker = {
        "version": artifact.get("version"),
        "checksum": artifact.get("checksum"),
        "count": artifact.get("count"),
        "clean": summary_clean,
        "gate": {"epsilon": a.epsilon, "passed": gate_ok},
        "artifactJson": others[-1].name,
        "artifactBin": bins[-1].name,
        "releasable": gate_ok,
        "note": "只有 releasable=true 才允许走热更下发；否则仅落盘留档（设计 §4 阶段 D/E）",
    }
    (a.out / "RELEASABLE.json").write_text(json.dumps(marker, ensure_ascii=False, indent=2), encoding="utf-8")
    print("[pipeline] " + json.dumps(marker, ensure_ascii=False))
    return 0 if gate_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
