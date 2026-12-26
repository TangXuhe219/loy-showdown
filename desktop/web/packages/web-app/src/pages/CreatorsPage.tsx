/**
 * 开发者与创作者门户页（ADR-563；公开路由 /creators，无需登录可浏览宣传区）。
 *
 * 实际实现效果：
 * - 开发者区块（与创作者完全独立，2026-12-26 用户口径）：开源协作理念 + GitHub 仓库
 *   外链（externalLinks 单源）；开发者合作 = 协作者私聊站长授号（不做自动验证，ADR-563 D4）
 * - 创作者区块（数据 API + 申请）：数据 API 区分层呈现（页面常量可扩展——后续新数据面
 *   加条目即可）：匿名可用（图鉴 / 聚合统计 / 积分榜 / 羁绊排行前 10）与免费 key 解锁
 *   （羁绊热度全量 / 飙升反向榜 / 跨期历史 / 使用率对位阵容投影）；尾部未开放数据
 *   悬念区（吸引创作者：首批权益 + 开放时第一时间通知）
 * - 申请表单（创作者侧）：称呼/联系方式/创作平台 + 平台主页链接（必填，B站/抖音等
 *   内容平台——创作者不是开发者、不用 GitHub）/用途/条款勾选必填；已提交显示状态卡
 *
 * 设计决策：
 * - 布局对齐 AboutPage（SectionTitle 分组 + 卡片行）；文案走 i18n（creators_* 前缀）
 * - 密钥交付 = 管理员审批后私聊转交（明文不经本页展示，ADR-563 D2）
 *
 * ✅ 符合 L1-003（UI 仅渲染，数据经 api/creatorKey 收口）、L1-007/008（tokens）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Braces,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  KeyRound,
  Send,
  Sparkles,
} from 'lucide-react';
import {
  borderRadius,
  Button,
  colors,
  SectionTitle,
  spacing,
  typography,
  useToast,
} from '@loyshowdown/shared-ui';
import {
  applyCreatorKey,
  getMyCreatorKeyApplication,
  type CreatorKeyApplication,
} from '../api/creatorKey';
import { useAuthStore } from '../stores/authStore';
import { GITHUB_REPO_URL } from '../config/externalLinks';

const PURPOSE_MAX = 1000;
const FIELD_MAX = 200;
const PLATFORM_URL_MAX = 256;

/** 创作平台选项（值=提交给服务端的标识；显示名走 i18n。新平台在此追加即可）。 */
const PLATFORM_OPTIONS = ['bilibili', 'douyin', 'xiaohongshu', 'kuaishou', 'weibo', 'other'] as const;

function isHttpUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return lower.startsWith('http://') || lower.startsWith('https://');
}

/** 匿名可用的公开数据端点（宣传清单；后续新数据面在此追加）。 */
const OPEN_DATA_ITEMS: Array<{ key: string }> = [
  { key: 'pokedex' },
  { key: 'analytics' },
  { key: 'leaderboard' },
  { key: 'game_rank_preview' },
];

/** 免费 key 解锁的端点（ADR-396/397/398 口径）。 */
const KEYED_DATA_ITEMS: Array<{ key: string }> = [
  { key: 'heat_full' },
  { key: 'momentum' },
  { key: 'history' },
  { key: 'usage' },
];

function statusColor(status: string): string {
  switch (status) {
    case 'approved':
      return colors.success;
    case 'rejected':
      return colors.error;
    case 'revoked':
      return colors.textTertiary;
    default:
      return colors.warning ?? colors.primary;
  }
}

export default function CreatorsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const account = useAuthStore((s) => s.account);

  const [application, setApplication] = useState<CreatorKeyApplication | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [purpose, setPurpose] = useState('');
  const [platform, setPlatform] = useState<string>('bilibili');
  const [platformUrl, setPlatformUrl] = useState('');
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!account) {
      setApplication(null);
      setLoaded(true);
      return;
    }
    let alive = true;
    void getMyCreatorKeyApplication()
      .then((res) => {
        if (alive) setApplication(res.application);
      })
      .catch(() => {
        // 拉取失败不阻塞页面：宣传区照常可看，申请区显示可重试的空态。
        if (alive) setApplication(null);
      })
      .finally(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, [account]);

  async function submit() {
    if (!name.trim() || !contact.trim() || !purpose.trim()) {
      toast(t('creators_form_missing'), 'error');
      return;
    }
    if (!platformUrl.trim()) {
      toast(t('creators_form_platform_missing'), 'error');
      return;
    }
    if (!isHttpUrl(platformUrl.trim())) {
      toast(t('creators_form_url_invalid'), 'error');
      return;
    }
    if (!consent) {
      toast(t('creators_consent_required'), 'error');
      return;
    }
    if (
      purpose.length > PURPOSE_MAX ||
      name.length > FIELD_MAX ||
      contact.length > FIELD_MAX ||
      platformUrl.length > PLATFORM_URL_MAX
    ) {
      toast(t('creators_form_too_long'), 'error');
      return;
    }
    setSubmitting(true);
    try {
      const res = await applyCreatorKey({
        name: name.trim(),
        contact: contact.trim(),
        purpose: purpose.trim(),
        platform,
        platform_url: platformUrl.trim(),
        consent: true,
      });
      setApplication(res.application);
      toast(t('creators_apply_submitted'), 'success');
    } catch (error) {
      const data = (
        error as {
          response?: { data?: { message?: string; application?: CreatorKeyApplication } };
        }
      )?.response?.data;
      if (data?.application) {
        // 409：已有进行中的申请——直接展示现状。
        setApplication(data.application);
        toast(data.message ?? t('creators_apply_duplicate'), 'info');
      } else {
        toast(data?.message ?? t('creators_apply_failed'), 'error');
      }
    } finally {
      setSubmitting(false);
    }
  }

  /** 是否展示申请表单（无申请 / 被驳回 / 被收回 → 可（重新）提交）。 */
  const canSubmit =
    application === null ||
    application.status === 'rejected' ||
    application.status === 'revoked';

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: `${spacing.sm} ${spacing.md}`,
    borderRadius: borderRadius.md,
    border: `1px solid ${colors.border}`,
    background: colors.surface,
    ...typography.body,
    color: colors.text,
    outline: 'none',
  };

  return (
    <div style={{ maxWidth: 720, margin: '0 auto', padding: spacing.lg, paddingBottom: 48 }}>
      <h1 style={{ ...typography.h2, color: colors.text, marginBottom: spacing.xs }}>
        {t('creators_title')}
      </h1>
      <p style={{ ...typography.body, color: colors.textSecondary, marginBottom: spacing.lg }}>
        {t('creators_subtitle')}
      </p>

      {/* ── 开发者合作 ── */}
      <SectionTitle title={t('creators_group_dev')} />
      <div
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          padding: spacing.lg,
          marginBottom: spacing.sm,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm }}>
          <Sparkles size={18} style={{ color: colors.primary }} />
          <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>
            {t('creators_dev_title')}
          </span>
        </div>
        <p style={{ ...typography.body, color: colors.textSecondary, lineHeight: 1.7, margin: 0 }}>
          {t('creators_dev_desc')}
        </p>
        <div style={{ display: 'flex', gap: spacing.md, marginTop: spacing.md, flexWrap: 'wrap' }}>
          <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'none' }}>
            <Button variant="primary" size="sm" icon={<Braces size={15} />} trailingIcon={<ExternalLink size={13} />}>
              {t('creators_github_repo')}
            </Button>
          </a>
        </div>
        <p style={{ ...typography.caption, color: colors.textTertiary, marginTop: spacing.md, marginBottom: 0 }}>
          {t('creators_dev_note')}
        </p>
      </div>

      {/* ── 创作者数据 API ── */}
      <SectionTitle title={t('creators_group_api')} />
      <div
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          padding: spacing.lg,
        }}
      >
        <p style={{ ...typography.body, color: colors.textSecondary, marginTop: 0 }}>
          {t('creators_api_desc')}
        </p>

        <div style={{ ...typography.body, fontWeight: 600, color: colors.text, margin: `${spacing.md} 0 ${spacing.sm}` }}>
          {t('creators_api_open_title')}
        </div>
        {OPEN_DATA_ITEMS.map((item) => (
          <div key={item.key} style={{ display: 'flex', gap: spacing.sm, alignItems: 'flex-start', marginBottom: 6 }}>
            <CheckCircle2 size={15} style={{ color: colors.success, flexShrink: 0, marginTop: 3 }} />
            <span style={{ ...typography.body, color: colors.textSecondary }}>{t(`creators_api_open_${item.key}`)}</span>
          </div>
        ))}

        <div style={{ ...typography.body, fontWeight: 600, color: colors.text, margin: `${spacing.md} 0 ${spacing.sm}` }}>
          {t('creators_api_keyed_title')}
        </div>
        {KEYED_DATA_ITEMS.map((item) => (
          <div key={item.key} style={{ display: 'flex', gap: spacing.sm, alignItems: 'flex-start', marginBottom: 6 }}>
            <KeyRound size={15} style={{ color: colors.primary, flexShrink: 0, marginTop: 3 }} />
            <span style={{ ...typography.body, color: colors.textSecondary }}>{t(`creators_api_keyed_${item.key}`)}</span>
          </div>
        ))}

        <div
          style={{
            marginTop: spacing.md,
            padding: spacing.md,
            borderRadius: borderRadius.md,
            background: colors.surfaceSecondary ?? colors.surface,
            border: `1px dashed ${colors.border}`,
          }}
        >
          <div style={{ display: 'flex', gap: spacing.sm, alignItems: 'flex-start' }}>
            <BarChart3 size={15} style={{ color: colors.primary, flexShrink: 0, marginTop: 3 }} />
            <span style={{ ...typography.caption, color: colors.textSecondary, lineHeight: 1.7 }}>
              {t('creators_api_terms')}
            </span>
          </div>
        </div>

        {/* 未开放数据悬念区（吸引创作者：首批权益 + 开放时第一时间通知） */}
        <div
          style={{
            marginTop: spacing.md,
            padding: spacing.md,
            borderRadius: borderRadius.md,
            background: colors.surfaceSecondary ?? colors.surface,
            border: `1px solid ${colors.border}`,
          }}
        >
          <div style={{ display: 'flex', gap: spacing.sm, alignItems: 'center', marginBottom: spacing.xs }}>
            <Sparkles size={15} style={{ color: colors.primary }} />
            <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>
              {t('creators_api_more_title')}
            </span>
          </div>
          <p style={{ ...typography.caption, color: colors.textSecondary, lineHeight: 1.7, margin: 0 }}>
            {t('creators_api_more_body')}
          </p>
          <p style={{ ...typography.caption, color: colors.primary, lineHeight: 1.7, margin: `${spacing.xs} 0 0` }}>
            {t('creators_api_more_hint')}
          </p>
        </div>
      </div>

      {/* ── 申请 ── */}
      <SectionTitle title={t('creators_group_apply')} />
      {!account ? (
        <div
          style={{
            background: colors.surface,
            borderRadius: borderRadius.xl,
            border: `1px solid ${colors.border}`,
            padding: spacing.xl,
            textAlign: 'center',
          }}
        >
          <p style={{ ...typography.body, color: colors.textSecondary, margin: `0 0 ${spacing.md}` }}>
            {t('creators_login_hint')}
          </p>
          <Button variant="primary" onClick={() => navigate('/login')} trailingIcon={<ChevronRight size={14} />}>
            {t('creators_login_button')}
          </Button>
        </div>
      ) : !loaded ? (
        <div style={{ ...typography.body, color: colors.textTertiary, textAlign: 'center', padding: spacing.lg }}>
          {t('creators_loading')}
        </div>
      ) : application && !canSubmit ? (
        <div
          style={{
            background: colors.surface,
            borderRadius: borderRadius.xl,
            border: `1px solid ${colors.border}`,
            padding: spacing.lg,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm }}>
            <span
              style={{
                ...typography.body,
                fontWeight: 600,
                color: statusColor(application.status),
              }}
            >
              {application.status_label}
            </span>
            <span style={{ ...typography.caption, color: colors.textTertiary }}>
              {application.updated_at.slice(0, 10)}
            </span>
          </div>
          {application.status === 'approved' && (
            <p style={{ ...typography.body, color: colors.textSecondary, margin: `0 0 ${spacing.sm}` }}>
              {t('creators_status_approved_note')}
            </p>
          )}
          {application.status === 'pending' && (
            <p style={{ ...typography.body, color: colors.textSecondary, margin: `0 0 ${spacing.sm}` }}>
              {t('creators_status_pending_note')}
            </p>
          )}
          {application.admin_note && (
            <div
              style={{
                padding: spacing.md,
                borderRadius: borderRadius.md,
                background: colors.surfaceSecondary ?? colors.surface,
                ...typography.caption,
                color: colors.textSecondary,
                whiteSpace: 'pre-wrap',
              }}
            >
              {t('creators_admin_note_prefix')}
              {application.admin_note}
            </div>
          )}
        </div>
      ) : (
        <div
          style={{
            background: colors.surface,
            borderRadius: borderRadius.xl,
            border: `1px solid ${colors.border}`,
            padding: spacing.lg,
          }}
        >
          {application && (
            <p style={{ ...typography.caption, color: colors.textTertiary, marginTop: 0 }}>
              {t('creators_reapply_hint')}
            </p>
          )}
          <div style={{ marginBottom: spacing.md }}>
            <label style={{ ...typography.caption, color: colors.textSecondary, display: 'block', marginBottom: 4 }}>
              {t('creators_form_name')}
            </label>
            <input style={inputStyle} maxLength={FIELD_MAX} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div style={{ marginBottom: spacing.md }}>
            <label style={{ ...typography.caption, color: colors.textSecondary, display: 'block', marginBottom: 4 }}>
              {t('creators_form_contact')}
            </label>
            <input style={inputStyle} maxLength={FIELD_MAX} value={contact} onChange={(e) => setContact(e.target.value)} />
          </div>
          <div style={{ display: 'flex', gap: spacing.md, marginBottom: spacing.md, flexWrap: 'wrap' }}>
            <div style={{ flex: '0 0 180px' }}>
              <label style={{ ...typography.caption, color: colors.textSecondary, display: 'block', marginBottom: 4 }}>
                {t('creators_form_platform')}
              </label>
              <select
                style={{ ...inputStyle, appearance: 'auto' }}
                value={platform}
                onChange={(e) => setPlatform(e.target.value)}
              >
                {PLATFORM_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {t(`creators_platform_${opt}`)}
                  </option>
                ))}
              </select>
            </div>
            <div style={{ flex: 1, minWidth: 220 }}>
              <label style={{ ...typography.caption, color: colors.textSecondary, display: 'block', marginBottom: 4 }}>
                {t('creators_form_platform_url')}
              </label>
              <input
                style={inputStyle}
                maxLength={PLATFORM_URL_MAX}
                placeholder={t('creators_form_platform_url_placeholder')}
                value={platformUrl}
                onChange={(e) => setPlatformUrl(e.target.value)}
              />
            </div>
          </div>
          <div style={{ marginBottom: spacing.md }}>
            <label style={{ ...typography.caption, color: colors.textSecondary, display: 'block', marginBottom: 4 }}>
              {t('creators_form_purpose')}
            </label>
            <textarea
              style={{ ...inputStyle, minHeight: 96, resize: 'vertical' }}
              maxLength={PURPOSE_MAX}
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
            />
            <div style={{ ...typography.caption, color: colors.textTertiary, textAlign: 'right' }}>
              {purpose.length}/{PURPOSE_MAX}
            </div>
          </div>
          <label
            style={{
              display: 'flex',
              gap: spacing.sm,
              alignItems: 'flex-start',
              cursor: 'pointer',
              marginBottom: spacing.md,
            }}
          >
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              style={{ marginTop: 3, accentColor: colors.primary }}
            />
            <span style={{ ...typography.caption, color: colors.textSecondary, lineHeight: 1.7 }}>
              {t('creators_form_consent')}
            </span>
          </label>
          <Button variant="primary" disabled={submitting} onClick={submit} icon={<Send size={14} />}>
            {submitting ? t('creators_submitting') : t('creators_submit')}
          </Button>
        </div>
      )}
    </div>
  );
}
