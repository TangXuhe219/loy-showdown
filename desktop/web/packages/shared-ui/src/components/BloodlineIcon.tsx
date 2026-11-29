/**
 * BloodlineIcon — 血脉图标组件（对齐 Flutter lib/widgets/bloodline_icon.dart）。
 *
 * 从 `assets/icons/bloodline/` 加载真实血脉图标 PNG（25 枚六边形徽章，与参考端同步）。
 * 文件名映射规则（对齐 Flutter _assetPathFor）：
 * - 首领血脉（type=null）：`bloodline_leader_shouling.png`
 * - 地面系特殊处理：`bloodline_ground_1.png`（资源文件带 `_1` 后缀）
 * - 其他按 `bloodline_{type}.png` 规则映射（special_qiyi / special_wuran / unknown_1 等扩展血脉同名可用）
 * - 加载失败回退首字徽章（type 首字符；首领用「领」）
 *
 * 用户确认语义（Flutter 端 2026-07-27）：血脉选择用真实图标 + 属性文字，无对勾、无「血脉」二字。
 *
 * 路径策略对齐 TypeIcon：`import.meta.env.BASE_URL` 前缀（Vite base='/app/' 下不 404）。
 *
 * 消费位（8 处）由后续会话接线（PlazaLineupDetail 本地 BloodlineBadge 替换等），本批只落组件+资产。
 */

import { useState, type CSSProperties } from 'react';
import { getTypeColor } from '../theme/typeColors';

/** 资源前缀（对齐 Vite base：dev/prod 均为 '/app/'；无 base 时回落 '/'）。
 *  窄转换读取：shared-ui 独立 typecheck 无 vite/client 类型，且不增强全局 ImportMeta
 *  以免与宿主 app 的 vite/client 声明合并冲突。 */
const ASSET_BASE = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';

/** 根据血脉类型名返回资源文件名（对齐 Flutter BloodlineIcon._assetPathFor）。 */
export function bloodlineAssetFile(type: string | null | undefined): string {
  if (!type || type === 'leader') return 'bloodline_leader_shouling.png';
  if (type === 'ground') return 'bloodline_ground_1.png';
  return `bloodline_${type}.png`;
}

export interface BloodlineIconProps {
  /** 血脉类型名（如 fire / water / special_qiyi）；null/undefined = 首领血脉 */
  type: string | null;
  /** 图标边长（默认 20，适配 ChoiceChip 内行内图标） */
  size?: number;
  /** 自定义样式覆盖 */
  style?: CSSProperties;
  /** 首领血脉兜底徽章字（图标加载失败且 type 为空时；i18next 在本包不可达，调用方传 t('…')） */
  leaderFallbackChar?: string;
}

/** 血脉图标：PNG + 首字兜底。 */
export function BloodlineIcon({ type, size = 20, style, leaderFallbackChar = '领' }: BloodlineIconProps): React.ReactElement {
  const [failed, setFailed] = useState(false);
  const key = type ?? 'leader';
  const tint = getTypeColor(type ?? 'normal').color;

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

  if (failed) {
    // 首字兜底：血脉类型首字符徽章（首领用「领」），底色取属性色淡染。
    return (
      <span
        title={key}
        style={{
          ...boxStyle,
          borderRadius: size * 0.22,
          background: `${tint}26`,
          color: tint,
          fontSize: Math.max(9, size * 0.55),
          fontWeight: 700,
          lineHeight: 1,
        }}
      >
        {(type ?? leaderFallbackChar).slice(0, 1).toUpperCase()}
      </span>
    );
  }

  return (
    <img
      src={`${ASSET_BASE}assets/icons/bloodline/${bloodlineAssetFile(type)}`}
      width={size}
      height={size}
      alt={key}
      title={key}
      loading="lazy"
      onError={() => setFailed(true)}
      style={{ ...boxStyle, objectFit: 'contain' }}
    />
  );
}
