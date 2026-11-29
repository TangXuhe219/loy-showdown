"""帧解码（B3-1 平台受限半边；ADR-041 §5.1 步 ①②、规范 §二 B3-1）。

**为何顺序解码、不做精确 seek**：帧钟真值是 ffprobe 逐帧 PTS（`clock.probe_pts_us`），而 seek 到
关键帧再前推会引入「解出的首帧不一定是目标帧」的不确定；顺序解复用（`container.demux`）使
`frame_id` 与 ffprobe 的帧序**严格同序**，并可在解码过程中**逐帧交叉核对** PyAV 容器时间戳与
ffprobe PTS（不一致即计数登记，**不静默采信**，L1-019）。解复用还顺带给出 `packet.pos`
（mp4 源文件字节偏移），满足 B3-1「帧索引含源文件偏移」的要求。

**帧缓存可选**（`cache_dir`）：整帧 4K 落盘体量过大且对 ROI OCR 无增益，默认仅在进程内流式解码
交下游裁剪（见 `__init__.DEBT_FRAME_CACHE`）；显式给出 `cache_dir` 时按 `<frame_id>.npy` 落盘，
**无损**（不引入 JPEG 有损重编码，避免污染 OCR 输入）。

依赖：PyAV + numpy（**延迟导入**：缺依赖时给出明确 `InputError`，不让 ImportError 裸奔）。

合规：✅ 符合 L1-012、L1-016（口径收敛）、L1-019（不一致显式登记 + 不猜）、L2-008（单组件 ≤200 行）、
      L2-004（解码统计可脱机断言）。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator, Optional, Sequence

from . import DecodeError, InputError

#: 时间戳不一致的样例留痕上限（避免坏片把审计刷爆）
MISMATCH_SAMPLES_MAX = 5


def _import_av() -> Any:
    try:
        import av  # type: ignore[import-not-found]
    except ImportError as exc:  # pragma: no cover - 环境缺失路径
        raise InputError(
            "PyAV 不可用：请安装 `av`（B3-1 依赖 PyAV 做容器级解码；见 ADR-041 §五 解码器选型）"
        ) from exc
    return av


@dataclass
class DecodeStats:
    """解码审计（逐帧交叉核对结果；**不静默**，写入 `pts_audit.json`，L1-019）。"""

    decoded_frames: int = 0
    pts_mismatch_count: int = 0
    pts_mismatch_samples: list[dict[str, int]] = field(default_factory=list)
    byte_offset_missing: int = 0
    #: 提前收敛（调用方只取到某个 `frame_id` 为止）⇒ `decoded_frames` 小于总帧数属**预期**，
    #: 审计须显式标注，否则 `frame_count_match=false` 会被误读为解码不完整（L1-019）
    stopped_early: bool = False
    #: 解码帧数超出 ffprobe 时间戳条数（容器与逐帧时间戳不一致，须人工核）
    pts_length_exceeded: bool = False

    def note_mismatch(self, frame_id: int, ffprobe_us: int, decoded_us: int) -> None:
        self.pts_mismatch_count += 1
        if len(self.pts_mismatch_samples) < MISMATCH_SAMPLES_MAX:
            self.pts_mismatch_samples.append(
                {
                    "frame_id": frame_id,
                    "ffprobe_pts_us": ffprobe_us,
                    "decoded_pts_us": decoded_us,
                }
            )

    def to_dict(self, expected_frames: int) -> dict[str, Any]:
        # `frame_count_match` 是**原始事实**（解出帧数是否恰好等于预期）；提前收敛时少于预期属**预期**，
        # 故另给 `decode_complete` 作为「应解范围是否已覆盖」的判定 —— 防止 `frame_count_match=false`
        # 被误读为「解码不完整」（L1-019：审计须可区分，不能把预期情况与异常混成一栏）。
        return {
            "decoded_frames": self.decoded_frames,
            "expected_frames": expected_frames,
            "frame_count_match": self.decoded_frames == expected_frames,
            "decode_complete": self.stopped_early or self.decoded_frames == expected_frames,
            "stopped_early": self.stopped_early,
            "pts_length_exceeded": self.pts_length_exceeded,
            "pts_mismatch_count": self.pts_mismatch_count,
            "pts_mismatch_samples": list(self.pts_mismatch_samples),
            "byte_offset_missing": self.byte_offset_missing,
        }


@dataclass(frozen=True)
class DecodedFrame:
    """一帧解码结果（`image` 为 BGR24 ndarray；仅 `wanted_ids` 命中者产出）。"""

    frame_id: int
    pts_us: int
    byte_offset: Optional[int]
    image: Any


class FrameDecoder:
    """顺序解码器：按 ffprobe PTS 序列逐帧解码，只产出 `wanted_ids` 命中的帧。

    迭代结束后读 `stats` 取交叉核对结果（解出帧数 vs ffprobe 帧数、时间戳不一致计数）。
    """

    def __init__(
        self,
        source: Path,
        *,
        pts_us: Sequence[int],
        wanted_ids: Optional[frozenset[int]] = None,
        cache_dir: Optional[Path] = None,
    ) -> None:
        target = Path(source)
        if not target.is_file():
            raise InputError(f"输入非法：文件不存在 {target}")
        if not pts_us:
            raise DecodeError(f"帧钟不可得（{target.name}）：PTS 序列为空，无从对帧")
        self.source = target
        self.pts_us = tuple(pts_us)
        self.wanted_ids = wanted_ids
        self.cache_dir = Path(cache_dir) if cache_dir is not None else None
        self.stats = DecodeStats()
        if self.cache_dir is not None:
            self.cache_dir.mkdir(parents=True, exist_ok=True)

    def __iter__(self) -> Iterator[DecodedFrame]:
        av = _import_av()
        import numpy as np  # type: ignore[import-not-found]  # PyAV 已要求 numpy

        wanted = self.wanted_ids
        last_wanted = max(wanted) if wanted else len(self.pts_us) - 1
        frame_id = 0
        with av.open(str(self.source)) as container:
            streams = container.streams.video
            if not streams:
                raise DecodeError(f"无视频流（{self.source.name}）：容器内不存在第 1 路视频流")
            stream = streams[0]
            for packet in container.demux(stream):
                byte_offset = packet.pos
                for frame in packet.decode():
                    if frame_id >= len(self.pts_us):
                        # 解码帧数超出 ffprobe 时间戳条数 ⇒ 立刻停止并显式登记（不静默丢弃，L1-019）
                        self.stats.pts_length_exceeded = True
                        return
                    if frame.pts is None or frame.time_base is None:
                        raise DecodeError(
                            f"帧钟不可得（{self.source.name}）：第 {frame_id} 帧无 pts/time_base，"
                            "禁止以 frame_idx/fps 换算兜底（ADR-041 §6.2）"
                        )
                    decoded_us = int(round(float(frame.pts * frame.time_base) * 1_000_000))
                    expected_us = self.pts_us[frame_id]
                    if decoded_us != expected_us:
                        self.stats.note_mismatch(frame_id, expected_us, decoded_us)
                    self.stats.decoded_frames += 1
                    if byte_offset is None:
                        self.stats.byte_offset_missing += 1
                    if wanted is None or frame_id in wanted:
                        image = frame.to_ndarray(format="bgr24")
                        if self.cache_dir is not None:
                            np.save(self.cache_dir / f"{frame_id:06d}.npy", image)
                        yield DecodedFrame(
                            frame_id=frame_id,
                            pts_us=expected_us,
                            byte_offset=byte_offset,
                            image=image,
                        )
                    frame_id += 1
                    if frame_id > last_wanted:
                        # 仍有 `pts_us` 未解到 ⇒ 确为提前收敛（调用方只取到 `last_wanted` 为止）；
                        # 若已到 `pts_us` 末尾则属正常解完，不置旗（否则会误报为提前收敛）。
                        self.stats.stopped_early = frame_id < len(self.pts_us)
                        return


def load_cached_frame(cache_dir: Path, frame_id: int) -> Any:
    """读回帧缓存（`<frame_id>.npy`）；缺失 ⇒ 抛，不静默跳过（L1-019）。"""
    path = Path(cache_dir) / f"{frame_id:06d}.npy"
    if not path.is_file():
        raise InputError(f"帧缓存缺失：{path}")
    import numpy as np  # type: ignore[import-not-found]

    return np.load(path)
