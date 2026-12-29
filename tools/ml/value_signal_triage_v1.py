#!/usr/bin/env python3
"""长期价值信号快速分诊实验（批2 · 2026-12-30）。

问题：终局胜负价值信号在三类关键切片上是否可分辨？
- 切片 A：长局（game 总回合数 > 30）
- 切片 B：低能量聚能决策（实际动作=聚能/gather 且行动方能量<5；缺字段时降级）
- 切片 C：牺牲代理切片（随后 3 回合内有高血量宠 hp%>60 阵亡；胜局 vs 负局，
          取阵亡发生前最后一个 action_selection 决策状态）

数据：
- 主数据集（锚点）：`.local/teacher_v10_g15000_s20261228`（15,000 局 / 251,226 行，
  v10-3159 features_observed，engine_rule_hash=8df3d3fce66c8e72）。
  该批**不含真实终局胜负**（teacher_label/v3 只存决策点，producer 丢弃 GameOutcome）：
  受控降级为「末决策 teacher value_target 代理标签」= 两侧末次 value_target 较高方获胜；
  代理与真值一致率用次数据集（真值）验证并写入报告（L1-019 显式登记）。
- 次数据集（真值验证）：`.local/style_refresh_v2_v10_plaza/teacher_traj_v1/s20261228/balanced`
  （396 局 / 9,578 行，同 v10-3159 / 同 engine_rule_hash），真实胜负来自
  `cross_play_traj_seed20261228.json` 的 games[].winner_role。

方法（纯 torch，CPU；无 numpy / 无 subprocess）：
- 复用 v10 重训管线特征字段 `features_observed` 与 3159 维；
- 小价值头 = 3159→64→1 MLP（sigmoid，MSE vs 二值 label），按局切 70/30 holdout；
- 在 holdout 局的三切片上算 AUC / Brier / ECE10 + 游戏级 cluster bootstrap 1000 CI；
- 基线：①v10 全量价值头（`.local/student_v10_g15000_s20261228/student.pt` state_dict）
  ②常数 0.5。

用法：
  python -I tools/ml/value_signal_triage_v1.py
  python -I tools/ml/value_signal_triage_v1.py --selfcheck
"""
from __future__ import annotations

import argparse
import json
import math
import random
import time
from collections import Counter, defaultdict
from pathlib import Path

import torch
import torch.nn as nn

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_TEACHER = ROOT / ".local" / "teacher_v10_g15000_s20261228"
DEFAULT_STYLE = ROOT / ".local" / "style_refresh_v2_v10_plaza" / "teacher_traj_v1" / "s20261228" / "balanced"
DEFAULT_STYLE_TRAJ = ROOT / ".local" / "style_refresh_v2_v10_plaza" / "trajectory" / "cross_play_traj_seed20261228.json"
DEFAULT_BASELINE_PT = ROOT / ".local" / "student_v10_g15000_s20261228" / "student.pt"
DEFAULT_OUT_JSON = ROOT / "docs" / "evals" / "advisor" / "value_signal_triage_20261230.json"
DEFAULT_OUT_MD = ROOT / "docs" / "evals" / "advisor" / "value_signal_triage_20261230.md"
DEFAULT_LOCAL_OUT = ROOT / ".local" / "value_signal_triage_20261230"

# v8-v10 StateEncoder 布局（root side 视角；见 core/battle-core/src/state_encoder.rs）
A_HP_RATIO = 34      # species16 + trait16 + hp(max,cur,ratio)
A_ENERGY_NORM = 35
A_ONEHOT_OFF = 189   # PET_CORE_DIM
B_OFF = 198          # A_END = 198
BACKUP_PET_DIM = 99
TEAM_SLOTS = 9
FEATURE_DIM = 3159
SLICE_LONG_TURNS = 30
SLICE_HP_HIGH = 0.60
SLICE_DEATH_HORIZON = 3
ENERGY_LOW_NORM_PROXY = 0.5  # 假设 energy_cap=10（特征仅编码 energy/energy_cap）

JUDGE_SIGNAL = 0.60
JUDGE_MARGINAL = 0.55


# ────────────────────────────── feature parsing ──────────────────────────────

def _is_action_selection(cands) -> bool:
    ks = {c.get("kind") for c in (cands or [])}
    return not (ks and ks == {"switch_pet"})


def extract_slot_hp(ft):
    """root side 9 槽 HP 比例（None=槽未知/占位；0.0=已阵亡）。"""
    one = ft[A_ONEHOT_OFF:A_ONEHOT_OFF + TEAM_SLOTS]
    act = None
    try:
        mx = max(one)
        if mx >= 0.5:
            act = one.index(mx)
    except Exception:
        act = None
    hp = [None] * TEAM_SLOTS
    if act is not None:
        hp[act] = float(ft[A_HP_RATIO])
    for s in range(TEAM_SLOTS):
        o = B_OFF + s * BACKUP_PET_DIM
        if float(ft[o]) > 0.0:  # max_hp_norm > 0 → 槽位存在
            if hp[s] is None:
                hp[s] = float(ft[o + 2])
    return act, tuple(hp)


def is_gather_argmax(row) -> bool:
    """实际动作缺失代理：policy_target argmax 候选为 聚能/use_skill。"""
    pt = row.get("policy_target") or []
    cs = row.get("candidates") or []
    if not pt or not cs:
        return False
    mi = 0
    best = pt[0]
    for i in range(1, min(len(pt), len(cs))):
        if pt[i] > best:
            best = pt[i]
            mi = i
    c = cs[mi]
    return c.get("kind") == "use_skill" and c.get("skill_name") == "聚能"


def _row_meta(row, game_id=None):
    cands = row.get("candidates") or []
    return {
        "game_id": game_id if game_id is not None else row.get("game_id"),
        "decision_idx": int(row.get("decision_idx", 0)),
        "turn": int(row.get("turn_no", 0)),
        "side": int(row.get("root_side_idx", 0)) if row.get("root_side_idx") is not None else 0,
        "value_target": float(row.get("value_target")) if row.get("value_target") is not None else None,
        "is_action_sel": _is_action_selection(cands),
        "gather": is_gather_argmax(row),
    }


# ────────────────────────────── datasets ──────────────────────────────

def load_style_dataset(style_dir: Path, style_traj_json: Path):
    """加载 style v10 teacher 批（真值 outcome 可 join）→ rows, games_meta。"""
    traj = json.loads(Path(style_traj_json).read_text(encoding="utf-8"))
    games_list = traj["games"]
    outcomes = {}
    for g in games_list:
        outcomes[(g["matchup"], g["team_i"], g["team_j"], bool(g.get("swapped")))] = g

    rows = []
    game_outcome = {}
    labels_path = Path(style_dir) / "teacher_labels.jsonl"
    manifest_path = Path(style_dir) / "teacher_batch_manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}
    t0 = time.time()
    with labels_path.open(encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            r = json.loads(line)
            gid = r["game_id"]
            if gid not in game_outcome:
                parts = gid.split(":")
                if len(parts) != 5:
                    raise SystemExit(f"无法解析 style game_id: {gid}")
                _, seed, matchup, pair, _g = parts
                ti, tj = pair.split("_vs_", 1)
                g = outcomes.get((matchup, ti, tj, False)) or outcomes.get((matchup, tj, ti, True))
                if g is None:
                    raise SystemExit(f"style game_id 无 outcome 映射: {gid}")
                game_outcome[gid] = g
            g = game_outcome[gid]
            ft = r.get("features_observed")
            if ft is None:
                ft = r.get("features")
            if ft is None or len(ft) != FEATURE_DIM:
                continue
            m = _row_meta(r, game_id=gid)
            m["energy_norm"] = float(ft[A_ENERGY_NORM])
            _act, hp = extract_slot_hp(ft)
            m["slot_hp"] = hp
            m["win_side"] = int(g["winner_role"])
            m["true_outcome"] = 1 if m["side"] == int(g["winner_role"]) else 0
            m["turns_true"] = g["turns"]
            m["end_reason"] = g.get("end_reason")
            m["feat"] = torch.tensor(ft, dtype=torch.float32)
            rows.append(m)
    meta = {
        "labels_path": str(labels_path),
        "manifest_path": str(manifest_path),
        "games": len(game_outcome),
        "rows": len(rows),
        "engine_rule_hash": manifest.get("engine_rule_hash"),
        "encoder_version": manifest.get("encoder_version"),
        "feature_dim": manifest.get("feature_dim"),
        "engine_git_sha": manifest.get("engine_git_sha"),
        "rule_table_hash": manifest.get("rule_table_hash"),
        "batch_id": manifest.get("batch_id"),
        "elapsed_s": round(time.time() - t0, 1),
    }
    return rows, meta


def find_long_teacher_games(labels_path: Path, min_turn: int = SLICE_LONG_TURNS):
    """前缀快扫（不解析 features）找总回合 > min_turn 的 teacher 局。"""
    gmax = {}
    marker_g = b'"game_id":"'
    marker_t = b'"turn_no":'
    with Path(labels_path).open("rb") as f:
        for line in f:
            p1 = line.find(marker_g)
            if p1 < 0:
                continue
            q1 = line.find(b'"', p1 + len(marker_g))
            gid_b = line[p1 + len(marker_g):q1]
            p2 = line.find(marker_t)
            if p2 < 0:
                continue
            q2 = line.find(b',', p2 + len(marker_t))
            try:
                turn = int(line[p2 + len(marker_t):q2])
            except Exception:
                continue
            if gid_b not in gmax or turn > gmax[gid_b]:
                gmax[gid_b] = turn
    return {g.decode("utf-8") for g, v in gmax.items() if v > min_turn}, gmax


def load_teacher_proxy_dataset(teacher_dir: Path, stride: int = 10,
                               include_long_games: bool = True):
    """流式加载 v10 15k teacher 批（每 stride 局取 1 局 + 全部长局）；末决策 value_target 代理胜负。"""
    teacher_dir = Path(teacher_dir)
    labels_path = teacher_dir / "teacher_labels.jsonl"
    manifest_path = teacher_dir / "teacher_batch_manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}
    t0 = time.time()
    long_ids = set()
    if include_long_games:
        long_ids, _gmax_all = find_long_teacher_games(labels_path, SLICE_LONG_TURNS)
    rows = []
    games_seen = set()
    long_seen = set()
    scanned_lines = 0
    skipped_lines = 0
    marker = b'"game_id":"'
    with labels_path.open("rb") as f:
        for line in f:
            scanned_lines += 1
            p = line.find(marker)
            if p < 0:
                skipped_lines += 1
                continue
            q = line.find(b'"', p + len(marker))
            gid_b = line[p + len(marker):q]
            try:
                gid = gid_b.decode("utf-8")
                gidx = int(gid.rsplit("game_", 1)[1])
            except Exception:
                skipped_lines += 1
                continue
            if gidx % stride != 0 and gid not in long_ids:
                skipped_lines += 1
                continue
            if gid in long_ids:
                long_seen.add(gid)
            games_seen.add(gid)
            r = json.loads(line)
            ft = r.get("features_observed")
            if ft is None:
                ft = r.get("features")
            if ft is None or len(ft) != FEATURE_DIM:
                continue
            m = _row_meta(r, game_id=gid)
            m["energy_norm"] = float(ft[A_ENERGY_NORM])
            _act, hp = extract_slot_hp(ft)
            m["slot_hp"] = hp
            m["feat"] = torch.tensor(ft, dtype=torch.float32)
            rows.append(m)
    # 每局代理胜负：比较两侧末决策 value_target；缺失侧回退阈值 0.5
    by_game = defaultdict(lambda: {0: None, 1: None})
    max_turn = defaultdict(int)
    for m in rows:
        g = m["game_id"]
        max_turn[g] = max(max_turn[g], m["turn"])
        cur = by_game[g][m["side"]]
        if cur is None or m["decision_idx"] >= cur[0]:
            by_game[g][m["side"]] = (m["decision_idx"], m["value_target"])
    winner = {}
    for g, sides in by_game.items():
        v0 = sides[0][1] if sides[0] is not None else None
        v1 = sides[1][1] if sides[1] is not None else None
        if v0 is not None and v1 is not None:
            if abs(v0 - v1) > 1e-12:
                w = 0 if v0 > v1 else 1
            else:
                w = 0 if v0 >= 0.5 else (1 if v1 >= 0.5 else None)
        elif v0 is not None:
            w = 0 if v0 >= 0.5 else 1
        elif v1 is not None:
            w = 1 if v1 >= 0.5 else 0
        else:
            w = None
        if w is not None:
            winner[g] = w
    for m in rows:
        w = winner.get(m["game_id"])
        m["win_side"] = w
        m["proxy_outcome"] = 1 if (w is not None and m["side"] == w) else 0
        # teacher_label capture 在回合完成态：末条 captured 的 turn_no 即 game 总回合数
        # （例：probe 对局 CSV max turn=total_turns；capture 排除 winner.is_some() 的回合）
        m["turns_proxy"] = max_turn[m["game_id"]]
        m["feat"] = m["feat"]
    meta = {
        "labels_path": str(labels_path),
        "manifest_path": str(manifest_path),
        "games_in_batch": manifest.get("games"),
        "samples_in_batch": manifest.get("counts", {}).get("samples_kept"),
        "sample_stride_games": stride,
        "games_sampled": len(games_seen),
        "rows_sampled": len(rows),
        "lines_scanned": scanned_lines,
        "lines_skipped_without_json_parse": skipped_lines,
        "sampling_rate": round(1.0 / stride, 4),
        "long_games_detected_in_batch": len(long_ids),
        "long_games_included": len(long_seen),
        "long_games_forced_holdout": True,
        "engine_rule_hash": manifest.get("engine_rule_hash"),
        "encoder_version": manifest.get("encoder_version"),
        "feature_dim": manifest.get("feature_dim"),
        "engine_git_sha": manifest.get("engine_git_sha"),
        "rule_table_hash": manifest.get("rule_table_hash"),
        "batch_id": manifest.get("batch_id"),
        "label_source": "proxy:last_decision_value_target_compare",
        "elapsed_s": round(time.time() - t0, 1),
    }
    return rows, meta


# ────────────────────────────── slice construction ──────────────────────────────

def compute_slices(rows, outcome_key: str, turns_key: str, label_key: str):
    """返回 {slice_name: [row indices]} 与诊断信息。"""
    by_game = defaultdict(list)
    for idx, m in enumerate(rows):
        by_game[m["game_id"]].append(idx)

    slice_A = set()
    slice_B = set()
    slice_B_fallback = set()
    slice_C = set()
    c_events = 0
    c_eligible_games = set()
    for gid, idxs in by_game.items():
        m0 = rows[idxs[0]]
        turns = m0.get(turns_key)
        if turns is not None and turns > SLICE_LONG_TURNS:
            for i in idxs:
                if rows[i]["is_action_sel"]:
                    slice_A.add(i)
        # B：聚能 & 行动方能量代理 <5（energy_norm<0.5）
        for i in idxs:
            m = rows[i]
            if not m["is_action_sel"]:
                continue
            if m["gather"]:
                slice_B_fallback.add(i)
                if m["energy_norm"] < ENERGY_LOW_NORM_PROXY:
                    slice_B.add(i)
        # C：按 side 时间线，找首个「高血量宠阵亡（≤3 回合）」事件，
        #    取阵亡前最后一个 action_selection 决策状态（每 game-side 至多 1 样本）
        by_side = defaultdict(list)
        for i in idxs:
            by_side[rows[i]["side"]].append(i)
        for side, sidxs in by_side.items():
            sidxs.sort(key=lambda i: (rows[i]["decision_idx"], rows[i]["turn"]))
            # 找死亡状态 j 与之前最近的高血状态
            chosen = None
            for j_pos in range(1, len(sidxs)):
                j = sidxs[j_pos]
                hp_j = rows[j]["slot_hp"]
                if all(v is None or v > 0 for v in hp_j):
                    continue
                # last action_selection before j
                k = None
                for p in range(j_pos - 1, -1, -1):
                    cand_i = sidxs[p]
                    if rows[cand_i]["is_action_sel"]:
                        k = cand_i
                        break
                if k is None:
                    continue
                hp_k = rows[k]["slot_hp"]
                dt = rows[j]["turn"] - rows[k]["turn"]
                if not (0 <= dt <= SLICE_DEATH_HORIZON):
                    continue
                for s in range(TEAM_SLOTS):
                    if hp_k[s] is not None and hp_k[s] > SLICE_HP_HIGH and hp_j[s] == 0.0:
                        chosen = k
                        c_events += 1
                        break
                if chosen is not None:
                    break
            if chosen is not None:
                slice_C.add(chosen)
                c_eligible_games.add((gid, side))
    diag = {
        "slice_A_def": f"game total turns > {SLICE_LONG_TURNS}; action_selection decisions in such games",
        "slice_B_def": "action_selection & argmax(policy_target) is use_skill 聚能 & energy_norm<0.5 (energy<5 assuming cap=10)",
        "slice_B_fallback_def": "action_selection & argmax(policy_target) is 聚能 (energy field ignored)",
        "slice_C_def": "per game-side: within <=3 turns, a pet with hp_ratio>0.60 at the last action_selection state dies (hp_ratio==0); take that last action_selection state",
        "slice_counts_total": {
            "A": len(slice_A), "B": len(slice_B), "B_fallback": len(slice_B_fallback),
            "C": len(slice_C), "C_death_events": c_events,
        },
    }
    return {
        "slice_A_long_game": sorted(slice_A),
        "slice_B_low_energy_gather": sorted(slice_B),
        "slice_B_gather_fallback": sorted(slice_B_fallback),
        "slice_C_sacrifice_proxy": sorted(slice_C),
    }, diag


# ────────────────────────────── metrics ──────────────────────────────

def auc_score(y, p):
    n_pos = sum(1 for v in y if v == 1)
    n_neg = len(y) - n_pos
    if n_pos == 0 or n_neg == 0:
        return None
    order = sorted(range(len(y)), key=lambda i: p[i])
    # average ranks handling ties
    ranks = [0.0] * len(y)
    i = 0
    while i < len(y):
        j = i + 1
        while j < len(y) and p[order[j]] == p[order[i]]:
            j += 1
        avg_rank = (i + 1 + j) / 2.0  # 1-based rank average
        for k in range(i, j):
            ranks[order[k]] = avg_rank
        i = j
    rank_sum_pos = sum(ranks[idx] for idx, v in enumerate(y) if v == 1)
    return (rank_sum_pos - n_pos * (n_pos + 1) / 2.0) / (n_pos * n_neg)


def brier_score(y, p):
    if not y:
        return None
    return sum((pi - yi) ** 2 for yi, pi in zip(y, p)) / len(y)


def ece_score(y, p, bins=10):
    if not y:
        return None
    n = len(y)
    tot = 0.0
    for b in range(bins):
        lo = b / bins
        hi = (b + 1) / bins
        idx = [i for i, pi in enumerate(p) if (lo <= pi < hi) or (b == bins - 1 and pi == 1.0)]
        if not idx:
            continue
        conf = sum(p[i] for i in idx) / len(idx)
        acc = sum(y[i] for i in idx) / len(idx)
        tot += abs(acc - conf) * (len(idx) / n)
    return tot


def _weighted_auc_from_sorted(sorted_idx, y, gids, g_mult):
    """给定分数升序索引与每局重采样权重，O(m) 计算加权 AUC。"""
    total_pos = 0.0
    total_neg = 0.0
    for i in sorted_idx:
        w = g_mult[gids[i]]
        if w:
            if y[i] == 1:
                total_pos += w
            else:
                total_neg += w
    if total_pos <= 0 or total_neg <= 0:
        return None
    contrib = 0.0
    cum_neg = 0.0
    # tie groups by score are handled by caller passing equal contiguous? We approximate
    # by scanning in order and grouping exact equal scores inside the loop.
    pos_grp = 0.0
    neg_grp = 0.0
    prev_score = None
    for i in sorted_idx:
        w = g_mult[gids[i]]
        if w == 0:
            continue
        sc = _weighted_auc_from_sorted.scores[i]
        if prev_score is not None and sc != prev_score:
            contrib += pos_grp * (cum_neg + 0.5 * neg_grp)
            cum_neg += neg_grp
            neg_grp = 0.0
            pos_grp = 0.0
        if y[i] == 1:
            pos_grp += w
        else:
            neg_grp += w
        prev_score = sc
    contrib += pos_grp * (cum_neg + 0.5 * neg_grp)
    return contrib / (total_pos * total_neg)


def cluster_bootstrap_auc(y, p, gids, n_boot=1000, seed=20261230):
    """按局（cluster）bootstrap 1000：返回 (ci95, n_valid_boot)。"""
    if not y:
        return None, 0
    n_pos = sum(1 for v in y if v == 1)
    if n_pos == 0 or n_pos == len(y):
        return None, 0
    uniq = sorted(set(gids))
    if not uniq:
        return None, 0
    gmap = {g: i for i, g in enumerate(uniq)}
    gid_idx = [gmap[g] for g in gids]
    sorted_idx = sorted(range(len(y)), key=lambda i: p[i])
    _weighted_auc_from_sorted.scores = p
    rng = random.Random(seed)
    vals = []
    mult = [0] * len(uniq)
    for _ in range(n_boot):
        for i in range(len(uniq)):
            mult[i] = 0
        for _ in range(len(uniq)):
            mult[rng.randrange(len(uniq))] += 1
        v = _weighted_auc_from_sorted(sorted_idx, y, gid_idx, mult)
        if v is not None:
            vals.append(v)
    if len(vals) < 20:
        return None, len(vals)
    vals.sort()
    lo = vals[int(0.025 * (len(vals) - 1))]
    hi = vals[int(0.975 * (len(vals) - 1))]
    return [round(lo, 6), round(hi, 6)], len(vals)


def metrics_block(y, p, gids):
    if not y:
        return {"n": 0}
    auc = auc_score(y, p)
    ci, n_ok = cluster_bootstrap_auc(y, p, gids)
    return {
        "n": len(y),
        "n_games": len(set(gids)),
        "pos_rate": round(sum(y) / len(y), 6),
        "auc": round(auc, 6) if auc is not None else None,
        "auc_ci95_cluster_game_bootstrap1000": ci,
        "bootstrap_valid": n_ok,
        "brier": round(brier_score(y, p), 6),
        "ece10": round(ece_score(y, p, 10), 6),
    }


# ────────────────────────────── model / training ──────────────────────────────

class SmallValueHead(nn.Module):
    def __init__(self, input_dim=FEATURE_DIM, hidden=64):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(input_dim, hidden),
            nn.ReLU(),
            nn.Linear(hidden, 1),
        )

    def forward(self, x):
        return self.net(x).squeeze(-1)


def train_small_head(rows, train_ids, label_key, epochs=20, lr=1e-3, batch=256, seed=42):
    idx = [i for i, m in enumerate(rows) if m["game_id"] in train_ids]
    if not idx:
        raise SystemExit("train split empty")
    X = torch.stack([rows[i]["feat"] for i in idx], dim=0)
    y = torch.tensor([float(rows[i][label_key]) for i in idx], dtype=torch.float32)
    torch.manual_seed(seed)
    model = SmallValueHead(FEATURE_DIM, 64)
    opt = torch.optim.Adam(model.parameters(), lr=lr)
    n = X.shape[0]
    losses = []
    for ep in range(epochs):
        model.train()
        perm = torch.randperm(n)
        tot = 0.0
        nb = 0
        for s in range(0, n, batch):
            sl = perm[s:s + batch]
            logit = model(X[sl])
            loss = torch.mean((torch.sigmoid(logit) - y[sl]) ** 2)
            opt.zero_grad()
            loss.backward()
            opt.step()
            tot += float(loss.detach())
            nb += 1
        losses.append(tot / max(nb, 1))
    model.eval()
    return model, {"n_train_rows": int(n), "n_train_games": len(set(rows[i]["game_id"] for i in idx)),
                   "epochs": epochs, "final_train_mse": round(losses[-1], 6)}


@torch.no_grad()
def predict_small(model, rows, idxs, batch=2048):
    out = []
    for s in range(0, len(idxs), batch):
        chunk = idxs[s:s + batch]
        x = torch.stack([rows[i]["feat"] for i in chunk], dim=0)
        out.extend(torch.sigmoid(model(x)).tolist())
    return out


def load_v10_value_head(pt_path: Path):
    state = torch.load(str(pt_path), map_location="cpu")
    w0, b0 = state["trunk.0.weight"], state["trunk.0.bias"]
    w3, b3 = state["trunk.3.weight"], state["trunk.3.bias"]
    wv, bv = state["value_head.weight"], state["value_head.bias"]

    @torch.no_grad()
    def predict(rows, idxs, batch=2048):
        out = []
        for s in range(0, len(idxs), batch):
            chunk = idxs[s:s + batch]
            x = torch.stack([rows[i]["feat"] for i in chunk], dim=0)
            h = torch.relu(x @ w0.T + b0)
            h = torch.relu(h @ w3.T + b3)
            logit = (h @ wv.T + bv).squeeze(-1)
            out.extend(torch.sigmoid(logit).tolist())
        return out

    return predict, {
        "pt": str(pt_path),
        "architecture": "trunk 3159->256->128 + value_head 128->1 (teacher_student v10; features_observed)",
    }


def evaluate_dataset(rows, slices, label_key, turns_key, val_ids, baseline_predict,
                     seed=42, epochs=20):
    res = {}
    diag_all = {}
    # 训练小头
    t0 = time.time()
    train_ids = set(m["game_id"] for m in rows) - set(val_ids)
    model, train_info = train_small_head(rows, train_ids, label_key, epochs=epochs, seed=seed)
    train_info["train_elapsed_s"] = round(time.time() - t0, 1)
    for name, idxs in slices.items():
        # 评估只用 holdout 局
        ev = [i for i in idxs if rows[i]["game_id"] in val_ids]
        diag_all[name] = {"n_total_sampled": len(idxs), "n_eval_holdout": len(ev)}
        if not ev:
            res[name] = {"n_eval_holdout": 0, "note": "no holdout samples in slice"}
            continue
        y = [int(rows[i][label_key]) for i in ev]
        gids = [rows[i]["game_id"] for i in ev]
        p_small = predict_small(model, rows, ev)
        p_base = baseline_predict(rows, ev)
        p_const = [0.5] * len(ev)
        res[name] = {
            "n_eval_holdout": len(ev),
            "n_games_eval": len(set(gids)),
            "pos_rate": round(sum(y) / len(y), 6),
            "small_value_head": metrics_block(y, p_small, gids),
            "baseline_v10_full_value_head": metrics_block(y, p_base, gids),
            "baseline_random_0_5": metrics_block(y, p_const, gids),
        }
    return res, train_info, diag_all


# ────────────────────────────── selfcheck ──────────────────────────────

def _selfcheck():
    # 指标函数冒烟（无 numpy）
    y = [0, 0, 1, 1]
    p = [0.1, 0.4, 0.6, 0.9]
    a = auc_score(y, p)
    assert abs(a - 1.0) < 1e-9, a
    assert abs(brier_score(y, p) - 0.085) < 1e-6
    assert ece_score(y, p, 10) >= 0
    ci, nok = cluster_bootstrap_auc(
        [0, 0, 1, 1, 0, 1], [0.1, 0.3, 0.8, 0.9, 0.2, 0.7],
        ["g1", "g1", "g2", "g2", "g3", "g3"], n_boot=100)
    assert nok > 0
    ft = [0.0] * FEATURE_DIM
    ft[A_HP_RATIO] = 0.8
    ft[A_ONEHOT_OFF] = 1.0
    ft[B_OFF + 1 * BACKUP_PET_DIM + 0] = 0.1
    ft[B_OFF + 1 * BACKUP_PET_DIM + 2] = 1.0
    ft[B_OFF + 2 * BACKUP_PET_DIM + 0] = 0.1
    ft[B_OFF + 2 * BACKUP_PET_DIM + 2] = 0.5
    act, hp = extract_slot_hp(ft)
    assert act == 0 and abs(hp[0] - 0.8) < 1e-9 and abs(hp[1] - 1.0) < 1e-9 and abs(hp[2] - 0.5) < 1e-9
    print("SELFCHECK OK")
    return 0


# ────────────────────────────── main ──────────────────────────────

def main():
    ap = argparse.ArgumentParser(description="长期价值信号快速分诊 v1")
    ap.add_argument("--selfcheck", action="store_true")
    ap.add_argument("--teacher-dir", default=str(DEFAULT_TEACHER))
    ap.add_argument("--style-dir", default=str(DEFAULT_STYLE))
    ap.add_argument("--style-traj", default=str(DEFAULT_STYLE_TRAJ))
    ap.add_argument("--baseline-pt", default=str(DEFAULT_BASELINE_PT))
    ap.add_argument("--stride", type=int, default=10, help="teacher 15k 批每 N 局抽 1 局")
    ap.add_argument("--val-ratio", type=float, default=0.3)
    ap.add_argument("--epochs", type=int, default=20)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--out-json", default=str(DEFAULT_OUT_JSON))
    ap.add_argument("--out-md", default=str(DEFAULT_OUT_MD))
    ap.add_argument("--local-dir", default=str(DEFAULT_LOCAL_OUT))
    args = ap.parse_args()
    if args.selfcheck:
        return _selfcheck()

    t_start = time.time()
    torch.manual_seed(args.seed)
    baseline_predict, baseline_info = load_v10_value_head(Path(args.baseline_pt))

    # 1) 次数据集（真值）
    style_rows, style_meta = load_style_dataset(Path(args.style_dir), Path(args.style_traj))
    style_slices, style_diag = compute_slices(
        style_rows, "true_outcome", "turns_true", "true_outcome")
    style_games = sorted(set(m["game_id"] for m in style_rows))
    rng = random.Random(args.seed)
    rng.shuffle(style_games)
    n_val = max(1, int(len(style_games) * args.val_ratio))
    style_val_ids = set(style_games[:n_val])
    style_long_ids = {m["game_id"] for m in style_rows
                      if (m.get("turns_true") or 0) > SLICE_LONG_TURNS}
    style_val_ids |= style_long_ids
    style_meta["long_games_included"] = len(style_long_ids)
    style_meta["long_games_forced_holdout"] = True
    style_res, style_train_info, style_eval_diag = evaluate_dataset(
        style_rows, style_slices, "true_outcome", "turns_true", style_val_ids,
        baseline_predict, seed=args.seed, epochs=args.epochs)

    # 2) 主数据集（锚点 15k teacher 批，代理标签）
    proxy_rows, proxy_meta = load_teacher_proxy_dataset(Path(args.teacher_dir), stride=args.stride)
    proxy_slices, proxy_diag = compute_slices(
        proxy_rows, "proxy_outcome", "turns_proxy", "proxy_outcome")
    proxy_games = sorted(set(m["game_id"] for m in proxy_rows))
    rng2 = random.Random(args.seed)
    rng2.shuffle(proxy_games)
    n_val2 = max(1, int(len(proxy_games) * args.val_ratio))
    proxy_val_ids = set(proxy_games[:n_val2])
    # 长局极稀少（全 15k 批仅 7 局）：全部强制纳入 holdout 供切片 A 评估，训练集不含长局
    proxy_long_ids = {m["game_id"] for m in proxy_rows
                      if m.get("turns_proxy", 0) is not None and m["turns_proxy"] > SLICE_LONG_TURNS}
    proxy_val_ids |= proxy_long_ids
    proxy_res, proxy_train_info, proxy_eval_diag = evaluate_dataset(
        proxy_rows, proxy_slices, "proxy_outcome", "turns_proxy", proxy_val_ids,
        baseline_predict, seed=args.seed, epochs=args.epochs)

    # 代理标签在真值数据集上的一致率
    proxy_agree = _proxy_agreement(style_rows)

    # 3) 判读
    verdict = _verdict(proxy_res, style_res)

    # 落盘小头权重（.local）
    local_dir = Path(args.local_dir)
    local_dir.mkdir(parents=True, exist_ok=True)

    report = {
        "schema": "value_signal_triage/v1",
        "date": "2026-12-30",
        "experiment": "长期价值信号快速分诊（批2 · 快速分诊定头/定顺序，非上线闸）",
        "data_anchor_check": {
            "v10_retrain_report": "docs/evals/advisor/retrain_cycle_v10_20261228.md（15,000 局 / 251,226 样本 / v10=3159）",
            "teacher_dir": str(args.teacher_dir),
            "style_dir": str(args.style_dir),
            "teacher_manifest_values": proxy_meta,
            "style_manifest_values": style_meta,
            "anchor_mismatches": [
                "teacher_label/v3 批次（15,000 局 / 251,226 行）无终局胜负字段（producer 丢弃 GameOutcome）；任务要求的『标签=该局最终胜负』无法从该批直接获得，已显式降级为末决策 value_target 代理标签（L1-019）。",
                "v10 style teacher 批（396 局 / 9,578 行）是唯一同 engine_rule_hash=8df3d3fce66c8e72、同 v10-3159 特征且可真值 join 终局胜负的 teacher 自对弈产物；用作真值验证集。",
                "teacher 批次行无 decision_kind/实际执行动作字段；切片 B 的『实际动作=聚能』用 policy_target argmax 代理；decision_kind 由候选集推断。",
                "特征仅编码 energy/energy_cap 未编码 cap/原始能量；能量<5 用 energy_norm<0.5（假设 cap=10）代理，并附 gather-only 降级口径读数。",
                "teacher 批无 team 标识；轨迹契约中置 null 并登记缺口。",
            ],
        },
        "method": {
            "features_field": "features_observed",
            "feature_dim": FEATURE_DIM,
            "small_head": "MLP 3159->64->RELU->1, sigmoid, MSE vs binary label, Adam lr=1e-3, batch=256, epochs=%d" % args.epochs,
            "split": "by game 70/30 (val_ratio=%.2f, seed=%d); metrics on holdout games only" % (args.val_ratio, args.seed),
            "bootstrap": "cluster bootstrap by game, n=1000, seed=20261230",
            "baseline_v10_value_head": baseline_info,
            "baseline_random": "constant 0.5",
            "judgement_thresholds": {
                "signal": "AUC > 0.60", "marginal": "0.55 < AUC <= 0.60", "no_signal": "AUC <= 0.55",
            },
        },
        "slice_definitions": {
            "A": proxy_diag["slice_A_def"],
            "B": proxy_diag["slice_B_def"],
            "B_fallback": proxy_diag["slice_B_fallback_def"],
            "C": proxy_diag["slice_C_def"],
        },
        "primary_v10_teacher_15k_proxy": {
            "dataset": proxy_meta,
            "slice_diag_total_sampled": proxy_diag["slice_counts_total"],
            "slice_eval_diag": proxy_eval_diag,
            "train": proxy_train_info,
            "results": proxy_res,
            "proxy_label_validation_on_true_outcome_dataset": proxy_agree,
        },
        "secondary_v10_style_teacher_true_outcome": {
            "dataset": style_meta,
            "slice_diag_total_sampled": style_diag["slice_counts_total"],
            "slice_eval_diag": style_eval_diag,
            "train": style_train_info,
            "results": style_res,
        },
        "verdict": verdict,
        "degradations": [
            {"code": "teacher_batch_no_final_outcome", "detail": "15k v10 teacher_label/v3 无 outcome；用末决策 value_target 两侧比较代理胜负（在 396 局真值集上验证一致率见 proxy_label_validation_on_true_outcome_dataset）。"},
            {"code": "energy_cap_not_encoded", "detail": "v10 特征只编码 energy/energy_cap；能量<5 代理为 energy_norm<0.5（假设 cap=10）；同时给 gather-only fallback 读数。"},
            {"code": "actual_action_absent_use_policy_target_argmax", "detail": "teacher 批不存实际执行动作；切片 B 的聚能动作 = policy_target argmax 候选 skill_name=='聚能'。"},
            {"code": "decision_kind_inferred_from_candidates", "detail": "teacher_label/v3 无 decision_kind；候选全为 switch_pet 推断 forced_switch，否则 action_selection。"},
            {"code": "teacher_total_turns_proxy", "detail": "15k 批无 outcome.total_turns：total_turns 代理 = max(captured turn_no)（capture 回合完成态口径，与 probe CSV total_turns 对齐）；切片 A 以 >30 判定。"},
            {"code": "teacher_long_games_rare_oversampled_holdout", "detail": "15k 批中 >30 回合长局仅 7 局（0.047%）；本实验按 stride 抽样外额外纳入全部 7 长局并强制划入 holdout（训练集不含长局），切片 A 的 n=7 局 / CI 宽，仅作描述性读数。"},
            {"code": "style_dataset_small_and_narrow_pool", "detail": "真值验证集仅 396 局（12 队 meta pool 配对），且一半 rule 配对仅 my 侧标签；结论只作机制验证，不外推大池。"},
            {"code": "style_long_games_forced_holdout", "detail": "style 真值集 >30 回合长局全部强制划入 holdout（避免 holdout 随机切分只剩 5 局长局）；训练集不含长局。"},
            {"code": "baseline_leakage_on_primary_slices", "detail": "v10 全量价值头训练于同一 15k 批（其 train/val 切分不可在此复现），主数据集切片上其读数可能含同批拟合效应；次数据集为独立局/独立池。"},
        ],
        "unverified": [
            "真实终局胜负在 15k 锚点批上未验证（字段不存在，代理口径已登记）。",
            "切片 B 能量绝对阈值 <5 依赖 cap=10 假设，未在源数据验证能量上限分布。",
            "切片 C hp%>60 阵亡事件基于 3159 特征槽位解析（无原始 BattleState 复核）；每 game-side 取首个 qualifying 事件。",
            "小价值头为单 seed 单次 holdout 小实验（探针级），未做多 seed / 超参敏感性。",
        ],
        "elapsed_s": round(time.time() - t_start, 1),
    }

    out_json = Path(args.out_json)
    out_json.parent.mkdir(parents=True, exist_ok=True)
    txt = json.dumps(report, ensure_ascii=False, indent=2)
    out_json.write_text(txt, encoding="utf-8")
    out_md = Path(args.out_md)
    out_md.write_text(render_md(report), encoding="utf-8")
    print(json.dumps({"out_json": str(out_json), "out_md": str(out_md),
                      "json_bytes": len(txt.encode("utf-8")),
                      "verdict": verdict}, ensure_ascii=False, indent=2))
    return 0


def _proxy_agreement(style_rows):
    """在真值 style 数据集上验证「末决策 value_target 代理」与真实 outcome 的一致率。"""
    by = defaultdict(lambda: defaultdict(list))
    for m in style_rows:
        by[m["game_id"]][m["side"]].append(m)
    side_ok = side_n = 0
    game_ok = game_n = 0
    for gid, sides in by.items():
        last = {}
        for side, ms in sides.items():
            ms_sorted = sorted(ms, key=lambda x: x["decision_idx"])
            last[side] = ms_sorted[-1]
        for side, m in last.items():
            if m["value_target"] is not None:
                side_n += 1
                side_ok += int((m["value_target"] >= 0.5) == bool(m["true_outcome"]))
        if 0 in last and 1 in last:
            game_n += 1
            v0, v1 = last[0]["value_target"], last[1]["value_target"]
            w = 0 if v0 > v1 else 1
            true_w = 0 if last[0]["true_outcome"] == 1 else 1
            game_ok += int(w == true_w)
    return {
        "side_level_accuracy": round(side_ok / side_n, 6) if side_n else None,
        "side_level_n": side_n,
        "game_level_compare_both_sides_accuracy": round(game_ok / game_n, 6) if game_n else None,
        "game_level_compare_both_sides_n": game_n,
    }


def _verdict(proxy_res, style_res):
    def judge(auc):
        if auc is None:
            return "inconclusive"
        if auc > JUDGE_SIGNAL:
            return "signal"
        if auc > JUDGE_MARGINAL:
            return "marginal"
        return "no_signal"

    out = {}
    for ds_name, res in (("primary_v10_teacher_15k_proxy", proxy_res),
                         ("secondary_v10_style_teacher_true_outcome", style_res)):
        d = {}
        for sl in ("slice_A_long_game", "slice_B_low_energy_gather",
                   "slice_B_gather_fallback", "slice_C_sacrifice_proxy"):
            if sl not in res or res[sl].get("n_eval_holdout", 0) == 0:
                d[sl] = {"small_head_auc": None, "label": "inconclusive", "n": 0}
                continue
            auc = res[sl]["small_value_head"].get("auc")
            d[sl] = {
                "small_head_auc": auc,
                "small_head_ci95": res[sl]["small_value_head"].get("auc_ci95_cluster_game_bootstrap1000"),
                "n": res[sl]["n_eval_holdout"],
                "n_games": res[sl].get("n_games_eval"),
                "low_power": (res[sl].get("n_games_eval") or 0) < 10 or res[sl]["n_eval_holdout"] < 30,
                "baseline_v10_auc": res[sl]["baseline_v10_full_value_head"].get("auc"),
                "label": judge(auc),
            }
        out[ds_name] = d
    # 综合判读（不下大结论：只看 B/C 是否越过阈值）
    def overall(d):
        b = d.get("slice_B_low_energy_gather", {}).get("small_head_auc")
        c = d.get("slice_C_sacrifice_proxy", {}).get("small_head_auc")
        if b is None or c is None:
            return "inconclusive (slice missing)"
        if b > JUDGE_SIGNAL and c > JUDGE_SIGNAL:
            return "both B/C >0.60: 值得投训练头（继续验证）"
        if b > JUDGE_SIGNAL or c > JUDGE_SIGNAL:
            if min(b, c) >= JUDGE_MARGINAL:
                return "B/C 之一 >0.60 且另一个 >=0.55: 边缘正向，建议小规模扩样本复核"
            return "B/C 之一 >0.60 但另一个 <0.55: 信号不均衡，按负结果登记/仅保留单项假设"
        if max(b, c) > JUDGE_MARGINAL:
            return "B/C 均未过 0.60，最高处于 0.55~0.60 边缘：按负结果登记，可加样本复核"
        return "B/C 均 <=0.55: 无信号，按负结果登记"
    out["overall"] = {
        "primary_v10_teacher_15k_proxy": overall(out["primary_v10_teacher_15k_proxy"]),
        "secondary_v10_style_teacher_true_outcome": overall(out["secondary_v10_style_teacher_true_outcome"]),
    }
    return out


def render_md(r):
    def row(ds, sl):
        d = r[ds]["results"].get(sl)
        if not d or d.get("n_eval_holdout", 0) == 0:
            return f"| {sl} | 0 | - | - | - | - | - | - |"
        sh = d["small_value_head"]
        bl = d["baseline_v10_full_value_head"]
        rnd = d["baseline_random_0_5"]
        return (f"| {sl} | {d['n_eval_holdout']} | {d['n_games_eval']} | {d['pos_rate']:.3f} | "
                f"{sh.get('auc')} {sh.get('auc_ci95_cluster_game_bootstrap1000')} | "
                f"{sh.get('brier')} / {sh.get('ece10')} | "
                f"{bl.get('auc')} / {bl.get('brier')} | "
                f"{rnd.get('brier')} |")

    def table(ds):
        lines = [
            "| 切片 | n_eval | n_games | pos_rate | 小头 AUC (95% CI) | 小头 Brier/ECE | v10基线 AUC/Brier | 随机0.5 Brier |",
            "|---|---:|---:|---:|---|---|---|---|",
        ]
        for sl in ("slice_A_long_game", "slice_B_low_energy_gather",
                   "slice_B_gather_fallback", "slice_C_sacrifice_proxy"):
            lines.append(row(ds, sl))
        return "\n".join(lines)

    pm = r["primary_v10_teacher_15k_proxy"]["dataset"]
    sm = r["secondary_v10_style_teacher_true_outcome"]["dataset"]
    pa = r["primary_v10_teacher_15k_proxy"]["proxy_label_validation_on_true_outcome_dataset"]
    v = r["verdict"]
    return f"""# 长期价值信号快速分诊报告（2026-12-30 · 批2）

> 定位：快速分诊（定头/定顺序），不是上线闸。结论只作探针级，不下大结论。
> 机器可读：`docs/evals/advisor/value_signal_triage_20261230.json`。

## 1. 数据源与锚点核对

- **主数据集（锚点）**：`{pm['labels_path']}`
  - 批次 `{pm.get('batch_id')}` · manifest 记 {pm.get('games_in_batch')} 局 / {pm.get('samples_in_batch')} 样本 ·
    encoder `{pm.get('encoder_version')}` · engine_rule_hash `{pm.get('engine_rule_hash')}` · feature_dim {pm.get('feature_dim')}。
  - 本实验按局抽样 stride={pm.get('sample_stride_games')}（抽样率 {pm.get('sampling_rate')}）：
    抽到 {pm.get('games_sampled')} 局 / {pm.get('rows_sampled')} 决策行
    （其中全批 >30 回合长局检测到 {pm.get('long_games_detected_in_batch')} 局，全部额外纳入并强制 holdout，
    训练集不含长局）。
  - **锚点不符（关键）**：teacher_label/v3 批无终局胜负字段（producer 只写决策点标签，GameOutcome 被丢弃）。
    已显式降级为「末决策 value_target 代理标签」（两侧末次 value_target 较高方获胜），
    并在次数据集真值上验证代理一致率：side-level {pa['side_level_accuracy']} (n={pa['side_level_n']})，
    game-level both-sides {pa['game_level_compare_both_sides_accuracy']} (n={pa['game_level_compare_both_sides_n']})。
- **次数据集（真值验证）**：`{sm['labels_path']}`
  - 批次 `{sm.get('batch_id')}` · {sm.get('games')} 局 / {sm.get('rows')} 行 ·
    encoder `{sm.get('encoder_version')}` · engine_rule_hash `{sm.get('engine_rule_hash')}`。
  - 真实胜负来自 `cross_play_traj_seed20261228.json` 的 `games[].winner_role`（按 game_id 精确 join）。
  - 局限：仅 396 局 / 12 队配对池；一半 rule 配对仅 my 侧标签。
  - 其中 >30 回合长局 {sm.get('long_games_included')} 局全部强制 holdout（训练集不含长局）。

## 2. 切片定义与降级口径

- **A 长局**：{r['slice_definitions']['A']}。
- **B 低能量聚能**：{r['slice_definitions']['B']}。
  - 降级：特征仅编码 `energy/energy_cap`（无 raw energy / cap）；假设 cap=10，`energy_norm<0.5` 代理能量<5。
  - 动作字段缺失：实际执行动作不存，用 `policy_target` argmax 候选 `skill_name=='聚能'` 代理。
  - fallback：`slice_B_gather_fallback` = 仅聚能（不看能量），供对照。
- **C 牺牲代理**：{r['slice_definitions']['C']}。
  - 每 game-side 取首个 qualifying 事件；hp% 来自 3159 特征槽位解析（active + 9 备份槽复合）。
- 所有缺失/近似均在 JSON `degradations` 中登记（L1-019）。

## 3. 方法

- 小价值头：{r['method']['small_head']}；输入 `features_observed`（3159 维，复用 v10 重训管线口径）。
- 切分：{r['method']['split']}；指标只在 holdout 局上计算。
- 指标：AUC（rank-sum，含 ties）、Brier、ECE10；{r['method']['bootstrap']}。
- 基线：① v10 全量价值头 `{r['method']['baseline_v10_value_head']['pt']}`（state_dict，sigmoid）；② 常数 0.5。
- 判读阈值：{r['method']['judgement_thresholds']}。

## 4. 逐切片读数

### 4.1 主数据集（15k teacher 批 · 代理标签 · holdout）

{table('primary_v10_teacher_15k_proxy')}

主数据切片总样本（抽样内）：{json.dumps(r['primary_v10_teacher_15k_proxy']['slice_diag_total_sampled'], ensure_ascii=False)}；
holdout 切分：{json.dumps(r['primary_v10_teacher_15k_proxy']['slice_eval_diag'], ensure_ascii=False)}。

### 4.2 次数据集（style teacher 396 局 · 真值 outcome · holdout）

{table('secondary_v10_style_teacher_true_outcome')}

次数据切片总样本：{json.dumps(r['secondary_v10_style_teacher_true_outcome']['slice_diag_total_sampled'], ensure_ascii=False)}；
holdout 切分：{json.dumps(r['secondary_v10_style_teacher_true_outcome']['slice_eval_diag'], ensure_ascii=False)}。

## 5. 判读（探针级，不下大结论）

- 主数据集：B/C 判读 = **{v['overall']['primary_v10_teacher_15k_proxy']}**。
- 真值验证集：B/C 判读 = **{v['overall']['secondary_v10_style_teacher_true_outcome']}**。
- 逐切片标签：`{json.dumps({k: {s: v2.get('label') for s, v2 in d.items()} for k, d in v.items() if k != 'overall'}, ensure_ascii=False)}`。
- 注意：主数据集标签为代理（value_target 末决策比较）；次数据集为真实胜负但样本小/池窄；
  两者一致才支持「长期价值/牺牲估值」线值得投训练头；不一致时登记为未决/负结果而非下结论。
- 切片未控制回合阶段/剩余命格（v9/v10 特征含命格）；B/C 的高 AUC 可能部分反映「终局状态可预测性」，
  不直接等价于长线规划信号；低样本/低局数切片（见 JSON `low_power`）仅作描述。

## 6. 缺口与未验项

""" + "\n".join(f"- {x}" for x in r["unverified"]) + "\n\n" + \
        "## 7. 降级登记\n\n" + "\n".join(
            f"- `{d['code']}`：{d['detail']}" for d in r["degradations"]) + "\n"


if __name__ == "__main__":
    raise SystemExit(main())
