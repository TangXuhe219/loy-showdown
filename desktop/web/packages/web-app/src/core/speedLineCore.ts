/**
 * 战斗助手 speed-line / 性格 IV 推断纯内核（对齐 Flutter SpeedLineAnalyzer + NatureIvInferencer）
 *
 * 精确移植 Flutter lib/application/speed_line_analyzer.dart 与 nature_iv_inferencer.dart：
 * - 我方：完整配置（性格 + 逐精灵个体值）→ damageCore.calculatePetStats → 确定速度值
 * - 敌方：仅形态种族值 → 理论极值区间（IV=0/性格-10% ~ IV=60/性格+20%）
 * - 性格 IV 推断：Phase 1 展示全部三种性格方向（加速 1.2 / 中性 1.0 / 减速 0.9），IV 0-60
 *
 * 数据流向：页面 → speedLineCore → SpeedLineData → SpeedLineChart（SVG 鱼骨图）
 *
 * 个体值说明：与 Flutter _buildMySpeedPoint 一致，逐精灵读取 build.ivs；
 * Web 槽位未设置个体值时（旧数据/缺省），由页面传 undefined → 兜底满个体（60）。
 *
 * ✅ 符合 L1-001（纯逻辑层，无 UI/平台依赖）、L2-004（核心可独立单测）
 */
import type { PetFormEntry } from '../data/petCatalog';
import type { I18nText } from './battleAdvice';
import { computeBonusSpeed, getTraitSpeedBonuses } from '../data/traitSpeedBonusPreview';
import {
  calculatePetStats,
  parseNatureModifier,
  balancedIvs,
  type Stats,
} from '../wasm/damageCore';

// ── 数据模型（对齐 Flutter lib/models/speed_line.dart + nature_iv_inference.dart） ──

/** 特性速度加成档位（引擎预览表；如预警 1 层 / 2 层各一档） */
export interface SpeedBonusScenario {
  /** 该档位下的速度 = 配置确定速度 + 加成（乘算口径对齐 speedRanking：按档位单独取整后相加） */
  speed: number;
  /** 加成描述（引擎表中文文案，如「特性+50×2」） */
  description: string;
}

/** 我方精灵速度点（确定值） */
export interface SpeedPoint {
  petName: string;
  formName: string;
  /** 形态 id（Web 以 formId 作为稳定 uid） */
  formUid: number;
  /** 配置确定速度（性格 + 个体值；**不含**特性加成——加成多为对局条件触发，不抬高主值） */
  speed: number;
  /** 特性速度加成档位（引擎预览表查询；空数组 = 该特性无速度加成） */
  bonusScenarios: SpeedBonusScenario[];
  typeName: string;
  /** 小头像 URL（图鉴 sprite/icon；2026-10-05 鱼骨图美化） */
  avatarUrl: string | null;
}

/** 敌方精灵速度区间（理论极值 + 记录观测收窄） */
export interface SpeedRange {
  petName: string;
  formName: string;
  formUid: number;
  min: number;
  max: number;
  typeName: string;
  span: number;
  rangeText: string;
  /**
   * 实际观测上限（2026-10-05 用户口径：从技能/换人的先后顺序反推——我方先动 ⇒
   * 敌方出战者速度 ≤ 我方速度）；缺省 undefined = 无观测（画满理论 max）。
   */
  observedMax?: number;
  /** 实际观测下限（敌方先动 ⇒ 敌方出战者速度 ≥ 我方速度）；缺省 undefined = 无观测。 */
  observedMin?: number;
  /** 任一方向有观测收窄（图表「已收窄」标记）。 */
  observed: boolean;
  /** 当前展示区间（观测收窄后 ≠ 理论 min~max）。 */
  displayText: string;
  /** 小头像 URL（图鉴 sprite/icon；2026-10-05 鱼骨图美化）。 */
  avatarUrl: string | null;
}

/** 速度线整体数据 */
export interface SpeedLineData {
  myPoints: SpeedPoint[];
  enemyRanges: SpeedRange[];
  scaleMin: number;
  scaleMax: number;
  scaleSpan: number;
}

/** 性格候选（labelKey = 展示标签 i18n 键，消费点 t() 渲染；natureName 为游戏数据名） */
export interface NatureCandidate {
  natureName: string;
  speedModifier: number;
  labelKey: string;
}

/** IV 范围（内部值 0-60；用户视角 = 内部值 ÷ 6） */
export interface IvRange {
  min: number;
  max: number;
  displayMin: string;
  displayMax: string;
  displayRange: string;
}

/** 单只敌方精灵的性格 IV 推断结果 */
export interface NatureIvInference {
  petName: string;
  formName: string;
  formUid: number;
  speedRange: SpeedRange;
  possibleNatures: NatureCandidate[];
  possibleIvRange: IvRange;
}

// ── 常量（对齐 Flutter nature_iv_inferencer.dart Phase 1 全部三种性格方向） ──
const ALL_NATURES: NatureCandidate[] = [
  { natureName: '加速度', speedModifier: 1.2, labelKey: 'speed_line_nature_up' },
  { natureName: '中性', speedModifier: 1.0, labelKey: 'speed_line_nature_neutral' },
  { natureName: '减速度', speedModifier: 0.9, labelKey: 'speed_line_nature_down' },
];

/** 用户视角 IV 范围（内部值 ÷ 6） */
function toIvRange(min: number, max: number): IvRange {
  const displayMin = (Math.floor(min / 6)).toString();
  const displayMax = (Math.floor(max / 6)).toString();
  return { min, max, displayMin, displayMax, displayRange: `${displayMin}-${displayMax}` };
}

// ── 速度线分析 ──

/** 计算我方精灵确定速度值（性格 + 满个体 → calculatePetStats.speed） */
function calcMySpeed(form: PetFormEntry, natureName: string | null, ivs?: Stats): number {
  const stats = calculatePetStats(form.baseStats, ivs ?? balancedIvs(), parseNatureModifier(natureName));
  return stats.speed;
}

/** 计算敌方精灵速度理论极值区间（对齐 Flutter _buildEnemySpeedRange）。
 *  [obs]：记录观测收窄（min/max 双向；先后手反推，见 speedObservation.ts）。
 *  头像 URL：sprite 优先、icon 兜底（均可能为 null）。 */
function calcEnemySpeedRange(
  form: PetFormEntry,
  obs?: { min?: number; max?: number },
): SpeedRange {
  const base = form.baseStats.speed;
  // 下限：IV=0 + 性格减速度（0.9）
  const beforeNatureMin = Math.round(1.1 * base + 10);
  const tMin = Math.round(beforeNatureMin * 0.9) + 50;
  // 上限：IV=60 + 性格加速度（1.2），IV=60 对应 60 × 0.55 = 33 的速度种族值修正
  const beforeNatureMax = Math.round(1.1 * base + 60 * 0.55 + 10);
  const tMax = Math.round(beforeNatureMax * 1.2) + 50;
  // 观测收窄（clamp 到理论区间内；min < max 恒保持）
  const observedMax = obs?.max != null ? Math.max(tMin, Math.min(tMax, obs.max)) : undefined;
  const observedMin = obs?.min != null ? Math.max(tMin, Math.min(tMax, obs.min)) : undefined;
  const lo = observedMin ?? tMin;
  const hi = Math.max(lo, observedMax ?? tMax);
  const observed = observedMax != null || observedMin != null;
  return {
    petName: form.petName,
    formName: form.formName ?? '',
    formUid: form.formId,
    min: tMin,
    max: tMax,
    typeName: form.primaryType,
    span: hi - lo,
    rangeText: `${tMin}~${tMax}`,
    ...(observedMax != null ? { observedMax } : {}),
    ...(observedMin != null ? { observedMin } : {}),
    observed,
    displayText: observed ? `${lo}~${hi}` : `${tMin}~${tMax}`,
    avatarUrl: form.iconUrl ?? form.spriteUrl ?? null,
  };
}

/** 计算可变刻度范围（对齐 Flutter SpeedLineData.scaleMin/scaleMax；含特性加成档位速度与观测收窄端） */
function calcScale(myPoints: SpeedPoint[], enemyRanges: SpeedRange[]): { scaleMin: number; scaleMax: number } {
  const allSpeeds = [
    ...myPoints.map((p) => p.speed),
    ...myPoints.flatMap((p) => p.bonusScenarios.map((s) => s.speed)),
    ...enemyRanges.flatMap((r) => [r.min, r.max, r.observedMin ?? r.min, r.observedMax ?? r.max]),
  ];
  if (allSpeeds.length === 0) return { scaleMin: 0, scaleMax: 360 };
  const lower = Math.min(...allSpeeds);
  const upper = Math.max(...allSpeeds);
  return { scaleMin: lower - 20, scaleMax: upper + 20 };
}

/** 我方速度线条目（对齐 Flutter PetBuild：形态 + 性格 + 逐精灵个体值） */
export interface SpeedLineEntry {
  form: PetFormEntry;
  natureName: string | null;
  /** 个体值（完整六维 Stats；缺省 → 满个体 60 兜底） */
  ivs?: Stats;
}

/**
 * 分析双方速度线。
 * [myEntries] 我方阵容（形态 + 性格 + 逐精灵个体值）；[enemyForms] 敌方形态列表；
 * [enemyObservations] 敌方观测收窄（formUid → {min?, max?}；记录先后手反推，缺省无）。
 *
 * 特性速度加成（2026-09-28 接线）：我方每只按引擎预览表展开加成档位
 * （bonusScenarios），主值 speed 恒为配置确定值。注意：本模块为事件路径
 * （点击「分析」/打开速度线弹窗时调用），调用时 wasm 已随 App 启动预热就绪；
 * 渲染路径的就绪响应式由 useWasmReady 负责（SpeedRankingPage）。
 */
export function buildSpeedLineData(
  myEntries: SpeedLineEntry[],
  enemyForms: PetFormEntry[],
  enemyObservations?: Map<number, { min?: number; max?: number }>,
): SpeedLineData {
  const myPoints: SpeedPoint[] = myEntries.map(({ form, natureName, ivs }) => {
    const speed = calcMySpeed(form, natureName, ivs);
    const bonusScenarios = getTraitSpeedBonuses(form.trait?.name).map((bonus) => ({
      speed: speed + computeBonusSpeed(speed, bonus),
      description: bonus.description,
    }));
    return {
      petName: form.petName,
      formName: form.formName ?? '',
      formUid: form.formId,
      speed,
      bonusScenarios,
      typeName: form.primaryType,
      avatarUrl: form.iconUrl ?? form.spriteUrl ?? null,
    };
  });
  const enemyRanges = enemyForms.map((f) =>
    calcEnemySpeedRange(f, enemyObservations?.get(f.formId)),
  );
  const { scaleMin, scaleMax } = calcScale(myPoints, enemyRanges);
  return { myPoints, enemyRanges, scaleMin, scaleMax, scaleSpan: scaleMax - scaleMin };
}

/** 推断单只敌方精灵的性格 IV（对齐 Flutter NatureIvInferencer.infer Phase 1） */
export function inferNatureIv(form: PetFormEntry, speedRange: SpeedRange): NatureIvInference {
  return {
    petName: form.petName,
    formName: form.formName ?? '',
    formUid: form.formId,
    speedRange,
    possibleNatures: ALL_NATURES,
    possibleIvRange: toIvRange(0, 60),
  };
}

/**
 * 生成首发建议文案引用（对齐 Flutter battle_assistant_provider._generateLeadSuggestion）。
 * 逻辑：对比我方最快确定速度 vs 敌方最高理论上限，判断先手关系。
 * 恒用配置确定值、不消费特性加成档位（2026-09-28 口径）：档位多为对局条件触发
 * （预警/先知逐层、虫群鼓舞视队友），据此抬高先手判断会虚报；档位只在图表上作附加标记。
 */
export function generateLeadSuggestion(myPoints: SpeedPoint[], enemyRanges: SpeedRange[]): I18nText {
  if (myPoints.length === 0) return { key: 'speed_line_need_my_lineup' };
  if (enemyRanges.length === 0) return { key: 'speed_line_need_enemy_lineup' };

  // 我方最快（并列取第一只）
  const myFastest = myPoints.reduce((a, b) => (b.speed > a.speed ? b : a));
  // 敌方最高理论上限
  const enemyTop = enemyRanges.reduce((a, b) => (b.max > a.max ? b : a));

  const myName = myFastest.formName ? `${myFastest.petName}（${myFastest.formName}）` : myFastest.petName;
  const enemyName = enemyTop.formName ? `${enemyTop.petName}（${enemyTop.formName}）` : enemyTop.petName;

  if (myFastest.speed > enemyTop.max) {
    return { key: 'speed_line_lead_us', params: { myName, mySpeed: myFastest.speed, enemyMax: enemyTop.max } };
  }
  if (myFastest.speed < enemyTop.min) {
    return { key: 'speed_line_lead_enemy', params: { enemyName, enemyMin: enemyTop.min, mySpeed: myFastest.speed } };
  }
  return {
    key: 'speed_line_lead_close',
    params: { myName, mySpeed: myFastest.speed, enemyName, range: enemyTop.rangeText },
  };
}
