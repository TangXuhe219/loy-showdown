/**
 * 全局背景立绘配置（单一真相源，L1-016 收敛变化点）。
 *
 * 当前常规形态为加益（JL_jiayi）—— 用户口径：叫改之前一直保持加益；
 * 后续最终架构切换白加尔（及可能的明暗双形态区分）时只改本文件，
 * 禁止在组件内散落图片路径 / 透明度 / 尺寸字面量。
 *
 * 形态（variant）的两个**真实消费方**（无死代码，不存在「按路由推断形态」的旁路）：
 * - GlobalBackdrop variant="default" → 壳层常规水印（App.tsx AppLayout）；
 * - GlobalBackdrop variant="easter"  → 彩蛋界面水印
 *   （components/EasterEggOverlay.tsx，黑化加尔，与常规页形成「黑 / 白」状态区分）。
 */

/** 立绘形态标识 */
export type BackdropVariant = 'default' | 'easter';

/** 各形态立绘资源（web-app public 静态路径，透明底 webp，素材 1024×1024） */
const BACKDROP_IMAGE: Record<BackdropVariant, string> = {
  default: '/assets/sprites/pets/JL_jiayi.webp',
  easter: '/assets/sprites/pets/JL_heihuajiaer.webp',
};

/**
 * 水印几何（各形态共用：右下角出血水印）。
 * 只有立绘随形态变化，几何不随形态变化 —— 避免同一组数字在形态间复制产生分叉。
 */
const BACKDROP_GEOMETRY = {
  /** 浅色主题水印透明度（暖沙场景底上低透明呈现） */
  opacityLight: 0.2,
  /** 暗色主题水印透明度（暖色立绘在深底上衰减快，需更高才可辨识） */
  opacityDark: 0.32,
  /** 立绘显示宽度（vmin，随窗口短边缩放） */
  widthVmin: 58,
  /** 距右偏移（vmin；负值 = 出血到视口外，避免贴边生硬） */
  offsetXVmin: -3,
  /** 距下偏移（vmin；负值 = 出血到视口外） */
  offsetYVmin: -4,
} as const;

/** 背景立绘规格（组件消费的最小单位） */
export interface AppBackdropSpec {
  image: string;
  opacityLight: number;
  opacityDark: number;
  widthVmin: number;
  offsetXVmin: number;
  offsetYVmin: number;
}

/** 取某形态的完整规格（几何共用，仅立绘不同） */
export function resolveBackdropSpec(variant: BackdropVariant): AppBackdropSpec {
  return { image: BACKDROP_IMAGE[variant], ...BACKDROP_GEOMETRY };
}
