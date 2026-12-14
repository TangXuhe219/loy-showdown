/**
 * ADR-464 S2 / ADR-482 S3：剧本卡只读展示（广场阵容详情页消费）。
 *
 * 数据口径：`parseTeamGamescript`（词表/技能表反查 + 降级标记），本组件只渲染（L1-003）；
 * 视觉语言与编辑器 v3 同族：区底暖色 → 白卡 → 暖浅做法块 → 白药丸 chip；
 * goal 复用广场标签 chip 令牌族（CORR-LINEUP-029 / L2-018）；成员头像走形态级解析。
 *
 * 降级三态（契约 §4）：
 * - `missing` / `invalid_structure` → 不渲染（页面直接无本区）；
 * - `ok` + 逐项降级标记：goal_unknown / vocab_missing / member_unresolved / action_unresolved /
 *   relation_invalid 全部显式标注（L1-019），不丢步、不伪造。
 */
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { AlertCircle, ArrowRight } from 'lucide-react';
import {
  borderRadius,
  colors,
  HarmonyCard,
  SectionTitle,
  shadows,
  spacing,
  tint,
  typography,
} from '@loyshowdown/shared-ui';
import {
  loadGoalVocab,
  parseTeamGamescript,
  type GamescriptMemberJson,
  type GoalVocab,
  type ParsedGamescriptAction,
  type ParsedGamescriptRoute,
  type ParsedGamescriptStep,
  type TeamGamescriptJson,
} from '../../../data/teamGamescript';
import type { SkillEntry } from '../../../data/skillCatalog';
import { seedDataSource, type ResonanceMagicData } from '../../../data/seedDataSource';
import { GamescriptActionChip } from './GamescriptActionChip';
import { GamescriptAvatar } from './GamescriptUi';

export interface GamescriptViewMember {
  member: GamescriptMemberJson;
  name: string;
  avatarUrl: string | null;
}

export interface GamescriptViewProps {
  raw: unknown;
  members: readonly GamescriptViewMember[];
  skills: readonly SkillEntry[];
  /** 技能目录是否已加载完毕（false = 先不渲染，避免 skills 为空时把技能瞬态误标未识别，复核 W9）。 */
  skillsReady?: boolean;
  t: (key: string, options?: Record<string, unknown>) => string;
}

const goalChipStyle: CSSProperties = {
  fontSize: 11,
  color: colors.primary,
  background: colors.primarySoft,
  borderRadius: borderRadius.round,
  padding: '2px 8px',
  fontWeight: 600,
};

const relationPillStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: `1px ${spacing.xs}px`,
  borderRadius: borderRadius.pill,
  background: tint(colors.primary, 12),
  color: colors.primary,
  fontSize: typography.captionSecondary.fontSize,
  fontWeight: 700,
  lineHeight: typography.captionSecondary.lineHeight,
};

const warningBadgeStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: spacing.xs,
  padding: `1px ${spacing.xs}px`,
  borderRadius: borderRadius.pill,
  background: colors.warningBg,
  color: colors.warning,
  fontSize: typography.captionSecondary.fontSize,
  fontWeight: 600,
};

const noteTextStyle: CSSProperties = {
  ...typography.caption,
  color: colors.textSecondary,
  whiteSpace: 'pre-wrap',
};

function StepNumber({ n }: { n: number }) {
  return (
    <span
      style={{
        width: 24,
        height: 24,
        borderRadius: borderRadius.lg,
        background: tint(colors.primary, 14),
        color: colors.primary,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: typography.caption.fontSize,
        fontWeight: 700,
        flexShrink: 0,
      }}
    >
      {n}
    </span>
  );
}

function MemberChip({
  member,
  resolved,
  members,
  t,
}: {
  member: GamescriptMemberJson;
  resolved: boolean | null;
  members: readonly GamescriptViewMember[];
  t: GamescriptViewProps['t'];
}) {
  const found = members.find(
    (x) =>
      x.member.family_id === member.family_id &&
      (member.form_id == null || x.member.form_id === member.form_id),
  );
  if (resolved === false || !found) {
    return (
      <span style={warningBadgeStyle} title={t('team_edit_gamescript_member_missing')}>
        <AlertCircle size={11} />
        {t('team_edit_gamescript_member_missing')}
      </span>
    );
  }
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: spacing.xs,
        padding: `2px ${spacing.sm}px 2px ${spacing.xs}px`,
        borderRadius: borderRadius.pill,
        background: colors.background,
        color: colors.text,
        fontSize: typography.caption.fontSize,
        fontWeight: 500,
      }}
    >
      <GamescriptAvatar url={found.avatarUrl} name={found.name} size={18} />
      {found.name}
    </span>
  );
}

function ActionSequence({
  actions,
  magicByName,
  t,
}: {
  actions: readonly ParsedGamescriptAction[];
  magicByName: ReadonlyMap<string, ResonanceMagicData>;
  t: GamescriptViewProps['t'];
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, flexWrap: 'wrap' }}>
      {actions.map((pa, i) => {
        const join = pa.join;
        const action = pa.action;
        const magic =
          action.type === 'item' && typeof action.ref === 'string'
            ? magicByName.get(action.ref) ?? null
            : null;
        const skillName = action.type === 'skill' ? pa.label : null;
        return (
          <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: spacing.xs }}>
            {i > 0 &&
              (join === 'or' || join === 'all' ? (
                <span style={relationPillStyle}>
                  {join === 'all'
                    ? t('team_edit_gamescript_relation_all')
                    : t('team_edit_gamescript_relation_or')}
                </span>
              ) : (
                <ArrowRight size={12} color={colors.textTertiary} />
              ))}
            <GamescriptActionChip
              action={action}
              skillName={skillName}
              magic={magic}
              carried
              t={t}
            />
          </span>
        );
      })}
    </div>
  );
}

function RouteBlock({
  route,
  members,
  magicByName,
  t,
}: {
  route: {
    label?: string | null;
    member: GamescriptMemberJson | null;
    memberResolved: boolean | null;
    actions: readonly ParsedGamescriptAction[];
    note: string | null;
    legacyText?: boolean;
  };
  members: readonly GamescriptViewMember[];
  magicByName: ReadonlyMap<string, ResonanceMagicData>;
  t: GamescriptViewProps['t'];
}) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.xs,
        padding: spacing.sm,
        borderRadius: borderRadius.lg,
        background: colors.background,
      }}
    >
      {(route.label || route.member) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, flexWrap: 'wrap' }}>
          {route.label && (
            <span style={{ ...typography.caption, color: colors.textSecondary }}>{route.label}</span>
          )}
          {route.member && (
            <MemberChip
              member={route.member}
              resolved={route.memberResolved}
              members={members}
              t={t}
            />
          )}
        </div>
      )}
      {route.actions.length > 0 && (
        <ActionSequence actions={route.actions} magicByName={magicByName} t={t} />
      )}
      {route.note && <div style={noteTextStyle}>{route.note}</div>}
    </div>
  );
}

function StepCard({
  step,
  members,
  magicByName,
  t,
}: {
  step: ParsedGamescriptStep;
  members: readonly GamescriptViewMember[];
  magicByName: ReadonlyMap<string, ResonanceMagicData>;
  t: GamescriptViewProps['t'];
}) {
  const relLabel =
    step.routeRelation === 'all'
      ? t('team_edit_gamescript_relation_all')
      : t('team_edit_gamescript_relation_or');
  const goalText = step.goalName ?? (step.goal.trim() || t('team_edit_gamescript_step_untitled', { index: step.index + 1 }));
  const extraRoutes: ParsedGamescriptRoute[] = step.routes;
  return (
    <article
      data-testid={`plaza_gamescript_step_${step.index}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.sm,
        padding: spacing.md,
        borderRadius: borderRadius.xl,
        background: colors.surface,
        boxShadow: shadows.card,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
        <StepNumber n={step.index + 1} />
        <span style={goalChipStyle} title={step.goal}>
          {goalText}
        </span>
        {step.member && (
          <MemberChip
            member={step.member}
            resolved={step.memberResolved}
            members={members}
            t={t}
          />
        )}
        {step.issues.includes('goal_unknown') && (
          <span style={warningBadgeStyle}>
            <AlertCircle size={11} />
            {t('team_edit_gamescript_goal_unknown')}
          </span>
        )}
        {step.issues.includes('relation_invalid') && (
          <span style={warningBadgeStyle}>
            <AlertCircle size={11} />
            {t('plaza_gamescript_relation_invalid')}
          </span>
        )}
      </div>

      <RouteBlock
        route={{
          label: null,
          member: null,
          memberResolved: null,
          actions: step.actions,
          note: step.note,
        }}
        members={members}
        magicByName={magicByName}
        t={t}
      />

      {extraRoutes.map((route, i) => (
        <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.xs }}>
            <span style={relationPillStyle}>
              {route.legacyText ? t('team_edit_gamescript_relation_or') : relLabel}
            </span>
          </div>
          {route.legacyText ? (
            <div
              style={{
                padding: spacing.sm,
                borderRadius: borderRadius.lg,
                background: colors.background,
                ...typography.caption,
                color: colors.text,
              }}
            >
              {route.label}
            </div>
          ) : (
            <RouteBlock
              route={{
                label: route.label,
                member: route.member,
                memberResolved: route.memberResolved,
                actions: route.actions,
                note: route.note,
              }}
              members={members}
              magicByName={magicByName}
              t={t}
            />
          )}
        </div>
      ))}
    </article>
  );
}

export function GamescriptView({ raw, members, skills, skillsReady = true, t }: GamescriptViewProps) {
  const [vocab, setVocab] = useState<GoalVocab | null>(null);
  const [termsReady, setTermsReady] = useState(false);
  const [magics, setMagics] = useState<ResonanceMagicData[]>([]);

  useEffect(() => {
    let cancelled = false;
    void loadGoalVocab().then((v) => {
      if (!cancelled) {
        setVocab(v);
        setTermsReady(true);
      }
    });
    void seedDataSource
      .loadResonanceMagics()
      .then((r) => {
        if (!cancelled) setMagics(r.resonance_magics);
      })
      .catch(() => {
        // 共鸣魔法种子缺失：item 动作按未识别展示（不冒充共鸣魔法，L1-019）
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const skillNameById = useMemo(
    () => new Map(skills.map((s) => [s.gameSkillId ?? s.id, s.name])),
    [skills],
  );
  const magicByName = useMemo(() => new Map(magics.map((m) => [m.name, m])), [magics]);

  const parsed = useMemo(
    () =>
      parseTeamGamescript(raw as TeamGamescriptJson | null | undefined, {
        vocab,
        skillNameById,
        isMemberKnown: (m) =>
          members.some(
            (x) =>
              x.member.family_id === m.family_id &&
              (m.form_id == null || x.member.form_id === m.form_id),
          ),
      }),
    [raw, vocab, skillNameById, members],
  );

  if (!termsReady || !skillsReady || parsed.status !== 'ok' || parsed.steps.length === 0) return null;
  const vocabMissing = parsed.steps.some((s) => s.issues.includes('vocab_missing'));

  return (
    <HarmonyCard style={{ marginTop: spacing.lg, padding: spacing.lg }}>
      <div data-testid="plaza_gamescript_section">
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
          <SectionTitle title={t('team_edit_gamescript_title')} />
          <span
            style={{
              padding: `1px ${spacing.sm}px`,
              borderRadius: borderRadius.pill,
              background: tint(colors.primary, 12),
              color: colors.primary,
              fontSize: typography.captionSecondary.fontSize,
              fontWeight: 600,
            }}
          >
            {t('team_edit_gamescript_step_count', { count: parsed.steps.length })}
          </span>
        </div>
        {vocabMissing && (
          <div style={{ ...warningBadgeStyle, marginTop: spacing.xs }}>
            <AlertCircle size={11} />
            {t('plaza_gamescript_vocab_missing')}
          </div>
        )}
        <div
          style={{
            marginTop: spacing.sm,
            padding: spacing.md,
            borderRadius: borderRadius.xl,
            background: colors.backgroundSecondary,
            display: 'flex',
            flexDirection: 'column',
            gap: spacing.sm,
          }}
        >
          {parsed.steps.map((step) => (
            <StepCard key={step.index} step={step} members={members} magicByName={magicByName} t={t} />
          ))}
        </div>
      </div>
    </HarmonyCard>
  );
}
