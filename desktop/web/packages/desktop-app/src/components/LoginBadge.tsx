/**
 * 桌面壳层登录徽标（批C C3 接线准备，2026-09-08）
 *
 * 【相位2 挂载说明】App.tsx 相位1归 W1 独占，本组件暂不挂载。挂载时在桌面 App.tsx：
 *   1. `import LoginBadge from './components/LoginBadge';`
 *   2. HeaderBar 右侧（主题按钮旁）追加 `<LoginBadge />`
 *   3. 建议同时给根节点包 <ToastProvider>（@loyshowdown/shared-ui，web main.tsx:35
 *      同款；未包时 useToast 降级 console.warn 不崩溃）
 *   组件挂载即自动执行会话恢复链路，无需其他接线。
 *
 * 会话恢复链路（useDesktopSessionRestore，对齐 web App.tsx:426-439 启动语义：
 * fetchMe → setAccount → claimDailyLoginCoins → fetchConsent → processUploadQueue，
 * W23 补挂每日登录领取（awarded 才 toast）；ADR-027 先同意后消费防竞态），
 * 两处桌面适配（非盲抄，差异已记入批C 报告）：
 * 1. 网关未配置时跳过恢复并订阅配置变更——配置出现时补试一次（离线闸门下 fetchMe
 *    必被拒，web 端「失败即 clearSession」在桌面会把有效 token 误清）
 * 2. 仅服务端给出 HTTP 401/403 明确拒绝才 clearSession（10C-2 收敛：网关 5xx 不登出）；
 *    网关拒绝/网络失败保留 token，待下次启动或重新配置网关时再试
 */
import { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { isAxiosError } from 'axios';
import { colors, spacing, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { useAuthStore, getAccessToken } from '@web/stores/authStore';
import { usePrivacyConsentStore } from '@web/stores/privacyConsentStore';
import { authApi } from '@web/api/auth';
// W23（2026-09-09）：会话恢复成功即领每日登录币（对齐 web App.tsx:432-454 恢复链语义）
import { claimDailyLoginCoins } from '@web/api/dailyLogin';
import { processUploadQueue } from '@web/core/battleUploader';
import { isGatewayConfigured, subscribeGatewayChanges } from '../lib/gatewayConfig';

/** 桌面壳层会话恢复（有 token 且未加载账号时拉 /auth/me，见头注释桌面适配） */
export function useDesktopSessionRestore(): void {
  const { t } = useTranslation();
  const { toast } = useToast();
  useEffect(() => {
    let inFlight = false;
    const attempt = () => {
      if (inFlight) return;
      if (!isGatewayConfigured()) return;
      const { account, setAccount, clearSession } = useAuthStore.getState();
      if (!getAccessToken() || account) return;
      inFlight = true;
      authApi
        .fetchMe()
        .then((a) => {
          setAccount(a);
          // 每日登录领币（对齐 web App.tsx:443-445 冷启动恢复即 claim）：仅真正发放时弹提示，
          // 已领/失败静默（claimDailyLoginCoins 内部会话级幂等，离线闸门下自然短路走静默分支）
          void claimDailyLoginCoins().then((awarded) => {
            if (awarded) toast(t('win_daily_coins_toast', { amount: awarded.amount }), 'success');
          });
          void usePrivacyConsentStore
            .getState()
            .fetchConsent()
            .then(() => processUploadQueue())
            .catch(() => {});
        })
        .catch((e: unknown) => {
          // 10C-2（2026-09-10）：仅服务端明确拒绝（401/403）才清会话，网关 5xx 不应登出
          //（对齐 web App.tsx:558-563 口径；原「任意带 response 即清」会把 5xx 误当凭据失效）
          if (isAxiosError(e) && e.response && (e.response.status === 401 || e.response.status === 403)) {
            clearSession();
          } else {
            console.warn('[LoginBadge] 会话恢复失败（保留 token，服务端不可达或非凭据拒绝）:', e);
          }
        })
        .finally(() => {
          inFlight = false;
        });
    };
    attempt();
    return subscribeGatewayChanges(() => attempt());
  }, []);
}

/** 登录徽标：已登录显示用户名 + 退出；未登录显示灰字占位（登录入口随 C4 /login 路由激活） */
export default function LoginBadge() {
  const { t } = useTranslation();
  const account = useAuthStore((s) => s.account);
  const clearSession = useAuthStore((s) => s.clearSession);
  const { toast } = useToast();
  useDesktopSessionRestore();

  const handleLogout = useCallback(() => {
    clearSession();
    toast(t('profile_logout'), 'success');
  }, [clearSession, toast, t]);

  if (!account) {
    return (
      <span style={{ color: colors.textSecondary, fontSize: 13, whiteSpace: 'nowrap' }}>
        {t('profile_not_logged_in')}
      </span>
    );
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
      <span style={{ color: colors.text, fontSize: 13, whiteSpace: 'nowrap' }}>
        {account.username}
      </span>
      <button
        type="button"
        onClick={handleLogout}
        style={{
          border: `1px solid ${colors.border}`,
          background: 'transparent',
          color: colors.textSecondary,
          borderRadius: borderRadius.full,
          padding: `${spacing.xs}px ${spacing.sm}px`,
          fontSize: 12,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        }}
      >
        {t('profile_logout')}
      </button>
    </div>
  );
}
