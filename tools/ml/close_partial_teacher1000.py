# -*- coding: utf-8 -*-
"""ADR-184 v2 1000 局 teacher 批 · partial 收口脚本（2026-10-29）。

批于 2026-10-29 01:54 被硬杀：shard2/3 各 250 局完成，shard0 199/250、
shard1 247/250 —— 946/1000。批启动源码树（rule_hash=834cfd0c）在 git
任何提交中不可复现（暴力扫描验证）⇒ 续跑必混纪元，按 495/500 partial
先例做 946 局单纪元收口：备份半局尾巴 → journal 锚点截断 → 分片序拼接
→ G4 全批聚合 → manifest 重建（关键字段取自标签行内嵌溯源，非编造）。
"""
import json
import re
from pathlib import Path

# 路径守卫：白名单文件名 + 目录包含校验，所有文件访问统一经 safe_path
BASE = Path(r"D:\VScodeWorkspace\loy_showdown\tools\ml\training_data").resolve()
D = (BASE / "adr184_v2_teacher1000_20261026").resolve()
assert BASE in D.parents, f"输出目录越界: {D}"
_NAME_OK = re.compile(
    r"^shard\d+\.(labels|filters)\.jsonl$"
    r"|^shard\d+\.(labels|filters)\.killedtail\.bak$"
    r"|^shard\d+\.journal\.jsonl$"
    r"|^teacher_labels\.jsonl$|^filtered_samples\.jsonl$"
)

def safe_path(name: str) -> Path:
    assert _NAME_OK.match(name), f"非法文件名: {name!r}"
    p = (D / name).resolve()
    assert D in p.parents, f"路径越界: {p}"
    return p

THREADS = 4

# ── 1. journal 聚合 + 锚点截断（备份半局尾巴）─────────────────────────
# journal 计数口径：captured/kept/filtered 为**累计值**（逐行单调递增），
# 末行即分片总计——gi 序列即逐局条目。
shards = []
for t in range(THREADS):
    lines = [json.loads(x) for x in safe_path(f"shard{t}.journal.jsonl").read_text(encoding="utf-8").splitlines() if x.strip()]
    last = lines[-1]
    agg = {
        "shard": t,
        "games_done": len(lines),
        "captured": last["captured"],
        "kept": last["kept"],
        "filtered": last["filtered"],
        "labels_bytes": last["labels_bytes"],
        "filters_bytes": last["filters_bytes"],
    }
    for kind in ("labels", "filters"):
        p = safe_path(f"shard{t}.{kind}.jsonl")
        anchor = agg[f"{kind}_bytes"]
        size = p.stat().st_size
        if size > anchor:
            safe_path(f"shard{t}.{kind}.killedtail.bak").write_bytes(p.read_bytes())
            data = p.read_bytes()[:anchor]
            assert len(data) == anchor
            p.write_bytes(data)
            print(f"[截断] shard{t}.{kind}: {size} → {anchor}（备份 .killedtail.bak）")
    shards.append(agg)

# ── 2. 分片序拼接（与 merge_shard_outputs 逐字节同口径）───────────────
labels_out = bytearray()
filters_out = bytearray()
for t in range(THREADS):
    lp = safe_path(f"shard{t}.labels.jsonl")
    fp = safe_path(f"shard{t}.filters.jsonl")
    if lp.exists():
        labels_out += lp.read_bytes()
    if fp.exists():
        filters_out += fp.read_bytes()
safe_path("teacher_labels.jsonl").write_bytes(bytes(labels_out))
safe_path("filtered_samples.jsonl").write_bytes(bytes(filters_out))

# ── 3. 行级校验 + G4 全批聚合 + 溯源取证 ──────────────────────────────
n_rows = dual_n = 0
dual_sum = dual_max = 0.0
prov = {}
for line in safe_path("teacher_labels.jsonl").read_text(encoding="utf-8").splitlines():
    if not line.strip():
        continue
    n_rows += 1
    row = json.loads(line)
    gap = (row.get("quality") or {}).get("dual_arm_gap")
    if gap is not None:
        dual_n += 1
        dual_sum += gap
        dual_max = max(dual_max, gap)
    if not prov:
        prov = {k: row.get(k) for k in (
            "schema_version", "engine_git_sha", "engine_rule_hash", "rule_table_hash",
            "evaluator_version", "encoder_version", "action_slot_count", "source")}

kept_sum = sum(s["kept"] for s in shards)
assert n_rows == kept_sum, f"行数校验失败：合并 {n_rows} 行 ≠ journal kept 合计 {kept_sum}"
print(f"[校验] 合并 {n_rows} 行 == journal kept 合计 ✓")

# ── 4. manifest 重建（关键字段取自行内溯源）───────────────────────────
header = json.loads((D / "batch_header.json").read_text(encoding="utf-8"))
manifest = {
    "batch_id": header["batch_id"],
    "schema_version": prov["schema_version"],
    "seed": header["seed"],
    "games": header["games"],
    "threads": header["threads"],
    "capture_stride": header["capture_stride"],
    "label_sides": header["label_sides"],
    "source": prov["source"],
    "ratio_real_selfplay": "0:100",
    "engine_git_sha": prov["engine_git_sha"],
    "engine_rule_hash": prov["engine_rule_hash"],
    "rule_table_hash": prov["rule_table_hash"],
    "evaluator_version": prov["evaluator_version"],
    "encoder_version": prov["encoder_version"],
    "feature_dim": 3008,
    "action_slot_count": prov["action_slot_count"],
    "embedding": "type_placeholder",
    "features_mode": header["features_mode"],
    "filter_policy": "none",
    "g5_prime": {
        "note": "partial 收口：dual_arm_gap 为全批行聚合（优于原『本进程区间』口径）；kl_stability 逐行保留",
        "dual_arm_permille": 20,
        "dual_arm_sampled": dual_n,
        "dual_arm_mean": (dual_sum / dual_n) if dual_n else None,
        "dual_arm_max": dual_max if dual_n else None,
    },
    "resume": {
        "shard_files": True,
        "shard_files_pattern": "shard{t}.labels.jsonl + shard{t}.filters.jsonl + shard{t}.journal.jsonl",
        "note": "分片文件保留供审计；本批已 partial 收口，禁止续跑（源码态不可复现，续跑即混纪元）",
    },
    "shards": shards,
    "config": {
        "rollout_turns": 20,
        "top_k": 3,
        "note": "partial 收口重建：可证据字段取自标签行（max_depth/top_k）；预算旗标未见于产物，取默认口径",
    },
    "counts": {
        "captured_decision_points": sum(s["captured"] for s in shards),
        "samples_kept": kept_sum,
        "filter_rows": sum(s["filtered"] for s in shards),
    },
    "partial_closure": {
        "closed_at": "2026-10-29T20:30+08:00",
        "reason": "批进程 2026-10-29 01:54 被硬杀（日志止于局中心跳、无错误行；杀因未明）",
        "games_planned": header["games"],
        "games_completed": sum(s["games_done"] for s in shards),
        "missing": {"shard0": 250 - shards[0]["games_done"], "shard1": 250 - shards[1]["games_done"]},
        "why_not_resume": "批启动源码 = git 459d895e4 + 未提交工作区改动（rule_hash 834cfd0c）；该树态在 "
                          "git 全部提交中不可复现（2026-10-29 暴力扫描验证），续跑必产生混指纹批 ⇒ 按 "
                          "495/500 partial 先例收口；946 局为单一 834cfd0c 纪元完整数据",
        "merge": "锚点截断 + 分片序拼接，与 merge_shard_outputs 逐字节同口径；行数 == journal kept 合计校验通过",
        "manifest_fields_source": "引擎指纹/版本串取自标签行内嵌溯源（非编造）；embedding/config 部分字段按默认口径推断",
    },
}
(D / "teacher_labels_manifest.json").write_text(
    json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
print("[manifest] teacher_labels_manifest.json 写出 ✓")
print(json.dumps({k: manifest[k] for k in ("batch_id", "engine_rule_hash", "counts")},
                 ensure_ascii=False, indent=1))
