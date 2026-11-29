/**
 * 批10B 冒烟（smoke_9a 口径延续，esbuild 桩掉 Tauri/镜像/数据依赖后 node 直跑）。
 * 覆盖：
 * - randomSlotEvidence（10B-3①）：questionMarkStatsFromRgba 判定向量（黑底白问号/橙色渐变/
 *   敌方隐藏剪影高黑零白/真实帧边界案例 0.33/0.04 对齐 Rust 判 Q/双阈值下界拒绝）、
 *   亮度门严格性、probeStarterRandomSlots 非 DOM 环境全 false 不抛错；
 * - assistantLineupFlow 真模块（10B-3②/④）：buildResultPayload 槽级 isRandom 透传
 *   （随机槽置位、非随机槽不置位、未传探针不置位）、toCorrectedSlotInputs
 *   （随机槽清名/勾选过滤/空名保留语义）；
 * - assistantAutoPoller（10B-6）：fieldMisalignmentDetected 单回合判定向量（匹配/失配/
 *   阵亡跳过/识别缺拍跳过/名字反查失败跳过/敌方侧失配）+ 阈值常量对齐 Android = 2；
 * - assistantAutoPoller（P0-5 补强）：judgeFieldAlignment 三态结论（comparable/mismatched：
 *   双侧匹配 / 一侧失配 / 全缺拍不可比 / roster 缺省 / 名字反查失败不可比 / 阵亡跳过仍在另一侧
 *   有证据时可比 / 薄适配器等价）；
 * - assistantAutoPoller（P0-5）：nextMisalignProbe 迁移向量（失配×2 降级 / 降级态续失配
 *   不重报 / 降级态匹配×2 回升 / 回升途中失配打断 / 回升后单失配不即刻再降级 /
 *   **不可比在降级态原样保持（连续全盲 5 回合不假回升）** / 纯函数）；
 * - assistantAutoPoller（E-15 / ADR-014 AD-6 协议真值兜底，2026-09-21 已接线）：resolveMisalignEvidence
 *   向量（视觉有证据以视觉为准 / 视觉不可比而协议读到 ⇒ 取协议真值 / 双不可比 → incomparable /
 *   协议缺席 null 不改变现网行为）+ 端到端串接（协议真值可驱动回升与降级）
 *   + judgeProtocolAlignment 向量（±1 回合且 ≤8s 新鲜 match / 回合差越界 mismatch /
 *   陈旧观测 mismatch / capture 非 running incomparable / 观测缺任一 incomparable / 容差常量锁定）；
 * - 线 B1（§3b-3，E-19 可见性闸门 + E-20 白名单注入，2026-09-19）：白名单分区判据
 *   `whitelistPartitionOf`（left_/right_、ally_/enemy_、battle7_ally_/battle7_enemy_、my_ → 分区；
 *   非头像 → null；大小写不敏感）+ 接缝 `applyProtocolFeed`/`getRecognitionWhitelist` 写读回
 *   （`null` 不注入维持既有名单、空数组合法、畸形 JSON 降级为空、条目形态逐条过滤、会话边界清空）
 *   + 闸门 `shouldReleaseTruthToPanel` 三判据真值表（宽进严出，唯一拦截组合）+ `requestTruthRelease`
 *   拦截入 FIFO 不丢弃 / 放行即时落板 + `drainReleasableTruths` 按序取出 + `resetTruthGate` 复位；
 * - recognitionPreview（P0-2 / 2026-09-18 语义修订）：头像匹配可信度门禁向量（阈值 = 消费端低置信
 *   角标同源 0.75 / 距离上界 16 / 恰等阈值作名 / 0.74 与距离 17 低置信**仅作猜测名**（「可信名」标记
 *   `matchedName` 不写）/ 阈值—距离严格互逆）+ `formatDisplayText` 两档展示（低置信「? 名字 [兜底 n%]」
 *   / 可信「✗ 兜底: 名字」/ 无猜测落诊断）；
 * - sceneDetector 结算判据对齐 Rust 核心（2026-09-18 单条件化 · 「球中途自退」回归防护）：真实
 *   模块（经虚拟裸名 `@smoke/sceneDetectorReal` 绕开脚本化场景队列桩）+ OCR/颜色采样注入口回放
 *   ——对战帧 winner 污染（#0）不判结算且污染文本不进 texts / 旧判据 aux_2「我方战况」命中**不再**
 *   触发结算（该元素游戏有时不显示 ⇒ 不可靠，已退出判定）/ aux_1 感叹号图标命中判结算并补探
 *   winner / 判据次序（⓪ 首发锚点与 ① 双方精灵名均优先于结算）/ hasBattleContext 门禁（false 连
 *   采样都不发起、省略采信）/ 区域缺失、零面积占位、采样失败、采样区越界安全失效；
 * - 引擎会话共享面（t4）：横幅驱动单例身份、onAdvance 接线引擎推进、未播种时状态回落展示层；
 * - PC 10 档标定资产回放（t2 基线 → 2026-09-17 收敛）：1.60(1920x1200) 档标定完成，36 处
 *   「待标定」desc 收敛为「已标定」；其余 9 档坐标继承 1920 档（同族 1.60 精确 / 异族近似，
 *   待拖拽校正）后零面积残留 0；新增 left/right_player_rank_indicator 在 battle_regions.json
 *   + mobile 2 档仅补 2 个零面积占位（键存在优先于缺失）。
 * 运行：node build_smoke_10b.mjs && node smoke_10b.out.mjs
 */
import * as assert from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  QUESTION_MARK_BLACK_RATIO,
  QUESTION_MARK_WHITE_RATIO,
  QUESTION_MARK_BLACK_LUM,
  QUESTION_MARK_WHITE_LUM,
  questionMarkStatsFromRgba,
  probeStarterRandomSlots,
} from './src/lib/randomSlotEvidence';
import {
  buildResultPayload,
  candidateProfileFiles,
  toCorrectedSlotInputs,
} from './src/lib/assistantLineupFlow';
import {
  desktopSceneToSessionScene,
  fieldMisalignmentDetected,
  judgeFieldAlignment,
  judgeProtocolAlignment,
  MISMATCH_DEGRADE_TURNS,
  MISMATCH_RECOVER_TURNS,
  nextMisalignProbe,
  PROTOCOL_TIME_TOLERANCE_MS,
  PROTOCOL_TURN_TOLERANCE,
  resolveMisalignEvidence,
  setSharedRosters,
  ensureSharedBannerDriver,
  getEngineSessionState,
  resetSharedEngineSession,
  // ADR-132 P0-①（2026-10-16）：播种槽位映射纯函数（修正回注/注入行锚定位依据）
  buildSeedSlotMap,
  buildImportedSlotMap,
  // ADR-132 F-95（2026-10-16）：带入队按名对位（队槽序 → 名单槽序）
  reorderImportedByRoster,
} from './src/lib/assistantAutoPoller';
import type { MisalignEvidence } from './src/lib/assistantAutoPoller';
import { emptyAdvice, mapSessionAdviceJson } from './src/lib/assistantAdviceBlocks';
// F-85 P0 · D1（2026-10-16）：敌方首发先验 most 纯函数断言
import { pickPriorMostLeadIdx } from './src/lib/assistantPriorLead';
import { CALIB_FILES, parseConfig } from './src/lib/regionCalibration';
import type { RegionDefinition, RegionScene } from './src/lib/regionCalibration';
import { copyRegionToScene, copyAllRegionsToScene, battleScenePeerId } from './src/lib/regionCalibration';
// §3d 用：真实 sceneDetector（相对导入 './sceneDetector' 命中脚本化场景队列桩，故走虚拟裸名 alias）
// + OCR 响应注入口（与 alias 指向同一文件，esbuild 按绝对路径去重 ⇒ 同一模块实例）。
import { detectScene } from '@smoke/sceneDetectorReal';
import { setInvokeHandler } from './smoke_9a_stubs/tauri_core.mjs';
import {
  regionAbsRect,
  AVATAR_MATCH_MIN_CONFIDENCE,
  AVATAR_MATCH_MAX_DISTANCE,
  avatarMatchTrusted,
  distanceToConfidence,
  formatDisplayText,
  whitelistPartitionOf,
} from './src/lib/recognitionPreview';
import type { RecognitionPreviewResult } from './src/lib/recognitionPreview';
import { fieldToBattleStateJson, type BattleFieldRecognitionResult } from './src/lib/battleFieldRecognition';
// ADR-132 P0（2026-10-16）：场名匹配槽位对齐/别名归一 + 横幅驱动降级恢复向量
import {
  BannerTurnDriver,
  parseFieldFromResults,
  rosterToPetRefs,
  registerPetNameAliasProvider,
} from './src/lib/battleFieldRecognition';
import type { BattleSnapshot } from './src/lib/assistantBattleMirror';
// §3b-3 用（线 B1 / E-19 可见性闸门 + E-20 白名单注入）：两个叶子模块在打包器下均为**真模块**
// （assistantTruthGate 零依赖；assistantProtocolSeam 依赖的 assistantCapture 走桩 ⇒ 仍直测真模块）。
import {
  drainReleasableTruths,
  pendingTruthCount,
  requestTruthRelease,
  resetTruthGate,
  shouldReleaseTruthToPanel,
} from './src/lib/assistantTruthGate';
import type { PendingTruth, TruthVisibilitySnapshot } from './src/lib/assistantTruthGate';
import {
  applyProtocolFeed,
  DEFAULT_TRUTH_TRACE,
  getProtocolSnapshot,
  getRecognitionWhitelist,
  resetProtocolSeam,
  visionChainTruthTrace,
} from './src/lib/assistantProtocolSeam';
import type { ProtocolFeedPayload } from './src/lib/assistantProtocolSeam';
// ADR-094 · 回合状态机执行器（决策单源 = Rust core/protocol-wire；此处用假桥驱动 TS 执行器）
import {
  applyRoundDecisions,
  arbitrateSlotVsManual,
  getProtocolTruth,
  getRoundHistory,
  registerRoundAssemblerBridge,
  resetProtocolTruthForNewGame,
  resolveActorAttribution,
  setManualAttribution,
  type RoundAssemblerBridge,
} from './src/lib/protocolTruthFeed';
import type { RoundAssemblyDecision } from './src/lib/assistantBattleMirror';

void assert;
let pass = 0;
function ok(name: string, cond: boolean): void {
  if (!cond) {
    console.error(`FAIL ${name}`);
    process.exitCode = 1;
  } else {
    pass += 1;
  }
}

// ── 1. questionMarkStatsFromRgba（Rust detect_question_mark 逐字移植） ──────────

/** 构造 rgba：按 [r,g,b,a,重复数] 顺序拼接像素缓冲。 */
function px(entries: Array<[number, number, number, number]>): Uint8Array {
  const total = entries.reduce((s, e) => s + e[3], 0);
  const out = new Uint8Array(total * 4);
  let o = 0;
  for (const [r, g, b, n] of entries) {
    for (let k = 0; k < n; k++) {
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = 255;
      o += 4;
    }
  }
  return out;
}
const BLACK: [number, number, number, number] = [10, 10, 10, 0];
const WHITE: [number, number, number, number] = [240, 240, 240, 0];
const MID: [number, number, number, number] = [120, 110, 100, 0];
const withCount = (c: [number, number, number, number], n: number): [number, number, number, number] => [c[0], c[1], c[2], n];

{
  ok('阈值常量逐字对齐 Rust（0.25/0.03/45/200）',
    QUESTION_MARK_BLACK_RATIO === 0.25 && QUESTION_MARK_WHITE_RATIO === 0.03
    && QUESTION_MARK_BLACK_LUM === 45.0 && QUESTION_MARK_WHITE_LUM === 200.0);

  // 黑底白问号：60% 黑 + 8% 白 + 32% 中灰 → Q
  const q = questionMarkStatsFromRgba(px([withCount(BLACK, 60), withCount(WHITE, 8), withCount(MID, 32)]));
  ok('黑底白问号命中（0.60/0.08 → Q）', q.isQuestionMark && q.blackRatio === 0.6 && q.whiteRatio === 0.08);
  // 橙色渐变：全部中灰 → 非 Q
  const orange = questionMarkStatsFromRgba(px([withCount(MID, 100)]));
  ok('橙底渐变不命中（0/0）', !orange.isQuestionMark);
  // 敌方隐藏剪影：高黑零白 → 白色门拒绝
  const silhouette = questionMarkStatsFromRgba(px([withCount(BLACK, 55), withCount(MID, 45)]));
  ok('敌方剪影高黑零白不命中（0.55/0.00）', !silhouette.isQuestionMark && silhouette.blackRatio === 0.55);
  // 真实帧边界案例（mobile_2_33 random_mark_right_1 实测 0.33/0.04）：Rust 同阈值判 Q，桌面镜像
  const edge = questionMarkStatsFromRgba(px([withCount(BLACK, 33), withCount(WHITE, 4), withCount(MID, 63)]));
  ok('边界案例 0.33/0.04 判 Q（与 Rust 同帧同判）', edge.isQuestionMark);
  // 阈值下界：黑 24.99% / 白 2.9% 双双拒绝
  const below = questionMarkStatsFromRgba(px([withCount(BLACK, 2499), withCount(WHITE, 29), withCount(MID, 7472)]));
  ok('黑占比 0.2499 拒绝', !below.isQuestionMark);
  const belowWhite = questionMarkStatsFromRgba(px([withCount(BLACK, 3000), withCount(WHITE, 29), withCount(MID, 6971)]));
  ok('白占比 0.0029 拒绝', !belowWhite.isQuestionMark);
  // 亮度门严格性：lum=45 既非黑（<45 严格）也非白；lum=44 黑；lum=201 白
  const gates = questionMarkStatsFromRgba(px([[45, 45, 45, 50], [44, 44, 44, 30], [201, 201, 201, 20]]));
  ok('亮度门 lum45 非黑非白/lum44 黑/lum201 白', gates.blackRatio === 0.3 && gates.whiteRatio === 0.2);
  // 空像素
  ok('空像素不抛错不命中', questionMarkStatsFromRgba(new Uint8Array(0)).isQuestionMark === false);

  // probeStarterRandomSlots：非 DOM/无图环境全 false（PC 档无 random_mark 区域同语义）
  const regions = [
    { id: 'random_mark_left_1', ratio: { left_ratio: 0.06, top_ratio: 0.25, width_ratio: 0.011, height_ratio: 0.024 } },
    { id: 'random_mark_right_3', ratio: { left_ratio: 0.9, top_ratio: 0.25, width_ratio: 0.012, height_ratio: 0.03 } },
    { id: 'left_pet_1_avatar', ratio: { left_ratio: 0.06, top_ratio: 0.26, width_ratio: 0.037, height_ratio: 0.085 } },
  ];
  const none = probeStarterRandomSlots(null, 2670, 1200, regions);
  ok('无图环境探针全 false 不抛错', none.mySlots.every((v) => v === false) && none.enemySlots.every((v) => v === false));
  ok('槽位形状恒 6+6', none.mySlots.length === 6 && none.enemySlots.length === 6);
}

// ── 2. buildResultPayload 槽级 isRandom + toCorrectedSlotInputs（10B-3②/④） ────

function avatarResult(regionId: string, name: string, success: boolean): RecognitionPreviewResult {
  return {
    regionId,
    regionName: regionId,
    type: 'avatar',
    matchedName: name,
    bestCandidateName: name,
    confidence: success ? 0.95 : 0.5,
    success,
    suggestions: [],
    confidenceSource: 'phash',
  };
}

{
  const results: RecognitionPreviewResult[] = [
    ...Array.from({ length: 6 }, (_, i) => avatarResult(`left_pet_${i + 1}_avatar`, `我方精灵${i + 1}`, true)),
    ...Array.from({ length: 6 }, (_, i) => avatarResult(`right_pet_${i + 1}_avatar`, i === 2 ? '' : `敌方精灵${i + 1}`, i !== 2)),
    avatarResult('left_player_rank', '', false),
  ];
  const randomSlots = {
    mySlots: [false, false, false, false, false, true],
    enemySlots: [false, true, false, false, false, false],
  };
  const payload = buildResultPayload(results, [], randomSlots) as {
    myLineup: Array<{ slot: number; name: string; isRandom?: boolean }>;
    enemyLineup: Array<{ slot: number; name: string; isRandom?: boolean }>;
    enemyHidden: boolean;
  };
  ok('我方槽 6（随机）置 isRandom', payload.myLineup[5]?.isRandom === true);
  ok('我方槽 1 非随机不置 isRandom', payload.myLineup[0]?.isRandom !== true);
  ok('敌方槽 2（随机）置 isRandom', payload.enemyLineup[1]?.isRandom === true);
  ok('敌方槽 3 非随机不置 isRandom', payload.enemyLineup[2]?.isRandom !== true);
  ok('未传探针时槽无 isRandom', (buildResultPayload(results, []) as { myLineup: Array<{ isRandom?: boolean }> }).myLineup[5]?.isRandom !== true);
  ok('识别名/置信度语义不受影响', payload.myLineup[0]?.name === '我方精灵1');

  // toCorrectedSlotInputs：随机槽清名 + 勾选过滤 + 空名保留
  const slots = toCorrectedSlotInputs(
    ['喷火龙', null, '水箭龟', '', '妙妙', '卡比兽'],
    [false, false, false, false, true, false],
    (i) => i !== 2, // 槽 3（下标 2）被用户取消勾选
  );
  ok('普通勾选槽保留名', slots[0].name === '喷火龙' && slots[0].isRandom === false);
  ok('随机槽强制清名 + isRandom=true', slots[4].name === '' && slots[4].isRandom === true);
  ok('未勾选槽清名（labels 侧跳过）', slots[2].name === '' && slots[2].isRandom === false);
  ok('空名槽保留空', slots[3].name === '' && slots[3].isRandom === false);
  ok('checked 缺省全保留', toCorrectedSlotInputs(['a', null], [false, true]).every((s) => s.name !== undefined));
}

// ── 3. fieldMisalignmentDetected（10B-6，对齐 Android probeFieldMisalignment） ──

function snapOf(
  myPets: Array<{ name: string; fainted: boolean }>,
  myCur: number,
  enemyPets: Array<{ name: string; fainted: boolean }>,
  enemyCur: number,
): BattleSnapshot {
  const side = (pets: Array<{ name: string; fainted: boolean }>, cur: number) => ({
    player_name: '', lives: pets.length, current_idx: cur,
    resonance_uses_left: 0, resonance_cooldown: 0, pos_mark: null, neg_mark: null,
    extra_pos_marks: [], extra_neg_marks: [], devotions: {},
    pets: pets.map((p) => ({
      instance_id: 0, name: p.name, types: [], level: 50, trait_name: null, nature_name: null,
      hp: p.fainted ? 0 : 100, max_hp: 100, energy: 0, energy_cap: 8, fainted: p.fainted,
      stats: { attack: 0, defense: 0, speed: 0, special_attack: 0, special_defense: 0 },
    })),
  });
  return {
    turn: 3, natural_round: 3, weather: 'none', weather_turns: 0,
    home_side_idx: 0, winner: null, finished: false,
    sides: [side(myPets, myCur), side(enemyPets, enemyCur)],
    log: [],
  };
}
function fieldOf(my: number | null, enemy: number | null): BattleFieldRecognitionResult {
  return {
    myActiveIdx: my, enemyActiveIdx: enemy, myPetName: null, enemyPetName: null,
    myHp: null, enemyHpPercent: null, myEnergy: null, enemyEnergy: null,
    mySkillNames: [], mySkillDamages: {}, bannerEvents: [], digitValues: {},
    isBannerFrame: false, sourceHash: null, scene: 'battle',
  };
}
const ROSTERS = { my: ['阿尔宙斯', '爆焰龟兽'], enemy: ['甲贺忍蛙', '卡比兽'] };

{
  ok('降级阈值对齐 Android（MISMATCH_DEGRADE_TURNS=2）', MISMATCH_DEGRADE_TURNS === 2);
  const snap = snapOf(
    [{ name: '阿尔宙斯', fainted: false }, { name: '爆焰龟兽', fainted: false }], 0,
    [{ name: '甲贺忍蛙', fainted: false }, { name: '卡比兽', fainted: false }], 0,
  );
  ok('双侧匹配不失配', fieldMisalignmentDetected(fieldOf(0, 0), snap, 0, ROSTERS) === false);
  ok('我方失配（识别 1 vs 引擎 0）', fieldMisalignmentDetected(fieldOf(1, 0), snap, 0, ROSTERS) === true);
  ok('敌方失配（识别 1 vs 引擎 0）', fieldMisalignmentDetected(fieldOf(0, 1), snap, 0, ROSTERS) === true);
  ok('识别缺拍（activeIdx=null）该侧跳过', fieldMisalignmentDetected(fieldOf(null, null), snap, 0, ROSTERS) === false);

  const faintSnap = snapOf(
    [{ name: '阿尔宙斯', fainted: true }, { name: '爆焰龟兽', fainted: false }], 0,
    [{ name: '甲贺忍蛙', fainted: false }, { name: '卡比兽', fainted: false }], 0,
  );
  ok('引擎 current 阵亡该侧跳过（强制换人期识别滞后不判）', fieldMisalignmentDetected(fieldOf(1, 0), faintSnap, 0, ROSTERS) === false);

  const alienSnap = snapOf(
    [{ name: '未知精灵', fainted: false }, { name: '爆焰龟兽', fainted: false }], 0,
    [{ name: '甲贺忍蛙', fainted: false }, { name: '卡比兽', fainted: false }], 0,
  );
  ok('引擎 current 名字反查失败该侧跳过', fieldMisalignmentDetected(fieldOf(0, 0), alienSnap, 0, ROSTERS) === false);
  ok('roster 缺省不可比', fieldMisalignmentDetected(fieldOf(1, 1), snap, 0, null) === false);
  ok('homeIdx 语义（引擎我方在侧 1）', (() => {
    const flipped = snapOf(
      [{ name: '甲贺忍蛙', fainted: false }, { name: '卡比兽', fainted: false }], 0,
      [{ name: '阿尔宙斯', fainted: false }, { name: '爆焰龟兽', fainted: false }], 0,
    );
    return fieldMisalignmentDetected(fieldOf(0, 0), flipped, 1, ROSTERS) === false
      && fieldMisalignmentDetected(fieldOf(1, 0), flipped, 1, ROSTERS) === true;
  })());
}

// ── 3a2. judgeFieldAlignment（P0-5 补强：「不可比 ≠ 一致」三态结论） ───────────

{
  const snap = snapOf(
    [{ name: '阿尔宙斯', fainted: false }, { name: '爆焰龟兽', fainted: false }], 0,
    [{ name: '甲贺忍蛙', fainted: false }, { name: '卡比兽', fainted: false }], 0,
  );
  const faintSnap2 = snapOf(
    [{ name: '阿尔宙斯', fainted: true }, { name: '爆焰龟兽', fainted: false }], 0,
    [{ name: '甲贺忍蛙', fainted: false }, { name: '卡比兽', fainted: false }], 0,
  );
  const alienSnap2 = snapOf(
    [{ name: '未知精灵', fainted: false }, { name: '爆焰龟兽', fainted: false }], 0,
    [{ name: '甲贺忍蛙', fainted: false }, { name: '卡比兽', fainted: false }], 0,
  );

  const okMatch = judgeFieldAlignment(fieldOf(0, 0), snap, 0, ROSTERS);
  ok('双侧匹配 → comparable=true / mismatched=false', okMatch.comparable === true && okMatch.mismatched === false);
  const bad = judgeFieldAlignment(fieldOf(1, 0), snap, 0, ROSTERS);
  ok('一侧失配 → comparable=true / mismatched=true', bad.comparable === true && bad.mismatched === true);

  const blind = judgeFieldAlignment(fieldOf(null, null), snap, 0, ROSTERS);
  ok('识别全缺拍 → comparable=false（不可比，非「一致」）', blind.comparable === false && blind.mismatched === false);
  const noRoster = judgeFieldAlignment(fieldOf(0, 0), snap, 0, null);
  ok('roster 缺省 → comparable=false', noRoster.comparable === false);
  const noName = judgeFieldAlignment(fieldOf(0, null), alienSnap2, 0, ROSTERS);
  ok('唯一可比侧名字反查失败 → comparable=false（防反查失败伪装成一致）', noName.comparable === false);

  const oneFaint = judgeFieldAlignment(fieldOf(1, 0), faintSnap2, 0, ROSTERS);
  ok('一侧阵亡跳过 + 另一侧匹配 → comparable=true（仍有一侧有证据）',
    oneFaint.comparable === true && oneFaint.mismatched === false);
  const allFaint = judgeFieldAlignment(fieldOf(1, null), faintSnap2, 0, ROSTERS);
  ok('两侧均不可比（阵亡 + 缺拍）→ comparable=false', allFaint.comparable === false);
  const faintPlusMismatch = judgeFieldAlignment(fieldOf(1, 1), faintSnap2, 0, ROSTERS);
  ok('一侧阵亡跳过 + 另一侧失配 → comparable=true / mismatched=true',
    faintPlusMismatch.comparable === true && faintPlusMismatch.mismatched === true);

  // 布尔薄适配器与三态结论等价（消费端/历史断言口径不漂移）
  ok('fieldMisalignmentDetected ≡ judgeFieldAlignment().mismatched',
    fieldMisalignmentDetected(fieldOf(1, 0), snap, 0, ROSTERS) === bad.mismatched
    && fieldMisalignmentDetected(fieldOf(null, null), snap, 0, ROSTERS) === blind.mismatched);
}

// ── 3b. nextMisalignProbe（P0-5 降级可同场回升；三态证据；纯 reducer 迁移） ──

{
  ok('回升阈值与降级阈值对称（MISMATCH_RECOVER_TURNS=2）', MISMATCH_RECOVER_TURNS === 2);
  const ZH = { streak: 0, recoverStreak: 0, degraded: false };
  const D = { streak: 0, recoverStreak: 0, degraded: true };

  // 未降级：匹配清零、失配累计到阈值即降级（且仅上报一次 degrade）
  const m1 = nextMisalignProbe(ZH, 'match');
  ok('未降级 + 匹配 → none / streak 归零', m1.action === 'none' && m1.state.streak === 0 && !m1.state.degraded);
  const d1 = nextMisalignProbe(ZH, 'mismatch');
  ok('失配第 1 回合 → 未降级（streak=1，action=none）', d1.action === 'none' && d1.state.streak === 1 && !d1.state.degraded);
  const d2 = nextMisalignProbe(d1.state, 'mismatch');
  ok('失配第 2 回合 → degrade', d2.action === 'degrade' && d2.state.degraded === true);
  const d3 = nextMisalignProbe(d2.state, 'mismatch');
  ok('降级态续失配 → 不重复上报 degrade（action=none，仍降级）', d3.action === 'none' && d3.state.degraded === true);

  // 降级态：连续匹配累计 recoverStreak，达阈值回升
  const r1 = nextMisalignProbe(D, 'match');
  ok('降级态匹配第 1 回合 → 维持降级（recoverStreak=1）', r1.action === 'none' && r1.state.degraded === true && r1.state.recoverStreak === 1);
  const r2 = nextMisalignProbe(r1.state, 'match');
  ok('降级态匹配第 2 回合 → recover（两侧连击归零）', r2.action === 'recover' && r2.state.degraded === false && r2.state.streak === 0 && r2.state.recoverStreak === 0);

  // 抗抖动：回升达阈值前一回合失配 → recoverStreak 归零、继续降级
  const jitter = nextMisalignProbe(r1.state, 'mismatch');
  ok('回升途中失配 → recoverStreak 归零且维持降级', jitter.action === 'none' && jitter.state.degraded === true && jitter.state.recoverStreak === 0);

  // 回升后单回合失配不即刻再降级（两侧连击已归零，需重新累计到阈值）
  const after = nextMisalignProbe(r2.state, 'mismatch');
  ok('回升后单回合失配 → 不再降级（需重新累计 2 回合）', after.action === 'none' && !after.state.degraded && after.state.streak === 1);

  // ★ 不可比（无证据）三态语义：「不可比 ≠ 一致」
  const nc = nextMisalignProbe(ZH, 'incomparable');
  ok('非降级态 + 不可比 → 与「一致」同效（清零 / 不降级）',
    nc.action === 'none' && nc.state.streak === 0 && !nc.state.degraded);
  const dc = nextMisalignProbe(D, 'incomparable');
  ok('降级态 + 不可比 → 原样保持（不推进回升、也不清零）',
    dc.action === 'none' && dc.state.degraded === true && dc.state.streak === 0 && dc.state.recoverStreak === 0);
  const dcKeep = nextMisalignProbe({ streak: 0, recoverStreak: 1, degraded: true }, 'incomparable');
  ok('降级态 + 不可比 → 已有 recoverStreak 不被推进（不因无证据凑够阈值）',
    dcKeep.action === 'none' && dcKeep.state.degraded === true && dcKeep.state.recoverStreak === 1);
  // 防「无证据假回升」：降级态下连续不可比（识别全盲 / 名字反查全失败）永不复位
  let blind = { streak: 0, recoverStreak: 0, degraded: true };
  for (let i = 0; i < 5; i += 1) {
    const step = nextMisalignProbe(blind, 'incomparable');
    blind = step.state;
    if (step.action !== 'none') break;
  }
  ok('识别全盲（连续 5 回合不可比）→ 永不复位降级（不假回升）',
    blind.degraded === true && blind.recoverStreak === 0);
  // 不可比中断回升链：match → incomparable（保持 recoverStreak=1，但不得单独凑成 recover）→ match 才回升
  const mix = nextMisalignProbe(nextMisalignProbe(D, 'match').state, 'incomparable');
  ok('回升链中夹不可比 → 不误判为 recover', mix.action === 'none' && mix.state.degraded === true);
  ok('回升链夹不可比后再一致 → 仍按有证据的一致累计到阈值回升',
    nextMisalignProbe(mix.state, 'match').action === 'recover');

  // 降级态下探针仍可被调用（调用点不再早退）：迁移是纯函数、无副作用
  const before = JSON.stringify(D);
  nextMisalignProbe(D, 'match');
  ok('nextMisalignProbe 纯函数（不改入参）', JSON.stringify(D) === before);

  // 证据枚举完备：三态输入均返回结构完整的迁移结果（无 undefined / 无未覆盖分支）
  const evidences: MisalignEvidence[] = ['match', 'mismatch', 'incomparable'];
  ok('三态证据均有确定迁移（action 合法、state 字段完整）',
    evidences.every((e) => {
      const step = nextMisalignProbe(ZH, e);
      return (step.action === 'none' || step.action === 'degrade' || step.action === 'recover')
        && Number.isFinite(step.state.streak)
        && Number.isFinite(step.state.recoverStreak)
        && typeof step.state.degraded === 'boolean';
    }));
}

// ── 3b-2. resolveMisalignEvidence（E-15 协议真值兜底；2026-09-21 已接线，ADR-014 AD-6） ──

{
  // 视觉有证据 ⇒ 以视觉为准（协议不覆盖；AD-6「协议不作推进主源」底线不破）
  ok('视觉匹配 + 协议失配 → 仍以视觉为准（协议不覆盖）',
    resolveMisalignEvidence('match', 'mismatch') === 'match');
  ok('视觉失配 + 协议匹配 → 仍以视觉为准（协议不覆盖）',
    resolveMisalignEvidence('mismatch', 'match') === 'mismatch');

  // 视觉不可比（本轮没即时读到）而协议读到 ⇒ 以协议真值为准，按协议正常推回合
  ok('视觉不可比 + 协议匹配 → 取协议真值（视觉没读到、协议读到 ⇒ 按协议推）',
    resolveMisalignEvidence('incomparable', 'match') === 'match');
  ok('视觉不可比 + 协议失配 → 取协议真值（协议读到失配照常判失配）',
    resolveMisalignEvidence('incomparable', 'mismatch') === 'mismatch');

  // 两来源均无证据 ⇒ 不可比（禁把无证据合成为一致）
  ok('视觉不可比 + 协议不可比 → incomparable（禁无证据合成一致）',
    resolveMisalignEvidence('incomparable', 'incomparable') === 'incomparable');
  ok('视觉不可比 + 协议通道未接线（null）→ incomparable（A.5 前行为 = 现状）',
    resolveMisalignEvidence('incomparable', null) === 'incomparable');

  // 端到端串接①：降级态 + 视觉全盲 + 协议连续一致 ⇒ 协议真值回升（同场可复位）
  let blindRecover = { streak: 0, recoverStreak: 0, degraded: true };
  let recoveredByProtocol = false;
  for (let i = 0; i < MISMATCH_RECOVER_TURNS; i += 1) {
    const step = nextMisalignProbe(blindRecover, resolveMisalignEvidence('incomparable', 'match'));
    blindRecover = step.state;
    recoveredByProtocol = step.action === 'recover';
  }
  ok('降级态 + 视觉全盲而协议连续一致 → 协议真值回升并复位降级',
    recoveredByProtocol === true && blindRecover.degraded === false);

  // 端到端串接②：未降级 + 视觉全盲 + 协议连续失配 ⇒ 协议真值触发降级
  let blindDegrade = { streak: 0, recoverStreak: 0, degraded: false };
  let degradedByProtocol = false;
  for (let i = 0; i < MISMATCH_DEGRADE_TURNS; i += 1) {
    const step = nextMisalignProbe(blindDegrade, resolveMisalignEvidence('incomparable', 'mismatch'));
    blindDegrade = step.state;
    if (step.action === 'degrade') degradedByProtocol = true;
  }
  ok('未降级 + 视觉全盲而协议连续失配 → 协议真值触发降级',
    degradedByProtocol === true && blindDegrade.degraded === true);

  // 端到端串接③：两源皆无证据（null / incomparable）时降级态保持——视觉全盲仍永不复位
  //（禁无证据复位；接线后调用点仅在协议 capture 缺席时产生该形态，行为与原「未接线」一致）
  let blindUnwired = { streak: 0, recoverStreak: 0, degraded: true };
  let unwiredAction = 'none';
  for (let i = 0; i < 5; i += 1) {
    const step = nextMisalignProbe(blindUnwired, resolveMisalignEvidence('incomparable', null));
    blindUnwired = step.state;
    unwiredAction = step.action;
  }
  ok('两源皆无证据（协议缺席）时视觉全盲仍永不复位（降级态保持）',
    unwiredAction === 'none' && blindUnwired.degraded === true && blindUnwired.recoverStreak === 0);
}

// ── 3b-2b. judgeProtocolAlignment（E-15 协议侧回合观测 → 单侧证据；2026-09-21 接线） ──

{
  const NOW = 1_000_000; // 任意「现在」（ms）
  /** 观测构造：3s 前（新鲜）/ 30s 前（陈旧，超 8s 新鲜窗）。tWallUsec 单位 µs。 */
  const fresh = (NOW - 3_000) * 1000;
  const stale = (NOW - 30_000) * 1000;
  const obs = (turnHint: number | null, tWallUsec: number | null, status = 'running') =>
    ({ turnHint, tWallUsec, status });

  ok('回合差 ±1 内且观测新鲜 → match（含引擎滞后/领先 1 回合的正常相位差）',
    judgeProtocolAlignment(obs(5, fresh), 5, NOW) === 'match'
      && judgeProtocolAlignment(obs(5, fresh), 6, NOW) === 'match'
      && judgeProtocolAlignment(obs(5, fresh), 4, NOW) === 'match');
  ok('回合差 ≥2（观测新鲜）→ mismatch（±1 容差越界）',
    judgeProtocolAlignment(obs(5, fresh), 7, NOW) === 'mismatch');
  ok('观测陈旧（>8s）即便回合差 ±1 内 → mismatch（取先到者：时间界先越出，防陈旧观测假一致）',
    judgeProtocolAlignment(obs(5, stale), 5, NOW) === 'mismatch');
  ok('capture 非 running（降级/空闲 = 协议缺席）→ incomparable（视觉主源不倒置）',
    judgeProtocolAlignment(obs(5, fresh, 'degraded'), 5, NOW) === 'incomparable'
      && judgeProtocolAlignment(obs(5, fresh, 'idle'), 5, NOW) === 'incomparable');
  ok('回合观测 / 帧钟 / 引擎回合缺任一 → incomparable（无证据，非失配）',
    judgeProtocolAlignment(obs(null, fresh), 5, NOW) === 'incomparable'
      && judgeProtocolAlignment(obs(5, null), 5, NOW) === 'incomparable'
      && judgeProtocolAlignment(obs(5, fresh), null, NOW) === 'incomparable');
  ok('容差常量锁定 = ±1 回合 / 8s（用户 2026-09-20 拍板，首次真机局再校准）',
    PROTOCOL_TURN_TOLERANCE === 1 && PROTOCOL_TIME_TOLERANCE_MS === 8_000);
}

// ── 3b-3. 线 B1：E-20 协议真值白名单注入 + E-19 可见性闸门（§8.3 判据 · 离线回放同口径） ──
// 夹具口径（规范 §二 B1-5）：直接驱动 B1 接缝 `applyProtocolFeed`（**无需 mock Tauri 事件层**——
// B2 未落地，接缝即注入面），并单测闸门叶子模块 `assistantTruthGate`。两者在打包器下均为真模块。

{
  /** 构造最小区域定义（`whitelistPartitionOf` 只读 `id`，其余字段仅为满足类型）。 */
  const regionOf = (id: string): RegionDefinition => ({
    id,
    name: id,
    description: '',
    scene: 'battle',
    ratio: { top_ratio: 0, left_ratio: 0, width_ratio: 0, height_ratio: 0, rotation: 0 },
  });

  // ① 白名单分区判据（§8.1-④：TS 区域 id 前缀集与 Rust 不同形，故自持合并前缀集）
  ok('分区：left_/right_ 头像 → 我方/敌方',
    whitelistPartitionOf(regionOf('left_pet_1_avatar')) === 'my'
    && whitelistPartitionOf(regionOf('right_pet_1_avatar')) === 'enemy');
  ok('分区：ally_/enemy_ 头像 → 我方/敌方',
    whitelistPartitionOf(regionOf('ally_pet_1_avatar')) === 'my'
    && whitelistPartitionOf(regionOf('enemy_pet_1_avatar')) === 'enemy');
  ok('分区：battle7_ally_/battle7_enemy_ → 我方/敌方（battle_7skills 场景白名单不静默失效）',
    whitelistPartitionOf(regionOf('battle7_ally_pet_1_avatar')) === 'my'
    && whitelistPartitionOf(regionOf('battle7_enemy_pet_1_avatar')) === 'enemy');
  ok('分区：my_ 前缀 → 我方；非头像区域 id → null（不分区 ⇒ 沿用全量匹配）',
    whitelistPartitionOf(regionOf('my_pet_1_avatar')) === 'my'
    && whitelistPartitionOf(regionOf('battle_turn_number')) === null
    && whitelistPartitionOf(regionOf('center_banner')) === null);
  ok('分区：大小写不敏感（区域 id 统一小写归一后判定）',
    whitelistPartitionOf(regionOf('LEFT_PET_1_AVATAR')) === 'my'
    && whitelistPartitionOf(regionOf('Battle7_Enemy_Pet_1_Avatar')) === 'enemy');

  // ② 接缝写入 / 读回（`null` = 本帧不注入；空数组 = 合法全量；畸形 JSON 降级为空且不静默）
  resetProtocolSeam();
  ok('接缝：会话起点未注入 ⇒ 双侧 null（= 全量匹配，行为 = 现状）',
    getRecognitionWhitelist().my === null && getRecognitionWhitelist().enemy === null);

  const feed = (over: Partial<ProtocolFeedPayload>): ProtocolFeedPayload => ({
    kind: 'lineup_whitelist',
    myWhitelistJson: null,
    enemyWhitelistJson: null,
    tWallUsec: 1_700_000_000_000_000,
    turnHint: null,
    ...over,
  });

  applyProtocolFeed(feed({
    myWhitelistJson: JSON.stringify([['雷光骑士', '圣光'], ['盘根木', '']]),
    enemyWhitelistJson: '[]',
    turnHint: 5,
  }));
  ok('接缝：注入后读回我方白名单（保序，含主形态 form="" 条目）',
    JSON.stringify(getRecognitionWhitelist().my) === JSON.stringify([['雷光骑士', '圣光'], ['盘根木', '']]));
  ok('接缝：敌方空数组合法（= 全量匹配，非「不可得」）',
    getRecognitionWhitelist().enemy?.length === 0);
  ok('接缝：turnHint 逐帧取回（协议侧回合号提示）', getProtocolSnapshot().turnHint === 5);

  // `null` = 本帧不注入 ⇒ 维持既有名单（不可得 ≠ 空，L1-019 禁近似兜底）
  applyProtocolFeed(feed({ turnHint: 6 }));
  ok('接缝：本帧白名单 null ⇒ 不注入、维持既有名单（不可得 ≠ 空数组）',
    JSON.stringify(getRecognitionWhitelist().my) === JSON.stringify([['雷光骑士', '圣光'], ['盘根木', '']])
    && getRecognitionWhitelist().enemy?.length === 0
    && getProtocolSnapshot().turnHint === 6);

  // 畸形 JSON / 非数组 / 条目形态不符 ⇒ 降级为空（= 全量匹配的合法语义），不抛错、不静默吞
  applyProtocolFeed(feed({ myWhitelistJson: 'not-json' }));
  ok('接缝：JSON 语法错 ⇒ 降级为空数组（不抛错；按不注入处理并埋点）',
    getRecognitionWhitelist().my?.length === 0);
  applyProtocolFeed(feed({ myWhitelistJson: '{"a":1}' }));
  ok('接缝：JSON 非数组 ⇒ 降级为空数组', getRecognitionWhitelist().my?.length === 0);
  applyProtocolFeed(feed({
    myWhitelistJson: '[["雷光骑士","圣光"],["缺形态"],["盘根木",""],["多","项","余"]]',
  }));
  ok('接缝：条目非 [string,string] 逐条过滤（保留合法项，保序）',
    JSON.stringify(getRecognitionWhitelist().my) === JSON.stringify([['雷光骑士', '圣光'], ['盘根木', '']]));

  // 会话边界清空（禁跨局缓存）
  resetProtocolSeam();
  ok('接缝：会话边界清空 ⇒ 双侧回 null、turnHint 复位（禁跨局缓存）',
    getRecognitionWhitelist().my === null && getRecognitionWhitelist().enemy === null
    && getProtocolSnapshot().turnHint === null && getProtocolSnapshot().status === 'idle');

  // ③ 可见性闸门（§8.3 判据 1 + 2；宽进严出 —— 三条任一成立即放行）
  const BLOCKED: TruthVisibilitySnapshot = { isBannerFrame: false, frameIsStatic: true, sceneStableBattle: false };
  const MOVING: TruthVisibilitySnapshot = { isBannerFrame: false, frameIsStatic: false, sceneStableBattle: false };
  ok('闸门：横幅解析成功 ⇒ 放行（槽位级可见信号①；即便画面静态）',
    shouldReleaseTruthToPanel({ isBannerFrame: true, frameIsStatic: true, sceneStableBattle: false }) === true);
  ok('闸门：画面在动（非静态跳变期）⇒ 放行（槽位级可见信号②；识别点按构造恒真）',
    shouldReleaseTruthToPanel(MOVING) === true);
  ok('闸门：场景投票稳定为战斗 ⇒ 放行（对局级可见信号；即便横幅未解析）',
    shouldReleaseTruthToPanel({ isBannerFrame: false, frameIsStatic: true, sceneStableBattle: true }) === true);
  ok('闸门：横幅未解析 + 画面静态 + 场景未稳定 ⇒ 拦截（唯一拦截组合，宽进严出）',
    shouldReleaseTruthToPanel(BLOCKED) === false);

  // 拦截 ⇒ 入 FIFO 缓存「不丢弃」（§8.3-3）；放行 ⇒ 立即落板（不入缓存）
  resetTruthGate();
  const truthA: PendingTruth = { key: 'turn_hint:1', json: '{"turn":1}' };
  const truthB: PendingTruth = { key: 'slot_name:my:3', json: '{"name":"雷光骑士"}' };
  ok('闸门：拦截时 requestTruthRelease 返回 false（不落板）',
    requestTruthRelease(truthA, BLOCKED) === false);
  ok('闸门：被拦截真值入缓存而非丢弃（pendingTruthCount 递增）', pendingTruthCount() === 1);
  requestTruthRelease(truthB, BLOCKED);
  ok('闸门：连续拦截 ⇒ 缓存累积（FIFO 保序）', pendingTruthCount() === 2);
  ok('闸门：拦截态 drain 返回空（继续缓存，不提前落板）',
    drainReleasableTruths(BLOCKED).length === 0 && pendingTruthCount() === 2);
  ok('闸门：放行时 requestTruthRelease 返回 true（调用方立即落板、不入缓存）',
    requestTruthRelease({ key: 'turn_hint:2', json: '{"turn":2}' }, MOVING) === true
    && pendingTruthCount() === 2);
  const drained = drainReleasableTruths(MOVING);
  ok('闸门：可见信号到达 ⇒ 按序（FIFO）取出全部待落板真值',
    drained.map((t) => t.key).join(',') === 'turn_hint:1,slot_name:my:3');
  ok('闸门：取出即视为已落板（缓存清空，无遗留丢弃）', pendingTruthCount() === 0);
  resetTruthGate();
  ok('闸门：新对局边界复位 ⇒ 缓存清空（禁跨局补落板）', pendingTruthCount() === 0);

  // ④ B1-4 溯源（D-06 混源收敛）：契约取数 + 冒烟可触达产出面恒带字段（**仅标注**，不改显示值选择）。
  // 引擎全量 DTO（assistantBattleMirror）在本 harness 为桩（wasm 缺席），不可触达 ⇒
  // 其缺省溯源由契约常量（DEFAULT_TRUTH_TRACE，上方断言钉住取值）+ tsc 类型面保障。
  resetProtocolSeam();
  ok('溯源：缺省契约 = false / \'vision\'（未接 B2 即恒此值，面板与现状无差异）',
    DEFAULT_TRUTH_TRACE.truth_used === false && DEFAULT_TRUTH_TRACE.display_source === 'vision'
    && visionChainTruthTrace().truth_used === false
    && visionChainTruthTrace().display_source === 'vision');

  const flatBefore = JSON.parse(fieldToBattleStateJson(fieldOf(0, 0))) as Record<string, unknown>;
  const lineupBefore = buildResultPayload([], []);
  ok('溯源：未注入 ⇒ 扁平识别载荷带缺省溯源（视觉单源）',
    flatBefore.truth_used === false && flatBefore.display_source === 'vision');
  ok('溯源：未注入 ⇒ 首发阵容载荷带缺省溯源（视觉单源）',
    lineupBefore.truth_used === false && lineupBefore.display_source === 'vision');

  applyProtocolFeed(feed({ myWhitelistJson: '[]' }));
  // F-67 语义（2026-10 视觉标签根治）：有白名单时 display_source = 'protocol'
  // （协议=基线无需自我声明；旧 'vision+protocol' 已废弃，断言原滞后于此变更）。
  ok('溯源：注入白名单（空数组合法 = 全量）⇒ 视觉链标 truth_used / \'protocol\'',
    visionChainTruthTrace().truth_used === true
    && visionChainTruthTrace().display_source === 'protocol');
  const flatAfter = JSON.parse(fieldToBattleStateJson(fieldOf(0, 0))) as Record<string, unknown>;
  ok('溯源：注入后扁平识别载荷溯源随链更新（显示值不变，仅标注）',
    flatAfter.truth_used === true && flatAfter.display_source === 'protocol'
    && flatAfter.phase === 'battle');

  resetProtocolSeam();
  ok('溯源：会话边界清空 ⇒ 视觉链溯源回落缺省（禁跨局残留）',
    visionChainTruthTrace().truth_used === false && visionChainTruthTrace().display_source === 'vision');
}

// ── 3c. 头像匹配可信度门禁（P0-2；matchAvatar 判定单源） ──────────────────────
// 2026-09-18 语义修订：门禁不再「拒名」，而是把低置信最佳猜测降级为**猜测名**
// （写 `bestCandidateName`，不写 `matchedName` / `matchedForm`）；`matchedName` 退化为
// 「可信名」标记，仅供对准确性敏感的消费点（训练样本标签）使用。

{
  ok('门禁阈值 = 消费端低置信角标同源值 0.75', AVATAR_MATCH_MIN_CONFIDENCE === 0.75);
  ok('门禁距离上界 = 16（0.75 ↔ 16/64）', AVATAR_MATCH_MAX_DISTANCE === 16);
  ok('边界：距离 16 → 置信 0.75，恰好通过门禁作可信名',
    distanceToConfidence(16) === AVATAR_MATCH_MIN_CONFIDENCE && avatarMatchTrusted(distanceToConfidence(16)) === true);
  ok('边界：距离 17 → 置信 0.734，低于门禁（仅作猜测名）',
    avatarMatchTrusted(distanceToConfidence(17)) === false);
  ok('边界：置信恰等阈值 0.75 → 作可信名', avatarMatchTrusted(0.75) === true);
  ok('边界：置信 0.74 → 未达可信名（不写 matchedName / matchedForm，仅 bestCandidateName 作猜测名）',
    avatarMatchTrusted(0.74) === false);
  ok('置信 0 → 未达可信名（无匹配兜底不虚标为「最佳猜测」）', avatarMatchTrusted(0) === false);
  ok('高置信 0.95 → 作可信名透传（既有路径不受门禁影响）', avatarMatchTrusted(0.95) === true);
  ok('拒名阈值与距离上界严格互逆（无浮点缝）',
    avatarMatchTrusted(distanceToConfidence(AVATAR_MATCH_MAX_DISTANCE))
    && !avatarMatchTrusted(distanceToConfidence(AVATAR_MATCH_MAX_DISTANCE + 1)));

  // formatDisplayText 两档展示（低置信猜测带问号与置信度，避免与可信槽混淆）
  const lowAvatar: RecognitionPreviewResult = {
    regionId: 'left_pet_1_avatar',
    regionName: 'left_pet_1_avatar',
    type: 'avatar',
    confidence: 0.58,
    success: false,
    bestCandidateName: '雷光骑士（圣光）',
    errorMessage: '低置信猜测（距离 27，置信 0.58 < 0.75）：雷光骑士（圣光）',
    suggestions: [],
    confidenceSource: 'headBig',
  };
  ok('低置信猜测 → 「? 名字 [兜底 n%]」（带问号与置信度，与可信槽区分）',
    formatDisplayText(lowAvatar) === '? 雷光骑士（圣光） [兜底 58%]');
  const trustedFallback: RecognitionPreviewResult = { ...lowAvatar, confidence: 0.9 };
  ok('达门禁但 success=false → 「✗ 兜底: 名字」（未命中，仅参照）',
    formatDisplayText(trustedFallback) === '✗ 兜底: 雷光骑士（圣光）');
  const noGuess: RecognitionPreviewResult = { ...lowAvatar };
  delete noGuess.bestCandidateName;
  ok('无猜测 → 落 errorMessage 诊断分支（禁静默）',
    formatDisplayText(noGuess).startsWith('✗ '));
}

// ── 3d. sceneDetector 结算判据对齐 Rust 核心（2026-09-18 单条件化 · 「球中途自退」回归防护） ──
// 背景：桌面原判据「winner_player_name 非空 + 有对局上下文 ⇒ battle_result」与 Rust 核心分叉。
// Rust 已同因弃用该判据（core/battle-ai/src/image_recognition/scene_detector.rs：该区域对局中
// 被顶部对局 UI 文本污染，实测首发读出 ooor、对战帧读出 #0）。旧判据的失效链：对战帧双方精灵名
// OCR 漏检（动画/遮挡）时，winner 污染文本把该帧截胡成 battle_result ⇒ recognizeResultFrame ⇒
// settleBattle ⇒ running=false / poller.stop() ⇒ 球中途自退（用户实测症状）。
// 2026-09-18 用户裁定**单条件化**：中转判据 `battle_result_aux_2`「我方战况」标题**不可靠**
// （游戏有时并不显示该元素）⇒ 退出判定；**唯一判据 = `battle_result_aux_1` 感叹号图标**
// （颜色采样，Tauri `sample_region_color`，算法与 Android `matchAux1Icon` 逐条同源），
// 且必须在对局上下文内采信（暖色图形可能被暖色动画误触发）。
// 本节以 stub 掉的 invoke('ocr_region' / 'sample_region_color') 回放，固化新判据 + 次序 + 门禁 + 安全失效。

{
  const NAT_W = 1920;
  const NAT_H = 1200;
  const mk = (id: string, scene: RegionScene, left: number): RegionDefinition => ({
    id, name: id, description: '', scene,
    ratio: { left_ratio: left, top_ratio: 0.2, width_ratio: 0.05, height_ratio: 0.04, rotation: 0 },
  });
  /** 结算图标区（唯一判据，颜色采样通道）。 */
  const AUX1_ID = 'battle_result_aux_1';
  // 每键 left 唯一（步长 0.05）⇒ ocr_region 只传 rect，按 rect 键回放不会互相覆盖。
  // `battle_result_aux_2` 保留在清单中（标定资产仍采集该键），用于断言它**不再触发**结算。
  const regions: RegionDefinition[] = [
    mk('start_lineup_confirme', 'lineup_selection', 0.02),
    mk('ally_pet_name', 'battle', 0.1),
    mk('enemy_pet_name', 'battle', 0.15),
    mk('battle7_skill_5_name', 'battle_7skills', 0.2),
    mk('skill_1_name', 'battle', 0.25),
    mk('battle7_skill_1_name', 'battle_7skills', 0.3),
    mk(AUX1_ID, 'battle_result', 0.35),
    mk('battle_result_aux_2', 'battle_result', 0.4),
    mk('winner_player_name', 'battle_result', 0.45),
    mk('left_player_name', 'lineup_selection', 0.5),
    mk('right_player_name', 'lineup_selection', 0.55),
  ];
  const nonZero = (r: RegionDefinition): RegionDefinition => ({
    ...r, ratio: { left_ratio: 0, top_ratio: 0, width_ratio: 0, height_ratio: 0, rotation: 0 },
  });
  /** 本帧 aux_1 图标采样是否命中（与 OCR 文本同帧回放；默认 false）。 */
  let aux1Hit = false;
  /** 本帧 `sample_region_color` 实际发起次数（门禁断言：hasBattleContext=false 时连采样都不该发起）。 */
  let colorSampleCalls = 0;
  /** 回放本帧：各区域 OCR 文本（未列出的区域返回 '' ⇒ probe 视同无信号）+ aux_1 图标采样结果。 */
  const frame = (texts: Record<string, string>, hit = false): void => {
    aux1Hit = hit;
    colorSampleCalls = 0;
    const byRect = new Map<string, string>();
    for (const [id, text] of Object.entries(texts)) {
      const region = regions.find((r) => r.id === id) as RegionDefinition;
      const rc = regionAbsRect(region, NAT_W, NAT_H);
      byRect.set(`${rc.x},${rc.y},${rc.width},${rc.height}`, JSON.stringify({ blocks: [{ text }], count: 1 }));
    }
    setInvokeHandler((cmd: string, args: unknown) => {
      if (cmd === 'sample_region_color') {
        colorSampleCalls += 1;
        return { hit: aux1Hit, ratio: aux1Hit ? 0.08 : 0.002, avg: [40, 40, 40], maxSat: aux1Hit ? 200 : 20, sampled: 720 };
      }
      if (cmd !== 'ocr_region') return '';
      const a = args as { x: number; y: number; width: number; height: number };
      return byRect.get(`${a.x},${a.y},${a.width},${a.height}`) ?? '';
    });
  };
  const detect = (hasBattleContext?: boolean, regionList: RegionDefinition[] = regions) =>
    detectScene({ screenshotPath: 'frame.png', regions: regionList, natW: NAT_W, natH: NAT_H, hasBattleContext });

  // ★ 回归防护核心：对战帧精灵名漏检 + winner 区被顶部对局 UI 文本污染 + 图标未命中
  //   → 不得判结算（旧判据在此把帧截胡成 battle_result ⇒ 球中途自退）。
  frame({ winner_player_name: '#0' });
  const polluted = await detect(true);
  ok('对战帧 winner 污染（#0）且图标未命中 → 不判 battle_result（球不再中途自退）',
    polluted.scene === 'unknown');
  ok('图标未命中时不额外探 winner（污染文本不进 texts，链路不误判结算胜负）',
    polluted.texts.winner_player_name === undefined);

  // ★ 单条件化核心：旧判据 `battle_result_aux_2`「我方战况」命中**不再**触发结算
  //   （用户实测该元素游戏有时并不显示 ⇒ 不可靠，已退出判定）。
  frame({ battle_result_aux_2: '我方战况', winner_player_name: '洛奕·小北' });
  ok('旧判据 aux_2「我方战况」命中但图标未命中 → 不判结算（判据已单条件化）',
    (await detect(true)).scene === 'unknown');

  // 结算帧：aux_1 感叹号图标命中 → battle_result，且补探 winner 供胜负匹配
  frame({ winner_player_name: '洛奕·小北' }, true);
  const result = await detect(true);
  ok('aux_1 感叹号图标命中 → battle_result', result.scene === 'battle_result');
  ok('结算帧补探 winner 入 texts（胜负匹配数据源保留）', result.texts.winner_player_name === '洛奕·小北');
  ok('图标命中路径不探 aux_2（旧判据彻底退出探针链）',
    result.texts.battle_result_aux_2 === undefined);

  // 判据次序固化：⓪ 首发锚点 > ③ 结算；① 双方精灵名 > ③ 结算
  frame({ start_lineup_confirme: '确认首发' }, true);
  ok('首发锚点优先于结算（同帧命中锚点 → lineup_selection）', (await detect(true)).scene === 'lineup_selection');
  frame({ ally_pet_name: '阿尔宙斯', enemy_pet_name: '甲贺忍蛙' }, true);
  ok('双方精灵名（判据①）优先于结算（对战帧不被结算判据截胡）', (await detect(true)).scene === 'battle');

  // ★ 批1 VS 出场页鉴别（2026-09-22 场景误报根治）：VS 页（蓝橙对角分割、双方立绘+玩家名）
  //   上首发锚点区域被 OCR 误读出「首发」⇒ 旧口径判 lineup_selection ⇒ 自动链在 VS 演出期
  //   弹首发面板（12 槽头像全低置信误猜）。鉴别 = 左右大块（各 35% 宽 × 中带 50% 高）**强**
  //   蓝橙分离（B−R≥90 / R−B≥130，取证 full_786.png 实测 (26,131,169)/(193,91,14)）。
  //   ⚠️ 真首发页本身左右也是**弱**蓝橙对分（starter_800.png 同位 (73,115,121)/(165,100,53)，
  //   B−R 49 / R−B 111）——阈值按分离**强度**设，本节固化「强分离误杀真首发」负样本防护。
  const VS_SAMPLED = { hit: false, ratio: 0, maxSat: 30, sampled: 720 };
  /** 回放 VS 块颜色（x=0 左块 / x=1248 右块；其余 rect 走 aux_1 样式响应）。 */
  const vsFrame = (leftAvg: [number, number, number], rightAvg: [number, number, number], texts: Record<string, string> = { start_lineup_confirme: '确认首发' }): void => {
    colorSampleCalls = 0;
    const byRect = new Map<string, string>();
    for (const [id, text] of Object.entries(texts)) {
      const region = regions.find((r) => r.id === id) as RegionDefinition;
      const rc = regionAbsRect(region, NAT_W, NAT_H);
      byRect.set(`${rc.x},${rc.y},${rc.width},${rc.height}`, JSON.stringify({ blocks: [{ text }], count: 1 }));
    }
    setInvokeHandler((cmd: string, args: unknown) => {
      if (cmd === 'sample_region_color') {
        colorSampleCalls += 1;
        const a = args as { x: number };
        if (a.x === 0) return { ...VS_SAMPLED, avg: leftAvg };
        if (a.x === 1248) return { ...VS_SAMPLED, avg: rightAvg };
        return { hit: false, ratio: 0.002, avg: [40, 40, 40], maxSat: 20, sampled: 720 };
      }
      if (cmd !== 'ocr_region') return '';
      const a = args as { x: number; y: number; width: number; height: number };
      return byRect.get(`${a.x},${a.y},${a.width},${a.height}`) ?? '';
    });
  };

  vsFrame([26, 131, 169], [193, 91, 14]); // full_786.png VS 页实测均色
  ok('VS 页（强蓝橙对分 + 锚点误读「首发」）→ vs_intro，不判 lineup_selection（演出期不弹首发面板）',
    (await detect(true)).scene === 'vs_intro');
  vsFrame([193, 91, 14], [26, 131, 169]); // 镜像方向（橙左蓝右）
  ok('VS 页镜像方向（橙左蓝右）同判 vs_intro（对角分割方向不敏感）',
    (await detect(true)).scene === 'vs_intro');
  vsFrame([73, 115, 121], [165, 100, 53]); // starter_800.png 真首发页实测均色（弱分离）
  ok('真首发页（弱蓝橙对分 + 锚点命中）→ 仍判 lineup_selection（阈值按分离强度，不误杀真首发）',
    (await detect(true)).scene === 'lineup_selection');
  {
    // VS 块采样失效防护：OCR 锚点命中但 sample_region_color 全 sampled=0
    // ⇒ isVsIntroFrame 安全失效 false ⇒ 回锚点判定 lineup_selection（采样失败不得卡死首发流程）。
    // 注：全区域同文本无碍——首发锚点 ⓪ 最先判定即返回，①②③ 判据不执行。
    setInvokeHandler((cmd: string) => {
      if (cmd === 'sample_region_color') return { hit: false, ratio: 0, avg: [0, 0, 0], maxSat: 0, sampled: 0 };
      if (cmd !== 'ocr_region') return '';
      return JSON.stringify({ blocks: [{ text: '确认首发' }], count: 1 });
    });
    ok('VS 块采样失效（sampled=0）→ 安全失效回锚点判定（不因采样失败卡死首发流程）',
      (await detect(true, regions)).scene === 'lineup_selection');
  }

  // 对局上下文门禁：false ⇒ 连颜色采样都不发起（暖色动画误触发的唯一防线）
  frame({}, true);
  ok('hasBattleContext=false → 结算采样不发（状态机不因非对局帧改判结算）',
    (await detect(false)).scene === 'unknown');
  ok('hasBattleContext=false 时 sample_region_color 零调用（连采样都不发起）',
    colorSampleCalls === 0);
  ok('省略 hasBattleContext（手动单帧扫描）→ 仍采信结算（手动链路语义不变）',
    (await detect()).scene === 'battle_result');

  // 区域缺失 / 零面积占位 / 采样失败 / 采样区空 → 安全失效（未标定档无信号 → unknown，不假阳性）
  ok('结算图标区缺失 → 不判结算',
    (await detect(true, regions.filter((r) => r.id !== AUX1_ID))).scene === 'unknown');
  ok('结算图标区零面积占位 → 安全失效（不发起无意义采样、不判结算）',
    (await detect(true, regions.map((r) => (r.id === AUX1_ID ? nonZero(r) : r)))).scene === 'unknown');
  setInvokeHandler((cmd: string) => {
    if (cmd === 'sample_region_color') throw new Error('打开截图失败');
    return '';
  });
  ok('颜色采样失败（命令异常）→ 安全失效，不误触 settleBattle',
    (await detect(true)).scene === 'unknown');
  setInvokeHandler((cmd: string) => (cmd === 'sample_region_color'
    ? { hit: false, ratio: 0, avg: [0, 0, 0], maxSat: 0, sampled: 0 }
    : ''));
  ok('采样区越界/空（sampled=0）→ 安全失效',
    (await detect(true)).scene === 'unknown');

  // ★ 2026-09-18 回归防护核心：全无信号必须回 `unknown`，**禁止回退 lineup_selection**
  //   （对齐 Rust `SceneType::Unknown`）。旧口径回退首发 ⇒ 任一对局过渡帧被判首发，
  //   三连帧经 SceneVoter 凑阈值 → 自动链反复推首发面板且 12 槽全为低置信误猜（用户实测）。
  frame({});
  const blank = await detect(true);
  ok('全无信号 → unknown（禁止回退首发；防对局过渡帧被凑票成首发）',
    blank.scene === 'unknown');
  ok('unknown 不带首发置信度语义（confidence=0，防消费方按 0.6 当「疑似首发」采信）',
    blank.confidence === 0);

  setInvokeHandler(null);
}

// ── 4. 标定资产回放（10B-1：真实 regions_*.json 解析 + 结算区几何回放 + PC 档挂账事实固化） ──

{
  const configDir = join(process.cwd(), '..', '..', '..', '..', 'assets', 'config');
  ok('CALIB_FILES 注册 14 档（PC×12 + mobile×2；2026-10-13 新增 1920x1080 / 3840x2160 用户标定档）',
    CALIB_FILES.length === 14
    && CALIB_FILES.filter((f) => f.family.startsWith('pc')).length === 12
    && CALIB_FILES.filter((f) => f.family.startsWith('mobile')).length === 2);
  ok('全部注册档位文件在盘',
    CALIB_FILES.every((f) => existsSync(join(configDir, f.file))));

  // mobile_2_33（2670x1200）：结算区已标定，winner 几何与真实结算帧（result.jpg）实测吻合
  const m33 = parseConfig(readFileSync(join(configDir, 'regions_mobile_2_33(2670x1200).json'), 'utf-8'));
  const m33Result = Object.entries(m33.regions).filter(([, r]) => r.scene === 'battle_result');
  // 2026-10-13 起不锁区域数（同步所有规格并集允许新增，如实测 Exit 键）：锁语义键存在性。
  ok('mobile_2_33 battle_result 语义键齐（winner+aux1+aux2；并集允许新增）',
    m33Result.length >= 3
    && m33.regions.winner_player_name != null
    && m33.regions.battle_result_aux_1 != null
    && m33.regions.battle_result_aux_2 != null);
  const winner = m33.regions.winner_player_name;
  const winnerRect = regionAbsRect({ id: 'winner_player_name', name: '', description: '', scene: 'battle_result', ratio: winner.ratio }, 2670, 1200);
  ok('winner 区几何回放 = result.jpg 实测框（2225,150,259,56）',
    winnerRect.x === 2225 && winnerRect.y === 150 && winnerRect.width === 259 && winnerRect.height === 56);
  ok('mobile_2_33 首发双方玩家名区已标定',
    m33.regions.left_player_name?.scene === 'lineup_selection'
    && m33.regions.right_player_name?.scene === 'lineup_selection');

  // PC 10 档标定资产基线（10B-1 → t2 播种 → 2026-09-17 用户标定 1920x1200 并全档收敛）。
  //  - 标定档 1.60(1920x1200)：105 键、零面积残留 0；36 处「待标定（PC 档新增占位…）」desc
  //    收敛为「已标定（1920x1200，2026-09-17）」（原占位键四 ratio 皆 0 → 已转真实坐标）。
  //  - 其余 9 档：坐标继承 1920 档（同族 1.60 两档比例精确 / 异族 7 档近似，待拖拽校正），
  //    零面积残留 0 —— 面积归零会使下游 short-circuit（sceneDetector.probe /
  //    randomSlotEvidence / battleFieldRecognition / native_ocr 均按 w/h>0 门控）。
  //  - 2026-09-17 新增 left/right_player_rank_indicator（用户标定「段位标识」，与既有
  //    left/right_player_rank「游戏内分数」非同一元素）：PC 10 档继承真实坐标；
  //    battle_regions.json + mobile 2 档仅补 2 个零面积占位（键存在比键缺失安全：
  //    tools/protocol/turn_align.py:473-484 无零面积守卫且对未标定 id 抛 TurnAlignError）。
  // 债务登记见 docs/数据债台账.md DBT-REGION-001）
  const pcFiles = CALIB_FILES.filter((f) => f.family.startsWith('pc'));
  const DESC_PLACEHOLDER = '待标定（PC 档新增占位，语义对齐 mobile 档）';
  const DESC_CALIBRATED = '已标定（1920x1200，2026-09-17）';
  const DESC_INHERIT_PREFIX = '继承自 1920x1200';
  const DESC_INHERIT_TAG = {
    same: '同族 1.60，比例精确',
    alien: '异族比例近似，待拖拽校正',
  };
  // 同族 1.60 两档与 1920 档宽高比完全相同 ⇒ 比例复制精确；其余族为近似。
  const SAME_FAMILY_FILES = ['regions_pc_1_60(1680x1050).json', 'regions_pc_1_60(2560x1600).json'];
  // 用户 2026-09-16 裁定仅标定该档；2026-09-17 标定完成，其占位键已全转真实坐标。
  const CALIBRATED_FILE = 'regions_pc_1_60(1920x1200).json';
  const RANK_INDICATOR_KEYS = ['left_player_rank_indicator', 'right_player_rank_indicator'] as const;

  const isZeroArea = (r: { ratio: { top_ratio: number; left_ratio: number; width_ratio: number; height_ratio: number } }): boolean =>
    r.ratio.top_ratio === 0
    && r.ratio.left_ratio === 0
    && r.ratio.width_ratio === 0
    && r.ratio.height_ratio === 0;

  const pcStates = pcFiles.map((f) => {
    const cfg = parseConfig(readFileSync(join(configDir, f.file), 'utf-8'));
    const regions = Object.values(cfg.regions);
    const inherited = regions
      .map((r) => r.description)
      .filter((d) => d.startsWith(DESC_INHERIT_PREFIX));
    const sameFamily = SAME_FAMILY_FILES.includes(f.file);
    return {
      file: f.file,
      keyCount: Object.keys(cfg.regions).length,
      // 键集指纹（排序拼接）：全档一致 = 「同步所有规格」并集收敛不变量
      keySetStr: Object.keys(cfg.regions).sort().join(','),
      // 全档零面积键数（标定 + 继承后应恒为 0）
      zeroAreaCount: regions.filter(isZeroArea).length,
      // 未收敛残留：标定档收敛后应为 0
      placeholderCount: regions.filter((r) => r.description === DESC_PLACEHOLDER).length,
      // 标定档专属：36 处占位 desc 收敛计数
      calibratedCount: regions.filter((r) => r.description === DESC_CALIBRATED).length,
      // 继承键 = 44 语义 + 2 叠层（desc 带长尾说明）+ 2 段位指示器 = 48
      inheritedCount: inherited.length,
      // 继承 desc 的族别标注：同族档标「比例精确」，异族档标「近似待拖拽校正」
      inheritedTagged: inherited.every((d) => d.includes(sameFamily ? DESC_INHERIT_TAG.same : DESC_INHERIT_TAG.alien)),
      // 段位指示器键已随档落地且为非零真实坐标（非占位）。标定档为本人标定（desc=标定新增 /
      // 水平镜像复制自 …），其余 9 档 desc 由 inheritedCount 断言覆盖，故此处只校验几何。
      rankIndicatorOk: RANK_INDICATOR_KEYS.every((k) => {
        const r = cfg.regions[k];
        return r != null && r.scene === 'lineup_selection'
          && r.ratio.width_ratio > 0 && r.ratio.height_ratio > 0;
      }),
      // 结算 / 首发玩家名语义键已存在
      hasWinner: cfg.regions.winner_player_name != null,
      hasPlayerNames: cfg.regions.left_player_name != null && cfg.regions.right_player_name != null,
    };
  });
  const pcPending = pcStates.filter((s) => s.file !== CALIBRATED_FILE);
  const pcCalibrated = pcStates.filter((s) => s.file === CALIBRATED_FILE);
  // 2026-10-13 基线改「不变量式」：同步所有规格（全档并集）+ 用户持续标定使键数成为
  // 移动标靶（109→119→144 三次漂移实证）；锁不变量不锁数量——键集一致 / 语义键存在 /
  // 零面积与占位残留 0 / 继承 desc 凡存在必带正确族别标注。历史数值见 git（109 键 / 48 继承）。
  ok('PC 10 档键集完全一致（同步所有规格并集收敛不变量）',
    new Set(pcStates.map((s) => s.keySetStr)).size === 1);
  ok('PC 标定档 1.60(1920x1200)：零面积/占位残留 0、desc 收敛 ≥36、语义键齐',
    pcCalibrated.length === 1 && pcCalibrated.every((s) =>
      s.zeroAreaCount === 0 && s.placeholderCount === 0
      && s.calibratedCount >= 36 && s.hasWinner && s.hasPlayerNames));
  ok('PC 其余档：零面积/占位残留 0、继承 desc 族别标注正确（凡存在必正确）',
    pcPending.length === pcStates.length - 1 && pcPending.every((s) =>
      s.zeroAreaCount === 0 && s.placeholderCount === 0 && s.inheritedTagged
      && s.hasWinner && s.hasPlayerNames));
  ok('新增 left/right_player_rank_indicator：PC 10 档均为非零真实坐标（未被零面积占位掩盖）',
    pcStates.every((s) => s.rankIndicatorOk));

  // battle_regions.json（非任何分辨率默认档，标定页需手输文件名 ⇒ 不铺坐标）+ mobile 2 档：
  // 仅补 2 个零面积占位，既有键零改动（ADR-017 平台家族隔离：mobile 不得由 PC 比例换算）。
  const zeroOnlyStates = [
    'battle_regions.json',
    'regions_mobile_2_17(2340x1080).json',
    'regions_mobile_2_33(2670x1200).json',
  ].map((file) => {
    const cfg = parseConfig(readFileSync(join(configDir, file), 'utf-8'));
    const regions = Object.values(cfg.regions);
    return {
      file,
      keyCount: Object.keys(cfg.regions).length,
      zeroAreaCount: regions.filter(isZeroArea).length,
      rankPlaceholder: RANK_INDICATOR_KEYS.every((k) => {
        const r = cfg.regions[k];
        return r != null && isZeroArea(r)
          && r.description === '待标定（占位补充，语义对齐其他档）'
          && r.scene === 'lineup_selection';
      }),
    };
  });
  ok('battle_regions（未参与并集，锁 109/56 原基线）+ mobile 2 档段位指示器零面积占位且已并入全档并集',
    zeroOnlyStates[0].keyCount === 109 && zeroOnlyStates[0].zeroAreaCount === 56
    // ADR-086（2026-10-05）：starter_popup_* 等既有零面积占位（段位×2+弹窗×4+占位×2=8）
    // 不被并集覆盖（并集只补缺失 id，不改已有值）；mobile 键数 = PC 档（并集收敛）。
    && zeroOnlyStates.slice(1).every((s) =>
      s.rankPlaceholder && s.zeroAreaCount === 8
      && s.keyCount === pcCalibrated[0]?.keyCount));
}

// ── 4b. 候选标定档位链 tie-break（2026-09-16 修无边框窗口分辨率误配档） ─────
// 背景：`loadCaptureRegions` 按截图分辨率推导候选标定文件名，命中不了已注册档位时
// 逐候选回退。原实现按「宽高比绝对差」升序，而同族多档宽高比完全相等
// （1680x1050 / 1920x1200 / 2560x1600 同为 1.6）→ 距离恒为 0 并列 → 稳定排序退化
// 为 CALIB_FILES 原序 → 1680x1050 抢在 1920x1200 前。真机场景：游戏无边框窗口
// 1924x1247（1.5429）吸附 pc_1.60 正确，却选中 1680x1050 档（同族两档 78 个区域中
// 46 个比例不同）→ ROI 坐标整体错位。修复后族内改按「分辨率距离」就近。

{
  const nat = [1924, 1247] as const;
  const cands = candidateProfileFiles(nat[0], nat[1]);
  ok('候选链首位为推导文件名（未注册分辨率 → regions_pc_1_60(1924x1247).json）',
    cands[0] === 'regions_pc_1_60(1924x1247).json');
  ok('候选链次位同族就近命中 1920x1200（非 1680x1050）',
    cands[1] === 'regions_pc_1_60(1920x1200).json');
  ok('候选链保留全部注册档位且无重复（未注册分辨率时额外插入派生档位为第 13 项）',
    cands.length === CALIB_FILES.length + 1
    && new Set(cands).size === cands.length
    && CALIB_FILES.every((f) => cands.includes(f.file)));

  // 已注册分辨率：精确档位恒首位（不受同族就近影响）
  ok('已注册 1920x1200 精确命中首位',
    candidateProfileFiles(1920, 1200)[0] === 'regions_pc_1_60(1920x1200).json');
}

// ── 5. 引擎会话共享面（t4：手动扫描页 ↔ 自动链 消除双轨） ───────────────
// 扫描页不再自持 bannerDriver/mirrorTurn 副本，改经共享面复用自动链模块单例引擎会话；
// 本节固化共享面契约：单例身份、onAdvance 已接线引擎推进、未播种时状态回落展示层。

{
  // 单例身份：两次取回同一横幅驱动（扫描页与自动链不产生第二实例，杜绝双引擎真相源）
  const d1 = ensureSharedBannerDriver();
  const d2 = ensureSharedBannerDriver();
  ok('共享横幅驱动为单例', d1 === d2);
  // onAdvance 已接线（引擎真实推进 advanceEngineTurn；未接线则扫描页只会空转）
  ok('共享驱动 onAdvance 已接线引擎推进', typeof d1.onAdvance === 'function');

  // 未播种引擎会话（roster/wasm 缺失）→ active=false，turn 回落展示层计数（不硬造对局）
  resetSharedEngineSession();
  const idle = getEngineSessionState();
  ok('未播种引擎会话时 active=false', idle.active === false);
  ok('未播种引擎会话时 misaligned=false', idle.misaligned === false);
  ok('未播种引擎会话时 turn 回落展示层 0', idle.turn === 0);

  // 注入 roster 后复位：仍未播种（仅种子注入，不触发会话建立）→ 仍保持 flat 识别镜像
  setSharedRosters({ my: ['阿尔宙斯'], enemy: ['甲贺忍蛙'] });
  resetSharedEngineSession();
  ok('注入 roster 后复位仍不激活引擎', getEngineSessionState().active === false);
  setSharedRosters(null);
  resetSharedEngineSession();
}

// ── 6. 场景枚举两层映射（标定资产层 ↔ 跨端契约层） ──────────────────────
// 两层刻意分离（非契约分叉）：regions_*.json 的 scene 用参考端共享资产值域
// （lineup_selection/battle/battle_7skills/lineup_image/battle_result），跨端契约层用
// Rust SceneType value 域（starter_select/battle_4skills/...，见 analysis_rec.schema.json）。
// 本节固化唯一映射点 desktopSceneToSessionScene 的表 + 幂等语义（对齐 Android
// RegionConfigLoader.SCENE_MAP.mapSceneType），防调用处内联复制后随值域演进漂移。

{
  ok('标定层 lineup_selection → 契约层 starter_select',
    desktopSceneToSessionScene('lineup_selection') === 'starter_select');
  ok('标定层 battle → 契约层 battle_4skills',
    desktopSceneToSessionScene('battle') === 'battle_4skills');
  // 幂等：同名值与表外值原样透传（battle_7skills/battle_result 两层同名；unknown/lineup_image 非标定层产出）
  ok('同名场景幂等透传（battle_7skills / battle_result）',
    desktopSceneToSessionScene('battle_7skills') === 'battle_7skills'
    && desktopSceneToSessionScene('battle_result') === 'battle_result');
  ok('表外值幂等透传（unknown / lineup_image）',
    desktopSceneToSessionScene('unknown') === 'unknown'
    && desktopSceneToSessionScene('lineup_image') === 'lineup_image');
}

// ── M2 2-2（ADR-044 D2）：session_advice 五区块 JSON → 浮窗展示字段适配向量 ──
// 兜底默认与 Android BattleViewModel.parseAdvice 同口径（L1-012），禁止两端各造默认值。

{
  ok('五区块全字段映射（summary/bestAction/winRate/预测/倾向/风险）',
    (() => {
      const raw = JSON.stringify({
        turn: 3,
        situation_summary: '局面优势（胜率 72%），命数 6 vs 5，保持压制',
        risk_alert: '敌可击杀我方出战',
        my_recommendation: { best_action: '光之冲击', win_rate: 0.72, reason: '属性克制' },
        enemy_prediction: { confidence: 0.6, predictions: [
          { name: '水炮', probability: 0.55, threat_level: 'high' },
          { name: '切换', probability: 0.25, threat_level: 'low' },
        ] },
        tendency: { primary_style: 'aggressive', primary_label: '强攻型', primary_probability: 0.45,
          secondary_style: 'stall', secondary_label: '消耗型', secondary_probability: 0.3,
          confidence: 'medium', confidence_label: '中', confidence_description: '', suggestion: '' },
      });
      const a = mapSessionAdviceJson(raw);
      return a.thinking === false
        && a.summary === '局面优势（胜率 72%），命数 6 vs 5，保持压制'
        && a.bestAction === '光之冲击'
        && Math.abs(a.myWinRate - 0.72) < 1e-9
        && a.enemyPrediction === '水炮 55% / 切换 25%'
        && a.tendency === '强攻型 45%（置信 中）'
        && a.risk === '敌可击杀我方出战'
        && a.degraded === false;
    })());
  ok('ADR-083 优势口径映射：Δ 表按动作名取推荐动作 Δ；表缺失/键缺失 → null',
    (() => {
      // 带 Δ 表：best_action 命中表键 → myWinRateDelta = 表值
      const withDelta = mapSessionAdviceJson(JSON.stringify({
        situation_summary: '均势',
        my_recommendation: {
          best_action: '光之冲击', win_rate: 0.72,
          baseline_win_rate: 0.688,
          action_win_rate_deltas: { '光之冲击': 0.032, '换人→火羽': -0.15 },
          action_visits: { '光之冲击': 214, '换人→火羽': 36 },
        },
      }));
      // 键缺失（best_action 不在 Δ 表中）→ null
      const missingKey = mapSessionAdviceJson(JSON.stringify({
        situation_summary: '均势',
        my_recommendation: {
          best_action: '光之冲击', win_rate: 0.72,
          action_win_rate_deltas: { '别的技能': 0.05 },
        },
      }));
      // 整表缺失（旧引擎/短路路径）→ null
      const missingTable = mapSessionAdviceJson(JSON.stringify({
        situation_summary: '均势',
        my_recommendation: { best_action: '光之冲击', win_rate: 0.72 },
      }));
      return Math.abs((withDelta.myWinRateDelta ?? NaN) - 0.032) < 1e-9
        && missingKey.myWinRateDelta === null
        && missingTable.myWinRateDelta === null;
    })());
  ok('缺字段兜底与 Android parseAdvice 同口径（threat 缺省不炸 / 置信缺省「低」/ 空预测）',
    (() => {
      const a = mapSessionAdviceJson(JSON.stringify({
        situation_summary: '均势',
        my_recommendation: {},
        enemy_prediction: { predictions: [{ name: '水炮' }] },
        tendency: { primary_label: '强攻型' },
      }));
      return a.bestAction === '' && a.myWinRate === 0
        && a.enemyPrediction === '水炮 0%'
        && a.tendency === '强攻型 0%（置信 低）'
        && a.risk === '';
    })());
  ok('null / 空串 / 非法 JSON → 空态（thinking=false 且无残留）',
    (() => {
      const n = mapSessionAdviceJson(null);
      const e = mapSessionAdviceJson('');
      const bad = mapSessionAdviceJson('{not-json');
      return n.thinking === false && n.summary === '' && n.degraded === false
        && e.summary === '' && bad.summary === '' && bad.myWinRate === 0;
    })());
  ok('emptyAdvice 兜底形状齐备（含 degraded 透传 / Δ 缺省 null）',
    emptyAdvice(true).degraded === true && emptyAdvice().bestAction === '' && emptyAdvice().thinking === false
    && emptyAdvice().myWinRateDelta === null);
}

// ── 12. ADR-094 · 回合状态机执行器（假桥驱动；语义黄金向量在 core/protocol-wire 测试锁定）──
function roundMachineExecutorSmoke(): void {
  let resetCalls = 0;
  const actions: Array<{ side: string; countsAsAction: boolean; counter: boolean }> = [];
  let scriptedDecisions: RoundAssemblyDecision[] = [];
  const fakeBridge: RoundAssemblerBridge = {
    action: (side, countsAsAction, counter) => {
      actions.push({ side, countsAsAction, counter });
    },
    boundary: () => [],
    poll: () => scriptedDecisions,
    actedState: () => ({ my: false, enemy: false }),
    reset: () => {
      resetCalls += 1;
    },
  };
  registerRoundAssemblerBridge(fakeBridge);

  // 动作上报链：人工归属（skill 桶 countsAsAction=true）⇒ 桥收到（side/计数/应对标记）。
  setManualAttribution(7050201, 'my', '雷光骑士');
  ok('ADR-094：pushAction 去重通过 ⇒ 动作上报桥（侧别+计数；非应对行 counter=false）',
    actions.length === 1 && actions[0].side === 'my' && actions[0].countsAsAction === true
    && actions[0].counter === false);
  // 去重键命中（同 skillId+side+pet）⇒ 不再上报（Rust pending 不虚增）。
  setManualAttribution(7050201, 'my', '雷光骑士');
  ok('ADR-094：重复动作被 actionSeen 拦下 ⇒ 不重复上报桥', actions.length === 1);

  // finalize 执行器：桶拼序冻结 + 历史去重（F-72③ 执行器侧）+ 回合号采用决策值。
  scriptedDecisions = [{ type: 'finalize', roundNoAfterIncrement: 3, reason: 'bothActed' }];
  ok('ADR-094：finalize 决策 ⇒ 执行器返回可见变化', applyRoundDecisions(scriptedDecisions) === true);
  const truthAfter = getProtocolTruth();
  ok('ADR-094：finalize 决策 ⇒ roundNo 采用决策值 + roundActions 含动作行',
    truthAfter.roundNo === 3 && truthAfter.roundActions.some((a) => a.text.includes('雷光骑士')));
  ok('ADR-094：finalize 决策 ⇒ roundHistory 追加（F-51 B 段账本）',
    getRoundHistory().some((r) => r.round === 3));
  // 同号 finalize 再执行 ⇒ 历史不重复（F-72③ 执行器侧守卫）。
  applyRoundDecisions([{ type: 'finalize', roundNoAfterIncrement: 3, reason: 'bothActed' }]);
  ok('ADR-094：同号 finalize 二次执行 ⇒ roundHistory 去重（F-72③）',
    getRoundHistory().filter((r) => r.round === 3).length === 1);

  // F-72⑦（2026-10-10 用户裁定）：turnAdvance 决策已删——回合号唯一推进途径 = 收束，
  // 禁止 hint→回合号数学映射（每回合动作数可变）。收束即清桶：收束后再收束，新回合
  // roundActions 不含旧桶残留。
  setManualAttribution(7080131, 'enemy', '寒冬战士'); // 新动作（计数入回合账本）
  ok('ADR-094：动作上报桥透传侧别与计数（catalog 未载名走 fallback 不影响上报）',
    actions.length === 2 && actions[1].side === 'enemy' && actions[1].countsAsAction === true);
  applyRoundDecisions([{ type: 'finalize', roundNoAfterIncrement: 4, reason: 'bothActed' }]);
  ok('ADR-094：F-72⑦ 收束是唯一回合推进 ⇒ roundNo 采用决策值（无 turnAdvance/公式）',
    getProtocolTruth().roundNo === 4);
  setManualAttribution(7050200, 'my', '雷光骑士');
  applyRoundDecisions([{ type: 'finalize', roundNoAfterIncrement: 5, reason: 'bothActed' }]);
  const finalizedTexts = getProtocolTruth().roundActions.map((a) => a.text).join('|');
  ok('ADR-094：收束清桶 ⇒ 下一收束不含旧桶动作（仅新回合动作）',
    getProtocolTruth().roundNo === 5 && !finalizedTexts.includes('寒冬战士')
      && finalizedTexts.includes('雷光骑士'));

  // skipCounter 执行器：无状态变更（只留痕）。
  ok('ADR-094：skipCounter 决策 ⇒ 无可见变化', applyRoundDecisions([{ type: 'skipCounter' }]) === false);

  // 跨局重置：桥 reset 被调 + truth 回 0（Rust 侧守卫全清由 cargo 向量锁定）。
  resetProtocolTruthForNewGame();
  ok('ADR-094：跨局重置 ⇒ 桥 reset 调用 + roundNo 归 0',
    resetCalls === 1 && getProtocolTruth().roundNo === 0);
  registerRoundAssemblerBridge(null);
}
roundMachineExecutorSmoke();

// ── 13. F-80 · 归属 v5：actor 槽位直解（纯函数向量；v3 定案 1..6/401..406 = 侧别+槽位）──
function actorAttributionSmoke(): void {
  const my = ['花衣蝶', '提亚胡', '恶魔红钻', '铠甲虫', '椰浆布丁', '陨星虫'];
  const en = ['迪莫', '雪隐', '圣代甜甜', '黑羽夫人', '棋齐塔', '燃灰虻'];
  // 槽位段命中：侧别+宠名同时给出（roster 同序直取）。
  ok('F-80：actorSlot=1 → 我方 花衣蝶（槽1）',
    (() => { const r = resolveActorAttribution(1, null, my, en); return r.side === 'my' && r.pet === '花衣蝶' && r.source === 'slot'; })());
  ok('F-80：actorSlot=3 → 我方 恶魔红钻（槽3——旧枚举实现丢弃的 2..6 段）',
    (() => { const r = resolveActorAttribution(3, null, my, en); return r.side === 'my' && r.pet === '恶魔红钻'; })());
  ok('F-80：actorSlot=6 → 我方 陨星虫（槽6 边界）',
    (() => { const r = resolveActorAttribution(6, null, my, en); return r.side === 'my' && r.pet === '陨星虫'; })());
  ok('F-80：actorSlot=403 → 敌方 圣代甜甜（敌槽3 = 401+2）',
    (() => { const r = resolveActorAttribution(403, null, my, en); return r.side === 'enemy' && r.pet === '圣代甜甜'; })());
  ok('F-80：actorSlot=406 → 敌方 燃灰虻（敌槽6 边界）',
    (() => { const r = resolveActorAttribution(406, null, my, en); return r.side === 'enemy' && r.pet === '燃灰虻'; })());
  // 名单缺席：侧别仍由槽段裁定（裸侧别行文，不猜宠名）。
  ok('F-80：roster 空 ⇒ 侧别仍定、宠名空（名单未到/随机精灵）',
    (() => { const r = resolveActorAttribution(402, null, [], []); return r.side === 'enemy' && r.pet === '' && r.source === 'slot'; })());
  // 槽位段外 → 枚举兜底（F-64 语义：1/401 只定侧别）。
  ok('F-80：槽位段外 + actorSide=1 → 枚举兜底我方（仅侧别）',
    (() => { const r = resolveActorAttribution(999, 1, my, en); return r.side === 'my' && r.pet === '' && r.source === 'enum'; })());
  ok('F-80：槽位段外 + actorSide=401 → 枚举兜底敌方',
    (() => { const r = resolveActorAttribution(null, 401, my, en); return r.side === 'enemy' && r.source === 'enum'; })());
  // 全缺席 → 既有归属链回落。
  ok('F-80：actor 全缺席 → unknown/none（回落旧链）',
    (() => { const r = resolveActorAttribution(null, null, my, en); return r.side === 'unknown' && r.source === 'none'; })());
  ok('F-80：actorSlot=0/400（非段内异常值）→ 不当槽位采信',
    (() => { const r0 = resolveActorAttribution(0, null, my, en); const r400 = resolveActorAttribution(400, null, my, en); return r0.source === 'none' && r400.source === 'none'; })());
}
actorAttributionSmoke();

// ── 13b. ADR-112 防线2 · 归属单点仲裁（CORR-RECOG-025 金字塔：P1 协议 > P4 人工显示层，
// 分歧显性化禁静默翻转）——arbitrateSlotVsManual 纯函数向量 ─────────────────────
function attributionArbiterSmoke(): void {
  // P1 命中、无人工 ⇒ 协议身份（source=slot）。
  ok('ADR-112：P1 单独命中 ⇒ slot 身份',
    (() => { const r = arbitrateSlotVsManual({ side: 'enemy', pet: '燃灰虻' }); return r?.source === 'slot' && r.side === 'enemy' && r.pet === '燃灰虻' && !r.conflict; })());
  // P1 + P4 一致（同侧同宠）⇒ 不冲突，协议身份。
  ok('ADR-112：P1×P4 一致 ⇒ slot 身份零冲突',
    (() => { const r = arbitrateSlotVsManual({ side: 'enemy', pet: '燃灰虻' }, { side: 'enemy', pet: '燃灰虻' }); return r?.source === 'slot' && !r.conflict; })());
  // P1 + P4 同侧、P1 宠名缺席 ⇒ 人工补名（显示层补缺，身份方向不动）。
  ok('ADR-112：P4 补宠名缺席 ⇒ slot 身份 + 人工名',
    (() => { const r = arbitrateSlotVsManual({ side: 'my', pet: '' }, { side: 'my', pet: '花衣蝶' }); return r?.source === 'slot' && r.pet === '花衣蝶' && !r.conflict; })());
  // ★ 分歧核心：P4 侧别与 P1 相反 ⇒ 身份整体按协议（P4 不动身份），conflict 显性化。
  ok('ADR-112：P4 侧别与 P1 相反 ⇒ 身份按协议 + conflict（禁静默翻转）',
    (() => { const r = arbitrateSlotVsManual({ side: 'enemy', pet: '燃灰虻' }, { side: 'my', pet: '花衣蝶' }); return r?.source === 'slot' && r.side === 'enemy' && r.pet === '燃灰虻' && r.conflict; })());
  // 分歧核心②：同侧但宠名互斥 ⇒ 身份按协议（错名不覆盖协议名），conflict。
  ok('ADR-112：P4 宠名与 P1 互斥 ⇒ 协议名 + conflict',
    (() => { const r = arbitrateSlotVsManual({ side: 'enemy', pet: '燃灰虻' }, { side: 'enemy', pet: '黑羽夫人' }); return r?.pet === '燃灰虻' && r.conflict; })());
  // P1 缺席 + P4 有效 ⇒ 人工全量生效（补缺语义）。
  ok('ADR-112：P1 缺席 ⇒ P4 人工全量生效（manual）',
    (() => { const r = arbitrateSlotVsManual({ side: 'unknown', pet: '' }, { side: 'my', pet: '花衣蝶' }); return r?.source === 'manual' && r.side === 'my' && r.pet === '花衣蝶' && !r.conflict; })());
  // 双缺席 ⇒ null（调用侧走 P3 推断链）。
  ok('ADR-112：双缺席 ⇒ null（P3 链回落）',
    arbitrateSlotVsManual({ side: 'unknown', pet: '' }) === null);
}
attributionArbiterSmoke();

// ── 跨场景复制（2026-10-13 用户口径：battle ↔ battle_7skills 标定同步） ─────────
function copyRegionToSceneSmoke(): void {
  type Cfg = Parameters<typeof copyRegionToScene>[0];
  const mk = (regions: Record<string, unknown>): Cfg =>
    ({ version: 1, coordinate_mode: 'ratio', screen_orientation: 'landscape', regions }) as Cfg;
  const battleRegion = {
    name: '技能1名', description: '', scene: 'battle' as const,
    ratio: { top_ratio: 0.4229, left_ratio: 0.1596, width_ratio: 0.0566, height_ratio: 0.02, rotation: 0 },
  };
  // id 映射：battle → battle7 加前缀；battle7 → battle 剥前缀；非前缀 battle7 id 无映射
  ok('复制到：peerId battle→7 加前缀', battleScenePeerId('skill_1_name', 'battle', 'battle_7skills') === 'battle7_skill_1_name');
  ok('复制到：peerId 7→battle 剥前缀', battleScenePeerId('battle7_skill_1_name', 'battle_7skills', 'battle') === 'skill_1_name');
  ok('复制到：peerId 7→battle 无前缀拒绝', battleScenePeerId('custom_aux', 'battle_7skills', 'battle') === null);
  ok('复制到：peerId 4→7 已带前缀拒绝（防 battle7_battle7_ 双前缀）', battleScenePeerId('battle7_skill_1_name', 'battle', 'battle_7skills') === null);

  // 没有就新增：名称不变、几何逐字段拷贝、scene 落目标场景
  const c1 = copyRegionToScene(mk({ skill_1_name: battleRegion }), 'skill_1_name', 'battle_7skills');
  ok('复制到：新增目标 id', c1.targetId === 'battle7_skill_1_name' && c1.mode === 'created');
  ok('复制到：新增名称不变', c1.config.regions['battle7_skill_1_name']?.name === '技能1名');
  ok('复制到：新增几何拷贝', c1.config.regions['battle7_skill_1_name']?.ratio.top_ratio === 0.4229);
  ok('复制到：新增 scene 落目标', c1.config.regions['battle7_skill_1_name']?.scene === 'battle_7skills');
  ok('复制到：源区域保留', c1.config.regions['skill_1_name'] === battleRegion);

  // 有重复加标号：不覆盖既有值（防静默吞掉已微调 battle7），副本 id _2
  const battle7Existing = {
    name: '技能1名', description: '旧', scene: 'battle_7skills' as const,
    ratio: { top_ratio: 0.4125, left_ratio: 0.1598, width_ratio: 0.0563, height_ratio: 0.0251, rotation: 0 },
  };
  const c2 = copyRegionToScene(mk({ skill_1_name: battleRegion, battle7_skill_1_name: battle7Existing }), 'skill_1_name', 'battle_7skills');
  ok('复制到：重复加标号 _2', c2.targetId === 'battle7_skill_1_name_2' && c2.mode === 'suffixed');
  ok('复制到：重复不覆盖既有', c2.config.regions['battle7_skill_1_name']?.ratio.top_ratio === 0.4125);
  ok('复制到：副本取源几何', c2.config.regions['battle7_skill_1_name_2']?.ratio.top_ratio === 0.4229);

  // 批量：只拷 from 场景；既有重名全加标号；空场景零改动返回原引用
  const c3 = copyAllRegionsToScene(
    mk({ skill_1_name: battleRegion, skill_2_name: { ...battleRegion, name: '技能2名' }, battle7_skill_1_name: battle7Existing }),
    'battle',
    'battle_7skills',
  );
  ok('复制到：批量计数 新增1+加标号1', c3.created === 1 && c3.suffixed === 1);
  ok('复制到：批量新区域落位', c3.config.regions['battle7_skill_2_name']?.name === '技能2名');
  const emptyCfg = mk({});
  ok('复制到：批量空场景原样返回', copyAllRegionsToScene(emptyCfg, 'battle', 'battle_7skills').config === emptyCfg);

  // 7→4 批量：5~7 槽在 4 技能界面无对应 UI（识别链 maxSlot=4 不消费）→ 跳过防死键
  const b7 = {
    name: '技能名', description: '', scene: 'battle_7skills' as const,
    ratio: { top_ratio: 0.5, left_ratio: 0.15, width_ratio: 0.05, height_ratio: 0.02, rotation: 0 },
  };
  const c4 = copyAllRegionsToScene(
    mk({ battle7_skill_1_name: b7, battle7_skill_5_name: { ...b7 }, battle7_skill_7_damage: { ...b7 } }),
    'battle_7skills',
    'battle',
  );
  ok('复制到：7→4 批量跳过无对应槽位', c4.created === 1 && c4.skipped === 2
    && c4.config.regions['skill_1_name'] != null
    && c4.config.regions['skill_5_name'] === undefined
    && c4.config.regions['skill_7_damage'] === undefined);
}
copyRegionToSceneSmoke();

// ── F-85 · 敌方首发先验 most（pickPriorMostLeadIdx 纯函数，D1 2026-10-16 拍板） ──────
function priorLeadSmoke(): void {
  ok('F-85 先验 most：取先验样本最高槽', pickPriorMostLeadIdx([
    { index: 0, sample: 0 }, { index: 1, sample: 5 }, { index: 2, sample: 3 },
  ]) === 1);
  ok('F-85 先验 most：全 0 → 名单序兜底 0', pickPriorMostLeadIdx([
    { index: 0, sample: 0 }, { index: 1, sample: 0 },
  ]) === 0);
  ok('F-85 先验 most：并列取首个（稳定不抖动）', pickPriorMostLeadIdx([
    { index: 0, sample: 4 }, { index: 1, sample: 4 },
  ]) === 0);
  ok('F-85 先验 most：空数组 → 0', pickPriorMostLeadIdx([]) === 0);
  ok('F-85 先验 most：后位携带最大样本被选中', pickPriorMostLeadIdx([
    { index: 0, sample: 1 }, { index: 5, sample: 9 },
  ]) === 5);
}
priorLeadSmoke();

// ── ADR-132 P0（2026-10-16，引擎全量接入止血四项）：纯函数/状态机向量 ────────────────
// ①播种槽位映射（修正回注/注入行锚的定位依据）；②场名匹配的槽位对齐与别名归一
//（F-97「校准链全史 0 触发」的一半根因）；③横幅驱动降级可恢复（协议边界 = 独立真值证据）。
function adr132P0Smoke(): void {
  // ① buildSeedSlotMap：全命中无旋转恒等 / 旋转按 (k-rot+6)%6 / 未命中槽升序补占位入同序
  ok(
    'ADR-132 P0-① 槽位映射：全命中无旋转 = 恒等',
    JSON.stringify(buildSeedSlotMap([0, 1, 2, 3, 4, 5], null)) === JSON.stringify([0, 1, 2, 3, 4, 5]),
  );
  ok(
    'ADR-132 P0-① 槽位映射：全命中旋转 3 ⇒ 名单槽 0 落引擎下标 3',
    JSON.stringify(buildSeedSlotMap([0, 1, 2, 3, 4, 5], 3)) === JSON.stringify([3, 4, 5, 0, 1, 2]),
  );
  ok(
    'ADR-132 P0-① 槽位映射：命中 5 槽 + 未命中槽补占位（旋转 3 同序）',
    JSON.stringify(buildSeedSlotMap([0, 1, 2, 3, 4], 3)) === JSON.stringify([3, 4, 5, 0, 1, 2]),
  );
  ok(
    'ADR-132 P0-① 槽位映射：空名单（全占位）仍产 6 项全映射',
    JSON.stringify(buildSeedSlotMap([], null)) === JSON.stringify([0, 1, 2, 3, 4, 5]),
  );
  // ② buildImportedSlotMap：rotate 后滤空——空槽 -1、其余紧凑（与播种同序）
  ok(
    'ADR-132 P0-① 带入队映射：空槽 -1、其余紧凑（无旋转）',
    JSON.stringify(buildImportedSlotMap([{}, null, {}, {}, null, {}], 0)) === JSON.stringify([0, -1, 1, 2, -1, 3]),
  );
  ok(
    'ADR-132 P0-① 带入队映射：旋转 2 同序（slot2 起读）',
    JSON.stringify(buildImportedSlotMap([{}, null, {}, {}, null, {}], 2)) === JSON.stringify([3, -1, 0, 1, -1, 2]),
  );
  // ③ 场名匹配：槽位对齐（空槽不压缩索引）+ 别名归一（昵称 → 物种名）
  const fieldResults = [
    { regionId: 'ally_pet_name', recognizedText: '翠顶夫人' },
    { regionId: 'enemy_pet_name', recognizedText: '黑猫巫师' },
  ] as unknown as RecognitionPreviewResult[];
  const f1 = parseFieldFromResults(fieldResults, {
    scene: 'battle',
    myRosterNames: [null, '翠顶夫人', null, null, null, null],
    enemyRosterNames: ['黑猫巫师', null, null, null, null, null],
  });
  ok('ADR-132 P0-③ 场名匹配：空槽不压缩索引（我=1 而非 0）', f1.myActiveIdx === 1);
  ok('ADR-132 P0-③ 场名匹配：敌方槽 0 命中', f1.enemyActiveIdx === 0);
  registerPetNameAliasProvider({
    normalizeForMatch: (n) => (n === '青霜' ? '翠顶夫人' : n),
    candidatesFor: (n) => (n === '翠顶夫人' ? ['青霜'] : []),
  });
  const f2 = parseFieldFromResults(
    [{ regionId: 'ally_pet_name', recognizedText: '青霜' }] as unknown as RecognitionPreviewResult[],
    {
      scene: 'battle',
      myRosterNames: [null, '翠顶夫人', null, null, null, null],
      enemyRosterNames: [],
    },
  );
  ok('ADR-132 P0-③ 昵称归一：OCR「青霜」→ 名单「翠顶夫人」（索引 1）', f2.myActiveIdx === 1);
  const refs = rosterToPetRefs(['翠顶夫人']);
  ok('ADR-132 P0-① 横幅候选：名单名补出历史昵称候选', refs[0]?.candidateNames.includes('青霜') === true);
  registerPetNameAliasProvider(null);
  // ③b ADR-132 F-95：带入队按名对位（队槽序 → 名单槽序；不假设两序一致）
  const mk = (name: string): Record<string, unknown> => ({ name });
  const roster6 = ['A蟹', 'B兽', 'C迪', 'D塔', 'E蜗', 'F夫人'];
  const sameOrder = reorderImportedByRoster(
    [mk('A蟹'), mk('B兽'), mk('C迪'), mk('D塔'), mk('E蜗'), mk('F夫人')],
    roster6,
  );
  ok(
    'F-95 按名对位：同序带入 = 恒等',
    sameOrder.map((p) => p?.name).join(',') === 'A蟹,B兽,C迪,D塔,E蜗,F夫人',
  );
  const shuffled = reorderImportedByRoster(
    [mk('F夫人'), mk('D塔'), mk('A蟹'), mk('E蜗'), mk('C迪'), mk('B兽')],
    roster6,
  );
  ok(
    'F-95 按名对位：乱序带入按名单槽序就位',
    shuffled.map((p) => p?.name).join(',') === 'A蟹,B兽,C迪,D塔,E蜗,F夫人',
  );
  const partial = reorderImportedByRoster(
    [mk('A蟹'), mk('X陌生'), mk('C迪'), null, mk('E蜗'), mk('F夫人')],
    roster6,
  );
  ok(
    'F-95 按名对位：对不上槽 = null 且不挤位（B兽 缺席）',
    partial.map((p) => p?.name ?? '-').join(',') === 'A蟹,-,C迪,-,E蜗,F夫人',
  );
  // ④ 横幅驱动降级可恢复（实机 201904/202575：引擎卡 5+ 回合的停推主伤害）
  const drv = new BannerTurnDriver();  let advancedCount = 0;
  drv.onAdvance = () => {
    advancedCount += 1;
    return true;
  };
  for (let r = 0; r < 3; r += 1) {
    drv.consumeFrame(
      [{ type: 'use_skill', side: 'my', raw: `r${r}`, pet: null, star: null, skillName: '撞击', isCounter: false }],
      false,
    );
    for (let i = 0; i < 3; i += 1) drv.consumeFrame([], true);
  }
  ok('ADR-132 P0-④ 选择期占位累计 3 次 ⇒ 降级停推（既有语义保留）', drv.isDegraded === true);
  const rec = drv.consumeProtocolTurnBoundary();
  ok(
    'ADR-132 P0-④ 协议回合边界 ⇒ 降级复位并推进（旧实现降级态直接拦死）',
    rec.status === 'advanced' && drv.isDegraded === false,
  );
  ok('ADR-132 P0-④ 推进回调计数 = 占位 2 次 + 边界恢复 1 次', advancedCount === 3);
  drv.reset();
  ok('ADR-132 P0-④ reset 清降级与计数（新对局语义不变）', drv.isDegraded === false);
}
adr132P0Smoke();

console.log(`\nsmoke_10b: ${pass} passed${process.exitCode ? '（含 FAIL）' : ''}`);
