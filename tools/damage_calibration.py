"""伤害公式批量校准（实验工具，离线跑，不参与构建）。

用途：把「实机观测」与「模型预测」逐条对拍，判定取整规则 / 系数是否可用。
比单点猜谜可靠：单个 +1 的偏差在 9 个点里是 8:1；在几十个点里就能看出是系统性偏差
还是取整台阶。

样本来源（二选一，均为代码内固定路径，不接受命令行传路径）：
  1. 内置样本：2026-10-29 实机语料 8 点 + 2026-11-08 争议点 1 点；
  2. 同目录 samples.jsonl（`tools/damage_calibration_samples.jsonl`，存在则优先）。

样本字段：
    {"label":"...", "atk":255, "def":183, "power":75,
     "stab":1.25, "type_mod":2.0, "power_pct":0, "trait_pct":0,
     "atk_buff_pct":100, "obs":472}

用法：python tools/damage_calibration.py
"""
from __future__ import annotations

import json
import math
import os
from fractions import Fraction as F

# 等级系数（damage-core::level_coefficient，仅 L=60 有实证锚定）
LEVEL_COEFF = F(37, 41)

# 固定样本文件（与本脚本同目录；不拼接任何外部传入路径）
SAMPLES_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                            "damage_calibration_samples.jsonl")

# 2026-10-29 实机语料（8 点）+ 2026-11-08 争议点（1 点）
# 面板值来自 damage-core 现算（calculate_pet_stats_from_raw）；争议点面板为实机直读 255/183。
BUILTIN = [
    {"label": "齿轮扭矩85", "atk": 183, "def": 175, "power": 85, "stab": 1.25, "type_mod": 1.0,
     "power_pct": 0, "trait_pct": 0, "atk_buff_pct": 0, "obs": 100},
    {"label": "齿轮扭矩100", "atk": 183, "def": 175, "power": 100, "stab": 1.25, "type_mod": 1.0,
     "power_pct": 0, "trait_pct": 0, "atk_buff_pct": 0, "obs": 117},
    {"label": "地刺(小)", "atk": 312, "def": 175, "power": 90, "stab": 1.25, "type_mod": 1.0,
     "power_pct": 0, "trait_pct": 0, "atk_buff_pct": 0, "obs": 181},
    {"label": "吹火50", "atk": 285, "def": 175, "power": 50, "stab": 1.25, "type_mod": 1.0,
     "power_pct": 0, "trait_pct": 0, "atk_buff_pct": 0, "obs": 91},
    {"label": "吹火70+20%", "atk": 285, "def": 175, "power": 70, "stab": 1.25, "type_mod": 1.0,
     "power_pct": 0, "trait_pct": 20, "atk_buff_pct": 0, "obs": 154},
    {"label": "天洪150", "atk": 242, "def": 175, "power": 150, "stab": 1.25, "type_mod": 1.0,
     "power_pct": 0, "trait_pct": 0, "atk_buff_pct": 0, "obs": 233},
    {"label": "地刺(大)", "atk": 235, "def": 169, "power": 90, "stab": 1.25, "type_mod": 1.0,
     "power_pct": 0, "trait_pct": 0, "atk_buff_pct": 0, "obs": 141},
    {"label": "藤绞双克制", "atk": 213, "def": 267, "power": 80, "stab": 1.25, "type_mod": 3.0,
     "power_pct": 0, "trait_pct": 0, "atk_buff_pct": 0, "obs": 215},
    {"label": "圣凯布米龙→小丑公爵(争议)", "atk": 255, "def": 183, "power": 75, "stab": 1.25,
     "type_mod": 2.0, "power_pct": 0, "trait_pct": 0, "atk_buff_pct": 100, "obs": 472},
]


def load_samples() -> tuple[list[dict], str]:
    """读取样本：优先同目录固定文件，否则用内置。"""
    if os.path.isfile(SAMPLES_FILE):
        with open(SAMPLES_FILE, encoding="utf-8") as fh:
            return [json.loads(line) for line in fh if line.strip()], SAMPLES_FILE
    return BUILTIN, "内置（2026-10-29 语料 8 + 2026-11-08 争议点 1）"


def raw_damage(s: dict) -> F:
    """模型原始伤害（未取整）：
    atk×(1+攻击增益)×威力×(1+威力%)×(1+特性%)×本系×克制×等级系数/防御。"""
    atk = F(s["atk"]) * (100 + F(s.get("atk_buff_pct", 0))) / 100
    power = F(s["power"]) * (100 + F(s.get("power_pct", 0))) / 100
    trait = (100 + F(s.get("trait_pct", 0))) / 100
    return atk * power * trait * F(str(s["stab"])) * F(str(s["type_mod"])) * LEVEL_COEFF / F(s["def"])


VARIANTS = {
    "floor": lambda x: math.floor(x),
    "round": lambda x: math.floor(x + F(1, 2)),
    "ceil": lambda x: math.ceil(x),
}


def evaluate(samples: list[dict], variant: str) -> dict:
    fn = VARIANTS[variant]
    rows = []
    for s in samples:
        raw = raw_damage(s)
        pred = fn(raw)
        rows.append({
            "label": s["label"], "raw": float(raw),
            "pred": pred, "obs": s["obs"], "diff": pred - s["obs"],
        })
    hits = sum(1 for r in rows if r["diff"] == 0)
    diffs = sorted(r["diff"] for r in rows)
    median = diffs[len(diffs) // 2]
    return {"variant": variant, "hits": hits, "total": len(rows),
            "median_diff": median, "rows": rows}


def main() -> None:
    samples, source = load_samples()
    print(f"样本来源: {source}（{len(samples)} 条）\n")

    results = [evaluate(samples, v) for v in VARIANTS]
    for res in results:
        print(f"── 最终取整 = {res['variant']}：命中 {res['hits']}/{res['total']}"
              f"　残差中位数 {res['median_diff']:+d}")
        for r in res["rows"]:
            flag = "OK " if r["diff"] == 0 else f"差{r['diff']:+d}"
            print(f"   {r['label']:<28} raw={r['raw']:9.3f}  预测={r['pred']:<5d} "
                  f"实机={r['obs']:<5d} {flag}")
        print()

    best = max(results, key=lambda r: r["hits"])
    print(f"结论：最佳 = {best['variant']}（{best['hits']}/{best['total']}）")
    if best["hits"] < best["total"]:
        miss = [r["label"] for r in best["rows"] if r["diff"] != 0]
        print(f"      未命中：{miss}")
        print("      单点未命中不足以定规则：样本量 <20 时请先补样本，勿改公式。")
    else:
        print("      全部命中——该取整规则在当前样本集下可用。")


if __name__ == "__main__":
    main()
