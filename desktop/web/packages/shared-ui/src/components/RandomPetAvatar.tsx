/**
 * RandomPetAvatar — 随机精灵小头像（2026-11-01 新增 · 补齐随机槽的小头像层级）。
 *
 * 口径（用户 2026-11-01）：「随机精灵完全可以展示小爪子和属性图标，对标小头像的组件」
 * →「不要背景色，用实心的爪子和真实的属性图标」。
 *
 * 因此本组件**只画图**，不自带底色 / 描边 / 圆角——槽位外观（边框、底板、圆角）一律由
 * 调用方容器决定，与 `PetAvatar` 的契约完全一致（后者也不铺底色、不做裁剪），
 * 这样随机槽与同排真实小头像共享同一个外壳，不会出现「方/圆混排」或「随机槽多一个框」。
 *
 * 图形：
 * - 实心主色爪印（几何取自 lucide `paw-print`，`fill` 实心；shared-ui 不引图标库依赖）
 * - 右上角标 = 真实属性图标 `TypeIcon`（`size * 0.4`，下限 14px 对齐 UI 规范紧凑角标最小尺寸）；
 *   纯随机（未指定属性）→ 主色「?」圆点，**不伪造属性**
 *
 * ✅ 符合 L1-003（纯展示）、L1-007/L1-008（令牌取色，无反向硬编码）、
 *    L2-011（随机槽头像唯一实现）、UI 规范 3.3（属性只用 TypeIcon，禁止纯文字/英文枚举）
 */
import type { CSSProperties } from 'react';
import { colors } from '../theme/tokens';
import { TypeIcon } from './TypeIcon';

export interface RandomPetAvatarProps {
  /** 指定属性（英文枚举，如 grass/fire）；null / 缺省 = 纯随机（角标显示「?」） */
  type?: string | null;
  /** 边长（与 `PetAvatar` 同口径；紧凑场景建议 ≥ 32，角标下限 14px） */
  size?: number;
  /**
   * 尺寸由父级决定（宽高 100%）：与 `PetAvatar` 的 `fluid` **同口径**（2026-11-24 补齐）。
   * 用于网格 / 百分比容器（首页出战行 7 格滑动缩放），组件内部元素全部按父级百分比排版。
   */
  fluid?: boolean;
  /** 悬停 / 无障碍标签（调用方传 i18n 文案，缺省中文） */
  label?: string;
  /** 自定义样式覆盖（尺寸类样式勿覆盖，会破坏角标定位） */
  style?: CSSProperties;
  /** 点击回调（只读场景不传） */
  onClick?: () => void;
}

/** 角标边长：随尺寸等比（0.4，对齐 Android），下限 14px（UI 规范紧凑角标最小尺寸） */
function badgeSizeOf(size: number): number {
  return Math.min(Math.max(Math.round(size * 0.4), 14), Math.round(size * 0.5));
}

/** 爪印不透明度：主色淡化 65%（用户 2026-11-01「爪子颜色可以淡一点」；实心 primary 太重，
 *  用 fill-opacity 而非 color-mix 以兼容 SVG 属性口径，视觉等价） */
const PAW_OPACITY = 0.65;

/**
 * 实心主色爪印（对称四趾 + 掌垫）。
 *
 * 不用 lucide `paw-print` 的描边路径去填色：那条路径只描边时是对的，改用 `fill` 实心后
 * 趾头缩成三个小点、掌垫变成斜置团块（大尺寸尤其难看）。这里按 Material `Pets`
 * （Android 空槽/随机槽用的就是 `Icons.Filled.Pets` 实心爪）的形状重绘，跨端同形。
 */
function PawGlyph({ size }: { size: number | string }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={colors.primary}
      fillOpacity={PAW_OPACITY}
      aria-hidden="true"
    >
      {/* 掌垫 */}
      <ellipse cx="12" cy="16.2" rx="6.2" ry="5.2" />
      {/* 四趾（由内向外逐渐收小、略微外张） */}
      <ellipse cx="10.1" cy="6.6" rx="2.35" ry="3" transform="rotate(-8 10.1 6.6)" />
      <ellipse cx="14.6" cy="6.6" rx="2.35" ry="3" transform="rotate(8 14.6 6.6)" />
      <ellipse cx="5.7" cy="10.2" rx="2.15" ry="2.75" transform="rotate(-24 5.7 10.2)" />
      <ellipse cx="18.9" cy="10.2" rx="2.15" ry="2.75" transform="rotate(24 18.9 10.2)" />
    </svg>
  );
}

/** 随机精灵小头像：实心爪印 + 右上真实属性图标（无底色 / 无描边，外壳交给调用方容器） */
export function RandomPetAvatar({
  type = null,
  size = 48,
  fluid = false,
  label = '随机精灵',
  style,
  onClick,
}: RandomPetAvatarProps): React.ReactElement {
  const badge = badgeSizeOf(size);
  const inset = Math.max(0, Math.round(size * 0.02));
  /** fluid：所有内部尺寸按父级百分比（爪印 66% / 角标 40% / 内缩 2%），与数值口径视觉等价 */
  const badgeStyle: CSSProperties = fluid
    ? { width: '40%', height: '40%' }
    : { width: badge, height: badge };
  return (
    <div
      data-testid="random_pet_avatar"
      title={label}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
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
      style={{
        position: 'relative',
        width: fluid ? '100%' : size,
        height: fluid ? '100%' : size,
        flexShrink: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        cursor: onClick ? 'pointer' : undefined,
        ...style,
      }}
    >
      {fluid ? (
        <span style={{ width: '66%', height: '66%', display: 'inline-flex' }}>
          <PawGlyph size="100%" />
        </span>
      ) : (
        <PawGlyph size={Math.round(size * 0.66)} />
      )}
      <span
        style={{
          position: 'absolute',
          top: fluid ? '2%' : inset,
          right: fluid ? '2%' : inset,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          ...badgeStyle,
        }}
      >
        {type ? (
          <TypeIcon
            type={type}
            size={badge}
            style={fluid ? { width: '100%', height: '100%' } : undefined}
          />
        ) : fluid ? (
          <span
            style={{
              width: '100%',
              height: '100%',
              borderRadius: '50%',
              background: colors.primary,
              color: colors.onPrimary,
              fontSize: 11,
              fontWeight: 700,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            ?
          </span>
        ) : (
          <span
            style={{
              width: badge,
              height: badge,
              borderRadius: '50%',
              background: colors.primary,
              color: colors.onPrimary,
              fontSize: Math.round(badge * 0.62),
              fontWeight: 700,
              lineHeight: `${badge}px`,
              textAlign: 'center',
            }}
          >
            ?
          </span>
        )}
      </span>
    </div>
  );
}
