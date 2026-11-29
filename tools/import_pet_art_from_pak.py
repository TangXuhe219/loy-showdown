#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从 pak 纹理导入精灵立绘 / 头像（补 sprite_url 为空的形态）。

**为什么存在**（2026-11-22 补 58 个图鉴形态）：`import_bindata_v37.py --dex-only`
插入新形态时 `sprite_url` / `icon_url` 一律 NULL（资源阶段留给独立回填），而
`export_server_conf_map.py` 有闸（ADR-225 §8 W-2：「具名形态缺立绘疑似非玩家变体」）
直接 abort → 协议 conf 映射无法生成。本工具把已导出的 pak 纹理转成本地 webp 并回填 DB。

**两步流程**（数据提取与转换分离：本脚本不执行外部命令）：
  1. 先用 NrcUnpack 把所需纹理导成 png：
       dotnet <NrcUnpack.dll> --paks <Paks> --aes <key> --out <dir> \\
         --filter NRC/Content/NewRoco/Modules/System/Common/Icon/Pet1024/<stem> ...
     本脚本 `--plan` 会打印需要的 filter 前缀，便于一次导出。
  2. 再跑本脚本把 png 转 webp、落盘并回填 `pet_forms.sprite_url`。

数据来源（虚拟路径由 PETBASE_CONF 的 JL_res / JL_small_res 指定）：
  Pet1024/{JL_res}.png        1024² 立绘 → assets/images/sprites/pets/JL_{拼音}.webp
  Pet256/{JL_small_res}.png    256² 小图 → assets/images/sprites/pets_256/JL_{拼音}.webp
  HeadIcon/{gid}.png           128² 头像 → assets/images/icons/pets/head/headicon_conf_{gid}.webp
  BigHeadIcon256/{gid}.png     256² 头像 → assets/images/icons/pets/head_big/headicon_256_conf_{gid}.webp

命名口径与既有资产一致：立绘 `JL_{宠物拼音}` + `_{形态拼音}`（form 空则不带）；
头像按 conf 命名（现役 `headicon_conf_*` 面）。`icon_url`（bwiki 外链）不写，
留旧值与 NULL（登记待办）。

用法：
    python tools/import_pet_art_from_pak.py --plan          # 打印待导出 filter
    python tools/import_pet_art_from_pak.py --dry-run       # 预览转换/回填计划
    python tools/import_pet_art_from_pak.py                 # 执行转换 + 回填
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

from PIL import Image
from pypinyin import Style, lazy_pinyin

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / ".dev_data" / "loy_showdown.sqlite"
DEFAULT_BINDATA = Path(r"D:/pak_unpack_test/parsed_s5d/NRC/Content/ScriptC/Data/Bin/BinDataCompressed")
DEFAULT_PAK_OUT = Path(r"D:/pak_unpack_test/parsed_art")
VIRT_BASE = "NRC/Content/NewRoco/Modules/System/Common/Icon"


def pinyin(text: str) -> str:
    return "".join(lazy_pinyin(text or "", style=Style.NORMAL)).replace(" ", "")


def tex_stem(tex_ref: str | None) -> str | None:
    """`Texture2D'/Game/.../Name.Name'` → `Name`。"""
    if not tex_ref:
        return None
    s = tex_ref.replace("\\", "/")
    if "'" in s:
        s = s.split("'")[1]
    return s.split("/")[-1].split(".")[0] or None


def convert(png: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    Image.open(png).convert("RGBA").save(dst, "WEBP", quality=92, method=6)


def main() -> int:
    ap = argparse.ArgumentParser(description="从已导出的 pak 纹理补精灵立绘/头像并回填 sprite_url")
    ap.add_argument("--db", default=str(DEFAULT_DB))
    ap.add_argument("--bindata", default=str(DEFAULT_BINDATA))
    ap.add_argument("--pak-out", default=str(DEFAULT_PAK_OUT), help="NrcUnpack 输出目录")
    ap.add_argument("--plan", action="store_true", help="只打印需要的 NrcUnpack --filter 前缀")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--force", action="store_true", help="已存在的 webp 也重写")
    args = ap.parse_args()

    pb = json.loads((Path(args.bindata) / "PETBASE_CONF.json").read_text(encoding="utf-8"))["RocoDataRows"]
    # 头像纹理必须经 MODEL_CONF 解析（2026-11-24 修复）：
    # HeadIcon/ 与 BigHeadIcon256/ 目录按**纹理 id** 命名，与 petbase id 不是同一命名空间。
    # 旧实现直接取 `HeadIcon/{game_pet_id}.png` —— 命中的可能是完全无关的图：
    #   4074（霜翼领主·首领形态）正确头像 = MODEL_CONF[15005].ui_icon = HeadIcon/4074_1.png，
    #   而 HeadIcon/4074.png 是一张黑衣人占位图（同 4076→应为 3401.png，旧取 4076.png）。
    model = json.loads((Path(args.bindata) / "MODEL_CONF.json").read_text(encoding="utf-8"))["RocoDataRows"]
    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    rows = cur.execute(
        "SELECT form_uid, game_pet_id, pet_name, form_name FROM pet_forms"
        " WHERE (sprite_url IS NULL OR sprite_url = '') AND game_pet_id IS NOT NULL"
    ).fetchall()
    print(f"缺立绘形态 {len(rows)} 行")

    jobs, missing = [], []
    for r in rows:
        pdata = pb.get(str(r["game_pet_id"])) or {}
        big = tex_stem(pdata.get("JL_res")) or tex_stem(pdata.get("JL_small_res"))
        small = tex_stem(pdata.get("JL_small_res")) or big
        if not big:
            missing.append((r["game_pet_id"], r["pet_name"], r["form_name"]))
            continue
        base = pinyin(r["pet_name"]) or f"conf{r['game_pet_id']}"
        form_py = pinyin(r["form_name"]) if r["form_name"] else ""
        sprite = f"JL_{base}_{form_py}.webp" if form_py else f"JL_{base}.webp"
        gid = int(r["game_pet_id"])
        mconf = model.get(str((pdata or {}).get("model_conf"))) or {}
        head = tex_stem(mconf.get("ui_icon"))
        head_big = tex_stem(mconf.get("big_icon"))
        if head is None:
            print(f"  [警告] {gid} {r['pet_name']}/{r['form_name']} MODEL_CONF 未给 ui_icon，头像跳过")
        jobs.append({
            "form_uid": r["form_uid"], "gid": gid, "big": big, "small": small,
            "sprite": sprite, "sprite_url": f"images/sprites/pets/{sprite}",
            "head": head, "head_big": head_big,
        })
    print(f"可导入 {len(jobs)} 行，缺 pak 纹理引用 {len(missing)} 行")
    for m in missing:
        print(f"  [跳过] {m}")

    filters: list[str] = []
    for j in jobs:
        filters += [
            f"{VIRT_BASE}/Pet1024/{j['big']}",
            f"{VIRT_BASE}/Pet256/{j['small']}",
        ]
        if j["head"]:
            filters.append(f"{VIRT_BASE}/HeadIcon/{j['head']}")
        if j["head_big"]:
            filters.append(f"{VIRT_BASE}/BigHeadIcon256/{j['head_big']}")
    filters = sorted(set(filters))

    if args.plan:
        for f in filters:
            print(f)
        return 0

    out = Path(args.pak_out)
    absent = [j for j in jobs if not (out / VIRT_BASE / "Pet1024" / f"{j['big']}.png").exists()]
    if absent:
        print(f"⚠️ {len(absent)} 个形态的 Pet1024 png 未导出；先用 --plan 的输出跑 NrcUnpack", file=sys.stderr)
        for j in absent[:5]:
            print(f"  {j['gid']} 缺 {out / VIRT_BASE / 'Pet1024' / (j['big'] + '.png')}", file=sys.stderr)
        return 2

    if args.dry_run:
        for j in jobs[:10]:
            print(f"  {j['gid']} → {j['sprite']}")
        print("[dry-run] 未写入")
        return 0

    converted = 0
    for j in jobs:
        gid = j["gid"]
        pairs = [
            (out / VIRT_BASE / "Pet1024" / f"{j['big']}.png", ROOT / "assets/images/sprites/pets" / j["sprite"]),
            (out / VIRT_BASE / "Pet256" / f"{j['small']}.png", ROOT / "assets/images/sprites/pets_256" / j["sprite"]),
        ]
        if j["head"]:
            pairs.append((
                out / VIRT_BASE / "HeadIcon" / f"{j['head']}.png",
                ROOT / "assets/images/icons/pets/head" / f"headicon_conf_{gid}.webp",
            ))
        if j["head_big"]:
            pairs.append((
                out / VIRT_BASE / "BigHeadIcon256" / f"{j['head_big']}.png",
                ROOT / "assets/images/icons/pets/head_big" / f"headicon_256_conf_{gid}.webp",
            ))
        for src, dst in pairs:
            if not src.exists():
                print(f"  [缺纹理] {src}")
                continue
            if dst.exists() and not args.force:
                converted += 1
                continue
            convert(src, dst)
            converted += 1

    updated = 0
    try:
        conn.execute("BEGIN")
        for j in jobs:
            cur.execute(
                "UPDATE pet_forms SET sprite_url = ? WHERE form_uid = ?",
                (j["sprite_url"], j["form_uid"]),
            )
            updated += cur.rowcount
        conn.commit()
    except Exception as exc:  # noqa: BLE001
        conn.execute("ROLLBACK")
        print(f"回填失败已回滚: {exc}", file=sys.stderr)
        return 1
    finally:
        conn.close()

    print(f"转换 {converted} 个文件，回填 sprite_url {updated} 行")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
