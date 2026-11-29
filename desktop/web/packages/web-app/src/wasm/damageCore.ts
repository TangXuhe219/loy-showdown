/**
 * damage-core WASM 桥接（Rust Core WASM 通道）
 *
 * 封装 core/wasm crate（wasm-bindgen）的导出，API 与 src/core/damageCore.ts 完全对齐，
 * 页面可无缝切换（仅改 import 路径 + 启动时调用一次 initWasm()）。
 *
 * 关键设计：WASM 实例化后，导出函数是【同步】JS 函数（异步只发生在 fetch+instantiate 阶段）。
 * 因此本模块采用「initWasm() 一次性加载 → 之后同步调用」模式：
 * - initWasm()：应用启动时调用一次（如 App.tsx），加载失败静默降级 TS（双兜底，用户偏好）
 * - calculateDamage 等：同步函数，WASM 就绪走 Rust，否则走 TS 实现
 *
 * 数据流（L1-013：前端 IO 经 Rust Core 接口）：
 *   JS 对象 → serde-wasm-bindgen 序列化 → Rust damage-core 计算 → 反序列化回 JS 对象
 *
 * ✅ 符合 L1-001（纯逻辑层）、L1-012（WASM 边界隔离）、L1-015（轻量 JSON 传参）
 */
import { loadWasmModule } from './loader';
import type { LoadCallbacks } from './loader';
import * as tsCore from '../core/damageCore';
import type {
  Stats,
  StatType,
  NatureModifier,
  SkillSpec,
  BattleContext,
  DamageResult,
  RoundingMode,
  TypeEffectiveness,
  StarfallMarkResult,
} from '../core/damageCore';

// 类型再导出：页面从本模块 import 类型时保持与 core/damageCore 一致
export type {
  Stats,
  StatType,
  NatureModifier,
  SkillSpec,
  BattleContext,
  DamageResult,
  RoundingMode,
  TypeEffectiveness,
  StarfallMarkResult,
  PveInferenceInput,
  PveInferenceOutput,
  PveObservation,
  PveObservedSkill,
  ShellInferenceInput,
  ShellInferenceOutput,
  ShellNatureVerdict,
  ShellKind,
  VerificationMethod,
  VerificationCandidate,
  NatureVerificationInput,
  NatureVerificationOutput,
  StatVerificationPlan,
  VerificationRecommendation,
  WildStatRange,
} from '../core/damageCore';

// ── WASM 导出函数签名（与 core/wasm/src/lib.rs 对齐） ──
interface WasmExports {
  /** ADR-383：阿布心愿/守护纯规则预览（返回 JSON）。 */
  battle_wish_guardian_preview?: (
    baseLevel: number,
    cost3Count: number,
    transformed: boolean,
  ) => string;
  calculate_damage?: (attacker: unknown, defender: unknown, skill: unknown, context: unknown) => unknown;
  calculate_pet_stats?: (base: unknown, ivs: unknown, nature: unknown, rounding_mode: string) => unknown;
  calculate_type_modifier?: (effects: unknown) => number;
  calculate_attack_defense_rank_modifier?: (
    attackIncreaseRate: number,
    defenseDecreaseRate: number,
    attackDecreaseRate: number,
    defenseIncreaseRate: number,
  ) => number;
  calculate_final_modifier?: (additivePercent: number, multiplicative: unknown) => number;
  calculate_starfall_mark_power?: (stacks: number) => number;
  calculate_starfall_mark_explosion?: (
    attacker: unknown,
    defender: unknown,
    triggerCategory: string,
    stacks: number,
    attackerLevel: number,
    attackIncreaseRate: number,
    defenseDecreaseRate: number,
    defenseIncreaseRate: number,
    attackDecreaseRate: number,
    typeModifier: number,
    damageReduce: number,
  ) => unknown;
  parse_nature_modifier?: (name: string | null) => unknown;
  /** 特性威力规则查询（ADR-315；入参/出参均为 JSON 字符串） */
  trait_power_preview?: (requestJson: string) => string;
  /** 特性受击侧查询（ADR-346；伤害计算器「防守方特性」单一真相源）。 */
  trait_incoming_preview?: (requestJson: string) => string;
  get_type_effectiveness?: (attackType: string, defendTypes: unknown) => number;
  element_type_label?: (name: string) => string;
  // ── 公式 v2（2026-10-25）：培养参数化 + PVE 野怪性格推算 ──
  calculate_pet_stats_at?: (
    base: unknown,
    rawIvs: unknown,
    nature: unknown,
    level: number,
    breakthroughStage: number,
    roundingMode: string,
  ) => unknown;
  calculate_pet_stats_at_growth?: (
    base: unknown,
    rawIvs: unknown,
    nature: unknown,
    level: number,
    breakthroughStage: number,
    growthLevel: number,
    roundingMode: string,
  ) => unknown;
  cultivation_rules?: () => unknown;
  infer_wild_nature?: (input: unknown) => unknown;
  infer_shell_nature?: (input: unknown) => unknown;
  plan_nature_verification?: (input: unknown) => unknown;
}

// ── WASM 实例引用（initWasm 一次性加载，之后同步调用） ──
let wasmExports: WasmExports | null = null;
let wasmReady = false;

/** WASM 是否已就绪（供 UI 显示加载状态） */
export function isWasmReady(): boolean {
  return wasmReady;
}

/**
 * 初始化 WASM 通道（应用启动时调用一次；单飞：并发调用复用同一加载 Promise，
 * 避免页面 boot 与 PVE 工作台兜底同时拉 19MB wasm 包）。
 * 加载失败不抛错、降级 TS 实现（既定双兜底设计），但会 console.warn 大声告警。
 */
let initInFlight: Promise<boolean> | null = null;

export function initWasm(callbacks?: LoadCallbacks): Promise<boolean> {
  if (wasmReady) return Promise.resolve(true);
  if (initInFlight) return initInFlight;
  initInFlight = (async () => {
    try {
      wasmExports = (await loadWasmModule('damage-core', callbacks)) as WasmExports;
      wasmReady = true;
      return true;
    } catch (e) {
      wasmExports = null;
      wasmReady = false;
      // L1-019：降级本身是既定的双兜底设计，但必须是「有声」降级——
      // TS 拷贝可能滞后于引擎，静默漂移最危险（审计 P1）
      console.warn('[damageCore] WASM 加载失败，已降级 TS 公式拷贝（可能与引擎口径漂移）:', e);
      return false;
    }
  })().finally(() => {
    initInFlight = null;
  });
  return initInFlight;
}

// ── 序列化辅助（TS 类型 → WASM DTO） ──

/** Stats → WASM PetStats（字段名 snake_case） */
function toWasmStats(s: Stats): Record<string, number> {
  return {
    hp: s.hp,
    attack: s.attack,
    magic_attack: s.magicAttack,
    defense: s.defense,
    magic_defense: s.magicDefense,
    speed: s.speed,
  };
}

/** WASM PetStats → Stats（字段名 camelCase） */
function fromWasmStats(s: Record<string, number>): Stats {
  return {
    hp: s.hp,
    attack: s.attack,
    magicAttack: s.magic_attack,
    defense: s.defense,
    magicDefense: s.magic_defense,
    speed: s.speed,
  };
}

/** NatureModifier → WASM NatureModifier（属性名英文枚举）。
 *  **必须**转 snake_case：Rust `NatureModifierDto` 走 `parse_stat_type`，只认
 *  `magic_attack`/`magic_defense`；直接送 camelCase 会让魔攻/魔防性格静默退化为中性
 *  （2026-10-26 修：既有 `calculatePetStatsAt` 魔系性格不生效的根因）。 */
const STAT_CAMEL_TO_SNAKE: Record<StatType, string> = {
  hp: 'hp',
  attack: 'attack',
  magicAttack: 'magic_attack',
  defense: 'defense',
  magicDefense: 'magic_defense',
  speed: 'speed',
};
const STAT_SNAKE_TO_CAMEL: Record<string, StatType> = {
  hp: 'hp',
  attack: 'attack',
  magic_attack: 'magicAttack',
  defense: 'defense',
  magic_defense: 'magicDefense',
  speed: 'speed',
};

function toWasmNature(n: NatureModifier): Record<string, string | null> {
  const map = (v: StatType | null): string | null =>
    v ? STAT_CAMEL_TO_SNAKE[v] ?? v : null;
  return { increased: map(n.increased), decreased: map(n.decreased) };
}

/** WASM NatureModifier → NatureModifier（snake_case → StatType camelCase，未知兜底 null） */
function fromWasmNature(n: Record<string, string | null>): NatureModifier {
  const map = (v: string | null | undefined): StatType | null =>
    v ? STAT_SNAKE_TO_CAMEL[v] ?? null : null;
  return { increased: map(n.increased), decreased: map(n.decreased) };
}

/** SkillSpec → WASM Skill */
function toWasmSkill(s: SkillSpec): Record<string, unknown> {
  return { name: s.name, base_power: s.basePower, category: s.category };
}

/** BattleContext → WASM BattleContext */
function toWasmContext(c: BattleContext): Record<string, unknown> {
  return {
    attacker_level: c.attackerLevel,
    fixed_power_delta: c.fixedPowerDelta,
    power_percent_delta: c.powerPercentDelta,
    trait_power_percent_delta: c.traitPowerPercentDelta,
    same_type_modifier: c.sameTypeModifier,
    type_modifier: c.typeModifier,
    attack_defense_rank_modifier: c.attackDefenseRankModifier,
    final_modifier: c.finalModifier,
    rounding_mode: c.roundingMode,
  };
}

/** WASM DamageResult → DamageResult（breakdown 字段名 camelCase） */
function fromWasmDamageResult(r: Record<string, unknown>): DamageResult {
  const b = (r.breakdown ?? {}) as Record<string, number>;
  return {
    damage: r.damage as number,
    hpPercent: r.hp_percent as number,
    breakdown: {
      basePowerZone: b.base_power_zone,
      effectivePower: b.effective_power,
      displayPower: b.display_power,
      attackValue: b.attack_value,
      defenseValue: b.defense_value,
      levelCoefficient: b.level_coefficient,
      rawDamage: b.raw_damage,
    },
  };
}

// ── Tauri 原生计算通道（F1：桌面 invoke 优先，wasm/TS 兜底语义零改动） ──
//
// 桌面壳（Tauri v2）内运行时，src-tauri 4 个计算命令与 Web WASM DTO 同契约
// （src-tauri/src/dto.rs：字段 snake_case 对齐 core/wasm 的 Wasm* DTO，故复用本文件
// 既有 to/from 适配器）。页面消费的是同步 API 而 invoke 异步，故采用「预热缓存」接线：
// 同步返回仍走现有 wasm/TS 链，同时异步 invoke 同参计算写缓存，后续同参调用命中
// Rust 结果（invoke 优先生效）。TS 实现与 Rust 公式逐位一致，命中前后结果无差异；
// 桌面真增益在 get_type_effectiveness 的完整克制表（TS 简化表仅火水草冰地）。
// web 构建零影响：不依赖 @tauri-apps/*，直接走 window.__TAURI_INTERNALS__.invoke
// （探测写法同 desktop-app lib/tauriTeamPersistence.ts 的 isTauriRuntime）。

interface TauriInternals {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

let tauriInvoke: TauriInternals['invoke'] | null = null;
let tauriProbed = false;

/** 探测 Tauri 运行时并取原生 invoke（探测一次，非 Tauri / 探测失败永久回落 wasm/TS 链路） */
function ensureTauriInvoke(): TauriInternals['invoke'] | null {
  if (!tauriProbed) {
    tauriProbed = true;
    try {
      const internals =
        typeof window !== 'undefined'
          ? (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__
          : undefined;
      if (internals && typeof internals.invoke === 'function') {
        const nativeInvoke = internals.invoke;
        tauriInvoke = nativeInvoke.bind(internals);
      }
    } catch {
      tauriInvoke = null;
    }
  }
  return tauriInvoke;
}

/** 预热缓存：key = 命令名 + 序列化入参（to/from 适配器输出键序固定，同参必同 key） */
const tauriCalcCache = new Map<string, unknown>();
const tauriCalcInflight = new Set<string>();
const TAURI_CALC_CACHE_LIMIT = 256;

function tauriCalcKey(cmd: string, args: Record<string, unknown>): string {
  return `${cmd}:${JSON.stringify(args)}`;
}

/** 异步 invoke Rust 命令，结果经 adapt 校验+转换后写缓存（失败静默，同步兜底链路不受影响） */
function warmTauriCalc<T>(cmd: string, args: Record<string, unknown>, adapt: (raw: unknown) => T): void {
  const invoke = ensureTauriInvoke();
  if (!invoke) return;
  const key = tauriCalcKey(cmd, args);
  if (tauriCalcCache.has(key) || tauriCalcInflight.has(key)) return;
  tauriCalcInflight.add(key);
  invoke(cmd, args)
    .then((raw) => {
      tauriCalcCache.set(key, adapt(raw));
      if (import.meta.env.DEV) console.debug('[tauri-calc] invoke 命中:', cmd);
      // 防膨胀：超限整体清空，后续调用重新预热（计算幂等，无正确性影响）
      if (tauriCalcCache.size > TAURI_CALC_CACHE_LIMIT) {
        tauriCalcCache.clear();
        tauriCalcInflight.clear();
      }
    })
    .catch(() => {
      // 命令失败 → 仅放弃缓存，wasm/TS 兜底已在同步返回中生效
    })
    .finally(() => tauriCalcInflight.delete(key));
}

/** NatureModifier → Rust parse_nature_modifier 可解析串（首 token 被解析器忽略）；
 *  半缺省传 null（Rust 端 (Some, None) 组合同样归中性，口径与 TS parseNatureModifier 一致） */
const STAT_TYPE_TO_NATURE_TOKEN: Record<StatType, string> = {
  hp: '生命',
  attack: '物攻',
  magicAttack: '魔攻',
  defense: '物防',
  magicDefense: '魔防',
  speed: '速度',
};

function natureNameOf(n: NatureModifier): string | null {
  if (!n.increased || !n.decreased) return null;
  return `synthetic ${STAT_TYPE_TO_NATURE_TOKEN[n.increased]}+ ${STAT_TYPE_TO_NATURE_TOKEN[n.decreased]}-`;
}

/** Tauri 计算通道诊断（验收用：devtools 观察 probed/active/cacheSize） */
export function __tauriCalcChannelState(): { probed: boolean; active: boolean; cacheSize: number } {
  return { probed: tauriProbed, active: tauriInvoke != null, cacheSize: tauriCalcCache.size };
}

// ── 公开 API（与 core/damageCore.ts 签名一致，WASM 就绪走 Rust，否则 TS 兜底） ──

/** 计算实际六项属性 */
export function calculatePetStats(
  base: Stats,
  ivs: Stats,
  nature: NatureModifier,
  mode: RoundingMode = 'normal',
): Stats {
  // F1：Tauri 通道（Rust 命令收 nature_name 串且硬编码 Normal 取整，非 normal 模式不适用）
  if (ensureTauriInvoke() && mode === 'normal') {
    const tauriArgs = {
      baseStats: toWasmStats(base),
      individualValues: toWasmStats(ivs),
      natureName: natureNameOf(nature),
    };
    const cached = tauriCalcCache.get(tauriCalcKey('calculate_pet_stats', tauriArgs)) as Stats | undefined;
    if (cached) return { ...cached };
    warmTauriCalc('calculate_pet_stats', tauriArgs, (raw) => {
      const r = raw as Record<string, number>;
      if (typeof r?.hp !== 'number' || typeof r?.attack !== 'number') throw new Error('DTO 契约不符');
      return fromWasmStats(r);
    });
  }
  if (wasmReady && wasmExports?.calculate_pet_stats) {
    try {
      const result = wasmExports.calculate_pet_stats(
        toWasmStats(base),
        toWasmStats(ivs),
        toWasmNature(nature),
        mode,
      ) as Record<string, number>;
      return fromWasmStats(result);
    } catch {
      // 调用异常 → 降级 TS
    }
  }
  return tsCore.calculatePetStats(base, ivs, nature, mode);
}

/** 培养参数化属性计算（公式 v2 · 原始个体 0~10 口径；wasm 优先，TS 兜底）。
 * Tauri 命令通道本批未扩（桌面 exe 重打包后接入），桌面经同步的 wasm 产物或 TS 兜底计算。 */
export function calculatePetStatsAt(
  base: Stats,
  rawIvs: Stats,
  nature: NatureModifier,
  level: number,
  breakthroughStage: number,
  mode: RoundingMode = 'normal',
  growthLevel: number = tsCore.GROWTH_PER_STAGE * breakthroughStage,
): Stats {
  const growthFn = wasmExports?.calculate_pet_stats_at_growth;
  if (wasmReady && growthFn) {
    try {
      const result = growthFn(
        toWasmStats(base),
        toWasmStats(rawIvs),
        toWasmNature(nature),
        level,
        breakthroughStage,
        growthLevel,
        mode,
      ) as Record<string, number>;
      return fromWasmStats(result);
    } catch {
      // 调用异常 → 降级 TS
    }
  }
  return tsCore.calculatePetStatsAt(base, rawIvs, nature, level, breakthroughStage, mode, growthLevel);
}

/** 阿布「心愿入场 → 首领化守护」纯规则预览（ADR-383；wasm-only，未就绪 → null）。 */
export interface WishGuardianPreview {
  entry_level: number;
  gained_levels: number;
  attack_multiplier: number;
  capped: boolean;
  fragile_below_80: boolean;
}

export function wishGuardianPreview(
  baseLevel: number,
  cost3Count: number,
  transformed: boolean,
): WishGuardianPreview | null {
  if (!(wasmReady && wasmExports?.battle_wish_guardian_preview)) return null;
  try {
    return JSON.parse(
      wasmExports.battle_wish_guardian_preview(baseLevel, cost3Count, transformed),
    ) as WishGuardianPreview;
  } catch {
    return null;
  }
}

/** 培养域规则常量（L1-018：wasm 真源优先，TS 镜像兜底）。 */
export function cultivationRules(): tsCore.CultivationRules {
  if (wasmReady && wasmExports?.cultivation_rules) {
    try {
      return wasmExports.cultivation_rules() as tsCore.CultivationRules;
    } catch {
      // 降级 TS
    }
  }
  return tsCore.cultivationRulesFallback();
}

/** 公式个体 = 原始个体 × (突破星级+1)。 */
export function effectiveIv(rawIv: number, breakthroughStage: number): number {
  return tsCore.effectiveIv(rawIv, breakthroughStage);
}

/** PVE 野怪性格推算（wasm-only：枚举重放逻辑不建 TS 兜底，未就绪显式返回 null，
 * 由 UI 呈现降级态——与既定双兜底不同，此为有意设计：推断逻辑复杂，禁止第三实现）。 */
export function inferWildNature(input: tsCore.PveInferenceInput): tsCore.PveInferenceOutput | null {
  if (wasmReady && wasmExports?.infer_wild_nature) {
    try {
      // wild_base 契约 = PetBaseStatsDto（snake_case）；前端 Stats 为 camelCase，
      // 不转换会让 serde 反序列化失败并静默返回 null（2026-10-26 修）。
      const payload = {
        ...input,
        wild_base: toWasmStats(input.wild_base),
      };
      return wasmExports.infer_wild_nature(payload) as tsCore.PveInferenceOutput;
    } catch {
      return null;
    }
  }
  return null;
}

/** 奇遇壳子性格推算（wasm-only；逻辑真源 `damage_core::shell_inference`）。
 *
 * 与 `inferWildNature` 并列：壳子无个体/无成长、性格恒 ±10%、生命由 `shell_kind` 决定。
 * 输出**不含预测伤害**（Rust 侧刻意不给），故调用方无法把预测值显示或抄进实测。
 */
export function inferShellNature(input: tsCore.ShellInferenceInput): tsCore.ShellInferenceOutput | null {
  if (wasmReady && wasmExports?.infer_shell_nature) {
    try {
      const payload = {
        ...input,
        wild_base: toWasmStats(input.wild_base),
        final_base: input.final_base ? toWasmStats(input.final_base) : undefined,
      };
      return wasmExports.infer_shell_nature(payload) as tsCore.ShellInferenceOutput;
    } catch {
      return null;
    }
  }
  return null;
}

/** PVE 验证规划器（wasm-only，未就绪返回 null；逻辑真源 damage-core）。 */
export function planNatureVerification(
  input: tsCore.NatureVerificationInput,
): tsCore.NatureVerificationOutput | null {
  if (!(wasmReady && wasmExports?.plan_nature_verification)) return null;
  try {
    const payload = {
      wild_base: toWasmStats(input.wild_base),
      wild_level: input.wild_level,
      target_nature: toWasmNature(input.target_nature),
      candidates: input.candidates.map((c) => ({
        id: c.id,
        name: c.name,
        base: toWasmStats(c.base),
        level: c.level,
        breakthrough_stage: c.breakthrough_stage,
        growth_level: c.growth_level,
        nature: toWasmNature(c.nature),
        raw_ivs: toWasmStats(c.raw_ivs),
        skills: c.skills,
      })),
    };
    const raw = wasmExports.plan_nature_verification(payload) as {
      wild_ranges: tsCore.WildStatRange[];
      recommendations: Array<Omit<tsCore.VerificationRecommendation, 'stats'> & {
        stats: Record<string, number>;
      }>;
    };
    return {
      wild_ranges: raw.wild_ranges,
      recommendations: raw.recommendations.map((r) => ({
        ...r,
        stats: fromWasmStats(r.stats),
      })),
    };
  } catch {
    return null;
  }
}

/** 计算克制倍率 */
export function calculateTypeModifier(effects: TypeEffectiveness[]): number {
  if (wasmReady && wasmExports?.calculate_type_modifier) {
    try {
      return wasmExports.calculate_type_modifier(effects);
    } catch {
      // 降级 TS
    }
  }
  return tsCore.calculateTypeModifier(effects);
}

/** 计算攻防等级系数 */
export function calculateAttackDefenseRankModifier(
  attackIncreaseRate: number,
  defenseDecreaseRate: number,
  attackDecreaseRate: number,
  defenseIncreaseRate: number,
): number {
  if (wasmReady && wasmExports?.calculate_attack_defense_rank_modifier) {
    try {
      return wasmExports.calculate_attack_defense_rank_modifier(
        attackIncreaseRate,
        defenseDecreaseRate,
        attackDecreaseRate,
        defenseIncreaseRate,
      );
    } catch {
      // 降级 TS
    }
  }
  return tsCore.calculateAttackDefenseRankModifier(
    attackIncreaseRate,
    defenseDecreaseRate,
    attackDecreaseRate,
    defenseIncreaseRate,
  );
}

/** 计算最终乘区 */
export function calculateFinalModifier(additivePercent: number, multiplicative: number[]): number {
  if (wasmReady && wasmExports?.calculate_final_modifier) {
    try {
      return wasmExports.calculate_final_modifier(additivePercent, multiplicative);
    } catch {
      // 降级 TS
    }
  }
  return tsCore.calculateFinalModifier(additivePercent, multiplicative);
}

/** 计算星陨印记威力（Power = X² + 24X - 24；WASM 优先，失败降级 TS） */
export function calculateStarfallMarkPower(stacks: number): number {
  if (wasmReady && wasmExports?.calculate_starfall_mark_power) {
    try {
      return wasmExports.calculate_starfall_mark_power(stacks);
    } catch {
      // 降级 TS
    }
  }
  return tsCore.calculateStarfallMarkPower(stacks);
}

/** WASM StarfallMarkResult → StarfallMarkResult（snake_case → camelCase） */
function fromWasmStarfallResult(r: Record<string, unknown>): StarfallMarkResult {
  const b = (r.breakdown ?? {}) as Record<string, number | string>;
  return {
    damage: r.damage as number,
    hpPercent: r.hp_percent as number,
    breakdown: {
      stacks: b.stacks as number,
      power: b.power as number,
      attackValue: b.attack_value as number,
      defenseValue: b.defense_value as number,
      attackerLevel: b.attacker_level as number,
      levelCoefficient: b.level_coefficient as number,
      attackIncreaseRate: b.attack_increase_rate as number,
      defenseDecreaseRate: b.defense_decrease_rate as number,
      defenseIncreaseRate: b.defense_increase_rate as number,
      attackDecreaseRate: b.attack_decrease_rate as number,
      attackCorrection: b.attack_correction as number,
      defenseCorrection: b.defense_correction as number,
      attackDefenseRankModifier: b.attack_defense_rank_modifier as number,
    },
  };
}

/** 计算星陨印记引爆的幻系伤害（WASM 优先，失败降级 TS） */
export function calculateStarfallMarkExplosion(
  attacker: Stats,
  defender: Stats,
  triggerCategory: 'physical' | 'magical',
  stacks: number,
  attackerLevel: number,
  attackIncreaseRate: number,
  defenseDecreaseRate: number,
  defenseIncreaseRate: number,
  attackDecreaseRate: number,
  typeModifier: number,
  damageReduce: number,
): StarfallMarkResult {
  // 陈旧 WASM 产物防护（CORR-BATTLE-072 新增第 5 参 attackerLevel）：
  // 旧胶水只有 10 个形参，多传一个不会抛异常而是**静默错位**（等级值顶进
  // attackIncreaseRate），故按形参数闸门；不匹配直接走 TS 实现。
  const wasmFn = wasmReady ? wasmExports?.calculate_starfall_mark_explosion : undefined;
  if (wasmFn && wasmFn.length >= 11) {
    try {
      const result = wasmExports!.calculate_starfall_mark_explosion!(
        toWasmStats(attacker),
        toWasmStats(defender),
        triggerCategory,
        stacks,
        attackerLevel,
        attackIncreaseRate,
        defenseDecreaseRate,
        defenseIncreaseRate,
        attackDecreaseRate,
        typeModifier,
        damageReduce,
      ) as Record<string, unknown>;
      return fromWasmStarfallResult(result);
    } catch {
      // 降级 TS
    }
  }
  return tsCore.calculateStarfallMarkExplosion(
    attacker,
    defender,
    triggerCategory,
    stacks,
    attackerLevel,
    attackIncreaseRate,
    defenseDecreaseRate,
    defenseIncreaseRate,
    attackDecreaseRate,
    typeModifier,
    damageReduce,
  );
}

/** 计算最终伤害 */
export function calculateDamage(
  attacker: Stats,
  defender: Stats,
  skill: SkillSpec,
  ctx: BattleContext,
): DamageResult {
  // F1：Tauri 通道（DTO 契约同 WASM，复用 to/from 适配器）
  if (ensureTauriInvoke()) {
    const tauriArgs = {
      attacker: toWasmStats(attacker),
      defender: toWasmStats(defender),
      skill: toWasmSkill(skill),
      context: toWasmContext(ctx),
    };
    const cached = tauriCalcCache.get(tauriCalcKey('calculate_damage', tauriArgs)) as DamageResult | undefined;
    if (cached) return { ...cached, breakdown: { ...cached.breakdown } };
    warmTauriCalc('calculate_damage', tauriArgs, (raw) => {
      const r = raw as Record<string, unknown>;
      if (typeof r?.damage !== 'number' || typeof r?.hp_percent !== 'number') throw new Error('DTO 契约不符');
      return fromWasmDamageResult(r);
    });
  }
  if (wasmReady && wasmExports?.calculate_damage) {
    try {
      const result = wasmExports.calculate_damage(
        toWasmStats(attacker),
        toWasmStats(defender),
        toWasmSkill(skill),
        toWasmContext(ctx),
      ) as Record<string, unknown>;
      return fromWasmDamageResult(result);
    } catch {
      // 降级 TS
    }
  }
  return tsCore.calculateDamage(attacker, defender, skill, ctx);
}

/** 特性威力查询请求（字段与 Rust `TraitPowerQuery` 的 camelCase 契约一一对应）。 */
export interface TraitPowerQuery {
  /** 特性中文名（= 引擎 TraitRegistry 注册键，如「热成像」） */
  traitName: string;
  skillName?: string;
  skillType?: string;
  skillEnergyCost?: number;
  skillIsAttack?: boolean;
  skillHasAdditionalEffects?: boolean;
  selfTypes?: string[];
  selfCarriedSkillTypes?: string[];
  skillSlotIndex?: number;
  enemyCarriedEnergyCosts?: number[];
  enemyCarriedSkillTypes?: string[];
  enemyHasLeaderForm?: boolean;
  lastTurnUsedSkillTypes?: string[];
  selfMovesFirst?: boolean;
  enemyMeteorStacks?: number;
  selfTraitBuffStacks?: Record<string, number>;
  selfBurstActive?: boolean;
}

/** 特性威力查询结果（三通道分离，见 Rust `TraitPowerResult`）。 */
export interface TraitPowerResult {
  traitName: string;
  /** false = 引擎未收录该特性（不代表「无加成」） */
  known: boolean;
  /** false = 上下文不足无法判定；此时三通道恒 0，**禁止**当成「特性不生效」 */
  determinate: boolean;
  /** 缺失/不可用的上下文项（camelCase 字段名，或 "unsupported"） */
  missing: string[];
  powerPercent: number;
  powerPercentDelta: number;
  fixedPower: number;
}

/**
 * 查询特性对某技能的威力加成（ADR-315：引擎单点，禁止前端另建静态表）。
 *
 * **无 TS 兜底**：特性条件是多分支规则，TS 再实现一份必然与引擎漂移
 * （历史形态 = Android `TraitPowerResolver` 双源）。WASM 未就绪或调用失败
 * 一律返回 `null`，由 UI 转「手动填写」——这是 L1-018 / L1-019 要求的有声降级。
 */
export function queryTraitPower(query: TraitPowerQuery): TraitPowerResult | null {
  if (!wasmReady || !wasmExports?.trait_power_preview) return null;
  try {
    const raw = wasmExports.trait_power_preview(JSON.stringify(query));
    const parsed = JSON.parse(raw) as TraitPowerResult & { error?: string };
    if (parsed.error) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** 特性受击侧查询请求（ADR-346；字段与 Rust `TraitIncomingQuery` camelCase 一一对应）。
 *  **方向：side 0 = 防守方（特性持有者）**，攻击方上下文全部是「敌方」视角。 */
export interface TraitIncomingQuery {
  /** 防守方特性注册名（= 引擎 TraitRegistry 键，如「绝对秩序」） */
  traitName: string;
  /** mainSkill / counterAttack / starfallExplosion / statusTick */
  damageSource?: string;
  /** 攻击技能系别；星陨固定 "phantom"，中毒 tick 固定 "poison" */
  attackType?: string;
  /** 引擎有效能耗（受能耗增减影响后的值） */
  effectiveCost?: number;
  /** 攻击方自身系别（绝对秩序判本系） */
  attackerTypes?: string[];
  /** 攻击方当前能量（惊吓；结算时点 = 扣能量后） */
  attackerEnergy?: number;
  /** 防御方携带技能系别（偏振 / 完全偏振） */
  defenderCarriedSkillTypes?: string[];
  /** 防御方有效战斗等级（battle_level()，不是面板等级） */
  defenderBattleLevel?: number;
  /** 防御方本回合是否先手（展翅） */
  defenderMovesFirst?: boolean;
  /** 覆写前的原始属性克制倍率（狂欢开始） */
  originalTypeModifier?: number;
}

/** 特性受击侧查询结果（ADR-346）。 */
export interface TraitIncomingResult {
  traitName: string;
  /** false = 引擎未收录（不代表「没有减伤」） */
  known: boolean;
  /** false = 上下文不足；此时两通道恒中性，**禁止**当成「不生效」（L1-019） */
  determinate: boolean;
  /** 缺失的上下文项（camelCase） */
  missing: string[];
  /** 最终乘区：1.0 中性、0.0 免疫、>1.0 易伤 */
  incomingMultiplier: number;
  /** 覆写后的属性克制倍率；null = 不覆写 */
  typeModifierOverride: number | null;
}

/**
 * 查询防守方特性的受击侧效果（ADR-346：引擎单点，禁止前端另建静态表）。
 *
 * **无 TS 兜底**：与 `queryTraitPower` 同口径——WASM 未就绪/调用失败/返回 error
 * 一律 `null`，由 UI 转「手动填写 + 未知提示」，绝不静默按 1.0 处理（L1-019）。
 */
export function queryTraitIncoming(query: TraitIncomingQuery): TraitIncomingResult | null {
  if (!wasmReady || !wasmExports?.trait_incoming_preview) return null;
  try {
    const raw = wasmExports.trait_incoming_preview(JSON.stringify(query));
    const parsed = JSON.parse(raw) as TraitIncomingResult & { error?: string };
    if (parsed.error) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** 解析性格名 */
export function parseNatureModifier(name: string | null | undefined): NatureModifier {
  if (wasmReady && wasmExports?.parse_nature_modifier) {
    try {
      const result = wasmExports.parse_nature_modifier(name ?? null) as Record<string, string | null>;
      return fromWasmNature(result);
    } catch {
      // 降级 TS
    }
  }
  return tsCore.parseNatureModifier(name);
}

/** 攻击属性对防守方（可能双属性）的克制倍率（WASM 完整类型表，失败降级简化表） */
export function getTypeEffectiveness(attackingType: string, defendingTypes: string[]): number {
  // F1：Tauri 通道（Rust full_type_chart，桌面真增益：TS 简化表仅 5 属性）
  if (ensureTauriInvoke()) {
    const tauriArgs = { attackType: attackingType, defendTypes: defendingTypes };
    const cached = tauriCalcCache.get(tauriCalcKey('get_type_effectiveness', tauriArgs));
    if (typeof cached === 'number') return cached;
    warmTauriCalc('get_type_effectiveness', tauriArgs, (raw) => {
      if (typeof raw !== 'number') throw new Error('DTO 契约不符');
      return raw;
    });
  }
  if (wasmReady && wasmExports?.get_type_effectiveness) {
    try {
      return wasmExports.get_type_effectiveness(attackingType, defendingTypes);
    } catch {
      // 降级 TS
    }
  }
  // TS 兜底：用 core 的克制倍率公式 + 简化克制表
  const effects: TypeEffectiveness[] = defendingTypes.map((t) => {
    const m = SIMPLE_CHART[attackingType]?.[t] ?? 1;
    return m > 1 ? 'weak' : m < 1 ? 'resist' : 'normal';
  });
  return tsCore.calculateTypeModifier(effects);
}

/** 属性英文名 → 中文带"系"后缀全称（WASM element_type_label，失败降级本地映射） */
export function elementTypeLabel(name: string): string {
  // F1：Tauri 通道（Rust ElementType::label_for_name）
  if (ensureTauriInvoke()) {
    const tauriArgs = { name };
    const cached = tauriCalcCache.get(tauriCalcKey('element_type_label', tauriArgs));
    if (typeof cached === 'string') return cached;
    warmTauriCalc('element_type_label', tauriArgs, (raw) => {
      if (typeof raw !== 'string') throw new Error('DTO 契约不符');
      return raw;
    });
  }
  if (wasmReady && wasmExports?.element_type_label) {
    try {
      return wasmExports.element_type_label(name);
    } catch {
      // 降级本地映射
    }
  }
  return TS_TYPE_LABELS[name] ?? name;
}

// ── 纯 TS 兜底数据（与 core/damageCore.ts 的简化克制表同源） ──

/** 简化克制表（WASM 未就绪时 getTypeEffectiveness 兜底） */
const SIMPLE_CHART: Record<string, Record<string, number>> = {
  fire: { grass: 2, ice: 2, water: 0.5, fire: 0.5 },
  water: { fire: 2, ground: 2, water: 0.5, grass: 0.5 },
  grass: { water: 2, ground: 2, fire: 0.5, grass: 0.5 },
};

/** 属性英文名 → 中文全称（WASM 未就绪时 elementTypeLabel 兜底） */
const TS_TYPE_LABELS: Record<string, string> = {
  normal: '普通系',
  grass: '草系',
  fire: '火系',
  water: '水系',
  light: '光系',
  ground: '地系',
  ice: '冰系',
  dragon: '龙系',
  electric: '电系',
  poison: '毒系',
  bug: '虫系',
  fighting: '武系',
  flying: '翼系',
  cute: '萌系',
  ghost: '幽系',
  dark: '恶系',
  machine: '机械系',
  phantom: '幻系',
};

// ── 同步便捷导出（复用 TS 实现，供无需 WASM 的场景） ──

/** 平衡后最大个体值（全 60，纯 TS，无 WASM 依赖） */
export function balancedIvs(): Stats {
  return tsCore.balancedIvs();
}

/** 中性性格（纯 TS） */
export function neutralNature(): NatureModifier {
  return tsCore.neutralNature();
}

/** 默认战斗上下文（等级 60，纯 TS） */
export function defaultContext(): BattleContext {
  return tsCore.defaultContext();
}