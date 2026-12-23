/**
 * LLM 功能内模型 / 思考档选择器（2026-12-23 用户口径）。
 *
 * 形态：紧凑触发按钮显示「当前模型备注名 · 思考档 ▾」；点开弹层内可选模型档案 +
 * 思考档（关闭/低/中/高）+ 底部「管理模型」入口。模型档案仍是全局 BYOK 档案（Key 只在
 * 服务端），本组件只写**按功能**偏好（见 `llmFeaturePrefsStore`）且由调用方决定语义
 * （通用助手经 `followActiveProfile` 仍走会话绑定；其余功能各记各的选择）。
 *
 * ✅ 符合 L1-003（只渲染 + 派发回调）/ L1-007/008（令牌）/ L2-011（唯一选择器实现）
 */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, Settings, Sparkles } from 'lucide-react';
import {
  Button,
  Modal,
  borderRadius,
  colors,
  spacing,
  tint,
  typography,
} from '@loyshowdown/shared-ui';
import type {
  AiModelProfileView,
  AiRequestThinkingLevel,
} from '../../api/aiAssistant';
import {
  LLM_REQUEST_THINKING_LEVELS,
  isLlmRequestThinkingLevel,
} from '../../stores/llmFeaturePrefsStore';
import {
  PROTOCOL_LABEL_KEY,
  THINKING_LABEL_KEY,
  supportsThinking,
} from './aiProfileMeta';

/** 请求级思考档的 i18n 键（档案三档 + off） */
export const THINKING_OVERRIDE_LABEL_KEY: Record<AiRequestThinkingLevel, string> = {
  off: 'ai_thinking_off',
  low: 'ai_thinking_low',
  medium: 'ai_thinking_medium',
  high: 'ai_thinking_high',
};

export interface LlmModelPickerProps {
  profiles: AiModelProfileView[];
  profileId: string | null;
  thinkingLevel: AiRequestThinkingLevel;
  onSelectProfile: (profileId: string) => void | Promise<void>;
  onSelectThinking: (level: AiRequestThinkingLevel) => void;
  disabled?: boolean;
  /** 自定义触发按钮 testId（缺省 `llm_model_picker`；通用助手沿用 `ai_model_picker`）。 */
  testId?: string;
  /** 自定义管理模型回调（缺省跳 `/ai-assistant/models`）。 */
  onManage?: () => void;
}

export default function LlmModelPicker({
  profiles,
  profileId,
  thinkingLevel,
  onSelectProfile,
  onSelectThinking,
  disabled = false,
  testId = 'llm_model_picker',
  onManage,
}: LlmModelPickerProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const selected = profiles.find((p) => p.id === profileId) ?? null;
  const thinkingSupported = selected ? supportsThinking(selected.protocol, selected.endpoint) : true;
  // 通用助手沿用旧 E-21/E-22 testId，减少既有验证脚本/文档口径迁移成本。
  const legacyChatIds = testId === 'ai_model_picker';
  const listTestId = legacyChatIds ? 'ai_model_picker_list' : 'llm_model_picker_list';
  const emptyTestId = legacyChatIds ? 'ai_model_picker_empty' : 'llm_model_picker_empty';
  const itemTestId = legacyChatIds ? 'ai_model_picker_item' : 'llm_model_picker_item';
  const manageTestId = legacyChatIds ? 'ai_model_manage_entry' : 'llm_model_picker_manage';

  const goManage = () => {
    setOpen(false);
    if (onManage) onManage();
    else navigate('/ai-assistant/models');
  };

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        data-testid={testId}
        title={
          selected
            ? `${selected.name} · ${selected.protocol} · ${selected.model} · ${t(
                THINKING_OVERRIDE_LABEL_KEY[thinkingLevel],
              )}`
            : t('ai_model_picker_placeholder')
        }
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: spacing.xs,
          maxWidth: 260,
          minWidth: 0,
          boxSizing: 'border-box',
          padding: `${spacing.xs}px ${spacing.sm}px`,
          borderRadius: borderRadius.ctrl,
          border: `1px solid ${colors.border}`,
          background: colors.surface,
          color: colors.text,
          ...typography.caption,
          cursor: disabled ? 'default' : 'pointer',
          opacity: disabled ? 0.6 : 1,
          fontFamily: 'inherit',
        }}
      >
        <Sparkles size={13} style={{ flexShrink: 0, color: colors.primary }} />
        <span
          style={{
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontWeight: 600,
          }}
        >
          {selected ? selected.name || selected.model : t('ai_model_picker_placeholder')}
        </span>
        {selected ? (
          <span style={{ flexShrink: 0, color: colors.textSecondary }}>
            {t(THINKING_OVERRIDE_LABEL_KEY[thinkingLevel])}
          </span>
        ) : null}
        <ChevronDown size={13} style={{ flexShrink: 0, color: colors.textSecondary }} />
      </button>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={t('ai_model_select_title')}
        maxWidth={420}
        footer={
          <Button
            variant="secondary"
            fullWidth
            icon={<Settings size={14} />}
            onClick={goManage}
            data-testid={manageTestId}
          >
            {t('ai_model_manage_entry')}
          </Button>
        }
      >
        {profiles.length === 0 ? (
          <span
            data-testid={emptyTestId}
            style={{ ...typography.bodySmall, color: colors.textTertiary }}
          >
            {t('ai_model_picker_empty')}
          </span>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
            <div
              data-testid={listTestId}
              style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}
            >
              {profiles.map((p) => {
                const isSelected = p.id === profileId;
                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => void onSelectProfile(p.id)}
                    data-testid={itemTestId}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-start',
                      gap: 2,
                      width: '100%',
                      boxSizing: 'border-box',
                      padding: `${spacing.sm}px ${spacing.md}px`,
                      borderRadius: borderRadius.ctrl,
                      border: `1px solid ${isSelected ? colors.primary : colors.border}`,
                      background: isSelected ? tint(colors.primary, 10) : colors.surface,
                      color: colors.text,
                      textAlign: 'left',
                      cursor: disabled ? 'default' : 'pointer',
                      opacity: disabled ? 0.6 : 1,
                      fontFamily: 'inherit',
                    }}
                  >
                    <span
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: spacing.xs,
                        width: '100%',
                        minWidth: 0,
                      }}
                    >
                      <span
                        style={{
                          ...typography.bodySmall,
                          color: colors.text,
                          flex: 1,
                          minWidth: 0,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {p.name}
                      </span>
                      {isSelected ? (
                        <Check size={16} style={{ flexShrink: 0, color: colors.primary }} />
                      ) : null}
                    </span>
                    <span
                      style={{
                        ...typography.caption,
                        color: colors.textSecondary,
                        width: '100%',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {t(PROTOCOL_LABEL_KEY[p.protocol])} · {p.model} ·{' '}
                      {t(THINKING_LABEL_KEY[p.thinkingLevel])}
                    </span>
                  </button>
                );
              })}
            </div>

            <div>
              <div
                style={{
                  ...typography.caption,
                  color: colors.textSecondary,
                  marginBottom: spacing.xs,
                }}
              >
                {t('ai_profile_thinking')}
              </div>
              <div style={{ display: 'flex', gap: spacing.xs, flexWrap: 'wrap' }}>
                {LLM_REQUEST_THINKING_LEVELS.map((level) => {
                  const active = level === thinkingLevel;
                  const levelDisabled = disabled || !thinkingSupported;
                  return (
                    <button
                      key={level}
                      type="button"
                      disabled={levelDisabled}
                      onClick={() => onSelectThinking(level)}
                      data-testid={
                        legacyChatIds
                          ? `ai_thinking_level_${level}`
                          : `llm_thinking_option_${level}`
                      }
                      aria-pressed={active}
                      style={{
                        padding: `${spacing.xs}px ${spacing.sm}px`,
                        borderRadius: borderRadius.ctrl,
                        border: `1px solid ${active ? colors.primary : colors.border}`,
                        background: active ? tint(colors.primary, 10) : colors.surface,
                        color: active ? colors.primary : colors.text,
                        ...typography.caption,
                        fontWeight: active ? 700 : 500,
                        cursor: levelDisabled ? 'default' : 'pointer',
                        opacity: levelDisabled ? 0.55 : 1,
                        fontFamily: 'inherit',
                      }}
                    >
                      {t(THINKING_OVERRIDE_LABEL_KEY[level])}
                    </button>
                  );
                })}
              </div>
              <div
                style={{
                  ...typography.caption,
                  color: colors.textTertiary,
                  marginTop: spacing.xs,
                  lineHeight: 1.5,
                }}
              >
                {selected && !thinkingSupported
                  ? t('ai_thinking_unsupported_short')
                  : t('ai_thinking_for_feature_hint')}
              </div>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}

export { isLlmRequestThinkingLevel };
