#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成「创作者资源包」（ADR-398）：族系映射 + 小头像 + 给 AI 的说明书 + 契约。

用途：把羁绊排行（尤其飙升榜）外发给合作方时，对方需要三样东西才能自己整理素材：
  1) 数据 API（/api/v1/creator/*，带 X-API-Key）；
  2) 族系 → 精灵名/图鉴号/小头像 的映射（本脚本产出 data/families.json + avatars/）；
  3) 机器可读契约与给 AI 的操作说明（从 docs/creator-api/ 复制）。

口径（单一真相源，禁止在本脚本里另造）：
- 族系与展示名 = 游戏配置导出的 game_bond_groups.json（218 组，见 DBT-DATA-077）；
- 图鉴号 → 形态 = assets/seed_data/pets.json（与各端同源）；
- 小头像键 = petHeadMap.ts（tools/sync_web_assets.py 生成，禁止手改）；
- 小头像文件 = assets/images/icons/pets/head/*.webp（与 Flutter/Android/Web 同源）。

用法：
    python tools/build_creator_pack.py                 # 生成到 dist/creator-pack-<date>/
    python tools/build_creator_pack.py --out <目录>
    python tools/build_creator_pack.py --check         # 只校验已有包的 manifest 哈希
    python tools/build_creator_pack.py --no-assets     # 只出映射与文档，不复制图片

✅ 符合 L1-008（路径集中）、L1-016（映射单源）、L1-019（缺失显式回落并计数）
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

BOND_GROUPS = os.path.join(ROOT, "core", "battle-server", "src", "data", "game_bond_groups.json")
PETS_JSON = os.path.join(ROOT, "assets", "seed_data", "pets.json")
HEAD_MAP_TS = os.path.join(
    ROOT, "desktop", "web", "packages", "web-app", "src", "data", "petHeadMap.ts"
)
HEAD_DIR = os.path.join(ROOT, "assets", "images", "icons", "pets", "head")
DOCS_DIR = os.path.join(ROOT, "docs", "creator-api")
TEMPLATES = ("README.md", "AGENTS.md", "LICENSE-ASSETS.md", "openapi.yaml")

# 键形如 '迪莫|default|': 'headicon_conf_1',
HEAD_LINE_RE = re.compile(r"^\s*'(.+?)':\s*'([^']+)',?\s*$")


def read_json(path: str) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_json(path: str, obj) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def normalize_name(raw: str) -> str:
    """与 Web normalizeNameForLookup 同语义：剥离零宽字符/不换行空格并去掉空白。"""
    if not raw:
        return ""
    out = []
    for ch in raw:
        if ch in "\u200b\u200c\u200d\ufeff\u00a0" or ch.isspace():
            continue
        out.append(ch)
    return "".join(out)


def load_head_map() -> dict:
    """解析生成的 TS 映射（petHeadMap.ts 为生成物，格式稳定 'key': 'file',）。"""
    with open(HEAD_MAP_TS, encoding="utf-8") as f:
        text = f.read()
    out = {}
    for line in text.splitlines():
        m = HEAD_LINE_RE.match(line)
        if not m:
            continue
        key, value = m.group(1), m.group(2)
        if "|" not in key:
            continue
        out[key] = value
    if not out:
        raise SystemExit(f"[错误] 未从 {HEAD_MAP_TS} 解析到任何头像映射（文件格式变了？）")
    return out


def load_form_index() -> dict:
    """图鉴号 → (家族名, 形态 dict)。"""
    data = read_json(PETS_JSON)
    index = {}
    for pet in data.get("pets", []):
        family_name = str(pet.get("name") or "")
        for form in pet.get("forms", []):
            no = form.get("pokedex_no")
            if isinstance(no, int) and no not in index:
                index[no] = (family_name, form)
    return index


def build_candidates(name: str, form: dict) -> list:
    """候选键（精确形态 → default → 物种名兜底），顺序即优先级。"""
    form_type = str(form.get("form_type") or "default")
    form_name = normalize_name(str(form.get("form_name") or ""))
    pet_name = normalize_name(str(form.get("pet_name") or name))
    fam = normalize_name(name)
    cands = [
        f"{fam}|{form_type}|{form_name}",
        f"{fam}|default|",
        f"{pet_name}|default|",
    ]
    seen, out = set(), []
    for c in cands:
        if c not in seen:
            seen.add(c)
            out.append(c)
    return out


def resolve_avatar(display_name: str, pokedex_no: int, form_index: dict, head_map: dict):
    """→ (headicon 键, 命中的映射键)；未命中返回 (None, None)。"""
    hit = form_index.get(pokedex_no)
    if hit:
        family_name, form = hit
        for key in build_candidates(family_name, form):
            if key in head_map:
                return head_map[key], key
    # 末级：展示名直查 default（族系名与图鉴家族名不一致时兜底）
    key = f"{normalize_name(display_name)}|default|"
    if key in head_map:
        return head_map[key], key
    return None, None


def rel(path: str) -> str:
    return path.replace(os.sep, "/")


def generate(out_dir: str, with_assets: bool) -> dict:
    bond = read_json(BOND_GROUPS)
    groups = bond.get("groups") or {}
    head_map = load_head_map()
    form_index = load_form_index()

    families = []
    family_miss = 0
    member_total = 0
    member_miss = 0
    used_avatars = set()

    for key in sorted(groups, key=lambda k: int(k)):
        group = groups[key]
        family_id = int(key)
        display_name = str(group.get("displayName") or "").strip()
        pokedex_no = int(group.get("pokedexNo") or 0)
        family_name = f"{display_name}家族" if display_name else f"族系 #{family_id}"

        avatar_key, matched = resolve_avatar(display_name, pokedex_no, form_index, head_map)
        if avatar_key is None:
            family_miss += 1
        else:
            used_avatars.add(avatar_key)

        members = []
        for m in group.get("members") or []:
            member_total += 1
            m_no = int(m.get("pokedexNo") or 0)
            m_name = str(m.get("name") or "")
            m_key, _ = resolve_avatar(m_name, m_no, form_index, head_map)
            if m_key is None:
                member_miss += 1
            else:
                used_avatars.add(m_key)
            members.append(
                {
                    "pokedexNo": m_no,
                    "name": m_name,
                    "stage": int(m.get("stage") or 0),
                    "avatarKey": m_key,
                    "avatarFile": f"avatars/head/{m_key}.webp" if m_key else None,
                }
            )

        families.append(
            {
                "familyId": family_id,
                "familyName": family_name,
                "displayName": display_name,
                "pokedexNo": pokedex_no,
                "evolutionStage": int(group.get("evolutionStage") or 0),
                "avatarKey": avatar_key,
                "avatarFile": f"avatars/head/{avatar_key}.webp" if avatar_key else None,
                "avatarMatchedKey": matched,
                "members": members,
            }
        )

    os.makedirs(out_dir, exist_ok=True)
    write_json(
        os.path.join(out_dir, "data", "families.json"),
        {
            "schema": "creator_families/v1",
            "familyCount": len(families),
            "groupsSource": "core/battle-server/src/data/game_bond_groups.json",
            "note": "族系 = 游戏羁绊分组（pvp_bond_group）；展示名 = 组内常驻最高阶（排除首领化）",
            "families": families,
        },
    )

    copied = 0
    missing_files = []
    if with_assets:
        head_out = os.path.join(out_dir, "avatars", "head")
        os.makedirs(head_out, exist_ok=True)
        for key in sorted(used_avatars):
            src = os.path.join(HEAD_DIR, f"{key}.webp")
            if not os.path.exists(src):
                missing_files.append(key)
                continue
            shutil.copyfile(src, os.path.join(head_out, f"{key}.webp"))
            copied += 1

    # 模板（手写文档，生成时只复制不重写）
    for name in TEMPLATES:
        src = os.path.join(DOCS_DIR, name)
        if not os.path.exists(src):
            print(f"[警告] 缺少模板 {name}（跳过）：{src}", file=sys.stderr)
            continue
        shutil.copyfile(src, os.path.join(out_dir, name))

    # manifest：逐文件 sha256，便于对方校验包是否完整/是否被改
    files = []
    for base, _dirs, names in os.walk(out_dir):
        for n in sorted(names):
            if n == "manifest.json":
                continue
            full = os.path.join(base, n)
            files.append(
                {
                    "path": rel(os.path.relpath(full, out_dir)),
                    "bytes": os.path.getsize(full),
                    "sha256": sha256_file(full),
                }
            )

    tz = timezone(timedelta(hours=8))
    manifest = {
        "packId": f"creator-pack-{datetime.now(tz).strftime('%Y%m%d')}",
        "schemaVersion": 1,
        "apiVersion": "v1",
        "generatedAt": datetime.now(tz).isoformat(timespec="seconds"),
        "familyCount": len(families),
        "memberCount": member_total,
        "avatarCount": copied,
        "familyAvatarMiss": family_miss,
        "memberAvatarMiss": member_miss,
        "missingAvatarFiles": missing_files,
        "baseUrl": "https://loyshowdown.com/api/v1/creator",
        "sources": {
            "bondGroups": rel(os.path.relpath(BOND_GROUPS, ROOT)),
            "pets": rel(os.path.relpath(PETS_JSON, ROOT)),
            "headMap": rel(os.path.relpath(HEAD_MAP_TS, ROOT)),
        },
        "files": files,
    }
    write_json(os.path.join(out_dir, "manifest.json"), manifest)
    return manifest


def check(out_dir: str) -> int:
    manifest_path = os.path.join(out_dir, "manifest.json")
    if not os.path.exists(manifest_path):
        print(f"[错误] 找不到 {manifest_path}", file=sys.stderr)
        return 2
    manifest = read_json(manifest_path)
    bad = 0
    for item in manifest.get("files", []):
        full = os.path.join(out_dir, item["path"])
        if not os.path.exists(full):
            print(f"[缺失] {item['path']}")
            bad += 1
            continue
        actual = sha256_file(full)
        if actual != item["sha256"]:
            print(f"[变更] {item['path']} {item['sha256'][:8]} → {actual[:8]}")
            bad += 1
    print(f"[完成] {len(manifest.get('files', []))} 个文件校验，{bad} 个不一致")
    return 1 if bad else 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    default_out = os.path.join(
        ROOT, "dist", f"creator-pack-{datetime.now().strftime('%Y%m%d')}"
    )
    ap.add_argument("--out", default=default_out, help="输出目录（默认 dist/creator-pack-<date>）")
    ap.add_argument("--no-assets", action="store_true", help="不复制小头像（只出映射与文档）")
    ap.add_argument("--check", action="store_true", help="只校验已有包的 manifest 哈希")
    args = ap.parse_args(argv)

    if args.check:
        return check(args.out)

    manifest = generate(args.out, not args.no_assets)
    total = sum(item["bytes"] for item in manifest["files"])
    print(f"[完成] {args.out}")
    print(
        "  族系 {fc} / 成员 {mc} / 小头像 {ac} 张（{mb:.1f} MB）".format(
            fc=manifest["familyCount"],
            mc=manifest["memberCount"],
            ac=manifest["avatarCount"],
            mb=total / (1024 * 1024),
        )
    )
    if manifest["familyAvatarMiss"] or manifest["memberAvatarMiss"]:
        print(
            f"  [提示] 未命中头像：族系 {manifest['familyAvatarMiss']} 个 / 成员 {manifest['memberAvatarMiss']} 个",
            file=sys.stderr,
        )
    if manifest["missingAvatarFiles"]:
        print(f"  [提示] 映射命中但文件缺失 {len(manifest['missingAvatarFiles'])} 个", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
