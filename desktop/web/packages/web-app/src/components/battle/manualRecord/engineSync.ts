/**
 * Web 手动记录模式 · 引擎同步链（ADR-082）。
 *
 * 记录 = 真值源（替换悬浮助手的协议真值链）：
 *   timeline 编译 → 敌方技能揭示回填（replace_runtime_skill）→ battleStepBoth 推进 →
 *   血量/阵亡真值注入（battle_apply_protocol_truth）。
 *
 * 敌方零预设（用户 2026-10-04 定调「走反推那条路」）：初始 SeedDefault 兜底（撞击），
 * 技能随记录逐条揭示回填（L1-019 显式近似，收敛路径 = 记录揭示）；属性走区间
 * （伤害预估 IV×性格枚举 / 速度线图鉴种族值，不在本模块）。
 *
 * 索引空间（battle-core pet_battle_state）：runtime_skills = [...carried, ...extra]，
 * 聚能恒在 extra 首位；UseSkill.skill_index / 宠物视图 skills[] 均为 runtime 空间；
 * replace_runtime_skill 的 slot_idx 为 carried 空间 —— carried 段前于 extra 段，
 * 故「追加到 carried 尾」的 runtime 绝对索引 = slot_idx，两空间在该点重合。
 * 符合 L1-003（纯逻辑）、L2-004（可脱离 UI 单测）。
 */
import type { SkillEntry } from '../../../data/skillCatalog';
import type { BattleSnapshot, BattleSideView } from '../../../wasm/battleCore';
import {
  battleStepBoth,
  battleApplyProtocolTruth,
  replaceRuntimeSkill,
  upsertSidePet,
} from '../../../wasm/battleCore';
import type { TruthOrigin } from '../../../lib/truthOrigin';
import type { ManualRoundDraft, TimelineEntry } from './types';

/**
 * 手动记录模式的真值来源（RM-REC-001 · L1-020，2026-11-10）：记录 = 用户在对局记录面板
 * 逐回合**落定提交**的草稿（ADR-082「记录 = 真值源，替换协议真值链」）。`TruthOrigin`
 * 三通道中它属于 `'config'`（用户配置）——`EvidenceOrigin.manual` 的文档口径即「人工录入
 * 未落成 config 前不进真值」，本模式的「落成」动作 = 用户提交记录执行回填。更细的
 * 人工来源表达（RM-REC-001 残留 4）待后续批收敛，本处先按 config 通道收窄。
 */
const RECORD_ORIGIN: TruthOrigin = 'config';

/** 敌方 SeedDefault 初始 carried 技能数（teamToWasm 兜底「撞击」单技）。 */
export const ENEMY_SEED_CARRIED_COUNT = 1;
/** replace_runtime_skill 的 carried 槽上限（0..7）。 */
const MAX_CARRIED_SLOTS = 7;

/** 剥离技能名标记：返回基础名 + 明暗分支 + 应对前缀。 */
export function stripSkillMarker(raw: string): {
  base: string;
  choice: 'light' | 'dark' | null;
  counter: boolean;
} {
  let base = raw;
  let counter = false;
  if (base.startsWith('应对！')) {
    counter = true;
    base = base.slice(3);
  }
  let choice: 'light' | 'dark' | null = null;
  if (base.endsWith('·明')) {
    choice = 'light';
    base = base.slice(0, -2);
  } else if (base.endsWith('·暗')) {
    choice = 'dark';
    base = base.slice(0, -2);
  }
  return { base, choice, counter };
}

/** 构造 SnapSkill JSON（replace_runtime_skill 契约；图鉴条目 → 引擎技能规格）。 */
export function buildSnapSkill(entry: SkillEntry): string {
  return JSON.stringify({
    name: entry.name,
    power: entry.power ?? 0,
    type_: entry.type,
    category: entry.category,
    priority: entry.priority,
    energy_cost: entry.costBase,
    max_hits: entry.maxHits ?? 1,
    has_additional_effects: entry.hasAdditionalEffects,
    transmission: entry.transmission ?? 0,
    has_burst: entry.hasBurst,
    self_cooldown: entry.selfCooldown ?? 0,
  });
}

/** 按名字在宠物视图技能表（runtime 空间）中找索引；未找到返回 -1。 */
function skillIndexByName(side: BattleSideView, petName: string, skillName: string): number {
  const pet = side.pets.find((p) => p.name === petName) ?? side.pets[side.current_idx];
  if (!pet) return -1;
  return pet.skills.findIndex((s) => s.name === skillName);
}

/** 按名字找宠物槽位索引（互为包含容错，对齐 truth 注入匹配口径）；未找到返回 -1。 */
function petIndexByName(side: BattleSideView, name: string): number {
  const exact = side.pets.findIndex((p) => p.name === name);
  if (exact >= 0) return exact;
  return side.pets.findIndex((p) => p.name.includes(name) || name.includes(p.name));
}

/** 揭示回填计划（敌方记录技能不在引擎技能表时，追加到 carried 尾）。
 *  [revealedCount]：该宠已回填数（carried 空间槽位 = 初始 carried 数 + 已回填数）。 */
export function planReveal(
  sideIdx: number,
  snapshot: BattleSnapshot,
  petName: string,
  skillName: string,
  revealedCount: number,
  skillJsonOf: (name: string) => string | null,
): { side: number; petIdx: number; slotIdx: number; skillJson: string } | null {
  const side = snapshot.sides[sideIdx];
  if (!side) return null;
  if (skillIndexByName(side, petName, skillName) >= 0) return null; // 已在表中（含此前回填）
  const petIdx = petIndexByName(side, petName);
  if (petIdx < 0) return null;
  const slotIdx = ENEMY_SEED_CARRIED_COUNT + revealedCount;
  if (slotIdx >= MAX_CARRIED_SLOTS) return null; // 槽位上限，放弃回填（记录仍保留）
  const skillJson = skillJsonOf(skillName);
  if (!skillJson) return null; // 图鉴无此技（自定义名），无法回填
  return { side: sideIdx, petIdx, slotIdx, skillJson };
}

/** 从时间线提取某侧主动作（引擎单动作模型下的近似编译，ADR-082 注明）：
 *  - 取该侧时序上**最后发生**的动作类型为主动作——switch 发生在 skill 之后（击杀收尾
 *    换人/终态）⇒ switch_pet 优先（引擎出战位对齐，防后续回合结算全错位；丢失的当回合
 *    技能由真值注入校准 HP）；
 *  - skill 在后（迅捷「换人+技能」）⇒ use_skill，换人由 truth activeNames 校准出战位；
 *  - 仅有 magic ⇒ resonance_only；空侧返回 null。 */
export function compileSideAction(
  sideIdx: number,
  entries: TimelineEntry[],
  snapshot: BattleSnapshot,
): Record<string, unknown> | null {
  const side = snapshot.sides[sideIdx];
  if (!side) return null;
  const mine = entries.filter((e) => (sideIdx === 0 ? e.side === 'my' : e.side === 'enemy'));
  const lastSkillIdx = mine.reduce((acc, e, i) => (e.kind === 'skill' ? i : acc), -1);
  const lastSwitchIdx = mine.reduce((acc, e, i) => (e.kind === 'switch' ? i : acc), -1);
  const magic = mine.some((e) => e.kind === 'magic');

  if (lastSwitchIdx > lastSkillIdx) {
    const petIdx = petIndexByName(side, mine[lastSwitchIdx].text);
    if (petIdx >= 0) return { type: 'switch_pet', pet_index: petIdx, use_resonance: magic };
    // 目标不在引擎槽（不应发生：敌方 6 槽局头已建）→ 落到技能分支兜底
  }
  if (lastSkillIdx >= 0) {
    const last = mine[lastSkillIdx];
    const { base, choice } = stripSkillMarker(last.text);
    const petName = last.pet || side.pets[side.current_idx]?.name || '';
    const idx = skillIndexByName(side, petName, base);
    if (idx >= 0) {
      return {
        type: 'use_skill',
        skill_index: idx,
        use_resonance: false,
        ...(choice ? { skill_choice: choice } : {}),
      };
    }
    // 未回填成功的揭示技（图鉴缺条/槽满）：退化为聚能（引擎通用技恒在，保持回合推进；
    // 结算偏差由真值注入校准——L1-019 近似显式，训练素材仍保留 timeline 真源）。
    const gather = skillIndexByName(side, petName, '聚能');
    if (gather >= 0) return { type: 'use_skill', skill_index: gather, use_resonance: magic };
    return { type: 'use_skill', skill_index: 0, use_resonance: magic };
  }
  if (lastSwitchIdx >= 0) {
    const petIdx = petIndexByName(side, mine[lastSwitchIdx].text);
    if (petIdx >= 0) return { type: 'switch_pet', pet_index: petIdx, use_resonance: magic };
    return null;
  }
  if (magic) {
    return { type: 'resonance_only', use_resonance: true };
  }
  return null;
}

/** 构造真值注入载荷（结算后校准：血量/阵亡/出战位）。敌方百分比按引擎当前 max_hp
 *  折算（近似，诚实口径：敌方真实 max_hp 不可知）。
 *  出战名走**顶层** `activeNames`（ADR-082：旧 `sides.my.activeName` 形态 JSON 序列化
 *  数组自有属性丢失 + Rust 数组取键恒 None，双重不可达；Rust 侧已改读顶层键）。 */
export function buildTruthPayload(
  draft: ManualRoundDraft,
  snapshot: BattleSnapshot,
): Record<string, unknown> | null {
  const rows: Record<'my' | 'enemy', Array<Record<string, unknown>>> = { my: [], enemy: [] };
  const mySide = snapshot.sides[0];
  const enemySide = snapshot.sides[1];
  if (draft.myHp !== '' && mySide) {
    const hp = Number(draft.myHp);
    if (Number.isFinite(hp) && hp >= 0) {
      rows.my.push({ name: mySide.pets[mySide.current_idx]?.name ?? '', hp: Math.round(hp) });
    }
  }
  if (draft.enemyHp !== '' && enemySide) {
    const pct = Number(draft.enemyHp);
    if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
      const enemyPet = enemySide.pets[enemySide.current_idx];
      const maxHp = enemyPet?.max_hp ?? 0;
      rows.enemy.push({
        name: enemySide.pets[enemySide.current_idx]?.name ?? '',
        hp: Math.max(0, Math.round((pct / 100) * maxHp)),
      });
    }
  }
  for (const d of draft.deaths) {
    rows[d.side].push({ name: d.pet, fainted: true });
  }
  // 换人校准：timeline 最后一个 switch → 该侧出战名（current_idx 写回，互为包含匹配）。
  const activeOf = (side: 'my' | 'enemy'): string | null => {
    const sw = [...draft.timeline].reverse().find((e) => e.side === side && e.kind === 'switch');
    return sw ? sw.text : null;
  };
  const myActive = activeOf('my');
  const enemyActive = activeOf('enemy');
  const sides: Record<string, unknown> = { my: rows.my, enemy: rows.enemy };
  const payload: Record<string, unknown> = { myIndex: 0, sides };
  const activeNames: Record<string, string> = {};
  if (myActive) activeNames.my = myActive;
  if (enemyActive) activeNames.enemy = enemyActive;
  if (Object.keys(activeNames).length > 0) payload.activeNames = activeNames;
  const hasAny = rows.my.length > 0 || rows.enemy.length > 0 || myActive != null || enemyActive != null;
  return hasAny ? payload : null;
}

/** 敌方 SeedDefault 兜底动作（无任何可编译动作时保持回合推进：聚能/首技）。 */
export function passiveFallback(sideIdx: number, snapshot: BattleSnapshot): Record<string, unknown> {
  const side = snapshot.sides[sideIdx];
  const pet = side?.pets[side.current_idx];
  const gather = pet ? pet.skills.findIndex((s) => s.name === '聚能') : -1;
  return { type: 'use_skill', skill_index: gather >= 0 ? gather : 0, use_resonance: false };
}

/** 应对成功自动补记（2026-10-05 用户口径：「应对成功完全不用手动记录——双方技能符合
 *  应对条件时必定是应对效果，引擎直接可判」）：从快照事件流增量提取
 *  `kind:'damage' && is_counter_success` 事件，映射回 timeline 对应技能条目加
 *  「应对！」前缀。attacker_id 形如 `{name}_{pet_idx}`（upsert 同构 id），取 `_` 前段
 *  按侧匹配；用户已手动加过前缀的条目跳过（手选优先）。
 *  返回修正后的 draft（无补记则原引用返回）。 */
export function autoPatchCounterSuccess(
  draft: ManualRoundDraft,
  prevEventCount: number,
  next: BattleSnapshot,
): { draft: ManualRoundDraft; patched: number } {
  const events = next.events ?? [];
  if (events.length <= prevEventCount) return { draft, patched: 0 };
  const sideNameOf = (attackerId: string): 'my' | 'enemy' | null => {
    const name = attackerId.split('_')[0] ?? '';
    for (const sideIdx of [0, 1] as const) {
      const side = next.sides[sideIdx];
      if (!side) continue;
      if (side.pets.some((p) => p.name === name || name.includes(p.name) || p.name.includes(name))) {
        return sideIdx === 0 ? 'my' : 'enemy';
      }
    }
    return null;
  };
  const patches: Array<{ side: 'my' | 'enemy'; skill: string }> = [];
  for (const e of events.slice(prevEventCount)) {
    if (e['kind'] !== 'damage' || e['is_counter_success'] !== true) continue;
    const skillName = typeof e['skill_name'] === 'string' ? e['skill_name'] : '';
    const attackerId = typeof e['attacker_id'] === 'string' ? e['attacker_id'] : '';
    const side = sideNameOf(attackerId);
    if (!skillName || !side) continue;
    patches.push({ side, skill: skillName });
  }
  if (patches.length === 0) return { draft, patched: 0 };
  let patched = 0;
  const tl = draft.timeline.map((entry) => {
    if (entry.kind !== 'skill' || entry.text.startsWith('应对！')) return entry;
    const { base } = stripSkillMarker(entry.text);
    const hit = patches.some((p) => p.side === entry.side && p.skill === base);
    if (!hit) return entry;
    patched += 1;
    return { ...entry, text: `应对！${base}` };
  });
  if (patched === 0) return { draft, patched: 0 };
  return { draft: { ...draft, timeline: tl }, patched };
}

/** 执行一次回合同步（揭示回填 → 双动作推进）。truth 注入由调用方在 pending 解析完成后执行。 */
export function syncRound(
  reveals: Array<{ side: number; petIdx: number; slotIdx: number; skillJson: string }>,
  a0: Record<string, unknown>,
  a1: Record<string, unknown>,
): BattleSnapshot {
  for (const r of reveals) {
    try {
      replaceRuntimeSkill(RECORD_ORIGIN, r.side, r.petIdx, r.slotIdx, r.skillJson);
    } catch {
      // 回填失败不阻断回合推进（编译侧已对缺失做退化处理）
    }
  }
  return battleStepBoth(a0, a1);
}

/** 执行进化形态替换（upsert_side_pet，ADR-082 余项 4 收尾）——先于 reveal/编译执行，
 *  返回替换后的最新快照（任一失败/无计划 → 原快照，诚实降级：仅记录不替换）。 */
export function applyUpserts(
  upserts: Array<{ side: number; petIdx: number; petJson: string }>,
  snapshot: BattleSnapshot,
): BattleSnapshot {
  let cur = snapshot;
  for (const u of upserts) {
    try {
      const next = upsertSidePet(RECORD_ORIGIN, u.side, u.petIdx, u.petJson);
      if (next) cur = next as unknown as BattleSnapshot;
    } catch {
      // 单条失败不阻断（时间线真源已保留进化记录）
    }
  }
  return cur;
}

/** 从时间线聚合进化替换计划（evolve 条目 → upsert 执行载荷；petJson 由调用方经
 *  toWasmPetForm（图鉴形态+SeedDefault 敌方口径）构造传入）。 */
export function planEvolveUpserts(
  draft: ManualRoundDraft,
  snapshot: BattleSnapshot,
  petJsonOf: (side: number, petName: string, evolveText: string) => string | null,
): Array<{ side: number; petIdx: number; petJson: string }> {
  const out: Array<{ side: number; petIdx: number; petJson: string }> = [];
  for (const e of draft.timeline) {
    if (e.kind !== 'evolve' || !e.pet || !e.text) continue;
    const side = e.side === 'my' ? 0 : 1;
    const sideView = snapshot.sides[side];
    if (!sideView) continue;
    const petIdx = petIndexByName(sideView, e.pet);
    if (petIdx < 0) continue;
    const petJson = petJsonOf(side, e.pet, e.text);
    if (petJson) out.push({ side, petIdx, petJson });
  }
  return out;
}

/** 真值注入（血量/阵亡/出战位；失败静默——引擎态保持结算近似）。 */
export function applyTruth(payload: Record<string, unknown> | null): void {
  if (!payload) return;
  try {
    battleApplyProtocolTruth(JSON.stringify(payload));
  } catch {
    // 无会话/字段异常：保持引擎结算态
  }
}

/** 从草稿时间线聚合敌方技能揭示计划（按记录顺序逐条；顺带返回累积后的 revealed 计数镜像）。
 *  [revealedByPet]：既有揭示集（pet 名 → 已回填技能名列表）——本函数不修改入参，
 *  返回新 Map（调用方持有为下一回合的基线）。 */
export function planEnemyReveals(
  draft: ManualRoundDraft,
  snapshot: BattleSnapshot,
  revealedByPet: Map<string, string[]>,
  skillJsonOf: (name: string) => string | null,
): {
  reveals: Array<{ side: number; petIdx: number; slotIdx: number; skillJson: string }>;
  revealedNext: Map<string, string[]>;
} {
  const revealedNext = new Map(revealedByPet);
  const reveals: Array<{ side: number; petIdx: number; slotIdx: number; skillJson: string }> = [];
  for (const e of draft.timeline) {
    if (e.side !== 'enemy' || e.kind !== 'skill' || !e.text) continue;
    const { base } = stripSkillMarker(e.text);
    const petName = e.pet;
    if (!petName) continue;
    const done = revealedNext.get(petName) ?? [];
    if (done.includes(base)) continue;
    const plan = planReveal(1, snapshot, petName, base, done.length, skillJsonOf);
    if (plan) {
      reveals.push(plan);
      revealedNext.set(petName, [...done, base]);
    } else if (skillJsonOf(base) != null || skillIndexByName(snapshot.sides[1], petName, base) >= 0) {
      // 已在引擎表中（此前回填/我方侧技）或图鉴可查但槽满：仅登记揭示集（数据面保真）
      revealedNext.set(petName, [...done, base]);
    }
  }
  return { reveals, revealedNext };
}
