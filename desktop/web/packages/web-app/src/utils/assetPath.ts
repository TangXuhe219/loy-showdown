/**
 * 部署子路径资源 URL 统一工具（2026-08-31 新增）
 *
 * 背景：应用部署于 /app/（vite base='/app/'，nginx location ^~ /app 静态服务），
 * 但早期资源函数全部硬编码根路径 `/assets/...`，线上请求落到 nginx location /
 * 反代 battle-server → 401/404，导致精灵立绘/头像/技能图标/特性图标/属性图标
 * 全部加载失败（2026-08-31 生产事故）。
 *
 * 约定：**所有站点内资源路径必须经本函数拼接 BASE_URL**，禁止散落硬编码
 * `/assets/...`（L1-007/008 / L1-016 收敛不变量）。
 *
 * 实际效果：
 * - 传入 `/assets/icons/skills/JN_antuxi.png` → 返回 `/app/assets/icons/skills/JN_antuxi.png`
 * - 传入外部 URL（http/https/CDN 直链）→ 原样返回
 */
export function assetUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  // 外部直链（http(s):// 或协议相对 //）不拼接
  if (/^(https?:)?\/\//.test(path)) return path;
  const clean = path.replace(/^\//, '');
  return `${import.meta.env.BASE_URL}${clean}`;
}
