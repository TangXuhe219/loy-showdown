# -*- coding: utf-8 -*-
"""按 avatar_region_spec.json 常量生成所有标定档的头像区域（跨档统一机制）。

规则：h/step/y 相对屏幕高度恒定；w_px = K_wh × h_px（宽高比恒定）；列中心相对宽度恒定（左右镜像）。
改动常量表后重跑本脚本即可全档同步（改一处、全档生效的单一真相源机制）。
每档只更新 *_pet_*_avatar / ally|enemy_pet_avatar / battle7_* 键；旧值备份至
exports/avatar_box_diagnosis/backup_before_gen.json（追加式，含时间戳）。
用法：python tools/recognition_eval/generate_avatar_regions.py [--dry]
"""
import argparse
import datetime
import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SPEC = REPO / "assets/config/avatar_region_spec.json"
CONFIG_DIR = REPO / "assets/config"
BACKUP = REPO / "exports/avatar_box_diagnosis/backup_before_gen.json"
RES_RE = re.compile(r"regions_[a-z]+_[\d_]+\((\d+)x(\d+)\)\.json$")


def build_regions(spec, W, H):
    out = {}
    for scene, s in spec["scenes"].items():
        h_px = s["h_ratio"] * H
        w_px = s["K_wh"] * h_px
        if scene == "lineup":
            for i in range(1, s["slots"] + 1):
                cy = (s["first_row_center_y_ratio"] + (i - 1) * s["step_ratio"]) * H
                for side, cxk in (("left", "left_center_x_ratio"), ("right", "right_center_x_ratio")):
                    cx = s[cxk] * W
                    out[f"{side}_pet_{i}_avatar"] = {
                        "left_ratio": round(cx - w_px / 2 / W, 4),
                        "top_ratio": round(cy - h_px / 2 / H, 4),
                        "width_ratio": round(w_px / W, 4),
                        "height_ratio": round(h_px / H, 4),
                    }
        elif scene == "battle":
            cy = s["center_y_ratio"] * H
            keys = [("ally_pet_avatar", "ally_center_x_ratio"), ("enemy_pet_avatar", "enemy_center_x_ratio")]
            for base, cxk in keys:
                cx = s[cxk] * W
                geo = {"left_ratio": round(cx - w_px / 2 / W, 4),
                       "top_ratio": round(cy - h_px / 2 / H, 4),
                       "width_ratio": round(w_px / W, 4),
                       "height_ratio": round(h_px / H, 4)}
                out[base] = geo
                if s.get("sync_battle7"):
                    out["battle7_" + base] = dict(geo)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry", action="store_true", help="只打印不写入")
    args = ap.parse_args()
    spec = json.loads(SPEC.read_text(encoding="utf-8"))
    backup_doc = json.loads(BACKUP.read_text(encoding="utf-8")) if BACKUP.exists() else {}
    stamp = datetime.date.today().isoformat()
    updated = []
    for f in sorted(CONFIG_DIR.glob("regions_*.json")):
        m = RES_RE.search(f.name)
        if not m:
            continue
        W, H = int(m.group(1)), int(m.group(2))
        doc = json.loads(f.read_text(encoding="utf-8"))
        regions = doc["regions"]
        gen = build_regions(spec, W, H)
        hit = {k for k in gen if k in regions}
        if not hit:
            continue
        key = f"{stamp}:{f.name}"
        backup_doc[key] = {k: {x: regions[k][x] for x in
                               ("left_ratio", "top_ratio", "width_ratio", "height_ratio")} for k in hit}
        for k in hit:
            regions[k].update(gen[k])
        if not args.dry:
            f.write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")
        updated.append((f.name, W, H, len(hit)))
    if not args.dry:
        BACKUP.parent.mkdir(parents=True, exist_ok=True)
        BACKUP.write_text(json.dumps(backup_doc, ensure_ascii=False, indent=1), encoding="utf-8")
    for name, W, H, n in updated:
        print(f"{'[dry] ' if args.dry else ''}{name} ({W}x{H}): {n} 区域已{'生成(未写入)' if args.dry else '更新'}")
    print(f"共 {len(updated)} 档 | 备份追加 -> {BACKUP.name}")


if __name__ == "__main__":
    main()
