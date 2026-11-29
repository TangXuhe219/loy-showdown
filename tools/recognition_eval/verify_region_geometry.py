# -*- coding: utf-8 -*-
"""标定规范关系自动验收：校验各档 regions 的 avatar 键是否符合
docs/标定规范_圆锚定与框推导_v1.md 的规范关系，输出 PASS/FAIL 明细。

校验项：
  A. 全部 ratio ∈ (0,1)（防像素污染）
  B. lineup：每列行距均匀（相邻 top 差极差 ≤0.002）
  C. lineup：左右框宽高一致（镜像 UI 同尺寸）
  D. lineup：左右镜像对称 |左列中心x − (1−右列中心x)| ≤ 0.003
  E. lineup：框高/行距 ∈ [0.95, 1.10]（精灵占满槽位规范）
  F. lineup：框宽/框高 ∈ [0.40, 0.55]（立绘比例带）
  G. battle：ally/enemy 宽高一致；battle7_* 与 battle 键完全一致
用法：python tools/recognition_eval/verify_region_geometry.py
"""
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CONFIG_DIR = REPO / "assets/config"


def check_bucket(path):
    regs = json.loads(path.read_text(encoding="utf-8"))["regions"]
    errs = []
    avatar_keys = [k for k in regs if k.endswith("_avatar")]
    for k in avatar_keys:
        for f in ("left_ratio", "top_ratio", "width_ratio", "height_ratio"):
            if not 0 < regs[k][f] < 1:
                errs.append(f"A {k}.{f}={regs[k][f]} 非法（疑似像素污染）")
    # lineup
    lkeys = [f"left_pet_{i}_avatar" for i in range(1, 7)]
    rkeys = [f"right_pet_{i}_avatar" for i in range(1, 7)]
    if all(k in regs for k in lkeys + rkeys):
        for side, keys in (("左", lkeys), ("右", rkeys)):
            tops = [regs[k]["top_ratio"] for k in keys]
            steps = [tops[i + 1] - tops[i] for i in range(5)]
            if max(steps) - min(steps) > 0.002:
                errs.append(f"B {side}列行距不均匀: {[round(s,4) for s in steps]}")
        lw = {regs[k]["width_ratio"] for k in lkeys}
        rw = {regs[k]["width_ratio"] for k in rkeys}
        lh = {regs[k]["height_ratio"] for k in lkeys}
        rh = {regs[k]["height_ratio"] for k in rkeys}
        if lw != rw or lh != rh:
            errs.append(f"C 左右尺寸不一致: L{lw}{lh} R{rw}{rh}")
        lcx = regs[lkeys[0]]["left_ratio"] + regs[lkeys[0]]["width_ratio"] / 2
        rcx = regs[rkeys[0]]["left_ratio"] + regs[rkeys[0]]["width_ratio"] / 2
        if abs(lcx - (1 - rcx)) > 0.003:
            errs.append(f"D 镜像对称偏差 {abs(lcx-(1-rcx)):.4f} 超阈")
        step = (regs[lkeys[-1]]["top_ratio"] + regs[lkeys[-1]]["height_ratio"] / 2) - \
               (regs[lkeys[0]]["top_ratio"] + regs[lkeys[0]]["height_ratio"] / 2)
        step /= 5
        h = regs[lkeys[0]]["height_ratio"]
        if not 0.95 <= h / step <= 1.10:
            errs.append(f"E 框高/行距={h/step:.3f} 超出 [0.95,1.10]")
        w = regs[lkeys[0]]["width_ratio"]
        if not 0.40 <= w / h <= 0.55:
            errs.append(f"F 框宽/高={w/h:.3f} 超出 [0.40,0.55]")
    # battle
    if "ally_pet_avatar" in regs and "enemy_pet_avatar" in regs:
        a, e = regs["ally_pet_avatar"], regs["enemy_pet_avatar"]
        if (a["width_ratio"], a["height_ratio"]) != (e["width_ratio"], e["height_ratio"]):
            errs.append("G battle 左右尺寸不一致")
        for key in ("ally_pet_avatar", "enemy_pet_avatar"):
            base = a if key.startswith("ally") else e
            b7 = regs.get("battle7_" + key)
            if b7 and (b7["left_ratio"], b7["top_ratio"], b7["width_ratio"], b7["height_ratio"]) != \
                    (base["left_ratio"], base["top_ratio"], base["width_ratio"], base["height_ratio"]):
                errs.append(f"G battle7_{key} 与 battle 不一致")
    return errs


def main():
    all_ok = True
    for path in sorted(CONFIG_DIR.glob("regions_*.json")):
        errs = check_bucket(path)
        status = "PASS" if not errs else f"FAIL ({len(errs)})"
        print(f"{status:10s} {path.name}")
        for e in errs:
            print(f"           - {e}")
            all_ok = False
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
