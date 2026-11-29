/**
 * 用户协议文档页（migration035 法务同意留痕配套）
 * 纯文档查看。用户协议为合同性质，不提供「同意撤回」开关——「同意用户协议和隐私政策」仅随注册勾选落时间戳；
 * 与之相对，「个人信息处理同意」见 /privacy 隐私政策（该页含有同意/撤回动作）
 * 入口：注册页《用户协议》勾选链接
 * 正文消费 legal_user_agreement_title_/body_1..10 键（对应权威文档 temp_references/docs/服务协议.md，
 * 适用范围覆盖网页版），替换旧【待补充】占位简版
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens）、L1-014（状态在全局容器） */
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { colors, spacing, typography } from '@loyshowdown/shared-ui';

/** 协议章节数（legal_user_agreement_title_/body_1..10，对齐服务协议.md 十章结构） */
const AGREEMENT_SECTION_COUNT = 10;

export default function UserAgreementPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  return (
    <div style={{ padding: spacing.xl, maxWidth: 720, margin: '0 auto' }}>
      <button
        data-testid="user_agreement_back"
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
      <h1 data-testid="user_agreement_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>
        {t('legal_default_user_agreement_title')}
      </h1>

      {Array.from({ length: AGREEMENT_SECTION_COUNT }, (_, i) => i + 1).map((n) => (
        <div key={n} style={{ marginBottom: spacing.lg }}>
          <h2 style={{ ...typography.h3, color: colors.text, marginBottom: spacing.sm }}>{t(`legal_user_agreement_title_${n}`)}</h2>
          <p style={{ ...typography.body, color: colors.textSecondary, lineHeight: 1.8, whiteSpace: 'pre-line' }}>{t(`legal_user_agreement_body_${n}`)}</p>
        </div>
      ))}
    </div>
  );
}
