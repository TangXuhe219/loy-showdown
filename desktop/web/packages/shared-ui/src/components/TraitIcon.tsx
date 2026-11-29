/**
 * TraitIcon — 特性图标组件（对齐 Flutter lib/widgets/trait_icon.dart）。
 *
 * 加载优先级（3 级回退）：
 * 1. iconUrl（完整 URL，Web 端 Bwiki/CDN；Flutter 端为 assets 路径）
 * 2. 加载失败 → 中性色圆 + 特性名首字
 *
 * 与 SkillIcon 差异：特性无属性色，兜底用中性灰（非属性色）。
 *
 * ✅ 符合 L1-003（纯展示）、L1-007/008（色值取自 tokens）、L3-008（图片懒加载）
 */
import { useState } from 'react';
import type { CSSProperties } from 'react';
import { colors } from '../theme/tokens';

export interface TraitIconProps {
  /** 特性图标 URL（可空，缺失直接兜底） */
  iconUrl?: string | null;
  /** 特性名（兜底首字来源） */
  name: string;
  /** 图标边长（正方形，默认 32） */
  size?: number;
  /** 自定义样式覆盖 */
  style?: CSSProperties;
}

/** 特性图标 */
export function TraitIcon({ iconUrl, name, size = 32, style }: TraitIconProps): React.ReactElement {
  const [failed, setFailed] = useState(false);
  const showImage = iconUrl && !failed;

  const boxStyle: CSSProperties = {
    width: size,
    height: size,
    borderRadius: '50%',
    overflow: 'hidden',
    background: colors.surfaceSecondaryStrong, // 中性色兜底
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
        <span style={{ color: colors.textSecondary, fontSize: size * 0.4, fontWeight: 700 }}>
          {name.charAt(0)}
        </span>
      )}
    </div>
  );
}
