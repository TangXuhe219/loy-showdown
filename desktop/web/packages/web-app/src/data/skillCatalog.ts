/**
 * 技能图鉴数据层（skills.json → 应用模型映射）
 *
 * 数据源：/data/skills.json（558 条，与原生客户端同源）
 * 字段映射：snake_case → camelCase；cost.base → costBase；数值字段兜底 0/null。
 *
 * 分类枚举（与 Flutter SkillCategory 一致）：
 * physical 物理 / magical 魔法 / defense 防御 / status 状态
 *
 * ✅ 符合 L1-001（数据层独立）、L1-002（数据层收口）
 */
import { seedDataSource } from './seedDataSource';
import { SKILL_PINYIN_MAP } from './skillPinyinMap';
import { assetUrl } from '../utils/assetPath';
import { canonicalSkillGameId } from './skillNameFixes';

/** 技能分类（与 Flutter SkillCategory 对应） */
export type SkillCategory = 'physical' | 'magical' | 'defense' | 'status';

/**
 * 技能结构化效果条目（对齐 Flutter SkillEffect）。
 * 数据源：/data/skill_effects.json（由 export_db_to_packet_v37.py 从 skill_effects 表导出）。
 * 旧部署数据缺失该文件时 effects 为空数组（loadJsonOptional 容错），详情页效果区块自动隐藏。
 */
export interface SkillEffectEntry {
  /** 所属技能 skill_uid（与 SkillEntry.skillUid 关联） */
  skillUid: string;
  /** 效果序号（同技能内唯一） */
  index: number;
  /** 效果标签（如「光系」「克制」；UI 加粗前缀展示） */
  label: string;
  /** 效果正文 */
  text: string;
  /** 效果类型标记（如 ["buff"]，用于筛选/图标） */
  types: string[];
}

/** 技能应用层模型 */
export interface SkillEntry {
  id: number;
  gameSkillId: number;
  /**
   * 16 位 skill_uid（2026-08-25 补：跨端外键引用，与 skill_effects.json 关联）。
   * 旧数据缺失时为 null（effects 随之置空）。
   */
  skillUid: string | null;
  name: string;
  /** 属性（英文枚举名，见 types.json） */
  type: string;
  category: SkillCategory;
  /** 使用方式：active=主动 / passive=被动（对齐 Flutter SkillUsage） */
  usage: string;
  /** 能耗基数 */
  costBase: number;
  /** 每回合能耗减耗（对齐 Flutter cost.turnReduction；0=无减耗） */
  costTurnReduction: number;
  /** 威力（变化技能为 null） */
  power: number | null;
  /** 先手等级（负=后手） */
  priority: number;
  description: string;
  /** 最大命中次数 */
  maxHits: number | null;
  /** 传动值（每回合向下移动位数） */
  transmission: number;
  isChargeSkill: boolean;
  isCombo: boolean;
  isInterrupt: boolean;
  isCommon: boolean;
  /** 是否有迸发效果（skills.has_burst；本地/联机对战的迸发结算依赖此字段） */
  hasBurst: boolean;
  /** 是否迅捷技能（skills.is_swift；主动换人入场时引擎自动释放首个可用迅捷技能） */
  isSwift: boolean;
  /** 巧变范围（null = 非巧变技能；本地/联机对战的巧变变形依赖此字段） */
  qiaoBianScope: QiaoBianScopeEntry | null;
  /** 技能自带冷却（面板回合数；0 = 无。本地/联机对战释放后自动挂冷却，2026-09-25 新增） */
  selfCooldown: number;
  /** 是否有额外效果（对齐 Flutter Skill.hasAdditionalEffects；"不移"等特性判定依赖此字段） */
  hasAdditionalEffects: boolean;
  /** 应对类型（none 或具体类型；应对技能专用） */
  counterType: string;
  /** 应对伤害倍率 */
  counterDamageMultiplier: number;
  /** 应对威力加成 */
  counterPowerBonus: number;
  /** 应对连击倍率 */
  counterHitMultiplier: number;
  /** 应对连击数（null 表示无覆盖） */
  counterHitOverride: number | null;
  /** 防御减伤率（0~1，防御技能专用） */
  defenseDamageReduction: number;
  /** 应对类型中文标签（数据无映射时回退枚举名） */
  counterTypeLabel: string;
  /**
   * 结构化效果条目（2026-08-25 新增）。
   * skill_uid 缺失或 skill_effects.json 缺失时为空数组，UI 据此隐藏效果区块。
   */
  effects: SkillEffectEntry[];
}

/**
 * 巧变范围（skills.qiao_bian_scope；2026-09-21 新增）。
 *
 * 形状与数据包 `skills.json` / 引擎 `QiaoBianScope` / 在线协议 `SkillSpec.qiao_bian_scope`
 * 一致：`type` 系别英文名；`category` 为 `attack`（物攻+魔攻统称）/`physical`/`magical`/
 * `defense`/`status`；`special` 为 `vampire`/`freeze`/`sameType`。三键均可缺省。
 */
export interface QiaoBianScopeEntry {
  type?: string;
  category?: string;
  special?: string;
}

/** 分类中文标签（与 Flutter UI 文案一致） */
export const categoryLabels: Record<SkillCategory, string> = {
  physical: '物理',
  magical: '魔法',
  defense: '防御',
  status: '状态',
};

// ── 内存缓存 ──
let skillCache: SkillEntry[] | null = null;

export interface RawSkill {
  id: number;
  game_skill_id: number;
  /** 16 位 skill_uid（2026-08-25 起导出，旧数据缺失） */
  skill_uid?: string | null;
  name: string;
  type: string;
  category: string;
  usage: string;
  cost?: { base?: number; turn_reduction?: number };
  /**
   * 威力：可能为纯数字、null，或结构化对象（对应 Flutter SkillPower 密封类）：
   * - fixed:   { type: 'fixed', value: 70, description: null } → 固定威力，取 value
   * - variable: { type: 'variable', base, min, max, ... }     → 变化威力，取 base/min（当前数据无此形态，兜底处理）
   */
  power?: { type?: string; value?: number | null; base?: number | null; min?: number | null } | number | null;
  priority?: number;
  description?: string;
  max_hits?: number | null;
  transmission?: number;
  has_burst?: boolean;
  is_combo?: boolean;
  is_interrupt?: boolean;
  is_charge_skill?: boolean;
  /** 迅捷技能（skills.is_swift；主动换人入场时引擎自动释放；2026-09-21 新增） */
  is_swift?: boolean;
  is_common?: boolean;
  /** 巧变范围（{type, category, special}；null/缺省 = 非巧变技能；2026-09-21 新增） */
  qiao_bian_scope?: QiaoBianScopeEntry | null;
  /** 技能自带冷却（skills.self_cooldown；面板回合数，0/缺省 = 无；2026-09-25 新增） */
  self_cooldown?: number;
  counter_type?: string;
  counter_damage_multiplier?: number;
  counter_power_bonus?: number;
  counter_hit_multiplier?: number;
  counter_hit_override?: number | null;
  defense_damage_reduction?: number;
  has_additional_effects?: boolean;
}

/** 解析威力为展示数值（fixed 取 value；variable 取 base/min；其余 null） */
function parsePower(p: RawSkill['power']): number | null {
  if (p == null) return null;
  if (typeof p === 'number') return p;
  if (p.type === 'fixed') return p.value ?? null;
  if (p.type === 'variable') return p.base ?? p.min ?? null;
  return null;
}

/** 分类兜底：未知分类视为物理（与 Flutter firstWhere orElse 一致） */
function normalizeCategory(cat: string): SkillCategory {
  switch (cat) {
    case 'physical':
    case 'magical':
    case 'defense':
    case 'status':
      return cat;
    default:
      return 'physical';
  }
}

/**
 * 技能原始行按协议 id 归一 + 去重（2026-12-25 · DBT-DATA-086 B2 客户端归一补完）。
 *
 * 学习面（petCatalog）/队伍存档已用协议 id（canonicalSkillGameId），旧图鉴 skills.json
 * 却仍保留 7999xxx 旧行：9 个协议 id 完全缺行（撞鬼 7170290 / 冷凝 7090430 等）、
 * 12 组新旧双行。不归一时 picker 按协议 id 查不到、技能图鉴出现重复条目。
 * 去重规则：同一规范 id 优先保留「本身已是协议 id」的行（其内容/uid 为协议真值）；
 * 仅旧行存在时以旧行内容补出协议 id 条目。
 */
export function dedupeSkillRows(raw: RawSkill[]): Array<{ s: RawSkill; canonicalId: number }> {
  const deduped: Array<{ s: RawSkill; canonicalId: number }> = [];
  const indexByCanonical = new Map<number, number>();
  for (const s of raw) {
    const canonicalId = canonicalSkillGameId(s.id) || s.id;
    const existingIdx = indexByCanonical.get(canonicalId);
    if (existingIdx == null) {
      indexByCanonical.set(canonicalId, deduped.length);
      deduped.push({ s, canonicalId });
    } else if (s.id === canonicalId && deduped[existingIdx].s.id !== canonicalId) {
      deduped[existingIdx] = { s, canonicalId };
    }
  }
  return deduped;
}

/** 加载技能目录（内存缓存，幂等） */
export async function loadSkillCatalog(): Promise<SkillEntry[]> {
  if (skillCache) return skillCache;
  const { skills } = await seedDataSource.loadSkills();
  const raw = skills as unknown as RawSkill[];

  // 2026-08-25：加载结构化效果条目并按键建索引（可选文件，缺失时 Map 为空 → effects 空数组）
  const effects = await seedDataSource.loadSkillEffects();
  const effectsByUid = new Map<string, SkillEffectEntry[]>();
  if (effects) {
    for (const e of effects.skill_effects) {
      const list = effectsByUid.get(e.skill_uid) ?? [];
      list.push({
        skillUid: e.skill_uid,
        index: e.index,
        label: e.label,
        text: e.text,
        types: e.types ?? [],
      });
      effectsByUid.set(e.skill_uid, list);
    }
  }

  const deduped = dedupeSkillRows(raw);

  skillCache = deduped.map(({ s, canonicalId }) => ({
    id: canonicalId,
    gameSkillId: canonicalSkillGameId(s.game_skill_id ?? s.id) || canonicalId,
    skillUid: s.skill_uid ?? null,
    effects: s.skill_uid ? (effectsByUid.get(s.skill_uid) ?? []) : [],
    name: s.name,
    type: s.type ?? 'normal',
    category: normalizeCategory(s.category),
    usage: s.usage ?? 'active',
    costBase: s.cost?.base ?? 0,
    costTurnReduction: s.cost?.turn_reduction ?? 0,
    power: parsePower(s.power),
    priority: s.priority ?? 0,
    description: s.description ?? '',
    maxHits: s.max_hits ?? null,
    transmission: s.transmission ?? 0,
    isChargeSkill: s.is_charge_skill ?? false,
    isCombo: s.is_combo ?? false,
    isInterrupt: s.is_interrupt ?? false,
    isCommon: s.is_common ?? false,
    hasBurst: s.has_burst ?? false,
    isSwift: s.is_swift ?? false,
    qiaoBianScope: s.qiao_bian_scope ?? null,
    selfCooldown: s.self_cooldown ?? 0,
    hasAdditionalEffects: s.has_additional_effects ?? false,
    counterType: s.counter_type ?? 'none',
    counterDamageMultiplier: s.counter_damage_multiplier ?? 1,
    counterPowerBonus: s.counter_power_bonus ?? 0,
    counterHitMultiplier: s.counter_hit_multiplier ?? 1,
    counterHitOverride: s.counter_hit_override ?? null,
    defenseDamageReduction: s.defense_damage_reduction ?? 0,
    counterTypeLabel: s.counter_type ?? 'none',
  }));

  return skillCache;
}

/** 清理缓存（数据版本变更后强制重载） */
export function clearSkillCatalogCache(): void {
  skillCache = null;
}

// ── 技能图标解析（2026-08-24 真实接入，对齐 Flutter SkillIcon）──

/**
 * 技能图标本地 URL（对齐 Flutter SkillIcon 优先级 0：预置 assets webp）。
 *
 * 解析链：技能名 → skillPinyinMap 拼音 → `/assets/icons/skills/JN_{拼音}.webp`
 * 2026-09-02：源 PNG(128px, ~26KB) 由 sync_web_assets.py 转码为 webp(~9KB) 后打包，
 * Web 引用统一 .webp（体积降 ~65%，技能列表/详情小图场景加载优化）。
 * 实测覆盖率：558/558 命中拼音映射且 JN 文件存在（见 tools/sync_web_assets.py）。
 * 返回 null 表示无拼音映射（调用方显示首字兜底）。
 */
/** 引擎内置动作 → 图标拼音别名：聚能是 Rust 引擎通用充能动作、**不在 DB 技能表**，
 * 生成的 SKILL_PINYIN_MAP 永不含它；图标 = 真游戏 img_MassingEnergy（JN_juneng.webp 已随包）。
 * 消费点别名（生成文件禁止手改，2026-09-21 修「聚能恒显占位星」）。 */
const ENGINE_SKILL_PINYIN_ALIAS: Record<string, string> = {
  聚能: 'juneng',
};

export function skillIconUrl(skillName: string): string | null {
  // 2026-11-12（局4 实机「技能只呈现文字占位」）：协议显示名常带装饰前缀/系别后缀
  //（「应对！虫结阵」「愿力冲击（火系）」），原名查表必 miss ⇒ 归一再查。
  // 归一失效（仍 miss）时保持 null，调用方走首字兜底，不猜。
  const norm = skillName.replace(/^应对！/, '').replace(/（[^）]*）\s*$/, '').trim();
  const pinyin =
    SKILL_PINYIN_MAP[skillName]
    ?? ENGINE_SKILL_PINYIN_ALIAS[skillName]
    ?? SKILL_PINYIN_MAP[norm]
    ?? ENGINE_SKILL_PINYIN_ALIAS[norm];
  if (!pinyin) return null;
  return assetUrl(`/assets/icons/skills/JN_${pinyin}.webp`);
}

/**
 * 同图标的 **`.png` 版 URL**（2026-11-12 局4 修）。
 *
 * 为什么需要：仓库 `assets/icons/skills/` 是 **626 个 .png + 2 个 .webp**，而 Web 端
 * public 目录是 628 个 .webp（转码产物）。桌面 raw exe 走的是仓库 assets 补水 ⇒
 * 包里只有 .png，`skillIconUrl` 拼 .webp 会 **626 张全部 404**（实机表现=技能格只有文字）。
 * 消费方（桌面）以 `skillIconUrl` 为主、本函数为 `onError` 回退，两端都能命中。
 */
export function skillIconUrlPng(skillName: string): string | null {
  const norm = skillName.replace(/^应对！/, '').replace(/（[^）]*）\s*$/, '').trim();
  const pinyin =
    SKILL_PINYIN_MAP[skillName]
    ?? ENGINE_SKILL_PINYIN_ALIAS[skillName]
    ?? SKILL_PINYIN_MAP[norm]
    ?? ENGINE_SKILL_PINYIN_ALIAS[norm];
  if (!pinyin) return null;
  return assetUrl(`/assets/icons/skills/JN_${pinyin}.png`);
}

/**
 * 愿力冲击系别图标 URL。
 *
 * 18 个系别的愿力冲击**共享同一中文名**，`skillIconUrl` 的「名字→拼音」表只能命中
 * 一个值，故改为按系别键直接拼：`JN_yuanlichongji_{element}.webp`
 * （图标 2026-11-02 补入 assets/icons/skills；核心版与应对版逐字节相同，共用一份）。
 *
 * 系别键口径 = 引擎 `wish_strike.type`（normal/grass/fire/water/light/ground/ice/
 * dragon/electric/poison/bug/fighting/flying/cute/ghost/dark/machine/phantom）。
 * 未知系别返回 null，调用方回退色点。
 */
export function wishStrikeIconUrl(elementType: string | null | undefined): string | null {
  const type = (elementType ?? '').trim().toLowerCase();
  if (!type || type === 'unknown') return null;
  return assetUrl(`/assets/icons/skills/JN_yuanlichongji_${type}.webp`);
}

/**
 * 愿力冲击系别图标 **png 版**（桌面 raw exe 的仓库 assets 只有 png，web 产物才有 webp）。
 * 与 [wishStrikeIconUrl] 同口径；消费方按 webp → png 顺序回退。
 */
export function wishStrikeIconUrlPng(elementType: string | null | undefined): string | null {
  const type = (elementType ?? '').trim().toLowerCase();
  if (!type || type === 'unknown') return null;
  return assetUrl(`/assets/icons/skills/JN_yuanlichongji_${type}.png`);
}

/**
 * 名称是否愿力冲击（含协议展示名「愿力冲击（X系）」前缀）。
 * 仅作图标选择/展示归一，不参与数值推导（L1-017 展示层与规则层分离）。
 */
export function isWishStrikeSkillName(name: string): boolean {
  return /^愿力冲击/.test(name.trim());
}
