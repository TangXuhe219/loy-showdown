/**
 * 效果名词数据层（对齐 Flutter term_glossary 模型 + TermDisplayGroup 5 分组）：
 * mark(印记) / buff(增益) / debuff(减益) / weather(天气) / other(其他)
 * 2026-08-24 数据接全：Web 端此前仅有 10 条手写静态种子（TERMS），
 * Flutter/Android 服务端 /data/term_glossaries 为完整数据。Web 版同源 /data/term_glossaries.json 已含全部
 * 221 条（evolution_icon_path / display_group / alias），现由 [loadTermGlossaryList] 全量加载；
 * 术语列表加载失败、详情页 TermRichText 弹窗均统一消费完整数据。
 */
import type { TermGlossaryEntry } from '@loyshowdown/shared-ui';
import { seedDataSource } from './seedDataSource';
import { assetUrl } from '../utils/assetPath';

/** 展示分组 */
export type TermGroupKey = 'mark' | 'buff' | 'debuff' | 'weather' | 'other';

/** 术语词条（应用层模型，列对局详情/弹窗共用户*/
export interface TermGlossary {
  uid: string;
  term: string;
  alias: string[];
  group: TermGroupKey;
  groupLabel: string;
  /** 分组说明 */
  groupDescription: string;
  description: string;
  /** 官方描述 id（TermRichText `<desc_id=xxx>` 标记按此查找） */
  officialDescId: number | null;
  /** 相关术语 uid 列表（related_uids，JSON 字符串化 string[]，如 `["desc_1014"]`） */
  relatedUids: string[];
  /** 是否真实名词（v47：false=PVE 专用，在「效果名词」页隐藏；弹进化链接不过滤，对齐 FlutterSpacing*/
  isRealTerm: boolean;
  /** 效果名词图标文件名（burn_debuff_zhongdu.png，对齐 Flutter assets/icons/buffs/*） */
  iconPath: string | null;
}

/** 分组配置（顺序即 Tab 顺序：印记→增益→减益→天气→其他） */
export const TERM_GROUPS: Array<{ key: TermGroupKey; label: string; description: string }> = [
  { key: 'mark', label: '印记', description: '常驻全队的状态效果，满足触发条件后产生持续影响，部分印记可被消耗。' },
  { key: 'buff', label: '增益', description: '提升己方精灵能力的正面状态，通常由技能或特性施加，下场后清除（永久增益除外）。' },
  { key: 'debuff', label: '减益', description: '削弱目标能力的负面状态，包括属性降低、持续伤害、控制等，可被驱散或下场清除。' },
  { key: 'weather', label: '天气', description: '影响全场所有精灵的环境状态，改变技能属性与机制判定，有固定持续回合。' },
  { key: 'other', label: '其他', description: '不属于上述分类的战斗机制名词，如选择、明、暗等高级机制。' },
];

const G = Object.fromEntries(TERM_GROUPS.map((g) => [g.key, g])) as Record<
  TermGroupKey,
  { key: TermGroupKey; label: string; description: string }
>;

// ── 完整数据加载失败兜底：data/term_glossaries.json（221 条，Flutter/Android 服务端同源）──

/** JSON 原始术语结构：直接复用 seedDataSource.TermGlossaryData，不再重复定义 */

/**
 * 去除描述中的游戏富文本标记，保留纯文本。
 * 数据中存在两类标记，需统一清洗：
 * - `<desc_id=1001>中毒</>`：术语引用（旧正则仅处理此类）
 * - `<span color="#7f4dffff">猴麦仔</>`：颜色富文本（此前遗漏，会泄漏裸标记）
 * 统一移除所有 `<...>` 标签（含 `</>` 闭标），保留内部文字。
 * 示例：`<desc_id=1001>中毒</>状态：…` → `中毒状态：…`；`<span color=…>猴麦仔</>` → `猴麦仔`
 */
export function stripTermMarkup(text: string): string {
  return text.replace(/<[^>]*>/g, '');
}

let glossaryCache: TermGlossary[] | null = null;

/** 解析 JSON alias 字段（字符串数组，兼?null:*/
function parseAlias(alias: string | null | undefined): string[] {
  if (!alias) return [];
  try {
    const arr = JSON.parse(alias);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * 加载完整术语表（221 条，内存缓存，幂等） *
 * 对齐 Flutter termGlossaryByDisplayGroupProvider：display_group 分 5 组，
 * evolution_icon_path（BuffIcon 真实图标）与 alias 同步。 */
export async function loadTermGlossaryList(): Promise<TermGlossary[]> {
  if (glossaryCache) return glossaryCache;
  const { terms } = await seedDataSource.loadTermGlossaries();
  glossaryCache = terms
    .filter((t) => t.term && t.uid)
    .map((t) => {
      const group = (t.display_group as TermGroupKey) in G ? (t.display_group as TermGroupKey) : 'other';
      return {
        uid: t.uid,
        term: t.term,
        alias: parseAlias(t.alias),
        group,
        groupLabel: G[group].label,
        groupDescription: G[group].description,
        description: stripTermMarkup(t.description ?? ''),
        officialDescId: t.official_desc_id ?? null,
        relatedUids: parseAlias(t.related_uids),
        isRealTerm: t.is_real_term === 1,
        iconPath: t.icon_path ?? null,
      };
    });
  return glossaryCache;
}

/** 清理缓存（数据版本变更后强制重载*/
export function clearTermGlossaryCache(): void {
  glossaryCache = null;
}

/**
 * 加载术语条目（异步，对齐uploadTermGlossaryEntries 契约）： *
 * PetDetailPage / SkillDetailPage TermRichText 弹窗依赖此函数
 * （tags `<desc_id=xxx>` 标记解析用）；2026-08-24 起改用完整克制表 221 条数据
 * （含 icon_path / display_group），与术语列表页同源。 */
export async function loadTermGlossaryEntries(): Promise<TermGlossaryEntry[]> {
  const list = await loadTermGlossaryList();
  return list.map((t) => ({
    uid: t.uid,
    term: t.term,
    description: t.description,
    officialDescId: t.officialDescId,
    iconPath: t.iconPath,
    displayGroup: t.group,
  }));
}

// ── 效果名词图标解析（2026-08-24 接入）──

/**
 * 效果名词图标本地 URL（`/assets/icons/buffs/{iconPath}`，共 2 张）：
 * iconPath 来自 term_glossaries.json evolution_icon_path（如 debuff_zhongdu.png），
 * 返回 null 表示无图标（调用方显示分组色首字兜底）： */
export function buffIconUrl(iconPath: string | null | undefined): string | null {
  if (!iconPath) return null;
  // 守卫：JSON 部分 icon_path 是 "UE4 原始引用（Texture2D'...'）"，非文件名，拒绝
  if (iconPath.includes("'") || iconPath.startsWith('Texture2D')) return null;
  return assetUrl(`/assets/icons/buffs/${iconPath}`);
}
