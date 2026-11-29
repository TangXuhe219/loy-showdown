"""本地打包测试工具 —— 模拟 App+Worker 产出批对象，投入本地 drop 目录。

用途（ADR-027 §2.2 / §5.3 测试闭环）：
  无需 R2 凭证即可端到端验证 SamplePuller：本工具产出一个合法批对象 ZIP
  放到 --drop 目录，随后 `sample_puller.py --mode local --drop ...` 即可拉取。

两种用法：
  1) 合成测试批（无真实数据也能跑）：
       python pack_local_batch.py --make-test 3 --bucket 2_23 \
           --scene lineup_selection --drop ./_r2_drop
  2) 打包真实原始目录（每子目录 = 一张截屏贡献）：
       python pack_local_batch.py --pack ./raw_contribs --drop ./_r2_drop
       # raw_contribs/<shot_id>/screenshot.jpg + labels.json + meta.json

分层：Python 工具层，仅标准库。
合规：✅ 符合 L1-012、L3-002。
"""

from __future__ import annotations

import argparse
import json
import os
import struct
import zlib

from batch_schema import ALLOWED_SCREENSHOT_EXT, Batch, Shot, pack_batch


# ---- 最小 PNG 合成（避免依赖 PIL）----
def _make_png(width: int, height: int, rgb: tuple[int, int, int]) -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        c = tag + data
        return struct.pack(">I", len(data)) + c + struct.pack(">I", zlib.crc32(c) & 0xFFFFFFFF)

    sig = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)  # 8-bit RGB
    raw = bytearray()
    for _ in range(height):
        raw.append(0)  # filter type 0
        for _ in range(width):
            raw += bytes(rgb)
    idat = zlib.compress(bytes(raw))
    return sig + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def _make_test_shot(shot_id: str, ts: str, bucket: str, scene: str) -> Shot:
    import random
    color = tuple(random.randint(40, 220) for _ in range(3))
    png = _make_png(96, 64, color)
    labels = [
        {
            "box_px": {"x": 10, "y": 10, "w": 40, "h": 40},
            "box_ratio": {"x": 0.1, "y": 0.15, "w": 0.4, "h": 0.6},
            "pet_name": "炮米花",
            "form": "base",
            "confidence": 0.92,
            "region_type": "pet_card",
            "slot": 0,
            "side": "ally",
        },
        {
            "box_px": {"x": 60, "y": 10, "w": 30, "h": 30},
            "box_ratio": {"x": 0.6, "y": 0.15, "w": 0.3, "h": 0.45},
            "pet_name": "???",
            "form": "base",
            "confidence": 0.31,
            "region_type": "pet_card",
            "slot": 1,
            "side": "ally",
        },
    ]
    meta = {
        "shot_id": shot_id,
        "ts": ts,
        "device_width": 1080,
        "device_height": 2400,
        "aspect_bucket": bucket,
        "scene": scene,
        "platform": "android",
    }
    return Shot(
        shot_id=shot_id,
        screenshot_bytes=png,
        screenshot_ext=".png",
        labels=labels,
        meta=meta,
        ts=ts,
    )


def make_test_batch(n: int, bucket: str, scene: str, platform: str) -> Batch:
    from datetime import datetime, timezone

    base_ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S")
    shots = [
        _make_test_shot(f"shot_{i:03d}", f"{base_ts}_{i}", bucket, scene)
        for i in range(n)
    ]
    return Batch(bucket=bucket, scene=scene, platform=platform, shots=shots)


def pack_raw_dir(raw_dir: str, bucket: str, scene: str, platform: str) -> Batch:
    shot_dirs = sorted(
        d for d in os.listdir(raw_dir)
        if os.path.isdir(os.path.join(raw_dir, d))
    )
    if not shot_dirs:
        raise ValueError(f"raw 目录无子目录: {raw_dir}")
    shots: list[Shot] = []
    for sd in shot_dirs:
        d = os.path.join(raw_dir, sd)
        # 找截屏
        img = next(
            (f for f in os.listdir(d) if f.lower().endswith(ALLOWED_SCREENSHOT_EXT)),
            None,
        )
        if img is None:
            raise ValueError(f"{sd} 缺截屏文件")
        ext = os.path.splitext(img)[1].lower()
        with open(os.path.join(d, img), "rb") as f:
            img_bytes = f.read()
        labels_path = os.path.join(d, "labels.json")
        meta_path = os.path.join(d, "meta.json")
        if not os.path.exists(labels_path) or not os.path.exists(meta_path):
            raise ValueError(f"{sd} 缺 labels.json 或 meta.json")
        with open(labels_path, "r", encoding="utf-8") as f:
            labels = json.load(f)
        with open(meta_path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        meta.setdefault("aspect_bucket", bucket)
        meta.setdefault("scene", scene)
        shots.append(
            Shot(
                shot_id=sd,
                screenshot_bytes=img_bytes,
                screenshot_ext=ext,
                labels=labels,
                meta=meta,
                ts=str(meta.get("ts", sd)),
            )
        )
    return Batch(bucket=bucket, scene=scene, platform=platform, shots=shots)


def main() -> int:
    parser = argparse.ArgumentParser(description="合成/打包批对象到本地 drop（测试用）")
    parser.add_argument("--make-test", type=int, default=0, help="合成 N 张测试截屏")
    parser.add_argument("--pack", default="", help="打包真实 raw 目录")
    parser.add_argument("--bucket", default="2_23", help="aspect bucket（默认 2_23）")
    parser.add_argument("--scene", default="lineup_selection", help="场景")
    parser.add_argument("--platform", default="android", help="平台")
    parser.add_argument("--drop", default="./_r2_drop/", help="输出 drop 目录")
    args = parser.parse_args()

    if args.make_test > 0:
        batch = make_test_batch(args.make_test, args.bucket, args.scene, args.platform)
    elif args.pack:
        batch = pack_raw_dir(args.pack, args.bucket, args.scene, args.platform)
    else:
        print("错误: 需指定 --make-test N 或 --pack RAW_DIR", flush=True)
        return 1

    os.makedirs(args.drop, exist_ok=True)
    out_zip = os.path.join(args.drop, f"{batch.batch_id}.zip")
    pack_batch(batch, out_zip)
    print(f"[pack] 已生成批对象: {out_zip}（{len(batch.shots)} 张截屏）", flush=True)
    print(f"[pack] 下一步: python sample_puller.py --mode local --drop {args.drop} --output ./training_data/calibration --gc", flush=True)
    return 0


if __name__ == "__main__":
    import sys
    sys.exit(main())
