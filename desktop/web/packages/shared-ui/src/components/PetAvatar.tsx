/**
 * Pet avatar component with image loading and fallback display.
 * Shows the pet's head icon at its full aspect ratio, or a letter placeholder
 * on a type-colored chip when the image is unavailable.
 *
 * 2026-09-21（用户拍板 · 小头像形态统一）：
 * - **不再铺底色圆盘**：原实现恒定以 `colors.type.normal` 作容器底色（与精灵自身属性
 *   无关，等同灰蓝占位色），在透明头像四周露出一圈圆盘（用户：「把底下的背景去掉」）。
 *   现仅在图片缺失 / 加载失败、显示首字占位时才铺底色。
 * - **不再做圆形裁剪**：原 `borderRadius: '50%' + overflow: hidden + object-fit: cover`
 *   会把方形小头像的四角切掉（用户：「圆形还会裁剪遮挡一部分小头像的图」）。现对齐
 *   Flutter 参考端 `PetAvatarSlot`（`BoxFit.contain`，无裁剪）与 Android `PetHeadImage`
 *   （`ContentScale.Fit`，无底色）口径：`object-fit: contain` 且不裁剪，头像完整显示。
 *   头像所属的「槽位 / 卡片」外观（边框、底色、圆角）由调用方容器决定，本组件只管图。
 *
 * ✅ 符合 L1-007/L1-008（样式取令牌，无反向硬编码）, L3-008（图片懒加载由调用方传 loading）
 */
import React, { useState } from 'react';
import { colors, listCard } from '../theme/tokens';

/** 首字占位圆角比（对齐令牌 listCard 主卡头像 11/44，随尺寸等比推导） */
const PLACEHOLDER_RADIUS_RATIO = listCard.primaryAvatarRadius / listCard.primaryAvatarSize;

/**
 * 精灵小头像的圆角（随尺寸等比推导，与 [PetAvatar] 首字占位同口径）。
 *
 * 供**空槽占位**复用：空槽边框形状必须与同桌位的小头像一致（同为圆角方形），
 * 否则同一行里出现「圆头像 + 圆形空槽」与「方形槽位」混排的形态分叉
 *（2026-09-21 用户拍板：小头像与槽位统一为圆角方形，取消圆形与底色圆盘）。
 */
export function petAvatarRadius(size: number): number {
  return Math.round(size * PLACEHOLDER_RADIUS_RATIO);
}

export interface PetAvatarProps {
  /** URL of the pet head icon */
  src?: string;
  /** Pet name for alt text and fallback initial */
  name: string;
  /** Avatar size in pixels */
  size?: number;
  /** Background color of the letter placeholder (only shown when the image is unavailable) */
  backgroundColor?: string;
  /** Corner radius in pixels of the letter placeholder (defaults to the token ratio) */
  radius?: number;
  /** Custom styles override (applied to both the image and the placeholder container) */
  style?: React.CSSProperties;
  /** Click handler */
  onClick?: () => void;
  /**
   * ADR-293：角标内容（如随机位「?」）。传了就叠在头像角上，不改变头像本体形状；
   * 缺省 = 无角标（现有调用零改动）。
   */
  badge?: React.ReactNode;
  /** 角标位置（默认左上；随机位按用户口径固定左上）。 */
  badgePosition?: 'topLeft' | 'topRight';
  /**
   * 2026-11-22（窄屏战报卡）：尺寸交给父容器决定（宽高 100%），用于「6 个头像按列宽等比收缩」。
   * 传 true 时 `size` 只继续决定首字占位字号与角标偏移，不再写死容器宽高；
   * 缺省 false = 现有固定尺寸行为不变。
   */
  fluid?: boolean;
}

/**
 * Displays a pet's head icon, or the first character of its name when the image is missing.
 * The image is never cropped: it is fitted inside the `size` box (`object-fit: contain`).
 */
export function PetAvatar({
  src,
  name,
  size = 48,
  backgroundColor,
  radius,
  style,
  onClick,
  badge,
  badgePosition = 'topLeft',
  fluid = false,
}: PetAvatarProps): React.ReactElement {
  const [imgError, setImgError] = useState(false);
  const showImage = Boolean(src) && !imgError;

  const containerStyle: React.CSSProperties = {
    // fluid：容器尺寸由父级决定（父级负责 flex/aspect-ratio），本组件只填满
    width: fluid ? '100%' : size,
    height: fluid ? '100%' : size,
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: onClick ? 'pointer' : undefined,
    // 占位态才有底色 / 圆角；图片态保持透明无形状，避免遮挡或裁剪头像本身
    ...(showImage
      ? null
      : {
          borderRadius: radius ?? Math.round(size * PLACEHOLDER_RADIUS_RATIO),
          backgroundColor: backgroundColor ?? colors.type.normal,
          overflow: 'hidden',
        }),
    ...style,
  };

  const avatar = (
    <div
      style={containerStyle}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={
        onClick
          ? (e: React.KeyboardEvent) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
    >
      {showImage ? (
        <img
          src={src}
          alt={name}
          // L3-008：懒加载——长列表（如玩家榜 200 行 × 10 头像）不一次性急加载
          loading="lazy"
          style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
          onError={() => setImgError(true)}
        />
      ) : (
        <span
          style={{
            color: '#FFFFFF', /* @theme-fixed: 头像底色由图片/属性决定，文字固定白 */
            fontSize: size * 0.4,
            fontWeight: 700,
          }}
        >
          {name.charAt(0).toUpperCase()}
        </span>
      )}
    </div>
  );

  // 无角标 → 保持原样返回（现有调用零改动）。
  if (!badge) return avatar;

  // 角标替位：
  // 外层单独建定位上下文，**不能放进头像容器**——占位态容器有 `overflow: hidden`
  //（首字占位需要裁圆角），放里面会把角标裁掉。
  const offset = Math.max(2, Math.round(size * 0.08));
  return (
    <div
      style={{
        position: 'relative',
        width: fluid ? '100%' : size,
        height: fluid ? '100%' : size,
        flexShrink: 0,
      }}
    >
      {avatar}
      <span
        style={{
          position: 'absolute',
          [badgePosition === 'topRight' ? 'right' : 'left']: -offset,
          top: -offset,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          pointerEvents: 'none',
        }}
      >
        {badge}
      </span>
    </div>
  );
}
