/**
 * 隐私政策文档页（ADR-027）
 * 政策正文 + 登录态下的「同意 / 撤回」操作（无显式开关，同意动作随政策文档本身）：
 * - 同意：POST /settings/privacy-consent（users.privacy_consent_at 记录同意时间）
 * - 撤回：请求服务端置空同意时间，此后 /analytics/upload 与 analytics/turns 返回 403
 *
 * 入口：设置页「隐私设置」、注册页《隐私政策》勾选链接
 * 正文消费 legal_privacy_web_title_/body_1..7 键（对应权威文档 temp_references/docs/隐私政策_Web版.md，
 * Web 版不含 App 版的屏幕捕获/OCR/样本贡献条款——legal_privacy_* 31 键为 App 版正文留作他处消费）；
 * 标题一旧文案「一、我们是否接收新增粉丝通知」系合并残留，按权威文档修正为「一、我们是谁」
 * ✅ 符合 L1-003（UI 仅渲染）、L1-014（状态经 privacyConsentStore）、L1-005（经 API 层）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import { useAuthStore } from '../stores/authStore';
import { usePrivacyConsentStore } from '../stores/privacyConsentStore';

/** 政策章节数（legal_privacy_web_title_/body_1..11；第 8 节 = ADR-089 云同步阵容训练贡献条款，第 9 节 = ADR-135 对手行为画像条款，第 10 节 = Beta 对局账本条款，第 11 节 = ADR-493 对局总结/可选训练贡献/公开分享条款） */
const POLICY_SECTION_COUNT = 11;

export default function PrivacyPolicyPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  const { loaded, consented, fetchConsent, setConsent } = usePrivacyConsentStore();
  const [updating, setUpdating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // 进入文档页时同步服务端同意状态（登录态；未登录读本地缓存兜底）
  useEffect(() => {
    void fetchConsent();
  }, [fetchConsent]);

  const showNotice = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 2500);
  };

  const handleConsent = async (v: boolean) => {
    setUpdating(true);
    try {
      await setConsent(v);
      showNotice(v ? t('privacy_agree_success') : t('privacy_revoke_success'));
    } catch {
      showNotice(t('privacy_agree_fail'));
    } finally {
      setUpdating(false);
    }
  };

  return (
    <div style={{ padding: spacing.xl, maxWidth: 720, margin: '0 auto' }}>
      <button
        data-testid="privacy_back"
        onClick={() => navigate(-1)}
        style={{
          background: 'none',
          border: 'none',
          color: colors.primary,
          cursor: 'pointer',
          fontSize: 13,
          padding: 0,
          marginBottom: spacing.md,
        }}
      >
        {t('back')}
      </button>
      <h1 data-testid="privacy_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>
        {t('privacy_dialog_title')}
      </h1>

      {Array.from({ length: POLICY_SECTION_COUNT }, (_, i) => i + 1).map((n) => (
        <div key={n} style={{ marginBottom: spacing.lg }}>
          <h2 style={{ ...typography.h3, color: colors.text, marginBottom: spacing.sm }}>{t(`legal_privacy_web_title_${n}`)}</h2>
          <p style={{ ...typography.body, color: colors.textSecondary, lineHeight: 1.8, whiteSpace: 'pre-line' }}>{t(`legal_privacy_web_body_${n}`)}</p>
        </div>
      ))}

      {/* ADR-027：同 / 撤回（仅登录；无显式开关，动作随文档页*/}
      {account && (
        <div
          style={{
            background: colors.surface,
            borderRadius: borderRadius.xl,
            border: `1px solid ${colors.border}`,
            padding: spacing.lg,
            marginTop: spacing.xl,
          }}
        >
          <div style={{ ...typography.body, fontWeight: 500, color: colors.text, marginBottom: spacing.sm }}>
            {t('legal_privacy_web_consent_title')}
          </div>
          <div style={{ ...typography.caption, color: colors.textSecondary, marginBottom: spacing.lg }}>
            {!loaded
              ? t('legal_privacy_web_status_syncing')
              : consented
                ? t('legal_privacy_web_status_consented')
                : t('legal_privacy_web_status_not_consented')}
          </div>
          {consented ? (
            <button
              data-testid="privacy_withdraw"
              onClick={() => handleConsent(false)}
              disabled={updating}
              style={{
                padding: '10px 20px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.error,
                color: '#FFFFFF',
                fontSize: 14,
                fontWeight: 600,
                cursor: updating ? 'default' : 'pointer',
                opacity: updating ? 0.6 : 1,
              }}
            >
              {updating ? t('legal_privacy_web_processing') : t('privacy_revoke')}
            </button>
          ) : (
            <button
              data-testid="privacy_consent"
              onClick={() => handleConsent(true)}
              disabled={updating || !loaded}
              style={{
                padding: '10px 20px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.primary,
                color: '#FFFFFF',
                fontSize: 14,
                fontWeight: 600,
                cursor: updating || !loaded ? 'default' : 'pointer',
                opacity: updating || !loaded ? 0.6 : 1,
              }}
            >
              {updating ? t('legal_privacy_web_processing') : t('privacy_agree')}
            </button>
          )}
        </div>
      )}

      {notice && (
        <div
          style={{
            position: 'fixed',
            bottom: 24,
            left: '50%',
            transform: 'translateX(-50%)',
            background: colors.text,
            color: colors.surface,
            padding: '10px 20px',
            borderRadius: borderRadius.round,
            fontSize: 13,
            zIndex: 300,
          }}
        >
          {notice}
        </div>
      )}
    </div>
  );
}
