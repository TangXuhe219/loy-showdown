# -*- coding: utf-8 -*-
"""把 realign_proposal.json 写入两个标定桶（带列对齐校验）：
同列（左/右）槽位 left_ratio 应一致；检测离群（>0.005）或缺失的槽位回退列中位数。
只改 lineup_selection 的 {left,right}_pet_{1..6}_avatar 四个 ratio，其余键不动。
旧值存 exports/avatar_box_diagnosis/backup_before_realign.json。
"""
import json
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
PROPOSAL = REPO / "exports/avatar_box_diagnosis/realign_proposal.json"
OUT_BACKUP = REPO / "exports/avatar_box_diagnosis/backup_before_realign.json"
BUCKETS = {
    "2_33": REPO / "assets/config/regions_mobile_2_33(2670x1200).json",
    "2_17": REPO / "assets/config/regions_mobile_2_17(2340x1080).json",
}
COL_TOL = 0.005


def median(xs):
    xs = sorted(xs)
    n = len(xs)
    return xs[n // 2] if n % 2 else (xs[n // 2 - 1] + xs[n // 2]) / 2


def main():
    prop = json.loads(PROPOSAL.read_text(encoding="utf-8"))
    backup = {}
    for bname, bpath in BUCKETS.items():
        doc = json.loads(bpath.read_text(encoding="utf-8"))
        regions = doc["regions"]
        keys = [f"{side}_pet_{i}_avatar" for side in ("left", "right") for i in range(1, 7)]

        # 列对齐：该桶两列各自的 left_ratio 候选（来自提案）
        col_vals = {"left": [], "right": []}
        for k in keys:
            side = k.split("_")[0]
            p = prop.get(f"{bname}:{k}")
            if p:
                col_vals[side].append(p["new"]["left_ratio"])
        col_med = {s: median(v) for s, v in col_vals.items() if v}

        for k in keys:
            side = k.split("_")[0]
            old = {x: regions[k][x] for x in
                   ("left_ratio", "top_ratio", "width_ratio", "height_ratio")}
            backup[f"{bname}:{k}"] = old
            p = prop.get(f"{bname}:{k}")
            new = dict(p["new"]) if p else None
            if new:
                # 列对齐校验：left_ratio 离列中位数超过容差 → 回退列中位数（宽用列中位宽）
                if abs(new["left_ratio"] - col_med[side]) > COL_TOL:
                    print(f"  [列对齐修正] {bname}:{k} left {new['left_ratio']} -> {col_med[side]}")
                    w_med = median([prop[f'{bname}:{kk}']["new"]["width_ratio"]
                                    for kk in keys if kk.startswith(side) and f"{bname}:{kk}" in prop
                                    and abs(prop[f'{bname}:{kk}']["new"]["left_ratio"] - col_med[side]) <= COL_TOL])
                    new["left_ratio"] = round(col_med[side], 4)
                    new["width_ratio"] = round(w_med, 4)
            else:
                # 缺失（检测样本不足）：left/width 用列中位数，top/height 保留旧值
                w_med = median([prop[f'{bname}:{kk}']["new"]["width_ratio"]
                                for kk in keys if kk.startswith(side) and f"{bname}:{kk}" in prop]) if col_vals[side] else None
                if w_med is None:
                    print(f"  [跳过] {bname}:{k} 列内无可用提案")
                    continue
                print(f"  [缺失填补] {bname}:{k} 用列中位数 left={col_med[side]:.4f} width={w_med:.4f}")
                new = {"left_ratio": round(col_med[side], 4),
                       "top_ratio": old["top_ratio"],
                       "width_ratio": round(w_med, 4),
                       "height_ratio": old["height_ratio"]}
            regions[k].update(new)
        bpath.write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"{bname} written: {bpath.name}")
    OUT_BACKUP.write_text(json.dumps(backup, ensure_ascii=False, indent=1), encoding="utf-8")
    print("backup ->", OUT_BACKUP)


if __name__ == "__main__":
    main()
