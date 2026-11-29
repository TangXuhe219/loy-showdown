/**
 * TagEditor — 标签编辑器（受控组件，对齐 Flutter lib/widgets/tag_editor.dart）。
 *
 * 数据流（受控模式）：
 * - selectedTags 由父组件持有并驱动重建；本组件不修改入参集合
 * - 任何增删都以「新的 Set」通过 onChanged 回调父组件
 * - 输入框文本为组件内部局部状态（不涉及标签数据流）
 *
 * 视觉规范（HarmonyOS Design）：
 * - 默认标签选中态：品牌 12% 淡底 + 品牌色文字 w600；未选：一级文本 w400
 * - 自定义标签（不在默认列表中的已选标签）：`#标签名` + ✕ 删除
 * - 底部输入框：回车或点击加号添加（去重、去空）
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取自 tokens）、L2-006（参数化）
 */
import { useState } from 'react';
import type { KeyboardEvent } from 'react';
import { colors, spacing } from '../theme/tokens';

export interface TagEditorProps {
  /** 当前已选标签集合（父组件持有） */
  selectedTags: Set<string>;
  /** 可选的默认标签列表（以 chip 展示，可点选/取消） */
  defaultTags: string[];
  /** 标签变更回调（新 Set） */
  onChanged: (next: Set<string>) => void;
  /** 区域标题文案（默认"标签"） */
  labelText?: string;
  /** 删除标签按钮 aria 模板（{tag} 占位符；i18next 在本包不可达，调用方传 t('…')） */
  deleteTagAriaLabelTemplate?: string;
  /** 自定义标签输入框占位文案（调用方传 t('…')） */
  inputPlaceholder?: string;
  /** 添加标签按钮 aria 文案（调用方传 t('…')） */
  addTagAriaLabel?: string;
}

/** 标签编辑器 */
export function TagEditor({
  selectedTags,
  defaultTags,
  onChanged,
  labelText = '标签',
  deleteTagAriaLabelTemplate = '删除标签 {tag}',
  inputPlaceholder = '输入自定义标签…',
  addTagAriaLabel = '添加标签',
}: TagEditorProps): React.ReactElement {
  // 自定义标签输入框（组件内部局部状态）
  const [input, setInput] = useState('');

  /** 切换默认标签选中态（复制新 Set，父组件驱动重建） */
  const toggleDefault = (tag: string) => {
    const next = new Set(selectedTags);
    if (next.has(tag)) {
      next.delete(tag);
    } else {
      next.add(tag);
    }
    onChanged(next);
  };

  /** 移除自定义标签 */
  const removeTag = (tag: string) => {
    const next = new Set(selectedTags);
    next.delete(tag);
    onChanged(next);
  };

  /** 添加自定义标签（去空、去重） */
  const addTag = () => {
    const tag = input.trim();
    if (!tag || selectedTags.has(tag)) return;
    onChanged(new Set(selectedTags).add(tag));
    setInput('');
  };

  /** 回车添加 */
  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addTag();
    }
  };

  // 自定义标签 = 已选但不在默认列表中的标签
  const customTags = [...selectedTags].filter((t) => !defaultTags.includes(t));

  return (
    <div>
      <div
        style={{
          fontSize: 13,
          fontWeight: 600,
          letterSpacing: -0.13,
          color: colors.textSecondary,
          marginBottom: spacing.sm,
        }}
      >
        {labelText}
      </div>

      {/* 默认标签 + 自定义标签 chips */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, rowGap: 4, marginBottom: spacing.sm }}>
        {defaultTags.map((tag) => {
          const selected = selectedTags.has(tag);
          return (
            <span
              key={tag}
              role="button"
              tabIndex={0}
              onClick={() => toggleDefault(tag)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  toggleDefault(tag);
                }
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '4px 12px',
                borderRadius: 999,
                fontSize: 12,
                cursor: 'pointer',
                userSelect: 'none',
                transition: 'all 0.15s ease',
                // 选中：品牌 12% 淡底 + 品牌字 w600；未选：一级文本 w400
                background: selected ? colors.primarySoft : 'transparent',
                color: selected ? colors.primary : colors.text,
                fontWeight: selected ? 600 : 400,
                border: `1px solid ${selected ? 'transparent' : colors.border}`,
              }}
            >
              {tag}
            </span>
          );
        })}
        {/* 自定义标签：带删除按钮 */}
        {customTags.map((tag) => (
          <span
            key={tag}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '4px 8px 4px 12px',
              borderRadius: 999,
              fontSize: 12,
              fontWeight: 500,
              color: colors.text,
              background: colors.surfaceSecondaryStrong,
              border: `1px solid ${colors.border}`,
            }}
          >
            #{tag}
            <button
              aria-label={deleteTagAriaLabelTemplate.replace('{tag}', tag)}
              onClick={() => removeTag(tag)}
              style={{
                border: 'none',
                background: 'transparent',
                color: colors.textSecondary,
                width: 16,
                height: 16,
                borderRadius: '50%',
                fontSize: 10,
                lineHeight: 1,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 0,
              }}
            >
              ✕
            </button>
          </span>
        ))}
      </div>

      {/* 自定义标签输入框 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
        <input
          type="text"
          value={input}
          placeholder={inputPlaceholder}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          style={{
            flex: 1,
            padding: '8px 12px',
            borderRadius: 10,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            fontSize: 13,
            color: colors.text,
            outline: 'none',
            minWidth: 0,
          }}
        />
        <button
          onClick={addTag}
          style={{
            border: 'none',
            background: colors.primary,
            color: colors.onPrimary,
            width: 32,
            height: 32,
            borderRadius: 10,
            fontSize: 18,
            lineHeight: 1,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            transition: 'background 0.15s ease',
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = colors.primaryHover;
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = colors.primary;
          }}
          aria-label={addTagAriaLabel}
        >
          +
        </button>
      </div>
    </div>
  );
}
