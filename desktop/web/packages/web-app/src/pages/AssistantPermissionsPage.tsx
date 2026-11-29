/**
 * 悬浮助手 · 权限检查页（ADR-406 追加 · 2026-11-25 用户纠偏）。
 *
 * ## 为什么是独立页面（而不是首页卡片内嵌）
 * 用户 2026-11-25 纠偏：「权限检查应该是一个单独的页面……预期是像旧的原生那样点击悬浮助手的
 * 卡片进入权限检查页面」。旧原生 `FloatingAssistantCard.onOpenPage` 的语义正是「整卡 = 进
 * 权限检查页」，我此前把三行权限内嵌进首页卡片是自作主张，且对无资格用户毫无意义
 * （他们要无障碍干什么）——已撤。
 *
 * ## 门禁分层（页面进入权 + 开关，都受门禁）
 * - **页面进入权**：`capabilityAllowed=false` 时本页只显示「需要内测资格」，**不渲染权限行**
 *   （没资格的人不该被引导去开无障碍/VPN）；
 * - **开关**：同门禁（首页卡片的 Switch），无资格点击弹轻提示。
 *
 * 实际实现效果：有资格时显示三项权限（悬浮窗 / 无障碍 / VPN 授权）+ 状态徽标 + 修复按钮，
 * 顶部给当前运行态（悬浮球 / 协议采集）；无资格时只给资格说明与申请入口。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-019（无资格不假装可配）、L1-007/008（tokens）、
 * L2-011（PermissionRow 复用共享组件）
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronLeft } from 'lucide-react';
import { colors, spacing, borderRadius, typography, useToast, HarmonyCard } from '@loyshowdown/shared-ui';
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
      ) : !status.capabilityAllowed ? (
        // ── 门禁：无资格 ⇒ 不渲染权限行 ──
        <HarmonyCard style={{ padding: spacing.md }} data-testid="assistant_perm_no_beta">
          <div style={{ ...typography.body, fontWeight: 600, color: colors.text, marginBottom: spacing.xs }}>
            {t('home_assistant_no_beta')}
          </div>
          <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: spacing.md }}>
            {t('assistant_perm_no_beta_desc')}
          </div>
          <button
            type="button"
            onClick={() => navigate('/download')}
            style={{
              background: colors.primary,
              color: '#fff',
              border: 'none',
              borderRadius: borderRadius.md,
              padding: '8px 16px',
              fontSize: 13,
              cursor: 'pointer',
            }}
            data-testid="assistant_perm_go_beta"
          >
            {t('assistant_perm_go_beta')}
          </button>
        </HarmonyCard>
      ) : (
        <>
          {/* 运行态摘要（有资格才有意义） */}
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
