/**
 * 特性评级图鉴板纯函数（2026-10-14 社区评级改版：速度线式档区表 + 评价解锁制）
 *
 * 口径（用户 2026-10-13/14 拍板）：
 * - **只有自己评价过的特性才显示**（my_tier != null = 解锁；盲评揭晓的图鉴延伸）；
 * - 档区按**我的评级**（my_tier）分组（2026-10-14 修订：共识分在冷启动期被低票
 *   贝叶斯收缩拉向先验（≈74 分）全挤「顶级」档，评了没分化没反馈——按我的评级
 *   分组评价后即时归位，反馈即时；社区共识分/置信度保留在详情浮窗呈现）；
 * - 评满（全部解锁）触发完成仪式「恭喜你解锁了全部的特性图标」（替代历史 1000 币）；
 * - 档位边界 = 服务端 TIER_SCORE_ANCHORS [_,22,40,60,78,92] 的反推（≥78→夯 …）。
 * ✅ 符合 L1-003（纯逻辑）、L2-004（可单测）、F12（无状态）
 */
import type { TraitRatingRow } from '../api/traitQuiz';

/** 共识分 → 档位（5=夯 … 1=拉完了；对齐服务端锚点反推，改档须两端同步）。 */
export function scoreToTier(score: number): number {
  if (score >= 78) return 5;
  if (score >= 60) return 4;
  if (score >= 40) return 3;
  if (score >= 22) return 2;
  return 1;
}

/** 档区（tier = 我的评级 5~1；无 0 区——解锁行必有 my_tier）。 */
export interface RatingTierSection {
  tier: number;
  /** 区内社区共识分区间（浮窗锚点/展示用；无分为 0,0）。 */
  min: number;
  max: number;
  entries: TraitRatingRow[];
}

/** 图鉴视角（2026-10-14 用户拍板）：community=社区共识分层（默认）；mine=按
 * 我的评级档分组——系统性回顾/修改自己的评价（点击瓦片进浮窗改票即时归位）。 */
export type RatingBoardMode = 'community' | 'mine';

/** 图鉴板视图模型。 */
export interface RatingBoard {
  /** 档区 5→1 + 暂无共识区（只含有条目的区，档降序）。 */
  sections: RatingTierSection[];
  /** 已解锁（评过）条数。 */
  ratedCount: number;
  /** 未解锁条数。 */
  lockedCount: number;
  /** 全部解锁（评满 → 完成仪式横幅）。 */
  allUnlocked: boolean;
}

/** 构建图鉴板：解锁行分档分组，未解锁只计数。
 * community：≥10 票共识分反推档 / <10 票多数票兜底；mine：直接按 my_tier 分组。 */
export function buildRatingBoard(
  rows: TraitRatingRow[],
  mode: RatingBoardMode = 'community',
): RatingBoard {
  const unlocked = rows.filter((r) => r.my_tier != null);
  const buckets = new Map<number, TraitRatingRow[]>();
  for (const r of unlocked) {
    /* 分档依据（2026-10-14 用户拍板「多数票兜底」终版，覆盖同日 my_tier 分档
       与沉区两版中间态）：≥10 票走共识分反推档（聚合 v2 不受影响）；<10 票的
       共识分被贝叶斯收缩拉向全局先验（冷启动全挤同档）→ 用简单多数票档位
       （consensus_tier 众数）兜底分层；无票/无众数沉 0 区。 */
    const tier =
      mode === 'mine'
        ? r.my_tier ?? 0
        : r.total_votes >= 10
          ? r.consensus_score != null ? scoreToTier(r.consensus_score) : 0
          : r.consensus_tier ?? 0;
    const list = buckets.get(tier) ?? [];
    list.push(r);
    buckets.set(tier, list);
  }
  const order = [...buckets.keys()].sort((a, b) => b - a);
  const sections: RatingTierSection[] = order.map((tier) => {
    const entries = (buckets.get(tier) ?? []).sort(
      (a, b) => (b.consensus_score ?? -1) - (a.consensus_score ?? -1),
    );
    const scores = entries.map((e) => e.consensus_score).filter((s): s is number => s != null);
    return {
      tier,
      min: scores.length ? Math.min(...scores) : 0,
      max: scores.length ? Math.max(...scores) : 0,
      entries,
    };
  });
  return {
    sections,
    ratedCount: unlocked.length,
    lockedCount: rows.length - unlocked.length,
    allUnlocked: rows.length > 0 && unlocked.length === rows.length,
  };
}

/**
 * 未评瓦片随机序（ADR-130 口径①，2026-10-15）：未评区按随机序渲染——若按名字/
 * 票数等任何稳定顺序排列，排序本身就是评分信息泄漏（盲评延伸）。Fisher-Yates
 * 纯函数，返回新数组不改输入；rng 可注入（测试用确定性序列）。
 */
export function shuffleUnrated<T>(rows: T[], rng: () => number = Math.random): T[] {
  const out = rows.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/**
 * 未评池排序（2026-10-25 用户拍板）：**爆料期特性整体置顶**（新赛季窗口优先收票），
 * 组内仍按进页洗牌序——ADR-130 口径①的防排序泄漏不破：爆料身份本就由瓦片「爆」
 * 角标公开，且爆料行没有共识数据，置顶只暴露「这是未上线的新特性」。
 *
 * `order` = 进页洗牌序（trait_name → 序号）；洗牌后才新增的行缺省 0，落在本组最前
 * （沿用旧口径的可接受边缘）。返回新数组，不改输入。
 */
export function orderUnratedPool<T extends { trait_name: string; is_spoiler?: boolean }>(
  rows: T[],
  order: ReadonlyMap<string, number>,
): T[] {
  const groupOf = (r: T) => (r.is_spoiler ? 0 : 1);
  return rows.slice().sort((a, b) => {
    const byGroup = groupOf(a) - groupOf(b);
    if (byGroup !== 0) return byGroup;
    return (order.get(a.trait_name) ?? 0) - (order.get(b.trait_name) ?? 0);
  });
}

// ── 分享卡固定画幅布局（2026-10-14 用户拍板：竖版 3:4 固定，内部自适应铺满）──

/** 分享卡固定画幅 900×1200（3:4；导出 @2x = 1800×2400）。 */
export const SHARE_CARD_W = 900;
export const SHARE_CARD_H = 1200;

/** 分享卡瓦片布局参数（由各档数量求出，页面按此渲染档区瓦片墙）。 */
export interface ShareTileLayout {
  /** 特性图标边长 px（瓦片随总量缩放：少→大、多→小）。 */
  iconSize: number;
  /** 是否渲染特性名（密度过高时切纯图标墙保固定画幅不裁切）。 */
  showNames: boolean;
  /** 瓦片横向/纵向间距 px（随图标尺寸缩放）。 */
  gap: number;
  /** 带名模式下的瓦片格宽 px（图标×1.5，容纳名字行）。 */
  cellWidth: number;
}

/**
 * 固定 3:4 画幅内求最大瓦片尺寸：带名模式 84→34 逐档下探；仍放不下切
 * 纯图标模式 40→22（社区全景几百特性时保画幅完整不裁切）。空列表返回
 * 上限尺寸（由页面 space-evenly 拉开铺满）。纯函数（单测锁边界）。
 */
export function computeShareTileLayout(sectionCounts: number[]): ShareTileLayout {
  const usableW = SHARE_CARD_W - 72; // 左右 padding 36×2
  // 可用高 = 画幅高 − padding − 头部（标题+副行）− 页脚（品牌字+二维码 66px，2026-10-14
  // 加码批后 ≈84）− 每档区头行
  const usableH = SHARE_CARD_H - 72 - 110 - 84 - sectionCounts.length * 44;

  const measure = (iconSize: number, names: boolean): number => {
    const cellW = names ? iconSize * 1.5 : iconSize + 14;
    const cellH = names ? iconSize + 26 : iconSize + 4;
    const gap = names
      ? Math.max(8, Math.min(16, iconSize * 0.18))
      : Math.max(8, Math.min(18, iconSize * 0.25));
    const cols = Math.max(1, Math.floor((usableW + gap) / (cellW + gap)));
    let h = -gap;
    for (const n of sectionCounts) h += Math.ceil(n / cols) * (cellH + gap);
    return h;
  };
  const layoutOf = (iconSize: number, names: boolean): ShareTileLayout => ({
    iconSize,
    showNames: names,
    gap: names
      ? Math.max(8, Math.min(16, iconSize * 0.18))
      : Math.max(8, Math.min(18, iconSize * 0.25)),
    cellWidth: names ? iconSize * 1.5 : iconSize + 14,
  });

  for (let s = 84; s >= 34; s--) {
    if (measure(s, true) <= usableH) return layoutOf(s, true);
  }
  for (let s = 40; s >= 22; s--) {
    if (measure(s, false) <= usableH) return layoutOf(s, false);
  }
  /* 兜底：特性总量超画幅极限（按 ~400+ 才会触达）仍返回最小纯图标尺寸，
   * 溢出部分由容器 overflow:hidden 收边（画幅完整性优先）。 */
  return layoutOf(22, false);
}
