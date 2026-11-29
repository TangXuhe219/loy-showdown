/**
 * 主题高级面板（ADR-274 P2 参数化自定义）：accent 调色板 / 圆角档 / 动效档 / 字体族档 + 恢复默认。
 *
 * 设计要点：
 *  - accent 只给**受控调色板**（不可自由输入色值，避免产生不达标的颜色）；
 *  - 所有档位都是「倍率/枚举」，不是任意数值 → 用户无法把界面调成不可用；
 *  - 每个覆盖都可「清除」回到主题包自身设定。
 *
 * ✅ 符合 L1-007/008（取令牌）、L2-008（<200 行）、L3-005（aria + 键盘可达）
 */
import { borderRadius, colors, spacing, typography } from '../../theme/tokens';
import type { FontFamilyId, ThemeOverrides } from '../../theme/themeTypes';
import { MOTION_PRESETS, RADIUS_PRESETS, type ThemePickerLabels } from './themePickerTypes';

export interface AccentPreset {
  id: string;
  color: string;
  name: Record<string, string>;
}

export interface ThemeAdvancedPanelProps {
  overrides: ThemeOverrides;
  accentPresets: ReadonlyArray<AccentPreset>;
  locale: string;
  labels: ThemePickerLabels;
  onChange: (patch: Partial<ThemeOverrides>) => void;
  onReset: () => void;
}

const FONT_IDS: ReadonlyArray<{ id: FontFamilyId; key: keyof ThemePickerLabels }> = [
  { id: 'harmony', key: 'fontHarmony' },
  { id: 'system', key: 'fontSystem' },
  { id: 'serif', key: 'fontSerif' },
  { id: 'mono', key: 'fontMono' },
];

function Chip({
  active,
  onClick,
  children,
  title,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  title?: string;
}): React.ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={title}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '6px 12px',
        cursor: 'pointer',
        font: 'inherit',
        fontSize: 12,
        color: active ? colors.primary : colors.text,
        background: active ? colors.primarySoft : colors.surface,
        border: `1px solid ${active ? colors.primary : colors.borderStrong}`,
        borderRadius: borderRadius.pill,
      }}
    >
      {children}
    </button>
  );
}

function Row({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }): React.ReactElement {
  return (
    <div style={{ marginTop: spacing.md }}>
      <div style={{ ...typography.caption, color: colors.textSecondary, marginBottom: 6 }}>
        {title}
        {hint ? <span style={{ color: colors.textTertiary }}> · {hint}</span> : null}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>{children}</div>
    </div>
  );
}

export function ThemeAdvancedPanel({
  overrides,
  accentPresets,
  locale,
  labels,
  onChange,
  onReset,
}: ThemeAdvancedPanelProps): React.ReactElement {
  return (
    <div>
      <Row title={labels.accent}>
        <Chip active={overrides.accent === undefined} onClick={() => onChange({ accent: undefined })}>
          {labels.accentDefault}
        </Chip>
        {accentPresets.map((preset) => (
          <Chip
            key={preset.id}
            active={overrides.accent === preset.color}
            onClick={() => onChange({ accent: preset.color })}
            title={preset.name[locale] ?? preset.name['zh-CN'] ?? preset.id}
          >
            <span
              aria-hidden
              style={{ width: 10, height: 10, borderRadius: borderRadius.full, background: preset.color }}
            />
            {preset.name[locale] ?? preset.name['zh-CN'] ?? preset.id}
          </Chip>
        ))}
      </Row>

      <Row title={labels.radius} hint={labels.radiusHint}>
        <Chip
          active={overrides.radiusScale === undefined}
          onClick={() => onChange({ radiusScale: undefined })}
        >
          {labels.accentDefault}
        </Chip>
        {RADIUS_PRESETS.map((preset) => (
          <Chip
            key={preset.value}
            active={overrides.radiusScale === preset.value}
            onClick={() => onChange({ radiusScale: preset.value })}
          >
            {preset.label}
          </Chip>
        ))}
      </Row>

      <Row title={labels.motion} hint={labels.motionHint}>
        <Chip active={overrides.motionScale === undefined} onClick={() => onChange({ motionScale: undefined })}>
          {labels.accentDefault}
        </Chip>
        {MOTION_PRESETS.map((preset) => (
          <Chip
            key={preset.value}
            active={overrides.motionScale === preset.value}
            onClick={() => onChange({ motionScale: preset.value })}
          >
            {preset.labelKey === 'motionOff' ? labels.motionOff : labels.accentDefault}
          </Chip>
        ))}
      </Row>

      <Row title={labels.font}>
        <Chip active={overrides.fontFamily === undefined} onClick={() => onChange({ fontFamily: undefined })}>
          {labels.accentDefault}
        </Chip>
        {FONT_IDS.map((font) => (
          <Chip
            key={font.id}
            active={overrides.fontFamily === font.id}
            onClick={() => onChange({ fontFamily: font.id })}
          >
            {labels[font.key]}
          </Chip>
        ))}
      </Row>

      <div style={{ marginTop: spacing.md, display: 'flex', justifyContent: 'flex-end' }}>
        <button
          type="button"
          onClick={onReset}
          style={{
            padding: '6px 14px',
            font: 'inherit',
            fontSize: 12,
            cursor: 'pointer',
            color: colors.error,
            background: colors.surface,
            border: `1px solid ${colors.errorBorder}`,
            borderRadius: borderRadius.ctrl,
          }}
        >
          {labels.reset}
        </button>
      </div>
    </div>
  );
}
