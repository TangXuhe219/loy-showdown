/**
 * 隐私政策正文（共享组件：/privacy 页面 + 政策更新重同意门共用）
 *
 * 2026-12-25 政策 v2：12 节（第 12 节=对局决策数据/AI 建议补全/轻量反馈）；
 * 全文消费 legal_privacy_web_title_/body_1..12，禁止摘要替代全文（用户口径）。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/L1-008（令牌消费）、L1-016（页面/门共享同一正文）
 */
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography } from '@loyshowdown/shared-ui';

export const PRIVACY_POLICY_SECTION_COUNT = 12;

export default function PrivacyPolicyBody({
  maxHeight,
  testIdPrefix = 'privacy_section',
}: {
  /** 传入时正文区可滚动（重同意弹窗用）；不传则随页面展开 */
  maxHeight?: number | string;
  testIdPrefix?: string;
}) {
  const { t } = useTranslation();
  const sections = Array.from({ length: PRIVACY_POLICY_SECTION_COUNT }, (_, i) => i + 1);
  return (
    <div
      style={
        maxHeight !== undefined
          ? { maxHeight, overflowY: 'auto', paddingRight: spacing.xs }
          : undefined
      }
    >
      {sections.map((n) => (
        <div key={n} data-testid={`${testIdPrefix}_${n}`} style={{ marginBottom: spacing.lg }}>
          <h2 style={{ ...typography.h3, color: colors.text, marginBottom: spacing.sm }}>
            {t(`legal_privacy_web_title_${n}`)}
          </h2>
          <p
            style={{
              ...typography.body,
              color: colors.textSecondary,
              lineHeight: 1.8,
              whiteSpace: 'pre-line',
            }}
          >
            {t(`legal_privacy_web_body_${n}`)}
          </p>
        </div>
      ))}
    </div>
  );
}
