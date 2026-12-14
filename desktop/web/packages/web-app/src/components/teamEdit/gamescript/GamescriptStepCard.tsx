/**
 * ADR-482：剧本卡单步卡片（v3 卡片叠层重设计）。
 *
 * 结构（单层步骤 + 卡内并列，2026-12-14 用户拍板）：
 * - 一步 = 一个战术阶段（卡片）；步骤之间是先后顺序（卡堆叠）；
 * - 卡内「做法」列表 = 主做法（step.member/actions/note）+ 额外并列做法（step.routes）；
 *   做法之间的关系 routeRelation：`or` 或者（任选其一）/ `all` 并列（都做，不分先后）；
 * - 每一条做法的动作序列支持动作级 join：`seq` 顺序 / `or` 或者 / `all` 并列。
 *
 * 卡片形态：
 * - 收起 = 紧凑标题行（序号 + 阶段名 + 成员头像 + 动作图标摘要 + 展开箭头），由父级叠放成卡堆；
 * - 展开 = 白色卡片浮起，内容区依次为 做法关系 → 做法块 → 卡片工具条；
 * - 纯渲染：状态变更全经回调上抛（L1-003）；样式全取 shared-ui 令牌（L1-007/008）。
 */
import { AlertCircle, ArrowDown, ArrowLeftRight, ArrowUp, ChevronDown, ChevronUp, Layers, Merge, Plus, Trash2, X } from 'lucide-react';
import { borderRadius, colors, SkillIcon, spacing, tint, typography, shadows, animation } from '@loyshowdown/shared-ui';
import type { ResonanceMagicIconSource } from '../ResonanceMagicIcon';
import ResonanceMagicIcon from '../ResonanceMagicIcon';
import { skillIconUrl } from '../../../data/skillCatalog';
import type { SkillNameIndex } from '../../../data/gamescriptSkillMatch';
import {
  GAMESCRIPT_MAX_ROUTES,
  type GamescriptActionJson,
  type GamescriptMemberJson,
  type GamescriptRouteJson,
  type GamescriptRouteRelation,
  type GamescriptStepJson,
} from '../../../data/teamGamescript';
import { GamescriptRouteEditor } from './GamescriptRouteEditor';
import {
  GamescriptAvatar,
  addPillStyle,
  sectionLabelStyle,
  subtleButtonStyle,
  type GamescriptMemberOption,
} from './GamescriptUi';

export type { GamescriptMemberOption } from './GamescriptUi';

export interface GamescriptStepCardProps {
  step: GamescriptStepJson;
  index: number;
  stepCount: number;
  expanded: boolean;
  onToggleExpanded: () => void;
  memberOptions: readonly GamescriptMemberOption[];
  skillOptions: readonly { ref: number; name: string }[];
  carriedSkillRefs: ReadonlySet<number>;
  skillIndex: SkillNameIndex;
  magicByName: ReadonlyMap<string, ResonanceMagicIconSource>;
  magicNames: readonly string[];
  actionLimit: number;
  goalPlaceholder: string;
  t: (key: string, options?: Record<string, unknown>) => string;
  onGoalChange: (value: string) => void;
  onNoteChange: (value: string | null) => void;
  onMemberChange: (member: GamescriptMemberJson | null) => void;
  onPrimaryActionsChange: (actions: GamescriptActionJson[]) => void;
  onRoutesChange: (routes: GamescriptRouteJson[]) => void;
  onRouteRelationChange: (relation: GamescriptRouteRelation) => void;
  onAltsChange: (alts: string[]) => void;
  onConvertLegacyAlt: (altIndex: number) => void;
  /** 步骤粒度调细：在顺序边界处把本步拆成两步 / 把某条并列做法拆成独立步骤。 */
  onSplitAtAction: (actionIndex: number) => void;
  onSplitRoute: (routeIndex: number) => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
  onMergeNext: () => void;
}

function StepNumber({ n, expanded }: { n: number; expanded: boolean }) {
  return (
    <span
      style={{
        width: 26,
        height: 26,
        borderRadius: borderRadius.lg,
        background: expanded ? colors.primary : tint(colors.primary, 14),
        color: expanded ? colors.onPrimary : colors.primary,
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

function ActionIconSummary({
  actions,
  skillIndex,
  magicByName,
}: {
  actions: readonly GamescriptActionJson[];
  skillIndex: SkillNameIndex;
  magicByName: ReadonlyMap<string, ResonanceMagicIconSource>;
}) {
  const shown = actions.slice(0, 3);
  const rest = actions.length - shown.length;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: spacing.xs }}>
      {shown.map((a, i) => {
        if (a.type === 'skill') {
          const name = skillIndex.byRef.get(a.ref as number)?.name;
          return name ? (
            <SkillIcon
              key={i}
              iconUrl={skillIconUrl(name)}
              name={name}
              size={16}
              showLabel={false}
              style={{ flexDirection: 'row', gap: 0 }}
            />
          ) : (
            <AlertCircle key={i} size={14} color={colors.warning} />
          );
        }
        if (a.type === 'item' && typeof a.ref === 'string') {
          const magic = magicByName.get(a.ref) ?? null;
          if (magic) return <ResonanceMagicIcon key={i} magic={magic} size={16} />;
        }
        if (a.type === 'switch_in') return <ArrowLeftRight key={i} size={14} color={colors.textSecondary} />;
        return <AlertCircle key={i} size={14} color={colors.warning} />;
      })}
      {rest > 0 && (
        <span style={{ ...typography.captionSecondary, color: colors.textTertiary }}>+{rest}</span>
      )}
    </span>
  );
}

const relationPillStyle: React.CSSProperties = {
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

export function GamescriptStepCard({
  step,
  index,
  stepCount,
  expanded,
  onToggleExpanded,
  memberOptions,
  skillOptions,
  carriedSkillRefs,
  skillIndex,
  magicByName,
  magicNames,
  actionLimit,
  goalPlaceholder,
  t,
  onGoalChange,
  onNoteChange,
  onMemberChange,
  onPrimaryActionsChange,
  onRoutesChange,
  onRouteRelationChange,
  onAltsChange,
  onConvertLegacyAlt,
  onSplitAtAction,
  onSplitRoute,
  onMove,
  onRemove,
  onMergeNext,
}: GamescriptStepCardProps) {
  const goalValue = typeof step.goal === 'string' ? step.goal : '';
  const structuredRoutes = Array.isArray(step.routes) ? step.routes : [];
  const legacyAlts = Array.isArray(step.alts) ? step.alts : [];
  const primaryActions = Array.isArray(step.actions) ? step.actions : [];
  const relation: GamescriptRouteRelation = step.routeRelation === 'all' ? 'all' : 'or';
  // routeRelation 只描述主做法与结构化 routes 的关系；旧 alts 恒为「或者」。
  const hasStructuredRoutes = structuredRoutes.length > 0;
  const routesFull = structuredRoutes.length >= GAMESCRIPT_MAX_ROUTES;
  const primaryMember = step.member
    ? memberOptions.find(
        (o) =>
          o.key === JSON.stringify({ family_id: step.member!.family_id, form_id: step.member!.form_id }),
      ) ?? null
    : null;
  const extraCount = structuredRoutes.length + legacyAlts.length;

  const relationLabel = (rel: GamescriptRouteRelation): string =>
    rel === 'all' ? t('team_edit_gamescript_relation_all') : t('team_edit_gamescript_relation_or');
  const relationHint = (rel: GamescriptRouteRelation): string =>
    rel === 'all' ? t('team_edit_gamescript_relation_all_hint') : t('team_edit_gamescript_relation_or_hint');

  const addRoute = () => {
    if (routesFull) return;
    onRoutesChange([...structuredRoutes, {}]);
  };

  const patchRoute = (k: number, patch: Partial<GamescriptRouteJson>) => {
    onRoutesChange(structuredRoutes.map((r, i) => (i === k ? { ...r, ...patch } : r)));
  };

  const removeRoute = (k: number) => {
    onRoutesChange(structuredRoutes.filter((_, i) => i !== k));
  };

  return (
    <div
      data-testid={`gamescript_step_${index}`}
      style={{
        background: colors.surface,
        borderRadius: borderRadius.xl,
        padding: expanded ? `${spacing.md}px ${spacing.lg}px` : `${spacing.sm}px ${spacing.md}px`,
        boxShadow: expanded
          ? `${shadows.lg}, 0 0 0 ${spacing.chip}px ${tint(colors.primary, 16)}`
          : shadows.card,
        transition: `box-shadow ${animation.durationFast} ${animation.easing}, padding ${animation.durationFast} ${animation.easing}`,
        display: 'flex',
        flexDirection: 'column',
        gap: expanded ? spacing.md : 0,
      }}
    >
      {expanded ? (
        <div
          data-testid={`gamescript_step_header_${index}`}
          style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}
        >
          <StepNumber n={index + 1} expanded />
          <input
            data-testid={`gamescript_goal_${index}`}
            list="gamescript_goal_vocab_dl"
            value={goalValue}
            onChange={(e) => onGoalChange(e.target.value)}
            placeholder={goalPlaceholder}
            aria-label={t('team_edit_gamescript_goal_label')}
            style={{
              flex: 1,
              minWidth: 160,
              border: 'none',
              background: colors.background,
              borderRadius: borderRadius.md,
              padding: `5px ${spacing.sm}px`,
              color: colors.text,
              fontFamily: typography.fontFamily,
              fontSize: typography.titleSmall.fontSize,
              fontWeight: 700,
              lineHeight: typography.titleSmall.lineHeight,
              boxSizing: 'border-box',
            }}
          />
          <button
            type="button"
            aria-label={t('team_edit_gamescript_collapse')}
            title={t('team_edit_gamescript_collapse')}
            onClick={onToggleExpanded}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: 'none',
              background: colors.background,
              color: colors.textSecondary,
              cursor: 'pointer',
              width: 28,
              height: 28,
              borderRadius: borderRadius.full,
              flexShrink: 0,
            }}
          >
            <ChevronUp size={16} />
          </button>
        </div>
      ) : (
        <div
          data-testid={`gamescript_step_header_${index}`}
          role="button"
          tabIndex={0}
          onClick={onToggleExpanded}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onToggleExpanded();
            }
          }}
          style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, cursor: 'pointer', minHeight: 28 }}
        >
          <StepNumber n={index + 1} expanded={false} />
          <span
            style={{
              flex: 1,
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontFamily: typography.fontFamily,
              fontSize: typography.titleSmall.fontSize,
              fontWeight: 700,
              color: goalValue.trim() === '' ? colors.textTertiary : colors.text,
            }}
          >
            {goalValue.trim() || t('team_edit_gamescript_step_untitled', { index: index + 1 })}
          </span>
          {primaryMember && (
            <GamescriptAvatar url={primaryMember.avatarUrl} name={primaryMember.name} size={22} />
          )}
          <ActionIconSummary actions={primaryActions} skillIndex={skillIndex} magicByName={magicByName} />
          {extraCount > 0 && (
            <span
              style={{
                ...relationPillStyle,
                gap: 2,
              }}
              title={t('team_edit_gamescript_routes_count', { count: extraCount })}
            >
              <Layers size={11} />
              {extraCount}
            </span>
          )}
          <ChevronDown size={16} color={colors.textSecondary} />
        </div>
      )}

      {expanded && (
        <>
          {/* 做法区标题 + 关系切换 + 添加做法 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
            <span style={sectionLabelStyle}>{t('team_edit_gamescript_routes_title')}</span>
            {hasStructuredRoutes && (
              <>
                <span
                  style={{
                    display: 'inline-flex',
                    gap: 2,
                    background: colors.background,
                    borderRadius: borderRadius.pill,
                    padding: 2,
                  }}
                  role="group"
                  aria-label={t('team_edit_gamescript_routes_relation_label')}
                >
                  {(['or', 'all'] as GamescriptRouteRelation[]).map((rel) => (
                    <button
                      key={rel}
                      type="button"
                      title={relationHint(rel)}
                      aria-pressed={relation === rel}
                      data-testid={`gamescript_route_relation_${index}_${rel}`}
                      onClick={() => onRouteRelationChange(rel)}
                      style={{
                        border: 'none',
                        borderRadius: borderRadius.pill,
                        padding: `3px ${spacing.sm}px`,
                        cursor: 'pointer',
                        fontFamily: typography.fontFamily,
                        fontSize: typography.caption.fontSize,
                        fontWeight: relation === rel ? 700 : 500,
                        background: relation === rel ? tint(colors.primary, 16) : 'transparent',
                        color: relation === rel ? colors.primary : colors.textSecondary,
                      }}
                    >
                      {relationLabel(rel)}
                    </button>
                  ))}
                </span>
                <span style={{ ...typography.captionSecondary, color: colors.textTertiary }}>
                  {relationHint(relation)}
                </span>
              </>
            )}
            <span style={{ flex: 1 }} />
            <button
              type="button"
              data-testid={`gamescript_add_route_${index}`}
              disabled={routesFull}
              title={routesFull ? t('team_edit_gamescript_route_limit', { max: GAMESCRIPT_MAX_ROUTES }) : undefined}
              onClick={addRoute}
              style={{ ...addPillStyle, opacity: routesFull ? 0.5 : 1, cursor: routesFull ? 'not-allowed' : 'pointer' }}
            >
              <Plus size={12} />
              {t('team_edit_gamescript_route_add')}
            </button>
          </div>

          {/* 主做法 */}
          <GamescriptRouteEditor
            route={{ member: step.member, actions: primaryActions, note: typeof step.note === 'string' ? step.note : null }}
            isPrimary
            memberOptions={memberOptions}
            skillOptions={skillOptions}
            carriedSkillRefs={carriedSkillRefs}
            skillIndex={skillIndex}
            magicByName={magicByName}
            magicNames={magicNames}
            actionLimit={actionLimit}
            testIdBase={`gamescript_step_${index}`}
            memberTestId={`gamescript_member_${index}`}
            noteTestId={`gamescript_note_${index}`}
            t={t}
            onMemberChange={onMemberChange}
            onActionsChange={onPrimaryActionsChange}
            onNoteChange={onNoteChange}
            onSplitAtAction={onSplitAtAction}
          />

          {/* 并列做法（结构化） */}
          {structuredRoutes.map((route, k) => (
            <div key={k} style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, padding: `2px ${spacing.sm}px` }}>
                <span style={relationPillStyle} title={relationHint(relation)}>
                  {relationLabel(relation)}
                </span>
              </div>
              <GamescriptRouteEditor
                route={route}
                isPrimary={false}
                routeIndex={k}
                memberOptions={memberOptions}
                skillOptions={skillOptions}
                carriedSkillRefs={carriedSkillRefs}
                skillIndex={skillIndex}
                magicByName={magicByName}
                magicNames={magicNames}
                actionLimit={actionLimit}
                testIdBase={`gamescript_step_${index}_route_${k}`}
                rootTestId={`gamescript_step_${index}_route_${k}`}
                t={t}
                onMemberChange={(member) => patchRoute(k, { member })}
                onActionsChange={(actions) => patchRoute(k, { actions })}
                onLabelChange={(label) => patchRoute(k, { label })}
                onNoteChange={(note) => patchRoute(k, { note })}
                onRemove={() => removeRoute(k)}
                onSplitToStep={() => onSplitRoute(k)}
              />
            </div>
          ))}

          {/* 旧 v1.2 自由文本并列（只读兼容；可删除或转为结构化做法） */}
          {legacyAlts.map((alt, k) => (
            <div
              key={`legacy_${k}`}
              data-testid={`gamescript_step_${index}_legacy_alt_${k}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: spacing.sm,
                padding: `${spacing.sm}px ${spacing.md}px`,
                borderRadius: borderRadius.lg,
                background: colors.background,
              }}
            >
              <span style={relationPillStyle}>{t('team_edit_gamescript_relation_or')}</span>
              <span style={{ ...typography.caption, color: colors.text, flex: 1, minWidth: 0 }}>{alt}</span>
              <button
                type="button"
                onClick={() => onConvertLegacyAlt(k)}
                disabled={routesFull}
                style={{ ...subtleButtonStyle, opacity: routesFull ? 0.5 : 1 }}
              >
                {t('team_edit_gamescript_legacy_alt_convert')}
              </button>
              <button
                type="button"
                aria-label={t('team_edit_gamescript_alt_remove')}
                title={t('team_edit_gamescript_alt_remove')}
                onClick={() => onAltsChange(legacyAlts.filter((_, j) => j !== k))}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  border: 'none',
                  background: 'transparent',
                  color: colors.textTertiary,
                  cursor: 'pointer',
                  width: 22,
                  height: 22,
                  borderRadius: borderRadius.full,
                }}
              >
                <X size={13} />
              </button>
            </div>
          ))}

          {/* 卡片工具条 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={index === 0}
              onClick={() => onMove(-1)}
              style={{ ...subtleButtonStyle, opacity: index === 0 ? 0.4 : 1 }}
            >
              <ArrowUp size={12} />
              {t('team_edit_gamescript_move_up')}
            </button>
            <button
              type="button"
              disabled={index === stepCount - 1}
              onClick={() => onMove(1)}
              style={{ ...subtleButtonStyle, opacity: index === stepCount - 1 ? 0.4 : 1 }}
            >
              <ArrowDown size={12} />
              {t('team_edit_gamescript_move_down')}
            </button>
            <button
              type="button"
              disabled={index === stepCount - 1}
              onClick={onMergeNext}
              title={t('team_edit_gamescript_merge_next_hint')}
              style={{ ...subtleButtonStyle, opacity: index === stepCount - 1 ? 0.4 : 1 }}
            >
              <Merge size={12} />
              {t('team_edit_gamescript_merge_next')}
            </button>
            <span style={{ flex: 1 }} />
            <button
              type="button"
              onClick={onRemove}
              style={{ ...subtleButtonStyle, color: colors.error }}
            >
              <Trash2 size={12} />
              {t('team_edit_gamescript_remove')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
