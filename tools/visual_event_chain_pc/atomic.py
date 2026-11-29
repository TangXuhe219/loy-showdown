"""原子落盘（B3 线共用；先写 `.tmp` 再替换，防中断在盘上留半截产物，F6 可重入）。

`frames`（帧索引）/ `stage1_frames`（帧钟审计）/ `stage2_ocr`（横幅文本 + OCR 审计）三处均需
同一语义：**中断时不得留下可被下游当成完整产物读入的半截文件**。收敛到此一处，禁各阶段各写一份
（L1-016）。序列化口径（`ensure_ascii=False`）由本模块统一，避免同一产物的转义风格分叉。

合规：✅ 符合 L1-016（收敛一处）、L2-008（单组件 ≤200 行）。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Sequence


def _write_text_atomic(path: Path, text: str) -> None:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(target.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(target)


def write_json_atomic(path: Path, payload: Any) -> None:
    """原子写 JSON（`ensure_ascii=False` + 2 空格缩进 + 末尾换行，与既有审计产物同口径）。"""
    _write_text_atomic(path, json.dumps(payload, ensure_ascii=False, indent=2) + "\n")


def write_ndjson_atomic(path: Path, lines: Sequence[str]) -> None:
    """原子写 NDJSON（调用方负责每行的序列化口径：`ensure_ascii=False` + 紧凑分隔符）。"""
    _write_text_atomic(path, "\n".join(lines) + "\n")
