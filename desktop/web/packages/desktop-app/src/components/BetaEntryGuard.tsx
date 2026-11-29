/**
 * Beta 入口门禁（2026-10-18 用户口径：门禁放在入口，不在采集/军师等功能内部做开关）。
 *
 * 用法：包裹 `/assistant/*` 入口路由。未登录/未获批 → 直接去 `/beta` 申请/查看状态；
 * 资格通过后才渲染助手入口（引导页 / 扫描页）。功能内部不做 per-feature 开关。
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { colors, spacing, typography } from '@loyshowdown/shared-ui';
import { useAuthStore } from '@web/stores/authStore';
import { readEntitlement } from '../lib/entitlementCompat';
import { refreshBetaGate } from '../lib/betaGate';

export default function BetaEntryGuard({ children }: { children: ReactNode }) {
  const account = useAuthStore((s) => s.account);
  const navigate = useNavigate();
  const [state, setState] = useState<'checking' | 'allowed' | 'redirecting'>('checking');

  useEffect(() => {
    if (!account) {
      setState('redirecting');
      navigate('/download', { replace: true });
      return;
    }
    let alive = true;
    setState('checking');
    void readEntitlement()
      .then((ent) => {
        if (!alive) return;
        if (ent.allowed) {
          setState('allowed');
          // 2026-10-25：入口确认通过 ⇒ 同步启动闸（审批通过发生在本次启动之后的情况，
          // 不必等 30 分钟轮询；Rust 侧据此开球/起采/注册热键）。
          void refreshBetaGate('entry');
        } else {
          setState('redirecting');
          navigate('/download', { replace: true });
        }
      })
      .catch(() => {
        // 资格接口失败也按入口未通过处理：不在异常状态下进入 Beta 面。
        if (!alive) return;
        setState('redirecting');
        navigate('/download', { replace: true });
      });
    return () => {
      alive = false;
    };
  }, [account, navigate]);

  if (state === 'allowed') return <>{children}</>;
  return (
    <div style={{ padding: spacing.xl, textAlign: 'center' }}>
      <div style={{ ...typography.body, color: colors.textSecondary }}>
        {state === 'checking' ? '正在校验内测资格…' : '正在前往内测申请…'}
      </div>
    </div>
  );
}
