#!/usr/bin/env python3
"""视觉训练图像 v1：NAS 原始样本 → 类别×平台数据集（ADR-200）。

输入（只读）：
  NAS <NAS_ARCHIVE_ROOT>/samples/<source>/dt=YYYY-MM-DD/*.zip
输出（派生）：
  NAS <NAS_ARCHIVE_ROOT>/datasets/vision/v1/
    manifest.json / README.md / matches.jsonl / labels.jsonl
    bundles/<category>/<platform>.zip        # 内含 images/ + index.jsonl

设计纪律：
  - 只做归一分拣，不做模型自动打标；
  - exact_set 只保留集合语义，绝不写单图 label_pet；
  - 缺口写 manifest.gaps，不允许静默；
  - 原始 samples/ 不修改、不删除。

运行（服务器 / 有 NAS SSH 环境）：
  python3 build_vision_dataset.py --dry-run --out /tmp/vision_v1
  python3 build_vision_dataset.py --upload
本地无 NAS 时可用 --samples-root 指向已下载的 samples 目录做离线构建。
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import hashlib
import io
import json
import os
import posixpath
import re
import stat
import sys
import tempfile
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

DATASET_SCHEMA = "vision_dataset_v1"
CROP_SCHEMA = "vision_crop_v1"
MATCH_SCHEMA = "vision_match_v1"
CATEGORIES = (
    "starter_avatar",
    "battle_onfield_avatar",
    "battle_bench_avatar",
)
LABEL_STRENGTH = {
    "exact_slot": 5,
    "exact_set": 4,
    "supplementary": 3,
    "unlabeled": 2,
    "uncertain": 1,
}
ROI_RE = re.compile(r"\.(jpg|jpeg|png)$", re.IGNORECASE)
TS_RE = re.compile(r"_(\d{10,})$")
# 历史 training_roi 的过场/纯色帧 JPEG 只有 ~1KB；正常头像约 4-7KB。
# 仅过滤 unlabeled 补充素材，绝不影响 avatar_truth 的 exact_set；阈值显式写入 manifest。
TRAINING_ROI_MIN_BYTES = 2000


# ───────────────────────── 基础工具 ─────────────────────────

def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def parse_ts_from_name(name: str) -> int | None:
    stem = ROI_RE.sub("", Path(name).name)
    m = TS_RE.search(stem)
    if not m:
        return None
    try:
        return int(m.group(1))
    except ValueError:
        return None


def ext_of(data: bytes, fallback: str = ".png") -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    return fallback


def safe_part(value: Any, limit: int = 80) -> str:
    text = "" if value is None else str(value)
    text = re.sub(r"[^0-9A-Za-z_.-]+", "_", text).strip("._")
    return (text or "na")[:limit]


def load_env_file(path: str | None) -> None:
    """只装载 NAS_* 变量；不打印、不覆盖已有环境变量。"""
    if not path:
        return
    p = Path(path)
    if not p.is_file():
        return
    for line in p.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        if not k.startswith("NAS_"):
            continue
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"'):
            v = v[1:-1]
        os.environ.setdefault(k, v)


def find_helper_dir(explicit: str | None) -> Path:
    candidates = []
    if explicit:
        candidates.append(Path(explicit))
    here = Path(__file__).resolve()
    if len(here.parents) >= 3:
        candidates.append(here.parents[2] / "deploy" / "scripts")
    candidates.append(Path("/opt/loy_showdown/deploy/scripts"))
    for c in candidates:
        if (c / "archive_samples_to_nas.py").is_file():
            return c
    raise SystemExit("找不到 deploy/scripts/archive_samples_to_nas.py（可用 --helper-dir 指定）")


def infer_platform(source: str, match: dict | None, batch_meta: dict | None, shot_meta: dict | None) -> tuple[str, str]:
    """返回 (platform, provenance)。禁止用分辨率猜平台。"""
    for obj in (shot_meta, match, batch_meta):
        if not isinstance(obj, dict):
            continue
        p = obj.get("platform")
        if isinstance(p, str) and p in ("android", "windows"):
            return p, "explicit"
    gen = ""
    if isinstance(batch_meta, dict):
        gen = str(batch_meta.get("generator") or "")
    if "desktop" in gen:
        return "windows", "generator"
    if "android" in gen:
        return "android", "generator"
    if source == "avatar_truth":
        # 2026-10-26 之前 Android 上传的 match_truth_v1 没有 platform 字段；
        # 这批数据的来源已知为 Android。显式登记为 legacy 推定（L1-019），
        # 新采集必须写 platform，构建器不再走此分支。
        return "android", "legacy_avatar_truth"
    return "unknown", "unknown"


# ───────────────────────── 数据模型 ─────────────────────────

@dataclass
class Crop:
    category: str
    platform: str
    source: str
    match_key: str | None
    battle_id: str | None
    settle_usec: int | None
    captured_at_ms: int | None
    side: str | None
    slot: int | None
    starter_slot: int | None
    region_id: str | None
    label_level: str
    label_source: str
    label_pet: str | None
    label_form: str | None
    width: int | None
    height: int | None
    data: bytes
    sha256: str
    source_batch_id: str
    source_member: str
    part_index: int | None = None
    part_count: int | None = None


@dataclass
class Builder:
    crops: dict[tuple, Crop] = field(default_factory=dict)
    matches: dict[str, dict] = field(default_factory=dict)
    sources: set[str] = field(default_factory=set)
    platform_provenance: dict[str, int] = field(default_factory=dict)
    skipped: dict[str, int] = field(default_factory=dict)
    quality_filtered: dict[str, int] = field(default_factory=dict)

    def add_crop(self, crop: Crop) -> None:
        # 同图同类别同平台同 match：保留标签更强者（exact_slot > exact_set > supplementary > unlabeled）。
        key = (crop.category, crop.platform, crop.sha256, crop.match_key or "")
        old = self.crops.get(key)
        if old is None or LABEL_STRENGTH.get(crop.label_level, 0) >= LABEL_STRENGTH.get(old.label_level, 0):
            self.crops[key] = crop
        self.sources.add(crop.source_batch_id)
        self.platform_provenance[crop.platform] = self.platform_provenance.get(crop.platform, 0) + 1

    def add_match(self, record: dict) -> None:
        key = str(record.get("match_key"))
        old = self.matches.get(key)
        if old is None:
            self.matches[key] = record
            return
        # 分片重复的 match.json：保留更完整的 roster/visible_sides
        if len(record.get("roster_by_side", {}).get("my", [])) > len(old.get("roster_by_side", {}).get("my", [])):
            self.matches[key] = record


# ───────────────────────── 各来源解析 ─────────────────────────

def parse_avatar_truth(zf: zipfile.ZipFile, zip_name: str, builder: Builder) -> None:
    try:
        match = json.loads(zf.read("match.json"))
        part = json.loads(zf.read("part.json")) if "part.json" in zf.namelist() else {}
    except Exception as exc:
        builder.skipped[f"avatar_truth_parse:{zip_name}"] = 1
        print(f"[skip] {zip_name}: {exc}", file=sys.stderr)
        return
    if not isinstance(match, dict):
        return
    batch_id = Path(zip_name).stem
    settle = match.get("settle_usec")
    try:
        settle_usec = int(settle) if settle not in (None, "") else None
    except (TypeError, ValueError):
        settle_usec = None
    battle_id = match.get("battle_id")
    battle_id = str(battle_id) if battle_id not in (None, "") else None
    match_key = battle_id or (str(settle_usec) if settle_usec is not None else batch_id)
    platform, prov = infer_platform("avatar_truth", match, None, None)
    part_index = part.get("part_index")
    part_count = part.get("part_count")

    # match 级记录：只保留训练必需字段；不带昵称/playerId。
    roster = match.get("roster_by_side") or {}
    record = {
        "schema": MATCH_SCHEMA,
        "match_key": match_key,
        "platform": platform,
        "platform_provenance": prov,
        "source": "avatar_truth",
        "settle_usec": settle_usec,
        "battle_id": battle_id,
        "captured_at_ms": match.get("captured_at_ms"),
        "resolution": match.get("resolution"),
        "visible_sides": match.get("visible_sides") or [],
        "label_level": match.get("label_level") or {},
        "label_source": match.get("label_source"),
        "roster_by_side": {
            side: [
                {k: row.get(k) for k in ("slot", "cluster_id", "conf_id", "name", "form", "hp", "hp_max", "state", "battled")}
                for row in (roster.get(side) or [])
                if isinstance(row, dict)
            ]
            for side in ("my", "enemy")
        },
        "source_batch_id": batch_id,
    }
    builder.add_match(record)

    label_levels = match.get("label_level") or {}
    for crop in match.get("crops") or []:
        if not isinstance(crop, dict):
            continue
        member = crop.get("file")
        if not isinstance(member, str) or member not in zf.namelist():
            continue
        data = zf.read(member)
        side = crop.get("side")
        builder.add_crop(Crop(
            category="starter_avatar",
            platform=platform,
            source="avatar_truth",
            match_key=match_key,
            battle_id=battle_id,
            settle_usec=settle_usec,
            captured_at_ms=match.get("captured_at_ms"),
            side=side if side in ("my", "enemy") else None,
            slot=None,
            starter_slot=crop.get("starter_slot"),
            region_id=crop.get("region_id"),
            label_level=str(label_levels.get(side, "uncertain")) if side else "uncertain",
            label_source=str(match.get("label_source") or "settle_0x132c"),
            label_pet=None,
            label_form=None,
            width=crop.get("w"),
            height=crop.get("h"),
            data=data,
            sha256=sha256_bytes(data),
            source_batch_id=batch_id,
            source_member=member,
            part_index=part_index,
            part_count=part_count,
        ))

    battle_level = str(match.get("battle_label_level") or "supplementary")
    battle_source = str(match.get("battle_label_source") or "in_battle_screenshot")
    for crop in match.get("battle_crops") or []:
        if not isinstance(crop, dict):
            continue
        member = crop.get("file")
        if not isinstance(member, str) or member not in zf.namelist():
            continue
        kind = str(crop.get("kind") or "").lower()
        category = "battle_bench_avatar" if kind == "bench" else "battle_onfield_avatar"
        side = crop.get("side")
        data = zf.read(member)
        builder.add_crop(Crop(
            category=category,
            platform=platform,
            source="avatar_truth",
            match_key=match_key,
            battle_id=battle_id,
            settle_usec=settle_usec,
            captured_at_ms=crop.get("batch_captured_at_ms") or match.get("captured_at_ms"),
            side=side if side in ("my", "enemy") else None,
            slot=crop.get("slot"),
            starter_slot=None,
            region_id=crop.get("region_id"),
            label_level=battle_level,
            label_source=battle_source,
            label_pet=None,
            label_form=None,
            width=crop.get("w"),
            height=crop.get("h"),
            data=data,
            sha256=sha256_bytes(data),
            source_batch_id=batch_id,
            source_member=member,
            part_index=part_index,
            part_count=part_count,
        ))


def roi_category(name: str) -> tuple[str, str | None, int | None] | None:
    """training_roi 文件名 → (category, side, slot)；不是头像类返回 None。"""
    base = Path(name).name.lower()
    m = re.search(r"(?:lineup_selection|lineup)[_-](left|right)_pet_([1-6])_avatar", base)
    if m:
        return "starter_avatar", "my" if m.group(1) == "left" else "enemy", int(m.group(2))
    m = re.search(r"battle(?:_(?:7skills_battle7|7skills|battle7))?[_-](ally|enemy)_pet_avatar", base)
    if m:
        return "battle_onfield_avatar", "my" if m.group(1) == "ally" else "enemy", None
    m = re.search(r"battle(?:_(?:7skills_battle7|7skills|battle7))?[_-]jini_to_be_deployed_([1-6])", base)
    if m:
        return "battle_bench_avatar", "my", int(m.group(1))
    return None


def parse_training_roi(zf: zipfile.ZipFile, zip_name: str, builder: Builder) -> None:
    batch_meta: dict = {}
    if "batch_meta.json" in zf.namelist():
        try:
            batch_meta = json.loads(zf.read("batch_meta.json"))
        except Exception:
            batch_meta = {}
    platform, prov = infer_platform("training_roi", None, batch_meta, None)
    batch_id = Path(zip_name).stem
    for member in zf.namelist():
        if not member.startswith("rois/") or not ROI_RE.search(member):
            continue
        info = roi_category(member)
        if info is None:
            builder.skipped[f"roi_unknown:{member}"] = 1
            continue
        category, side, slot = info
        data = zf.read(member)
        if len(data) < TRAINING_ROI_MIN_BYTES:
            builder.quality_filtered["training_roi_low_bytes"] = (
                builder.quality_filtered.get("training_roi_low_bytes", 0) + 1
            )
            continue
        builder.add_crop(Crop(
            category=category,
            platform=platform,
            source="training_roi",
            match_key=None,
            battle_id=None,
            settle_usec=None,
            captured_at_ms=parse_ts_from_name(member),
            side=side,
            slot=slot,
            starter_slot=slot if category == "starter_avatar" else None,
            region_id=Path(member).stem,
            label_level="unlabeled",
            label_source="roi_filename",
            label_pet=None,
            label_form=None,
            width=None,
            height=None,
            data=data,
            sha256=sha256_bytes(data),
            source_batch_id=batch_id,
            source_member=member,
        ))


def parse_avatar_patches(zf: zipfile.ZipFile, zip_name: str, builder: Builder) -> None:
    """corrected/auto 批次里的 avatar_patches_v1（Windows 人工确认路径）。"""
    batch_meta: dict = {}
    if "batch_meta.json" in zf.namelist():
        try:
            batch_meta = json.loads(zf.read("batch_meta.json"))
        except Exception:
            batch_meta = {}
    batch_id = Path(zip_name).stem
    default_source = str((batch_meta.get("sources") or ["corrected"])[0])
    for member in zf.namelist():
        if not (member.startswith("shots/") and member.endswith("/meta.json")):
            continue
        try:
            meta = json.loads(zf.read(member))
        except Exception:
            continue
        patches = meta.get("patches")
        if meta.get("kind") != "avatar_patches_v1" and not isinstance(patches, list):
            continue
        platform, prov = infer_platform("corrected", None, batch_meta, meta)
        match_key = meta.get("session_id") or batch_meta.get("session_id")
        for patch in patches or []:
            if not isinstance(patch, dict):
                continue
            b64 = patch.get("pngB64")
            if not isinstance(b64, str) or not b64:
                continue
            try:
                data = base64.b64decode(b64)
            except Exception:
                continue
            level_raw = str(patch.get("labelLevel") or "L1")
            if level_raw == "L3":
                level, source = "exact_slot", "manual_corrected"
            elif level_raw == "L2":
                level, source = "uncertain", "confid"
            else:
                level, source = "unlabeled", "weak"
            builder.add_crop(Crop(
                category="starter_avatar",
                platform=platform,
                source=default_source,
                match_key=str(match_key) if match_key else None,
                battle_id=None,
                settle_usec=None,
                captured_at_ms=meta.get("ts"),
                side=patch.get("side") if patch.get("side") in ("my", "enemy") else None,
                slot=patch.get("slot"),
                starter_slot=patch.get("slot"),
                region_id=f"{'left' if patch.get('side') == 'my' else 'right'}_pet_{patch.get('slot')}_avatar",
                label_level=level,
                label_source=source,
                label_pet=patch.get("labelName"),
                label_form=patch.get("labelForm"),
                width=patch.get("cropW"),
                height=patch.get("cropH"),
                data=data,
                sha256=sha256_bytes(data),
                source_batch_id=batch_id,
                source_member=member,
            ))


# ───────────────────────── 构建与输出 ─────────────────────────

def bundle_id(category: str, platform: str) -> str:
    return f"{category}/{platform}"


def make_filename(crop: Crop) -> str:
    ext = ext_of(crop.data)
    mid = crop.match_key or crop.source_batch_id
    slot = crop.slot if crop.slot is not None else (crop.starter_slot if crop.starter_slot is not None else "x")
    return (
        f"{safe_part(crop.platform, 16)}_{safe_part(crop.source, 24)}_"
        f"{safe_part(mid, 32)}_{safe_part(crop.side or 'na', 8)}_{safe_part(slot, 8)}_"
        f"{crop.sha256[:8]}{ext}"
    )


def build_bundles(builder: Builder, out_dir: Path) -> tuple[list[dict], list[dict]]:
    bundles: list[dict] = []
    all_labels: list[dict] = []
    groups: dict[tuple[str, str], list[Crop]] = {}
    for crop in builder.crops.values():
        groups.setdefault((crop.category, crop.platform), []).append(crop)

    bundles_dir = out_dir / "bundles"
    bundles_dir.mkdir(parents=True, exist_ok=True)
    for (category, platform), crops in sorted(groups.items()):
        crops = sorted(crops, key=lambda c: (c.match_key or "", c.side or "", c.slot if c.slot is not None else -1, c.sha256))
        bundle_path = bundles_dir / category / f"{platform}.zip"
        bundle_path.parent.mkdir(parents=True, exist_ok=True)
        index_rows: list[dict] = []
        with zipfile.ZipFile(bundle_path, "w", compression=zipfile.ZIP_STORED) as zf:
            used: set[str] = set()
            for crop in crops:
                name = make_filename(crop)
                if name in used:
                    name = f"{Path(name).stem}_{crop.sha256[8:16]}{Path(name).suffix}"
                used.add(name)
                rel = f"images/{name}"
                zf.writestr(rel, crop.data)
                row = {
                    "schema": CROP_SCHEMA,
                    "category": crop.category,
                    "platform": crop.platform,
                    "source": crop.source,
                    "match_key": crop.match_key,
                    "battle_id": crop.battle_id,
                    "settle_usec": crop.settle_usec,
                    "captured_at_ms": crop.captured_at_ms,
                    "side": crop.side,
                    "slot": crop.slot,
                    "starter_slot": crop.starter_slot,
                    "region_id": crop.region_id,
                    "label_level": crop.label_level,
                    "label_source": crop.label_source,
                    "label_pet": crop.label_pet,
                    "label_form": crop.label_form,
                    "width": crop.width,
                    "height": crop.height,
                    "file": rel,
                    "bundle": f"bundles/{category}/{platform}.zip",
                    "sha256": crop.sha256,
                    "source_batch_id": crop.source_batch_id,
                    "source_member": crop.source_member,
                    "part_index": crop.part_index,
                    "part_count": crop.part_count,
                }
                index_rows.append(row)
                all_labels.append(row)
            zf.writestr("index.jsonl", "\n".join(json.dumps(r, ensure_ascii=False) for r in index_rows) + "\n")
            zf.writestr("README.txt", (
                f"vision dataset v1 bundle\ncategory={category}\nplatform={platform}\n"
                f"count={len(index_rows)}\n"
                "index.jsonl: one record per image; file relative to bundle root.\n"
            ))
        data = bundle_path.read_bytes()
        label_counts: dict[str, int] = {}
        for row in index_rows:
            label_counts[row["label_level"]] = label_counts.get(row["label_level"], 0) + 1
        bundles.append({
            "category": category,
            "platform": platform,
            "bundle": f"bundles/{category}/{platform}.zip",
            "count": len(index_rows),
            "size": len(data),
            "sha256": sha256_bytes(data),
            "label_levels": label_counts,
        })
    return bundles, all_labels


def compute_gaps(builder: Builder, bundles: list[dict]) -> list[dict]:
    by_key = {(b["category"], b["platform"]): b for b in bundles}
    gaps: list[dict] = []
    for platform in ("android", "windows"):
        b = by_key.get(("starter_avatar", platform))
        if not b:
            gaps.append({"category": "starter_avatar", "platform": platform, "missing": "all", "action": "采集缺失"})
            continue
        levels = b.get("label_levels") or {}
        if not (levels.get("exact_slot") or levels.get("exact_set")):
            gaps.append({
                "category": "starter_avatar", "platform": platform, "missing": "exact_set/exact_slot",
                "current": levels, "action": "补结算 roster 配对或人工确认；当前仅可作 unlabeled/补充",
            })
        else:
            exact_sides = {
                c.side for c in builder.crops.values()
                if c.category == "starter_avatar"
                and c.platform == platform
                and c.label_level in ("exact_set", "exact_slot")
                and c.side in ("my", "enemy")
            }
            if platform == "windows" and "enemy" not in exact_sides:
                gaps.append({
                    "category": "starter_avatar", "platform": platform, "missing": "enemy exact_set",
                    "current": sorted(exact_sides),
                    "action": "敌方隐藏局（大师以下）不伪造；大师以上可见时由 Windows 真值采集补",
                })
    # 平台限制：敌方背包不可见（不伪造）。
    gaps.append({
        "category": "battle_bench_avatar", "platform": "both", "missing": "enemy",
        "action": "游戏只显示本人背包；平台限制，不补（禁止伪造敌方槽位）",
    })
    # 局内顺序不可靠：不代表缺口，登记口径。
    gaps.append({
        "category": "battle_onfield_avatar/battle_bench_avatar", "platform": "both",
        "missing": "exact_slot", "action": "用户口径：局内顺序不可靠，永久 supplementary/unlabeled",
    })
    return gaps


def write_outputs(builder: Builder, out_dir: Path, source_root: str) -> list[dict]:
    bundles, labels = build_bundles(builder, out_dir)
    matches = list(builder.matches.values())
    generated = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    gaps = compute_gaps(builder, bundles)
    manifest = {
        "schema": DATASET_SCHEMA,
        "generated_at": generated,
        "source_root": source_root,
        "categories": CATEGORIES,
        "crop_count": len(labels),
        "match_count": len(matches),
        "bundles": bundles,
        "gaps": gaps,
        "platform_provenance": builder.platform_provenance,
        "quality_filters": {
            "training_roi_min_bytes": TRAINING_ROI_MIN_BYTES,
            "skipped": builder.quality_filtered,
        },
        "source_batch_ids": sorted(builder.sources),
        "notes": [
            "raw samples/ 是唯一审计源；本目录可重建。",
            "exact_set 不写单图 label_pet；身份在 matches.jsonl.roster_by_side。",
            "unlabeled 不得当主监督；uncertain 只审计。",
        ],
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (out_dir / "labels.jsonl").write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in labels) + ("\n" if labels else ""),
        encoding="utf-8",
    )
    (out_dir / "matches.jsonl").write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in matches) + ("\n" if matches else ""),
        encoding="utf-8",
    )
    (out_dir / "README.md").write_text(
        "# vision dataset v1\n\n"
        f"生成：{generated}\n\n"
        "- `manifest.json`：类别×平台、计数、缺口、bundle 哈希。\n"
        "- `labels.jsonl`：单图记录；`file` 为 bundle 内路径。\n"
        "- `matches.jsonl`：单局 roster（仅 avatar_truth）。\n"
        "- `bundles/<category>/<platform>.zip`：按类别×平台下载，内含 images/ 与 index.jsonl。\n\n"
        "拉取：`python tools/vision_dataset/pull_vision_dataset.py --out ./vision_v1`\n\n"
        "禁止把 `unlabeled` 当主监督；`exact_set` 单图身份未知，按 matches.jsonl 的 roster 构造候选集。\n",
        encoding="utf-8",
    )
    return bundles


def upload_outputs(transport, out_dir: Path, remote_dataset_root: str) -> None:
    transport.ensure_dir(remote_dataset_root)
    for path in sorted(out_dir.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(out_dir).as_posix()
        remote = f"{remote_dataset_root.rstrip('/')}/{rel}"
        parent = remote.rsplit("/", 1)[0]
        transport.ensure_dir(parent)
        transport.upload(path, remote)
        print(f"[nas] {rel} ({path.stat().st_size}B)")


# ───────────────────────── 主流程 ─────────────────────────

def iter_remote_zips(transport, samples_root: str) -> Iterable[tuple[str, str]]:
    # SFTP 通道（新 NAS 端口 2022 无 SSH-exec）：递归列目录实现，不依赖远端 find。
    sftp = getattr(transport, "sftp", None)
    if sftp is not None:
        found: list[str] = []
        stack = [samples_root.rstrip("/") or "/"]
        while stack:
            cur = stack.pop()
            try:
                attrs = sftp.listdir_attr(cur)
            except IOError:
                continue
            for a in attrs:
                path = posixpath.join(cur, a.filename)
                if stat.S_ISDIR(a.st_mode or 0):
                    stack.append(path)
                elif a.filename.endswith(".zip"):
                    found.append(path)
        for p in sorted(found):
            yield p, Path(p).name
        return
    rc, out, err = transport._run(f"find {samples_root} -type f -name '*.zip' | sort")
    if rc != 0:
        raise RuntimeError(f"NAS find 失败 rc={rc}: {err[:300]}")
    for line in out.decode("utf-8", "replace").splitlines():
        p = line.strip()
        if p:
            yield p, Path(p).name


def process_zip(path: Path, zip_name: str, builder: Builder) -> None:
    with zipfile.ZipFile(path) as zf:
        names = set(zf.namelist())
        if "match.json" in names:
            parse_avatar_truth(zf, zip_name, builder)
        if "batch_meta.json" in names:
            try:
                meta = json.loads(zf.read("batch_meta.json"))
            except Exception:
                meta = {}
            gen = str(meta.get("generator") or "")
            if "training_roi" in gen or any(n.startswith("rois/") for n in names):
                parse_training_roi(zf, zip_name, builder)
            if any(n.startswith("shots/") and n.endswith("/meta.json") for n in names):
                parse_avatar_patches(zf, zip_name, builder)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--env-file", default="/opt/loy_showdown/deploy/rust/.env")
    ap.add_argument("--helper-dir")
    ap.add_argument("--remote-samples-root")
    ap.add_argument("--samples-root", help="本地 samples 根目录（离线构建，不连 NAS）")
    ap.add_argument("--out", default="/tmp/vision_v1", help="本地输出目录")
    ap.add_argument("--upload", action="store_true", help="上传到 NAS datasets/vision/v1")
    ap.add_argument("--dry-run", action="store_true", help="只构建本地，不上传")
    ap.add_argument("--limit", type=int, default=0, help="最多处理多少个 zip（调试）")
    args = ap.parse_args()

    load_env_file(args.env_file)
    out_dir = Path(args.out)
    if out_dir.exists() and any(out_dir.iterdir()):
        # 安全闸：只允许清空「本脚本生成」的 v1 目录（有 manifest / README / bundles），
        # 防止误把 --out 指向用户数据目录；绝不碰 samples/。
        looks_generated = (out_dir / "manifest.json").is_file() or (
            (out_dir / "bundles").is_dir() and (out_dir / "labels.jsonl").is_file()
        )
        if not looks_generated:
            raise SystemExit(f"拒绝清空非数据集目录: {out_dir}（请换空目录或先手动确认）")
        for child in sorted(out_dir.iterdir(), reverse=True):
            if child.is_dir():
                for p in sorted(child.rglob("*"), reverse=True):
                    if p.is_file():
                        p.unlink()
                    elif p.is_dir():
                        p.rmdir()
                child.rmdir()
            else:
                child.unlink()
    out_dir.mkdir(parents=True, exist_ok=True)

    builder = Builder()
    remote_root = (args.remote_samples_root or os.environ.get("NAS_ARCHIVE_ROOT", "")).rstrip("/")
    transport = None
    temp_dir = None
    try:
        if args.samples_root:
            samples_root = Path(args.samples_root)
            zips = sorted(samples_root.rglob("*.zip"))
            source_root = str(samples_root)
            for path in zips[: args.limit or None]:
                try:
                    process_zip(path, path.name, builder)
                except Exception as exc:
                    builder.skipped[f"zip:{path.name}"] = 1
                    print(f"[skip] {path}: {exc}", file=sys.stderr)
        else:
            helper = find_helper_dir(args.helper_dir)
            sys.path.insert(0, str(helper))
            from archive_samples_to_nas import _build_transport  # type: ignore

            if not remote_root:
                raise SystemExit("缺少 NAS_ARCHIVE_ROOT / --remote-samples-root")
            samples_root = f"{remote_root}/samples"
            source_root = samples_root
            # 2026-12-26：与 archive_samples_to_nas 共用同一传输选择（NAS_TRANSPORT=sftp|ssh|auto）；
            # 新 NAS（端口 2022）仅支持 SFTP，SSH-exec 会 Channel closed。
            transport = _build_transport()
            temp_dir = tempfile.TemporaryDirectory(prefix="loy_vision_build_")
            entries = list(iter_remote_zips(transport, samples_root))
            if args.limit:
                entries = entries[: args.limit]
            for remote, name in entries:
                local = Path(temp_dir.name) / name
                try:
                    transport.download(remote, local)
                    process_zip(local, name, builder)
                    print(f"[raw] {name}")
                except Exception as exc:
                    builder.skipped[f"zip:{name}"] = 1
                    print(f"[skip] {remote}: {exc}", file=sys.stderr)
                finally:
                    local.unlink(missing_ok=True)

        bundles = write_outputs(builder, out_dir, source_root)
        print(f"[build] crops={len(builder.crops)} matches={len(builder.matches)} bundles={len(bundles)}")
        for b in bundles:
            print(f"  {b['category']}/{b['platform']}: {b['count']} ({b['size']}B) {b['label_levels']}")
        if builder.skipped:
            print(f"[skip] {len(builder.skipped)} 类未处理（详见 stderr/日志）", file=sys.stderr)

        if args.upload and not args.dry_run:
            if transport is None:
                helper = find_helper_dir(args.helper_dir)
                sys.path.insert(0, str(helper))
                from archive_samples_to_nas import _build_transport  # type: ignore
                transport = _build_transport()
            if not remote_root:
                raise SystemExit("上传缺少 NAS_ARCHIVE_ROOT")
            upload_outputs(transport, out_dir, f"{remote_root}/datasets/vision/v1")
            print("[nas] uploaded datasets/vision/v1")
        return 0
    finally:
        if transport is not None:
            transport.close()
        if temp_dir is not None:
            temp_dir.cleanup()


if __name__ == "__main__":
    raise SystemExit(main())
