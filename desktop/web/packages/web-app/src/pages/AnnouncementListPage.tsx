/**
 * 更新公告列表页（对齐 Flutter lib/pages/announcement_list_page.dart，Web 平台适配版）
 *
 * 实际实现效果：
 * - 展示服务端全部已发布公告（GET /announcements，公开端，无需登录）
 * - 每条公告卡片：级别标签（重要）+ 分类标签（系统/更新/活动/维护）+ 标签 chips + 标题 + 正文 + 发布时间
 * - 标签筛选行（2026-09-28 公告标签化批）：候选集 = 数据中出现的标签并集（词表序），
 *   任一命中即保留，客户端过滤不改动服务端排序；无标签数据时整行不渲染
 * - 正文默认收起（超过 2 行阈值），点击「展开/收起」切换；「查看详情」弹窗全量展示
 * - 服务端无分页 → UI 层客户端切片（每页 20 条 + 「加载更多」），页脚展示总数
 * - 空态（announcement_empty + 副标题）/ 筛选空态 / 错误态（错误信息 + 重试）/ 手动刷新
 *
 * 契约说明：服务端公告为简化模型（category + is_important + tags，无 level/target_type/url），
 * 与 Flutter 版本更新公告富模型不同；标签行按实际契约映射（is_important → 级别、
 * category → 目标分类、tags → 标签 chips + 筛选），排序由服务端保证（is_important DESC + created_at DESC）。
 *
 * ✅ 符合 L1-002（API 经 announcementsApi 收口）、L1-003（UI 仅渲染）、L1-007/008（tokens）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BellOff, RefreshCw } from 'lucide-react';
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import { announcementsApi, type AnnouncementItem } from '../api/announcements';
import { formatDateTime } from '../utils/datetime';
// 分类 chip 单源（ADR-424 抽出，与公告弹窗共用；原本地 CategoryChip 删除防口径分叉）
import { AnnouncementCategoryChip as CategoryChip } from '../components/AnnouncementCategoryChip';

/** 客户端分页大小（对齐 Flutter _kAnnouncementPageSize） */
const PAGE_SIZE = 20;

/** 展开按钮的正文长度启发式阈值（对齐 Flutter：含换行或长度 > 80） */
function shouldShowToggle(content: string): boolean {
  return content.includes('\n') || content.length > 80;
}

/** 时间格式化（统一 `YYYY年MM月DD日 HH:mm`，解析失败原样返回） */
function fmtTime(iso: string): string {
  return formatDateTime(iso);
}

/** 标签受控词表展示顺序（镜像服务端 ANNOUNCEMENT_TAGS；数据里出现的未知值排尾部原样展示） */
const TAG_ORDER = ['update', 'fix', 'balance', 'activity', 'maintenance', 'system'];

/** 标签中文文案（i18n 词表内；未知值兜底原样） */
function tagLabel(tag: string, t: (k: string) => string): string {
  return TAG_ORDER.includes(tag) ? t(`announcement_tag_${tag}`) : tag;
}

/** 标签 chip（描边式，与实底分类 chip 区分；点击行为由筛选行处理，卡片内为纯展示） */
function TagChip({ tag }: { tag: string }) {
  const { t } = useTranslation();
  return (
    <span
      style={{
        fontSize: 11,
        fontWeight: 600,
        padding: '1px 8px',
        borderRadius: borderRadius.r6,
        border: `1px solid ${colors.primary}`,
        color: colors.primary,
      }}
    >
      {tagLabel(tag, t)}
    </span>
  );
}

/** 筛选 chip（实底 = 选中态） */
function FilterChip({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      style={{
        fontSize: 12,
        fontWeight: 600,
        padding: '6px 14px',
        borderRadius: borderRadius.round,
        border: `1px solid ${active ? colors.primary : colors.border}`,
        background: active ? colors.primary : colors.surface,
        color: active ? '#fff' : colors.textSecondary,
        cursor: 'pointer',
      }}
    >
      {label}
    </button>
  );
}

/** 条目化正文行（分段呈现：· 文本独占整行，标签换行置于文本下方并与文本对齐；
 *  2026-09-30 布局修正——标签不再与文本同行固定右侧，避免多标签把正文挤成窄列竖排） */
function AnnouncementItemRow({ content, tags }: { content: string; tags: string[] }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 4 }}>
      <span style={{ color: colors.textTertiary, flexShrink: 0 }}>·</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <span style={{ ...typography.caption, color: colors.textSecondary, lineHeight: 1.5, display: 'block' }}>
          {content}
        </span>
        {tags.length > 0 && (
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
            {tags.map((tag) => (
              <TagChip key={tag} tag={tag} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** 未展开时条目化公告的预览条数（超过则显示展开按钮） */
const ITEM_PREVIEW_COUNT = 4;

/** 单条公告卡片（标签行 + 标题 + 条目化/整段正文 + 底部时间 + 查看详情）。
 *  [filterTag] 非 null = 筛选态：条目化公告只渲染命中条目（跨公告聚合到条目粒度）。 */
function AnnouncementCard({
  item,
  expanded,
  onToggleExpand,
  onViewDetail,
  filterTag,
}: {
  item: AnnouncementItem;
  expanded: boolean;
  onToggleExpand: () => void;
  onViewDetail: () => void;
  filterTag: string | null;
}) {
  const { t } = useTranslation();
  const entries = item.items ?? [];
  const isItemized = entries.length > 0;
  // 筛选态：只显示命中条目（无命中条目的公告在页面层已被过滤掉，不会进到这里）
  const visibleEntries = filterTag != null ? entries.filter((e) => e.tags.includes(filterTag)) : entries;
  const showAllEntries = expanded || filterTag != null;
  const collapsedEntries = showAllEntries ? visibleEntries : visibleEntries.slice(0, ITEM_PREVIEW_COUNT);
  const entryToggleNeeded = filterTag == null && visibleEntries.length > ITEM_PREVIEW_COUNT;
  return (
    <div
      style={{
        background: colors.surface,
        borderRadius: borderRadius.xl,
        border: `1px solid ${colors.border}`,
        padding: '12px 14px',
        marginBottom: spacing.sm,
      }}
    >
      {/* 标签行：级别 + 分类（条目化公告的细粒度标签在条目行内展示，不在头部重复） */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        {item.is_important && (
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              padding: '2px 8px',
              borderRadius: borderRadius.r6,
              background: 'rgba(192, 57, 43, 0.12)',
              color: colors.error,
            }}
          >
            {t('announcement_level_important')}
          </span>
        )}
        <CategoryChip category={item.category} />
        {!isItemized &&
          (item.tags ?? []).map((tag) => <TagChip key={tag} tag={tag} />)}
      </div>

      {/* 标题 */}
      <div style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{item.title}</div>

      {/* 正文：条目化公告逐条渲染；旧形态整段渲染（收起 2 行截断，展开全量） */}
      {isItemized ? (
        <div style={{ marginTop: 2 }}>
          {collapsedEntries.map((entry, i) => (
            <AnnouncementItemRow key={i} content={entry.content} tags={entry.tags} />
          ))}
        </div>
      ) : (
        <p
          style={{
            ...typography.caption,
            color: colors.textSecondary,
            lineHeight: 1.5,
            marginTop: 6,
            marginBottom: 0,
            whiteSpace: 'pre-wrap',
            display: expanded ? 'block' : '-webkit-box',
            WebkitLineClamp: expanded ? undefined : 2,
            WebkitBoxOrient: expanded ? undefined : 'vertical',
            overflow: expanded ? undefined : 'hidden',
          }}
        >
          {item.content}
        </p>
      )}

      {/* 底部行：展开/收起 + 查看详情 + 发布时间 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 8 }}>
        {(isItemized ? entryToggleNeeded : shouldShowToggle(item.content)) && (
          <button
            onClick={onToggleExpand}
            style={{ border: 'none', background: 'none', padding: 0, fontSize: 12, fontWeight: 500, color: colors.primary, cursor: 'pointer' }}
          >
            {expanded ? t('announcement_collapse') : t('announcement_expand')}
          </button>
        )}
        <button
          onClick={onViewDetail}
          style={{ border: 'none', background: 'none', padding: 0, fontSize: 12, color: colors.primary, cursor: 'pointer' }}
        >
          {t('announcement_view_detail')}
        </button>
        <span style={{ marginLeft: 'auto', fontSize: 11, color: colors.textTertiary }}>
          {fmtTime(item.created_at)}
        </span>
      </div>
    </div>
  );
}

/** 更新公告列表页。 */
export default function AnnouncementListPage() {
  const { t } = useTranslation();
  const [items, setItems] = useState<AnnouncementItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [detail, setDetail] = useState<AnnouncementItem | null>(null);
  /** 标签筛选（null = 全部；候选集 = 当前数据里出现过的标签并集，按词表序排列） */
  const [activeTag, setActiveTag] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    setRefreshing(true);
    try {
      const list = await announcementsApi.list();
      setItems(list);
      setVisibleCount(PAGE_SIZE);
    } catch (e) {
      setError(t('announcement_load_failed', { message: (e as Error).message }));
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 数据中实际出现过的标签并集（条目级 ∪ 公告级；词表序优先，未知值按首见序排尾部） */
  const tagUnion = (() => {
    if (!items) return [] as string[];
    const seen: string[] = [];
    const allTags = items.flatMap((i) => [
      ...(i.items ?? []).flatMap((e) => e.tags),
      ...(i.tags ?? []),
    ]);
    for (const tag of TAG_ORDER) {
      if (allTags.includes(tag)) seen.push(tag);
    }
    for (const tag of allTags) {
      if (!TAG_ORDER.includes(tag) && !seen.includes(tag)) seen.push(tag);
    }
    return seen;
  })();

  /** 筛选后的列表（2026-09-29 条目级口径）：条目化公告 = 任一条目命中；旧形态 = 公告级标签命中；
   *  服务端排序保持不变。卡片内只渲染命中条目（见 AnnouncementCard.filterTag）。 */
  const filtered =
    activeTag == null
      ? items
      : items?.filter((i) => {
          const entries = i.items ?? [];
          if (entries.length > 0) return entries.some((e) => e.tags.includes(activeTag));
          return i.tags?.includes(activeTag) ?? false;
        }) ?? null;

  const toggleExpand = (id: string) =>
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const selectTag = (tag: string | null) => {
    setActiveTag(tag);
    setVisibleCount(PAGE_SIZE);
  };

  const loading = items === null && !error;
  const visible = filtered?.slice(0, visibleCount) ?? [];
  const hasMore = (filtered?.length ?? 0) > visibleCount;

  return (
    <div style={{ padding: spacing.xl, maxWidth: 720, margin: '0 auto' }}>
      {/* 标题 + 刷新 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.md }}>
        <h1 style={{ ...typography.h2, color: colors.text, margin: 0 }}>{t('announcement_title')}</h1>
        <button
          onClick={load}
          disabled={refreshing}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '8px 16px',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primarySoft,
            color: colors.primary,
            fontSize: 13,
            fontWeight: 600,
            cursor: refreshing ? 'wait' : 'pointer',
          }}
        >
          <RefreshCw size={14} />
          {t('refresh')}
        </button>
      </div>

      {/* 初始加载 */}
      {loading && <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('loading')}</div>}

      {/* 致命错误：错误信息 + 重试 */}
      {!loading && error && items === null && (
        <div style={{ padding: spacing.xl, textAlign: 'center' }}>
          <div style={{ color: colors.textSecondary, fontSize: 13, marginBottom: spacing.md }}>{error}</div>
          <button
            onClick={load}
            style={{ padding: '8px 18px', borderRadius: borderRadius.round, border: 'none', background: colors.primarySoft, color: colors.primary, fontSize: 13, cursor: 'pointer' }}
          >
            {t('retry')}
          </button>
        </div>
      )}

      {/* 标签筛选行（数据无任何标签时不渲染） */}
      {!loading && tagUnion.length > 0 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: spacing.md }}>
          <FilterChip label={t('announcement_filter_all')} active={activeTag == null} onClick={() => selectTag(null)} />
          {tagUnion.map((tag) => (
            <FilterChip
              key={tag}
              label={tagLabel(tag, t)}
              active={activeTag === tag}
              onClick={() => selectTag(tag)}
            />
          ))}
        </div>
      )}

      {/* 空态 */}
      {!loading && !error && items?.length === 0 && (
        <div style={{ padding: '120px 0 0', textAlign: 'center' }}>
          <BellOff size={56} style={{ color: colors.textTertiary }} />
          <div style={{ ...typography.body, fontWeight: 600, color: colors.textSecondary, marginTop: spacing.md }}>
            {t('announcement_empty')}
          </div>
          <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: 6 }}>
            {t('announcement_empty_subtitle')}
          </div>
        </div>
      )}

      {/* 筛选无命中（有公告但当前标签下为空） */}
      {!loading && !error && items !== null && items.length > 0 && filtered?.length === 0 && (
        <div style={{ padding: '80px 0 0', textAlign: 'center' }}>
          <BellOff size={48} style={{ color: colors.textTertiary }} />
          <div style={{ ...typography.body, fontWeight: 600, color: colors.textSecondary, marginTop: spacing.md }}>
            {t('announcement_filter_empty')}
          </div>
        </div>
      )}

      {/* 列表（客户端切片分页） */}
      {!loading && filtered !== null && filtered.length > 0 && (
        <>
          {error && (
            <div style={{ marginBottom: spacing.sm, fontSize: 12, color: colors.error, textAlign: 'center' }}>{error}</div>
          )}
          {visible.map((item) => (
            <AnnouncementCard
              key={item.id}
              item={item}
              expanded={expandedIds.has(item.id)}
              onToggleExpand={() => toggleExpand(item.id)}
              onViewDetail={() => setDetail(item)}
              filterTag={activeTag}
            />
          ))}
          {/* 分页 footer：加载更多 / 总数 */}
          {hasMore ? (
            <div style={{ textAlign: 'center', padding: `${spacing.md}px 0` }}>
              <button
                onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                style={{ padding: '8px 24px', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.primary, fontSize: 13, cursor: 'pointer' }}
              >
                {t('announcement_load_more')}
              </button>
            </div>
          ) : (
            <div style={{ textAlign: 'center', padding: `${spacing.md}px 0`, fontSize: 12, color: colors.textTertiary }}>
              {t('announcement_footer_count', { count: filtered.length })}
            </div>
          )}
        </>
      )}

      {/* 查看详情弹窗 */}
      {detail && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.45)', /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
            zIndex: 400,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
          }}
          onClick={() => setDetail(null)}
        >
          <div
            style={{
              background: colors.surface,
              borderRadius: borderRadius.xl,
              border: `1px solid ${colors.border}`,
              maxWidth: 560,
              width: '100%',
              maxHeight: '80vh',
              overflow: 'auto',
              padding: 20,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
              {detail.is_important && (
                <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: borderRadius.r6, background: 'rgba(192, 57, 43, 0.12)', color: colors.error }}>
                  {t('announcement_level_important')}
                </span>
              )}
              <CategoryChip category={detail.category} />
              {(detail.items ?? []).length === 0 &&
                (detail.tags ?? []).map((tag) => <TagChip key={tag} tag={tag} />)}
            </div>
            <div style={{ ...typography.h3, color: colors.text, marginBottom: 8 }}>{detail.title}</div>
            <div style={{ fontSize: 11, color: colors.textTertiary, marginBottom: 12 }}>{fmtTime(detail.created_at)}</div>
            {(detail.items ?? []).length > 0 ? (
              <div>
                {(detail.items ?? []).map((entry, i) => (
                  <AnnouncementItemRow key={i} content={entry.content} tags={entry.tags} />
                ))}
              </div>
            ) : (
              <p style={{ ...typography.bodySmall, color: colors.text, lineHeight: 1.6, whiteSpace: 'pre-wrap', margin: 0 }}>
                {detail.content}
              </p>
            )}
            <div style={{ marginTop: 16, textAlign: 'right' }}>
              <button
                onClick={() => setDetail(null)}
                style={{ padding: '8px 18px', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
              >
                {t('close')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
