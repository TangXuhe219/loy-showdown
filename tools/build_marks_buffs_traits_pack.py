# -*- coding: utf-8 -*-
"""生成「印记 / Buff / 特性」小图标专项素材包（含未校准映射，如实标注）。

与主素材包（tools/build_asset_pack.py）的差异：
- 只收三类：状态图标（buff/debuff/印记/mark/other）、特性图标。
- **不剔除未映射文件**——孤儿文件保留原始文件名入包，校准层级如实分层：
  官方词条 > 自定义词条 > 仅引擎映射 > 未映射；特性分 DB 映射 / 未映射孤儿。
- 名称来源只有两个权威源：term_glossaries.json（官方/自定义词条）与
  seed.db traits 表（pak 派生）；外加 statusIcons.ts 的引擎侧引用键（仅作检索
  补充，不当名称来源）。

用法:
    python -I tools/build_marks_buffs_traits_pack.py [--zip]
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import re
import shutil
import sqlite3
import sys
import zipfile
from datetime import datetime
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from asset_pack.build import NamePool  # noqa: E402

REPO = Path(__file__).resolve().parents[1]
BUFFS_DIR = REPO / "assets/icons/buffs"
EFFECTS_DIR = REPO / "assets/icons/effects"
TRAITS_DIR = REPO / "assets/images/icons/traits"
GLOSSARY = REPO / "assets/seed_data/term_glossaries.json"
SEED_DB = REPO / "assets/seed_data/seed.db"
STATUS_TS = REPO / "desktop/web/packages/web-app/src/core/statusIcons.ts"
EFFECT_NAMES_TS = REPO / "desktop/web/packages/desktop-app/src/lib/effectNames.generated.ts"
EFFECT_ICON_TS = REPO / "desktop/web/packages/web-app/src/data/effectIconMap.generated.ts"
OUT = REPO / "dist_marks_buffs_traits_pack"
PACK_NAME = "洛克王国世界_印记Buff特性图标包_v1.0"

CAL_OFFICIAL = "官方词条"
CAL_CUSTOM = "自定义词条"
CAL_ENGINE = "仅引擎映射"
CAL_UNMAPPED = "未映射"
CAL_DB = "数据库映射"
CAL_ORPHAN = "未映射孤儿"
CAL_EFFECT_NAMED = "效果图标_有名称"
CAL_EFFECT_ANON = "效果图标_无名"
CAL_EFFECT_GENERIC = "效果图标_通用兜底帧"

FOLDER = {
    CAL_OFFICIAL: "01_状态图标_官方词条校准",
    CAL_CUSTOM: "02_状态图标_自定义词条",
    CAL_ENGINE: "03_状态图标_仅引擎映射",
    CAL_UNMAPPED: "04_状态图标_未映射",
    CAL_EFFECT_GENERIC: "05_效果图标_通用兜底帧",
    CAL_EFFECT_NAMED: "06_效果图标_BUFF_CONF有名称",
    CAL_EFFECT_ANON: "07_效果图标_BUFF_CONF无名",
    CAL_DB: "08_特性图标_数据库映射",
    CAL_ORPHAN: "09_特性图标_未映射孤儿",
}


def parse_effect_maps() -> tuple[dict[str, list[str]], dict[str, list[int]]]:
    """返回 (frame 文件名 → 名称列表, frame 文件名 → buff id 列表)。

    链路：BUFF_CONF.icon(帧) → buff id（effectIconMap）→ 配置名（effectNames）。
    一张帧常被多条 buff 共用（如 800001 = 物攻提升/物攻等级提升/物攻翻倍），
    名称全部保留、按出现顺序去重；不臆断哪一个是「正确」名字。
    """
    names: dict[int, str] = {}
    if EFFECT_NAMES_TS.is_file():
        txt = EFFECT_NAMES_TS.read_text(encoding="utf-8")
        for i, n in re.findall(r'\[(\d+), \{ name: "([^"]*)"', txt):
            if n:
                names[int(i)] = n
    frame_names: dict[str, list[str]] = {}
    frame_ids: dict[str, list[int]] = {}
    generic: set[str] = set()
    if EFFECT_ICON_TS.is_file():
        icon_txt = EFFECT_ICON_TS.read_text(encoding="utf-8")
        gm = re.search(r"GENERIC_EFFECT_FRAMES[^=]*=\s*new Set\(\[(.*?)\]\)", icon_txt, re.S)
        if gm:
            generic = {f"frame_{i}.png" for i in re.findall(r'"(\d+)"', gm.group(1))}
        for i, f in re.findall(r'\[(\d+), "(frame_\d+\.png)"\]', icon_txt):
            bid = int(i)
            frame_ids.setdefault(f, []).append(bid)
            n = names.get(bid)
            if n and n not in frame_names.setdefault(f, []):
                frame_names[f].append(n)
    frame_names["__generic__"] = sorted(generic)
    return frame_names, frame_ids



def parse_status_ts() -> dict:
    """解析 statusIcons.ts 的引擎侧图标引用（仅检索补充，不作名称来源）。"""
    text = STATUS_TS.read_text(encoding="utf-8")
    result: dict[str, dict] = {}
    m = re.search(r"STATUS_ICON_FILE[^{]*\{(.*?)\}", text, re.S)
    if m:
        for key, fname in re.findall(r"(\w+):\s*'([\w.]+\.png)'", m.group(1)):
            result.setdefault(fname, {})["engine_status"] = key
    for line in text.splitlines():
        if "startsWith" not in line:
            continue
        kw = re.search(r"startsWith\('([^']+)'\)", line)
        if not kw:
            continue
        # buff/debuff 各自归属：同一行可能同时给出两个文件，极性按各自键名判定
        for polarity in ("buff", "debuff"):
            m = re.search(rf"{polarity}:\s*'([\w.]+\.png)'", line)
            if m:
                entry = result.setdefault(m.group(1), {})
                entry.setdefault("stat_keyword", kw.group(1))
                entry["stat_polarity"] = polarity
    mm = re.search(r"MARK_ICON_RULES[^=]*=\s*\[(.*?)\];", text, re.S)
    if mm:
        for keyword, fname in re.findall(r"\['([^']+)',\s*'([\w.]+\.png)'\]", mm.group(1)):
            result.setdefault(fname, {})["mark_keyword"] = keyword
    return result


def clean_desc(text: str) -> str:
    """剔除零宽字符（DB 原文含 U+200B）；保留 <desc_id=...> 官方引用标记。"""
    return (text or "").replace("\u200b", "").strip()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--zip", action="store_true")
    args = ap.parse_args()

    pool = NamePool()
    engine = parse_status_ts()
    records: list[dict] = []
    known_issues: list[str] = []

    # ── 1. 状态图标（buffs 目录 PNG）───────────────────────────────────
    terms: dict[str, list[dict]] = {}
    glossary = json.loads(GLOSSARY.read_text(encoding="utf-8"))["terms"]
    for term in glossary:
        ip = term.get("icon_path") or ""
        if ip.endswith(".png"):
            terms.setdefault(os.path.basename(ip), []).append(term)

    buff_files = sorted(f for f in os.listdir(BUFFS_DIR) if f.endswith(".png"))
    for fname in buff_files:
        rel_path = f"assets/icons/buffs/{fname}"
        tlist = terms.get(fname) or []
        official = [t for t in tlist if t.get("source") == "official"]
        custom = [t for t in tlist if t.get("source") != "official"]
        picked = official or custom
        eng = engine.get(fname) or {}
        if picked:
            cal = CAL_OFFICIAL if official else CAL_CUSTOM
            term = picked[0]
            name = pool.claim("status", term["term"])
            aliases = term.get("alias")
            try:
                aliases = "/".join(json.loads(aliases)) if aliases else ""
            except (ValueError, TypeError):
                aliases = str(aliases or "")
            descriptions = " ‖ ".join(
                dict.fromkeys(clean_desc(t.get("description") or "") for t in picked))
            meta = {
                "display_group": term.get("display_group") or "",
                "description": descriptions,
                "aliases": aliases,
                "official_desc_id": term.get("official_desc_id") or "",
            }
        elif eng:
            cal = CAL_ENGINE
            name = fname
            meta = {"description": "无词条；仅前端引擎映射在用（保留原文件名，未臆造中文名）"}
        else:
            cal = CAL_UNMAPPED
            name = fname
            meta = {"description": "无词条、无引擎映射；保留原始文件名，未臆造名称"}
        meta.update(eng)
        records.append({
            "file": f"{FOLDER[cal]}/{name}.png" if picked else f"{FOLDER[cal]}/{fname}",
            "category": "状态图标",
            "calibration": cal,
            "name": name,
            "source_file": rel_path,
            **meta,
        })

    # 引擎引用了但磁盘上没有的文件（如实登记为已知问题）
    for fname, eng in sorted(engine.items()):
        if fname not in buff_files:
            known_issues.append(
                f"statusIcons.ts 引用 `{fname}`（键 {eng}）但 buffs 目录无此文件"
                "——引擎映射指向不存在的图，运行时会回退文字")

    # ── 2. 效果图标（effects 目录，BUFF_CONF 全量帧裁切）───────────────
    frame_names, frame_ids = parse_effect_maps()
    effect_files = sorted(
        f for f in os.listdir(EFFECTS_DIR) if f.startswith("frame_") and f.endswith(".png"))
    for fname in effect_files:
        rel_path = f"assets/icons/effects/{fname}"
        names = frame_names.get(fname) or []
        ids = frame_ids.get(fname) or []
        generic = set(frame_names.get("__generic__") or [])
        if fname in generic:
            cal = CAL_EFFECT_GENERIC
            records.append({
                "file": f"{FOLDER[cal]}/{fname}",
                "category": "效果图标",
                "calibration": cal,
                "name": "通用兜底图标",
                "aliases": " / ".join(names),
                "description": "游戏兜底图标：被大量不相关效果共用，显示为任一效果的专属图标都会误导（effectIconMap 的 GENERIC_EFFECT_FRAMES 判定）",
                "buff_ids": "+".join(str(i) for i in ids[:20]) + ("…" if len(ids) > 20 else ""),
                "source_file": rel_path,
            })
            continue
        if names:
            cal = CAL_EFFECT_NAMED
            name = pool.claim("effect", names[0])
            records.append({
                "file": f"{FOLDER[cal]}/{name}.png",
                "category": "效果图标",
                "calibration": cal,
                "name": name,
                "aliases": " / ".join(names),
                "description": "BUFF_CONF 官方图标帧；同一帧被多条效果共用（aliases 为全部配置名，未择一）",
                "trait_ids": "",
                "buff_ids": "+".join(str(i) for i in ids[:20]) + ("…" if len(ids) > 20 else ""),
                "source_file": rel_path,
            })
        else:
            cal = CAL_EFFECT_ANON
            records.append({
                "file": f"{FOLDER[cal]}/{fname}",
                "category": "效果图标",
                "calibration": cal,
                "name": fname,
                "description": "BUFF_CONF 帧存在但无配置名引用（或引用名缺失）；保留原始文件名，未臆造",
                "buff_ids": "+".join(str(i) for i in ids[:20]) + ("…" if len(ids) > 20 else ""),
                "source_file": rel_path,
            })

    # ── 3. 特性图标（traits 目录 webp/png）─────────────────────────────
    db: dict[str, dict] = {}
    if SEED_DB.is_file():
        con = sqlite3.connect(SEED_DB)
        try:
            for trait_id, tname, icon, desc in con.execute(
                "SELECT trait_id, trait_name, icon_id, description FROM traits"
            ):
                stem = os.path.splitext(os.path.basename(icon or ""))[0]
                if not stem:
                    continue
                entry = db.setdefault(stem, {"name": tname, "descs": [], "trait_ids": []})
                entry["trait_ids"].append(trait_id)
                d = clean_desc(desc)
                if d and d not in entry["descs"]:
                    entry["descs"].append(d)
        finally:
            con.close()

    trait_files = sorted(
        f for f in os.listdir(TRAITS_DIR) if f.endswith((".webp", ".png")))
    for fname in trait_files:
        stem = os.path.splitext(fname)[0]
        rel_path = f"assets/images/icons/traits/{fname}"
        info = db.get(stem)
        if info:
            name = pool.claim("trait", info["name"])
            records.append({
                "file": f"{FOLDER[CAL_DB]}/{name}{os.path.splitext(fname)[1]}",
                "category": "特性图标",
                "calibration": CAL_DB,
                "name": name,
                "trait_ids": "+".join(str(t) for t in info["trait_ids"]),
                "description": " ‖ ".join(info["descs"]),
                "source_file": rel_path,
            })
        else:
            records.append({
                "file": f"{FOLDER[CAL_ORPHAN]}/{fname}",
                "category": "特性图标",
                "calibration": CAL_ORPHAN,
                "name": fname,
                "description": "文件在资源库但 traits 表无此图标引用；保留原始文件名，未臆造名称",
                "source_file": rel_path,
            })

    # ── 3. 落盘（路径边界校验）─────────────────────────────────────────
    out_resolved = OUT.resolve()
    repo_resolved = REPO.resolve()

    def safe_target(rel: str) -> Path:
        target = (out_resolved / rel).resolve()
        if not target.is_relative_to(out_resolved):
            raise ValueError(f"path escapes pack dir: {target}")
        return target

    def safe_source(rel: str) -> Path:
        src = (repo_resolved / rel).resolve()
        if not src.is_relative_to(repo_resolved):
            raise ValueError(f"source escapes repo: {src}")
        return src

    if OUT.exists():
        shutil.rmtree(OUT)
    for rec in records:
        target = safe_target(rec["file"])
        target.parent.mkdir(parents=True, exist_ok=True)
        src = safe_source(rec["source_file"])
        shutil.copy2(src, target)
        rec["size_bytes"] = src.stat().st_size
    records.sort(key=lambda r: (r["category"], r["calibration"], r["name"]))

    # ── 4. 索引与 README ──────────────────────────────────────────────
    counts: dict[str, int] = {}
    for rec in records:
        counts[rec["calibration"]] = counts.get(rec["calibration"], 0) + 1
    multi_icon = sum(1 for info in db.values() if len(info["trait_ids"]) > 1)

    fields = ["file", "category", "calibration", "name", "display_group",
              "engine_status", "stat_keyword", "stat_polarity", "mark_keyword",
              "description", "aliases", "official_desc_id", "trait_ids",
              "buff_ids", "source_file", "size_bytes"]
    with open(OUT / "INDEX.csv", "w", encoding="utf-8-sig", newline="") as fp:
        writer = csv.DictWriter(fp, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(records)
    (OUT / "INDEX.json").write_text(
        json.dumps({
            "pack": PACK_NAME,
            "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "total_files": len(records),
            "calibration_counts": counts,
            "known_issues": known_issues,
            "entries": records,
        }, ensure_ascii=False, indent=1),
        encoding="utf-8")

    issues_md = "\n".join(f"- {x}" for x in known_issues) if known_issues else "- 无"
    readme = f"""# 洛克王国世界 · 印记 / Buff / 特性图标包 v1.0（含未校准，如实标注）

{len(records)} 张小图标，覆盖游戏内**状态图标**（增益/减益/异常/印记/天气）与**特性图标**两类。
本包与主素材包的区别：**不剔除任何映射不明的文件**，按校准层级如实分目录。

## 校准层级（目录即层级）

| 目录 | 张数 | 名称依据 |
|---|---|---|
| `{FOLDER[CAL_OFFICIAL]}/` | {counts.get(CAL_OFFICIAL, 0)} | 官方名词图鉴（term_glossaries，source=official，带官方描述 ID） |
| `{FOLDER[CAL_CUSTOM]}/` | {counts.get(CAL_CUSTOM, 0)} | 项目自定义词条（项目整理的机制描述，**非官方原文**） |
| `{FOLDER[CAL_ENGINE]}/` | {counts.get(CAL_ENGINE, 0)} | 仅前端引擎映射在用（statusIcons.ts）；保留原文件名，未臆造中文名 |
| `{FOLDER[CAL_UNMAPPED]}/` | {counts.get(CAL_UNMAPPED, 0)} | 无词条、无引擎映射；保留原始文件名 |
| `{FOLDER[CAL_EFFECT_GENERIC]}/` | {counts.get(CAL_EFFECT_GENERIC, 0)} | **通用兜底帧**：被大量不相关效果共用，不为任何单一效果命名（GENERIC_EFFECT_FRAMES 判定） |
| `{FOLDER[CAL_EFFECT_NAMED]}/` | {counts.get(CAL_EFFECT_NAMED, 0)} | **BUFF_CONF 官方图标帧**（图集裁切）：配置名（effectNames）+ buff id（effectIconMap） |
| `{FOLDER[CAL_EFFECT_ANON]}/` | {counts.get(CAL_EFFECT_ANON, 0)} | BUFF_CONF 帧但无配置名引用；保留原始帧文件名 |
| `{FOLDER[CAL_DB]}/` | {counts.get(CAL_DB, 0)} | seed DB traits 表（pak 数据提取派生）：特性名 + 描述 + trait_id |
| `{FOLDER[CAL_ORPHAN]}/` | {counts.get(CAL_ORPHAN, 0)} | 资源库有图但 traits 表无引用；保留原始文件名 |

## 检索方式

- **人**：按目录层级找；已校准目录里文件名就是中文名（如 `中毒.png`、`刺肤.webp`）。
- **AI / 脚本**：读 `INDEX.csv`。关键字段：
  - `calibration` 校准层级（上表九种）
  - `engine_status` 引擎异常键（poison/burn/freeze/parasite，与 Rust 引擎 status_type 对应）
  - `stat_keyword` / `stat_polarity` 属性增益规则关键词与极性（buff/debuff）
  - `mark_keyword` 印记触发关键词
  - `trait_ids` 特性 ID（`+` 连接 = 同一图标对应多条登记）
  - `aliases` 词条别名（含引擎 label 等）

## 如实说明（务必阅读）

1. **自定义词条 ≠ 官方原文**：`02_` 目录的名称与描述来自项目整理，用于 UI 展示，
   未经官方文案逐字校准。
2. **描述里的 `<desc_id=NNNN>` 标记**：官方描述 ID 的引用标记（术语表原文如此），
   不是乱码；零宽字符（U+200B）已从描述中剔除。
3. **同图标多条登记**：{multi_icon} 个特性图标对应多条 trait_id（不同世代重复登记），
   `trait_ids` 列如实并列，描述不同时用 ` ‖ ` 连接。
4. **未映射文件未臆造名称**：`04_`/`06_` 目录保留原始文件名（拼音或引擎命名），
   名称列 = 文件名本身；查不到中文名不代表文件损坏。
5. **通用兜底帧单独隔离**：游戏有 8 张兜底图标被大量不相关效果共用，命名成任何单一效果都会误导，
   故单列 `05_` 目录、名称统一标为「通用兜底图标」，真实引用名留在 `aliases` 列。
6. **同一帧多名称**：BUFF_CONF 里一张帧常被多条效果共用（如 `物攻提升/物攻等级提升/物攻翻倍`），
   文件名取**首个配置名**，`aliases` 列出全部——不代表第一个就是唯一正确名。
7. **已知问题（引擎映射指向不存在的文件）**：
{issues_md}

## 数据来源与时间

- 状态图标：`assets/icons/buffs/`（{len(buff_files)} 张）；词条 = `assets/seed_data/term_glossaries.json`；
  引擎引用 = `desktop/web/packages/web-app/src/core/statusIcons.ts`
- 特性图标：`assets/images/icons/traits/`（{len(trait_files)} 张）；映射 = `assets/seed_data/seed.db` traits 表
- 生成时间：{datetime.now().astimezone().strftime('%Y-%m-%d %H:%M')}

素材版权归游戏权利方所有，仅供个人学习、研究与非商业使用。
"""
    (OUT / "README.md").write_text(readme, encoding="utf-8")

    total_mb = sum(r["size_bytes"] for r in records) / 1024 / 1024
    print(f"[OK] {len(records)} 张 / {total_mb:.1f} MB → {OUT}")
    print("     校准分布:", counts)
    if known_issues:
        print(f"     已知问题 {len(known_issues)} 项（详见 README）")

    if args.zip:
        zip_path = (REPO / f"{PACK_NAME}.zip").resolve()
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
            for rec in records:
                zf.write(safe_target(rec["file"]), f"{PACK_NAME}/{rec['file']}")
            for name in ("README.md", "INDEX.json", "INDEX.csv"):
                zf.write(safe_target(name), f"{PACK_NAME}/{name}")
        print(f"[ZIP] {zip_path} ({os.path.getsize(zip_path) / 1024 / 1024:.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
