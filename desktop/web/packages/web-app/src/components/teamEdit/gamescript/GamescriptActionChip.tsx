/**
 * ADR-475 D3 / ADR-482：剧本卡动作 chip（技能图标 / 共鸣魔法图标 / 未识别标记）。
 *
 * 三种状态严格区分（不冒充，L1-019）：
 * - skill：技能图标 + 正式名；队伍未携带 → 警示底 + 提示（该动作执行不了）；
 * - item 命中共鸣魔法清单：魔法图标 + 名字；
 * - 未识别：警示图标 +「未识别·原文/id」+ 警示底。
 *
 * 视觉统一为白色药丸（surface + shadows.sm），与成员选择器 / 添加按钮同语法（ADR-482）。
 */
import { AlertCircle, ArrowLeftRight, X } from 'lucide-react';
import { borderRadius, colors, shadows, SkillIcon, spacing, typography } from '@loyshowdown/shared-ui';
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
  /** 可编辑态传入显示删除按钮；只读展示（广场详情）不传 = 只读 chip。 */
  onRemove?: () => void;
}

const removeBtn: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  border: 'none',
  background: 'transparent',
  color: colors.textTertiary,
  cursor: 'pointer',
  padding: 0,
  width: 16,
  height: 16,
  borderRadius: borderRadius.full,
  flexShrink: 0,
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
  let warn = false;
  let title: string | undefined;

  if (action.type === 'switch_in') {
    icon = <ArrowLeftRight size={14} color={colors.textSecondary} />;
    label = t('team_edit_gamescript_action_switch');
  } else if (action.type === 'skill') {
    if (skillName == null) {
      // 目录里查不到（旧 id 空间 / 协议新技能）：显式未识别，不拿裸 id 冒充正式名。
      label = `${t('team_edit_gamescript_action_unresolved')}·${String(action.ref)}`;
      icon = <AlertCircle size={14} color={colors.warning} />;
      warn = true;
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
        warn = true;
        title = t('team_edit_gamescript_action_not_carried');
      }
    }
  } else if (magic) {
    label = magic.name;
    icon = <ResonanceMagicIcon magic={magic} size={18} />;
  } else {
    label = `${t('team_edit_gamescript_action_unresolved')}·${String(action.ref)}`;
    icon = <AlertCircle size={14} color={colors.warning} />;
    warn = true;
    title = t('team_edit_gamescript_action_unresolved_hint');
  }

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: spacing.xs,
        padding: `3px ${spacing.xs}px 3px 6px`,
        borderRadius: borderRadius.pill,
        background: warn ? colors.warningBg : colors.surface,
        color: warn ? colors.warning : colors.text,
        boxShadow: shadows.sm,
        maxWidth: '100%',
        boxSizing: 'border-box',
      }}
      title={title}
    >
      {icon}
      <span
        style={{
          fontFamily: typography.fontFamily,
          fontSize: typography.caption.fontSize,
          lineHeight: typography.caption.lineHeight,
          fontWeight: 500,
          color: warn ? colors.warning : colors.text,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {label}
      </span>
      {onRemove && (
        <button
          type="button"
          aria-label={`${t('team_edit_gamescript_action_remove')} ${label}`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          style={removeBtn}
        >
          <X size={12} color={colors.textTertiary} />
        </button>
      )}
    </span>
  );
}
