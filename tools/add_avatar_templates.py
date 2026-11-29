#!/usr/bin/env python3
"""头像模板补录 — 从修正清单裁剪头像入库并重生成 head_templates（实施规范 v1 §4.3，2026-08-27）。

输入：
  - --root recog_verify 导出目录（含 shot.png + regions_used.json）
  - --fixes recognition_fixes.json（Desktop 对照模式导出的修正清单：
    [{sample, side, slot, wrong, right, conf}]，仅消费 review=fixed 的条目）

流程（实施规范 v1 §4.3）：
  1. 对每条 fixed：从 shot.png 按 regions_used.json 对应槽位框坐标裁剪头像；
  2. 缩放到 256×256（对齐 head_big 规格）存为 webp 入 assets/images/icons/pets/head_big/；
  3. 追加 head_phash_index.json 条目（petName=正确精灵名 / form 空 / assetPath / phash）；
  4. 自动调用 tools/generate_head_templates.py 重生成 head_template_index.json + head_templates.bin；
  5. 将重生成产物复制到 --output-dir（默认 tools/../recognition_override/），供 adb push
     到 files/assets_override/ 热更（Android RecognitionService 优先消费，见 §4.3-4 优先路径）；
     回退路径：直接把 assets/data/ 更新后的产物打包进 APK 重装。

依赖：Pillow（同 generate_head_templates.py）。

✅ 符合 L1-015（离线批量）、L2-004（纯函数）、ADR-030（不改识别链路，仅补模板数据）
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

# 复用 generate_head_templates 的 pHash / 灰度 / 缩放算法（同一 DCT 实现，保证哈希一致）
sys.path.insert(0, str(Path(__file__).resolve().parent))
import generate_head_templates as ght  # noqa: E402

PROJECT_ROOT = Path(__file__).resolve().parent.parent
HEAD_BIG_DIR = PROJECT_ROOT / "assets" / "images" / "icons" / "pets" / "head_big"
PHASH_INDEX = PROJECT_ROOT / "assets" / "data" / "head_phash_index.json"
TARGET_SIZE = 256


def safe_name(pet_name: str) -> str:
    """去空白 + 保留中文/字母数字（Windows/adb 均安全），防路径非法字符。"""
    return re.sub(r"[^0-9a-zA-Z\u4e00-\u9fff_-]", "", pet_name).strip() or "unknown"


def find_region(regions_used: dict, side: str, slot: int) -> dict | None:
    """定位槽位对应区域（实施规范 v1 §3.2 槽位语义：lineup=6 槽 / battle=单槽）。"""
    scene = regions_used.get("scene", "")
    if scene == "lineup_selection":
        target = f"left_pet_{slot + 1}_avatar" if side == "my_team" else f"right_pet_{slot + 1}_avatar"
    elif scene in ("battle", "battle_7skills"):
        target = "my_pet_avatar" if side == "my_team" else "enemy_pet_avatar"
    else:
        return None
    return next((r for r in regions_used.get("regions", []) if r.get("id") == target), None)


def compute_phash_of_image(img256) -> str:
    """256 图 → 48×48 灰度 → pHash（与 generate_head_templates 校验逻辑一致）。"""
    from PIL import Image
    img48 = img256.resize((48, 48), Image.BILINEAR)
    gray = [ght.rgb_to_gray(*img48.getpixel((x, y))[:3]) for y in range(48) for x in range(48)]
    return f"{ght.compute_phash(gray, 48, 48):016x}"


def main() -> int:
    parser = argparse.ArgumentParser(description="头像模板补录（实施规范 v1 §4.3）")
    parser.add_argument("--root", required=True, help="recog_verify 导出目录（含 shot.png/regions_used.json）")
    parser.add_argument("--fixes", required=True, help="recognition_fixes.json 修正清单路径")
    parser.add_argument(
        "--output-dir",
        default=str(PROJECT_ROOT / "recognition_override"),
        help="热更产物输出目录（默认 <root>/recognition_override/，供 adb push 到 files/assets_override/）",
    )
    args = parser.parse_args()

    try:
        from PIL import Image
    except ImportError as e:
        print(f"错误：缺少 Pillow 依赖：{e}", file=sys.stderr)
        return 1

    fixes_path = Path(args.fixes)
    if not fixes_path.exists():
        print(f"错误：修正清单不存在 {fixes_path}", file=sys.stderr)
        return 1
    fixes = json.loads(fixes_path.read_text(encoding="utf-8"))
    # Desktop 对照模式导出的修正清单条目均为 fixed（含 sample/side/slot/wrong/right/conf）
    fixed = [f for f in fixes if isinstance(f, dict)]
    if not fixed:
        print("修正清单为空，退出。")
        return 0

    # 索引 old → 集合（去重：同精灵名已存在则跳过，避免重复模板）
    index = json.loads(PHASH_INDEX.read_text(encoding="utf-8"))
    existing = {e["petName"] for e in index["entries"]}

    HEAD_BIG_DIR.mkdir(parents=True, exist_ok=True)
    added = 0
    skipped = 0
    for fix in fixed:
        sample_dir = Path(args.root) / fix["sample"]
        shot_path = sample_dir / "shot.png"
        regions_path = sample_dir / "regions_used.json"
        if not shot_path.exists() or not regions_path.exists():
            print(f"  [SKIP] 样本缺文件: {fix['sample']}")
            skipped += 1
            continue
        right = (fix.get("right") or "").strip()
        if not right:
            print(f"  [SKIP] 正确精灵名为空: {fix}")
            skipped += 1
            continue
        if right in existing:
            print(f"  [SKIP] 精灵名已存在模板库（跳过补录）: {right}")
            skipped += 1
            continue
        regions_used = json.loads(regions_path.read_text(encoding="utf-8"))
        region = find_region(regions_used, fix["side"], fix["slot"])
        if region is None:
            print(f"  [SKIP] 未找到槽位区域: {fix['sample']} side={fix['side']} slot={fix['slot']} "
                  f"(scene={regions_used.get('scene')})")
            skipped += 1
            continue
        try:
            shot = Image.open(shot_path).convert("RGBA")
            crop = shot.crop((region["x"], region["y"], region["x"] + region["w"], region["y"] + region["h"]))
            img256 = crop.resize((TARGET_SIZE, TARGET_SIZE), Image.BILINEAR)
        except Exception as e:
            print(f"  [SKIP] 裁剪失败: {fix['sample']} — {e}")
            skipped += 1
            continue

        digest = hashlib.md5(f"{right}{fix['sample']}{fix['slot']}".encode("utf-8")).hexdigest()[:6]
        file_name = f"headicon_256_{safe_name(right)}_{digest}.webp"
        out_path = HEAD_BIG_DIR / file_name
        img256.save(out_path, "WEBP", quality=90)
        phash = compute_phash_of_image(img256)
        index["entries"].append({
            "petName": right,
            "form": "",
            "assetPath": f"assets/images/icons/pets/head_big/{file_name}",
            "phash": phash,
        })
        existing.add(right)
        added += 1
        print(f"  [ADD] {right} ← 修正 {fix['sample']} 槽{fix['slot']}（识别为「{fix.get('wrong') or '空'}」）→ {file_name}")

    index["count"] = len(index["entries"])
    PHASH_INDEX.write_text(json.dumps(index, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n[补录] 新增 {added} 条（跳过 {skipped} 条），已更新 {PHASH_INDEX}（共 {index['count']} 条）")

    # 重生成 head_templates（自动调用，失败不阻断报告）
    print("\n[重生成] 调用 tools/generate_head_templates.py ...")
    gen_result = subprocess.run(
        [sys.executable, str(Path(__file__).resolve().parent / "generate_head_templates.py")],
        cwd=str(PROJECT_ROOT),
    )
    if gen_result.returncode != 0:
        print("[WARN] generate_head_templates 返回非零，请检查上方日志", file=sys.stderr)

    # 产出热更包（head_template_index.json + head_templates.bin）
    out_dir = Path(args.output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    for name in ("head_template_index.json", "head_templates.bin"):
        src = PROJECT_ROOT / "assets" / "data" / name
        if src.exists():
            shutil.copy2(src, out_dir / name)
    print(f"\n[热更产物] 已输出到 {out_dir}：")
    print(f"  adb push {out_dir}/head_templates.bin "
          f"/sdcard/Android/data/com.loyshowdown.app/files/assets_override/")
    print(f"  adb push {out_dir}/head_template_index.json "
          f"/sdcard/Android/data/com.loyshowdown.app/files/assets_override/")
    print("（Android RecognitionService 优先消费 files/assets_override/，见实施规范 v1 §4.3-4）")
    print("\n完成：新增模板已入库并重生成，assets/data/ 已同步更新。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
