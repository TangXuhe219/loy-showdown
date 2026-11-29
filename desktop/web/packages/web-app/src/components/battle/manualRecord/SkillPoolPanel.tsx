/**
 * 手动记录模式 · 技能池面板（子组件）。
 *
 * 数据源三层（对齐浮窗记录窗口径，Web 版去掉协议层）：
 * 我方 = 引擎快照真配置技能；敌方 = 图鉴学习面 + 已揭示集 + 全表搜索兜底；
 * 「聚能」恒补（V22 用户口径：引擎注入的通用技，图鉴不含）。
 * ★N 已用置顶 + 攻/防/状态/其他分区；**组内按属性排序 + 属性图标 + 类型色**
 * （2026-10-05 用户口径：像对战页那样呈现名称+图标，同类按属性排序更直观）。
 * 符合 L1-003（纯渲染，回调上抛）、L2-008（单一职责）。
 */
import { useTranslation } from 'react-i18next';
import { colors, getTypeColor, getTypeName, tint, borderRadius } from '@loyshowdown/shared-ui';
import { typeIconUrl } from '../../../data/typeChartCatalog';

export interface PoolSkillItem {
  name: string;
  used: number;
  category: string;
  /** 属性（英文枚举名，如 fire/water；图鉴缺条兜底 'normal'）——图标与类型色消费。 */
  type: string;
}

const GROUP_ORDER: Array<{ key: string; match: string[] }> = [
  { key: 'attack', match: ['physical', 'magical'] },
  { key: 'defense', match: ['defense'] },
  { key: 'status', match: ['status'] },
  { key: 'other', match: [] },
];

function groupKeyOf(category: string): string {
  const c = (category ?? '').toLowerCase();
  for (const g of GROUP_ORDER) if (g.match.includes(c)) return g.key;
  return 'other';
}

/** 技能 chips 分区渲染：★N 置顶区 + 四分类区（组内按属性排序）。 */
function SkillChips({ skills, onPick }: { skills: PoolSkillItem[]; onPick: (name: string) => void }) {
  const { t } = useTranslation();
  const usedTop = skills.filter((s) => s.used > 0).sort((a, b) => b.used - a.used);
  const rest = skills.filter((s) => s.used === 0);
  const byGroup = new Map<string, PoolSkillItem[]>();
  for (const s of rest) {
    const k = groupKeyOf(s.category);
    byGroup.set(k, [...(byGroup.get(k) ?? []), s]);
  }
  // 组内按属性排序（同类相邻、属性聚类——2026-10-05 用户口径）
  for (const [k, list] of byGroup) {
    list.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name, 'zh'));
    byGroup.set(k, list);
  }
  const chip = (s: PoolSkillItem, hot: boolean) => {
    const colorInfo = getTypeColor(s.type);
    return (
      <button
        key={s.name}
        type="button"
        data-testid={`manual_skill_${s.name}`}
        onClick={() => onPick(s.name)}
        title={getTypeName(t, s.type)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          padding: '3px 10px 3px 6px',
          borderRadius: borderRadius.md,
          border: `1px solid ${hot ? colors.warning : colorInfo.color}`,
          background: hot ? tint(colors.warning, 10) : tint(colorInfo.color, 8),
          color: colors.text,
          fontSize: 12,
          cursor: 'pointer',
        }}
      >
        <img src={typeIconUrl(s.type)} alt="" width={16} height={16} style={{ borderRadius: borderRadius.sm, display: 'block' }} />
        <span>{s.name}</span>
        {s.used > 0 ? <span style={{ color: colors.warning, fontWeight: 600 }}>★{s.used}</span> : null}
      </button>
    );
  };
  return (
    <div
      data-testid="manual_skill_pool"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        // 2026-10-05 布局压缩：敌方图鉴学习面可达 40+ 技能全展开把主卡撑高，
        // 时间线/提交卡被推出首屏——池区限高滚动，主卡稳定在首屏内。
        maxHeight: 300,
        overflowY: 'auto',
      }}
    >
      {usedTop.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {usedTop.map((s) => chip(s, true))}
        </div>
      )}
      {GROUP_ORDER.filter((g) => (byGroup.get(g.key) ?? []).length > 0).map((g) => (
        <div key={g.key}>
          <div style={{ fontSize: 10, color: colors.textTertiary, marginBottom: 3 }}>
            {t(`manual_record_group_${g.key}`)}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {(byGroup.get(g.key) ?? []).map((s) => chip(s, false))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** 操作条目（换人 / 进化 / 共鸣 / 明暗后缀 / 应对前缀 / 搜索）。 */
function OpChip({ label, onClick, active }: { label: string; onClick: () => void; active?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        padding: '3px 10px',
        borderRadius: borderRadius.md,
        border: `1px solid ${active ? colors.primary : colors.border}`,
        background: active ? tint(colors.primary, 10) : colors.surface,
        color: active ? colors.primary : colors.textSecondary,
        fontSize: 12,
        cursor: 'pointer',
      }}
    >
      {label}
    </button>
  );
}

export default function SkillPoolPanel({
  title,
  skills,
  switchMode,
  onPickSkill,
  onToggleSwitchMode,
  onEvolve,
  onResonance,
  onSearch,
  onSuffix,
  canSuffix,
}: {
  title: string;
  skills: PoolSkillItem[];
  /** 换人模式：点槽位=记录换人（高亮提示）。 */
  switchMode: boolean;
  onPickSkill: (name: string) => void;
  onToggleSwitchMode: () => void;
  onEvolve: () => void;
  onResonance: () => void;
  onSearch: () => void;
  /** 明/暗后缀：附加到本侧最后一条技能。 */
  onSuffix: (choice: 'light' | 'dark') => void;
  canSuffix: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div data-testid="manual_pool_card" style={{ padding: '10px 12px', border: `1px solid ${colors.border}`, borderRadius: borderRadius.r10, background: colors.surface }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: colors.text, marginBottom: 6 }}>{title}</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
        <OpChip label={switchMode ? t('manual_record_switch_picking') : t('manual_record_op_switch')} onClick={onToggleSwitchMode} active={switchMode} />
        <OpChip label={t('manual_record_op_evolve')} onClick={onEvolve} />
        <OpChip label={t('manual_record_op_resonance')} onClick={onResonance} />
        <OpChip label={t('manual_record_suffix_light')} onClick={() => onSuffix('light')} />
        <OpChip label={t('manual_record_suffix_dark')} onClick={() => onSuffix('dark')} />
        <OpChip label={t('manual_record_search')} onClick={onSearch} />
      </div>
      {!canSuffix && (
        <div style={{ fontSize: 10, color: colors.textTertiary, marginBottom: 4 }}>
          {t('manual_record_marker_needs_skill')}
        </div>
      )}
      <SkillChips skills={skills} onPick={onPickSkill} />
    </div>
  );
}
