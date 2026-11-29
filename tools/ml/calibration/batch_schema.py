"""批对象格式契约（App/Worker → SamplePuller 集成契约）。

单一真相源：App 端 SampleContributor 打包、Cloudflare Worker 接收校验、
SamplePuller 解压，三方都依赖本模块的常量与 pack/unpack，禁止各自硬编码。

批对象 = 一个 ZIP（单请求 flush，1 次 R2 Class A 操作），内部结构：

    <batch_id>.zip
    ├── batch_meta.json
    │   {
    │     "schema_version": 1,
    │     "batch_id": "b_20260823T060800z_8f3a",
    │     "bucket": "2_23",            # aspect bucket（宽高比分桶）
    │     "scene": "lineup_selection", # 识别场景
    │     "platform": "android",       # 来源平台
    │     "generated_at": "2026-08-23T06:08:00Z",
    │     "shot_count": 3,
    │     "device": {"model": "...", "os": "..."}   # 可选
    │   }
    └── shots/
        ├── <shot_id>/
        │   ├── screenshot.jpg         # 完整截屏（JPEG q~80 或 PNG）
        │   ├── labels.json            # 该截屏各识别区域数组（FloatingSample 形态）
        │   └── meta.json              # {shot_id, ts, device_width, device_height,
        │                              #  aspect_bucket, scene, platform, ...}
        └── ...

解压后落本地布局（与既有 fetch_calibration_datasets.py 完全一致，下游零改）：

    <output>/<bucket>/<scene>/<ts>_<shot_id>/
        screenshot.<ext>
        labels.json
        meta.json

分层：Python 工具层，仅依赖标准库（zipfile / json）。
合规：✅ 符合 L1-012（边界集中）、L2-009/011（复用单一 schema，不复制）、L3-002（先 ADR 后实现）。
"""

from __future__ import annotations

import io
import json
import os
import zipfile
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Iterable, Optional

# ---- 常量（契约，勿随意改；改则升 schema_version）----
BATCH_SCHEMA_VERSION = 1
BATCH_META_FILE = "batch_meta.json"
SHOTS_DIR = "shots"
SHOT_SCREENSHOT_NAME = "screenshot"  # 实际扩展名按截图原格式
SHOT_LABELS_FILE = "labels.json"
SHOT_META_FILE = "meta.json"
ALLOWED_SCREENSHOT_EXT = (".jpg", ".jpeg", ".png", ".webp")

# labels.json 中每条区域记录的必填字段（FloatingSample 形态子集）
LABEL_REQUIRED_FIELDS = (
    "box_px",
    "box_ratio",
    "pet_name",
    "form",
    "confidence",
)


@dataclass
class Shot:
    """单张截屏贡献。"""

    shot_id: str
    screenshot_bytes: bytes
    screenshot_ext: str  # 含点，如 ".jpg"
    labels: list[dict[str, Any]]
    meta: dict[str, Any]
    ts: str = ""  # 用于本地目录名 {ts}_{shot_id}

    def __post_init__(self) -> None:
        if not self.shot_id:
            raise ValueError("shot_id 必填")
        ext = self.screenshot_ext.lower()
        if ext not in ALLOWED_SCREENSHOT_EXT:
            raise ValueError(f"截屏扩展名不合法: {ext}")
        if not isinstance(self.labels, list):
            raise ValueError("labels 必须是数组")
        for i, lab in enumerate(self.labels):
            missing = [f for f in LABEL_REQUIRED_FIELDS if f not in lab]
            if missing:
                raise ValueError(
                    f"第 {i} 条 label 缺必填字段: {missing}"
                )
        # meta 至少带 device 尺寸与 aspect_bucket（区域修正闭环需要）
        for f in ("device_width", "device_height", "aspect_bucket"):
            if f not in self.meta:
                raise ValueError(f"meta 缺字段: {f}")


@dataclass
class Batch:
    """一个批对象。"""

    bucket: str
    scene: str
    platform: str
    shots: list[Shot]
    generated_at: str = field(
        default_factory=lambda: datetime.now(timezone.utc)
        .strftime("%Y-%m-%dT%H:%M:%SZ")
    )
    device: dict[str, Any] = field(default_factory=dict)
    batch_id: str = field(
        default_factory=lambda: "b_"
        + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        + "_"
        + os.urandom(2).hex()
    )

    def meta_dict(self) -> dict[str, Any]:
        return {
            "schema_version": BATCH_SCHEMA_VERSION,
            "batch_id": self.batch_id,
            "bucket": self.bucket,
            "scene": self.scene,
            "platform": self.platform,
            "generated_at": self.generated_at,
            "shot_count": len(self.shots),
            "device": self.device,
        }


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def pack_batch(batch: Batch, output_zip_path: str) -> str:
    """把 Batch 打包成 ZIP 批对象写到 output_zip_path。返回该路径。"""
    if not batch.shots:
        raise ValueError("批对象至少含 1 张截屏")
    with zipfile.ZipFile(output_zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(BATCH_META_FILE, json.dumps(batch.meta_dict(), ensure_ascii=False, indent=2))
        for shot in batch.shots:
            prefix = f"{SHOTS_DIR}/{shot.shot_id}"
            # 截屏文件名保留原始扩展名
            img_name = f"{SHOT_SCREENSHOT_NAME}{shot.screenshot_ext.lower()}"
            zf.writestr(f"{prefix}/{img_name}", shot.screenshot_bytes)
            zf.writestr(
                f"{prefix}/{SHOT_LABELS_FILE}",
                json.dumps(shot.labels, ensure_ascii=False, indent=2),
            )
            # meta 补 schema 与派生字段
            shot_meta = dict(shot.meta)
            shot_meta.setdefault("schema_version", BATCH_SCHEMA_VERSION)
            shot_meta.setdefault("shot_id", shot.shot_id)
            shot_meta.setdefault("ts", shot.ts)
            shot_meta.setdefault("bucket", batch.bucket)
            shot_meta.setdefault("scene", batch.scene)
            shot_meta.setdefault("platform", batch.platform)
            shot_meta.setdefault("image_ext", shot.screenshot_ext.lower())
            zf.writestr(
                f"{prefix}/{SHOT_META_FILE}",
                json.dumps(shot_meta, ensure_ascii=False, indent=2),
            )
    return output_zip_path


def validate_batch_meta(meta: dict[str, Any]) -> None:
    """校验 batch_meta.json 基本结构；不合法抛 ValueError。"""
    if meta.get("schema_version") != BATCH_SCHEMA_VERSION:
        raise ValueError(
            f"schema_version 不匹配: 期望 {BATCH_SCHEMA_VERSION}, "
            f"实际 {meta.get('schema_version')}"
        )
    for f in ("batch_id", "bucket", "scene", "platform", "shot_count"):
        if f not in meta:
            raise ValueError(f"batch_meta 缺字段: {f}")
    if not isinstance(meta.get("shot_count"), int) or meta["shot_count"] < 1:
        raise ValueError("shot_count 必须为正整数")


@dataclass
class UnpackedShot:
    rel_dir: str  # 相对 output 的目录，如 2_23/lineup_selection/2026..._abc
    screenshot_name: str  # screenshot.jpg
    labels: list[dict[str, Any]]
    meta: dict[str, Any]


def unpack_batch(zip_path: str, output_dir: str) -> list[UnpackedShot]:
    """解压批对象到 output_dir/<bucket>/<scene>/<ts>_<shot_id>/。

    返回每张截屏的落盘信息。与 fetch_calibration_datasets.py 布局一致。
    """
    results: list[UnpackedShot] = []
    with zipfile.ZipFile(zip_path, "r") as zf:
        names = set(zf.namelist())
        if BATCH_META_FILE not in names:
            raise ValueError(f"批对象缺少 {BATCH_META_FILE}")
        meta = json.loads(zf.read(BATCH_META_FILE).decode("utf-8"))
        validate_batch_meta(meta)
        bucket = meta["bucket"]
        scene = meta["scene"]

        # 枚举 shots/* 子目录
        shot_ids: set[str] = set()
        for n in names:
            parts = n.split("/")
            if len(parts) >= 2 and parts[0] == SHOTS_DIR and parts[1]:
                shot_ids.add(parts[1])
        if not shot_ids:
            raise ValueError("批对象不含任何 shots/")

        for shot_id in sorted(shot_ids):
            prefix = f"{SHOTS_DIR}/{shot_id}"
            # 找截屏文件（扩展名在允许列表）
            img_name = next(
                (
                    p.split("/")[-1]
                    for p in names
                    if p.startswith(prefix + "/")
                    and p.split("/")[-1].startswith(SHOT_SCREENSHOT_NAME)
                    and p.split("/")[-1][len(SHOT_SCREENSHOT_NAME):].lower()
                    in ALLOWED_SCREENSHOT_EXT
                ),
                None,
            )
            if img_name is None:
                raise ValueError(f"shot {shot_id} 缺截屏文件")
            labels_name = f"{prefix}/{SHOT_LABELS_FILE}"
            meta_name = f"{prefix}/{SHOT_META_FILE}"
            if labels_name not in names or meta_name not in names:
                raise ValueError(f"shot {shot_id} 缺 labels.json 或 meta.json")

            shot_meta = json.loads(zf.read(meta_name).decode("utf-8"))
            ts = str(shot_meta.get("ts") or shot_meta.get("shot_id") or shot_id)
            # 统一正斜杠，跨平台/跨工具一致（路径拼接时用 os.path.join 还原）
            rel_dir = "/".join([bucket, scene, f"{ts}_{shot_id}"])
            dest = os.path.join(output_dir, rel_dir)
            os.makedirs(dest, exist_ok=True)
            # 写截屏
            with open(os.path.join(dest, img_name), "wb") as f:
                f.write(zf.read(f"{prefix}/{img_name}"))
            # 写 labels
            labels = json.loads(zf.read(labels_name).decode("utf-8"))
            with open(
                os.path.join(dest, SHOT_LABELS_FILE), "w", encoding="utf-8"
            ) as f:
                json.dump(labels, f, ensure_ascii=False, indent=2)
            # 写 meta（合并 batch 级信息）
            merged_meta = dict(shot_meta)
            merged_meta["batch_id"] = meta["batch_id"]
            merged_meta["platform"] = shot_meta.get("platform") or meta["platform"]
            with open(
                os.path.join(dest, SHOT_META_FILE), "w", encoding="utf-8"
            ) as f:
                json.dump(merged_meta, f, ensure_ascii=False, indent=2)

            results.append(
                UnpackedShot(
                    rel_dir=rel_dir,
                    screenshot_name=img_name,
                    labels=labels,
                    meta=merged_meta,
                )
            )
    return results


def iter_batch_zip_bytes(zip_bytes: bytes) -> tuple[dict[str, Any], list[UnpackedShot]]:
    """从内存字节解压（Worker 侧校验用，避免落盘）。返回 (meta, shots 内存信息)。"""
    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        meta = json.loads(zf.read(BATCH_META_FILE).decode("utf-8"))
        validate_batch_meta(meta)
        return meta, []  # 内存模式仅校验结构；完整解压用 unpack_batch
