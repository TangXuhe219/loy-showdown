/**
 * 数据来源口径戳徽章（ADR-093 三档阶梯：live〔实战〕/ wiki〔参考〕/ dex〔假设〕）。
 *
 * 2026-10-15（ADR-124 P4）自 `teamEdit/CounterPickCard` 的本地 SourceBadge 提取为公共件
 * ——图鉴「实战数据」wiki 兜底块成为第二个消费点，避免复制粘贴（L2-011）。
 * 口径语义与色阶保持逐位一致：live=主色 / wiki=warning / dex=中性；title 承载明细
 * 与近似口径声明（L1-019 禁止静默混用）。
 */
import { useTranslation } from 'react-i18next';
import { colors, tint, borderRadius } from '@loyshowdown/shared-ui';

/** 三档来源（与 ADR-093 live > wiki > dex 阶梯同序）。 */
export type SourceKind = 'live' | 'wiki' | 'dex';

/** 三档默认 title（调用方可覆盖；wiki 档为第三方聚合样本的近似声明）。 */
export function defaultSourceTitle(kind: SourceKind): string {
  switch (kind) {
    case 'live':
      return '实战主流携带率（本地对局实证）';
    case 'wiki':
      return 'PVP 使用率参考（第三方聚合样本，非实战实证）';
    default:
      return '图鉴最高威力假设（无实战/参考数据）';
  }
}

/** 口径徽章（文案 key = counter_pick_source_{live,wiki,assumed}，全局复用）。 */
export function SourceKindBadge({ kind, title }: { kind: SourceKind; title?: string }) {
  const { t } = useTranslation();
  return (
    <span
      title={title ?? defaultSourceTitle(kind)}
      style={{
        fontSize: 10,
        padding: '0 6px',
        borderRadius: borderRadius.round,
        flexShrink: 0,
        background:
          kind === 'live'
            ? tint(colors.primary, 14)
            : kind === 'wiki'
              ? tint(colors.warning, 14)
              : tint(colors.textTertiary, 14),
        color: kind === 'live' ? colors.primary : kind === 'wiki' ? colors.warning : colors.textTertiary,
      }}
    >
      {kind === 'live'
        ? t('counter_pick_source_live')
        : kind === 'wiki'
          ? t('counter_pick_source_wiki')
          : t('counter_pick_source_assumed')}
    </span>
  );
}
