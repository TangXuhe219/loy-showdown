// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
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

/** 4 技能布局（`scene=battle`）。 */
export const SKILL_DAMAGE_4: SkillRegionRatio[] = [
  { left: 0.1747, top: 0.3938, width: 0.0542, height: 0.0202 },
  { left: 0.1569, top: 0.5193, width: 0.0557, height: 0.0199 },
  { left: 0.1673, top: 0.6478, width: 0.0541, height: 0.0189 },
  { left: 0.2035, top: 0.7576, width: 0.0567, height: 0.0197 },
];

/** 7 技能布局（`scene=battle_7skills`）。 */
export const SKILL_DAMAGE_7: SkillRegionRatio[] = [
  { left: 0.1745, top: 0.3936, width: 0.0541, height: 0.0206 },
  { left: 0.1569, top: 0.5195, width: 0.0552, height: 0.0203, rotation: -7.11 },
  { left: 0.1673, top: 0.6474, width: 0.0561, height: 0.0189, rotation: -14.26 },
  { left: 0.2038, top: 0.758, width: 0.055, height: 0.0197, rotation: -20 },
  { left: 0.2603, top: 0.46, width: 0.055, height: 0.0208 },
  { left: 0.2527, top: 0.5841, width: 0.0539, height: 0.0204, rotation: -7.59 },
  { left: 0.289, top: 0.6899, width: 0.0563, height: 0.0203, rotation: -15.16 },
];

/** 按技能数选布局（≤4 用 4 技能档，其余 7 技能档）。 */
export function skillRegionsFor(skillCount: number): SkillRegionRatio[] {
  return skillCount <= 4 ? SKILL_DAMAGE_4 : SKILL_DAMAGE_7;
}
