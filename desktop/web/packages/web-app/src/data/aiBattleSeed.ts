/**
 * AI 对战队伍种子（匹配/首发/对局三页共享，避免各处硬编码不一致）
 *
 * 本地 AI 对局链路：AiBattleMatchmakingPage（/ai-battle）→ AiBattleReadyPage
 * （/ai-battle/ready）→ LocalAiBattlePage（/ai-battle/battle）。
 * 三页使用同一份队伍 id 常量，保证首发选择与对局出阵一致。
 *
 * 说明：MVP 阶段无玩家自建队伍，暂用图鉴固定精灵组队；后续接入
 * teamStore 后替换为真实队伍。
 */
import type { PetFamily } from './petCatalog';
import type { SkillEntry } from './skillCatalog';
import { maybeBuildRandomPetPool } from '../core/randomTeamGenerator';

/** 玩家出战队伍槽位（图鉴 id 列表，id 1/2/3 = 迪莫/喵喵/喵呜） */
export const PLAYER_PET_IDS = [1, 2, 3];

/** AI 出战队伍槽位（id 10/11/12） */
export const AI_PET_IDS = [10, 11, 12];

/**
 * 战斗助手 sessionStorage 快照键。
 * BattleAssistantPage 组装双方快照后写入；SelfCombatPage 在 ?assistant=1 时读取，
 * 用于从「首发选择」无缝进入真实对战（避免两处硬编码，统一于 aiBattleSeed 单点）。
 * （2026-09-28 ADR-073 D2：消费方由 LocalAiBattlePage 收敛为 SelfCombatPage。）
 */
export const ASSISTANT_SNAP_KEY = 'loy.assistant.snap';

/** 速度线 sidecar 我方条目（ivs 为六维实值 0~60，camelCase，与 SpeedLineEntry.ivs 同构） */
export interface AssistantSpeedlineMyEntry {
  formId: number;
  natureName: string | null;
  ivs?: Record<string, number>;
}

/**
 * 战斗助手速度线 sidecar 载荷（ADR-073 D4/D6）。
 * BattleAssistantPage.startBattle 按首发重排后写入；SelfCombatPage 读取后按 formId
 * 反查图鉴形态渲染回合中速度线（我方确定值 + 敌方图鉴理论区间）。禁止按精灵名
 * 反查形态（CORR-RECOG-003 同名多形态）。
 */
export interface AssistantSpeedlinePayload {
  my: AssistantSpeedlineMyEntry[];
  enemyFormIds: number[];
}

/** 速度线 sidecar sessionStorage 键（与 snap 并行的形态身份通道，引擎 serde 契约零改动） */
export const ASSISTANT_SPEEDLINE_KEY = 'loy.assistant.speedline';

/**
 * AI 匹配对战 sessionStorage 快照键。
 * 结构：{ player: Team, ai: wasmPet[] }——匹配页生成 AI 随机队后写入，
 * ReadyPage 读取 player 展示真实队伍选首发，LocalAiBattlePage 读取组装双方快照。
 */
export const MATCH_SNAP_KEY = 'loy.aiMatch.snap';

/** 技能 → 引擎快照技能（威力缺省用 0，避免引擎状态技能误判为攻击） */
export function toWasmSkill(s: SkillEntry) {
  return {
    name: s.name,
    power: s.power ?? 0,
    type: s.type,
    category: s.category,
    priority: s.priority,
    // 能耗真值透传（2026-10-31）：0 能耗技能保留 0（见 teamToWasm 同口径说明）。
    energy_cost: Math.max(0, s.costBase),
  };
}

/** 精灵家族 → 引擎快照精灵（六维 + 前 4 个可用技能） */
export function toWasmPet(f: PetFamily, skills: Map<number, SkillEntry>) {
  const form = f.mainForm;
  const st = form.baseStats;
  const petSkills = form.skills
    .map((l) => skills.get(l.skillId))
    .filter((s): s is SkillEntry => Boolean(s))
    .slice(0, 4)
    .map(toWasmSkill);
  return {
    name: f.name,
    types: [form.primaryType, form.secondaryType].filter((t): t is string => Boolean(t)),
    // 等级口径统一 60（2026-10-25 公式 v2 拍板，同 teamToWasm）
    level: 60,
    trait_name: form.trait?.name ?? null,
    hp: Math.max(200, st.hp * 2),
    attack: st.attack,
    magic_attack: st.magicAttack,
    defense: st.defense,
    magic_defense: st.magicDefense,
    speed: st.speed,
    skills: petSkills.length > 0
      ? petSkills
      : [{ name: '撞击', power: 40, type: 'normal', category: 'physical', priority: 0, energy_cost: 2 }],
  };
}

/**
 * 按首发索引重排玩家队伍（首发精灵排到第 0 位，引擎 current_idx=0 出战）。
 * [starterIndex]：队伍内索引（0~2），越界钳制到 0。
 */
export function reorderForStarter(playerIds: number[], starterIndex: number): number[] {
  const safe = Math.max(0, Math.min(starterIndex, playerIds.length - 1));
  if (safe === 0) return [...playerIds];
  return [playerIds[safe], ...playerIds.slice(0, safe), ...playerIds.slice(safe + 1)];
}

/** 组装双方队伍快照（对齐 FFI SnapBattle 契约；首发精灵在玩家队伍首位） */
export function buildSnap(
  catalog: PetFamily[],
  skills: Map<number, SkillEntry>,
  playerIds: number[],
  aiIds: number[],
  starterIndex = 0,
) {
  const byId = new Map(catalog.map((f) => [f.id, f]));
  const ordered = reorderForStarter(playerIds, starterIndex);
  const player = ordered.map((id) => byId.get(id)).filter((f): f is PetFamily => Boolean(f));
  const ai = aiIds.map((id) => byId.get(id)).filter((f): f is PetFamily => Boolean(f));
  const pets = [
    ...player.map((f) => toWasmPet(f, skills)),
    ...ai.map((f) => toWasmPet(f, skills)),
  ];
  // 「狂欢开始」随机精灵池（issue #522 契约）：任一侧持有者才注入；无持有者省略键
  //（快照缺省 = 无池，引擎安全降级）。候选培养字段契约见 randomTeamGenerator。
  const randomPetPool = maybeBuildRandomPetPool(pets, catalog, skills);
  return {
    my: { pets: pets.slice(0, player.length) },
    enemy: { pets: pets.slice(player.length) },
    ...(randomPetPool.length > 0 ? { random_pet_pool: randomPetPool } : {}),
  };
}
