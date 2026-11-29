/**
 * 羁绊排行登录墙（ADR-397）。
 *
 * - `GameRankPreviewLock`：榜单内「前 N 名之后」的渐隐占位（**不含真实数据**）+ 登录按钮；
 * - `GameRankLoginGate`：整页/整 tab 的登录引导（飙升榜、玩家榜、被锁族系详情）。
 *
 * 服务端已裁掉隐藏行（匿名响应不带全量），这里的占位只是视觉引导，不可反推数据。
 */
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius, typography, HarmonyCard } from '@loyshowdown/shared-ui';
import { Lock } from 'lucide-react';

const PLACEHOLDER_ROWS = [0, 1, 2, 3];

export function GameRankPreviewLock({
  limit,
  total,
  onLogin,
}: {
  limit: number;
  total: number;
  onLogin: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div data-testid="game_rank_preview_lock">
      <div aria-hidden="true">
        {PLACEHOLDER_ROWS.map((i) => (
          <div
            key={i}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: spacing.md,
              padding: '10px 14px',
              borderTop: `1px solid ${colors.border}`,
              opacity: Math.max(0.28, 0.62 - i * 0.1),
            }}
          >
            <span
              style={{
                width: 28,
                height: 28,
                borderRadius: '50%',
                background: colors.surfaceSecondaryStrong,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 12,
                fontWeight: 700,
                color: colors.textTertiary,
              }}
            >
              ?
            </span>
            <span
              style={{
                width: 32,
                height: 32,
                borderRadius: '50%',
                background: colors.surfaceSecondary,
                flex: '0 0 auto',
              }}
            />
            <span style={{ flex: 1, minWidth: 0 }}>
              <span
                style={{
                  display: 'block',
                  width: 88 + i * 14,
                  maxWidth: '60%',
                  height: 10,
                  borderRadius: 4,
                  background: colors.surfaceSecondary,
                }}
              />
              <span
                style={{
                  display: 'block',
                  width: 46,
                  height: 8,
                  borderRadius: 4,
                  background: colors.surfaceSecondary,
                  marginTop: 6,
                }}
              />
            </span>
            <span
              style={{
                width: 54,
                height: 16,
                borderRadius: 4,
                background: colors.surfaceSecondary,
                flex: '0 0 auto',
              }}
            />
          </div>
        ))}
      </div>
      <div
        style={{
          padding: '18px 16px 20px',
          textAlign: 'center',
          borderTop: `1px solid ${colors.border}`,
        }}
      >
        <Lock size={18} color={colors.primary} aria-hidden="true" />
        <div style={{ ...typography.body, color: colors.text, fontWeight: 700, marginTop: 6 }}>
          {t('game_rank_preview_lock_title')}
        </div>
        <div
          style={{
            fontSize: 12,
            color: colors.textSecondary,
            marginTop: 4,
            lineHeight: 1.6,
          }}
        >
          {t('game_rank_preview_lock_desc', { n: limit, total })}
        </div>
        <button
          type="button"
          data-testid="game_rank_login_button"
          onClick={onLogin}
          style={{
            marginTop: 12,
            padding: '8px 22px',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primary,
            color: colors.onPrimary,
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {t('game_rank_login_button')}
        </button>
      </div>
    </div>
  );
}

export function GameRankLoginGate({
  title,
  description,
  onLogin,
}: {
  title: string;
  description: string;
  onLogin: () => void;
}) {
  const { t } = useTranslation();
  return (
    <HarmonyCard style={{ padding: spacing.xxl, textAlign: 'center' }}>
      <Lock size={26} color={colors.primary} aria-hidden="true" />
      <div style={{ ...typography.h3, color: colors.text, marginTop: spacing.sm }}>{title}</div>
      <div
        style={{
          ...typography.bodySmall,
          color: colors.textSecondary,
          marginTop: 6,
          lineHeight: 1.7,
        }}
      >
        {description}
      </div>
      <button
        type="button"
        data-testid="game_rank_login_button"
        onClick={onLogin}
        style={{
          marginTop: spacing.lg,
          padding: '10px 24px',
          borderRadius: borderRadius.round,
          border: 'none',
          background: colors.primary,
          color: colors.onPrimary,
          fontSize: 14,
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        {t('game_rank_login_button')}
      </button>
    </HarmonyCard>
  );
}
