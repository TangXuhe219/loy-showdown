/**
 * 技能详情浮窗（对齐 Flutter SkillDetailPopup · 网页版）
 *
 * 点击技能池任意技能时在页面顶部展示详情：属性/分类/威力/能耗/先手/描述。
 * 仅渲染，关闭由父页回调（L1-003）。
 *
 * 合规：符合 L1-003（UI 仅渲染）、L2-005（const 优先）。
 */
import { useTranslation } from 'react-i18next';
import { colors, getTypeColor, spacing, TermRichText, borderRadius } from '@loyshowdown/shared-ui';
import type { TermGlossaryEntry } from '@loyshowdown/shared-ui';
import { categoryLabels, type SkillCategory, type SkillEntry } from '../../data/skillCatalog';
import { SkillMechanicTags } from '../skills/SkillMechanicTags';
// 「传动」术语跳转按钮（弹窗标题行右侧图标按钮；非「传动」术语不渲染）
import { TermTransmissionAction } from '../term/TermTransmissionAction';

/** 技能详情浮窗 */
export function SkillDetailPopup({
  skill,
  onClose,
  terms = [],
  formId = null,
  onBeforeNavigate,
  onOpenDex,
}: {
  skill: SkillDetailData;
  onClose: () => void;
  /** 术语表（<desc_id>/<term_uid> 标记可点击弹解释；父页加载后传入，缺省为空=纯文本） */
  terms?: TermGlossaryEntry[];
  /** 当前形态 id（形态级粒度；编辑页从跳转带精灵，无上下文时不传） */
  formId?: number | null;
  /** 跳转前钩子：编辑页用它落草稿，保证跳传动模拟再返回时不丢已编辑内容 */
  onBeforeNavigate?: () => void;
  /**
   * 可选「查看技能图鉴」入口（ADR-382：工具 Hub 搜索结果的两步交互——先看浮窗再进图鉴）。
   * 不传 = 维持现有消费方（队伍编辑 / 伤害计算）行为不变。
   */
  onOpenDex?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      data-testid="skill_detail_popup"
      style={{
        position: 'fixed',
        top: 8,
        left: '50%',
        transform: 'translateX(-50%)',
        width: 'calc(100% - 32px)',
        maxWidth: 460,
        zIndex: 300,
        background: colors.surface,
        borderRadius: borderRadius.lg,
        border: `1px solid ${colors.primary}66`,
        boxShadow: '0 8px 24px rgba(0,0,0,0.18)', // @theme-fixed: 浮层投影（固定深度，不随主题）
        padding: spacing.md,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            style={{
              width: 22,
              height: 22,
              borderRadius: '50%',
              background: getTypeColor(skill.type).color,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 12,
              fontWeight: 700,
              color: '#fff',
            }}
          >
            {t(`skill_type_short_${skill.type}`, { defaultValue: skill.type.charAt(0).toUpperCase() })}
          </span>
          <span style={{ fontSize: 15, fontWeight: 600, color: colors.text }}>{skill.name}</span>
        </div>
        <button data-testid="skill_detail_close" onClick={onClose} style={{ border: 'none', background: 'none', color: colors.textTertiary, cursor: 'pointer', fontSize: 14 }}>
          ✕
        </button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: spacing.sm, fontSize: 12, color: colors.textSecondary }}>
        <span>{t('skill_detail_category')}：{categoryLabels[skill.category as SkillCategory] ?? skill.category}</span>
        {skill.power != null && <span>{t('skill_detail_power')}：{skill.power}</span>}
        <span>{t('skill_list_energy')}：{skill.costBase}</span>
        {skill.priority !== 0 && <span>{t('skill_list_priority')}：{skill.priority > 0 ? `+${skill.priority}` : skill.priority}</span>}
        {skill.maxHits != null && skill.maxHits > 1 && <span>{t('skill_list_combo')}：{skill.maxHits}</span>}
      </div>

      {/* 机制标签（蓄力/迅捷/巧变/连击/打断）：2026-09-21 新增，
          与技能列表 / Android 详情弹窗同口径（此前详情页只显示连击次数） */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs }}>
        <SkillMechanicTags skill={skill} fontSize={12} />
      </div>

      {onOpenDex && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: spacing.sm }}>
          <button
            type="button"
            data-testid="skill_detail_open_dex"
            onClick={onOpenDex}
            style={{
              border: `1px solid ${colors.primary}`,
              background: 'transparent',
              color: colors.primary,
              padding: '6px 14px',
              borderRadius: 999,
              fontSize: 12,
              fontWeight: 600,
              fontFamily: 'inherit',
              cursor: 'pointer',
            }}
          >
            {t('skill_detail_open_dex')}
          </button>
        </div>
      )}

      {skill.description && (
        <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: spacing.sm, lineHeight: 1.6 }}>
          {/* 术语富文本收口：原先裸渲染 skill.description，<desc_id=1033>传动</> 等标记会原样显示 */}
          <TermRichText
            text={skill.description}
            terms={terms}
            renderTermAction={(entry) => (
              <TermTransmissionAction entry={entry} formId={formId} onBeforeNavigate={onBeforeNavigate} />
            )}
          />
        </div>
      )}
    </div>
  );
}

/** 详情数据（父页从 SkillEntry 组装） */
export interface SkillDetailData {
  name: string;
  type: string;
  category: string;
  power: number | null;
  costBase: number;
  priority: number;
  maxHits: number | null;
  description: string;
  // ── 机制字段（2026-09-21 新增，供机制标签渲染；缺省 = 不渲染该标签）──
  isChargeSkill?: boolean;
  isSwift?: boolean;
  /** 巧变范围（null/缺省 = 非巧变技能） */
  qiaoBianScope?: unknown;
  isCombo?: boolean;
  isInterrupt?: boolean;
}

/**
 * 技能目录条目 → 详情浮窗数据（2026-09-30 由 TeamEditPage / DamageCalculatorPage 各自的
 * 私有副本收敛为共享实现，L2-011；新增消费方直接 import，禁止再复制副本）。
 */
export function skillToDetailData(skill: SkillEntry): SkillDetailData {
  return {
    name: skill.name,
    type: skill.type,
    category: skill.category,
    power: skill.power,
    costBase: skill.costBase,
    priority: skill.priority,
    maxHits: skill.maxHits,
    description: skill.description ?? '',
    isChargeSkill: skill.isChargeSkill,
    isSwift: skill.isSwift,
    qiaoBianScope: skill.qiaoBianScope,
    isCombo: skill.isCombo,
    isInterrupt: skill.isInterrupt,
  };
}

/**
 * 已删除本地 `skillColor()`（2026-11-05，ADR-274 §9.18）。
 *
 * 理由：① 死代码——全仓无任何模块引用；② 属性集是**宝可梦旧 18 系**（psychic/rock/steel/fairy），
 * 与本作真实 18 系（light/cute/machine/phantom）不符；③ 与 shared-ui `getTypeColor`（走 tokens）
 * 重复实现，违反 L2-011。属性色统一走 `getTypeColor(type).color`。
 */
