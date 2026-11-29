/**
 * 视觉识别流采集与「视觉×协议」对账 diff（ADR-098 · 2026-10-11）。
 *
 * 定位：主窗侧唯一生产者（ADR-095 口径）——poller / bannerWatch 喂料，本模块组装
 * 「视觉原始识别值 + 协议同刻快照 + 三档 diff」的行记录，逐行经
 * `assistant_log_vision_trace` 落 JSONL（Rust 侧同时写尾缓存供视觉对账调试窗
 * `vision_debug_tail` 拉取）。调试窗为纯视图，不 import 本模块。
 *
 * 为什么必须有这条链：视觉原始值（出战名/HP/技能名/伤害）在 recognizeBattleFrame
 * 内被仲裁层（hpSource 优先级 / 协议校正 / 闭集过滤）吸收后即丢弃，F-47 黑匣子对的
 * 是「协议 vs 最终展示」——本模块补上「视觉本来识别出了什么」这一半，人工对账与
 * 对表样本积累（未来视觉自动写回协议定案的原料，CORR-RECOG-012 口径不变）自此有据。
 *
 * diff 三档口径（不吞信息原则）：
 * - strict：严格不一致（trim 后不等且不互相包含）；
 * - loose：宽松等价（互相包含，如「迪莫」vs「圣火迪莫」——形态读差场景，单独列档）；
 * - 一致：不列行。
 * HP 为数值对账：|Δ| ≤ 2 视为采样时刻差的噪声不列（原始值仍在帧快照里，不吞信息）。
 */
import { isTauri, diagLog } from './assistantCapture';
import type { BattleFieldRecognitionResult } from './battleFieldRecognition';
import { getProtocolTruth, type ProtocolTruth } from './protocolTruthFeed';
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
// ADR-099：技能名闭集最近邻（对账 diff 的集合级口径——视觉 4 槽面板 vs 协议 7 技能池
// 逐位对齐天然全错，改为「每条视觉技能是否∈协议池（精确/模糊）」）。
import { fuzzyMatchBest } from './bannerFuzzyAlign';

/** 对账差异行（三档；HP 数值行附 delta）。 */
export interface VisionDiffLine {
  /** 对照维度（我方出战 / 敌方出战 / 我方HP / 敌方HP% / 技能1..7）。 */
  key: string;
  level: 'strict' | 'loose';
  /** 视觉原始识别值（显示用；null 识别 → '-'）。 */
  vision: string;
  /** 协议同刻值（显示用；缺席 → '-'）。 */
  proto: string;
  /** 数值行附差值（如 'Δ-12'）；非数值行省略。 */
  delta?: string;
}

/** 识别帧记录（一行 JSONL；双侧快照同行——离线单文件即可对账）。 */
export interface VisionTraceFrame {
  kind: 'field';
  t: number;
  scene: string;
  my: {
    name: string | null;
    hp: number | null;
    energy: number | null;
    skills: string[];
    damages: Record<string, number>;
  };
  enemy: { name: string | null; hpPercent: number | null; energy: number | null };
  proto: {
    roundNo: number;
    myActive: string;
    enemyActive: string;
    mySkills: string[];
    /** 协议 hpByName 快照（视觉侧可对齐的数值真值；-1 = 该侧缺席）。 */
    myHp: number;
    myHpMax: number;
    enemyHp: number;
    enemyHpMax: number;
  };
  diff: VisionDiffLine[];
}

/** 横幅 OCR 事件记录（含被白名单门拒收的——对账要看门控拒了什么）。 */
export interface VisionTraceBanner {
  kind: 'banner';
  t: number;
  /** OCR 原文。 */
  raw: string;
  /** 解析类型（BannerEvent.type；'' = 未过解析）。 */
  parsedType: string;
  /** 门控三态：gate-pass = 过白名单门 / noise-dropped = 判噪声拒收 / raw = 原文快照（未过解析）。 */
  gate: 'gate-pass' | 'noise-dropped' | 'raw';
  channel: 'watcher' | 'poller';
}

/** 段位/分数区域 OCR 记录（ADR-119 P0 对表埋点：原值落盘供「视觉 × 协议段位星」同帧对表）。 */
export interface VisionTraceRank {
  kind: 'rank';
  t: number;
  /** regionId → 识别原值（文本不解析不归一——L1-019 原值透传；区域未跑则缺席键）。 */
  values: Record<string, { text: string; success: boolean; confidence: number }>;
}

/** 帧环形留存上限（对齐 Rust 1324 表演流 60 帧滚动先例；内存态，落盘不受限）。 */
const FRAME_RING_CAP = 60;
/** 横幅环形留存上限。 */
const BANNER_RING_CAP = 30;
/** HP 对账噪声阈值（视觉与协议采样时刻不同，≤2 的差视为时刻差噪声）。 */
const HP_NOISE_TOLERANCE = 2;

let frames: VisionTraceFrame[] = [];
let banners: VisionTraceBanner[] = [];
/** 落盘路径（首行写入成功后留存，调试窗展示用；null = 尚未落盘）。 */
let traceFilePath: string | null = null;

const norm = (s: string | null | undefined): string => (s ?? '').trim();
const looseEq = (a: string, b: string): boolean => !a || !b || a.includes(b) || b.includes(a);
const disp = (s: string): string => s || '-';

/**
 * 「视觉×协议」对账 diff 纯函数（可单测）。
 * 只列不一致行；strict = 严格不等，loose = 互相包含（形态读差档）。
 */
export function computeVisionProtocolDiff(
  field: BattleFieldRecognitionResult,
  truth: Readonly<ProtocolTruth>,
): VisionDiffLine[] {
  const diff: VisionDiffLine[] = [];
  const push = (line: VisionDiffLine) => diff.push(line);

  // ── 出战名（我/敌）：字符串三档 ──
  const namePairs: Array<{ key: string; vision: string | null; proto: string | null }> = [
    { key: '我方出战', vision: field.myPetName, proto: truth.my?.activeName ?? null },
    { key: '敌方出战', vision: field.enemyPetName, proto: truth.enemy?.activeName ?? null },
  ];
  for (const p of namePairs) {
    const v = norm(p.vision);
    const t = norm(p.proto);
    if (!v || !t) continue; // 任一侧缺席不比（视觉未识别 / 协议未就绪非分歧）
    if (v === t) continue;
    push({ key: p.key, level: looseEq(v, t) ? 'loose' : 'strict', vision: disp(v), proto: disp(t) });
  }

  // ── HP 数值（我方绝对值 / 敌方换算百分比）：|Δ|>2 才列，附 delta ──
  const myProtoHp = truth.my?.activeName ? truth.my.hpByName?.[truth.my.activeName] : undefined;
  if (field.myHp != null && myProtoHp) {
    const delta = field.myHp - myProtoHp.hp;
    if (Math.abs(delta) > HP_NOISE_TOLERANCE) {
      push({
        key: '我方HP',
        level: 'strict',
        vision: `${field.myHp}`,
        proto: `${myProtoHp.hp}`,
        delta: `Δ${delta > 0 ? '+' : ''}${delta}`,
      });
    }
  }
  const enemyProto = truth.enemy?.activeName ? truth.enemy.hpByName?.[truth.enemy.activeName] : undefined;
  if (field.enemyHpPercent != null && enemyProto && enemyProto.hpMax > 0) {
    const protoPercent = Math.round((enemyProto.hp / enemyProto.hpMax) * 100);
    const delta = field.enemyHpPercent - protoPercent;
    if (Math.abs(delta) > HP_NOISE_TOLERANCE) {
      push({
        key: '敌方HP%',
        level: 'strict',
        vision: `${field.enemyHpPercent}%`,
        proto: `${protoPercent}%`,
        delta: `Δ${delta > 0 ? '+' : ''}${delta}pp`,
      });
    }
  }

  // ── 我方技能集合级对照（ADR-099 口径修订：视觉 4 槽面板 vs 协议 7 技能池逐位对齐
  //    天然全错——2026-10-11 实测逐位一致 1% 系口径错位非识别错）：每条视觉技能
  //    ∈协议池（精确）不列；闭集最近邻命中 = loose（错字收敛）；未命中 = strict。
  //    协议独有（视觉未读到）不列——4 槽 vs 7 池的口径差，无信息量。
  const protoSkills = truth.my?.skillNames ?? [];
  const protoSet = new Set(protoSkills.map((s) => s.trim()).filter(Boolean));
  for (const rawSkill of field.mySkillNames) {
    const v = norm(rawSkill);
    if (!v) continue;
    if (protoSet.has(v)) continue;
    const fuzzy = protoSet.size > 0 ? fuzzyMatchBest(v, [...protoSet]) : null;
    if (fuzzy) {
      push({ key: '技能', level: 'loose', vision: disp(v), proto: disp(fuzzy.name) });
    } else {
      push({ key: '技能', level: 'strict', vision: disp(v), proto: '-' });
    }
  }
  return diff;
}

/** 落盘 + Rust 尾缓存写入（失败仅诊断留痕，不阻塞识别链）。 */
function persist(record: VisionTraceFrame | VisionTraceBanner | VisionTraceRank): void {
  if (!isTauri()) return; // 纯浏览器 dev 无壳层，静默跳过
  try {
    void tauriInvoke<string>('assistant_log_vision_trace', {
      recordJson: JSON.stringify(record),
    })
      .then((p) => {
        traceFilePath = p || traceFilePath;
      })
      .catch((e: unknown) => {
        diagLog('vision-trace', `识别流落盘失败：${String(e)}`);
      });
  } catch (e) {
    diagLog('vision-trace', `识别流落盘异常：${String(e)}`);
  }
}

/**
 * 战场帧喂料（poller `recognizeBattleFrame` 取得 field 后调用）。
 * 协议快照在此时此刻自取（truth feed getter；本模块→truthFeed 单向，无环）。
 */
export function noteVisionField(field: BattleFieldRecognitionResult): void {
  const truth = getProtocolTruth();
  const frame: VisionTraceFrame = {
    kind: 'field',
    t: Date.now(),
    scene: field.scene,
    my: {
      name: field.myPetName,
      hp: field.myHp,
      energy: field.myEnergy,
      skills: [...field.mySkillNames],
      damages: { ...field.mySkillDamages },
    },
    enemy: { name: field.enemyPetName, hpPercent: field.enemyHpPercent, energy: field.enemyEnergy },
    proto: {
      roundNo: truth.roundNo,
      myActive: truth.my?.activeName ?? '',
      enemyActive: truth.enemy?.activeName ?? '',
      mySkills: [...(truth.my?.skillNames ?? [])],
      myHp: truth.my?.activeName ? (truth.my.hpByName?.[truth.my.activeName]?.hp ?? -1) : -1,
      myHpMax: truth.my?.activeName ? (truth.my.hpByName?.[truth.my.activeName]?.hpMax ?? -1) : -1,
      enemyHp: truth.enemy?.activeName ? (truth.enemy.hpByName?.[truth.enemy.activeName]?.hp ?? -1) : -1,
      enemyHpMax: truth.enemy?.activeName
        ? (truth.enemy.hpByName?.[truth.enemy.activeName]?.hpMax ?? -1)
        : -1,
    },
    diff: computeVisionProtocolDiff(field, truth),
  };
  frames.push(frame);
  if (frames.length > FRAME_RING_CAP) frames.shift();
  persist(frame);
}

/**
 * 横幅 OCR 喂料（watcher 主通道 + poller 战场帧两路；判噪声拒收的也记）。
 * `parsedType` 取 BannerEvent.type；gate = 'raw' 用于 watcher 原文快照（未过解析门）。
 */
export function noteBannerOcr(
  raw: string,
  parsedType: string,
  gate: VisionTraceBanner['gate'],
  channel: VisionTraceBanner['channel'],
): void {
  if (!raw.trim()) return;
  const rec: VisionTraceBanner = { kind: 'banner', t: Date.now(), raw, parsedType, gate, channel };
  banners.push(rec);
  if (banners.length > BANNER_RING_CAP) banners.shift();
  persist(rec);
}

/** 段位/分数类区域 id 判定（score/n/rank 及其 _indicator 变体；含 legacy left_n/right_n 键）。 */
export function isRankRegion(regionId: string): boolean {
  return /(^|_)(score|rank|n)(_indicator)?$/.test(regionId);
}

/**
 * 段位/分数 OCR 喂料（首发识别链两产出点调用；ADR-119 P0 对表埋点）。
 * 只收段位/分数类区域、**原值落盘**（不 parseInt 不归一）——对表阶段要拿 OCR 原文
 * 与协议 MatchSuccInfo 原值互证（§2.1 判据：屏幕分数 = f12 还是 f5），解析值禁止
 * 覆盖原文。每次调用落一行（四区域同帧同行，天然同刻快照）。
 */
export function noteRankOcr(
  results: Array<{ regionId: string; recognizedText?: string | null; success?: boolean; confidence?: number }>,
): void {
  const values: VisionTraceRank['values'] = {};
  for (const r of results) {
    if (!isRankRegion(r.regionId)) continue;
    values[r.regionId] = {
      text: r.recognizedText ?? '',
      success: r.success ?? false,
      confidence: r.confidence ?? 0,
    };
  }
  if (Object.keys(values).length === 0) return;
  persist({ kind: 'rank', t: Date.now(), values });
}

/** 新局清零（poller `resetReconcileState` 调用；尾缓存/落盘跨局保留——对表语料按时间线累积）。 */
export function resetVisionTrace(): void {
  frames = [];
  banners = [];
}

/** 内存环形留存读取（单测与潜在消费方；调试窗数据源=Rust 尾缓存，不是这里）。 */
export function getVisionTrace(): { frames: VisionTraceFrame[]; banners: VisionTraceBanner[] } {
  return { frames: [...frames], banners: [...banners] };
}

/** 落盘路径（调试窗标题栏展示；null = 尚未落盘）。 */
export function getVisionTraceFilePath(): string | null {
  return traceFilePath;
}
