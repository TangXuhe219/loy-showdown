/**
 * 共鸣魔法图标（对齐 Flutter ResonanceMagicIcon · pet_avatar_row.dart L486-533）。
 *
 * - 主路径：seed 数据 icon_local_path（"icons/resonance_magics/7010010.webp"）→ public 资源
 *   （2026-09-08 自参考库 assets/ 同步 7 枚 webp 到 public/assets/icons/resonance_magics/）
 * - 加载失败 / 路径缺失兜底：金色皇冠（对齐 Flutter Icons.workspace_premium #D4AF37）
 * - magic null = 未选择共鸣魔法（对齐 Flutter 渲染空占位，保持行内布局稳定）
 *
 * 分层：components 层纯渲染，无业务逻辑；magic 由调用方从 seedDataSource 查出。
 */
import { useState } from 'react';
import { Crown } from 'lucide-react';
import { assetUrl } from '../../utils/assetPath';

/** 最小契约（ResonanceMagicData 的 icon_local_path 为 index-signature unknown，此处收窄） */
export interface ResonanceMagicIconSource {
  name: string;
  icon_local_path?: unknown;
}

export default function ResonanceMagicIcon({
  magic,
  size = 24,
  fluid = false,
}: {
  magic: ResonanceMagicIconSource | null;
  /** 图标边长 px（对齐 Flutter size 参数） */
  size?: number;
  /**
   * 尺寸由父级决定（宽高 100%，2026-11-24 新增）：与 `PetAvatar` / `RandomPetAvatar` 的
   * `fluid` 同口径，用于百分比容器（首页出战行第 7 格随网格缩放）；此时 `size` 仅作兜底。
   */
  fluid?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  /** 实际边长样式（fluid = 填满父级） */
  const dim = fluid ? '100%' : size;
  if (!magic) {
    return <span style={{ width: dim, height: dim, display: 'inline-block', flexShrink: 0 }} />;
  }
  const path = typeof magic.icon_local_path === 'string' && magic.icon_local_path ? magic.icon_local_path : null;
  const src = path ? assetUrl(`/assets/${path}`) : null;
  if (!src || failed) {
    return (
      <Crown
        size={Math.round(size * 0.9)}
        color="#D4AF37"
        style={{ width: dim, height: dim, flexShrink: 0 }}
        aria-label={magic.name}
      />
    );
  }
  return (
    <img
      src={src}
      alt={magic.name}
      title={magic.name}
      width={size}
      height={size}
      onError={() => setFailed(true)}
      style={{ width: dim, height: dim, objectFit: 'contain', flexShrink: 0 }}
    />
  );
}
