/**
 * 技能池卡片（共享组件；技能选择浮层 SkillPoolSheet 及其消费页共用）。
 *
 * 形态对齐 Flutter `lib/widgets/skill_pool_card.dart` 与 Android
 * `core/ui/.../components/SkillPoolCard.kt`（横向紧凑卡片）：
 * - 左侧 36px 技能图标（[SkillIcon]，查无图标自动回退首字占位）
 *   + 左下角能耗角标（costBase > 0 时黑底白字）
 *   + 选中态左上角品牌色星标（不用对勾）
 * - 右侧：技能名（单行省略）+ 属性图标 + 属性中文名 · 威力
 * - 选中态：品牌色 1.5px 边框 + 品牌色淡底
 *
 * 2026-09-24 抽出（原名内联于 SkillPoolSheet，图标位曾用「技能名首字」文本占位，
 * 且缺能耗角标与选中星标——属未完成实现，本次补齐并与 Android/参考端同形）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L2-011（三处技能池同源不复制）、L2-018（令牌消费）
 */
import { useTranslation } from 'react-i18next';
import { Star } from 'lucide-react';
import { colors, SkillIcon, TypeIcon, getTypeName, borderRadius } from '@loyshowdown/shared-ui';
import { skillIconUrl, type SkillEntry } from '../../data/skillCatalog';

export function SkillPoolCard({
  skill,
  selected,
  onClick,
}: {
  skill: SkillEntry;
  selected: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); }
      }}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '6px 8px',
        borderRadius: borderRadius.r10,
        border: `1.5px solid ${selected ? colors.primary : colors.border}`,
        background: selected ? colors.primarySoft : colors.surface,
        cursor: 'pointer',
        minWidth: 0,
      }}
    >
      {/* 左：技能图标 + 能耗角标 + 选中星标 */}
      <span style={{ position: 'relative', width: 36, height: 36, flexShrink: 0 }}>
        <SkillIcon
          iconUrl={skillIconUrl(skill.name)}
          name={skill.name}
          size={36}
          showLabel={false}
          style={{ width: 36, height: 36 }}
        />
        {skill.costBase > 0 && (
          <span
            style={{
              position: 'absolute',
              left: 1,
              bottom: 1,
              padding: '0 3px',
              borderRadius: borderRadius.sm,
              background: 'rgba(0,0,0,0.87)', /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
              color: '#FFFFFF',
              fontSize: 10,
              lineHeight: '12px',
              fontWeight: 700,
            }}
          >
            {skill.costBase}
          </span>
        )}
        {selected && (
          <Star
            size={12}
            color={colors.primary}
            fill={colors.primary}
            style={{ position: 'absolute', top: 0, left: 0 }}
          />
        )}
      </span>
      {/* 右：技能名 + 属性/威力 */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: selected ? colors.primary : colors.text,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {skill.name}
        </div>
        <div
          style={{
            fontSize: 10,
            color: colors.textSecondary,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            marginTop: 2,
          }}
        >
          <TypeIcon type={skill.type} size={12} />
          {getTypeName(t, skill.type)} · {skill.power != null ? `${skill.power}` : '—'}
        </div>
      </div>
    </div>
  );
}
