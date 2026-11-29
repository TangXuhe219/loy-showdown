/**
 * 排行榜页（对齐 Flutter LeaderboardPage，服务端数据源）
 *
 * - 顶部胜率卡片：总场次 / 胜 / 负 / 胜率（本地对局记录统计，与「对局记录」同源，
 *   对齐 Flutter _battleStatsOf：对局结束后再进本页即刷新；BM#13 服务端口径待追认）
 * - 玩家排名列表：排名 + 昵称 + 评分 + 场次/胜率（GET /leaderboard 分页加载）
 * - 前 3 名金银铜色高亮徽章；我的排名行品牌色高亮
 *   未上榜且不在当前页时底部固定「我的排名」行（对齐 Flutter 语义）
 * - A5：我的排名不在已加载页时逐页自动补数据（上限 20 页，对齐 _maxAutoLoadPages），
 *   命中后 scrollIntoView 垂直居中（对齐 _centerMyRow）；每次数据周期（刷新/重试）重执行
 * - 空态『排行榜尚未生成，每日 4:00 更新』；错误 + 重试
 *
 * 数据源：analyticsApi.getLeaderboard / getMyRank（需登录，匿名 401 由拦截器跳登录）
 * ✅ 符合 L1-003（UI 仅渲染，数据存储 analyticsApi 收口） */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import { colors, spacing, tint, typography, HarmonyCard, borderRadius } from '@loyshowdown/shared-ui';
import { analyticsApi, type LeaderboardEntry, type MyRankResponse } from '../api/analytics';
import { loadBattleRecords } from '../data/battleRecordStore';
import { UserAvatar } from '../components/UserAvatar';

/** 奖牌语义色（金/银/铜，对齐 Flutter _medalColors） */
const MEDAL = ['#F5B942', '#A8B4C4', '#CD8B5C'];
/** 每页条数（对齐服务端默认 page_size） */
const PAGE_SIZE = 20;
/** A5：自动补页上限（对齐 Flutter _maxAutoLoadPages = 20） */
const MAX_AUTO_LOAD_PAGES = 20;

/** 胜率卡片统计（与对局记录同源的本地统计） */
interface BattleStats {
  /** 全部记录数（含未判定——历史事实，不因判定失败而隐藏） */
  total: number;
  wins: number;
  losses: number;
  /** 未判定局数（ADR-252：判定失败/中断，**不进胜率分母**） */
  unknown: number;
}

/** 从本地对局记录统计胜率卡数据（ADR-252：胜率只算 0 和）：
 *  total=全部记录数、wins/losses 按 result 统计、unknown=未判定（单独揭示）；
 *  **胜率分母 = wins+losses**，未判定既不进分子也不进分母（用户口径「不然没法统计的会污染池子」）。 */
function battleStatsOf(): BattleStats {
  const records = loadBattleRecords();
  const wins = records.filter((r) => r.result === 'win').length;
  const losses = records.filter((r) => r.result === 'loss').length;
  return {
    total: records.length,
    wins,
    losses,
    unknown: records.length - wins - losses,
  };
}

/** 顶部胜率卡片（数据来自本地对局记录统计；未判定单列揭示，不混进胜率） */
function WinRateCard({ stats }: { stats: BattleStats }) {
  const { t } = useTranslation();
  const { total, wins, losses, unknown } = stats;
  const decided = wins + losses;
  const rate = decided > 0 ? Math.round((wins / decided) * 100) : null;
  return (
    <HarmonyCard style={{ marginBottom: spacing.md }}>
      <div data-testid="win_rate_card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-around', padding: spacing.sm }}>
        <div style={{ textAlign: 'center' }}>
          <div data-testid="win_rate_total" style={{ ...typography.h3, color: colors.text }}>{total}</div>
          <div style={{ fontSize: 12, color: colors.textSecondary }}>{t('leaderboard_stats_total')}</div>
        </div>
        <div style={{ textAlign: 'center' }}>
          <div data-testid="win_rate_wins" style={{ ...typography.h3, color: colors.success }}>{wins}</div>
          <div style={{ fontSize: 12, color: colors.textSecondary }}>{t('leaderboard_stats_wins')}</div>
        </div>
        <div style={{ textAlign: 'center' }}>
          <div data-testid="win_rate_losses" style={{ ...typography.h3, color: colors.error }}>{losses}</div>
          <div style={{ fontSize: 12, color: colors.textSecondary }}>{t('leaderboard_stats_losses')}</div>
        </div>
        <div style={{ textAlign: 'center' }}>
          <div data-testid="win_rate_pct" style={{ ...typography.h3, color: colors.primary }}>
            {rate != null ? `${rate}%` : '--'}
          </div>
          <div style={{ fontSize: 12, color: colors.textSecondary }}>{t('leaderboard_win_rate')}</div>
        </div>
      </div>
      {unknown > 0 && (
        <div
          data-testid="win_rate_unknown_hint"
          style={{ padding: `${spacing.xs}px ${spacing.sm}px ${spacing.sm}px`, fontSize: 11, color: colors.textTertiary, textAlign: 'center' }}
        >
          {t('leaderboard_stats_unknown_hint', { n: unknown, decided })}
        </div>
      )}
    </HarmonyCard>
  );
}

/** 单行排名（对齐 Flutter _RankRow；我的行打 data-me-row 标记供居中定位） */
function RankRow({ entry, isMe }: { entry: LeaderboardEntry; isMe: boolean }) {
  const { t } = useTranslation();
  const isTop3 = entry.rank <= 3;
  return (
    <div
      data-testid="rank_row"
      data-me-row={isMe ? '1' : undefined}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.md,
        padding: '12px 4px',
        borderBottom: `1px solid ${colors.border}`,
        background: isMe ? colors.primarySoft : 'transparent',
        borderRadius: borderRadius.md,
      }}
    >
      {/* 排名徽章：前 3 名金银铜，其余显示数字 */}
      <span
        data-testid="rank_badge"
        style={{
          width: 32,
          height: 32,
          borderRadius: '50%',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 13,
          fontWeight: 700,
          color: isTop3 ? '#fff' : colors.textSecondary,
          background: isTop3 ? MEDAL[entry.rank - 1] : colors.surfaceSecondaryStrong,
          flexShrink: 0,
        }}
      >
        {entry.rank}
      </span>
      {/* 头像：ADR-049 后服务端回传 avatar_url（经 players.account_id → users.avatar_url），有 URL 渲染真实图；
          无 URL（未设置头像的人类玩家 / 无账号的 AI 玩家）回落首字母大写 + 品牌浅底占位
          （对齐 leaderboard_page.dart _LeaderboardAvatar；primary 为 CSS var 禁拼透明度，
          浅底用 primarySoft token 承接 Flutter primary 15% 语义） */}
      <UserAvatar
        name={entry.username}
        url={entry.avatar_url}
        size={36}
        fontSize={14}
      />
      {/* 昵称 + 场次/胜率 */}
      <span style={{ flex: 1 }}>
        <span style={{ display: 'block', ...typography.body, fontWeight: 600, color: colors.text }}>
          {entry.username}
          {entry.is_ai && (
            <span
              data-testid="rank_ai_tag"
              style={{
                display: 'inline-block',
                marginLeft: 6,
                padding: '1px 6px',
                borderRadius: borderRadius.sm,
                background: tint(colors.warning, 15),
                color: colors.warning,
                fontSize: 10,
                fontWeight: 600,
                verticalAlign: 1,
              }}
            >
              {t('leaderboard_ai_tag')}
            </span>
          )}
          {isMe && <span style={{ color: colors.primary, marginLeft: 6, fontSize: 12 }}>（{t('leaderboard_me_tag')}）</span>}
        </span>
        <span data-testid="rank_stats" style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
          {t('leaderboard_matches_format', { matches: entry.wins + entry.losses, rate: Math.round(entry.win_rate * 100) })}
        </span>
      </span>
      {/* 评分 */}
      <span data-testid="rank_score" style={{ fontSize: 13, color: colors.textSecondary, flexShrink: 0 }}>
        <span style={{ fontWeight: 700, color: isTop3 ? MEDAL[entry.rank - 1] : colors.text }}>{entry.rating}</span> {t('leaderboard_rating_label')}
      </span>
    </div>
  );
}

/** 排行榜页 */
export default function LeaderboardPage() {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [myRank, setMyRank] = useState<MyRankResponse | null>(null);
  /** 胜率卡统计（本地对局记录；进页重算 + 手动刷新重算，对齐 Flutter battleListProvider 失效重建语义） */
  const [battleStats, setBattleStats] = useState<BattleStats>(() => battleStatsOf());
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  /** 补页失败标记（对齐 Flutter _ListFooter error 分支：失败展示错误+重试，不静默判「没有更多」） */
  const [loadMoreError, setLoadMoreError] = useState(false);
  const pageRef = useRef(0);
  // A5：镜像 ref 供异步补页循环读取最新值（state 闭包会过期）
  const entriesRef = useRef<LeaderboardEntry[]>([]);
  const hasMoreRef = useRef(true);
  /** A5：本次数据周期已居中（刷新/重试后重置重执行，对齐 Flutter _autoScrollDone） */
  const autoScrollDoneRef = useRef(false);
  /** A5：补页循环进行中守卫（对齐 Flutter _loadingUntilMe） */
  const loadingUntilMeRef = useRef(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  /** A5：我的行滚动到列表垂直中间（对齐 Flutter _centerMyRow 的 ensureVisible(alignment: 0.5)；Web 全量渲染行已挂载，一次定位即可） */
  const scrollMyRowIntoView = () => {
    requestAnimationFrame(() => {
      listRef.current?.querySelector('[data-me-row]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  };

  /** 加载下一页并追加（去重）；供手动「加载更多」与 A5 自动补页共用；返回是否成功（失败供 A5 循环中断） */
  const loadMoreOnce = async (): Promise<boolean> => {
    if (loadingMore || !hasMoreRef.current) return true;
    setLoadingMore(true);
    try {
      const next = await analyticsApi.getLeaderboard({ page: pageRef.current + 1, pageSize: PAGE_SIZE });
      setEntries((prev) => {
        const seen = new Set(prev.map((e) => e.user_id));
        const merged = [...prev, ...next.filter((e) => !seen.has(e.user_id))];
        entriesRef.current = merged;
        return merged;
      });
      const more = next.length >= PAGE_SIZE;
      setHasMore(more);
      hasMoreRef.current = more;
      pageRef.current += 1;
      setLoadMoreError(false);
      return true;
    } catch {
      setLoadMoreError(true);
      return false;
    } finally {
      setLoadingMore(false);
    }
  };

  /** 加载第一页 + 我的排名（并行） */
  const loadFirst = useCallback(async () => {
    setLoading(true);
    setError(null);
    setLoadMoreError(false);
    pageRef.current = 0;
    // A5：新数据周期重新定位我的排名（对齐 Flutter _onRefresh 的 _autoScrollDone = false）
    autoScrollDoneRef.current = false;
    loadingUntilMeRef.current = false;
    try {
      const [list, me] = await Promise.all([
        analyticsApi.getLeaderboard({ page: 1, pageSize: PAGE_SIZE }),
        analyticsApi.getMyRank().catch(() => null), // 我的排名失败不影响列
      ]);
      entriesRef.current = list;
      hasMoreRef.current = list.length >= PAGE_SIZE;
      setEntries(list);
      setMyRank(me);
      setHasMore(list.length >= PAGE_SIZE);
      pageRef.current = 1;
      // A5：我的行已在首屏 → 居中；否则逐页自动补数据直到包含（或没有更多）
      if (me && me.rank != null) {
        if (list.some((e) => e.user_id === me.user_id)) {
          autoScrollDoneRef.current = true;
          scrollMyRowIntoView();
        } else if (list.length >= PAGE_SIZE) {
          void (async () => {
            if (loadingUntilMeRef.current) return;
            loadingUntilMeRef.current = true;
            try {
              let pages = 0;
              while (pages < MAX_AUTO_LOAD_PAGES) {
                pages++;
                if (entriesRef.current.some((e) => e.user_id === me.user_id)) break;
                if (!hasMoreRef.current) break;
                // 失败即中断补页（footer 转错误+重试态，不静默吞掉）
                if (!(await loadMoreOnce())) break;
              }
            } finally {
              loadingUntilMeRef.current = false;
            }
            // 补页完成后兜底触发一次居中（对齐 Flutter _loadUntilMyEntry 尾部）
            if (entriesRef.current.some((e) => e.user_id === me.user_id)) {
              autoScrollDoneRef.current = true;
              scrollMyRowIntoView();
            }
          })();
        }
      }
    } catch {
      setError(t('leaderboard_load_failed'));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t]);

  useEffect(() => {
    loadFirst();
  }, [loadFirst]);

  /** 我的排名是否已在列表中 */
  const myInList = myRank != null && entries.some((e) => e.user_id === myRank.user_id);
  /** 底部固定「我的排名」行（未上榜或不在当前页时显示） */
  const showMyFooter = myRank != null && !myInList && entries.length > 0;

  if (loading) {
    return (
      <div style={{ padding: spacing.xl }}>
        <h1 style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>{t('leaderboard_title')}</h1>
        <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('loading')}</div>
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.xl }}>
      {/* 标题 + 手动刷新（对齐 Flutter leaderboard_page.dart:287 RefreshIndicator 下拉语义，web 先例=ArticleZonePage RefreshCw 降级按钮；
          loadFirst 本身重置首页并重定位我的排名） */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, marginBottom: spacing.lg }}>
        <h1 data-testid="leaderboard_title" style={{ ...typography.h2, color: colors.text }}>
          {t('leaderboard_title')}
        </h1>
        <button
          data-testid="leaderboard_refresh"
          onClick={() => {
            setBattleStats(battleStatsOf());
            void loadFirst();
          }}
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

      {/* 顶部胜率卡片（本地对局记录统计，各状态常驻展示；对局结束后再进本页即刷新） */}
      <WinRateCard stats={battleStats} />

      {error ? (
        <HarmonyCard style={{ padding: spacing.xxl, textAlign: 'center' }}>
          <div style={{ ...typography.bodySmall, color: colors.textSecondary }}>{error}</div>
          <button
            data-testid="leaderboard_retry"
            onClick={loadFirst}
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
            {t('leaderboard_retry')}
          </button>
        </HarmonyCard>
      ) : entries.length === 0 ? (
        <HarmonyCard style={{ padding: spacing.xxl, textAlign: 'center' }}>
          <div data-testid="leaderboard_empty" style={{ ...typography.bodySmall, color: colors.textTertiary }}>
            {t('leaderboard_not_generated')}，{t('leaderboard_update_time')}
          </div>
        </HarmonyCard>
      ) : (
        <div ref={listRef} data-testid="leaderboard_list" style={{ display: 'flex', flexDirection: 'column' }}>
          {entries.map((e) => (
            <RankRow key={e.user_id} entry={e} isMe={myRank != null && myRank.user_id === e.user_id} />
          ))}
          {/* 我的排名不在列表时底部固定行（对齐 Flutter 自动补页语义的简化） */}
          {showMyFooter && myRank && (
            <div
              data-testid="leaderboard_me_footer"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: spacing.md,
                padding: '12px 4px',
                background: colors.primarySoft,
                borderRadius: borderRadius.md,
                marginTop: spacing.sm,
              }}
            >
              <span
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: '50%',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 13,
                  fontWeight: 700,
                  color: colors.primary,
                  background: colors.surface,
                  flexShrink: 0,
                }}
              >
                {myRank.rank ?? ''}
              </span>
              <span style={{ flex: 1, ...typography.body, fontWeight: 600, color: colors.text }}>
                {myRank.username}（{t('leaderboard_me_tag')}）
              </span>
              <span data-testid="rank_score" style={{ fontSize: 13, color: colors.textSecondary, flexShrink: 0 }}>
                <span style={{ fontWeight: 700, color: colors.primary }}>{myRank.rating}</span> {t('leaderboard_rating_label')}
              </span>
            </div>
          )}

          {/* 加载更多：失败时转错误+重试态（对齐 Flutter _ListFooter），否则常规按钮 */}
          {hasMore && loadMoreError ? (
            <div data-testid="leaderboard_load_more_error" style={{ textAlign: 'center', padding: `${spacing.lg}px 0 0` }}>
              <div style={{ fontSize: 12, color: colors.error, textAlign: 'center' }}>{t('leaderboard_load_more_failed')}</div>
              <button
                data-testid="leaderboard_load_more_retry"
                onClick={() => {
                  setLoadMoreError(false);
                  void loadMoreOnce();
                }}
                disabled={loadingMore}
                style={{
                  marginTop: spacing.sm,
                  padding: '8px 20px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  color: colors.text,
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: loadingMore ? 'default' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                ↻ {t('retry')}
              </button>
            </div>
          ) : hasMore ? (
            <button
              data-testid="leaderboard_load_more"
              onClick={() => void loadMoreOnce()}
              disabled={loadingMore}
              style={{
                margin: `${spacing.lg}px auto 0`,
                padding: '10px 24px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.textSecondary,
                fontSize: 13,
                fontWeight: 600,
                cursor: loadingMore ? 'default' : 'pointer',
                opacity: loadingMore ? 0.6 : 1,
              }}
            >
              {loadingMore ? t('loading') : t('load_more')}
            </button>
          ) : (
            // 到底 footer：接口无 total，先用已加载条数（total 字段缺口挂账服务端）
            entries.length > 0 && (
              <div data-testid="leaderboard_total_footer" style={{ textAlign: 'center', padding: `${spacing.lg}px 0 0`, fontSize: 12, color: colors.textTertiary }}>
                {t('leaderboard_total_players', { num: entries.length })}
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
}
