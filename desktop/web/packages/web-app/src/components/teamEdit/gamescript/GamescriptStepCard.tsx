/**
 * ADR-475 D3：剧本卡单步卡片（直观形态：成员小头像 + 技能图标 + 动作 chips）。
 *
 * 2026-12-13 用户反馈「步骤卡片 UI 太丑」+「很适合加上小头像以及技能图标」：
 * - 头部 = 序号徽标 + 步骤名（扁平输入，词表 datalist 仅提示）+ 成员选择（头像 + 名字）+ 顺序/删除；
 * - 动作区 = 图标 chip（技能/共鸣魔法/未识别 三态，见 GamescriptActionChip）；
 * - 加技能改为**图标网格内联面板**（队伍携带技能，带图标），不再用原生下拉；
 * - 共鸣魔法仍允许自由输入（用户 2026-12-12 裁定），常用清单只作 datalist 提示。
 *
 * 纯渲染组件：所有状态变更经回调上抛（校验口径仍由 TeamGamescriptCard 的写门决定）。
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌）、L2-011（复用 SkillIcon/ResonanceMagicIcon）。
 */
import { useState } from 'react';
import { ChevronDown, Plus } from 'lucide-react';
import { borderRadius, colors, SkillIcon, spacing, tint, typography } from '@loyshowdown/shared-ui';
import { GamescriptActionChip } from './GamescriptActionChip';
import type { ResonanceMagicIconSource } from '../ResonanceMagicIcon';
import { skillIconUrl } from '../../../data/skillCatalog';
import type { SkillNameIndex } from '../../../data/gamescriptSkillMatch';
import {
  GAMESCRIPT_MAX_NOTE,
  type GamescriptActionJson,
  type GamescriptMemberJson,
  type GamescriptStepJson,
} from '../../../data/teamGamescript';

export interface GamescriptMemberOption {
  key: string;
  label: string;
  name: string;
  avatarUrl: string | null;
  member: GamescriptMemberJson;
}

export interface GamescriptStepCardProps {
  step: GamescriptStepJson;
  index: number;
  stepCount: number;
  memberOptions: readonly GamescriptMemberOption[];
  /** 队伍携带技能（加技能面板的数据源；带图标）。 */
  skillOptions: readonly { ref: number; name: string }[];
  carriedSkillRefs: ReadonlySet<number>;
  skillIndex: SkillNameIndex;
  magicByName: ReadonlyMap<string, ResonanceMagicIconSource>;
  magicNames: readonly string[];
  actionLimit: number;
  /** goal 输入占位（词表首条作提示；空 = 通用占位）。 */
  goalPlaceholder: string;
  t: (key: string, options?: Record<string, unknown>) => string;
  onGoalChange: (value: string) => void;
  onNoteChange: (value: string | null) => void;
  onMemberChange: (member: GamescriptMemberJson | null) => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
  onAddAction: (action: GamescriptActionJson) => void;
  onRemoveAction: (index: number) => void;
}

function Avatar({ url, name, size = 22 }: { url: string | null; name: string; size?: number }) {
  if (url) {
    return (
      <img
        src={url}
        alt={name}
        width={size}
        height={size}
        style={{ width: size, height: size, borderRadius: '50%', objectFit: 'cover', flexShrink: 0, background: colors.background }}
      />
    );
  }
  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        background: tint(colors.primary, 0.12),
        color: colors.primary,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: 11,
        fontWeight: 700,
        flexShrink: 0,
      }}
    >
      {name.slice(0, 1)}
    </span>
  );
}

const iconTextBtn: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: colors.textSecondary,
  cursor: 'pointer',
  fontSize: 12,
  padding: '2px 4px',
};

const addBtn: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 2,
  padding: '2px 8px',
  borderRadius: borderRadius.sm,
  border: `1px dashed ${colors.border}`,
  background: 'transparent',
  color: colors.textSecondary,
  cursor: 'pointer',
  fontSize: 12,
};

const cardStyle: React.CSSProperties = {
  border: `1px solid ${colors.border}`,
  borderRadius: borderRadius.md,
  padding: spacing.md,
  marginBottom: spacing.sm,
  background: colors.surface,
  display: 'flex',
  flexDirection: 'column',
  gap: spacing.sm,
};

const goalInputStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 140,
  padding: '4px 8px',
  borderRadius: borderRadius.sm,
  border: 'none',
  background: colors.background,
  color: colors.text,
  fontSize: 14,
  fontWeight: 600,
  boxSizing: 'border-box',
};

const memberBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '3px 8px 3px 4px',
  borderRadius: borderRadius.sm,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  color: colors.text,
  cursor: 'pointer',
  fontSize: 12,
  flexShrink: 0,
};

export function GamescriptStepCard({
  step,
  index,
  stepCount,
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
  onMove,
  onRemove,
  onAddAction,
  onRemoveAction,
}: GamescriptStepCardProps) {
  const [memberOpen, setMemberOpen] = useState(false);
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  const [itemPicking, setItemPicking] = useState(false);
  const [itemDraft, setItemDraft] = useState('');
  const [hint, setHint] = useState<string | null>(null);

  const memberKey = step.member
    ? JSON.stringify({ family_id: step.member.family_id, form_id: step.member.form_id })
    : '';
  const currentMember = step.member ? memberOptions.find((o) => o.key === memberKey) ?? null : null;
  const memberMissing = step.member != null && currentMember == null;
  const actionsFull = step.actions.length >= actionLimit;

  const addItem = () => {
    const name = itemDraft.trim();
    if (!name) return;
    onAddAction({ type: 'item', ref: name });
    setItemDraft('');
    setItemPicking(false);
  };

  const memberLabel = currentMember
    ? currentMember.label
    : memberMissing
      ? t('team_edit_gamescript_member_missing')
      : t('team_edit_gamescript_member_none');

  return (
    <div data-testid={`gamescript_step_${index}`} style={cardStyle}>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
        <span
          style={{
            width: 22,
            height: 22,
            borderRadius: '50%',
            background: tint(colors.primary, 0.12),
            color: colors.primary,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 12,
            fontWeight: 700,
            flexShrink: 0,
          }}
        >
          {index + 1}
        </span>
        <input
          data-testid={`gamescript_goal_${index}`}
          list="gamescript_goal_vocab_dl"
          value={step.goal}
          onChange={(e) => onGoalChange(e.target.value)}
          placeholder={goalPlaceholder}
          style={goalInputStyle}
          aria-label={t('team_edit_gamescript_goal_label')}
        />

        {/* 成员选择：头像 + 名字（自定义下拉；缺失成员保留为警示态，仅可改选/删除） */}
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <button
            data-testid={`gamescript_member_${index}`}
            onClick={() => {
              setMemberOpen((v) => !v);
              setSkillPickerOpen(false);
              setItemPicking(false);
            }}
            style={{ ...memberBtnStyle, borderColor: memberMissing ? colors.warning : colors.border }}
            aria-label={t('team_edit_gamescript_member_label')}
          >
            {currentMember ? (
              <Avatar url={currentMember.avatarUrl} name={currentMember.name} />
            ) : (
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: '50%',
                  background: colors.background,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: colors.textSecondary,
                  fontSize: 11,
                }}
              >
                —
              </span>
            )}
            <span style={{ maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {memberLabel}
            </span>
            <ChevronDown size={12} color={colors.textSecondary} />
          </button>
          {memberOpen && (
            <>
              <div onClick={() => setMemberOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
              <div
                style={{
                  position: 'absolute',
                  top: '100%',
                  right: 0,
                  marginTop: 4,
                  minWidth: 180,
                  maxHeight: 240,
                  overflowY: 'auto',
                  background: colors.surface,
                  border: `1px solid ${colors.border}`,
                  borderRadius: borderRadius.sm,
                  zIndex: 41,
                  padding: 4,
                }}
              >
                <button
                  onClick={() => {
                    onMemberChange(null);
                    setMemberOpen(false);
                  }}
                  style={{ ...iconTextBtn, display: 'block', width: '100%', textAlign: 'left', padding: '6px 8px' }}
                >
                  {t('team_edit_gamescript_member_none')}
                </button>
                {memberOptions.map((o) => (
                  <button
                    key={o.key}
                    onClick={() => {
                      onMemberChange(o.member);
                      setMemberOpen(false);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      width: '100%',
                      border: 'none',
                      background: o.key === memberKey ? tint(colors.primary, 0.08) : 'transparent',
                      color: colors.text,
                      cursor: 'pointer',
                      textAlign: 'left',
                      padding: '6px 8px',
                      borderRadius: borderRadius.sm,
                      fontSize: 12,
                    }}
                  >
                    <Avatar url={o.avatarUrl} name={o.name} />
                    <span>{o.label}</span>
                  </button>
                ))}
                {memberMissing && (
                  <div style={{ ...typography.caption, color: colors.warning, padding: '4px 8px' }}>
                    {t('team_edit_gamescript_member_missing')}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <button disabled={index === 0} onClick={() => onMove(-1)} style={iconTextBtn}>
          {t('team_edit_gamescript_move_up')}
        </button>
        <button disabled={index === stepCount - 1} onClick={() => onMove(1)} style={iconTextBtn}>
          {t('team_edit_gamescript_move_down')}
        </button>
        <button onClick={onRemove} style={{ ...iconTextBtn, color: colors.error }}>
          {t('team_edit_gamescript_remove')}
        </button>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ ...typography.caption, color: colors.textSecondary }}>{t('team_edit_gamescript_actions_label')}</span>
        {step.actions.map((action, j) => (
          <GamescriptActionChip
            key={j}
            action={action}
            skillName={action.type === 'skill' ? skillIndex.byRef.get(action.ref as number)?.name ?? null : null}
            magic={
              action.type === 'item' && typeof action.ref === 'string'
                ? magicByName.get(action.ref) ?? null
                : null
            }
            carried={action.type !== 'skill' || carriedSkillRefs.has(action.ref as number)}
            t={t}
            onRemove={() => onRemoveAction(j)}
          />
        ))}
        <button
          data-testid={`gamescript_add_skill_${index}`}
          disabled={actionsFull}
          onClick={() => {
            setSkillPickerOpen((v) => !v);
            setMemberOpen(false);
            setItemPicking(false);
            setHint(null);
          }}
          style={addBtn}
        >
          <Plus size={12} />
          {t('team_edit_gamescript_action_add_skill')}
        </button>
        <button
          data-testid={`gamescript_add_item_${index}`}
          disabled={actionsFull}
          onClick={() => {
            setItemPicking((v) => !v);
            setItemDraft('');
            setMemberOpen(false);
            setSkillPickerOpen(false);
            setHint(null);
          }}
          style={addBtn}
        >
          <Plus size={12} />
          {t('team_edit_gamescript_action_add_item')}
        </button>
        <button
          data-testid={`gamescript_add_switch_${index}`}
          disabled={actionsFull}
          onClick={() => {
            if (!step.member) {
              setHint(t('team_edit_gamescript_switch_need_member'));
              return;
            }
            setHint(null);
            onAddAction({ type: 'switch_in' });
          }}
          style={addBtn}
        >
          <Plus size={12} />
          {t('team_edit_gamescript_action_add_switch')}
        </button>
      </div>

      {skillPickerOpen && (
        <div
          data-testid={`gamescript_skill_picker_${index}`}
          style={{
            border: `1px solid ${colors.border}`,
            borderRadius: borderRadius.sm,
            padding: spacing.sm,
            display: 'flex',
            flexWrap: 'wrap',
            gap: 4,
            maxHeight: 180,
            overflowY: 'auto',
          }}
        >
          {skillOptions.length === 0 && (
            <span style={{ ...typography.caption, color: colors.textSecondary }}>
              {t('team_edit_gamescript_skill_pick_empty')}
            </span>
          )}
          {skillOptions.map((s) => (
            <button
              key={s.ref}
              onClick={() => {
                onAddAction({ type: 'skill', ref: s.ref });
                setSkillPickerOpen(false);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '3px 8px 3px 3px',
                borderRadius: borderRadius.sm,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.text,
                cursor: 'pointer',
                fontSize: 12,
              }}
            >
              <SkillIcon
                iconUrl={skillIconUrl(s.name)}
                name={s.name}
                size={18}
                showLabel={false}
                style={{ flexDirection: 'row', gap: 0 }}
              />
              <span>{s.name}</span>
            </button>
          ))}
        </div>
      )}

      {itemPicking && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <input
            autoFocus
            data-testid={`gamescript_item_input_${index}`}
            list={`gamescript_item_suggest_dl_${index}`}
            value={itemDraft}
            placeholder={t('team_edit_gamescript_item_input_placeholder')}
            onChange={(e) => setItemDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addItem();
              else if (e.key === 'Escape') {
                setItemPicking(false);
                setItemDraft('');
              }
            }}
            style={{
              padding: '4px 8px',
              borderRadius: borderRadius.sm,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.text,
              fontSize: 12,
              width: 200,
            }}
            aria-label={t('team_edit_gamescript_item_input_placeholder')}
          />
          <button
            data-testid={`gamescript_item_confirm_${index}`}
            onClick={addItem}
            style={{ ...addBtn, borderStyle: 'solid', color: colors.primary, borderColor: colors.primary }}
          >
            {t('team_edit_gamescript_item_confirm')}
          </button>
          <datalist id={`gamescript_item_suggest_dl_${index}`}>
            {magicNames.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </div>
      )}

      {hint && (
        <div style={{ ...typography.caption, color: colors.warning }}>{hint}</div>
      )}

      <input
        data-testid={`gamescript_note_${index}`}
        value={step.note ?? ''}
        maxLength={GAMESCRIPT_MAX_NOTE}
        placeholder={t('team_edit_gamescript_note_placeholder')}
        onChange={(e) => onNoteChange(e.target.value === '' ? null : e.target.value)}
        style={{
          width: '100%',
          maxWidth: 'none',
          boxSizing: 'border-box',
          padding: '5px 8px',
          borderRadius: borderRadius.sm,
          border: `1px solid ${colors.border}`,
          background: colors.background,
          color: colors.text,
          fontSize: 12,
        }}
      />
    </div>
  );
}
