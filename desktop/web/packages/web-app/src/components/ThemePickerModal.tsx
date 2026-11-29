/**
 * 主题选择弹窗（Web / Windows 共用入口）—— ADR-274 P1 / P3
 *
 * 职责边界：把「主题引擎 + store + 文件 IO」与「纯展示组件」接起来：
 *  - 状态全部来自 themeStore（packId / preference / overrides / userPacks）；
 *  - 展示交给 shared-ui `ThemePickerDialog`（不含状态、可被 Android 侧对照实现）；
 *  - 文件读写只在本文件（Blob 下载 / file input 读取），不下沉到组件库（L1-013）。
 *
 * 兼容：对外签名保持 `{ value, onSelect, onClose }`（既有 Profile/Settings 两入口不改调用方式）。
 *
 * ✅ 符合 L1-005（不直连 IO，经 store）、L1-013（IO 收敛壳层）、L2-011（一份实现两处复用）
 */
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  accentPresets,
  builtinThemes,
  isUserPack,
  serializeThemePack,
  themeFileName,
  ThemePickerDialog,
  withOverrides,
  type ThemePickerActions,
  type ThemePickerLabels,
  type ThemePickerNotice,
} from '@loyshowdown/shared-ui';
import { useThemeStore, type ThemePreference } from '../stores/themeStore';
import { getThemeFileIO } from '../services/themeFileIO';

export function ThemePickerModal({
  value,
  onSelect,
  onClose,
}: {
  value: ThemePreference;
  onSelect: (mode: ThemePreference) => void;
  onClose: () => void;
}): React.ReactElement {
  const { t, i18n } = useTranslation();
  const packId = useThemeStore((s) => s.packId);
  const overrides = useThemeStore((s) => s.overrides);
  const resolvedMode = useThemeStore((s) => s.mode);
  const userPacks = useThemeStore((s) => s.userPacks);
  const setPack = useThemeStore((s) => s.setPack);
  const setOverrides = useThemeStore((s) => s.setOverrides);
  const resetTheme = useThemeStore((s) => s.resetTheme);
  const importPackText = useThemeStore((s) => s.importPackText);
  const saveAsCopy = useThemeStore((s) => s.saveAsCopy);
  const deletePack = useThemeStore((s) => s.deletePack);

  const [notice, setNotice] = useState<ThemePickerNotice | null>(null);

  const labels = useMemo<ThemePickerLabels>(
    () => ({
      title: t('profile_appearance_title'),
      modeTitle: t('theme_picker_mode'),
      modeSystem: t('profile_theme_system'),
      modeLight: t('profile_theme_light'),
      modeDark: t('profile_theme_dark'),
      modeSystemHint: t('profile_theme_auto'),
      packTitle: t('theme_picker_packs'),
      advancedTitle: t('theme_picker_advanced'),
      radius: t('theme_picker_radius'),
      radiusHint: t('theme_picker_radius_hint'),
      motion: t('theme_picker_motion'),
      motionHint: t('theme_picker_motion_hint'),
      motionOff: t('theme_picker_motion_off'),
      font: t('theme_picker_font'),
      fontHarmony: t('theme_font_harmony'),
      fontSystem: t('theme_font_system'),
      fontSerif: t('theme_font_serif'),
      fontMono: t('theme_font_mono'),
      accent: t('theme_picker_accent'),
      accentDefault: t('theme_picker_default'),
      reset: t('theme_picker_reset'),
      close: t('theme_picker_close'),
    }),
    [t],
  );

  const packs = useMemo(() => [...builtinThemes, ...userPacks], [userPacks]);
  const currentPack = packs.find((p) => p.id === packId) ?? builtinThemes[0];
  const locale = i18n.language.startsWith('en') ? 'en' : 'zh-CN';

  /** 选文件 → 读文本 → store 导入（store 内部与「导入校验」同一套规则；IO 由平台实现，A13） */
  const onImport = async () => {
    const picked = await getThemeFileIO().pickText();
    if (!picked) return; // 用户取消
    if ('error' in picked) {
      setNotice({ kind: 'error', text: `${t('theme_import_fail')}：${picked.error}` });
      return;
    }
    const result = importPackText(picked.text);
    setNotice(
      result.ok
        ? { kind: 'ok', text: result.warnings[0] ?? t('theme_import_ok') }
        : { kind: 'error', text: `${t('theme_import_fail')}：${result.errors[0] ?? ''}` },
    );
  };

  const onExport = async () => {
    // 导出时把当前覆盖折进包，别人导入才能看到同一外观（§5.4）
    const text = serializeThemePack(withOverrides(currentPack, overrides));
    const r = await getThemeFileIO().saveText(themeFileName(currentPack), text);
    if (r.canceled) return;
    setNotice(r.ok ? { kind: 'ok', text: t('theme_export_ok') } : { kind: 'error', text: `${t('theme_export_fail')}：${r.error ?? ''}` });
  };

  const actions: ThemePickerActions = {
    importLabel: t('theme_import'),
    exportLabel: t('theme_export'),
    saveAsLabel: t('theme_save_as'),
    deleteLabel: t('theme_delete'),
    canDelete: isUserPack(currentPack),
    onImport: () => void onImport(),
    onExport,
    onSaveAs: () => {
      const result = saveAsCopy();
      setNotice(
        result.ok
          ? { kind: 'ok', text: t('theme_save_as_ok') }
          : { kind: 'error', text: `${t('theme_import_fail')}：${result.errors[0] ?? ''}` },
      );
    },
    onDelete: () => {
      if (!isUserPack(currentPack)) return;
      const name = currentPack.name[locale] ?? currentPack.id;
      if (!window.confirm(t('theme_delete_confirm', { name }))) return;
      deletePack(currentPack.id);
      setNotice({ kind: 'ok', text: t('theme_delete_ok') });
    },
  };

  return (
    <>
      <ThemePickerDialog
        mode={value}
        packId={packId}
        overrides={overrides}
        packs={packs}
        accentPresets={accentPresets}
        locale={locale}
        labels={labels}
        resolvedMode={resolvedMode}
        userPackIds={userPacks.map((p) => p.id)}
        actions={actions}
        notice={notice}
        onModeChange={(mode) => onSelect(mode)}
        onPackChange={setPack}
        onOverridesChange={setOverrides}
        onReset={resetTheme}
        onClose={onClose}
      />
    </>
  );
}
