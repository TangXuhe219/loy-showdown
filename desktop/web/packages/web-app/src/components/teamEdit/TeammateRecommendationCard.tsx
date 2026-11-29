/**
 * 队友推荐卡（对齐 Flutter TeammateRecommendationCard · 网页版）
 *
 * 阵容未满 6 只时展示：推荐能补打击面的候选精灵。
 * 展示：头像 + 名称 + 有效种族值 + 推荐理由 + 推荐配置（性格/个体值/血脉/技能），
 * 支持多词模糊搜索（精灵 / 特性 / 技能）+ 加入/换一个。
 * 「加入阵容」：父页用推荐配置写入首个空槽（同家族校验）；
 * 「换一个」：把该家族加入排除集，触发重算下一个候选。
 * 计算委托 core/teamAnalysis.recommendOne（纯函数），本组件仅渲染（L1-003）。
 * 符合 L1-003（UI 仅渲染）、L2-005（const 优先）、UI 规范（令牌 / 3 色约束）。
 *
 * i18n 说明（ADR-010）：文案经 t()；属性名等术语 key 与 TeamAnalysisCard 共用；
 * nature（性格）值为父页引擎按攻向生成的组合串（如「固执 物攻+ 魔攻-」），属数据源文本，本组件原样透传。
 */
import { colors, spacing, HarmonyCard, PetAvatar, getTypeName, borderRadius } from '@loyshowdown/shared-ui';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { petAvatarUrl } from '../../data/petCatalog';
import type { PetFamily } from '../../data/petCatalog';
import type { SlotIvs } from '../../data/teamStore';
import { ivSummary } from './ivSummary';

/** 推荐配置（父页按候选攻向生成默认养成，对齐 Flutter commonBuild 的展示结构） */
export interface RecommendedBuild {
  nature: string | null;
  ivs: SlotIvs;
  bloodline: string | null;
  /** 推荐技能名（父页解析后传入，组件仅渲染） */
  skillNames: string[];
}

/** 队友推荐卡 props */
export interface TeammateRecommendationCardProps {
  /** 候选推荐（null = 无可推荐） */
  rec: { family: PetFamily; score: number; superEffective: string[] } | null;
  /** 推荐配置（加入阵容时写入槽位*/
  recommendedBuild?: RecommendedBuild | null;
  /** 有效种族值（对齐 Flutter 有效种族值展示） */
  effectiveStats?: number;
  onAdd: () => void;
  onExclude: () => void;
}

/** 队友推荐卡 */
export function TeammateRecommendationCard({
  rec,
  recommendedBuild,
  effectiveStats,
  onAdd,
  onExclude,
}: TeammateRecommendationCardProps) {
  const { t } = useTranslation();
  if (!rec) return null;
  const family = rec.family;
  const build = recommendedBuild;

  // 推荐理由：克制敌方弱点属性；无覆盖时兜底「补全打击面」
  const counteredTypes = rec.superEffective.map((type) => getTypeName(t, type)).join(t('team_recommend_join'));
  const reason =
    rec.superEffective.length > 0
      ? t('team_recommend_reason_weak', { types: counteredTypes })
      : t('team_recommend_reason_cover');

  return (
    <HarmonyCard style={{ marginBottom: spacing.md }}>
      <div data-testid="recommend_card" style={{ display: 'flex', alignItems: 'flex-start', gap: spacing.md }}>
        <PetAvatar name={family.mainForm.petName} size={56} src={petAvatarUrl(family.name, family.mainForm) ?? undefined} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>{family.name}</div>
          {/* 有效种族值（对齐 Flutter _scoreLabel） */}
          <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
            {t('team_recommend_effective_value', { value: effectiveStats ?? '-' })}
          </div>
          <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
            {reason}
          </div>
          {build && (
            <div style={{ marginTop: 6, fontSize: 12, color: colors.textSecondary, background: colors.surfaceSecondary, borderRadius: borderRadius.md, padding: '6px 8px' }}>
              <div>{t('team_recommend_nature', { value: build.nature ?? t('team_recommend_none') })}</div>
              <div>{t('team_recommend_ivs', { value: ivSummary(build.ivs, t) })}</div>
              <div>{t('team_recommend_bloodline', { value: build.bloodline ? bloodlineLabel(build.bloodline, t) : t('team_edit_bloodline_none') })}</div>
              {build.skillNames.length > 0 && (
                <div style={{ marginTop: 2 }}>{t('team_recommend_skills', { value: build.skillNames.join(t('team_recommend_join')) })}</div>
              )}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 6, flexDirection: 'column' }}>
          <button data-testid="rec_add" onClick={onAdd} style={btn(true)}>
            {t('team_recommend_add')}
          </button>
          <button data-testid="rec_exclude" onClick={onExclude} style={btn(false)}>
            {t('team_recommend_next')}
          </button>
        </div>
      </div>
    </HarmonyCard>
  );
}

/** 血脉标签（leader=首领血脉；type:x → X系血脉；其他原样透传）
 *  属性名经 getTypeName 取中文（L1-007 单一真相源；禁止直传英文枚举 code → 中英混合） */
function bloodlineLabel(bloodline: string, t: TFunction<"translation", undefined>): string {
  if (bloodline === 'leader') return t('team_edit_bloodline_leader');
  if (bloodline.startsWith('type:')) {
    const type = bloodline.slice(5);
    return `${getTypeName(t, type)}${t('team_edit_bloodline_suffix')}`;
  }
  return bloodline;
}

function btn(primary: boolean): React.CSSProperties {
  return {
    padding: '6px 12px',
    borderRadius: borderRadius.md,
    background: primary ? colors.primary : colors.surface,
    border: primary ? 'none' : `1px solid ${colors.borderStrong}`,
    color: primary ? '#fff' : colors.text,
    cursor: 'pointer',
    fontSize: 12,
    fontWeight: 600,
    whiteSpace: 'nowrap',
  };
}
