# -*- coding: utf-8 -*-
"""素材包索引与文档的文本生成（纯函数，不做任何文件写入）。

写入由 build.py 统一负责，便于把路径风险集中在一处。
"""
from __future__ import annotations

import csv
import io
import json
from collections import defaultdict
from datetime import datetime, timezone

PACK_TITLE = "洛克王国世界 · 图片素材包"

CATEGORY_DESC = {
    "01_精灵立绘": ("精灵立绘", "精灵全身立绘，透明背景。主体 1024x1024 WebP；少量仅有的形态为 PNG 或 256px。"),
    "02_精灵头像": ("精灵头像", "精灵圆形头像，透明背景。256x256 为主，少量 128px。"),
    "03_技能图标": ("技能图标", "技能图标，128x128 PNG，透明背景。"),
    "04_共鸣魔法": ("共鸣魔法", "共鸣魔法（战前魔法）图标，256x256 WebP。"),
    "05_特性图标": ("特性图标", "精灵特性图标，256x256 WebP。"),
    "06_血脉图标": ("血脉图标", "血脉（属性）图标，PNG。"),
    "07_属性图标": ("属性图标", "属性（系别）图标，WebP。"),
    "08_状态图标": ("状态图标", "增益/减益/异常状态图标，PNG。"),
    "09_效果图标": ("效果图标", "BUFF_CONF 官方图标帧（图集裁切）：状态/印记/特性效果图标，有配置名的用中文名。"),
    "10_道具图标": ("道具图标", "货币等道具图标。"),
}


def _sort_key(rec: dict):
    return (rec["category"], rec.get("pokedex_no") or 99999, rec["name"])


def index_json_text(records: list[dict], stats: dict) -> str:
    counts = defaultdict(int)
    for r in records:
        counts[r["category"]] += 1
    payload = {
        "pack": PACK_TITLE,
        "version": "1.0",
        "generated_at": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
        "total_files": len(records),
        "naming_rule": "文件名 = 中文名；形态用 _形态名，异色用 _异色；同名追加 _2/_3",
        "categories": [
            {
                "folder": folder,
                "category": desc[0],
                "count": counts.get(desc[0], 0),
                "description": desc[1],
            }
            for folder, desc in CATEGORY_DESC.items()
        ],
        "excluded": stats.get("excluded_summary", {}),
        "entries": sorted(records, key=_sort_key),
    }
    return json.dumps(payload, ensure_ascii=False, indent=1)


CSV_FIELDS = [
    "file", "category", "name", "pet_name", "form_name", "shiny", "pokedex_no",
    "form_uid", "game_base_conf_id", "primary_type", "secondary_type",
    "trait_name", "skill_id", "type", "skill_category", "cost", "power", "description",
    "effect_id", "buff_ids", "aliases", "generic", "item_category",
    "quality", "name_source", "source_file", "size_bytes",
]


def index_csv_text(records: list[dict]) -> str:
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=CSV_FIELDS, extrasaction="ignore")
    writer.writeheader()
    for rec in sorted(records, key=_sort_key):
        row = dict(rec)
        row["name_source"] = rec.get("origin", "")
        if isinstance(row.get("shiny"), bool):
            row["shiny"] = "yes" if row["shiny"] else ""
        writer.writerow(row)
    return buf.getvalue()


def pet_catalog_text(records: list[dict]) -> str:
    groups: dict[tuple, dict] = {}
    for rec in records:
        if rec["category"] not in ("精灵立绘", "精灵头像"):
            continue
        key = (rec.get("pet_name") or rec["name"], rec.get("form_name") or "")
        g = groups.setdefault(key, {"sprites": [], "avatars": [], "meta": rec})
        if rec["category"] == "精灵立绘":
            g["sprites"].append(rec)
        else:
            g["avatars"].append(rec)

    lines = [
        "# 精灵总表（中文名 → 立绘 / 头像）",
        "",
        f"共 {len(groups)} 个精灵/形态。查某只精灵的图，先在本文件搜中文名。",
        "",
        "| 精灵 | 形态 | 属性 | 图鉴号 | 立绘 | 头像 |",
        "|---|---|---|---|---|---|",
    ]
    for (pet, form), g in sorted(groups.items(), key=lambda kv: (kv[0][0], kv[0][1])):
        meta = g["meta"]
        types = "/".join(
            x for x in (meta.get("primary_type"), meta.get("secondary_type")) if x)
        sprite = "<br>".join(f"`{r['file']}`" for r in g["sprites"]) or "—"
        avatar = "<br>".join(f"`{r['file']}`" for r in g["avatars"]) or "—"
        lines.append(f"| {pet} | {form or '—'} | {types or '—'} | "
                     f"{meta.get('pokedex_no') or '—'} | {sprite} | {avatar} |")
    return "\n".join(lines) + "\n"


def skill_catalog_text(records: list[dict]) -> str:
    skills = [r for r in records if r["category"] == "技能图标"]
    lines = [
        "# 技能总表（技能名 → 图标）",
        "",
        f"共 {len(skills)} 个技能图标。按中文技能名搜索。",
        "",
        "| 技能 | 属性 | 分类 | 威力 | 能耗 | 图标 | 说明 |",
        "|---|---|---|---|---|---|---|",
    ]
    for rec in sorted(skills, key=lambda r: r["name"]):
        desc = (rec.get("description") or "").replace("|", "／").replace("\n", " ")
        power = rec.get("power") or "—"
        cost = rec.get("cost") if rec.get("cost") is not None else "—"
        lines.append(
            f"| {rec['name']} | {rec.get('type') or '—'} | {rec.get('skill_category') or '—'} | "
            f"{power} | {cost} | `{rec['file']}` | {desc[:60]} |"
        )
    return "\n".join(lines) + "\n"


def render_text(template_text: str, values: dict) -> str:
    for key, val in values.items():
        template_text = template_text.replace(f"{{{{{key}}}}}", str(val))
    return template_text
