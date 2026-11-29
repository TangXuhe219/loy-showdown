/**
 * 文章详情路由判定（Web / Windows 共用，ADR-191 修订）
 *
 * 实际效果：`/articles/{id}`（单段 id）判为详情页；排除 `/articles/editor`
 * （新建文章）与多段路径（编辑页、评论楼中楼）。
 *
 * 壳层（web App.tsx / desktop App.tsx）用它做两处例外：
 * ① 不弹开发进度公告：详情页是分享链接的落点，也是浏览器型 AI 的入口；全屏遮罩
 *    会让正文在快照里不可读，而 AI 每次会话都是全新的（无 dismiss 记录，必弹）；
 * ② 标签页标题交给 ArticleDetailPage 用文章名写入（壳层不覆盖为「文章详情」）。
 */
export function isArticleDetailPath(pathname: string): boolean {
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length !== 2) return false;
  const [section, articleId] = segments;
  return section === 'articles' && articleId !== 'editor';
}
