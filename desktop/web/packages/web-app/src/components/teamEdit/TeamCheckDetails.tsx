/**
 * 队伍检查卡详情（ADR-380）：属性 / 速度 / 技能 / 威胁 / 打法。
 *
 * 只消费 `LineupAnalysis` 与现有纯函数（弱点/抵抗面），不复制游戏规则。
 * 技能详情不在这里——复用现有顶部 `SkillDetailPopup`。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-018（数值来自引擎）
 */
import {
  borderRadius,
  colors,
  costChart,
  getTypeName,
  spacing,
  tint,
  TypeIcon,
  typography,
} from '@loyshowdown/shared-ui';
import type { TypeChart } from '../../data/typeChartCatalog';
import type { SkillEntry } from '../../data/skillCatalog';
import type { Team } from '../../data/teamStore';
import type { LineupAnalysis } from '../../wasm/lineupAnalysis';
import { ALL_TYPES, teamResistanceCounts, teamWeaknessCounts } from '../../core/teamAnalysis';
import { costBins, type TeamCheckKey } from '../../core/teamCheckViewModel';
import type { AnalysisMember } from './TeamAnalysisCard';
import type { TeamPositionSummary } from '../../core/petPosition';

export interface TeamCheckDetailProps {
  cardKey: TeamCheckKey;
  analysis: LineupAnalysis | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  errorText?: string | null;
  team: Team;
  skillMap: Map<number, SkillEntry>;
  members: AnalysisMember[];
  positions?: TeamPositionSummary;
  chart: TypeChart;
  pinned: boolean;
  onOpenAnalysis: () => void;
  onJumpToSlot: (index: number) => void;
  t: (key: string, options?: Record<string, unknown>) => string;
}

/** 详情统一头部：标题 + 副行 + 固定/悬停提示（右侧留出常驻关闭按钮） */
function DetailHead({ title, sub, pinned, t }: { title: string; sub: string; pinned: boolean; t: TeamCheckDetailProps['t'] }) {
  return (
    <div style={{ padding: `${spacing.md}px ${spacing.md}px ${spacing.sm}px`, paddingRight: 40 }}>
      <div style={{ fontSize: typography.bodySmall.fontSize, fontWeight: 700, color: colors.text }}>{title}</div>
      <div style={{ fontSize: typography.captionSecondary.fontSize, color: colors.textTertiary, marginTop: 2 }}>{sub}</div>
      <div style={{ fontSize: typography.tiny.fontSize, color: colors.textTertiary, marginTop: spacing.sm, paddingTop: spacing.sm, borderTop: `1px solid ${colors.border}` }}>
        {pinned ? t('team_check_hint_pinned') : t('team_check_hint_peek_only')}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ padding: `0 ${spacing.md}px ${spacing.md}px` }}>
      <div style={{ fontSize: typography.captionSecondary.fontSize, fontWeight: 700, color: colors.textSecondary, marginBottom: spacing.xs }}>{title}</div>
      {children}
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <div style={{ fontSize: typography.caption.fontSize, color: colors.textTertiary }}>{text}</div>;
}

/** 属性详情：18 系三态 + 弱点/抵抗面 + 定位 */
function TypeDetail({ analysis, members, chart, positions, t }: Pick<TeamCheckDetailProps, 'analysis' | 'members' | 'chart' | 'positions' | 't'>) {
  const superSet = new Set(analysis?.profile.coverage.super_effective_types ?? []);
  const uncoveredSet = new Set(analysis?.profile.coverage.uncovered_types ?? []);
  const weakness = Object.entries(teamWeaknessCounts(chart, members)).sort((a, b) => b[1] - a[1]);
  const resistance = Object.entries(teamResistanceCounts(chart, members)).sort((a, b) => b[1] - a[1]);

  return (
    <>
      <Section title={t('team_check_detail_type_heading')}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: spacing.xs }}>
          {ALL_TYPES.map((type) => {
            const isSuper = superSet.has(type);
            const isCovered = !uncoveredSet.has(type);
            return (
              <span
                key={type}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  padding: `${spacing.hairline}px ${spacing.xs}px`,
                  borderRadius: borderRadius.r6,
                  fontSize: typography.tiny.fontSize,
                  background: isSuper ? tint(colors.success, 18) : isCovered ? colors.surfaceSecondary : 'transparent',
                  border: isSuper ? `1px solid ${tint(colors.success, 50)}` : '1px solid transparent',
                  color: isCovered ? colors.text : colors.textTertiary,
                  fontWeight: isSuper ? 700 : 400,
                }}
              >
                <TypeIcon type={type} size={14} />
                {getTypeName(t, type)}
              </span>
            );
          })}
        </div>
      </Section>

      <Section title={t('team_check_detail_weakness')}>
        {weakness.length === 0 ? (
          <Empty text={t('team_analysis_no_weakness')} />
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.xs }}>
            {weakness.map(([type, count]) => (
              <span key={type} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: `${spacing.chip}px ${spacing.s6}px`, borderRadius: borderRadius.r6, background: tint(colors.warning, 10), fontSize: typography.captionSecondary.fontSize, color: colors.text }}>
                <TypeIcon type={type} size={14} />
                {getTypeName(t, type)}
                {count > 1 && <span style={{ color: colors.warning, fontWeight: 700 }}>×{count}</span>}
              </span>
            ))}
          </div>
        )}
      </Section>

      <Section title={t('team_analysis_resistance')}>
        {resistance.length === 0 ? (
          <Empty text={t('team_analysis_no_resistance')} />
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.xs }}>
            {resistance.map(([type, count]) => (
              <span key={type} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: `${spacing.chip}px ${spacing.s6}px`, borderRadius: borderRadius.r6, background: tint(colors.success, 10), fontSize: typography.captionSecondary.fontSize, color: colors.text }}>
                <TypeIcon type={type} size={14} />
                {getTypeName(t, type)}
                {count > 1 && <span style={{ color: colors.success, fontWeight: 700 }}>×{count}</span>}
              </span>
            ))}
          </div>
        )}
      </Section>

      {positions && (
        <Section title={t('team_check_detail_position')}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.xs }}>
            {Object.entries(positions.positionCounts)
              .filter(([, count]) => count > 0)
              .map(([key, count]) => (
                <span key={key} style={{ fontSize: typography.captionSecondary.fontSize, padding: `${spacing.chip}px ${spacing.s6}px`, borderRadius: borderRadius.round, background: tint(colors.primary, 10), color: colors.primary, fontWeight: 600 }}>
                  {t(`team_analysis_pos_${key}`)}
                  {count > 1 ? ` ×${count}` : ''}
                </span>
              ))}
          </div>
        </Section>
      )}
    </>
  );
}

/** 速度详情：我方速度线（引擎 rows） */
function SpeedDetail({ analysis, t }: Pick<TeamCheckDetailProps, 'analysis' | 't'>) {
  const rows = (analysis?.speed.rows ?? [])
    .filter((row) => row.side === 'team')
    .sort((a, b) => (b.speed ?? b.speed_max ?? 0) - (a.speed ?? a.speed_max ?? 0));
  const percentiles = analysis?.speed.env_percentiles ?? [];
  return (
    <>
      <Section title={t('team_check_detail_speed_heading')}>
        {percentiles.length > 0 && (
          <div style={{ fontSize: typography.tiny.fontSize, color: colors.textTertiary, marginBottom: spacing.xs }}>
            {percentiles.map((p) => `${p.label} ${p.value}`).join(' · ')}
          </div>
        )}
        {rows.length === 0 ? (
          <Empty text={t('team_check_speed_empty')} />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
            {rows.map((row) => (
              <div key={`${row.side}-${row.slot}`} style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, fontSize: typography.caption.fontSize }}>
                <span style={{ width: 64, color: colors.textSecondary }}>{t('team_check_detail_slot', { n: row.slot + 1 })}</span>
                <span style={{ flex: 1, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.pet}</span>
                <span style={{ fontWeight: 700, color: colors.text, fontVariantNumeric: 'tabular-nums' }}>
                  {row.speed ?? (row.speed_min != null && row.speed_max != null ? `${row.speed_min}~${row.speed_max}` : '—')}
                </span>
                {row.percentile != null && <span style={{ width: 42, textAlign: 'right', color: colors.textSecondary }}>{Math.round(row.percentile * 100)}%</span>}
              </div>
            ))}
          </div>
        )}
      </Section>
    </>
  );
}

/** 费用分布柱状图（0..7 费） */
function CostChart({ bins, t }: { bins: number[]; t: TeamCheckDetailProps['t'] }) {
  const max = Math.max(...bins, 1);
  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${bins.length}, minmax(0, 1fr))`, gap: costChart.gap, alignItems: 'end', height: costChart.height }}>
        {bins.map((count, fee) => (
          <div key={fee} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%', gap: 2 }}>
            <span style={{ fontSize: typography.tiny.fontSize, color: colors.textSecondary, fontVariantNumeric: 'tabular-nums', lineHeight: 1 }}>{count || ''}</span>
            <span style={{ width: '100%', flex: 1, display: 'flex', alignItems: 'flex-end', background: colors.surfaceSecondary, borderRadius: 3, overflow: 'hidden' }}>
              <i
                style={{
                  display: 'block',
                  width: '100%',
                  height: count ? `${Math.max(8, (count / max) * 100)}%` : 0,
                  borderRadius: '3px 3px 0 0',
                  background: fee >= 6 ? colors.error : fee >= 4 ? colors.warning : colors.primary,
                }}
              />
            </span>
            <span style={{ fontSize: typography.tiny.fontSize, color: colors.textTertiary, lineHeight: 1 }}>{fee}</span>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: typography.tiny.fontSize, color: colors.textTertiary, marginTop: spacing.xs }}>
        <span>{t('team_check_detail_cost_axis', { max: bins.length - 1 })}</span>
        <span>{t('team_check_detail_cost_total', { n: bins.reduce((a, b) => a + b, 0) })}</span>
      </div>
    </>
  );
}

/** 技能详情：费用柱状图 + 逐宠费用 + 待检查槽位 */
function SkillDetail({ team, skillMap, analysis, onJumpToSlot, t }: Pick<TeamCheckDetailProps, 'team' | 'skillMap' | 'analysis' | 'onJumpToSlot' | 't'>) {
  const bins = costBins(team, skillMap);
  const incomplete = new Set(
    team.slots.flatMap((slot, index) => {
      if (!slot.pet) return [];
      const missing = slot.pet.skills.length < 4 || slot.pet.skills.some((id) => !skillMap.has(id));
      return missing ? [index] : [];
    }),
  );

  return (
    <>
      <Section title={t('team_check_detail_cost_heading')}>
        <CostChart bins={bins} t={t} />
      </Section>

      <Section title={t('team_check_detail_per_pet')}>
        {team.slots.map((slot, index) => {
          const pet = slot.pet;
          if (!pet) return null;
          const skills = pet.skills.map((id) => skillMap.get(id)).filter((s): s is SkillEntry => Boolean(s));
          const avg = skills.length ? skills.reduce((sum, s) => sum + s.costBase, 0) / skills.length : 0;
          return (
            <div key={slot.slotId} style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, padding: `${spacing.xs}px 0`, borderTop: index === 0 ? 'none' : `1px solid ${colors.border}` }}>
              <span style={{ width: 62, fontSize: typography.caption.fontSize, fontWeight: 600, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pet.name}</span>
              <span style={{ display: 'flex', flexWrap: 'wrap', gap: 3, flex: 1 }}>
                {skills.map((skill) => (
                  <span
                    key={skill.id}
                    title={skill.name}
                    style={{
                      fontSize: typography.tiny.fontSize,
                      padding: `${spacing.hairline}px ${spacing.xs}px`,
                      borderRadius: borderRadius.sm,
                      background: skill.costBase >= 6 ? tint(colors.error, 10) : skill.costBase >= 4 ? tint(colors.warning, 10) : colors.surfaceSecondary,
                      color: skill.costBase >= 6 ? colors.error : skill.costBase >= 4 ? colors.warning : colors.textSecondary,
                      fontWeight: skill.costBase >= 4 ? 700 : 400,
                    }}
                  >
                    {skill.name} {skill.costBase}
                  </span>
                ))}
              </span>
              <span style={{ marginLeft: 'auto', fontSize: typography.tiny.fontSize, color: colors.textSecondary, fontVariantNumeric: 'tabular-nums' }}>{t('team_check_detail_avg', { avg: avg.toFixed(1) })}</span>
            </div>
          );
        })}
      </Section>

      <Section title={t('team_check_detail_incomplete')}>
        {incomplete.size === 0 ? (
          <Empty text={t('team_check_detail_all_filled')} />
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.xs }}>
            {[...incomplete].map((index) => (
              <button
                key={index}
                type="button"
                onClick={() => onJumpToSlot(index)}
                style={{ fontSize: typography.captionSecondary.fontSize, padding: `${spacing.chip}px ${spacing.s6}px`, borderRadius: borderRadius.round, border: 'none', background: tint(colors.warning, 10), color: colors.warning, cursor: 'pointer' }}
              >
                {t('team_check_detail_slot', { n: index + 1 })} · {t('team_check_detail_jump')}
              </button>
            ))}
          </div>
        )}
      </Section>

      <Section title={t('team_check_detail_note')}>
        <div style={{ fontSize: typography.tiny.fontSize, color: colors.textTertiary, lineHeight: 1.55 }}>
          {t('team_check_detail_cost_rule')}
          {analysis?.profile.energy.high_cost_count != null && (
            <> · {t('team_check_skill_sub', { n: analysis.profile.energy.high_cost_count })}</>
          )}
        </div>
      </Section>
    </>
  );
}

/** 威胁详情 */
function ThreatDetail({ analysis, onOpenAnalysis, t }: Pick<TeamCheckDetailProps, 'analysis' | 'onOpenAnalysis' | 't'>) {
  const threats = analysis?.threats ?? [];
  return (
    <>
      <Section title={t('team_check_detail_threat_heading')}>
        {threats.length === 0 ? (
          <Empty text={t('team_check_detail_threat_empty')} />
        ) : (
          threats.map((threat, index) => (
            <div key={`${threat.threat}-${index}`} style={{ padding: `${spacing.s6}px 0`, borderTop: index === 0 ? 'none' : `1px solid ${colors.border}` }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, fontSize: typography.caption.fontSize, fontWeight: 700, color: colors.text }}>
                {threat.threat_types[0] && <TypeIcon type={threat.threat_types[0]} size={14} />}
                {threat.threat}
              </div>
              {threat.answers.length === 0 ? (
                <div style={{ fontSize: typography.captionSecondary.fontSize, color: colors.error, marginTop: 3 }}>{t('team_check_detail_threat_no_answer')}</div>
              ) : (
                threat.answers.map((answer) => (
                  <div key={`${threat.threat}-${answer.slot}`} style={{ fontSize: typography.captionSecondary.fontSize, color: colors.textSecondary, marginTop: 3 }}>
                    · {answer.pet}「{answer.skill}」{t('team_check_detail_answer', { kills: answer.kills_in, hits: answer.survives_hits })}
                    <span style={{ marginLeft: spacing.xs, color: answer.assessment === '稳定解' ? colors.success : answer.assessment === '无解' ? colors.error : colors.warning }}>
                      {answer.assessment}
                    </span>
                  </div>
                ))
              )}
            </div>
          ))
        )}
      </Section>
      <Section title="">
        <button type="button" onClick={onOpenAnalysis} style={{ fontSize: typography.caption.fontSize, fontWeight: 600, padding: `${spacing.s6}px ${spacing.md}px`, borderRadius: borderRadius.md, border: `1px solid ${colors.primary}`, background: 'transparent', color: colors.primary, cursor: 'pointer' }}>
          {t('team_check_detail_open_analysis')}
        </button>
      </Section>
    </>
  );
}

/** 打法详情 */
function TacticDetail({ analysis, onOpenAnalysis, t }: Pick<TeamCheckDetailProps, 'analysis' | 'onOpenAnalysis' | 't'>) {
  const tactical = analysis?.tactical;
  return (
    <>
      {tactical && tactical.pressure.length > 0 && (
        <Section title={t('team_check_detail_pressure')}>
          {tactical.pressure.map((dim) => (
            <div key={dim.kind} style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, padding: `${spacing.chip}px 0`, fontSize: typography.captionSecondary.fontSize }} title={dim.evidence.join('；')}>
              <span style={{ width: 44, color: colors.textSecondary }}>{dim.label}</span>
              <span style={{ flex: 1, height: 6, borderRadius: 3, background: colors.surfaceSecondary, overflow: 'hidden' }}>
                <i style={{ display: 'block', height: '100%', width: `${Math.max(0, Math.min(100, dim.score * 100))}%`, background: colors.primary }} />
              </span>
              <span style={{ width: 26, textAlign: 'right', color: colors.textSecondary, fontVariantNumeric: 'tabular-nums' }}>{Math.round(dim.score * 100)}</span>
            </div>
          ))}
        </Section>
      )}

      {tactical?.roles && (tactical.roles.starters.length > 0 || tactical.roles.finishers.length > 0) && (
        <Section title={t('team_check_detail_roles')}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.xs }}>
            {tactical.roles.starters.map((role) => (
              <span key={`s-${role.slot}`} style={{ fontSize: typography.captionSecondary.fontSize, padding: `${spacing.chip}px ${spacing.s6}px`, borderRadius: borderRadius.round, background: tint(colors.primary, 10), color: colors.primary }}>
                {t('team_check_detail_starter', { pet: role.pet })}
              </span>
            ))}
            {tactical.roles.finishers.map((role) => (
              <span key={`f-${role.slot}`} style={{ fontSize: typography.captionSecondary.fontSize, padding: `${spacing.chip}px ${spacing.s6}px`, borderRadius: borderRadius.round, background: tint(colors.success, 10), color: colors.success }}>
                {t('team_check_detail_finisher', { pet: role.pet })}
              </span>
            ))}
          </div>
        </Section>
      )}

      {tactical?.wish_power?.active && (
        <Section title={t('team_check_detail_wish')}>
          <div style={{ fontSize: typography.captionSecondary.fontSize, color: colors.textSecondary, lineHeight: 1.55 }}>
            {tactical.wish_power.resonance ? `${tactical.wish_power.resonance} · ` : ''}
            {t('team_check_detail_wish_covered', { n: tactical.wish_power.covered_types.length })}
          </div>
        </Section>
      )}

      {analysis?.summary.biggest_risk && (
        <Section title={t('team_check_detail_risk')}>
          <div style={{ fontSize: typography.caption.fontSize, color: colors.warning }}>{analysis.summary.biggest_risk}</div>
        </Section>
      )}

      <Section title="">
        <button type="button" onClick={onOpenAnalysis} style={{ fontSize: typography.caption.fontSize, fontWeight: 600, padding: `${spacing.s6}px ${spacing.md}px`, borderRadius: borderRadius.md, border: `1px solid ${colors.primary}`, background: 'transparent', color: colors.primary, cursor: 'pointer' }}>
          {t('team_check_detail_open_analysis')}
        </button>
      </Section>
    </>
  );
}

/** 详情入口：按卡片 key 分发 */
export function TeamCheckDetail(props: TeamCheckDetailProps) {
  const { cardKey, analysis, status, errorText, team, skillMap, members, positions, chart, pinned, onOpenAnalysis, onJumpToSlot, t } = props;
  const titleKey: Record<TeamCheckKey, string> = {
    type: 'team_check_title_type',
    speed: 'team_check_title_speed',
    skill: 'team_check_title_skill',
    threat: 'team_check_title_threat',
    tactic: 'team_check_title_tactic',
  };
  const title = t(titleKey[cardKey]);

  if (status === 'error') {
    return (
      <>
        <DetailHead title={title} sub={t('team_check_engine_error')} pinned={pinned} t={t} />
        <Section title="">{errorText || t('team_check_engine_error_hint')}</Section>
      </>
    );
  }
  if (status !== 'ready' || !analysis) {
    return (
      <>
        <DetailHead title={title} sub={t('team_check_loading')} pinned={pinned} t={t} />
        <Section title="">{t('team_check_loading_hint')}</Section>
      </>
    );
  }

  return (
    <>
      <DetailHead
        title={title}
        sub={
          cardKey === 'type'
            ? t('team_check_type_sub', { super: analysis.profile.coverage.super_effective_types.length, covered: 18 - analysis.profile.coverage.uncovered_types.length })
            : cardKey === 'speed'
              ? t('team_check_speed_sub')
              : cardKey === 'skill'
                ? t('team_check_skill_sub', { n: analysis.profile.energy.high_cost_count })
                : cardKey === 'threat'
                  ? t('team_check_threat_sub')
                  : t('team_check_tactic_sub')
        }
        pinned={pinned}
        t={t}
      />
      {cardKey === 'type' && <TypeDetail analysis={analysis} members={members} chart={chart} positions={positions} t={t} />}
      {cardKey === 'speed' && <SpeedDetail analysis={analysis} t={t} />}
      {cardKey === 'skill' && <SkillDetail team={team} skillMap={skillMap} analysis={analysis} onJumpToSlot={onJumpToSlot} t={t} />}
      {cardKey === 'threat' && <ThreatDetail analysis={analysis} onOpenAnalysis={onOpenAnalysis} t={t} />}
      {cardKey === 'tactic' && <TacticDetail analysis={analysis} onOpenAnalysis={onOpenAnalysis} t={t} />}
    </>
  );
}
