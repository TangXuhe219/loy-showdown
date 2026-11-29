/**
 * 首页「最新攻略」自动轮播（对齐 Flutter widgets/article_carousel.dart 语义，2026-09-10 BV）：
 * - 轮播项 = 热门文章（≤6，对齐 _maxArticles）+ 末尾广告卡，循环播放
 * - 文章页 3s 切换；广告页 31s 兜底（对齐 AdCard.duration）
 * - 悬停 / 手动滚动（滚轮·触摸）暂停，停止交互 5s 后恢复（对齐 _resumeDelay）
 * - 底部指示点：当前页品牌色加长（对齐 _buildIndicator 16/6 圆点）
 * - 广告为本地占位数据（参考端 ad_provider.dart 本身即占位「广告位招租（doge）」），不引依赖
 *
 * 消费方：HomePage 最新攻略区。卡片视觉沿用本页既有横滚卡（v1 简化版差异，
 * 裁决区 §二#8 待追认：主控若裁维持 v1 纯静态横滚则本组件可整体回退）。
 *
 * 2026-11-25：定时/暂停/索引同步改由 useAutoScrollStrip 单点提供（与首页
 * ArticleSection 共用），本组件只剩视觉与广告卡停留时长配置。
 */
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, tint, borderRadius } from '@loyshowdown/shared-ui';
import { useAutoScrollStrip } from '../../hooks/useAutoScrollStrip';
import type { Article } from '../../api/articles';

/** 文章自动切换间隔（对齐 _articleInterval = 3s） */
const ARTICLE_INTERVAL_MS = 3000;
/** 广告停留兜底时长（对齐 AdCard.duration = 31s） */
const AD_DURATION_MS = 31000;
/** 最多参与轮播的文章数（对齐 _maxArticles = 6） */
const MAX_ARTICLES = 6;

type CarouselItem = { kind: 'article'; article: Article } | { kind: 'ad' };

/** 组装轮播项：文章截断到 MAX_ARTICLES，广告固定追加末尾（对齐参考端「文章…→广告→回文章1」顺序） */
function buildItems(articles: Article[]): CarouselItem[] {
  const items: CarouselItem[] = articles.slice(0, MAX_ARTICLES).map((article) => ({ kind: 'article', article }));
  if (items.length > 0) items.push({ kind: 'ad' });
  return items;
}

export function ArticleAutoCarousel({ articles }: { articles: Article[] }) {
  const { t } = useTranslation();
  const items = buildItems(articles);
  // 文章页 3s / 广告页 31s；悬停暂停、停手 5s 恢复、宽屏未溢出不播（hook 内统一）
  const { stripRef, activeIndex: page, goTo, pauseNow, resumeSoon, interactionProps } = useAutoScrollStrip({
    itemCount: items.length,
    delayForIndex: (i) => (items[i]?.kind === 'ad' ? AD_DURATION_MS : ARTICLE_INTERVAL_MS),
  });

  if (items.length === 0) return null;

  return (
    <div data-testid="articles_carousel">
      <div
        ref={stripRef}
        {...interactionProps}
        data-testid="articles_carousel_strip"
        style={{ position: 'relative', display: 'flex', gap: spacing.md, overflowX: 'auto', paddingBottom: spacing.sm, scrollSnapType: 'x mandatory' }}
      >
        {items.map((item) =>
          item.kind === 'article' ? (
            <Link
              key={item.article.id}
              to={`/articles/${item.article.id}`}
              style={{ textDecoration: 'none', flexShrink: 0, width: 260, scrollSnapAlign: 'start' }}
            >
              <HarmonyCard style={{ height: '100%', padding: '16px', boxSizing: 'border-box' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 8 }}>
                  <span style={{ ...typography.body, fontWeight: 600, color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {item.article.title}
                  </span>
                  {item.article.category && (
                    <span style={{ fontSize: 10, color: colors.primary, background: colors.primarySoft, borderRadius: borderRadius.round, padding: '1px 6px', flexShrink: 0 }}>
                      {item.article.category === 'guide' ? t('home_article_guide') : item.article.category === 'column' ? t('home_article_column') : item.article.category}
                    </span>
                  )}
                </div>
                <div
                  style={{
                    ...typography.caption,
                    color: colors.textSecondary,
                    lineHeight: 1.6,
                    display: '-webkit-box',
                    WebkitLineClamp: 3,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden',
                    marginBottom: 10,
                  }}
                >
                  {item.article.summary || t('home_article_no_summary')}
                </div>
                <div style={{ fontSize: 11, color: colors.textTertiary }}>
                  {item.article.author_name} · 👍 {item.article.like_count} · 👁 {item.article.view_count}
                </div>
              </HarmonyCard>
            </Link>
          ) : (
            /* 广告卡：品牌色浅渐变 + 「广告」角标与文章卡视觉区分（对齐 _AdCarouselCard 渐变语义）；
             * 占位文案与参考端 ad_provider.dart 占位一致，服务端广告接入后替换 */
            <div
              key="ad"
              data-testid="articles_ad_card"
              style={{
                flexShrink: 0,
                width: 260,
                minHeight: 148,
                boxSizing: 'border-box',
                borderRadius: borderRadius.lg,
                padding: 16,
                border: `1px solid ${tint(colors.primary, 7)}`,
                background: `linear-gradient(135deg, ${tint(colors.primary, 8)}, ${tint(colors.primary, 3)})`,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                scrollSnapAlign: 'start',
              }}
            >
              <span
                style={{
                  alignSelf: 'flex-start',
                  fontSize: 10,
                  color: colors.primary,
                  background: tint(colors.primary, 8),
                  border: `1px solid ${tint(colors.primary, 6)}`,
                  borderRadius: borderRadius.sm,
                  padding: '1px 6px',
                  fontWeight: 600,
                }}
              >
                {t('home_ad_badge')}
              </span>
              <span style={{ ...typography.body, fontWeight: 700, color: colors.text }}>{t('home_ad_placeholder_title')}</span>
            </div>
          ),
        )}
      </div>
      {/* 底部指示点（当前页品牌色加长；点击跳页并按参考端语义 5s 后恢复自动播放） */}
      <div style={{ display: 'flex', gap: 6, justifyContent: 'center', marginTop: spacing.xs }}>
        {items.map((item, i) => (
          <button
            key={item.kind === 'ad' ? 'ad' : item.article.id}
            data-testid={`articles_dot_${i}`}
            aria-label={item.kind === 'ad' ? t('home_ad_badge') : item.article.title}
            onClick={() => {
              pauseNow();
              goTo(i);
              resumeSoon();
            }}
            style={{
              width: i === page ? 16 : 6,
              height: 6,
              padding: 0,
              border: 'none',
              borderRadius: borderRadius.round,
              cursor: 'pointer',
              background: i === page ? colors.primary : colors.borderStrong,
              transition: 'width 0.2s, background 0.2s',
            }}
          />
        ))}
      </div>
    </div>
  );
}
