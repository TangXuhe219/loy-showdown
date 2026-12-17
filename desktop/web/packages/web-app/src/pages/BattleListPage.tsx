/**
 * 对局历史列表页（ADR-293 云端 PVP + 本机记录统一入口；ADR-496 页面重做）
 *
 * 数据源（合并规则见 `core/battleHistory.ts`）：
 * - **云端** `GET /pvp-battle-records/mine`（助手实战 PVP，三端共享；含双方完整 6 槽与随机位）；
 * - **本机** `battleRecordStore`（本地 AI / 左右互搏 / 选秀 / 在线对战；上传失败的助手局）；
 * - 只按游戏 `battleId` 精确去重（禁止按时间/名字模糊配对，L1-019）。
 *
 * 布局（ADR-496）：
 * - 标题 / 计数 / 筛选工具条 / 单列行卡使用同一内容列（不再限宽 760 居中分叉）；
 * - 模式筛选用无框线胶囊按钮、结果筛选用令牌化下拉；卡片一行一局、窄屏自动重排；
 * - 云端未登录/加载失败 / 分页进度如实提示（不静默）；
 * - 随机位在卡片头像左上角带「?」角标（真实形态仍显示）。
 *
 * ✅ 符合 L1-003（UI 仅渲染/合并逻辑在 core）、L1-019（不猜）、L1-008/L2-018（令牌化）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Search, Swords } from 'lucide-react';
import {
  colors,
  spacing,
  typography,
  HarmonyCard,
  Skeleton,
  borderRadius,
  dimensions,
  useResponsive,
} from '@loyshowdown/shared-ui';
import { loadBattleRecords, type BattleRecord } from '../data/battleRecordStore';
import { getReplayForBattle, type ReplayRecord } from '../data/replayStore';
import { listMyPvpRecords, listMyGameAccounts, type CloudGameAccount } from '../api/pvpHistory';
import { listMyClientBattleRecords } from '../api/battleRecords';
import { getAccessToken, useAuthStore } from '../stores/authStore';
import BattleHistoryCard from '../components/battle/BattleHistoryCard';
import {
  BATTLE_MODES,
  cloudClientRecordToItem,
  cloudRecordToItem,
  filterBattleItems,
  localRecordToItem,
  mergeBattleItems,
  type BattleHistoryItem,
  type BattleModeFilter,
} from '../core/battleHistory';

/** 结果筛选（ADR-252：win/loss/unknown 三档；「平局」档位已废除——游戏无平局） */
type ResultFilter = 'any' | 'win' | 'loss' | 'unknown';

/** 云端单页条数（服务端上限 50；20 与 Leaderboard 等页同档）。 */
const CLOUD_PAGE_SIZE = 20;

/** ADR-343：游戏号选择持久化键（`all` = 全部；否则十进制 uin）。 */
const ACCOUNT_FILTER_KEY = 'loy.battles.accountFilter.v1';

function readStoredAccountFilter(): number | null {
  try {
    const raw = localStorage.getItem(ACCOUNT_FILTER_KEY);
    if (!raw || raw === 'all') return null;
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function storeAccountFilter(uin: number | null): void {
  try {
    localStorage.setItem(ACCOUNT_FILTER_KEY, uin === null ? 'all' : String(uin));
  } catch {
    // 存储不可用（隐私模式）= 本次会话生效即可，不阻断页面。
  }
}

/** 游戏号短标签：有昵称用昵称，否则 `…尾4位`（只显示尾号，不暴露完整 uin）。 */
function accountLabel(a: CloudGameAccount, missingLabel: string): string {
  const nick = a.nickname?.trim();
  if (nick) return nick;
  const tail = String(a.myPlayerId).slice(-4);
  return `…${tail || missingLabel}`;
}

/** 快照里的精灵数量（0 = 无快照 / 旧记录，需要用回放帧名字兜底）。 */
function snapshotPetCount(json?: string): number {
  if (!json) return 0;
  try {
    const obj = JSON.parse(json) as { pets?: unknown };
    return Array.isArray(obj.pets) ? obj.pets.length : 0;
  } catch {
    return 0;
  }
}

/** 回放帧 → 该侧精灵名（旧记录无快照时兜底；顺序 = 首帧阵容序）。 */
function namesFromReplayFrames(replay: ReplayRecord, side: 'my' | 'opp'): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (name?: string): void => {
    const raw = (name ?? '').trim();
    if (!raw) return;
    const key = raw.replace(/[\u200b-\u200d\ufeff\s]/g, '');
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(raw);
  };
  for (const frame of replay.frames) {
    const view = side === 'my' ? frame.my : frame.opp;
    for (const pet of view?.pets ?? []) add(pet.name);
    const truth = side === 'my' ? frame.truth?.my : frame.truth?.opp;
    for (const name of Object.keys(truth?.hpByName ?? {})) add(name);
    if (out.length >= 6) break;
  }
  return out.slice(0, 6);
}

/** 骨架屏列表（对齐 Flutter _buildSkeletonList：6 条占位记录，脉冲动画） */
function SkeletonList() {
  return (
    <div data-testid="battles_skeleton" style={{ display: 'flex', flexDirection: 'column', gap: spacing.s10 }}>
      {Array.from({ length: 6 }, (_, i) => (
        <HarmonyCard key={i} style={{ marginBottom: 0, padding: `${spacing.s14}px ${spacing.lg}px` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.lg }}>
            <Skeleton width={48} height={48} />
            <div style={{ flex: 1 }}>
              <Skeleton width={120} height={14} style={{ marginBottom: 6 }} />
              <Skeleton width={176} height={22} />
            </div>
            <Skeleton width={96} height={12} />
          </div>
        </HarmonyCard>
      ))}
    </div>
  );
}

/** 对局历史列表页 */
export default function BattleListPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isCompact } = useResponsive();
  const account = useAuthStore((s) => s.account);
  const [query, setQuery] = useState('');
  const [resultFilter, setResultFilter] = useState<ResultFilter>('any');
  const [modeFilter, setModeFilter] = useState<BattleModeFilter>('any');
  // 加载态（首屏 = 本地同步读 + 云端首页；至少一帧骨架屏）
  const [loading, setLoading] = useState(true);
  const [records, setRecords] = useState<BattleRecord[]>([]);
  const [cloudItems, setCloudItems] = useState<BattleHistoryItem[]>([]);
  // ADR-296：云端全模式记录（本地 AI / 左右互搏 / 选秀 / 在线，跨端同步）
  const [clientItems, setClientItems] = useState<BattleHistoryItem[]>([]);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [clientHasMore, setClientHasMore] = useState(false);
  const [cloudTotal, setCloudTotal] = useState<number | null>(null);
  const [clientTotal, setClientTotal] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const cursorRef = useRef<{ beforeTs: string; beforeId: number } | null>(null);
  const clientCursorRef = useRef<{ beforeTs: string; beforeId: number } | null>(null);
  const cloudRequestSeq = useRef(0);
  // 旧记录无阵容快照 → 从回放帧补精灵名（异步；不阻塞列表首屏）
  const [rosterFallback, setRosterFallback] = useState<Record<string, { my: string[]; opp: string[] }>>({});
  // ADR-343：多账号（同一平台账号下多个游戏号）——选择器数据 + 当前筛选（null = 全部）。
  const [accounts, setAccounts] = useState<CloudGameAccount[]>([]);
  const [unattributed, setUnattributed] = useState(0);
  const [accountFilter, setAccountFilter] = useState<number | null>(() => readStoredAccountFilter());

  useEffect(() => {
    setRecords(loadBattleRecords());
    setLoading(false);
  }, []);

  const localItems = useMemo(() => {
    const all = records.map(localRecordToItem);
    // ADR-343：选了具体游戏号 ⇒ 本机记录只保留同号；未标注（旧记录）只在「全部」出现。
    if (accountFilter === null) return all;
    return all.filter((item) => item.myUin === accountFilter);
  }, [records, accountFilter]);

  /** 被账号筛选排除的「未标注游戏号」本机记录数（显式提示，不静默藏）。 */
  const localUnstampedCount = useMemo(() => {
    if (accountFilter === null) return 0;
    return records.filter((r) => !(typeof r.gameUin === 'number' && r.gameUin > 0)).length;
  }, [records, accountFilter]);

  // 云端首页（未登录不请求；失败如实标注，不静默降级成本地）
  const loadCloud = useCallback(async () => {
    if (!account || !getAccessToken()) {
      setCloudItems([]);
      setClientItems([]);
      setCloudError(null);
      setHasMore(false);
      setClientHasMore(false);
      setCloudTotal(null);
      setClientTotal(null);
      setAccounts([]);
      setUnattributed(0);
      cursorRef.current = null;
      clientCursorRef.current = null;
      return;
    }
    const seq = ++cloudRequestSeq.current;
    setCloudLoading(true);
    setCloudError(null);
    const [pvpRes, clientRes, accountsRes] = await Promise.allSettled([
      listMyPvpRecords({
        limit: CLOUD_PAGE_SIZE,
        ...(accountFilter !== null ? { myPlayerId: accountFilter } : {}),
      }),
      listMyClientBattleRecords({ limit: CLOUD_PAGE_SIZE }),
      listMyGameAccounts(),
    ]);
    if (seq !== cloudRequestSeq.current) return;
    if (accountsRes.status === 'fulfilled') {
      setAccounts(accountsRes.value.items);
      setUnattributed(accountsRes.value.unattributed);
      // 选中的号已不存在（换号/数据清理）⇒ 回落到「全部」，避免列表永远空。
      if (accountFilter !== null && !accountsRes.value.items.some((a) => a.myPlayerId === accountFilter)) {
        setAccountFilter(null);
        storeAccountFilter(null);
      }
    }
    if (pvpRes.status === 'fulfilled') {
      const page = pvpRes.value;
      setCloudItems(page.items.map(cloudRecordToItem));
      cursorRef.current = page.nextCursor;
      setHasMore(page.hasMore);
      setCloudTotal(page.totalCount);
    } else {
      setCloudItems([]);
      setHasMore(false);
      setCloudTotal(null);
      cursorRef.current = null;
    }
    if (clientRes.status === 'fulfilled') {
      const page = clientRes.value;
      setClientItems(page.items.map(cloudClientRecordToItem));
      clientCursorRef.current = page.nextCursor;
      setClientHasMore(page.hasMore);
      setClientTotal(page.totalCount);
    } else {
      setClientItems([]);
      setClientHasMore(false);
      setClientTotal(null);
      clientCursorRef.current = null;
    }
    // 两条通道都失败才算「云端未加载」（单通道失败时仍有另一通道可看）
    if (pvpRes.status === 'rejected' && clientRes.status === 'rejected') {
      setCloudError(t('battle_list_cloud_failed'));
    }
    setCloudLoading(false);
  }, [account, accountFilter, t]);

  useEffect(() => {
    void loadCloud();
  }, [loadCloud]);

  /** 云端下一页（PVP / 全模式两条 keyset 各自推进；失败保留已加载内容 + 显示重试）。 */
  const loadMore = async (): Promise<void> => {
    const pvpCursor = cursorRef.current;
    const clientCursor = clientCursorRef.current;
    if ((!pvpCursor && !clientCursor) || loadingMore) return;
    setLoadingMore(true);
    setCloudError(null);
    try {
      const [pvpRes, clientRes] = await Promise.allSettled([
        pvpCursor
          ? listMyPvpRecords({
              limit: CLOUD_PAGE_SIZE,
              beforeTs: pvpCursor.beforeTs,
              beforeId: pvpCursor.beforeId,
              // ADR-343：翻页必须与首页同筛选，否则后续页会混入其他游戏号。
              ...(accountFilter !== null ? { myPlayerId: accountFilter } : {}),
            })
          : Promise.resolve(null),
        clientCursor
          ? listMyClientBattleRecords({ limit: CLOUD_PAGE_SIZE, beforeTs: clientCursor.beforeTs, beforeId: clientCursor.beforeId })
          : Promise.resolve(null),
      ]);
      if (pvpRes.status === 'fulfilled' && pvpRes.value) {
        const page = pvpRes.value;
        setCloudItems((prev) => [...prev, ...page.items.map(cloudRecordToItem)]);
        cursorRef.current = page.nextCursor;
        setHasMore(page.hasMore);
        setCloudTotal(page.totalCount);
      }
      if (clientRes.status === 'fulfilled' && clientRes.value) {
        const page = clientRes.value;
        setClientItems((prev) => [...prev, ...page.items.map(cloudClientRecordToItem)]);
        clientCursorRef.current = page.nextCursor;
        setClientHasMore(page.hasMore);
        setClientTotal(page.totalCount);
      }
      if (pvpRes.status === 'rejected' && clientRes.status === 'rejected') {
        setCloudError(t('battle_list_cloud_failed'));
      }
    } catch {
      setCloudError(t('battle_list_cloud_failed'));
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    let alive = true;
    // 只补最近的缺失记录（列表按 endedAt 降序），避免一次性打开过多 IndexedDB 事务。
    const missing = records
      .filter((r) => snapshotPetCount(r.myTeamSnapshot) === 0 || snapshotPetCount(r.opponentTeamSnapshot) === 0)
      .slice(0, 30);
    if (missing.length === 0) {
      setRosterFallback({});
      return () => { alive = false; };
    }
    void Promise.all(
      missing.map(async (record) => {
        const replay = await getReplayForBattle(record.id);
        if (!replay || replay.frames.length === 0) return null;
        return [record.id, {
          my: namesFromReplayFrames(replay, 'my'),
          opp: namesFromReplayFrames(replay, 'opp'),
        }] as const;
      }),
    )
      .then((entries) => {
        if (!alive) return;
        const map: Record<string, { my: string[]; opp: string[] }> = {};
        for (const entry of entries) if (entry) map[entry[0]] = entry[1];
        setRosterFallback(map);
      })
      .catch(() => {
        // 回放读取失败只影响头像兜底，不阻断列表
      });
    return () => { alive = false; };
  }, [records]);

  /** 结果筛选选项（使用 t() 国际化） */
  const resultOptions: Array<{ value: ResultFilter; label: string }> = [
    { value: 'any', label: t('battle_list_filter_result_all') },
    { value: 'win', label: t('battle_list_filter_win') },
    { value: 'loss', label: t('battle_list_filter_loss') },
    { value: 'unknown', label: t('battle_list_filter_unknown') },
  ];

  /** 模式筛选选项（ADR-293：云端 PVP 实战 + 本机各玩法） */
  const modeOptions: Array<{ value: BattleModeFilter; label: string }> = [
    { value: 'any', label: t('battle_list_filter_all') },
    ...BATTLE_MODES.map((mode) => ({
      value: mode,
      label: t(`battle_list_mode_${mode}`),
    })),
  ];

  // 合并（PVP 按 battleId / 全模式按 recordUid 精确去重）+ 筛选
  const items = useMemo(
    () => mergeBattleItems(cloudItems, localItems, clientItems),
    [cloudItems, localItems, clientItems],
  );
  const filtered = useMemo(
    () => filterBattleItems(items, { query, result: resultFilter, mode: modeFilter }),
    [items, query, resultFilter, modeFilter],
  );

  /** 是否有生效中的筛选（搜索词 / 结果 / 模式） */
  const hasFilter = query.trim().length > 0 || resultFilter !== 'any' || modeFilter !== 'any';

  /** 一键清除：复位搜索词 + 结果筛选 + 模式筛选 */
  const clearAllFilters = () => {
    setQuery('');
    setResultFilter('any');
    setModeFilter('any');
  };

  /** 卡片点击：本机记录优先（可看逐回合回放）；纯云端用 battleId（PVP）/ recordUid（全模式）。 */
  const openItem = (item: BattleHistoryItem): void => {
    const key = item.localId ?? item.battleId ?? item.recordUid ?? null;
    if (key) navigate(`/battles/${key}`);
  };

  const initialLoading = loading || (cloudLoading && items.length === 0);

  return (
    <div style={{ padding: spacing.xl }}>
      {/* 标题 + 计数（同一内容列） */}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, flexWrap: 'wrap' }}>
        <h1 data-testid="battles_title" style={{ ...typography.h2, color: colors.text, margin: 0 }}>
          {t('battle_list_title')}
        </h1>
        {!initialLoading && (
          <span
            data-testid="battles_count_row"
            style={{ ...typography.bodySecondary, color: colors.textSecondary }}
          >
            {hasFilter
              ? t('battle_list_count_format', { count: filtered.length, total: items.length })
              : t('battle_list_count_simple', { count: filtered.length })}
          </span>
        )}
        {!initialLoading && hasFilter && (
          <button
            data-testid="battles_clear_filter"
            onClick={clearAllFilters}
            style={{
              marginLeft: 'auto',
              padding: `4px ${spacing.md}px`,
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primarySoft,
              color: colors.primary,
              fontSize: typography.bodySecondary.fontSize,
              cursor: 'pointer',
            }}
          >
            {t('battle_list_clear_filter')}
          </button>
        )}
      </div>

      {/* ADR-343：游戏号筛选（同一平台账号下多个号；只有一个号时不占版面） */}
      {accounts.length > 1 && (
        <div
          data-testid="battles_account_filter"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: spacing.xs,
            marginTop: spacing.sm,
            flexWrap: 'wrap',
          }}
        >
          <span style={{ ...typography.caption, color: colors.textTertiary }}>
            {t('battle_list_account_label')}
          </span>
          {[{ uin: null as number | null, label: t('battle_list_account_all'), games: null as number | null }, ...accounts.map((a) => ({ uin: a.myPlayerId, label: accountLabel(a, t('battle_list_account_unknown')), games: a.games }))].map(
            (opt) => {
              const active = accountFilter === opt.uin;
              return (
                <button
                  key={opt.uin === null ? 'all' : String(opt.uin)}
                  type="button"
                  onClick={() => {
                    setAccountFilter(opt.uin);
                    storeAccountFilter(opt.uin);
                  }}
                  style={{
                    padding: `4px ${spacing.sm + 2}px`,
                    borderRadius: borderRadius.round,
                    border: 'none',
                    background: active ? colors.primarySoft : colors.backgroundSecondary,
                    color: active ? colors.primary : colors.textSecondary,
                    fontSize: typography.caption.fontSize,
                    fontWeight: active ? 600 : 400,
                    cursor: 'pointer',
                  }}
                >
                  {opt.label}
                  {opt.games !== null ? ` · ${opt.games}` : ''}
                </button>
              );
            },
          )}
        </div>
      )}
      {/* 选了具体号时，未标注游戏号的本机旧记录不进筛选——如实提示条数与去处 */}
      {accountFilter !== null && (localUnstampedCount > 0 || unattributed > 0) && (
        <div
          data-testid="battles_account_unattributed_hint"
          style={{ ...typography.caption, color: colors.textTertiary, marginTop: spacing.xs }}
        >
          {t('battle_list_account_unattributed_hint', {
            local: localUnstampedCount,
            cloud: unattributed,
          })}
        </div>
      )}

      {/* 搜索框 + 模式胶囊筛选 + 结果下拉 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.s10,
          marginTop: spacing.lg,
          marginBottom: spacing.md,
          flexWrap: 'wrap',
        }}
      >
        <label
          style={{
            flex: isCompact ? '1 1 100%' : '1 1 220px',
            maxWidth: isCompact ? undefined : 320,
            height: dimensions.searchInputHeight,
            display: 'flex',
            alignItems: 'center',
            gap: spacing.sm,
            padding: `0 ${spacing.s14}px`,
            borderRadius: borderRadius.round,
            background: colors.surface,
            color: colors.textTertiary,
            boxSizing: 'border-box',
          }}
        >
          <Search size={16} aria-hidden="true" style={{ flexShrink: 0 }} />
          <input
            data-testid="battles_search"
            type="search"
            placeholder={t('battle_list_search_placeholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{
              border: 'none',
              outline: 'none',
              background: 'transparent',
              width: '100%',
              minWidth: 0,
              fontSize: typography.bodySecondary.fontSize,
              color: colors.text,
            }}
          />
        </label>

        <div
          data-testid="battles_mode_filter"
          role="group"
          aria-label={t('battle_list_mode_all')}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: spacing.xs,
            flexWrap: 'wrap',
            flex: isCompact ? '1 1 100%' : undefined,
          }}
        >
          {modeOptions.map((opt) => {
            const active = modeFilter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                data-testid={`battles_mode_${opt.value}`}
                aria-pressed={active}
                onClick={() => setModeFilter(opt.value)}
                style={{
                  border: 'none',
                  height: 34,
                  padding: `0 ${spacing.md + 1}px`,
                  borderRadius: borderRadius.round,
                  background: active ? colors.primarySoft : 'transparent',
                  color: active ? colors.primary : colors.textSecondary,
                  fontSize: typography.bodySecondary.fontSize,
                  fontWeight: active ? 600 : 400,
                  whiteSpace: 'nowrap',
                  cursor: 'pointer',
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <label
          style={{
            position: 'relative',
            display: 'inline-flex',
            alignItems: 'center',
            marginLeft: isCompact ? 0 : 'auto',
          }}
        >
          <select
            data-testid="battles_filter"
            aria-label={t('battle_list_filter_result_label')}
            value={resultFilter}
            onChange={(e) => setResultFilter(e.target.value as ResultFilter)}
            style={{
              appearance: 'none',
              height: dimensions.searchInputHeight,
              padding: `0 ${spacing.xxxl}px 0 ${spacing.lg}px`,
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.surface,
              color: colors.textSecondary,
              fontSize: typography.bodySecondary.fontSize,
              outline: 'none',
              cursor: 'pointer',
            }}
          >
            {resultOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <ChevronDown
            size={14}
            aria-hidden="true"
            style={{ position: 'absolute', right: spacing.md, color: colors.textTertiary, pointerEvents: 'none' }}
          />
        </label>
      </div>

      {/* 云端记录状态（未登录 / 加载失败如实提示，禁止把「没拉到」显示成「没有」） */}
      {!account && !loading && (
        <div
          data-testid="battles_cloud_hint"
          style={{ ...typography.caption, color: colors.textSecondary, marginBottom: spacing.sm }}
        >
          {t('battle_list_cloud_login_hint')}
        </div>
      )}
      {account && cloudError && (
        <div
          data-testid="battles_cloud_error"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: spacing.sm,
            ...typography.caption,
            color: colors.textSecondary,
            background: colors.backgroundSecondary,
            borderRadius: borderRadius.r14,
            padding: `${spacing.sm}px ${spacing.md}px`,
            marginBottom: spacing.md,
          }}
        >
          <span style={{ flex: 1 }}>{cloudError}</span>
          <button
            data-testid="battles_cloud_retry"
            onClick={() => void loadCloud()}
            style={{
              padding: `4px ${spacing.md}px`,
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.surface,
              color: colors.primary,
              fontSize: typography.caption.fontSize,
              cursor: 'pointer',
            }}
          >
            {t('battle_list_cloud_retry')}
          </button>
        </div>
      )}

      {/* 云端分页进度（loaded < total 时如实说明，避免「共 N 个」被误读成全量） */}
      {!initialLoading && (hasMore || clientHasMore) && (
        <div
          data-testid="battles_cloud_more_hint"
          style={{ ...typography.caption, color: colors.textTertiary, marginBottom: spacing.sm }}
        >
          {t('battle_list_cloud_more_hint', {
            loaded: cloudItems.length + clientItems.length,
            total: (cloudTotal ?? 0) + (clientTotal ?? 0),
          })}
        </div>
      )}

      {/* 加载中骨架屏（本地 + 云端首页都未就绪） */}
      {initialLoading && <SkeletonList />}

      {/* 空态（无任何记录） */}
      {!initialLoading && items.length === 0 && (
        <div
          data-testid="battles_empty"
          style={{
            padding: `${spacing.section}px ${spacing.xl}px`,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: spacing.xs,
            textAlign: 'center',
            color: colors.textSecondary,
          }}
        >
          <div
            style={{
              width: 52,
              height: 52,
              borderRadius: borderRadius.full,
              background: colors.backgroundSecondary,
              color: colors.textTertiary,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: spacing.xs,
            }}
          >
            <Swords size={22} aria-hidden="true" />
          </div>
          <div style={{ ...typography.bodySmall, fontWeight: 600, color: colors.textSecondary }}>
            {t('battle_list_empty')}
          </div>
          <div style={{ ...typography.caption, color: colors.textTertiary }}>
            {t('battle_list_empty_hint')}
          </div>
        </div>
      )}

      {/* 未匹配（有记录但筛选无结果） */}
      {!initialLoading && items.length > 0 && filtered.length === 0 && (
        <div
          data-testid="battles_no_match"
          style={{
            padding: `${spacing.section}px ${spacing.xl}px`,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: spacing.xs,
            textAlign: 'center',
          }}
        >
          <div
            style={{
              width: 52,
              height: 52,
              borderRadius: borderRadius.full,
              background: colors.backgroundSecondary,
              color: colors.textTertiary,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: spacing.xs,
            }}
          >
            <Search size={22} aria-hidden="true" />
          </div>
          <div style={{ ...typography.bodySmall, fontWeight: 600, color: colors.textSecondary }}>
            {t('battle_list_no_match')}
          </div>
          <div style={{ ...typography.caption, color: colors.textTertiary }}>
            {t('battle_list_no_match_hint')}
          </div>
        </div>
      )}

      {/* 对局记录列表（云端 + 本机合并，按时间降序；单列行卡与页头同容器） */}
      {!initialLoading && filtered.length > 0 && (
        <div
          data-testid="battles_list"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: spacing.s10,
          }}
        >
          {filtered.map((item) => (
            <BattleHistoryCard
              key={item.key}
              item={item}
              onOpen={openItem}
              myPetsFallback={item.localId ? rosterFallback[item.localId]?.my : undefined}
              opponentPetsFallback={item.localId ? rosterFallback[item.localId]?.opp : undefined}
            />
          ))}
        </div>
      )}

      {/* 云端分页（PVP / 全模式两条通道各自游标；本机记录 ≤100 条已由 store 截断） */}
      {!initialLoading && (hasMore || clientHasMore) && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: spacing.lg }}>
          <button
            data-testid="battles_load_more"
            onClick={() => void loadMore()}
            disabled={loadingMore}
            style={{
              height: dimensions.minTouchTarget,
              padding: `0 ${spacing.xl}px`,
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primarySoft,
              color: loadingMore ? colors.textTertiary : colors.primary,
              fontSize: typography.bodySecondary.fontSize,
              fontWeight: 600,
              cursor: loadingMore ? 'default' : 'pointer',
            }}
          >
            {loadingMore ? t('battle_list_cloud_loading') : t('battle_list_load_more')}
          </button>
        </div>
      )}
    </div>
  );
}
