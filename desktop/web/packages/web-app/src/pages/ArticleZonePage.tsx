/**
 * 文章专区页（对齐 Flutter ArticleZonePage，匿名可浏览全部精灵与形态）
 * - 搜索栏：按标题/摘要搜索（输入即触发 300ms 防抖、回车立即执行；服务端 keyword 筛选）
 * - 手动刷新（Flutter RefreshIndicator 的 Web 等价降级，沿用 AnnouncementListPage 先例）
 * - 分类筛选：全部 / 攻略(guide) / 专栏(column) 横向切换（服务端 category 筛选）
 * - 热门标签：仅无分类筛选时展示（对齐 Flutter kArticleDefaultTags），点击切换 tag 筛选
 * - 文章列表卡：作者头像占位 + 用户名 + 时间 + 分类/草稿徽标 + 标题 + 摘要 + 标签
 *   + 点赞/评论/浏览计数（0 不显示数字）
 * - 加载失败：独立错误态 + 重试（对齐 plaza_error；修复 2026-09-03 静默空态问题）
 * - FAB「写文章」恒显示（编辑器内登录门禁，对齐 Flutter 恒显 FAB）
 *
 * ✅ 符合 L1-003（UI 仅渲染，数据经 articleApi 收口）、L1-007/008（样式取自 shared-ui tokens）
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ThumbsUp, MessageCircle, Eye, FileText, PenLine, RefreshCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, borderRadius } from '@loyshowdown/shared-ui';
import { articleApi, type Article } from '../api/articles';
import AppMessage from '../components/AppMessage';
import { UserAvatar } from '../components/UserAvatar';
import { formatDateTime } from '../utils/datetime';

/** 分类选项（null=全部；对齐 Flutter _FilterSectionStart） */
const CATEGORY_VALUES: Array<{ value: string | null; i18nKey: string }> = [
  { value: null, i18nKey: 'article_category_all' },
  { value: 'guide', i18nKey: 'article_category_guide' },
  { value: 'column', i18nKey: 'article_category_column' },
  { value: 'mechanics', i18nKey: 'article_category_mechanics' },
];

/** 热门标签（对齐 Flutter kArticleDefaultTags，仅无分类筛选时展示） */
const DEFAULT_TAGS = ['新手', 'PVP', 'PVE', '攻略', '杂谈'];

/** 分类标签文案（i18n；mechanics=机制百科，ADR-191 GEO 首批内容域） */
function categoryLabel(cat: string | null, t: (key: string) => string): string {
  if (cat === 'guide') return t('article_category_guide');
  if (cat === 'column') return t('article_category_column');
  if (cat === 'mechanics') return t('article_category_mechanics');
  return '';
}

/** 单张文章卡片（对齐 Flutter ArticleCard：作者行 + 徽标/标题 + 摘要/标签 + 互动计数；作者行可点击跳用户主页） */
function ArticleCard({ article, t }: { article: Article; t: (key: string) => string }) {
  const isDraft = article.is_published === false;
  const tags = article.tags ?? [];
  const navigate = useNavigate();
  /** S20：作者行点击跳用户主页（对齐 Flutter onAuthorTap → openUserProfile；阻断卡片整卡链接） */
  const openAuthor = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    navigate(`/u/${article.author_account_id}`);
  };
  return (
    <div data-testid="article_card">
      <HarmonyCard variant="standard" style={{ padding: '14px 16px' }}>
        <Link to={`/articles/${article.id}`} style={{ textDecoration: 'none' }}>
          {/* 作者行：头像（ADR-049 字段就绪、文章域待服务端回填，当前走首字符占位）+ 用户名 + 时间；
              头像+用户名可点击跳 /u/:id */}
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: 10 }}>
            <span
              role="button"
              tabIndex={0}
              data-testid="article_author"
              onClick={openAuthor}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  navigate(`/u/${article.author_account_id}`);
                }
              }}
              title={article.author_name}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: spacing.sm,
                cursor: 'pointer',
                minWidth: 0,
              }}
            >
              {/* 作者头像（ADR-049：字段就绪，文章域尚未回填 → 当前恒 null 走首字符占位，待服务端补齐自动生效） */}
              <UserAvatar name={article.author_name || '?'} url={article.author_avatar_url} size={30} fontSize={13} />
              <span style={{ fontSize: 12, fontWeight: 500, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {article.author_name}
              </span>
            </span>
            <span style={{ flex: 1 }} />
            <span style={{ fontSize: 11, color: colors.textTertiary }}>{formatDateTime(article.created_at)}</span>
          </div>

          {/* 标题行：分类徽标（可选）+ 草稿徽标 + 标题 */}
          <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, marginBottom: 4 }}>
            {article.category && (
              <span style={{ fontSize: 11, color: colors.primary, background: colors.primarySoft, borderRadius: borderRadius.round, padding: '2px 8px', flexShrink: 0 }}>
                {categoryLabel(article.category, t)}
              </span>
            )}
            {isDraft && (
              <span style={{ fontSize: 11, color: colors.warning, background: colors.surfaceSecondaryStrong, borderRadius: borderRadius.round, padding: '2px 8px', flexShrink: 0 }}>
                {t('common_draft_badge')}
              </span>
            )}
            <span style={{ ...typography.body, fontWeight: 600, color: colors.text, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {article.title}
            </span>
          </div>

          {/* 摘要（可空） */}
          {article.summary && (
            <div
              style={{
                ...typography.caption,
                color: colors.textSecondary,
                marginBottom: 8,
                lineHeight: 1.6,
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
              }}
            >
              {article.summary}
            </div>
          )}

          {/* 标签（服务端 tags 列，2026-09-03 映射落地后展示） */}
          {tags.length > 0 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
              {tags.map((tag) => (
                <span key={tag} style={{ fontSize: 11, color: colors.textSecondary, background: colors.surfaceSecondaryStrong, borderRadius: borderRadius.round, padding: '2px 8px' }}>
                  #{tag}
                </span>
              ))}
            </div>
          )}

          {/* 互动计数（0 不显示数字，对齐 Flutter _InteractionBar） */}
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
            <span style={{ fontSize: 11, color: colors.textTertiary, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <ThumbsUp size={11} /> {article.like_count > 0 ? article.like_count : ''}
            </span>
            <span style={{ fontSize: 11, color: colors.textTertiary, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <MessageCircle size={11} /> {article.comment_count > 0 ? article.comment_count : ''}
            </span>
            <span style={{ fontSize: 11, color: colors.textTertiary, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Eye size={11} /> {article.view_count > 0 ? article.view_count : ''}
            </span>
          </div>
        </Link>
      </HarmonyCard>
    </div>
  );
}

/** 文章专区页 */
export default function ArticleZonePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [inputValue, setInputValue] = useState('');
  const [keyword, setKeyword] = useState<string | null>(null);
  const [category, setCategory] = useState<string | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [articles, setArticles] = useState<Article[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const loadSeq = useRef(0);
  const searchDebounceRef = useRef<number | null>(null);
  /** 搜索框 ref（✕ 清除后保持焦点用） */
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // 卸载时清理搜索防抖定时器
  useEffect(() => {
    return () => {
      if (searchDebounceRef.current != null) window.clearTimeout(searchDebounceRef.current);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const seq = ++loadSeq.current;
    setLoading(true);
    setLoadError(false);
    articleApi
      .listArticles({ sortBy: 'latest', category, tag, keyword, page: 1, pageSize: 50 })
      .then((res) => {
        if (cancelled || seq !== loadSeq.current) return;
        setArticles(res.articles);
      })
      .catch(() => {
        if (cancelled || seq !== loadSeq.current) return;
        // 加载失败独立错误态（不再静默降级为「空态」，2026-09-03 修复）
        setArticles([]);
        setLoadError(true);
      })
      .finally(() => {
        if (!cancelled || seq === loadSeq.current) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [category, keyword, tag, reloadTick]);

  /** 输入即搜：300ms 防抖后应用关键词（对齐 Flutter 输入即触发） */
  const handleSearchDebounced = (value: string) => {
    if (searchDebounceRef.current != null) window.clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = window.setTimeout(() => {
      setKeyword(value.trim() || null);
    }, 300);
  };

  /** 回车立即执行（清掉未触发的防抖） */
  const handleSearchNow = () => {
    if (searchDebounceRef.current != null) window.clearTimeout(searchDebounceRef.current);
    setKeyword(inputValue.trim() || null);
  };

  /** ✕ 清除搜索词（对齐 Flutter suffixIcon=clear：清输入 + 清关键词过滤，并保持输入框焦点） */
  const handleClearSearch = () => {
    if (searchDebounceRef.current != null) window.clearTimeout(searchDebounceRef.current);
    setInputValue('');
    setKeyword(null);
    searchInputRef.current?.focus();
  };

  // 空态口径对齐 article_zone_page.dart:158-173：仅 keyword/tag 算「筛选无结果」；
  // 仅选分类（无结果时）仍走「来写第一篇」引导空态
  const hasFilter = keyword != null || tag != null;

  return (
    <div>
      {/* S20：全局底部临时消息宿主（对齐 Flutter AppMessage；仅文章三页 + 反馈页接入） */}
      <AppMessage />
      {/* 1. 搜索栏 + 手动刷新（输入即搜 300ms 防抖；回车立即执行；刷新对齐 Flutter 下拉刷新语义；
          输入非空时显示 ✕ 后缀清除（对齐 article_zone_page.dart suffixIcon=clear）） */}
      <div style={{ marginBottom: spacing.md, display: 'flex', alignItems: 'center', gap: spacing.sm }}>
        <div style={{ position: 'relative', flex: 1, maxWidth: 480 }}>
          <input
            ref={searchInputRef}
            data-testid="article_search"
            type="search"
            placeholder={t('article_search_placeholder')}
            value={inputValue}
            onChange={(e) => {
              setInputValue(e.target.value);
              handleSearchDebounced(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSearchNow();
            }}
            style={{
              width: '100%',
              padding: '10px 32px 10px 14px',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              fontSize: 13,
              color: colors.text,
              outline: 'none',
            }}
          />
          {inputValue !== '' && (
            <button
              data-testid="article_search_clear"
              type="button"
              aria-label={t('search_clear')}
              title={t('search_clear')}
              onClick={handleClearSearch}
              style={{
                position: 'absolute',
                right: 10,
                top: '50%',
                transform: 'translateY(-50%)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 2,
                border: 'none',
                background: 'transparent',
                color: colors.textTertiary,
                cursor: 'pointer',
                lineHeight: 1,
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>
        <button
          data-testid="article_refresh"
          onClick={() => setReloadTick((x) => x + 1)}
          disabled={loading}
          title={t('refresh')}
          aria-label={t('refresh')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '8px 14px',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primarySoft,
            color: colors.primary,
            fontSize: 13,
            fontWeight: 600,
            cursor: loading ? 'wait' : 'pointer',
            flexShrink: 0,
          }}
        >
          <RefreshCw size={14} />
          {t('refresh')}
        </button>
      </div>

      {/* 2. 分类筛选 + 热门标签（对齐 Flutter _FilterSection：分类切换 / 标签 Wrap） */}
      <div data-testid="article_categories" style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: category == null ? spacing.xs : spacing.md }}>
        {CATEGORY_VALUES.map((opt) => {
          const selected = category === opt.value;
          return (
            <button
              key={opt.i18nKey}
              onClick={() => {
                setCategory(opt.value);
                // 切换分类时清除标签筛选（对齐 Flutter：标签仅在无分类时展示）
                setTag(null);
              }}
              style={{
                padding: '6px 14px',
                borderRadius: borderRadius.round,
                border: 'none',
                fontSize: 12,
                background: selected ? colors.primary : colors.surfaceSecondaryStrong,
                color: selected ? '#FFFFFF' : colors.textSecondary,
                cursor: 'pointer',
              }}
            >
              {t(opt.i18nKey)}
            </button>
          );
        })}
      </div>
      {/* 热门标签（仅无分类筛选时展示，避免与分类重复；对齐 Flutter kArticleDefaultTags） */}
      {category == null && (
        <div data-testid="article_hot_tags" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: spacing.md }}>
          {DEFAULT_TAGS.map((item) => {
            const selected = tag === item;
            return (
              <button
                key={item}
                onClick={() => setTag((cur) => (cur === item ? null : item))}
                style={{
                  padding: '4px 12px',
                  borderRadius: borderRadius.round,
                  border: selected ? `1px solid ${colors.primary}` : 'none',
                  fontSize: 12,
                  background: selected ? colors.primary : colors.surface,
                  color: selected ? '#FFFFFF' : colors.textSecondary,
                  cursor: 'pointer',
                }}
              >
                #{item}
              </button>
            );
          })}
          {tag != null && (
            <span style={{ fontSize: 11, color: colors.primary, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {t('article_tag_indicator', { tag })}
              <button
                onClick={() => setTag(null)}
                aria-label={t('article_clear_filters')}
                style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', color: colors.primary, fontSize: 12 }}
              >
                ✕
              </button>
            </span>
          )}
        </div>
      )}

      {/* 3. 加载 / 错误 / 空 / 列表 */}
      {loading ? (
        <div data-testid="article_loading" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          {t('loading')}
        </div>
      ) : loadError ? (
        <div data-testid="article_error" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          <div style={{ marginBottom: spacing.md }}><RefreshCw size={36} color={colors.textTertiary} /></div>
          <div style={{ ...typography.body, color: colors.textSecondary }}>{t('article_load_failed')}</div>
          <button
            data-testid="article_retry"
            onClick={() => setReloadTick((x) => x + 1)}
            style={{
              marginTop: spacing.md,
              padding: '8px 18px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: '#FFFFFF',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {t('article_retry')}
          </button>
        </div>
      ) : articles.length === 0 ? (
        <div data-testid="article_empty" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          <div style={{ marginBottom: spacing.md }}><FileText size={40} color={colors.textTertiary} /></div>
          <div style={{ ...typography.body, color: colors.textSecondary }}>
            {hasFilter ? t('article_empty_no_match') : t('article_empty_no_published')}
          </div>
          {hasFilter ? (
            <button
              data-testid="article_clear_filters"
            onClick={() => {
              // 清筛选同时取消未触发的搜索防抖，避免旧关键词随后回填
              if (searchDebounceRef.current != null) window.clearTimeout(searchDebounceRef.current);
              setCategory(null);
              setKeyword(null);
              setTag(null);
              setInputValue('');
            }}
              style={{
                marginTop: spacing.md,
                padding: '8px 18px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.primarySoft,
                color: colors.primary,
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('article_clear_filters')}
            </button>
          ) : (
            /* 无筛选空态直达编辑器（对齐 article_zone_page.dart:154-174 EmptyState action「写文章」） */
            <button
              data-testid="article_empty_write"
              onClick={() => navigate('/articles/editor')}
              style={{
                marginTop: spacing.md,
                padding: '8px 18px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.primary,
                color: '#FFFFFF',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('article_edit_title_new')}
            </button>
          )}
        </div>
      ) : (
        <div data-testid="article_list" style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          {articles.map((a) => (
            <ArticleCard key={a.id} article={a} t={t} />
          ))}
        </div>
      )}

      {/* FAB「写文章」恒显示（未登录点击进入编辑器，编辑器内登录门禁引导，对齐 Flutter 恒显 FAB） */}
      <button
        data-testid="article_create_fab"
        // 右下角浮层锚点：供 BackToTopFab 垂直堆叠避让
        data-floating-anchor
        onClick={() => navigate('/articles/editor')}
        title={t('article_editor_title')}
        style={{
          position: 'fixed',
          // 抬到移动端底部导航（84px）之上：固定定位相对视口，不会随 <main> 被顶起
          bottom: `calc(${spacing.xxl}px + var(--loy-bottom-inset, 0px))`,
          right: spacing.xxl,
          width: 52,
          height: 52,
          borderRadius: borderRadius.xxxl,
          border: 'none',
          background: colors.primary,
          color: '#FFFFFF',
          boxShadow: '0 4px 12px rgba(0,0,0,0.15)', /* @theme-fixed: 浮层投影（固定深度，不随主题） */
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          zIndex: 100,
        }}
      >
        <PenLine size={22} />
      </button>
    </div>
  );
}
