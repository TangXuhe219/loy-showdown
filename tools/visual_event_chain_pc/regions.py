"""档位匹配与几何换算（B3-2 纯逻辑半边 · 几何侧；ADR-041 §5.2 / B3-R1）。

链路（B3-R1 逐字）：`桌面帧 --window-rect(x,y,w,h)--> 窗口帧 --档位比例--> regions_pc`。
配置读取模型见 `region_config`（拆分理由：L2-008 行数预算 + 配置格式与坐标口径解耦）。

三条硬口径（**禁自造、禁静默降级**，L1-016 / L1-019）：
1. **先裁窗口**：采集侧 `_record_supervisor.ps1` 用 `ffmpeg -f gdigrab -i desktop` 抓的是**整个桌面**
   （实测确认），故离线链必须先按 `--window-rect` 裁出窗口帧，再套档位比例 —— 与在线链
   `capture_window` 抓窗口**同坐标系同口径**（这是收敛，不是适配债）。
2. **档位匹配观测量 = 裁剪后窗口的分辨率**（不是源视频分辨率、不是文件名分辨率）；
   匹配语义与 PC 在线链 `regionCalibration.ts::matchCalibGeometry` **逐字一致**
   （两维最大相对偏差最小 + `CALIB_GEOMETRY_TOLERANCE`），`CALIB_FILES` 表亦同源。
3. **像素换算取 `round()`**（ADR-041 §5.2 逐字 + 在线链 `recognitionPreview.ts::regionAbsRect`）；
   Flutter/Dart 侧 `.toInt()` 截断为**另一端口径**，差异已登记 `__init__.DEBT_CROP_ROUNDING`
   （禁止两端各写一份，收敛路径见该债）。

裁剪为**纯函数、无损、禁止缩放重采样**（numpy 切片；不插值、不转码，避免污染 OCR 输入）。

合规：✅ 符合 L1-012（简单结构）、L1-016（口径收敛不自造）、L1-019（近似与分叉显式留痕）、
      L2-008（单组件 ≤200 行）、L2-004（纯逻辑，可脱机单测）。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional, Sequence

from . import InputError
from .region_config import RegionSpec

#: 仓库根（`tools/visual_event_chain_pc/regions.py` → parents[2]）
REPO_ROOT = Path(__file__).resolve().parents[2]
#: 档位配置目录（与 `regionCalibration.ts` / Android 资源同目录，L1-016）
CONFIG_DIR = REPO_ROOT / "assets" / "config"


@dataclass(frozen=True)
class CalibEntry:
    """一个标定档位（宽/高/文件名/家族）。"""

    w: int
    h: int
    file: str
    family: str


#: 已知标定档位表 —— **同源** `desktop/web/packages/desktop-app/src/lib/regionCalibration.ts::CALIB_FILES`
#: （对齐 Flutter `kCalibrationFiles`；改此表须同步该 TS 常量，L1-016）。
CALIB_FILES: tuple[CalibEntry, ...] = (
    CalibEntry(1280, 960, "regions_pc_1_33(1280x960).json", "pc_1.33"),
    CalibEntry(2048, 1536, "regions_pc_1_33(2048x1536).json", "pc_1.33"),
    CalibEntry(1680, 1050, "regions_pc_1_60(1680x1050).json", "pc_1.60"),
    CalibEntry(1920, 1200, "regions_pc_1_60(1920x1200).json", "pc_1.60"),
    CalibEntry(2560, 1600, "regions_pc_1_60(2560x1600).json", "pc_1.60"),
    CalibEntry(1360, 768, "regions_pc_1_77(1360x768).json", "pc_1.77"),
    CalibEntry(2048, 1152, "regions_pc_1_78(2048x1152).json", "pc_1.78"),
    CalibEntry(2560, 1440, "regions_pc_1_78(2560x1440).json", "pc_1.78"),
    CalibEntry(2560, 1080, "regions_pc_2_37(2560x1080).json", "pc_2.37"),
    CalibEntry(3440, 1440, "regions_pc_2_39(3440x1440).json", "pc_2.39"),
    CalibEntry(2340, 1080, "regions_mobile_2_17(2340x1080).json", "mobile_2.17"),
    # 家族名对齐文件名/安卓端约定 2_33（2670/1200≈2.225，历史命名非四舍五入值）
    CalibEntry(2670, 1200, "regions_mobile_2_33(2670x1200).json", "mobile_2.33"),
)

#: 档位可信容差（两维最大相对偏差）；同源 `regionCalibration.ts::CALIB_GEOMETRY_TOLERANCE`。
#: 定 2% 的依据（该文件注释逐字）：5% 曾静默放行 3.54% 误判；2% ≈ 24px ≈ 半行文本高。
CALIB_GEOMETRY_TOLERANCE = 0.02


@dataclass(frozen=True)
class CalibMatch:
    """`match_calib_geometry` 结果；`trusted=False` ⇒ **显式失效**，不得降级使用。"""

    entry: Optional[CalibEntry]
    deviation: float
    trusted: bool


def match_calib_geometry(nat_w: int, nat_h: int) -> CalibMatch:
    """按**两维最大相对偏差最小**取最近档位（语义逐字对齐 PC 在线链 `matchCalibGeometry`）。

    `nat_w` / `nat_h` 须为**裁剪后窗口**的宽高（B3-R1），不得传源视频分辨率或文件名分辨率。
    无候选（宽高非正）⇒ `entry=None` / `deviation=inf` / `trusted=False`。
    """
    if nat_w <= 0 or nat_h <= 0:
        return CalibMatch(entry=None, deviation=float("inf"), trusted=False)
    best: Optional[CalibEntry] = None
    deviation = float("inf")
    for item in CALIB_FILES:
        dev = max(abs(item.w - nat_w) / nat_w, abs(item.h - nat_h) / nat_h)
        if dev < deviation:
            deviation, best = dev, item
    return CalibMatch(entry=best, deviation=deviation, trusted=deviation <= CALIB_GEOMETRY_TOLERANCE)


@dataclass(frozen=True)
class WindowRect:
    """桌面帧 → 窗口帧的裁剪矩形（B3-R1 步 1；**源视频像素坐标**，非比例）。"""

    x: int
    y: int
    w: int
    h: int

    def as_tuple(self) -> tuple[int, int, int, int]:
        return self.x, self.y, self.w, self.h

    def to_dict(self) -> dict[str, int]:
        return {"x": self.x, "y": self.y, "w": self.w, "h": self.h}


def parse_window_rect(text: str) -> WindowRect:
    """解析 `x,y,w,h`（CLI 入参口径；四值须为非负整数且宽高为正，否则抛）。"""
    parts = [piece.strip() for piece in str(text).split(",")]
    if len(parts) != 4:
        raise InputError(f"窗口矩形格式非法：{text!r}（期望 `x,y,w,h`）")
    try:
        x, y, w, h = (int(piece) for piece in parts)
    except ValueError as exc:
        raise InputError(f"窗口矩形含非整数：{text!r}") from exc
    if x < 0 or y < 0 or w <= 0 or h <= 0:
        raise InputError(f"窗口矩形非法：{text!r}（要求 x,y >= 0 且 w,h > 0）")
    return WindowRect(x=x, y=y, w=w, h=h)


def validate_window_rect(rect: WindowRect, frame_w: int, frame_h: int) -> None:
    """校验矩形**完全落在源帧内**（越界 ⇒ 抛，**不裁剪不缩放**，防坐标系被静默平移）。

    越界的现实含义是「mp4 分辨率 ≠ 采集时桌面分辨率」或 rect 取自别处 —— 两者都会让
    `regions_pc` 的窗口坐标系失配，故显式失效而非 clamp（L1-019）。
    """
    if rect.x + rect.w > frame_w or rect.y + rect.h > frame_h:
        raise InputError(
            f"窗口矩形越界：({rect.x},{rect.y},{rect.w},{rect.h}) 超出源帧 {frame_w}x{frame_h}"
            f"（采集分辨率须与量测 rect 时的桌面分辨率一致）"
        )


def abs_rect(spec: RegionSpec, width: int, height: int) -> tuple[int, int, int, int]:
    """比例 → 绝对像素矩形 `(x, y, w, h)`（ADR-041 §5.2 逐字：四值均 `round`）。

    `width` / `height` 为**当前帧实际宽高**（本链 = 裁剪后窗口帧）；结果按帧边界 clamp，
    并将 clamp 后宽高非正的情形显式抛出（不返回空矩形冒充有效）。
    `rotation` 非零 ⇒ 抛：**本链不支持旋转区域**（裁剪恒为坐标轴对齐），静默忽略会得到错位 ROI（L1-019）。
    """
    if spec.rotation:
        raise InputError(
            f"区域 {spec.key} 带旋转 {spec.rotation}：本链不支持旋转裁剪（坐标轴对齐），"
            "禁止按未旋转矩形裁剪（会静默错位）"
        )
    x = round(spec.left_ratio * width)
    y = round(spec.top_ratio * height)
    w = round(spec.width_ratio * width)
    h = round(spec.height_ratio * height)
    x = max(0, min(x, max(0, width - 1)))
    y = max(0, min(y, max(0, height - 1)))
    w = max(0, min(w, width - x))
    h = max(0, min(h, height - y))
    if w <= 0 or h <= 0:
        raise InputError(
            f"区域换算为空（{spec.key}）：比例 {spec.width_ratio}x{spec.height_ratio}"
            f" 在 {width}x{height} 上得到 {w}x{h}"
        )
    return x, y, w, h


def crop_region(image: Any, rect: Sequence[int]) -> Any:
    """按绝对矩形无损裁剪（**纯函数**：切片 + 连续化；不缩放、不插值、不重采样）。"""
    x, y, w, h = (int(v) for v in rect)
    import numpy as np  # type: ignore[import-not-found]  # 帧即 ndarray，此处仅取连续化

    return np.ascontiguousarray(image[y : y + h, x : x + w])
