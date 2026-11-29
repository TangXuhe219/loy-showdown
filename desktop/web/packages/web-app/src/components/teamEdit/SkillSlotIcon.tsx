/**
 * 配队卡片技能图标（ADR-380）：技能图标 + 右下能耗角标。
 *
 * 复用现有 `skillIconUrl`（按技能名→拼音查 626 张图标，失败首字兜底）；
 * 不新造技能详情交互——悬停/点击由父级转给现有 `SkillDetailPopup`。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（尺寸/色走 tokens）
 */
import { useState } from 'react';
import { borderRadius, colors, spacing, teamCard } from '@loyshowdown/shared-ui';
import { skillIconUrl, skillIconUrlPng, type SkillEntry } from '../../data/skillCatalog';

export interface SkillSlotIconProps {
  /** null = 空技能位（虚线 + 加号） */
  skill: SkillEntry | null;
  /** 图标最大边长（宽屏 44 / 窄屏 36）；实际宽度随 4 列网格自适应 */
  maxSize: number;
  onHoverStart?: (skill: SkillEntry) => void;
  onHoverEnd?: () => void;
  onSelect?: (skill: SkillEntry) => void;
  onEmptyClick?: () => void;
}

/**
 * 技能图标（webp → png → 首字逐级回退）。**公共实现，禁止各处自写 img**（L1-016 / L2-011）。
 *
 * 2026-11-28 用户报「技能图标显示不出来」的修复：
 * - 旧 `SkillSlotIcon` 只有一个 `failed` 布尔：任意一次网络抖动（切 SW / 弱网 / 并发图标请求）
 *   就让该格**永久**退化为首字（组件不重置，只能整页刷新）；现改为逐级回退并随 src 变化重试；
 * - 旧 `TeamSlotCardView`（广场/只读槽卡）**完全没有 onError** ⇒ 加载失败直接空白格；
 * - 去掉 `loading="lazy"`：图标仅 ~6KB，而配队页单页 600+ img（218 立绘 + 300+ 属性图标）时，
 *   滚动容器内的 lazy 图常不触发加载，实测表现为技能格空白。
 */
export function SkillIconImage({
  name,
  fallbackFontSize,
  style,
}: {
  name: string;
  fallbackFontSize: number;
  style?: React.CSSProperties;
}) {
  const [attempt, setAttempt] = useState(0);
  const webp = skillIconUrl(name);
  const png = skillIconUrlPng(name);
  const url = attempt === 0 ? (webp ?? png) : attempt === 1 ? png : null;
  if (!url) {
    return (
      <span style={{ fontSize: fallbackFontSize, fontWeight: 700, color: colors.textSecondary }}>
        {name.slice(0, 1)}
      </span>
    );
  }
  return (
    <img
      key={url}
      src={url}
      alt={name}
      decoding="async"
      onError={() => setAttempt((a) => a + 1)}
      style={style}
    />
  );
}

/**
 * 能耗角标（2026-11-24 用户口径：**统一黑底白字圈**，不再按能耗红/黄分级——
 * 红色技能图标上的红色角标辨识度太差）。固定视觉、不随主题；导出供只读槽卡复用（L1-016）。
 * 参数保留（调用方仍传能耗，未来若恢复分级只改本函数）。
 */
export function costBadgeStyle(_cost: number): React.CSSProperties {
  return {
    background: 'rgba(35,32,28,0.85)', // @theme-fixed: 能耗角标黑底（压在任意技能图标上恒定可读）
    color: '#FFFFFF', // @theme-fixed: 能耗角标白字
    borderColor: 'rgba(255,255,255,0.35)', // @theme-fixed: 能耗角标白描边圈
  };
}

export function SkillSlotIcon({
  skill,
  maxSize,
  onHoverStart,
  onHoverEnd,
  onSelect,
  onEmptyClick,
}: SkillSlotIconProps) {
  const box: React.CSSProperties = {
    position: 'relative',
    width: '100%',
    maxWidth: maxSize,
    aspectRatio: '1',
    justifySelf: 'center',
    padding: 0,
    border: 'none',
    background: 'transparent',
    cursor: 'pointer',
    borderRadius: teamCard.skillIconRadius,
  };

  if (!skill) {
    return (
      <button
        type="button"
        data-testid="skill_slot_empty"
        aria-label="空技能位"
        onClick={onEmptyClick}
        style={{
          ...box,
          border: `1px dashed ${colors.borderStrong}`,
          color: colors.textTertiary,
          background: colors.surfaceSecondary,
          fontSize: 18,
          lineHeight: 1,
        }}
      >
        +
      </button>
    );
  }

  return (
    <button
      type="button"
      data-testid="skill_slot_icon"
      aria-label={`${skill.name}，能耗 ${skill.costBase}`}
      onMouseEnter={() => onHoverStart?.(skill)}
      onMouseLeave={() => onHoverEnd?.()}
      onClick={(e) => {
        e.stopPropagation();
        onSelect?.(skill);
      }}
      style={box}
    >
      <span
        style={{
          display: 'flex',
          width: '100%',
          height: '100%',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          borderRadius: teamCard.skillIconRadius,
          border: `1px solid ${colors.border}`,
          background: colors.surface,
        }}
      >
        {skill ? (
          <SkillIconImage
            name={skill.name}
            fallbackFontSize={Math.max(11, maxSize * 0.3)}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : null}
      </span>
      <span
        style={{
          position: 'absolute',
          right: -4,
          bottom: -4,
          minWidth: teamCard.costBadgeSize,
          height: teamCard.costBadgeSize,
          padding: `0 ${spacing.chip}px`,
          borderRadius: borderRadius.round,
          border: '1px solid transparent',
          fontSize: teamCard.costBadgeFontSize,
          fontWeight: 700,
          lineHeight: `${teamCard.costBadgeSize - 2}px`,
          textAlign: 'center',
          ...costBadgeStyle(skill.costBase),
        }}
      >
        {skill.costBase}
      </span>
    </button>
  );
}
