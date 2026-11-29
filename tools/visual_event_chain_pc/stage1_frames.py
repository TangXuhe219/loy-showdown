"""B3-1 阶段入口：mp4 → 显式 PTS 帧索引（+ 可选帧缓存 + 帧钟审计）。

规范 §二 B3-1 要求「输出帧缓存（临时目录，可清理）+ 帧索引（`frame_id` ↔ `pts` ↔ 源文件偏移）」，
本模块即该阶段的**唯一编排点**，把 `clock`（帧钟真值）/ `frames`（纯逻辑索引）/ `extract`（解码）三步
串成一次可复现运行，产物固定两件（`frame_index.ndjson` / `pts_audit.json`，见 `__init__` 命名常量）。

两档抽帧口径（**显式**记录，防下游误以为偏移全量可得，L1-019）：
- `full_index=False`（默认）⇒ 只解**哨兵帧**（`frames.select_frame_ids`），`byte_offset_scope="sampled"`：
  4K 逐帧解码成本高，而 ROI OCR 只需秒级采样；未解帧的 `byte_offset` 保持 `None`（**不猜**）。
- `full_index=True` ⇒ 逐帧全解，`byte_offset_scope="full"`：偏移全量可得，代价是整片解码。

帧缓存**默认不落盘**（`__init__.DEBT_FRAME_CACHE`：整帧 4K 体量大且对 ROI OCR 无增益）；显式给出
`cache_dir` 时按 `<frame_id>.npy` 无损落盘（不引入有损重编码污染 OCR 输入）。

合规：✅ 符合 L1-012、L1-016（口径取自 ADR-041 §6.2/§6.4/§7.3，不自造）、L1-019（偏移范围与解码
      审计显式登记）、L2-008（单组件 ≤200 行）、L2-004（审计字典可脱机断言）。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Optional

from . import FRAME_INDEX_NAME, PTS_AUDIT_NAME, InputError
from . import atomic, clock, frames
from .extract import FrameDecoder

#: `byte_offset_scope` 取值（写入审计；`sampled` ⇒ 仅哨兵帧有偏移，勿当全量用）
SCOPE_SAMPLED = "sampled"
SCOPE_FULL = "full"


def _write_json_atomic(path: Path, payload: Any) -> None:
    """原子写 JSON（委托 `atomic`：收敛一处，禁止各阶段各写一份，L1-016）。"""
    atomic.write_json_atomic(path, payload)


def run_stage1(
    video: Path,
    out_dir: Path,
    *,
    t_start_wall_s: float,
    step_us: int = frames.DEFAULT_SAMPLE_STEP_US,
    full_index: bool = False,
    cache_dir: Optional[Path] = None,
) -> dict[str, Any]:
    """跑 B3-1：建帧索引 + 写帧钟审计，返回审计字典（同时已落盘）。

    `t_start_wall_s` 为该分片的**采集起点墙钟**（局部 POSIX，来自采集侧 `*_parts.ndjson` 的
    `t_start_wall`，§6.4），秒 → µs 取整后与片内 PTS 相加得帧墙钟。缺参不兜底（无真值可推）。
    """
    source = Path(video)
    if not source.is_file():
        raise InputError(f"输入非法（B3-1）：mp4 不存在 {source}")
    if t_start_wall_s is None:
        raise InputError("输入非法（B3-1）：缺少分片采集起点墙钟 `t_start_wall_s`（禁无真值推断）")
    out = Path(out_dir)
    t_start_wall_us = int(round(float(t_start_wall_s) * 1_000_000))

    info = clock.probe_video_info(source)
    pts = clock.probe_pts_us(source)

    if full_index:
        wanted: Optional[frozenset[int]] = None
        scope = SCOPE_FULL
    else:
        wanted = frozenset(frames.select_frame_ids(pts, step_us=step_us))
        scope = SCOPE_SAMPLED

    # 偏移表按全帧长预置 `None`：未解码帧保持缺失而非 0（0 是「文件头」这一真实含义，不可混用）
    offsets: list[Optional[int]] = [None] * len(pts)
    decoder = FrameDecoder(source, pts_us=pts, wanted_ids=wanted, cache_dir=cache_dir)
    decoded = 0
    for item in decoder:
        offsets[item.frame_id] = item.byte_offset
        decoded += 1

    refs = frames.build_frame_index(pts, t_start_wall_us, byte_offsets=offsets)
    rows = frames.write_frame_index(out / FRAME_INDEX_NAME, refs)

    audit = clock.build_pts_audit(info, pts, t_start_wall_s=float(t_start_wall_s))
    audit["stage"] = "B3-1"
    audit["t_start_wall_us"] = t_start_wall_us
    audit["frame_index"] = {
        "name": FRAME_INDEX_NAME,
        "schema": frames.FRAME_INDEX_SCHEMA,
        "rows": rows,
        "byte_offset_scope": scope,
        "byte_offsets_known": sum(1 for value in offsets if value is not None),
    }
    # 解码审计：`stopped_early` / `pts_length_exceeded` 用于把「哨兵提前收敛」与「解码不完整」分开
    audit["decode"] = decoder.stats.to_dict(len(pts))
    audit["frame_cache"] = {
        "dir": None if cache_dir is None else str(cache_dir),
        "cached_frames": decoded if cache_dir is not None else 0,
    }
    _write_json_atomic(out / PTS_AUDIT_NAME, audit)
    return audit
