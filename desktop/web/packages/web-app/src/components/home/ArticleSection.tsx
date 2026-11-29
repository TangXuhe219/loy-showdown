/**
 * 首页文章专区（2026-11-22 首页 IA 重排 v2 拍板落码）。
 *
 * 形态（样稿 home-layout-preview.html 屏①）：去掉大标题，只留小标签「文章」+
 * 「我要发帖」按钮 + 「查看全部 ›」；正文 = 横滑文章卡（分类/标签胶囊 + 标题 + 摘要 +
 * 作者 · 阅读数），与页面其他区块共用右边界（宽屏对齐规则）。
 *
 * 卡片坑（样稿自查结论）：横滑卡必须 `flex:0 0 Xpx + min-width:0`，只设 basis 会超宽。
 *
 * 2026-11-25 恢复自动轮播：11-22 IA 重排把原 ArticleAutoCarousel 换成静态横滑后，
 * 「文章条自己不动」被当成缺陷报回（用户口径：文章应自动滚动）。本次只补行为、
 * 不改样稿视觉（用户拍板：不加指示点、不要滚条，保持简洁）：ARTICLE_DWELL_MS 前进一张、
 * 悬停/触摸/滚轮暂停、停手 5s 恢复、宽屏未溢出不播、reduced-motion 停用。
 * 定时/暂停逻辑与旧轮播共用 useAutoScrollStrip（单一实现，L1-016）。
 */
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius, typography } from '@loyshowdown/shared-ui';
import { useAutoScrollStrip } from '../../hooks/useAutoScrollStrip';
import type { Article } from '../../api/articles';

/**
 * 每张卡停留时长。参考端旧值 3s 偏快：本卡是「标签 + 两行标题 + 两行摘要 + 作者·阅读数」，
 * 中文约 40~60 字，3s 只够扫标题；5s 可读完标题并扫过摘要，6 张一轮 30s。
 * 2026-11-25 用户问「时间是否合适」后由 3s 调为 5s（只改这一个常量）。
 */
const ARTICLE_DWELL_MS = 5000;

/** 分类 → 中文标签（guide=攻略 / column=专栏；空/未知不渲染胶囊） */
function categoryLabelOf(category: string | null | undefined): string | null {
  if (category === 'guide') return '攻略';
  if (category === 'column') return '专栏';
  return null;
}

export function ArticleSection({ articles, loading }: { articles: Article[]; loading: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // 自动轮播按已渲染卡数计（loading / 空态只有一张占位，不会溢出 ⇒ 自动不启用）
  const { stripRef, interactionProps } = useAutoScrollStrip({
    itemCount: loading ? 0 : articles.length,
    intervalMs: ARTICLE_DWELL_MS,
  });

  return (
    <section data-testid="home_articles" style={{ marginTop: spacing.md }}>
      {/* 2026-11-24 纵向收紧：区块间隔 20→12（品牌行自带下边距，此处只留视觉分组缝） */}
      {/* 小标签 + 动作行（去大标题，2026-11-22 拍板） */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
        <span style={{ ...typography.body, fontWeight: 700, color: colors.text }}>{t('home_articles_label')}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
          <button
            type="button"
            data-testid="home_articles_post"
            onClick={() => navigate('/articles/editor')}
            style={{
              padding: '5px 12px',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.borderStrong}`,
              background: colors.surface,
              color: colors.text,
              ...typography.caption,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {t('home_articles_post')}
          </button>
          <Link to="/articles" data-testid="home_articles_view_all" style={{ ...typography.caption, color: colors.primary, textDecoration: 'none' }}>
            {t('home_articles_view_all')}
          </Link>
        </div>
      </div>
      {/* 横滑文章卡（自动轮播：悬停/触摸/滚轮暂停，见 useAutoScrollStrip）
       * 2026-11-25 用户口径：不加指示点、不要滚条 —— 滚条由 .loy-scrollbar-none 隐藏 */}
      <div
        ref={stripRef}
        {...interactionProps}
        className="loy-scrollbar-none"
        data-testid="home_articles_row"
        style={{
          display: 'flex',
          gap: spacing.md,
          overflowX: 'auto',
          paddingTop: spacing.md,
          paddingBottom: spacing.xs,
        }}
      >
        {loading ? (
          <div style={{ ...typography.caption, color: colors.textTertiary, padding: spacing.lg }}>{t('loading')}</div>
        ) : articles.length === 0 ? (
          <div data-testid="home_articles_empty" style={{ ...typography.caption, color: colors.textTertiary, padding: spacing.lg }}>
            {t('home_articles_empty')}
          </div>
        ) : (
          articles.map((a) => {
            const pills = [categoryLabelOf(a.category), ...(a.tags ?? [])].filter((x): x is string => Boolean(x));
            return (
              <Link
                key={a.id}
                to={`/articles/${a.id}`}
                data-testid="home_article_card"
                style={{
                  /* ★坑（样稿自查）：横滑卡必须 flex:0 0 固定宽 + min-width:0，只设 basis 会超宽 */
                  flex: '0 0 232px',
                  minWidth: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: spacing.md,
                  borderRadius: borderRadius.r14,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  textDecoration: 'none',
                  boxSizing: 'border-box',
                }}
              >
                {pills.length > 0 && (
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {pills.map((p) => (
                      <span
                        key={p}
                        style={{
                          padding: '1px 8px',
                          borderRadius: borderRadius.round,
                          background: colors.surfaceSecondaryStrong,
                          ...typography.caption,
                          fontSize: 10,
                          color: colors.textSecondary,
                        }}
                      >
                        {p}
                      </span>
                    ))}
                  </div>
                )}
                <div
                  style={{
                    ...typography.body,
                    fontWeight: 600,
                    color: colors.text,
                    display: '-webkit-box',
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden',
                  }}
                >
                  {a.title}
                </div>
                {a.summary && (
                  <div
                    style={{
                      ...typography.caption,
                      color: colors.textSecondary,
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                      flex: 1,
                    }}
                  >
                    {a.summary}
                  </div>
                )}
                <div style={{ ...typography.caption, fontSize: 11, color: colors.textTertiary }}>
                  {t('home_article_meta', { author: a.author_name, views: a.view_count })}
                </div>
              </Link>
            );
          })
        )}
      </div>
    </section>
  );
}
