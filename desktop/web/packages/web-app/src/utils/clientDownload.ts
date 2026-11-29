/**
 * 客户端入口口径（2026-11-29：下载页取代原内测申请页）。
 *
 * 背景（ADR-231）：本站曾同时存在三套下载入口——门户页硬编码 v1.0.18、Showdown 首页
 * 常量 v1.0.18、申请页由服务端下发 v1.0.25；Windows 端漂移 25 天没人发现，因为
 * 唯一的守卫测试自 1.0.26 起一直红着（被当成「既有账」跳过）。现口径：
 * - **不再有任何公开下载直链**：所有「下载客户端」入口一律跳 `/download`；
 * - 真实下载地址由服务端 `/download/installer?platform=` 按端下发（api/download.ts），登录即可；
 * - 版本号 / 大小读 `/app/latest`（api/appRelease.ts），禁止写死。
 *
 * ✅ L1-016（客户端入口单点收敛）、L1-019（版本号不留近似）
 */

/** 客户端下载页路由：所有下载入口的唯一落点（原 `/beta` 已 301 到此处）。 */
export const DOWNLOAD_PATH = '/download';

/**
 * 判定当前网页是否运行在移动端浏览器。
 *
 * 判定顺序：① UA 关键词（Android / iPhone / iPad / 移动版 Chrome 等）；
 * ② 触摸优先且窄屏（UA 伪装或平板桌面模式的兜底）。
 * 刻意不要求「窄视口」单独成立——桌面浏览器缩小窗口不应被判定为移动端。
 *
 * 用途：首页「战斗助手」卡片的标题 / 文案按宿主端分流（移动端 → Android，
 * 桌面端 → Windows）。**不参与下载决策**——两个端的入口都是申请页。
 */
export function isMobileClient(): boolean {
  if (typeof navigator === 'undefined') return false;

  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPod|iPad|Windows Phone|Mobile|HarmonyOS|HarmonyOSAndroid/i.test(ua)) {
    return true;
  }
  // iPadOS 13+ 默认请求桌面 UA（表现为 Macintosh），靠触点能力区分
  if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) {
    return true;
  }
  // 无 UA 命中时的物理特征兜底：触摸优先 + 窄视口
  const coarsePointer =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  return coarsePointer && typeof window !== 'undefined' && window.innerWidth < 768;
}

/** 下载区渲染态：ready=可下载 / unavailable=服务端明确未提供 / error=取地址失败 / loading。 */
export type DownloadViewState = 'ready' | 'unavailable' | 'error' | 'loading';

/**
 * 解析下载区渲染态（2026-10-31 Android 下载总闸）。
 *
 * 运营关闭某端下载时，`/beta/installer` 回 **200 + `available:false`**（`reason=not_provided`），
 * 不是错误——页面必须显示「未提供」提示，不能渲染下载按钮、也不能显示成取地址失败。
 */
export function resolveDownloadViewState(
  installer: { available?: boolean; url?: string | null } | undefined,
  errorText?: string,
): DownloadViewState {
  if (errorText) return 'error';
  if (!installer) return 'loading';
  if (installer.available === false) return 'unavailable';
  return installer.url ? 'ready' : 'loading';
}
