"""Windows 视觉事件离线链（B3 线 · ADR-041 五步链落地）。

链路：mp4 → **显式 PTS 抽帧** → 窗口裁剪 → 区域裁剪 → OCR → 横幅序列 → 事件化
     → `visual_events.ndjson`（对账基准 = Android `analysis_rec` / `recog_log` 同 schema）。

落层：Python 开发机工具层（纯离线；零 `core/`、零客户端改动）。
依据：ADR-041 全文（`temp_references/docs/ADR-041-Windows视觉事件链补全_双流互证技术方案.md`）
     + 实施规范 `悬浮助手_线B3_Windows视觉事件离线链_实施规范_20260918.md`（冲突以 ADR-041 为准）。
落点：`tools/protocol/state/<campaign>/` 下产出（与录制语料同目录，便于逐场对账）。

纪律（本包强制，违反即 P0）：
- 字段名唯一真相源 = `tools/protocol/ndjson_schema.py`；**禁硬编码字段名副本**（T-7）；
- 帧钟**禁以 `frame_idx / fps` 换算**，一律取显式容器 PTS（ADR-041 §6.2）；
- 结算区事件不入本链（Z-4 / E-13 债）；OCR 门控为**重新标定**而非移植（B3-R3）；
- 一切近似**留痕**（L1-019），见本模块 `CHAIN_DEBTS`。

合规：✅ 符合 L1-012（契约先行 / 简单结构）、L1-016（口径收敛不自造）、L1-019（近似留痕）、
      L2-008（单组件 ≤200 行）、L2-009/011（单一真相源复用）、ADR-041 §5~§7 全部裁决。
"""

from __future__ import annotations

CHAIN_NAME = "visual_event_chain_pc"
CHAIN_VERSION = "visual_event_chain_pc/v1"

# ---- 退出码（B3-5：语义清晰，供 CI / 批量脚本判定）----
EXIT_OK = 0
EXIT_INPUT = 2
EXIT_DECODE = 3


class ChainError(Exception):
    """链路错误基类；`exit_code` 供 CLI 直接采用（不吞异常、不猜值，L1-019）。"""

    exit_code = EXIT_INPUT


class InputError(ChainError):
    """入参 / 输入文件 / 档位配置不可用。"""

    exit_code = EXIT_INPUT


class DecodeError(ChainError):
    """解码或帧钟（PTS）不可得；**禁止**以 fps 派生兜底（ADR-041 §6.2）。"""

    exit_code = EXIT_DECODE


# ---- 帧钟口径（ADR-041 §6.2 / §7.3 步骤 1、3）----
#: `turn_alignment.recording.pts_source` 枚举值之一；本链恒取此值（§6.2 由默认升为强制）。
PTS_SOURCE_EXPLICIT = "explicit"
#: 视觉侧钟面 = 局部 POSIX（UTC+8）、协议侧 = 真 UTC ⇒ 归一须**显式**减 28800s（§6.3）。
#: 留痕值取 §6.3 的 `-28800000000`，施加方式为**加法**（`t_frame_utc = t_frame_local + 本值`）；
#: 与 §7.3 步骤 3 的 `t_frame_local − 28800_000_000` 等价 —— 两处**仅符号约定分歧**，
#: 已在实施记录登记（禁止反向，禁止让回归静默吸收，§6.3 判据 3）。
EPOCH_CORRECTION_US = -28_800_000_000
CLOCK_DOMAIN_LOCAL = "local_posix_utc+8"
CLOCK_DOMAIN_UTC = "utc_epoch"

# ---- 产物命名（跨阶段共享；禁各模块自造路径，L1-016）----
FRAME_CACHE_DIRNAME = "frames_cache"
FRAME_INDEX_NAME = "frame_index.ndjson"
PTS_AUDIT_NAME = "pts_audit.json"
VISUAL_EVENTS_NAME = "visual_events.ndjson"
ANALYSIS_REC_NAME = "analysis_rec.json"
BANNER_RECON_NAME = "banner_reconcile.json"
BANNER_OCR_NAME = "banner_ocr.ndjson"
OCR_AUDIT_NAME = "ocr_audit.json"

# ---- 近似债登记（L1-019；逐项写入产物 `debt` 字段，禁止静默）----
# 每项 = 「来源 / 已知偏差 / 收敛路径」。本批**不得扩大**既有债（G-6/G-7/G-8 维持登记）。
DEBT_VFR_PTS = (
    "帧钟：VFR 语料下「帧 → 帧时刻」受容器时间戳精度与 ffmpeg 写入抖动影响"
    "（来源=容器显式 PTS；偏差=待逐场实测；收敛=与锚点回归 rms_us 交叉验证）"
)
DEBT_EPOCH_SIGN = (
    "钟面归一：ADR-041 §6.3 留痕值取负号（-28800s，加法施加）与 §7.3 步骤 3 公式"
    "（减 28800s）**仅符号约定分歧**，数值方向一致（视觉侧局部 POSIX → 协议侧真 UTC）"
)
DEBT_ENEMY_BANNER_MIRROR = (
    "区域标定：enemy_*_skill_banner 系「水平镜像复制自 ally_skill_banner」而非独立标定"
    "（来源=regions_pc 描述；偏差=镜像对称假设；收敛=有独立标定帧后替换）"
)
DEBT_SCENE_GATE_PARTIAL = (
    "场景门控：PC 侧 regions_pc_*.json 无 battle_result / starter_select / battle_4skills 区域依据"
    "⇒ 结算画面门控**只能部分实现**，不得冒充与 Android 等价（ADR-041 §5.4 / Z-4）"
)
DEBT_OCR_CONF_GATING = (
    "OCR 门控：RapidOCR 置信区间为 0~1，与 pytesseract 的 0~100（conf<20）**不同量纲**"
    "⇒ 阈值系重新标定而非移植（B3-R3）；门控统一为一处，禁各端各写一份"
)
DEBT_FRAME_CACHE = (
    "帧缓存：整帧 4K 落盘体量过大（单场 >10GB）且对 ROI OCR 无增益（裁剪可即时做）"
    "⇒ 帧缓存为**可选**（`--frame-cache-dir`），默认仅在进程内流式解码；ROI 级缓存由 B3-2 承担"
)
DEBT_CROP_ROUNDING = (
    "区域换算取整：本链与 PC 在线链（recognitionPreview.regionAbsRect）取 `round()`"
    "（ADR-041 §5.2 逐字）；Flutter/Dart 侧（turn_align.derive_crop / _matchAvatar）取 `.toInt()` 截断"
    "⇒ 同一档位在两端可能差 1px（来源=两端既有实现并存；偏差=≤1px；"
    "收敛=以 ADR-041 §5.2 `round()` 为单一口径，Dart 侧仅在其自身链路内保持，不回流本链）"
)
CHAIN_DEBTS: tuple[str, ...] = (
    DEBT_VFR_PTS,
    DEBT_EPOCH_SIGN,
    DEBT_ENEMY_BANNER_MIRROR,
    DEBT_SCENE_GATE_PARTIAL,
    DEBT_OCR_CONF_GATING,
    DEBT_FRAME_CACHE,
    DEBT_CROP_ROUNDING,
)

# ---- 单一真相源接入（T-7：字段名 / 映射表一律取自 protocol.ndjson_schema，禁副本）----
# `tools/` 根加入 sys.path，使本包在任何 cwd 下均可 `from protocol import ndjson_schema`
# （与 `tools/visual_event_export.py` 同口径，收敛为一处，L1-016）。
import sys as _sys  # noqa: E402
from pathlib import Path as _Path  # noqa: E402

_TOOLS_DIR = _Path(__file__).resolve().parent.parent
if str(_TOOLS_DIR) not in _sys.path:
    _sys.path.insert(0, str(_TOOLS_DIR))

from protocol import ndjson_schema  # noqa: E402  （字段名 / 映射表唯一来源，T-7）

__all__ = [
    "CHAIN_NAME",
    "CHAIN_VERSION",
    "EPOCH_CORRECTION_US",
    "CLOCK_DOMAIN_LOCAL",
    "CLOCK_DOMAIN_UTC",
    "PTS_SOURCE_EXPLICIT",
    "FRAME_CACHE_DIRNAME",
    "FRAME_INDEX_NAME",
    "PTS_AUDIT_NAME",
    "VISUAL_EVENTS_NAME",
    "ANALYSIS_REC_NAME",
    "BANNER_RECON_NAME",
    "BANNER_OCR_NAME",
    "OCR_AUDIT_NAME",
    "CHAIN_DEBTS",
    "DEBT_CROP_ROUNDING",
    "ChainError",
    "InputError",
    "DecodeError",
    "ndjson_schema",
]
