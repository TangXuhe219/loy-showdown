/**
 * ADR-482：做法内的动作序列编辑器。
 *
 * 交互模型（单层步骤 + 卡内并列）：
 * - 动作按顺序横向排列；相邻动作之间有一个**关系连接钮**（→ 顺序 / 或者 / 并列），
 *   点开可在「顺序、或者（任选其一）、并列（都做，不分先后）」间切换；
 * - 「+ 添加动作」按钮打开统一浮层：选类型（技能 / 共鸣魔法 / 换入）+ 选与上一个动作的关系；
 * - 添加后的动作经 `normalizeActionJoins` 规整为合法关系组（写门由父级 apply 把关）。
 *
 * 纯渲染组件：所有变更经 onChange 上抛（L1-003）。
 */
import { useState, type CSSProperties } from 'react';
import { ArrowRight, Check, Plus } from 'lucide-react';
import { borderRadius, colors, SkillIcon, spacing, tint, typography } from '@loyshowdown/shared-ui';
import type { ResonanceMagicIconSource } from '../ResonanceMagicIcon';
import ResonanceMagicIcon from '../ResonanceMagicIcon';
import { skillIconUrl } from '../../../data/skillCatalog';
import type { SkillNameIndex } from '../../../data/gamescriptSkillMatch';
import {
  changeGamescriptActionJoin,
  nextActionJoinOptions,
  normalizeActionJoins,
  type GamescriptActionJson,
  type GamescriptActionJoin,
} from '../../../data/teamGamescript';
import { GamescriptActionChip } from './GamescriptActionChip';
import { GamescriptPopover, addPillStyle, inputBaseStyle } from './GamescriptUi';
// 保留 normalizeActionJoins 用于添加/删除动作后的合法化

export interface GamescriptActionSequenceProps {
  actions: GamescriptActionJson[];
  onChange: (next: GamescriptActionJson[]) => void;
  skillOptions: readonly { ref: number; name: string }[];
  carriedSkillRefs: ReadonlySet<number>;
  skillIndex: SkillNameIndex;
  magicByName: ReadonlyMap<string, ResonanceMagicIconSource>;
  magicNames: readonly string[];
  actionLimit: number;
  /** 本做法是否已指定成员（switch_in 需要成员）。 */
  hasMember: boolean;
  /** 测试 id 前缀（主做法 = gamescript_step_N；并列做法追加 _route_k）。 */
  testIdBase: string;
  /** 在顺序边界处把本步拆成两步（仅主做法提供；不提供 = 不显示拆点菜单项）。 */
  onSplitAtAction?: (actionIndex: number) => void;
  t: (key: string, options?: Record<string, unknown>) => string;
}

type PickerTab = 'skill' | 'magic' | 'switch';

const tabBtn = (active: boolean): CSSProperties => ({
  flex: 1,
  border: 'none',
  borderRadius: borderRadius.pill,
  padding: `5px ${spacing.xs}px`,
  background: active ? tint(colors.primary, 16) : 'transparent',
  color: active ? colors.primary : colors.textSecondary,
  fontWeight: active ? 700 : 500,
  fontSize: typography.caption.fontSize,
  fontFamily: typography.fontFamily,
  cursor: 'pointer',
});

const optionBtn = (active: boolean): CSSProperties => ({
  display: 'flex',
  alignItems: 'center',
  gap: spacing.sm,
  width: '100%',
  border: 'none',
  borderRadius: borderRadius.md,
  padding: `${spacing.sm}px`,
  background: active ? tint(colors.primary, 12) : 'transparent',
  color: colors.text,
  cursor: 'pointer',
  textAlign: 'left',
  fontFamily: typography.fontFamily,
  fontSize: typography.caption.fontSize,
});

export function GamescriptActionSequence({
  actions,
  onChange,
  skillOptions,
  carriedSkillRefs,
  skillIndex,
  magicByName,
  magicNames,
  actionLimit,
  hasMember,
  testIdBase,
  onSplitAtAction,
  t,
}: GamescriptActionSequenceProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [tab, setTab] = useState<PickerTab>('skill');
  const [rel, setRel] = useState<GamescriptActionJoin>('seq');
  const [itemText, setItemText] = useState('');
  const [relMenu, setRelMenu] = useState<number | null>(null);

  const full = actions.length >= actionLimit;

  const openPicker = () => {
    setPickerOpen((v) => !v);
    setRelMenu(null);
    setTab('skill');
    setRel('seq');
    setItemText('');
  };

  const addAction = (base: GamescriptActionJson) => {
    if (full) return;
    const join = actions.length === 0 || rel === 'seq' ? undefined : rel;
    const next = [...actions, join ? { ...base, join } : base];
    onChange(normalizeActionJoins(next));
    setPickerOpen(false);
    setItemText('');
  };

  const removeAt = (index: number) => {
    onChange(normalizeActionJoins(actions.filter((_, i) => i !== index)));
  };

  const changeJoin = (index: number, nextJoin: GamescriptActionJoin) => {
    onChange(changeGamescriptActionJoin(actions, index, nextJoin));
    setRelMenu(null);
  };

  const relationLabel = (join: GamescriptActionJoin): string =>
    join === 'or'
      ? t('team_edit_gamescript_relation_or')
      : join === 'all'
        ? t('team_edit_gamescript_relation_all')
        : t('team_edit_gamescript_relation_seq');

  const relationHint = (join: GamescriptActionJoin): string =>
    join === 'or'
      ? t('team_edit_gamescript_relation_or_hint')
      : join === 'all'
        ? t('team_edit_gamescript_relation_all_hint')
        : t('team_edit_gamescript_relation_seq_hint');

  const relationOptions: GamescriptActionJoin[] = ['seq', 'or', 'all'];
  const pickerAllowed = nextActionJoinOptions(actions);

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, flexWrap: 'wrap' }}>
      {actions.map((action, i) => {
        const join: GamescriptActionJoin = action.join === 'or' || action.join === 'all' ? action.join : 'seq';
        const showConnector = i > 0;
        // 已在关系组内的动作：切组关系/拆组都合法（changeGamescriptActionJoin 会整组切换）；仅顺序动作受追加约束。
        const connectorAllowed: GamescriptActionJoin[] =
          join !== 'seq' ? ['seq', 'or', 'all'] : nextActionJoinOptions(actions.slice(0, i));
        return (
          <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: spacing.xs }}>
            {showConnector && (
              <span style={{ position: 'relative', display: 'inline-flex' }}>
                <button
                  type="button"
                  data-testid={`${testIdBase}_action_rel_${i}`}
                  title={`${t('team_edit_gamescript_action_relation_aria')}：${relationLabel(join)}（${relationHint(join)}）`}
                  aria-label={`${t('team_edit_gamescript_action_relation_aria')}：${relationLabel(join)}`}
                  onClick={() => setRelMenu((v) => (v === i ? null : i))}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minWidth: 22,
                    height: 22,
                    padding: `0 ${spacing.xs}px`,
                    borderRadius: borderRadius.pill,
                    border: 'none',
                    background: join === 'seq' ? 'transparent' : tint(colors.primary, 14),
                    color: join === 'seq' ? colors.textTertiary : colors.primary,
                    cursor: 'pointer',
                    fontSize: typography.captionSecondary.fontSize,
                    fontWeight: 700,
                    fontFamily: typography.fontFamily,
                  }}
                >
                  {join === 'seq' ? <ArrowRight size={12} /> : relationLabel(join)}
                </button>
                <GamescriptPopover
                  open={relMenu === i}
                  onClose={() => setRelMenu(null)}
                  width={240}
                  testId={`${testIdBase}_action_rel_menu_${i}`}
                >
                  {relationOptions.map((opt) => {
                    const allowed = connectorAllowed.includes(opt);
                    return (
                      <button
                        key={opt}
                        type="button"
                        disabled={!allowed}
                        title={allowed ? undefined : t('team_edit_gamescript_relation_conflict_hint')}
                        onClick={() => allowed && changeJoin(i, opt)}
                        style={{
                          ...optionBtn(join === opt),
                          opacity: allowed ? 1 : 0.4,
                          cursor: allowed ? 'pointer' : 'not-allowed',
                        }}
                      >
                        <span style={{ flex: 1 }}>
                          <span style={{ fontWeight: 700, display: 'block' }}>{relationLabel(opt)}</span>
                          <span style={{ color: colors.textSecondary }}>
                            {allowed ? relationHint(opt) : t('team_edit_gamescript_relation_conflict_hint')}
                          </span>
                        </span>
                        {join === opt && <Check size={14} color={colors.primary} />}
                      </button>
                    );
                  })}
                  {onSplitAtAction && join === 'seq' && (
                    <button
                      type="button"
                      data-testid={`${testIdBase}_split_at_${i}`}
                      onClick={() => {
                        setRelMenu(null);
                        onSplitAtAction(i);
                      }}
                      style={{
                        display: 'flex',
                        width: '100%',
                        alignItems: 'center',
                        marginTop: spacing.xs,
                        padding: `${spacing.sm}px`,
                        border: 'none',
                        borderRadius: borderRadius.md,
                        background: colors.background,
                        color: colors.primary,
                        cursor: 'pointer',
                        textAlign: 'left',
                        fontFamily: typography.fontFamily,
                        fontSize: typography.caption.fontSize,
                        fontWeight: 600,
                      }}
                    >
                      {t('team_edit_gamescript_split_action')}
                    </button>
                  )}
                </GamescriptPopover>
              </span>
            )}
            <GamescriptActionChip
              action={action}
              skillName={action.type === 'skill' ? skillIndex.byRef.get(action.ref as number)?.name ?? null : null}
              magic={action.type === 'item' && typeof action.ref === 'string' ? magicByName.get(action.ref) ?? null : null}
              carried={action.type !== 'skill' || carriedSkillRefs.has(action.ref as number)}
              t={t}
              onRemove={() => removeAt(i)}
            />
          </span>
        );
      })}

      <span style={{ position: 'relative', display: 'inline-flex' }}>
        <button
          type="button"
          data-testid={`${testIdBase}_add_action`}
          disabled={full}
          title={full ? t('team_edit_gamescript_action_limit', { max: actionLimit }) : undefined}
          onClick={openPicker}
          style={{ ...addPillStyle, opacity: full ? 0.5 : 1, cursor: full ? 'not-allowed' : 'pointer' }}
        >
          <Plus size={12} />
          {t('team_edit_gamescript_action_add')}
        </button>
        <GamescriptPopover
          open={pickerOpen}
          onClose={() => setPickerOpen(false)}
          width={300}
          testId={`${testIdBase}_action_picker`}
        >
          <div style={{ display: 'flex', gap: 2, background: colors.background, borderRadius: borderRadius.pill, padding: 2 }}>
            {(['skill', 'magic', 'switch'] as PickerTab[]).map((key) => (
              <button
                key={key}
                type="button"
                data-testid={`${testIdBase}_pick_tab_${key}`}
                onClick={() => setTab(key)}
                style={tabBtn(tab === key)}
              >
                {key === 'skill'
                  ? t('team_edit_gamescript_action_pick_skill')
                  : key === 'magic'
                    ? t('team_edit_gamescript_action_pick_magic')
                    : t('team_edit_gamescript_action_pick_switch')}
              </button>
            ))}
          </div>

          {actions.length > 0 && (
            <div style={{ marginTop: spacing.sm }}>
              <div style={{ ...typography.captionSecondary, color: colors.textSecondary, marginBottom: spacing.xs }}>
                {t('team_edit_gamescript_action_relation_label')}
              </div>
              <div style={{ display: 'flex', gap: spacing.xs }}>
                {relationOptions.map((opt) => {
                  const allowed = pickerAllowed.includes(opt);
                  return (
                    <button
                      key={opt}
                      type="button"
                      data-testid={`${testIdBase}_pick_rel_${opt}`}
                      disabled={!allowed}
                      title={allowed ? relationHint(opt) : t('team_edit_gamescript_relation_conflict_hint')}
                      onClick={() => allowed && setRel(opt)}
                      style={{
                        flex: 1,
                        border: 'none',
                        borderRadius: borderRadius.pill,
                        padding: `4px ${spacing.xs}px`,
                        cursor: allowed ? 'pointer' : 'not-allowed',
                        fontFamily: typography.fontFamily,
                        fontSize: typography.caption.fontSize,
                        fontWeight: 600,
                        background: rel === opt ? tint(colors.primary, 16) : colors.background,
                        color: rel === opt ? colors.primary : colors.textSecondary,
                        opacity: allowed ? 1 : 0.4,
                      }}
                    >
                      {relationLabel(opt)}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div style={{ marginTop: spacing.sm }}>
            {tab === 'skill' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.xs }}>
                {skillOptions.length === 0 && (
                  <span style={{ ...typography.caption, color: colors.textSecondary }}>
                    {t('team_edit_gamescript_skill_pick_empty')}
                  </span>
                )}
                {skillOptions.map((s) => (
                  <button
                    key={s.ref}
                    type="button"
                    data-testid={`${testIdBase}_skill_option_${s.ref}`}
                    onClick={() => addAction({ type: 'skill', ref: s.ref })}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: spacing.xs,
                      padding: `4px ${spacing.sm}px 4px ${spacing.xs}px`,
                      borderRadius: borderRadius.pill,
                      border: 'none',
                      background: colors.background,
                      color: colors.text,
                      cursor: 'pointer',
                      fontFamily: typography.fontFamily,
                      fontSize: typography.caption.fontSize,
                    }}
                  >
                    <SkillIcon
                      iconUrl={skillIconUrl(s.name)}
                      name={s.name}
                      size={20}
                      showLabel={false}
                      style={{ flexDirection: 'row', gap: 0 }}
                    />
                    <span>{s.name}</span>
                  </button>
                ))}
              </div>
            )}

            {tab === 'magic' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.xs }}>
                  {magicNames.map((name) => {
                    const magic = magicByName.get(name) ?? null;
                    return (
                      <button
                        key={name}
                        type="button"
                        onClick={() => addAction({ type: 'item', ref: name })}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: spacing.xs,
                          padding: `4px ${spacing.sm}px 4px ${spacing.xs}px`,
                          borderRadius: borderRadius.pill,
                          border: 'none',
                          background: colors.background,
                          color: colors.text,
                          cursor: 'pointer',
                          fontFamily: typography.fontFamily,
                          fontSize: typography.caption.fontSize,
                        }}
                      >
                        {magic && <ResonanceMagicIcon magic={magic} size={18} />}
                        <span>{name}</span>
                      </button>
                    );
                  })}
                </div>
                <div style={{ display: 'flex', gap: spacing.xs }}>
                  <input
                    autoFocus
                    data-testid={`${testIdBase}_item_input`}
                    list={`${testIdBase}_item_suggest_dl`}
                    value={itemText}
                    placeholder={t('team_edit_gamescript_item_input_placeholder')}
                    onChange={(e) => setItemText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const name = itemText.trim();
                        if (name) addAction({ type: 'item', ref: name });
                      }
                    }}
                    style={{ ...inputBaseStyle, flex: 1 }}
                    aria-label={t('team_edit_gamescript_item_input_placeholder')}
                  />
                  <button
                    type="button"
                    data-testid={`${testIdBase}_item_confirm`}
                    disabled={itemText.trim() === ''}
                    onClick={() => {
                      const name = itemText.trim();
                      if (name) addAction({ type: 'item', ref: name });
                    }}
                    style={{ ...addPillStyle, opacity: itemText.trim() === '' ? 0.5 : 1 }}
                  >
                    {t('team_edit_gamescript_item_confirm')}
                  </button>
                  <datalist id={`${testIdBase}_item_suggest_dl`}>
                    {magicNames.map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                </div>
              </div>
            )}

            {tab === 'switch' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
                <button
                  type="button"
                  data-testid={`${testIdBase}_add_switch`}
                  disabled={!hasMember}
                  title={!hasMember ? t('team_edit_gamescript_switch_need_member') : undefined}
                  onClick={() => addAction({ type: 'switch_in' })}
                  style={{ ...addPillStyle, opacity: hasMember ? 1 : 0.5, cursor: hasMember ? 'pointer' : 'not-allowed', justifyContent: 'center' }}
                >
                  {t('team_edit_gamescript_action_switch')}
                </button>
                {!hasMember && (
                  <span style={{ ...typography.caption, color: colors.warning }}>
                    {t('team_edit_gamescript_switch_need_member')}
                  </span>
                )}
              </div>
            )}
          </div>
        </GamescriptPopover>
      </span>
    </div>
  );
}
