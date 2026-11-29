/**
 * ADR-113 选秀反制模式：物化纯逻辑（服务端选秀结果 / wiki 常见配装 → 引擎快照与槽位配置）
 *
 * 三个职责（全部纯函数，L1-003 / L2-004 / F12）：
 * 1. 服务端 generate 返回的 AI 选秀三只（身份 = form_uid/family_id/conf_id）→
 *    按该形态 wiki 常见配装（众数性格 + 天分 top3 各 IV60 + 血脉众数 + 携带率 top4 技能）
 *    物化为引擎快照精灵（toWasmPetForm 全量口径：性格入属性、血脉、退化链）。
 * 2. 玩家侧「按常见配装一键填入」：同一 wiki 口径 → 槽位配置（nature 串 / ivs / 血脉 / 技能 id）。
 * 3. wiki 血脉名 → 槽位血脉格式（'type:fire' / 'leader' / null）。
 *
 * 身份解析铁律（CORR-RECOG 系教训）：一律 form_uid 精确匹配，**禁止按名字猜**
 * （零宽脏名 × 名字精确查表已三次咬人）；form_uid 查不到回落 conf_id → 家族主形态。
 *
 * ✅ 符合 L1-001（纯逻辑层）、L1-018（引擎规则不在此层）、L2-011（复用
 *    wikiCommonBuild / toWasmPetForm / natureStorageString 单点实现）
 */
import { typeColorMap } from '@loyshowdown/shared-ui';
import type { PetFamily, PetFormEntry } from '../data/petCatalog';
import type { SkillEntry } from '../data/skillCatalog';
import type { SlotIvs } from '../data/teamStore';
import type { TrainingReferenceData } from '../data/trainingReference';
import { natureStorageString, wikiCommonBuild } from '../data/trainingReference';
import { toWasmPetForm } from './teamToWasm';

/** 服务端 /feature/draft/generate 返回的单只 AI 选秀身份 */
export interface DraftPoolPick {
  confId: number;
  formUid: string;
  petName: string;
  familyId: string;
}

/** AI 共鸣魔法引擎类型全集（对齐 LocalAiBattlePage.magicTypeOf / 引擎 ResonanceMagicAttack 三型） */
const AI_MAGIC_TYPES = ['photosynthesis_heal', 'willpower_enhance', 'evolution_power'] as const;

/**
 * 选秀 AI 队的共鸣魔法（2026-10-15 用户拍板「AI 侧需要带共鸣魔法」）。
 *
 * 当前实际实现效果：按 coreId **确定性**取三型之一（字符码逐位累加 % 3）——
 * 同一小轴每局同魔法，素材飞轮 coreId 维度可比（非随机）；战斗页经
 * `?aiMagic=` 路由参数透传，引擎按类型初始化敌方剩余次数。
 */
export function aiMagicTypeForCore(coreId: string): string {
  let sum = 0;
  for (let i = 0; i < coreId.length; i++) sum = (sum + coreId.charCodeAt(i)) % 3;
  return AI_MAGIC_TYPES[sum];
}

/** 技能可学方法白名单（与 randomTeamGenerator 同源；禁止血脉/传说技入池） */
const SKILL_POOL_METHODS = new Set(['base', 'level_up', 'stone', 'skill_stone']);

/** wiki 血脉特殊名 → 槽位血脉格式（引擎仅 'type:*' / 'leader' 两型；特殊血脉不下发） */
const SPECIAL_BLOODLINE_SLOT: Record<string, string | null> = {
  '首领': 'leader',
  '普通': null,
  '污染': null,
  '奇异': null,
};

/** wiki 血脉名单字（草/首领/污染…）→ 槽位血脉格式；未知名 → null（无血脉）。 */
export function bloodlineSlotValueOf(wikiName: string | null): string | null {
  if (!wikiName) return null;
  if (wikiName in SPECIAL_BLOODLINE_SLOT) return SPECIAL_BLOODLINE_SLOT[wikiName];
  // 18 属性系经 typeColorMap 中文 label 反查（CORR-LINEUP-001：属性中文名单一真相源）
  const hit = Object.values(typeColorMap).find((info) => info.label === wikiName);
  return hit ? `type:${hit.type}` : null;
}

/** wiki 维键（snake_case）→ 槽位个体值维键（camelCase） */
const STAT_KEY_TO_IV: Record<string, keyof SlotIvs> = {
  hp: 'hp',
  attack: 'attack',
  magic_attack: 'magicAttack',
  defense: 'defense',
  magic_defense: 'magicDefense',
  speed: 'speed',
};

/** 天分 top3（各 IV60，未选维 0——本地真实加点语义）→ 槽位 ivs */
export function talentStatsToIvs(talentStats: string[]): SlotIvs | undefined {
  if (talentStats.length === 0) return undefined;
  const ivs: SlotIvs = {};
  for (const key of talentStats) {
    const ivKey = STAT_KEY_TO_IV[key];
    if (ivKey) ivs[ivKey] = 60;
  }
  return Object.keys(ivs).length > 0 ? ivs : undefined;
}

/** wiki 常见配装 → 槽位配置（玩家「按常见配装填入」与 AI 物化共用单点） */
export interface WikiBuildSlotConfig {
  /** 性格存储串（"开朗 速度+ 物攻-"；无参考 → null） */
  nature: string | null;
  /** 天分 top3 各 60（无参考 → undefined = 满个体兜底） */
  ivs: SlotIvs | undefined;
  /** 血脉槽位格式（'type:fire'/'leader'/null） */
  bloodline: string | null;
  /** 技能 id（携带率降序 top4，过滤当前形态可学面；空 → undefined 走调用方兜底） */
  skillIds: number[] | undefined;
}

export function wikiBuildSlotConfig(
  form: PetFormEntry,
  data: TrainingReferenceData | null,
  skillMap: Map<number, SkillEntry>,
): WikiBuildSlotConfig | null {
  if (!data) return null;
  const build = wikiCommonBuild(data, {
    gameBaseConfId: form.gameBaseConfId ?? null,
    formUid: form.formUid ?? null,
    petName: form.petName,
  });
  if (!build) return null;
  // 技能：携带率降序 ∩ 当前形态可学面（白名单），取 top4
  const learnable = new Set(
    form.skills
      .filter((l) => !l.learnMethod || SKILL_POOL_METHODS.has(l.learnMethod))
      .map((l) => l.skillId),
  );
  const skillIds = build.skills
    .filter((u) => learnable.has(u.id) && skillMap.has(u.id))
    .slice(0, 4)
    .map((u) => u.id);
  const nature = build.natureName && build.natureUp
    ? natureStorageString(build.natureName, build.natureUp, build.natureDown)
    : null;
  return {
    nature,
    ivs: talentStatsToIvs(build.talentStats),
    bloodline: bloodlineSlotValueOf(build.bloodName),
    skillIds: skillIds.length > 0 ? skillIds : undefined,
  };
}

/** form_uid 精确解析家族（形态级）；查不到回落 conf_id（gameBaseConfId）再回落 null */
export function resolveDraftFamily(
  catalog: PetFamily[],
  pick: { formUid: string; confId: number },
): { family: PetFamily; form: PetFormEntry } | null {
  for (const family of catalog) {
    for (const form of family.forms) {
      if (form.formUid && form.formUid === pick.formUid) return { family, form };
    }
  }
  // form_uid 未命中（目录版本差）：conf_id 反查 → 家族主形态
  for (const family of catalog) {
    if (family.forms.some((f) => f.gameBaseConfId === pick.confId)) {
      return { family, form: family.mainForm };
    }
  }
  return null;
}

/**
 * AI 选秀精灵物化：wiki 常见配装 → toWasmPetForm（性格入属性、血脉、退化链全量）。
 * 无 wiki 参考 → 退化口径：无性格 + 满个体 + 无血脉 + 撞击兜底（toWasmPetForm 内建）。
 */
export function materializeDraftAiPet(
  pick: DraftPoolPick,
  catalog: PetFamily[],
  skillMap: Map<number, SkillEntry>,
  trainingRef: TrainingReferenceData | null,
): Record<string, unknown> | null {
  const resolved = resolveDraftFamily(catalog, pick);
  if (!resolved) return null;
  const { family, form } = resolved;
  const build = wikiBuildSlotConfig(form, trainingRef, skillMap);
  return toWasmPetForm(
    form,
    build?.nature ?? null,
    skillMap,
    build?.ivs,
    build?.bloodline ?? null,
    build?.skillIds,
    null,
    family.forms,
  ) as Record<string, unknown>;
}
