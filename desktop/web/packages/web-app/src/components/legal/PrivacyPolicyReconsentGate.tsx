/**
 * 隐私政策更新重同意门（2026-12-25 政策 v2）
 *
 * 流程（用户口径）：
 * 1. 已登录且服务端已同意，但本地记录的 policyVersion 落后（或旧缓存无版本）⇒ 全屏展示
 *    **更新后的隐私政策全文（12 节，不给摘要）**，必须重新同意或撤回同意；
 * 2. 同意后紧接一步引导确认要开启的相关功能（默认：自动生成对局总结=开、上传对局记录=开、
 *    赛后补全 AI 建议=关），确认后生效；
 * 3. 撤回同意：调用现有隐私同意撤回接口（停止上传），关闭门（不强制再次弹）。
 *
 * 未同意前不自动开启新功能/不上传新数据；政策版本常量见 privacyConsentStore。
 * ✅ 符合 L1-003（仅 UI 编排）、L1-005（经 API/store）、L1-014（状态提升全局）
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import { useAuthStore } from '../../stores/authStore';
import { usePrivacyConsentStore } from '../../stores/privacyConsentStore';
import { useBattleSettingsStore } from '../../stores/battleSettingsStore';
import { settingsApi } from '../../api/settings';
import PrivacyPolicyBody from './PrivacyPolicyBody';

type Step = 'policy' | 'features';

function ToggleLine({
  title,
  desc,
  checked,
  onChange,
  testId,
}: {
  title: string;
  desc: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  testId: string;
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: spacing.md,
        padding: `${spacing.md}px 0`,
        borderBottom: `1px solid ${colors.border}`,
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{title}</div>
        <div style={{ ...typography.caption, color: colors.textSecondary, marginTop: spacing.xs, lineHeight: 1.55 }}>
          {desc}
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        data-testid={testId}
        onClick={() => onChange(!checked)}
        style={{
          width: 42,
          height: 24,
          flexShrink: 0,
          marginTop: 2,
          borderRadius: 999,
          border: 'none',
          cursor: 'pointer',
          background: checked ? colors.primary : colors.borderStrong,
          position: 'relative',
          transition: 'background 0.15s ease',
        }}
      >
        <span
          style={{
            position: 'absolute',
            top: 3,
            left: checked ? 21 : 3,
            width: 18,
            height: 18,
            borderRadius: '50%',
            background: colors.surface,
            boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
            transition: 'left 0.15s ease',
          }}
        />
      </button>
    </div>
  );
}

export default function PrivacyPolicyReconsentGate() {
  const { t } = useTranslation();
  const account = useAuthStore((s) => s.account);
  const { loaded, consented, needsReconsent, fetchConsent, setConsent } = usePrivacyConsentStore();
  const [step, setStep] = useState<Step>('policy');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [enableAutoSummary, setEnableAutoSummary] = useState(true);
  const [enableUploadRecords, setEnableUploadRecords] = useState(true);
  const [enableBackfill, setEnableBackfill] = useState(false);

  useEffect(() => {
    if (account) void fetchConsent();
  }, [account?.id, fetchConsent]);

  // 进入功能引导步时拉取上传总开关当前值做预填（服务端账号级；失败保持门默认）
  useEffect(() => {
    if (step !== 'features' || !account) return;
    let cancelled = false;
    settingsApi
      .getBattleSummaryUpload()
      .then((r) => {
        if (!cancelled) setEnableUploadRecords(r.opt_in);
      })
      .catch(() => {
        /* 离线/未登录：保持默认，确认时以服务端为准（失败即提示） */
      });
    return () => {
      cancelled = true;
    };
  }, [step, account?.id]);

  useEffect(() => {
    // 注意：同意后 needsReconsent 立即变 false，但此时仍需停留在 features 步引导开启功能；
    // 仅在退出登录/未同意时复位。
    if (!account || !loaded || !consented) {
      if (step !== 'policy') setStep('policy');
      setError(null);
    }
  }, [account, loaded, consented, step]);

  const handleAgree = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await setConsent(true);
      // ADR-568：进入功能引导前按当前账号/本端持久化值预填（开关已账号级，
      // 硬编码默认会覆盖用户在别处的既有选择）。init 幂等：从 localStorage 重读，
      // 云端 boot 同步已应用的值也在同一份镜像里。
      useBattleSettingsStore.getState().init();
      const settings = useBattleSettingsStore.getState();
      setEnableAutoSummary(settings.autoBattleSummary);
      setEnableBackfill(settings.backfillAiAdvice);
      setStep('features');
    } catch {
      setError(t('privacy_reconsent_error'));
    } finally {
      setBusy(false);
    }
  }, [busy, setConsent, t]);

  const handleWithdraw = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await setConsent(false);
    } catch {
      setError(t('privacy_reconsent_error'));
    } finally {
      setBusy(false);
    }
  }, [busy, setConsent, t]);

  const handleConfirmFeatures = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const settings = useBattleSettingsStore.getState();
      settings.setAutoBattleSummary(enableAutoSummary);
      settings.setBackfillAiAdvice(enableBackfill);
      await settingsApi.updateBattleSummaryUpload(enableUploadRecords);
      setStep('policy');
    } catch {
      setError(t('privacy_reconsent_error'));
    } finally {
      setBusy(false);
    }
  }, [busy, enableAutoSummary, enableBackfill, enableUploadRecords, t]);

  if (!account || !loaded || !consented || (!needsReconsent && step !== 'features')) return null;

  return (
    <div
      data-testid="privacy_reconsent_gate"
      role="dialog"
      aria-modal="true"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1400,
        background: 'rgba(0,0,0,0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: spacing.lg,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: step === 'policy' ? 760 : 440,
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          background: colors.surface,
          borderRadius: borderRadius.xl,
          boxShadow: '0 12px 36px rgba(0,0,0,0.22)',
          padding: spacing.xl,
        }}
      >
        {step === 'policy' ? (
          <>
            <h2 style={{ ...typography.h3, color: colors.text, margin: 0 }}>{t('privacy_reconsent_title')}</h2>
            <div data-testid="privacy_reconsent_meta" style={{ ...typography.caption, color: colors.textTertiary, marginTop: spacing.xs, marginBottom: spacing.md }}>
              {t('privacy_reconsent_meta')}
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
              <PrivacyPolicyBody maxHeight="calc(90vh - 240px)" testIdPrefix="privacy_reconsent_section" />
            </div>
            {error && (
              <div data-testid="privacy_reconsent_error" style={{ ...typography.caption, color: colors.error, marginTop: spacing.sm }}>
                {error}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.md, flexWrap: 'wrap' }}>
              <button
                type="button"
                data-testid="privacy_reconsent_withdraw"
                onClick={() => void handleWithdraw()}
                disabled={busy}
                style={{
                  padding: '8px 16px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${colors.borderStrong}`,
                  background: colors.surface,
                  color: colors.textSecondary,
                  ...typography.bodySmall,
                  cursor: busy ? 'default' : 'pointer',
                  opacity: busy ? 0.6 : 1,
                }}
              >
                {t('privacy_reconsent_withdraw')}
              </button>
              <button
                type="button"
                data-testid="privacy_reconsent_agree"
                onClick={() => void handleAgree()}
                disabled={busy}
                style={{
                  padding: '8px 16px',
                  borderRadius: borderRadius.round,
                  border: 'none',
                  background: colors.primary,
                  color: colors.onPrimary,
                  ...typography.bodySmall,
                  fontWeight: 600,
                  cursor: busy ? 'default' : 'pointer',
                  opacity: busy ? 0.6 : 1,
                }}
              >
                {t('privacy_reconsent_agree')}
              </button>
            </div>
          </>
        ) : (
          <>
            <h2 data-testid="privacy_reconsent_features_title" style={{ ...typography.h3, color: colors.text, margin: 0 }}>
              {t('privacy_reconsent_features_title')}
            </h2>
            <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginTop: spacing.xs, marginBottom: spacing.sm }}>
              {t('privacy_reconsent_features_desc')}
            </div>
            <ToggleLine
              testId="privacy_feature_auto_summary"
              title={t('settings_auto_battle_summary')}
              desc={t('settings_auto_battle_summary_desc')}
              checked={enableAutoSummary}
              onChange={setEnableAutoSummary}
            />
            <ToggleLine
              testId="privacy_feature_upload_records"
              title={t('settings_summary_upload_consent')}
              desc={t('settings_summary_upload_consent_desc')}
              checked={enableUploadRecords}
              onChange={setEnableUploadRecords}
            />
            <ToggleLine
              testId="privacy_feature_backfill"
              title={t('settings_after_battle_backfill')}
              desc={t('settings_after_battle_backfill_desc')}
              checked={enableBackfill}
              onChange={setEnableBackfill}
            />
            {error && (
              <div data-testid="privacy_reconsent_error" style={{ ...typography.caption, color: colors.error, marginTop: spacing.sm }}>
                {error}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: spacing.lg }}>
              <button
                type="button"
                data-testid="privacy_reconsent_features_confirm"
                onClick={() => void handleConfirmFeatures()}
                disabled={busy}
                style={{
                  padding: '8px 18px',
                  borderRadius: borderRadius.round,
                  border: 'none',
                  background: colors.primary,
                  color: colors.onPrimary,
                  ...typography.bodySmall,
                  fontWeight: 600,
                  cursor: busy ? 'default' : 'pointer',
                  opacity: busy ? 0.6 : 1,
                }}
              >
                {t('privacy_reconsent_features_confirm')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
