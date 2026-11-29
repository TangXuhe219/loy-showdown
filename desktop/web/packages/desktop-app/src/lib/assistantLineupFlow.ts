/**
 * 悬浮助手 · 热键截图→场景分流→自动识别→推浮窗 闭环控制器（W32/6A-1，W39/7B 消费接线）。
 *
 * 对照 Flutter 参考端 LineupAssistantController
 * （lib/application/floating_battle/lineup_assistant_controller.dart:215-231,329-355）：
 * - 截图事件（热键/手动，`loy:assistant:capture` 广播）→ 立即推「识别中」面板让用户感知 →
 *   加载标定档位 → 场景分流（7B-1）：
 *   · battle / battle_7skills → recognizeBattleField 战场识别 → fieldToBattleStateJson →
 *     pushBattleState 推战斗镜像卡（skipped/failed 走 brief note，契约=复用上次结果/兜底）；
 *   · 其余场景（含判别失败/无路径样本）→ 首发 12 槽 + 排名识别 → result 载荷推首发面板
 *     （对齐参考端「避免截图被静默丢弃」的兜底分支；桌面无常驻对局会话，以截图内容
 *     detectScene OCR 互斥信号为分流真相，等价参考端 isBattleInProgress 路由）。
 * - 失败/超时推 error 面板（替代「识别中」永久卡死，对齐参考端 _showErrorPanel）；
 * - 面板回传（7B-3 消费接线，2026-09-18 对齐 Android ADR-032 S2a 两段式）：
 *   · 确认 → 首发分析（不再建队导出：首发预测 ≠ 首发选择，实际双方首发以进入战斗后
 *     场上头像识别校准为准，对齐 Android MainActivity.kt:528-533 废弃 onLineupConfirmed）；
 *     同时补采纠正帧（scene=starter_select_corrected，对齐 handleAnalyzeLead 的
 *     纠正样本上报）→ lead_analysis 态仅更新面板建议区（不清空阵容语义）；
 *     敌方不可见时退化为「我方最快首发」建议。
 *   · 取消 / 好的 / 关闭 → 收面板。
 *
 * 运行窗口无关：浮窗窗口常驻（setup 阶段创建）且直达截图广播，故在 OverlayRoot 挂载时
 * 启动即闭全局热键环；主窗（或测试宿主）同样可启动本模块，通道完全一致。
 */
import i18n from 'i18next';
import { listen, emit } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { EV_ASSISTANT_CAPTURE, captureTargetWindow, diagLog, getTargetProcessName, type WindowCapture } from './assistantCapture';
// 2026-11-10：开局 AI 近似判据（首发帧 opponent.uin 缺席 ⇒ 疑似 AI；结算 ai_desc 硬确认）。
import { getEnemyApproxAi } from './assistantProtocolSeam';
import {
  hideLineupPanel,
  hideWhoFirstPanel,
  onAnalyzeLineup,
  onLineupCanceled,
  onWhoFirstClosed,
  onWhoFirstSelected,
  pushBattleState,
  showBriefNote,
  showLineupPanel,
} from './assistantOverlayBridge';
// 首发面板本局去重门禁（跨链路共享；零依赖叶子模块，避免与 assistantAutoPoller 循环导入）
import {
  getLastLineupPanelJson,
  isLineupPanelShownForThisSession,
  isLineupPanelWindowClosed,
  markLineupPanelShownForThisSession,
  setLastLineupPanelJson,
} from './lineupPanelGate';
// 视觉名闭集闸（2026-10-28：显示名上卡前必须过图鉴/名单闭集，禁止裸 OCR 直填）
import { registerVisionNamePoolFromHeadIndex } from './visionNameGate';
// 线 B1：协议真值接缝（E-20 白名单注入 + B1-4 溯源；零 B2 依赖叶子模块，未接协议时恒空 → 行为 = 现状）
import { getRecognitionWhitelist, visionChainTruthTrace } from './assistantProtocolSeam';
import { noteRankOcr } from './assistantVisionTrace';
// V42：协议名单双侧口径（0x132c 全量 12 只，簇升序 = 槽序；退回 0x3bc 白名单）
import {
  getProtocolLineupNames,
  isEnemyLineupHiddenAtStart,
} from './protocolTruthFeed';
import {
  CALIB_FILES,
  CalibrationGeometryMismatchError,
  matchCalibGeometry,
  parseConfig,
  regionFileAllowed,
  platformFromScreenshotSize,
  snapFamily,
  suggestRegionsFilename,
  type RegionDefinition,
  type RegionScene,
} from './regionCalibration';
// 批10B-4：regions_override 热更语义（8B-3 既有导出复用，与扫描页 loadProfile 同源）
import { loadRegionConfigWithOverride } from './assistantTemplateUpdater';
// 批10B-3①：首发随机槽问号角标像素证据（Rust detect_question_mark 移植）
import { probeStarterRandomSlots, type StarterRandomSlots } from './randomSlotEvidence';
import type { CorrectedSlotInput } from './assistantSampleContributor';
import {
  avatarMatchTrusted,
  loadHeadPhashIndex,
  recognizeRegions,
  type PhashEntry,
  type RecognitionPreviewResult,
} from './recognitionPreview';
import { detectScene } from './sceneDetector';
import {
  fieldToBattleStateJson,
  recognizeBattleField,
  type BattleFieldScene,
} from './battleFieldRecognition';
import { loadPetCatalog, petAvatarUrl, type PetFormEntry } from '@web/data/petCatalog';
import { buildCatalogNameIndex, catalogNameKey } from './catalogNameIndex';
export { buildCatalogNameIndex, catalogNameKey } from './catalogNameIndex';
import { type TeamSlot } from '@web/data/teamStore';
import {
  buildSpeedLineData,
  generateLeadSuggestion,
  type SpeedLineEntry,
  type SpeedPoint,
} from '@web/core/speedLineCore';
import { pushProtocolOnlyBattleState, renderI18nText } from './assistantBattleMirror';
import { buildStarterLineupAnalysis } from './assistantStarterAnalysis';
// ADR-369：战前分析留存（军师 tab 常驻 + 对局后回看）
import { recordStarterAnalysis } from './starterAnalysisStore';
import type { StarterAnalysisSection } from '@web/core/starterAnalysis';
// ADR-404 C：敌方名单后到的补全判定（零依赖纯函数，单测见 tests/starter_late_enemy.test.ts）
import { knownCount, mergeLateEnemyNames, newlyRevealedNames, slotNamesOf } from './starterLateEnemy';

/** 识别整体超时（对齐参考端 30s 预算，放宽到 45s 容忍逐区域串行 OCR） */
const RECOGNIZE_TIMEOUT_MS = 45_000;

/**
 * 首发确认纠正帧广播（批10B-2 / 2026-09-18 起由面板「确认」触发）：浮窗确认 → 主窗常驻挂载点
 * 消费（assistantBackgroundBoot）→ 补采 starter_select_corrected 纠正样本（对齐 Android
 * handleAnalyzeLead 的确认侧纠正帧链）。载荷 = 面板确认载荷的 12 槽子集（含槽级 isRandom）。
 */
export const EV_ASSISTANT_CORRECTED_SAMPLE = 'loy:assistant:corrected-sample';

let started = false;
/** 识别中防重入（识别中忽略新的截图事件，对齐参考端 _isRecognizing） */
let recognizing = false;
/**
 * 识别链上锁时刻（`recognizing` 置 true 时的 `Date.now()`）。
 *
 * 2026-09-18 用户实跑反馈「点球开局后手动截图，总是调起首发识别然后卡结束」→ 根因：
 * 原守卫只有 `if (recognizing) return`，一旦某条链内的 `invoke`（Rust 侧）永不 resolve
 * （主线程被 WGC 截图 / OCR 占用，或 webview 被热重启打断），`finally` 永不执行，
 * `recognizing` 被**永久占用** ⇒ 此后所有截图帧一律被丢弃，观感即「卡在识别中不动」。
 * 故记录上锁时刻，见 [`RECOGNIZE_STALE_MS`] 判定为僵死链并让新帧接管。
 */
let recognizingSince = 0;
/** 识别链僵死阈值：上锁超过该时长仍未见 `finally` 收敛 → 视为僵死链，放行新帧（F9 错误上限）。 */
const RECOGNIZE_STALE_MS = 20000;
/** 头像特征索引缓存（识别前懒加载，失败回落空索引仅降级头像匹配） */
let headIndexCache: PhashEntry[] | null = null;
/** 上一次战场识别 dHash（热键连拍帧差跳帧；7B-1） */
let lastFieldHash: string | null = null;
/** 上一次战场镜像 JSON（skipped 分支复用重推，恢复被手动隐藏的镜像卡） */
let lastFieldStateJson: string | null = null;
const unlisteners: Array<() => void> = [];

/** 启动闭环（幂等；非 Tauri 环境——截图广播不存在——自然空转，无需分支）。 */
export function startAssistantLineupFlow(): void {
  if (started) return;
  started = true;

  void listen<WindowCapture>(EV_ASSISTANT_CAPTURE, (event) => {
    const cap = event.payload;
    // V50：purpose 帧（↻ 手动刷新技能）走 assistantAutoPoller 的专用取样管线——
    // 全链会推/换面板（2026-09-28 实机反馈「刷新把整个面板都刷了」），此处必须让路。
    if (cap && cap.purpose) return;
    if (cap && typeof cap.path === 'string' && typeof cap.data_url === 'string') {
      void runCapturePipeline(cap);
    }
  }).then((un) => unlisteners.push(un));

  onLineupCanceled(() => {
    void hideLineupPanel();
    // V51（用户口径「首发浮窗结束了就应当直接显示战斗浮窗」+ 2026-09-28 症状 3「点好的
    // 半天不出战斗卡」）：收面板即推协议专用卡——不等视觉/引擎（CORR-RECOG-011 阶段口径：
    // 可见性协议驱动，视觉/引擎渐进富化；引擎镜像到达后该通道自动让位）。
    pushProtocolOnlyBattleState('首发确认收面板');
  });

  onAnalyzeLineup((json) => {
    void handleAnalyzeLineup(json);
  });

  onWhoFirstSelected(() => {
    void hideWhoFirstPanel();
    void showBriefNote(i18n.t('win_overlay_who_first_selected_note'));
  });

  onWhoFirstClosed(() => {
    void hideWhoFirstPanel();
  });
}

/** 停止闭环（卸载监听；会话级单例下通常无需调用） */
export function stopAssistantLineupFlow(): void {
  unlisteners.forEach((un) => un());
  unlisteners.length = 0;
  started = false;
  recognizing = false;
  recognizingSince = 0;
  lastFieldHash = null;
  lastFieldStateJson = null;
}

// ── 截图管线：场景分流（7B-1） ─────────────────────────────────────────

/** 截图事件核心：loading 面板 → 场景判别 → 战场链/首发链分流（失败不静默丢弃）。 */
async function runCapturePipeline(cap: WindowCapture): Promise<void> {
  if (recognizing) {
    const heldMs = Date.now() - recognizingSince;
    if (heldMs <= RECOGNIZE_STALE_MS) {
      // 防重入早退是「点球后无面板」的候选根因之一（上一条链卡住 → 后续帧全被丢弃），
      // 故此处必须留痕（2026-09-16 埋点）。
      diagLog('flow', `收到截图但上一条识别链仍未收敛（已 ${heldMs}ms），丢弃本帧 ${cap.width}x${cap.height}`);
      return;
    }
    // 僵死链（invoke 永不 resolve / webview 刚被热重启打断）：旧链已不可能再回写状态，
    // 强制接管，防「识别中」永久占位导致后续所有截图被丢弃。
    diagLog('flow', `上一条识别链僵死 ${heldMs}ms 未收敛，强制接管本帧 ${cap.width}x${cap.height}`);
  }
  recognizing = true;
  recognizingSince = Date.now();
  const startedAt = Date.now();
  diagLog('flow', `收到截图 ${cap.width}x${cap.height}，进入场景判别`);
  // 2026-10-18 Beta：手动截图（热键/点球）同时挂到当前账本 vision/——结果页段位/分数图
  // 的兜底入口（自动结算截屏在 1.5/4/8s；用户手动截的图也必须有 ledger 归属）。
  if (cap.path) {
    void invoke<string>('battle_ledger_attach_vision', {
      path: cap.path,
      stage: 'manual',
      screen: 'manual_capture',
      width: cap.width,
      height: cap.height,
    })
      .then((r) => diagLog('flow', `[ledger·vision] 手动截图已挂账本：${r}`))
      .catch((e) => diagLog('flow', `[ledger·vision] 手动截图挂账本失败：${String(e)}`));
  }
  try {
    const imageEl = await decodeImage(cap.data_url);
    const allRegions = await loadCaptureRegions(cap.width, cap.height);

    // 场景判别（OCR 互斥信号，best-effort）：**用户显式触发**（点球/热键）语义 = 意图识别，
    // 故无路径（样本）/判别异常 / 判别为 unknown 一律走首发识别链（下方 else 分支）。
    // 注意此处默认值 `lineup_selection` 是**意图兜底**，与 sceneDetector 的场景判定语义无关：
    // 后者无信号时必须回 `unknown`（对齐 Rust `SceneType::Unknown`，禁止回退首发），
    // 本函数只把 unknown 与 battle 家族之外的一切都送入首发识别（用户点了球就是要识别）。
    // `vs_intro`（批1 VS 出场页鉴别）与 unknown 同属 no-op 家族，意图兜底语义一致
    //（非 battle 家族 → 首发识别链，用户显式触发就是要识别）。
    let scene: RegionScene | 'unknown' | 'vs_intro' = 'lineup_selection';
    if (cap.path) {
      try {
        scene = (
          await detectScene({
            screenshotPath: cap.path,
            regions: allRegions,
            natW: cap.width,
            natH: cap.height,
            // 2026-09-16 修复（实测：点球首发帧被 winner 探针截胡成 battle_result）：
            // 即时链（热键 / 点球）无「已在对局中」上下文保证，按 sceneDetector opts 语义
            // 不采信 winner 探针，否则首发帧误判 battle_result → 跳过首发识别。
            hasBattleContext: false,
          })
        ).scene;
      } catch {
        /* 首发兜底（对齐参考端「截图不静默丢弃」） */
      }
    }
    diagLog('flow', `场景判定 scene=${scene} 耗时=${Date.now() - startedAt}ms`);

    if (scene === 'battle' || scene === 'battle_7skills') {
      await runBattleFieldPipeline(cap, imageEl, allRegions, scene);
    } else {
      await runLineupRecognition(cap, imageEl, allRegions);
    }
    diagLog('flow', `识别链完成 scene=${scene} 耗时=${Date.now() - startedAt}ms`);
  } catch (e) {
    diagLog('flow', `识别链失败 耗时=${Date.now() - startedAt}ms err=${String(e)}`);
    // V62（F-38，用户 2026-10-03 破案线索「分辨率不对 ⇒ 跳过首发弹窗」）：标定失配等
    // 识别链失败 ⇒ 旧实现无条件推 state=error 面板，把**协议即推的真值面板**覆盖成
    // 错误视图（实锤：协议面板 17:04:11 显示，error 态 17:04:12 追推盖掉——2026-09-24
    // 只挡了 loading/result，error 态漏在门禁外）。修：面板已交付 ⇒ 只留痕不覆盖。
    if (isLineupPanelShownForThisSession()) {
      diagLog('flow', '识别失败但首发面板已交付（协议真值保持显示，不推 error 态，V62）');
      return;
    }
    await showLineupPanel(
      JSON.stringify({
        state: 'error',
        message: i18n.t('win_overlay_lineup_error_with_reason', {
          message: e instanceof Error ? e.message : String(e),
        }),
      }),
    );
  } finally {
    recognizing = false;
  }
}

/** 战场链（7B-1）：收起首发面板 → recognizeBattleField → pushBattleState 推镜像。 */
async function runBattleFieldPipeline(
  cap: WindowCapture,
  imageEl: HTMLImageElement,
  allRegions: RegionDefinition[],
  scene: BattleFieldScene,
): Promise<void> {
  // 战场链不占首发面板：收起 loading，反馈走 brief note + 战斗镜像卡本体
  await hideLineupPanel();
  const headIndex = await ensureHeadIndex();
  const { outcome, sourceHash } = await withTimeout(
    recognizeBattleField({
      imageEl,
      natW: cap.width,
      natH: cap.height,
      screenshotPath: cap.path || null,
      regions: allRegions.filter((r) => r.scene === scene),
      scene,
      headIndex,
      lastSourceHash: lastFieldHash,
      // E-20：本局协议真值白名单（空 = 全量匹配；未接协议时恒为空 → 行为 = 现状）。
      whitelist: getRecognitionWhitelist(),
    }),
    RECOGNIZE_TIMEOUT_MS,
  );

  if (outcome.kind === 'success') {
    lastFieldHash = sourceHash;
    lastFieldStateJson = fieldToBattleStateJson(outcome.result);
    // F-84 步骤 2：点球即时链（助手链）⇒ 标 assistant 来源（无显示会话不推 + 桥盖纪元戳）。
    await pushBattleState(lastFieldStateJson, { origin: 'assistant' });
    await showBriefNote(i18n.t('win_scan_field_push_ok'));
    return;
  }
  if (outcome.kind === 'skipped') {
    // 契约：skipped 复用上一次结果（同帧热键重按 / 镜像被手动隐藏时恢复显示）
    if (lastFieldStateJson) {
      // F-84 步骤 2：同助手链来源（assistant）。
      await pushBattleState(lastFieldStateJson, { origin: 'assistant' });
    } else {
      await showBriefNote(outcome.reason);
    }
    return;
  }
  await showBriefNote(outcome.reason);
}

/**
 * 首发识别链：场景区域识别 → result 面板（识别失败不静默丢弃）。
 *
 * 本局门禁（2026-09-18，对齐 Android `MainActivity.lineupPanelShownForThisSession`
 * :1893-1901 在**识别结果层**统一置位）：首发面板本局至多推一次，自动链与即时链共用
 * [`lineupPanelGate`]。旧实现即时链不参与门禁 ⇒ 进入战斗后残留的重复截图帧会把
 * **已过窗口期的错帧**重新推成 result 面板（用户实测症状：又弹一次首发界面、精灵全错）。
 */
async function runLineupRecognition(
  cap: WindowCapture,
  imageEl: HTMLImageElement,
  allRegions: RegionDefinition[],
): Promise<void> {
  if (isLineupPanelShownForThisSession()) {
    // 本帧被门禁拦下：**不推 loading 面板**（推了就没链来收起它，会卡「识别中」），
    // 已展示的面板（result / lead 态）保持不动，交回用户手动修正。
    diagLog('flow', '首发识别跳过：本局首发面板已推送（门禁），丢弃本帧防错帧覆盖');
    return;
  }
  // F-84（2026-10-16）：本局首发窗口已关（真实战斗卡已出）⇒ 不再新开面板（含 loading 态）——
  // 否则「识别中」空面板以不可见态推送（浮窗阶段已 battle）并置位一次性门禁，
  // 后续视觉 result 也整体让位（本局面板永久不可达；实机 17:24:51 即此链）。
  if (isLineupPanelWindowClosed()) {
    diagLog('flow', '首发识别跳过：本局首发窗口已关（战斗卡已出，F-84），丢弃本帧');
    return;
  }
  const regions = allRegions.filter((r) => r.scene === 'lineup_selection' && isMappedLineupRegion(r.id));
  if (regions.length === 0) throw new Error('无首发场景区域配置');
  // 「识别中」面板让用户感知（对齐参考端 v2 需求 1）；战场链不推（判别后即隐窗）。
  await showLineupPanel(JSON.stringify({ state: 'loading' }));
  const headIndex = await ensureHeadIndex();
  const results = await withTimeout(
    recognizeRegions({
      imageEl,
      natW: cap.width,
      natH: cap.height,
      screenshotPath: cap.path || null,
      regions,
      headIndex,
      // E-20：本局协议真值白名单（空 = 全量匹配；未接协议时恒为空 → 行为 = 现状）。
      whitelist: getRecognitionWhitelist(),
    }),
    RECOGNIZE_TIMEOUT_MS,
  );

  // ADR-119 P0：段位/分数区域 OCR 原值落盘（对表语料；失败不阻塞识别链）。
  noteRankOcr(results);
  await deliverLineupResults(cap, imageEl, allRegions, results, headIndex);
}

/**
 * 把一次首发识别结果交付到面板（**唯一交付漏斗**，即时链与自动开局轮询共用）。
 *
 * 序不可换：置位一次性门禁 → 构建载荷 → 登记最近载荷 → 推送。门禁必须早于推送
 * （推完即视为本局已交付），与 Android `MainActivity` 同序（见 `lineupPanelGate` 文件头）。
 */
async function deliverLineupResults(
  cap: WindowCapture,
  imageEl: HTMLImageElement,
  allRegions: RegionDefinition[],
  results: RecognitionPreviewResult[],
  headIndex: PhashEntry[],
): Promise<void> {
  // 置位须在推送**之前**（推完即视为本局已交付面板），与 Android 同序。
  await deliverLineupPanelJson(buildLineupPanelJson(cap, imageEl, allRegions, results, headIndex));
}

/** 构建设备无关的首发面板载荷 JSON（协议名单 + 视觉识别结果；不推送）。 */
function buildLineupPanelJson(
  cap: WindowCapture,
  imageEl: HTMLImageElement,
  allRegions: RegionDefinition[],
  results: RecognitionPreviewResult[],
  headIndex: PhashEntry[],
): string {
  const payload = {
    ...buildResultPayload(results, headIndex, probeStarterRandomSlots(imageEl, cap.width, cap.height, allRegions)),
    // V19（2026-09-23 用户反馈「首发浮窗错误的带入了错误的阵容」）：手动链（点球触发）
    // 补传协议名单——此前只有自动链传，手动链浮窗只能显示视觉名（实测大面积误识）。
    // 用户口径：协议为真值源，视觉在模型可用前只作取样。
    // V42：敌我**双侧**都传（旧实现敌方缺席 ⇒ 大师以下敌方视觉必错时浮窗无真值可显示）；
    // 名单源 = 0x132c 全量 12 只（簇升序 = 槽序），退回 0x3bc 白名单。
    protocolMyNames: getProtocolLineupNames('my'),
    protocolEnemyNames: getProtocolLineupNames('enemy'),
  };
  return JSON.stringify(payload);
}

/**
 * 交付一份已构建好的首发面板载荷（ADR-214：自动开局轮询捡到的结果由调用方在**会话开启后**
 * 才推——桥层对 assistant 来源有「无显示会话不推」闸门，先推会被丢弃）。
 */
export async function deliverLineupPanelJson(json: string): Promise<void> {
  markLineupPanelShownForThisSession();
  // V23：登记载荷（白名单后到时按最新协议名单重推）。
  setLastLineupPanelJson(json);
  await showLineupPanel(json);
}

// ── ADR-214：自动开局的首发呈现轮询 ────────────────────────────────────

/** 单个探测帧的判定结果（诊断用；阈值单源见 `AVATAR_MATCH_MIN_CONFIDENCE`）。 */
export interface StarterProbeAttempt {
  /** 我方 6 槽中达到可信门槛（`avatarMatchTrusted`）的槽数。 */
  myHits: number;
  /** 敌方 6 槽中达到可信门槛的槽数（仅观测，不参与判定——`0x3bc` 大师以下本就不可见）。 */
  enemyHits: number;
  /** 本次探测的整帧耗时（ms）。 */
  costMs: number;
}

/** 自动开局轮询结果。 */
export interface StarterProbeResult {
  /**
   * 已构建好的面板载荷（`null` = 一次都没识别成功，调用方应退回协议名单面板）。
   * 选取规则 = 历次探测中 `myHits` 最高的一帧（同分保留最早——先到先呈现）。
   */
  json: string | null;
  /** 最终选用那一帧的命中数。 */
  myHits: number;
  /** 探测次数 / 各次明细（日志与阈值标定用）。 */
  attempts: StarterProbeAttempt[];
  /** 提前结束原因；`null` = 用尽预算或 6/6 命中正常退出。 */
  abortReason: 'battle-started' | 'session-started' | 'panel-gate' | null;
}

/** 自动开局判定的默认预算与节奏（ADR-214 D3）。 */
export const STARTER_PROBE_DEFAULTS = {
  /** 总预算：超过即降级为协议名单面板（不无限轮询）。 */
  deadlineMs: 8_000,
  /** 首次等待：`0x3bc` 首帧 = 界面**打开**时刻，动画未走完时抓帧必低置信。 */
  firstDelayMs: 900,
  /** 重试退避（逐次 +200ms，末项循环）。 */
  retryDelaysMs: [700, 900, 1_100],
  /** 单次识别超时（远短于即时链 45s：这里失败可重试，不阻塞开局）。 */
  attemptTimeoutMs: 12_000,
  /** 判定「我方 6 只已完整呈现」所需的可信槽数 = 全 6。 */
  readyMyHits: 6,
} as const;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * 轮询首发界面直到「我方 6 只精灵已完整呈现」并返回可直接交付的面板载荷。
 *
 * 判据（ADR-214 D2）= 12 槽识别的**我方 6 槽全部达到可信门槛**（`avatarMatchTrusted`）；
 * 不做像素启发式（无标定基线，空槽的 pHash 兜底置信约 0.5，与真头像不可分）。
 *
 * 语义边界：
 * - 只读识别，**不推任何面板**（是否会话开启由调用方决定，桥层也有来源闸）；
 * - `shouldAbort()` 在每次等待/识别前检查（对局已开始 / 用户已手动开局 / 新局边界）；
 * - 任何一次探测抛错不算失败，继续退避重试（识别是 best-effort）。
 */
export async function probeStarterLineupPanel(opts?: {
  deadlineMs?: number;
  firstDelayMs?: number;
  retryDelaysMs?: readonly number[];
  attemptTimeoutMs?: number;
  readyMyHits?: number;
  shouldAbort?: () => boolean;
}): Promise<StarterProbeResult> {
  const deadlineMs = opts?.deadlineMs ?? STARTER_PROBE_DEFAULTS.deadlineMs;
  const firstDelayMs = opts?.firstDelayMs ?? STARTER_PROBE_DEFAULTS.firstDelayMs;
  const retryDelaysMs = opts?.retryDelaysMs ?? STARTER_PROBE_DEFAULTS.retryDelaysMs;
  const attemptTimeoutMs = opts?.attemptTimeoutMs ?? STARTER_PROBE_DEFAULTS.attemptTimeoutMs;
  const readyMyHits = opts?.readyMyHits ?? STARTER_PROBE_DEFAULTS.readyMyHits;
  const shouldAbort = opts?.shouldAbort ?? (() => false);

  const startedAt = Date.now();
  const attempts: StarterProbeAttempt[] = [];
  let best: { json: string; myHits: number } | null = null;
  let abortReason: StarterProbeResult['abortReason'] = null;

  if (isLineupPanelShownForThisSession() || isLineupPanelWindowClosed()) {
    return { json: null, myHits: 0, attempts, abortReason: 'panel-gate' };
  }
  await sleep(firstDelayMs);
  for (let i = 0; ; i += 1) {
    if (shouldAbort()) {
      abortReason = 'session-started';
      break;
    }
    if (Date.now() - startedAt > deadlineMs) break;
    const t0 = Date.now();
    try {
      const cap = await captureTargetWindow(getTargetProcessName(), { includeDataUrl: true });
      const allRegions = await loadCaptureRegions(cap.width, cap.height);
      const regions = allRegions.filter(
        (r) => r.scene === 'lineup_selection' && /^(left|right)_pet_[1-6]_avatar$/.test(r.id) && r.ratio.width_ratio > 0,
      );
      if (regions.length === 0) throw new Error('无首发头像区域配置');
      const imageEl = await decodeImage(cap.data_url);
      const headIndex = await ensureHeadIndex();
      const results = await withTimeout(
        recognizeRegions({
          imageEl,
          natW: cap.width,
          natH: cap.height,
          screenshotPath: cap.path || null,
          regions,
          headIndex,
          whitelist: getRecognitionWhitelist(),
        }),
        attemptTimeoutMs,
      );
      const trusted = (side: 'left' | 'right'): number =>
        Array.from({ length: 6 }, (_, slot) => `${side}_pet_${slot + 1}_avatar`).filter((id) => {
          const r = results.find((x) => x.regionId === id);
          if (!r) return false;
          const name = (r.matchedName ?? r.bestCandidateName ?? '').trim();
          return name.length > 0 && avatarMatchTrusted(r.confidence);
        }).length;
      const myHits = trusted('left');
      const enemyHits = trusted('right');
      attempts.push({ myHits, enemyHits, costMs: Date.now() - t0 });
      diagLog(
        'auto-start',
        `首发呈现探测 #${i + 1}：我方 ${myHits}/6 敌 ${enemyHits}/6 可信（${attempts[i].costMs}ms）`,
      );
      if (!best || myHits > best.myHits) {
        best = { json: buildLineupPanelJson(cap, imageEl, allRegions, results, headIndex), myHits };
      }
      if (myHits >= readyMyHits) break;
    } catch (e) {
      attempts.push({ myHits: 0, enemyHits: 0, costMs: Date.now() - t0 });
      diagLog('auto-start', `首发呈现探测 #${i + 1} 失败（不阻断）：${String(e)}`);
    }
    const wait = retryDelaysMs[Math.min(i, retryDelaysMs.length - 1)];
    if (Date.now() - startedAt + wait > deadlineMs) break;
    await sleep(wait);
  }
  diagLog(
    'auto-start',
    `首发呈现轮询结束：命中 ${best?.myHits ?? 0}/6，探测 ${attempts.length} 次，` +
      `耗时 ${Date.now() - startedAt}ms${abortReason ? `，提前结束=${abortReason}` : ''}`,
  );
  return { json: best?.json ?? null, myHits: best?.myHits ?? 0, attempts, abortReason };
}

// ── 面板回传消费（7B-3，2026-09-18 对齐 Android ADR-032 S2a）：确认 = 首发分析 + 纠正帧补采 ──

/** LineupConfirmResult 形状（LineupPanel confirmJson 回传；宽松解析）。
 * 批10B-3③：槽级 isRandom 随确认载荷回传（对齐 Android 面板载荷 put("isRandom")）。 */
interface LineupConfirmPayload {
  myLeadSlot?: number;
  enemyLeadSlot?: number;
  myLineup?: Array<{ name?: string; form?: string; isRandom?: boolean }>;
  enemyLineup?: Array<{ name?: string; form?: string; isRandom?: boolean }>;
  enemyHidden?: boolean;
  /** 浮窗选中的带入队 id（2026-10-19；缺失 = 主窗按名字匹配）。 */
  myTeamId?: string | null;
  /**
   * 2026-11-01：面板是否有**用户手改**（`touchedSlotsRef` 非空）。
   * `false`/缺省 = 只是确认视觉识别结果 ⇒ 名/形态**不得**回写真值层（CORR-RECOG-014）。
   */
  corrected?: boolean;
}

/** 首发分析的输入（面板确认路径与「敌方名单后到」补全路径共用，禁两份口径）。 */
interface StarterAnalysisInput {
  myNames: Array<string | null>;
  myForms: Array<string | null>;
  enemyNames: Array<string | null>;
  enemyForms: Array<string | null>;
  enemyHidden: boolean;
  myTeamId: string | null;
}

/**
 * 跑一次首发分析并留档（ADR-369：开局生成 + 军师 tab 常驻 + 对局后可回看）。
 * 先验分析异常时回退速度线。两条调用路径共用：
 * - 面板确认 / 超时自动确认（`handleAnalyzeLineup`）；
 * - 敌方名单后到补全重算（`refreshStarterAnalysisForLateEnemy`，ADR-404 C）。
 */
async function runStarterAnalysis(
  input: StarterAnalysisInput,
): Promise<{ text: string; sections: StarterAnalysisSection[] }> {
  const known = (list: Array<string | null>): number => list.filter((n) => !!n).length;
  const mySummary = `我方 ${known(input.myNames)}/6`;
  const enemySummary = input.enemyHidden
    ? '敌方 不可见（先验）'
    : `敌方 ${known(input.enemyNames)}/6`;
  try {
    // 2026-10-19 用户口径：首发分析 = 双方阵容先验（环境首发率/热门阵容 + 本地历史
    // 首发与首回合动作 + 双方配置/使用率假设）→ 引擎对位。旧速度线文案只作兜底。
    // ★ ADR-369：分析结果留存到本地仓（展示/复盘资料，不是真值——L1-019 先验必须随附来源）。
    const rich = await buildStarterLineupAnalysis(input);
    recordStarterAnalysis({
      mySummary,
      enemySummary,
      recommendedSlot: rich.recommendedSlot,
      text: rich.text,
      dataNotes: rich.dataNotes,
      sections: rich.sections,
    });
    return { text: rich.text, sections: rich.sections };
  } catch (e) {
    diagLog(
      'flow',
      `首发先验分析异常，回退速度线：${e instanceof Error ? e.message : String(e)}`,
    );
    const byName = buildCatalogNameIndex(await loadPetCatalog());
    const formOf = (n: string | null): PetFormEntry | undefined =>
      n ? byName.get(catalogNameKey(n))?.form : undefined;
    const myEntries: SpeedLineEntry[] = input.myNames
      .map(formOf)
      .filter((f): f is PetFormEntry => f != null)
      .map((form) => ({ form, natureName: null }));
    const enemyForms = input.enemyHidden
      ? []
      : input.enemyNames.map(formOf).filter((f): f is PetFormEntry => f != null);
    const data = buildSpeedLineData(myEntries, enemyForms);
    const fallback =
      input.enemyHidden && myEntries.length > 0
        ? enemyHiddenLeadText(data.myPoints)
        : generateLeadSuggestion(data.myPoints, data.enemyRanges);
    const text = typeof fallback === 'string' ? fallback : renderI18nText(fallback);
    // 降级也留痕（回看时可分辨「完整分析」vs「速度线兜底」）。
    recordStarterAnalysis({
      mySummary,
      enemySummary,
      recommendedSlot: null,
      text,
      dataNotes: ['分析降级：先验分析异常，速度线兜底（信息来源弱）'],
      sections: [],
    });
    return { text, sections: [] };
  }
}

/** 浮窗「确认」→ 首发分析 + 纠正帧补采（对齐 Android handleAnalyzeLead:2686-2818）：
 * - 速度线首发建议（web-app speedLineCore.generateLeadSuggestion）→ lead_analysis 态；
 * - 面板 12 槽 = 人工纠偏后的「正确标签」，随纠正帧入队（scene=starter_select_corrected，
 *   主窗常驻挂载点补采，浮窗不重复建样本贡献器实例；失败静默不阻断分析）。
 * 原「确认 → 建队导出」出口已废弃（对齐 Android :528-533：首发预测 ≠ 首发选择）。 */
async function handleAnalyzeLineup(json: string): Promise<void> {
  try {
    const confirm = JSON.parse(json) as LineupConfirmPayload;
    const namesOf = (list?: Array<{ name?: string }>): Array<string | null> =>
      (list ?? []).slice(0, 6).map((p) => (p?.name ?? '').trim() || null);
    const myNames = namesOf(confirm.myLineup);
    const enemyNames = namesOf(confirm.enemyLineup);

    // F-44③（2026-10-07 晚实锤「妙脆角→迪莫修正没传播」）：确认载荷 = 人工修正后的
    // 12 槽正确标签（金标准）——同步进协议真值名单链。**该口径已按用户 2026-11-01 指令废止**。
    //
    // 用户口径（2026-11-01）：「**首发的面板现在不管改不改都只作为参考不作为真值代入**」。
    // 背景：F-44③ 的立论是「确认=人工改过」，但 ADR-214 自动开局把视觉识别结果**预填**进面板，
    // 用户点确认 ≠ 改过；实机 2026-11-01 用未编辑的确认把错位视觉名单（多槽重名、丢宠）当金标准
    // 写进真值层，覆盖了同一时刻完整正确的 0x3bc 名单 ⇒ 出战名/施法归属/技能面全线错位
    // （CORR-RECOG-053 / CORR-BATTLE-038）。
    // 现口径：**面板一律只读参考**——名/形态都不回写真值层（真值只认协议）；面板内容仍用于
    // 纠正样本采集与首发分析（下方流程不变）。
    diagLog(
      'lineup',
      `首发面板仅参考（不作真值代入，用户口径 2026-11-01；corrected=${String(confirm.corrected === true)}）`
        + `——我方[${myNames.map((n) => n ?? '-').join('、')}] 仅入样本/分析，不改协议名单`,
    );

    const myForms = (confirm.myLineup ?? []).slice(0, 6).map((p) => (p?.form ?? '').trim() || null);
    const enemyFormList = (confirm.enemyLineup ?? []).slice(0, 6).map((p) => (p?.form ?? '').trim() || null);
    // ADR-404 C：分析计算与「敌方名单后到」补全路径共用 `runStarterAnalysis`（单点）。
    const { text: analysisText, sections: analysisSections } = await runStarterAnalysis({
      myNames,
      myForms,
      enemyNames,
      enemyForms: enemyFormList,
      enemyHidden: confirm.enemyHidden === true,
      myTeamId: confirm.myTeamId ?? null,
    });
    // F-55（用户口径 2026-10-08：点「好」的瞬间首发面板使命结束）：修正已入真值仓
    //（noteStarterCorrection）、首发建议改走**胶囊提示**，面板立即收起——数据连续性
    // 由仓承担，显示生命周期与数据解耦（旧 lead_analysis 态废除）。
    const analysisRendered: string =
      typeof analysisText === 'string' ? analysisText : renderI18nText(analysisText);
    // F-85 晚批 #2a（2026-10-16 用户口径）：确认后**先呈现首发推荐**（面板 lead 态），
    // 点「好的」才收起面板进战斗浮层——恢复「确认 → 分析 → 好的 → 战斗」四拍（旧 F-55
    // 「点好即收 + 胶囊」被用户明确改口：首发推荐需要面板承载，胶囊承载不住）。
    // 「好的」出口零改动：lead 态按钮走 onCancel → onLineupCanceled（hide + 推协议战斗卡）。
    diagLog('flow', `首发确认：转 lead 态（首发推荐呈现）｜首发建议：${analysisRendered}`);
    const leadJson = ((): string | null => {
      try {
        const base = JSON.parse(getLastLineupPanelJson() ?? '{}') as Record<string, unknown>;
        // ADR-132 P0-①b（2026-10-16 实机「点完改完青霜之后，下个界面首发分析又变成青霜」
        // 定因）：lead 载荷此前复用**确认前**的 result 基准（槽名 = 修正前昵称/旧值）⇒ 首发
        // 分析页显示回旧名。此处以确认载荷的**修正名/形态**（金标准，F-44③ 同源）回填基准
        // 槽位——面板编辑态所见即分析页所见（禁两套名字）。
        const patchSide = (
          key: 'my' | 'enemy',
          list?: Array<{ name?: string; form?: string }>,
        ): void => {
          const sides = base.sides as
            | { my?: Array<Record<string, unknown>>; enemy?: Array<Record<string, unknown>> }
            | undefined;
          const arr = sides?.[key];
          if (!arr || !list) return;
          list.slice(0, 6).forEach((p, i) => {
            const cell = arr[i];
            if (!cell) return;
            const name = (p?.name ?? '').trim();
            if (name) {
              cell.name = name;
              cell.success = true;
            }
            const form = (p?.form ?? '').trim();
            if (form) cell.form = form;
          });
        };
        patchSide('my', confirm.myLineup);
        if (!confirm.enemyHidden) patchSide('enemy', confirm.enemyLineup);
        return JSON.stringify({
          ...base,
          state: 'lead_analysis',
          analysisText: analysisRendered,
          ...(analysisSections ? { analysisSections } : {}),
          // ADR-404 C：记下本次分析所用的敌方名单 / 分析当时的协议敌方名单 / 带入队 id——
          // 「敌方名单后到」补全重算的比对基准（协议前后比，不受用户手改槽名影响）。
          analysisEnemyNames: enemyNames,
          analysisProtocolEnemyNames: getProtocolLineupNames('enemy'),
          analysisMyTeamId: confirm.myTeamId ?? null,
        });
      } catch {
        return null;
      }
    })();
    if (leadJson) {
      // 关键：基准载荷同步换新——否则名单重推 repushLineupProtocolNames 会拿旧 result
      // 载荷把面板从 lead 态拽回 result 态（勘察标注的最易踩坑）。
      setLastLineupPanelJson(leadJson);
      await showLineupPanel(leadJson);
    } else {
      // 基准载荷不可读（异常）→ 保持旧行为（胶囊 + 收面板 + 即时推卡），不阻断。
      await showBriefNote(analysisRendered);
      await hideLineupPanel();
      // F-56③（用户实锤：点好后战斗卡不立即出现，等战场加载才有——回到老版本观感）：
      // 确认即推**协议战斗卡**（名单/命格骨架即刻上屏，不等引擎播种/战场识别）。
      await pushProtocolOnlyBattleState('首发确认即时');
    }

    // 批10B-2 纠正帧 relay：把含槽级 isRandom 的 12 槽确认载荷交主窗常驻挂载点补采
    // corrected 帧（主窗持有样本贡献器单例与对局中抑制真相源）。异常静默不阻断分析。
    try {
      await emit(EV_ASSISTANT_CORRECTED_SAMPLE, {
        json: JSON.stringify({
          myLineup: confirm.myLineup ?? [],
          enemyLineup: confirm.enemyLineup ?? [],
        }),
      });
    } catch {
      /* 广播失败静默（样本链路不阻断首发分析） */
    }
  } catch {
    // 推演异常兜底（F-55：同样收起面板走胶囊——使命已在点好时结束，占位面板不再复现）
    diagLog('flow', `首发确认：推演异常（面板收起，建议走日志）`);
    await showBriefNote(i18n.t('win_overlay_lineup_analysis_na'));
    await hideLineupPanel();
  }
}

/** 敌方不可见时的首发建议（速度线我方侧可比、无敌方区间；文案风格对齐 generateLeadSuggestion）。 */
function enemyHiddenLeadText(myPoints: SpeedPoint[]): string {
  const fastest = myPoints.reduce((a, b) => (b.speed > a.speed ? b : a));
  const name = fastest.formName ? `${fastest.petName}（${fastest.formName}）` : fastest.petName;
  return `敌方阵容不可见，建议由速度最高的 ${name} 首发（速度 ${fastest.speed}），保留换人余地。`;
}

/**
 * ★ ADR-404 C（用户拍板 2026-11-24「首发面板：第 6 只后到时自动补上」）：
 * 敌方名单后到 ⇒ **已呈现的首发分析按完整名单自动重算**。
 *
 * 背景（实机 UTC 2026-11-24 13:04–13:05）：大师以下 0x3bc 首发帧只给敌方 5 只，第 6 只
 * 随 creature 揭示后到。面板槽位由 `repushLineupProtocolNames` 更新；但分析是确认时算一次
 * 就存档的（军师 tab 常驻、对局后可回看），不补 ⇒ 一直停在「敌方 5/6」的结论上。
 *
 * 口径：
 * - 只在「分析已呈现（`state=lead_analysis`）**且**敌方已知名**增加**」时重算——名字被
 *   改写但数量不变不走这里（那属于修正链，不是「后到」）；
 * - 已确认的槽名**保留**（含用户手改），只把新揭示的名字填进空位——补全不是覆盖；
 * - **不重发纠正样本**：样本是用户确认动作的产物，自动补全不是确认（防重复入样本）；
 * - 重算后更新面板上的分析文案与留档（`recordStarterAnalysis`，最新一份为完整名单版）。
 *
 * @returns 是否发生了重算。
 */
export async function refreshStarterAnalysisForLateEnemy(why: string): Promise<boolean> {
  const json = getLastLineupPanelJson();
  if (!json) return false;
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return false;
  }
  if (payload.state !== 'lead_analysis') return false;
  // 判定单点（零依赖纯函数，可单测）：协议名单前后比 ⇒ 新名字填空位；不构成后到 ⇒ null。
  const used = slotNamesOf(payload.analysisEnemyNames);
  const enemyNames = mergeLateEnemyNames(
    used,
    payload.analysisProtocolEnemyNames,
    payload.protocolEnemyNames,
  );
  if (!enemyNames) return false;
  const sides = payload.sides as
    | { my?: Array<{ name?: string; form?: string }>; enemy?: Array<{ form?: string }> }
    | undefined;
  const myNames = Array.from({ length: 6 }, (_, i) => {
    const n = sides?.my?.[i]?.name ?? '';
    return n.trim() || null;
  });
  const myForms = Array.from({ length: 6 }, (_, i) => (sides?.my?.[i]?.form ?? '').trim() || null);
  const enemyForms = Array.from({ length: 6 }, (_, i) => {
    const proto = Array.isArray(payload.protocolEnemyForms) ? payload.protocolEnemyForms[i] : undefined;
    const slot = sides?.enemy?.[i]?.form ?? '';
    return (typeof proto === 'string' && proto.trim()) || slot.trim() || null;
  });
  const myTeamId = typeof payload.analysisMyTeamId === 'string' ? payload.analysisMyTeamId : null;
  const before = knownCount(used);
  const after = knownCount(enemyNames);
  const { text, sections } = await runStarterAnalysis({
    myNames,
    myForms,
    enemyNames,
    enemyForms,
    enemyHidden: payload.enemyHidden === true && after < 2,
    myTeamId,
  });
  const nextJson = JSON.stringify({
    ...payload,
    analysisText: text,
    analysisSections: sections,
    analysisEnemyNames: enemyNames,
  });
  setLastLineupPanelJson(nextJson);
  await showLineupPanel(nextJson);
  diagLog(
    'lineup',
    `首发分析补全重算（${why}）：敌方 ${before}/6 → ${after}/6（名单后到，按完整名单重算；已确认槽名保留，不重发纠正样本）`
      + `｜新增[${newlyRevealedNames(used, enemyNames).join('、')}]`,
  );
  return true;
}

// ── 图鉴目录匹配 → 建队交接（首发确认与扫描页建队出口共用，防双轨漂移） ──

/** 我方 6 槽精灵名 → TeamSlot[]（未命中/空名槽 pet=null；TeamScanHandoff.slots 契约）。 */
export async function buildTeamSlotsFromNames(names: Array<string | null>): Promise<TeamSlot[]> {
  const byName = buildCatalogNameIndex(await loadPetCatalog());
  const stamp = Date.now();
  return Array.from({ length: 6 }, (_, i) => {
    const slotId = `slot_${stamp}_${i}`;
    const name = names[i] ?? null;
    const hit = name ? byName.get(catalogNameKey(name)) : undefined;
    if (!hit) return { slotId, pet: null };
    return {
      slotId,
      pet: {
        familyId: hit.family.id,
        name: hit.form.petName || hit.family.name,
        iconUrl: petAvatarUrl(hit.family.name, hit.form),
        formId: hit.form.formId,
        nature: null,
        skills: [],
      },
      slotType: 'normal' as const,
      randomType: null,
    };
  });
}

// ── 纠正帧槽位映射（批10B-2/10B-3④：浮窗确认 relay 与扫描页确认出口共用单源） ──

/**
 * 一侧槽名（+槽级随机标记+可选勾选过滤）→ buildCorrectedLabels 入参槽位数组。
 * 随机槽强制清名（对齐 Android 面板随机占位 name 恒空；labels 侧仅落 is_random）；
 * 未勾选槽与空名非随机槽留空（buildCorrectedLabels 侧跳过，Android appendCorrectedSlots
 * 空名 continue 同语义）。浮窗确认链（checked 缺省=全保留）与扫描页纠正链（传勾选态）共用。
 */
export function toCorrectedSlotInputs(
  names: ReadonlyArray<string | null>,
  isRandom: ReadonlyArray<boolean> | undefined,
  isChecked?: (i: number) => boolean,
): CorrectedSlotInput[] {
  return names.map((n, i) => {
    const random = isRandom?.[i] === true;
    const keep = isChecked ? isChecked(i) : true;
    return {
      name: random || !keep ? '' : (n ?? '').trim(),
      form: '',
      isRandom: random,
    };
  });
}

// ── 识别管线公共件 ─────────────────────────────────────────────────────

/** data_url → 解码完成的 HTMLImageElement（pHash 裁剪管线入参；W51 起自动轮询哨兵复用）。 */
export function decodeImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('截图解码失败'));
    img.src = dataUrl;
  });
}

/**
 * 由截图分辨率推导候选标定文件名（精确档位 → 同族就近分辨率 → 跨族宽高比就近）。
 *
 * 单源（2026-09-16 去重）：扫描页（`DesktopAssistantScanPage`）、自动轮询
 * （`assistantAutoPoller` 经 `loadCaptureRegions`）与冒烟（`smoke_10b.ts` §4b）
 * 共用本函数——扫描页原有同名局部副本（宽高比距离排序），两处行为分叉会
 * 导致「同一截图走哪条路径选到不同档位」，已删除副本改为 import。
 *
 * 排序三级（2026-09-16 修 tie-break 缺陷）：
 * 1. 精确档位（`suggestRegionsFilename`）永远第一：命中已注册分辨率时直接读该档，
 *    并允许用户在 `regions_override/` 下按当前分辨率热更同名文件；
 * 2. 同族优先：家族由宽高比吸附判定（`snapFamily`），族内比例可迁移性最高，
 *    须先于跨族候选尝试；
 * 3. 族内按「分辨率距离」而非「宽高比距离」：同族多档宽高比完全相等时
 *    （如 1680x1050 / 1920x1200 / 2560x1600 同为 1.6），宽高比距离恒为 0 而并列，
 *    稳定排序会退化为 `CALIB_FILES` 原序 —— 实测 1924x1247 因此误选 1680x1050
 *    （同族两档 78 个区域中 46 个比例不同，选错档位直接造成坐标错位）。
 *    改用分辨率距离后 1924x1247 → 1920x1200（差 4×47），符合「就近」本意。
 * 跨族候选仍按宽高比距离兜底（避免按分辨率距离跨界选到别的平台 / 宽高比家族）。
 */
export function candidateProfileFiles(natW: number, natH: number): string[] {
  const first = suggestRegionsFilename(natW, natH);
  const aspect = natW / natH;
  const family = snapFamily(aspect, platformFromScreenshotSize(natW, natH));
  const rest = CALIB_FILES.filter((f) => f.file !== first)
    .sort((a, b) => {
      const inFamilyA = family != null && a.family === family ? 0 : 1;
      const inFamilyB = family != null && b.family === family ? 0 : 1;
      if (inFamilyA !== inFamilyB) return inFamilyA - inFamilyB;
      if (inFamilyA === 0) {
        const dist = Math.hypot(a.w - natW, a.h - natH) - Math.hypot(b.w - natW, b.h - natH);
        if (dist !== 0) return dist;
      }
      return Math.abs(a.w / a.h - aspect) - Math.abs(b.w / b.h - aspect);
    })
    .map((f) => f.file);
  return [first, ...rest];
}

/** 本闭环消费的首发区域（12 槽头像 + 双方排名；player_id 等其余首发区域不参与面板载荷；
 * W51 起自动轮询首发链复用同口径）。 */
export function isMappedLineupRegion(id: string): boolean {
  return (
    /^(left|right)_pet_[1-6]_avatar$/.test(id) ||
    id === 'left_player_rank' ||
    id === 'right_player_rank'
  );
}

/** 加载标定档位并返回全场景区域（default_assets_config_dir + load_region_config 候选链；
 * 全场景摊平供 detectScene 判别 + 战场/首发链各自过滤；W51 起自动轮询复用单源）。
 * 批10B-4：改走 loadRegionConfigWithOverride —— regions_override 热更目录优先直读
 * （不缓存，手动放置/热更即生效），回退同名内置文件；对齐 Android RegionConfigLoader
 * override 优先语义（与扫描页 loadProfile 先例同源，原直读实现与热更注释不符已纠正）。
 *
 * 几何不匹配防护（2026-09-16 新增）：候选链的「就近档位」兜底原先**静默**套用不相符
 * 比例（游戏窗口改尺寸 / 切全屏 / 采到非游戏窗口时比例全线错位，邻域文本被 OCR 读出
 * 并误判场景；回放实测 21 帧异构几何中 8 帧因此误判 battle_7skills）。现于返回前校验：
 * 档位文件名即当前分辨率（`(${natW}x${natH})`，含用户 override 自标定档）→ 几何自洽；
 * 否则须落在 `matchCalibGeometry` 近档容差内（2%，仅覆盖取整级偏差；`1924x1247` /
 * `1915x1244` 这类已弃用采集路径的几何已不再放行——旧 5% 容差曾放行 4 帧误判），
 * 超容差抛 `CalibrationGeometryMismatchError`（显式失效，不降级到更差候选）。判据链
 * `detectScene` 与本函数返回契约不变。 */
/** 同宽高比迁移日志节流（每进程一次）。 */
let aspectMigrationLogged = false;

export async function loadCaptureRegions(natW: number, natH: number): Promise<RegionDefinition[]> {
  const dir = await invoke<string>('default_assets_config_dir');
  if (!dir) throw new Error('标定资产目录缺失');
  const geometry = matchCalibGeometry(natW, natH);
  let lastErr = '无可用标定档位';
  for (const fname of candidateProfileFiles(natW, natH)) {
    try {
      const text = await loadRegionConfigWithOverride(dir, fname);
      const config = parseConfig(text);
      const regions = Object.entries(config.regions).map(([id, r]) => ({ id, ...r }));
      if (regions.length === 0) continue;
      if (!regionFileAllowed(natW, natH, fname, geometry)) {
        throw new CalibrationGeometryMismatchError(natW, natH, geometry);
      }
      // 同宽高比迁移留痕（2026-11-15）：局16 用户 640×480 客户区（4:3）实机 ⇒ 表里无该档，
      // 迁移 1280×960 的比例。每进程一次，便于日志直接判定「在用哪份表」。
      if (
        !geometry.trusted
        && !fname.includes(`(${natW}x${natH})`)
        && geometry.aspectEntry
        && geometry.aspectEntry.file === fname
        && !aspectMigrationLogged
      ) {
        aspectMigrationLogged = true;
        diagLog(
          'vision',
          `比率迁移：截图 ${natW}x${natH}（宽高比 ${(natW / natH).toFixed(3)}）→ 套用 ${fname} 的比例`
            + `（比率差 ${(Math.abs(geometry.aspectEntry.w / geometry.aspectEntry.h - natW / natH) / (natW / natH) * 100).toFixed(2)}%；`
            + '同 aspect 下区域表按比例与像素尺寸无关）',
        );
      }
      return regions;
    } catch (e) {
      // 几何失配立即上抛（后续候选分辨率只会更差；不静默降级）
      if (e instanceof CalibrationGeometryMismatchError) throw e;
      lastErr = String(e);
    }
  }
  throw new Error(lastErr);
}

/** 头像特征索引懒加载（失败回落空索引：头像槽全低置信，rank OCR 不受影响）。 */
async function ensureHeadIndex(): Promise<PhashEntry[]> {
  if (headIndexCache) return headIndexCache;
  try {
    headIndexCache = await loadHeadPhashIndex();
  } catch {
    headIndexCache = [];
  }
  // 2026-10-28：同 `assistantAutoPoller.ensureHeadIndex` —— 首发链自己加载索引时也要把
  // 图鉴名注册进视觉名闭集，否则点球/热键单帧链的显示名没有闭集可查（裸 OCR 直上卡）。
  registerVisionNamePoolFromHeadIndex(headIndexCache);
  return headIndexCache;
}

/** 解析区域 id → 槽位归属（left=我方 / right=敌方，`left_pet_3_avatar` → 我方槽 2）。 */
function slotOf(regionId: string): { side: 'my' | 'enemy'; slot: number } | null {
  const m = regionId.match(/^(left|right)_pet_([1-6])_avatar$/);
  if (m) return { side: m[1] === 'left' ? 'my' : 'enemy', slot: Number(m[2]) - 1 };
  return null;
}

/** 识别结果 → 面板 result 载荷（形状对齐参考端 LineupRecognitionResult.toPanelPayloadJson；
 * W51 起自动轮询首发链复用单源）。批10B-3②：槽级 isRandom 透传（对齐 Android
 * buildLineupPanelPayload put("isRandom")；证据源 = random_mark 问号角标像素探针，
 * 未标定档位恒 false 不硬造）。
 *
 * B1-4：载荷恒带 `truth_used` / `display_source` 溯源（D-06 混源收敛；本载荷显示值来自
 * 识别链，注入协议白名单时 = `'vision+protocol'`，否则缺省 `'vision'`）。**仅溯源**，
 * 不改显示值选择（仍由 B1-1 白名单注入 / B1-2 闸门决定）。 */
export function buildResultPayload(
  results: RecognitionPreviewResult[],
  headIndex: PhashEntry[],
  randomSlots?: StarterRandomSlots,
): Record<string, unknown> {
  const sides = {
    my: Array.from({ length: 6 }, (_, slot) => ({ slot, name: '', confidence: 0, success: false })),
    enemy: Array.from({ length: 6 }, (_, slot) => ({ slot, name: '', confidence: 0, success: false })),
  };
  let myRank: number | undefined;
  let enemyRank: number | undefined;

  for (const r of results) {
    const pos = slotOf(r.regionId);
    if (pos) {
      // 头像 pHash 兜底语义（对齐参考端）：success=false 仍提供最佳猜测名
      const target = sides[pos.side][pos.slot];
      target.name = (r.matchedName ?? r.bestCandidateName ?? '').trim();
      target.confidence = r.confidence;
      target.success = r.success;
      continue;
    }
    if (r.regionId === 'left_player_rank' || r.regionId === 'right_player_rank') {
      const rank = Number.parseInt(r.recognizedText ?? '', 10);
      if (Number.isFinite(rank)) {
        if (r.regionId === 'left_player_rank') myRank = rank;
        else enemyRank = rank;
      }
    }
  }

  // 随机槽标记：问号角标命中 → isRandom=true（面板显示「随机」并随确认载荷回传）
  if (randomSlots) {
    sides.my.forEach((p, i) => {
      if (randomSlots.mySlots[i] === true) (p as Record<string, unknown>).isRandom = true;
    });
    sides.enemy.forEach((p, i) => {
      if (randomSlots.enemySlots[i] === true) (p as Record<string, unknown>).isRandom = true;
    });
  }

  const mySuccessCount = sides.my.filter((p) => p.success).length;
  const enemySuccessCount = sides.enemy.filter((p) => p.success).length;
  // 敌方不可见推断（对齐参考端）：我方有成功识别且敌方全失败
  // 2026-10-21（用户口径）：**大师以下由协议判定**（0x3bc 敌方 <6 只）——视觉链路在
  // 大师下本来就看不清，不能等 OCR 全失败才判；否则会把视觉误读/历史代入当敌方名单。
  // 2026-11-01 用户实机（「敌方阵容已通过协议可见，面板却仍勾着『敌方阵列不可见』」）：
  // **协议名单优先**——协议已给出敌方 ≥5 只名（0x3bc 开局全名单）就一律视为可见，
  // 段位门控/视觉全失败只在**协议也没有**时生效（L1-019：协议=基线，视觉=取样）。
  const protoEnemyCount = getProtocolLineupNames('enemy').filter((n) => !!String(n ?? '').trim()).length;
  // 2026-11-02 实机（「出现奇怪的精灵」）：协议名单未到（如密钥丢失整局无协议）时，面板显示的是
  // **纯视觉推测**——必须显式标注，不能当事实呈现（用户口径：视觉只作辅助）。
  const protoMyCount = getProtocolLineupNames('my').filter((n) => !!String(n ?? '').trim()).length;
  const enemyHidden =
    protoEnemyCount < 5 &&
    ((mySuccessCount > 0 && enemySuccessCount === 0) || isEnemyLineupHiddenAtStart());
  // 面板编辑候选列表：head_big 索引的精灵名去重排序（桌面识别链现无全图鉴名单来源）
  const petList = [...new Set(headIndex.map((e) => e.petName))].sort();

  return {
    state: 'result',
    myLineup: sides.my,
    enemyLineup: sides.enemy,
    ...(myRank !== undefined ? { myRank } : {}),
    ...(enemyRank !== undefined ? { enemyRank } : {}),
    petList,
    enemyHidden,
    // 2026-11-10：首发帧 opponent.uin 缺席 ⇒ 疑似 AI 对手；结算帧 ai_desc 才是硬确认。
    enemyIsAi: getEnemyApproxAi().approxAi,
    // 视觉推测标记：协议我方名单不足 ⇒ 面板顶部提示「视觉推测，仅供参考」。
    visionOnly: protoMyCount < 5,
    ...visionChainTruthTrace(),
  };
}

/** Promise 超时包裹（识别链路整体预算，超时走 error 面板而非永久 loading）。 */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('识别超时')), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}
