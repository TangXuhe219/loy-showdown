"""OCR 三门控（B3-2 **纯逻辑层**；ADR-041 §5.4 / §8.3）。

§8.3 落层口径：**引擎调用 = 平台受限层**（`ocr_engine`）；**门控 = 纯逻辑层**（本模块，统一一处）。
门控在链路中的位置：**空白门控前置**（先门控后 OCR，把调用量压到有效帧）→ OCR → **置信门控**。

本模块承载两道门控，第三道（**噪声门控 = 句式白名单**）**明确归属 B3-3 解析器**
（`battleBannerParser` 的 `BANNER_MARKERS` 单一实现处），本层**不重复实现**，只丢弃空文本块
（无语义碎块），以免同一判据两处各写一份（L1-016）。

**为何门控阈值是「重新标定」而非移植**（B3-R3 条件② / `DEBT_OCR_CONF_GATING`）：
`tools/ocr/windows_ocr.py` 的 pytesseract `conf` 为 **0~100 整数**（门控 `conf < 20`），
RapidOCR 为 **0~1 浮点** —— 量纲不同，字面移植 `conf < 20` 会放行**全部**结果（恒真）。
本模块阈值由既有语料实测重定：空白阈 `BLANK_STD_MIN` 取「空白 ROI 与含文本 ROI 的灰度标准差
分布之分离点」，置信阈 `OCR_CONF_MIN` 取「真值横幅文本 vs 噪声块」的分数分布分离点。
实测过程与取值依据见实施规范 §九 实施记录。

合规：✅ 符合 L1-016（门控收敛一处、量纲差异不字面移植）、L1-019（阈值来源实测留痕）、
      L2-008（单组件 ≤200 行）、L2-004（纯逻辑，可脱机单测）。
"""

from __future__ import annotations

from typing import Any, Optional, Sequence

#: 空白门控灰度标准差下限（**重新标定**，非移植）：ROI 灰度标准差低于此值 ⇒ 判为空白、跳过 OCR。
#: 取值依据：横幅 ROI 有底色 + 文本，含文本帧 std 显著高于纯底色帧（实测见实施记录 §九）。
BLANK_STD_MIN = 12.0
#: 置信门控下限（**0~1 量纲**，重新标定；**不是** pytesseract 的 20/100）。
OCR_CONF_MIN = 0.50
#: 噪声门控：丢弃空 / 纯空白文本块（句式白名单见 B3-3，不在此层）
BLANK_TEXT_ONLY = True


def gray_std(image: Any) -> float:
    """ROI 灰度标准差（BGR ndarray → 三通道均值灰度 → 总体标准差）；空 ROI ⇒ `0.0`。"""
    import numpy as np  # type: ignore[import-not-found]

    array = np.asarray(image)
    if array.size == 0:
        return 0.0
    gray = array[..., :3].mean(axis=2)
    return float(gray.std())


def measure_blank(image: Any, *, std_min: Optional[float] = None) -> tuple[bool, float]:
    """空白门控：返回 `(是否空白, 实测灰度标准差)`；空白 ⇒ **跳过 OCR**（前置门控，§8.3）。

    度量值**随行落盘**（`banner_ocr` 的 `blank_std` 字段）而非只留布尔：本模块阈值尚为
    占位值，必须由真实语料的度量分布重标定；不留度量就只能靠猜（L1-019）。
    """
    threshold = BLANK_STD_MIN if std_min is None else float(std_min)
    std = gray_std(image)
    return std < threshold, std


def pass_confidence(score: float, threshold: Optional[float] = None) -> bool:
    """置信门控（在 **0~1 原始分**上判定，避免两次取整放大误差）。"""
    limit = OCR_CONF_MIN if threshold is None else float(threshold)
    return float(score) >= limit


def drop_noise(blocks: Sequence[dict[str, Any]]) -> tuple[list[dict[str, Any]], int]:
    """噪声门控（最小实现）：丢弃空 / 纯空白文本块，返回 `(保留块, 丢弃数)`。

    句式白名单（`使出了` / `召唤了` / `特性` / `力竭` / `逃跑` / `投降`）**不在此处** ——
    由 B3-3 解析器统一判定（S0 白名单单一实现处，L1-016）。
    """
    kept: list[dict[str, Any]] = []
    dropped = 0
    for block in blocks:
        text = str(block.get("text", ""))
        if BLANK_TEXT_ONLY and not text.strip():
            dropped += 1
            continue
        kept.append(block)
    return kept, dropped
