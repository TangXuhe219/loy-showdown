/**
 * 第二屏（盒子）设置区（ADR-426 D3.5/D3.6）。
 *
 * 数据流：本组件只做**配置面**——地址 / 开关 / 配对；
 * 真正的面板推送在原生（采集服务 → BoxPush → 盒子 \`POST /v1/battle/panel\`），
 * Web 不参与推送、也拿不到 token 明文（宿主只回 hasToken）。
 *
 * 能力协商：四个方法缺一即整块不渲染（纯 Web / Tauri 无盒子推送能力）。
 * 配对也走原生（避免 WebView mixed-content + token 落 localStorage）。
 *
 * ✅ 符合 L1-003（仅渲染）/ L1-019（错误显式）/ L2-018（令牌化）
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Cast } from 'lucide-react';
import { colors, spacing, typography, borderRadius, SectionTitle, useToast } from '@loyshowdown/shared-ui';
import { hostHasMethod, hostInvoke } from '../../host/hostBridge';

interface BoxPushStatus {
  enabled: boolean;
  baseUrl: string;
  hasToken: boolean;
}

interface PairStartResult {
  pairingToken: string;
}

const METHODS = ['boxPushGet', 'boxPushSet', 'boxPushPairStart', 'boxPushPairConfirm'] as const;

const inputStyle = {
  width: '100%',
  marginTop: 8,
  padding: '8px 10px',
  borderRadius: borderRadius.md,
  border: '1px solid ' + colors.border,
  background: colors.surface,
  color: colors.text,
  fontSize: 13,
} as const;

const buttonStyle = {
  padding: '6px 14px',
  borderRadius: borderRadius.round,
  border: '1px solid ' + colors.borderStrong,
  background: colors.surface,
  color: colors.text,
  fontSize: 12,
  cursor: 'pointer',
} as const;

export function BoxSecondScreenSection() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const supported = METHODS.every((m) => hostHasMethod(m));
  const [status, setStatus] = useState<BoxPushStatus | null>(null);
  const [address, setAddress] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [pairingToken, setPairingToken] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const apply = useCallback((next: BoxPushStatus) => {
    setStatus(next);
    setAddress(next.baseUrl);
    setEnabled(next.enabled);
  }, []);

  useEffect(() => {
    if (!supported) return;
    const res = hostInvoke<BoxPushStatus>('boxPushGet');
    if (res.ok) apply(res.data);
  }, [supported, apply]);

  if (!supported) return null;

  const save = (nextEnabled: boolean) => {
    const res = hostInvoke<BoxPushStatus>('boxPushSet', { enabled: nextEnabled, baseUrl: address });
    if (res.ok) {
      apply(res.data);
      toast(t('settings_box_saved'), 'success');
    } else {
      toast(res.error.message || t('settings_box_save_failed'), 'error');
    }
  };

  const startPairing = () => {
    if (!address.trim()) {
      toast(t('settings_box_need_address'), 'error');
      return;
    }
    setBusy(true);
    const res = hostInvoke<PairStartResult>('boxPushPairStart', { baseUrl: address });
    setBusy(false);
    if (res.ok) {
      setPairingToken(res.data.pairingToken);
      toast(t('settings_box_requested'), 'success');
    } else {
      toast(res.error.message || t('settings_box_pair_failed'), 'error');
    }
  };

  const confirmPairing = () => {
    if (!pairingToken || code.trim().length !== 6) return;
    setBusy(true);
    const res = hostInvoke<BoxPushStatus>('boxPushPairConfirm', {
      baseUrl: address,
      pairingToken,
      confirmCode: code.trim(),
    });
    setBusy(false);
    if (res.ok) {
      apply(res.data);
      setCode('');
      setPairingToken('');
      toast(t('settings_box_paired_toast'), 'success');
    } else {
      toast(res.error.message || t('settings_box_pair_failed'), 'error');
    }
  };

  return (
    <>
      <SectionTitle title={t('settings_box_screen')} />
      <div
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: '1px solid ' + colors.border,
          overflow: 'hidden',
          marginBottom: spacing.lg,
          padding: '14px 16px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
          <span style={{ width: 24, flexShrink: 0, display: 'flex', justifyContent: 'center' }}>
            <Cast size={18} style={{ color: colors.primary }} />
          </span>
          <span style={{ flex: 1 }}>
            <span style={{ display: 'block', ...typography.body, fontWeight: 500, color: colors.text }}>
              {t('settings_box_push_enabled')}
            </span>
            <span style={{ display: 'block', ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>
              {t('settings_box_screen_desc')}
            </span>
          </span>
          <input
            type="checkbox"
            aria-label={t('settings_box_push_enabled')}
            checked={enabled}
            onChange={(e) => {
              const next = e.target.checked;
              setEnabled(next);
              save(next);
            }}
            style={{ width: 18, height: 18 }}
          />
        </div>

        <input
          type="text"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder={t('settings_box_address_placeholder')}
          aria-label={t('settings_box_address')}
          style={inputStyle}
        />

        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" style={buttonStyle} disabled={busy} onClick={() => save(enabled)}>
            {t('settings_box_save')}
          </button>
          <button type="button" style={buttonStyle} disabled={busy} onClick={startPairing}>
            {t('settings_box_pair')}
          </button>
          {pairingToken ? (
            <>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder={t('settings_box_code')}
                aria-label={t('settings_box_code')}
                style={{ ...inputStyle, width: 110, marginTop: 0, letterSpacing: 3 }}
              />
              <button type="button" style={buttonStyle} disabled={busy || code.trim().length !== 6} onClick={confirmPairing}>
                {t('settings_box_confirm')}
              </button>
            </>
          ) : null}
          <span style={{ ...typography.caption, color: colors.textSecondary }}>
            {status?.hasToken ? t('settings_box_paired') : t('settings_box_unpaired')}
          </span>
        </div>
      </div>
    </>
  );
}
