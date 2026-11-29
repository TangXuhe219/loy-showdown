# -*- coding: utf-8 -*-
"""标定几何全档同步脚本（regions_*.json 的唯一写档入口）。

单一真相源 = assets/config/calibration_geometry.json（用户实测权威 + 全局常量）。
规则：
  - 左右镜像 UI 共用最大宽高（constants 里的 width/height 即 max 后值）；
  - 2_33 档 = 实测权威锚点 + 常量尺寸；
  - 其他档位 = 该档现有锚点（列中心 / 首行中心 / 行距）+ 常量尺寸；
  - battle7 与 battle 共用一套（用户裁定 4/7 技能界面一致）；
  - 写入前校验所有值为 (0,1) 内的 ratio（防像素值污染 ratio 字段的历史事故）。

用法：python tools/recognition_eval/sync_region_geometry.py [--dry-run]
"""
import argparse
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
GEO = REPO / "assets/config/calibration_geometry.json"
CONFIG_DIR = REPO / "assets/config"


def center(r):
    return (r["left_ratio"] + r["width_ratio"] / 2, r["top_ratio"] + r["height_ratio"] / 2)


def apply_region(regs, key, cx, cy, w, h, scene_keys_ok):
    r = regs.get(key)
    if r is None or not scene_keys_ok:
        return False
    r["left_ratio"] = round(cx - w / 2, 4)
    r["top_ratio"] = round(cy - h / 2, 4)
    r["width_ratio"] = round(w, 4)
    r["height_ratio"] = round(h, 4)
    return True


def validate(regs, changed):
    """写档前防污染校验：所有 avatar ratio 必须在 (0,1)。"""
    for key in changed:
        r = regs[key]
        for f in ("left_ratio", "top_ratio", "width_ratio", "height_ratio"):
            v = r[f]
            if not (0 < v < 1):
                raise ValueError(f"非法 ratio（疑似像素污染）: {key}.{f}={v}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    geo = json.loads(GEO.read_text(encoding="utf-8"))
    lu = geo["constants"]["lineup"]
    ba = geo["constants"]["battle"]
    anchors = geo["anchors_2_33"]

    for path in sorted(CONFIG_DIR.glob("regions_*.json")):
        doc = json.loads(path.read_text(encoding="utf-8"))
        regs = doc["regions"]
        changed = []
        is_authority = "2670x1200" in path.name
        # lineup：锚点 = 权威实测 或 该档现有反推；尺寸 = 相对量常量（跨宽高比成立）
        #   框高 = 行距 × K_H（1.029，2_33 实测 左列包络/行距）；框宽 = 框高 × K_WH（0.477）
        #   权威档直接用实测绝对值；其他档按本档行距推导（绝对常量在窄屏会框重叠——2026-10-08 验收发现）
        K_H, K_WH = 1.029, 0.477
        if all(f"{s}_pet_1_avatar" in regs for s in ("left", "right")) and "left_pet_6_avatar" in regs:
            if is_authority:
                lcx = anchors["lineup"]["left_cx"]
                rcx = anchors["lineup"]["right_cx"]
                cy0 = anchors["lineup"]["first_row_cy"]
                step = lu["step_ratio"]
                w, h = lu["width_ratio"], lu["height_ratio"]
            else:
                lcx, cy0 = center(regs["left_pet_1_avatar"])
                rcx, _ = center(regs["right_pet_1_avatar"])
                l6cy = center(regs["left_pet_6_avatar"])[1]
                step = (l6cy - cy0) / 5
                h = step * K_H
                w = h * K_WH
            for i in range(1, 7):
                cy = cy0 + (i - 1) * step
                for cx, side in ((lcx, "left"), (rcx, "right")):
                    if apply_region(regs, f"{side}_pet_{i}_avatar", cx, cy, w, h, True):
                        changed.append(f"{side}_pet_{i}_avatar")
        # battle + battle7：锚点 = 权威 或 现有中心；尺寸 = 常量
        if "ally_pet_avatar" in regs:
            if is_authority:
                acx = anchors["battle"]["ally_cx"]
                ecx = anchors["battle"]["enemy_cx"]
                bcy = anchors["battle"]["cy"]
            else:
                acx, bcy = center(regs["ally_pet_avatar"])
                ecx, _ = center(regs["enemy_pet_avatar"])
            w, h = ba["width_ratio"], ba["height_ratio"]
            for cx, key in ((acx, "ally_pet_avatar"), (ecx, "enemy_pet_avatar")):
                for full in (key, "battle7_" + key):
                    if apply_region(regs, full, cx, bcy, w, h, True):
                        changed.append(full)
        if not changed:
            continue
        validate(regs, changed)
        if args.dry_run:
            print(f"[dry] {path.name}: {len(changed)} 键将更新")
        else:
            path.write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"{path.name}: {len(changed)} 键已同步（{'权威锚点' if is_authority else '本档锚点+全局常量'}）")
    print("done")


if __name__ == "__main__":
    sys.exit(main())
