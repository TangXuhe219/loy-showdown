/**
 * 支持作者页（对齐 Android SupportAuthorScreen，Web 平台适配版）
 *
 * 结构（4 个区块）：
 * 1. 应用信息卡片：心形图标 + 应用名 + 开发者信息 + 感谢副标题
 * 2. 收款码：微信 / 支付宝两张卡（占位，收款码图片就绪后替换为 <img>）
 * 3. 推荐给好友：navigator.share + clipboard fallback
 * 4. 致谢：感谢文案卡片
 *
 * 2026-10-26：移除「好评支持」与「赞助开发」两区块——当前无法接入快捷支付接口，
 * 仅保留收款码供用户扫码支持；预设金额 / 自定义金额 / 支付按钮一并下线。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens）、L2-018（组件复用 + 令牌治理）
 */
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, useToast, borderRadius } from '@loyshowdown/shared-ui';

/** 收款码占位卡（对齐 Flutter support_author_page.dart _QrCodeCard：
 *  标题行「图标 + 标题」居中 → 180×180 占位框（二维码图标 + 占位文案）。
 *  收款码图片就绪后，把占位框替换为 <img> 即可，卡片结构不变。 */
function QrCodeCard({
  icon,
  iconColor,
  title,
  placeholder,
  testId,
}: {
  icon: string;
  iconColor: string;
  title: string;
  placeholder: string;
  testId: string;
}) {
  return (
    <HarmonyCard padding="20px 16px" style={{ textAlign: 'center', marginBottom: spacing.md }}>
      <div data-testid={testId}>
        {/* 标题行：品牌色图标 + 标题（居中） */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: spacing.sm }}>
          <span aria-hidden style={{ fontSize: 20, lineHeight: 1, color: iconColor }}>{icon}</span>
          <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{title}</span>
        </div>
        {/* 收款码占位框（180×180，虚线感由浅底 + 描边表达；对齐参考端 surfaceContainerHighest + outline） */}
        <div
          style={{
            width: 180,
            height: 180,
            margin: '20px auto 0',
            borderRadius: borderRadius.lg,
            background: colors.surfaceSecondary,
            border: `1px solid ${colors.border}`,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
          }}
        >
          <span aria-hidden style={{ fontSize: 48, lineHeight: 1, opacity: 0.4 }}>▦</span>
          <span style={{ ...typography.caption, color: colors.textTertiary, padding: `0 ${spacing.sm}px`, textAlign: 'center' }}>
            {placeholder}
          </span>
        </div>
      </div>
    </HarmonyCard>
  );
}

export default function SupportAuthorPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();

  /** 分享：优先 navigator.share，fallback 到剪贴板 */
  const handleShare = async () => {
    const text = t('support_share_intent_text');
    if (navigator.share) {
      try {
        await navigator.share({ text });
      } catch {
        // 用户取消分享不报错
      }
    } else {
      try {
        await navigator.clipboard.writeText(text);
        toast(t('support_share_arrow'), 'success');
      } catch {
        toast(t('support_share_arrow'), 'error');
      }
    }
  };

  return (
    <div style={{ padding: spacing.xl, maxWidth: 640, margin: '0 auto' }}>
      {/* 顶部导航栏：返回 + 标题 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, marginBottom: spacing.xl }}>
        <button
          onClick={() => navigate(-1)}
          style={{
            background: 'none',
            border: 'none',
            fontSize: 20,
            cursor: 'pointer',
            padding: spacing.xs,
            color: colors.text,
          }}
          aria-label="back"
        >
          ←
        </button>
        <h1 style={{ ...typography.h2, color: colors.text, margin: 0 }}>{t('support_title')}</h1>
      </div>

      {/* Section 1: 应用信息卡片 */}
      <HarmonyCard style={{ marginBottom: spacing.xl, textAlign: 'center' }} padding="20px 16px">
        <div style={{ fontSize: 38, marginBottom: spacing.sm }}>💖</div>
        <div style={{ ...typography.h3, color: colors.text, marginBottom: spacing.xs }}>
          {t('support_app_name')}
        </div>
        <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: spacing.xs }}>
          {t('support_developer_info')}
        </div>
        <div style={{ ...typography.bodySmall, color: colors.textTertiary }}>
          {t('support_thanks_subtitle')}
        </div>
      </HarmonyCard>

      {/* Section 2: 收款码（对齐 Flutter support_author_page.dart:35-50 微信/支付宝两张占位卡） */}
      <div style={{ marginBottom: spacing.xl }}>
        <div style={{ ...typography.caption, color: colors.textTertiary, marginBottom: spacing.xs }}>
          {t('support_qr_title')}
        </div>
        <QrCodeCard
          icon="💬"
          iconColor="#07C160"
          title={t('support_qr_wechat')}
          placeholder={t('support_qr_wechat_placeholder')}
          testId="support_qr_wechat"
        />
        <QrCodeCard
          icon="👛"
          iconColor="#1677FF"
          title={t('support_qr_alipay')}
          placeholder={t('support_qr_alipay_placeholder')}
          testId="support_qr_alipay"
        />
      </div>

      {/* Section 3: 推荐给好友 */}
      <div style={{ marginBottom: spacing.xl }}>
        <div style={{ ...typography.caption, color: colors.textTertiary, marginBottom: spacing.xs }}>
          {t('support_share_title')}
        </div>
        <HarmonyCard onClick={handleShare} padding="14px 16px">
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
            <span style={{ fontSize: 20, flexShrink: 0 }}>📤</span>
            <span style={{ flex: 1 }}>
              <span style={{ display: 'block', ...typography.body, fontWeight: 500, color: colors.text }}>
                {t('support_share_heading')}
              </span>
              <span style={{ display: 'block', ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>
                {t('support_share_desc')}
              </span>
            </span>
            <span style={{ color: colors.primary, ...typography.bodySmall, fontWeight: 600, flexShrink: 0 }}>
              {t('support_share_arrow')} →
            </span>
          </div>
        </HarmonyCard>
      </div>

      {/* Section 4: 致谢 */}
      <HarmonyCard
        variant="standard"
        padding="20px 16px"
        style={{ textAlign: 'center', marginBottom: spacing.xl }}
      >
        <div style={{ ...typography.h3, color: colors.primary, marginBottom: spacing.sm }}>
          {t('support_thanks_title')}
        </div>
        <div style={{ ...typography.bodySmall, color: colors.textSecondary, lineHeight: 1.6, whiteSpace: 'pre-line' }}>
          {t('support_thanks_desc')}
        </div>
      </HarmonyCard>
    </div>
  );
}
