/**
 * 支持作者页（对齐 Android SupportAuthorScreen，Web 平台适配版）
 *
 * 结构（4 个区块）：
 * 1. 应用信息卡片：心形图标 + 应用名 + 开发者信息 + 感谢副标题
 * 2. 支持方式（按宿主分流，2026-12-26）：
 *    - 浏览器（Web 站点）：微信 / 支付宝两张**真实收款码**图（扫码即付）
 *    - 桌面壳（Tauri）：一张「网页版捐赠页」链接卡，点开系统浏览器跳
 *      `https://loyshowdown.com/app/support-author`（收款码只维护在网页一处）
 * 3. 推荐给好友：navigator.share + clipboard fallback
 * 4. 致谢：感谢文案卡片
 *
 * 2026-10-26：移除「好评支持」与「赞助开发」两区块——当前无法接入快捷支付接口，
 * 仅保留收款码供用户扫码支持；预设金额 / 自定义金额 / 支付按钮一并下线。
 * 2026-10-26 时收款码为占位框；2026-12-26 收款码图片就绪（浏览器态渲染真图），
 * 桌面壳按用户口径改为只放网页捐赠页链接（收款码单点维护在 Web 站点）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens、URL 取配置常量）、L2-018（组件复用 + 令牌治理）
 */
import { Heart } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { isDesktopRuntime } from '../api/logUpload';
import { assetUrl } from '../utils/assetPath';
import { buildShareUrl } from '../utils/shareUrl';
import WishBottle from '../components/support/WishBottle';

/** 收款码图（web-app public/assets/images/support/，桌面壳构建时随 public/assets 镜像进 dist）。 */
const ALIPAY_QR_SRC = '/assets/images/support/alipay_qr.jpg';
const WECHAT_QR_SRC = '/assets/images/support/wechat_pay_qr.jpg';

/** 收款码卡（对齐 Flutter support_author_page.dart _QrCodeCard：
 *  标题行「图标 + 标题」居中 → 真实收款码图（宽度自适应、最大 300px，保证可扫）。 */
function QrCodeCard({
  icon,
  iconColor,
  title,
  src,
  testId,
}: {
  icon: string;
  iconColor: string;
  title: string;
  src: string;
  testId: string;
}) {
  const resolved = assetUrl(src);
  if (!resolved) return null;
  return (
    <HarmonyCard padding="20px 16px" style={{ textAlign: 'center', marginBottom: spacing.md }}>
      <div data-testid={testId}>
        {/* 标题行：品牌色图标 + 标题（居中） */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: spacing.sm }}>
          <span aria-hidden style={{ fontSize: 20, lineHeight: 1, color: iconColor }}>{icon}</span>
          <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{title}</span>
        </div>
        {/* 收款码真图（原 180×180 占位框已按 2026-12-26 口径替换） */}
        <img
          src={resolved}
          alt={title}
          style={{
            display: 'block',
            width: '100%',
            maxWidth: 300,
            margin: '20px auto 0',
            borderRadius: borderRadius.lg,
          }}
        />
      </div>
    </HarmonyCard>
  );
}

/** 桌面壳用的「网页版捐赠页」链接卡：点击在系统浏览器打开 Web 捐赠页（收款码在那边）。 */
function WebDonationLinkCard({ url, heading, desc, openLabel }: {
  url: string;
  heading: string;
  desc: string;
  openLabel: string;
}) {
  return (
    <HarmonyCard padding="14px 16px" style={{ marginBottom: spacing.md }}>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="support_web_donation_link"
        style={{ display: 'flex', alignItems: 'center', gap: spacing.md, textDecoration: 'none' }}
      >
        <Heart aria-hidden size={20} style={{ color: colors.primary, flexShrink: 0 }} />
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: 'block', ...typography.body, fontWeight: 500, color: colors.text }}>
            {heading}
          </span>
          <span style={{ display: 'block', ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>
            {desc}
          </span>
          {/* URL 原样展示：用户可复制 / 手动打开（桌面壳内万一外链被拦也有退路） */}
          <span
            style={{
              display: 'block',
              ...typography.caption,
              color: colors.textTertiary,
              marginTop: 4,
              wordBreak: 'break-all',
            }}
          >
            {url}
          </span>
        </span>
        <span style={{ color: colors.primary, ...typography.bodySmall, fontWeight: 600, flexShrink: 0 }}>
          {openLabel} →
        </span>
      </a>
    </HarmonyCard>
  );
}

export default function SupportAuthorPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const isDesktop = isDesktopRuntime();
  const donationUrl = buildShareUrl('/support-author');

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

      {/* Section 2: 支持方式（浏览器 = 收款码真图；桌面壳 = 网页捐赠页链接） */}
      <div style={{ marginBottom: spacing.xl }}>
        <div style={{ ...typography.caption, color: colors.textTertiary, marginBottom: spacing.xs }}>
          {isDesktop ? t('support_web_donation_title') : t('support_qr_title')}
        </div>
        {isDesktop ? (
          <WebDonationLinkCard
            url={donationUrl}
            heading={t('support_web_donation_heading')}
            desc={t('support_web_donation_desc')}
            openLabel={t('support_web_donation_open')}
          />
        ) : (
          <>
            <QrCodeCard
              icon="💬"
              iconColor="#07C160"
              title={t('support_qr_wechat')}
              src={WECHAT_QR_SRC}
              testId="support_qr_wechat"
            />
            <QrCodeCard
              icon="👛"
              iconColor="#1677FF"
              title={t('support_qr_alipay')}
              src={ALIPAY_QR_SRC}
              testId="support_qr_alipay"
            />
          </>
        )}
      </div>

      {/* Section 2.5: 点亮许愿瓶（ADR-566：情绪化计数 + 登记入口 + 署名墙） */}
      <WishBottle />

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
