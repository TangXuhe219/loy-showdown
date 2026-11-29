/**
 * 阵容广场列表页（对齐 Flutter PlazaLineupListPage，匿名可浏览全部精灵与形态）
 * - 搜索区：按标题搜索精灵名称 / 阵容描述（回车触发）
 * - 标签区：5 个系统标签 + 热门用户标签（Wrap 自动换行，点击筛选，再点清除搜索）
 * - 排序：最新 / 热门 / 常见（segmented control 风格）
 *   「常见」数据源 = `GET /analytics/teams`（实战统计，与工具-数据·阵容榜同源同闸；
 *   ADR-251）。卡片点击 → 「来源阵容」弹层；无公开来源 ⇒ 只出隐私占位卡。
 *   搜索与标签保留但禁用（视觉置灰，对齐 Flutter IgnorePointer + Opacity 0.38）
 * - 列表：阵容卡（标签 + 精灵小头像 + 标签 + 作者投稿 + 点赞/评论/复制计数）
 *   「常见」模式为模板卡（使用数/点赞数/标签/6 精灵 + 查看原阵容）
 * - 空数据 / 加载失败：清空提示；匿名访问（服务端返回空互动）
 *
 * ✅ 符合 L1-003（UI 仅渲染，数据经 socialApi 收口）、L1-007/008（样式取 shared-ui tokens）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Heart, X, Plus } from 'lucide-react';
import { colors, spacing, typography, HarmonyCard, PetAvatar, RandomPetAvatar, ResponsiveCardGrid, getTypeName, borderRadius } from '@loyshowdown/shared-ui';
import { socialApi, petNamesFromSnapshot, type PlazaLineup } from '../api/social';
import { loadPetCatalog, petAvatarUrlByPetName, petHeadUrlByPetNameForm } from '../data/petCatalog';
import { lineupAvatarSlots, type SnapshotAvatarSlot } from '../lib/lineupSnapshotNames';
import { analyticsApi, type SeasonEntry, type TeamCompositionEntry } from '../api/analytics';
import { formatDateTime } from '../utils/datetime';
import { UserAvatar } from '../components/UserAvatar';
import { SourceLineupsModal, SourcePetRow } from '../components/SourceLineupsModal';
import { PageFabStack } from '../components/PageFabStack';
import { deltaToPlainText } from '../utils/deltaToHtml';

/**
 * 列表卡描述摘要：发布时经 mdToDeltaJson 编码为 Delta JSON（TeamEditPage 发布链路），
 * 卡片只取纯文本摘要（2 行截断），Delta JSON 原样裸渲染即乱码（2026-10-27 用户实测）；
 * 非 Delta JSON（旧数据/纯文本）原样展示。对齐详情页 RichDescription 的分支语义。
 */
function descriptionSummary(text: string): string {
  try {
    const parsed = JSON.parse(text) as { ops?: unknown[] };
    if (parsed && Array.isArray(parsed.ops)) return deltaToPlainText(parsed);
  } catch {
    // 非 Delta JSON 按纯文本处理
  }
  return text;
}

/** 系统标签（对齐 Flutter kDefaultTags）；翻译键在 PlazaLineupListPage 组件内消费。
 *  2026-11-21 补「搬运」：与「转载」同义（用户裁定打任一词、筛任一词都要能搜到），
 *  服务端 expand_tag_synonyms 展开为同组 IN 匹配，故两个按钮返回同一集合（同义分面）。 */
const SYSTEM_TAG_KEYS = ['plaza_lineup_tag_balance', 'plaza_lineup_tag_system', 'plaza_lineup_tag_research', 'plaza_lineup_tag_original', 'plaza_lineup_tag_repost', 'plaza_lineup_tag_carry'] as const;
const SYSTEM_TAG_VALUES = ['平衡队', '体系队', '科研', '原创', '转载', '搬运'] as const;
/** 排序方式（common：ADR-251 起数据源 = 实战统计，不再用 formation_templates） */
type SortMode = 'latest' | 'popular' | 'common';
/** 「常见」模式时间范围（对齐 Flutter PlazaCommonTimeRange：season=赛季全量 / 7d=近7天 / 30d=近1个月） */
type CommonTimeRange = 'season' | '7d' | '30d';
const COMMON_TIME_RANGES: CommonTimeRange[] = ['season', '7d', '30d'];

/** 「常见」模式禁用态样式（对齐 Flutter IgnorePointer + Opacity(0.38) HarmonyOS disabled 标准） */
const DISABLED_WRAP_STYLE: React.CSSProperties = { opacity: 0.38, pointerEvents: 'none' };

/**
 * 「常见」模式赛季选择器（#2.6，对齐 Flutter _PlazaSeasonSelector）：
 * 「当前赛季」（null，服务端回退活跃赛季）+ 历史赛季（按开赛时间降序，最新在前）。
 * start_at 为 RFC3339 UTC 文本，字符串比较即时间序；start_at 缺失的行按 id 降序兜底垫底。
 * 数据源复用 GET /analytics/seasons（与 DataHub 共享，不新建端点）；
 * Web 用原生 select 替代 PopupMenuButton（选中项自带高亮，省略 Flutter 圆点标记）。
 */
function SeasonSelector({
  seasons,
  selectedSeasonId,
  onSelected,
  t,
}: {
  seasons: SeasonEntry[];
  selectedSeasonId: number | null;
  onSelected: (id: number | null) => void;
  t: (key: string) => string;
}) {
  const sorted = [...seasons].sort(
    (a, b) => (b.start_at ?? '').localeCompare(a.start_at ?? '') || b.id - a.id,
  );
  return (
    <select
      data-testid="plaza_season_selector"
      value={selectedSeasonId ?? ''}
      onChange={(e) => onSelected(e.target.value === '' ? null : Number(e.target.value))}
      style={{
        padding: '6px 10px',
        borderRadius: borderRadius.round,
        border: `1px solid ${colors.border}`,
        background: colors.surface,
        color: colors.textSecondary,
        fontSize: 12,
        cursor: 'pointer',
        outline: 'none',
      }}
    >
      <option value="">{t('plaza_common_season_current')}</option>
      {sorted.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </select>
  );
}

/**
 * 小头像行（2026-11-01 随机槽补齐）——阵容卡 / 模板卡共用。
 *
 * 随机精灵没有立绘，但有**小头像层级**：主色淡底圆角方 + 小爪子 + 右上属性角标
 * （`RandomPetAvatar`，对齐 Android `PetAvatarRow.AvatarSlot` 随机分支）。
 * 此前两处都只按 `pet_names` 渲染（服务端/快照提取会过滤随机位）⇒ 6 人阵容
 * 在卡面只画得出固定位那几只（用户反馈：随机精灵没有小头像的展示层级）。
 *
 * ✅ L2-011 单一实现（两卡共用）、L1-007（样式取令牌）、UI 3.3（属性走 TypeIcon）
 */
function LineupAvatarRow({
  slots,
  size,
  marginTop,
}: {
  slots: SnapshotAvatarSlot[];
  size: number;
  marginTop: number;
}) {
  const { t } = useTranslation();
  return (
    <div data-testid="lineup_avatar_row" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop }}>
      {slots.slice(0, 6).map((slot, i) => {
        if (slot.kind === 'random') {
          return (
            <RandomPetAvatar
              key={`random-${i}`}
              size={size}
              type={slot.randomType}
              label={slot.randomType ? `${t('showdown_random_pet')}（${getTypeName(t, slot.randomType)}）` : t('showdown_random_pet')}
            />
          );
        }
        // 形态级优先（2026-11-06 修「广场卡面串形态」）：快照带 form_name 时按「名字 + 形态名」
        // 查头像，缺省/未命中才回落名字级 default。此前只走名字级 ⇒ 变体/首领形态被画成
        // 默认形态（实测：卡瓦重·雪山附近的样子→草地绿形态、海枝枝·翠绿纶布→碧蓝珊瑚）。
        // 形态级落空时 petAvatarUrlByPetName 仍给出该名字的 default 头像/立绘，不会空图。
        const head =
          (slot.formName ? petHeadUrlByPetNameForm(slot.name, slot.formName) : null) ??
          petAvatarUrlByPetName(slot.name);
        return head ? (
          <PetAvatar key={`${slot.name}-${i}`} name={slot.name} size={size} src={head} />
        ) : (
          <span
            key={`${slot.name}-${i}`}
            style={{ fontSize: 11, color: colors.textSecondary, background: colors.surfaceSecondaryStrong, borderRadius: borderRadius.round, padding: '3px 10px', whiteSpace: 'nowrap' }}
          >
            {slot.name}
          </span>
        );
      })}
    </div>
  );
}

/** 「常见」阵容卡（ADR-251 D2/D3）：实战统计组成 + 形态级头像 + 使用率；点击弹来源/隐私占位。 */
function CommonLineupCard({
  entry,
  avatarByFormUid,
  onOpen,
}: {
  entry: TeamCompositionEntry;
  avatarByFormUid: Map<string, string> | null;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const petNames = entry.pet_names ?? [];
  const pickRate = typeof entry.pick_rate_player === 'number' ? entry.pick_rate_player : null;
  return (
    <div data-testid="common_lineup_card" style={{ height: '100%' }}>
      <HarmonyCard
        variant="standard"
        onClick={onOpen}
        style={{ padding: '14px 16px', height: '100%', display: 'flex', flexDirection: 'column' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 11, color: colors.primary, background: colors.primarySoft, borderRadius: borderRadius.round, padding: '2px 8px', flexShrink: 0 }}>
            {t('plaza_common_composition_badge')}
          </span>
          <span style={{ flex: 1 }} />
          {pickRate !== null && (
            <span style={{ fontSize: 12, color: colors.textSecondary }}>
              {t('plaza_common_usage_rate', { pct: (pickRate * 100).toFixed(1) })}
            </span>
          )}
        </div>
        <div style={{ marginTop: 10 }}>
          <SourcePetRow formUids={entry.form_uids} petNames={petNames} avatarByFormUid={avatarByFormUid} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 'auto', paddingTop: 10 }}>
          <span style={{ fontSize: 11, color: colors.textTertiary }}>
            {t('plaza_common_usage_count', { count: entry.usage_count })}
          </span>
          <span style={{ flex: 1 }} />
          <span style={{ fontSize: 11, color: entry.has_public_source ? colors.primary : colors.textTertiary }}>
            {entry.has_public_source ? t('plaza_lineup_view_original') : t('plaza_common_no_source')}
          </span>
        </div>
      </HarmonyCard>
    </div>
  );
}

/** 作者头像（32px，对齐 Flutter _AuthorAvatar；实现收敛于共享 UserAvatar，L2-011 禁止复制） */
function AuthorAvatar({ name, avatarUrl }: { name: string; avatarUrl?: string | null }) {
  return <UserAvatar name={name} url={avatarUrl} size={32} fontSize={14} />;
}

/** 单张阵容配置（布局对齐 Flutter SharedLineupCard：作者行/标题/描述+标签/精灵/互动计数） */
function LineupCard({ lineup }: { lineup: PlazaLineup }) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  // 服务端列表不返回聚合字段（2026-08-31 契约对齐），本地兜底提取/空值化，禁止裸访问
  const petNames = useMemo(
    () => petNamesFromSnapshot(lineup.team_snapshot_json ?? null).length > 0
      ? petNamesFromSnapshot(lineup.team_snapshot_json ?? null)
      : (lineup.pet_names ?? []),
    [lineup.team_snapshot_json, lineup.pet_names],
  );
  // 小头像槽位（2026-11-01）：随机位不再被丢弃——按原槽位序展开 members + random_slots；
  // 快照缺省（极旧数据）时退回 pet_names 名单
  const avatarSlots = useMemo<SnapshotAvatarSlot[]>(() => {
    const fromSnapshot = lineupAvatarSlots(lineup.team_snapshot_json ?? null);
    return fromSnapshot.length > 0
      ? fromSnapshot
      : petNames.map((name) => ({ kind: 'member' as const, name }));
  }, [lineup.team_snapshot_json, petNames]);
  const tags = lineup.tags ?? [];
  const authorName = lineup.author_name ?? t('plaza_lineup_default_author');
  // 作者行点击区收窄：仅头像/用户名跳作者主页（对齐 Flutter 2026-08-06 命中区域注释）
  const goAuthor = () => navigate(`/u/${lineup.author_account_id}`);
  return (
    <div data-testid="lineup_card" style={{ height: '100%' }}>
      <HarmonyCard variant="standard" style={{ padding: '14px 16px', height: '100%', display: 'flex', flexDirection: 'column' }}>
        {/* 第 1 行：作者信息（头像 + 用户名 + 相对时间）+ 共鸣魔法（右，对齐 Flutter 第 1 行） */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            role="button"
            tabIndex={0}
            data-testid="lineup_author"
            onClick={goAuthor}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                goAuthor();
              }
            }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', minWidth: 0 }}
          >
            <AuthorAvatar name={authorName} avatarUrl={lineup.author_avatar_url} />
            <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <span style={{ fontSize: 13, fontWeight: 500, color: colors.text, maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {authorName}
              </span>
              <span style={{ fontSize: 11, color: colors.textTertiary, marginTop: 1 }}>{formatDateTime(lineup.created_at)}</span>
            </span>
          </span>
          <span style={{ flex: 1 }} />
          {lineup.resonance_magic_name && (
            <span style={{ fontSize: 11, color: colors.primary, background: colors.primarySoft, borderRadius: borderRadius.round, padding: '2px 8px', flexShrink: 0 }}>
              {lineup.resonance_magic_name}
            </span>
          )}
        </div>

        <Link to={`/lineups/${lineup.id}`} style={{ textDecoration: 'none', display: 'flex', flexDirection: 'column', flex: 1 }}>
          {/* 第 2 行：标题（1 行粗体省略） */}
          <div style={{ ...typography.body, fontWeight: 600, color: colors.text, marginTop: 10, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {lineup.title}
          </div>

          {/* 第 3 行：描述（maxLines 2 省略，对齐 Flutter LineupDescriptionAndTags）+ 标签（# 前缀带底色） */}
          {(lineup.description || tags.length > 0) && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-start', marginTop: 4 }}>
              {lineup.description && (
                <span
                  style={{
                    ...typography.caption,
                    color: colors.textSecondary,
                    lineHeight: 1.5,
                    display: '-webkit-box',
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden',
                    flex: 1,
                    minWidth: 120,
                  }}
                >
                  {descriptionSummary(lineup.description)}
                </span>
              )}
              {tags.map((tag) => (
                <span key={tag} style={{ fontSize: 12, color: colors.primary, background: colors.primarySoft, borderRadius: borderRadius.round, padding: '1px 8px', whiteSpace: 'nowrap' }}>
                  #{tag}
                </span>
              ))}
            </div>
          )}

          {/* 第 4 行：精灵小头像行（对齐 Flutter PetAvatarRow slotSize=36，SharedLineupCard 同位置；
              名字级解析 petAvatarUrlByPetName；素材缺失回退名称 chip。
              2026-09-20 修复：此前此行是纯文字 chips（从未渲染过头像），卡片观感简陋。
              2026-11-01 补齐：随机槽按原槽位渲染「小爪子 + 属性角标」（此前随机位整段丢失） */}
          {avatarSlots.length > 0 && <LineupAvatarRow slots={avatarSlots} size={36} marginTop={8} />}

          {/* 第 5 行：互动计数（对齐 Flutter _InteractionBar：已赞爱心实心高亮 + 计数同色；
              纯展示不可点，点赞交互在详情页；liked_by_me 登录态由服务端回填，匿名/旧响应兜底 undefined 视为未赞；
              计数为 0 不显示数字（对齐 shared_lineup_card.dart count>0 才渲染）；
              ADR-090 网格化：计数行钉卡底，同行等高时对齐互动行） */}
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap', marginTop: 'auto', paddingTop: 8 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, color: colors.textTertiary, whiteSpace: 'nowrap' }}>
              📋 {!!lineup.copy_count && <span>{lineup.copy_count}</span>}
              <span>·</span>
              💬 {!!lineup.comment_count && <span>{lineup.comment_count}</span>}
            </span>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                fontSize: 11,
                whiteSpace: 'nowrap',
                color: lineup.liked_by_me ? colors.primary : colors.textTertiary,
              }}
            >
              <Heart size={12} fill={lineup.liked_by_me ? colors.primary : 'none'} />
              {!!lineup.like_count && <span>{lineup.like_count}</span>}
            </span>
          </div>
        </Link>
      </HarmonyCard>
    </div>
  );
}

/** 阵容广场列表（加载失败提示重试） */
export default function PlazaLineupListPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // 支持外部传入初始关键词（对齐 Flutter `initialQuery`：首页「搜索队伍」跳转带入）
  const [searchParams] = useSearchParams();
  const externalKeyword = searchParams.get('keyword') ?? '';
  const [keyword, setKeyword] = useState(externalKeyword);
  const [inputValue, setInputValue] = useState(externalKeyword);
  /** 搜索框 ref（✕ 清除后保持焦点用） */
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [sortBy, setSortBy] = useState<SortMode>('latest');
  // 「常见」模式时间筛选（#2.5/#2.6，对齐 Flutter PlazaFilter.commonTimeRange/commonSeasonId）
  const [commonTimeRange, setCommonTimeRange] = useState<CommonTimeRange>('season');
  const [commonSeasonId, setCommonSeasonId] = useState<number | null>(null);
  const [seasons, setSeasons] = useState<SeasonEntry[]>([]);
  const [tag, setTag] = useState<string | null>(null);
  const [lineups, setLineups] = useState<PlazaLineup[]>([]);
  /** 「常见」数据源（ADR-251）：与工具-数据·阵容榜同源。
   *  ADR-305 AD-1/AD-2：数据集切换已退役——统一真实对局（`pvp_frames`），自报撤出公开面。 */
  const [commonEntries, setCommonEntries] = useState<TeamCompositionEntry[]>([]);
  /** 被点击的组成（弹出来源/隐私占位）；null = 关闭。 */
  const [sourceEntry, setSourceEntry] = useState<TeamCompositionEntry | null>(null);
  /** form_uid → 头像（图鉴目录构建一次；形态级头像用）。 */
  const [avatarByFormUid, setAvatarByFormUid] = useState<Map<string, string> | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadPetCatalog()
      .then((catalog) => {
        if (cancelled) return;
        const map = new Map<string, string>();
        for (const family of catalog) {
          for (const form of family.forms) {
            if (form.formUid && form.iconUrl) map.set(form.formUid, form.iconUrl);
          }
        }
        setAvatarByFormUid(map);
      })
      .catch(() => {
        /* 目录不可用 → 头像回退名称 chip，不阻断列表 */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const loadSeq = useRef(0);
  const pageRef = useRef(1);

  /** 加载第一页（筛选条件变化时重置；返回请求 Promise 供下拉刷新 await） */
  const loadFirst = (keepCurrent = false) => {
    const seq = ++loadSeq.current;
    if (!keepCurrent) setLoading(true);
    setLoadError(false);
    const req =
      sortBy === 'common'
        ? // 「常见」数据源 = 实战统计（ADR-251，与工具-数据·阵容榜同一端点/窗口/样本闸；
          // ADR-305 AD-1：口径统一为真实对局 pvp_frames）。
          // season 未选历史赛季时 season_id=0 → 服务端回退当前活跃赛季。
          analyticsApi
            .listTeamCompositionGroups(
              commonSeasonId ?? 0,
              commonTimeRange,
              100,
              undefined,
              true,
            )
            .then(({ entries }) => {
              if (seq !== loadSeq.current) return;
              setCommonEntries(entries);
              setHasMore(false);
            })
        : socialApi
            .listLineups({ sortBy, tag, keyword, page: 1, pageSize: 20 })
            .then((res) => {
              if (seq !== loadSeq.current) return;
              setLineups(res);
              setHasMore(res.length >= 20);
              pageRef.current = 1;
            });
    return req
      .catch(() => {
        if (seq !== loadSeq.current) return;
        setLoadError(true);
      })
      .finally(() => {
        if (seq === loadSeq.current) setLoading(false);
      });
  };

  // ── 下拉刷新（1.7，对齐 Flutter RefreshIndicator：滚动容器在顶部时下拉超过阈值触发重新加载，
  //  两种排序模式均支持；触屏手势，桌面端无感）──
  const [refreshing, setRefreshing] = useState(false);
  const [pullY, setPullY] = useState(0);
  const touchStartY = useRef(0);
  const touchAtTop = useRef(false);

  const handleRefresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    loadFirst(true).finally(() => setRefreshing(false));
  };

  /** 向上找最近的可滚动祖先（web-app 滚动在 <main> overflow 非 window） */
  const scrollParentOf = (el: EventTarget | null): HTMLElement | null => {
    let cur = el instanceof HTMLElement ? el.parentElement : null;
    while (cur) {
      const oy = window.getComputedStyle(cur).overflowY;
      if (oy === 'auto' || oy === 'scroll') return cur;
      cur = cur.parentElement;
    }
    return null;
  };

  useEffect(() => {
    loadFirst();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortBy, tag, keyword, commonTimeRange, commonSeasonId]);

  // 赛季列表（「常见」模式进入时拉取一次；失败静默隐藏选择器，对齐 Flutter error→SizedBox.shrink）
  useEffect(() => {
    if (sortBy !== 'common' || seasons.length > 0) return;
    let cancelled = false;
    analyticsApi
      .listSeasons()
      .then((list) => {
        if (!cancelled) setSeasons(list);
      })
      .catch(() => {
        /* 选择器隐藏，不阻断列表 */
      });
    return () => {
      cancelled = true;
    };
  }, [sortBy, seasons.length]);

  // 滚动近底自动加载（对齐 Flutter 列表页滚动预加载语义，announcement_list_page.dart:52 距底 200px 阈值；
  // 「常见」模式无分页不触发）。滚动容器在 <main>，挂载后向上找最近可滚动祖先。
  const loadingMoreBusyRef = useRef(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  /** 加载更多（分页追加；「常见」为一次性模板列表，无分页） */
  const loadMore = () => {
    if (sortBy === 'common' || loadingMore || !hasMore) return;
    loadingMoreBusyRef.current = true;
    setLoadingMore(true);
    socialApi
      .listLineups({ sortBy, tag, keyword, page: pageRef.current + 1, pageSize: 20 })
      .then((res) => {
        setLineups((prev) => {
          const seen = new Set(prev.map((l) => l.id));
          return [...prev, ...res.filter((l) => !seen.has(l.id))];
        });
        setHasMore(res.length >= 20);
        pageRef.current += 1;
      })
      .catch(() => setHasMore(false))
      .finally(() => {
        loadingMoreBusyRef.current = false;
        setLoadingMore(false);
      });
  };

  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;
  useEffect(() => {
    let cur = rootRef.current?.parentElement;
    while (cur) {
      const oy = window.getComputedStyle(cur).overflowY;
      if (oy === 'auto' || oy === 'scroll') break;
      cur = cur.parentElement;
    }
    const scroller = cur;
    if (!scroller) return;
    const onScroll = () => {
      if (loadingMoreBusyRef.current) return;
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 200) {
        loadMoreRef.current();
      }
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 搜索回车触发 */
  const handleSearch = () => {
    setKeyword(inputValue.trim());
  };

  /** ✕ 清除搜索词（对齐 Flutter _onClearSearch：清输入 + 清关键词过滤，并保持输入框焦点） */
  const handleClearSearch = () => {
    setInputValue('');
    setKeyword('');
    searchInputRef.current?.focus();
  };

  /** 热门用户标签（本地聚合：从已加载阵容统计非系统标签频率，取前 6；
   *  服务端 popular tags 端点缺失时的本地近似，对齐 Flutter 热门用户标签区） */
  const hotTags = useMemo(() => {
    const freq = new Map<string, number>();
    for (const l of lineups) {
      for (const t of l.tags ?? []) {
        if (SYSTEM_TAG_VALUES.includes(t as typeof SYSTEM_TAG_VALUES[number])) continue;
        freq.set(t, (freq.get(t) ?? 0) + 1);
      }
    }
    return [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([t]) => t);
  }, [lineups]);

  /** 标签点击：同标签再点清除（对齐 Flutter） */
  const handleTagClick = (t: string) => {
    setTag((cur) => (cur === t ? null : t));
  };

  return (
    <div
      ref={rootRef}
      onTouchStart={(e) => {
        const sp = scrollParentOf(e.target);
        touchAtTop.current = !sp || sp.scrollTop <= 0;
        touchStartY.current = e.touches[0].clientY;
      }}
      onTouchMove={(e) => {
        if (!touchAtTop.current || refreshing) return;
        const dy = e.touches[0].clientY - touchStartY.current;
        setPullY(dy > 0 ? Math.min(72, dy * 0.45) : 0);
      }}
      onTouchEnd={() => {
        if (pullY >= 48) handleRefresh();
        setPullY(0);
      }}
    >
      {/* 下拉刷新指示区（对齐 Flutter RefreshIndicator 转圈位） */}
      {refreshing ? (
        <div data-testid="plaza_refreshing" style={{ textAlign: 'center', padding: '8px 0', fontSize: 12, color: colors.textTertiary }}>
          {t('plaza_lineup_loading')}
        </div>
      ) : pullY > 0 ? (
        <div style={{ textAlign: 'center', padding: '8px 0', fontSize: 12, color: colors.textTertiary, height: 32 }}>
          {pullY >= 48 ? t('plaza_lineup_release_hint') : t('plaza_lineup_pull_hint')}
        </div>
      ) : null}

      {/* 搜索框（对齐 Flutter _buildSearchBar，回车触发；「常见」模式保留但禁用，避免高度抖动；
          有关键词时显示 ✕ 后缀清除（对齐 suffixIcon=close / _onClearSearch）） */}
      <div style={{ marginBottom: spacing.md, ...(sortBy === 'common' ? DISABLED_WRAP_STYLE : null) }}>
        <div style={{ position: 'relative', width: '100%', maxWidth: 480 }}>
          <input
            ref={searchInputRef}
            data-testid="plaza_search"
            type="search"
            placeholder={sortBy === 'common' ? t('plaza_lineup_search_disabled_hint') : t('plaza_lineup_search_hint')}
            disabled={sortBy === 'common'}
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSearch();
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
          {keyword !== '' && (
            <button
              data-testid="plaza_search_clear"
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
      </div>

      {/* 时间筛选栏（#2.5，仅「常见」模式显示，对齐 Flutter _buildCommonTimeFilterBar：标签+三段式+赛季选择器） */}
      {sortBy === 'common' && (
        <div data-testid="plaza_common_time_filter" style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap', marginBottom: spacing.md }}>
          <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('plaza_common_time_range')}</span>
          <div style={{ display: 'flex', gap: 2, padding: 3, borderRadius: borderRadius.r10, background: colors.surfaceSecondaryStrong }}>
            {COMMON_TIME_RANGES.map((r) => (
              <button
                key={r}
                data-testid={`plaza_common_time_${r}`}
                onClick={() => setCommonTimeRange(r)}
                style={{
                  padding: '6px 12px',
                  border: 'none',
                  borderRadius: borderRadius.md,
                  background: commonTimeRange === r ? colors.surface : 'transparent',
                  color: commonTimeRange === r ? colors.primary : colors.textSecondary,
                  fontSize: 12,
                  fontWeight: commonTimeRange === r ? 600 : 400,
                  cursor: 'pointer',
                }}
              >
                {r === 'season' ? t('plaza_common_time_season') : r === '7d' ? t('plaza_common_time_7d') : t('plaza_common_time_30d')}
              </button>
            ))}
          </div>
          {/* 赛季选择器（仅赛季模式显示；赛季列表为空/加载失败时隐藏，对齐 Flutter error→shrink） */}
          {commonTimeRange === 'season' && seasons.length > 0 && (
            <SeasonSelector seasons={seasons} selectedSeasonId={commonSeasonId} onSelected={setCommonSeasonId} t={t} />
          )}
          {/* ADR-305 AD-2：数据集切换已退役（自报撤出公开面），仅保留口径说明。 */}
          <span style={{ fontSize: 11, color: colors.textTertiary }} data-testid="plaza_common_caliber_note">
            {t('data_hub_dataset_pvp_frames')}
          </span>
        </div>
      )}

      {/* 标签 + 排序行（对齐 Flutter _buildTagAndSortBard；「常见」模式标签禁用、排序始终可用） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap', marginBottom: spacing.md }}>
        <div data-testid="plaza_tags" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', ...(sortBy === 'common' ? DISABLED_WRAP_STYLE : null) }}>
          {SYSTEM_TAG_KEYS.map((key) => {
            const tagValue = SYSTEM_TAG_VALUES[SYSTEM_TAG_KEYS.indexOf(key)];
            const selected = tag === tagValue;
            return (
              <button
                key={key}
                onClick={() => handleTagClick(tagValue)}
                style={{
                  padding: '6px 12px',
                  borderRadius: borderRadius.round,
                  border: 'none',
                  fontSize: 12,
                  background: selected ? colors.primary : colors.surfaceSecondaryStrong,
                  color: selected ? '#FFFFFF' : colors.textSecondary,
                  cursor: 'pointer',
                }}
              >
                {t(key)}
              </button>
            );
          })}
          {/* 热门用户标签（本地聚合 Top 6；未聚合到数据时不展示） */}
          {hotTags.map((t) => {
            const selected = tag === t;
            return (
              <button
                key={t}
                onClick={() => handleTagClick(t)}
                style={{
                  padding: '6px 12px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${selected ? colors.primary : colors.border}`,
                  fontSize: 12,
                  background: selected ? colors.primary : colors.surface,
                  color: selected ? '#FFFFFF' : colors.textSecondary,
                  cursor: 'pointer',
                }}
              >
                {t}
              </button>
            );
          })}
        </div>
        <span style={{ flex: 1 }} />
        {/* 排序（对齐 Flutter SegmentedButton：最新 / 热门 / 常见） */}
        <div data-testid="plaza_sort" style={{ display: 'flex', gap: 2, padding: 3, borderRadius: borderRadius.r10, background: colors.surfaceSecondaryStrong }}>
          {(['latest', 'popular', 'common'] as SortMode[]).map((m) => (
            <button
              key={m}
              onClick={() => setSortBy(m)}
              style={{
                padding: '6px 12px',
                border: 'none',
                borderRadius: borderRadius.md,
                background: sortBy === m ? colors.surface : 'transparent',
                color: sortBy === m ? colors.primary : colors.textSecondary,
                fontSize: 12,
                fontWeight: sortBy === m ? 600 : 400,
                cursor: 'pointer',
              }}
            >
              {m === 'latest' ? t('plaza_lineup_sort_latest') : m === 'popular' ? t('plaza_lineup_sort_popular') : t('plaza_lineup_sort_common')}
            </button>
          ))}
        </div>
      </div>

      {/* 列表 / 空 / 加载 / 错误 */}
      {loading ? (
        <div data-testid="plaza_loading" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          {t('plaza_lineup_loading')}        </div>
      ) : loadError ? (
        <div data-testid="plaza_error" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          <div style={{ fontSize: 38, marginBottom: spacing.md }}>🃏</div>
          <div>{t('plaza_lineup_load_error')}</div>
          <button
            data-testid="plaza_retry"
            onClick={() => loadFirst()}
            style={{
              marginTop: spacing.md,
              padding: '8px 20px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: '#FFFFFF',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {t('plaza_lineup_retry')}
          </button>
        </div>
      ) : sortBy === 'common' ? (
        commonEntries.length === 0 ? (
          <div data-testid="plaza_empty" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
            <div style={{ fontSize: 38, marginBottom: spacing.md }}>📈</div>
            <div style={{ ...typography.body, color: colors.textSecondary }}>{t('plaza_common_empty')}</div>
            <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 4 }}>{t('plaza_common_empty_hint')}</div>
          </div>
        ) : (
          <ResponsiveCardGrid testId="plaza_list">
            {commonEntries.map((entry) => (
              <CommonLineupCard
                key={entry.team_identity}
                entry={entry}
                avatarByFormUid={avatarByFormUid}
                onOpen={() => setSourceEntry(entry)}
              />
            ))}
          </ResponsiveCardGrid>
        )
      ) : lineups.length === 0 ? (
        <div data-testid="plaza_empty" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          <div style={{ fontSize: 38, marginBottom: spacing.md }}>🃏</div>
          <div style={{ ...typography.body, color: colors.textSecondary }}>{t('plaza_lineup_empty')}</div>
          <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 4 }}>{t('plaza_lineup_empty_hint')}</div>
        </div>
      ) : (
        <>
          <ResponsiveCardGrid testId="plaza_list">
            {lineups.map((l) => (
              <LineupCard key={l.id} lineup={l} />
            ))}
          </ResponsiveCardGrid>
          {/* 滚动近底自动加载的底部指示（对齐 Flutter 列表页滚动预加载；无按钮；置于网格外避免占格） */}
          {hasMore && loadingMore && (
            <div data-testid="plaza_load_more" style={{ textAlign: 'center', padding: `${spacing.md}px 0`, fontSize: 12, color: colors.textTertiary }}>
              {t('plaza_lineup_loading')}
            </div>
          )}
        </>
      )}
      {sourceEntry && (
        <SourceLineupsModal
          open
          subtitle={[
            typeof sourceEntry.pick_rate_player === 'number'
              ? t('plaza_common_usage_rate', { pct: (sourceEntry.pick_rate_player * 100).toFixed(1) })
              : null,
            t('plaza_common_usage_count', { count: sourceEntry.usage_count }),
          ]
            .filter(Boolean)
            .join(' · ')}
          sources={sourceEntry.source_lineups ?? []}
          formUids={sourceEntry.form_uids}
          petNames={sourceEntry.pet_names ?? []}
          avatarByFormUid={avatarByFormUid}
          onClose={() => setSourceEntry(null)}
        />
      )}

      {/* 右下角浮球（2026-11-22 用户定稿形态，本批落码）：广场页一颗 + 新建队伍，
          位置与另外两子页完全一致（用户在广场看到别人的阵容后可直接开新队）。 */}
      <PageFabStack
        testIdPrefix="plaza_fab"
        actions={[
          { key: 'new_team', label: t('team_list_create'), icon: <Plus size={19} />, primary: true, onClick: () => navigate('/teams/new') },
        ]}
      />
    </div>
  );
}
