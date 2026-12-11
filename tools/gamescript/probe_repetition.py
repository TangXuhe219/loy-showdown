"""S1 前置探针（ADR-466 D5 / RM-AI-008）：语料动作序列重复率——「语料脚本性」定量。

用法（必须在仓库根目录运行；脚本零文件写，结果 JSON 打到 stdout）：
  python -I tools/gamescript/probe_repetition.py
  # 需要落盘时：python -I tools/gamescript/probe_repetition.py > docs/data/gamescript/s1_probe_data.json
  # （人读报告 docs/data/gamescript/s1_probe_report.md 由会话按本 JSON 撰写入库）

只读输入（相对仓库根的字面量路径）：
  docs/collab/damage_dataset_20261130/battle_roster.jsonl   六槽阵容 + cluster 映射（107 局）
  docs/collab/damage_dataset_20261130/battle_events.jsonl   动作流 cast/switch/weather/resonance（94 局）
  assets/seed_data/skills.json                              game_skill_id -> 技能名

口径（脚本内单点，报告同步说明）：
  - 样本 = 会话 × 侧；侧 = roster sides[].slots[].cluster 的并集（不判我/敌，两侧都是打法样本）；
  - 动作 token（按 turn, frame_seq, t_ms 排序）：`施:<技能名>` / `换:<目标名>` / `首领化:<道具名>`；
    weather 是场级事件无施放侧，只进开局信号统计不进动作序列；
    resonance.pet 按集群号归属侧（若 pet ∈ 某侧 clusters；否则丢弃并在结果计数）；
  - 指纹 = 六槽 confId 升序元组（顺序无关）；镜像局两侧同队自然归同组；
  - 组内重复 = 前 k token 的众数一致率 + 两两 LCP；跨组对照对给基线。
确定性：采样为固定步进索引（无随机数）。
"""
import json
import os
import collections

ROSTER = "docs/collab/damage_dataset_20261130/battle_roster.jsonl"
EVENTS = "docs/collab/damage_dataset_20261130/battle_events.jsonl"
SKILLS = "assets/seed_data/skills.json"


def load_lines(path):
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                yield json.loads(line)


def step_pairs(seq_len, count, stride_a=97, stride_b=61):
    """确定性采样对：固定步进索引，无随机数。"""
    out = []
    if seq_len < 2:
        return out
    for k in range(count):
        i = (k * stride_a) % seq_len
        j = (k * stride_b + 29) % seq_len
        if i != j:
            out.append((i, j))
    return out


def lcp(a, b):
    n = min(len(a), len(b))
    i = 0
    while i < n and a[i] == b[i]:
        i += 1
    return i


def modal_rate(group, k):
    heads = collections.Counter(tuple(s["tokens"][:k]) for s in group)
    modal, cnt = heads.most_common(1)[0]
    return cnt / len(group), modal


def weighted(pairs, groups):
    num = den = 0.0
    for fp, v in pairs:
        w = len(groups[fp])
        num += v * w
        den += w
    return num / den if den else 0.0


def main():
    if not (os.path.isfile(ROSTER) and os.path.isfile(EVENTS) and os.path.isfile(SKILLS)):
        raise SystemExit("输入缺失：请在仓库根目录运行（python -I tools/gamescript/probe_repetition.py）")

    skill_name = {}
    with open(SKILLS, encoding="utf-8") as f:
        for s in json.load(f)["skills"]:
            skill_name[s["game_skill_id"]] = s["name"]
            skill_name[s["id"]] = s["name"]

    # roster -> 侧表
    rosters = {}  # session -> [{label, cluster->slot, fp_conf, fp_names}]
    for r in load_lines(ROSTER):
        sides = []
        for side in r.get("sides", []):
            clusters = {}
            for slot in side.get("slots", []):
                c = slot.get("cluster")
                if c is None:
                    continue
                clusters[c] = {"name": slot.get("name") or "?", "confId": slot.get("confId")}
            fp_conf = tuple(sorted(v["confId"] for v in clusters.values() if v["confId"]))
            fp_names = "/".join(v["name"] for _, v in sorted(clusters.items()))
            sides.append({"label": side.get("label"), "clusters": clusters, "fp": fp_conf, "names": fp_names})
        rosters[r["session"]] = sides

    # events -> 每侧动作序列 + 场级信号
    ev_sessions = collections.defaultdict(list)
    for e in load_lines(EVENTS):
        ev_sessions[e["session"]].append(e)
    for evs in ev_sessions.values():
        evs.sort(key=lambda e: (e.get("turn") or 0, e.get("frame_seq") or 0, e.get("t_ms") or 0))

    samples = []
    dropped = {"resonance_side_unknown": 0, "cluster_unknown": 0}
    weather_turns = {}   # session -> first weather turn
    resonance_turns = {} # session -> first resonance turn
    for sess, evs in ev_sessions.items():
        sides = rosters.get(sess)
        if not sides:
            continue

        def side_of(cluster):
            for i, s in enumerate(sides):
                if cluster in s["clusters"]:
                    return i
            return None

        toks = [[] for _ in sides]
        for e in evs:
            k = e.get("kind")
            if k == "cast":
                si = side_of(e.get("actor"))
                if si is None:
                    dropped["cluster_unknown"] += 1
                    continue
                toks[si].append("施:" + skill_name.get(e.get("skill"), str(e.get("skill"))))
            elif k == "switch":
                si = side_of(e.get("from"))
                if si is None:
                    si = side_of(e.get("to"))
                if si is None:
                    dropped["cluster_unknown"] += 1
                    continue
                tgt = sides[si]["clusters"].get(e.get("to"), {}).get("name", str(e.get("to")))
                toks[si].append("换:" + tgt)
            elif k == "resonance":
                t = e.get("turn", 99)
                if sess not in resonance_turns or t < resonance_turns[sess]:
                    resonance_turns[sess] = t
                si = side_of(e.get("pet"))
                if si is None:
                    dropped["resonance_side_unknown"] += 1
                    continue
                toks[si].append("首领化:" + str(e.get("name", "?")))
            elif k == "weather":
                t = e.get("turn", 99)
                if sess not in weather_turns or t < weather_turns[sess]:
                    weather_turns[sess] = t
        for si, s in enumerate(sides):
            samples.append({
                "session": sess, "side": s["label"], "fp": s["fp"], "names": s["names"],
                "tokens": toks[si], "n_tokens": len(toks[si]),
            })

    # ---- 指纹分组 ----
    groups = collections.defaultdict(list)
    for smp in samples:
        if smp["n_tokens"] > 0 and smp["fp"]:
            groups[smp["fp"]].append(smp)
    fp_names_map = {fp: g[0]["names"] for fp, g in groups.items()}
    group_sizes = sorted(((len(g), fp) for fp, g in groups.items()), reverse=True)

    within = {"k3": [], "k4": [], "k6": [], "lcp_pairs": []}
    group_rows = []
    for n, fp in group_sizes:
        if n < 2:
            continue
        g = groups[fp]
        r3, m3 = modal_rate(g, 3)
        r4, m4 = modal_rate(g, 4)
        r6, m6 = modal_rate(g, 6)
        within["k3"].append((fp, r3))
        within["k4"].append((fp, r4))
        within["k6"].append((fp, r6))
        if len(g) <= 40:
            pairs = [(g[i], g[j]) for i in range(len(g)) for j in range(i + 1, len(g))]
        else:
            pairs = [(g[i], g[j]) for i, j in step_pairs(len(g), 200)]
        ls = [lcp(a["tokens"], b["tokens"]) for a, b in pairs]
        within["lcp_pairs"].extend((fp, x) for x in ls)
        group_rows.append({
            "n": n, "names": fp_names_map[fp],
            "rate3": round(r3, 4), "rate4": round(r4, 4), "rate6": round(r6, 4),
            "lcp_mean": round(sum(ls) / len(ls), 2) if ls else None,
            "modal4": " → ".join(m4),
            "modal6": " → ".join(m6),
        })
    group_rows.sort(key=lambda r: (-r["n"], r["names"]))

    multi = [x for x in group_rows if x["n"] >= 2]
    w_k3 = weighted(within["k3"], groups)
    w_k4 = weighted(within["k4"], groups)
    w_k6 = weighted(within["k6"], groups)
    w_lcp = round(sum(v for _, v in within["lcp_pairs"]) / max(1, len(within["lcp_pairs"])), 2)

    # 跨组基线（确定性步进采样）
    all_smp = [s for g in groups.values() for s in g]
    cross = []
    for i, j in step_pairs(len(all_smp), 3000):
        a, b = all_smp[i], all_smp[j]
        if a["fp"] != b["fp"]:
            cross.append(lcp(a["tokens"], b["tokens"]))
    cross_lcp = round(sum(cross) / max(1, len(cross)), 2)

    # 全局 top 4-gram（前 10 token 内）
    ngram = collections.Counter()
    for s in all_smp:
        t = s["tokens"][:10]
        for i in range(len(t) - 3):
            ngram[tuple(t[i:i + 4])] += 1

    # 开局信号
    n_sess_ev = len(ev_sessions)
    w_early = sum(1 for t in weather_turns.values() if t <= 5)
    w_any = len(weather_turns)
    r_early = sum(1 for t in resonance_turns.values() if t <= 5)
    r_any = len(resonance_turns)

    data = {
        "schema": "gamescript_s1_probe/v1",
        "inputs": {"roster_sessions": len(rosters), "event_sessions": n_sess_ev,
                   "event_only_not_in_roster": sorted(set(ev_sessions) - set(rosters))},
        "samples": {"total": len(samples), "with_tokens": len(all_smp),
                    "unique_fingerprints": len(groups), "fingerprints_n_ge2": len(multi),
                    "dropped": dropped},
        "within_group": {"k3_modal_rate_weighted": round(w_k3, 4), "k4_modal_rate_weighted": round(w_k4, 4),
                         "k6_modal_rate_weighted": round(w_k6, 4), "lcp_mean": w_lcp},
        "cross_group": {"lcp_mean": cross_lcp, "pairs": len(cross)},
        "opening_signals": {"weather_any": w_any, "weather_turn_le_5": w_early,
                            "resonance_any": r_any, "resonance_turn_le_5": r_early,
                            "event_sessions": n_sess_ev},
        "top_4grams": [{"seq": " → ".join(k), "count": v} for k, v in ngram.most_common(15)],
        "top_groups": group_rows[:12],
    }
    print(json.dumps(data, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
