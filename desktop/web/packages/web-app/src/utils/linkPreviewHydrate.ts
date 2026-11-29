/**
 * 富文本 B 站链接水合（2026-11-21 用户需求：描述/文章里的来源链接自动识别并解析标题）。
 *
 * 与 hydrateGameEmbeds 同款模式：deltaToHtml 已把 autolink/显式链接渲染为
 * `<a href="…" target="_blank">URL</a>`（纯占位形态）；本模块从 DOM 找出 B 站视频链接，
 * 异步向服务端取标题，把链接文本升级为「视频标题」（蓝字下划线，见 article-content.css
 * `.article-link-preview`）。失败降级为 URL 原文——空态可以说不知道，不猜标题。
 *
 * 幂等：以 `data-link-preview` 哨兵防重复处理（pending→done/failed），可被
 * MutationObserver 反复触发（与 game embed 水合同一观察循环）。
 *
 * 纯 DOM 操作，只改 <a> 的叶子文本/类名，不与 React 虚拟 DOM 冲突。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-016（与 game embed 水合共用一个入口/观察循环）
 */
import { fetchLinkTitle } from '../api/linkPreview';

/** B 站视频链接（www/m 主域 /video/BVxxx 或 /video/avN；b23.tv 短链由服务端跟随重定向解析）。 */
const BILIBILI_VIDEO_HREF =
  /^https?:\/\/(?:(?:www\.|m\.)?bilibili\.com\/video\/(?:BV[0-9A-Za-z]{6,32}|av\d+)|b23\.tv\/[0-9A-Za-z]+)/i;

/** 判定 href 是否为可解析标题的 B 站视频链接（与服务端白名单同口径）。 */
export function isBilibiliVideoUrl(href: string): boolean {
  return BILIBILI_VIDEO_HREF.test(href.trim());
}

/** 水合 container 内所有 B 站视频 <a>：文本占位 → 异步升级为视频标题。 */
export function hydrateLinkPreviews(container: HTMLElement): void {
  const anchors = Array.from(container.querySelectorAll<HTMLAnchorElement>('a[href]'));
  for (const anchor of anchors) {
    if (!anchor.isConnected) continue;
    // 哨兵：只处理首次遇到的 B 站链接（done/failed/pending 均跳过）。
    if (anchor.dataset.linkPreview !== undefined) continue;
    if (!isBilibiliVideoUrl(anchor.getAttribute('href') ?? '')) continue;
    anchor.dataset.linkPreview = 'pending';
    const href = anchor.getAttribute('href') ?? '';
    void fetchLinkTitle(href).then((title) => {
      // 异步期间节点可能已被 React 重渲染移除。
      if (!anchor.isConnected) return;
      if (title != null) {
        anchor.textContent = title;
        anchor.classList.add('article-link-preview');
        anchor.dataset.linkPreview = 'done';
      } else {
        // 失败降级：保留 URL 原文（deltaToHtml 已渲染），不再重试（防打爆）。
        anchor.dataset.linkPreview = 'failed';
      }
    });
  }
}
