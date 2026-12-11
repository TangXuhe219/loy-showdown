#!/usr/bin/env python3
"""语料侧回放分类（**RM 线 1a 层二 · ADR-467 · CORR-BATTLE-089**）。

## 这是什么

对既有回放语料（`_tmp_corpus/<session>/frames.jsonl`，ADR-308 的 103 局语料）逐局：

1. 用既有管线 `replay_facts_probe`（协议帧 → `replay_facts/v1` 真值轴）+
   `engine_replay_probe`（`bundle_out` 写出 `battle_session_replay/v1` 包）**装配回放包**；
2. 用 `replay_bundle_classify`（boundary-common 单点分类器）判定
   「可严格重放（输入完整）/ 仅计数域可判 / 不可（缺哪些字段，清单化）」；
3. 输出机读报告：字段缺口的**局数/次数直方**——即「输入补全到什么程度就能开严格闸」。

**不驱动引擎做对拍**（那是 `bundle_replay_probe` 的职责）；本脚本只回答
「这局的输入够不够开严格闸」，为 ADR-434 证明链提供资粮。

## 为什么复用既有管线

- 协议解析 / 事实轴 / 包装配全部是既有单点（`replay_facts_probe` / `replay_bundle`），
  本脚本只做编排，不复制任何解析逻辑（L1-016 / L2-011）；
- 分类语义在 Rust `boundary_common::replay_classify` 单点（含单测），本脚本不重写判定。

## 用法

```text
python -I tools/proofs/classify_replay_corpus.py
python -I tools/proofs/classify_replay_corpus.py --root _tmp_corpus --limit 10
```

退出码：0 = 报告产出；2 = 语料/工具缺失（报告里不写半份结论）。

合规：✅ L1-019（缺帧/解析失败/构建失败全部计数登记，不猜）、L2-011（复用既有管线）。
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

SCHEMA = "replay_corpus_classification/v1"
DEFAULT_ROOT = "_tmp_corpus"
DEFAULT_BUNDLES = "_tmp_replay_gate/corpus_bundles"
DEFAULT_OUT = "docs/data/replay_corpus_classification.json"


def repo_root() -> Path:
    return Path(__file__).resolve().parents[2]


def rel(path: Path, root: Path) -> str:
    try:
        return path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return path.as_posix()


def collect_sessions(root: Path) -> tuple[list[Path], list[dict]]:
    """语料会话 = 同时有 `frames.jsonl` + `meta.json` 的目录。

    `frames.jsonl` 但缺 `meta.json` 的目录（实测 `run_0304`）无法追溯到 `battle_replay/v1`
    元信息（game_uid/来源/fidelity），**不纳入**并显式登记原因（L1-019 不静默扩样）。
    """
    included: list[Path] = []
    excluded: list[dict] = []
    for entry in sorted(root.iterdir()):
        if not entry.is_dir() or not (entry / "frames.jsonl").is_file():
            continue
        if (entry / "meta.json").is_file():
            included.append(entry)
        else:
            excluded.append({"session": entry.name, "reason": "缺 meta.json（非语料会话，未纳入）"})
    return included, excluded


def build_bins(bin_dir: Path) -> None:
    bins = ["replay_facts_probe", "engine_replay_probe", "replay_bundle_classify"]
    missing = [name for name in bins if not (bin_dir / f"{name}.exe").exists() and not (bin_dir / name).exists()]
    if not missing:
        return
    print(f"[corpus-classify] 编译缺失探针: {', '.join(missing)}")
    subprocess.run(
        ["cargo", "build", "-p", "boundary-common", "--bin", "replay_facts_probe",
         "--bin", "engine_replay_probe", "--bin", "replay_bundle_classify"],
        cwd=repo_root() / "core",
        check=True,
    )


def bin_path(bin_dir: Path, name: str) -> Path:
    for candidate in (bin_dir / f"{name}.exe", bin_dir / name):
        if candidate.exists():
            return candidate
    raise FileNotFoundError(f"探针不存在: {bin_dir / name}")


def run_probe(binary: Path, payload: dict, root: Path) -> subprocess.CompletedProcess:
    return subprocess.run(
        [str(binary)],
        input=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        capture_output=True,
        cwd=root,
    )


def build_bundle(session: Path, bundles_dir: Path, bin_dir: Path, root: Path) -> tuple[str | None, str | None]:
    facts_probe = bin_path(bin_dir, "replay_facts_probe")
    engine_probe = bin_path(bin_dir, "engine_replay_probe")
    facts_run = run_probe(facts_probe, {"mode": "corpus", "path": str(session)}, root)
    if facts_run.returncode != 0:
        return None, f"replay_facts_probe exit {facts_run.returncode}: {facts_run.stderr.decode('utf-8', 'replace').strip()[:300]}"
    try:
        facts = json.loads(facts_run.stdout.decode("utf-8"))["facts"]
    except (json.JSONDecodeError, KeyError) as error:
        return None, f"facts 输出不可用: {error}"

    bundle_path = bundles_dir / f"{session.name}.json"
    engine_run = run_probe(
        engine_probe,
        {
            "mode": "corpus",
            "path": str(session),
            "facts": json.dumps(facts, ensure_ascii=False),
            "bundle_out": str(bundle_path),
        },
        root,
    )
    if engine_run.returncode != 0:
        return None, f"engine_replay_probe exit {engine_run.returncode}: {engine_run.stderr.decode('utf-8', 'replace').strip()[:300]}"
    if not bundle_path.exists():
        return None, "engine_replay_probe 未写出 bundle"
    return rel(bundle_path, root), None


def main() -> int:
    parser = argparse.ArgumentParser(description="语料侧回放分类（RM 线 1a 层二）")
    parser.add_argument("--root", default=DEFAULT_ROOT, help="语料根（含 <session>/frames.jsonl）")
    parser.add_argument("--bundles", default=DEFAULT_BUNDLES, help="回放包落盘目录（临时）")
    parser.add_argument("--out", default=DEFAULT_OUT, help="报告输出路径")
    parser.add_argument("--limit", type=int, default=0, help="只处理前 N 局（0 = 全部）")
    parser.add_argument("--bin-dir", default="core/target/debug", help="探针目录")
    parser.add_argument("--no-build", action="store_true", help="不自动编译探针")
    args = parser.parse_args()

    root = repo_root()
    corpus_root = (root / args.root) if not Path(args.root).is_absolute() else Path(args.root)
    if not corpus_root.is_dir():
        print(f"[corpus-classify] 语料根不存在: {rel(corpus_root, root)}（层二未接入）", file=sys.stderr)
        return 2

    sessions, excluded_sessions = collect_sessions(corpus_root)
    if not sessions:
        print(f"[corpus-classify] 语料根下无合法会话（frames.jsonl + meta.json）: {rel(corpus_root, root)}", file=sys.stderr)
        return 2
    for row in excluded_sessions:
        print(f"[corpus-classify] 排除目录 {row['session']}：{row['reason']}")
    if args.limit > 0:
        sessions = sessions[: args.limit]

    bundles_dir = (root / args.bundles) if not Path(args.bundles).is_absolute() else Path(args.bundles)
    bundles_dir.mkdir(parents=True, exist_ok=True)
    for stale in bundles_dir.glob("*.json"):
        stale.unlink()

    bin_dir = (root / args.bin_dir) if not Path(args.bin_dir).is_absolute() else Path(args.bin_dir)
    if not args.no_build:
        build_bins(bin_dir)

    built: list[str] = []
    build_errors: list[dict] = []
    for index, session in enumerate(sessions, 1):
        bundle, error = build_bundle(session, bundles_dir, bin_dir, root)
        if bundle is None:
            build_errors.append({"session": session.name, "error": error})
        else:
            built.append(bundle)
        if index % 20 == 0 or index == len(sessions):
            print(f"[corpus-classify] 装配 {index}/{len(sessions)}（成功 {len(built)}，失败 {len(build_errors)}）")

    if not built:
        print("[corpus-classify] 没有任何会话成功装配回放包（见 buildErrors）", file=sys.stderr)
        return 2

    classify_run = run_probe(
        bin_path(bin_dir, "replay_bundle_classify"),
        {"root": str(bundles_dir.resolve())},
        root,
    )
    if classify_run.returncode != 0:
        print(
            "[corpus-classify] 分类器失败: "
            + classify_run.stderr.decode("utf-8", "replace").strip()[:500],
            file=sys.stderr,
        )
        return 2
    classifier = json.loads(classify_run.stdout.decode("utf-8"))
    classification = classifier["classification"]

    blocking_fields = sorted(
        (
            {"field": field, "sessions": sessions_count, "hits": classification["missingHits"].get(field, 0)}
            for field, sessions_count in classification["missingSessions"].items()
        ),
        key=lambda row: (-row["sessions"], row["field"]),
    )
    reasons = sorted(
        ({"reason": reason, "hits": hits} for reason, hits in classification["reasonHits"].items()),
        key=lambda row: (-row["hits"], row["reason"]),
    )
    per_session = sorted(
        (
            {
                "battleId": session["battleId"],
                "turns": session["turns"],
                "verdict": session["verdict"],
                "strictTurns": session["strictTurns"],
                "countDomainTurns": session["countDomainTurns"],
                "inputCompleteTurns": session["inputCompleteTurns"],
                "measurementCompleteTurns": session["measurementCompleteTurns"],
                "observationsCompleteTurns": session["observationsCompleteTurns"],
                "blockingFields": sorted(session["missing"].keys()),
            }
            for session in classification["sessions"]
        ),
        key=lambda row: row["battleId"],
    )

    total_turns = sum(row["turns"] for row in per_session)
    count_domain_turns = sum(row["countDomainTurns"] for row in per_session)
    input_complete_turns = sum(row["inputCompleteTurns"] for row in per_session)
    observation_complete_turns = sum(row["observationsCompleteTurns"] for row in per_session)
    sessions_over_90pct = sum(
        1 for row in per_session if row["countDomainTurns"] * 10 >= row["turns"] * 9
    )

    report = {
        "schema": SCHEMA,
        "method": "replay_facts_probe → engine_replay_probe(bundle_out) → replay_bundle_classify",
        "corpus": {
            "root": rel(corpus_root, root),
            "sessions": len(sessions),
            "bundlesBuilt": len(built),
            "excludedSessions": excluded_sessions,
            "buildErrors": build_errors,
        },
        "classifier": {
            "schema": classifier["schema"],
            "bundlesFound": classifier["bundles_found"],
            "bundlesParsed": classifier["bundles_parsed"],
            "parseErrors": classifier["parse_errors"],
        },
        "verdicts": {
            "strictReplayable": classification["strictReplayable"],
            "countDomainReplayable": classification["countDomainReplayable"],
            "notReplayable": classification["notReplayable"],
        },
        "turnCoverage": {
            "turns": total_turns,
            "countDomainTurns": count_domain_turns,
            "inputCompleteTurns": input_complete_turns,
            "observationsCompleteTurns": observation_complete_turns,
            "sessionsAtLeast90PctCountDomain": sessions_over_90pct,
        },
        "blockingFields": blocking_fields,
        "reasons": reasons,
        "sessions": per_session,
        "readiness": (
            "严格闸可直接开启"
            if classification["strictReplayable"] == classification["sessionsTotal"]
            else "严格闸需先补 blockingFields（按局数降序）"
        ),
    }

    out_path = (root / args.out) if not Path(args.out).is_absolute() else Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2, sort_keys=False) + "\n", encoding="utf-8")

    print(
        f"[corpus-classify] 局数 {classification['sessionsTotal']}："
        f"严格可重放 {classification['strictReplayable']}，"
        f"仅计数域 {classification['countDomainReplayable']}，"
        f"不可 {classification['notReplayable']}；"
        f"阻断字段 {len(blocking_fields)} 类"
    )
    for row in blocking_fields[:10]:
        print(f"  - {row['field']}: {row['sessions']} 局 / {row['hits']} 次")
    print(f"[corpus-classify] 报告: {rel(out_path, root)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
