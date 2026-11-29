/**
 * 对局双方阵容「已知信息」展示（2026-11-27）。
 *
 * 布局：标题 + 6 槽网格；每槽显示 名字（+随机角标）/ 性格 / 血脉 / 特性 / 技能，
 * 并在槽底标该槽的**字段来源**（带入队配置 / 协议观测 / 仅名字）。
 *
 * 为什么不复用 `TeamSlotCardView`（广场那张完整卡）：那张卡绑定 `TeamSlotPet`
 * （familId/formId/ivs/ballType/testIds 等编辑器字段），回放侧只有名字/性格/血脉/技能，
 * 强行转换会造一堆空字段；且回放页是 6×2 共 12 槽，卡片过重。故本组件只做**只读轻量版**，
 * 字段口径与 `core/battleRoster.ts` 单源对齐。
 *
 * 口径（L1-019）：未知字段显示「未采集」，不推断、不兜底。
 */
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import { useTranslation } from 'react-i18next';
import type { RosterSlot } from '../../core/battleRoster';

interface Props {
  title: string;
  slots: Array<RosterSlot | null>;
  /** 紧凑模式：只显示 名字 + 一行摘要（对手侧/空间不足时用）。 */
  compact?: boolean;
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

export default function BattleTeamRoster({ title, slots, compact = false }: Props) {
  const { t } = useTranslation();
  const filled = slots.filter((s): s is RosterSlot => Boolean(s));
  if (!filled.length) return null;

  return (
    <div data-testid="battle_team_roster">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.xs,
          marginBottom: spacing.xs,
        }}
      >
        <span style={{ ...typography.body, fontWeight: 700, color: colors.text }}>{title}</span>
        <span style={{ fontSize: 11, color: colors.textTertiary }}>
          {filled.filter((s) => s.provenance !== 'name_only').length}/{filled.length}{' '}
          {t('roster_slots_with_config')}
        </span>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: compact
            ? 'repeat(auto-fill, minmax(120px, 1fr))'
            : 'repeat(auto-fill, minmax(180px, 1fr))',
          gap: spacing.xs,
        }}
      >
        {slots.map((slot, idx) => {
          const key = `slot-${idx}`;
          if (!slot) {
            return (
              <div
                key={key}
                style={{
                  border: `1px dashed ${colors.border}`,
                  borderRadius: borderRadius.md,
                  padding: spacing.xs,
                  fontSize: 11,
                  color: colors.textTertiary,
                  minHeight: 42,
                }}
              >
                {idx + 1}. —
              </div>
            );
          }
          const summaryParts: string[] = [];
          if (slot.natureName) summaryParts.push(slot.natureName);
          if (slot.bloodlineType) {
            summaryParts.push(
              slot.bloodlineElement
                ? `${slot.bloodlineType}:${slot.bloodlineElement}`
                : slot.bloodlineType,
            );
          }
          if (slot.skillNames.length) {
            summaryParts.push(`${slot.skillNames.length}${t('roster_skill_count_unit')}`);
          } else if ((slot.skillIds?.length ?? 0) > 0) {
            summaryParts.push(`${slot.skillIds!.length}${t('roster_skill_count_unit')}`);
          }
          return (
            <div
              key={key}
              data-testid={`battle_team_roster_slot_${idx}`}
              style={{
                border: `1px solid ${colors.border}`,
                borderRadius: borderRadius.md,
                padding: spacing.xs,
                background: colors.surface,
                minHeight: 42,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 4 }}>
                <span style={{ fontSize: 11, color: colors.textTertiary }}>{idx + 1}.</span>
                <span style={{ ...typography.body, fontWeight: 600, color: colors.text, flex: 1 }}>
                  {slot.name ?? '—'}
                </span>
                {slot.isRandom && (
                  <span
                    style={{
                      fontSize: 10,
                      padding: '0 4px',
                      borderRadius: borderRadius.sm,
                      background: colors.primarySoft,
                      color: colors.primary,
                    }}
                  >
                    {t('roster_random_badge')}
                  </span>
                )}
              </div>
              {slot.formName && (
                <div style={{ fontSize: 11, color: colors.textTertiary }}>{slot.formName}</div>
              )}

              {compact ? (
                <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 2 }}>
                  {summaryParts.length ? summaryParts.join(' · ') : t('roster_unknown')}
                </div>
              ) : (
                <div style={{ marginTop: 3, display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <FieldRow label={t('roster_nature')} value={slot.natureName} t={t} />
                  <FieldRow
                    label={t('roster_bloodline')}
                    value={
                      slot.bloodlineType
                        ? slot.bloodlineElement
                          ? `${slot.bloodlineType}:${slot.bloodlineElement}`
                          : slot.bloodlineType
                        : null
                    }
                    t={t}
                  />
                  <FieldRow label={t('roster_trait')} value={slot.traitName} t={t} />
                  <FieldRow
                    label={t('roster_skills')}
                    value={
                      slot.skillNames.length
                        ? slot.skillNames.join(' / ')
                        : (slot.skillIds?.length ?? 0) > 0
                          ? // 云端 `myTeamConfig` 只有 id：显式标注「id 未映射」，不假装有名字
                            `${slot.skillIds!.length}${t('roster_skill_count_unit')}（${t('roster_skill_ids_only')}）`
                          : null
                    }
                    t={t}
                  />
                </div>
              )}

              <div
                style={{
                  marginTop: 3,
                  fontSize: 10,
                  color: PROVENANCE_COLOR[slot.provenance],
                }}
              >
                {t(PROVENANCE_KEY[slot.provenance])}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FieldRow({
  label,
  value,
  t,
}: {
  label: string;
  value: string | null;
  t: (k: string) => string;
}) {
  return (
    <div style={{ display: 'flex', gap: 4, fontSize: 11, lineHeight: 1.4 }}>
      <span style={{ color: colors.textTertiary, minWidth: 32, flex: 'none' }}>{label}</span>
      <span
        style={{
          color: value ? colors.textSecondary : colors.textTertiary,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {value ?? t('roster_unknown')}
      </span>
    </div>
  );
}
