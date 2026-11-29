/**
 * 配队分析报告：只读区块（结论 / 宠物卡 / 速度 / 威胁 / 计划 / 数据质量）。
 *
 * 仅渲染引擎输出（L1-003）；所有颜色/间距/圆角走 shared-ui 令牌（L1-007）。
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius, typography } from '@loyshowdown/shared-ui';
import type { Team } from '../../../data/teamStore';
import type { SkillEntry } from '../../../data/skillCatalog';
import type { LineupAnalysis, Optimization } from '../../../wasm/lineupAnalysis';
import { ivSummary } from '../ivSummary';

const CATEGORY_LABEL: Record<string, string> = {
  pet_swap: '精灵',
  nature: '性格',
  iv: '个体',
  bloodline: '血脉',
  skill: '技能',
};

const PACKAGE_ROLE_LABEL: Record<string, string> = {
  carrier: '核心',
  enabler: '铺垫',
  payoff: '收益',
  support: '辅助',
  weather: '天气',
};

export function SectionCard({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section
      data-testid={testId}
      style={{
        background: colors.surface,
        border: `1px solid ${colors.border}`,
        borderRadius: borderRadius.lg,
        padding: spacing.md,
        marginBottom: spacing.md,
      }}
    >
      <h3 style={{ ...typography.body, margin: `0 0 ${spacing.sm}px`, fontWeight: 700, color: colors.text }}>{title}</h3>
      {children}
    </section>
  );
}

export function SummarySection({ analysis }: { analysis: LineupAnalysis }) {
  const { summary, projection } = analysis;
  const archetype = summary.archetype.primary;
  return (
    <SectionCard title="打法定位" testId="lineup_summary">
      <div style={{ fontSize: 15, fontWeight: 700, color: colors.primary, marginBottom: 6 }}>
        {archetype.label}
        {summary.archetype.secondary ? ` / ${summary.archetype.secondary.label}` : ''}
        <span style={{ fontSize: 12, fontWeight: 400, color: colors.textSecondary, marginLeft: 8 }}>
          置信 {Math.round(archetype.confidence * 100)}%
        </span>
      </div>
      <p style={{ fontSize: 13, lineHeight: 1.6, color: colors.text, margin: `0 0 ${spacing.sm}px` }}>{summary.headline}</p>
      {summary.win_conditions.map((wc, i) => (
        <div key={`${wc.kind}-${i}`} style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>
          · <strong style={{ color: colors.text }}>胜负手</strong>：{wc.text}
        </div>
      ))}
      {summary.biggest_risk && (
        <div style={{ fontSize: 12, color: colors.error, marginTop: 6 }}>最大风险：{summary.biggest_risk}</div>
      )}
      <div style={{ marginTop: spacing.sm, padding: spacing.sm, background: colors.surfaceSecondary, borderRadius: borderRadius.md, fontSize: 12, color: colors.textSecondary }}>
        若全部应用：速度中位 {projection.before.speed_band.median}→{projection.after.speed_band.median}；
        克制覆盖 {projection.before.coverage_count}→{projection.after.coverage_count}；
        有应答威胁 {projection.before.threat_answers}→{projection.after.threat_answers}
        {projection.notes.length > 0 && <div style={{ marginTop: 4 }}>{projection.notes.join('；')}</div>}
      </div>
    </SectionCard>
  );
}

/** 队伍核心包：先告诉用户「这套队伍靠什么赢、哪些槽位不能拆」。 */
export function PackageSection({ analysis }: { analysis: LineupAnalysis }) {
  const packages = analysis.packages ?? [];
  if (packages.length === 0) return null;
  return (
    <SectionCard title="队伍核心包" testId="lineup_packages">
      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
        {packages.map((pkg) => (
          <div
            key={pkg.id}
            data-testid={`lineup_package_${pkg.id}`}
            style={{
              border: `1px solid ${pkg.missing.length > 0 ? colors.warning : colors.primary}`,
              borderRadius: borderRadius.md,
              padding: spacing.sm,
              background: colors.surface,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: colors.text }}>{pkg.name}</span>
              <span style={{ fontSize: 10, color: colors.textSecondary }}>
                置信 {Math.round(pkg.confidence * 100)}%
              </span>
              {pkg.missing.length > 0 && (
                <span style={{ fontSize: 10, color: colors.warning }}>缺件 {pkg.missing.length}</span>
              )}
            </div>
            <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 4, lineHeight: 1.55 }}>
              <div>
                核心：
                {pkg.core
                  .map((m) => `槽${m.slot + 1} ${m.pet}（${PACKAGE_ROLE_LABEL[m.role] ?? m.role}）`)
                  .join(' / ')}
              </div>
              <div>胜负手：{pkg.win_condition}</div>
              {pkg.locked_skills.length > 0 && (
                <div>
                  不可替换技能：
                  {pkg.locked_skills.map((l) => `槽${l.slot + 1}「${l.skill}」`).join(' / ')}
                </div>
              )}
              {pkg.missing.length > 0 && (
                <div style={{ color: colors.warning }}>缺件：{pkg.missing.join('；')}</div>
              )}
              {pkg.notes.map((n) => (
                <div key={n}>· {n}</div>
              ))}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
              {pkg.core.flatMap((m) =>
                m.evidence.map((e) => (
                  <span
                    key={`${m.slot}-${e}`}
                    style={{
                      fontSize: 10,
                      padding: '2px 6px',
                      borderRadius: borderRadius.full,
                      background: colors.surfaceSecondary,
                      color: colors.textSecondary,
                    }}
                  >
                    {e}
                  </span>
                )),
              )}
            </div>
          </div>
        ))}
      </div>
    </SectionCard>
  );
}

/** 通用战术画像（P5）：压力六维 / 起点终点 / 有效种族值 / MU 姿态 / 愿力经济学。 */
export function TacticalSection({ analysis }: { analysis: LineupAnalysis }) {
  const t = analysis.tactical;
  if (!t) return null;
  const stanceLabel: Record<string, string> = { steady: '稳扎稳打', gamble: '大胆猜拳' };
  return (
    <SectionCard title="通用战术画像" testId="lineup_tactical">
      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
        {/* 压力六维 */}
        <div data-testid="lineup_tactical_pressure">
          <div style={{ fontSize: 12, fontWeight: 700, color: colors.text, marginBottom: 4 }}>压力六维</div>
          {t.pressure.map((p) => (
            <div key={p.kind} style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: 2 }}>
              <span style={{ width: 84, fontSize: 11, color: colors.text }}>{p.label}</span>
              <div style={{ flex: 1, height: 6, background: colors.surfaceSecondary, borderRadius: borderRadius.full }}>
                <div
                  data-testid={`lineup_tactical_pressure_${p.kind}`}
                  style={{ width: `${Math.round(Math.max(0, Math.min(1, p.score)) * 100)}%`, height: '100%', background: colors.primary, borderRadius: borderRadius.full }}
                />
              </div>
              <span style={{ width: 36, fontSize: 10, color: colors.textSecondary, textAlign: 'right' }}>
                {Math.round(p.score * 100)}%
              </span>
              <span style={{ flex: 2, fontSize: 10, color: colors.textSecondary }}>{p.evidence[0]}</span>
            </div>
          ))}
        </div>
        {/* 起点终点 */}
        <div data-testid="lineup_tactical_roles">
          <div style={{ fontSize: 12, fontWeight: 700, color: colors.text, marginBottom: 4 }}>起点 / 终点</div>
          {t.roles.starters.length > 0 && (
            <div style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.6 }}>
              首发（起点）：{t.roles.starters.map((r) => `${r.pet}（${r.why}）`).join('；')}
            </div>
          )}
          {t.roles.finishers.length > 0 && (
            <div style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.6 }}>
              终点：{t.roles.finishers.map((r) => `${r.pet}（${r.why}）`).join('；')}
            </div>
          )}
          {t.roles.notes.map((n) => (
            <div key={n} style={{ fontSize: 10, color: colors.warning }}>· {n}</div>
          ))}
        </div>
        {/* 有效种族值 */}
        <div data-testid="lineup_tactical_bst">
          <div style={{ fontSize: 12, fontWeight: 700, color: colors.text, marginBottom: 4 }}>
            有效种族值（去掉用不到的攻击项）：{t.effective_bst.team_effective} / {t.effective_bst.team_raw}
          </div>
          <div style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.6 }}>
            {t.effective_bst.rows
              .map((r) => `${r.pet} ${r.effective}${r.dropped.length > 0 ? `（去${r.dropped.join('/')}）` : ''}`)
              .join('；')}
          </div>
        </div>
        {/* MU 姿态 */}
        {t.meta_stance.length > 0 && (
          <div data-testid="lineup_tactical_stance">
            <div style={{ fontSize: 12, fontWeight: 700, color: colors.text, marginBottom: 4 }}>对阵环境打法</div>
            {t.meta_stance.map((m) => (
              <div key={m.enemy} style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.6 }}>
                <span
                  style={{
                    color: m.stance === 'steady' ? colors.success : colors.warning,
                    fontWeight: 700,
                  }}
                >
                  [{stanceLabel[m.stance] ?? m.stance}]
                </span>{' '}
                {m.enemy} —— {m.why[0]}
                {m.why.length > 1 ? `（${m.why.slice(1).join('；')}）` : ''}
              </div>
            ))}
          </div>
        )}
        {/* 能耗账（P5.1：对齐同行「能量」四卡 + 费用曲线 + 逐只待检查） */}
        <div data-testid="lineup_tactical_energy">
          <div style={{ fontSize: 12, fontWeight: 700, color: colors.text, marginBottom: 4 }}>能量</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginBottom: 6 }}>
            {[
              { label: '技能平均能量消耗', value: analysis.profile.energy.avg_cost.toFixed(2), star: true },
              { label: '精灵携带 0 费技能', value: analysis.profile.energy.zero_cost_pets },
              { label: '精灵可回复能量', value: analysis.profile.energy.energy_recovery_pets },
              { label: '应对技能', value: analysis.profile.energy.counter_skills },
            ].map((card) => (
              <div
                key={card.label}
                data-testid={`lineup_energy_card_${card.label}`}
                style={{
                  flex: '1 1 40%',
                  border: `1px solid ${colors.border}`,
                  borderRadius: borderRadius.md,
                  padding: spacing.sm,
                  background: colors.surfaceSecondary,
                }}
              >
                <div style={{ fontSize: 16, fontWeight: 700, color: colors.text }}>
                  {card.star ? '★ ' : ''}
                  {card.value}
                </div>
                <div style={{ fontSize: 10, color: colors.textSecondary }}>{card.label}</div>
              </div>
            ))}
          </div>
          {/* 费用曲线柱状图：横轴 0/1/2/3/4+ 费，纵轴技能数（卡牌游戏法力曲线视角） */}
          <div
            data-testid="lineup_energy_curve"
            style={{
              display: 'flex',
              alignItems: 'flex-end',
              gap: spacing.sm,
              height: 108,
              padding: `${spacing.xs}px 0`,
              marginBottom: spacing.xs,
            }}
          >
            {analysis.profile.energy.cost_curve.map((b) => {
              const max = Math.max(...analysis.profile.energy.cost_curve.map((x) => x.count), 1);
              const height = b.count === 0 ? 2 : Math.max(10, Math.round((64 * b.count) / max));
              const barColor =
                b.label === '4+' ? colors.warning : b.label === '0' ? colors.textTertiary : colors.primary;
              return (
                <div
                  key={b.label}
                  data-testid={`lineup_energy_curve_${b.label}`}
                  style={{
                    flex: 1,
                    height: '100%',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'flex-end',
                  }}
                  title={`${b.label} 费技能 ${b.count} 个`}
                >
                  <span style={{ fontSize: 10, color: b.count > 0 ? colors.text : colors.textTertiary }}>
                    {b.count}
                  </span>
                  <div
                    style={{
                      width: '62%',
                      height,
                      background: barColor,
                      borderRadius: `${borderRadius.sm} ${borderRadius.sm} 0 0`,
                      opacity: b.count === 0 ? 0.35 : 1,
                    }}
                  />
                  <span style={{ fontSize: 10, color: colors.textSecondary, marginTop: spacing.chip }}>
                    {b.label}费
                  </span>
                </div>
              );
            })}
          </div>
          <div style={{ fontSize: 10, color: colors.textTertiary, marginBottom: spacing.xs }}>
            费用曲线：技能数按费用分布（柱高 = 技能数；4 费以上 {analysis.profile.energy.high_cost_count} 个）
          </div>
          <div style={{ fontSize: 10, color: colors.textSecondary, marginBottom: 4 }}>
            技能均有能量消耗。对手使用对应类型（攻击、防御或状态）的技能时，应对技能会先手发动。
          </div>
          {analysis.profile.energy.checks.length > 0 && (
            <div>
              <div style={{ fontSize: 12, fontWeight: 700, color: colors.text, margin: '6px 0 4px' }}>待检查</div>
              {analysis.profile.energy.checks.map((c) => (
                <div
                  key={`${c.slot}-${c.pet}`}
                  data-testid={`lineup_energy_check_${c.slot}`}
                  style={{
                    border: `1px solid ${colors.warning}`,
                    borderRadius: borderRadius.md,
                    padding: spacing.sm,
                    marginBottom: 6,
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 700, color: colors.text }}>
                    {c.pet} <span style={{ fontSize: 10, color: colors.warning, fontWeight: 400 }}>{c.issues.join(' · ')}</span>
                  </div>
                  <div style={{ fontSize: 10, color: colors.textSecondary, lineHeight: 1.55 }}>{c.advice}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 愿力经济学 */}
        <div data-testid="lineup_tactical_wish">
          <div style={{ fontSize: 12, fontWeight: 700, color: colors.text, marginBottom: 4 }}>
            愿力经济学{t.wish_power.resonance ? `（共鸣：${t.wish_power.resonance}${t.wish_power.active ? '' : '，愿力冲击未激活'}）` : ''}
          </div>
          {t.wish_power.rows.length > 0 && (
            <div style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.6 }}>
              愿力面：{t.wish_power.rows.map((r) => `${r.pet}[${r.bloodline}]`).join('、')}（覆盖{' '}
              {t.wish_power.covered_types.join('、') || '无'}）
            </div>
          )}
          {t.wish_power.exchanges.map((e) => (
            <div key={e} style={{ fontSize: 11, color: colors.warning }}>· {e}</div>
          ))}
          {t.wish_power.notes.map((n) => (
            <div key={n} style={{ fontSize: 10, color: colors.textSecondary }}>· {n}</div>
          ))}
        </div>
      </div>
    </SectionCard>
  );
}

/** 打法知识（人工种子库）：给“为什么这样打”的叙事，不给数值结论。 */
export function PlaybookSection({ analysis }: { analysis: LineupAnalysis }) {
  const list = analysis.playbooks ?? [];
  if (list.length === 0) return null;
  return (
    <SectionCard title="打法知识（种子库）" testId="lineup_playbooks">
      {list.map((p) => (
        <div key={p.id} style={{ borderTop: `1px solid ${colors.border}`, paddingTop: 6, marginTop: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: colors.text }}>{p.title}</span>
            <span style={{ fontSize: 10, color: colors.textTertiary }}>{p.confidence} · 匹配 {p.score}</span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 3 }}>
            {p.why.map((w) => (
              <span
                key={w}
                style={{
                  fontSize: 10,
                  padding: '2px 6px',
                  borderRadius: borderRadius.full,
                  background: colors.surfaceSecondary,
                  color: colors.textSecondary,
                }}
              >
                {w}
              </span>
            ))}
          </div>
          <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 4, lineHeight: 1.6 }}>
            <div>胜负手：{p.win_condition}</div>
            <div>开局：{p.opening_plan}</div>
            <div>首发：{p.lead_rule}</div>
          </div>
        </div>
      ))}
    </SectionCard>
  );
}

export function PetGrid({
  analysis,
  team,
  skillMap,
}: {
  analysis: LineupAnalysis;
  team: Team;
  skillMap: Map<number, SkillEntry>;
}) {
  const { t } = useTranslation();
  // 核心包锁定槽：不能换精灵（字段微调仍可），卡片给「核心包」角标
  const lockedSlots = new Set((analysis.packages ?? []).flatMap((p) => p.locked_slots));
  const bySlot = new Map<number, Optimization[]>();
  for (const opt of analysis.optimizations) {
    const list = bySlot.get(opt.slot) ?? [];
    list.push(opt);
    bySlot.set(opt.slot, list);
  }
  return (
    <SectionCard title="阵容与修改点" testId="lineup_pets">
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: spacing.sm }}>
        {analysis.pets.map((pet) => {
          const opts = bySlot.get(pet.slot) ?? [];
          const categories = [...new Set(opts.map((o) => o.category))];
          const slotPet = team.slots[pet.slot]?.pet;
          const skillNames = (slotPet?.skills ?? [])
            .map((id) => skillMap.get(id)?.name)
            .filter((n): n is string => Boolean(n));
          return (
            <div
              key={pet.slot}
              data-testid={`lineup_pet_${pet.slot}`}
              style={{
                border: `1px solid ${opts.length > 0 ? colors.primary : colors.border}`,
                borderRadius: borderRadius.md,
                padding: spacing.sm,
                background: opts.length > 0 ? `${colors.primary}0d` : colors.surface,
              }}
            >
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                {slotPet?.iconUrl ? (
                  <img src={slotPet.iconUrl} alt="" width={40} height={40} style={{ borderRadius: borderRadius.full, objectFit: 'cover' }} />
                ) : (
                  <div style={{ width: 40, height: 40, borderRadius: borderRadius.full, background: colors.surfaceSecondary }} />
                )}
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {pet.name}
                    </div>
                    {lockedSlots.has(pet.slot) && (
                      <span
                        style={{
                          fontSize: 9,
                          padding: '1px 5px',
                          borderRadius: borderRadius.full,
                          background: colors.primary,
                          color: colors.onPrimary,
                          flexShrink: 0,
                        }}
                      >
                        核心包·不可换
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 11, color: colors.textSecondary }}>
                    {pet.speed != null ? `速度 ${pet.speed}` : '速度未知'} · 槽{pet.slot + 1}
                  </div>
                </div>
              </div>
              <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 6, lineHeight: 1.5 }}>
                <div>性格：{slotPet?.nature ?? '未设置'}</div>
                {/* 个体值是可修改项，必须与性格/血脉/技能同列展示（用户 2026-11-20 实机反馈） */}
                <div>个体：{ivSummary(slotPet?.ivs, t, { withValue: true })}</div>
                <div>血脉：{slotPet?.bloodline ?? '无'}</div>
                <div>技能：{skillNames.length ? skillNames.join(' / ') : '未配置'}</div>
              </div>
              {/* 特性是固定项、不可修改，不在「阵容与修改点」呈现（用户 2026-11-20 实机反馈） */}
              {categories.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                  {categories.map((c) => (
                    <span key={c} style={{ fontSize: 10, padding: '2px 6px', borderRadius: borderRadius.full, background: colors.primary, color: colors.onPrimary }}>
                      建议·{CATEGORY_LABEL[c] ?? c} {opts.filter((o) => o.category === c).length}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </SectionCard>
  );
}

export function SpeedSectionView({ analysis }: { analysis: LineupAnalysis }) {
  const rows = [...analysis.speed.rows].sort((a, b) => (b.speed ?? b.speed_max ?? 0) - (a.speed ?? a.speed_max ?? 0));
  return (
    <SectionCard title="速度线" testId="lineup_speed">
      <div style={{ fontSize: 11, color: colors.textSecondary, marginBottom: 6 }}>
        {analysis.speed.env_percentiles.map((p) => `${p.label} ${p.value}`).join(' · ')}
      </div>
      {analysis.speed.order_mode === 'inverted_if_dreamland' && (
        <div style={{ fontSize: 11, color: colors.warning, marginBottom: 4 }}>
          速度顺序：霞光梦境生效时反转（慢者先手；priority/应对不受影响）
        </div>
      )}
      {analysis.speed.notes.map((note) => (
        <div key={note} style={{ fontSize: 11, color: colors.textSecondary, marginBottom: 4 }}>
          · {note}
        </div>
      ))}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {rows.map((row) => (
          <div key={`${row.side}-${row.slot}`} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
            <span style={{ width: 52, color: colors.textSecondary }}>{row.side === 'team' ? '我方' : '敌方'}槽{row.slot + 1}</span>
            <span style={{ flex: 1, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.pet}</span>
            <span style={{ fontWeight: 700, color: colors.text }}>
              {row.speed ?? `${row.speed_min ?? '?'}~${row.speed_max ?? '?'}`}
            </span>
            {row.percentile != null && (
              <span style={{ width: 42, textAlign: 'right', color: colors.textSecondary }}>{Math.round(row.percentile * 100)}%</span>
            )}
          </div>
        ))}
      </div>
    </SectionCard>
  );
}

export function ThreatSectionView({ analysis }: { analysis: LineupAnalysis }) {
  return (
    <SectionCard title="威胁与应答" testId="lineup_threats">
      {analysis.threats.length === 0 ? (
        <div style={{ fontSize: 12, color: colors.textSecondary }}>未提供威胁池，无法生成威胁应答。</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          {analysis.threats.map((row) => (
            <div key={row.threat} style={{ borderTop: `1px solid ${colors.border}`, paddingTop: 6 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: colors.text }}>
                {row.threat}
                <span style={{ fontSize: 11, fontWeight: 400, color: colors.textSecondary, marginLeft: 6 }}>
                  {row.threat_types.join('/')}
                </span>
              </div>
              {row.answers.length === 0 ? (
                <div style={{ fontSize: 12, color: colors.error }}>无稳定解（需要换人或调整配置）</div>
              ) : (
                row.answers.map((a) => (
                  <div key={`${row.threat}-${a.slot}`} style={{ fontSize: 12, color: colors.textSecondary, marginTop: 3 }}>
                    · {a.pet}「{a.skill}」：{a.kills_in <= 2 ? `确${a.kills_in}` : '两发内不确'} / 可接 {a.survives_hits >= 9 ? '≥9' : a.survives_hits} 发
                    <span style={{ marginLeft: 6, color: a.assessment === '稳定解' ? colors.success : a.assessment === '无解' ? colors.error : colors.warning }}>
                      {a.assessment}
                    </span>
                  </div>
                ))
              )}
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  );
}

export function MatchupSectionView({ analysis }: { analysis: LineupAnalysis }) {
  const matchup = analysis.matchup;
  if (!matchup) return null;
  const byOur = new Map<number, typeof matchup.matrix>();
  for (const cell of matchup.matrix) {
    const list = byOur.get(cell.our_slot) ?? [];
    list.push(cell);
    byOur.set(cell.our_slot, list);
  }
  const colorOf = (assessment: string) =>
    assessment === '优势' ? colors.success : assessment === '劣势' ? colors.error : colors.warning;
  return (
    <SectionCard title="赛前对位（本局敌方）" testId="lineup_matchup">
      <div style={{ fontSize: 11, color: colors.textSecondary, marginBottom: 6 }}>
        敌方原型：{matchup.opponent_archetype.primary.label || '未知'}
        {matchup.lead_candidates.length > 0 && (
          <> · 首发候选：{matchup.lead_candidates.map((c) => `${c.pet}（槽${c.slot + 1}）`).join(' / ')}</>
        )}
      </div>

      {matchup.our_lead_answers.length > 0 && (
        <div style={{ marginBottom: spacing.sm }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: colors.text, marginBottom: 3 }}>我方怎么开</div>
          {matchup.our_lead_answers.map((a) => (
            <div key={`${a.enemy_slot}-${a.our_slot}`} style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 2 }}>
              · 敌方「{a.enemy_lead}」首发 → 我方「{a.our_pet}」：{a.plan.join('；')}
            </div>
          ))}
        </div>
      )}

      <div style={{ marginBottom: spacing.sm }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: colors.text, marginBottom: 3 }}>对位矩阵</div>
        {[...byOur.entries()].map(([slot, cells]) => (
          <div key={slot} style={{ marginBottom: 5 }}>
            <div style={{ fontSize: 12, color: colors.text }}>槽{slot + 1} {cells[0]?.our_pet}</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
              {cells.map((c) => (
                <span
                  key={`${c.our_slot}-${c.enemy_slot}`}
                  style={{
                    fontSize: 10,
                    padding: '2px 6px',
                    borderRadius: borderRadius.full,
                    border: `1px solid ${colorOf(c.assessment)}`,
                    color: colorOf(c.assessment),
                  }}
                >
                  vs {c.enemy_pet}：{c.assessment}
                  {c.speed_order !== 'unknown' && ` · ${c.speed_order === 'our_first' ? '先手' : c.speed_order === 'enemy_first' ? '后手' : '同速'}`}
                  {c.our_kills_in != null && ` · 确${c.our_kills_in}`}
                  {c.our_survives_hits != null && ` · 接${c.our_survives_hits}`}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>

      {matchup.enemy_handling.length > 0 && (
        <div>
          <div style={{ fontSize: 12, fontWeight: 700, color: colors.text, marginBottom: 3 }}>逐只敌方处理</div>
          {matchup.enemy_handling.map((h) => (
            <div key={h.enemy_slot} style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 2 }}>
              · 敌方「{h.enemy_pet}」→ 我方「{h.answer_pet}」：{h.plan.join('；')}
              <span style={{ marginLeft: 6, color: colorOf(h.assessment) }}>{h.assessment}</span>
            </div>
          ))}
        </div>
      )}

      {matchup.notes.length > 0 && (
        <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: 6 }}>
          {matchup.notes.map((n) => <div key={n}>· {n}</div>)}
        </div>
      )}
    </SectionCard>
  );
}

export function RuleModifierSection({ analysis }: { analysis: LineupAnalysis }) {
  if (analysis.rule_modifiers.length === 0) return null;
  return (
    <SectionCard title="规则修正（引擎实现）" testId="lineup_rules">
      {analysis.rule_modifiers.map((rule, i) => (
        <div key={`${rule.slot}-${rule.source}-${rule.name}-${i}`} style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>
          <span style={{ color: colors.text, fontWeight: 600 }}>槽{rule.slot + 1} {rule.pet}</span>
          <span style={{ margin: '0 4px', color: colors.textTertiary }}>·</span>
          {rule.source === 'trait' ? '特性' : '技能'}「{rule.name}」：{rule.detail}
        </div>
      ))}
    </SectionCard>
  );
}

export function PlanSectionView({ analysis }: { analysis: LineupAnalysis }) {
  const { plan } = analysis;
  return (
    <SectionCard title="开局与整局思路" testId="lineup_plan">
      <div style={{ fontSize: 13, fontWeight: 700, color: colors.text, marginBottom: 4 }}>
        首发：{plan.lead.pet || '未定'}
        <span style={{ fontSize: 11, fontWeight: 400, color: colors.textSecondary, marginLeft: 6 }}>
          置信 {Math.round(plan.lead.confidence * 100)}%
        </span>
      </div>
      {plan.lead.reasons.map((r, i) => (
        <div key={`lead-${i}`} style={{ fontSize: 12, color: colors.textSecondary }}>· {r}</div>
      ))}
      {plan.phases.map((p) => (
        <div key={p.phase} style={{ fontSize: 12, color: colors.text, marginTop: 6, lineHeight: 1.55 }}>
          <strong>{p.phase === 'opening' ? '前期' : p.phase === 'mid' ? '中期' : '收尾'}：</strong>
          {p.text}
        </div>
      ))}
      {plan.switch_rules.length > 0 && (
        <div style={{ marginTop: 6 }}>
          {plan.switch_rules.map((r, i) => (
            <div key={`switch-${i}`} style={{ fontSize: 12, color: colors.textSecondary }}>· 换人：{r.text}</div>
          ))}
        </div>
      )}
    </SectionCard>
  );
}

export function DataQualitySection({ analysis }: { analysis: LineupAnalysis }) {
  const dq = analysis.data_quality;
  const rows: Array<[string, string[]]> = [
    ['缺失', dq.missing],
    ['推断', dq.inferred],
    ['近似', dq.approximations],
    ['未建模', dq.unsupported],
  ];
  const nonEmpty = rows.filter(([, list]) => list.length > 0);
  if (nonEmpty.length === 0) return null;
  return (
    <SectionCard title="依据与偏差" testId="lineup_data_quality">
      {nonEmpty.map(([label, list]) => (
        <details key={label} style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>
          <summary style={{ cursor: 'pointer' }}>{label}（{list.length}）</summary>
          <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
            {list.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </details>
      ))}
      <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 6 }}>{analysis.basis}</div>
    </SectionCard>
  );
}
