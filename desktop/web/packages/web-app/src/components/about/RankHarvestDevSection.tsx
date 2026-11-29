/**
 * About 页 · 开发者区（ADR-385 §6.8：内容页只走 web-app，原生页不再新增 UI）。
 *
 * 能力来源：`loy_host/v1` 的采集方法（harvestStatus / harvestSetEnabled /
 * harvestSetUploadConfig / harvestUploadLatest；2026-11-24 起增
 * harvestVpnSetEnabled / harvestVpnConsent 采集 VPN 独立开关与授权）。
 * 宿主不支持时**显式降级**为只读说明，不渲染假开关（L1-019）；VPN 两块对老宿主单独降级。
 *
 * 口径：
 * - 上传令牌只显示「已配置/未配置」，**不回显明文**（宿主也只回布尔）；
 * - 「补传服务器」= 把已有采集分块补传到服务器（服务端按族系合并、同 period 幂等，不会重复）；
 * - 地址留空 = 宿主默认生产地址（https://loyshowdown.com）；
 * - VPN 采集 = 显式控制面 + 授权入口（发布版悬浮助手 UI 禁用后，采集链唯一的 VPN 授权路径）。
 *
 * ✅ 符合 L1-003（只渲染）、L1-007/008（tokens）、ADR-385 §6.8（能力协商 + 显式降级）
 */
import { useCallback, useEffect, useState } from 'react';
import { colors, spacing, typography, borderRadius, HarmonyCard, Button } from '@loyshowdown/shared-ui';
import { hostHasMethod } from '../../host/hostBridge';
import { hostInvoke } from '../../host/hostBridge';
import { LoySwitch } from '../ui/LoySwitch';
import { PermissionRow } from '../ui/PermissionRow';
import client from '../../api/client';
import { useAuthStore } from '../../stores/authStore';

interface HarvestStatus {
  enabled?: boolean;
  uploadUrl?: string;
  uploadTokenConfigured?: boolean;
  autoUpload?: boolean;
  lastUploadResult?: string;
  configReady?: boolean;
  /** 采集 VPN 是否运行（2026-11-24；老宿主无此字段 = undefined） */
  vpnRunning?: boolean;
  /** 系统 VPN 是否已授权（VpnConsentStore；老宿主无此字段 = undefined） */
  vpnConsentGranted?: boolean;
  /** 采集服务启动结果（宿主 1.5s 存活校验写回；空串=未尝试/已关闭，2026-11-24） */
  startResult?: string;
}

/** 采集链权限检查（对齐旧原生 preflight：悬浮窗 / 无障碍 / VPN 授权） */
interface HarvestPermissions {
  overlay?: boolean;
  accessibility?: boolean;
  vpnConsent?: boolean;
}

const METHODS = ['harvestStatus', 'harvestSetEnabled', 'harvestSetUploadConfig', 'harvestUploadLatest'] as const;

export function RankHarvestDevSection() {
  const supported = METHODS.every((m) => hostHasMethod(m));
  const account = useAuthStore((s) => s.account);
  const [status, setStatus] = useState<HarvestStatus | null>(null);
  const [perms, setPerms] = useState<HarvestPermissions | null>(null);
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => {
    const res = hostInvoke<HarvestStatus>('harvestStatus');
    if (res.ok) {
      setStatus(res.data);
      setUrl(res.data.uploadUrl ?? '');
    }
    // 权限状态（老宿主无 harvestPermissions 时保持 null，整块不渲染）
    if (hostHasMethod('harvestPermissions')) {
      const pr = hostInvoke<HarvestPermissions>('harvestPermissions');
      if (pr.ok) setPerms(pr.data);
    }
  }, []);

  useEffect(() => {
    if (supported) refresh();
    // 从系统设置页返回时刷新权限/采集状态（用户去开悬浮窗/无障碍后回来立即可见）
    const onFocus = () => {
      if (supported) window.setTimeout(refresh, 300);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [supported, refresh]);

  /**
   * 2026-11-24 用户口径：上传凭据 = **账号验证后由服务端自动下发临时令牌**，客户端零手抄、分发包零内置。
   * 已登录时**每次打开开发者区都换一张新令牌**（服务端 GET /game-rank/upload-token，24h 有效；
   * 幂等且顺带续期——否则隔天旧令牌过期后上传恒 401 且面板不会自动刷新）。
   */
  useEffect(() => {
    if (!supported || !account) return;
    let alive = true;
    void client
      .get('/game-rank/upload-token')
      .then((res) => {
        const issued = String(res.data?.token ?? '');
        if (!alive || !issued) return;
        const r = hostInvoke<HarvestStatus>('harvestSetUploadConfig', { token: issued, autoUpload: true });
        if (r.ok) setStatus(r.data);
      })
      .catch(() => {
        /* 未登录/服务未开放：静默失败，面板仍可手填（不假装已配置） */
      });
    return () => {
      alive = false;
    };
  }, [supported, account]);

  if (!supported) {
    return (
      <HarmonyCard style={{ padding: spacing.md }}>
        <div style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1.6 }}>
          当前宿主未提供采集能力（浏览器环境属正常）。请用 Android 客户端打开本页。
        </div>
      </HarmonyCard>
    );
  }

  const apply = (params: Record<string, unknown>) => {
    setBusy(true);
    try {
      const res = hostInvoke<HarvestStatus>('harvestSetUploadConfig', params);
      if (res.ok) setStatus(res.data);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (on: boolean) => {
    const res = hostInvoke<HarvestStatus>('harvestSetEnabled', { enabled: on });
    if (res.ok) setStatus(res.data);
    // 开启后 2s 再读一次：宿主在 1.5s 做服务存活校验并把结果写回 startResult
    if (on) window.setTimeout(refresh, 2000);
  };

  /** VPN 采集独立开关（2026-11-24）：未授权时宿主自动拉起授权活动，稍后刷新状态 */
  const toggleVpn = (on: boolean) => {
    const res = hostInvoke<HarvestStatus>('harvestVpnSetEnabled', { enabled: on });
    if (res.ok) setStatus(res.data);
    window.setTimeout(refresh, 1500);
  };

  /** 显式请求 VPN 授权（透明活动 → 系统授权弹窗 → 允许后自动起采集 VPN） */
  const consentVpn = () => {
    hostInvoke<HarvestStatus>('harvestVpnConsent');
    window.setTimeout(refresh, 1500);
  };

  /** 打开系统权限设置（悬浮窗/无障碍） */
  const openPermission = (target: 'overlay' | 'accessibility') => {
    hostInvoke<{ result: string }>('harvestOpenPermissionSettings', { target });
  };

  const uploadLatest = () => {
    hostInvoke<{ result: string }>('harvestUploadLatest');
    // 宿主在后台线程补传，稍后再读一次状态拿结果
    window.setTimeout(refresh, 3000);
  };

  /** 权限行（旧原生 preflight 形态）——共享实现见 `../ui/PermissionRow`（L2-011）。 */
  const PermRow = ({ label, ok, onFix, fixLabel }: {
    label: string;
    ok: boolean | undefined;
    onFix: () => void;
    fixLabel: string;
  }) => (
    <PermissionRow label={label} ok={ok} onFix={onFix} fixLabel={fixLabel} disabled={busy} />
  );

  return (
    <HarmonyCard style={{ padding: spacing.md }}>
      <div style={{ ...typography.bodySmall, fontWeight: 700, color: colors.text, marginBottom: 6 }}>
        开发者选项 · 羁绊排行采集
      </div>
      <div style={{ fontSize: 11, color: colors.textTertiary, lineHeight: 1.6, marginBottom: spacing.sm }}>
        开启「羁绊排行采集」会自动启动 VPN 采集并收起助手悬浮球，游戏内出现采集球；也可用下方「VPN 采集」单独控制抓帧。
      </div>

      {/* 权限检查（对齐旧原生 preflight）：悬浮窗=采集球可见、无障碍=游戏内手势、VPN=抓帧 */}
      {hostHasMethod('harvestPermissions') && perms && (
        <div style={{ marginBottom: spacing.sm, padding: '8px 10px', borderRadius: borderRadius.md, background: colors.surfaceSecondary, display: 'grid', gap: 6 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: colors.textSecondary }}>权限检查</div>
          <PermRow label="悬浮窗权限（采集球）" ok={perms.overlay} onFix={() => openPermission('overlay')} fixLabel="去开启" />
          <PermRow label="无障碍服务（游戏内手势）" ok={perms.accessibility} onFix={() => openPermission('accessibility')} fixLabel="去设置" />
          <PermRow label="VPN 授权（抓帧）" ok={perms.vpnConsent} onFix={consentVpn} fixLabel="授权 VPN" />
        </div>
      )}

      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 13 }}>
        <span style={{ color: colors.text }}>羁绊排行采集</span>
        <LoySwitch checked={!!status?.enabled} onChange={toggle} ariaLabel="羁绊排行采集开关" testId="harvest_switch" />
      </label>
      {/* 采集服务启动结果（2026-11-24 防静默失败：开关开了但服务没起来时这里直说原因） */}
      {!!status?.startResult && (
        <div
          data-testid="harvest_start_result"
          style={{
            fontSize: 11,
            lineHeight: 1.6,
            marginTop: 4,
            color: status.startResult.includes('已启动') ? colors.success : colors.error,
          }}
        >
          {status.startResult}
        </div>
      )}

      {/* VPN 采集独立开关（2026-11-24）：发布版悬浮助手 UI 硬禁用后，采集链需要自己的
          VPN 控制面与授权入口。老宿主无 harvestVpnSetEnabled 时整块不渲染（显式降级）。 */}
      {hostHasMethod('harvestVpnSetEnabled') && (
        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 13, marginTop: 6 }}>
          <span style={{ color: colors.text }}>
            VPN 采集
            <span style={{ marginLeft: 8, fontSize: 11, color: status?.vpnRunning ? colors.success : colors.textTertiary }}>
              {status?.vpnRunning ? '运行中' : '未运行'}
              {status?.vpnConsentGranted ? ' · 已授权' : ' · 未授权'}
            </span>
          </span>
          <LoySwitch checked={!!status?.vpnRunning} onChange={toggleVpn} ariaLabel="VPN 采集开关" testId="vpn_switch" />
        </label>
      )}

      <div style={{ marginTop: spacing.sm, display: 'grid', gap: 6 }}>
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onBlur={() => apply({ url })}
          placeholder="上传地址（默认 https://loyshowdown.com）"
          style={{
            padding: '8px 10px',
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            color: colors.text,
            fontSize: 12,
          }}
        />
        {/* 2026-11-24 实机踩坑：填了 http:// 内网地址后上传恒失败（Android 禁止明文 HTTP，
            日志「Cleartext HTTP traffic ... not permitted」），界面此前无提示。 */}
        {url.trim().startsWith('http://') && (
          <div style={{ fontSize: 11, color: colors.warning, lineHeight: 1.6 }}>
            该地址是明文 HTTP，App 禁止明文传输，上传会失败——请把地址清空（留空=默认 https://loyshowdown.com）或改用 https。
          </div>
        )}
        <input
          value={token}
          onChange={(e) => setToken(e.target.value)}
          onBlur={() => apply({ token })}
          placeholder={status?.uploadTokenConfigured ? '令牌已配置（重新输入可覆盖）' : '上传令牌'}
          style={{
            padding: '8px 10px',
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            color: colors.text,
            fontSize: 12,
          }}
        />
        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 13 }}>
          <span style={{ color: status?.configReady ? colors.text : colors.textTertiary }}>
            采集完自动上传{!status?.configReady && '（只需填上传令牌，地址已默认服务端）'}
          </span>
          <LoySwitch
            checked={!!status?.autoUpload && !!status?.configReady}
            disabled={!status?.configReady}
            onChange={(next) => apply({ autoUpload: next })}
            ariaLabel="采集完自动上传"
            testId="auto_upload_switch"
          />
        </label>
        <div style={{ display: 'flex', gap: spacing.sm, marginTop: 4 }}>
          <Button variant="secondary" onClick={uploadLatest} disabled={busy || !status?.configReady}>
            补传服务器
          </Button>
          <Button variant="secondary" onClick={refresh} disabled={busy}>
            刷新状态
          </Button>
        </div>
        <div style={{ fontSize: 11, color: colors.textTertiary, minHeight: 16 }}>
          {status?.lastUploadResult || '最近上传：暂无记录'}
        </div>
      </div>
    </HarmonyCard>
  );
}
