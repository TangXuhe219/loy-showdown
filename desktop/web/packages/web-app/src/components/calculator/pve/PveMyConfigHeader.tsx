/**
 * PVE 我方配置头部：头像/名称 + 选精灵 / 从配置导入 + 形态切换（2026-10-26）。
 * 与 `PveMyConfigSection` 拆分（L2-008 单组件职责/行数），纯展示 + 回调。
 */
import { useTranslation } from 'react-i18next';
import { colors, spacing, Dropdown, borderRadius } from '@loyshowdown/shared-ui';
import type { PetFamily, PetFormEntry } from '../../../data/petCatalog';
import { PetSpriteImage } from '../../PetSpriteImage';
import { configTitle, formOfFamily, type PveMyConfig } from './pveModel';

const LABEL: React.CSSProperties = { fontSize: 12, color: colors.textSecondary };
const ACTION_BUTTON: React.CSSProperties = {
  padding: '6px 12px',
  borderRadius: borderRadius.md,
  border: `1px solid ${colors.borderStrong}`,
  background: colors.surface,
  color: colors.text,
  cursor: 'pointer',
  fontSize: 12,
};

export function PveMyConfigHeader({
  config,
  family,
  selectableForms,
  onPickPet,
  onImportBuild,
  onFormChange,
}: {
  config: PveMyConfig;
  family: PetFamily | null;
  /** 可选形态（排除首领形态） */
  selectableForms: Array<{ form: PetFormEntry; index: number }>;
  onPickPet: () => void;
  onImportBuild: () => void;
  onFormChange: (formIndex: number) => void;
}) {
  const { t } = useTranslation();
  const form = formOfFamily(family, config.formIndex);

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap', marginBottom: spacing.md }}>
        <span
          style={{
            width: 48,
            height: 48,
            borderRadius: borderRadius.r10,
            background: colors.surfaceSecondary,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
            flexShrink: 0,
          }}
        >
          {family && form ? (
            <PetSpriteImage
              familyName={family.name}
              form={form}
              preferThumb
              style={{ width: 48, height: 48, borderRadius: borderRadius.r10 }}
            />
          ) : (
            <span style={{ fontSize: 18, color: colors.textSecondary }}>?</span>
          )}
        </span>
        <div style={{ flex: 1, minWidth: 160 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>
            {family ? configTitle(config, family) : t('pve_my_config_empty')}
          </div>
          <div style={{ fontSize: 12, color: colors.textSecondary }}>
            {config.sourceLabel ? t('pve_config_imported_from', { name: config.sourceLabel }) : t('pve_config_manual')}
          </div>
        </div>
        <button onClick={onPickPet} style={ACTION_BUTTON}>
          {t('pve_pick_my_pet')}
        </button>
        <button onClick={onImportBuild} style={ACTION_BUTTON}>
          {t('pve_import_build')}
        </button>
      </div>

      {family && form && selectableForms.length > 1 && (
        <div style={{ marginBottom: spacing.md }}>
          <div style={LABEL}>{t('pve_form')}</div>
          <Dropdown
            value={String(config.formIndex)}
            options={selectableForms.map(({ form: f, index }) => ({
              value: String(index),
              label: f.formName ? `${f.petName}（${f.formName}）` : f.petName,
            }))}
            onChange={(v) => onFormChange(Number(v) || 0)}
            style={{ width: '100%' }}
          />
        </div>
      )}
    </>
  );
}
