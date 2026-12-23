/**
 * 通用 AI 助手页（E-01 路由页 / E-08 未配置引导 / E-11 顶层错误 / E-12 空态 / E-16 两栏布局）
 *
 * 布局（对标 Cursor 等市面 AI 工具）：
 * - **左栏**：会话侧边栏常驻（`AiConversationList`，窄屏降级为 Modal 由头部按钮唤出）
 * - **右栏**：头部（模型选择 + 思考强度）→ 错误横幅 → 消息滚动区 → 底部固定 `AiComposer`
 * - **整页高度**取壳层变量 `--loy-content-height`（视口 − 导航，定义见 web/desktop 两个 AppLayout）：
 *   输入区垫底全靠它给出确定高度；中间层 `ResponsiveLayout` 高度为 auto，`height:'100%'` 会退化为 auto
 *
 * 头部两个控件（E-21 / E-27）：
 * - 模型按钮显示**用户备注名**，点击弹出档案列表弹层；弹层底部**固定**「管理模型」按钮
 *   跳转 `/ai-assistant/models`（与设置页入口构成双入口，见 E-22 / E-23）
 * - 模型 + 思考档统一收口 `LlmModelPicker`：模型仍绑定当前会话（服务端 `model_profile_id`）；
 *   思考档改为**通用助手功能级请求覆盖**（`chat` 功能持久偏好，缺省跟随档案默认档位），
 *   不再改写档案本身（2026-12-23 按功能持久化口径，见 `llmFeaturePrefsStore`）
 *
 * **E-08 未配置引导**：无可用档案时不发起提问（store 已守卫），页面引导到模型管理页；
 * **不提供任何平台内置 Key 的降级通道**（R-2 / B-03）。
 *
 * **E-11 顶层错误**：建流前失败（403/400/413/429/422/404）不会产生助手消息，
 * 故用顶部横幅承载；若错误已内联到助手气泡（流内 error）则不重复展示。
 *
 * ✅ 符合 L1-005 / L1-014（状态在全局容器，UI 只渲染与派发意图）、L1-007/008（tokens）
 * ✅ 符合 BYOK R-2 / R-3（不降级、Key 不回显）
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  Button,
  EmptyState,
  Modal,
  Skeleton,
  borderRadius,
  colors,
  spacing,
  tint,
  typography,
  useToast,
  useWindowClass,
} from '@loyshowdown/shared-ui';
import type { AiRequestThinkingLevel } from '../api/aiAssistant';
import AiComposer from '../components/aiAssistant/AiComposer';
import AiConversationList from '../components/aiAssistant/AiConversationList';
import AiMessageList from '../components/aiAssistant/AiMessageList';
import LlmModelPicker from '../components/aiAssistant/LlmModelPicker';
import { aiErrorTextKey } from '../components/aiAssistant/aiErrorText';
import { supportsThinking } from '../components/aiAssistant/aiProfileMeta';
import { useFeatureLlm } from '../components/aiAssistant/useFeatureLlm';
import { selectActiveProfile, useAiAssistantStore } from '../stores/aiAssistantStore';

/** 模型管理页路由（弹层底部按钮与未配置引导共用） */
const MODEL_MANAGE_PATH = '/ai-assistant/models';

export default function AiAssistantPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const isCompact = useWindowClass() === 'compact';

  const activeProfile = useAiAssistantStore(selectActiveProfile);
  const activeProfileId = useAiAssistantStore((s) => s.activeProfileId);
  const profiles = useAiAssistantStore((s) => s.profiles);
  const profilesLoading = useAiAssistantStore((s) => s.profilesLoading);
  const streaming = useAiAssistantStore((s) => s.streaming);
  // 过滤悬浮球隔离消息（2026-10-06 审计 C-P2-5①）：配队对话只活在队伍编辑页，
  // 不串进主页会话视图（共享数组 + isolated 标记的最小侵入隔离方案）。
  // 注意：**必须先订阅原始数组、再用 useMemo 派生**（2026-10-06 修复 React #185）——
  // zustand v5 移除内建浅比较后，选择器内 .filter 返回新数组会使快照恒不稳定而无限更新。
  const allMessages = useAiAssistantStore((s) => s.messages);
  const messages = useMemo(() => allMessages.filter((m) => !m.isolated), [allMessages]);
  const error = useAiAssistantStore((s) => s.error);
  const clearError = useAiAssistantStore((s) => s.clearError);
  const loadProfiles = useAiAssistantStore((s) => s.loadProfiles);
  const selectProfile = useAiAssistantStore((s) => s.selectProfile);
  const refreshConversations = useAiAssistantStore((s) => s.refreshConversations);
  // 思考档 = chat 功能级持久偏好（不改写档案；缺省显示档案默认档位）
  const llm = useFeatureLlm('chat', { followActiveProfile: true, autoLoad: false });

  /** 窄屏下会话侧栏降级为弹层（宽屏为常驻左栏） */
  const [showConversations, setShowConversations] = useState(false);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  useEffect(() => {
    void refreshConversations();
  }, [refreshConversations]);

  /** E-08：有可用档案才算「已配置」（与 store `ask()` 守卫同口径；不再依赖旧的本地四字段） */
  const configured = activeProfile !== null;
  const thinkingSupported =
    activeProfile !== null &&
    supportsThinking(activeProfile.protocol, activeProfile.endpoint);
  /** 档案首帧未就绪时不展示「未配置」，避免已有档案却闪一次引导态 */
  const bootstrapping = profilesLoading && profiles.length === 0;

  const goModelManage = () => {
    navigate(MODEL_MANAGE_PATH);
  };

  const handleSelectProfile = (profileId: string) => {
    if (profileId === activeProfileId) return;
    void (async () => {
      try {
        await selectProfile(profileId);
      } catch {
        toast(t('common_operation_failed'), 'error');
      }
    })();
  };

  const handleThinkingChange = (level: AiRequestThinkingLevel) => {
    llm.setThinkingLevel(level);
  };

  /** 错误是否已内联进助手气泡（流内 error）——避免同一错误展示两遍 */
  const inlineErrorShown = messages.some((m) => m.role === 'assistant' && m.status === 'error');
  const bannerCode = error && !inlineErrorShown ? error.code : null;

  return (
    <div
      data-testid="ai_assistant_page"
      style={{
        boxSizing: 'border-box',
        padding: spacing.lg,
        display: 'flex',
        flexDirection: 'row',
        gap: spacing.lg,
        // 整页高度取壳层「可用内容高度」（视口 − 导航），右侧栏才能成立
        // 「消息区 flex:1 滚动 + 输入区垫底」。**不得**改回 height:'100%'——
        // 父级 ResponsiveLayout 高度为 auto，百分比高度会退化为 auto，
        // 输入区即脱离底部停在内容末尾（本次修复根因）。
        height: 'var(--loy-content-height, 100%)',
      }}
    >
      {isCompact ? null : (
        <aside
          data-testid="ai_conversations_sidebar"
          style={{
            width: 260,
            flexShrink: 0,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            borderRight: `1px solid ${colors.border}`,
            paddingRight: spacing.lg,
          }}
        >
          <AiConversationList />
        </aside>
      )}

      <div
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: spacing.md,
        }}
      >
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: spacing.sm,
            paddingBottom: spacing.md,
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <span
            style={{
              ...typography.h3,
              color: colors.text,
              flex: 1,
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {t('ai_assistant_title')}
          </span>

          {isCompact ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={streaming}
              onClick={() => setShowConversations(true)}
              data-testid="ai_open_conversations"
            >
              {t('ai_conversations')}
            </Button>
          ) : null}

          {/* E-21 / 2026-12-23：模型 + 思考档统一选择器（思考档只作用于 chat 功能并持久化） */}
          <LlmModelPicker
            profiles={profiles}
            profileId={activeProfileId}
            thinkingLevel={llm.thinkingLevel}
            onSelectProfile={handleSelectProfile}
            onSelectThinking={handleThinkingChange}
            disabled={streaming}
            testId="ai_model_picker"
            onManage={goModelManage}
          />
        </header>

        {activeProfile && !thinkingSupported ? (
          <span
            data-testid="ai_thinking_unsupported"
            style={{ ...typography.caption, color: colors.textTertiary }}
          >
            {t('ai_thinking_unsupported_short')}
          </span>
        ) : null}

        {bannerCode ? (
          <div
            data-testid="ai_error_banner"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: spacing.sm,
              padding: `${spacing.sm}px ${spacing.md}px`,
              borderRadius: borderRadius.md,
              background: tint(colors.error, 12),
              color: colors.text,
              ...typography.bodySmall,
            }}
          >
            <span style={{ flex: 1, minWidth: 0 }}>{t(aiErrorTextKey(bannerCode))}</span>
            <Button
              variant="ghost"
              size="sm"
              onClick={clearError}
              data-testid="ai_error_dismiss"
            >
              {t('ai_error_dismiss')}
            </Button>
          </div>
        ) : null}

        {/* 中部滚动区：空态 / 引导态 / 消息流（滚动由本容器承担，输入区固定底部） */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
          {bootstrapping ? (
            <div
              data-testid="ai_profiles_loading"
              style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}
            >
              <Skeleton height={64} borderRadius={borderRadius.lg} />
              <Skeleton height={64} borderRadius={borderRadius.lg} />
            </div>
          ) : !configured ? (
            <EmptyState
              icon="🔑"
              title={t('ai_not_configured_title')}
              subtitle={t('ai_not_configured_desc')}
              actionLabel={t('ai_not_configured_action')}
              onAction={goModelManage}
            />
          ) : messages.length === 0 ? (
            <EmptyState icon="🤖" title={t('ai_empty_title')} subtitle={t('ai_empty_desc')} />
          ) : (
            <AiMessageList />
          )}
        </div>

        <AiComposer />
      </div>

      {/* 窄屏：会话侧栏降级为弹层（与宽屏左栏同一组件，不产生第二套列表逻辑） */}
      {isCompact ? (
        <Modal
          open={showConversations}
          onClose={() => setShowConversations(false)}
          title={t('ai_conversations')}
          maxWidth={360}
        >
          <div style={{ height: '60vh', display: 'flex', flexDirection: 'column' }}>
            <AiConversationList />
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
