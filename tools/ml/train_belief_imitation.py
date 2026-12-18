#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""信念特征模仿训练冒烟（ADR-503 · 双视角语料 → 下一训练周期数据/特征/评估）。

## 当前实际实现效果
读取 `build_belief_imitation_samples.py` 产出的 `belief_imitation_sample/v1` JSONL，
只做**技能主决策**（`label_skill_id` ∈ 己方技能栏）的 masked 多分类：

- **词表/缩放只从训练切分拟合**（ADM-479 D2 的 `human_clone_split_v1`）：conf/技能
  词表、信念动态列均只读 `split == "train"` 行；held-out 行中未见过的标签/技能不
  参与评估（计数 `skipped_unseen_label` / `skipped_no_candidates`），不静默改题。
- **对照臂**（同 seed、共享基座初始化、同 batch 顺序）：
  - 初始化共享：embedding / fc2 / out 按固定生成器逐值同源；fc1 的 base 输入列
    （emb+数值+两个技能 multi-hot）逐值同源、信念附加列**零初始化**、偏置同源
    ⇒ 臂间差异仅来自「特征列是否启用/其对应 fc1 附加列」（见 `_Net._init_shared`）；
  - `base`：观测口径基础特征（己方 conf/team/技能栏 + 己方数值 10 维 + 对手观测
    active conf/等级/HP/能量 + 对手已揭示技能 multi-hot；不含对侧隐藏 f14）；
  - `base+belief_dynamic`：base + 训练切分动态信念列（`belief_features` 编码
    `[scaled_value, mask]`；只列训练切分上至少 2 个不同取值且至少一行已知的键）；
  - `base+belief_all`：base + catalog 全部 131 键 × 2 列（诊断对照，不裁列）。
- **指标**：held-out 逐样本 masked top1 / top5（候选 = 该行己方技能栏 ∩ 训练词表），
  附栏内均匀随机与训练频率先验基线；与 `base` 的配对比较给 McNemar 精确双侧 p 与
  按局聚类 bootstrap 95% CI（`--bootstrap` 次，确定性 seed）。
- **确定性**：CPU 单线程 + 固定 seed；同一输入重复运行报告（去时间戳后）逐字节一致。
- 仅内部实验性训练冒烟（ADR-479 授权口径）；不产出/发布权重。

用法（仓库根）：
    python -I tools/ml/train_belief_imitation.py \
        --samples <belief_imitation_samples.jsonl> \
        --report <belief_imitation_smoke_report.json> \
        [--markdown <belief_imitation_smoke_report.md>]
    python -I tools/ml/train_belief_imitation.py --selftest

退出码：0 成功；2 输入/环境错误（空输入、schema/维度/非有限数值等显式失败）。
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import belief_features as bf  # noqa: E402

try:
    import torch
    import torch.nn as nn
except ImportError as exc:  # pragma: no cover - 环境缺依赖时显式报错
    print(f"需要 torch：{exc}", file=sys.stderr)
    raise SystemExit(2) from exc

SAMPLE_SCHEMA = "belief_imitation_sample/v1"
REPORT_SCHEMA = "belief_imitation_smoke/v1"
ARMS = ("base", "base+belief_dynamic", "base+belief_all")
DEFAULT_EPOCHS = 8
DEFAULT_LR = 1e-3
DEFAULT_BATCH = 256
DEFAULT_SEED = 0
DEFAULT_BOOTSTRAP = 2000


def _die(msg: str) -> None:
    print(msg, file=sys.stderr)
    raise SystemExit(2)


def load_rows(path: Path) -> list[dict]:
    rows: list[dict] = []
    with path.open(encoding="utf-8") as f:
        for i, line in enumerate(f, 1):
            if not line.strip():
                continue
            row = json.loads(line)
            if row.get("schema") != SAMPLE_SCHEMA:
                _die(f"{path}:{i} schema 非法: {row.get('schema')}")
            numeric = row.get("numeric")
            if not isinstance(numeric, list) or len(numeric) != 10:
                _die(f"{path}:{i} numeric 维度非法")
            if any(isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(float(x))
                   for x in numeric):
                _die(f"{path}:{i} numeric 含非有限数值")
            known = row.get("belief_known")
            if not isinstance(known, dict):
                _die(f"{path}:{i} belief_known 非对象")
            for k, v in known.items():
                if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(float(v)):
                    _die(f"{path}:{i} belief_known[{k}] 非有限数值")
            if not isinstance(row.get("label_skill_id"), int) or isinstance(row.get("label_skill_id"), bool):
                _die(f"{path}:{i} label_skill_id 非整数")
            rows.append(row)
    if not rows:
        _die("输入样本为空")
    return rows


def build_vocabs(train_rows: list[dict]) -> tuple[dict[int, int], dict[int, int]]:
    skill_ids = sorted(
        {r["label_skill_id"] for r in train_rows}
        | {s for r in train_rows for s in r.get("my_skill_ids") or []}
        | {s for r in train_rows for s in r.get("opp_revealed_skill_ids") or []}
    )
    conf_ids = sorted(
        {r["my_conf_id"] for r in train_rows}
        | {r["opp_conf_id"] for r in train_rows}
        | {c for r in train_rows for c in r.get("team_conf_ids") or []}
    )
    return {s: i for i, s in enumerate(skill_ids)}, {c: i + 1 for i, c in enumerate(conf_ids)}


class _Net(nn.Module):
    """三臂共享基座初始化的小 MLP（`belief_dim=0` 即 base 臂）。

    初始化不依赖 belief_dim：embedding / fc2 / out 用固定 tag 的独立生成器（形状同源
    逐值一致）；fc1 的 base 输入列（emb 48 + numeric 10 + my_mh + opp_mh）用独立生成器
    初始化后拷贝，信念附加列置零、偏置同源。⇒ 同 seed 下三臂唯一差异是启用哪些特征列
    （以及对应的 fc1 附加列是否参与训练）。
    """

    def __init__(self, conf_vocab: int, n_skills: int, belief_dim: int, seed: int):
        super().__init__()
        self.conf = nn.Embedding(conf_vocab + 1, 16, padding_idx=0)
        self.base_in = 16 * 3 + 10 + n_skills * 2
        in_dim = self.base_in + belief_dim
        self.fc1 = nn.Linear(in_dim, 256)
        self.fc2 = nn.Linear(256, 256)
        self.out = nn.Linear(256, n_skills)
        self._init_shared(seed)

    def _init_shared(self, seed: int) -> None:
        def gen(tag: int) -> torch.Generator:
            return torch.Generator().manual_seed((seed + 1) * 1_000_003 + tag)

        with torch.no_grad():
            g = gen(1)
            self.conf.weight.normal_(0.0, 1.0, generator=g)
            if self.conf.padding_idx is not None:
                self.conf.weight[self.conf.padding_idx].zero_()
            for module, tag in ((self.fc2, 2), (self.out, 3)):
                gg = gen(tag)
                bound = 1.0 / math.sqrt(module.weight.size(1))
                module.weight.uniform_(-bound, bound, generator=gg)
                module.bias.uniform_(-bound, bound, generator=gg)
            g1 = gen(4)
            bound = 1.0 / math.sqrt(self.base_in)
            base_w = torch.empty(256, self.base_in).uniform_(-bound, bound, generator=g1)
            bias = torch.empty(256).uniform_(-bound, bound, generator=g1)
            self.fc1.weight.zero_()
            self.fc1.weight[:, :self.base_in].copy_(base_w)
            self.fc1.bias.copy_(bias)

    def forward(self, my_conf, opp_conf, team, numeric, my_mh, opp_mh, belief):
        e = torch.cat([self.conf(my_conf), self.conf(opp_conf), self.conf(team).mean(dim=1)], dim=1)
        h = torch.relu(self.fc1(torch.cat([e, numeric, my_mh, opp_mh, belief], dim=1)))
        h = torch.relu(self.fc2(h))
        return self.out(h)


def _encode(rows, skill_idx, conf_idx, dynamic_keys, all_keys):
    n = len(rows)
    C = len(skill_idx)
    numeric = torch.zeros((n, 10), dtype=torch.float32)
    team = torch.zeros((n, 6), dtype=torch.long)
    my_conf = torch.zeros(n, dtype=torch.long)
    opp_conf = torch.zeros(n, dtype=torch.long)
    my_mh = torch.zeros((n, C), dtype=torch.float32)
    opp_mh = torch.zeros((n, C), dtype=torch.float32)
    zero_dyn = [0.0] * (len(dynamic_keys) * 2)
    zero_all = [0.0] * (len(all_keys) * 2)
    bel_dyn = []
    bel_all = []
    labels = []
    cands = []
    skipped_unseen_label = 0
    skipped_no_candidates = 0
    for i, r in enumerate(rows):
        label = r["label_skill_id"]
        if label not in skill_idx:
            skipped_unseen_label += 1
            labels.append(-1)
            cands.append([])
            bel_dyn.append(list(zero_dyn))
            bel_all.append(list(zero_all))
            continue
        cand = sorted({skill_idx[s] for s in r.get("my_skill_ids") or [] if s in skill_idx})
        if not cand:
            skipped_no_candidates += 1
            labels.append(-1)
            cands.append([])
            bel_dyn.append(list(zero_dyn))
            bel_all.append(list(zero_all))
            continue
        numeric[i] = torch.tensor(r["numeric"], dtype=torch.float32)
        tids = [conf_idx.get(c, 0) for c in (r.get("team_conf_ids") or [])[:6]]
        team[i, :len(tids)] = torch.tensor(tids, dtype=torch.long) if tids else 0
        my_conf[i] = conf_idx.get(r["my_conf_id"], 0)
        opp_conf[i] = conf_idx.get(r["opp_conf_id"], 0)
        for s in r.get("my_skill_ids") or []:
            j = skill_idx.get(s)
            if j is not None:
                my_mh[i, j] = 1.0
        for s in r.get("opp_revealed_skill_ids") or []:
            j = skill_idx.get(s)
            if j is not None:
                opp_mh[i, j] = 1.0
        known = r.get("belief_known") or {}
        bel_dyn.append(bf.encode_belief_columns(known, dynamic_keys))
        bel_all.append(bf.encode_belief_columns(known, all_keys))
        labels.append(skill_idx[label])
        cands.append(cand)
    bel_dyn_t = torch.tensor(bel_dyn, dtype=torch.float32)
    bel_all_t = torch.tensor(bel_all, dtype=torch.float32)
    return {
        "numeric": numeric, "team": team, "my_conf": my_conf, "opp_conf": opp_conf,
        "my_mh": my_mh, "opp_mh": opp_mh, "belief_dyn": bel_dyn_t, "belief_all": bel_all_t,
        "labels": labels, "cands": cands,
        "skipped_unseen_label": skipped_unseen_label, "skipped_no_candidates": skipped_no_candidates,
    }


def _masked_logits(logits, cands):
    masked = torch.full_like(logits, float("-inf"))
    for i, cand in enumerate(cands):
        if cand:
            masked[i, cand] = logits[i, cand]
    return masked


def train_arm(arm: str, train_enc: dict, test_enc: dict, skill_idx: dict, conf_idx: dict,
              epochs: int, lr: float, batch_size: int, seed: int) -> dict:
    torch.set_num_threads(1)
    n_skills = len(skill_idx)
    belief_dim = {
        "base": 0,
        "base+belief_dynamic": train_enc["belief_dyn"].shape[1],
        "base+belief_all": train_enc["belief_all"].shape[1],
    }[arm]
    model = _Net(len(conf_idx), n_skills, belief_dim, seed)
    opt = torch.optim.Adam(model.parameters(), lr=lr)
    gen = torch.Generator().manual_seed(seed)
    train_idx = [i for i, cand in enumerate(train_enc["cands"]) if cand]
    n = len(train_idx)
    if arm == "base":
        bel_tr = torch.zeros((train_enc["numeric"].shape[0], 0))
        bel_te = torch.zeros((test_enc["numeric"].shape[0], 0))
    elif arm == "base+belief_dynamic":
        bel_tr = train_enc["belief_dyn"]
        bel_te = test_enc["belief_dyn"]
    else:
        bel_tr = train_enc["belief_all"]
        bel_te = test_enc["belief_all"]
    last_loss = None
    for _ in range(epochs):
        model.train()
        perm = torch.randperm(len(train_idx), generator=gen).tolist()
        total = 0.0
        for start in range(0, len(perm), batch_size):
            idx = [train_idx[j] for j in perm[start:start + batch_size]]
            opt.zero_grad()
            logits = model(
                train_enc["my_conf"][idx], train_enc["opp_conf"][idx], train_enc["team"][idx],
                train_enc["numeric"][idx], train_enc["my_mh"][idx], train_enc["opp_mh"][idx],
                bel_tr[idx],
            )
            masked = _masked_logits(logits, [train_enc["cands"][i] for i in idx])
            target = torch.tensor([train_enc["labels"][i] for i in idx], dtype=torch.long)
            loss = nn.functional.cross_entropy(masked, target)
            loss.backward()
            opt.step()
            total += float(loss.detach()) * len(idx)
        last_loss = total / max(n, 1)

    model.eval()
    eval_idx = [i for i, cand in enumerate(test_enc["cands"]) if cand]
    correct1: dict[int, bool] = {}
    correct5: dict[int, bool] = {}
    with torch.no_grad():
        logits = model(
            test_enc["my_conf"][eval_idx], test_enc["opp_conf"][eval_idx], test_enc["team"][eval_idx],
            test_enc["numeric"][eval_idx], test_enc["my_mh"][eval_idx], test_enc["opp_mh"][eval_idx],
            bel_te[eval_idx],
        )
        masked = _masked_logits(logits, [test_enc["cands"][i] for i in eval_idx])
        for row_pos, i in enumerate(eval_idx):
            row = masked[row_pos]
            target = test_enc["labels"][i]
            cand = test_enc["cands"][i]
            order = sorted(cand, key=lambda j: (-float(row[j]), j))
            correct1[i] = order[0] == target
            correct5[i] = target in order[:5]
    n_eval = len(eval_idx)
    return {
        "belief_dim": belief_dim,
        "n_train": n,
        "n_eval": n_eval,
        "train_loss_last_epoch": round(last_loss if last_loss is not None else 0.0, 6),
        "masked_top1": round(sum(correct1.values()) / max(n_eval, 1), 6),
        "masked_top5": round(sum(correct5.values()) / max(n_eval, 1), 6),
        "n_correct_top1": sum(correct1.values()),
        "n_correct_top5": sum(correct5.values()),
        "_correct1": correct1,
    }


def mcnemar_exact_p(a_only: int, b_only: int) -> float:
    """McNemar 精确双侧 p（二项分布配对不一致对）。"""
    n = a_only + b_only
    if n == 0:
        return 1.0
    k_max = min(a_only, b_only)
    tail = sum(math.exp(math.log(math.comb(n, k)) - n * math.log(2.0)) for k in range(k_max + 1))
    return min(1.0, 2.0 * tail)


def paired_bootstrap_delta(base_correct: dict, arm_correct: dict, eval_games: dict[int, str],
                           n_boot: int, seed: int) -> dict:
    """按局聚类 bootstrap：重抽 held-out 局，估计 top1 差（arm − base）95% CI。"""
    eval_idx = sorted(base_correct.keys())
    base_only = sum(1 for i in eval_idx if base_correct[i] and not arm_correct[i])
    arm_only = sum(1 for i in eval_idx if arm_correct[i] and not base_correct[i])
    both = sum(1 for i in eval_idx if base_correct[i] and arm_correct[i])
    neither = sum(1 for i in eval_idx if not base_correct[i] and not arm_correct[i])
    by_game: dict[str, list[int]] = defaultdict(list)
    for i in eval_idx:
        by_game[eval_games[i]].append(int(arm_correct[i]) - int(base_correct[i]))
    games = sorted(by_game.keys())
    # 确定性重抽样（LCG；同 seed 重放逐值一致；非安全用途）。
    state = (seed * 6364136223846793005 + 1442695040888963407) & 0xFFFFFFFFFFFFFFFF

    def next_below(n: int) -> int:
        nonlocal state
        state = (state * 6364136223846793005 + 1442695040888963407) & 0xFFFFFFFFFFFFFFFF
        return (state >> 33) % n

    deltas = []
    if games:
        for _ in range(n_boot):
            diffs = []
            for _ in range(len(games)):
                diffs.extend(by_game[games[next_below(len(games))]])
            deltas.append(sum(diffs) / max(len(diffs), 1))
    deltas.sort()
    n = len(eval_idx)

    def pct(q: float) -> float:
        if not deltas:
            return 0.0
        pos = (len(deltas) - 1) * q
        lo = int(math.floor(pos))
        hi = int(math.ceil(pos))
        if lo == hi:
            return deltas[lo]
        return deltas[lo] + (deltas[hi] - deltas[lo]) * (pos - lo)

    return {
        "n_eval": n,
        "base_only_correct": base_only,
        "arm_only_correct": arm_only,
        "both_correct": both,
        "neither_correct": neither,
        "mcnemar_exact_p": round(mcnemar_exact_p(base_only, arm_only), 6),
        "delta_top1_point": round(((arm_only - base_only) / n) if n else 0.0, 6),
        "bootstrap_n": n_boot,
        "bootstrap_seed": seed,
        "bootstrap_games": len(games),
        "delta_top1_ci95": [round(pct(0.025), 6), round(pct(0.975), 6)] if deltas else [0.0, 0.0],
    }


def evaluate_seed(rows: list[dict], epochs: int = DEFAULT_EPOCHS, lr: float = DEFAULT_LR,
                  batch_size: int = DEFAULT_BATCH, seed: int = DEFAULT_SEED,
                  bootstrap: int = DEFAULT_BOOTSTRAP) -> dict:
    train_rows = [r for r in rows if r["split"] == "train"]
    held_rows = [r for r in rows if r["split"] == "held_out"]
    if not train_rows or not held_rows:
        _die(f"切分缺失：train={len(train_rows)} held_out={len(held_rows)}")
    skill_idx, conf_idx = build_vocabs(train_rows)
    catalog_keys = bf.catalog_keys(bf.load_catalog())
    dynamic_keys = bf.dynamic_belief_keys(train_rows, catalog_keys)
    train_enc = _encode(train_rows, skill_idx, conf_idx, dynamic_keys, catalog_keys)
    test_enc = _encode(held_rows, skill_idx, conf_idx, dynamic_keys, catalog_keys)

    eval_idx = [i for i, cand in enumerate(test_enc["cands"]) if cand]
    eval_games = {i: held_rows[i]["game_uid"] for i in eval_idx}

    freq = Counter(r["label_skill_id"] for r in train_rows)
    rand1 = rand5 = freq1 = 0.0
    for i in eval_idx:
        cand = test_enc["cands"][i]
        k = min(5, len(cand))
        rand1 += 1.0 / len(cand)
        rand5 += k / len(cand)
        ids = [s for s, j in skill_idx.items() if j in set(cand)]
        # 频率先验：训练频率最高；平局取技能 id 最小（确定性）。
        best_id = min(ids, key=lambda s: (-freq.get(s, 0), s)) if ids else None
        best_j = skill_idx.get(best_id) if best_id is not None else None
        freq1 += 1.0 if best_j == test_enc["labels"][i] else 0.0
    n_eval = len(eval_idx)
    baselines = {
        "n_eval": n_eval,
        "random_in_bar_top1": round(rand1 / max(n_eval, 1), 6),
        "random_in_bar_top5": round(rand5 / max(n_eval, 1), 6),
        "freq_prior_top1": round(freq1 / max(n_eval, 1), 6),
    }

    arms_out = {}
    raw_correct = {}
    for arm in ARMS:
        result = train_arm(arm, train_enc, test_enc, skill_idx, conf_idx, epochs, lr, batch_size, seed)
        raw_correct[arm] = result.pop("_correct1")
        arms_out[arm] = result

    comparisons = {}
    for arm in ("base+belief_dynamic", "base+belief_all"):
        comparisons[f"{arm} vs base"] = paired_bootstrap_delta(
            raw_correct["base"], raw_correct[arm], eval_games, bootstrap, seed)

    report = {
        "schema": REPORT_SCHEMA,
        "feature_spec": bf.FEATURE_SPEC,
        "config": {
            "epochs": epochs,
            "lr": lr,
            "batch_size": batch_size,
            "seed": seed,
            "bootstrap": bootstrap,
            "device": "cpu",
            "torch_version": torch.__version__,
        },
        "dataset": {
            "rows_total": len(rows),
            "rows_train": len(train_rows),
            "rows_held_out": len(held_rows),
            "train_games": len({r["game_uid"] for r in train_rows}),
            "held_out_games": len({r["game_uid"] for r in held_rows}),
            "eval_rows": n_eval,
            "skipped_unseen_label": test_enc["skipped_unseen_label"],
            "skipped_no_candidates": test_enc["skipped_no_candidates"],
            "skill_vocab": len(skill_idx),
            "conf_vocab": len(conf_idx),
            "belief_keys_total": len(catalog_keys),
            "belief_dynamic_keys": dynamic_keys,
        },
        "baselines": baselines,
        "arms": arms_out,
        "comparisons": comparisons,
        "notes": [
            "候选集 = 该行己方技能栏 ∩ 训练切分技能词表；held-out 未见标签/空候选被跳过并计数。",
            "base 为观测口径特征（不含对侧隐藏 f14 面板）；信念特征按 belief_features 缩放+mask 编码。",
            "三臂共享基座初始化（emb/fc2/out 与 fc1 base 列逐值同源；信念附加列零初始化）与同 batch 顺序。",
            "配对比较：McNemar 精确双侧 p + 按局聚类 bootstrap 95% CI（确定性 seed）。",
        ],
    }
    return report


def evaluate(rows: list[dict], epochs: int = DEFAULT_EPOCHS, lr: float = DEFAULT_LR,
             batch_size: int = DEFAULT_BATCH, seed: int = DEFAULT_SEED,
             bootstrap: int = DEFAULT_BOOTSTRAP, seeds: list[int] | None = None) -> dict:
    """单 seed 评估；`seeds` 给多个时输出各 seed 结果与跨 seed 汇总。"""
    seed_list = list(seeds) if seeds else [seed]
    if len(seed_list) == 1:
        return evaluate_seed(rows, epochs, lr, batch_size, seed_list[0], bootstrap)
    per_seed = []
    for s in seed_list:
        rep = evaluate_seed(rows, epochs, lr, batch_size, s, bootstrap)
        per_seed.append({
            "seed": s,
            "arms": {k: {"masked_top1": v["masked_top1"], "masked_top5": v["masked_top5"]}
                     for k, v in rep["arms"].items()},
            "comparisons": rep["comparisons"],
        })
    primary = evaluate_seed(rows, epochs, lr, batch_size, seed_list[0], bootstrap)
    primary["config"]["seeds"] = seed_list
    primary["multi_seed"] = per_seed
    summary = {}
    for arm in ARMS:
        vals = [r["arms"][arm]["masked_top1"] for r in per_seed]
        summary[f"{arm} top1"] = {
            "mean": round(sum(vals) / len(vals), 6),
            "min": round(min(vals), 6),
            "max": round(max(vals), 6),
        }
    for name in ("base+belief_dynamic vs base", "base+belief_all vs base"):
        deltas = [r["comparisons"][name]["delta_top1_point"] for r in per_seed]
        summary[f"{name} delta_top1"] = {
            "mean": round(sum(deltas) / len(deltas), 6),
            "min": round(min(deltas), 6),
            "max": round(max(deltas), 6),
            "seeds": seed_list,
        }
    primary["multi_seed_summary"] = summary
    return primary


def render_markdown(report: dict) -> str:
    lines = [
        "# 信念特征模仿训练冒烟报告（ADR-503）",
        "",
        f"- 样本：{report['dataset']['rows_total']} 行（train {report['dataset']['rows_train']} / "
        f"held-out {report['dataset']['rows_held_out']}；局 {report['dataset']['train_games']}/"
        f"{report['dataset']['held_out_games']}；eval {report['dataset']['eval_rows']}）",
        f"- 配置：epochs={report['config']['epochs']} lr={report['config']['lr']} "
        f"batch={report['config']['batch_size']} "
        f"seeds={report['config'].get('seeds') or [report['config']['seed']]} "
        f"bootstrap={report['config']['bootstrap']} torch={report['config']['torch_version']}",
        f"- 信念动态列（train 上 ≥2 取值）：{report['dataset']['belief_dynamic_keys']}",
        "",
        "## 基线",
        "",
        f"- 栏内均匀随机 top1 = {report['baselines']['random_in_bar_top1']:.4f}，"
        f"top5 = {report['baselines']['random_in_bar_top5']:.4f}；"
        f"训练频率先验 top1 = {report['baselines']['freq_prior_top1']:.4f}",
        "",
        "## 对照臂",
        "",
        "| arm | belief_dim | top1 | top5 | n_eval | loss(last) |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for arm, r in report["arms"].items():
        lines.append(
            f"| {arm} | {r['belief_dim']} | {r['masked_top1']:.4f} | {r['masked_top5']:.4f} | "
            f"{r['n_eval']} | {r['train_loss_last_epoch']:.4f} |"
        )
    lines += ["", "## 配对比较（vs base）", ""]
    for name, c in report["comparisons"].items():
        lines.append(
            f"- **{name}**：Δtop1 = {c['delta_top1_point']:+.4f} "
            f"(95% CI [{c['delta_top1_ci95'][0]:+.4f}, {c['delta_top1_ci95'][1]:+.4f}])；"
            f"arm_only={c['arm_only_correct']} / base_only={c['base_only_correct']}；"
            f"McNemar p={c['mcnemar_exact_p']:.4f}"
        )
    if report.get("multi_seed_summary"):
        lines += ["", "## 跨 seed 稳定性", ""]
        for key, val in report["multi_seed_summary"].items():
            if "mean" in val:
                signed = "delta" in key
                fmt = (lambda x: f"{x:+.4f}") if signed else (lambda x: f"{x:.4f}")
                lines.append(
                    f"- {key}: mean {fmt(val['mean'])} (min {fmt(val['min'])}, max {fmt(val['max'])})"
                )
    lines.append("")
    return "\n".join(lines)


def _selftest() -> None:
    keys = bf.catalog_keys(bf.load_catalog())
    # 合成 4 局 × 6 行 = 24 行；3 局 train / 1 局 held_out。
    rows = []
    for g in range(4):
        for k in range(6):
            rows.append({
                "schema": SAMPLE_SCHEMA,
                "game_uid": f"g{g}",
                "round": k + 1,
                "side": "a" if k % 2 == 0 else "b",
                "split": "held_out" if g == 3 else "train",
                "label_skill_id": 7000001 + (k % 2),
                "my_conf_id": 1001 + (k % 2),
                "opp_conf_id": 2001,
                "team_conf_ids": [1001, 1002],
                "opp_team_conf_ids": [2001, 2002],
                "my_skill_ids": [7000001, 7000002],
                "opp_revealed_skill_ids": [7100001],
                "numeric": [0.6, 0.6, 0.8, 0.7, 0.1, 0.1, 0.36, 0.02, 0.2, 0.1],
                "belief_known": {"opp.active.hp": 300.0 + k, "opp.active.max_hp": 420.0},
                "belief_summary_hash": "0123456789abcdef",
                "belief_degraded": True,
            })
    # 初始化共享：base 臂与含信念臂的基座权重（emb / fc1 base 列 / fc2 / out / bias）逐值相同。
    m0 = _Net(10, 4, 0, seed=0)
    m1 = _Net(10, 4, 12, seed=0)
    assert torch.equal(m0.conf.weight, m1.conf.weight)
    assert torch.equal(m0.fc2.weight, m1.fc2.weight)
    assert torch.equal(m0.out.weight, m1.out.weight)
    assert torch.equal(m0.fc1.bias, m1.fc1.bias)
    assert torch.equal(m0.fc1.weight, m1.fc1.weight[:, :m0.base_in])
    assert float(m1.fc1.weight[:, m0.base_in:].abs().max()) == 0.0
    rep = evaluate(rows, epochs=2, bootstrap=50, seed=0)
    assert rep["schema"] == REPORT_SCHEMA
    assert rep["dataset"]["eval_rows"] == 6, rep["dataset"]
    assert set(rep["arms"].keys()) == set(ARMS)
    assert rep["comparisons"]["base+belief_dynamic vs base"]["n_eval"] == 6
    # 确定性：同参数双跑数值逐项一致。
    rep2 = evaluate(rows, epochs=2, bootstrap=50, seed=0)
    assert rep2 == rep, "双跑不一致"
    # McNemar 已知值：a_only=0,b_only=0 → p=1；a_only=1,b_only=0 → p=1.0；2 vs 0 → 0.5。
    assert abs(mcnemar_exact_p(0, 0) - 1.0) < 1e-12
    assert abs(mcnemar_exact_p(1, 0) - 1.0) < 1e-12
    assert abs(mcnemar_exact_p(2, 0) - 0.5) < 1e-12
    assert abs(mcnemar_exact_p(5, 5) - 1.0) < 1e-12
    print("train_belief_imitation selftest OK", rep["arms"]["base"]["masked_top1"])


def main() -> None:
    if "--selftest" in sys.argv:
        _selftest()
        return
    ap = argparse.ArgumentParser(description="信念特征模仿训练冒烟（ADR-503）")
    ap.add_argument("--samples", required=True, help="belief_imitation_sample/v1 JSONL")
    ap.add_argument("--report", required=True, help="输出报告 JSON")
    ap.add_argument("--markdown", default=None, help="可选桌面 Markdown 报告")
    ap.add_argument("--epochs", type=int, default=DEFAULT_EPOCHS)
    ap.add_argument("--lr", type=float, default=DEFAULT_LR)
    ap.add_argument("--batch-size", type=int, default=DEFAULT_BATCH)
    ap.add_argument("--seed", type=int, default=DEFAULT_SEED)
    ap.add_argument("--bootstrap", type=int, default=DEFAULT_BOOTSTRAP)
    ap.add_argument("--seeds", default=None, help="可选逗号分隔多个 seed（跨 seed 稳定性）")
    args = ap.parse_args()
    samples_path = Path(args.samples)
    if not samples_path.is_file():
        _die("样本文件不存在")
    rows = load_rows(samples_path)
    seeds = [int(x) for x in args.seeds.split(",") if x.strip()] if args.seeds else [args.seed]
    report = evaluate(rows, epochs=args.epochs, lr=args.lr, batch_size=args.batch_size,
                      seed=seeds[0], bootstrap=args.bootstrap, seeds=seeds)
    report["inputs"] = {"samples": str(samples_path), "rows": len(rows)}
    report_path = Path(args.report)
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, ensure_ascii=True, indent=1) + "\n", encoding="utf-8")
    if args.markdown:
        md_path = Path(args.markdown)
        md_path.parent.mkdir(parents=True, exist_ok=True)
        md_path.write_text(render_markdown(report) + "\n", encoding="utf-8")
    print(json.dumps({
        "rows": len(rows),
        "eval_rows": report["dataset"]["eval_rows"],
        "baselines": report["baselines"],
        "arms": {k: {"top1": v["masked_top1"], "top5": v["masked_top5"]} for k, v in report["arms"].items()},
        "comparisons": report["comparisons"],
    }, ensure_ascii=True, indent=1))


if __name__ == "__main__":
    main()
