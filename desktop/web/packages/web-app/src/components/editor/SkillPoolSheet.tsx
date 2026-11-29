/**
 * 技能池选择浮层（共享组件；PetBuildEdit / DamageCalculator / TeamEdit 三页同源消费）。
 *
 * 对齐 Flutter team_edit_page._buildSkillSelectionOverlay + 共享组件 SkillFilterBar/SkillPoolCard：
 * - 底部半屏浮层（仅点关闭钮才关；筛选/选择不自动关闭），高度随内容、上限 52vh
 * - 筛选标签 + 技能卡片网格；卡片 = 共享组件 [SkillPoolCard]（技能图标 + 能耗角标 + 选中星标 + 名称 + 属性/威力）
 *
 * 分组维度（2026-10-04 新增，用户设置「技能选择分类方式」可切换，默认按习得方式）：
 * - 按习得方式（现状）：全部 / 基础 / 技能石 / 血脉
 * - 按技能类型：全部 / 攻击 / 防御 / 状态 / 血脉——血脉技能与血脉编辑联动，单列一节不并入类型节
 * - 「全部」为分组呈现（按当前模式分节 + 节标题带数量，空节跳过），选具体标签时该节平铺
 * - 分组实现单一真相源：[buildSkillSections]（data/skillPoolGrouping）
 *
 * 布局（2026-09-24 修，用户反馈「技能布局不合理」）：
 * - 内容（筛选条 + 网格）与壳层正文列**同宽居中**（[CONTENT_MAX_WIDTH]，与 App.tsx 正文列同一常量）：
 *   浮层本身是 `position: fixed` 全窗口，此前不跟随正文列 ⇒ 宽屏下筛选标签与关闭钮被拉开近整屏、
 *   卡片被拉到 ~770px 长条（实测 2380px 宽窗口下卡片 ≈770×62，比例 12:1）。
 * - 列数按窗口档位自适应（消费 tokens.breakpoints，禁止硬编码断点）：
 *   compact 3 / medium 4 / expanded 6 ⇒ 卡宽稳定在 ~110-180px，贴合参考端「3 列 ≈127px 卡宽」的设计意图。
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, CONTENT_MAX_WIDTH, useWindowClass, type WindowClass, borderRadius } from '@loyshowdown/shared-ui';
import type { SkillEntry } from '../../data/skillCatalog';
import { buildSkillSections } from '../../data/skillPoolGrouping';
import { useUiPreferencesStore } from '../../stores/uiPreferencesStore';
import { SkillPoolCard } from './SkillPoolCard';

/** 窗口档位 → 网格列数（compact 手机 3 / medium 平板 4 / expanded 电脑 6）。
 *  不用 shared-ui 的 `gridColumnsOf`（1/2/3 是页面级卡片栅格口径），技能卡是紧凑横卡，密度更高。 */
function skillGridColumns(windowClass: WindowClass): number {
  switch (windowClass) {
    case 'compact':
      return 3;
    case 'medium':
      return 4;
    case 'expanded':
      return 6;
  }
}

/** 技能选择浮层（底部半屏：筛选标签 + 分组网格 + 关闭；对齐 Flutter _buildSkillSelectionOverlay） */
export function SkillPoolSheet({
  pool,
  bloodlineType,
  selectedIds,
  onToggle,
  onClose,
  /** true = 血脉 tab 展示全部属性血脉技能（TeamEdit：选时自动切血脉，对齐 Flutter 2026-07-29 修订）；
   *  缺省 false = 仅展示当前血脉属性技能（PetBuildEdit 语义） */
  showAllBloodlineSkills = false,
}: {
  pool: Array<{ skill: SkillEntry; method: string }>;
  bloodlineType: string | null;
  selectedIds: number[];
  onToggle: (skill: SkillEntry) => void;
  onClose: () => void;
  showAllBloodlineSkills?: boolean;
}) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState(0);
  const windowClass = useWindowClass();
  const columns = skillGridColumns(windowClass);
  // 分组维度 = 用户设置（设置页可切换；默认按习得方式，存量用户零感知）
  const groupMode = useUiPreferencesStore((s) => s.skillGroupMode);

  const sections = useMemo(
    () => buildSkillSections(pool, groupMode, bloodlineType, showAllBloodlineSkills),
    [pool, groupMode, bloodlineType, showAllBloodlineSkills],
  );

  // 模式切换时筛选标签数变化（3↔4 节，索引语义错位），重置回「全部」
  useEffect(() => {
    setFilter(0);
  }, [groupMode]);

  const filterLabels = [t('pet_build_edit_filter_all'), ...sections.map((s) => t(s.labelKey))];

  // filter=0 → 全部（分组呈现，空节跳过）；filter>0 → 对应节平铺（现状行为）
  const activeSection = filter > 0 && filter <= sections.length ? sections[filter - 1] : null;
  const visibleSections = activeSection ? [activeSection] : sections.filter((s) => s.skills.length > 0);
  const totalCount = visibleSections.reduce((n, s) => n + s.skills.length, 0);
  // 血脉节空态特判（未选血脉且未放开全属性 → 引导先选血脉），沿用旧文案
  const needBloodlineHint = activeSection?.id === 'bloodline' && !showAllBloodlineSkills && bloodlineType == null;

  return (
    <div
      style={{
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: 0,
        // 高度随内容增长，上限 52vh（内容超出时网格区内部滚动）——
        // 固定 52vh 会让技能少的形态在宽屏留下一大片空白面板
        maxHeight: '52vh',
        background: colors.surface,
        borderTop: `1px solid ${colors.border}`,
        borderRadius: '12px 12px 0 0',
        boxShadow: '0 -4px 16px rgba(0,0,0,0.12)', /* @theme-fixed: 浮层投影（固定深度，不随主题） */
        display: 'flex',
        flexDirection: 'column',
        zIndex: 200,
      }}
      data-testid="skill_pool_sheet"
    >
      {/* 内容列：与壳层正文列同宽居中（宽屏限宽，窄屏铺满） */}
      <div
        style={{
          width: '100%',
          maxWidth: CONTENT_MAX_WIDTH,
          margin: '0 auto',
          boxSizing: 'border-box',
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* 顶部：筛选标签 + 关闭 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: spacing.md, borderBottom: `1px solid ${colors.border}` }}>
          {filterLabels.map((label, i) => (
            <span
              key={label}
              role="button"
              tabIndex={0}
              onClick={() => setFilter(i)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setFilter(i); }
              }}
              style={{
                padding: '6px 14px',
                borderRadius: borderRadius.round,
                fontSize: 12,
                cursor: 'pointer',
                userSelect: 'none',
                background: filter === i ? colors.primarySoft : 'transparent',
                color: filter === i ? colors.primary : colors.textSecondary,
                border: `1px solid ${filter === i ? colors.primary : colors.border}`,
                fontWeight: filter === i ? 600 : 400,
              }}
            >
              {label}
            </span>
          ))}
          <span style={{ flex: 1 }} />
          <span
            role="button"
            tabIndex={0}
            aria-label={t('close')}
            onClick={onClose}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClose(); }
            }}
            style={{ fontSize: 16, lineHeight: 1, color: colors.textTertiary, cursor: 'pointer', userSelect: 'none', padding: 4 }}
          >
            ✕
          </span>
        </div>
        {/* 技能网格（列数随窗口档位；「全部」分节呈现带节标题，空态：血脉 tab 未选血脉 → 请先选择血脉） */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: spacing.md }}>
          {totalCount === 0 ? (
            <div style={{ padding: '32px 0', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, color: colors.textTertiary }}>
              {needBloodlineHint ? t('pet_build_edit_skill_need_bloodline') : t('pet_build_edit_skill_empty')}
            </div>
          ) : (
            visibleSections.map((section, sectionIdx) => (
              <div key={section.id} style={sectionIdx > 0 ? { marginTop: 12 } : undefined}>
                {/* 节标题仅「全部」分组呈现时渲染（具体标签下平铺，对齐 Android SkillConfigContent） */}
                {activeSection == null && (
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, margin: '2px 2px 6px' }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: colors.text }}>{t(section.labelKey)}</span>
                    <span style={{ fontSize: 11, color: colors.textTertiary }}>· {section.skills.length}</span>
                  </div>
                )}
                <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: 8 }}>
                  {section.skills.map((skill) => (
                    <SkillPoolCard key={skill.id} skill={skill} selected={selectedIds.includes(skill.id)} onClick={() => onToggle(skill)} />
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
