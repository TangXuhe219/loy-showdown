# -*- coding: utf-8 -*-
"""用真实设备首发截图评估博士交付的头像分类器（temp_references/avatar_classifier）。

测试素材 = tools/recognition_eval/samples/starter_frames/（20 帧 2670x1200 实机截图）
真值 = tools/recognition_eval/labels/starter_frames_labels.json（人工目视确认 2026-09-12）
裁剪框 = assets/config/regions_mobile_2_33(2670x1200).json 的 lineup_selection 头像区域

产出：逐槽 top1/top5 的「精灵名命中」与「精灵名+形态完整命中」统计 + 失败明细。

用法（须用带 onnxruntime 的解释器，如博士环境）：
  D:/software_for_acada/envs/learn/python.exe tools/ml/eval_avatar_classifier_realframes.py
"""
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CLASSIFIER_DIR = REPO / "temp_references/avatar_classifier/avatar_classifier"
sys.path.insert(0, str(CLASSIFIER_DIR))

from infer import AvatarRecognizer  # noqa: E402
from PIL import Image  # noqa: E402

REGIONS_JSON = REPO / "assets/config/regions_mobile_2_33(2670x1200).json"
LABELS_JSON = REPO / "tools/recognition_eval/labels/starter_frames_labels.json"
FRAMES_DIR = REPO / "tools/recognition_eval/samples/starter_frames"
REPORT_OUT = REPO / "tools/ml/avatar_classifier_realframe_report.json"

FRAME_W, FRAME_H = 2670, 1200


def slot_box(regions: dict, side: str, slot: int, w: int, h: int):
    r = regions[f"{side}_pet_{slot}_avatar"]
    left = round(r["left_ratio"] * w)
    top = round(r["top_ratio"] * h)
    return (left, top, left + round(r["width_ratio"] * w), top + round(r["height_ratio"] * h))


def norm_name(s):
    return (s or "").strip()


def hit(identities, pet: str, form: str):
    """identities 中是否存在 (pet_name[, form_name]) 与真值一致的候选。"""
    for x in identities:
        if norm_name(x.get("pet_name")) != pet:
            continue
        if form == "" or norm_name(x.get("form_name")) == form:
            return True
    return False


def main():
    regions = json.loads(REGIONS_JSON.read_text(encoding="utf-8"))["regions"]
    frames = json.loads(LABELS_JSON.read_text(encoding="utf-8"))["frames"]
    rec = AvatarRecognizer(CLASSIFIER_DIR / "artifacts")

    stats = {"slots": 0, "top1_pet": 0, "top1_full": 0, "top5_pet": 0, "top5_full": 0}
    failures = []
    for fr in frames:
        img_path = FRAMES_DIR / fr["sourceImage"]
        with Image.open(img_path) as im:
            if im.size != (FRAME_W, FRAME_H):
                print(f"note: {fr['sourceImage']} size {im.size} !=标定档 {FRAME_W}x{FRAME_H}，按比例换算")
            for side, team in (("left", fr["myTeam"]), ("right", fr["enemyTeam"])):
                for member in team:
                    slot = member["slot"]
                    pet, form = norm_name(member["petName"]), norm_name(member.get("formName") or "")
                    preds = rec.predict(im, slot_box(regions, side, slot, *im.size), top_k=5)["predictions"]
                    stats["slots"] += 1
                    t1 = preds[0]["identities"] if preds else []
                    t5 = [i for p in preds for i in p["identities"]]
                    ok1p = hit(t1, pet, form) if t1 else False
                    # top1 完整命中按 top1 类内身份判定（form 空真值只要求 pet 命中即可记 full？不——
                    # full = top1 类内存在 pet+form 全对的身份；pet 命中单独统计）
                    ok1f = any(norm_name(x.get("pet_name")) == pet and (
                        form == "" or norm_name(x.get("form_name")) == form) for x in t1) if t1 else False
                    ok5p = hit(t5, pet, form) if t5 else False
                    ok5f = any(norm_name(x.get("pet_name")) == pet and (
                        form == "" or norm_name(x.get("form_name")) == form) for x in t5) if t5 else False
                    stats["top1_pet"] += ok1p
                    stats["top1_full"] += ok1f
                    stats["top5_pet"] += ok5p
                    stats["top5_full"] += ok5f
                    if not ok5f:
                        failures.append({
                            "frame": fr["id"], "side": side, "slot": slot,
                            "truth": f"{pet}|{form}",
                            "top3": [{"score": round(p["score"], 4),
                                      "form_id": p["form_id"],
                                      "ids": [f"{x['pet_name']}|{x.get('form_name') or ''}" for x in p["identities"]]}
                                     for p in preds[:3]],
                        })

    n = max(1, stats["slots"])
    summary = {
        "frames": len(frames), "slots_total": stats["slots"],
        "top1_pet_rate": round(stats["top1_pet"] / n, 4),
        "top1_full_rate": round(stats["top1_full"] / n, 4),
        "top5_pet_rate": round(stats["top5_pet"] / n, 4),
        "top5_full_rate": round(stats["top5_full"] / n, 4),
        "failures": failures,
    }
    REPORT_OUT.write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({k: v for k, v in summary.items() if k != "failures"}, ensure_ascii=False, indent=1))
    print(f"failures({len(failures)}):")
    for f in failures:
        print(" ", f["frame"], f["side"], f"slot{f['slot']}", "truth=", f["truth"],
              "->", [f"{p['ids'][0]}({p['score']})" for p in f["top3"][:2]])


if __name__ == "__main__":
    main()
