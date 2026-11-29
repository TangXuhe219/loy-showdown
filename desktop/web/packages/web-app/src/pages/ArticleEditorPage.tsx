/**
 * 文章编辑器页（P1-3 富文本升级：轻量 Markdown → Quill Delta；2026-09-04 支持编辑既有文章）
 *
 * 双模式（同一路由组件，由 URL 区分）：
 * - 新建：/articles/editor → 空表单，POST /social/articles 创建
 * - 编辑：/articles/:articleId/edit → 详情回填（content_json → Markdown，含行内格式还原），
 *   PUT /social/articles/{id} 保存（仅作者；与新建共用「保存草稿 / 发布」按钮语义）
 *
 * 表单包含：标题、正文（MarkdownEditor：编辑/预览 + 语法工具栏 + 资源插入面板）、分类、摘要、标签、发布。
 * 发布时 content_json = mdToDelta(content)（Quill Delta JSON，详情页 deltaToHtml 同源渲染）；
 * summary：手动输入优先（S5 2026-09-08 对齐 Flutter 摘要字段），留空回退由正文自动生成；
 *   编辑回填原摘要可改。发布成功 toast 附带发布奖励到账（coin_reward.awarded>0，仅新建发布发放）。
 *
 * 服务端契约：POST/PUT /social/articles（title/content_json/summary/tags/is_published/category）
 * ✅ 符合 L1-003（UI 仅渲染）、L1-005（经 articleApi 收口）、L1-007/008（令牌消费）
 */
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, X, CirclePlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, useToast, EmptyState, borderRadius } from '@loyshowdown/shared-ui';
import { articleApi } from '../api/articles';
import { useAuthStore } from '../stores/authStore';
import MarkdownEditor from '../components/MarkdownEditor';
import { mdToDeltaJson } from '../utils/mdToDelta';
import { deltaToPlainText } from '../utils/deltaToHtml';
import { deltaToMarkdown } from '../utils/deltaToMarkdown';
// ADR-048 F-6：内容生产埋点。
import { trackEvent } from '../service/eventTracker';
import { TrackEvents } from '../analytics/trackEvents.generated';

/** 分类选项（对齐 Flutter ArticleCategory.values：guide|column 二选一，编辑器无「全部」空档） */
const CATEGORIES: Array<{ value: string; i18nKey: string }> = [
  { value: 'guide', i18nKey: 'article_category_guide' },
  { value: 'column', i18nKey: 'article_category_column' },
];

/** 快捷标签建议（对齐 Flutter kArticleDefaultTags，标签输入下方 chips 点击即添加） */
const SUGGESTED_TAGS = ['新手', 'PVP', 'PVE', '攻略', '杂谈'];

/** 正文自动生成摘要：由 Delta 提取纯文本取前 120 字符 */
function autoSummary(content: string): string {
  const clean = deltaToPlainText(mdToDeltaJson(content)).replace(/\s+/g, ' ');
  return clean.length > 120 ? clean.slice(0, 120) + '…' : clean;
}

export default function ArticleEditorPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  // 编辑模式：路由 /articles/:articleId/edit 携带 articleId；新建 /articles/editor 无该参数。
  const { articleId: editId } = useParams<{ articleId: string }>();
  const isLoggedIn = useAuthStore((s) => !!s.account);

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [summary, setSummary] = useState('');
  // 分类恒有值（对齐 Flutter article_editor_page.dart:66 默认 guide；guide|column 二选一不可取消，
  // 杜绝 web 发布无分类文章导致列表无徽标/筛选失效）
  const [category, setCategory] = useState<string>('guide');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [publishing, setPublishing] = useState(false);
  // 编辑模式：详情回填 loading（摘要随表单回填，作者可改）
  const [loadingArticle, setLoadingArticle] = useState(false);
  // 编辑模式加载失败兜底（对齐 Flutter article_editor_page.dart:276）：failed=加载失败可重试 / not_found=文章不存在；
  // 不再 toast 后留空白表单（有误编辑覆盖原文风险）
  const [loadErrorKind, setLoadErrorKind] = useState<'failed' | 'not_found' | null>(null);
  // 重试信号（+1 重跑回填 effect）
  const [reloadTick, setReloadTick] = useState(0);

  // 编辑模式回填（GET 详情 → content_json/纯文本 → Markdown 回填表单；对齐 Android loadArticle）；重试经 reloadTick 复调
  useEffect(() => {
    if (!editId) return;
    let cancelled = false;
    setLoadingArticle(true);
    setLoadErrorKind(null);
    articleApi
      .getArticle(editId)
      .then((res) => {
        if (cancelled) return;
        const a = res.article;
        if (!a) {
          setLoadErrorKind('not_found');
          return;
        }
        setTitle(a.title ?? '');
        setCategory(a.category ?? 'guide');
        setTags((res.tags ?? []).length > 0 ? res.tags : (a.tags ?? []));
        // Delta 富文本 → Markdown（行内格式还原）；纯文本老文章 content 即正文原文。
        const md = a.content_json ? deltaToMarkdown(a.content_json) : (a.content ?? '');
        setContent(md);
        setSummary(a.summary ?? '');
      })
      .catch((e) => {
        if (cancelled) return;
        // 404 →「文章不存在」；其余失败 →「加载失败」可重试
        const status = (e as { response?: { status?: number } })?.response?.status;
        setLoadErrorKind(status === 404 ? 'not_found' : 'failed');
      })
      .finally(() => {
        if (!cancelled) setLoadingArticle(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editId, reloadTick]);

  // 未登录拦截
  if (!isLoggedIn) {
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary }}>
        <div style={{ ...typography.body, marginBottom: spacing.md }}>{t('login_required')}</div>
        <button
          onClick={() => navigate('/login')}
          style={{
            padding: '8px 20px',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primary,
            color: '#fff',
            fontSize: 14,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {t('login')}
        </button>
      </div>
    );
  }

  // 编辑模式加载失败兜底（对齐 Flutter article_editor_page.dart:276 EmptyState+重试）：
  // 加载失败可重试；文章不存在（终态）引导回文章列表，均不再留空白表单造成误保存覆盖
  if (editId && loadErrorKind) {
    const isNotFound = loadErrorKind === 'not_found';
    return (
      <div style={{ padding: spacing.xl }}>
        <EmptyState
          icon="🔄"
          title={isNotFound ? t('article_detail_not_found') : t('article_detail_load_failed')}
          actionLabel={isNotFound ? t('article_title') : t('retry')}
          onAction={isNotFound ? () => navigate('/articles') : () => setReloadTick((x) => x + 1)}
        />
      </div>
    );
  }

  const addTag = (raw: string) => {
    const tag = raw.trim();
    if (!tag) return;
    if (tags.includes(tag)) {
      setTagInput('');
      return;
    }
    setTags((prev) => [...prev, tag]);
    setTagInput('');
  };

  const handleAddTag = () => addTag(tagInput);

  const handleRemoveTag = (tag: string) => {
    setTags((prev) => prev.filter((t) => t !== tag));
  };

  /** 发布/保存成功提示文案（对齐 Flutter article_provider.dart:337 整句「发布成功/草稿已保存」+ coinRewardAwarded>0 附带奖励到账；
   *  服务端仅新建发布发放 coin_reward，编辑保存恒为 0 → 维持原提示）。 */
  const publishSuccessMsg = (isPublished: boolean, coinAwarded: number) => {
    const base = isPublished ? t('article_edit_publish_success') : t('article_edit_draft_saved');
    return coinAwarded > 0 ? base + t('article_editor_reward_suffix', { amount: coinAwarded }) : base;
  };

  /** 发布/保存（新建 POST /social/articles；编辑 PUT /social/articles/{id}） */
  const handlePublish = async (isPublished: boolean) => {
    const trimmedTitle = title.trim();
    const trimmedContent = content.trim();

    if (!trimmedTitle) {
      // 校验文案整句键（对齐 Flutter article_editor_page.dart:163：发布「请输入标题」/ 草稿「草稿至少需要标题」，
      // 草稿仅需标题非空，正文可空）
      toast(isPublished ? t('article_edit_err_title_required') : t('article_edit_err_draft_title_required'), 'warning');
      return;
    }
    if (isPublished && !trimmedContent) {
      toast(t('article_edit_err_content_required'), 'warning');
      return;
    }

    setPublishing(true);
    try {
      const params = {
        title: trimmedTitle,
        // P1-3：Markdown → Quill Delta JSON（详情页 deltaToHtml 同源渲染富文本）
        content_json: mdToDeltaJson(trimmedContent),
        // 摘要：手动输入优先，留空回退自动生成（编辑回填原摘要，作者可改，S5）；空正文草稿不生成
        summary: summary.trim() || (trimmedContent ? autoSummary(trimmedContent) : ''),
        tags,
        is_published: isPublished,
        category,
      };
      if (editId) {
        // 编辑：PUT 更新（仅作者），成功后回详情页；编辑不发放奖励（服务端契约）
        await articleApi.updateArticle(editId, params);
        toast(publishSuccessMsg(isPublished, 0), 'success');
        navigate(`/articles/${editId}`);
      } else {
        // 新建：POST 创建，成功后进新文章详情页；响应附带 coin_reward（api 层类型未声明，局部收窄）
        const res = await articleApi.createArticle(params);
        const awarded = (res as { coin_reward?: { awarded?: number } }).coin_reward?.awarded ?? 0;
        // ADR-048 F-6：文章发布成功（内容生产侧指标；编辑保存不计——只有新内容是「生产」）。
        trackEvent(TrackEvents.ARTICLE_PUBLISH);
        toast(publishSuccessMsg(isPublished, awarded), 'success');
        navigate(`/articles/${res.article_id}`);
      }
    } catch {
      toast(t('article_edit_publish_failed'), 'error');
    } finally {
      setPublishing(false);
    }
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '10px 14px',
    borderRadius: borderRadius.lg,
    border: `1px solid ${colors.border}`,
    background: colors.surface,
    fontSize: 14,
    fontFamily: typography.fontFamily,
    color: colors.text,
    outline: 'none',
    boxSizing: 'border-box',
  };

  return (
    <div style={{ maxWidth: 640, margin: '0 auto' }}>
      {/* 顶栏：返回 + 标题 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.lg }}>
        <button
          onClick={() => navigate(-1)}
          style={{
            width: 36,
            height: 36,
            borderRadius: borderRadius.r18,
            border: 'none',
            background: colors.surfaceSecondary,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <ArrowLeft size={18} color={colors.text} />
        </button>
        {/* 页头分支（对齐 article_editor_page.dart:271 isEditing ? 编辑文章 : 写文章） */}
        <span style={{ ...typography.h3, color: colors.text }}>{t(editId ? 'article_edit_title_edit' : 'article_edit_title_new')}</span>
      </div>

      {/* 编辑模式：详情回填加载提示 */}
      {loadingArticle && (
        <div
          style={{
            padding: spacing.md,
            marginBottom: spacing.md,
            background: colors.primarySoft,
            color: colors.primary,
            borderRadius: borderRadius.lg,
            fontSize: 13,
            textAlign: 'center',
          }}
        >
          {t('loading')}
        </div>
      )}

      {/* 标题 */}
      <div style={{ marginBottom: spacing.md }}>
        <label style={{ ...typography.bodySmall, color: colors.textSecondary, display: 'block', marginBottom: 4 }}>
          {t('article_editor_title_label')}
        </label>
        <input
          data-testid="article_title_input"
          type="text"
          placeholder={t('article_editor_title_hint')}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={100}
          style={{ ...inputStyle, fontWeight: 600 }}
        />
      </div>

      {/* 分类选择 */}
      <div style={{ marginBottom: spacing.md }}>
        <label style={{ ...typography.bodySmall, color: colors.textSecondary, display: 'block', marginBottom: 4 }}>
          {t('article_edit_label_category')}
        </label>
        <div style={{ display: 'flex', gap: 6 }}>
          {CATEGORIES.map((opt) => {
            const selected = category === opt.value;
            return (
              <button
                key={opt.value}
                onClick={() => setCategory(opt.value)}
                style={{
                  padding: '6px 16px',
                  borderRadius: borderRadius.round,
                  border: 'none',
                  fontSize: 13,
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
      </div>

      {/* 摘要（可选，S5 对齐 Flutter 摘要字段：留空由正文自动生成） */}
      <div style={{ marginBottom: spacing.md }}>
        <label style={{ ...typography.bodySmall, color: colors.textSecondary, display: 'block', marginBottom: 4 }}>
          {t('article_editor_summary_label')}
        </label>
        <textarea
          data-testid="article_summary_input"
          placeholder={t('article_editor_summary_hint')}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          maxLength={200}
          rows={2}
          style={{ ...inputStyle, resize: 'vertical' }}
        />
      </div>

      {/* 标签输入 */}
      <div style={{ marginBottom: spacing.md }}>
        <label style={{ ...typography.bodySmall, color: colors.textSecondary, display: 'block', marginBottom: 4 }}>
          {t('article_editor_tag_label')}
        </label>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
          {tags.map((tag) => (
            <span
              key={tag}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '3px 10px',
                borderRadius: borderRadius.round,
                background: colors.primarySoft,
                color: colors.primary,
                fontSize: 12,
                fontWeight: 500,
              }}
            >
              {tag}
              <button
                onClick={() => handleRemoveTag(tag)}
                aria-label={t('article_editor_remove_tag_format', { tag })}
                style={{
                  border: 'none',
                  background: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                }}
              >
                <X size={12} color={colors.primary} />
              </button>
            </span>
          ))}
        </div>
        {/* 输入框右侧加号按钮（对齐 article_editor_page.dart:653-677 Row[TextField + IconButton(add_circle_outline)]，
            Enter 提交保留为键盘补充） */}
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
          <input
            data-testid="article_tag_input"
            type="text"
            placeholder={t('article_editor_tag_input_hint')}
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddTag();
              }
            }}
            style={{ ...inputStyle, fontSize: 13, flex: 1, minWidth: 0 }}
          />
          <button
            type="button"
            onClick={handleAddTag}
            aria-label={t('article_edit_add_tag')}
            title={t('article_edit_add_tag')}
            style={{
              border: 'none',
              background: 'none',
              padding: 4,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              flexShrink: 0,
              color: colors.primary,
            }}
          >
            <CirclePlus size={22} />
          </button>
        </div>
        {/* 快捷标签建议 chips（对齐 Flutter kArticleDefaultTags：已添加的不显示，点击即添加） */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
          {SUGGESTED_TAGS.filter((s) => !tags.includes(s)).map((s) => (
            <button
              key={s}
              data-testid="article_tag_suggestion"
              onClick={() => addTag(s)}
              style={{
                padding: '4px 12px',
                borderRadius: borderRadius.round,
                border: 'none',
                fontSize: 12,
                background: colors.surfaceSecondaryStrong,
                color: colors.textSecondary,
                cursor: 'pointer',
              }}
            >
              #{s}
            </button>
          ))}
        </div>
      </div>

      {/* 正文（MarkdownEditor：编辑/预览 + 语法工具栏；P1-3） */}
      <div style={{ marginBottom: spacing.lg }}>
        <label style={{ ...typography.bodySmall, color: colors.textSecondary, display: 'block', marginBottom: 4 }}>
          {t('article_editor_content_label')}
        </label>
        <MarkdownEditor
          value={content}
          onChange={setContent}
          placeholder={t('article_edit_placeholder_content')}
          minHeight={320}
        />
        <div style={{ ...typography.caption, color: colors.textTertiary, textAlign: 'right', marginTop: 4 }}>
          {t('article_editor_char_count_format', { num: content.length })}
        </div>
      </div>

      {/* 底部操作栏（编辑模式回填期间禁用，防止覆盖原文） */}
      <div style={{ display: 'flex', gap: spacing.sm, justifyContent: 'flex-end', paddingBottom: spacing.xxl }}>
        <button
          data-testid="article_save_draft"
          onClick={() => handlePublish(false)}
          disabled={publishing || loadingArticle}
          style={{
            padding: '10px 24px',
            borderRadius: borderRadius.lg,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            fontSize: 14,
            fontWeight: 500,
            color: colors.textSecondary,
            cursor: publishing || loadingArticle ? 'not-allowed' : 'pointer',
            opacity: publishing || loadingArticle ? 0.6 : 1,
          }}
        >
          {publishing || loadingArticle ? '…' : t('article_edit_save_draft')}
        </button>
        <button
          data-testid="article_publish"
          onClick={() => handlePublish(true)}
          disabled={publishing || loadingArticle}
          style={{
            padding: '10px 28px',
            borderRadius: borderRadius.lg,
            border: 'none',
            background: colors.primary,
            fontSize: 14,
            fontWeight: 600,
            color: '#FFFFFF',
            cursor: publishing || loadingArticle ? 'not-allowed' : 'pointer',
            opacity: publishing || loadingArticle ? 0.6 : 1,
          }}
        >
          {publishing || loadingArticle ? '…' : t('article_editor_publish')}
        </button>
      </div>
    </div>
  );
}
