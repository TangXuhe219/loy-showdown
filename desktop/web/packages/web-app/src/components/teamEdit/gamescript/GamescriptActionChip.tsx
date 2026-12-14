/**
 * ADR-475 D3：剧本卡动作 chip（技能图标 / 共鸣魔法图标 / 未识别标记）。
 *
 * 2026-12-13 用户反馈：旧 chip 只有文字，「共鸣魔法·有盾点盾」这类假共鸣魔法铺满卡片。
 * 现在三种视觉态严格区分：
 * - skill：技能图标 + 正式名；**队伍未携带** → 琥珀色描边 + title（该动作执行不了）；
 * - item 命中共鸣魔法清单：魔法图标 + 名字；
 * - item 未命中：警示图标 +「未识别」+ 原文（**不冒充共鸣魔法**，L1-019）。
 */
import { AlertCircle, ArrowLeftRight } from 'lucide-react';
import { borderRadius, colors, SkillIcon, typography } from '@loyshowdown/shared-ui';
import ResonanceMagicIcon, { type ResonanceMagicIconSource } from '../ResonanceMagicIcon';
import { skillIconUrl } from '../../../data/skillCatalog';
import type { GamescriptActionJson } from '../../../data/teamGamescript';

export interface GamescriptActionChipProps {
  action: GamescriptActionJson;
  /** skill 的正式名（skillIndex 命中时；未命中为 null）。 */
  skillName: string | null;
  /** item 命中共鸣魔法清单时的条目；未命中/非 item = null。 */
  magic: ResonanceMagicIconSource | null;
  /** skill 是否在队伍携带集合内（false → 标「未携带」）。 */
  carried: boolean;
  t: (key: string, options?: Record<string, unknown>) => string;
  onRemove: () => void;
}

const chipBase: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '3px 8px 3px 4px',
  borderRadius: borderRadius.sm,
  fontSize: 12,
  color: colors.text,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  maxWidth: '100%',
};

const removeBtn: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: colors.textSecondary,
  cursor: 'pointer',
  padding: '0 2px',
  fontSize: 14,
  lineHeight: 1,
};

export function GamescriptActionChip({
  action,
  skillName,
  magic,
  carried,
  t,
  onRemove,
}: GamescriptActionChipProps) {
  let icon: React.ReactNode;
  let label: string;
  let border: string = colors.border;
  let title: string | undefined;

  if (action.type === 'switch_in') {
    icon = <ArrowLeftRight size={16} color={colors.textSecondary} />;
    label = t('team_edit_gamescript_action_switch');
  } else if (action.type === 'skill') {
    if (skillName == null) {
      // 目录里查不到（旧 id 空间 / 协议新技能）：显式未识别，不拿裸 id 冒充正式名。
      label = `${t('team_edit_gamescript_action_unresolved')}·${String(action.ref)}`;
      icon = <AlertCircle size={16} color={colors.warning} />;
      border = colors.warning;
      title = t('team_edit_gamescript_action_unresolved_hint');
    } else {
      label = skillName;
      icon = (
        <SkillIcon
          iconUrl={skillIconUrl(skillName)}
          name={skillName}
          size={18}
          showLabel={false}
          style={{ flexDirection: 'row', gap: 0 }}
        />
      );
      if (!carried) {
        border = colors.warning;
        title = t('team_edit_gamescript_action_not_carried');
      }
    }
  } else if (magic) {
    label = magic.name;
    icon = <ResonanceMagicIcon magic={magic} size={18} />;
  } else {
    label = `${t('team_edit_gamescript_action_unresolved')}·${String(action.ref)}`;
    icon = <AlertCircle size={16} color={colors.warning} />;
    border = colors.warning;
    title = t('team_edit_gamescript_action_unresolved_hint');
  }

  return (
    <span style={{ ...chipBase, borderColor: border }} title={title}>
      {icon}
      <span style={{ ...typography.caption, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {label}
      </span>
      <button
        aria-label={`${t('team_edit_gamescript_action_remove')} ${label}`}
        onClick={onRemove}
        style={removeBtn}
      >
        ×
      </button>
    </span>
  );
}
