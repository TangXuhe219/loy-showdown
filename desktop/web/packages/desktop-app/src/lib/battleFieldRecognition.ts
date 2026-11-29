/**
 * battle 战场识别链（W34/6F-1，对齐参考端 battle_field_recognition_service.dart 阶段 D；
 * 8B-1/8B-2 横幅驱动 + 识别后处理升级，2026-09-10）。
 *
 * 能力（与参考端字段一一对应）：
 * - ally/enemy_pet_name OCR → 场上精灵名 → 匹配阵容索引（roster 精确/包含双通道，
 *   roster 缺省时索引为 null、仅出名字）
 * - HP OCR：桌面标定档（assets/config/regions_pc_1_60(1920x1200).json）中
 *   ally_hp_percent = 我方**当前血量绝对值**、enemy_hp_percent = 敌方**百分比**，
 *   两侧语义不对称（我方不设 0-100 上限、敌方钳制 0-100），详见下方 parseFieldFromResults
 * - skill_N_name/damage OCR（battle 1-4 / battle7_skill_N 1-7）→ 我方技能名 + 显示伤害
 * - dHash 帧差（9×8 灰度 64-bit，汉明 ≤ FIELD_DHASH_SKIP_DISTANCE 视为同帧可跳过 OCR，
 *   对齐参考端 battle_field_state_provider.isSimilarToLast 阈值 3）
 *
 * 8B-2 识别后处理（对齐 Android LineupRecognitionViewModel，2026-09-10）：
 * - 数字模板 NCC（digitTemplates，BattleCD 位图字体闭集匹配）：`_damage`/`_hp_percent`/
 *   `_pet_energy` 区域 → 数字串；伤害/能量数字 NCC 优先，OCR 兜底
 * - backfillHpPercent 回填：敌方 HP 数字 NCC（enemy_hp_percent / battle7_enemy_hp_percent）
 *   可解析为 0..100 时优先于 OCR 回填（Android：解析失败/越界保守跳过）；我方 HP 为
 *   绝对值不参与 0..100 判定（Android 移动端我方绝对值不回填，桌面侧直接采 NCC/OCR）
 * - 随机槽问号探针（probeRandomIndicators）：存活指示器区域图案（问号=随机）非文本，
 *   桌面无 NCC 模板证据前只探测记录、不置 isRandom（Android 同款保守语义，防统计污染）
 * - form 级反查 formName 透传：recognitionPreview 识别结果产出 matchedForm，
 *   本模块 roster 名单即「名（形态）」目录索引兼容格式
 *
 * 8B-1 横幅事件→镜像推进（对齐 Android BattleBannerParser + consumeBannerEvents/
 * tryAdvanceTurn 语义，2026-09-10）：
 * - 区域集扩 banner id（{ally|enemy}_skill_banner / battle7_ 双前缀，桌面标定已有），
 *   OCR 文本经 battleBannerParser 解析为结构化事件（S0 白名单/G4 拆行/G5 净化/G6 模糊匹配）
 * - BannerTurnDriver：事件级去重 + 逐侧主操作缓冲（同侧守卫）+ 双侧凑齐推进 +
 *   选择期帧计数占位推进（resonance_only）+ 占位超限降级（常量照抄 Android 3/3）
 * - 能力边界（2026-09-15 更新）：本模块仍为被动快照识别（不持有会话）；横幅推进经
 *   onAdvance 回调由调用方落地——assistantAutoPoller 已把 onAdvance 接到引擎会话
 *   （assistantBattleSession + assistantBattleMirror.battleStepBoth，见其 advanceEngineTurn），
 *   引擎不可用/错位降级时回落到展示层 turn 计数。
 *   消费面除浮窗镜像 turn 计数（flat JSON `turn`）外，已含引擎会话真实回合推进。
 *
 * 消费契约（W32/W33 接线位，本模块不触碰其文件）：
 * - recognizeBattleField() → { outcome, results, sourceHash }；outcome 为 success/skipped/
 *   failed 三分支（参考端 sealed 语义），skipped/failed 时调用方复用上一次结果/引擎值兜底
 * - fieldToBattleStateJson(result) → pushBattleState 兼容载荷（my_name/my_hp/
 *   my_energy/turn 形状，浮窗 parseBattleState 已兼容未知键忽略），主窗经既有
 *   assistantOverlayBridge.pushBattleState 交付浮窗镜像
 */
import {
  recognizeRegions,
  type PhashEntry,
  type RecognitionPreviewResult,
} from './recognitionPreview';
import { recognizeDigitRegions } from './digitTemplates';
import {
  parseBannerText,
  isBannerText,
  type BannerEvent,
  type BannerPetRef,
  type BannerSide,
} from './battleBannerParser';
import type { RegionDefinition } from './regionCalibration';
import { normalizeTradToSimp } from './assistantBattleMirror';
// 视觉名闭集闸（2026-10-28：面板显示链与场景判据共用身份链的同一实现，防第二份口径）
import { registerVisionNameKey, resolveVisionName, visionNamePool } from './visionNameGate';
// 线 B1：协议接缝（白名单类型 + B1-4 溯源；本载荷显示值来自识别链）
import { visionChainTruthTrace, type WhitelistPairs } from './assistantProtocolSeam';
// ADR-099：协议技能闭集（横幅技能段最近邻收敛的候选注入）
import { getBannerSkillCandidates } from './protocolTruthFeed';

/** dHash 帧差跳帧阈值（汉明距离 ≤ 3 复用上次结果，对齐参考端）。 */
export const FIELD_DHASH_SKIP_DISTANCE = 3;

// 闭集闸归一化键（繁→简 + 去空白，与图鉴 `catalogNameKey` / 协议名单同一真相源）。
// 注册点选本模块：它是轮询链与扫描页的共同依赖，先于任何一帧识别被求值。
registerVisionNameKey((raw) => normalizeTradToSimp(raw ?? '').trim());

/** 战场识别所属场景（4 技能 / 7 技能）。 */
export type BattleFieldScene = 'battle' | 'battle_7skills';

/** 战场识别结果（字段 null = 未识别到，UI 显示引擎值兜底；对齐参考端字段命名）。 */
export interface BattleFieldRecognitionResult {
  /** 我方场上精灵在阵容中的索引（roster 匹配，0-5；roster 缺省/未命中为 null）。 */
  myActiveIdx: number | null;
  /** 敌方场上精灵在阵容中的索引（大师以下敌方阵容不可见时恒 null，用 enemyPetName）。 */
  enemyActiveIdx: number | null;
  /** OCR 我方场上精灵名（桌面扩展：浮窗镜像 my_name 显示用；参考端由引擎值承担）。 */
  myPetName: string | null;
  /** OCR 敌方场上精灵名。 */
  enemyPetName: string | null;
  /** 我方当前血量（**绝对值**；标定档 ally_hp_percent = 左侧场上精灵HP（绝对值））。 */
  myHp: number | null;
  /** 我方血量上限（2026-10-19：屏幕「N/M」的 M；视觉最大真值优先于本地配置）。 */
  myHpMax?: number | null;
  /** 敌方 HP 百分比（0-100；标定档 enemy_hp_percent = 右侧场上精灵HP（百分比））。 */
  enemyHpPercent: number | null;
  /** 我方能量（数字 NCC 优先，OCR 兜底；未识别 null）。 */
  myEnergy: number | null;
  /** 敌方能量（同上）。 */
  enemyEnergy: number | null;
  /** 我方技能名列表（按槽位顺序）。 */
  mySkillNames: string[];
  /** 我方技能显示伤害（skillName → damage；数字 NCC 优先，OCR 兜底）。 */
  mySkillDamages: Record<string, number>;
  /** 横幅事件（8B-1；S0 白名单过滤后的解析产物，含 noise 供诊断）。 */
  bannerEvents: BannerEvent[];
  /**
   * 本帧是否为横幅帧（回合动画期；浮窗当帧隐窗依据）。
   * 语义对齐 Android `MainActivity.isBattleBannerFrame:2470-2477`，**不等于**
   * `bannerEvents.length > 0`：见 `detectBattleBannerFrame` 注释。
   */
  isBannerFrame: boolean;
  /** 数字 NCC 原始结果（regionId → 数字串；诊断与下游复用）。 */
  digitValues: Record<string, string>;
  /** 来源截图 dHash 位串（帧差比对用；null = 未计算）。 */
  sourceHash: string | null;
  /** 所属场景。 */
  scene: BattleFieldScene;
}

/** 识别结果三分支封装（对齐参考端 FieldRecognitionOutcome sealed 语义）。 */
export type FieldRecognitionOutcome =
  | { kind: 'success'; result: BattleFieldRecognitionResult }
  | { kind: 'skipped'; reason: string }
  | { kind: 'failed'; reason: string };

// ── dHash（对齐参考端 dHashOfBytes：9×8 灰度逐列比较 → 64 bit 位串） ──

/** 由已装载图片计算 dHash 位串（全图或子矩形；解码失败返回 null）。 */
export function computeDHash(
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
): string | null {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 9;
    canvas.height = 8;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 9, 8);
    const data = ctx.getImageData(0, 0, 9, 8);
    const lum = (x: number, y: number): number => {
      const idx = (y * 9 + x) * 4;
      return 0.299 * data.data[idx] + 0.587 * data.data[idx + 1] + 0.114 * data.data[idx + 2];
    };
    let bits = '';
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        bits += lum(x, y) > lum(x + 1, y) ? '1' : '0';
      }
    }
    return bits;
  } catch {
    return null;
  }
}

/** 两个 dHash 位串的汉明距离（长度不等按最大距离 64 处理，对齐参考端）。 */
export function dHashHammingDistance(a: string, b: string): number {
  if (a.length !== b.length) return 64;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) diff++;
  }
  return diff;
}

/** 是否同帧（可跳过 OCR 复用上次结果）。 */
export function isSimilarFieldFrame(lastHash: string | null, newHash: string | null): boolean {
  if (!lastHash || !newHash) return false;
  return dHashHammingDistance(lastHash, newHash) <= FIELD_DHASH_SKIP_DISTANCE;
}

// ── 解析（纯函数，对齐参考端 parseFieldFromResults，可单测） ──

/** OCR 文本 → 首个数字串（无 → null）。 */
function parseFirstInt(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = text.match(/\d+/);
  if (!m) return null;
  const v = Number.parseInt(m[0], 10);
  return Number.isFinite(v) ? v : null;
}

/**
 * 「当前/上限」格式解析（ADR-100 批 2026-10-12 用户实锤：我方 HP 渲染为 `4155/7416`）：
 * - 命中分隔（`/` 及 OCR 变体 `／|lI:：`）→ 取**前段**（当前值）；
 * - 无分隔且连续数字 ≤4 位 → 整段（HP/能量单值形态）；
 * - 无分隔且 >4 位 → **拒绝**（连串污染：`parseDigitInt` 曾把 `4155/7416` 连成 41557416
 *   ——「万血幻觉」的直接根因；OCR 把 `/` 读成 7 时同理产生 7 位污染串）；
 * - 上限闸 9999：现版本血量不可能过万（用户口径 2026-10-12）。
 */
function parseCurrentOfPair(raw: string | null | undefined, maxAbs = 9999): number | null {
  if (!raw) return null;
  const m = raw.match(/(\d{1,4})\s*[/／|lI:：]\s*\d{0,4}/);
  if (m) {
    const v = Number.parseInt(m[1], 10);
    return Number.isFinite(v) && v <= maxAbs ? v : null;
  }
  const d = raw.match(/\d+/);
  if (!d) return null;
  if (d[0].length > 4) return null; // 连串污染拒绝
  const v = Number.parseInt(d[0], 10);
  return Number.isFinite(v) && v <= maxAbs ? v : null;
}

/** OCR 文本 → 百分比（钳制 0-100；**仅敌方 HP 百分比语义**用）。 */
function parsePercent(text: string | null | undefined): number | null {
  const v = parseFirstInt(text);
  return v == null ? null : Math.min(100, Math.max(0, v));
}

// ── 用户口径格式闸门（CORR-RECOG-023，2026-10-12 用户声明四规则） ─────────────
// ①ally_hp_percent 必定「数字/数字」（例 34/245）；②enemy_hp_percent 必定「数字%」；
// ③ally/enemy_pet_energy 必定「★图标 + 数字」（通常 0..10，极少数 >10）；
// ④技能伤害区域 = 数字 或「- -」占位。

/**
 * 我方 HP 数字 NCC 解析（规则①）：NCC matchDigitLine 只出 0-9 连串（无分隔符），
 * 完整双数读数「447447」被旧 >4 位连串闸全部拒绝 → NCC 优先源对我方 HP 形同虚设
 * （始终静默回落 OCR）。修正：
 * - 偶数长度 6/8 位 = 分子分母**等位数拼接**（447447→447/447）⇒ 对半拆取前段（当前值）；
 * - 奇数长度（跨数量级 52/514→52514）拆分点不明 ⇒ 拒绝（宁缺勿错，回落 OCR）；
 * - ≤4 位 = 单侧读数（OCR/NCC 阅读序从左到右，分子概率高）⇒ 沿用旧口径接受。
 */
export function parseHpPairFromDigits(raw: string | undefined): number | null {
  if (!raw) return null;
  const d = raw.match(/\d+/);
  if (!d) return null;
  const s = d[0];
  if (s.length > 4 && s.length <= 8 && s.length % 2 === 0) {
    const v = Number.parseInt(s.slice(0, s.length / 2), 10);
    return Number.isFinite(v) && v <= 9999 ? v : null;
  }
  return parseCurrentOfPair(s);
}

/** 2026-10-19：同一对「N/M」的 M（等位数 NCC 对半拆的后半 / OCR 分隔符右侧）。 */
export function parseHpPairMaxFromDigits(raw: string | undefined): number | null {
  if (!raw) return null;
  const d = raw.match(/\d+/);
  if (!d) return null;
  const s = d[0];
  if (s.length > 4 && s.length <= 8 && s.length % 2 === 0) {
    const v = Number.parseInt(s.slice(s.length / 2), 10);
    return Number.isFinite(v) && v <= 9999 ? v : null;
  }
  return null;
}

/** OCR 文本「N/M」的 M。 */
function parseMaxOfPair(raw: string | null | undefined, maxAbs = 9999): number | null {
  if (!raw) return null;
  const m = raw.match(/(\d{1,4})\s*[/／|lI:：]\s*(\d{1,4})/);
  if (!m) return null;
  const v = Number.parseInt(m[2], 10);
  return Number.isFinite(v) && v <= maxAbs ? v : null;
}

/**
 * 能量数字 NCC 解析（规则③）：模板集只有 0-9，★图标（细竖笔形）会被匹配成 `1`
 * 等数字前缀（实锤误读家族 13/44，2026-10-11 session JSONL）⇒ **>10 一律拒绝**
 * （用户口径「通常 0..10」；真 >10 的极少数局由 OCR 路径/后续帧兜底，宁缺勿错）。
 */
export function parseEnergyFromDigits(raw: string | undefined): number | null {
  if (!raw) return null;
  const d = raw.match(/\d+/);
  if (!d) return null;
  const v = Number.parseInt(d[0], 10);
  return Number.isFinite(v) && v >= 0 && v <= 10 ? v : null;
}

/**
 * 能量 OCR 文本解析（规则③）：★渲染为汉字/符号（「食10」「会10」「☆7」离线实锤），
 * 首个数字串本身干净 ⇒ 0..99 容忍（>10 的极少数真实局不丢帧）。
 */
export function parseEnergyFromText(text: string | null | undefined): number | null {
  if (!text) return null;
  const d = text.match(/\d+/);
  if (!d) return null;
  const v = Number.parseInt(d[0], 10);
  return Number.isFinite(v) && v >= 0 && v <= 99 ? v : null;
}

/**
 * 名字比对键（繁→简归一化 + 去空白）。
 *
 * 美术字体把简体字渲染成繁体字形时 OCR 按**字形**输出繁体（真机实证：场上/结算
 * 「無敵戰神DQ」），而阵容名单是简体名，严格相等会静默失配（→ 索引 null、场上精灵
 * 无法反查）。归一化取自 Rust 单一真相源经 WASM 下发（L1-018）；WASM 未就绪时原样
 * 返回，与本模块改动前同语义。**两侧必须同时归一化**后再比对。
 *
 * 取自 ./assistantBattleMirror 而非 ./assistantLineupFlow：后者反过来依赖本模块，
 * 若从此处反向引用会构成循环依赖。
 */
function nameKey(name: string): string {
  return normalizeTradToSimp(name).trim();
}

/**
 * ADR-132 P0-①（2026-10-16）：**名字别名提供者**（协议修正别名表注入）。
 *
 * 背景：玩家昵称（0x3bc）与物种名（0x132c）是同一实例的两个名字；首发面板修正/改名
 * 金标准落别名表后，**OCR 读到的显示名（昵称）←→ 名单规范名**必须归一，否则
 * 「场上识别 → 名单索引」整链恒失配（F-97 校准链 0 触发的半边根因）。
 * - `normalizeForMatch`：OCR 名侧归一（如 青霜 → 翠顶夫人）——`matchPetIndex` 消费；
 * - `candidatesFor`：名单名 → 其历史别名候选（横幅主语反查侧补充候选，如
 *   「翠顶夫人」引用补出「青霜」）。
 * 未注册 = 行为与旧版完全一致（纯新增旁路；浮窗/扫描页等无协议上下文的调用方不注册）。
 */
let petNameAliasProvider: {
  normalizeForMatch?: (ocrName: string) => string;
  candidatesFor?: (canonical: string) => string[];
} | null = null;

/** ADR-132 P0-①：注册名字别名提供者（协议真值层启动时幂等注册；null 注销）。 */
export function registerPetNameAliasProvider(
  p: {
    normalizeForMatch?: (ocrName: string) => string;
    candidatesFor?: (canonical: string) => string[];
  } | null,
): void {
  petNameAliasProvider = p;
}

/** OCR 精灵名 → 阵容索引（精确 → 包含双通道；对齐参考端 _matchPetIndex）。
 *
 *  ADR-132 P0-① 二修（2026-10-16）：
 *  - **null/空槽安全**——名单数组须可含空槽（槽位对齐，见 recognizeBattleFrame），
 *    空键不参与匹配（旧实现 `trimmed.includes('')` 恒真会误配第一个空槽）；
 *  - **别名归一**——OCR 名先过 `normalizeForMatch`（昵称 → 规范名），其余语义不变。 */
function matchPetIndex(name: string | null | undefined, rosterNames: Array<string | null>): number | null {
  if (!name) return null;
  const raw = petNameAliasProvider?.normalizeForMatch?.(name) ?? name;
  const trimmed = nameKey(raw);
  if (!trimmed) return null;
  const keys = rosterNames.map((n) => (n ? nameKey(n) : ''));
  const exact = keys.findIndex((n) => n !== '' && n === trimmed);
  if (exact >= 0) return exact;
  const contain = keys.findIndex((n) => n !== '' && (n.includes(trimmed) || trimmed.includes(n)));
  return contain >= 0 ? contain : null;
}

/** 场景 → 区域 id 前缀（battle_7skills 场景为 battle7_ 前缀）。
 *  批1（2026-09-22）导出：横幅高频监听通道（assistantBannerWatch）复用同一前缀映射。 */
export function prefixOf(scene: BattleFieldScene): { ally: string; enemy: string; skill: string } {
  return scene === 'battle_7skills'
    ? { ally: 'battle7_ally_', enemy: 'battle7_enemy_', skill: 'battle7_skill_' }
    : { ally: 'ally_', enemy: 'enemy_', skill: 'skill_' };
}

/** roster 名单 → 横幅精灵引用（candidateNames = 名单原名 + 去「（形态）」后缀的裸名）。
 *  批1（2026-09-22）导出：横幅高频监听通道复用同一反查口径。
 *  ADR-132 P0-①：追加别名候选（`candidatesFor`——名单名 翠顶夫人 补出历史昵称 青霜，
 *  横幅按显示名成文时主语反查不再落空）。 */
export function rosterToPetRefs(rosterNames: Array<string | null>): BannerPetRef[] {
  return rosterNames
    .filter((n): n is string => typeof n === 'string' && n.trim().length > 0)
    .map((n) => {
      const bare = n.replace(/（[^）]*）/g, '').trim();
      const aliasNames = petNameAliasProvider?.candidatesFor?.(n) ?? [];
      const cands = new Set<string>([n, ...(bare && bare !== n ? [bare] : []), ...aliasNames]);
      return { name: n, candidateNames: [...cands] };
    });
}

/** 数字 NCC → 非负整数（**不设上限**；我方 HP 绝对值 / 能量绝对值语义用）。 */
/** 数字 NCC → 0..100 百分比（backfillHpPercent 语义：失败/越界保守返回 null；**仅敌方 HP**）。 */
function parseDigitPercent(raw: string | undefined): number | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  const v = Number.parseInt(digits, 10);
  if (!Number.isFinite(v) || v < 0 || v > 100) return null;
  return v;
}

/**
 * 横幅事件解析（8B-1）：双侧横幅区域 OCR 文本 → 结构化事件。
 * S0 白名单先行（isBannerText），噪声文本不进解析器（对齐 Android probeBannerEvents 门控）。
 */
export function parseBannerEventsFromResults(
  results: RecognitionPreviewResult[],
  scene: BattleFieldScene,
  myRosterNames: Array<string | null>,
  enemyRosterNames: Array<string | null>,
): BannerEvent[] {
  const byRegion = new Map(results.map((r) => [r.regionId, r.recognizedText ?? '']));
  const p = prefixOf(scene);
  const myPets = rosterToPetRefs(myRosterNames);
  const enemyPets = rosterToPetRefs(enemyRosterNames);
  // ADR-099：协议技能闭集注入（use_skill 技能段最近邻收敛；主语反查模糊兜底在 parser 内）。
  const skillCandidates = getBannerSkillCandidates();
  const events: BannerEvent[] = [];
  const push = (side: BannerSide, raw: string | undefined): void => {
    if (!raw || !raw.trim() || !isBannerText(raw)) return;
    events.push(
      parseBannerText(
        side,
        raw,
        sidePetsOf(side, myPets, enemyPets),
        otherPetsOf(side, myPets, enemyPets),
        skillCandidates,
      ),
    );
  };
  push('my', byRegion.get(`${p.ally}skill_banner`));
  push('enemy', byRegion.get(`${p.enemy}skill_banner`));
  return events;
}

/**
 * 横幅帧判定（对齐 Android `MainActivity.isBattleBannerFrame:2470-2477`）：对横幅区域
 * **原始文本**先做繁→简折叠，再走 S0 白名单 `isBannerText`；三区域取或（桌面 scene 前缀
 * 已覆盖 `battle7_enemy_skill_banner`）。
 *
 * 为什么**不复用** `bannerEvents`：
 * - `parseBannerEventsFromResults` 的白名单门控对齐的是 Android `probeBannerEvents`（**不折叠**，
 *   且命中但句法未解析的句式在 `parseBannerText` 回落为 `unknown + droppedAsNoise:false`）；
 *   本处对齐的是 `isBattleBannerFrame`（**折叠**）。两者是 Android 上两个独立判据，桌面对齐须分列。
 * - 若以 `bannerEvents.some(e => e.type !== 'unknown')` 判定，会漏掉「力竭」这类**只过白名单不解析**
 *   的句式（ADR-012 §3.1 明确力竭只过白名单）⇒ 力竭横幅帧不隐窗。
 * - 若以 `isBannerText(raw)`（不折叠）判定，会漏掉 OCR 按字形输出的繁体标记（如「召喚了」）。
 */
export function detectBattleBannerFrame(
  results: RecognitionPreviewResult[],
  scene: BattleFieldScene,
): boolean {
  const byRegion = new Map(results.map((r) => [r.regionId, r.recognizedText ?? '']));
  const p = prefixOf(scene);
  const banner = (raw: string | undefined): boolean =>
    isBannerText(normalizeTradToSimp(raw ?? ''));
  return banner(byRegion.get(`${p.ally}skill_banner`)) || banner(byRegion.get(`${p.enemy}skill_banner`));
}

function sidePetsOf(side: BannerSide, myPets: BannerPetRef[], enemyPets: BannerPetRef[]): BannerPetRef[] {
  return side === 'my' ? myPets : enemyPets;
}
function otherPetsOf(side: BannerSide, myPets: BannerPetRef[], enemyPets: BannerPetRef[]): BannerPetRef[] {
  return side === 'my' ? enemyPets : myPets;
}

/**
 * 随机槽存活指示器探针（8B-2 G6，对齐 Android probeRandomIndicators 保守语义）：
 * battle/battle_7skills 场景 indicator 区域（问号=随机/星星=正常图案，OCR 不可读）。
 * **无 NCC 模板证据前不置 isRandom**（防统计污染：误标随机会把正常局排除出阵容统计），
 * 仅返回区域出现情况供诊断日志；模板接入点预留于此。
 *
 * 批10B-3① 边界澄清（实证记录）：真实帧回放显示星星/问号图案 OCR 均不可读（像素统计
 * 需要 regions+image 入参，本函数仅持识别结果），故本探针产物 presentKeys 只作诊断——
 * 槽级/会话级 isRandom 置位真相源 = 首发链 random_mark 问号角标像素探针
 * （randomSlotEvidence.probeStarterRandomSlots，Rust detect_question_mark 同阈值移植，
 * Android 随机证据同样出自首发识别层）；消费方不得以 presentKeys 非空置位。
 */
export function probeRandomIndicators(
  scene: BattleFieldScene,
  results: RecognitionPreviewResult[],
): { presentKeys: string[] } {
  const byRegion = new Map(results.map((r) => [r.regionId, r.recognizedText ?? '']));
  const p = prefixOf(scene);
  const indicatorKeys = [`${p.ally}pet_alive_indicator`, `${p.enemy}pet_alive_indicator`];
  const presentKeys = indicatorKeys.filter((k) => (byRegion.get(k) ?? '').trim().length > 0);
  return { presentKeys };
}

/**
 * 从逐区域识别结果解析战场状态（纯函数）。
 * @param myRosterNames 我方阵容精灵名（首发识别产物；缺省 → myActiveIdx=null）
 * @param enemyRosterNames 敌方阵容精灵名（大师以上可见；缺省 → enemyActiveIdx=null）
 * @param digitValues 数字 NCC 结果（regionId → 数字串；伤害/HP/能量后处理优先源）
 */
export function parseFieldFromResults(
  results: RecognitionPreviewResult[],
  opts: {
    scene: BattleFieldScene;
    /** 名单数组**保持 6 槽位对齐**（空槽 null 占位；ADR-132 P0-③——旧调用方 .filter(Boolean)
     *  会让索引与槽位错位）。 */
    myRosterNames?: Array<string | null>;
    enemyRosterNames?: Array<string | null>;
    sourceHash?: string | null;
    digitValues?: Record<string, string>;
  },
): BattleFieldRecognitionResult {
  const byRegion = new Map(results.map((r) => [r.regionId, r]));
  const p = prefixOf(opts.scene);
  const digits = opts.digitValues ?? {};

  const myName =
    byRegion.get(`${p.ally}pet_name`)?.matchedName ??
    byRegion.get(`${p.ally}pet_name`)?.recognizedText ??
    null;
  const enemyName =
    byRegion.get(`${p.enemy}pet_name`)?.matchedName ??
    byRegion.get(`${p.enemy}pet_name`)?.recognizedText ??
    null;

  // HP：两侧语义不对称，以桌面标定档
  // （assets/config/regions_pc_1_60(1920x1200).json）的 name 字段为唯一真相源：
  // ally_hp_percent = 「左侧场上精灵HP（绝对值）」→ 我方为当前血量绝对值，**不设 0-100 上限**；
  // enemy_hp_percent = 「右侧场上精灵HP（百分比）」→ 敌方为百分比，沿用 Android
  // backfillHpPercent 语义（数字 NCC 需可解析为 0..100 才回填，失败/越界保守保持 OCR 值/null）。
  // 两侧均为「数字 NCC 优先、OCR 兜底」。
  // 规则①（CORR-RECOG-023）：我方 HP 屏显必定「数字/数字」→ NCC 走等位数对半拆
  // （parseHpPairFromDigits），OCR 走分隔符解析（parseCurrentOfPair）。
  const myHp =
    parseHpPairFromDigits(digits[`${p.ally}hp_percent`]) ??
    parseCurrentOfPair(byRegion.get(`${p.ally}hp_percent`)?.recognizedText) ??
    null;
  const myHpMax =
    parseHpPairMaxFromDigits(digits[`${p.ally}hp_percent`]) ??
    parseMaxOfPair(byRegion.get(`${p.ally}hp_percent`)?.recognizedText) ??
    null;
  const enemyHp =
    parseDigitPercent(digits[`${p.enemy}hp_percent`]) ??
    parsePercent(byRegion.get(`${p.enemy}hp_percent`)?.recognizedText);

  // 能量：数字 NCC 优先，OCR 兜底（`_pet_energy` 区域；位图字体 OCR 常失败）。
  // 能量为绝对值（标定档双侧同义，无 0-100 上限）。
  // 规则③（CORR-RECOG-023）：能量显示 = ★徽章 + 数字（通常 0..10，极少数 >10）。
  // NCC 路径 >10 拒绝（★被模板匹配成数字前缀的误读家族 13/44）；OCR 路径 0..99
  // 容忍（★渲染为汉字/符号不污染数字串；「食10」→10）。
  const myEnergy =
    parseEnergyFromDigits(digits[`${p.ally}pet_energy`]) ??
    parseEnergyFromText(byRegion.get(`${p.ally}pet_energy`)?.recognizedText) ??
    null;
  const enemyEnergy =
    parseEnergyFromDigits(digits[`${p.enemy}pet_energy`]) ??
    parseEnergyFromText(byRegion.get(`${p.enemy}pet_energy`)?.recognizedText) ??
    null;

  const skillNames: string[] = [];
  const skillDamages: Record<string, number> = {};
  const maxSlot = opts.scene === 'battle_7skills' ? 7 : 4;
  for (let slot = 1; slot <= maxSlot; slot++) {
    const name = byRegion.get(`${p.skill}${slot}_name`)?.recognizedText?.trim();
    if (!name) continue;
    skillNames.push(name);
    // 伤害：数字 NCC 优先（BattleCD 位图字体 OCR 识别差），OCR 兜底；
    // 伤害无 0..100 上限（HP/能量百分比才钳制），走通用整数解析。
    // 规则④（CORR-RECOG-023）：伤害区域 = 数字 或「- -」占位——占位串不含数字，
    // parseFirstInt 自然得 null ⇒ 不入 skillDamages（「确认无伤害」与「未读出」同形，
    // 如需区分须扩契约，暂不改载荷形状）。
    const nccDigits = digits[`${p.skill}${slot}_damage`];
    const digitDamage = nccDigits ? parseFirstInt(nccDigits) : null;
    const ocrDamage = parseFirstInt(byRegion.get(`${p.skill}${slot}_damage`)?.recognizedText);
    const damage = digitDamage ?? ocrDamage;
    if (damage != null && damage > 0) {
      skillDamages[name] = damage;
    }
  }

  return {
    myActiveIdx: matchPetIndex(myName, opts.myRosterNames ?? []),
    enemyActiveIdx: matchPetIndex(enemyName, opts.enemyRosterNames ?? []),
    myPetName: myName?.trim() || null,
    enemyPetName: enemyName?.trim() || null,
    myHp,
    myHpMax,
    enemyHpPercent: enemyHp,
    myEnergy,
    enemyEnergy,
    mySkillNames: skillNames,
    mySkillDamages: skillDamages,
    bannerEvents: parseBannerEventsFromResults(
      results,
      opts.scene,
      opts.myRosterNames ?? [],
      opts.enemyRosterNames ?? [],
    ),
    isBannerFrame: detectBattleBannerFrame(results, opts.scene),
    digitValues: digits,
    sourceHash: opts.sourceHash ?? null,
    scene: opts.scene,
  };
}

// ── 识别主流程 ──

/** 战场识别入参（regions = 该场景全部区域定义；rosters 可选）。 */
export interface RecognizeFieldOptions {
  imageEl: HTMLImageElement;
  natW: number;
  natH: number;
  screenshotPath: string | null;
  regions: RegionDefinition[];
  scene: BattleFieldScene;
  headIndex: PhashEntry[];
  /** 我方阵容名（首发识别产物，用于名字 → 索引匹配）。
   *  ADR-132 P0-③（2026-10-16）：调用方传**槽位对齐**的 6 长数组（空槽 null，勿 filter——
   *  过滤会让索引 ≥ 槽位错位）；建议 = 视觉 ∪ 协议（视觉链缺席时协议名单兜底，
   *  F-97「校准链全史 0 触发」根因：autoRosters 空 ⇒ matchPetIndex 恒 null）。 */
  myRosterNames?: Array<string | null>;
  /** 敌方阵容名（大师以上可见）。 */
  enemyRosterNames?: Array<string | null>;
  /** 上一次识别的 dHash（帧差跳帧用；null = 首帧必识别）。 */
  lastSourceHash?: string | null;
  /**
   * E-20 本局协议真值白名单（`null` / 空数组 = 全量匹配）。
   *
   * **可选且仅限注入范围调用方传入**（§8.1-⑥）：自动轮询链 / 助手阵容链；
   * 扫描页（`DesktopAssistantScanPage`）**不传** ⇒ 恒全量匹配（该页无会话边界，
   * 注入有跨局泄漏风险）。下游透传至 `recognizeRegions`（`:462` 落点）。
   */
  whitelist?: { my: WhitelistPairs | null; enemy: WhitelistPairs | null };
  /** 逐区域进度透传（7B-4 消费端收敛：scan 页实时进度由此回调承载）。 */
  onProgress?: (done: number, total: number, partial: RecognitionPreviewResult[]) => void;
}

/**
 * 识别当前战场（对齐参考端 recognizeField：区域缺失 → skipped；同帧 → skipped；
 * 异常 → failed；三分支均不抛错，调用方按 kind 处理兜底）。
 *
 * 8B-2：OCR 后追加数字 NCC（`_damage`/`_hp_percent`/`_pet_energy` 区域；模板不可用
 * 静默回退纯 OCR，Android runDigitRecognition 同筛选语义）。
 */
export async function recognizeBattleField(
  opts: RecognizeFieldOptions,
): Promise<{ outcome: FieldRecognitionOutcome; results: RecognitionPreviewResult[]; sourceHash: string | null }> {
  const sourceHash = computeDHash(opts.imageEl, 0, 0, opts.natW, opts.natH);
  const empty = { results: [] as RecognitionPreviewResult[], sourceHash };
  try {
    if (opts.regions.length === 0) {
      return { outcome: { kind: 'skipped', reason: '当前无 battle 场景区域配置，请先标定区域' }, ...empty };
    }
    if (isSimilarFieldFrame(opts.lastSourceHash ?? null, sourceHash)) {
      return { outcome: { kind: 'skipped', reason: '帧无变化（dHash 帧差），可复用上一次结果' }, ...empty };
    }
    if (!opts.screenshotPath) {
      return { outcome: { kind: 'skipped', reason: '当前来源无文件路径（样本），OCR 不可用' }, ...empty };
    }
    const results = await recognizeRegions({
      imageEl: opts.imageEl,
      natW: opts.natW,
      natH: opts.natH,
      screenshotPath: opts.screenshotPath,
      regions: opts.regions,
      headIndex: opts.headIndex,
      // E-20：透传调用方注入的白名单（未传 = 全量匹配）。
      whitelist: opts.whitelist,
      // V42o：战场链处于对局上下文（结算分支仅在为真时采信 `battle_result_aux_1_icon`）。
      inBattle: true,
      onProgress: opts.onProgress,
    });
    // 8B-2 数字 NCC 后处理（模板不可用/全失败 → 空 Map，识别链不阻断）
    let digitValues: Record<string, string> = {};
    try {
      const digits = await recognizeDigitRegions(opts.imageEl, opts.natW, opts.natH, opts.regions);
      digitValues = Object.fromEntries(digits);
    } catch {
      /* NCC 不可用：回退 OCR 值 */
    }
    const result = parseFieldFromResults(results, {
      scene: opts.scene,
      myRosterNames: opts.myRosterNames,
      enemyRosterNames: opts.enemyRosterNames,
      sourceHash,
      digitValues,
    });
    return { outcome: { kind: 'success', result }, results, sourceHash };
  } catch (e) {
    return { outcome: { kind: 'failed', reason: `战场识别异常: ${String(e)}` }, ...empty };
  }
}

/**
 * 浮窗**显示名**闭集闸（2026-10-28 · 实锤 v1.0.25 报错 `敌=三`）。
 *
 * 背景：`myPetName` / `enemyPetName` 保留 OCR 原文（视觉对账窗、误读诊断、身份链各自需要原始值），
 * 但**上卡显示**必须过闭集——无会话密钥的局里名字框可能压着任意 UI 文本（实锤左「画面」右「三」），
 * 裸字直接上卡就是「把猜测当结论」（L1-019 / 用户口径「视觉只做辅助，禁直填 OCR 名」）。
 *
 * 候选 = 本侧名单（协议/带入） ∪ 图鉴全量名。闭集为空 ⇒ 返回 null（不猜），由面板显示「—」。
 */
function displayPetName(
  raw: string | null | undefined,
  rosterNames: ReadonlyArray<string | null | undefined>,
): string | null {
  const text = (raw ?? '').trim();
  if (!text) return null;
  const candidates = [
    ...rosterNames.filter((n): n is string => typeof n === 'string' && n.trim().length > 0),
    ...visionNamePool(),
  ];
  return resolveVisionName(text, candidates)?.name ?? null;
}

/**
 * 战场结果 → 浮窗状态镜像 JSON（parseBattleState 兼容形状：my_name/my_hp（我方绝对值）/
 * my_energy/enemy_hp_percent（敌方百分比）/turn + phase）。主窗调 assistantOverlayBridge.pushBattleState()
 * 交付（W34 不触碰 bridge 文件）；引擎值兜底字段由消费端处理。
 *
 * 8B-1：turn 为横幅驱动回合推进的展示层镜像（BannerTurnDriver.onAdvance 侧计数）；
 * 浮窗 flat 解析已消费 turn 字段，my_energy 等未知键浮窗忽略（向前兼容）。
 *
 * B1-4：载荷恒带 `truth_used` / `display_source` 溯源（D-06 混源收敛）。本载荷的显示值来自
 * 识别链，识别时注入了协议白名单 ⇒ `'vision+protocol'`，否则缺省 `'vision'`（**仅溯源**，
 * 不改变显示值选择）。
 *
 * 2026-10-28：`my_name` / `enemy_name` 一律经 [`displayPetName`] 过闭集（OCR 裸字不再直上卡）。
 */
export function fieldToBattleStateJson(
  result: BattleFieldRecognitionResult,
  myRosterNames?: string[],
  turn?: number,
  enemyRosterNames?: Array<string | null>,
): string {
  const myName =
    (result.myActiveIdx != null ? myRosterNames?.[result.myActiveIdx] : undefined) ??
    displayPetName(result.myPetName, myRosterNames ?? []) ??
    undefined;
  const enemyName = displayPetName(result.enemyPetName, enemyRosterNames ?? []);
  return JSON.stringify({
    phase: 'battle',
    source: 'field_recognition',
    ...(typeof turn === 'number' ? { turn } : {}),
    ...(myName ? { my_name: myName } : {}),
    ...(result.myHp != null ? { my_hp: result.myHp } : {}),
    ...(result.myEnergy != null ? { my_energy: result.myEnergy } : {}),
    ...(enemyName ? { enemy_name: enemyName } : {}),
    ...(result.enemyHpPercent != null ? { enemy_hp_percent: result.enemyHpPercent } : {}),
    ...(result.enemyEnergy != null ? { enemy_energy: result.enemyEnergy } : {}),
    ...visionChainTruthTrace(),
  });
}

// ── 8B-1 横幅回合推进驱动（对齐 Android consumeBannerEvents / tryAdvanceTurn） ──

/** 单侧回合动作（引擎 action 语义：use_skill / switch_pet / resonance_only）。 */
export type BannerTurnAction =
  | { kind: 'use_skill'; skillName: string | null; star: number | null }
  | { kind: 'switch_pet'; petName: string | null }
  | { kind: 'resonance_only' };

/** 推进结果（诊断用）。 */
export type BannerAdvanceResult =
  | { status: 'waiting'; reason: string }
  | { status: 'advanced'; placeholder: boolean }
  | { status: 'degraded'; reason: string };

/** 选择期占位推进帧阈值（Android SELECTION_PLACEHOLDER_FRAMES = 3）。 */
const SELECTION_PLACEHOLDER_FRAMES = 3;
/** 占位推进降级上限（Android PLACEHOLDER_DEGRADE_LIMIT = 3）。 */
const PLACEHOLDER_DEGRADE_LIMIT = 3;
/** 连续推进失败升级阈值（Android F9 上限 = 3；等结算帧自愈不硬杀会话）。 */
const ADVANCE_FAIL_LIMIT = 3;

/**
 * 横幅回合推进驱动（跨帧状态机，Android consumeBannerEvents/tryAdvanceTurn 语义移植）。
 *
 * 规则：
 * - 事件级去重：同一事件 raw 只消费一次（横幅残留多帧不重复动作）；
 * - 逐侧主操作缓冲：use_skill/switch 进缓冲，特性/投降/噪声旁路记录；
 * - 同侧主操作守卫：每回合每侧至多一项主操作，后到不覆盖（P1-1）；
 * - 双侧凑齐立即推进（onAdvance 回调）；
 * - 占位推进：非缓冲齐全但「选择期帧」连续达阈值且至少一侧已收集 → 缺失侧
 *   resonance_only 占位；占位累计 ≥ 3 → 降级（引擎与实况错位，停止推进）；
 * - 降级可恢复（P0-5；ADR-014 AD-6「兜底必须双向」）：降级后若某帧重现「双侧真实
 *   主操作」（换人/技能使用 = 回合推进真判据），视为横幅真值回升 → 复位降级态与
 *   占位/失败累计，并按正常路径消费该帧（同场可复位，不再一场不可逆）；
 * - 推进失败连续 ≥ 3 计 P0（桌面无日志面，暴露在 lastError 供诊断）。
 *
 * 引擎落地点由 onAdvance 回调承载（调用方拥有会话）：assistantAutoPoller 已接线到引擎会话
 * battleStepBoth（engineActive 时真实推进 + pending 自愈 + 错位降级回落展示层 turn 计数）。
 */
export class BannerTurnDriver {
  private consumedEventRaw = new Set<string>();
  private pendingTurnActions: [BannerTurnAction | null, BannerTurnAction | null] = [null, null];
  private selectionPhaseFrames = 0;
  private placeholderAdvanceCount = 0;
  private advanceFailCount = 0;
  private degraded = false;

  /** 最近一次推进失败/降级原因（诊断）。 */
  lastError = '';
  /** 已消费的事件原文（回合归组展示用，Android consumedEventRaw 同语义）。 */
  get consumedEvents(): string[] {
    return [...this.consumedEventRaw];
  }
  get isDegraded(): boolean {
    return this.degraded;
  }

  /** 重置全会话状态（新对局/结算收尾）。 */
  reset(): void {
    this.consumedEventRaw.clear();
    this.pendingTurnActions = [null, null];
    this.selectionPhaseFrames = 0;
    this.placeholderAdvanceCount = 0;
    this.advanceFailCount = 0;
    this.degraded = false;
    this.lastError = '';
  }

  /**
   * 消费本帧横幅事件 + 非横幅战场帧边界信号。
   *
   * @param events 本帧解析出的横幅事件（parseBannerEventsFromResults 产物）
   * @param isSkillPanelFrame 是否非横幅战场帧（技能面板在场 = 回合边界信号）
   * @returns 本帧推进结果
   */
  consumeFrame(events: BannerEvent[], isSkillPanelFrame: boolean): BannerAdvanceResult {
    // 降级不吞帧（P0-5）：降级态下仍消费本帧事件进缓冲，仅当「双侧真实主操作」重现
    // 才复位降级（横幅真值回升），否则维持降级停推。
    for (const event of events) {
      if (this.consumedEventRaw.has(event.raw)) continue; // 横幅残留多帧去重
      this.consumedEventRaw.add(event.raw);
      const action = this.inferTurnAction(event);
      if (!action) continue; // 旁路事件（特性/力竭/噪声）
      const sideIdx: 0 | 1 = event.side === 'my' ? 0 : 1;
      const existing = this.pendingTurnActions[sideIdx];
      if (existing === null) {
        this.pendingTurnActions[sideIdx] = action;
      } else if (existing.kind !== action.kind) {
        // P1-1 同侧守卫：已有主操作占坑，后到不覆盖（仅旁路记录）
        this.lastError = `同侧主操作冲突：已有 ${existing.kind}，后到 ${action.kind} 不覆盖`;
      }
    }
    // 双侧凑齐立即推进（横幅齐现的快节奏回合）
    const both = this.pendingTurnActions[0] !== null && this.pendingTurnActions[1] !== null;
    if (this.degraded) {
      // P0-5 回升判据：双侧均为真实主操作（非占位 resonance_only）⇒ 横幅与实况重新
      // 对齐，复位降级态与占位/失败累计，本帧按正常路径推进（同场可复位）。
      if (!both) return { status: 'degraded', reason: this.lastError };
      this.placeholderAdvanceCount = 0;
      this.advanceFailCount = 0;
      this.degraded = false;
      this.lastError = '降级复位：双侧真实主操作重现（横幅真值回升），恢复推进';
    }
    if (both) return this.tryAdvance();
    // 非横幅战场帧 = 回合边界信号：缓冲完整已在上分支处理；不完整但本回合有活动
    // 且选择期连续达阈值 → resonance_only 占位推进保同步（P0-1 第 2 层）。
    if (isSkillPanelFrame && this.hasTurnActivity()) {
      this.selectionPhaseFrames += 1;
      if (this.selectionPhaseFrames >= SELECTION_PLACEHOLDER_FRAMES) {
        this.selectionPhaseFrames = 0;
        return this.tryAdvance(true);
      }
    } else if (isSkillPanelFrame) {
      // 无横幅活动（开局首回合 / 新回合尚未动作）：不推进、不计数。
      this.selectionPhaseFrames = 0;
    }
    return { status: 'waiting', reason: '等待双侧横幅事件' };
  }

  /**
   * 协议回合边界兜底（2026-09-21 用户口径：协议应作为回合推进的兜底手段）。
   * 0x131a 回合观测领先当前回合而横幅漏采（采样缺口 L-15）⇒ 由调用方触发本方法：
   * 强制占位推进（双侧 resonance_only / 已收集侧真实动作），保回合计数与军师链不断。
   *
   * 批2（2026-09-22）语义修正：
   * - **双侧全空也可推进**——协议说回合已发生是真值证据，不再要求「至少一侧已收集」
   *   （旧门禁使纯漏采段（缓冲全空）永远补不动，20+ 回合落后追不上）；
   * - **不计入占位降级计数**——协议真值驱动的补齐不是「选择期猜测占位」，累计降级
   *   的保护对象是猜错侧动作的场景（PLACEHOLDER_DEGRADE_LIMIT 语义回归原意）。
   * ADR-132 P0-④（2026-10-16 实机铁证 201904/202575：引擎turn=4/协议turn=9 卡 5+ 回合，
   * 静止帧补齐也被 degraded 拦死）：
   * - **协议边界 = 独立真值证据 ⇒ 降级态复位并继续推进**（旧实现降级态直接 return，
   *   且回升必须等「双侧真实横幅操作」重现——横幅漏采局永不自愈 = 停推主伤害）。
   *   复位留痕（禁静默）；误判保护语义由「选择期猜测占位」计数承担，协议边界不猜。
   */
  consumeProtocolTurnBoundary(): BannerAdvanceResult {
    if (this.degraded) {
      this.degraded = false;
      this.placeholderAdvanceCount = 0;
      this.advanceFailCount = 0;
      this.lastError = '降级复位：数据回合边界到达（独立真值证据），恢复推进（ADR-132 P0-④）';
    }
    return this.tryAdvance(true, true);
  }

  /** 本回合是否已有横幅活动（任一侧缓冲非空）。 */
  private hasTurnActivity(): boolean {
    return this.pendingTurnActions[0] !== null || this.pendingTurnActions[1] !== null;
  }

  /** 横幅事件 → 回合动作（特性/投降/未知旁路返回 null）。 */
  private inferTurnAction(event: BannerEvent): BannerTurnAction | null {
    switch (event.type) {
      case 'use_skill':
        return { kind: 'use_skill', skillName: event.skillName, star: event.star };
      case 'switch':
        return { kind: 'switch_pet', petName: event.pet?.name ?? null };
      default:
        return null;
    }
  }

  /**
   * 尝试用回合缓冲推进（onAdvance 回调）。
   *
   * 就绪判定：双侧动作齐全；占位推进（allowPlaceholder=true）要求至少一侧已收集，
   * 缺失侧 resonance_only 占位（引擎既有动作类型，保 turn 计数与换人同步）；
   * 占位累计 ≥ PLACEHOLDER_DEGRADE_LIMIT → 降级（不再推进，防在错位基线上累积）。
   *
   * [byProtocolBoundary]（批2）：协议回合边界推进（真值驱动）——双侧全空也可推进，
   * 且不计入占位降级计数（见 consumeProtocolTurnBoundary 注释）。
   */
  tryAdvance(allowPlaceholder = false, byProtocolBoundary = false): BannerAdvanceResult {
    if (this.degraded) return { status: 'degraded', reason: this.lastError };
    let myAction = this.pendingTurnActions[0];
    let enemyAction = this.pendingTurnActions[1];
    const ready = myAction !== null && enemyAction !== null;
    let placeholder = false;
    if (!ready) {
      const canPlaceholder =
        allowPlaceholder && (byProtocolBoundary || myAction !== null || enemyAction !== null);
      if (!canPlaceholder) {
        return { status: 'waiting', reason: '双侧动作未凑齐且不满足占位条件' };
      }
      if (!byProtocolBoundary) {
        // 选择期猜测占位才计数（协议边界真值补齐豁免，防批量追平反被降级打死）。
        this.placeholderAdvanceCount += 1;
        if (this.placeholderAdvanceCount >= PLACEHOLDER_DEGRADE_LIMIT) {
          this.degraded = true;
          this.lastError = `占位推进累计 ${this.placeholderAdvanceCount} 次（≥${PLACEHOLDER_DEGRADE_LIMIT}），镜像降级停推`;
          this.clearTurnBuffer();
          return { status: 'degraded', reason: this.lastError };
        }
      }
      placeholder = true;
      if (myAction === null) myAction = { kind: 'resonance_only' };
      if (enemyAction === null) enemyAction = { kind: 'resonance_only' };
    }
    // TS 收窄守卫（上方占位填充后两路均非空，语义不可达）
    if (myAction === null || enemyAction === null) {
      return { status: 'waiting', reason: '双侧动作未凑齐' };
    }
    this.clearTurnBuffer();
    let advanced = false;
    try {
      advanced = this.onAdvance?.(myAction, enemyAction, placeholder) !== false;
    } catch (e) {
      this.lastError = `推进回调异常: ${String(e)}`;
      advanced = false;
    }
    if (!advanced) {
      // 回合在实况中已消耗，缓冲清空（保留只会污染下回合）；连续失败达阈值记 P0，
      // 不置降级（等结算帧自愈，避免误杀健康对局，Android 同语义）。
    this.advanceFailCount += 1;
    this.lastError =
      this.advanceFailCount >= ADVANCE_FAIL_LIMIT
        ? `推进失败连续 ${this.advanceFailCount} 次（≥${ADVANCE_FAIL_LIMIT}，P0；等结算帧自愈不硬杀会话）`
        : `推进失败 #${this.advanceFailCount}`;
    return { status: 'waiting', reason: this.lastError };
    }
    this.advanceFailCount = 0;
    return { status: 'advanced', placeholder };
  }

  /** 推进回调（构造注入；返回 false = 推进失败计入失败连击）。 */
  onAdvance: ((my: BannerTurnAction, enemy: BannerTurnAction, placeholder: boolean) => boolean | void) | null = null;

  /** 清空回合缓冲（推进/降级后调用；consumedEventRaw 保留供回合归组展示）。 */
  private clearTurnBuffer(): void {
    this.pendingTurnActions = [null, null];
    this.selectionPhaseFrames = 0;
  }
}
