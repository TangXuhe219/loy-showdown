/**
 * 文章详情页 head 运行时补写（互动版 `?spa=1`，ADR-191 修订）
 *
 * 实际效果：SPA 文章页挂载后写：
 * - `document.title` → `{文章标题} · Loy Showdown`；
 * - `<link rel="canonical">` → 公共深链 `{站点}/app/articles/{id}`
 *   （经 buildShareUrl，桌面壳下同样指向 Web 站，不会写出 tauri.localhost）。
 * 卸载时还原 title 与 canonical（自建则移除），其它路由不被污染。
 *
 * 为什么需要：SSR 正文页已有完整 head；互动版是同一内容的另一个 URL（`?spa=1`，
 * 落点是通用 index.html），壳本身没有 canonical——不补就会让搜索引擎与分享卡
 * 把通用壳当成文章页。
 */
import { buildShareUrl } from './shareUrl';

interface ArticleHeadInput {
  id: string;
  title: string;
}

export function applyArticleHead({ id, title }: ArticleHeadInput): () => void {
  const prevTitle = document.title;
  document.title = `${title} · Loy Showdown`;

  const existing = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  const prevHref = existing?.getAttribute('href') ?? null;
  const link = existing ?? document.createElement('link');
  if (!existing) {
    link.rel = 'canonical';
    document.head.appendChild(link);
  }
  link.setAttribute('href', buildShareUrl(`/articles/${id}`));

  return () => {
    document.title = prevTitle;
    if (existing) {
      if (prevHref === null) existing.removeAttribute('href');
      else existing.setAttribute('href', prevHref);
    } else {
      link.remove();
    }
  };
}
