"""帧索引与帧选择（B3-1 纯逻辑半边；ADR-041 §6.4 / §7.3 步 2~3）。

**帧索引**是「`frame_id` ↔ 容器 PTS ↔ 显式墙钟时刻」的唯一映射表：帧序号由 ffprobe 逐帧
时间戳顺序确定（**不得**由 `frame_idx / fps` 反推），墙钟由 `t_start_wall` 与 `epoch_correction_us`
显式派生（§6.4 / §6.3）。落盘为 NDJSON，供 **可重入续跑**（F6）：中断后按已落盘 `frame_id`
跳过、不重跑。

字段名属**本批自定义中间产物**（规范 §三：帧索引**不入**官方 schema，须在本文件 + 实施记录登记），
故不取自 `protocol.ndjson_schema`；但**凡是写入对外产物**（`visual_events.ndjson` / `analysis_rec`）
的字段名一律走 `ndjson_schema`（T-7）。

帧选择（哨兵间隔）：横幅文本在屏上持续数秒，无需逐帧 OCR；按**目标间隔**在 PTS 上取「不超过目标
时刻的最后一帧」——对 VFR（帧间隔 33ms~5.6s 实测）稳健，且给定同一 PTS 序列**结果唯一**
（可复现，§7.3「禁止随机抽帧」）。

合规：✅ 符合 L1-012（简单结构）、L1-016（口径收敛）、L1-019（不静默兜底 + 自定义字段显式登记）、
      L2-008（单组件 ≤200 行）、L2-004（纯逻辑，可脱机单测）。
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional, Sequence

from . import DecodeError, InputError
from .clock import to_utc_us

#: 帧索引内部 schema 标识（**非**官方 schema；登记于实施记录 §九）
FRAME_INDEX_SCHEMA = "frame_index/v1"
#: 哨兵间隔默认值（µs）：2 Hz ⇒ 500000µs。横幅驻留秒级，2Hz 足以捕获其首次出现帧。
DEFAULT_SAMPLE_STEP_US = 500_000
#: 帧索引字段名（自定义，集中此处，禁止散落字面量）
FIELD_SCHEMA = "schema"
FIELD_FRAME_ID = "frame_id"
FIELD_PTS_US = "pts_us"
FIELD_T_FRAME_LOCAL_US = "t_frame_local_us"
FIELD_T_FRAME_UTC_US = "t_frame_utc_us"
FIELD_BYTE_OFFSET = "byte_offset"


@dataclass(frozen=True)
class FrameRef:
    """一帧的索引项（`frame_id` ↔ 容器 PTS ↔ 显式墙钟时刻 ↔ 源文件偏移）。

    `byte_offset` 取自解复用包的 `pos`（mp4 有值；编解码器未提供 ⇒ `None`，**不猜**，L1-019）。
    """

    frame_id: int
    pts_us: int
    t_frame_local_us: int
    t_frame_utc_us: int
    byte_offset: Optional[int] = None

    def to_dict(self) -> dict[str, Any]:
        return {
            FIELD_SCHEMA: FRAME_INDEX_SCHEMA,
            FIELD_FRAME_ID: self.frame_id,
            FIELD_PTS_US: self.pts_us,
            FIELD_T_FRAME_LOCAL_US: self.t_frame_local_us,
            FIELD_T_FRAME_UTC_US: self.t_frame_utc_us,
            FIELD_BYTE_OFFSET: self.byte_offset,
        }


def build_frame_index(
    pts_us: Sequence[int],
    t_start_wall_us: int,
    *,
    byte_offsets: Optional[Sequence[Optional[int]]] = None,
) -> tuple[FrameRef, ...]:
    """由显式 PTS 建帧索引（§7.3 步 2~3 逐字落地，**纯函数、零 IO**）。

    `byte_offsets` 若给出，长度须与 `pts_us` 一致（不一致即抛，不静默补齐/截断，L1-019）。
    """
    if byte_offsets is not None and len(byte_offsets) != len(pts_us):
        raise DecodeError(
            f"帧索引非法：byte_offsets 长度（{len(byte_offsets)}）与 PTS 条数（{len(pts_us)}）不一致"
        )
    refs: list[FrameRef] = []
    for frame_id, pts in enumerate(pts_us):
        local = t_start_wall_us + pts
        refs.append(
            FrameRef(
                frame_id=frame_id,
                pts_us=pts,
                t_frame_local_us=local,
                t_frame_utc_us=to_utc_us(local),
                byte_offset=None if byte_offsets is None else byte_offsets[frame_id],
            )
        )
    return tuple(refs)


def select_frame_ids(
    pts_us: Sequence[int],
    *,
    step_us: int = DEFAULT_SAMPLE_STEP_US,
    start_us: Optional[int] = None,
    end_us: Optional[int] = None,
) -> tuple[int, ...]:
    """按哨兵间隔选帧：对每个目标时刻取「PTS ≤ 目标」的最后一帧；结果唯一且非递减。

    - `step_us <= 0` ⇒ 逐帧全取（`range(len(pts_us))`，用于精细化复核）；
    - `start_us` / `end_us` 为 **PTS 相对时刻**（µs，闭区间语义按「目标时刻」界定）；
    - VFR 下同一 `frame_id` 可能被多个目标时刻命中 ⇒ **去重**（不重复 OCR 同一帧）。
    """
    if step_us <= 0:
        return tuple(range(len(pts_us)))
    if not pts_us:
        return ()
    begin = 0 if start_us is None else max(0, int(start_us))
    finish = pts_us[-1] if end_us is None else min(int(end_us), pts_us[-1])
    targets = range(begin, finish + 1, step_us)
    selected: list[int] = []
    cursor = 0
    for target in targets:
        # 推进到「PTS ≤ target」的最后一帧（PTS 已保证非递减，线性推扫，O(n) 总量）
        while cursor + 1 < len(pts_us) and pts_us[cursor + 1] <= target:
            cursor += 1
        if not selected or selected[-1] != cursor:
            selected.append(cursor)
    return tuple(selected)


def frame_index_lines(refs: Sequence[FrameRef]) -> list[str]:
    """序列化为 NDJSON 行（`ensure_ascii=False` + 紧凑分隔符，与协议侧序列化口径一致）。"""
    return [
        json.dumps(ref.to_dict(), ensure_ascii=False, separators=(",", ":")) for ref in refs
    ]


def write_frame_index(path: Path, refs: Sequence[FrameRef]) -> int:
    """写帧索引（**原子落盘**，语义见 `atomic`：先写 `.tmp` 再替换，F6 可重入）。返回行数。"""
    from . import atomic  # 延迟导入：`atomic` 为共用落盘点，收敛一处（L1-016）

    atomic.write_ndjson_atomic(path, frame_index_lines(refs))
    return len(refs)


def read_frame_index(path: Path) -> tuple[FrameRef, ...]:
    """读帧索引（**续跑用**）；损坏 / 字段缺失 ⇒ 抛，不静默跳过整行（L1-019）。"""
    target = Path(path)
    if not target.is_file():
        raise InputError(f"帧索引不可用：文件不存在 {target}")
    refs: list[FrameRef] = []
    for line_no, raw in enumerate(target.read_text(encoding="utf-8").splitlines(), start=1):
        text = raw.strip()
        if not text:
            continue
        try:
            item = json.loads(text)
        except json.JSONDecodeError as exc:
            raise InputError(f"帧索引损坏（{target.name} 第 {line_no} 行）：{exc}") from exc
        try:
            refs.append(
                FrameRef(
                    frame_id=int(item[FIELD_FRAME_ID]),
                    pts_us=int(item[FIELD_PTS_US]),
                    t_frame_local_us=int(item[FIELD_T_FRAME_LOCAL_US]),
                    t_frame_utc_us=int(item[FIELD_T_FRAME_UTC_US]),
                    byte_offset=(
                        None if item.get(FIELD_BYTE_OFFSET) is None else int(item[FIELD_BYTE_OFFSET])
                    ),
                )
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise InputError(f"帧索引损坏（{target.name} 第 {line_no} 行）：字段缺失或类型非法 {exc}") from exc
    return tuple(refs)
