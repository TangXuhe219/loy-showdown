"""档位配置的**读取与模型**（B3-2 纯逻辑半边 · 配置解析侧；ADR-041 §5.2）。

与 `regions`（档位匹配 + 几何换算）的分工：本模块只管「把 `regions_pc_*.json` 读成只读模型」，
不含任何坐标运算；几何一律由 `regions` 承担。拆分的直接原因是单组件行数预算（L2-008），
同时让「配置格式变动」（ADR-041 §5.2 元素形状）与「坐标口径变动」（§5.2 换算公式）互不牵连。

**只读且严格**（L1-019）：`coordinate_mode` 非 `relative_to_screen` ⇒ 抛；比例字段缺失 / 类型非法 ⇒ 抛；
缺键由调用方经 `RegionConfig.get` 显式取用（抛错而非返回 `None`，禁止静默兜底）。

合规：✅ 符合 L1-012（简单结构）、L1-016（口径收敛，字段取自标定文件而非自造）、L1-019（不静默兜底）、
      L2-008（单组件 ≤200 行）、L2-004（可在内存字典上脱机单测）。
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from . import InputError

#: 相对坐标模式（regions_pc_*.json 的 `coordinate_mode`，唯一取值）
COORDINATE_MODE_RELATIVE_TO_SCREEN = "relative_to_screen"


@dataclass(frozen=True)
class RegionSpec:
    """一个区域元素（ADR-041 §5.2 形状：`{name, description, scene, *_ratio}`）。"""

    key: str
    name: str
    description: str
    scene: str
    top_ratio: float
    left_ratio: float
    width_ratio: float
    height_ratio: float
    rotation: float = 0.0


@dataclass(frozen=True)
class RegionConfig:
    """一个档位配置文件的内容（只读）。"""

    path: Path
    coordinate_mode: str
    regions: tuple[RegionSpec, ...]

    def get(self, key: str) -> RegionSpec:
        """按键取区域；缺键 ⇒ `InputError`（不返回 `None`，不静默跳过，L1-019）。"""
        for spec in self.regions:
            if spec.key == key:
                return spec
        raise InputError(f"区域配置缺键：{key}（{self.path.name}）")


def load_region_config(path: Path) -> RegionConfig:
    """读档位配置；`coordinate_mode` 非 `relative_to_screen` ⇒ 抛（口径不可假定，L1-019）。"""
    target = Path(path)
    if not target.is_file():
        raise InputError(f"档位配置不可用：文件不存在 {target}")
    try:
        payload: Any = json.loads(target.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise InputError(f"档位配置损坏（{target.name}）：{exc}") from exc
    mode = str(payload.get("coordinate_mode", ""))
    if mode != COORDINATE_MODE_RELATIVE_TO_SCREEN:
        raise InputError(
            f"档位配置口径不支持（{target.name}）：coordinate_mode={mode!r}，"
            f"期望 {COORDINATE_MODE_RELATIVE_TO_SCREEN!r}"
        )
    raw_regions = payload.get("regions")
    if not isinstance(raw_regions, dict) or not raw_regions:
        raise InputError(f"档位配置损坏（{target.name}）：缺少 regions 映射")
    specs: list[RegionSpec] = []
    for key, item in raw_regions.items():
        try:
            specs.append(
                RegionSpec(
                    key=str(key),
                    name=str(item.get("name", "")),
                    description=str(item.get("description", "")),
                    scene=str(item.get("scene", "")),
                    top_ratio=float(item["top_ratio"]),
                    left_ratio=float(item["left_ratio"]),
                    width_ratio=float(item["width_ratio"]),
                    height_ratio=float(item["height_ratio"]),
                    rotation=float(item.get("rotation", 0.0)),
                )
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise InputError(f"档位配置损坏（{target.name}）：区域 {key} 字段非法 {exc}") from exc
    return RegionConfig(path=target, coordinate_mode=mode, regions=tuple(specs))
