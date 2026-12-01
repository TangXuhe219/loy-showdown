#!/usr/bin/env python3
"""计数域对拍（ADR-434）：引擎段数 vs 协议段数，只对 count_domain_ok 回合。

## 这是什么

第一道**有判定资格**的引擎 vs 协议对拍。只比段数（不比伤害值）：
- 引擎侧：`bundle_replay_probe.count_domain_rows[].engine_hit_count`（主伤害事件 hit_count）；
- 协议侧：`docs/proofs/observations/casts.jsonl` 的 `targets[].hit_count`（damage 行条数）；
- 只统计 `count_domain_ok == true` 的回合——其余回合引擎输出没有判定资格（§5.7 闸）。

子进程只调用仓库内 `core/target/{debug,release}/` 下已构建的固定探针名（白名单），
argv 恒为常量，不拼 shell；语料路径以数据形式经 stdin 传入。

## 用法

```
python -I tools/proofs/count_domain_compare.py
```
"""

from __future__ import annotations

import collections
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATASET = ROOT / "docs" / "collab" / "damage_dataset_20261130"
CASTS = ROOT / "docs" / "proofs" / "observations" / "casts.jsonl"
ALIAS = ROOT / "assets" / "seed_data" / "skill_id_alias.json"
TARGET = (ROOT / "core" / "target").resolve()
PROBE_NAMES = (
    "replay_facts_probe",
    "engine_replay_probe",
    "bundle_replay_probe",
    "perform_et_probe",
)
COUNTER_PREFIX = "应对！"


def load_variant_base_names() -> dict[int, str]:
    """变体 id → 基础技能名（alias policy ④：显示按游戏原名，归属归一到基础技能）。

    探针把变体施放映射到基础技能（引擎侧动作/段数都是基础名），协议侧 casts.jsonl
    的 skill_name 对变体 id 是 None（skills.json 只有基础行）——不归一就 64 次施放
    匹配不上（未入分母，漏覆盖）。
    """
    data = json.loads(ALIAS.read_text(encoding="utf-8"))
    aliases = data.get("aliases") or {}
    pairs = data.get("counterPairs") or {}
    # 基础名双源：alias 回填表 + skills.json（基础技多在种子库，alias 只补表外 id）。
    for row in json.loads((ROOT / "assets" / "seed_data" / "skills.json").read_text(encoding="utf-8")).get("skills") or []:
        if row.get("id") is not None and row.get("name"):
            aliases.setdefault(str(row["id"]), row["name"])
    by_name: dict[str, list[int]] = {}
    for sid, name in aliases.items():
        if isinstance(name, str):
            by_name.setdefault(name, []).append(int(sid))
    out: dict[int, str] = {}
    for variant, base in pairs.items():
        variant, base = int(variant), int(base)
        name = aliases.get(str(base))
        if isinstance(name, str) and not name.startswith(COUNTER_PREFIX):
            out[variant] = name
    # counterPairs 缺配对的变体：名字路由（「应对！X」→ X，若 X 在别名表唯一）。
    for sid, name in aliases.items():
        sid = int(sid)
        if sid in out or not isinstance(name, str) or not name.startswith(COUNTER_PREFIX):
            continue
        base_name = name[len(COUNTER_PREFIX):]
        hits = by_name.get(base_name) or []
        if len(hits) == 1:
            out[sid] = base_name
    return out


def find_probe(name: str) -> Path:
    """只认仓库内已构建的探针（名字走白名单，路径 resolve 后必须仍在 core/target 内）。"""
    if name not in PROBE_NAMES:
        raise SystemExit(f"非白名单探针名: {name}")
    for profile in ("release", "debug"):
        for cand in (TARGET / profile / f"{name}.exe", TARGET / profile / name):
            resolved = cand.resolve()
            if resolved.is_file() and resolved.is_relative_to(TARGET):
                return resolved
    raise SystemExit(f"找不到探针 {name}（先 cargo build -p boundary-common）")


def run_probe(binary: Path, request: dict) -> dict:
    proc = subprocess.run(
        [str(binary)],
        input=json.dumps(request, ensure_ascii=False).encode("utf-8"),
        capture_output=True,
        timeout=300,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"{binary.name} rc={proc.returncode}: {proc.stderr.decode('utf-8', 'replace')[:300]}")
    return json.loads(proc.stdout.decode("utf-8"))


def corpus_dir(source: str) -> Path | None:
    for cand in (ROOT / "_tmp_corpus" / source, ROOT / "_tmp_corpus" / "android_battles" / source):
        if (cand / "frames.jsonl").is_file():
            return cand
    return None


def main() -> int:
    facts_bin = find_probe("replay_facts_probe")
    engine_bin = find_probe("engine_replay_probe")
    bundle_bin = find_probe("bundle_replay_probe")
    session_map = json.loads((DATASET / "_gen" / "session_map.json").read_text(encoding="utf-8"))
    # 变体 id → 基础名（协议侧归一，与探针同口径）。
    variant_base = load_variant_base_names()

    # 协议侧：session → turn → [(actor_cluster, skill, hit_count)]
    proto: dict[str, dict[int, list[tuple]]] = collections.defaultdict(lambda: collections.defaultdict(list))
    for line in CASTS.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        record = json.loads(line)
        for target in record["targets"]:
            proto[record["session"]][record["turn"] or 0].append((record["actor"], record["skill"], target["hit_count"], record.get("skill_name")))

    match = miss = no_proto = no_side_cast = 0
    rows: list[dict] = []
    tmp = ROOT / "_tmp_cnt.json"
    for source, session in session_map.items():
        path = corpus_dir(source)
        if path is None:
            continue
        facts = json.dumps(run_probe(facts_bin, {"mode": "corpus", "path": str(path)})["facts"], ensure_ascii=False)
        run_probe(engine_bin, {"mode": "corpus", "path": str(path), "facts": facts, "anchor": "start", "bundle_out": str(tmp)})
        bundle_bin_path = bundle_bin  # 显式：仅白名单探针
        # watch_status=true 才会采集引擎事件（Damage.hit_count 在事件流里）。
        # anchor=each_turn：每回合初把 HP / 在场 / 阵亡锚回协议观测——这三样是**输入**
        # （authority_split A 档：协议覆盖），不是被判定对象。anchor=start 时伤害未注入
        # 会让 HP 漂移，按自身 HP 判定的段数（撕咬 <50% +2、嫁祸每 25% +2）就会出现
        # 「协议 5 段 / 引擎 3 段」的假不一致（s059 T20：协议 HP 36%，引擎 64%）。
        out = run_probe(bundle_bin_path, {"bundle": str(tmp), "watch_status": True, "anchor": "each_turn"})
        eligible = set(out["verdict_gate"]["count_domain"]["eligible_turn_numbers"])
        # 侧别单源 = bundle 里 PetSeed.cluster（探针按回合帧的 my_on_field 判我方）；
        # **禁止**用「簇号高位/低位 = 敌/我」推断——ADR-409 实证每局不固定（s013 我方落在高位段）。
        bundle = json.loads(tmp.read_text(encoding="utf-8"))
        cluster_side: dict[int, int] = {}
        for side_idx, seed in enumerate(bundle.get("sides", [])):
            for pet in seed.get("pets", []):
                if pet.get("cluster") is not None:
                    cluster_side[int(pet["cluster"])] = side_idx
        # 改用引擎的段数分解（explain_hit_count 的 total），按 (turn, side, skill) 精确匹配协议施放。
        # 旧法「该侧 max(hit_count)」在同侧同回合多次施放时会把别的技能段数算错
        # （s031 T17 折射 1 段 + 虫群过境 2 段 ⇒ 假 2→1）。
        skill_names = {}
        for row in out["hit_explanations"]:
            turn, side = row["turn"], row["side"]
            if turn not in eligible:
                continue
            name = row["skillName"]
            cands = [p for p in proto.get(session, {}).get(turn, [])
                     if cluster_side.get(p[0] if p[0] is not None else -1) == side]
            if not cands:
                no_side_cast += 1
                continue
            # 协议侧按技能对上：非聚能按 skill_name（提取器给出）；聚能是通用充能技
            # （协议 id 7000010 / 7000030，提取器不认识 ⇒ name=None），按 id 集合对。
            # 变体施放（「应对！X」，skill_name=None）按 counterPairs/名字归一到基础名
            # ——与探针同口径（对拍两侧必须同一种归一，否则变体施放静默漏出分母）。
            CHARGE = {7000010, 7000030}
            if name == "聚能":
                named = [c for c in cands if c[1] in CHARGE]
            else:
                named = [
                    c for c in cands
                    if c[3] == name or (c[3] is None and variant_base.get(c[1]) == name)
                ]
            if not named:
                no_proto += 1
                if no_proto <= 5:
                    print(f"  [unmatched] {session} T{turn} side{side} engine={name} | cands={[(c[1], c[2]) for c in cands]}")
                continue
            proto_hits = max(c[2] for c in named)
            engine_hits = row["total"]
            ok = engine_hits == proto_hits
            match += ok
            miss += not ok
            rows.append({"session": session, "turn": turn, "side": side, "engine": engine_hits, "proto": proto_hits,
                         "skill": named[0][1], "skill_name": name, "ok": ok,
                         "channels": {k: row[k] for k in ("isCombo","tableMaxHits","traitHook","hitCountBuff","hitCountDouble","dice","skillConditional","skillOverride") if k in row}})
    if tmp.exists():
        tmp.unlink()
    total = match + miss
    rate = f" = {match / total * 100:.1f}%" if total else ""
    print(f"count_domain 对拍：有资格且可比 {total} 回合 | 段数一致 {match} | 不一致 {miss}{rate}")
    print(f"（有资格但协议侧该侧无施放：{no_side_cast}；有施放但名字对不上：{no_proto}）")
    by_miss = collections.Counter((r["skill"], r["engine"], r["proto"]) for r in rows if not r["ok"])
    print("不一致 top（skill, engine→proto）:")
    for (skill, engine, proto_), n in by_miss.most_common(15):
        print(f"  skill={skill}  {engine}→{proto_}  ×{n}")
    out_path = ROOT / "docs" / "proofs" / "observations" / "count_domain_compare.jsonl"
    with out_path.open("w", encoding="utf-8", newline="\n") as handle:
        for r in rows:
            handle.write(json.dumps(r, ensure_ascii=False) + "\n")
    print(f"明细 → {out_path.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
