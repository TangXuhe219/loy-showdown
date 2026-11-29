/**
 * PVE 样本载荷**纯组装**（ADR-311 · 2026-11-07）。
 *
 * 本模块只做「入参 → 载荷」的确定性变换：**零网络、零存储、零副作用**，故可单独单测
 * （L2-004）。落队列与上报在 `pveSample.ts`。
 *
 * ## 真值标签（用户 2026-11-07 提议 + 同批确认）
 *
 * 让用户在游戏里看到野怪性格后填回来，我们就有了**验证素材**——这正好补上 ADR-310 §5
 * 缺的东西（知道真性格就能直接反解壳子该维的实际值，K 的绝对标定因此可收敛）。
 *
 * 但必须守住「**标签绝不回灌推断**」（用户原话「不回灌是对的，我的意思也是这样」）：
 * - 标签只出现在 `label` 字段，**不进 `observations`**、不参与任何计算；
 * - 若把标签喂进计算，验证就变成自证——与「预测伤害冒充实测」同一类污染（ADR-311 硬规则 3 的姊妹条）。
 *
 * 另记两个可审计字段，让下游自己决定信不信，而不是由我们替它假设：
 * - `source`：`in_game`（游戏内真看到，唯一可信档）/ `user_guess`（用户判断，弱标签）；
 * - `filled_after_inference`：是否在**看到推算结果之后**才填（true ⇒ 可能被建议值锚定）。
 *
 * ## 两级指纹
 *
 * - `input_uid`：只哈希输入（**不含 label**）⇒ 同一次实测补标签前后同值，可配对；
 * - `sample_uid`：哈希全量 ⇒ 补了标签是一条**新样本**，服务端 `ON CONFLICT DO NOTHING`
 *   不会覆盖盲样本 ⇒ 「模型当时说了什么」与「真值」两份都留得住。
 */

import type { BaseStats } from '../../../data/petCatalog';
import type { PveInferenceOutput, PveObservation, ShellInferenceOutput } from '../../../wasm/damageCore';
import type { PveFirstMover, PveMyConfig, PveObservationLabel, PveRoundRow, PveSideBuffs } from './pveModel';

/** 样本契约版本（与 `docs/data/pve_nature_sample_v1.schema.json` 同步）。 */
export const PVE_SAMPLE_SCHEMA = 'pve_nature_sample/v1';

/** 采样时**应当**有、但这批界面还采不到的字段（显式登记，禁止静默）。 */
export const KNOWN_GAPS = {
  /** 每个效果骰的数值：目录里只有 id 与影响面，游戏内实际数值未记录 */
  effect_dice_magnitude: '效果骰只记录名称，未记录数值',
  /** 蓄力类技能是否改下一击威力：未建模 */
  charge_power: '蓄力类技能的威力口径未知',
  /** 敌方（壳子）个体：壳子无个体，仅普通野怪需要 */
  wild_raw_ivs: '野怪个体未录入（普通野怪路径才有意义）',
} as const;

/**
 * 实机确认的真实性格（可选）。**只作记录，绝不回灌推断**。
 */
export interface PveSampleLabel {
  increased: string | null;
  decreased: string | null;
  /** `in_game` = 游戏内真的看到（唯一可信档）；`user_guess` = 用户判断（弱标签）。 */
  source: 'in_game' | 'user_guess';
  /** 是否在看到推算结果之后才填（true ⇒ 可能被模型输出锚定，下游须降权/排除）。 */
  filled_after_inference: boolean;
}

export interface PveSamplePayload {
  schema: string;
  sample_uid: string;
  /** 输入指纹（不含 label）：把「盲样本」与「带标签样本」配对成同一次实测。 */
  input_uid: string;
  /** `shell` = 奇遇壳子（inferShellNature）；`wild` = 普通野怪（inferWildNature） */
  source: 'shell' | 'wild';
  /** 壳子类型原文（普通野怪路径为空串） */
  shell_kind: string;
  wild: {
    base: BaseStats;
    level: number;
    /** 普通野怪路径的生命倍率（壳子路径不适用，恒 1） */
    hp_multiplier: number;
  };
  my: {
    family_id: number | null;
    form_index: number;
    level: number;
    stage: number;
    growth: number;
    /** 性格完整名（含加减项），未选为 null */
    nature_name: string | null;
    /** 六维原始个体（0~10）——ADR-310 §5.6 要求记全，缺则由 gaps 标注 */
    raw_ivs: Record<string, number>;
    /** 是否来自已保存配置（`manual` = 手工改过） */
    source: string | null;
  };
  rounds: Array<{
    round: number;
    first_mover: string;
    our_skill_id: number | null;
    wild_skill_id: number | null;
    /** 用户手填实测值（**不接受引擎预测**） */
    our_damage: number;
    wild_damage: number;
    our_damage_crit: boolean;
    enemy_remaining_percent: number;
    has_status: boolean;
  }>;
  buffs: { our: PveSideBuffs; enemy: PveSideBuffs };
  /** 实际喂给引擎的观测（与 rounds 同源的派生结果，便于离线复算） */
  observations: PveObservation[];
  observation_labels: PveObservationLabel[];
  /** 引擎结论快照（**不含任何预测伤害**） */
  verdict: {
    compatible_count: number;
    total: number;
    diagnostics: string[];
    unsupported: string[];
    input_error: string | null;
  } | null;
  /** 实机确认的真实性格（可选；留空 = 盲样本）。 */
  label: PveSampleLabel | null;
  /** 缺项显式登记（L1-019） */
  gaps: string[];
  captured_at: string;
  app_version: string;
}

export type PveSampleArgs = {
  isShell: boolean;
  shellKind: string;
  wildBase: BaseStats;
  wildLevel: number;
  observations: PveObservation[];
  observationLabels: PveObservationLabel[];
  myConfig: PveMyConfig;
  rounds: PveRoundRow[];
  firstMover: PveFirstMover;
  ourBuffs: PveSideBuffs;
  enemyBuffs: PveSideBuffs;
  result: PveInferenceOutput | ShellInferenceOutput | null;
  /** 用户填的实机真性格（可选）。只记录，绝不参与推断。 */
  label?: PveSampleLabel | null;
};

/** FNV-1a 32 位：载荷归一化后取稳定指纹（不引第三方依赖）。 */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * 纯组装：参数 → 样本载荷（无副作用，便于单测）。
 *
 * 两条不变量由 `tests/pve-sample.test.ts` 钉死：
 * 1. **标签不进 observations**；同输入下带/不带标签的 `input_uid` 相同、`sample_uid` 不同。
 * 2. 已采字段恒带 `gaps`（缺项不补默认值，L1-019）。
 */
export function buildPveSamplePayload(args: PveSampleArgs): PveSamplePayload {
  const { isShell, shellKind, wildBase, wildLevel, observations, myConfig, rounds, firstMover } = args;

  const gaps: string[] = [];
  // 个体是否记全（六维都有值才算全；本界面只允许编辑部分维，故如实标注）
  const ivKeys = ['hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed'];
  const rawIvs = (myConfig.ivs ?? {}) as Record<string, number>;
  if (!ivKeys.every((k) => typeof rawIvs[k] === 'number')) {
    gaps.push(KNOWN_GAPS.wild_raw_ivs);
  }
  if (args.ourBuffs.effectIds.length > 0 || args.enemyBuffs.effectIds.length > 0) {
    gaps.push(KNOWN_GAPS.effect_dice_magnitude);
  }
  gaps.push(KNOWN_GAPS.charge_power);

  const result = args.result;
  const core: Omit<PveSamplePayload, 'sample_uid' | 'input_uid' | 'captured_at' | 'app_version'> = {
    schema: PVE_SAMPLE_SCHEMA,
    source: isShell ? 'shell' : 'wild',
    shell_kind: isShell ? shellKind : '',
    wild: {
      base: wildBase,
      level: wildLevel,
      // 壳子生命由形态决定，不吃倍率；普通野怪路径当前界面不再暴露倍率（恒 1）
      hp_multiplier: 1,
    },
    my: {
      family_id: myConfig.familyId,
      form_index: myConfig.formIndex,
      level: myConfig.level,
      stage: myConfig.stage,
      growth: myConfig.growth,
      // 性格存**完整名**（如「胆小 速度+ 物攻-」）——名字本身带加减项，
      // 拆解由消费方做，避免这里再造一套解析口径。
      nature_name: myConfig.nature,
      raw_ivs: rawIvs,
      source: myConfig.sourceId ?? null,
    },
    rounds: rounds.map((r, idx) => ({
      round: idx + 1,
      first_mover: firstMover,
      our_skill_id: r.ourSkillId,
      wild_skill_id: r.wildSkillId,
      // ⚠️ 只采**用户手填的实测值**；引擎预测不参与、也不写入（ADR-311 硬规则 3）
      our_damage: r.ourDamage,
      wild_damage: r.wildDamage,
      our_damage_crit: r.crit,
      enemy_remaining_percent: r.remainingPercent,
      has_status: r.hasStatus,
    })),
    buffs: { our: args.ourBuffs, enemy: args.enemyBuffs },
    observations,
    observation_labels: args.observationLabels,
    verdict: result
      ? {
          compatible_count: result.verdicts.filter((v) => v.compatible).length,
          total: result.verdicts.length,
          diagnostics: result.observation_diagnostics,
          unsupported: 'unsupported' in result ? result.unsupported : [],
          input_error: 'input_error' in result ? result.input_error : null,
        }
      : null,
    label: args.label ?? null,
    gaps,
  };

  // 两级指纹：
  // - input_uid 只算输入（不含 label）⇒ 同一次实测无论有没有补标签都同值，可配对；
  // - sample_uid 算全量 ⇒ 补了标签是一条**新样本**（服务端 ON CONFLICT 不会覆盖盲样本）。
  //   这样「盲样本」（模型当时说了什么）与「带标签样本」（真值）都留得住。
  const input_uid = fnv1a(JSON.stringify({ ...core, label: null }));
  const sample_uid = fnv1a(JSON.stringify(core));

  return {
    ...core,
    sample_uid,
    input_uid,
    captured_at: new Date().toISOString(),
    app_version: (import.meta.env?.VITE_APP_VERSION as string | undefined) ?? 'web-dev',
  };
}
