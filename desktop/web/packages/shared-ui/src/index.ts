/**
 * shared-ui — 共享组件库
 *
 * 供 Desktop (Tauri) 和 Web 应用共同使用的 React 组件库。
 * 基于 HarmonyOS 设计语言，遵循 TypeScript strict 模式。
 *
 * ✅ 符合 L1-004~008，L2-010~014（React shared-ui）
 */

// Theme
export { colors, colorsDark, colorsStatic, spacing, borderRadius, typography, shadows, animation, icon, dimensions, sectionLabel, brandTitle, cardGrid, listCard, toolbar, speedTier, battleState, typeBackground, ranking, overlay, breakpoints, tint, teamCard, teamMagicRow, costChart, peekPanel } from './theme/tokens';
export type { ColorTokens, ColorsDarkTokens, ColorsStaticTokens, SpacingTokens, BorderRadiusTokens, TypographyTokens, ShadowTokens, AnimationTokens, IconTokens, DimensionsTokens, SectionLabelTokens, BrandTitleTokens, CardGridTokens, ListCardTokens, ToolbarTokens, SpeedTierTokens, BattleStateTokens, TypeBackgroundTokens, RankingTokens, OverlayTokens, BreakpointsTokens, TeamCardTokens, TeamMagicRowTokens, CostChartTokens, PeekPanelTokens } from './theme/tokens';

// Theme packs（ADR-274：多主题与自定义主题）
export { tokensVersion, themeBase, themeCssVars } from './theme/tokens';
export { builtinThemes, builtinThemeIds } from './theme/builtinThemes.generated';
export { DEFAULT_SELECTION } from './theme/themeTypes';
export type {
  ThemePack, ThemePackMode, ThemePackVisual, ThemePackMeta,
  ThemeSelection, ThemeOverrides, ThemeMode, ThemeModePreference,
  FontFamilyId, ResolvedTheme, ThemeDiagnostics,
} from './theme/themeTypes';
export {
  resolveTheme, resolveModePreference, isFontFamilyId, clamp,
  FONT_STACKS, DEFAULT_FONT_FAMILY, RADIUS_SCALE_RANGE, MOTION_SCALE_RANGE,
  RADIUS_MAX_PX, DURATION_MAX_MS,
} from './theme/resolveTheme';
export {
  validateTheme, parseThemePack, suggestContrastFix,
  CONTRAST_TEXT_MIN, CONTRAST_UI_MIN, CONTRAST_UI_WARN, CONTRAST_BORDER_MIN, PREVIEW_MAX_CHARS,
} from './theme/validateTheme';
export {
  applyThemeVars, clearThemeVars, resolvedToCss, readThemeSnapshot,
  THEME_STYLE_ID, THEME_SNAPSHOT_KEY, THEME_SELECTION_KEY,
} from './theme/applyThemeVars';

// Theme picker（ADR-274 P1：Web/Windows 共用一份实现）
export { ThemePickerDialog } from './components/theme/ThemePickerDialog';
export type {
  ThemePickerDialogProps, ThemePickerActions, ThemePickerNotice,
} from './components/theme/ThemePickerDialog';
export { ThemePackCard, ThemeGallery } from './components/theme/ThemePackCard';
export type { ThemePackCardProps } from './components/theme/ThemePackCard';
export { ThemeAdvancedPanel } from './components/theme/ThemeAdvancedPanel';
export type { ThemeAdvancedPanelProps, AccentPreset } from './components/theme/ThemeAdvancedPanel';
export { RADIUS_PRESETS, MOTION_PRESETS } from './components/theme/themePickerTypes';
export type { ThemePickerLabels } from './components/theme/themePickerTypes';
export {
  importThemePack, serializeThemePack, packByteSize, withOverrides, toUserCopy,
  isUserPack, themeFileName, THEME_FILE_EXT, MAX_PACK_BYTES, MAX_USER_PACKS,
} from './theme/themePackIO';
export type { ImportResult } from './theme/themePackIO';
export { accentPresets } from './theme/builtinThemes.generated';

// Type colors
export { typeColorMap, allElementTypes, getTypeColor, getTypeName, typeBrandColorsDark, typeChipBackgroundDark, isDarkTheme } from './theme/typeColors';
export type { ElementType, TypeColorInfo } from './theme/typeColors';

// Hooks
export { useTheme } from './hooks/useTheme';
export type { Theme } from './hooks/useTheme';
export { useMediaQuery, useResponsive, useWindowClass } from './hooks/useMediaQuery';
export type { WindowClass } from './hooks/useMediaQuery';
export { useContainerWidth } from './hooks/useContainerWidth';
export type { ContainerWidthResult } from './hooks/useContainerWidth';

// Responsive layout
export { ResponsiveLayout, gridColumnsOf, CONTENT_MAX_WIDTH } from './components/ResponsiveLayout';
export type { ResponsiveLayoutProps } from './components/ResponsiveLayout';
export { ResponsiveCardGrid } from './components/ResponsiveCardGrid';
export type { ResponsiveCardGridProps } from './components/ResponsiveCardGrid';
export { cardGridColumns, cardGridTierOf, CARD_GRID_DEFAULT_MIN_CARD_WIDTH } from './components/cardGridColumns';
export type { CardGridColumnOptions, CardGridTier } from './components/cardGridColumns';

// HarmonyOS components
export { HarmonyCard } from './components/HarmonyCard';
export type { HarmonyCardProps, HarmonyCardVariant } from './components/HarmonyCard';

export { Skeleton } from './components/Skeleton';
export type { SkeletonProps } from './components/Skeleton';

export { EmptyState } from './components/EmptyState';
export type { EmptyStateProps } from './components/EmptyState';

export { ErrorBoundary } from './components/ErrorBoundary';
export type { ErrorBoundaryProps } from './components/ErrorBoundary';

export { SectionTitle } from './components/SectionTitle';
export type { SectionTitleProps } from './components/SectionTitle';

export { ConditionChipsRow } from './components/ConditionChipsRow';
export type { ConditionChip, ConditionChipsRowProps } from './components/ConditionChipsRow';

export { SearchFilterBar } from './components/SearchFilterBar';
export type { SearchFilterBarProps } from './components/SearchFilterBar';

export { Dropdown } from './components/Dropdown';
export type { DropdownProps, DropdownOption } from './components/Dropdown';

export { RadarChart } from './components/RadarChart';
export type { RadarChartProps, RadarDimension } from './components/RadarChart';

export { TraitIcon } from './components/TraitIcon';
export type { TraitIconProps } from './components/TraitIcon';

export { BuffIcon } from './components/BuffIcon';
export type { BuffIconProps, BuffDisplayGroup } from './components/BuffIcon';

export { TagEditor } from './components/TagEditor';
export type { TagEditorProps } from './components/TagEditor';

export { TermRichText } from './components/TermRichText';
export type { TermRichTextProps, TermGlossaryEntry } from './components/TermRichText';

// Components
export { Button } from './components/Button';
export type { ButtonProps, ButtonVariant, ButtonSize } from './components/Button';

export { Card } from './components/Card';
export type { CardProps } from './components/Card';

export { TypeIcon } from './components/TypeIcon';
export type { TypeIconProps } from './components/TypeIcon';

export { PetAvatar, petAvatarRadius } from './components/PetAvatar';
export type { PetAvatarProps } from './components/PetAvatar';

export { RandomPetAvatar } from './components/RandomPetAvatar';
export type { RandomPetAvatarProps } from './components/RandomPetAvatar';

export { SkillIcon } from './components/SkillIcon';
export type { SkillIconProps } from './components/SkillIcon';

export { StatBar } from './components/StatBar';
export type { StatBarProps } from './components/StatBar';

export { Modal } from './components/Modal';
export type { ModalProps } from './components/Modal';

export { ConfirmModal } from './components/ConfirmModal';
export type { ConfirmModalProps } from './components/ConfirmModal';

export { CountdownButton } from './components/CountdownButton';
export type { CountdownButtonProps } from './components/CountdownButton';

export { BloodlineIcon, bloodlineAssetFile } from './components/BloodlineIcon';
export type { BloodlineIconProps } from './components/BloodlineIcon';

export { useNavigationGuard } from './hooks/useNavigationGuard';
export type { UseNavigationGuardOptions, NavigationGuardBlockedApi } from './hooks/useNavigationGuard';

export { ListView } from './components/ListView';
export type { ListViewProps } from './components/ListView';

export { Tabs } from './components/Tabs';
export type { TabsProps, Tab } from './components/Tabs';

// 视图模式分段切换（卡片/列表/图标网格互换；全站唯一实现，禁止各页自造）
export { ViewModeToggle } from './components/ViewModeToggle';
export type { ViewModeToggleProps, ViewModeOption } from './components/ViewModeToggle';

export { ToastProvider, useToast } from './components/Toast';
export type { ToastType, ToastItem, ToastContextValue } from './components/Toast';