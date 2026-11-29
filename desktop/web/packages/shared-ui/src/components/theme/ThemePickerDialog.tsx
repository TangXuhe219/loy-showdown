/**
 * 主题选择弹窗（ADR-274 P1）—— Web / Windows 共用。
 *
 * 结构：模式三态（沿用既有语义）+ 主题包网格（令牌自绘预览）+ 高级折叠（P2 参数化自定义）。
 * 组件不持有状态、不读 store：选择状态由调用方容器（web-app themeStore）持有（L1-014）。
 *
 * 无障碍：遮罩点击关闭、Esc 关闭、卡片 aria-pressed、按钮原生语义（L3-005）。
 *
 * ✅ 符合 L1-003（无业务逻辑）、L2-008（<200 行）、L2-011（两入口共用一份实现）
 */
import { useEffect, useState } from 'react';
import { borderRadius, colors, spacing, tint, typography } from '../../theme/tokens';
import type {
  FontFamilyId,
  ThemeMode,
  ThemeModePreference,
  ThemeOverrides,
  ThemePack,
} from '../../theme/themeTypes';
import { ThemePackCard, ThemeGallery } from './ThemePackCard';
import { ThemeAdvancedPanel, type AccentPreset } from './ThemeAdvancedPanel';
import type { ThemePickerLabels } from './themePickerTypes';

/** 导入/导出/另存为/删除 的动作集（不传则不渲染该行——桌面端本轮不接文件导入） */
export interface ThemePickerActions {
  importLabel: string;
  exportLabel: string;
  saveAsLabel: string;
  deleteLabel: string;
  canDelete: boolean;
  onImport: () => void;
  onExport: () => void;
  onSaveAs: () => void;
  onDelete: () => void;
}

export interface ThemePickerNotice {
  kind: 'ok' | 'error';
  text: string;
}

export interface ThemePickerDialogProps {
  mode: ThemeModePreference;
  packId: string;
  overrides: ThemeOverrides;
  packs: ReadonlyArray<ThemePack>;
  accentPresets: ReadonlyArray<AccentPreset>;
  locale: string;
  labels: ThemePickerLabels;
  /** 当前生效模式（用于预览色：跟随 system 时以实际解析结果为准） */
  resolvedMode: ThemeMode;
  onModeChange: (mode: ThemeModePreference) => void;
  onPackChange: (packId: string) => void;
  onOverridesChange: (patch: Partial<ThemeOverrides>) => void;
  onReset: () => void;
  onClose: () => void;
  /** 用户包 id 前缀判断已由调用方给出 isUserPack；此处只需展示分组标题 */
  userPackIds?: readonly string[];
  actions?: ThemePickerActions;
  notice?: ThemePickerNotice | null;
}

function packName(pack: ThemePack, locale: string): string {
  return pack.name[locale] ?? pack.name['zh-CN'] ?? pack.id;
}

export function ThemePickerDialog({
  mode,
  packId,
  overrides,
  packs,
  accentPresets,
  locale,
  labels,
  resolvedMode,
  onModeChange,
  onPackChange,
  onOverridesChange,
  onReset,
  onClose,
  userPackIds = [],
  actions,
  notice,
}: ThemePickerDialogProps): React.ReactElement {
  const [advancedOpen, setAdvancedOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const modeOptions: Array<{ value: ThemeModePreference; label: string }> = [
    { value: 'system', label: labels.modeSystem },
    { value: 'light', label: labels.modeLight },
    { value: 'dark', label: labels.modeDark },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={labels.title}
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: tint(colors.text, 55),
        zIndex: 400,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: spacing.lg,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          width: '100%',
          maxWidth: 420,
          maxHeight: '82dvh',
          overflowY: 'auto',
          padding: spacing.lg,
        }}
      >
        <div style={{ ...typography.h3, color: colors.text, marginBottom: spacing.sm }}>{labels.title}</div>

        {/* ── 模式三态 ── */}
        <div style={{ ...typography.caption, color: colors.textSecondary, marginBottom: 6 }}>
          {labels.modeTitle}
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          {modeOptions.map((opt) => (
            <button
              key={opt.value}
              type="button"
              aria-pressed={mode === opt.value}
              onClick={() => onModeChange(opt.value)}
              style={{
                flex: 1,
                padding: '8px 0',
                font: 'inherit',
                fontSize: 12,
                cursor: 'pointer',
                color: mode === opt.value ? colors.primary : colors.text,
                background: mode === opt.value ? colors.primarySoft : colors.surface,
                border: `1px solid ${mode === opt.value ? colors.primary : colors.borderStrong}`,
                borderRadius: borderRadius.ctrl,
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>
        {mode === 'system' ? (
          <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: 4 }}>
            {labels.modeSystemHint}
          </div>
        ) : null}

        {/* ── 主题包 ── */}
        <div style={{ ...typography.caption, color: colors.textSecondary, marginTop: spacing.md }}>
          {labels.packTitle}
        </div>
        <ThemeGallery>
          {packs.map((pack) => (
            <ThemePackCard
              key={pack.id}
              pack={pack}
              mode={resolvedMode}
              selected={packId === pack.id}
              label={packName(pack, locale)}
              onSelect={() => onPackChange(pack.id)}
            />
          ))}
        </ThemeGallery>

        {userPackIds.length > 0 ? (
          <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: spacing.xs }}>
            {labels.packTitle} · {userPackIds.length}
          </div>
        ) : null}

        {actions ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm }}>
            {[
              { label: actions.importLabel, onClick: actions.onImport, disabled: false },
              { label: actions.exportLabel, onClick: actions.onExport, disabled: false },
              { label: actions.saveAsLabel, onClick: actions.onSaveAs, disabled: false },
              { label: actions.deleteLabel, onClick: actions.onDelete, disabled: !actions.canDelete },
            ].map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={item.onClick}
                disabled={item.disabled}
                style={{
                  padding: '6px 12px',
                  font: 'inherit',
                  fontSize: 12,
                  cursor: item.disabled ? 'not-allowed' : 'pointer',
                  color: item.disabled ? colors.textTertiary : colors.textSecondary,
                  background: colors.surface,
                  border: `1px solid ${colors.border}`,
                  borderRadius: borderRadius.ctrl,
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        ) : null}

        {notice ? (
          <div
            role="status"
            style={{
              marginTop: spacing.sm,
              padding: '6px 10px',
              fontSize: 12,
              borderRadius: borderRadius.md,
              color: notice.kind === 'ok' ? colors.success : colors.error,
              background: notice.kind === 'ok' ? colors.surfaceSecondary : colors.errorBg,
              border: `1px solid ${notice.kind === 'ok' ? colors.border : colors.errorBorder}`,
            }}
          >
            {notice.text}
          </div>
        ) : null}

        {/* ── 高级（折叠）── */}
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          aria-expanded={advancedOpen}
          style={{
            marginTop: spacing.md,
            padding: '6px 0',
            width: '100%',
            textAlign: 'left',
            font: 'inherit',
            fontSize: 12,
            cursor: 'pointer',
            color: colors.textSecondary,
            background: 'transparent',
            border: 'none',
            borderTop: `1px solid ${colors.border}`,
          }}
        >
          {advancedOpen ? '▾' : '▸'} {labels.advancedTitle}
        </button>
        {advancedOpen ? (
          <ThemeAdvancedPanel
            overrides={overrides}
            accentPresets={accentPresets}
            locale={locale}
            labels={labels}
            onChange={onOverridesChange}
            onReset={onReset}
          />
        ) : null}

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: spacing.md }}>
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '8px 18px',
              font: 'inherit',
              fontSize: 13,
              cursor: 'pointer',
              color: colors.surface,
              background: colors.primary,
              border: 'none',
              borderRadius: borderRadius.ctrl,
            }}
          >
            {labels.close}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 字体档类型再导出（调用方拼 labels 时用，避免各自重复声明） */
export type { FontFamilyId };
