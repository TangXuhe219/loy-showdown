/**
 * 防骚扰和互动人群设置页（对齐 Flutter anti_harassment_page.dart · S9 服务端同步）
 *
 * 3 个设置区块（对齐 _ShortTermProtectionSection / _LongTermProtectionSection / _BlacklistSection）：
 * 1. 短期防护：一键防骚扰开关 + 防护时长（30 天/永久有效）+ 防护人群（关注的人/互相关注的人）+ 到期时间
 * 2. 长期防护：谁可以发评论 / 谁可以发私信 档单选：所有人/关注的人/互相关注的人/不接收
 * 3. 黑名单管理：拉黑用户列表 + 取消拉黑（确认弹框）
 *
 * S9：登录态进入页面拉取服务端设置（GET /social/interaction-settings，懒创建默认行）；
 * 所有变更乐观更新 + PUT 全量回传（对齐 Flutter InteractionSettingsNotifier.update 语义），
 * 失败自动回滚并 toast 提示；未登录保持本地态。
 * 到期时间计算（30 天 = 当前 UTC + 天数；永久 = year 9999 远期标记，对齐 _calculateExpiry）
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取自 shared-ui tokens）
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Clock, Shield, User } from 'lucide-react';
import { colors, spacing, typography, Modal, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { socialApi, type BlacklistEntry } from '../api/social';
import { useAuthStore } from '../stores/authStore';
import {
  useMessages,
  updateInteractionSettings,
  syncServerInteractionSettings,
  unblockUser,
  AUDIENCE_SCOPE_LABEL,
  type InteractionSettings,
  type AudienceScope,
} from '../data/messageStore';
import { MessagePageHeader, ScopeValue } from '../components/message/messageShared';
import { UserAvatar } from '../components/UserAvatar';
import { formatDateTime } from '../utils/datetime';

/** 一键防骚扰防护时长（对齐 Flutter _OneClickDuration：7 天/30 天/永久） */
type OneClickDuration = '7d' | '30d' | 'permanent';
const DURATIONS: OneClickDuration[] = ['7d', '30d', 'permanent'];

/** 计算到期时间（对齐 _calculateExpiry：永久 = year 9999 远期标记） */
function calcExpiry(duration: OneClickDuration): string {
  if (duration === 'permanent') return new Date(9999, 11, 31).toISOString();
  const days = duration === '7d' ? 7 : 30;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

/** 到期时间展示（对齐 _formatExpiry：永久 / 永久有效 / 未开启） */
function formatExpiry(expiresAt: string | null, t: (key: string) => string): string {
  if (!expiresAt) return t('anti_harass_not_enabled');
  try {
    const d = new Date(expiresAt);
    if (d.getUTCFullYear() >= 9000) return t('anti_harass_permanent_valid');
    return `${t('anti_harass_expiry_time')}${formatDateTime(d)}`;
  } catch {
    return `${t('anti_harass_expiry_time')}${t('anti_harass_unknown')}`;
  }
}

/** 防骚扰和互动人群设置页 */
export default function AntiHarassmentPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { interactionSettings, blacklist } = useMessages();
  const account = useAuthStore((s) => s.account);
  const isLoggedIn = account != null;
  /** 服务端黑名单（W-M0-1，2026-09-01 接线；登录态加载，失败降级本地） */
  const [serverBlacklist, setServerBlacklist] = useState<BlacklistEntry[]>([]);
  /** 当前打开的弹窗（duration=防护时长 / audience=长期防护人群 / unblock=取消拉黑确认） */
  const [dialog, setDialog] = useState<null | { kind: 'duration' } | { kind: 'audience'; title: string; key: 'whoCanComment' | 'whoCanMessage' } | { kind: 'unblock'; id: string; name: string }>(null);

  // 登录态加载服务端黑名单（GET /social/blacklist）；失败静默降级为本地列表。
  useEffect(() => {
    if (!account) {
      setServerBlacklist([]);
      return;
    }
    let cancelled = false;
    socialApi
      .listBlacklist()
      .then((list) => {
        if (!cancelled) setServerBlacklist(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [account]);

  /** 合并展示：服务端条目（登录）+ 本地未同步条目（未登录 / 本地演示）。 */
  const mergedBlacklist = useMemo(() => {
    const server = serverBlacklist.map((b) => ({
      id: b.blocked_account_id,
      name: b.username || truncateId(b.blocked_account_id),
      // ADR-049 AD-4：黑名单条目已回传 avatar_url（原恒 null 只能画通用人像图标）
      avatarUrl: b.avatar_url ?? null,
      createdAt: b.created_at,
    }));
    const localOnly = blacklist.filter((b) => !server.some((s) => s.id === b.blockedAccountId));
    return [
      // 本地条目仅有账号 id（无昵称/头像）→ 保持通用人像图标兜底
      ...localOnly.map((b) => ({ id: b.blockedAccountId, name: truncateId(b.blockedAccountId), avatarUrl: null, createdAt: b.createdAt })),
      ...server,
    ];
  }, [serverBlacklist, blacklist]);

  /** 取消拉黑：本地移除 + 登录态同步服务端（DELETE /social/blacklist/{id}）。 */
  const handleUnblock = async (id: string) => {
    unblockUser(id);
    setServerBlacklist((list) => list.filter((b) => b.blocked_account_id !== id));
    if (isLoggedIn) {
      try {
        await socialApi.unblockUser(id);
        toast(t('anti_harass_unblock_ok'), 'success');
      } catch {
        toast(t('anti_harass_unblock_failed'), 'error');
      }
    }
  };

  const s = interactionSettings;

  // S9：登录态拉取服务端防骚扰设置（覆盖本地；失败保留本地）
  useEffect(() => {
    void syncServerInteractionSettings();
  }, []);

  /** 乐观更新 + 服务端同步（S9）；失败已在 store 内回滚，此处提示 */
  const handleUpdate = (patch: Partial<InteractionSettings>) => {
    void updateInteractionSettings(patch).then((ok) => {
      if (!ok) toast(t('anti_harass_sync_failed'), 'error');
    });
  };

  return (
    <div style={{ padding: spacing.lg, display: 'flex', flexDirection: 'column', height: '100%' }}>
      <MessagePageHeader title={t('anti_harass_title')} />
      <div style={{ flex: 1, overflowY: 'auto', paddingBottom: spacing.xxl }}>
        {/* 区域 1：短期防护（一键防骚扰开关 + 防护时长 + 防护人群） */}
        <SettingsSection title={t('anti_harass_short_term')}>
          <SwitchRow
            title={t('anti_harass_one_click')}
            subtitle={t('anti_harass_one_click_desc')}
            value={s.oneClickAntiHarassment}
            onChange={(v) =>
              handleUpdate(
                // 会话AR：对齐 anti_harassment_page.dart——开启时按用户上次档位计算到期（inferDuration null 兜底 7d），
                // 用户选过 30d/永久后关→开不再静默重置回 7d
                v
                  ? { oneClickAntiHarassment: true, oneClickExpiresAt: calcExpiry(inferDuration(s.oneClickExpiresAt)) }
                  : { oneClickAntiHarassment: false, oneClickExpiresAt: null },
              )
            }
          />
          {s.oneClickAntiHarassment && (
            <>
              <RowDivider />
              {/* 防护时长（对齐 _DurationSelector：ChoiceChip 3 档） */}
              <div style={{ padding: '8px 16px' }}>
                <div style={{ ...typography.bodySmall, color: colors.textSecondary, fontWeight: 500 }}>{t('anti_harass_duration')}</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                  {DURATIONS.map((d) => {
                    const selected = d === inferDuration(s.oneClickExpiresAt);
                    const durationLabel = d === '7d' ? t('anti_harass_duration_7d') : d === '30d' ? t('anti_harass_duration_30d') : t('anti_harass_duration_permanent');
                    return (
                      <button
                        key={d}
                        onClick={() => handleUpdate({ oneClickAntiHarassment: true, oneClickExpiresAt: calcExpiry(d) })}
                        style={{
                          padding: '6px 14px',
                          borderRadius: borderRadius.round,
                          border: `1px solid ${selected ? colors.primary + '4D' : colors.border}`,
                          background: selected ? colors.primarySoft : colors.surface,
                          color: selected ? colors.primary : colors.textSecondary,
                          fontSize: 13,
                          cursor: 'pointer',
                        }}
                      >
                        {durationLabel}
                      </button>
                    );
                  })}
                </div>
              </div>
              <RowDivider />
              {/* 防护人群（对齐 _OneClickAudienceSelector：following/mutual 两档） */}
              <div style={{ padding: '8px 16px' }}>
                <div style={{ ...typography.bodySmall, color: colors.textSecondary, fontWeight: 500 }}>{t('anti_harass_audience')}</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                  {(['following', 'mutual'] as const).map((scope) => {
                    const selected = s.oneClickAudience === scope;
                    return (
                      <button
                        key={scope}
                        onClick={() => handleUpdate({ oneClickAudience: scope })}
                        style={{
                          padding: '6px 14px',
                          borderRadius: borderRadius.round,
                          border: `1px solid ${selected ? colors.primary + '4D' : colors.border}`,
                          background: selected ? colors.primarySoft : colors.surface,
                          color: selected ? colors.primary : colors.textSecondary,
                          fontSize: 13,
                          cursor: 'pointer',
                        }}
                      >
                        {t(AUDIENCE_SCOPE_LABEL[scope])}
                      </button>
                    );
                  })}
                </div>
              </div>
              <RowDivider />
              {/* 到期时间（对齐 _ExpiryDisplay） */}
              <div style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ display: 'flex', color: colors.textTertiary }} aria-hidden><Clock size={14} /></span>
                <span style={{ ...typography.bodySmall, color: colors.textTertiary }}>{formatExpiry(s.oneClickExpiresAt, t)}</span>
              </div>
            </>
          )}
        </SettingsSection>

        {/* 区域 2：长期防护（互动人群设置） */}
        <SettingsSection title={t('anti_harass_long_term')}>
          <NotifyRow title={t('anti_harass_who_comment')} subtitle={t('anti_harass_who_comment_desc')} current={t(AUDIENCE_SCOPE_LABEL[s.whoCanComment])} onClick={() => setDialog({ kind: 'audience', title: t('anti_harass_who_comment'), key: 'whoCanComment' })} />
          <RowDivider />
          <NotifyRow title={t('anti_harass_who_message')} subtitle={t('anti_harass_who_message_desc')} current={t(AUDIENCE_SCOPE_LABEL[s.whoCanMessage])} onClick={() => setDialog({ kind: 'audience', title: t('anti_harass_who_message'), key: 'whoCanMessage' })} />
        </SettingsSection>

        {/* 区域 3：黑名单管理（W-M0-1：登录态合并服务端黑名单；未登录保留本地） */}
        <SettingsSection title={t('anti_harass_blacklist')}>
          {mergedBlacklist.length === 0 ? (
            <div style={{ padding: '32px 16px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
              <span style={{ display: 'flex', opacity: 0.35 }} aria-hidden><Shield size={48} /></span>
              <span style={{ ...typography.bodySmall, color: colors.textTertiary }}>{t('anti_harass_no_blocked')}</span>
            </div>
          ) : (
            mergedBlacklist.map((item, i) => (
              <div key={item.id}>
                {i > 0 && <RowDivider />}
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px' }}>
                  {item.avatarUrl ? (
                    /* ADR-049 AD-4：黑名单头像真实渲染（空值保持通用人像图标，不拿账号 id 首字当占位） */
                    <UserAvatar name={item.name} url={item.avatarUrl} size={40} fontSize={18} />
                  ) : (
                    <div style={{ width: 40, height: 40, borderRadius: '50%', background: colors.primarySoft, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                      <span style={{ display: 'flex', color: colors.primary }} aria-hidden><User size={20} /></span>
                    </div>
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ ...typography.bodySmall, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.name}
                    </div>
                    <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: 2 }}>{t('anti_harass_block_time')}{formatBlockedDate(item.createdAt, t)}</div>
                  </div>
                  <button
                    onClick={() => setDialog({ kind: 'unblock', id: item.id, name: item.name })}
                    style={{
                      padding: '4px 10px',
                      borderRadius: borderRadius.md,
                      border: 'none',
                      background: 'transparent',
                      color: colors.primary,
                      fontSize: 13,
                      cursor: 'pointer',
                      flexShrink: 0,
                    }}
                  >
                    {t('anti_harass_unblock')}
                  </button>
                </div>
              </div>
            ))
          )}
        </SettingsSection>
      </div>

      {/* 长期防护人群选择弹窗（对齐 _AudienceScopeTile） */}
      <Modal
        open={dialog?.kind === 'audience'}
        onClose={() => setDialog(null)}
        title={dialog?.kind === 'audience' ? dialog.title : ''}
        maxWidth={400}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
          {(Object.keys(AUDIENCE_SCOPE_LABEL) as AudienceScope[]).map((scope) => {
            const key = dialog?.kind === 'audience' ? dialog.key : 'whoCanComment';
            const current = key === 'whoCanComment' ? s.whoCanComment : s.whoCanMessage;
            return (
              <ScopeOption
                key={scope}
                label={t(AUDIENCE_SCOPE_LABEL[scope])}
                selected={current === scope}
                onSelect={() => {
                  handleUpdate({ [key]: scope });
                  setDialog(null);
                }}
              />
            );
          })}
        </div>
      </Modal>

      {/* 取消拉黑确认（对齐 _confirmUnblock AlertDialog） */}
      <Modal open={dialog?.kind === 'unblock'} onClose={() => setDialog(null)} title={t('anti_harass_unblock')} maxWidth={400}>
        <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: spacing.lg }}>
          {t('anti_harass_unblock_confirm')}        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.sm }}>
          <button onClick={() => setDialog(null)} style={ghostBtnStyle}>
            {t('cancel')}
          </button>
          <button
            onClick={() => {
              if (dialog?.kind === 'unblock') void handleUnblock(dialog.id);
              setDialog(null);
            }}
            style={{ ...primaryBtnStyle }}
          >
            {t('confirm')}
          </button>
        </div>
      </Modal>
    </div>
  );
}

// ── 工具（对齐 Flutter anti_harassment_page 尾部工具函数）──

/** 从到期时间推断防护时长（对齐 _inferDuration） */
function inferDuration(expiresAt: string | null): OneClickDuration {
  if (!expiresAt) return '7d';
  try {
    const d = new Date(expiresAt);
    if (d.getUTCFullYear() >= 9000) return 'permanent';
    const diffDays = (d.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
    if (diffDays <= 8) return '7d';
    if (diffDays <= 31) return '30d';
    return '7d';
  } catch {
    return '7d';
  }
}

/** 截断 UUID 显示（前 8 位 + …，对齐 _truncateId） */
function truncateId(id: string): string {
  if (id.length <= 12) return id;
  return `${id.slice(0, 8)}…`;
}

/** 格式化拉黑时间（统一 `YYYY年MM月DD日 HH:mm`） */
function formatBlockedDate(iso: string, t: (key: string) => string): string {
  if (!iso) return t('anti_harass_unknown');
  return formatDateTime(iso, t('anti_harass_unknown'));
}

// ── 共享区块组件（对齐 Flutter _SettingsSection / ListTile / SwitchListTile）──

function SettingsSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: spacing.sm }}>
      <div style={{ padding: '16px 20px 8px' }}>
        <span style={{ ...typography.caption, color: colors.textTertiary, fontWeight: 600 }}>{title}</span>
      </div>
      <div style={{ background: colors.surface, borderRadius: 16, boxShadow: '0 2px 6px rgba(0,0,0,0.06)', overflow: 'hidden' }}>{children}</div> {/* @theme-fixed: 浮层投影（固定深度，不随主题） */}
    </div>
  );
}

function NotifyRow({ title, subtitle, current, onClick }: { title: string; subtitle: string; current: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        width: '100%',
        padding: '14px 16px',
        border: 'none',
        background: 'transparent',
        cursor: 'pointer',
        textAlign: 'left',
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ ...typography.bodySmall, color: colors.text }}>{title}</div>
        <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: 2 }}>{subtitle}</div>
      </div>
      <ScopeValue label={current} />
      <span style={{ color: colors.textTertiary, fontSize: 14 }} aria-hidden></span>
    </button>
  );
}

function SwitchRow({ title, subtitle, value, onChange }: { title: string; subtitle: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ ...typography.bodySmall, color: colors.text }}>{title}</div>
        <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: 2 }}>{subtitle}</div>
      </div>
      <button
        role="switch"
        aria-checked={value}
        onClick={() => onChange(!value)}
        style={{
          width: 48,
          height: 28,
          borderRadius: borderRadius.round,
          border: 'none',
          background: value ? colors.primary : colors.surfaceSecondaryStrong,
          position: 'relative',
          cursor: 'pointer',
          transition: 'background 0.2s ease',
          flexShrink: 0,
        }}
      >
        <span
          style={{
            position: 'absolute',
            top: 3,
            left: value ? 23 : 3,
            width: 22,
            height: 22,
            borderRadius: '50%',
            background: colors.surface,
            boxShadow: '0 1px 3px rgba(0,0,0,0.2)', /* @theme-fixed: 浮层投影（固定深度，不随主题） */
            transition: 'left 0.2s ease',
          }}
        />
      </button>
    </div>
  );
}

function ScopeOption({ label, selected, onSelect }: { label: string; selected: boolean; onSelect: () => void }) {
  return (
    <button
      onClick={onSelect}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        width: '100%',
        padding: '12px 14px',
        borderRadius: borderRadius.lg,
        border: 'none',
        background: 'transparent',
        cursor: 'pointer',
        textAlign: 'left',
      }}
    >
      <span
        style={{
          width: 18,
          height: 18,
          borderRadius: '50%',
          border: `2px solid ${selected ? colors.primary : colors.borderStrong}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        {selected && <span style={{ width: 8, height: 8, borderRadius: '50%', background: colors.primary }} />}
      </span>
      <span style={{ ...typography.bodySmall, color: colors.text }}>{label}</span>
    </button>
  );
}

function RowDivider() {
  return <div style={{ height: 1, background: colors.border, marginLeft: 16 }} />;
}

const ghostBtnStyle: React.CSSProperties = {
  padding: '8px 18px',
  borderRadius: borderRadius.round,
  border: `1px solid ${colors.borderStrong}`,
  background: 'transparent',
  color: colors.text,
  fontSize: 14,
  cursor: 'pointer',
};
const primaryBtnStyle: React.CSSProperties = {
  padding: '8px 18px',
  borderRadius: borderRadius.round,
  border: 'none',
  background: colors.primary,
  color: '#FFFFFF',
  fontSize: 14,
  fontWeight: 600,
  cursor: 'pointer',
};
