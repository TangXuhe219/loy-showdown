/**
 * ADR-475 D3：剧本卡单步卡片（直观形态：成员小头像 + 技能图标 + 动作 chips）。
 *
 * v2.1（2026-12-13 用户反馈二订）：
 * - **真·叠卡形态**：标题行常显（序号 + 步骤名 + 成员头像摘要 + 收起/展开），内容可折叠——
 *   收起时整叠卡片只露标题行，视觉上就是一叠卡（用户原话「真的像卡片那样，可以叠加起来」）；
 * - **并列做法（alts）**：每步可挂「或者：…」替换项（契约 v1.2；宏观视角下可互换的选择
 *   要并列呈现而非拆成多步——2026-12-13 用户反馈）；
 * - **合并到下一步**：宏观粒度交给人工微调（「步骤很难定义到什么程度才算足够宏观」——
 *   合并相邻步 = 把粒度调粗的直接手段）。
 *
 * 纯渲染组件：所有状态变更经回调上抛（校验口径仍由 TeamGamescriptCard 的写门决定）。
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌）、L2-011（复用 SkillIcon/ResonanceMagicIcon）。
 */
import { useState } from 'react';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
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
  /** 并列做法变更（整组替换）。 */
  onAltsChange: (alts: string[]) => void;
  onMemberChange: (member: GamescriptMemberJson | null) => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
  /** 合并到下一步（把本步内容并入下一张卡；最后一步禁用）。 */
  onMergeNext: () => void;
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
  boxShadow: `0 1px 2px rgba(0,0,0,0.04)`,
};

const goalInputStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 140,
  padding: '4px 8px',
  borderRadius: borderRadius.sm,
  border: 'none',
  background: 'transparent',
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
  onAltsChange,
  onMemberChange,
  onMove,
  onRemove,
  onMergeNext,
  onAddAction,
  onRemoveAction,
}: GamescriptStepCardProps) {
  // 折叠态：组件内自管（默认展开；点标题行收起/展开——「一叠卡」形态）
  const [collapsed, setCollapsed] = useState(false);
  const [memberOpen, setMemberOpen] = useState(false);
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  const [itemPicking, setItemPicking] = useState(false);
  const [itemDraft, setItemDraft] = useState('');
  const [altPicking, setAltPicking] = useState(false);
  const [altDraft, setAltDraft] = useState('');
  const [hint, setHint] = useState<string | null>(null);

  const memberKey = step.member
    ? JSON.stringify({ family_id: step.member.family_id, form_id: step.member.form_id })
    : '';
  const currentMember = step.member ? memberOptions.find((o) => o.key === memberKey) ?? null : null;
  const memberMissing = step.member != null && currentMember == null;
  const actionsFull = step.actions.length >= actionLimit;
  const altsFull = (step.alts?.length ?? 0) >= 4;

  const addItem = () => {
    const name = itemDraft.trim();
    if (!name) return;
    onAddAction({ type: 'item', ref: name });
    setItemDraft('');
    setItemPicking(false);
  };

  const addAlt = () => {
    const text = altDraft.trim();
    if (!text) return;
    onAltsChange([...(step.alts ?? []), text].slice(0, 4));
    setAltDraft('');
    setAltPicking(false);
  };

  const memberLabel = currentMember
    ? currentMember.label
    : memberMissing
      ? t('team_edit_gamescript_member_missing')
      : t('team_edit_gamescript_member_none');

  const closePickers = () => {
    setMemberOpen(false);
    setSkillPickerOpen(false);
    setItemPicking(false);
    setAltPicking(false);
  };

  return (
    <div data-testid={`gamescript_step_${index}`} style={cardStyle}>
      {/* 标题行：常显。点击收起/展开；收起时整叠卡只剩标题行（叠加形态） */}
      <div
        data-testid={`gamescript_step_header_${index}`}
        onClick={() => setCollapsed((v) => !v)}
        style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, cursor: 'pointer', flexWrap: 'wrap' }}
      >
        <span
          style={{
            width: 24,
            height: 24,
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
          onClick={(e) => e.stopPropagation()}
          placeholder={goalPlaceholder}
          style={goalInputStyle}
          aria-label={t('team_edit_gamescript_goal_label')}
        />
        <span style={{ ...typography.caption, color: colors.textSecondary, flexShrink: 0 }}>
          {currentMember ? currentMember.name : memberMissing ? t('team_edit_gamescript_member_missing') : ''}
        </span>
        <span style={{ flex: 1 }} />
        <span
          onClick={(e) => e.stopPropagation()}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}
        >
          <button disabled={index === 0} onClick={() => onMove(-1)} style={iconTextBtn}>
            {t('team_edit_gamescript_move_up')}
          </button>
          <button disabled={index === stepCount - 1} onClick={() => onMove(1)} style={iconTextBtn}>
            {t('team_edit_gamescript_move_down')}
          </button>
          <button disabled={index === stepCount - 1} onClick={onMergeNext} style={iconTextBtn}>
            {t('team_edit_gamescript_merge_next')}
          </button>
          <button onClick={onRemove} style={{ ...iconTextBtn, color: colors.error }}>
            {t('team_edit_gamescript_remove')}
          </button>
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', color: colors.textSecondary, flexShrink: 0 }}>
          {collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
        </span>
      </div>

      {!collapsed && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ ...typography.caption, color: colors.textSecondary }}>{t('team_edit_gamescript_member_label')}</span>
            {/* 成员选择：头像 + 名字（自定义下拉；缺失成员保留为警示态，仅可改选/删除） */}
            <div style={{ position: 'relative' }}>
              <button
                data-testid={`gamescript_member_${index}`}
                onClick={() => {
                  setMemberOpen((v) => !v);
                  closePickers();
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
                      left: 0,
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
                closePickers();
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
                closePickers();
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

          {/* 并列做法显示行（宏观视角下可互换的选择——2026-12-13 用户反馈） */}
          {(step.alts?.length ?? 0) > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingLeft: spacing.md }}>
              {(step.alts ?? []).map((alt, j) => (
                <div key={j} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ ...typography.caption, color: colors.textSecondary, flexShrink: 0 }}>
                    {t('team_edit_gamescript_alt_prefix')}
                  </span>
                  <span style={{ ...typography.caption, color: colors.text, flex: 1 }}>{alt}</span>
                  <button
                    aria-label={`${t('team_edit_gamescript_alt_remove')} ${j + 1}`}
                    onClick={() => onAltsChange((step.alts ?? []).filter((_, k) => k !== j))}
                    style={{ border: 'none', background: 'transparent', color: colors.textSecondary, cursor: 'pointer', padding: 0 }}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          {altPicking && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ ...typography.caption, color: colors.textSecondary, flexShrink: 0 }}>
                {t('team_edit_gamescript_alt_prefix')}
              </span>
              <input
                autoFocus
                data-testid={`gamescript_alt_input_${index}`}
                value={altDraft}
                placeholder={t('team_edit_gamescript_alt_input_placeholder')}
                onChange={(e) => setAltDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') addAlt();
                  else if (e.key === 'Escape') {
                    setAltPicking(false);
                    setAltDraft('');
                  }
                }}
                style={{
                  padding: '4px 8px',
                  borderRadius: borderRadius.sm,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  color: colors.text,
                  fontSize: 12,
                  flex: 1,
                  minWidth: 200,
                }}
                aria-label={t('team_edit_gamescript_alt_input_placeholder')}
              />
              <button
                data-testid={`gamescript_alt_confirm_${index}`}
                onClick={addAlt}
                style={{ ...addBtn, borderStyle: 'solid', color: colors.primary, borderColor: colors.primary }}
              >
                {t('team_edit_gamescript_alt_confirm')}
              </button>
            </div>
          )}
          <button
            data-testid={`gamescript_add_alt_${index}`}
            disabled={altsFull}
            onClick={() => {
              setAltPicking((v) => !v);
              setAltDraft('');
              closePickers();
              setHint(null);
            }}
            style={addBtn}
          >
            <Plus size={12} />
            {t('team_edit_gamescript_alt_add')}
          </button>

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

          {/* 并列做法（契约 v1.2）：宏观视角下可互换的选择，逐条并列——不拆成多步 */}
          {(step.alts?.length ?? 0) > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {(step.alts ?? []).map((alt, j) => (
                <div key={j} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ ...typography.caption, color: colors.textSecondary, flexShrink: 0 }}>
                    {t('team_edit_gamescript_alt_prefix')}
                  </span>
                  <span style={{ ...typography.caption, color: colors.text, flex: 1 }}>{alt}</span>
                  <button
                    aria-label={`${t('team_edit_gamescript_alt_remove')} ${j + 1}`}
                    onClick={() => onAltsChange((step.alts ?? []).filter((_, k) => k !== j))}
                    style={{ border: 'none', background: 'transparent', color: colors.textSecondary, cursor: 'pointer', padding: 0 }}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          {altPicking && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ ...typography.caption, color: colors.textSecondary, flexShrink: 0 }}>
                {t('team_edit_gamescript_alt_prefix')}
              </span>
              <input
                autoFocus
                data-testid={`gamescript_alt_input_${index}`}
                value={altDraft}
                placeholder={t('team_edit_gamescript_alt_input_placeholder')}
                onChange={(e) => setAltDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const text = altDraft.trim();
                    if (!text) return;
                    onAltsChange([...(step.alts ?? []), text].slice(0, 4));
                    setAltDraft('');
                    setAltPicking(false);
                  } else if (e.key === 'Escape') {
                    setAltPicking(false);
                    setAltDraft('');
                  }
                }}
                style={{
                  padding: '4px 8px',
                  borderRadius: borderRadius.sm,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  color: colors.text,
                  fontSize: 12,
                  flex: 1,
                  minWidth: 200,
                }}
                aria-label={t('team_edit_gamescript_alt_input_placeholder')}
              />
              <button
                data-testid={`gamescript_alt_confirm_${index}`}
                onClick={() => {
                  const text = altDraft.trim();
                  if (!text) return;
                  onAltsChange([...(step.alts ?? []), text].slice(0, 4));
                  setAltDraft('');
                  setAltPicking(false);
                }}
                style={{ ...addBtn, borderStyle: 'solid', color: colors.primary, borderColor: colors.primary }}
              >
                {t('team_edit_gamescript_alt_confirm')}
              </button>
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
        </>
      )}
    </div>
  );
}
