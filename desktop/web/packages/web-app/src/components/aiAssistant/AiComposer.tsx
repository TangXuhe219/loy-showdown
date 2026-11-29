/**
 * AI 助手 · 提问输入区（E-02 / E-04）
 *
 * 覆盖功能行：
 * - **E-02 提问输入 + 发送**：`maxLength` 对齐服务端 `MAX_QUESTION_CHARS`（1000，超出 → 413）；
 *   Enter 发送、Shift+Enter 换行；发送后立即清空（避免重复提交）
 * - **E-04 风格切换**：`fact`（事实，默认）/ `advisor`（参谋）——切换状态由
 *   `aiAssistantStore` 持有（L1-014），本组件只读只写不复制状态
 * - 流中（`streaming`）发送按钮替换为「停止」（调用 store `stop()` 中断在途请求）
 *
 * ✅ 符合 L1-005 / L1-014（状态在全局容器，UI 只渲染与派发意图）
 * ✅ 符合 UI 规范（tokens 取值 / tint 叠加；输入框量级沿用 LoginPage inputStyle）
 */
import { useState, type ChangeEvent, type CSSProperties, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dropdown, borderRadius, colors, spacing, typography } from '@loyshowdown/shared-ui';
import type { AiAnswerStyle } from '../../api/aiAssistant';
import { AI_MAX_QUESTION_CHARS, useAiAssistantStore } from '../../stores/aiAssistantStore';

const STYLE_LABEL_KEY: Record<AiAnswerStyle, string> = {
  fact: 'ai_style_fact',
  advisor: 'ai_style_advisor',
};

/** 输入栏控件共用形态（多行文本域 + 风格选择器同高） */
const controlStyle: CSSProperties = {
  boxSizing: 'border-box',
  padding: '10px 12px',
  borderRadius: borderRadius.ctrl,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  color: colors.text,
  fontSize: typography.bodySmall.fontSize,
  fontFamily: 'inherit',
  outline: 'none',
};

export default function AiComposer() {
  const { t } = useTranslation();

  const style = useAiAssistantStore((s) => s.style);
  const setStyle = useAiAssistantStore((s) => s.setStyle);
  const streaming = useAiAssistantStore((s) => s.streaming);
  const ask = useAiAssistantStore((s) => s.ask);
  const stop = useAiAssistantStore((s) => s.stop);

  const [text, setText] = useState('');

  const canSend = text.trim().length > 0 && !streaming;

  const send = () => {
    const q = text.trim();
    if (!q || streaming) return;
    // 先清空再发：即便未配置 Key（store 静默 return），也不残留草稿造成“已发送”错觉
    setText('');
    void ask(q);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  return (
    <div
      data-testid="ai_composer"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.sm,
        padding: spacing.md,
        borderRadius: borderRadius.lg,
        background: colors.surface,
        border: `1px solid ${colors.border}`,
      }}
    >
      <textarea
        value={text}
        onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        maxLength={AI_MAX_QUESTION_CHARS}
        rows={3}
        placeholder={t('ai_input_placeholder')}
        data-testid="ai_input"
        style={{ ...controlStyle, width: '100%', resize: 'vertical', lineHeight: 1.5 }}
      />

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.sm,
          flexWrap: 'wrap',
        }}
      >
        {/* E-04：风格切换（事实 / 参谋）——复用 Dropdown，选项值即服务端 `style` 枚举 */}
        <Dropdown<AiAnswerStyle>
          value={style}
          options={(['fact', 'advisor'] as AiAnswerStyle[]).map((v) => ({
            value: v,
            label: t(STYLE_LABEL_KEY[v]),
          }))}
          onChange={setStyle}
          disabled={streaming}
          label={t('ai_style')}
          style={{ minWidth: 160 }}
          testId="ai_style"
        />

        <span
          style={{
            ...typography.caption,
            color: colors.textTertiary,
            marginLeft: 'auto',
          }}
        >
          {t('ai_char_count', { used: text.length, max: AI_MAX_QUESTION_CHARS })}
        </span>

        {streaming ? (
          <Button
            variant="secondary"
            size="md"
            onClick={stop}
            data-testid="ai_stop"
          >
            {t('ai_stop')}
          </Button>
        ) : (
          <Button
            variant="primary"
            size="md"
            disabled={!canSend}
            onClick={send}
            data-testid="ai_send"
          >
            {t('ai_send')}
          </Button>
        )}
      </div>
    </div>
  );
}
