/**
 * 对局双方阵容「已知信息」展示（2026-11-27；ADR-496 重做可折叠阵容区）
 *
 * 每侧一个列：标题 + 6 槽行卡（名字 / 特性，性格 · 血脉，技能 chips，来源标注）。
 * - 未知字段显示「未采集」，不推断、不兜底（L1-019）；
 * - 血脉中文展示（属性系 →「火系血脉」，首领 →「首领血脉」），不暴露内部 `type:fire` 枚举；
 * - 只读轻量版：不绑定队伍编辑器字段（`core/battleRoster.ts` 同口径）。
 */
import { colors, spacing, typography, borderRadius, getTypeName } from '@loyshowdown/shared-ui';
import { useTranslation } from 'react-i18next';
import type { RosterSlot } from '../../core/battleRoster';

interface Props {
  title: string;
  slots: Array<RosterSlot | null>;
}

const PROVENANCE_KEY: Record<RosterSlot['provenance'], string> = {
  team_config: 'roster_source_team_config',
  protocol: 'roster_source_protocol',
  name_only: 'roster_source_name_only',
};

const PROVENANCE_COLOR: Record<RosterSlot['provenance'], string> = {
  team_config: colors.success,
  protocol: colors.primary,
  name_only: colors.textTertiary,
};

function bloodlineText(
  slot: RosterSlot,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string | null {
  if (!slot.bloodlineType) return null;
  if (slot.bloodlineType === 'leader') return t('roster_bloodline_leader_value');
  if (slot.bloodlineType === 'type' && slot.bloodlineElement) {
    return t('roster_bloodline_type_value', { type: getTypeName(t, slot.bloodlineElement) });
  }
  return slot.bloodlineElement || slot.bloodlineType;
}

export default function BattleTeamRoster({ title, slots }: Props) {
  const { t } = useTranslation();
  const tr = t as unknown as (key: string) => string;
  const filled = slots.filter((s): s is RosterSlot => Boolean(s));
  if (!filled.length) return null;
  const configured = filled.filter((s) => s.provenance !== 'name_only').length;

  return (
    <div
      data-testid="battle_team_roster"
      style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs, minWidth: 0 }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm }}>
        <span style={{ ...typography.bodySecondary, fontWeight: 700, color: colors.text }}>
          {title}
        </span>
        <span style={{ ...typography.captionSecondary, color: colors.textTertiary }}>
          {configured}/{filled.length} {t('roster_slots_with_config')}
        </span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.s6, minWidth: 0 }}>
        {slots.map((slot, idx) => {
          if (!slot) {
            return (
              <div
                key={`empty-${idx}`}
                data-testid={`battle_team_roster_slot_${idx}`}
                style={{
                  background: colors.surface,
                  borderRadius: borderRadius.lg,
                  padding: `${spacing.s10}px ${spacing.md}px`,
                  ...typography.captionSecondary,
                  color: colors.textTertiary,
                }}
              >
                {idx + 1}. —
              </div>
            );
          }
          const blood = bloodlineText(slot, tr);
          const provenance = PROVENANCE_COLOR[slot.provenance];
          return (
            <div
              key={`slot-${idx}`}
              data-testid={`battle_team_roster_slot_${idx}`}
              style={{
                background: colors.surface,
                borderRadius: borderRadius.lg,
                padding: `${spacing.s10}px ${spacing.md}px`,
                minWidth: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.xs, flexWrap: 'wrap' }}>
                <span
                  style={{
                    ...typography.captionSecondary,
                    color: colors.textTertiary,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {idx + 1}
                </span>
                <span style={{ ...typography.bodySecondary, fontWeight: 700, color: colors.text }}>
                  {slot.name ?? '—'}
                </span>
                {slot.isRandom && (
                  <span
                    style={{
                      ...typography.captionSecondary,
                      padding: '0 5px',
                      borderRadius: borderRadius.r6,
                      background: colors.primarySoft,
                      color: colors.primary,
                    }}
                  >
                    {t('roster_random_badge')}
                  </span>
                )}
                {slot.formName && (
                  <span style={{ ...typography.captionSecondary, color: colors.textSecondary }}>
                    {slot.formName}
                  </span>
                )}
                {slot.traitName && (
                  <span
                    style={{
                      ...typography.captionSecondary,
                      color: colors.textSecondary,
                      marginLeft: 'auto',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {t('roster_trait')} · {slot.traitName}
                  </span>
                )}
              </div>

              <div
                style={{
                  fontSize: typography.caption.fontSize,
                  color: colors.textSecondary,
                  lineHeight: 1.5,
                  marginTop: 3,
                  overflowWrap: 'anywhere',
                }}
              >
                {t('roster_nature')} {slot.natureName ?? t('roster_unknown')}
                <span style={{ color: colors.textTertiary, margin: '0 4px' }}>·</span>
                {t('roster_bloodline')} {blood ?? t('roster_unknown')}
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: spacing.xs,
                  flexWrap: 'wrap',
                  marginTop: spacing.s6,
                }}
              >
                {slot.skillNames.length > 0 ? (
                  slot.skillNames.map((name, i) => (
                    <span
                      key={`${name}-${i}`}
                      style={{
                        ...typography.captionSecondary,
                        color: colors.textSecondary,
                        background: colors.backgroundSecondary,
                        padding: '2px 7px',
                        borderRadius: borderRadius.r6,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {name}
                    </span>
                  ))
                ) : (slot.skillIds?.length ?? 0) > 0 ? (
                  <span style={{ ...typography.captionSecondary, color: colors.textSecondary }}>
                    {slot.skillIds!.length}{t('roster_skill_count_unit')}（{t('roster_skill_ids_only')}）
                  </span>
                ) : (
                  <span style={{ ...typography.captionSecondary, color: colors.textTertiary }}>
                    {t('roster_skills')} {t('roster_unknown')}
                  </span>
                )}
                <span
                  style={{
                    ...typography.captionSecondary,
                    color: provenance,
                    marginLeft: 'auto',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {t(PROVENANCE_KEY[slot.provenance])}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
