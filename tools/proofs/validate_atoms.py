#!/usr/bin/env python3
"""校验效果原子表与组合（ADR-434 批 G）。

## 检查项

1. schema / 唯一 id / 非空 source_anchor；
2. 原子 `kind`、`phase` 在白名单内；
3. 组合引用的原子必须存在；组合按 phase 顺序单调（结算顺序的静态约束）；
4. `verdict` 在白名单内；`verdict_ref` 若给出，必须是 `docs/proofs/specs/` 里的证明 id。

## 用法

```bash
python -I tools/proofs/validate_atoms.py
```

退出码：0 = 通过；1 = 有错（逐条打印）。
"""

from __future__ import annotations

import argparse
import glob
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ATOMS = ROOT / "docs" / "proofs" / "atoms" / "atoms.json"
COMPOSITIONS = ROOT / "docs" / "proofs" / "atoms" / "compositions.json"
SPECS = ROOT / "docs" / "proofs" / "specs"

KINDS = {
    "hit_count",
    "hit_count_delta",
    "status_add",
    "status_convert",
    "counter",
    "granularity",
    "order",
    "active_trigger",
}
TRIGGERS = {
    "on_cast",
    "on_skill",
    "on_hit",
    "turn_end",
    "passive_tick",
    "active_trigger",
    "n/a",
}
PHASES = [
    "skill_cast",
    "skill_effect",
    "status_apply",
    "after_damage",
    "turn_end",
    "counter",
]
VERDICTS = {"proved", "disproved", "inconclusive", "observed"}


def load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def proof_ids() -> set[str]:
    ids: set[str] = set()
    for path in sorted(glob.glob(str(SPECS / "*.json"))):
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        for proof in data.get("proofs") or []:
            ids.add(proof["id"])
    return ids


def main() -> int:
    parser = argparse.ArgumentParser(description="校验效果原子表与组合")
    parser.add_argument("--atoms", default=str(ATOMS))
    parser.add_argument("--compositions", default=str(COMPOSITIONS))
    args = parser.parse_args()

    errors: list[str] = []
    atoms_doc = load(Path(args.atoms))
    comps_doc = load(Path(args.compositions))
    if atoms_doc.get("schema") != "effect_atoms/v1":
        errors.append("atoms schema 必须是 effect_atoms/v1")
    if comps_doc.get("schema") != "effect_compositions/v1":
        errors.append("compositions schema 必须是 effect_compositions/v1")

    atoms: dict[str, dict] = {}
    for atom in atoms_doc.get("atoms") or []:
        atom_id = atom.get("id")
        if not atom_id:
            errors.append("原子缺 id")
            continue
        if atom_id in atoms:
            errors.append(f"原子 id 重复: {atom_id}")
        atoms[atom_id] = atom
        if atom.get("kind") not in KINDS:
            errors.append(f"{atom_id}: kind 非法 {atom.get('kind')}")
        if atom.get("trigger") not in TRIGGERS:
            errors.append(f"{atom_id}: trigger 非法 {atom.get('trigger')}")
        if atom.get("phase") not in PHASES:
            errors.append(f"{atom_id}: phase 非法 {atom.get('phase')}")
        if not atom.get("source_anchor"):
            errors.append(f"{atom_id}: 缺 source_anchor（证明层视图必须锚到引擎/表）")

    proofs = proof_ids()
    comp_ids: set[str] = set()
    for comp in comps_doc.get("compositions") or []:
        comp_id = comp.get("id")
        if not comp_id:
            errors.append("组合缺 id")
            continue
        if comp_id in comp_ids:
            errors.append(f"组合 id 重复: {comp_id}")
        comp_ids.add(comp_id)
        if comp.get("verdict") not in VERDICTS:
            errors.append(f"{comp_id}: verdict 非法 {comp.get('verdict')}")
        ref = comp.get("verdict_ref")
        if ref and ref not in proofs:
            errors.append(f"{comp_id}: verdict_ref {ref} 不在 proofs/specs")
        if not comp.get("source_anchor"):
            errors.append(f"{comp_id}: 缺 source_anchor")
        last_phase = -1
        for item in comp.get("atoms") or []:
            atom_id = item.get("atom")
            if atom_id not in atoms:
                errors.append(f"{comp_id}: 引用未知原子 {atom_id}")
                continue
            phase = atoms[atom_id]["phase"]
            index = PHASES.index(phase)
            if index < last_phase:
                errors.append(f"{comp_id}: 原子顺序与 phase 逆序（{atom_id}）")
            last_phase = index

    if errors:
        print(f"FAIL 原子/组合校验 {len(errors)} 条：", file=sys.stderr)
        for error in errors:
            print(f"  - {error}", file=sys.stderr)
        return 1
    print(
        f"OK 原子 {len(atoms)} 个 / 组合 {len(comp_ids)} 个；"
        f"证明 id {len(proofs)} 个"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
