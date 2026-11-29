/**
 * 战斗横幅文本解析器（8B-1，TS 移植 Android BattleBannerParser.kt / ADR-012，2026-09-10）。
 *
 * 消费战场识别中横幅区域（{ally|enemy}_skill_banner / battle7_{ally|enemy}_skill_banner）
 * 的 OCR 文本，按句法解析为结构化事件。与 Android 端共用同一句法契约（§4.3）：
 * 1. 换人：`{玩家名}召唤了{精灵名}！`
 * 2. 使用技能：`{精灵奖牌名}{精灵名}使出了{★N+技能名}！`；应对变体
 *    `{精灵名}使出了★{N}应对!{技能名}!`（「应对」是类别标记而非技能名，剥离后置 isCounter）
 * 3. 特性生效/共鸣魔法首领化：`特性：{特性名}`
 * 4. 对手逃跑：`对手已逃跑/投降...`
 * 5. 力竭（批 10，2026-09-22）：`{精灵名}力竭[,…后缀]`——归属由主语名 roster 反查；
 *    Android 侧 Fainted 仍为注释预留（ADR-012 Q1/Q2 待裁决），桌面先行按句式落地
 *    （fainted_notice 区域 + 居中通知无侧别 ⇒ 指示词不可用作归属，绕开 Q2）
 *
 * ADR-012 治理项逐条对齐：
 * - S0 句式白名单：不含 BANNER_MARKERS 的文本判噪声（Unknown + droppedAsNoise）
 * - G4 按行拆分：区域文本逐行尝试，取首个非噪声结果
 * - G5 字段净化：技能段按 `!` 分段剥离应对前缀与星标 OCR 变体
 * - G6 模糊匹配：精灵名后缀匹配放宽到编辑距离 ≤1（吸收 裴卡/裘卡 形近误识）
 *
 * 纯逻辑无 IO/UI（对齐 Android L1-003/L2-004），可 node 冒烟。
 */

// ADR-099：闭集最近邻对齐（纯函数叶子，同模块纪律——不引 IO/生产模块）。
import { fuzzyMatchBest } from './bannerFuzzyAlign';
// ADR-100：错字替换表（标记词形近误识数据治理；门控与 normalize 双双过表）。
import { applyBannerOcrReplace } from './bannerOcrReplace';

/** 横幅侧别（由横幅区域 key 决定；ally_skill_banner → my、enemy_skill_banner → enemy）。 */
export type BannerSide = 'my' | 'enemy';

/** 横幅精灵引用（解析反查用；candidateNames = 自定义名/官方名全集）。 */
export interface BannerPetRef {
  name: string;
  candidateNames: string[];
}

/** 结构化横幅事件（Android BattleBannerParserContract.BattleEvent 同构）。 */
export type BannerEvent =
  | { type: 'use_skill'; side: BannerSide; raw: string; pet: BannerPetRef | null; star: number | null; skillName: string | null; isCounter: boolean }
  | { type: 'switch'; side: BannerSide; raw: string; player: string | null; pet: BannerPetRef | null }
  | { type: 'trait'; side: BannerSide; raw: string; traitName: string | null }
  | { type: 'surrender'; side: BannerSide; raw: string }
  /** 批 10（2026-09-22）：力竭句式解析（设计契约§二步 3 阵亡链路）。
   *  双族实测句式（Android ADR-012 §3.3）：族A `{精灵}力竭，因为它的特性，你的魔力没有损耗！` /
   *  族B `{精灵}力竭，对手的魔力损耗了`。归属由主语名 roster 反查（先我方后敌方——居中
   *  通知无侧别区域，文本指示词「你/对手」指向魔力损耗方而非阵亡方，不可用作归属）。 */
  | { type: 'faint'; side: BannerSide; raw: string; pet: BannerPetRef | null }
  | { type: 'unknown'; side: BannerSide; raw: string; droppedAsNoise: boolean };

/** 使用技能标记。 */
const SKILL_MARKER = '使出了';

/** 换人标记。 */
const SUMMON_MARKER = '召唤了';

/** 力竭标记（批 10：句式解析，白名单自 8B-1 起已预留）。 */
const FAINT_MARKER = '力竭';

/** 应对类技能的横幅类别标记（非技能名，ADR-012 Q5）。 */
const COUNTER_MARKER = '应对';

/**
 * 句式白名单标记（ADR-012 §3.1，与 Android BattleBannerParserContract.BANNER_MARKERS 同源）。
 * 严禁加入 `应对`（实测加入后乱码误入）；`力竭` 批 10 起已实现句式解析（见 parseBannerLine ⑤）。
 */
export const BANNER_MARKERS = [SKILL_MARKER, SUMMON_MARKER, '特性', '力竭', '逃跑', '投降'] as const;

/**
 * 星级前缀：`★2`，或 OCR 变体 `食1` / `冷0` / `會1` / `ォ0` / `*0`，允许前导空格
 * （字符类取自 Android 两份录像实测，ADR-012 §五）。
 */
const STAR_PREFIX = /^\s*[★食☆*冷會ォ]\s*(\d+)/;

/**
 * 是否横幅文本：命中任一句式白名单标记（Android isBannerText 同源）。
 *
 * ADR-100：先过错字替换表再判标记——标记词本身被艺术字读错（「召晚了」220+ 例）
 * 时不过表会整条被当噪声丢弃；替换表幂等，重复过表无副作用。
 */
export function isBannerText(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const text = applyBannerOcrReplace(raw);
  return BANNER_MARKERS.some((m) => text.includes(m));
}

/**
 * 解析一条横幅区域文本（G4：逐行尝试，取首个非噪声结果）。
 *
 * @param side 横幅所在侧别（决定解析出的精灵优先匹配哪一队）
 * @param raw 横幅区域 OCR 文本（可能含多行与首尾空白）
 * @param sidePets 本侧精灵映射
 * @param otherPets 对侧精灵映射（本侧未匹配到时的兜底）
 * @param skillCandidates 技能名闭集（ADR-099：协议当局技能池，调用方注入；
 *   提供 use_skill 的技能名最近邻对齐——OCR 错字段收敛到闭集名；空数组 = 不对齐保持原文）
 */
export function parseBannerText(
  side: BannerSide,
  raw: string,
  sidePets: BannerPetRef[],
  otherPets: BannerPetRef[],
  skillCandidates: string[] = [],
): BannerEvent {
  for (const line of splitLines(raw)) {
    const event = parseBannerLine(side, line, sidePets, otherPets, skillCandidates);
    if (event.type !== 'unknown' || !event.droppedAsNoise) return event;
  }
  return { type: 'unknown', side, raw, droppedAsNoise: true };
}

/** 解析单行横幅文本。 */
function parseBannerLine(
  side: BannerSide,
  raw: string,
  sidePets: BannerPetRef[],
  otherPets: BannerPetRef[],
  skillCandidates: string[],
): BannerEvent {
  const text = normalize(raw);
  if (!text) return { type: 'unknown', side, raw, droppedAsNoise: true };

  // S0 句式白名单门控（ADR-012 §3.1）
  if (!BANNER_MARKERS.some((m) => text.includes(m))) {
    return { type: 'unknown', side, raw, droppedAsNoise: true };
  }

  // 1) 对手逃跑（投降）：同时命中「对手」与「逃跑/投降」。
  if (text.includes('对手') && (text.includes('逃跑') || text.includes('投降'))) {
    return { type: 'surrender', side, raw };
  }

  // 2) 特性生效/共鸣魔法首领化：特性：{特性名}
  const traitMatch = text.match(/^特性[:：]\s*(.+)$/);
  if (traitMatch) {
    const traitName = traitMatch[1].trim();
    return { type: 'trait', side, raw, traitName: traitName || null };
  }

  // 3) 使用技能：{精灵奖牌名}{精灵名}使出了{★N+技能名}！
  const skillIdx = text.indexOf(SKILL_MARKER);
  if (skillIdx >= 0) {
    const before = text.slice(0, skillIdx).trim();
    const [star, rest] = stripStarPrefix(text.slice(skillIdx + SKILL_MARKER.length));
    // G5：按 ! 分段 → 剥离「应对」类别前缀 → 末段为技能名
    const segs = rest
      .split('!')
      .map((s) => s.trim().replace(/[。.]$/g, ''))
      .filter((s) => s.length > 0);
    const isCounter = segs[0] === COUNTER_MARKER;
    const skillNameRaw = [...segs].reverse().find((s) => s !== COUNTER_MARKER) || null;
    // ADR-099（2026-10-11 实局实证「契约的形状」→「食2的」）：技能段在协议闭集内最近邻
    // 对齐——锚点词全对、内容错字是艺术字 OCR 的稳定形态；未命中/无候选保持原文（对账可见）。
    const skillName = alignSkillName(skillNameRaw, skillCandidates);
    return {
      type: 'use_skill',
      side,
      raw,
      pet: resolvePet(before, sidePets, otherPets),
      star,
      skillName,
      isCounter,
    };
  }

  // 4) 换人：{玩家名}召唤了{精灵名}！
  const summonIdx = text.indexOf(SUMMON_MARKER);
  if (summonIdx >= 0) {
    const player = text.slice(0, summonIdx).trim();
    const petText = text.slice(summonIdx + SUMMON_MARKER.length).replace(/[!！。.]+$/g, '');
    return {
      type: 'switch',
      side,
      raw,
      player: player || null,
      pet: resolvePet(petText, sidePets, otherPets),
    };
  }

  // 5) 力竭（批 10 · 设计契约§二步 3）：{精灵名}力竭[,…后缀]。
  //    归属 = 主语名 roster 反查（先我方后敌方）——fainted_notice 是居中通知无侧别区域，
  //    文本指示词（「你的/对手的」魔力损耗）指向损耗方而非阵亡方，禁用作归属（ADR-012 Q2）。
  //    双方同名共存（好友对战 CORR-RECOG-003）时取先命中侧 = 已知近似（DBT-PROTO-011 注记）。
  const faintIdx = text.indexOf(FAINT_MARKER);
  if (faintIdx > 0) {
    const subject = text.slice(0, faintIdx).replace(/[，,、\s]+$/g, '').trim();
    const pet = resolveAmong(subject, sidePets) ?? resolveAmong(subject, otherPets);
    return {
      type: 'faint',
      side: resolveAmong(subject, sidePets) ? side : resolveAmong(subject, otherPets) ? otherSideOf(side) : side,
      raw,
      pet,
    };
  }

  // 命中白名单但句法未匹配 → 疑似新句式（如未实现的「力竭」），保留供诊断
  return { type: 'unknown', side, raw, droppedAsNoise: false };
}

/** 对侧（faint 归属反查用）。 */
function otherSideOf(side: BannerSide): BannerSide {
  return side === 'my' ? 'enemy' : 'my';
}

/** 从横幅文本反查精灵：优先本侧、其次对侧（名称可能带奖牌前缀）。 */
function resolvePet(
  nameText: string,
  sidePets: BannerPetRef[],
  otherPets: BannerPetRef[],
): BannerPetRef | null {
  if (!nameText) return null;
  return resolveAmong(nameText, sidePets) ?? resolveAmong(nameText, otherPets);
}

/**
 * 在给定精灵列表中反查：后缀精确匹配优先，其次后缀编辑距离 ≤1 的模糊匹配（G6），
 * 同级取候选名更长者（容忍「完美的幻影灵菇」这类奖牌前缀）。
 *
 * ADR-099 模糊兜底（2026-10-12）：严格档全部失败后，把全部候选名交
 * `fuzzyMatchBest` 闭集最近邻（阈值 0.55 + 领先分差 0.15，宁缺勿错——错配会把
 * 活精灵标死）。实局实证案例：横幅读到「铠甲虫力竭」而严格反查差一字不中 ⇒
 * 力竭整条被 isWellFormedBannerEvent 门槛丢弃 ⇒ 面板零阵亡；模糊兜底即治此症。
 */
function resolveAmong(nameText: string, pets: BannerPetRef[]): BannerPetRef | null {
  let best: { kind: number; nameLen: number; pet: BannerPetRef } | null = null;
  for (const pet of pets) {
    for (const name of pet.candidateNames) {
      const kind = matchScore(nameText, name);
      if (kind == null) continue;
      if (!best || kind > best.kind || (kind === best.kind && name.length > best.nameLen)) {
        best = { kind, nameLen: name.length, pet };
      }
    }
  }
  if (best) return best.pet;
  const candidates = pets.flatMap((p) => p.candidateNames);
  const hit = fuzzyMatchBest(nameText, candidates);
  if (!hit) return null;
  return pets.find((p) => p.candidateNames.includes(hit.name)) ?? null;
}

/** 技能段闭集对齐：候选内精确保持原文；否则最近邻收敛；未命中/无候选保持原文。 */
function alignSkillName(raw: string | null, candidates: string[]): string | null {
  if (!raw) return null;
  if (candidates.length === 0 || candidates.includes(raw)) return raw;
  return fuzzyMatchBest(raw, candidates)?.name ?? raw;
}

/**
 * 匹配档位：`2` = 后缀精确匹配；`1` = 后缀编辑距离 ≤1（G6）；`null` = 不匹配。
 */
function matchScore(nameText: string, candidate: string): number | null {
  if (!candidate.trim() || nameText.length < candidate.length) return null;
  if (nameText.endsWith(candidate)) return 2;
  if (candidate.length < 2) return null;
  return levenshteinAtMost1(nameText.slice(-candidate.length), candidate) ? 1 : null;
}

/** 编辑距离是否 ≤1（提前剪枝，避免全量 DP 开销）。 */
function levenshteinAtMost1(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.length - short.length > 1) return false;
  if (long.length === short.length) {
    // 只能是一次替换
    let diff = 0;
    for (let i = 0; i < short.length; i++) {
      if (short[i] !== long[i] && ++diff > 1) return false;
    }
    return true;
  }
  // 长度差 1：只能是一次插入/删除
  let i = 0;
  let j = 0;
  let skip = 0;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i++;
      j++;
    } else {
      skip++;
      j++;
      if (skip > 1) return false;
    }
  }
  return true;
}

/** 剥离「★N」星级前缀（含 OCR 变体），返回星级与剩余文本。 */
function stripStarPrefix(text: string): [number | null, string] {
  const m = text.match(STAR_PREFIX);
  if (!m) return [null, text];
  const star = Number.parseInt(m[1], 10);
  return [Number.isFinite(star) ? star : null, text.slice(m[0].length)];
}

/** 按行拆分（兼容 \n / \r\n / \r），去空白与空行。 */
function splitLines(raw: string): string[] {
  return raw
    .split(/\n|\r/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * 归一化：折叠空白、统一全角感叹号为半角，并过错字替换表
 * （ADR-012 §3.2 的使便出了/便出了/召喚了 已并入 ADR-100 `bannerOcrReplace`，
 *  门控与 normalize 共用同一张表，规则单点维护）。
 */
function normalize(text: string): string {
  return applyBannerOcrReplace(text.replace(/[\s ]+/g, ' ').trim().replace(/！/g, '!'));
}
