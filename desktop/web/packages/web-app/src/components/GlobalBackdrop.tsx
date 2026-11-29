/**
 * GlobalBackdrop — 全局背景立绘层（AppLayout 壳层专用，覆盖全视口）。
 *
 * 形态：低透明度水印式立绘（右下角出血），场景色仍由壳层 `colors.background` 承担，
 * 正文卡片（surface 纯白/深色面板）不透底，可读性不受影响；立绘透明度按主题分档
 * （暗色下暖色立绘在深底上衰减快，取更高不透明度，见 config opacityDark）。
 *
 * 形态由调用方（AppLayout）按路由解析后经 variant 传入 —— 本组件不读路由，
 * 保持「纯展示」；路由 → 形态是纯函数，单测覆盖在 config/appBackdrop.ts。
 * 立绘资源与几何参数单点在 src/config/appBackdrop.ts（换立绘只改配置，L1-016）；
 * 资源路径经 assetUrl 拼 BASE_URL（应用部署于 /app/ 子路径，禁裸 /assets 硬编码）。
 *
 * 纯装饰层：pointerEvents none + aria-hidden，不参与交互与无障碍语义。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（场景色取令牌）、L1-016（配置单点收敛）
 */
import { resolveBackdropSpec, type BackdropVariant } from '../config/appBackdrop';
import { assetUrl } from '../utils/assetPath';
import { useThemeStore } from '../stores/themeStore';

export function GlobalBackdrop({ variant }: { variant: BackdropVariant }): React.ReactElement {
  const themeMode = useThemeStore((s) => s.mode);
  const spec = resolveBackdropSpec(variant);
  const opacity = themeMode === 'dark' ? spec.opacityDark : spec.opacityLight;
  return (
    <div
      aria-hidden
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 0,
        overflow: 'hidden',
        pointerEvents: 'none',
      }}
    >
      <div
        style={{
          position: 'absolute',
          right: `${spec.offsetXVmin}vmin`,
          bottom: `${spec.offsetYVmin}vmin`,
          width: `${spec.widthVmin}vmin`,
          height: `${spec.widthVmin}vmin`,
          background: `url('${assetUrl(spec.image)}') no-repeat center / contain`,
          opacity,
        }}
      />
    </div>
  );
}
