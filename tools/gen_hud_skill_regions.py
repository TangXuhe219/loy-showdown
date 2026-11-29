"""生成 `hudSkillRegions.generated.ts`（ADR-223 伤害 chips 的技能伤害区域比例）。

来源：`assets/config/regions_<profile>.json`（用户实测标定，`coordinate_mode: relative_to_screen`）。
输出：`desktop/web/packages/desktop-app/src/overlay/hudSkillRegions.generated.ts`

用法：
    python tools/gen_hud_skill_regions.py                 # 用默认 3840x2160 档
    python tools/gen_hud_skill_regions.py --src <path>    # 换档位
    python tools/gen_hud_skill_regions.py --check         # 只校验产物是否最新

为什么内嵌常量而不是运行时读：比例与分辨率无关（16:9 家族同构），内嵌保证 Windows 原生
渲染器无需文件 IO；切档位时重跑本脚本即可（生成物随源码版本化，可 diff）。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_SRC = ROOT / "assets" / "config" / "regions_pc_1_78(3840x2160).json"
OUT = ROOT / "desktop" / "web" / "packages" / "desktop-app" / "src" / "overlay" / "hudSkillRegions.generated.ts"

HEADER = """/**
 * 技能 UI「显示伤害」区域比例（自动生成，勿手改）。
 *
 * 来源：`assets/config/regions_pc_1_78(3840x2160).json` 的 `skill_N_damage` /
 * `battle7_skill_N_damage`（用户实测标定，`coordinate_mode: relative_to_screen`）。
 * 用途：ADR-223 伤害区间 chips **盖在游戏技能 UI 原本显示伤害的位置**（用户 2026-10-30 口径：
 * 「不是飘字，是技能卡上原本显示伤害那块」）。
 *
 * 比例为相对整窗的 0..1（与分辨率无关，16:9 家族同构）；乘设计空间宽高即得设计坐标。
 * 旋转角 `rotation` 为技能卡倾斜角（度），当前渲染器按水平绘制（见 DBT-UI-HUD 登记）。
 *
 * 重新生成：改 `tools/gen_hud_skill_regions.py` 的 SRC 后重跑（切标定档位时用）。
 */

export interface SkillRegionRatio {
  left: number;
  top: number;
  width: number;
  height: number;
  rotation?: number;
}
"""


def load_regions(src: Path) -> dict:
    data = json.loads(src.read_text(encoding="utf-8"))
    return data.get("regions") or {}


def emit(regions: dict) -> str:
    parts = [HEADER]
    parts.append("\n/** 4 技能布局（`scene=battle`）。 */\nexport const SKILL_DAMAGE_4: SkillRegionRatio[] = [\n")
    for i in range(1, 5):
        node = regions.get(f"skill_{i}_damage")
        if not node:
            continue
        parts.append(
            "  { left: %s, top: %s, width: %s, height: %s },\n"
            % (node["left_ratio"], node["top_ratio"], node["width_ratio"], node["height_ratio"])
        )
    parts.append("];\n\n/** 7 技能布局（`scene=battle_7skills`）。 */\nexport const SKILL_DAMAGE_7: SkillRegionRatio[] = [\n")
    for i in range(1, 8):
        node = regions.get(f"battle7_skill_{i}_damage")
        if not node:
            continue
        rot = node.get("rotation")
        tail = f", rotation: {rot}" if rot is not None else ""
        parts.append(
            "  { left: %s, top: %s, width: %s, height: %s%s },\n"
            % (node["left_ratio"], node["top_ratio"], node["width_ratio"], node["height_ratio"], tail)
        )
    parts.append("];\n\n")
    parts.append(
        "/** 按技能数选布局（≤4 用 4 技能档，其余 7 技能档）。 */\n"
        "export function skillRegionsFor(skillCount: number): SkillRegionRatio[] {\n"
        "  return skillCount <= 4 ? SKILL_DAMAGE_4 : SKILL_DAMAGE_7;\n"
        "}\n"
    )
    return "".join(parts)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=str(DEFAULT_SRC))
    ap.add_argument("--check", action="store_true", help="只校验产物是否最新（不写盘）")
    args = ap.parse_args()

    src = Path(args.src)
    if not src.exists():
        print(f"[error] 标定档位不存在: {src}", file=sys.stderr)
        return 2
    content = emit(load_regions(src))
    if args.check:
        current = OUT.read_text(encoding="utf-8") if OUT.exists() else ""
        if current != content:
            print(f"[stale] {OUT.name} 与 {src.name} 不一致，请重跑生成器", file=sys.stderr)
            return 1
        print(f"[ok] {OUT.name} 最新")
        return 0
    OUT.write_text(content, encoding="utf-8", newline="\n")
    print(f"[write] {OUT} <- {src.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
