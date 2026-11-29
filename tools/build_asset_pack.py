# -*- coding: utf-8 -*-
"""生成「洛克王国世界 · 图片素材包」并打包 zip。

用法:
    python -I tools/build_asset_pack.py               # 生成到 dist_asset_pack/
    python -I tools/build_asset_pack.py --zip         # 同时打 zip
    python -I tools/build_asset_pack.py --dry-run     # 只统计不落盘
"""
from __future__ import annotations

import argparse
import os
import shutil
import sys
import zipfile
from datetime import datetime
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from asset_pack import build as B  # noqa: E402
from asset_pack import docs as D  # noqa: E402

REPO = Path(__file__).resolve().parents[1]
DEFAULT_OUT = REPO / "dist_asset_pack"
PACK_NAME = "洛克王国世界_图片素材包_v1.0"
TEMPLATES = REPO / "tools" / "asset_pack" / "templates"


def _check_out_dir(out_dir: Path) -> Path:
    """输出目录限定在仓库内，且只允许覆盖本工具自己的产物目录。"""
    resolved = out_dir.resolve()
    if not resolved.is_relative_to(REPO):
        raise ValueError(f"输出目录必须在仓库内: {resolved}")
    if resolved == REPO:
        raise ValueError("拒绝把仓库根目录当作输出目录")
    return resolved


def _summary(entries: list, skipped: dict) -> dict:
    excluded = {}
    for label, files in skipped.items():
        if files:
            excluded[label] = len(files)
    return {"excluded_summary": excluded}


def _category_rows(entries: list) -> str:
    stats: dict[str, dict] = {}
    for e in entries:
        slot = stats.setdefault(e.category, {"n": 0, "ext": set()})
        slot["n"] += 1
        slot["ext"].add(e.ext.lstrip(".").upper())
    rows = []
    for folder, (name, desc) in D.CATEGORY_DESC.items():
        slot = stats.get(name)
        if not slot:
            continue
        fmt = " + ".join(sorted(slot["ext"]))
        rows.append(f"| `{folder}/` | {desc.split('。')[0]} | {slot['n']} | {fmt} |")
    return "\n".join(rows)


def _tree(entries: list) -> str:
    counts = {}
    for e in entries:
        counts[e.folder] = counts.get(e.folder, 0) + 1
    lines = [f"{PACK_NAME}/"]
    lines.append("├── README.md            本文件（给人看）")
    lines.append("├── AI_GUIDE.md          给 AI 的检索指南（优先先读这份）")
    lines.append("├── INDEX.json           结构化总索引")
    lines.append("├── INDEX.csv            表格索引（Excel / grep / 脚本）")
    lines.append("├── 精灵总表.md          搜精灵名 → 立绘/头像路径")
    lines.append("├── 技能总表.md          搜技能名 → 图标路径")
    folders = sorted(counts)
    for i, folder in enumerate(folders):
        branch = "└──" if i == len(folders) - 1 else "├──"
        lines.append(f"{branch} {folder}/" + " " * max(1, 16 - len(folder)) + f"{counts[folder]} 张")
    return "\n".join(lines)


def _excluded_rows(skipped: dict) -> str:
    rows = []
    for label, files in skipped.items():
        if files:
            pretty = label.replace("未命名跳过", "（查不到中文名）")
            rows.append(f"- {pretty}：**{len(files)}** 个，未进入素材包")
    return "\n".join(rows) if rows else "- 无"


def _write_texts(out_dir: Path, index_json: str, index_csv: str, pet_md: str,
                 skill_md: str, readme: str, guide: str) -> None:
    """写包根目录的索引与说明（文件名固定，全部落在 out_dir 内）。"""
    for name, text in (
        ("INDEX.json", index_json),
        ("INDEX.csv", index_csv),
        ("精灵总表.md", pet_md),
        ("技能总表.md", skill_md),
        ("README.md", readme),
        ("AI_GUIDE.md", guide),
    ):
        (out_dir / name).write_text(text, encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--zip", action="store_true", help="生成完成后打包 zip")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    out_dir = _check_out_dir(Path(args.out))
    print("[1/5] 扫描素材并构建中文名映射 …")
    result = B.collect_all()
    entries = result["entries"]
    skipped = result["skipped"]
    print(f"      可收录 {len(entries)} 张")
    for label, files in skipped.items():
        if files:
            print(f"      剔除 {label}: {len(files)}")
    if args.dry_run:
        return 0

    print("[2/5] 清理输出目录 …")
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)

    print("[3/5] 复制图片 …")
    records = B.write_pack(entries, str(out_dir))

    print("[4/5] 生成索引与说明 …")
    stats = _summary(entries, skipped)
    values = {
        "TOTAL": len(records),
        "CATEGORY_ROWS": _category_rows(entries),
        "TREE": _tree(entries),
        "EXCLUDED_ROWS": _excluded_rows(skipped),
        "GENERATED_AT": datetime.now().astimezone().strftime("%Y-%m-%d %H:%M"),
        "SOURCE_VERSION": "seed 2.0.62 / assets 快照",
    }
    readme = D.render_text((TEMPLATES / "README.md").read_text(encoding="utf-8"), values)
    guide = D.render_text((TEMPLATES / "AI_GUIDE.md").read_text(encoding="utf-8"), values)
    _write_texts(
        out_dir,
        D.index_json_text(records, stats),
        D.index_csv_text(records),
        D.pet_catalog_text(records),
        D.skill_catalog_text(records),
        readme,
        guide,
    )

    print("[5/5] 校验 …")
    bad = [r["file"] for r in records if not (out_dir / r["file"]).is_file()]
    if bad:
        print(f"      !! {len(bad)} 个文件缺失，示例: {bad[:3]}")
        return 1
    total_mb = sum(os.path.getsize(out_dir / r["file"]) for r in records) / 1024 / 1024
    print(f"      OK：{len(records)} 张，{total_mb:.1f} MB")

    if args.zip:
        zip_path = (REPO / f"{PACK_NAME}.zip").resolve()
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
            for rec in records:
                rel = f"{PACK_NAME}/{rec['file']}"
                zf.write(out_dir / rec["file"], rel)
            for name in ("README.md", "AI_GUIDE.md", "INDEX.json", "INDEX.csv",
                         "精灵总表.md", "技能总表.md"):
                zf.write(out_dir / name, f"{PACK_NAME}/{name}")
        print(f"      ZIP: {zip_path} "
              f"({os.path.getsize(zip_path) / 1024 / 1024:.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
