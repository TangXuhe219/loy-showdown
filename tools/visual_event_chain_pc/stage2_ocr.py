"""B3-2 阶段入口：mp4 + 帧索引 → 窗口裁剪 → 4 横幅 ROI → OCR（文本 + 置信度）。

链路（B3-R1 逐字）：`桌面帧 --window-rect--> 窗口帧 --档位比例--> regions_pc --> ROI --OCR--> 横幅文本`。
本模块是 B3-2 的**唯一编排点**，串 `regions`（几何）/ `region_config`（档位配置）/ `ocr_gate`（门控）/
`ocr_engine`（引擎薄接口）四块，产物两件（`banner_ocr.ndjson` / `ocr_audit.json`，见 `__init__`）。

三条口径（禁自造、禁静默降级，L1-016 / L1-019）：
1. **档位按「裁剪后窗口」分辨率匹配**（不是源视频分辨率）；`trusted=False` ⇒ **显式失效**（抛），
   不降级用最近档位 —— 用错档位会让全部 ROI 错位却照常产出结果。
2. **空白门控前置**（§8.3：先门控后 OCR）；置信门控在 `ocr_engine` 内按 **0~1 原始分**判定
   （与 pytesseract `0~100` 的量纲差异见 `__init__.DEBT_OCR_CONF_GATING`）。
3. **每个 ROI 每帧都出一行**（含空白帧 `blank=true` / `blocks=[]`）：「从有到无」是 B3-3 判横幅
   结束的必要信息，静默跳过会让序列断点无从推断。

帧钟取自 B3-1 的 `frame_index.ndjson`（**单一来源**：不重算、不按 fps 推，§6.2），故本阶段须在
B3-1 之后运行；帧选择沿用 `frames.select_frame_ids`（同函数 ⇒ 口径一致、结果唯一）。

合规：✅ 符合 L1-012（契约先行 / 简单结构）、L1-016（口径收敛、引擎与门控各收敛一处）、
      L1-019（空白帧显式成行、阈值与近似债留痕）、L2-008（单组件 ≤200 行）、
      L2-004（组行与审计字典可脱机断言）。
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any, Optional

from . import (
    BANNER_OCR_NAME,
    CHAIN_DEBTS,
    CHAIN_NAME,
    CHAIN_VERSION,
    FRAME_INDEX_NAME,
    OCR_AUDIT_NAME,
    InputError,
)
from . import atomic, clock, frames, ocr_engine, ocr_gate, region_config, regions
from .extract import FrameDecoder

#: 产物 schema 标识（本批自定义中间产物，**不入官方 schema**；须登记实施记录 §九）
BANNER_OCR_SCHEMA = "banner_ocr/v1"
OCR_AUDIT_SCHEMA = "ocr_audit/v1"

#: 横幅区域 key（ADR-041 §5.2 的四个 region key；**顺序固定** ⇒ 产物逐行可复现）
BANNER_REGION_KEYS: tuple[str, ...] = (
    "ally_skill_banner",
    "enemy_skill_banner",
    "battle7_ally_skill_banner",
    "battle7_enemy_skill_banner",
)


def _banner_row(
    ref: frames.FrameRef, key: str, scene: str, crop: tuple[int, int, int, int], *,
    blank: bool, blank_std: float, blocks: list[dict[str, Any]], noise_dropped: int,
) -> dict[str, Any]:
    """构造一行横幅 OCR 记录（字段名集中此处，禁止散落字面量）。"""
    x, y, w, h = crop
    return {
        "schema": BANNER_OCR_SCHEMA,
        "frame_id": ref.frame_id,
        "pts_us": ref.pts_us,
        "t_frame_local_us": ref.t_frame_local_us,
        "t_frame_utc_us": ref.t_frame_utc_us,
        "region_key": key,
        "scene": scene,
        # 绝对像素坐标 = **窗口坐标系**（B3-R1 不变量：regions_pc 永远是游戏窗口坐标系）
        "rect": {"x": x, "y": y, "w": w, "h": h},
        "blank": blank,
        # 门控度量留痕：阈值尚为占位值，须由本字段的实测分布重标定（L1-019）
        "blank_std": round(float(blank_std), 4),
        "blocks": blocks,
        "count": len(blocks),
        "noise_dropped": noise_dropped,
    }


def run_stage2(
    video: Path, out_dir: Path, *, window_rect: Any, step_us: int = frames.DEFAULT_SAMPLE_STEP_US,
    conf_min: Optional[float] = None, blank_std_min: Optional[float] = None,
) -> dict[str, Any]:
    """跑 B3-2：裁窗口 → 匹档位 → 4 横幅 ROI OCR，写 `banner_ocr.ndjson` + `ocr_audit.json`。

    `window_rect` 为**源视频像素**坐标的桌面窗口矩形（`x,y,w,h` 字符串或 `WindowRect`，B3-R1 步 1）；
    缺参不兜底（自动检测属辅助手段且须登记债，本阶段不隐式启用）。
    """
    source = Path(video)
    if not source.is_file():
        raise InputError(f"输入非法（B3-2）：mp4 不存在 {source}")
    if window_rect is None:
        raise InputError("输入非法（B3-2）：缺少桌面窗口矩形 `window_rect`（禁无真值推断）")
    out = Path(out_dir)
    rect = window_rect
    if not isinstance(rect, regions.WindowRect):
        rect = regions.parse_window_rect(str(window_rect))

    refs = frames.read_frame_index(out / FRAME_INDEX_NAME)
    if not refs:
        raise InputError(f"输入非法（B3-2）：帧索引为空 {out / FRAME_INDEX_NAME}（须先跑 B3-1）")

    info = clock.probe_video_info(source)
    regions.validate_window_rect(rect, info.width, info.height)

    match = regions.match_calib_geometry(rect.w, rect.h)
    if match.entry is None or not match.trusted:
        nearest = "无候选" if match.entry is None else match.entry.file
        raise InputError(
            f"档位匹配失效（B3-2）：窗口 {rect.w}x{rect.h} 最近档位 {nearest} 偏差 "
            f"{match.deviation:.4f} > {regions.CALIB_GEOMETRY_TOLERANCE}（禁降级使用；"
            "须核对窗口矩形与档位表）"
        )
    config = region_config.load_region_config(regions.CONFIG_DIR / match.entry.file)
    plans: list[tuple[str, str, tuple[int, int, int, int]]] = []
    for key in BANNER_REGION_KEYS:
        spec = config.get(key)  # 缺键 ⇒ 抛，不静默兜底（region_config）
        plans.append((key, spec.scene, regions.abs_rect(spec, rect.w, rect.h)))

    by_id = {ref.frame_id: ref for ref in refs}
    pts = [ref.pts_us for ref in refs]
    wanted = frames.select_frame_ids(pts, step_us=step_us)

    rows: list[dict[str, Any]] = []
    images = blank_skipped = blocks_total = noise_dropped_total = 0
    ocr_elapsed = 0.0
    wall_started = time.perf_counter()
    decoder = FrameDecoder(source, pts_us=pts, wanted_ids=frozenset(wanted))
    for item in decoder:
        ref = by_id[item.frame_id]
        window = regions.crop_region(item.image, rect.as_tuple())
        for key, scene, crop in plans:
            roi = regions.crop_region(window, crop)
            blank, blank_std = ocr_gate.measure_blank(roi, std_min=blank_std_min)
            blocks: list[dict[str, Any]] = []
            dropped = 0
            if blank:
                blank_skipped += 1
            else:
                images += 1
                started = time.perf_counter()
                result = ocr_engine.recognize(roi, origin=(crop[0], crop[1]), conf_min=conf_min)
                ocr_elapsed += time.perf_counter() - started
                blocks, dropped = ocr_gate.drop_noise(result[ocr_engine.FIELD_BLOCKS])
                blocks_total += len(blocks)
                noise_dropped_total += dropped
            rows.append(
                _banner_row(ref, key, scene, crop, blank=blank, blank_std=blank_std,
                            blocks=blocks, noise_dropped=dropped)
            )
    wall_elapsed = time.perf_counter() - wall_started

    atomic.write_ndjson_atomic(
        out / BANNER_OCR_NAME,
        [json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in rows],
    )

    conf_used = ocr_gate.OCR_CONF_MIN if conf_min is None else float(conf_min)
    std_used = ocr_gate.BLANK_STD_MIN if blank_std_min is None else float(blank_std_min)
    audit: dict[str, Any] = {
        "schema": OCR_AUDIT_SCHEMA,
        "stage": "B3-2",
        "chain": CHAIN_NAME,
        "chain_version": CHAIN_VERSION,
        "source": {"path": str(source), "width": info.width, "height": info.height,
                   "duration_s": info.duration_s, "avg_fps": info.avg_fps},
        "window_rect": rect.to_dict(),
        "calib": {"file": match.entry.file, "family": match.entry.family, "w": match.entry.w,
                  "h": match.entry.h, "deviation": match.deviation, "trusted": match.trusted,
                  "tolerance": regions.CALIB_GEOMETRY_TOLERANCE},
        "regions": [{"key": k, "scene": s, "rect": {"x": c[0], "y": c[1], "w": c[2], "h": c[3]}}
                    for k, s, c in plans],
        "frames": {"index_rows": len(refs), "selected": len(wanted), "step_us": step_us},
        "decode": decoder.stats.to_dict(len(pts)),
        "ocr": {
            "engine": ocr_engine.ENGINE_NAME,
            "engine_load_s": ocr_engine.engine_load_s(),
            "conf_min": conf_used,
            "blank_std_min": std_used,
            "images": images,
            "blank_skipped": blank_skipped,
            "blocks_total": blocks_total,
            "noise_dropped": noise_dropped_total,
            "elapsed_s": ocr_elapsed,
            # 吞吐**实测**值（§8.3 禁以预估结题）；未跑 OCR ⇒ `None`（不猜）
            "images_per_s": (images / ocr_elapsed) if ocr_elapsed > 0 else None,
            "rows": len(rows),
        },
        "wall_elapsed_s": wall_elapsed,
        "debt": list(CHAIN_DEBTS),
    }
    atomic.write_json_atomic(out / OCR_AUDIT_NAME, audit)
    return audit
