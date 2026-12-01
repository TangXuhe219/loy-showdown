/**
 * 悬浮助手 · 权限检查页（ADR-406 追加 · 2026-11-25 用户纠偏）。
 *
 * ## 为什么是独立页面（而不是首页卡片内嵌）
 * 用户 2026-11-25 纠偏：「权限检查应该是一个单独的页面……预期是像旧的原生那样点击悬浮助手的
 * 卡片进入权限检查页面」。旧原生 `FloatingAssistantCard.onOpenPage` 的语义正是「整卡 = 进
 * 权限检查页」，我此前把三行权限内嵌进首页卡片是自作主张，且对无资格用户毫无意义
 * （他们要无障碍干什么）——已撤。
 *
 * ## 页面语义（2026-12-01 · ADR-438 D1）
 * 助手 = 平台能力，恒可用：原「无内测资格 ⇒ 只显示资格说明 + 申请入口」分支已删除
 * （`capabilityAllowed` 恒 true 后是死分支）。本页只呈现权限检查本身。
 *
 * 实际实现效果：显示三项权限（悬浮窗 / 无障碍 / VPN 授权）+ 状态徽标 + 修复按钮，
 * 顶部给当前运行态（悬浮球 / 协议采集）；无原生宿主时显式降级。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-019（无宿主不假装可配）、L1-007/008（tokens）、
 * L2-011（PermissionRow 复用共享组件）
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronLeft } from 'lucide-react';
import { colors, spacing, typography, useToast, HarmonyCard } from '@loyshowdown/shared-ui';
import { assistantStatus, hostInvoke } from '../host/hostBridge';
import type { AssistantStatus } from '@loyshowdown/host-contract';
import { PermissionRow } from '../components/ui/PermissionRow';

export default function AssistantPermissionsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const res = assistantStatus();
    if (res?.ok) setStatus(res.data);
    setLoading(false);
  }, []);

  /** 修复动作：拉系统设置（悬浮窗/无障碍）或 VPN 授权流。 */
  const fix = (target: 'overlay' | 'accessibility' | 'vpn') => {
    if (target === 'vpn') {
      hostInvoke<{ result: string }>('harvestVpnConsent');
    } else {
      hostInvoke<{ result: string }>('harvestOpenPermissionSettings', { target });
    }
    toast(t('assistant_perm_fix_toast'));
  };

  const perms = status?.permissions;

  return (
    <div style={{ padding: spacing.lg, maxWidth: 560, margin: '0 auto' }}>
      {/* 返回（薄壳站内导航） */}
      <button
        type="button"
        onClick={() => navigate(-1)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          background: 'none',
          border: 'none',
          color: colors.textSecondary,
          fontSize: 14,
          cursor: 'pointer',
          padding: 0,
          marginBottom: spacing.md,
        }}
        data-testid="assistant_perm_back"
      >
        <ChevronLeft size={18} />
        {t('common_back')}
      </button>

      <h1 style={{ ...typography.titleLarge, margin: 0, marginBottom: spacing.xs }}>
        {t('assistant_perm_title')}
      </h1>
      <p style={{ ...typography.bodySmall, color: colors.textSecondary, margin: 0, marginBottom: spacing.lg }}>
        {t('assistant_perm_desc')}
      </p>

      {loading ? (
        <div style={{ color: colors.textTertiary, fontSize: 13 }}>{t('common_loading')}</div>
      ) : !status ? (
        // 无原生宿主（纯 Web）/ 查询失败：显式降级，不假装可配（L1-019）。
        <HarmonyCard style={{ padding: spacing.md }}>
          <div style={{ ...typography.bodySmall, color: colors.textSecondary }}>
            {t('assistant_perm_unavailable')}
          </div>
        </HarmonyCard>
      ) : (
        <>
          {/* 运行态摘要 */}
          <HarmonyCard style={{ padding: spacing.md, marginBottom: spacing.md }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: colors.textSecondary, marginBottom: spacing.xs }}>
              {t('assistant_perm_status_title')}
            </div>
            <div style={{ display: 'flex', gap: spacing.lg, fontSize: 13 }}>
              <span style={{ color: colors.text }}>
                {t('assistant_perm_status_ball')}：
                <span style={{ marginLeft: 6, color: status.running ? colors.success : colors.textTertiary }}>
                  {status.running ? t('assistant_perm_on') : t('assistant_perm_off')}
                </span>
              </span>
              <span style={{ color: colors.text }}>
                {t('assistant_perm_status_capture')}：
                <span style={{ marginLeft: 6, color: status.vpnRunning ? colors.success : colors.textTertiary }}>
                  {status.vpnRunning ? t('assistant_perm_on') : t('assistant_perm_off')}
                </span>
              </span>
            </div>
          </HarmonyCard>

          {/* 权限三行（对齐旧原生 preflight 形态） */}
          <HarmonyCard style={{ padding: spacing.md }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: colors.textSecondary, marginBottom: spacing.sm }}>
              {t('home_assistant_perm_title')}
            </div>
            <div style={{ display: 'grid', gap: spacing.sm }}>
              <PermissionRow
                label={t('home_assistant_perm_overlay')}
                ok={perms?.overlay}
                onFix={() => fix('overlay')}
                fixLabel={t('home_assistant_perm_fix_open')}
              />
              <PermissionRow
                label={t('home_assistant_perm_accessibility')}
                ok={perms?.accessibility}
                onFix={() => fix('accessibility')}
                fixLabel={t('home_assistant_perm_fix_settings')}
              />
              <PermissionRow
                label={t('home_assistant_perm_vpn')}
                ok={perms?.vpnConsent}
                onFix={() => fix('vpn')}
                fixLabel={t('home_assistant_perm_fix_vpn')}
              />
            </div>
          </HarmonyCard>
        </>
      )}
    </div>
  );
}
