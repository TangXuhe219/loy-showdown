/**
 * 伤害明细面板（ADR-334）：把引擎推演渲染成「活算式」。
 *
 * ## 是什么
 *
 * 引擎在每次主伤害结算时产出 `derivation`（公式输入 + 公式分步 + 通道归因），
 * 随 `Damage` 事件到达前端。本组件只**渲染**，不算任何数（L1-003/L1-018）。
 *
 * ## 呈现口径
 *
 * - 有推演才显示入口；无推演（旧包 / 服务端未透传 / 零伤害）**不显示**，不模拟估算（L1-019）。
 * - 在线局：敌方面板相关输入按可见性分级脱敏为「对方面板（隐藏）」（CORR-BATTLE-062）。
 * - 通道名走文案键，机读键（camelCase）只用于 i18n 查找，不上屏。
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, borderRadius } from '@loyshowdown/shared-ui';
import type { DamageDerivationView } from './derivationDecode';

// 解码逻辑在 derivationDecode.ts（纯函数可单测）；此处只渲染。
export { derivationOf } from './derivationDecode';
export type { DamageDerivationView } from './derivationDecode';

/** 数值展示：最多 2 位小数，去掉无意义的 .00。 */
function fmt(n: number): string {
  if (!Number.isFinite(n)) return '—';
  const r = Math.round(n * 100) / 100;
  return Number.isInteger(r) ? String(r) : r.toFixed(2);
}

function pct(n: number): string {
  return `${n >= 0 ? '+' : ''}${fmt(n * 100)}%`;
}

const rowStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'max-content minmax(0, 1fr)',
  columnGap: 6,
  fontSize: 11,
  lineHeight: 1.6,
  color: colors.textSecondary,
};

/**
 * 明细主体（公式分步 + 通道归因）。
 *
 * @param hideOpponentInputs 在线局敌方受击时置 true：攻/防面板值不展示精确数
 */
export function DamageDerivationBody({
  derivation,
  hideOpponentInputs = false,
}: {
  derivation: DamageDerivationView;
  hideOpponentInputs?: boolean;
}) {
  const { t } = useTranslation();
  const f = derivation.formula;
  const i = derivation.inputs;

  return (
    <div data-testid="damage_derivation_body" style={{ display: 'grid', gap: 4, marginTop: 4 }}>
      {/* ① 威力链：基础威力区 → 有效威力 → 显示威力 */}
      <div style={rowStyle}>
        <span style={{ fontWeight: 700 }}>{t('battle_derivation_base_zone')}</span>
        <span>
          {fmt(f.basePowerZone)} = {fmt(i.basePower)} {i.fixedPowerDelta >= 0 ? '+' : '−'} {fmt(Math.abs(i.fixedPowerDelta))}
        </span>
      </div>
      <div style={rowStyle}>
        <span style={{ fontWeight: 700 }}>{t('battle_derivation_effective_power')}</span>
        <span>
          {fmt(f.effectivePower)} = {fmt(f.basePowerZone)} × (1 {i.powerPercentDelta >= 0 ? '+' : '−'} {fmt(Math.abs(i.powerPercentDelta * 100))}%)
          {i.traitPowerModifierDelta !== 0 ? ` × (1 ${i.traitPowerModifierDelta >= 0 ? '+' : '−'} ${fmt(Math.abs(i.traitPowerModifierDelta * 100))}%)` : ''}
        </span>
      </div>
      <div style={rowStyle}>
        <span style={{ fontWeight: 700 }}>{t('battle_derivation_display_power')}</span>
        <span>
          {fmt(f.displayPower)} = {fmt(f.effectivePower)} × {t('battle_derivation_same_type')} {fmt(i.sameTypeModifier)} × {t('battle_derivation_type_mult')} {fmt(i.typeModifier)}
          {i.attackDefenseRankModifier !== 1 && ` × ${t('battle_derivation_rank')} ${fmt(i.attackDefenseRankModifier)}`}
        </span>
      </div>

      {/* ② 伤害链：攻/防/等级系数 → 最终 */}
      <div style={rowStyle}>
        <span style={{ fontWeight: 700 }}>{t('battle_derivation_panel')}</span>
        <span>
          {hideOpponentInputs ? (
            <>{t('battle_derivation_panel_hidden')}</>
          ) : (
            <>
              {t('battle_derivation_attack')} {fmt(f.attackValue)} / {t('battle_derivation_defense')} {fmt(f.defenseValue)} × {t('battle_derivation_level_coeff')} {fmt(f.levelCoefficient)}
            </>
          )}
        </span>
      </div>
      <div style={rowStyle}>
        <span style={{ fontWeight: 700 }}>{t('battle_derivation_final')}</span>
        <span>
          floor({fmt(f.rawDamage)}) = {fmt(f.damage)}
          {i.incomingDamageModifier < 1 && `（${t('battle_derivation_reduction')} ×${fmt(i.incomingDamageModifier)}）`}
        </span>
      </div>

      {/* ③ 通道归因：谁贡献了威力 */}
      {derivation.channels.length > 0 && (
        <div style={{ marginTop: 2 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: colors.textTertiary, marginBottom: 2 }}>
            {t('battle_derivation_channels')}
          </div>
          {derivation.channels.map((c, idx) => (
            <div key={`${c.channel}-${idx}`} style={{ ...rowStyle, gridTemplateColumns: 'minmax(0,1fr) max-content' }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {t(`battle_channel_${c.channel}`, { defaultValue: c.channel })}
                {c.source ? <span style={{ color: colors.textTertiary }}>（{c.source}）</span> : null}
              </span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                {c.percentDelta !== 0 ? pct(c.percentDelta) : ''}
                {c.percentDelta !== 0 && c.flatDelta !== 0 ? ' / ' : ''}
                {c.flatDelta !== 0 ? `${c.flatDelta >= 0 ? '+' : '−'}${fmt(Math.abs(c.flatDelta))}` : ''}
              </span>
            </div>
          ))}
        </div>
      )}

      <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: 2 }}>
        {t('battle_derivation_source_note')}
      </div>
    </div>
  );
}

/** 可展开入口：战报行尾的「明细」按钮（无推演时调用方不应渲染本组件）。 */
export function DamageDerivationToggle({
  derivation,
  hideOpponentInputs = false,
}: {
  derivation: DamageDerivationView;
  hideOpponentInputs?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        data-testid="damage_derivation_toggle"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        style={{
          marginLeft: 6,
          padding: '0 6px',
          fontSize: 10,
          lineHeight: '16px',
          borderRadius: borderRadius.sm,
          border: `1px solid ${colors.border}`,
          background: open ? colors.surfaceSecondaryStrong : 'transparent',
          color: colors.primary,
          cursor: 'pointer',
        }}
      >
        {open ? t('battle_derivation_hide') : t('battle_derivation_show')}
      </button>
      {open && (
        <div style={{ paddingLeft: 8, borderLeft: `2px solid ${colors.border}` }}>
          <DamageDerivationBody derivation={derivation} hideOpponentInputs={hideOpponentInputs} />
        </div>
      )}
    </>
  );
}
