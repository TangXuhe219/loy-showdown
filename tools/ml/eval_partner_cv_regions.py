# -*- coding: utf-8 -*-
"""复现博士 cv_regions 版在实战验证集上的成绩（对账用户转达的 81.25%/93.75%）。

三种口径：原图 / 博士调参（容差24·边缘0·留白0·面积2.5%）/ 交付默认（容差8·边缘1）。
评分口径与 tools/ml/eval_avatar_classifier_realframes.py 一致：
top-k 内命中 pet_name 且（真值形态为空或 form_name 一致）。
"""
import csv
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
PARTNER = REPO / "temp_references/avatar_classifier_cv_regions/avatar_classifier_cv_regions"
sys.path.insert(0, str(PARTNER))

from PIL import Image  # noqa: E402
from infer import AvatarRecognizer  # noqa: E402
from preprocess import extract_pet  # noqa: E402

EVAL_DIR = REPO / "exports/ml_pack_partner_v2_1/eval_realframes"
TRUTH = EVAL_DIR / "truth.csv"
OUT = REPO / "tools/ml/partner_cv_regions_recheck.json"


def hit(identities, pet, form):
    for x in identities:
        if (x.get("pet_name") or "").strip() != pet:
            continue
        if form == "" or (x.get("form_name") or "").strip() == form:
            return True
    return False


def run(rec, rows, mode):
    stats = {"n": 0, "top1": 0, "top5": 0}
    fails = []
    for t in rows:
        pet = t["pet_name"].strip()
        form = (t["form_name"] or "").strip()
        with Image.open(EVAL_DIR / t["file"]) as im:
            if mode == "raw":
                preds = rec.predict(im)["predictions"]
            else:
                tol, prot = (24, 0) if mode == "tuned" else (8, 1)
                ext = extract_pet(im, tolerance=tol, padding=0, protect=prot, min_area=0.025)
                preds = rec.predict(ext.model_image)["predictions"]
        stats["n"] += 1
        t1 = preds[0]["identities"] if preds else []
        t5 = [i for p in preds for i in p["identities"]]
        ok1 = bool(t1) and hit(t1, pet, form)
        ok5 = ok1 or (bool(t5) and hit(t5, pet, form))
        if ok1:
            stats["top1"] += 1
        elif ok5:
            stats["top5"] += 1
        # 翻案明细按 top1 成败记录（top5 全不中的也留在失败清单）
        if not ok1:
            fails.append({"file": t["file"], "truth": f"{pet}|{form}",
                          "top5_hit": ok5,
                          "top1": [f"{x.get('pet_name')}|{x.get('form_name') or ''}"
                                   for x in t1[:2]]})
    return stats, fails


def main():
    rows = list(csv.DictReader(open(TRUTH, encoding="utf-8-sig")))
    rec = AvatarRecognizer(PARTNER / "artifacts")
    report = {}
    fails_by = {}
    for mode, label in (("raw", "原图"), ("tuned", "调参24/0/0/2.5"), ("default", "默认8/1")):
        stats, fails = run(rec, rows, mode)
        report[mode] = {"label": label, **stats,
                        "top1_rate": round(stats["top1"] / stats["n"], 4),
                        "top5_rate": round((stats["top1"] + stats["top5"]) / stats["n"], 4)}
        fails_by[mode] = fails
        print(f"{label}: top1 {stats['top1']}/{stats['n']} ({stats['top1']/stats['n']:.2%})  "
              f"top5 {(stats['top1']+stats['top5'])}/{stats['n']} ({(stats['top1']+stats['top5'])/stats['n']:.2%})")
    # 调参版相对原图的翻案明细（top1 层面）
    raw_fail = {f["file"] for f in fails_by["raw"]}
    tuned_fail = {f["file"] for f in fails_by["tuned"]}
    report["tuned_fixed_vs_raw"] = sorted(raw_fail - tuned_fail)
    report["tuned_broke_vs_raw"] = sorted(tuned_fail - raw_fail)
    print(f"\n调参版救回 {len(report['tuned_fixed_vs_raw'])} 张、弄坏 {len(report['tuned_broke_vs_raw'])} 张（top1，相对原图）")
    OUT.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"report -> {OUT}")


if __name__ == "__main__":
    main()
