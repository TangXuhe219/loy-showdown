"""帧钟模块：显式容器 PTS 取源 + 钟面归一（ADR-041 §6.2 / §6.3 / §7.3 步 1~3）。

**为何必须走 ffprobe 显式 PTS（§6.1 / §6.2）**：本批 mp4 为 VFR（`r_frame_rate=30/1` 而
`avg_frame_rate≈16.35`，实测见 `pts_audit.json`），任何 `frame_idx / fps` 换算都与真实帧时刻
系统性偏离（§6.1 估 ≈142s / ≈40%）；故 `pts_source` 由默认 `fps` **升为强制 `explicit`**，
**不提供 fps 派生兜底**（禁用而非降级）。

**钟面（§6.3）**：视觉侧 `t_start_wall` 来自 `Get-Date -UFormat %s`（局部 POSIX = 真 UTC + 28800s），
协议侧 `t_wall` 来自 pcap 帧时间戳（真 UTC）⇒ 两流不同源，须**显式**归一并在产物留痕
`epoch_correction_us`，**禁止**让下游回归静默吸收这 8h。

口径（§7.3 步 1~3，逐字）：
    步 1  `ffprobe -v error -select_streams v:0 -show_entries frame=pts_time -of csv=p=0 <part>.mp4`
          ⇒ 秒 → **µs 取整**〔本模块 `probe_pts_us`〕
    步 2  `t_frame_local = t_start_wall(第N片) + pts[i]`〔本模块 `frame_times_local_us`〕
    步 3  `t_frame_utc = t_frame_local − epoch_correction_us`〔本模块 `to_utc_us`〕

合规：✅ 符合 L1-012（简单结构 / 可跨语言表达）、L1-016（口径不自造，取自 ADR-041 §6~§7）、
      L1-019（近似债显式登记 + 不静默兜底）、L2-008（单组件 ≤200 行）、L2-004（纯逻辑可脱机单测）。
"""

from __future__ import annotations

import json
import os
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional, Sequence

from . import DecodeError, EPOCH_CORRECTION_US, InputError, PTS_SOURCE_EXPLICIT

#: ffprobe 可执行文件名；经环境变量 `FFPROBE_BIN` 覆盖（不写死绝对路径，跨机可移植）
FFPROBE_BIN = os.environ.get("FFPROBE_BIN", "ffprobe")
#: ffprobe 调用超时（秒）；大分辨率长片逐帧时间戳输出可达数万行，留足余量
PROBE_TIMEOUT_S = 300


@dataclass(frozen=True)
class VideoInfo:
    """容器级视频参数（**帧钟口径的输入凭证**，全部来自 ffprobe，不自造）。"""

    path: str
    width: int
    height: int
    r_frame_rate: str
    avg_frame_rate: str
    duration_s: float
    nb_frames: Optional[int]
    time_base: str

    @property
    def avg_fps(self) -> float:
        """`avg_frame_rate` 解析值（**仅作诊断**：VFR 判据与 §6.5 `frame_budget_us` 参考）。"""
        return parse_rate(self.avg_frame_rate)

    @property
    def nominal_fps(self) -> float:
        """`r_frame_rate` 解析值 = 名义帧率（30/1）；**不得**用于帧钟换算（§6.2）。"""
        return parse_rate(self.r_frame_rate)

    @property
    def is_cfr(self) -> bool:
        """名义帧率与实际平均帧率是否一致（容差 1e-6）；`False` ⇒ VFR，禁止 fps 派生。"""
        return abs(self.nominal_fps - self.avg_fps) <= 1e-6


def parse_rate(raw: str) -> float:
    """解析 ffprobe 分数帧率（`"30/1"` / `"407940/24949"`）；`0/0` 等不可解析 ⇒ `0.0`。"""
    text = (raw or "").strip()
    if not text or text in {"N/A", "0/0"}:
        return 0.0
    if "/" not in text:
        try:
            return float(text)
        except ValueError:
            return 0.0
    numerator, _, denominator = text.partition("/")
    try:
        top = float(numerator)
        bottom = float(denominator)
    except ValueError:
        return 0.0
    return 0.0 if bottom == 0 else top / bottom


def _run_ffprobe(args: Sequence[str], label: str) -> str:
    command = [FFPROBE_BIN, "-v", "error", *args]
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=PROBE_TIMEOUT_S,
        )
    except FileNotFoundError as exc:
        raise InputError(
            f"ffprobe 不可用（{label}）：未找到 {FFPROBE_BIN!r}；请安装 ffmpeg 或用环境变量 FFPROBE_BIN 指定"
        ) from exc
    except subprocess.TimeoutExpired as exc:
        raise DecodeError(f"ffprobe 超时（{label}，>{PROBE_TIMEOUT_S}s）") from exc
    if completed.returncode != 0:
        stderr = (completed.stderr or "").strip().splitlines()
        detail = stderr[-1] if stderr else f"exit={completed.returncode}"
        raise DecodeError(f"ffprobe 失败（{label}）：{detail}")
    return completed.stdout or ""


def probe_video_info(path: Path, *, source: str = "") -> VideoInfo:
    """读取容器级视频参数（第 1 路视频流）；文件缺失 / 无视频流 ⇒ 抛 `InputError` / `DecodeError`。"""
    target = Path(path)
    label = source or target.name
    if not target.is_file():
        raise InputError(f"输入非法（{label}）：文件不存在 {target}")
    fields = "width,height,r_frame_rate,avg_frame_rate,duration,nb_frames,time_base"
    payload = _run_ffprobe(
        [
            "-select_streams", "v:0",
            "-show_entries", f"stream={fields}",
            "-of", "json",
            str(target),
        ],
        label,
    )
    try:
        streams = json.loads(payload).get("streams") or []
    except json.JSONDecodeError as exc:
        raise DecodeError(f"ffprobe 输出非 JSON（{label}）：{exc}") from exc
    if not streams:
        raise DecodeError(f"无视频流（{label}）：容器内不存在第 1 路视频流")
    stream: dict[str, Any] = streams[0]
    try:
        width = int(stream["width"])
        height = int(stream["height"])
    except (KeyError, TypeError, ValueError) as exc:
        raise DecodeError(f"分辨率不可得（{label}）：{exc}") from exc
    nb_frames_raw = stream.get("nb_frames")
    try:
        nb_frames = int(nb_frames_raw) if nb_frames_raw not in (None, "N/A") else None
    except (TypeError, ValueError):
        nb_frames = None
    try:
        duration_s = float(stream.get("duration") or 0.0)
    except (TypeError, ValueError):
        duration_s = 0.0
    return VideoInfo(
        path=str(target),
        width=width,
        height=height,
        r_frame_rate=str(stream.get("r_frame_rate") or ""),
        avg_frame_rate=str(stream.get("avg_frame_rate") or ""),
        duration_s=duration_s,
        nb_frames=nb_frames,
        time_base=str(stream.get("time_base") or ""),
    )


def probe_pts_us(path: Path, *, source: str = "") -> tuple[int, ...]:
    """§7.3 步 1：取**显式逐帧 PTS**（µs，相对该片起点；片内从 0 重置，§6.1 ②）。

    `pts_time` 为秒（含小数）⇒ `int(round(秒 × 1e6))`。**非递减**是与 `turn_align` 的硬契约
    （`_validate_recording` 显式校验），故此处即拦截，不让非法序列流入下游。**`N/A` 不兜底**：
    出现即抛 `DecodeError`（宁缺不猜，L1-019）。
    """
    target = Path(path)
    label = source or target.name
    if not target.is_file():
        raise InputError(f"输入非法（{label}）：文件不存在 {target}")
    payload = _run_ffprobe(
        [
            "-select_streams", "v:0",
            "-show_entries", "frame=pts_time",
            "-of", "csv=p=0",
            str(target),
        ],
        label,
    )
    pts: list[int] = []
    previous: Optional[int] = None
    for line_no, raw in enumerate(payload.splitlines(), start=1):
        text = raw.strip().rstrip(",")
        if not text:
            continue
        if text in {"N/A", "nan"}:
            raise DecodeError(
                f"帧钟不可得（{label}）：第 {line_no} 帧 `pts_time={text}`，"
                "显式 PTS 不完整（禁止以 fps 派生兜底，ADR-041 §6.2）"
            )
        try:
            value = int(round(float(text) * 1_000_000))
        except ValueError as exc:
            raise DecodeError(f"帧钟不可得（{label}）：第 {line_no} 行 pts_time 非法 {text!r}") from exc
        if previous is not None and value < previous:
            raise DecodeError(
                f"帧钟非法（{label}）：第 {line_no} 帧 PTS {value}µs 小于前值 {previous}µs（须非递减）"
            )
        previous = value
        pts.append(value)
    if not pts:
        raise DecodeError(f"帧钟不可得（{label}）：ffprobe 未返回任何帧时间戳")
    return tuple(pts)


def frame_times_local_us(t_start_wall_us: int, pts_us: Sequence[int]) -> tuple[int, ...]:
    """§7.3 步 2 / §6.4：`t_frame_local = t_start_wall(第N片) + pts[i]`（片内相对 → 墙钟）。"""
    return tuple(t_start_wall_us + value for value in pts_us)


def to_utc_us(t_frame_local_us: int) -> int:
    """§7.3 步 3 / §6.3：视觉侧局部 POSIX → 协议侧真 UTC（施加 `EPOCH_CORRECTION_US`，留痕）。

    符号约定分歧（`-28800s` 加法 vs §7.3 公式「减 28800s」）已在 `__init__.DEBT_EPOCH_SIGN` 登记，
    数值方向一致；**禁止反向**（§6.3 判据 3：归一后 `offset_us` 须落亚秒量级）。
    """
    return t_frame_local_us + EPOCH_CORRECTION_US


def build_pts_audit(
    info: VideoInfo,
    pts_us: Sequence[int],
    *,
    t_start_wall_s: Optional[float] = None,
) -> dict[str, Any]:
    """帧钟审计（随产物落盘，供逐场对账与 §6.1 四重复杂性复核）。

    `pts_source` 恒为 `explicit`（§6.2）；`cfr_derivable` 仅在 `r_frame_rate == avg_frame_rate`
    时为 `True`（VFR 语料须为 `False`，即 fps 派生**不可用**）；`epoch_correction_us` 与
    `clock_domain` 留痕（§6.3 措施 ②）。
    """
    deltas = [pts_us[index] - pts_us[index - 1] for index in range(1, len(pts_us))]
    audit: dict[str, Any] = {
        "file": Path(info.path).name,
        "video": {
            "width": info.width,
            "height": info.height,
            "duration_s": info.duration_s,
            "nb_frames": info.nb_frames,
            "r_frame_rate": info.r_frame_rate,
            "avg_frame_rate": info.avg_frame_rate,
            "avg_fps": round(info.avg_fps, 6),
            "nominal_fps": round(info.nominal_fps, 6),
            "time_base": info.time_base,
        },
        "pts_source": PTS_SOURCE_EXPLICIT,
        "pts_count": len(pts_us),
        "pts_first_us": pts_us[0],
        "pts_last_us": pts_us[-1],
        "pts_monotonic_nondecreasing": True,
        "delta_us": {
            "min": min(deltas) if deltas else None,
            "max": max(deltas) if deltas else None,
            "mean": round(sum(deltas) / len(deltas), 3) if deltas else None,
        },
        "cfr_derivable": info.is_cfr,
        "fps_derivation_used": False,
        "clock_domain": {
            "visual": "local_posix_utc+8",
            "protocol": "utc_epoch",
        },
        "epoch_correction_us": EPOCH_CORRECTION_US,
        "t_start_wall_s": t_start_wall_s,
    }
    if info.nb_frames is not None and info.nb_frames != len(pts_us):
        # 容器 nb_frames 与逐帧时间戳条数不一致 ⇒ 登记（不静默取其一，L1-019）
        audit["nb_frames_mismatch"] = {
            "container_nb_frames": info.nb_frames,
            "pts_count": len(pts_us),
        }
    return audit
