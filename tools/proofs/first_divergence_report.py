#!/usr/bin/env python3
"""ADR-434 首分叉报告生成器（§13 T3）。

## 为什么

T2a 已验证「起始锚 + 首分叉」能区分「漂移继承」与「单回合转移错误」；本脚本把批量跑法
固化成可复现产物，避免每次手写一次性 Python：

- 对每局：`replay_facts_probe`（协议真值）→ `engine_replay_probe`（anchor=start / each_turn）；
- 汇总：一致率、首分叉域分布、comparable 原因直方图、局中锚定/空采集计数；
- 输出：`<prefix>.json`（全量）与 `<prefix>.md`（摘要）。

## 口径纪律

- 只调用仓库内已构建的二进制（`core/target/{debug,release}`），**不从 PATH 查找**；
- 语料路径经 stdin 以数据形式传给探针，argv 恒为常量；
- 近似/空采集全部显式计数（L1-019）；`comparable_turns=0` 如实输出，不修饰；
- 报告标题写明「测量受限，不是引擎缺陷率」。

## 用法

```
python -I tools/proofs/first_divergence_report.py
python -I tools/proofs/first_divergence_report.py --anchors start --out-prefix docs/verify/reports/adr434_x
```

退出码：0 = 成功；2 = 探针缺失/失败（逐条列出，不写半份报告）。
"""

from __future__ import annotations

import argparse
import collections
import datetime as dt
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATASET = ROOT / "docs" / "collab" / "damage_dataset_20261130"
DEFAULT_CORPUS = ROOT / "_tmp_corpus"
REPORT_DIR = ROOT / "docs" / "verify" / "reports"


def find_bin(name: str) -> Path:
    """只认仓库内已构建的二进制（找不到返回 None 由调用方报错）。"""
    for profile in ("release", "debug"):
        for candidate in (ROOT / "core" / "target" / profile / f"{name}.exe",
                          ROOT / "core" / "target" / profile / name):
            if candidate.is_file():
                return candidate
    raise SystemExit(f"找不到 {name}（先 cargo build -p boundary-common --bin {name}）")


def run_probe(binary: Path, request: dict) -> dict:
    proc = subprocess.run(
        [str(binary)],
        input=json.dumps(request, ensure_ascii=False).encode("utf-8"),
        capture_output=True,
        timeout=300,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"{binary.name} 退出码 {proc.returncode}: "
            f"{proc.stderr.decode('utf-8', 'replace').strip()[:500]}"
        )
    try:
        return json.loads(proc.stdout.decode("utf-8"))
    except json.JSONDecodeError as error:
        raise RuntimeError(f"{binary.name} 输出非 JSON: {error}") from error


def load_session_map(dataset: Path) -> dict[str, str]:
    path = dataset / "_gen" / "session_map.json"
    if not path.is_file():
        raise SystemExit(f"缺会话映射: {path}")
    return json.loads(path.read_text(encoding="utf-8"))


def corpus_dir(root: Path, source: str) -> Path | None:
    for candidate in (root / source, root / "android_battles" / source):
        if (candidate / "frames.jsonl").is_file():
            return candidate
    return None


def summarize(rows: list[dict], anchor: str) -> dict:
    turns = sum(row["turns"] for row in rows)
    full = sum(row["full"] for row in rows)
    domains = collections.Counter(row["first_domain"] or "none" for row in rows)
    reasons: collections.Counter[str] = collections.Counter()
    for row in rows:
        reasons.update(row["reasons"])
    return {
        "anchor": anchor,
        "sessions": len(rows),
        "turns": turns,
        "full": full,
        "rate_pct": round(full / turns * 100, 2) if turns else None,
        "empty_capture": sum(1 for row in rows if row["turns"] == 0),
        "mid_game_anchored": sum(1 for row in rows if row["initial_anchor"]),
        "no_divergence": domains["none"],
        "comparable_turns": sum(row["comparable"] for row in rows),
        "first_domain": dict(domains),
        "reasons_histogram": dict(reasons.most_common()),
        "rows": rows,
    }


def build_rows(facts_bin: Path, engine_bin: Path, corpus: Path,
               sessions: dict[str, str], anchors: list[str]) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {anchor: [] for anchor in anchors}
    failures: list[str] = []
    for source, session in sessions.items():
        path = corpus_dir(corpus, source)
        if path is None:
            failures.append(f"{session} ({source}): 找不到语料目录")
            continue
        try:
            facts_out = run_probe(facts_bin, {"mode": "corpus", "path": str(path)})
            facts = json.dumps(facts_out["facts"], ensure_ascii=False)
        except Exception as error:  # noqa: BLE001 - 汇总后统一报错
            failures.append(f"{session} ({source}): {error}")
            continue
        for anchor in anchors:
            try:
                result = run_probe(
                    engine_bin,
                    {"mode": "corpus", "path": str(path), "facts": facts, "anchor": anchor},
                )
            except Exception as error:  # noqa: BLE001
                failures.append(f"{session} ({source}) anchor={anchor}: {error}")
                continue
            first = (result.get("first_divergence") or {}).get(
                "step" if anchor == "each_turn" else "cumulative"
            )
            out[anchor].append(
                {
                    "session": session,
                    "turns": result.get("turns_compared", 0),
                    "full": result.get("full_match", 0),
                    "rate_pct": result.get("full_match_rate_pct"),
                    "first_turn": (first or {}).get("turn"),
                    "first_domain": (first or {}).get("domain"),
                    "first_comparable_ok": ((first or {}).get("comparable") or {}).get("ok"),
                    "initial_anchor": result.get("initial_anchor"),
                    "reasons": sorted((first or {}).get("comparable", {}).get("reasons") or []),
                    "comparable": result.get("comparable_turns", 0),
                }
            )
    if failures:
        print("探针失败（不写半份报告）：", file=sys.stderr)
        for item in failures:
            print(f"  - {item}", file=sys.stderr)
        raise SystemExit(2)
    return out


def render_md(payload: dict) -> str:
    lines = [
        f"# ADR-434 首分叉报告（{payload['generated_at'][:10]}）",
        "",
        "> 自动生成，勿手改。**测量受限**（`comparable_turns` 见下表）：数字是测量基线，"
        "**不是引擎缺陷率**。口径见 ADR-434 §13 T2/T3。",
        "",
        f"- 语料：`{payload['corpus']}`；会话映射：`{payload['dataset']}`",
        f"- 二进制：`{payload['facts_bin']}` / `{payload['engine_bin']}`",
        "",
        "## 汇总",
        "",
        "| 锚定 | 会话 | 可比回合 | 全域一致 | 一致率 | 空采集 | 局中锚定 | 无分叉 | 可归因回合 |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for anchor in payload["anchors"]:
        item = payload["anchors"][anchor]
        lines.append(
            f"| `{anchor}` | {item['sessions']} | {item['turns']} | {item['full']} | "
            f"{item['rate_pct']}% | {item['empty_capture']} | {item['mid_game_anchored']} | "
            f"{item['no_divergence']} | {item['comparable_turns']} |"
        )
    lines += ["", "## 首分叉域分布", ""]
    for anchor in payload["anchors"]:
        item = payload["anchors"][anchor]
        lines.append(f"**{anchor}**：" + " / ".join(
            f"{domain} {count}" for domain, count in sorted(item["first_domain"].items())
        ))
    lines += ["", "## comparable 原因（各域首分叉回合）", ""]
    for anchor in payload["anchors"]:
        item = payload["anchors"][anchor]
        reasons = item["reasons_histogram"]
        lines.append(f"**{anchor}**：" + (" / ".join(f"`{k}` {v}" for k, v in reasons.items()) or "（无）"))
    lines += [
        "",
        "## 读法",
        "",
        "- `start` 与历史自由跑同量级：第一个错误回合之后仍会累计漂移；",
        "- `each_turn` 是**单回合转移**一致率，显著更高 ⇒ 差异主要来自漂移继承；",
        "- 首分叉集中在 HP 且 `comparable.ok=false` 时，最可能是输入缺口（六维未注入 / 表外技能 / "
        "动作兜底），**不是已证实的引擎规则错**；补输入之前不得据此改引擎（ADR-434 D9）。",
        "",
        "## 明细",
        "",
        "| 会话 | 回合 | 一致 | 一致率 | 首个分叉 | 可归因 |",
        "|---|---|---|---|---|---|",
    ]
    for anchor in payload["anchors"]:
        for row in payload["anchors"][anchor]["rows"]:
            if row["first_domain"] is None:
                continue
            lines.append(
                f"| {row['session']} (`{anchor}`) | {row['turns']} | {row['full']} | "
                f"{row['rate_pct']}% | T{row['first_turn']} {row['first_domain']} | "
                f"{row['first_comparable_ok']} |"
            )
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="ADR-434 首分叉报告")
    parser.add_argument("--corpus", default=str(DEFAULT_CORPUS))
    parser.add_argument("--dataset", default=str(DATASET))
    parser.add_argument("--anchors", default="start,each_turn")
    parser.add_argument("--out-prefix", default=None)
    args = parser.parse_args()

    corpus = Path(args.corpus)
    dataset = Path(args.dataset)
    anchors = [item.strip() for item in args.anchors.split(",") if item.strip()]
    if not anchors or any(anchor not in ("none", "start", "each_turn") for anchor in anchors):
        raise SystemExit("--anchors 只支持 none|start|each_turn（逗号分隔）")

    facts_bin = find_bin("replay_facts_probe")
    engine_bin = find_bin("engine_replay_probe")
    sessions = load_session_map(dataset)
    by_anchor = build_rows(facts_bin, engine_bin, corpus, sessions, anchors)

    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%d")
    prefix = Path(args.out_prefix) if args.out_prefix else REPORT_DIR / f"adr434_first_divergence_{stamp}"
    payload = {
        "schema": "adr434_first_divergence/v1",
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "corpus": str(corpus),
        "dataset": str(dataset),
        "facts_bin": str(facts_bin),
        "engine_bin": str(engine_bin),
        "anchors": {anchor: summarize(rows, anchor) for anchor, rows in by_anchor.items()},
    }
    prefix.parent.mkdir(parents=True, exist_ok=True)
    prefix.with_suffix(".json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8"
    )
    prefix.with_suffix(".md").write_text(render_md(payload), encoding="utf-8")
    for anchor in anchors:
        item = payload["anchors"][anchor]
        print(
            f"{anchor}: {item['sessions']} 局 / {item['turns']} 回合 / "
            f"{item['full']} 一致 = {item['rate_pct']}%（可比 {item['comparable_turns']}）"
        )
    print(f"写出 {prefix.with_suffix('.json').relative_to(ROOT)} 与 .md")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
