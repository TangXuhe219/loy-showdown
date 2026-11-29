/**
 * 技能机制标签行（蓄力 / 迅捷 / 巧变 / 连击 / 打断）— 单点实现（L2-011）。
 *
 * 2026-09-21 新增：把原先内联在 `SkillListPage` 里的三个角标抽成公共组件，并补上
 * 数据侧已就绪的**迅捷 / 巧变**两项；技能列表与技能详情弹窗共用同一实现。
 *
 * 口径：
 * - 标签由数据字段驱动（技能图鉴条目），无值则不渲染；
 * - 颜色取语义令牌（shared-ui `colors.warning/primary/error/success/accent`），
 *   无硬编码（L1-007 / L1-008）；与 Android `SkillMechanicTags` 同标签集与颜色语义
 *   （codereview 10.9 三端同步；Windows 经 `@web/*` 复用本文件）。
 *
 * ✅ 符合 L1-007 / L1-008（令牌消费）、L2-011（不复制粘贴）、L3-005（i18n）
 */
import { useTranslation } from 'react-i18next';
import { colors } from '@loyshowdown/shared-ui';

/**
 * 标签所需的机制字段（结构子集）：技能图鉴条目 `SkillEntry` 与技能详情数据
 * `SkillDetailData` 均满足，避免为复用而强行统一两种数据形态。
 */
export interface SkillMechanicFlags {
  isChargeSkill?: boolean;
  isSwift?: boolean;
  /** 巧变范围（null/undefined = 非巧变技能） */
  qiaoBianScope?: unknown;
  isCombo?: boolean;
  isInterrupt?: boolean;
}

export function SkillMechanicTags({ skill, fontSize = 11 }: { skill: SkillMechanicFlags; fontSize?: number }) {
  const { t } = useTranslation();

  const tags: Array<{ key: string; label: string; color: string }> = [];
  if (skill.isChargeSkill) tags.push({ key: 'charge', label: t('skill_list_charge'), color: colors.warning });
  if (skill.isSwift) tags.push({ key: 'swift', label: t('skill_list_swift'), color: colors.success });
  if (skill.qiaoBianScope) tags.push({ key: 'qiaobian', label: t('skill_list_qiaobian'), color: colors.accent });
  if (skill.isCombo) tags.push({ key: 'combo', label: t('skill_list_combo'), color: colors.primary });
  if (skill.isInterrupt) tags.push({ key: 'interrupt', label: t('skill_list_interrupt'), color: colors.error });

  if (tags.length === 0) return null;
  return (
    <>
      {tags.map((tag) => (
        <span key={tag.key} style={{ fontSize, color: tag.color, flexShrink: 0, fontWeight: 600 }}>
          {tag.label}
        </span>
      ))}
    </>
  );
}
