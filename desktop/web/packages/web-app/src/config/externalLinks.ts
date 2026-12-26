/**
 * 外部链接配置常量（唯一真相源，对齐 Flutter lib/config/external_links.dart）。
 *
 * 集中管理需要跳转外部浏览器的链接地址，避免在页面中硬编码 URL
 * （符合 L1-007 禁止硬编码配置；与 Flutter 侧保持同一地址源）。
 *
 * 使用方：
 * - pages/AboutPage.tsx：底部「联系方式」超链接
 */

/** 关于页「联系方式」点击后打开的外部网站（B 站 UP 主「唐煦和」个人空间）。 */
export const CONTACT_WEBSITE_URL =
  'https://space.bilibili.com/343912815?spm_id_from=333.1007.0.0';

// 2026-10-29（ADR-231）：原 `APP_DOWNLOAD_URL`（指向门户页首页）已删除——客户端不再有
// 公开下载入口，下载统一走下载页（`utils/clientDownload.ts::DOWNLOAD_PATH`）。

/**
 * 站点公开源（分享链接的接收者只能访问公网域名）。
 *
 * 用于桌面壳等「当前页面源拼不出公网可达地址」的场景回退（消费方见 utils/shareUrl.ts）。
 */
export const SITE_ORIGIN = 'https://loyshowdown.com';

/**
 * Web 端 SPA 挂载基路径（web-app vite `base: '/app/'`）。
 *
 * 分享链接恒指向 Web 端页面，**不能**取各宿主自己的 `import.meta.env.BASE_URL`——
 * 同一份源码编进桌面端（Tauri）时 BASE_URL 是 `/`，取它会拼出没有 `/app` 前缀的坏链接
 * （2026-10-17 分享链接缺陷根因）。
 */
export const WEB_APP_BASE_PATH = '/app/';

/**
 * 公开 GitHub 仓库（ADR-563：开发者与创作者门户页的外链入口）。
 *
 * 私有开发仓（loy_showdown）不发此链接；此地址即开源协作面（issues / PR / 贡献指南）。
 */
export const GITHUB_REPO_URL = 'https://github.com/TangXuhe219/loy-showdown';
