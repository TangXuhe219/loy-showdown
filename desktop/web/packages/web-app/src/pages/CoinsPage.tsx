/**
 * 洛奕币 · 余额与收支明细（ADR-422）。
 *
 * 实际实现效果：
 * - 顶部余额卡：服务端 `user_coins.balance`（真实值，不再出现「—」占位）；
 * - 「如何获取」卡：由服务端 `sources` 下发发放口与数值（客户端不硬编码金额，L1-018），
 *   可去对应页的发放口带箭头跳转；
 * - 流水卡：`coin_transactions` 倒序流水（原因中文名 / 时间 / ±数量），「加载更多」keyset 翻页；
 * - 未登录 → 登录引导；首屏失败 → 重试；翻页失败 → 行内重试（不丢已加载内容）。
 *
 * 不展示批次/有效期：ADR-237 B3 未启用（入账未写 lot、扣费未排除过期批次），
 * 展示会是假信息（ADR-422 D4，L1-019）。
 *
 * ✅ 符合 L1-003（只渲染）、L1-005（经 api/coins）、L1-007/008（tokens）、
 *    L1-018（金额来自服务端 sources）、L1-019（未知 reason 显示原文）
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  colors,
  spacing,
  typography,
  borderRadius,
  HarmonyCard,
  EmptyState,
  Skeleton,
} from '@loyshowdown/shared-ui';
import {
  fetchCoinLedger,
  type CoinLedgerCursor,
  type CoinLedgerEntry,
  type CoinSourceInfo,
} from '../api/coins';
import { useAuthStore } from '../stores/authStore';
import {
  coinReasonI18nKey,
  coinSourceRoute,
  formatCoinDelta,
} from '../data/coinLedger';
import { formatDateTime } from '../utils/datetime';

/** 单条流水行（原因 / 时间 / ±数量）。 */
function LedgerRow({ entry }: { entry: CoinLedgerEntry }) {
  const { t } = useTranslation();
  const labelKey = coinReasonI18nKey(entry.reason);
  // 未知 reason 原样显示（可复制、可排查）；禁止「其他」模糊词（ADR-422 D5）。
  const label = labelKey ? t(labelKey) : entry.reason;
  const positive = entry.amount > 0;
  return (
    <div
      data-testid="coins_entry"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.md,
        padding: '10px 16px',
        borderTop: `1px solid ${colors.border}`,
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ ...typography.bodySmall, color: colors.text, fontWeight: 600 }}>{label}</div>
        <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 2 }}>
          {formatDateTime(entry.created_at)}
        </div>
      </div>
      <div
        style={{
          ...typography.bodySmall,
          fontWeight: 700,
          color: positive ? colors.success : colors.text,
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {formatCoinDelta(entry.amount)}
      </div>
    </div>
  );
}

/** 「如何获取」单行：发放口文案 + 金额/上限（来自服务端） + 可选跳转。 */
function SourceRow({ source }: { source: CoinSourceInfo }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const route = coinSourceRoute(source.key);
  const label = t(`coin_source_${source.key}`, { defaultValue: source.key });
  const amountText =
    source.amount === null ? t('coin_source_variable') : t('coin_source_amount', { n: source.amount });
  const capText =
    source.daily_cap === null ? '' : t('coin_source_daily_cap', { n: source.daily_cap });
  return (
    <div
      data-testid={`coins_source_${source.key}`}
      role={route ? 'button' : undefined}
      tabIndex={route ? 0 : undefined}
      onClick={route ? () => navigate(route) : undefined}
      onKeyDown={
        route
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                navigate(route);
              }
            }
          : undefined
      }
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.sm,
        padding: '9px 16px',
        borderTop: `1px solid ${colors.border}`,
        cursor: route ? 'pointer' : 'default',
      }}
    >
      <span style={{ flex: 1, ...typography.bodySmall, color: colors.text }}>{label}</span>
      <span style={{ fontSize: 11, color: colors.textSecondary }}>
        {amountText}
        {capText ? ` · ${capText}` : ''}
      </span>
      {route && <span style={{ fontSize: 12, color: colors.textTertiary }}>›</span>}
    </div>
  );
}

export default function CoinsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  const [balance, setBalance] = useState<number | null>(null);
  const [entries, setEntries] = useState<CoinLedgerEntry[]>([]);
  const [sources, setSources] = useState<CoinSourceInfo[]>([]);
  const [cursor, setCursor] = useState<CoinLedgerCursor | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<'failed' | 'unauthorized' | null>(null);
  const [moreError, setMoreError] = useState(false);

  const loadFirst = useCallback(() => {
    setLoading(true);
    setError(null);
    setMoreError(false);
    fetchCoinLedger()
      .then((res) => {
        setBalance(res.balance);
        setEntries(res.entries);
        setSources(res.sources ?? []);
        setCursor(res.next_cursor ?? null);
      })
      .catch((e: unknown) => {
        const status = (e as { response?: { status?: number } })?.response?.status;
        setError(status === 401 ? 'unauthorized' : 'failed');
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!account) {
      setLoading(false);
      return;
    }
    loadFirst();
  }, [account, loadFirst]);

  const loadMore = useCallback(() => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    setMoreError(false);
    fetchCoinLedger(50, cursor)
      .then((res) => {
        // 服务端按 (created_at,id) keyset 分页，理论上不会与已加载行重复；仍按 id 去重防御。
        setEntries((prev) => {
          const seen = new Set(prev.map((e) => e.id));
          return [...prev, ...res.entries.filter((e) => !seen.has(e.id))];
        });
        setBalance(res.balance);
        setCursor(res.next_cursor ?? null);
      })
      .catch(() => setMoreError(true))
      .finally(() => setLoadingMore(false));
  }, [cursor, loadingMore]);

  const header = (
    <div style={{ marginBottom: spacing.md }}>
      <div style={{ ...typography.h2, color: colors.text }}>{t('coin_ledger_title')}</div>
      <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 4 }}>
        {t('coin_ledger_subtitle')}
      </div>
    </div>
  );

  if (!account) {
    return (
      <div style={{ padding: spacing.xl, maxWidth: 820, margin: '0 auto' }}>
        {header}
        <HarmonyCard style={{ padding: spacing.xxl, textAlign: 'center' }}>
          <div style={{ color: colors.textSecondary, marginBottom: spacing.md }}>
            {t('coin_ledger_login_required')}
          </div>
          <button
            type="button"
            onClick={() => navigate('/login')}
            style={{
              padding: '8px 22px',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.primary}`,
              background: colors.primary,
              color: '#FFFFFF',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {t('profile_login')}
          </button>
        </HarmonyCard>
      </div>
    );
  }

  if (loading) {
    return (
      <div style={{ padding: spacing.xl, maxWidth: 820, margin: '0 auto' }}>
        {header}
        <Skeleton width="100%" height={96} />
        <div style={{ height: spacing.md }} />
        <Skeleton width="100%" height={220} />
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ padding: spacing.xl, maxWidth: 820, margin: '0 auto' }}>
        {header}
        <HarmonyCard style={{ padding: spacing.xxl, textAlign: 'center' }}>
          <div style={{ color: colors.textSecondary, marginBottom: spacing.md }}>
            {error === 'unauthorized' ? t('coin_ledger_login_required') : t('coin_ledger_load_failed')}
          </div>
          <button
            type="button"
            onClick={error === 'unauthorized' ? () => navigate('/login') : loadFirst}
            style={{
              padding: '8px 22px',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.text,
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {error === 'unauthorized' ? t('profile_login') : t('retry')}
          </button>
        </HarmonyCard>
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.xl, maxWidth: 820, margin: '0 auto' }}>
      {header}

      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm }}>
          <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('coin_balance_label')}</span>
          <span
            data-testid="coins_balance"
            style={{
              fontSize: 30,
              fontWeight: 700,
              color: colors.text,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {balance ?? '—'}
          </span>
        </div>
      </HarmonyCard>

      {sources.length > 0 && (
        <HarmonyCard padding="0" style={{ marginBottom: spacing.md, overflow: 'hidden' }}>
          <div style={{ padding: '10px 16px 4px', fontSize: 12, fontWeight: 600, color: colors.textSecondary }}>
            {t('coin_sources_title')}
          </div>
          {sources.map((s) => (
            <SourceRow key={s.key} source={s} />
          ))}
        </HarmonyCard>
      )}

      <HarmonyCard padding="0" style={{ overflow: 'hidden' }}>
        <div style={{ padding: '10px 16px 4px', fontSize: 12, fontWeight: 600, color: colors.textSecondary }}>
          {t('coin_entries_title')}
        </div>
        {entries.length === 0 ? (
          <div style={{ padding: spacing.xl }}>
            <EmptyState title={t('coin_entries_empty')} subtitle={t('coin_entries_empty_hint')} />
          </div>
        ) : (
          <div data-testid="coins_list">
            {entries.map((entry) => (
              <LedgerRow key={entry.id} entry={entry} />
            ))}
          </div>
        )}
        {cursor && (
          <div style={{ padding: '10px 16px', textAlign: 'center', borderTop: `1px solid ${colors.border}` }}>
            {moreError && (
              <div style={{ fontSize: 11, color: colors.textSecondary, marginBottom: 6 }}>
                {t('coin_ledger_load_failed')}
              </div>
            )}
            <button
              type="button"
              data-testid="coins_load_more"
              onClick={loadMore}
              disabled={loadingMore}
              style={{
                padding: '7px 18px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.text,
                fontSize: 12,
                fontWeight: 600,
                cursor: loadingMore ? 'default' : 'pointer',
                opacity: loadingMore ? 0.6 : 1,
              }}
            >
              {loadingMore ? t('loading') : t('coin_ledger_load_more')}
            </button>
          </div>
        )}
      </HarmonyCard>

      <div style={{ marginTop: spacing.md, fontSize: 11, color: colors.textTertiary, lineHeight: 1.6 }}>
        {t('coin_ledger_footer_note')}
      </div>
    </div>
  );
}
