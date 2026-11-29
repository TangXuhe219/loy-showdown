/**
 * 培养参考分区（精灵图鉴详情 · 配置 Tab · 养成子Tab 分区1，2026-10-14 自「工具-数据」子页迁入）。
 *
 * 展示 BWIKI「培养参考」**当前形态**使用分布（training_reference.json：每形态 × 场景 10000
 * 样本池的 技能携带率 / 性格 / 天分加点 / 血脉）。第三方聚合样本（DBT-DATA-024），
 * 仅供配装参考，非官方口径；禁止据此回填用户槽位养成（CORR-LINEUP-003）。
 *
 * 与旧工具-数据子页（TrainingReferenceView，已随迁移动下线）的差异：按当前形态自动定位
 * （getFormTrainingRef 三级兜底），无搜索/形态选择器；技能行带 SkillIcon 真图标、
 * 血脉行带 BloodlineIcon 徽章、性格行带「（物攻↑ / 物防↓）」加减维备注（用户口径 2026-10-14）。
 * 当前形态两场景全无样本 → 整个分区隐藏（未接入 wiki 的形态不出空壳）。
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, tint, BloodlineIcon, SkillIcon, getTypeName, borderRadius } from '@loyshowdown/shared-ui';
import {
  type TrainingReferenceData,
  type TrainingUsageItem,
} from '../data/seedDataSource';
import { getFormTrainingRef, bloodlineIconTypeOf, loadTrainingReferenceCached } from '../data/trainingReference';
import { skillIconUrl } from '../data/skillCatalog';
import type { PetFormEntry } from '../data/petCatalog';
import type { TFunction } from 'i18next';

type Scene = 'pvp' | 'world';

/** wiki 血脉名 → 展示文案（培养参考分区与「实战数据」wiki 兜底卡共用，L2-011；
 *  属性系 = 属性中文名 + 系血脉（CORR-LINEUP-001）；特殊系走显式文案）。 */
export function bloodlineDisplayLabel(t: TFunction, wikiName: string): string {
  const iconKey = bloodlineIconTypeOf(wikiName);
  if (iconKey === null) return t('pet_config_bloodline_leader');
  if (iconKey === 'special_wuran') return t('pet_config_bloodline_wuran');
  if (iconKey === 'special_qiyi') return t('pet_config_bloodline_qiyi');
  if (iconKey) return `${getTypeName(t, iconKey)}${t('team_edit_bloodline_suffix')}`;
  return wikiName;
}

/** 使用率行外壳：[leading 图标] [name 区] [占比条] [百分比] */
function UsageRow({ leading, name, share, color }: {
  leading?: ReactNode;
  name: ReactNode;
  share: number;
  color: string;
}) {
  const pct = (share * 100).toFixed(1);
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, padding: '3px 0' }}>
      {leading}
      {name}
      <div style={{ flex: 1, height: 6, background: tint(colors.textTertiary, 12), borderRadius: borderRadius.sm }}>
        <div style={{ width: `${Math.max(share * 100, 1)}%`, height: '100%', background: color, borderRadius: borderRadius.sm }} />
      </div>
      <span style={{ width: 44, fontSize: 11, color: colors.textSecondary, textAlign: 'right', flexShrink: 0 }}>{pct}%</span>
    </div>
  );
}

/** 定宽省略名区（title 悬停看全名） */
function nameSpan(text: string, width: number) {
  return (
    <span
      title={text}
      style={{ width, fontSize: 12, color: colors.text, flexShrink: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
    >
      {text}
    </span>
  );
}

function DimBlock({ title, items, row }: {
  title: string;
  items: TrainingUsageItem[];
  row: (u: TrainingUsageItem) => ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div style={{ marginBottom: spacing.md }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: colors.textSecondary, marginBottom: spacing.xs }}>{title}</div>
      {items.length === 0 ? (
        <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('pet_config_training_empty')}</div>
      ) : (
        items.map((u) => row(u))
      )}
    </div>
  );
}

/** 当前形态的培养参考分区（无参考数据返回 null，不出空壳）。 */
export function PetTrainingReferenceSection({ form }: { form: PetFormEntry }) {
  const { t } = useTranslation();
  const [data, setData] = useState<TrainingReferenceData | null | 'loading'>('loading');
  const [scene, setScene] = useState<Scene>('pvp');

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
  const entry = getFormTrainingRef(data, form);
  const hasAnyScene = (entry?.scenes?.pvp?.sample ?? 0) > 0 || (entry?.scenes?.world?.sample ?? 0) > 0;
  if (!entry || !hasAnyScene) return null;
  const sceneData = entry.scenes?.[scene];

  return (
    <section style={{ marginBottom: spacing.lg }}>
      <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 2 }}>{t('pet_config_training_header')}</div>
      <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: spacing.sm }}>
        {t('pet_config_training_note')}
      </div>
      <div style={{ display: 'flex', gap: 6, marginBottom: spacing.sm, alignItems: 'center' }}>
        {(['pvp', 'world'] as Scene[]).map((s) => (
          <button
            key={s}
            onClick={() => setScene(s)}
            style={{
              fontSize: 11, padding: '3px 10px', borderRadius: borderRadius.r6, cursor: 'pointer',
              border: `1px solid ${scene === s ? colors.primary : tint(colors.textTertiary, 30)}`,
              background: scene === s ? tint(colors.primary, 12) : 'transparent',
              color: scene === s ? colors.primary : colors.textSecondary,
            }}
          >
            {s === 'pvp' ? t('pet_config_training_scene_pvp') : t('pet_config_training_scene_world')}
          </button>
        ))}
        <span style={{ fontSize: 11, color: colors.textTertiary }}>
          {t('pet_config_training_sample')}: {sceneData?.sample ?? 0}
        </span>
      </div>
      <DimBlock
        title={t('pet_config_training_skills')}
        items={sceneData?.skills ?? []}
        row={(u) => (
          <UsageRow
            key={`skills-${u.id}`}
            leading={
              <SkillIcon iconUrl={skillIconUrl(u.name)} name={u.name} size={22} showLabel={false} style={{ flexShrink: 0 }} />
            }
            name={nameSpan(u.name, 72)}
            share={u.share}
            color={colors.primary}
          />
        )}
      />
      <DimBlock
        title={t('pet_config_training_natures')}
        items={sceneData?.natures ?? []}
        row={(u) => {
          const detail = data.labels.nature?.[String(u.id)]?.detail ?? '';
          return (
            <UsageRow
              key={`natures-${u.id}`}
              name={
                <span
                  title={detail ? `${u.name}（${detail}）` : u.name}
                  style={{ width: 150, fontSize: 12, color: colors.text, flexShrink: 0, overflow: 'hidden', whiteSpace: 'nowrap' }}
                >
                  {u.name}
                  {detail ? (
                    <span style={{ fontSize: 11, color: colors.textTertiary }}>（{detail}）</span>
                  ) : null}
                </span>
              }
              share={u.share}
              color={colors.success}
            />
          );
        }}
      />
      <DimBlock
        title={t('pet_config_training_talents')}
        items={sceneData?.talents ?? []}
        row={(u) => (
          <UsageRow key={`talents-${u.id}`} name={nameSpan(u.name, 40)} share={u.share} color={colors.warning} />
        )}
      />
      <DimBlock
        title={t('pet_config_training_bloods')}
        items={sceneData?.bloods ?? []}
        row={(u) => {
          const iconKey = bloodlineIconTypeOf(u.name);
          return (
            <UsageRow
              key={`bloods-${u.id}`}
              leading={iconKey === undefined ? undefined : <BloodlineIcon type={iconKey} size={22} style={{ flexShrink: 0 }} />}
              name={nameSpan(bloodlineDisplayLabel(t, u.name), 64)}
              share={u.share}
              color={colors.accent ?? colors.primary}
            />
          );
        }}
      />
    </section>
  );
}
