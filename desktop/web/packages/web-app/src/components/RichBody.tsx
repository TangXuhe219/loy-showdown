/**
 * 富文本正文容器（dangerouslySetInnerHTML + 水合的安全替代，2026-11-24 新增）。
 *
 * 背景（用户 2026-11-24 反馈）：阵容广场详情里点「展开/收起全部配置」（父级 state 变化），
 * 上方描述里的来源视频「跳出来原链接，然后又重新解析成标题」。
 * 浏览器实测根因：正文用 `dangerouslySetInnerHTML` 由 React 托管时，**父级任何重渲染**
 * 都会让 React 重写一次容器 innerHTML（即使 HTML 字符串完全相同，实测 innerHTML setter 被调 1 次）
 * ⇒ `<a>` 节点被重建 ⇒ `data-link-preview` 哨兵丢失 ⇒ B 站标题水合从头再来
 * （先渲染原始 URL → 异步取标题再替换 = 肉眼可见的闪烁）。game embed 卡片同理。
 *
 * 修法：容器在 VDOM 中**恒为空**（React 不托管内部 DOM），HTML 由 effect 按 `html` 变化注入一次；
 * 水合（game embed / B 站标题）在容器内跑，父级重渲染不再触碰内部节点。
 * 消费方：阵容广场详情（PlazaLineupDetailPage）与文章详情（ArticleDetailPage）——单一实现（L2-011）。
 *
 * ✅ 符合 L1-003（只渲染）、L1-016（一处实现两处复用）
 */
import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { hydrateRichContent, type EmbedNavigate } from '../utils/articleGameEmbed';

export interface RichBodyProps {
  /** 已转义好的正文 HTML（deltaToHtml 产物）；null/空 = 调用方走纯文本分支，不渲染本组件 */
  html: string;
  /** 跳转函数（React Router 稳定引用；内部用 ref 取最新值，不参与 effect 依赖） */
  navigate: EmbedNavigate;
  /** 容器样式（版式由调用方决定） */
  style?: CSSProperties;
  className?: string;
  /** 容器标签（文章详情用 article 保持语义；广场描述用 div） */
  tag?: 'div' | 'article';
  /** 容器 testid（沿用调用方既有 data-testid，走查/测试不回归） */
  testId?: string;
}

export function RichBody({ html, navigate, style, className, tag = 'div', testId }: RichBodyProps): React.ReactElement {
  const bodyRef = useRef<HTMLElement | null>(null);
  // navigate 走 ref：父级重渲染时即使传入新引用也不重写 DOM
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  useEffect(() => {
    const root = bodyRef.current;
    if (!root || !html) return;
    // 仅当正文 HTML 变化时注入一次（React 不管内部 DOM，重渲染不触发本 effect）
    root.innerHTML = html;
    const hydrate = () => hydrateRichContent(root, navigateRef.current);
    hydrate();
    // 兜底：水合自身或异步内容（图片/标题）引起的 DOM 变化再次幂等水合
    const observer = new MutationObserver(() => hydrate());
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [html]);

  const Tag = tag;
  return <Tag ref={bodyRef as never} data-testid={testId} className={className ?? 'article-content'} style={style} />;
}
