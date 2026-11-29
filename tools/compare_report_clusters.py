#!/usr/bin/env python3
"""报错簇跨时间窗对比（ADR-172 P1 · 修完验证签名归零）。

输入 = 两次 `tools/assistant_mechanism_audit.py --json-out` 的聚类结果（before / after）。

输出：
- **resolved**：before 有、after 没有 ⇒ 修复已生效（或该场景不再出现）；
- **awaiting_rollout**：after 仍有该签名，但命中版本全部 < `--fixed-version` ⇒ 用户还没升级；
- **persisting**：after 仍有，且命中版本 ≥ `--fixed-version` ⇒ 修复未生效/未覆盖；
- **new**：after 新增的签名 ⇒ 新问题或新机制暴露。

用法：
    python tools/compare_report_clusters.py \
        --before reports/20261019/clusters.json \
        --after  reports/20261020/clusters.json \
        --fixed-version 1.0.19

    # 只看仍未修好的
    python tools/compare_report_clusters.py ... --only-persisting
"""

from __future__ import annotations

import argparse
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

STAGE_LABEL = {
    "action": "1 动作真值",
    "state": "2 状态真值",
    "mechanism": "3 机制",
    "formula": "4 伤害公式",
    "panel": "5 面板推断",
}


def load_clusters(path: Path) -> list[dict[str, Any]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    rows = data.get("clusters") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        raise SystemExit(f"{path} 不是 audit --json-out 产物（缺 clusters 数组）")
    out: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        stage = row.get("stage")
        sig = row.get("signature")
        if isinstance(stage, str) and isinstance(sig, str):
            out.append(row)
    return out


def version_key(raw: str) -> tuple:
    text = str(raw or "").strip().lstrip("vV")
    parts = re.split(r"[.+-]", text)
    key: list[Any] = []
    for part in parts:
        if part.isdigit():
            key.append(int(part))
        else:
            key.append(part)
    return tuple(key)


def all_versions_below(versions: list[Any], fixed: str | None) -> bool:
    if not fixed or not versions:
        return False
    fk = version_key(fixed)
    for v in versions:
        if not isinstance(v, str) or not v or v == "-":
            return False
        try:
            if version_key(v) >= fk:
                return False
        except TypeError:
            # 类型不可比（数字 vs 字符串）→ 保守视为不满足，不误报 awaiting。
            return False
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="报错簇跨时间窗对比（ADR-172 P1）")
    parser.add_argument("--before", type=Path, required=True, help="修复前 clusters.json")
    parser.add_argument("--after", type=Path, required=True, help="修复后 clusters.json")
    parser.add_argument("--fixed-version", default=None, help="修复版本（如 1.0.19）")
    parser.add_argument("--only-persisting", action="store_true", help="只输出 persisting/awaiting")
    parser.add_argument("--json-out", type=Path, help="机器可读对比结果")
    args = parser.parse_args()

    before = {(c["stage"], c["signature"]): c for c in load_clusters(args.before)}
    after = {(c["stage"], c["signature"]): c for c in load_clusters(args.after)}

    resolved = [before[k] for k in sorted(before.keys() - after.keys())]
    new = [after[k] for k in sorted(after.keys() - before.keys())]
    persisting: list[dict[str, Any]] = []
    awaiting: list[dict[str, Any]] = []
    for key in sorted(before.keys() & after.keys()):
        b, a = before[key], after[key]
        merged = {
            **a,
            "beforeReportCount": b.get("reportCount"),
            "afterReportCount": a.get("reportCount"),
            "beforeUserCount": b.get("userCount"),
            "afterUserCount": a.get("userCount"),
        }
        if all_versions_below(list(a.get("versions") or []), args.fixed_version):
            awaiting.append(merged)
        else:
            persisting.append(merged)

    if not args.only_persisting:
        print(f"\n## resolved（已消失）{len(resolved)}")
        for c in resolved:
            print(f"- [{STAGE_LABEL.get(c['stage'], c['stage'])}] {c['signature']}（before {c.get('reportCount')} 份）")

    print(f"\n## awaiting_rollout（新版本还没覆盖）{len(awaiting)}")
    for c in awaiting:
        print(
            f"- [{STAGE_LABEL.get(c['stage'], c['stage'])}] {c['signature']}："
            f"after {c.get('afterReportCount')} 份 / 版本 {','.join(c.get('versions') or [])}"
        )

    print(f"\n## persisting（修复未生效）{len(persisting)}")
    for c in persisting:
        print(
            f"- [{STAGE_LABEL.get(c['stage'], c['stage'])}] {c['signature']}："
            f"{c.get('beforeReportCount')} → {c.get('afterReportCount')} 份 / "
            f"用户 {c.get('beforeUserCount')} → {c.get('afterUserCount')} / "
            f"版本 {','.join(c.get('versions') or [])}"
        )

    if not args.only_persisting:
        print(f"\n## new（新增）{len(new)}")
        for c in new:
            print(
                f"- [{STAGE_LABEL.get(c['stage'], c['stage'])}] {c['signature']}："
                f"{c.get('reportCount')} 份 / 版本 {','.join(c.get('versions') or [])}"
            )

    print(
        f"\n[summary] before {len(before)} 簇 / after {len(after)} 簇："
        f"resolved {len(resolved)} / awaiting {len(awaiting)} / persisting {len(persisting)} / new {len(new)}"
    )

    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(
            json.dumps(
                {
                    "generatedAt": datetime.now(timezone.utc).isoformat(),
                    "before": str(args.before),
                    "after": str(args.after),
                    "fixedVersion": args.fixed_version,
                    "resolved": resolved,
                    "awaitingRollout": awaiting,
                    "persisting": persisting,
                    "new": new,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
        print(f"已写出：{args.json_out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
