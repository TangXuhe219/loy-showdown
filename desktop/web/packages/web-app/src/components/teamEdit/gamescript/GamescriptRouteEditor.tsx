/**
 * ADR-482：一条「做法」的编辑块（主做法与并列做法共用同一组件/同一视觉语言）。
 *
 * 层级：步骤卡（白）→ 做法块（暖浅底）→ 动作 chip / 成员选择器 / 输入（白）。
 * 主做法 = 步骤的 member/actions/note（旧契约字段，兼容消费端）；并列做法 = routes[] 条目。
 */
import { useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { borderRadius, colors, spacing, tint, typography } from '@loyshowdown/shared-ui';
import type { ResonanceMagicIconSource } from '../ResonanceMagicIcon';
import type { SkillNameIndex } from '../../../data/gamescriptSkillMatch';
import {
  GAMESCRIPT_MAX_NOTE,
  type GamescriptActionJson,
  type GamescriptMemberJson,
  type GamescriptRouteJson,
} from '../../../data/teamGamescript';
import { GamescriptActionSequence } from './GamescriptActionSequence';
import {
  GamescriptAvatar,
  GamescriptPopover,
  tokenButtonStyle,
  inputBaseStyle,
  sectionLabelStyle,
  type GamescriptMemberOption,
} from './GamescriptUi';

export interface GamescriptRouteEditorProps {
  route: GamescriptRouteJson;
  isPrimary: boolean;
  /** 并列做法在 routes[] 中的下标（主做法不传）。 */
  routeIndex?: number;
  memberOptions: readonly GamescriptMemberOption[];
  skillOptions: readonly { ref: number; name: string }[];
  carriedSkillRefs: ReadonlySet<number>;
  skillIndex: SkillNameIndex;
  magicByName: ReadonlyMap<string, ResonanceMagicIconSource>;
  magicNames: readonly string[];
  actionLimit: number;
  testIdBase: string;
  /** 做法块根节点测试 id（缺省 `${testIdBase}_route`）。 */
  rootTestId?: string;
  memberTestId?: string;
  noteTestId?: string;
  t: (key: string, options?: Record<string, unknown>) => string;
  onMemberChange: (member: GamescriptMemberJson | null) => void;
  onActionsChange: (actions: GamescriptActionJson[]) => void;
  onLabelChange?: (label: string | undefined) => void;
  onNoteChange: (note: string | null) => void;
  onRemove?: () => void;
  /** 把这条并列做法拆成一个独立步骤（仅并列做法提供）。 */
  onSplitToStep?: () => void;
  /** 在顺序边界处把本做法所在步骤拆两步（仅主做法提供）。 */
  onSplitAtAction?: (actionIndex: number) => void;
}

const memberKeyOf = (member: GamescriptMemberJson | null | undefined): string =>
  member ? JSON.stringify({ family_id: member.family_id, form_id: member.form_id }) : '';

export function GamescriptRouteEditor({
  route,
  isPrimary,
  routeIndex,
  memberOptions,
  skillOptions,
  carriedSkillRefs,
  skillIndex,
  magicByName,
  magicNames,
  actionLimit,
  testIdBase,
  rootTestId,
  memberTestId,
  noteTestId,
  t,
  onMemberChange,
  onActionsChange,
  onLabelChange,
  onNoteChange,
  onRemove,
  onSplitToStep,
  onSplitAtAction,
}: GamescriptRouteEditorProps) {
  const [memberOpen, setMemberOpen] = useState(false);
  const memberKey = memberKeyOf(route.member);
  const currentMember = route.member ? memberOptions.find((o) => o.key === memberKey) ?? null : null;
  const memberMissing = route.member != null && currentMember == null;
  const memberLabel = currentMember
    ? currentMember.label
    : memberMissing
      ? t('team_edit_gamescript_member_missing')
      : t('team_edit_gamescript_member_none');

  return (
    <div
      data-testid={rootTestId ?? `${testIdBase}_route`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.sm,
        padding: spacing.md,
        borderRadius: borderRadius.lg,
        background: colors.background,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
        <span style={sectionLabelStyle}>
          {isPrimary
            ? t('team_edit_gamescript_route_primary')
            : t('team_edit_gamescript_route_index', { index: (routeIndex ?? 0) + 2 })}
        </span>

        {/* 成员选择器（头像 + 名字；自定义浮层） */}
        <span style={{ position: 'relative', display: 'inline-flex' }}>
          <button
            type="button"
            data-testid={memberTestId ?? `${testIdBase}_member`}
            onClick={() => setMemberOpen((v) => !v)}
            aria-label={t('team_edit_gamescript_member_label')}
            aria-expanded={memberOpen}
            style={{
              ...tokenButtonStyle,
              background: memberMissing ? colors.warningBg : colors.surface,
              color: memberMissing ? colors.warning : colors.text,
            }}
          >
            {currentMember ? (
              <GamescriptAvatar url={currentMember.avatarUrl} name={currentMember.name} size={22} />
            ) : (
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: '50%',
                  background: tint(colors.primary, 10),
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: colors.textTertiary,
                  fontSize: typography.captionSecondary.fontSize,
                  flexShrink: 0,
                }}
              >
                —
              </span>
            )}
            <span style={{ maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {memberLabel}
            </span>
            <ChevronDown size={12} color={colors.textSecondary} />
          </button>
          <GamescriptPopover
            open={memberOpen}
            onClose={() => setMemberOpen(false)}
            width={220}
            testId={`${testIdBase}_member_menu`}
          >
            <button
              type="button"
              onClick={() => {
                onMemberChange(null);
                setMemberOpen(false);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                width: '100%',
                border: 'none',
                background: memberKey === '' ? tint(colors.primary, 10) : 'transparent',
                color: colors.textSecondary,
                cursor: 'pointer',
                textAlign: 'left',
                padding: `6px ${spacing.sm}px`,
                borderRadius: borderRadius.md,
                fontFamily: typography.fontFamily,
                fontSize: typography.caption.fontSize,
              }}
            >
              {t('team_edit_gamescript_member_none')}
            </button>
            {memberOptions.map((o) => (
              <button
                key={o.key}
                type="button"
                onClick={() => {
                  onMemberChange(o.member);
                  setMemberOpen(false);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: spacing.sm,
                  width: '100%',
                  border: 'none',
                  background: o.key === memberKey ? tint(colors.primary, 10) : 'transparent',
                  color: colors.text,
                  cursor: 'pointer',
                  textAlign: 'left',
                  padding: `6px ${spacing.sm}px`,
                  borderRadius: borderRadius.md,
                  fontFamily: typography.fontFamily,
                  fontSize: typography.caption.fontSize,
                }}
              >
                <GamescriptAvatar url={o.avatarUrl} name={o.name} size={22} />
                <span>{o.label}</span>
              </button>
            ))}
            {memberMissing && (
              <div
                style={{
                  ...typography.caption,
                  color: colors.warning,
                  padding: `${spacing.xs}px ${spacing.sm}px`,
                }}
              >
                {t('team_edit_gamescript_member_missing')}
              </div>
            )}
          </GamescriptPopover>
        </span>

        <span style={{ flex: 1 }} />
        {!isPrimary && onSplitToStep && (
          <button
            type="button"
            data-testid={`${testIdBase}_split_step`}
            title={t('team_edit_gamescript_split_route_hint')}
            onClick={onSplitToStep}
            style={{
              border: 'none',
              background: 'transparent',
              color: colors.primary,
              cursor: 'pointer',
              fontFamily: typography.fontFamily,
              fontSize: typography.caption.fontSize,
              fontWeight: 600,
              padding: `2px ${spacing.xs}px`,
              borderRadius: borderRadius.pill,
            }}
          >
            {t('team_edit_gamescript_split_route')}
          </button>
        )}
        {!isPrimary && onRemove && (
          <button
            type="button"
            aria-label={t('team_edit_gamescript_route_remove')}
            title={t('team_edit_gamescript_route_remove')}
            onClick={onRemove}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: 'none',
              background: 'transparent',
              color: colors.textTertiary,
              cursor: 'pointer',
              width: 24,
              height: 24,
              borderRadius: borderRadius.full,
            }}
          >
            <X size={14} />
          </button>
        )}
      </div>

      {!isPrimary && onLabelChange && (
        <input
          data-testid={`${testIdBase}_label`}
          value={route.label ?? ''}
          maxLength={GAMESCRIPT_MAX_NOTE}
          placeholder={t('team_edit_gamescript_route_label_placeholder')}
          onChange={(e) => onLabelChange(e.target.value === '' ? undefined : e.target.value)}
          aria-label={t('team_edit_gamescript_route_label')}
          style={inputBaseStyle}
        />
      )}

      <GamescriptActionSequence
        actions={route.actions ?? []}
        onChange={onActionsChange}
        skillOptions={skillOptions}
        carriedSkillRefs={carriedSkillRefs}
        skillIndex={skillIndex}
        magicByName={magicByName}
        magicNames={magicNames}
        actionLimit={actionLimit}
        hasMember={route.member != null}
        testIdBase={testIdBase}
        onSplitAtAction={onSplitAtAction}
        t={t}
      />

      <input
        data-testid={noteTestId ?? `${testIdBase}_note`}
        value={route.note ?? ''}
        maxLength={GAMESCRIPT_MAX_NOTE}
        placeholder={t('team_edit_gamescript_note_placeholder')}
        onChange={(e) => onNoteChange(e.target.value === '' ? null : e.target.value)}
        style={inputBaseStyle}
      />
    </div>
  );
}
