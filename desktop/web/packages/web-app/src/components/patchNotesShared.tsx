/**
 * 版本调整呈现共享件（ADR-056）— 方向胶囊 / 旧新值对比 / 形态备注 chip。
 *
 * 颜色契约（设计令牌唯一真相源，L1-007/008，禁止页面硬编码）：
 * 增强 = success 绿 ▲ ｜ 削弱 = error 红 ▼ ｜ 混合 = warning 橙 ⇅
 * 新增 = info 蓝 ＋ ｜ 中性调整 = textSecondary 灰 ·
 * 数值对比沿用 DataProposalCard 先例：旧值 error 删除线 → 新值 success。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌消费）、L3-004（设计模式归化）
 */
import { useTranslation } from 'react-i18next';
import { colors, typography, borderRadius } from '@loyshowdown/shared-ui';
import { tint } from '@loyshowdown/shared-ui';
import type { PatchDirection } from '../api/patchNotes';

export const DIRECTION_STYLES: Record<PatchDirection, { color: string; bg: string; symbol: string }> = {
  buff: { color: colors.success, bg: tint(colors.success, 12), symbol: '▲' },
  nerf: { color: colors.error, bg: tint(colors.error, 12), symbol: '▼' },
  mixed: { color: colors.warning, bg: tint(colors.warning, 12), symbol: '⇅' },
  new: { color: colors.info, bg: tint(colors.info, 12), symbol: '＋' },
  neutral: { color: colors.textSecondary, bg: colors.surfaceSecondary, symbol: '·' },
};

/** 方向胶囊（增强▲/削弱▼/混合⇅/新增＋/调整·） */
export function DirectionPill({ direction, title }: { direction: PatchDirection; title?: string }) {
  const { t } = useTranslation();
  const s = DIRECTION_STYLES[direction] ?? DIRECTION_STYLES.neutral;
  return (
    <span
      title={title}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        padding: '2px 8px',
        borderRadius: borderRadius.round,
        fontSize: 11,
        fontWeight: 600,
        lineHeight: '16px',
        color: s.color,
        background: s.bg,
        flexShrink: 0,
        whiteSpace: 'nowrap',
      }}
    >
      <span aria-hidden>{s.symbol}</span>
      {t(`version_adjust_dir_${direction}`)}
    </span>
  );
}

/** 旧→新数值对比（旧值删除线 error → 新值 success；DataProposalCard 同款先例） */
export function OldNewDiff({ oldValue, newValue }: { oldValue: string; newValue: string }) {
  if (!oldValue && !newValue) return null;
  return (
    <span style={{ fontSize: 13, fontWeight: 500, whiteSpace: 'nowrap' }}>
      <span style={{ color: colors.error, textDecoration: 'line-through' }}>{oldValue}</span>
      <span style={{ color: colors.textTertiary, margin: '0 4px' }}>→</span>
      <span style={{ color: colors.success }}>{newValue}</span>
    </span>
  );
}

/** 形态备注 chip（规则②：精灵级汇总后逐条备注形态） */
export function FormChip({ name }: { name: string }) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        padding: '1px 6px',
        borderRadius: borderRadius.r6,
        fontSize: 11,
        lineHeight: '16px',
        color: colors.textSecondary,
        background: colors.surfaceSecondary,
        border: `1px solid ${colors.border}`,
        whiteSpace: 'nowrap',
      }}
    >
      {name}
    </span>
  );
}

/** 赛季分段头（S{ id } 赛季名；未归属赛季走兜底文案）——ADR-056 §十三 */
export function SeasonHeader({ seasonId, seasonName }: { seasonId: number | null; seasonName: string | null }) {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, margin: '18px 0 8px' }}>
      <span style={{ ...typography.h3, fontWeight: 700, color: colors.primary }}>
        {seasonId != null ? `S${seasonId}` : t('version_adjust_season_unassigned')}
      </span>
      {seasonName && (
        <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{seasonName}</span>
      )}
    </div>
  );
}

/** 批次引用头（批次名；有原文外链时渲染为超链接，新窗打开）——ADR-056 §十三 */
export function BatchHeader({
  noteTitle,
  sourceUrl,
  version,
  date,
}: {
  noteTitle: string;
  sourceUrl: string;
  version: string;
  date: string;
}) {
  const titleNode = (
    <span style={{ ...typography.body, fontWeight: 600, color: sourceUrl ? colors.primary : colors.text }}>
      {noteTitle || version}
      {sourceUrl && <span aria-hidden style={{ marginLeft: 4 }}>↗</span>}
    </span>
  );
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, margin: '10px 0 6px', flexWrap: 'wrap' }}>
      {sourceUrl ? (
        <a
          href={sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          style={{ textDecoration: 'none', cursor: 'pointer' }}
          title={sourceUrl}
        >
          {titleNode}
        </a>
      ) : (
        titleNode
      )}
      <span style={{ ...typography.caption, color: colors.textTertiary }}>
        {date} {version}
      </span>
    </div>
  );
}
