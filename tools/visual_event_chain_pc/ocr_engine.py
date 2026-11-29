"""OCR 引擎薄接口（B3-2 平台受限半边；ADR-041 §5.3 / §8.3 / B3-R3）。

**引擎选型 = RapidOCR（B3-R3 裁定 route B）**，三条硬条件逐条落地：
1. **适配到契约形状**：RapidOCR 输出 4 点框 `[[x,y],...]` + `conf(0~1)`，本模块转为
   `blocks[].{text, left, top, width, height, confidence}` —— 与 `tools/ocr/windows_ocr.py`
   **形状与语义逐字一致**（`left/top` 为**已加回裁剪原点**的绝对像素，`confidence` 为 0~100 整数），
   使纯逻辑层解析器**零改动**可复用（§8.3「产物形状不变」）。
2. **conf 门控重校而非移植**：门控阈值见 `ocr_gate.OCR_CONF_MIN`（0~1 量纲，**不是** pytesseract 的
   `conf<20`）；实现上按**原始 0~1 分**判定后再转 0~100 整数，避免两次取整放大误差。
3. **引擎隔离在薄接口**：本模块是唯一 `import rapidocr_onnxruntime` 处（T-7 同理：禁散落），
   上游只依赖 `recognize()` 签名 —— 日后换引擎（如 PaddleOCR / Windows.Media.Ocr）只改此处。

**批处理**（§8.3）：引擎实例**进程内单例**（`_engine`），循环调用而非逐帧起进程；实测吞吐见
`ocr_audit.json`（`engine_load_s` / `ocr_elapsed_s` / `images_per_s`，**不得以预估结题**）。

合规：✅ 符合 L1-012（契约形状固定）、L1-016（引擎调用收敛一处）、L1-019（门控量纲差异已登记
      `DEBT_OCR_CONF_GATING`）、L2-008（单组件 ≤200 行）。
"""

from __future__ import annotations

import time
from typing import Any, Optional, Sequence

from . import InputError

#: 引擎标识（写入审计，供跨机复现核对）
ENGINE_NAME = "rapidocr_onnxruntime"

#: 契约字段名（同源 `tools/ocr/windows_ocr.py` 输出，禁止改名）
FIELD_TEXT = "text"
FIELD_LEFT = "left"
FIELD_TOP = "top"
FIELD_WIDTH = "width"
FIELD_HEIGHT = "height"
FIELD_CONFIDENCE = "confidence"
FIELD_BLOCKS = "blocks"
FIELD_COUNT = "count"

_engine: Any = None
_engine_load_s: Optional[float] = None


def _load_engine() -> Any:
    """取引擎单例（首次调用计时并缓存；缺依赖 ⇒ `InputError`，不让 ImportError 裸奔）。"""
    global _engine, _engine_load_s
    if _engine is None:
        try:
            from rapidocr_onnxruntime import RapidOCR  # type: ignore[import-not-found]
        except ImportError as exc:  # pragma: no cover - 环境缺失路径
            raise InputError(
                "OCR 引擎不可用：请安装 `rapidocr_onnxruntime`（B3-R3 裁定 route B；见 ADR-041 §5.3）"
            ) from exc
        started = time.perf_counter()
        _engine = RapidOCR()
        _engine_load_s = time.perf_counter() - started
    return _engine


def engine_load_s() -> Optional[float]:
    """引擎加载耗时（秒）；未加载 ⇒ `None`（审计用，不猜）。"""
    return _engine_load_s


def _quad_to_block(quad: Sequence[Any], text: str, score: float, ox: int, oy: int) -> dict[str, Any]:
    """4 点框 → 轴对齐 `{left, top, width, height}`（**加回裁剪原点**，与 windows_ocr 同语义）。"""
    xs = [float(point[0]) for point in quad]
    ys = [float(point[1]) for point in quad]
    left = int(round(min(xs))) + ox
    top = int(round(min(ys))) + oy
    width = int(round(max(xs) - min(xs)))
    height = int(round(max(ys) - min(ys)))
    return {
        FIELD_TEXT: text,
        FIELD_LEFT: left,
        FIELD_TOP: top,
        FIELD_WIDTH: width,
        FIELD_HEIGHT: height,
        # 0~1 浮点 → 0~100 整数（契约量纲同 windows_ocr；上游可能按 >20 之类判定）
        FIELD_CONFIDENCE: int(round(float(score) * 100)),
    }


def recognize_raw(image: Any) -> list[tuple[Any, str, float]]:
    """跑一次引擎，返回**未门控**的 `(quad, text, score_0_1)` 列表（门控由 `ocr_gate` 统一做）。

    `image` 为 BGR ndarray（ROI）；RapidOCR 返回 `None` 表示未检出任何文本 ⇒ 归一为 `[]`。
    """
    engine = _load_engine()
    result, _elapsed = engine(image)
    if not result:
        return []
    items: list[tuple[Any, str, float]] = []
    for row in result:
        quad, text, score = row[0], row[1], row[2]
        items.append((quad, str(text), float(score)))
    return items


def recognize(
    image: Any,
    *,
    origin: tuple[int, int] = (0, 0),
    conf_min: Optional[float] = None,
) -> dict[str, Any]:
    """对单张 ROI 做 OCR，返回契约形状 `{blocks: [...], count: n}`（同 `windows_ocr.recognize`）。

    `origin` 为该 ROI 在**窗口帧**中的左上角坐标，用于把 `left/top` 还原成**绝对像素**
    （`windows_ocr.recognize(image_path, x, y, w, h)` 会加回 `x/y`，此处语义等价，L1-016）。
    置信门控与空白门控**不在此处再做**（统一在 `ocr_gate`），此处只做形状适配。
    """
    from . import ocr_gate  # 延迟导入：避免与 ocr_gate 形成导入环

    threshold = ocr_gate.OCR_CONF_MIN if conf_min is None else float(conf_min)
    ox, oy = int(origin[0]), int(origin[1])
    blocks: list[dict[str, Any]] = []
    for quad, text, score in recognize_raw(image):
        if not ocr_gate.pass_confidence(score, threshold):
            continue
        block = _quad_to_block(quad, text, score, ox, oy)
        if block[FIELD_WIDTH] <= 0 or block[FIELD_HEIGHT] <= 0:
            continue  # 退化框（宽或高为 0）不作契约块输出，避免下游零面积输入
        blocks.append(block)
    return {FIELD_BLOCKS: blocks, FIELD_COUNT: len(blocks)}
