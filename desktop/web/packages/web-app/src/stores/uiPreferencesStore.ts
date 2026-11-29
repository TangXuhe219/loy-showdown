/**
 * 界面偏好状态（Zustand）—— 底栏沉浸模式开关 + 底栏瞬时隐藏态 + 技能选择器分类方式。
 *
 * 承载 ADR-051「底部导航自动隐藏」的两段状态，按职责分离：
 * - `immersiveBottomNav`：**用户设置**（持久化）。开启后底栏按滚动方向自动隐藏 / 显示；
 *   关闭后底栏恒显示，全部自动隐藏行为不生效。默认开启（ADR-051 AD-3）。
 * - `bottomNavHidden`：**瞬时状态**（不持久化）。由 `useAutoHideBottomNav` 的滚动方向
 *   判定写入，供 AppLayout 计算底部占位与 BackToTopFab 重测避让锚点。
 * - `skillGroupMode`：**用户设置**（持久化，2026-10-04 新增）。技能选择浮层的分组维度：
 *   `learn_method` 按习得方式（基础/技能石/血脉，现状）/ `category` 按技能类型
 *   （攻击/状态/防御 + 血脉单列）。消费点：SkillPoolSheet（分组实现见 data/skillPoolGrouping）。
 *
 * 持久化沿用 themeStore 的手写 `safeStorage` 模式（隐私模式下降级为内存态，不阻断主流程），
 * 不引入 zustand/middleware/persist——与既有 store 保持同一约定。
 *
 * ✅ 符合 L1-004（先设计数据流再编写 UI）
 * ✅ 符合 L1-014（状态提升到全局容器）
 * ✅ 符合 ADR-051 §3.1（壳层几何口径单点收敛：页面不得自算导航高度）
 */
import { create } from 'zustand';
import { safeStorage } from '../utils/safeStorage';
import type { SkillGroupMode } from '../data/skillPoolGrouping';

const STORAGE_KEY = 'loy_web_immersive_bottom_nav';
const SKILL_GROUP_MODE_KEY = 'loy_web_skill_group_mode';
/** 涨跌配色（ADR-395）：设备级偏好，与主题同口径；默认绿涨红跌（与详情页既有口径一致）。 */
const DELTA_COLOR_KEY = 'loy_web_delta_color_mode';
/** 伤害计算器档位（2026-10-25 公式 v2）：简化版（固定 60级/5星 PVP 口径）/
 * 专业版（等级/星级可调 + 野怪性格推算）。本地持久化 + 云同步（批3.5 接线）。 */
const DAMAGE_CALC_MODE_KEY = 'loy_web_damage_calc_mode';

/** 默认开启：底栏常驻压缩竖屏空间是当前主要痛点（ADR-051 AD-3） */
const DEFAULT_IMMERSIVE = true;

/** 技能选择器分类方式默认「按习得方式」（现状分组，存量用户零感知；按类型为 opt-in） */
const DEFAULT_SKILL_GROUP_MODE: SkillGroupMode = 'learn_method';

/** 计算器档位默认「简化版」（存量用户零感知；专业版/PVE 为 opt-in）。
 *  2026-10-26 用户拍板：PVE 从专业版子区块独立成第三档（不再叠在专业版下方）。 */
export type DamageCalcMode = 'simple' | 'professional' | 'pve';
const DEFAULT_DAMAGE_CALC_MODE: DamageCalcMode = 'simple';

/** 涨跌配色（ADR-395）：`greenUp` 绿涨红跌 / `redUp` 红涨绿跌（股市习惯）。 */
export type DeltaColorMode = 'greenUp' | 'redUp';
const DEFAULT_DELTA_COLOR_MODE: DeltaColorMode = 'greenUp';

function readStoredImmersive(): boolean {
  const stored = safeStorage.getItem(STORAGE_KEY);
  if (stored === 'true') return true;
  if (stored === 'false') return false;
  return DEFAULT_IMMERSIVE;
}

/** 未知值兜底回默认档（与 themeStore 的容错口径一致） */
function readStoredSkillGroupMode(): SkillGroupMode {
  return safeStorage.getItem(SKILL_GROUP_MODE_KEY) === 'category' ? 'category' : DEFAULT_SKILL_GROUP_MODE;
}

function readStoredDamageCalcMode(): DamageCalcMode {
  const stored = safeStorage.getItem(DAMAGE_CALC_MODE_KEY);
  if (stored === 'professional' || stored === 'pve') return stored;
  return DEFAULT_DAMAGE_CALC_MODE;
}

/** 未知值兜底回默认（绿涨红跌） */
function readStoredDeltaColorMode(): DeltaColorMode {
  return safeStorage.getItem(DELTA_COLOR_KEY) === 'redUp' ? 'redUp' : DEFAULT_DELTA_COLOR_MODE;
}

interface UiPreferencesState {
  /** 沉浸模式（用户设置，持久化）：底栏是否参与滚动方向自动隐藏 */
  immersiveBottomNav: boolean;
  setImmersiveBottomNav: (enabled: boolean) => void;
  /** 底栏当前是否因滚动方向而隐藏（瞬时，不持久化） */
  bottomNavHidden: boolean;
  setBottomNavHidden: (hidden: boolean) => void;
  /** 技能选择器分类方式（用户设置，持久化）：learn_method 按习得方式 / category 按技能类型 */
  skillGroupMode: SkillGroupMode;
  setSkillGroupMode: (mode: SkillGroupMode) => void;
  /** 伤害计算器档位（用户设置，持久化）：simple 简化版 / professional 专业版 */
  damageCalcMode: DamageCalcMode;
  setDamageCalcMode: (mode: DamageCalcMode) => void;
  /** 涨跌配色（用户设置，持久化）：greenUp 绿涨红跌 / redUp 红涨绿跌 */
  deltaColorMode: DeltaColorMode;
  setDeltaColorMode: (mode: DeltaColorMode) => void;
}

export const useUiPreferencesStore = create<UiPreferencesState>((set, get) => ({
  immersiveBottomNav: readStoredImmersive(),

  setImmersiveBottomNav: (enabled) => {
    safeStorage.setItem(STORAGE_KEY, String(enabled));
    // 关闭时同步复位瞬时态：否则底栏会在「已关闭自动隐藏」的前提下仍停留在隐藏位
    set({ immersiveBottomNav: enabled, bottomNavHidden: enabled && get().bottomNavHidden });
  },

  bottomNavHidden: false,
  setBottomNavHidden: (hidden) => {
    if (get().bottomNavHidden !== hidden) set({ bottomNavHidden: hidden });
  },

  skillGroupMode: readStoredSkillGroupMode(),

  setSkillGroupMode: (mode) => {
    safeStorage.setItem(SKILL_GROUP_MODE_KEY, mode);
    set({ skillGroupMode: mode });
  },

  damageCalcMode: readStoredDamageCalcMode(),

  setDamageCalcMode: (mode) => {
    safeStorage.setItem(DAMAGE_CALC_MODE_KEY, mode);
    set({ damageCalcMode: mode });
  },

  deltaColorMode: readStoredDeltaColorMode(),

  setDeltaColorMode: (mode) => {
    safeStorage.setItem(DELTA_COLOR_KEY, mode);
    set({ deltaColorMode: mode });
  },
}));
