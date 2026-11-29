# -*- coding: utf-8 -*-
"""导出 ML 预训练用精灵头像包（WHU 博士合作 · 视觉契约 224RGB 第一批素材）。

数据链（单一真相源 → 打包）：
  assets/seed_data/pets.json            621 forms（form_id / game_base_conf_id / 名称 / has_shiny）
  desktop/web/.../petHeadBigMap.ts      名称key → 拼音文件名（head_big 256px 高清，优先）
  desktop/web/.../petHeadMap.ts         同上（head 128px 标清，兜底）
  assets/images/icons/pets/head_big/    实际图片（异色 = 基础名 + _yise 后缀，运行时同规则拼接）

产物（exports/ml_avatar_pack_v1/）：
  images/{form_id}.webp          普通头像
  images/{form_id}__shiny.webp   异色头像（归属 = 同基础名所属 form）
  manifest.csv / manifest.json   形态级映射表（训练标签 ↔ form_id/conf_id/名称）
  audit/*.csv                    全量资源归属审计
  README.md                      口径说明

用法：python tools/export_ml_avatar_pack.py [--out exports/ml_avatar_pack_v1] [--zip]
"""
import argparse
import csv
import hashlib
import json
import re
import shutil
import sys
from collections import defaultdict
from pathlib import Path

from PIL import Image

REPO = Path(__file__).resolve().parent.parent
PETS_JSON = REPO / "assets/seed_data/pets.json"
BIG_MAP_TS = REPO / "desktop/web/packages/web-app/src/data/petHeadBigMap.ts"
HEAD_MAP_TS = REPO / "desktop/web/packages/web-app/src/data/petHeadMap.ts"
DIR_BIG = REPO / "assets/images/icons/pets/head_big"
DIR_HEAD = REPO / "assets/images/icons/pets/head"
PHASH_INDEX = REPO / "assets/data/head_phash_index.json"
# Bwiki 异色头像补充缓存（tools/ml/fetch_bwiki_shiny_avatars.py 产出，alt="{精灵名}异色头像" 128px）
BWIKI_CACHE = REPO / "exports/bwiki_shiny_cache"

SHINY_SUFFIX = "_yise"
SRC_PREFIX = {"head_big": "assets/images/icons/pets/head_big",
              "head": "assets/images/icons/pets/head"}


def parse_ts_asset_map(path: Path) -> dict:
    """从 sync_web_assets.py 生成的 TS map 中抽取 'key': 'value' 对。"""
    text = path.read_text(encoding="utf-8")
    pairs = re.findall(r"'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'", text)
    return {k.strip(): v.strip() for k, v in pairs}


def form_key(pet_name: str, form_type: str, form_name: str) -> str:
    return f"{pet_name}|{form_type}|{form_name}"


def build_stem_index(d: Path) -> dict:
    """目录 → {不含扩展名的文件名: 路径}。查表取文件，代码不拼源路径。"""
    return {f.stem: f for f in d.glob("*.webp")}


def img_info(path: Path):
    """返回 (width, height, size_bytes)，坏文件抛异常。"""
    with Image.open(path) as im:
        im.load()
        return im.width, im.height, path.stat().st_size


def content_hash(path: Path) -> str:
    """RGBA 像素级哈希：同分辨率同像素=同图（确定性判定，零猜测）。"""
    with Image.open(path) as im:
        return hashlib.sha256(im.convert("RGBA").tobytes()).hexdigest()[:16]


def norm_stem(name: str) -> str:
    """head 128 与 head_big 256 的同名文件归一（headicon_256_x → headicon_x）。"""
    return name.replace("headicon_256_", "headicon_", 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="exports/ml_avatar_pack_v2")
    ap.add_argument("--zip", action="store_true", help="打包后生成 zip")
    ap.add_argument("--v1", action="store_true", help="按 v1 行为输出（不清洗假异色/不做内容级归并）")
    args = ap.parse_args()

    out = (REPO / args.out).resolve()
    if not out.is_relative_to(REPO):
        sys.exit("out dir must stay inside the repo")
    img_dir = out / "images"
    audit_dir = out / "audit"
    if out.exists():
        shutil.rmtree(out)
    img_dir.mkdir(parents=True)
    audit_dir.mkdir(parents=True)

    big_map = parse_ts_asset_map(BIG_MAP_TS)
    head_map = parse_ts_asset_map(HEAD_MAP_TS)
    idx = {"head_big": build_stem_index(DIR_BIG), "head": build_stem_index(DIR_HEAD)}
    pets_doc = json.loads(PETS_JSON.read_text(encoding="utf-8"))
    pets = pets_doc["pets"]
    print(f"forms source: {len(pets)} families; big_map={len(big_map)} head_map={len(head_map)}; "
          f"files: head_big={len(idx['head_big'])} head={len(idx['head'])}")

    manifest = []          # 每行 = 一张交付图片（form × {normal, shiny}）
    missing = []           # form 有身份但找不到任何头像
    anomalies = []         # 图片损坏
    used_sources = set()   # 已挂接到 form 的源文件（仓库内固定前缀相对路径）
    source_to_rows = defaultdict(list)

    def lookup(tier: str, stem):
        """基础名 → 校验后的源文件路径或 None。只查预建索引。"""
        if not stem:
            return None
        safe_stem = stem.strip()
        if not safe_stem or "/" in safe_stem or "\\" in safe_stem or ".." in safe_stem:
            return None
        return idx[tier].get(safe_stem)

    for family in pets:
        for form in family["forms"]:
            fid = form["id"]
            key = form_key(form["pet_name"], form["form_type"], form.get("form_name") or "")
            base_val = big_map.get(key)
            tier = "head_big"
            if base_val is None:
                # leader 形态 key 前缀历史上存在用 family name 的情况，兜底再试一次
                alt = form_key(family["name"], form["form_type"], form.get("form_name") or "")
                base_val = big_map.get(alt)
            if base_val is None:
                base_val = head_map.get(key)
                tier = "head"
            normal_src = lookup(tier, base_val)
            shiny_src = lookup(tier, (base_val + SHINY_SUFFIX) if base_val else None)
            # 优先层缺失时允许从另一层目录取同名文件兜底
            if normal_src is None and base_val:
                for other in ("head", "head_big"):
                    if other == tier:
                        continue
                    cand = lookup(other, base_val)
                    if cand is not None:
                        normal_src, tier = cand, other
                        shiny_src = lookup(other, base_val + SHINY_SUFFIX)
                        break

            if normal_src is None:
                missing.append({
                    "form_id": fid, "pet_name": form["pet_name"],
                    "form_name": form.get("form_name") or "",
                    "form_type": form["form_type"],
                    "game_base_conf_id": form.get("game_base_conf_id"),
                    "map_key_tried": key, "has_shiny_declared": form.get("has_shiny"),
                })
                continue

            # 异色缺图时用 Bwiki 缓存补充（alt 语义标注，128px 低清，L1-019 已登记口径）
            bwiki_note = ""
            if shiny_src is None:
                bw = BWIKI_CACHE / f"{fid}.png"
                if bw.exists():
                    shiny_src = bw
                    bwiki_note = "bwiki_shiny_128px"

            for shiny, src in ((False, normal_src), (True, shiny_src)):
                if src is None:
                    continue
                try:
                    w, h, nbytes = img_info(src)
                except Exception as e:  # 坏文件不入包
                    anomalies.append({"source_file": src.name, "form_id": fid,
                                      "shiny": shiny, "error": repr(e)})
                    continue
                dest_name = f"{fid}__shiny.webp" if shiny else f"{fid}.webp"
                is_bwiki = shiny and bwiki_note
                if is_bwiki:  # bwiki 源是 png，无损转存为真 webp，保持包内扩展名契约
                    with Image.open(src) as im2:
                        im2.save(img_dir / dest_name, "WEBP", lossless=True)
                else:
                    shutil.copy2(src, img_dir / dest_name)
                row = {
                    "label_file": f"images/{dest_name}",
                    "form_id": fid,
                    "form_uid": form.get("form_uid"),
                    "game_base_conf_id": form.get("game_base_conf_id"),
                    "pokedex_no": form.get("pokedex_no"),
                    "family_id": family.get("family_id"),
                    "pet_name": form["pet_name"],
                    "form_name": form.get("form_name") or "",
                    "form_type": form["form_type"],
                    "is_primary_form": form.get("is_primary_form"),
                    "shiny": shiny,
                    "has_shiny_declared": form.get("has_shiny"),
                    "source_file": (f"exports/bwiki_shiny_cache/{fid}.png" if is_bwiki
                                    else f"{SRC_PREFIX[tier]}/{src.name}"),
                    "source_tier": "bwiki_shiny" if is_bwiki else tier,
                    "width": w,
                    "height": h,
                    "size_bytes": nbytes,
                    "content_hash": content_hash(src),
                    "norm_stem": norm_stem(src.name[:-len(".webp")]),
                    "confirmed_note": bwiki_note if is_bwiki else "",
                }
                manifest.append(row)
                used_sources.add(row["source_file"])
                source_to_rows[row["source_file"]].append((fid, shiny))

    # ---- v2 数据清洗：假异色剔除 + 内容级同图去重（v1 模式跳过） ----
    fake_shiny = []   # 同 form 普通/异色像素完全相同 = 假异色（_yise 是普通图复制品）
    if not args.v1:
        by_form = defaultdict(list)
        for row in manifest:
            by_form[row["form_id"]].append(row)
        drop_files = []
        for fid, rows in by_form.items():
            normals = {r["content_hash"] for r in rows if not r["shiny"]}
            for r in rows:
                if r["shiny"] and r["content_hash"] in normals:
                    fake_shiny.append({k: r[k] for k in
                                       ("form_id", "pet_name", "form_name", "shiny",
                                        "label_file", "source_file", "content_hash")})
                    drop_files.append(r["label_file"])
        if drop_files:
            keep = []
            drop_set = set(drop_files)
            dropped_forms = {}
            for row in manifest:
                if row["label_file"] in drop_set:
                    dropped_forms[row["form_id"]] = row
                    (img_dir / row["label_file"].split("/")[-1]).unlink(missing_ok=True)
                else:
                    keep.append(row)
            manifest = keep
            # 假异色被剔后若 Bwiki 缓存有该 form 的异色图，补回作替代样本
            # （Bwiki alt="XX异色头像" 为人工语义标注，可信度高于资源池复制品）
            forms_tmp = {}
            for fam in pets:
                for f in fam["forms"]:
                    forms_tmp[f["id"]] = (fam, f)
            for fid_, old_row in dropped_forms.items():
                bw = BWIKI_CACHE / f"{fid_}.png"
                if not bw.exists():
                    continue
                with Image.open(bw) as im2:
                    w2, h2 = im2.width, im2.height
                fam_, form_ = forms_tmp[fid_]
                dest_name = f"{fid_}__shiny.webp"
                with Image.open(bw) as im2:
                    im2.save(img_dir / dest_name, "WEBP", lossless=True)
                manifest.append({
                    **{k: old_row[k] for k in
                       ("form_id", "form_uid", "game_base_conf_id", "pokedex_no", "family_id",
                        "pet_name", "form_name", "form_type", "is_primary_form",
                        "has_shiny_declared")},
                    "label_file": f"images/{dest_name}",
                    "shiny": True,
                    "source_file": f"exports/bwiki_shiny_cache/{fid_}.png",
                    "source_tier": "bwiki_shiny",
                    "width": w2, "height": h2,
                    "size_bytes": bw.stat().st_size,
                    "content_hash": content_hash(bw),
                    "norm_stem": f"{fid_}_bwiki_shiny",
                    "dedup_group": "",
                    "confirmed_note": "bwiki_shiny_after_fake_removed",
                })
            manifest.sort(key=lambda r: (r["form_id"], r["shiny"]))
            used_sources = {r["source_file"] for r in manifest}
            source_to_rows = defaultdict(list)
            for r in manifest:
                source_to_rows[r["source_file"]].append((r["form_id"], r["shiny"]))

    # dedup 组：内容级同图（像素哈希）或跨分辨率同文件（norm_stem）→ 像素级不可分类别集合
    sig_rows = defaultdict(list)
    for row in manifest:
        sig_rows[("hash", row["content_hash"])].append(row)
        sig_rows[("stem", row["norm_stem"])].append(row)
    for row in manifest:
        row["dedup_group"] = ""
    for sig, rows in sig_rows.items():
        forms = {r["form_id"] for r in rows}
        if len(rows) > 1 and (len(forms) > 1 or sig[0] == "hash"):
            g = "shared_" + hashlib.sha256(repr(sig).encode()).hexdigest()[:8]
            for r in rows:
                r["dedup_group"] = g

    # ---- 附加素材：phash 识别索引（中文名+形态）可挂接、但图鉴 catalog 未收录的文件 ----
    # v2：与主包像素同图 / 跨分辨率同文件的自动剔除（无训练增量，且精灵级类会抢分类数）；
    # named 内部同名文件去重留高清。剩余 = 待人工定形态的图鉴内精灵图 + 图鉴未收录精灵图。
    named_rows = []
    named_merged = []
    main_identities = {(r["pet_name"], r["form_name"]) for r in manifest}
    main_hashes = {r["content_hash"] for r in manifest}
    main_stems = {r["norm_stem"] for r in manifest}
    named_dir = out / "images_named_only"
    if PHASH_INDEX.exists():
        named_dir.mkdir(parents=True)
        # 先收集候选（含哈希），内部去重后再落盘
        candidates = []
        for i, e in enumerate(json.loads(PHASH_INDEX.read_text(encoding="utf-8"))["entries"]):
            rel = e.get("assetPath", "")
            if not rel.startswith("assets/images/icons/pets/"):
                continue
            if rel in used_sources:
                continue
            pet_nm = (e.get("petName") or "").strip()
            form_nm = (e.get("form") or "").strip()
            if not pet_nm or (pet_nm, form_nm) in main_identities:
                continue
            src = (REPO / rel).resolve() if rel.startswith("assets/") else None
            if src is None or not src.exists():
                continue
            try:
                w, h, nbytes = img_info(src)
                chash = content_hash(src)
            except Exception as ex:
                anomalies.append({"source_file": rel, "form_id": "", "shiny": "",
                                  "error": "named_only: " + repr(ex)})
                continue
            candidates.append({
                "entry_index": i, "pet_name": pet_nm, "form_name": form_nm,
                "phash": e.get("phash", ""), "source_file": rel,
                "width": w, "height": h, "size_bytes": nbytes,
                "content_hash": chash, "norm_stem": norm_stem(rel.split("/")[-1][:-len(".webp")]),
            })
        # 1) 与主包同图/同文件 → 无增量，剔除并记录归属
        kept = []
        for c in candidates:
            if c["content_hash"] in main_hashes or c["norm_stem"] in main_stems:
                named_merged.append({k: c[k] for k in
                                     ("pet_name", "form_name", "source_file", "content_hash")})
            else:
                kept.append(c)
        # 2) named 内部同文件（跨分辨率）→ 留高清
        best = {}
        for c in kept:
            cur = best.get(c["norm_stem"])
            if cur is None or (c["width"], c["size_bytes"]) > (cur["width"], cur["size_bytes"]):
                best[c["norm_stem"]] = c
        # 3) 人工确认表（tools/ml/named_form_confirmations.json，用户看图裁定）：
        #    form_id → 升格主包（同图自动归并）；indistinguishable → 剔除；未记录 → 留 named
        named_indistinguishable = []
        upgraded_rows = []
        confirm_path = REPO / "tools/ml/named_form_confirmations.json"
        confirmed = {}
        if confirm_path.exists():
            doc = json.loads(confirm_path.read_text(encoding="utf-8"))
            confirmed = {c["label_file"]: c for c in doc.get("confirmations", [])}
        forms_by_id = {}
        for fam in pets:
            for f in fam["forms"]:
                forms_by_id[f["id"]] = (fam, f)
        form_img_count = defaultdict(int)
        for r in manifest:
            if not r["shiny"]:
                form_img_count[r["form_id"]] += 1
        for c in best.values():
            src = REPO / c["source_file"]
            basename = f"e{c['entry_index']:04d}.webp"
            conf = confirmed.get(basename)
            if conf and conf.get("verdict") == "indistinguishable":
                named_indistinguishable.append({
                    "label_file": basename, "registered_name": c["pet_name"],
                    "source_file": c["source_file"], "verdict": "indistinguishable"})
                used_sources.add(c["source_file"])
                continue
            if conf and conf.get("form_id") is not None:
                fid = conf["form_id"]
                fam, form = forms_by_id[fid]
                chash = c["content_hash"]
                existing = {r["content_hash"] for r in manifest if r["form_id"] == fid}
                if chash in existing:
                    named_merged.append({"pet_name": c["pet_name"], "form_name": c["form_name"],
                                         "source_file": c["source_file"], "content_hash": chash})
                else:
                    form_img_count[fid] += 1
                    suffix = "" if form_img_count[fid] == 1 else f"_{chr(ord('a') + form_img_count[fid] - 1)}"
                    dest_name = f"{fid}{suffix}.webp"
                    shutil.copy2(src, img_dir / dest_name)
                    # 与其他 form 同像素 → 并入既有 dedup 语义（shared_hash 前缀）
                    dgroup = ""
                    for r in manifest:
                        if r["content_hash"] == chash and r["form_id"] != fid:
                            dgroup = r["dedup_group"] or ("shared_hash_" + chash[:8])
                            r["dedup_group"] = dgroup
                            break
                    row = {
                        "label_file": f"images/{dest_name}",
                        "form_id": fid,
                        "form_uid": form.get("form_uid"),
                        "game_base_conf_id": form.get("game_base_conf_id"),
                        "pokedex_no": form.get("pokedex_no"),
                        "family_id": fam.get("family_id"),
                        "pet_name": form["pet_name"],
                        "form_name": form.get("form_name") or "",
                        "form_type": form["form_type"],
                        "is_primary_form": form.get("is_primary_form"),
                        "shiny": False,
                        "has_shiny_declared": form.get("has_shiny"),
                        "source_file": c["source_file"],
                        "source_tier": "named_confirmed",
                        "width": c["width"], "height": c["height"],
                        "size_bytes": c["size_bytes"],
                        "content_hash": chash,
                        "norm_stem": c["norm_stem"],
                        "dedup_group": dgroup,
                        "confirmed_note": conf.get("note", ""),
                    }
                    manifest.append(row)
                    upgraded_rows.append((basename, fid, form["pet_name"], form.get("form_name") or "本体"))
                used_sources.add(c["source_file"])
                continue
            dest_name = basename
            shutil.copy2(src, named_dir / dest_name)
            named_rows.append({
                "label_file": f"images_named_only/{dest_name}",
                "pet_name": c["pet_name"], "form_name": c["form_name"],
                "phash": c["phash"], "content_hash": c["content_hash"],
                "source_file": c["source_file"], "width": c["width"], "height": c["height"],
                "size_bytes": c["size_bytes"],
            })
            used_sources.add(c["source_file"])  # 归属闭环：named 包接管的文件不进 unmatched

    # ---- 审计 1：两个源目录全量反向归属 ----
    # 已打包 head_big 文件的「视觉核心名」（去 headicon_256_ 前缀）；head/ 中核心名一致的是
    # 同图低清镜像（head_big 优先已入包），不算孤儿
    big_cores = set()
    for stem, p in idx["head_big"].items():
        if SRC_PREFIX["head_big"] + "/" + p.name in used_sources:
            big_cores.add(stem.replace("headicon_256_", "headicon_"))
    unmatched = []
    for label in ("head_big", "head"):
        prefix = "headicon_256_" if label == "head_big" else "headicon_"
        for stem, p in sorted(idx[label].items()):
            rel = SRC_PREFIX[label] + "/" + p.name
            if rel in used_sources:
                continue
            if label == "head" and stem.startswith(prefix) and \
                    stem[len(prefix):] and "headicon_" + stem[len(prefix):] in big_cores:
                status = "mirror_of_packed"  # 同图低清副本，已由高清版代表
            else:
                plain_stem = stem[:-len(SHINY_SUFFIX)] if stem.endswith(SHINY_SUFFIX) else stem
                sibling_rel = SRC_PREFIX[label] + "/" + plain_stem + ".webp"
                if stem != plain_stem and sibling_rel in used_sources:
                    status = "orphan_yise"   # 普通版已挂 form，异色版却未挂上（归属缺口）
                else:
                    status = "no_form_match"  # 未挂上任何 form（多版本/首领图/历史文件），见 README
            unmatched.append({"dir": label, "file": p.name, "status": status})

    # ---- 审计 2：异色声明 vs 实际图 ----
    shiny_ids = {r["form_id"] for r in manifest if r["shiny"]}
    shiny_diff = []
    for family in pets:
        for form in family["forms"]:
            declared = bool(form.get("has_shiny"))
            actual = form["id"] in shiny_ids
            if declared != actual:
                shiny_diff.append({
                    "form_id": form["id"], "pet_name": form["pet_name"],
                    "form_name": form.get("form_name") or "",
                    "form_type": form["form_type"],
                    "has_shiny_declared": declared,
                    "shiny_image_packed": actual,
                    "verdict": ("declared_but_no_image" if declared else "image_without_declaration"),
                })

    # ---- 审计 3：phash 模板索引 vs 打包覆盖（按归一 stem 匹配，信息性，norm_stem 用模块级实现） ----
    phash_total = phash_covered = 0
    if PHASH_INDEX.exists():
        packed_stems = {norm_stem(n.split("/")[-1]) for n in used_sources}
        for e in json.loads(PHASH_INDEX.read_text(encoding="utf-8"))["entries"]:
            rel = e.get("assetPath", "")
            if not rel.startswith("assets/images/icons/pets/"):
                continue
            phash_total += 1
            if norm_stem(rel.split("/")[-1]) in packed_stems:
                phash_covered += 1

    # ---- 写表 ----
    manifest.sort(key=lambda r: (r["form_id"], r["shiny"]))
    fields = ["label_file", "form_id", "form_uid", "game_base_conf_id", "pokedex_no",
              "family_id", "pet_name", "form_name", "form_type", "is_primary_form",
              "shiny", "has_shiny_declared", "source_file", "source_tier",
              "width", "height", "size_bytes", "content_hash", "norm_stem", "dedup_group",
              "confirmed_note"]
    with open(out / "manifest.csv", "w", newline="", encoding="utf-8-sig") as fp:
        w = csv.DictWriter(fp, fieldnames=fields)
        w.writeheader()
        w.writerows(manifest)
    (out / "manifest.json").write_text(
        json.dumps({"pack_version": "1.0",
                    "source_pack_version": pets_doc.get("pack_version"),
                    "label_unit": "one image = one (form_id, shiny) class",
                    "images": manifest}, ensure_ascii=False, indent=1), encoding="utf-8")

    def write_csv(name, rows, cols):
        with open(audit_dir / name, "w", newline="", encoding="utf-8-sig") as fp:
            w = csv.DictWriter(fp, fieldnames=cols)
            w.writeheader()
            w.writerows(rows)

    write_csv("missing_avatars.csv", missing,
              ["form_id", "pet_name", "form_name", "form_type",
               "game_base_conf_id", "map_key_tried", "has_shiny_declared"])
    write_csv("unmatched_files.csv", unmatched, ["dir", "file", "status"])
    write_csv("anomalies.csv", anomalies, ["source_file", "form_id", "shiny", "error"])
    write_csv("shiny_declaration_diff.csv", shiny_diff,
              ["form_id", "pet_name", "form_name", "form_type",
               "has_shiny_declared", "shiny_image_packed", "verdict"])
    write_csv("named_only_manifest.csv", named_rows,
              ["label_file", "pet_name", "form_name", "phash", "content_hash",
               "source_file", "width", "height", "size_bytes"])
    write_csv("fake_shiny_removed.csv", fake_shiny,
              ["form_id", "pet_name", "form_name", "shiny", "label_file",
               "source_file", "content_hash"])
    write_csv("named_merged_into_main.csv", named_merged,
              ["pet_name", "form_name", "source_file", "content_hash"])
    write_csv("named_indistinguishable.csv", named_indistinguishable,
              ["label_file", "registered_name", "source_file", "verdict"])

    # 跨 form 同图清单（图鉴数据修复待裁定：不同 form_id 共用同一张图）
    cross_form = []
    groups = defaultdict(list)
    for r in manifest:
        if r["dedup_group"]:
            groups[r["dedup_group"]].append(r)
    for g, rows in sorted(groups.items()):
        if len({r["form_id"] for r in rows}) > 1:
            cross_form.append({
                "dedup_group": g,
                "form_ids": ";".join(str(r["form_id"]) for r in rows),
                "identities": ";".join(f"{r['pet_name']}|{r['form_name']}"
                                       for r in rows),
            })
    write_csv("cross_form_same_image.csv", cross_form, ["dedup_group", "form_ids", "identities"])

    n_forms_with_img = len({r["form_id"] for r in manifest})
    n_normal = sum(1 for r in manifest if not r["shiny"])
    n_shiny = sum(1 for r in manifest if r["shiny"])
    n_shared_groups = len({r["dedup_group"] for r in manifest if r["dedup_group"]})
    res = defaultdict(int)
    for r in manifest:
        res[(r["source_tier"], r["width"])] += 1

    summary = {
        "families": len(pets),
        "forms_total": sum(len(f["forms"]) for f in pets),
        "forms_with_avatar": n_forms_with_img,
        "images_packed": len(manifest),
        "normal_images": n_normal,
        "shiny_images": n_shiny,
        "shared_dedup_groups": n_shared_groups,
        "missing_forms": len(missing),
        "named_only_images": len(named_rows),
        "named_merged_into_main": len(named_merged),
        "named_upgraded_to_main": len(upgraded_rows),
        "named_indistinguishable": len(named_indistinguishable),
        "fake_shiny_removed": len(fake_shiny),
        "bwiki_shiny_images": sum(1 for r in manifest if r["source_tier"] == "bwiki_shiny"),
        "cross_form_same_image_groups": len(cross_form),
        "unmatched_files": len(unmatched),
        "anomalies": len(anomalies),
        "shiny_diff_rows": len(shiny_diff),
        "phash_index_entries": phash_total,
        "phash_entries_covered": phash_covered,
        "resolution_histogram": {f"{t}:{w}x{w}": c for (t, w), c in sorted(res.items())},
    }
    (out / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=1))

    if args.zip:
        import zipfile
        zpath = out.with_suffix(".zip")
        with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
            for p in sorted(out.rglob("*")):
                if p.is_file():
                    z.write(p, p.relative_to(out.parent).as_posix())
        print(f"zip -> {zpath} ({zpath.stat().st_size/1e6:.1f} MB)")


if __name__ == "__main__":
    sys.exit(main())
