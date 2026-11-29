/**
 * 队伍 Hub（原 ConfigHubPage，2026-08-26 重命名为 PartyHubPage）
 * 顶部 Tab 作为次级导航（Web 端对应 Flutter kIsWeb 分支），内容限宽：
 * - 精灵配置（PetBuildListPage）
 * - 阵容配置（默认选中，对齐 Flutter initialIndex: 1）
 * - 阵容广场（PlazaLineupListPage，服务端数据）
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取自令牌）
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography } from '@loyshowdown/shared-ui';
import { isDesktopRuntime } from '../api/logUpload';
import TeamListPage from './TeamListPage';
import PetBuildListPage from './PetBuildListPage';
import PlazaLineupListPage from './PlazaLineupListPage';

/** 次级 Tab（id 作状态标识不落中文；label 消费 config_*_tab 键，对齐 Flutter initialIndex: 1 默认阵容配置） */
const TABS = [
  { id: 'pet_build', labelKey: 'config_pet_tab' },
  { id: 'team', labelKey: 'config_team_tab' },
  { id: 'plaza', labelKey: 'config_plaza_tab' },
] as const;
type PartyTab = (typeof TABS)[number]['id'];

/** 队伍 Hub */
export default function PartyHubPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<PartyTab>('team'); // 默认阵容配置（对齐 Flutter initialIndex: 1）
  return (
    <div style={{ padding: spacing.xl }}>
      {/* 标题行：H1 用「配置」（三 Tab 的统称，2026-11-20 用户裁定，见 CORR-LINEUP-035）+
          悬浮助手预设说明。说明只挂 Tauri（Windows）——浏览器没有悬浮助手，
          写这句会变成假承诺；Android 同源文案见 PartyHubScreen 的 LoyPageScaffold.subtitle。 */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'baseline',
          columnGap: spacing.md,
          rowGap: spacing.xs,
          marginBottom: spacing.lg,
        }}
      >
        <h1 style={{ ...typography.h2, color: colors.text }}>{t('party_title')}</h1>
        {isDesktopRuntime() && (
          <span style={{ ...typography.caption, color: colors.textTertiary }}>{t('config_preset_hint')}</span>
        )}
      </div>

      {/* 次级导航 TabBar（对齐 Flutter Web：TabBar 置于内容顶部） */}
      <div data-testid="party_tabs" style={{ display: 'flex', gap: 4, borderBottom: `1px solid ${colors.border}`, marginBottom: spacing.lg }}>
        {TABS.map((tabDef) => {
          const active = tab === tabDef.id;
          return (
            <button
              key={tabDef.id}
              onClick={() => setTab(tabDef.id)}
              style={{
                padding: '10px 18px',
                border: 'none',
                borderBottom: `2px solid ${active ? colors.primary : 'transparent'}`,
                background: 'transparent',
                color: active ? colors.primary : colors.textSecondary,
                fontWeight: active ? 600 : 400,
                fontSize: 14,
                cursor: 'pointer',
              }}
            >
              {t(tabDef.labelKey)}
            </button>
          );
        })}
      </div>

      {tab === 'team' && <TeamListPage />}
      {tab === 'pet_build' && <PetBuildListPage />}
      {tab === 'plaza' && <PlazaLineupListPage />}
    </div>
  );
}
