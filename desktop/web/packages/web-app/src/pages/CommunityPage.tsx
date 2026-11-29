/**
 * 社群页（2026-10-25 社群入口批 · C 类新架构原创，Flutter 无对应页）
 *
 * 结构：
 * - 顶部导航栏（返回 + 标题）
 * - 渠道卡片列表（服务端 GET /community-links 拉取，仅渲染 enabled 渠道）：
 *   - 头部：社群图标（服务端 icon_url；未配置回退内置渠道图标）+ 标题 + 描述
 *   - 有 qr_url：二维码图片（服务端归一化后的纯净白底码，运营换图客户端不发版）
 *   - 有 join_url：「点击加群」外链（新窗口打开）
 *   - 两者都有：码 + 链接同时呈现；两者都无：仅标题/描述（运营端保存前已拦截）
 * - 加载态 / 失败重试态 / 空态
 *
 * 契约说明：title/description/icon_url 为 null 时按 id 兜底 i18n 文案与内置图标
 * （服务端自定义值优先）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-005（API 经 communityLinksApi）、L1-007/008（样式取 shared-ui tokens）
 * ✅ 符合 UI 规范（令牌消费 / 设计模式归化 / 3 色约束）
 */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Headphones,
  MessageCircle,
  QrCode,
  Send,
  Users,
} from 'lucide-react';
import { colors, spacing, typography, HarmonyCard, borderRadius } from '@loyshowdown/shared-ui';
import { communityLinksApi, type CommunityChannel } from '../api/communityLinks';
import { resolveApiUrl } from '../api/desktopGate';

/** 渠道 id → 内置图标（lucide 通用图标；未知 id 回退 Users） */
function channelIcon(id: string) {
  switch (id) {
    case 'qq':
      return MessageCircle;
    case 'wechat':
      return QrCode;
    case 'telegram':
      return Send;
    case 'discord':
      return Headphones;
    default:
      return Users;
  }
}

/**
 * 社群头像：有自定义图标用图（加载失败回退内置图标），否则内置图标。
 *
 * 图片加载失败回退是「能力降级」不是伪造数据：图标只是视觉标识，渠道语义仍由标题承载
 * （L1-019 禁止的是伪造业务数据，不是视觉兜底）。
 */
function ChannelAvatar({ channel }: { channel: CommunityChannel }) {
  const [failed, setFailed] = useState(false);
  const Icon = channelIcon(channel.id);
  if (channel.icon_url && !failed) {
    return (
      <img
        src={resolveApiUrl(channel.icon_url)}
        alt=""
        aria-hidden
        width={40}
        height={40}
        loading="lazy"
        onError={() => setFailed(true)}
        style={{
          width: 40,
          height: 40,
          borderRadius: borderRadius.lg,
          objectFit: 'contain',
          background: colors.surface,
          border: `1px solid ${colors.border}`,
          flexShrink: 0,
        }}
      />
    );
  }
  return (
    <span
      aria-hidden
      style={{
        width: 40,
        height: 40,
        borderRadius: '50%',
        background: colors.primarySoft,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <Icon size={20} style={{ color: colors.primary }} />
    </span>
  );
}

/** 「点击加群」文字链接（保留 button 语义：Tauri 壳内 window.open 走系统浏览器） */
function JoinLink({ url, label }: { url: string; label: string }) {
  return (
    <button
      onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
      style={{
        background: 'none',
        border: 'none',
        padding: 0,
        color: colors.primary,
        fontSize: 14,
        fontWeight: 600,
        textDecoration: 'underline',
        cursor: 'pointer',
        flexShrink: 0,
      }}
    >
      {label}
    </button>
  );
}

export default function CommunityPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [channels, setChannels] = useState<CommunityChannel[] | null>(null);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      setChannels(await communityLinksApi.list());
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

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
        <h1 style={{ ...typography.h2, color: colors.text, margin: 0 }}>{t('community_title')}</h1>
      </div>

      {/* 加载失败：提示 + 重试 */}
      {loadError && (
        <HarmonyCard padding="24px 16px" style={{ textAlign: 'center' }}>
          <div style={{ ...typography.body, color: colors.textSecondary, marginBottom: spacing.md }}>
            {t('community_load_failed')}
          </div>
          <button
            onClick={() => void load()}
            style={{
              padding: '8px 24px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: '#FFFFFF',
              fontSize: 14,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {t('community_retry')}
          </button>
        </HarmonyCard>
      )}

      {/* 加载完成：空态 / 渠道卡片列表（数据驱动渲染，服务端 sort 升序） */}
      {channels && channels.length === 0 && (
        <HarmonyCard padding="24px 16px" style={{ textAlign: 'center' }}>
          <span
            aria-hidden
            style={{
              display: 'inline-flex',
              width: 48,
              height: 48,
              borderRadius: '50%',
              background: colors.primarySoft,
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: spacing.sm,
            }}
          >
            <Users size={24} style={{ color: colors.primary }} />
          </span>
          <div style={{ ...typography.body, color: colors.textSecondary }}>{t('community_empty')}</div>
        </HarmonyCard>
      )}
      {channels && channels.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          {channels.map((channel) => {
            const title = channel.title ?? t(`community_${channel.id}`, { defaultValue: channel.id });
            const desc =
              channel.description ??
              (t(`community_${channel.id}_desc`, { defaultValue: '' }) || null);
            const joinLabel = t('community_join_link');
            const joinUrl = channel.join_url;
            return (
              <HarmonyCard
                key={channel.id}
                padding="16px"
                data-testid={`community_${channel.id}_card`}
              >
                {/* 头部：图标 + 名称/描述 +（无二维码时的）点击加群 */}
                <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
                  <ChannelAvatar channel={channel} />
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span
                      style={{
                        display: 'block',
                        ...typography.body,
                        fontWeight: 500,
                        color: colors.text,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {title}
                    </span>
                    {desc && (
                      <span
                        style={{
                          display: 'block',
                          ...typography.caption,
                          color: colors.textSecondary,
                          marginTop: 2,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {desc}
                      </span>
                    )}
                  </span>
                  {!channel.qr_url && joinUrl && <JoinLink url={joinUrl} label={joinLabel} />}
                </div>

                {/* 二维码：服务端归一化后的纯净白底单码（白底容器是扫码对比度需求） */}
                {channel.qr_url && (
                  <div style={{ textAlign: 'center', marginTop: spacing.md }}>
                    <img
                      src={resolveApiUrl(channel.qr_url)}
                      alt={title}
                      width={200}
                      height={200}
                      loading="lazy"
                      style={{
                        width: 200,
                        height: 200,
                        margin: '0 auto',
                        display: 'block',
                        borderRadius: borderRadius.lg,
                        background: colors.surface,
                        objectFit: 'contain',
                      }}
                    />
                    <div
                      style={{
                        ...typography.caption,
                        color: colors.textTertiary,
                        marginTop: spacing.sm,
                      }}
                    >
                      {t('community_qr_hint')}
                    </div>
                    {joinUrl && (
                      <div style={{ marginTop: spacing.sm }}>
                        <JoinLink url={joinUrl} label={joinLabel} />
                      </div>
                    )}
                  </div>
                )}
              </HarmonyCard>
            );
          })}
        </div>
      )}
    </div>
  );
}
