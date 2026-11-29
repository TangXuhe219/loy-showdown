# -*- coding: utf-8 -*-
"""素材包映射构建：把 assets/ 下的图片文件对应到中文名与元数据。

设计要点
- 中文名来源按可靠性分层：pets.json sprite_url（最权威，带完整元数据）
  → 头像索引交叉 → 异色后缀剥离 → 拼音反查。
- 只返回「能配上中文名」的条目；调用方据此过滤，保证包内没有无名文件。
- 纯只读：不写任何文件。
"""
from __future__ import annotations

import csv
import json
import os
import re
import sqlite3
from typing import Any

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

SHINY_SUFFIX = "_yise"
SPRITE_PREFIX = "JL_"
HEAD_PREFIX_RE = r"^headicon_(256_)?"
# 资源文件名常带形态码（如 shengguangdimo_f103005），图鉴 URL 不带
FORM_CODE_RE = re.compile(r"^(.*)_f(\d+)$")
TYPE_ZH = {}


def _load_json(rel: str) -> Any:
    with open(os.path.join(REPO, rel), encoding="utf-8") as fp:
        return json.load(fp)


def _stem(filename: str, prefix_re: str = "") -> str:
    base = os.path.splitext(os.path.basename(filename))[0]
    return re.sub(prefix_re, "", base) if prefix_re else base


def _norm_pinyin(text: str) -> str:
    """项目统一拼音口径（与 bwiki_common.normalize_pinyin 同实现）。"""
    from pypinyin import Style, lazy_pinyin

    return "".join(lazy_pinyin(text, style=Style.NORMAL)).lower()


def list_files(rel_dir: str, exts: set[str]) -> list[str]:
    base = os.path.join(REPO, rel_dir)
    if not os.path.isdir(base):
        return []
    return sorted(
        n for n in os.listdir(base)
        if os.path.splitext(n)[1].lower() in exts and os.path.isfile(os.path.join(base, n))
    )


# ── 精灵 ────────────────────────────────────────────────────────────────

def _form_label(pet_name: str, form_name: str) -> str:
    return f"{pet_name}_{form_name}" if form_name else pet_name


def build_pet_index() -> dict[str, dict]:
    """slug → 精灵元数据。

    来源 1：pets.json 的 sprite_url / shiny_sprite_url（权威，含图鉴号与属性）。
    来源 2：头像索引（head_phash_index + 训练包 manifest）补名称，无图鉴号。
    来源 3：中文名池拼音反查，兜底未入库形态。
    """
    index: dict[str, dict] = {}

    pets = _load_json("assets/seed_data/pets.json")["pets"]
    for pet in pets:
        for form in pet["forms"]:
            meta = {
                "pet_name": form["pet_name"],
                "form_name": form.get("form_name") or "",
                "form_type": form.get("form_type") or "",
                "pokedex_no": form.get("pokedex_no"),
                "form_uid": form.get("form_uid"),
                "game_base_conf_id": form.get("game_base_conf_id"),
                "primary_type": form.get("primary_type"),
                "secondary_type": form.get("secondary_type"),
                "star_value": form.get("star_value"),
                "stat_total": form.get("stat_total"),
                "description": form.get("description") or "",
                "trait_name": (form.get("trait") or {}).get("name") or "",
                "origin": "pokedex",
            }
            for url_key, shiny in (("sprite_url", False), ("shiny_sprite_url", True)):
                url = form.get(url_key) or ""
                if not url or not url.lower().endswith(".webp"):
                    continue
                slug = _stem(url, SPRITE_PREFIX)
                item = dict(meta, shiny=shiny)
                # 异色图常与本体同 slug，用 suffix 区分
                key = slug + SHINY_SUFFIX if shiny else slug
                index.setdefault(key, item)

    # 来源 2a：head_phash_index（petName + 形态名）
    try:
        for entry in _load_json("assets/data/head_phash_index.json")["entries"]:
            slug = _stem(entry["assetPath"], HEAD_PREFIX_RE)
            index.setdefault(slug, {
                "pet_name": entry["petName"],
                "form_name": entry.get("form") or "",
                "pokedex_no": None,
                "origin": "head_index",
            })
    except (OSError, KeyError, ValueError):
        pass

    # 来源 2b：训练包 manifest（含异色标记与 form_uid）
    manifest = os.path.join(REPO, "exports/ml_avatar_pack_v2_1/manifest.csv")
    if os.path.isfile(manifest):
        with open(manifest, encoding="utf-8-sig") as fp:
            for row in csv.DictReader(fp):
                slug = _stem(row["source_file"], HEAD_PREFIX_RE)
                index.setdefault(slug, {
                    "pet_name": row["pet_name"],
                    "form_name": row.get("form_name") or "",
                    "pokedex_no": int(row["pokedex_no"]) if row.get("pokedex_no") else None,
                    "form_uid": row.get("form_uid"),
                    "game_base_conf_id": (
                        int(row["game_base_conf_id"]) if row.get("game_base_conf_id") else None
                    ),
                    "origin": "avatar_manifest",
                })

    # 来源 3：中文名池 → 拼音反查（只补 slug，不覆盖已有）
    names: set[str] = set()
    for pet in pets:
        names.add(pet["name"])
        names.update(f["pet_name"] for f in pet["forms"])
    try:
        for entry in _load_json("assets/data/head_phash_index.json")["entries"]:
            names.add(entry["petName"])
    except (OSError, KeyError, ValueError):
        pass
    try:
        for row in _load_json("assets/seed_data/bloodline_index.json"):
            if row.get("pet_name"):
                names.add(row["pet_name"])
    except (OSError, ValueError):
        pass
    # 拼音反查只在「同音唯一」时成立：同音多字（阿布/阿卜→abu）直接丢弃，
    # 宁可少收也不给错名（数据口径不做近似回填）。
    pinyin_bucket: dict[str, set[str]] = {}
    for name in names:
        if name:
            pinyin_bucket.setdefault(_norm_pinyin(name), set()).add(name)
    for py, candidates in pinyin_bucket.items():
        if len(candidates) != 1:
            continue
        index.setdefault(py, {
            "pet_name": next(iter(candidates)), "form_name": "",
            "pokedex_no": None, "origin": "pinyin",
        })
    return index


def resolve_pet(slug: str, index: dict[str, dict]) -> dict | None:
    """把立绘/头像 slug 解析成精灵元数据。

    slug 可能是 本体名、本体名_f形态码、本体名_yise 或其组合，逐一尝试。
    同名冲突时图鉴来源（origin=pokedex/pinyin）优先——头像索引里存在
    把「圣火迪莫」标成「逗逗」这类错误，不能让它们盖掉图鉴名。
    """
    shiny = slug.endswith(SHINY_SUFFIX)
    variants: list[str] = []

    def add(name: str) -> None:
        if name and name not in variants:
            variants.append(name)

    add(slug)
    add(slug[: -len(SHINY_SUFFIX)] if shiny else slug)
    for base in list(variants):
        matched = FORM_CODE_RE.match(base)
        if matched:
            add(matched.group(1))

    def is_primary(meta: dict) -> bool:
        return meta.get("origin") in ("pokedex", "pinyin")

    for want_primary in (True, False):
        for name in variants:
            meta = index.get(name)
            if meta is None:
                continue
            if want_primary and not is_primary(meta):
                continue
            out = dict(meta)
            out["shiny"] = shiny or bool(meta.get("shiny"))
            return out
    return None


# ── 技能 ────────────────────────────────────────────────────────────────

def build_skill_index() -> dict[str, dict]:
    """技能图标文件名 → 技能元数据（中文名/属性/分类/描述）。

    主路径走 skill_icon_phash.json（与 skills.json 对得上）。
    兜底：通用技能（如「聚能」，ID 7000010~7000050）被 skills.json 排除在外，
    其图标默认会被当成未命名——改用名字池做「同音唯一」拼音反查补回。
    """
    skills = {s["id"]: s for s in _load_json("assets/seed_data/skills.json")["skills"]}
    by_name = {s["name"]: s for s in skills.values()}
    index: dict[str, dict] = {}
    try:
        icons = _load_json("assets/seed_data/skill_icon_phash.json")["icons"]
    except (OSError, KeyError, ValueError):
        icons = []
    for icon in icons:
        skill = by_name.get(icon["skill_name"])
        if not skill:
            continue
        index[icon["file"]] = {
            "name": skill["name"],
            "skill_id": skill["id"],
            "type": skill.get("type"),
            "skill_category": skill.get("category"),
            "cost": (skill.get("cost") or {}).get("base"),
            "power": skill.get("power"),
            "description": skill.get("description") or "",
        }

    # 名称池 = skills.json + counter_skill_ids.json（后者含全部通用技能）
    name_pool: dict[str, list[int]] = {}
    for skill in skills.values():
        name_pool.setdefault(skill["name"], []).append(skill["id"])
    try:
        for row in _load_json("assets/seed_data/counter_skill_ids.json"):
            raw = (row.get("name") or "").replace("（废弃）", "").strip()
            if raw and row.get("id"):
                name_pool.setdefault(raw, []).append(int(row["id"]))
    except (OSError, ValueError, TypeError):
        pass

    pinyin_bucket: dict[str, set[str]] = {}
    for name in name_pool:
        pinyin_bucket.setdefault(_norm_pinyin(name), set()).add(name)

    for fname in list_files("assets/icons/skills", {".png", ".webp"}):
        if fname in index:
            continue
        slug = os.path.splitext(fname)[0]
        if not slug.startswith(("JN_", "jn_")):
            continue
        candidates = pinyin_bucket.get(_norm_pinyin(slug[3:])) or pinyin_bucket.get(slug[3:])
        if not candidates or len(candidates) != 1:
            continue
        name = next(iter(candidates))
        index[fname] = {
            "name": name,
            "skill_id": min(name_pool[name]),
            "type": None,
            "skill_category": None,
            "cost": None,
            "power": None,
            "description": "",
            "origin": "pinyin",
        }
    return index


# ── 共鸣魔法 ────────────────────────────────────────────────────────────

def build_resonance_index() -> dict[str, dict]:
    out = {}
    for row in _load_json("assets/seed_data/resonance_magics.json")["resonance_magics"]:
        fname = os.path.basename(row["icon_local_path"])
        out[fname] = {
            "name": row["name"],
            "skill_id": row["skill_id"],
            "description": row.get("description") or "",
            "max_uses": row.get("max_uses"),
            "cooldown": row.get("cooldown"),
            "released": bool(row.get("is_released")),
        }
    return out


# ── 特性 ────────────────────────────────────────────────────────────────

def build_trait_index() -> dict[str, dict]:
    """特性图标文件 stem → 特性元数据（中文名/描述）。

    ★ 按 stem 匹配（扩展名无关）：DB traits.icon_id 引用与磁盘文件存在 .png/.webp
    混用（2026-11-03 修正——此前按完整文件名匹配，导致 19 张 png 与 14 条
    扩展名错位的特性被漏收）。同一图标被多条 trait_id 引用时全部保留（如实）。
    """
    out: dict[str, dict] = {}
    db_path = os.path.join(REPO, "assets/seed_data/seed.db")
    if os.path.isfile(db_path):
        con = sqlite3.connect(db_path)
        try:
            for trait_id, name, desc, icon in con.execute(
                "SELECT trait_id, trait_name, description, icon_id FROM traits"
            ):
                if icon:
                    stem = os.path.splitext(os.path.basename(icon))[0]
                    entry = out.setdefault(stem, {
                        "name": name, "description": desc or "", "trait_ids": [],
                    })
                    entry["trait_ids"].append(trait_id)
        finally:
            con.close()
    return out


# ── 血脉 / 属性 / 状态 ──────────────────────────────────────────────────

def build_type_table() -> dict[str, str]:
    """属性英文键 → 中文（normal→普通）。"""
    db_path = os.path.join(REPO, "assets/seed_data/seed.db")
    table: dict[str, str] = {}
    if os.path.isfile(db_path):
        con = sqlite3.connect(db_path)
        try:
            for name_en, name_zh in con.execute("SELECT name_en, name_zh FROM types"):
                table[name_en] = name_zh
        finally:
            con.close()
    return table


def build_bloodline_index(type_table: dict[str, str]) -> dict[str, dict]:
    """血脉图标文件名 → 中文标签。"""
    out: dict[str, dict] = {}
    for name_en, name_zh in type_table.items():
        out[f"bloodline_{name_en}.png"] = {
            "name": f"{name_zh}血脉", "type": name_en, "type_zh": name_zh,
        }
    for name_en in ("ground",):
        for i in (1, 2):
            out[f"bloodline_{name_en}_{i}.png"] = {
                "name": f"{type_table.get(name_en, name_en)}血脉{i}", "type": name_en,
                "type_zh": type_table.get(name_en, name_en),
            }
    out["bloodline_boss.png"] = {"name": "首领血脉", "type": "boss", "type_zh": "首领"}
    out["bloodline_leader_shouling.png"] = {
        "name": "首领血脉（首领）", "type": "leader", "type_zh": "首领"}
    out["bloodline_special_qiyi.png"] = {"name": "特殊血脉·奇异", "type": "special", "type_zh": "特殊"}
    out["bloodline_special_wuran.png"] = {"name": "特殊血脉·污染", "type": "special", "type_zh": "特殊"}
    out["bloodline_unknown_1.png"] = {"name": "未知血脉1", "type": "unknown", "type_zh": "未知"}
    out["bloodline_unknown_2.png"] = {"name": "未知血脉2", "type": "unknown", "type_zh": "未知"}
    return out


def build_status_index() -> dict[str, dict]:
    """状态图标文件名 → 中文名（术语表 + 代码内固定名）。"""
    out: dict[str, dict] = {}
    try:
        terms = _load_json("assets/seed_data/term_glossaries.json")["terms"]
    except (OSError, KeyError, ValueError):
        terms = []
    for term in terms:
        icon = term.get("icon_path") or ""
        if icon.endswith(".png"):
            out[icon] = {
                "name": term["term"],
                "description": term.get("description") or "",
                "group": term.get("display_group") or "",
            }
    # 代码引用的名字（statusIcons.ts 口径，术语表无对应词条）
    manual = {
        "buff_mogongzengjia.png": "魔攻提升", "buff_wugongzengjia.png": "物攻提升",
        "buff_mofangzengjia.png": "魔防提升", "buff_wufangzengjia.png": "物防提升",
        "buff_suduzengjia.png": "速度提升", "buff_jinengweilizengjia.png": "技能威力提升",
        "buff_jinengweilibaifenzbizengjia.png": "技能威力百分比提升",
        "buff_nenghaojianshao.png": "能耗减少", "buff_xixue.png": "吸血",
        "buff_lianjicishuzengjia.png": "连击次数增加", "buff_lianjifanbei.png": "连击翻倍",
        "buff_guozai.png": "过载", "other_xianshou.png": "先手",
        "debuff_zhongdu.png": "中毒", "debuff_zhuoshao.png": "灼烧",
        "debuff_dongjie.png": "冻结", "debuff_jisheng.png": "寄生",
        "debuff_mogongjiangdi.png": "魔攻降低", "debuff_wugongjiangdi.png": "物攻降低",
        "debuff_mofangjiangdi.png": "魔防降低", "debuff_wufangjiangdi.png": "物防降低",
        "debuff_sudujiangdi.png": "速度降低", "debuff_jinengweilijiangdi.png": "技能威力降低",
        "debuff_nenghaozengjia.png": "能耗增加", "debuff_lianjijianshao.png": "连击减少",
        "debuff_menghua.png": "萌化", "debuff_xianshoujiangdi.png": "先手降低",
    }
    for fname, name in manual.items():
        out.setdefault(fname, {"name": name, "description": "", "group": "manual"})
    return out


def build_item_index() -> dict[str, dict]:
    """道具图标 → 中文名（当前 assets 只有洛克币/星光两张）。"""
    return {
        "locke_coin.webp": {"name": "洛克币", "item_category": "货币"},
        "starlight.webp": {"name": "星光", "item_category": "货币"},
    }


# ── 效果图标（BUFF_CONF 图集帧裁切）────────────────────────────────────

EFFECT_NAMES_TS = "desktop/web/packages/desktop-app/src/lib/effectNames.generated.ts"
EFFECT_ICON_TS = "desktop/web/packages/web-app/src/data/effectIconMap.generated.ts"


def build_effect_icon_index() -> dict[str, dict]:
    """效果图标帧 → 配置名与 buff id。

    链路：BUFF_CONF.icon(帧) → buff id（effectIconMap）→ 配置名（effectNames）。
    2026-11-03 修正：这批图此前被当「技能图标框」按 ID 收进主包，实际是
    BUFF_CONF 的状态/印记/特性效果图标；命名与通用帧隔离口径同专项包。
    """
    names: dict[int, str] = {}
    path = os.path.join(REPO, EFFECT_NAMES_TS)
    if os.path.isfile(path):
        with open(path, encoding="utf-8") as fp:
            for i, n in re.findall(r'\[(\d+), \{ name: "([^"]*)"', fp.read()):
                if n:
                    names[int(i)] = n

    frame_names: dict[str, list[str]] = {}
    frame_ids: dict[str, list[int]] = {}
    generic: set[str] = set()
    path = os.path.join(REPO, EFFECT_ICON_TS)
    if os.path.isfile(path):
        with open(path, encoding="utf-8") as fp:
            icon_txt = fp.read()
        matched = re.search(r"GENERIC_EFFECT_FRAMES[^=]*=\s*new Set\(\[(.*?)\]\)", icon_txt, re.S)
        if matched:
            generic = {f"frame_{i}.png" for i in re.findall(r'"(\d+)"', matched.group(1))}
        for i, fname in re.findall(r'\[(\d+), "(frame_\d+\.png)"\]', icon_txt):
            bid = int(i)
            frame_ids.setdefault(fname, []).append(bid)
            name = names.get(bid)
            if name and name not in frame_names.setdefault(fname, []):
                frame_names[fname].append(name)

    index: dict[str, dict] = {}
    for fname in list_files("assets/icons/effects", {".png"}):
        if not fname.startswith("frame_"):
            continue
        effect_id = os.path.splitext(fname)[0][len("frame_"):]
        listed = frame_names.get(fname) or []
        index[fname] = {
            "name": "通用兜底图标" if fname in generic else (listed[0] if listed else ""),
            "effect_id": effect_id,
            "aliases": " / ".join(listed),
            "buff_ids": "+".join(str(i) for i in frame_ids.get(fname, [])[:20]),
            "generic": fname in generic,
            "origin": "buff_conf",
        }
    return index


# ── 愿力冲击系别变体（手工导出包，不在 assets 内）──────────────────────

WISH_STRIKE_DIR = "exports/wish_strike_icons_20261101"
WISH_STRIKE_MANIFEST = f"{WISH_STRIKE_DIR}/manifest.csv"


def build_wish_strike_index() -> dict[str, dict]:
    """愿力冲击 18 系别图标 → 中文名。

    数据源是 2026-11-01 的系别变体导出包（manifest.csv 逐行带 element_zh）。
    核心版 7700001..7700019（威力 80）与应对版 7700101..7700119（威力 200）
    图标逐字节相同，但技能是两条，故都收录、用家族名区分。
    7700006/7700106 系别未定且无图，manifest 里本就留空，这里跳过。
    共鸣魔法 7010020（愿力强化）已在 04_共鸣魔法，不重复收。
    """
    path = os.path.join(REPO, WISH_STRIKE_MANIFEST)
    if not os.path.isfile(path):
        return {}
    index: dict[str, dict] = {}
    with open(path, encoding="utf-8-sig") as fp:
        for row in csv.DictReader(fp):
            fname = os.path.basename(row.get("file") or "")
            if not fname:
                continue
            family = (row.get("family") or "").strip()
            elem = (row.get("element_zh") or "").strip()
            if not family.startswith("愿力冲击") and not family.startswith("应对！愿力冲击"):
                continue  # 跳过 7010020 愿力强化（已在共鸣魔法）
            if not elem:
                continue  # 系别未定（7700006/7700106）
            index[fname] = {
                "name": f"{family}_{elem}系",
                "skill_id": int(row["skill_id"]),
                "type": row.get("element_key") or None,
                "element_zh": elem,
                "family": family,
                "power": int(row["power"]) if row.get("power") else None,
                "skill_category": "wish_strike",
                "description": (
                    f"愿力强化触发的{'应对' if family.startswith('应对') else '核心'}"
                    f"版愿力冲击（{elem}系），威力 {row.get('power')}"
                ),
            }
    return index
