/**
 * 传动 5 回合位置变化表（共享展示组件，2026-11-25 ADR-408 AD-1）
 *
 * 从 `pages/TransmissionPage.tsx` 抽出，工具页 `/transmission` 与配队编辑技能 tab 两处消费
 * （L2-011：禁止复制两份渲染；Web 与 Windows 共享 web-app 源码，一次改动覆盖双端）。
 *
 * 当前实际实现效果：
 * - 标题行（右侧带「位置稳定提示」）+ 表格；表格首行「初始」，其后逐回合（引擎返回几轮画几轮）；
 * - 传动值 > 0 的单元格文字用品牌色（= 高亮），其余正常色；奇数回合行加浅底斑马纹；
 * - `bare` = 不套 HarmonyCard（供配队页已有卡片内嵌套消费，避免卡片套卡片的双层阴影）；
 * - 纯展示组件：不做任何传动计算，`result` 必须来自 wasm `battle_transmission_simulate`
 *   （ADR-335 单点，L1-003 / L1-016）。
 * ✅ 符合 L1-003 / L1-007（样式取 tokens）/ L2-011
 */
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius, HarmonyCard } from '@loyshowdown/shared-ui';
import type { TransmissionSimulationView } from '../../wasm/battleCore';

export interface TransmissionRoundsTableProps {
  /** 引擎返回的 5 回合模拟结果（不可为 null：不可用态由调用方自行降级提示） */
  result: TransmissionSimulationView;
  /** 表格标题 i18n 键（默认工具页文案「位置变化表格」） */
  titleKey?: string;
  /** data-testid 前缀（默认 `trans_`，沿用工具页既有 id） */
  testIdPrefix?: string;
  /** true = 不套 HarmonyCard（嵌套在其它卡片内时用） */
  bare?: boolean;
}

const thStyle: React.CSSProperties = {
  padding: '10px 12px',
  borderBottom: `1px solid ${colors.border}`,
  background: colors.surfaceSecondaryStrong,
  textAlign: 'left',
  fontSize: 13,
};

const tdStyle: React.CSSProperties = {
  padding: '10px 12px',
  borderBottom: `1px solid ${colors.border}`,
  fontSize: 13,
};

export function TransmissionRoundsTable({
  result,
  titleKey = 'transmission_position_table',
  testIdPrefix = 'trans_',
  bare = false,
}: TransmissionRoundsTableProps): React.ReactElement {
  const { t } = useTranslation();
  const body = (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, flex: 1, minWidth: 0 }}>{t(titleKey)}</div>
        {/* 位置稳定提示：末次变化回合之后不再变化（`lastChangedRound == 0` = 全程不变） */}
        {(result.lastChangedRound === 0 || result.lastChangedRound < result.roundStates.length) && (
          <div data-testid={`${testIdPrefix}stable_hint`} style={{ fontSize: 12, color: colors.textTertiary }}>
            {result.lastChangedRound === 0
              ? t('transmission_no_change')
              : t('transmission_stable_hint', { n: result.lastChangedRound })}
          </div>
        )}
      </div>
      <div
        data-testid={`${testIdPrefix}result`}
        style={{ overflowX: 'auto', border: `1px solid ${colors.border}`, borderRadius: borderRadius.md }}
      >
        <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 420 }}>
          <thead>
            <tr>
              <th style={thStyle}>{t('transmission_round')}</th>
              {result.initialState.map((_, i) => (
                <th key={i} style={{ ...thStyle, textAlign: 'center' }}>
                  {i + 1} {t('transmission_slot')}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {/* 初始状态 */}
            <tr>
              <td style={{ ...tdStyle, fontWeight: 600 }}>{t('transmission_initial')}</td>
              {result.initialState.map((s, i) => (
                <td
                  key={i}
                  style={{
                    ...tdStyle,
                    textAlign: 'center',
                    color: s.transmission > 0 ? colors.primary : colors.text,
                  }}
                >
                  {s.skillName}
                </td>
              ))}
            </tr>
            {/* 每回合传动后（奇数行斑马纹，对齐 Flutter i%2==0 ? null : fontFourth 3%） */}
            {result.roundStates.map((round, r) => (
              <tr key={r} style={{ background: r % 2 === 1 ? colors.surfaceSecondaryStrong : 'transparent' }}>
                <td style={{ ...tdStyle, fontWeight: 600 }}>{t('transmission_round_n', { n: r + 1 })}</td>
                {round.map((s, i) => (
                  <td
                    key={i}
                    style={{
                      ...tdStyle,
                      textAlign: 'center',
                      color: s.transmission > 0 ? colors.primary : colors.textSecondary,
                    }}
                  >
                    {s.skillName}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
  if (bare) return <div>{body}</div>;
  return <HarmonyCard style={{ marginBottom: spacing.md }}>{body}</HarmonyCard>;
}
