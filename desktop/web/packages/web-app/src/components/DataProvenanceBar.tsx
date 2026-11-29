/**
 * 数据来源信息条（ADR-303 D2）：当前视图统计数据的窗口口径 + 分享入口。
 *
 * 呈现：`数据范围 {since} ~ {until} · 共 {games} 局 · {users} 名活跃玩家` +
 * 一句分享文案「分享应用，让更多人参与统计」+ 分享图标（navigator.share 优先 /
 * 剪贴板兜底，链接 = SITE_ORIGIN 站点主页）。
 *
 * 数据源：各统计响应的 `window_since/window_until/counted_games`（服务端已随
 * `resolve_stats_window` 现算回传）；字段缺席（旧服务端/无界窗口）时如实降级隐藏，
 * 不编造口径（L1-019）。
 */
import { Share2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { borderRadius, colors, spacing } from '@loyshowdown/shared-ui';

import { copyToClipboard } from '../utils/clipboard';

export interface DataProvenanceProps {
  windowSince?: string | null;
  windowUntil?: string | null;
  countedGames?: number | null;
  activeUsers?: number | null;
}

export function DataProvenanceBar({ windowSince, windowUntil, countedGames, activeUsers }: DataProvenanceProps) {
  const { t } = useTranslation();
  if (!windowSince && !windowUntil && (countedGames == null || countedGames <= 0)) {
    return null; // 窗口与局数全缺席 = 旧服务端/无数据，如实不出条
  }
  const share = async () => {
    const url = 'https://loyshowdown.com';
    const text = t('data_hub_provenance_share_text');
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Loy Showdown', text, url });
        return;
      }
    } catch {
      // 用户取消 share 面板不算失败，静默；API 异常回落剪贴板
    }
    const ok = await copyToClipboard(url);
    if (ok) {
      // 轻提示：与既有页面的 toast 机制对齐由调用方/全局处理；此处最低限度用 title 提示
    }
  };
  return (
    <div
      data-testid="data_provenance_bar"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.sm,
        flexWrap: 'wrap',
        padding: `${spacing.sm}px ${spacing.md}px`,
        marginTop: spacing.md,
        borderTop: `1px solid ${colors.border}`,
        fontSize: 12,
        color: colors.textTertiary,
      }}
    >
      <span>
        {windowSince || windowUntil
          ? t('data_hub_provenance_range', {
              since: windowSince ?? '—',
              until: windowUntil ?? '—',
              games: countedGames ?? 0,
              users: activeUsers ?? 0,
            })
          : t('data_hub_provenance_games_only', { games: countedGames ?? 0, users: activeUsers ?? 0 })}
      </span>
      <span style={{ flex: 1 }} />
      <span>{t('data_hub_provenance_share_cta')}</span>
      <button
        type="button"
        onClick={share}
        title={t('data_hub_provenance_share_cta')}
        aria-label={t('data_hub_provenance_share_cta')}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 28,
          height: 28,
          border: 'none',
          borderRadius: borderRadius.round,
          background: colors.primarySoft,
          color: colors.primary,
          cursor: 'pointer',
          flexShrink: 0,
        }}
      >
        <Share2 size={14} />
      </button>
    </div>
  );
}
