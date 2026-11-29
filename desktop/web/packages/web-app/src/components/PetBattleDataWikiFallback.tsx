/**
 * 实战数据分区 · BWIKI 参考配装兜底卡（ADR-124 P4，2026-10-15；用户口径「wiki 兜底的
 * 技能使用率数据也用上」）。
 *
 * 语义：图鉴「实战数据」分区本义是「你的对局记录」（本地对局库按精灵名反查）。当本分区
 * 无该精灵对局时，用 BWIKI 培养参考（training_reference.json pvp 场景 10000 样本池的
 * 众数性格 / 天分 top-3 / 血脉众数 / 技能携带率 top-4）作**参考配装**兜底。
 *
 * 去重口径（ADR-124 §二 D3）：与同 Tab 上方「培养参考」分区（`PetTrainingReferenceSection`）
 * 同源但不重复渲染完整分布条——本卡只出「配装摘要 chips + 技能携带率一行 + 样本数」，
 * 并在 note 里显式指向该分区（一处数据两处消费时的形态分工，非数据复制）。
 *
 * 口径戳（L1-019 / ADR-093 三档阶梯）：〔参考〕徽章（`SourceKindBadge` kind='wiki'）+
 * 样本数 + 「第三方聚合样本、非实战实证」声明；无 pvp 样本 → 返回 null（不出空壳，
 * 与 PetTrainingReferenceSection 同纪律）。
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, HarmonyCard, SkillIcon, borderRadius } from '@loyshowdown/shared-ui';
import type { TrainingReferenceData } from '../data/seedDataSource';
import {
  getFormTrainingRef,
  loadTrainingReferenceCached,
  wikiCommonBuild,
} from '../data/trainingReference';
import { skillIconUrl } from '../data/skillCatalog';
import type { PetFormEntry } from '../data/petCatalog';
import { SourceKindBadge } from './SourceKindBadge';
import { bloodlineDisplayLabel } from './PetTrainingReferenceSection';

/** 配置 chip（与实战数据对局卡的 BattleConfigChip 同视觉语言）。 */
function ConfigChip({ label }: { label: string }) {
  return (
    <span
      style={{
        display: 'inline-block',
        padding: '2px 8px',
        borderRadius: borderRadius.sm,
        background: colors.surfaceSecondaryStrong,
        color: colors.textSecondary,
        fontSize: 11,
      }}
    >
      {label}
    </span>
  );
}

/** 当前形态的 BWIKI 参考配装兜底卡（无 pvp 样本 → null）。 */
export function PetBattleDataWikiFallback({ form }: { form: PetFormEntry }) {
  const { t } = useTranslation();
  const [data, setData] = useState<TrainingReferenceData | null | 'loading'>('loading');

  useEffect(() => {
    let cancelled = false;
    void loadTrainingReferenceCached().then((d) => {
      if (!cancelled) setData(d);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (data === 'loading' || data === null) return null;
  const build = wikiCommonBuild(data, form);
  if (!build) return null; // 无 PVP 样本：不出空壳（不伪造 0）
  const scene = getFormTrainingRef(data, form)?.scenes?.pvp;
  const sample = scene?.sample ?? 0;
  const talents = (scene?.talents ?? []).slice(0, 3).map((x) => x.name);
  const bloodWikiName = scene?.bloods?.[0]?.name ?? null;
  const bloodLabel = bloodWikiName ? bloodlineDisplayLabel(t, bloodWikiName) : null;
  const skills = build.skills.slice(0, 4);

  const rows: Array<ReactNode> = [];
  if (build.natureName) rows.push(t('pet_config_battle_chip_nature', { value: build.natureName }));
  if (form.trait?.name) rows.push(t('pet_config_battle_chip_trait', { value: form.trait.name }));
  if (talents.length > 0) rows.push(t('pet_config_battle_wiki_talents', { value: talents.join(' / ') }));
  if (bloodLabel) rows.push(t('pet_config_battle_wiki_bloodline', { value: bloodLabel }));

  return (
    <HarmonyCard style={{ marginBottom: spacing.sm }} data-testid="battle_data_wiki_fallback">
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
        <span
          style={{
            display: 'inline-block',
            padding: '2px 8px',
            borderRadius: borderRadius.round,
            background: colors.primarySoft,
            color: colors.primary,
            fontSize: 11,
            fontWeight: 600,
          }}
        >
          {t('pet_config_battle_wiki_source')}
        </span>
        <span style={{ flex: 1 }} />
        <SourceKindBadge kind="wiki" />
      </div>
      <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: spacing.xs }}>
        {t('pet_config_battle_wiki_note')}
      </div>
      {rows.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: spacing.sm }}>
          {rows.map((label) => (
            <ConfigChip key={String(label)} label={String(label)} />
          ))}
        </div>
      )}
      {skills.length > 0 && (
        <div
          style={{
            fontSize: 12,
            color: colors.textSecondary,
            marginTop: spacing.sm,
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <span style={{ color: colors.textTertiary }}>{t('pet_config_battle_wiki_skills')}</span>
          {skills.map((s) => (
            <span key={s.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
              <SkillIcon iconUrl={skillIconUrl(s.name)} name={s.name} size={16} showLabel={false} />
              <span>
                {s.name} {(s.share * 100).toFixed(1)}%
              </span>
            </span>
          ))}
        </div>
      )}
      <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: spacing.xs }}>
        {t('pet_config_training_sample')}: {sample}
      </div>
    </HarmonyCard>
  );
}
