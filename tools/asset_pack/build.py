# -*- coding: utf-8 -*-
"""素材包收集与落盘：按类别解析中文名，生成可直接检索的文件名。

命名口径
- 文件名 = 中文名（含形态/异色后缀），冲突时追加 _2/_3。
- 原始文件名与来源路径写入索引，保证可追溯。
- 只收「能配上中文名」的条目（用户口径）；效果框等本身无名称的类别按官方 ID 命名。
"""
from __future__ import annotations

import os
import shutil
from dataclasses import dataclass, field

from . import mapping as M


@dataclass
class Entry:
    category: str          # 类别中文名（用于目录）
    folder: str            # 目录名
    src: str               # 源绝对路径
    name: str              # 中文名（不含扩展名）
    ext: str
    meta: dict = field(default_factory=dict)

    @property
    def filename(self) -> str:
        return f"{self.name}{self.ext}"


class NamePool:
    """同名文件自动追加序号，保证目录内文件名唯一。"""

    def __init__(self) -> None:
        self._used: dict[str, int] = {}

    def claim(self, key: str, name: str) -> str:
        base = name.strip().replace("/", "-").replace("\\", "-") or "未命名"
        candidate = base
        n = 2
        while f"{key}/{candidate}" in self._used:
            candidate = f"{base}_{n}"
            n += 1
        self._used[f"{key}/{candidate}"] = 1
        return candidate


def _abs(rel: str) -> str:
    return os.path.join(M.REPO, rel.replace("/", os.sep))


def _pet_display(meta: dict, slug: str = "") -> str:
    """精灵显示名：本体名 + 形态；带形态码的资源追加 _f<码> 以便追溯。"""
    pet = (meta.get("pet_name") or "").strip()
    form = (meta.get("form_name") or "").strip()
    name = f"{pet}_{form}" if form and form != pet else pet
    code = M.FORM_CODE_RE.match(slug)
    if code:
        name += f"_f{code.group(2)}"
    return name


def collect_sprites(pool: NamePool, index: dict[str, dict]) -> tuple[list[Entry], list[str]]:
    """立绘：1024 webp 为主体，PNG 与 256 版补缺。返回 (条目, 跳过数)。"""
    entries: list[Entry] = []
    seen: dict[str, dict] = {}   # 逻辑键（去后缀 stem）→ 已收条目，用于跨源去重
    skipped: list[str] = []
    sources = [
        ("assets/images/sprites/pets", ".webp", "1024"),
        ("assets/sprites/pets", ".png", "png"),
        ("assets/images/sprites/pets_256", ".webp", "256"),
    ]
    for rel_dir, ext, quality in sources:
        for fname in M.list_files(rel_dir, {ext}):
            slug = M._stem(fname, M.SPRITE_PREFIX)
            meta = M.resolve_pet(slug, index)
            if meta is None:
                skipped.append(f"{rel_dir}/{fname}")
                continue
            logical = slug + ("#shiny" if meta["shiny"] else "")
            if logical in seen:
                continue
            name = _pet_display(meta, slug)
            if meta["shiny"]:
                name += "_异色"
            item = Entry(
                category="精灵立绘", folder="01_精灵立绘",
                src=_abs(f"{rel_dir}/{fname}"),
                name=pool.claim("sprite", name), ext=ext,
                meta=dict(meta, source_file=f"{rel_dir}/{fname}", quality=quality),
            )
            seen[logical] = item.meta
            entries.append(item)
    return entries, skipped


def collect_avatars(pool: NamePool, index: dict[str, dict]) -> tuple[list[Entry], list[str]]:
    """头像：head_big(256) 优先，head(128) 补缺。"""
    entries: list[Entry] = []
    seen: set[str] = set()
    skipped: list[str] = []
    for rel_dir, quality in (("assets/images/icons/pets/head_big", "256"),
                             ("assets/images/icons/pets/head", "128")):
        for fname in M.list_files(rel_dir, {".webp"}):
            slug = M._stem(fname, M.HEAD_PREFIX_RE)
            meta = M.resolve_pet(slug, index)
            if meta is None:
                skipped.append(f"{rel_dir}/{fname}")
                continue
            logical = slug + ("#shiny" if meta["shiny"] else "")
            if logical in seen:
                continue
            name = _pet_display(meta, slug)
            if meta["shiny"]:
                name += "_异色"
            seen.add(logical)
            entries.append(Entry(
                category="精灵头像", folder="02_精灵头像",
                src=_abs(f"{rel_dir}/{fname}"),
                name=pool.claim("avatar", name), ext=".webp",
                meta=dict(meta, source_file=f"{rel_dir}/{fname}", quality=quality),
            ))
    return entries, skipped


def collect_simple(pool: NamePool, rel_dir: str, exts: set[str], table: dict[str, dict],
                   category: str, folder: str, key: str,
                   key_stem: bool = False) -> tuple[list[Entry], list[str]]:
    """通用收集：文件名（或 stem）→ 表项（要求表项含 name）。"""
    entries: list[Entry] = []
    skipped: list[str] = []
    for fname in M.list_files(rel_dir, exts):
        lookup = os.path.splitext(fname)[0] if key_stem else fname
        meta = table.get(lookup)
        if not meta or not meta.get("name"):
            skipped.append(f"{rel_dir}/{fname}")
            continue
        ext = os.path.splitext(fname)[1].lower()
        entries.append(Entry(
            category=category, folder=folder, src=_abs(f"{rel_dir}/{fname}"),
            name=pool.claim(key, meta["name"]), ext=ext,
            meta=dict(meta, source_file=f"{rel_dir}/{fname}"),
        ))
    return entries, skipped


def collect_effects(pool: NamePool) -> tuple[list[Entry], list[str]]:
    """效果图标（BUFF_CONF 图集帧裁切，223 张）。

    有配置名的按中文名；无名的保留 `效果图标_{id}`；通用兜底帧统一标「通用兜底图标」
    并以 id 区分（不做专属命名，避免误导）。
    """
    entries: list[Entry] = []
    skipped: list[str] = []
    index = M.build_effect_icon_index()
    for fname in M.list_files("assets/icons/effects", {".png"}):
        if not fname.startswith("frame_"):
            continue
        meta = index.get(fname)
        if not meta:
            skipped.append(f"assets/icons/effects/{fname}")
            continue
        eid = meta["effect_id"]
        is_generic = meta.get("generic")
        name = f"通用兜底图标_{eid}" if is_generic else (meta.get("name") or f"效果图标_{eid}")
        entries.append(Entry(
            category="效果图标", folder="09_效果图标",
            src=_abs(f"assets/icons/effects/{fname}"),
            name=pool.claim("effect", name), ext=".png",
            meta=dict(meta, source_file=f"assets/icons/effects/{fname}"),
        ))
    return entries, skipped


def collect_type_icons(pool: NamePool, type_table: dict[str, str]) -> list[Entry]:
    entries = []
    for fname in M.list_files("assets/icons/type/large", {".webp"}):
        key = os.path.splitext(fname)[0]
        zh = type_table.get(key) or ("未知" if key == "unknown" else key)
        entries.append(Entry(
            category="属性图标", folder="07_属性图标",
            src=_abs(f"assets/icons/type/large/{fname}"),
            name=pool.claim("type", zh), ext=".webp",
            meta={"name": zh, "type": key, "source_file": f"assets/icons/type/large/{fname}"},
        ))
    return entries


def collect_all() -> dict:
    """汇总全部条目与统计。"""
    pool = NamePool()
    pet_index = M.build_pet_index()
    type_table = M.build_type_table()
    report: dict[str, list[str]] = {}

    sprites, s_skip = collect_sprites(pool, pet_index)
    avatars, a_skip = collect_avatars(pool, pet_index)
    skills, k_skip = collect_simple(
        pool, "assets/icons/skills", {".png", ".webp"}, M.build_skill_index(),
        "技能图标", "03_技能图标", "skill")
    # 愿力冲击 18 系别变体来自手工导出包（不在 assets 内），归入技能图标
    wish, w_skip = collect_simple(
        pool, M.WISH_STRIKE_DIR + "/icons", {".png"}, M.build_wish_strike_index(),
        "技能图标", "03_技能图标", "skill")
    # 7010020 = 愿力强化，已在 04_共鸣魔法 收录，不算漏项
    w_skip = [f for f in w_skip if "7010020" not in f]
    # assets 里的 JN_yuanlichongji_* 是给各端打包用的副本，素材包统一从 exports
    # 收核心版+应对版共 36 张，此处不重复收、也不计入「未命名」
    k_skip = [f for f in k_skip if "JN_yuanlichongji_" not in f]
    resonance, r_skip = collect_simple(
        pool, "assets/icons/resonance_magics", {".webp"}, M.build_resonance_index(),
        "共鸣魔法", "04_共鸣魔法", "resonance")
    traits, t_skip = collect_simple(
        pool, "assets/images/icons/traits", {".webp", ".png"}, M.build_trait_index(),
        "特性图标", "05_特性图标", "trait", key_stem=True)
    bloodline, b_skip = collect_simple(
        pool, "assets/icons/bloodline", {".png"}, M.build_bloodline_index(type_table),
        "血脉图标", "06_血脉图标", "bloodline")
    status, st_skip = collect_simple(
        pool, "assets/icons/buffs", {".png"}, M.build_status_index(),
        "状态图标", "08_状态图标", "status")
    items, i_skip = collect_simple(
        pool, "assets/icons/items", {".webp", ".png"}, M.build_item_index(),
        "道具图标", "10_道具图标", "item")

    effects, e_skip = collect_effects(pool)
    entries = (sprites + avatars + skills + wish + resonance + traits + bloodline
               + collect_type_icons(pool, type_table) + status + effects + items)
    report.update({
        "立绘未命名跳过": s_skip, "头像未命名跳过": a_skip, "技能未命名跳过": k_skip,
        "愿力冲击未命名跳过": w_skip,
        "共鸣未命名跳过": r_skip, "特性未命名跳过": t_skip, "血脉未命名跳过": b_skip,
        "状态未命名跳过": st_skip, "效果未命名跳过": e_skip, "道具未命名跳过": i_skip,
    })
    return {"entries": entries, "skipped": report}


def write_pack(entries: list[Entry], out_dir: str) -> list[dict]:
    """复制到 out_dir，返回索引记录。"""
    records = []
    for e in entries:
        target_dir = os.path.join(out_dir, e.folder)
        os.makedirs(target_dir, exist_ok=True)
        shutil.copy2(e.src, os.path.join(target_dir, e.filename))
        rec = {
            "file": f"{e.folder}/{e.filename}",
            "category": e.category,
            "name": e.meta.get("name") or e.name,
            "source_file": e.meta.get("source_file", ""),
            "size_bytes": os.path.getsize(e.src),
        }
        for k, v in e.meta.items():
            if k in ("name", "source_file"):
                continue
            if v not in (None, "", []):
                rec[k] = v
        records.append(rec)
    return records
