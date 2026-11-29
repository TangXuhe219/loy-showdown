"""繁→简折叠（比对用；单一真相源 = `core/battle-ai/src/text_normalize.rs`，运行时消费不复制）。

Android 侧经 UniFFI `normalizeTradToSimp` 下发（`NameNormalizer` 薄包装）；PC Python 侧无 FFI
绑定 ⇒ 运行时解析 Rust 真相源的 `TRAD_TO_SIMP` 生成产物表（4105+ 单字对，码点升序）。
**禁自造内联映射**（L1-016 / L1-018：Kotlin `NameNormalizer` 文档原文「不含任何映射数据」同口径）；
解析失败 ⇒ 显式抛（折叠是白名单判定的前置，静默降级会让繁体横幅整帧误判为噪声，L1-019）。

口径（与 Rust `normalize_trad_to_simp` / Kotlin 约定逐条一致）：
- 只做**繁→简单字**折叠，逐字 1:1、**长度不变**、幂等（已简体 / ASCII 原样）；
- **比对双方必须同时折叠**（折叠仅作比较键，禁止写回展示 / 落库字段）。

合规：✅ 符合 L1-016（单一真相源消费）、L1-019（失败不静默）、L2-004（纯逻辑可单测）、
      L2-008（单组件 ≤200 行）。
"""

from __future__ import annotations

from pathlib import Path
from typing import Optional

from . import InputError

#: 折叠表真相源（core 生成产物；本模块只读解析，禁复制数据入 Python）
TRAD_TABLE_SOURCE = (
    Path(__file__).resolve().parents[2] / "core" / "battle-ai" / "src" / "text_normalize.rs"
)

_TABLE: Optional[dict[str, str]] = None


def load_table() -> dict[str, str]:
    """解析 `TRAD_TO_SIMP` 生成产物表为 `{"繁": "简"}`（进程内缓存）。

    只接受 `('X', 'Y'),` 形态表项行（与真相源生成格式逐字对应）；文件缺失 / 零条目 ⇒
    `InputError`（禁自造映射兜底）。
    """
    global _TABLE
    if _TABLE is not None:
        return _TABLE
    target = TRAD_TABLE_SOURCE
    if not target.is_file():
        raise InputError(f"繁简折叠真相源缺失：{target}（禁自造映射兜底，L1-016）")
    table: dict[str, str] = {}
    for raw in target.read_text(encoding="utf-8").splitlines():
        text = raw.strip()
        if not text.startswith("('"):
            continue
        parts = text.split("', '")
        if len(parts) != 2 or not parts[1].endswith("'),"):
            continue
        trad, simp = parts[0][2:], parts[1][:-3]
        if len(trad) == 1 and len(simp) == 1:
            table[trad] = simp
    if not table:
        raise InputError(f"繁简折叠真相源解析为空：{target}（格式变动？禁静默降级）")
    _TABLE = table
    return _TABLE


def fold(text: str) -> str:
    """繁→简单字折叠（逐字 1:1、长度不变、幂等；语义对齐 Rust `normalize_trad_to_simp`）。"""
    table = load_table()
    return "".join(table.get(char, char) for char in text)
