/**
 * 连接洛奕盒子（ADR-426）——地址 + 配对双因子 + 账号选择。
 *
 * 配对语义（与 Agent 契约一致）：
 * 1. 页面 POST /v1/pairing/request 拿到一次性 token（**不显示**盒子返回的确认码）；
 * 2. 用户读取**盒子端屏幕上**的 6 位确认码并输入；
 * 3. 页面用确认码换长期密钥并落 localStorage。
 *
 * 为什么不让页面直接把确认码显示出来：那样就等于同一端既发又问，双因子退化成单因子
 * （ADR-226 的安全前提是「确认码只显示在盒子上」）。
 *
 * ✅ 符合 L1-003（组件只渲染 + 调用 API 层）、L1-007/L1-008（令牌消费）、L1-019（失败分类显式）
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, borderRadius, colors, spacing, typography } from '@loyshowdown/shared-ui';
import {
  BoxAgentError,
  boxClient,
  clearBoxConfig,
  loadBoxConfig,
  normalizeBoxBaseUrl,
  saveBoxConfig,
  type BoxAgentConfig,
  type BoxSnapshotSummary,
} from '../../api/boxAgent';

interface Props {
  open: boolean;
  onClose: () => void;
  /** 选中账号后交给页面：切到 box 来源并加载该 uid。 */
  onConnected: (config: BoxAgentConfig, uid: string) => void;
}

type Stage = 'address' | 'confirm' | 'accounts';

const inputStyle = {
  width: '100%',
  padding: `8px ${spacing.sm}px`,
  borderRadius: borderRadius.ctrl,
  border: `1px solid ${colors.border}`,
  color: colors.text,
  background: colors.surface,
  fontSize: 14,
  boxSizing: 'border-box' as const,
};

function errorKey(error: unknown): string {
  if (error instanceof BoxAgentError) return `petbox_box_err_${error.code}`;
  return 'petbox_box_err_box_unreachable';
}

export default function BoxConnectDialog({ open, onClose, onConnected }: Props) {
  const { t } = useTranslation();
  const [stage, setStage] = useState<Stage>('address');
  const [address, setAddress] = useState('192.168.137.1:49777');
  const [pairingToken, setPairingToken] = useState('');
  const [typedCode, setTypedCode] = useState('');
  const [config, setConfig] = useState<BoxAgentConfig | null>(null);
  const [summaries, setSummaries] = useState<BoxSnapshotSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshAccounts = useCallback(async (target: BoxAgentConfig) => {
    const list = await boxClient.summaries(target);
    setConfig(target);
    setSummaries(list);
    setStage('accounts');
  }, []);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setTypedCode('');
    setPairingToken('');
    const existing = loadBoxConfig();
    if (!existing) {
      setStage('address');
      setConfig(null);
      setSummaries([]);
      return;
    }
    setAddress(existing.baseUrl);
    setBusy(true);
    void (async () => {
      try {
        await refreshAccounts(existing);
      } catch (err) {
        // 连不上已保存的盒子：回到地址页并如实报错，不静默把用户丢进空账号列表。
        setError(errorKey(err));
        setStage('address');
      } finally {
        setBusy(false);
      }
    })();
  }, [open, refreshAccounts]);

  const handleRequest = useCallback(async () => {
    const base = normalizeBoxBaseUrl(address);
    if (!base) {
      setError('petbox_box_err_box_unreachable');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const pairing = await boxClient.pairRequest(base);
      setPairingToken(pairing.pairing_token);
      setStage('confirm');
    } catch (err) {
      setError(errorKey(err));
    } finally {
      setBusy(false);
    }
  }, [address]);

  const handleConfirm = useCallback(async () => {
    const base = normalizeBoxBaseUrl(address);
    setBusy(true);
    setError(null);
    try {
      const next = await boxClient.pairExchange(base, pairingToken, typedCode.trim());
      saveBoxConfig(next);
      await refreshAccounts(next);
    } catch (err) {
      setError(errorKey(err));
    } finally {
      setBusy(false);
    }
  }, [address, pairingToken, typedCode, refreshAccounts]);

  const handleDisconnect = useCallback(() => {
    clearBoxConfig();
    setConfig(null);
    setSummaries([]);
    setPairingToken('');
    setTypedCode('');
    setStage('address');
    setError(null);
  }, []);

  return (
    <Modal open={open} onClose={onClose} title={t('petbox_box_title')} maxWidth={520}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
        {error ? (
          <div
            data-testid="box-connect-error"
            style={{
              padding: spacing.sm,
              borderRadius: borderRadius.card,
              border: `1px solid ${colors.border}`,
              color: colors.error,
              fontSize: 13,
            }}
          >
            {t(error, { defaultValue: t('petbox_box_err_box_unreachable') })}
          </div>
        ) : null}

        {stage === 'address' ? (
          <>
            <span style={{ fontSize: 13, color: colors.textSecondary }}>{t('petbox_box_desc')}</span>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 12, color: colors.textTertiary }}>
                {t('petbox_box_address_label')}
              </span>
              <input
                data-testid="box-address-input"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="192.168.137.1:49777"
                style={inputStyle}
              />
            </label>
            <div style={{ display: 'flex', gap: spacing.sm }}>
              <button
                type="button"
                data-testid="box-request-pairing"
                onClick={() => void handleRequest()}
                disabled={busy}
                style={{
                  padding: `8px ${spacing.md}px`,
                  borderRadius: borderRadius.ctrl,
                  border: 'none',
                  background: colors.primary,
                  color: colors.onPrimary ?? '#fff',
                  cursor: busy ? 'wait' : 'pointer',
                }}
              >
                {t('petbox_box_request')}
              </button>
              {config ? (
                <button
                  type="button"
                  onClick={handleDisconnect}
                  style={{
                    padding: `8px ${spacing.md}px`,
                    borderRadius: borderRadius.ctrl,
                    border: `1px solid ${colors.border}`,
                    background: 'transparent',
                    color: colors.textSecondary,
                    cursor: 'pointer',
                  }}
                >
                  {t('petbox_box_disconnect')}
                </button>
              ) : null}
            </div>
          </>
        ) : null}

        {stage === 'confirm' ? (
          <>
            <span style={{ fontSize: 13, color: colors.textSecondary }}>
              {t('petbox_box_confirm_hint')}
            </span>
            <input
              data-testid="box-confirm-input"
              value={typedCode}
              onChange={(event) => setTypedCode(event.target.value)}
              inputMode="numeric"
              maxLength={6}
              placeholder="000000"
              style={{ ...inputStyle, letterSpacing: 6, fontSize: 20, textAlign: 'center' }}
            />
            <button
              type="button"
              data-testid="box-confirm-pairing"
              onClick={() => void handleConfirm()}
              disabled={busy || typedCode.trim().length !== 6}
              style={{
                padding: `8px ${spacing.md}px`,
                borderRadius: borderRadius.ctrl,
                border: 'none',
                background: colors.primary,
                color: colors.onPrimary ?? '#fff',
                cursor: busy ? 'wait' : 'pointer',
                opacity: busy || typedCode.trim().length !== 6 ? 0.6 : 1,
              }}
            >
              {t('petbox_box_confirm')}
            </button>
          </>
        ) : null}

        {stage === 'accounts' ? (
          <>
            <span style={{ fontSize: 12, color: colors.textTertiary }}>
              {t('petbox_box_connected_to', { address: config?.baseUrl ?? '' })}
            </span>
            {summaries.length === 0 ? (
              <span style={{ fontSize: 13, color: colors.textSecondary }}>{t('petbox_box_empty')}</span>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
                {summaries.map((row) => (
                  <button
                    key={row.uid}
                    type="button"
                    data-testid={`box-account-${row.uid}`}
                    onClick={() => {
                      if (config) onConnected(config, row.uid);
                    }}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: `8px ${spacing.sm}px`,
                      borderRadius: borderRadius.card,
                      border: `1px solid ${colors.border}`,
                      background: colors.surface,
                      color: colors.text,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <span style={{ ...typography.titleSmall }}>{`UID ${row.uid}`}</span>
                    <span style={{ fontSize: 12, color: colors.textSecondary }}>
                      {t('petbox_box_pet_count', { n: row.pet_count })}
                    </span>
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={handleDisconnect}
              style={{
                alignSelf: 'flex-start',
                padding: `6px ${spacing.sm}px`,
                borderRadius: borderRadius.ctrl,
                border: `1px solid ${colors.border}`,
                background: 'transparent',
                color: colors.textTertiary,
                cursor: 'pointer',
                fontSize: 12,
              }}
            >
              {t('petbox_box_disconnect')}
            </button>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
