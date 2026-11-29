/**
 * 消息提醒设置页（对齐 Flutter message_settings_page.dart · S9 服务端同步）
 *
 * 4 个设置区块（对齐 _SettingsContent）：
 * 1. 通知提醒范围：回复与@ / 收到喜欢（档位：所有人/关注的人/不接收）
 * 2. 新增粉丝提醒（档位：接收/永不提醒）
 * 3. 其他提醒：官方消息 / 陌生人消息 / 首页角标 / 智能拦截（开关）
 * 4. 屏蔽词管理：添加（输入框回车/按钮）删除（chip 叉）
 *
 * S9：登录态进入页面拉取服务端设置（GET /social/message-settings，懒创建默认行）；
 * 所有变更乐观更新 + PUT 全量回传（对齐 Flutter MessageSettingsNotifier.update 语义），
 * 失败自动回滚并 toast 提示；未登录保持本地态。
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens/规范色）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, Modal, useToast, borderRadius } from '@loyshowdown/shared-ui';
import {
  useMessages,
  updateMessageSettings,
  syncServerMessageSettings,
  addBlockWord,
  NOTIFY_SCOPE_LABEL,
  FOLLOWER_NOTIFY_LABEL,
  type MessageSettings,
  type NotifyScope,
  type FollowerNotifyScope,
} from '../data/messageStore';
import { MessagePageHeader, ScopeValue } from '../components/message/messageShared';

/** 消息设置*/
export default function MessageSettingsPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { messageSettings } = useMessages();
  const [blockInput, setBlockInput] = useState('');
  /** 当前打开的范围选择器（类型 reply/like/follower；null = 关闭） */
  const [scopePicker, setScopePicker] = useState<null | { kind: 'reply' | 'like' | 'follower' }>(null);

  // S9：登录态拉取服务端设置（覆盖本地；失败保留本地）
  useEffect(() => {
    void syncServerMessageSettings();
  }, []);

  /** 乐观更新 + 服务端同步（S9）；失败已在 store 内回滚，此处提示 */
  const handleUpdate = (patch: Partial<MessageSettings>) => {
    void updateMessageSettings(patch).then((ok) => {
      if (!ok) toast(t('msg_settings_sync_failed'), 'error');
    });
  };

  const openScopePicker = (kind: 'reply' | 'like' | 'follower') => setScopePicker({ kind });
  const pickerTitle = scopePicker
    ? scopePicker.kind === 'reply'
      ? t('msg_settings_reply_mention')
      : scopePicker.kind === 'like'
        ? t('msg_settings_like')
        : t('msg_settings_new_follower_notify')
    : '';

  /** 选择通知范围 档） */
  const selectNotifyScope = (kind: 'reply' | 'like', scope: NotifyScope) => {
    handleUpdate(kind === 'reply' ? { replyMentionNotify: scope } : { likeNotify: scope });
    setScopePicker(null);
  };

  /** 选择新增粉丝提醒 档） */
  const selectFollowerScope = (scope: FollowerNotifyScope) => {
    handleUpdate({ followerNotify: scope });
    setScopePicker(null);
  };

  /** 添加屏蔽词（去重，对齐 Flutter onAdd：空/重复跳过） */
  const onAddBlockWord = () => {
    const word = blockInput.trim();
    if (!word || messageSettings.blockWords.includes(word)) return;
    void addBlockWord(word).then((ok) => {
      if (!ok) toast(t('msg_settings_sync_failed'), 'error');
    });
    setBlockInput('');
  };

  return (
    <div style={{ padding: spacing.lg, display: 'flex', flexDirection: 'column', height: '100%' }}>
      <MessagePageHeader title={t('msg_settings_title')} />
      <div style={{ flex: 1, overflowY: 'auto', paddingBottom: spacing.xxl }}>
        {/* 区块 1：通知提醒范围 */}
        <SettingsSection title={t('msg_settings_notify_scope')}>
          <NotifyRow title={t('msg_settings_reply_mention')} subtitle={t('msg_settings_reply_mention_desc')} current={t(NOTIFY_SCOPE_LABEL[messageSettings.replyMentionNotify])} onClick={() => openScopePicker('reply')} />
          <RowDivider />
          <NotifyRow title={t('msg_settings_like')} subtitle={t('msg_settings_like_desc')} current={t(NOTIFY_SCOPE_LABEL[messageSettings.likeNotify])} onClick={() => openScopePicker('like')} />
        </SettingsSection>

        {/* 区块 2：新增粉丝提醒*/}
        <SettingsSection title={t('msg_settings_new_follower')}>
          <NotifyRow title={t('msg_settings_new_follower_notify')} subtitle={t('msg_settings_new_follower_notify_desc')} current={t(FOLLOWER_NOTIFY_LABEL[messageSettings.followerNotify])} onClick={() => openScopePicker('follower')} />
        </SettingsSection>

        {/* 区块 3：其他提醒 */}
        <SettingsSection title={t('msg_settings_other_notify')}>
          <SwitchRow
            title={t('msg_settings_official')}
            subtitle={t('msg_settings_official_desc')}
            value={messageSettings.officialNotify}
            onChange={(v) => handleUpdate({ officialNotify: v })}
          />
          <RowDivider />
          <SwitchRow
            title={t('msg_settings_stranger')}
            subtitle={t('msg_settings_stranger_desc')}
            value={messageSettings.strangerMsgNotify}
            onChange={(v) => handleUpdate({ strangerMsgNotify: v })}
          />
          <RowDivider />
          <SwitchRow
            title={t('msg_settings_badge')}
            subtitle={t('msg_settings_badge_desc')}
            value={messageSettings.badgeAlert}
            onChange={(v) => handleUpdate({ badgeAlert: v })}
          />
          <RowDivider />
          <SwitchRow
            title={t('msg_settings_smart_filter')}
            subtitle={t('msg_settings_smart_filter_desc')}
            value={messageSettings.smartFilter}
            onChange={(v) => handleUpdate({ smartFilter: v })}
          />
        </SettingsSection>

        {/* 区块 4：屏蔽词管理 */}
        <SettingsSection title={t('msg_settings_block_words')}>
          <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ ...typography.bodySmall, color: colors.text }}>{t('msg_settings_block_words_list')}</div>
            <div style={{ ...typography.caption, color: colors.textTertiary }}>{t('msg_settings_block_words_desc')}</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                value={blockInput}
                onChange={(e) => setBlockInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') onAddBlockWord();
                }}
                placeholder={t('msg_settings_block_word_input')}
                style={{
                  flex: 1,
                  padding: '10px 12px',
                  borderRadius: borderRadius.lg,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  color: colors.text,
                  fontSize: 14,
                  outline: 'none',
                }}
              />
              <button
                onClick={onAddBlockWord}
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: '50%',
                  border: 'none',
                  background: colors.primary,
                  color: '#FFFFFF',
                  fontSize: 18,
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                +
              </button>
            </div>
            {messageSettings.blockWords.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {messageSettings.blockWords.map((word) => (
                  <span
                    key={word}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '4px 8px',
                      borderRadius: borderRadius.round,
                      background: colors.surfaceSecondary,
                      color: colors.text,
                      fontSize: 12,
                    }}
                  >
                    {word}
                    <button
                      aria-label={`${t('msg_settings_block_words_delete_format', { word })}`}
                      onClick={() => handleUpdate({ blockWords: messageSettings.blockWords.filter((w) => w !== word) })}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: colors.textTertiary,
                        fontSize: 12,
                        cursor: 'pointer',
                        padding: 0,
                        lineHeight: 1,
                      }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </SettingsSection>
      </div>

      {/* 范围选择弹窗（对齐 Flutter showModalBottomSheet RadioListTile，0.2s ease 2 档） */}
      <Modal open={!!scopePicker} onClose={() => setScopePicker(null)} title={pickerTitle} maxWidth={400}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
          {scopePicker?.kind === 'follower' ? (
            <>
              <ScopeOption label={t('msg_settings_follower_receive')} selected={messageSettings.followerNotify === 'receive'} onSelect={() => selectFollowerScope('receive')} />
              <ScopeOption label={t('msg_settings_follower_never')} selected={messageSettings.followerNotify === 'never'} onSelect={() => selectFollowerScope('never')} />
            </>
          ) : (
            (['all', 'following', 'none'] as NotifyScope[]).map((scope) => {
              const current =
                scopePicker?.kind === 'reply' ? messageSettings.replyMentionNotify : messageSettings.likeNotify;
              return (
                <ScopeOption
                  key={scope}
                  label={t(NOTIFY_SCOPE_LABEL[scope])}
                  selected={current === scope}
                  onSelect={() => scopePicker && scopePicker.kind !== 'follower' && selectNotifyScope(scopePicker.kind, scope)}
                />
              );
            })
          )}
        </div>
      </Modal>
    </div>
  );
}

/** 设置区块（标签+ 卡片包裹子项，对手_SettingsSectionStart*/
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

/** 通知范围行（标题 + 副标签+ 当前值，对齐 _NotifyScopeTileft*/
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

/** 开关行（对手_SwitchTileft*/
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

/** 范围选项（对手RadioListTile 外观*/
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

/** 分隔线（对齐 Divider indent 16.5*/
function RowDivider() {
  return <div style={{ height: 1, background: colors.border, marginLeft: 16 }} />;
}
