/**
 * BuffIcon — Buff/Mark/Debuff 图标组件（对齐 Flutter lib/widgets/buff_icon.dart）。
 *
 * 加载优先级：
 * 1. iconUrl（完整 URL）加载图标
 * 2. 加载失败/缺失 → 分组色背景 + 术语名首字
 *
 * 兜底色（displayGroup，对齐 Flutter）：
 * - buff 增益 → 确认绿  success
 * - debuff 减益 → 一级警示红 error
 * - mark 印记 → 品牌雾蓝 primary
 * - weather 天气 → 二级警示橙 warning
 * - other 其他 → 中性灰 textTertiary
 *
 * ✅ 符合 L1-003（纯展示）、L1-007/008（色值取自 tokens）、L3-008（图片懒加载）
 */
import { useState } from 'react';
import type { CSSProperties } from 'react';
import { colors } from '../theme/tokens';

/** 效果分组（决定兜底色） */
export type BuffDisplayGroup = 'buff' | 'debuff' | 'mark' | 'weather' | 'other';

export interface BuffIconProps {
  /** 图标 URL（可空，缺失直接兜底） */
  iconUrl?: string | null;
  /** 术语名（兜底首字来源） */
  name: string;
  /** 效果分组（默认 other） */
  displayGroup?: BuffDisplayGroup;
  /** 图标边长（正方形，默认 32） */
  size?: number;
  /** 自定义样式覆盖 */
  style?: CSSProperties;
}

/** 分组 → 兜底色 */
const groupColors: Record<BuffDisplayGroup, string> = {
  buff: colors.success,
  debuff: colors.error,
  mark: colors.primary,
  weather: colors.warning,
  other: colors.textTertiary,
};

/** Buff/Mark/Debuff 图标 */
export function BuffIcon({
  iconUrl,
  name,
  displayGroup = 'other',
  size = 32,
  style,
}: BuffIconProps): React.ReactElement {
  const [failed, setFailed] = useState(false);
  const showImage = iconUrl && !failed;

  const boxStyle: CSSProperties = {
    width: size,
    height: size,
    borderRadius: '50%',
    overflow: 'hidden',
    background: groupColors[displayGroup], // 分组兜底色
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    ...style,
  };

  return (
    <div style={boxStyle}>
      {showImage ? (
        <img
          src={iconUrl!}
          alt={name}
          loading="lazy"
          onError={() => setFailed(true)}
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
        />
      ) : (
        <span style={{ color: '#FFFFFF', /* @theme-fixed: 图标底色由 buff 语义决定，文字固定白 */ fontSize: size * 0.4, fontWeight: 700 }}>
          {name.charAt(0)}
        </span>
      )}
    </div>
  );
}
