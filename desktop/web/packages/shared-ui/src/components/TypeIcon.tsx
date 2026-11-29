/**
 * TypeIcon — 属性图标组件（对齐 Flutter lib/widgets/type_icon.dart）。
 *
 * 从 `${BASE_URL}assets/icons/type/large/{type}.webp` 加载属性图标（19 张，见 tools/sync_web_assets.py），
 * 加载失败回退属性色小方块（对齐 Flutter TypeIcon 兜底）。
 * 属性图仅用于数据可视化 / 属性标识场景（L1-007 属性色约束）。
 *
 * 2026-09-02 修复：原硬编码根路径 `/assets/...` 在 Vite base='/app/'（生产 /app/、dev 同源）
 * 下 404/失败 → 改用 import.meta.env.BASE_URL 前缀（与 wasm loader 同策略）。
 *
 * ✅ 符合 L1-003（纯展示）、L1-008（资源路径集中）、L3-008（懒加载）
 */
import { useState } from 'react';
import type { CSSProperties } from 'react';
import { getTypeColor } from '../theme/typeColors';

/** 资源前缀（对齐 Vite base：dev/prod 均为 '/app/'；无 base 时回落 '/'）。
 *  窄转换读取：shared-ui 独立 typecheck 无 vite/client 类型，且不增强全局 ImportMeta
 *  以免与宿主 app 的 vite/client 声明合并冲突。 */
const ASSET_BASE = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';

export interface TypeIconProps {
  /** 属性英文枚举名（如 normal / grass / fire） */
  type: string;
  /** 图标边长（正方形，默认 20，确保视觉可辨识；紧凑场景用 14） */
  size?: number;
  /** 属性名国际化函数（如 (type) => t(`type_name_${type}`)），不传则使用默认中文标签 */
  labelFn?: (type: string) => string;
  /** 自定义样式覆盖 */
  style?: CSSProperties;
}

/** 属性图标：图片 + 失败回退属性色块 */
export function TypeIcon({ type, size = 20, labelFn, style }: TypeIconProps): React.ReactElement {
  const [failed, setFailed] = useState(false);
  const info = getTypeColor(type);
  const label = labelFn ? labelFn(type) : info.label;

  const boxStyle: CSSProperties = {
    width: size,
    height: size,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    flexShrink: 0,
    ...style,
  };

  return (
    <span title={label} style={boxStyle}>
      {failed ? (
        <span
          style={{
            width: size * 0.5,
            height: size * 0.5,
            borderRadius: '50%',
            background: info.color,
            display: 'inline-block',
          }}
        />
      ) : (
        <img
          src={`${ASSET_BASE}assets/icons/type/large/${type}.webp`}
          alt={label}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          style={{ width: '100%', height: '100%', objectFit: 'contain' }}
        />
      )}
    </span>
  );
}
