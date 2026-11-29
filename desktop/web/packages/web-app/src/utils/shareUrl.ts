/**
 * 分享链接构造（唯一实现，2026-10-17）。
 *
 * 背景：分享按钮早期用 `${window.location.origin}/articles/{id}` 拼链接，丢掉了 Web 端
 * SPA 的 `/app/` 基路径——链接命中 battle-server 的同名 JSON 接口（`GET /articles/{id}`），
 * 浏览器打开显示 JSON 原文而非页面；桌面壳（Tauri）下 `window.location.origin` 还是
 * `tauri.localhost`，拼出的链接对公网接收者彻底不可用。
 *
 * 构造结果统一为 Web 端公开深链：`{origin}/app/{appPath}`。
 */
import { SITE_ORIGIN, WEB_APP_BASE_PATH } from '../config/externalLinks';
import { getGatewayApiBase } from '../api/desktopGate';

/**
 * 构造可公开打开的分享链接（复制给接收者用，恒指向 Web 端 SPA 页面）。
 *
 * 实际实现效果：
 * - 输出恒为 `{origin}/app/{appPath}`；`appPath` 开头的 `/` 会被剥掉再拼接
 *   （`buildShareUrl('/articles/x')` 与 `buildShareUrl('articles/x')` 等价）。
 * - origin 取值优先级：
 *   1) 桌面壳（页面源 `tauri.localhost` / `tauri://localhost`，自身 origin 对外不可用）→
 *      取网关桥 `__LOY_GATE_API_BASE__` 的域名（自定义网关下分享链接指向该站点）；
 *   2) Web / 浏览器环境（含浏览器 dev）→ 当前站点 origin（生产即 `https://loyshowdown.com`）；
 *   3) 桥缺失/不可解析、非浏览器环境、origin 非 http(s) → 回退 `SITE_ORIGIN`。
 *
 * 已知边界：浏览器 dev 下复制出的链接指向 dev 站点（仅本机可达），如需对外分享请用
 * 生产环境或桌面端复制。
 */
export function buildShareUrl(appPath: string): string {
  return `${shareOrigin()}${WEB_APP_BASE_PATH}${appPath.replace(/^\/+/, '')}`;
}

/** 分享链接的 origin（优先级见 buildShareUrl 文档）。 */
function shareOrigin(): string {
  if (typeof window === 'undefined') return SITE_ORIGIN;
  const apiBase = getGatewayApiBase();
  if (apiBase) {
    try {
      const u = new URL(apiBase);
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin;
    } catch {
      /* 基址不可解析：走后续分支 */
    }
  }
  const origin = window.location?.origin ?? '';
  if (/^https?:\/\//i.test(origin) && !/tauri\.localhost/i.test(origin)) return origin;
  return SITE_ORIGIN;
}
