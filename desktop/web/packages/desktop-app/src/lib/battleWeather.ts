/**
 * 天气枚举 → i18n 键（ADR-223 P1-6 单源）。
 *
 * 真值面 = Rust `weather_str`（`core/boundary-common/src/state_json.rs`）小写英文：
 * `none / sunny / rain / sandstorm / sand / snow / thunder / dreamland`。
 * `none` 与未知一律返回 null（调用方**不渲染**，禁把原始枚举串上屏）。
 *
 * 为什么单独成文件：浮窗 `OverlayRoot` 与 HUD `BattleHud` 都要用，而两者互相 import
 * 会成环（OverlayRoot → BattleHud）⇒ 抽到零依赖叶子模块（L1-016 单源）。
 */
const KEY: Record<string, string> = {
  sunny: 'win_overlay_weather_sunny',
  rain: 'win_overlay_weather_rain',
  sand: 'win_overlay_weather_sand',
  sandstorm: 'win_overlay_weather_sand',
  snow: 'win_overlay_weather_snow',
  thunder: 'win_overlay_weather_thunder',
  dreamland: 'win_overlay_weather_dreamland',
};

/** 天气原文 → i18n 键；`none`/空/未知返回 null。 */
export function weatherI18nKey(weather: string | null | undefined): string | null {
  if (!weather) return null;
  return KEY[weather.trim().toLowerCase()] ?? null;
}
