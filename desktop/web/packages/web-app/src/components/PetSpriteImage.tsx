/**
 * 精灵立绘组件（Web 端，对齐 Flutter lib/widgets/pet_sprite_image.dart）。
 *
 * 加载优先级（**不经过 Bwiki icon_url**，错误 URL 从源头消除，2026-08-24 阶段一）：
 * 1. 本地打包立绘 `/assets/sprites/pets/JL_*.webp`（主源，图鉴列表 default 形态 100% 命中，离线可用）
 * 2. 同家族 default 形态立绘（对齐 Flutter _SpriteLoadFallback：精确形态立绘加载失败时，
 *    回退到家族基础形态立绘——variant/leader 形态本地未打包，但家族 default 必已打包）
 * 3. S2/R2 CDN 兜底（本地打包完全未覆盖的形态；内容与主源同源同文件）
 * 4. 首字占位（全部失败时，对齐 Flutter _Placeholder）
 *
 * 缩略图通道（preferThumb，2026-09-02 新增）：图鉴网格等小尺寸场景（展示 ≤120px）
 * 传 preferThumb 优先加载 256px 缩略图（thumb/ 子目录，单张 ~8KB vs 原图 ~67KB），
 * URL 链 = thumb本地 → thumbCDN → 原图本地 → 原图CDN → 占位（缩略图缺失自动回退原图）；
 * 详情页等大图场景不传，保持全原图链。
 *
 * 名称解析（familyName + form → JL_拼音）在数据层 petCatalog.spriteAssetNameOf，
 * 本组件仅消费解析结果做 URL 回退切换，符合 L1-003（UI 仅渲染）。
 *
 * 实际实现效果（2026-08-24 实测）：
 * - 图鉴列表 default 形态：本地路径直接命中，零网络请求；
 * - variant/leader 主形态（53 个家族，如 鸭吉吉/加油蟹）：精确立绘本地未打包 →
 *   自动回退家族 default 立绘（本地命中，与 Flutter 行为一致）；
 * - 本地与 CDN 均失败：显示精灵名首字。
 *
 * ✅ 符合 L1-003（纯展示）、L3-008（图片懒加载）、L2-011（组件复用）
 */
import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { petSpriteUrlChain } from '../data/petCatalog';
import type { PetFormEntry } from '../data/petCatalog';

export interface PetSpriteImageProps {
  /** 家族名（非首领形态的映射 key 前缀；leader 形态改用 form.petName） */
  familyName: string;
  /** 精灵形态 */
  form: PetFormEntry;
  /** contain=完整显示不裁剪，cover=铺满裁剪（默认 contain，对齐 Flutter BoxFit.contain） */
  contain?: boolean;
  /** 占位块背景色（默认属性色背景，对齐 Flutter 立绘横幅底色） */
  fallbackBg?: string;
  /** 占位字色（默认白色） */
  fallbackFg?: string;
  /** 覆盖样式（透传给 img / 占位块，如 borderRadius） */
  style?: CSSProperties;
  /**
   * 小尺寸场景（展示 ≤120px，如网格卡片/列表头像）优先加载 256px 缩略图，
   * 减少下载与解码开销（1024px 原图仅详情大图需要）。缺省 false 保持原图链。
   */
  preferThumb?: boolean;
}

/**
 * 立绘 URL 候选链见 `data/petCatalog.petSpriteUrlChain`（唯一实现，分享图 Canvas 共用；
 * 本组件只管「逐级 onError 前进」，不再自带一份链式构造）。
 */
/** 精灵立绘：缩略图（可选）→ 本地 → 家族 default → S2/R2 → 首字占位（不经过 Bwiki） */
export function PetSpriteImage({
  familyName,
  form,
  contain = true,
  fallbackBg,
  fallbackFg = '#FFFFFF',
  style,
  preferThumb = false,
}: PetSpriteImageProps): React.ReactElement {
  const urls = useMemo(
    () => petSpriteUrlChain(familyName, form, preferThumb),
    [familyName, form, preferThumb],
  );
  // 当前尝试的 URL 下标（onError 逐级前进；越界即全部失败 → 占位）
  const [idx, setIdx] = useState(0);
  const failed = urls.length === 0 || idx >= urls.length;

  const boxStyle: CSSProperties = {
    width: '100%',
    height: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    ...style,
  };

  if (failed) {
    return (
      <div style={{ ...boxStyle, background: fallbackBg, color: fallbackFg }}>
        <span style={{ fontSize: 30, fontWeight: 700 }}>{form.petName.charAt(0)}</span>
      </div>
    );
  }

  return (
    <img
      src={urls[idx]}
      alt={form.petName}
      loading="lazy"
      onError={() => setIdx((i) => i + 1)}
      style={{ width: '100%', height: '100%', objectFit: contain ? 'contain' : 'cover', ...style }}
    />
  );
}
