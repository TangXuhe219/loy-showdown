/**
 * 悬浮助手自动识别轮询循环（W51/9A-3，对齐 Android AutoRecordPoller.kt 三态节奏移植）
 * + 会话状态机驱动（9A-2 消费方）+ 横幅引擎级推进对接（9A-4）。
 *
 * 节奏控制（AutoRecordPoller，档位常量照抄 Android）：
 * - 三态 tick：ENTERED（截图/识别在途，防重入 + 4s 看门狗自愈）/ FRAME_SKIPPED
 *   （dHash 哨兵判定画面无变化，跳过识别 → 哨兵档快速下一轮）/
 *   CAPTURE_UNAVAILABLE（截图后端暂不可用 → COARSE 档慢速重试，不弹打扰）；
 * - 场景自适应节奏：对局内 → 200ms 哨兵档；对局外 → 3s 粗判档；
 *   连续 5 轮未识别到对局 → 8s 空闲降频（省电 + 防作弊暴露面，桌面同源语义）；
 * - 仅目标前台轮询：EV_ASSISTANT_FOREGROUND 门禁（Rust 前台检测线程已有），
 *   离开前台立即暂停；start() 强制 active=true（Android 2026-08-31 修复同源：
 *   用户启动即视为已在游戏，不等首轮前台事件）。
 *
 * 热键启停（9A-3 语义改造）：Rust 侧热键按下广播 `loy:assistant:auto-toggle`
 * （同时保留一次单发截图广播作即时反馈），本模块消费 toggle 启停循环。
 *
 * 单帧管线（runPollCycle）：截图 → 全帧 dHash 哨兵 → detectScene（含结算探针）→
 * SceneVoter 滑窗投票 → 稳定场景驱动 AssistantBattleSession 流转：
 * - starter_select：首发 12 槽识别 → 推首发面板 + 玩家名/分数探针入会话；
 * - battle_*：战场识别 → 引擎会话（镜像 battleStart/battleStepBoth，9A-4）驱动推进，
 *   无引擎会话时回落展示层 turn 计数（8B-1 语义）；HP 以识别值经 fixHp 通道纠偏；
 * - battle_result：winner 名字按玩家名匹配胜负 → finish → 写对局历史（assistant_sim 桶）/
 *   隐藏浮窗战斗卡（结算即隐藏）/ 收尾循环（球转灰）/ 模板热更第二触发点（9A-5④）/
 *   释放对局中抑制。
 *
 * 已知边界（2026-09-17 更新）：PC 档已播种 winner/player_name 等 44 个语义键；结算收尾所依赖的
 * `winner_player_name` 等本链路探针键**已标定（ratio 非零，实测生效）**，其余未标定键为零面积占位、
 * `sceneDetector.probe` 对其安全失效（视同未标定）不予采信；
 * 浮窗 webview 隐藏时 WebView2 定时器节流会
 * 拉长实际档位间隔（方向安全：看门狗同样被节流，只会迟到不早触发）。
 * 本模块挂载即常驻（模块单例），由 /assistant/scan 接线区启动。
 */
import i18n from 'i18next';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import {
  EV_ASSISTANT_AUTO_QUERY,
  EV_ASSISTANT_CAPTURE,
  EV_VISION_KICK,
  captureTargetWindow,
  diagLog,
  EV_OVERLAY_READY,
  getTargetProcessName,
  isTauri,
  isVisionCaptureEnabled,
  readStarterInspectScope,
  type WindowCapture,
} from './assistantCapture';
import { maybeAutoUploadLedger } from './assistantLedgerUpload';
import { stopLatchShouldClear, type BattleEndReason } from './assistantStopLatch';
import {
  clearPendingFeedbackPrompt,
  peekPendingFeedbackPrompt,
  requestOverlayFeedbackPrompt,
} from './overlayFeedbackPrompt';
// ★ 2026-11-14 画面→面板视觉对拍（回合收束后触发；L1-020 视觉零权级只落诊断）。
import { runVisionCrossCheck, resetVisionCrossCheckForNewGame } from './visionCrossCheck';
// ADR-110：待选界面按钮态检测（右下角按钮亮态 = 换人/技能/共鸣魔法面板在场判据）。
// 装配单点 = assistantSelectionTracker（前台/后台共用，禁复制 deps）。
import { createDesktopSelectionTracker } from './assistantSelectionTracker';
// ADR-444 D3.2：协议阵亡换人 pending 等真实换入观测（驱动层禁自动选 alive[0]）。
import { isProtocolWaitingPending } from './protocolPendingGate';
// ADR-086 B2/B3：首发面板弹出后自动接管读取弹窗配置（开始/完成提示 + 不碰确认首发）。
import {
  resolveAutoInspectSlots,
  runStarterConfigInspect,
} from './assistantStarterInspect';
import {
  clearStarterPopupSkillNames,
  getStarterPopupSkillNames,
} from './starterPopupSkills';
import {
  EV_ASSISTANT_FOREGROUND,
  getLastLineupPanelAt,
  hideBattleOverlay,
  hideLineupPanel,
  hideWhoFirstPanel,
  pushBattleState,
  showBriefNote,
  showLineupPanel,
} from './assistantOverlayBridge';
import { CalibrationGeometryMismatchError, type RegionDefinition } from './regionCalibration';
import {
  AVATAR_MATCH_MIN_CONFIDENCE,
  loadHeadPhashIndex,
  parseOcrText,
  recognizeRegions,
  regionAbsRect,
  type PhashEntry,
} from './recognitionPreview';
import { detectScene } from './sceneDetector';
import { SceneVoter } from './sceneVoter';
import {
  computeDHash,
  isSimilarFieldFrame,
  recognizeBattleField,
  fieldToBattleStateJson,
  BannerTurnDriver,
  type BannerAdvanceResult,
  type BannerTurnAction,
  type BattleFieldRecognitionResult,
  type BattleFieldScene,
} from './battleFieldRecognition';
// ADR-132 P0-①：名字别名提供者注册（OCR 场名/横幅主语 ←→ 名单规范名归一；无协议上下文
// 的调用方（浮窗/扫描页）不注册 ⇒ 行为与旧版一致）
import { registerPetNameAliasProvider } from './battleFieldRecognition';
// 批1 · L-15：横幅高频监听通道（200ms 独立采样投喂本模块；去重由 BannerTurnDriver 承担）
import { startBannerWatch, stopBannerWatch } from './assistantBannerWatch';
import type { BannerEvent } from './battleBannerParser';
// ADR-350 A（2026-11-17 局17）：技能名占位单源闸——研发代号（水1 类）/引擎默认动作
// 在技能面写入口过滤，杜绝随协议携带面写入引擎（局17 实锤「水1」入库）。
import { isPlaceholderSkillName } from './skillNameGuards';
// 2026-11-04 用户口径 + ADR-275/273：排名/段位/分数**分场景**归属（局外=我方三值；
// 首发=双方段位+排名，不含分数），解析一律整串正则 + 多帧一致。区域 id 与规则单点在此，
// 禁止在采集处内联（L1-016 / L2-011）。
import {
  LINEUP_ENEMY_RANK_REGION,
  LINEUP_ENEMY_TIER_REGION,
  LINEUP_MY_RANK_REGION,
  LINEUP_MY_TIER_REGION,
  LOBBY_RANK_REGION,
  LOBBY_SCORE_REGION,
  LOBBY_SEASON_REGION,
  LOBBY_TIER_LOW_REGION,
  LOBBY_TIER_REGION,
  RankFieldConsensus,
  buildLobbyObservation,
  parseLobbyFrame,
  parseRankLoose,
  parseTierText,
  rankBandOf,
  regionIdCandidates,
  scoreAllowedInDomain,
  type LobbyRankObservation,
  type RankReading,
  type TierFamily,
  type TierReading,
} from './rankVision';
// ADR-279：段位**颜色**判定（每赛季徽章换皮但色相稳定；S4 奖励页实拍标定 7 档）。
import { classifyTierHsv, dominantHsv } from './tierColor';
// 批10B-3①：首发随机槽问号角标像素证据（置位真相源；battle 场景 indicator OCR 不可读不参与）
import { probeStarterRandomSlots } from './randomSlotEvidence';
import {
  AssistantBattleSession,
  type AssistantBattleResult,
  type AssistantPetRef,
} from './assistantBattleSession';
import {
  battleEnd as mirrorBattleEnd,
  battleResolveEvolution,
  battleResolveSkillReselect,
  battleResolveSwitch,
  battleStart as mirrorBattleStart,
  setTurnEcho,
  appendTurnEchoAction,
  getVisualFainted,
  pushProtocolOnlyBattleState,
  pushMirrorNow,
  applyProtocolResonanceToEngine,
  invalidateDamagePreviewCache,
  setProtocolCardEnabled,
  battleStepBoth,
  battleDesyncObserve,
  initBattleWasm,
  isBattleWasmReady,
  normalizeTradToSimp,
  replaceRuntimeSkill,
  setCarriedSkills,
  battleSeedEnemyBelief,
  resetBattleMirrorForNewGame,
  setAdviceDegraded,
  applyProtocolDamageObservations,
  applyProtocolTotalsObservations,
  noteBattleSettled,
  adoptEngineSnapshot,
  setMirrorBattleLive,
  type BattleSnapshot,
  type TurnEchoAction,
  isEngineFinishedAwaitingSettle,
} from './assistantBattleMirror';
import {
  buildCatalogNameIndex,
  buildResultPayload,
  catalogNameKey,
  decodeImage,
  deliverLineupPanelJson,
  isMappedLineupRegion,
  loadCaptureRegions,
  probeStarterLineupPanel,
  STARTER_PROBE_DEFAULTS,
  // ADR-404 C：敌方名单后到 ⇒ 已呈现的首发分析按完整名单自动重算
  refreshStarterAnalysisForLateEnemy,
} from './assistantLineupFlow';
// FB-56/57（2026-11-03）：流量采集通道健康度跟踪（适配器零包 ⇒ 面板诚实降级判定单源）
// ADR-265 D2（2026-11-04）：同一判定上浮到常驻入口（悬浮球四态），读口无副作用。
import {
  captureChannelDead,
  noteVisionBattleFrame,
  noteBattleSceneExit,
} from './assistantCaptureHealth';
import {
  shouldReinjectNow,
  combineEngineMisaligned,
  nextRustDesyncDegraded,
  DESYNC_GAP_THRESHOLD,
} from './assistantDesync';
import { shouldAttemptSkillWriteback } from './skillFaceRetry';
// 视觉名闭集闸（2026-10-28 抽出为叶子模块：身份链 + 面板显示链 + 场景判据共用同一实现）
// RM-REC-001（2026-11-10）：resolveVisionName 的引擎身份链调用点随视觉停写移除，
// 此导入保留给显示/场景判据链（本文件其它调用）。
import {
  registerVisionNamePoolFromHeadIndex,
} from './visionNameGate';
// 首发面板本局去重门禁（跨链路共享；零依赖叶子模块，避免与 assistantLineupFlow 循环导入）
import {
  getLastLineupPanelJson,
  isLineupPanelShownForThisSession,
  isLineupPanelWindowClosed,
  markLineupPanelShownForThisSession,
  resetLineupPanelGate,
  setLastLineupPanelJson,
} from './lineupPanelGate';
// F-84 步骤 2（ADR-127 §4，用户 2026-10-16 拍板「带纪元的显示会话 + 显示/记账分离」）：
// 显示会话单一权威——开局开启、三边界关闭；引擎判终局不驱动任何结束（只留痕，见
// assistantDisplaySession 模块头与 assistantBattleMirror 的「辅助判据·不采信」日志）。
import {
  closeDisplaySession,
  getDisplaySessionSnapshot,
  isDisplaySessionOpen,
  openDisplaySession,
} from './assistantDisplaySession';
// 线 B1：协议真值接缝（E-20 白名单注入 / 会话边界清空；零 B2 依赖叶子模块）。
// 批 10 实机修正：阵亡死讯不再经 seam 状态中转（跨 chunk 双实例，见 startProtocolFaintListener 注释），
// poller 自挂协议事件直采；seam 仅余白名单/快照读面。
import {
  // V46：deathSlotOf 旧空间换算不再使用（新语义=先手方1..6/后手方401..406 直算）
  getProtocolSnapshot,
  onProtocolWhitelistChanged,
  getRecognitionWhitelist,
  resetProtocolSeam,
  type ProtocolPetDeath,
} from './assistantProtocolSeam';
// pet_faint 直采监听的事件名常量（与 Rust EVENT_PROTOCOL_FEED 契约同源）
import { EVENT_PROTOCOL_FEED } from './protocolFeed';
// V42：协议名单双侧口径 + 名单后到重推（0x132c 全量 12 只；簇升序 = 槽序）+ 出招真值
import {
  getMyPlayerId,
  myIdentityAttributedInRosterNow,
  resetClusterMaps,
  resetProtocolTruthForNewGame,
  getProtocolConfirmedNames,
  getProtocolLineupForms,
  getProtocolLineupNames,
  getTruthSlots,
  getProtocolCreatureActive,
  getProtocolNameByCluster,
  getProtocolTruth,
  getProtocolSideTruth,
  isProtocolActiveUnconfirmed,
  postVisionEvidence,
  recordVisionConflict,
  drainEnemyObservedSkills,
  getResolvedSlotForms,
  noteActivePet,
  noteVisualActivePet,
  noteBannerCastText,
  noteProtocolKill,
  noteSideSegment,
  arbitrateIdentityOnDeath,
  pushFaintAction,
  onProtocolTruthUpdated,
  drainProtocolDamages,
  drainProtocolTotals,
  decodeClusterSlot,
  // ADR-132 P0-①/P0-②（2026-10-16）：修正全链回注 + 即时注入通道 + 名字别名归一
  setEngineSlotMap,
  registerStarterCorrectionApplier,
  flushEngineTruthNow,
  noteEngineRoundStepped,
  settlePostStepTruth,
  flushEngineRenames,
  resolvePetNameForMatch,
  petEvolutionOriginalNames,
  petAliasCandidatesFor,
  // ADR-132 P1（2026-10-16）：收束驱动主通道 + 强维指纹对账
  registerRoundCloseDriver,
  rowToCloseInput,
  getProtocolDeathNamesBySide,
  getProtocolSkillPoolBySide,
  // ADR-178：协议实例锚（簇→实体 / 槽位→实体 / 出战实体）——引擎写路径身份键
  getRosterEntityBySlot,
  getActiveCreatureEntity,
  getProtocolActiveDynamicSkills,
  // 2026-11-04：协议共鸣魔法名（引擎播种回退源；未导入队伍时引擎不再恒无愿力）。
  getProtocolResonanceName,
  // ADR-405 D4/D5：结算快照/记录取 creature 全量（血脉/性格/技能面）与逐簇技能栏。
  getProtocolBattleCreatures,
  getProtocolSkillBarByCluster,
  noteVisionSevenSkillClaim,
  // noteVisionSevenSkillFace（视觉锁面压协议）RM-REC-001 2026-11-10 起不再调用（L1-020）。
  getRoundHistory,
  getPendingRoundActions,
  registerEngineSnapshotRefresher,
  // 2026-10-21：本局纪元（0x3bc 自增）——事件漏接时的复位锚 + 带入队跨局校验
  getProtocolBattleEpoch,
  isEnemyLineupHiddenAtStart,
  noteProtocolBattleEpoch,
  pollProtocolTruthNow,
  // 2026-11-14：引擎技能面快照按**协议 id** 取战斗元数据（游戏 SKILL_CONF 补全后）
  getProtocolSkillMeta,
  // ADR-358：能量域对账（协议 et=1 能量终值 vs 引擎）
  getProtocolEnergyBySide,
  // ADR-359：结算前收尾 drain + 施放↔行对拍结算
  flushPerformEventsBeforeSettle,
  reportPerformParityAudit,
  getPerformParityCounters,
  registerRoundFactsEnricher,
  emitPendingRoundFactsIfAny,
  emitSettleFacts,
  // ADR-356：引擎停滞等运行期事实上面板「数据缺口」（避免只给「暂无引擎建议」无信息兜底）
  setLocalPanelGap,
  type StarterCorrectionInput,
  type RoundCloseInfo,
  type ProtocolActionLine,
} from './protocolTruthFeed';
// ADR-313 D8：我方协议 f47 血脉优先注入引擎；敌方禁注入（D5 红线）。
import { bloodlineAtSlot, bloodlineFromSpecFields, creatureSlotLookup } from './protocolBloodline';
// ADR-264 D1：真相比对汇总（收尾落 [verify]；只读，不改账本）。
// ADR-264 D1：真相比对汇总（收尾落 [verify]）+ 回合收束时刻对拍；只读，不改账本。
import { noteTruthDiffTurnAtClose, truthDiffSummaryLine } from './truthCompare';
// ADR-358：本局自审计（动作语义/换人因果/数值自洽）——结算时汇总一行，零发现也明说。
import { auditFindingsSnapshot, auditSummaryLine, clearAuditFinding, noteAuditFinding } from './panelSelfAudit';
// ADR-485：修复自验黑匣子（pass/fail/unobserved 三态 + 挂起期望在引擎快照回读确认）。
import {
  fixVerificationSnapshot,
  fixVerificationSummaryLine,
  pendingFixChecks,
  queueFixPending,
  resolveFixPending,
} from './fixVerification';
// ADR-359：审计汇总上报（服务端可按 app_version 聚合审计命中率；复用 visionCrossCheck 模板）
import { reportDiagnostic } from './assistantDiagnostics';
// ADR-098：视觉识别流采集（视觉原始值+协议同刻快照+三档 diff 落盘；零依赖叶子，主窗唯一生产者）
import { noteVisionField, noteBannerOcr, noteRankOcr, resetVisionTrace } from './assistantVisionTrace';
import {
  clearImportedTeam,
  getImportedMyPets,
  getMyTeamConfigSnapshot,
  getImportedTeamEpoch,
  getImportedTeamName,
  getImportedResonanceMagic,
  getImportedTeamId,
  getImportedGamescriptSnapshot,
  tryAutoImportTeam,
  resetAutoImportDedupe,
} from './assistantTeamImport';
// 线 B1：可见性闸门（E-19 真值派生显示值落板唯一入口；零依赖叶子模块，同 lineupPanelGate 先例）
import {
  pendingTruthCount,
  resetTruthGate,
  shouldReleaseTruthToPanel,
  type TruthVisibilitySnapshot,
} from './assistantTruthGate';
import { checkAndApplyRemoteTemplates } from './assistantTemplateUpdater';
import {
  buildEnemyMatchPets,
  matchEnemyConfigs,
  wikiFallbackForForm,
  type EnemyPetConfig,
} from './assistantEnemyConfigMatcher';
import {
  clearEnemyBeliefSeedAttempts,
  recordEnemyBeliefSeedAttempt,
  seedEligibleSlots,
  shouldAttemptEnemyBeliefSeed,
} from './enemyBeliefSeed';
// ADR-362：敌方槽「只有名字没有技能」判定（补先验面用）
import { needsPriorSkillFace } from './enemyPriorFace';
// F-85 P0 · D1（2026-10-16 拍板）：敌方首发先验 most（纯函数，冒烟可测）
import { pickPriorMostLeadIdx } from './assistantPriorLead';
import { loadPetCatalog, type PetFormEntry } from '@web/data/petCatalog';
import { loadSkillCatalog } from '@web/data/skillCatalog';
// ADR-405 D5：性格 id → 中文名（快照/记录共用同一 wasm 单源表，不复制静态表）。
import { natureIdToName } from '@web/core/lineupCodeCore';
import { seedDataSource } from '@web/data/seedDataSource';
import { getFormTrainingRef } from '@web/data/trainingReference';
import { toWasmPetForm } from '@web/core/teamToWasm';
import { balancedIvs, calculatePetStats, parseNatureModifier, type Stats } from '@web/wasm/damageCore';
import {
  resetEnemyCommonBuild,
  setEnemyCommonBySlot,
  type EnemyCommonBuildSlot,
} from './enemyCommonBuild';
import { isRandomFormConf } from '@web/core/randomSlot';
import { upsertSidePet, battleCurrentSnapshot, battlePrepareTurn } from '@web/wasm/battleCore';
// RM-REC-001（2026-11-10）：引擎写入口的来源收窄类型（L1-020 视觉零权级）。
import type { TruthOrigin } from '@web/lib/truthOrigin';
import { saveBattleRecord, type BattleRecord, type BattleTurnEvent } from '@web/data/battleRecordStore';
import { ROUND_SEMANTICS_ADR582 } from '@web/service/battleRecordRoundMigration';
// ADR-143（2026-10-18）：对局回放——回合收束后截影子帧，结算前落 IndexedDB（按空间上限淘汰）。
import { saveReplay } from '@web/data/replayStore';
// 2026-11-24（用户口径：云端回放与本机影子回放完全一致）：本机落库后另传云端（尽力而为）。
import { uploadReplayFrames } from '@web/api/replayFrames';
import {
  captureReplayFrame,
  takeReplayFrames,
  withUnavailableReplayFrames,
  resetReplayFrames,
} from './assistantReplayFrames';
// ADR-048 F-5 / §6.6 三端一致：悬浮助手按局计费（Windows 侧补齐与 Android 同源的扣费）。
// 价格由服务端按 reason 决定，客户端不硬编码（L1-018）。
import { deductCoins } from '@web/api/coins';
import { trackEvent } from '@web/service/eventTracker';
import { TrackEvents } from '@web/analytics/trackEvents.generated';
// ADR-091 P2：PVP 对局记录云上报（结算事件 → realPvp 闸 + battleId 去重 → POST /pvp-battle-records；
// fire-and-forget，故障只留诊断日志，绝不影响 ADR-081 结算主链）。
// ADR-177 P0（2026-10-22）：失败记录不再直接丢——经本地持久化队列补发（见 pvpUploadQueue）。
import {
  createPvpRecordUploader,
  uploadPvpBattleRecord,
  uploadBattleTruth,
  type PvpRecordUploaderDeps,
  type PvpRankVision,
} from '@web/api/pvpRecords';
// ADR-218 B5：RTR 上传的归属证据位（原始证据，不含推断——服务端按 ADR-230 派生）。
import { getViewModeEvidence } from './assistantViewMode';
import { createLocalStoragePvpQueueStorage, createPvpUploadQueue } from '@web/api/pvpUploadQueue';
// ADR-333 P1：无感身份观测（协议 0x0102 档案 → 服务端 player_identity）。
import { pollPlayerIdentityObservation } from './playerIdentityObserver';
// ADR-333 P2b：结算时上传逐回合回放事实（协议真值，来源 = Rust `battle_truth` 账本）。
import { uploadReplayFactsIfAny } from './replayFactsUpload';
// ADR-124 P1/P2（2026-10-15）：结算阵容快照（图鉴「实战数据」读侧契约 `{pets:[…]}`，抓取
// 必须在 applyGameBoundaryCommon 清空前）+ 按 Android 口径补 assistant_sim 统计上传
// （复用本地对局上传队列 → POST /analytics/upload；真天梯闸 realPvp，见 settleBattle）。
import { captureSettleSnapshots, type SettleSnapshots } from './assistantBattleSnapshot';
import { createTurnRecorder, enqueueLocalBattleUpload } from '@web/core/battleTurnRecorder';
import { getBattleMeta, type BattleMetaBundle } from '@web/data/battleMeta';

// ── ADR-313 D8：我方协议 f47 血脉 → 引擎（仅我方；敌方禁注入 D5） ──────────
/** 我方槽位协议 f47 血脉 → 引擎血脉规格；未达/缺字段 → null（回落带入配置/默认）。 */
function protocolMyBloodlineAtSlot(slot: number): string | null {
  return bloodlineAtSlot(getProtocolBattleCreatures()?.my, slot);
}

/** 把协议 f47 我方血脉覆盖到快照宠物 JSON 的血脉字段（返回新对象；无协议值原样返回）。 */
function overlayProtocolMyBloodline(
  pet: Record<string, unknown>,
  slot: number,
  where: string,
): Record<string, unknown> {
  const proto = protocolMyBloodlineAtSlot(slot);
  if (!proto) return pet;
  const cur = bloodlineFromSpecFields(pet.bloodline_type, pet.bloodline_element);
  if (cur === proto) return pet;
  diagLog(
    'auto',
    `我方血脉协议优先（ADR-313 D8，${where}）：槽 ${slot + 1}「${String(pet.name ?? '')}」带入快照血脉=${cur ?? '无'}（含缺省兜底）→ 协议 f47=${proto}`,
  );
  const next = { ...pet };
  if (proto === 'leader') {
    next.bloodline_type = 'leader';
    delete next.bloodline_element;
  } else {
    next.bloodline_type = 'type';
    next.bloodline_element = proto.slice(5);
  }
  const petName = typeof pet.name === 'string' ? pet.name.trim() : '';
  if (petName) {
    queueFixPending(
      'f47_protocol_bloodline',
      `${where}:${slot}:${petName}`,
      `槽 ${slot + 1}「${petName}」带入=${cur ?? '无'}→协议 f47=${proto}（${where}），待引擎快照回读`,
      undefined,
      { petName, expected: proto },
    );
  }
  return next;
}

/**
 * ADR-485：用引擎快照回读结算修复自验挂起项（只读诊断，不改状态）。
 * - f47 血脉：快照该宠血脉字段必须等于协议 f47（不等即 fail 留证）；
 * - 首领化：特性已切首领特性但 is_leader_transformed 仍 false ⇒ fail；为 true ⇒ pass；
 *   快照尚未含该宠/特性尚未同步 ⇒ 继续挂起（不猜，结算显示 unobserved+待确认）。
 */
function resolvePendingFixChecksInSnapshot(snap: BattleSnapshot): void {
  const homeIdx = typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
  const myPets = (snap.sides[homeIdx]?.pets ?? []).concat();
  const enemyPets = (snap.sides[1 - homeIdx]?.pets ?? []).concat();
  for (const p of pendingFixChecks('f47_protocol_bloodline')) {
    const d = p.data as { petName?: string; expected?: string } | undefined;
    const petName = d?.petName;
    const expected = d?.expected;
    if (!petName || !expected) continue;
    // f47 只注入我方：限定 home 侧，避免镜像局同名宠串到对面。
    const hit = myPets.find(
      (x) => x.name && (x.name === petName || x.name.includes(petName) || petName.includes(x.name)),
    );
    if (!hit) continue;
    const actual = bloodlineFromSpecFields(hit.bloodline_type, hit.bloodline_element);
    if (actual === expected) {
      resolveFixPending(p.id, p.key, true, `${petName} 引擎血脉=${actual}（与协议 f47 一致）`);
    } else {
      resolveFixPending(p.id, p.key, false, `${petName} 期望协议 f47=${expected}，引擎快照=${actual ?? '无'}`);
    }
  }
  for (const p of pendingFixChecks('leader_form_panel')) {
    const d = p.data as { side?: 'my' | 'enemy'; fromName?: string; toName?: string; traitName?: string } | undefined;
    if (!d) continue;
    const names = [d.toName, d.fromName].filter((x): x is string => !!x);
    if (names.length === 0) continue;
    const pool = d.side === 'enemy' ? enemyPets : myPets;
    const hit = pool.find((x) => x.name && names.some((n) => x.name === n || x.name.includes(n) || n.includes(x.name)));
    if (!hit) continue;
    if (typeof hit.is_leader_transformed !== 'boolean') continue; // 旧 wasm 缺字段：不判不猜
    if (hit.is_leader_transformed === true) {
      resolveFixPending(
        p.id,
        p.key,
        true,
        `${hit.name} is_leader_transformed=true trait=${hit.trait_name ?? '-'}`
          + ` stats.attack=${hit.stats?.attack ?? '?'} effective.attack=${hit.stats_effective?.attack ?? '?'}`,
      );
    } else if (d.traitName && hit.trait_name === d.traitName) {
      resolveFixPending(
        p.id,
        p.key,
        false,
        `${hit.name} 特性=「${d.traitName}」但 is_leader_transformed=false（首领形态面板未落地）`,
      );
    }
  }
}

// ── AutoRecordPoller（Android AutoRecordPoller.kt 节奏控制移植） ──────────

/** 哨兵档间隔（对局内生效；单次哨兵只做截图 + dHash 比对，不 OCR）。 */
export const SENTINEL_INTERVAL_MS = 200;
/** 对局外/截图不可用档间隔（粗判档）。 */
export const COARSE_INTERVAL_MS = 3000;
/** 连续空转（未识别到对局场景）上限，超过则降频。 */
export const MAX_CONSECUTIVE_IDLE = 5;
/** 空闲降频间隔（连续空转后拉大）。 */
export const IDLE_BACKOFF_MS = 8000;
/** 单轮看门狗上限（超时自愈：识别回调丢失 → 强制复位防重入并调度下一轮）。 */
export const MAX_TICK_MS = 4000;
/** 连续看门狗超时上限（2026-09-16）：超过则进一步降到空闲档，避免重链持续叠加把 UI 拖住。 */
export const MAX_WATCHDOG_TIMEOUTS = 3;

/** 单次轮询触发结果（三态，对齐 Android TickResult）。 */
export type PollTickResult = 'entered' | 'frame_skipped' | 'capture_unavailable';

/** 当前场景档位间隔（纯函数，node 冒烟用；空转超限 → 降频 / 对局外 → 粗判 / 对局内 → 哨兵）。 */
export function nextIntervalMs(consecutiveIdle: number): number {
  if (consecutiveIdle > MAX_CONSECUTIVE_IDLE) return IDLE_BACKOFF_MS;
  if (consecutiveIdle > 0) return COARSE_INTERVAL_MS;
  return SENTINEL_INTERVAL_MS;
}

export class AutoRecordPoller {
  private running = false;
  private active = false;
  private tickInFlight = false;
  private consecutiveIdle = 0;
  /** 连续看门狗超时次数（2026-09-16：超时 → 退档重排 + 连续超限再降频，防重链叠加）。 */
  private watchdogTimeouts = 0;
  private tickTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null;

  /** 单次轮询触发回调；返回本轮处理结果（同步判定，异步链经 notifyXxx 复位）。 */
  onPollTick: (() => PollTickResult) | null = null;

  /** 是否正在轮询（目标前台 + 已启动）。 */
  get isPolling(): boolean {
    return this.running && this.active;
  }

  /** 启用轮询（用户启动即视为已在游戏：强制前台活跃并立即调度首帧）。 */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.active = true;
    this.clearTimers();
    this.tickInFlight = false;
    this.consecutiveIdle = 0;
    this.scheduleNext(0);
  }

  /** 停止轮询并清除挂起回调。 */
  stop(): void {
    this.running = false;
    this.active = false;
    this.clearTimers();
    this.tickInFlight = false;
    this.consecutiveIdle = 0;
  }

  /** 目标前台状态变化：进入前台立即轮询；离开前台暂停并清挂起回调。 */
  setForeground(foreground: boolean): void {
    if (this.active === foreground) return;
    this.active = foreground;
    this.clearTimers();
    this.tickInFlight = false;
    this.consecutiveIdle = 0;
    if (this.running && foreground) this.scheduleNext(0);
  }

  /**
   * 识别完成后由识别侧调用（复位防重入 + 决定下一轮节奏）。
   * @param detectedBattle 是否识别到对局战斗场景（battle/battle_7skills/battle_result；
   * 桌面口径与 Android 略有偏差：首发回退档属非战斗界面，按对局外粗判节奏计）
   */
  notifyRecognitionDone(detectedBattle: boolean): void {
    if (!this.running) return;
    this.clearWatchdog();
    this.tickInFlight = false;
    this.watchdogTimeouts = 0;
    this.consecutiveIdle = detectedBattle ? 0 : this.consecutiveIdle + 1;
    this.scheduleNext(nextIntervalMs(this.consecutiveIdle));
  }

  /** 哨兵跳过回调：画面无变化跳过识别，按当前场景档位快速调度下一轮，不计空转。 */
  notifyFrameSkipped(): void {
    if (!this.running) return;
    this.clearWatchdog();
    this.tickInFlight = false;
    this.watchdogTimeouts = 0;
    this.scheduleNext(nextIntervalMs(this.consecutiveIdle));
  }

  /** 截图不可用回调（桌面适配：capture 异步失败路径；按粗判档慢速重试，不计空转）。 */
  notifyCaptureUnavailable(): void {
    if (!this.running) return;
    this.clearWatchdog();
    this.tickInFlight = false;
    this.watchdogTimeouts = 0;
    this.scheduleNext(COARSE_INTERVAL_MS);
  }

  /**
   * 本轮被跳过：上一轮重链仍在飞，不叠加新链（2026-09-16 新增，防重链叠加）。
   *
   * 由识别侧在「检测到上一轮尚未收敛」时调用（见 runPollCycle 的 cycleInFlight 门禁）。
   * 按粗判档重排、**不清空 watchdogTimeouts**（仍处异常态，继续累计直到真正收敛）。
   */
  notifyOverrun(): void {
    if (!this.running) return;
    this.clearWatchdog();
    this.tickInFlight = false;
    this.scheduleNext(COARSE_INTERVAL_MS);
  }

  private clearWatchdog(): void {
    if (this.watchdogTimer !== null) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearWatchdog();
    if (this.tickTimer !== null) {
      clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }
  }

  /**
   * 看门狗（超时自愈）：ENTERED 后 MAX_TICK_MS 内未复位 → 强制清防重入并调度下一轮。
   *
   * 2026-09-16 治卡顿修正：超时说明上一轮**识别重链仍在飞**（截图 + OCR 推理远超 4s，或被
   * WebView2 节流），此时若按 `nextIntervalMs(consecutiveIdle)`（对局中 = 哨兵档 200ms）立刻重排，
   * 新轮会在旧重链未结束时再次压入截图 / OCR ⇒ 重链层层叠加，主线程与 OCR 串行槽双双饱和，
   * 表现为用户所述「卡顿很久」。现改为**退档到粗判档**重排（给在飞重链留出收敛时间），
   * 并以 `watchdogTimeouts` 计数：连续超限（≥ MAX_WATCHDOG_TIMEOUTS）进一步降到空闲档。
   * 该计数在任一正常收敛回调（notifyRecognitionDone / notifyFrameSkipped /
   * notifyCaptureUnavailable）中清零。
   */
  private armWatchdog(): void {
    this.clearWatchdog();
    this.watchdogTimer = setTimeout(() => {
      this.watchdogTimer = null;
      if (!this.running || !this.active) return;
      if (!this.tickInFlight) return;
      this.tickInFlight = false;
      this.watchdogTimeouts += 1;
      diagLog(
        'auto',
        `看门狗超时 #${this.watchdogTimeouts}（第 ${this.watchdogTimeouts > MAX_WATCHDOG_TIMEOUTS ? '空闲' : '粗判'}档重排，防重链叠加）`,
      );
      this.scheduleNext(
        this.watchdogTimeouts > MAX_WATCHDOG_TIMEOUTS ? IDLE_BACKOFF_MS : COARSE_INTERVAL_MS,
      );
    }, MAX_TICK_MS);
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running || !this.active || this.tickInFlight) return;
    if (this.tickTimer !== null) clearTimeout(this.tickTimer);
    this.tickTimer = setTimeout(() => {
      this.tickTimer = null;
      if (!this.running || !this.active) return;
      const result = this.onPollTick?.() ?? 'capture_unavailable';
      if (result === 'entered') {
        this.tickInFlight = true;
        this.armWatchdog();
      } else if (result === 'frame_skipped') {
        this.scheduleNext(nextIntervalMs(this.consecutiveIdle));
      } else {
        this.scheduleNext(COARSE_INTERVAL_MS);
      }
    }, delayMs);
  }

  /**
   * 事件驱动插队（ADR-084）：协议关键事件到达（EV_VISION_KICK）时清掉等待中的定时器、
   * 立即跑一轮——把「档位间隔等待」（对局中 200ms）换成「事件到了就看」。上一轮未收敛
   * （tickInFlight）时让位不插（防重链叠加，与 scheduleNext 同防重入语义）。
   * 未插队成功时定时器链按原档位自然轮询兜底。
   */
  kick(): void {
    if (!this.running || !this.active || this.tickInFlight) return;
    if (this.tickTimer !== null) {
      clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }
    const result = this.onPollTick?.() ?? 'capture_unavailable';
    if (result === 'entered') {
      this.tickInFlight = true;
      this.armWatchdog();
    } else if (result === 'frame_skipped') {
      this.scheduleNext(nextIntervalMs(this.consecutiveIdle));
    } else {
      this.scheduleNext(COARSE_INTERVAL_MS);
    }
  }
}

// ── 自动循环控制器（会话状态机 + 投票 + 单帧管线 + 引擎推进） ─────────────

/** 热键启停广播事件（Rust assistant_overlay.rs EV_AUTO_TOGGLE 同名常量）。 */
export const EV_ASSISTANT_AUTO_TOGGLE = 'loy:assistant:auto-toggle';

/** 自动循环对外状态（扫描页状态芯片 / 悬浮球状态面订阅用）。 */
export interface AssistantAutoLoopState {
  running: boolean;
  /** 是否正在轮询（目标前台 + 已启动）。 */
  polling: boolean;
  /** 会话阶段（对齐五态机）。 */
  phase: string;
  /**
   * 流量采集通道判定为「死」（适配器零包持续；ADR-265 D2）。
   * 悬浮球据此显示琥珀态——常驻入口不必打开面板也能看到通道异常。
   */
  channelDead: boolean;
}

/** 首发场景双方阵容名（null = 该槽未识别到）。 */
export interface AutoRosters {
  my: (string | null)[];
  enemy: (string | null)[];
}

let started = false;
let running = false;
/**
 * 2026-11-20（用户「游戏不在焦点在打字，对局被自动收尾」）：**游戏**窗口是否前台。
 *
 * 与 `poller.active` 的区别：active 含本应用前台（浮窗要跟本应用显示），不能用于
 * 「协议静默自动收尾」判据——用户在本应用里打字 5 分钟不该被当成离局。
 */
let gameForeground = true;
/**
 * ADR-177 D4（2026-10-22）：记录模式启动闸。
 *
 * Rust 持久化（`assistant_mode.json`）负责球窗显隐；本变量只拦「启动局内识别」——
 * 记录模式下热键/点球/扫描页启停一律不启动截图轮询；协议采集、PVP 上报、账本收尾照常。
 */
let recordMode = false;

/** 设置记录模式（设置页切换后立即生效；运行中切换需先结束当前对局）。 */
export function setAssistantRecordMode(enabled: boolean): void {
  recordMode = enabled;
  diagLog('auto', `记录模式：${enabled ? '开（局内识别不启动）' : '关（可启动）'}`);
}

/**
 * 当前记录模式（ADR-177 D4）。
 *
 * 后台无感采样（`assistantBackgroundSampler`）据此**跳过截图**：记录模式对用户的承诺是
 * 「隐藏球窗 + 不做局内识别与截图」，不能因为样本贡献开关默认开就绕开它。用户想要头像
 * 样本时关闭记录模式即可（样本贡献开关另行控制）。
 */
export function isAssistantRecordMode(): boolean {
  return recordMode;
}
/**
 * 批2 幽灵停止定音探针（2026-09-22）：本 JS 上下文唯一短 nonce。
 *
 * 实机（2026-09-21 23:57 局）出现「running=false 却无任何停止日志」的幽灵停止——
 * 单模块语义不可解（stop/settle 均有日志），疑双 webview / 双模块实例各持一份
 * running（L-11 同类）。此后每条 toggle/启停日志带 ctx=<nonce>：下一局即可判定
 * 事件被哪个上下文消费、ticking 的是哪个实例。
 */
const CONTEXT_NONCE = (() => {
  try {
    return crypto.randomUUID().slice(0, 8);
  } catch {
    return `t${Date.now().toString(36).slice(-6)}`;
  }
})();
const poller = new AutoRecordPoller();
const voter = new SceneVoter<string>();
/**
 * 对局会话（注入 OCR 名字繁→简归一化：结算胜负判定的名字双侧比对）。
 *
 * 美术字体渲染出的繁体字形被 OCR 原样输出（真机实证：结算「無敵戰神DQ」），
 * 而首发记录的是简体玩家名，严格 `===` 会静默落 draw。归一化实现取自
 * Rust 单一真相源经 WASM 下发（L1-018）；WASM 未就绪时原样返回。
 */
const session = new AssistantBattleSession({ normalizeName: normalizeTradToSimp });
const stateListeners: Array<(s: AssistantAutoLoopState) => void> = [];

/** 上一次哨兵帧 dHash（全帧；无变化跳过整条 OCR 链）。 */
let lastSentinelHash: string | null = null;
/** 上一次战场识别 dHash（recognizeBattleField 内部跳帧入参）。 */
let lastBattleHash: string | null = null;
/** 上一次场景判定诊断键（`raw|stable`，变化才落日志；用于回溯场景序列与结算识别）。 */
let lastSceneDiag = '';
/** 标定区域缓存（按分辨率；ENDED/停止时失效，热更链落新档后重载）。 */
let regionCache: { key: string; regions: RegionDefinition[] } | null = null;
/** 几何失配提示去重标记（进入失配态提示一次；恢复可信几何后重新武装，防粗判档每轮刷屏）。 */
let geometryMismatchWarned = false;
/**
 * 单轮识别链是否在飞（2026-09-16 治卡顿：防重链叠加）。
 *
 * 看门狗 4s 超时只是「放弃等待」，**并不取消已在飞的截图 / OCR 链**；旧链随后仍会自己跑完
 * 并回调 notifyXxx。若此时新轮已启动，同一时刻就有两条重链竞争截图与 OCR 串行槽 ⇒ 越跑越卡。
 * 故 runPollCycle 入口按本标记做门禁：上一轮未收敛则本轮直接让位（poller.notifyOverrun()）。
 */
let cycleInFlight = false;
/** 头像特征索引懒加载缓存。 */
let headIndexCache: PhashEntry[] | null = null;
/** 最近一次首发识别的双方阵容名（战场 roster 匹配 + 引擎会话种子）。 */
let autoRosters: AutoRosters | null = null;
/** 视觉识别槽位置信度（2026-10-13：协议重推首发载荷合并视觉候选用——F-67① 视觉
 *  高置信候选此前在协议重推面板恒空（slot.name=协议名+confidence=0）⇒ 编辑子态只有搜索）。 */
const visionConf: { my: number[]; enemy: number[] } = {
  my: Array.from({ length: 6 }, () => 0),
  enemy: Array.from({ length: 6 }, () => 0),
};

/**
 * 2026-10-14 用户反馈「迪莫暴露的棘突/热砂哪去了」：换真身 upsert 整只替换会清掉
 * **已观测技能**（F-46⑥ 实战真值 > 参考档默认配装——「对面实际用过什么」是硬证据）。
 * 合并口径：已观测技能前置保留（按名去重、滤「撞击」占位），默认配装补缺。
 */
function mergeObservedSkills(
  petObj: Record<string, unknown>,
  prevPet: { skills?: unknown } | undefined | null,
): Record<string, unknown> {
  const prev = Array.isArray(prevPet?.skills)
    ? (prevPet!.skills as Array<{ name?: string }>)
    : [];
  const defaults = Array.isArray(petObj.skills)
    ? (petObj.skills as Array<{ name?: string }>)
    : [];
  const seen = new Set(defaults.map((s) => (s?.name ?? '').trim()).filter(Boolean));
  const kept = prev.filter((s) => {
    const n = (s?.name ?? '').trim();
    return n && n !== '撞击' && !seen.has(n);
  });
  if (kept.length === 0) return petObj;
  return { ...petObj, skills: [...kept, ...defaults] };
}
/*
 * 本局首发面板是否已推送（对齐 Android `MainActivity.lineupPanelShownForThisSession`
 * :97-100 / :1893-1901，2026-09-18 缺陷修复）。
 *
 * 状态已抽到零依赖叶子模块 [`lineupPanelGate`]（poller ⇄ flow 互相引用会形成 ESM
 * 循环导入），故此处不再持有 `let`：置位 / 复位改调 `markLineupPanelShownForThisSession`
 * / `resetLineupPanelGate`，判据改调 `isLineupPanelShownForThisSession`。
 * 事故背景与完整口径见该模块头注释。
 */
/** 展示层回合计数（引擎会话不可用时的 flat 镜像 turn 来源，8B-1 语义）。 */
let mirrorTurn = 0;
/** 横幅驱动（战场首帧懒建；consumeFrame 跨帧状态机）。 */
let bannerDriver: BannerTurnDriver | null = null;
/** 本回合已累积的横幅事件 raw（推进成功即随 recordTurn 入会话）。 */
let pendingTurnEvents: string[] = [];
/** NEW-1 对局动态：最近**完成回合**的横幅事件原文（批8 起面板消费结构化动作——本变量保留为
 *  停止/新会话的清空锚点与诊断源；禁删除清空调用点）。 */
let lastCompletedTurnEvents: string[] = [];
void lastCompletedTurnEvents;
/** 引擎会话是否已播种（一场对局至多尝试一次，防反复重启）。 */
let engineSeedAttempted = false;
/**
 * 2026-10-20（实机「第二局战斗浮窗还是上一局」根因）：结算/停止边界后**必须等到新一局的
 * 0x3bc** 才允许协议播种。旧实现边界后 `getProtocolLineupNames` 仍能读到 Rust 保留的
 * 上一局 seed 缓存（"roster/seed 保留供局后回填"）——点球早于 0x3bc 时按旧名单播种，
 * 新名单到达后只被注入层「改名」吸收（renamed:6），旧局槽位/技能/HP 全部沿用。
 * 置位 = 边界后；清零 = 收到 0x3bc（新局硬信号）或用户重新开循环。
 */
let awaitingNewBattleStarter = false;
/**
 * 2026-10-20（F-172 跨局生命周期）：最近一次 0x3bc 新局边界时刻。
 * 用于识别「上一局的迟到 battle_settle」——新局首发阶段收到旧局结算时，旧实现会走
 * `onProtocolSettle` 的边界分支（结算=铁边界）把**新局**刚到的首发名单/显示会话清掉，
 * 造成「第二局战斗浮窗还是上一局 / 带入上一局精灵」。首发阶段 + 无回合 + 新边界窗口内
 * ⇒ 判为旧局迟到结算，只落 PVP 记录、不重置新局。
 */
let newGameBoundaryAt = 0;
/** 播种时的名单签名（排序名集）——与当前名单不一致且仍处开局期 ⇒ 重建引擎会话。 */
let engineSeededRosterSig = '';
/**
 * 2026-10-21（beta 实机跨局名单）：主循环已处理到的本局纪元（Rust 每次 0x3bc 自增）。
 * 0x3bc **事件**是唯一新局边界触发点；点球晚于首发帧/事件掉帧时整局沿用上一局身份。
 * 每 tick 比对纪元，变化即补做边界复位（真值 + 引擎 + 簇名 + 带入队）。
 */
let pollerBattleEpoch = 0;

/** 名单签名（去空、排序、按侧拼接）：只比「集合」，顺序变化不算换局。 */
function rosterSignature(my: readonly string[], enemy: readonly string[]): string {
  // 2026-10-20（F-151 实机 03:36:58）：**进化/昵称改名不算换局**——签名按原始物种名归一，
  // 否则「白金独角兽 → 彩虹独角兽」会触发「名单换局重建引擎会话」，把一局中段的引擎态
  // 整体重建（出战位/技能面随之中断），实机表现为进化当回合面板技能与出战位错乱。
  const norm = (side: 'my' | 'enemy', a: readonly string[]) =>
    [...a]
      .map((n) => {
        const name = (n ?? '').trim();
        if (!name) return '';
        const origin = petEvolutionOriginalNames(side, name)[0];
        const base = origin ?? name;
        return resolvePetNameForMatch(base) || base;
      })
      .filter(Boolean)
      .sort()
      .join('/');
  return `${norm('my', my)}|${norm('enemy', enemy)}`;
}
/**
 * 播种时我方首发是否由**场上识别索引**解析（false = 该侧 `myActiveIdx` 为 null，
 * 首发落 roster[0] 兜底）。首帧校准据此判断是否需要重启引擎校正首发
 * （ADR-032 S2b / Android `MainActivity.calibrateStartersWithRecognition:2420-2441`）。
 */
let engineSeedMyStarterResolved = false;
/** 播种时敌方首发是否由场上识别索引解析（语义同我方）。 */
let engineSeedEnemyStarterResolved = false;
/** 引擎会话是否活跃（播种成功且未 finished）。 */
let engineActive = false;
/** 引擎最近快照（动作名→索引解析数据源）。 */
let engineSnapshot: BattleSnapshot | null = null;
/** 引擎我方阵营下标（battleStart 快照 home_side_idx）。 */
let engineHomeIdx = 0;
/**
 * ADR-137 P-B1：助手局逐回合训练样本采集器（真实对局标签线，DBT-STATS-003 收口）。
 *
 * - 特征 = 引擎会话**我方视角**（engineHomeIdx，座位可能为 side 1）312 维 state_snapshot
 *   ——经 options.sideIdx 注入，与本地对局 battleTurnRecorder 同一实现（L1-016）；
 * - 采集时机 = 每次收束尾部回灌之后（回合终态；ADR-498 D2 v2 起尾收口按 freshness：
 *   本回合有 hp/energy 真值更新 ⇒ fresh 全量校准后采（特征=协议真值校准值）；无更新 ⇒
 *   non-fresh structural 让路（特征=引擎结算值）——**混合口径**已登记 ADR-474 §6.4 /
 *   ADR-498 D2 v2 观察项）；events = 收束动作行文本；action0/1 = 驱动引擎的结构化动作；
 * - 上传 = 结算随 enqueueAssistantStatsUpload 的 turns 通道（match_type=assistant_sim、
 *   真天梯闸 realPvp 同 stats；隐私/登录由既有上传队列 403 语义兜底）；
 * - 生命周期 = applyGameBoundaryCommon 边界 reset，播种成功 setBaseline（turn 0）。
 */
const assistantTrainingRecorder = createTurnRecorder({ sideIdx: () => engineHomeIdx });
/**
 * 最近战斗场景（批1 · 横幅高频监听通道用：决定横幅区域前缀 battle / battle7_）。
 * 首发/结算/停止时复位 null（通道对 null 场景空转）。
 */
let lastBattleScene: BattleFieldScene | null = null;
/**
 * 待选界面按钮态追踪器（ADR-110）：右下角按钮亮态 → 换人/技能/共鸣魔法面板判定 +
 * 素材采集（region_{scene}_ui_{mode}_* 语义命名，自动进 ADR-109 训练贡献链）。
 * 亮态判定在 Rust selection_button.rs（亮度 argmax），本实例只装配依赖与生命周期
 * （随 lastBattleScene 同点位复位）。
 */
const selectionUiTracker = createDesktopSelectionTracker('selection');
/** 引擎会话敌方配置（matchEnemyConfigs 产物；技能名→索引解析增强，可空）。 */
let enemySkillNamesBySlot = new Map<number, string[]>();
// F-85/D1（2026-10-16）：敌方各槽先验样本量（广场匹配 sampleCount，携带率代理）——
// 备战期播种（0x3bc 名单证据）用于先验 most 首发假设；随新局/边界复位同源清空。
let enemyPriorSampleBySlot = new Map<number, number>();
/**
 * ADR-514 P1：belief seed 防重挂 Map（键 `${epochKey}:${slot}` → 状态）。
 * 同槽成功/失败都入账：观测矛盾 ≥2 自动弃置后本局不得自动重挂（ADR-514 D3）；
 * 新局复位与 enemySkillNamesBySlot 同点位清空整个 Map。
 */
let enemyBeliefSeedAttempts = new Map<string, string>();
/** 引擎错位连击计数（批10B-6 探针；识别 active vs 引擎 current 逐回合比对）。 */
let misalignStreak = 0;
/**
 * 引擎错位降级态（命中阈值后停引擎推进，回落展示层 turn 计数 + flat 识别镜像）。
 *
 * **ADR-459 P0-1：本标志是派生量**，由 `visualMisaligned || rustDesyncDegraded` 合成：
 * - `visualMisaligned` = 视觉错位探针（P0-5，可同场回升）；
 * - `rustDesyncDegraded` = Rust `battle_core::desync_guard` 的收束点结论（可恢复）。
 * 禁止在此直接置位（旧实现由 A2 gap 守卫直接置位且无解除路径 ⇒ 纯协议模式整局沉默）。
 */
let engineMisaligned = false;
/** 视觉错位探针结论（P0-5；唯一写者 = `probeFieldMisalignment`）。 */
let visualMisaligned = false;
/** Rust 失同步守卫结论（唯一写者 = `applyDesyncVerdict`，每收束点消费一次）。 */
let rustDesyncDegraded = false;
/** A2：上次真值重注入时刻（节流；判定单点仍在 Rust，见 `assistantDesync`）。 */
let lastDesyncReinjectAt = 0;

/** 合成派生标志（两个来源任一成立 ⇒ 引擎推进/展示层回落）。 */
function recomputeEngineMisaligned(): void {
  engineMisaligned = combineEngineMisaligned(visualMisaligned, rustDesyncDegraded);
}

/** ADR-514 P1：解析 `battle_seed_enemy_belief` 回包（成功 `status:'seeded'` / 失败 `status:'error'`）。 */
function parseEnemyBeliefSeedResult(raw: string): { ok: boolean; detail: string } {
  try {
    const parsed = JSON.parse(raw) as { status?: unknown; error?: unknown; seed_source?: unknown };
    if (parsed.status === 'seeded') {
      const src = typeof parsed.seed_source === 'string' ? parsed.seed_source : '-';
      return { ok: true, detail: `seed_source=${src}` };
    }
    const err = typeof parsed.error === 'string' && parsed.error ? parsed.error : raw;
    return { ok: false, detail: err };
  } catch {
    return { ok: false, detail: raw || 'empty response' };
  }
}

/**
 * ADR-514 P1：L1/L2 命中配置 → 引擎敌方 belief 预设档（`battle_seed_enemy_belief`）。
 *
 * - **只 seed 属性维**（性格+个体六维）；技能面不 seed——CORR-BATTLE-052④ 胜出
 *   （推断配装不得进引擎，ADR-514 P1 勘误：技能面待整队强命中信号恢复后另批评估）；
 * - 只在真实聚合（`l1_team`/`l2_pet`）且性格/个体六维齐全时 seed（纯逻辑见
 *   `enemyBeliefSeed.seedEligibleSlots`）；
 * - 槽位：matched 键 = 名单槽，引擎侧按播种旋转后的 `slotMap` 映射到引擎下标；
 * - 防重挂：键 `${epochKey}:${slot}`，同槽成功/失败都入账——观测矛盾 ≥2 自动弃置后
 *   本局不得自动重挂（ADR-514 D3）；局切换由复位点清空整个 Map；
 * - 失败不抛、不重试风暴：留 `[belief-seed]` 日志。
 */
function seedEnemyBeliefsFromMatch(
  matched: Map<number, EnemyPetConfig>,
  opts: {
    epochKey: string;
    enemySide: number;
    slotMap: readonly number[] | null;
  },
): void {
  const eligible = seedEligibleSlots(matched);
  if (eligible.length === 0) return;
  const { epochKey, enemySide, slotMap } = opts;
  let seeded = 0;
  let failed = 0;
  let skipped = 0;
  for (const item of eligible) {
    if (!shouldAttemptEnemyBeliefSeed(enemyBeliefSeedAttempts, epochKey, item.slot)) {
      skipped += 1;
      continue;
    }
    const mapped = slotMap ? slotMap[item.slot] : item.slot;
    const engineSlot = typeof mapped === 'number' && mapped >= 0 ? mapped : item.slot;
    const [ivHp, ivAttack, ivMagicAttack, ivDefense, ivMagicDefense, ivSpeed] = item.ivs;
    let outcome: { ok: boolean; detail: string };
    try {
      const raw = battleSeedEnemyBelief(
        enemySide, engineSlot, item.natureName,
        ivHp, ivAttack, ivMagicAttack, ivDefense, ivMagicDefense, ivSpeed,
        item.source,
      );
      outcome = parseEnemyBeliefSeedResult(raw);
    } catch (e) {
      outcome = { ok: false, detail: String(e) };
    }
    if (!outcome.ok) {
      // 失败也入账：避免每轮重试风暴（同槽本局只尝试一次）。
      recordEnemyBeliefSeedAttempt(enemyBeliefSeedAttempts, epochKey, item.slot, `failed:${outcome.detail}`);
      failed += 1;
      diagLog(
        'belief-seed',
        `槽 ${item.slot}→引擎${engineSlot} seed 失败（${item.source}）：${outcome.detail}`,
      );
      continue;
    }
    recordEnemyBeliefSeedAttempt(enemyBeliefSeedAttempts, epochKey, item.slot, `seeded:${item.source}`);
    seeded += 1;
  }
  diagLog(
    'belief-seed',
    `seed 汇总（epoch=${epochKey} 敌侧=${enemySide}）：成功 ${seeded} 失败 ${failed} 跳过（本局已尝试）${skipped}`,
  );
}
/** A2：协议静默离局——最近一次动作序号与时刻（仅本局；新局/停止复位）。 */
let lastProtocolTurnHint: number | null = null;
let lastProtocolActivityAt = 0;
let silentLeaveInFlight = false;

/** A2：会话级自愈/静默守卫复位（新局 / 停止 / 会话重建三处共用）。 */
function resetDesyncAndSilenceGuards(): void {
  rustDesyncDegraded = false;
  visualMisaligned = false;
  lastDesyncReinjectAt = 0;
  recomputeEngineMisaligned();
  lastProtocolTurnHint = null;
  lastProtocolActivityAt = 0;
  silentLeaveInFlight = false;
}
/** 错位**回升**连击计数（P0-5；仅降级态下累计连续匹配回合数，达阈值复位降级）。 */
let misalignRecoverStreak = 0;
/**
 * 技能面未落地态（2026-11-01，报障 #53 复盘）：**协议携带面已拿到、但引擎当前面还没换成它**
 * ⇒ 军师此刻是按图鉴/带入面算的（实机 #53：水灵协议 4 技 vs 引擎 7 图鉴技，best=羽翼庇护
 * ——水灵根本没带这技）。该态下停发军师（与错位降级同一通道，理由区分），面落地后自愈。
 *
 * 置位/清位只在本文件 `restoreMyActiveSkillsFromTruth` 的两处「闸后确定态」：
 * ①整面写入成功（wrote>0）→ 置位；②引擎面已含目标 4 技（need=false）→ 清位。
 * 闸前早退（无真值/实体分叉/串宠否决/视觉否决/抖动等待）一律不动——那些态的引擎面本身
 * 是可信旧面，停发反而是误伤。
 */
let skillFaceStale = false;
/** 技能面未落地态的最近一次留痕签名（防每拍刷屏）。 */
let lastSkillFaceStaleLogged = '';

/**
 * ADR-257 D2（2026-11-02，用户拍板「停发并说明原因」）：**技能面未校准**态——
 * 未配置队伍且协议携带面（逐只 f12 / 动态栏 / f25 1..4）未到（<4 技）⇒ 引擎面是
 * 图鉴/使用率推演，军师若继续算就会推荐本局没带的技能（实机：雪影娃娃被推《冬至》）。
 *
 * 与 `skillFaceStale` 分工：`stale` = 已拿到确认面、刚写回引擎等生效；
 * `uncalibrated` = 根本没有确认面。两者都停发，但文案不同（避免用户误判成引擎错位）。
 */
let skillFaceUncalibrated = false;
let lastSkillFaceUncalibratedLogged = '';
/** ADR-459 D5：上一次停发审计键（只在状态迁移时打一行 `[advice-audit]`）。 */
let lastAdviceAuditKey = '';

/**
 * 军师停发的**唯一**出口（三源独立，任一成立即停发）：视觉错位降级 ∪ 技能面未落地 ∪
 * 技能面未校准。ADR-459 P0-1：Rust 失同步降级**不在这里**停发——它由引擎
 * `session_advice` 返回 `reason=engine_desync` 的停发载荷（原因/回合号随载荷透出），
 * 本层若先停算就会把该原因吞掉。
 * 旧实现两处直接调 setAdviceDegraded，会出现「错位恢复时把技能面停发一起清掉」的
 * 互相覆盖；收拢到单点后由状态派生，幂等。
 */
function syncAdviceDegraded(): void {
  let reason: 'misalign' | 'skill_sync' | 'skill_uncalibrated' | null = null;
  if (visualMisaligned) reason = 'misalign';
  else if (skillFaceStale) reason = 'skill_sync';
  else if (skillFaceUncalibrated) reason = 'skill_uncalibrated';
  if (reason) setAdviceDegraded(true, reason);
  else setAdviceDegraded(false);
  // ADR-459 D5：每次停发/恢复打一行机读审计（状态迁移才打，防逐拍刷屏）。
  const clearedBy =
    reason === 'skill_sync'
      ? 'skill_face_writeback'
      : reason === 'skill_uncalibrated'
        ? 'skill_face_calibration'
        : 'next_decision_point';
  const auditKey = reason ?? 'ok';
  if (auditKey !== lastAdviceAuditKey) {
    lastAdviceAuditKey = auditKey;
    diagLog(
      'advice-audit',
      `state=${reason ? 'unavailable' : 'ok'} reason=${reason ?? '-'} scope=decision turn=${engineSnapshot?.turn ?? mirrorTurn} fingerprint=- legalTurn=- clearedBy=${reason ? clearedBy : '-'}`,
    );
  }
}

/** 技能面未校准态迁移（幂等；只记迁移，不逐拍刷屏）。 */
function setSkillFaceUncalibrated(next: boolean, detail: string): void {
  if (skillFaceUncalibrated === next) return;
  skillFaceUncalibrated = next;
  const sig = `${next ? 'uncalibrated' : 'calibrated'}:${detail}`;
  if (sig !== lastSkillFaceUncalibratedLogged) {
    lastSkillFaceUncalibratedLogged = sig;
    diagLog(
      'skill-panel',
      next
        ? `技能面未校准 ⇒ 军师停发（避免推荐本局未携带技能）：${detail}`
        : `技能面已校准 ⇒ 军师恢复：${detail}`,
    );
  }
  syncAdviceDegraded();
}

/** 技能面未落地态迁移（幂等；只记迁移，不逐拍刷屏）。 */
function setSkillFaceStale(next: boolean, detail: string): void {
  if (skillFaceStale === next) return;
  skillFaceStale = next;
  const sig = `${next ? 'stale' : 'ok'}:${detail}`;
  if (sig !== lastSkillFaceStaleLogged) {
    lastSkillFaceStaleLogged = sig;
    diagLog(
      'skill-panel',
      next
        ? `技能面未落地 ⇒ 军师停发（引擎面仍是图鉴/带入面）：${detail}`
        : `技能面已落地 ⇒ 军师恢复：${detail}`,
    );
  }
  syncAdviceDegraded();
}

/**
 * 玩家名独立探针尝试上限（fix-probe，2026-09-16）。
 *
 * 探针**不依赖场景判分**（见 probePlayerNames），代价是每轮最多 2 次额外 OCR；区域若未标定
 * 会永远探不到 ⇒ 以上限封顶防「每帧空转」（F9 错误自旋上限）；新对局会话数据复位时重新武装。
 */
const PLAYER_NAME_PROBE_MAX_ATTEMPTS = 30;
/** 玩家名独立探针已尝试轮数（超上限停探，见 PLAYER_NAME_PROBE_MAX_ATTEMPTS）。 */
let playerNameProbeAttempts = 0;
/** 探针计数所属会话（`session.data.startedAt`）；新对局值变化即重新武装（防首局耗尽后后续局必判 draw）。 */
let playerNameProbeSessionStart = 0;

/**
 * 启动自动循环挂载（幂等；非 Tauri 环境空操作）。
 * 调用点两处：`assistantBackgroundBoot` 冷启动挂载（保证悬浮球/热键在不进任何页面时也生效）、
 * 扫描页接线区（`DesktopAssistantScanPage`）。旧工具条页 `/assistant` 已移除。
 */
export function startAssistantAutoLoop(): void {
  if (started || !isTauri()) return;
  started = true;
  // 批 10：pet_faint 直采监听（本模块自持，绕开 seam 跨 chunk 双实例；幂等）。
  startProtocolFaintListener();
  // ADR-081：battle_settle 直采监听（协议终局判定；同款自持形态）。
  startProtocolSettleListener();
  // V50：↻ 手动刷新技能（purpose 帧）直采监听——本模块持有技能回写全链（依赖与
  // assistantLineupFlow 保持单向：那边跳过 purpose 帧，这边消费，杜绝循环导入）。
  void listen<WindowCapture>(EV_ASSISTANT_CAPTURE, (event) => {
    const cap = event.payload;
    if (!cap || cap.purpose !== 'skills_refresh') return;
    if (!running) {
      void showBriefNote('技能刷新：自动循环未启动（先点球开局）').catch(() => {});
      return;
    }
    void refreshMyActiveSkillsFromCapture(cap);
  });
  // V53：协议驱动镜像 tick（CORR-RECOG-011：视觉不阻塞主链）——播种/推进/推送独立于视觉。
  protocolMirrorTimer = window.setInterval(() => void protocolMirrorTick(), 2000);
  // ADR-333 P1：无感身份观测（60s 一次 + 启动即跑一次）。写在协议累积器侧而非对局侧：
  // 档案 `0x0102` 只在开精灵盒子时下发，与是否在局无关；去重/失败上限见该模块。
  if (playerIdentityTimer === null) {
    playerIdentityTimer = window.setInterval(
      () => void pollPlayerIdentityObservation(),
      60_000,
    );
    void pollPlayerIdentityObservation();
  }
  // 2026-10-19 用户拍板：手动记录窗整体退役——对局开始不再自动打开记录窗。
  // V20：白名单后到重推订阅（浮窗协议优先展示）。
  bindLineupWhitelistRepush();
  // 载荷三态（见 assistant_overlay.rs EV_AUTO_TOGGLE）：
  // - `{ stop_only: true }`：仅停止（悬浮球「结束对局」确认按钮）；
  // - `{ intent: 'start' }`：悬浮球单击「开一局」——显式意图，走幂等启动（见 startAssistantAutoLoopByIntent）；
  // - `{ stop_only: false }` / 空载荷：启停切换（2026-10-13 起热键不再发空载荷——用户口径
  //   「快捷键只截图不调起」，该分支已无生产方，保留作载荷兼容；扫描页启停按钮直调本函数）。
  void listen<{ stop_only?: boolean; intent?: string }>(EV_ASSISTANT_AUTO_TOGGLE, (event) => {
    const payload = event.payload;
    // 批2 幽灵停止定音探针：原始载荷 + 上下文 nonce + 当前 running 一并留痕。
    diagLog(
      'auto',
      `[toggle] ctx=${CONTEXT_NONCE} 载荷=${JSON.stringify(payload ?? null)} running=${running}`,
    );
    if (payload?.stop_only === true) void stopAssistantAutoLoop('stop_only');
    else if (payload?.intent === 'start') void startAssistantAutoLoopByIntent();
    else void toggleAssistantAutoLoop();
  });
  // 悬浮球挂载 / 看门狗热重启后索取运行态（球窗与主窗 JS 上下文不共享）：回推一次当前态。
  void listen(EV_ASSISTANT_AUTO_QUERY, () => {
    notifyState();
  });
  // F-84（2026-10-16）：浮窗就绪（挂载 / 看门狗热重启后重挂）⇒ 回推运行态——浮窗「用户入场」
  // 正向门控（F-84：数据到达不得自行开视图，只有点球开局的会话才允许切 battle，见 OverlayRoot
  // `sessionEnteredRef`）依赖本广播；旧实现只在启动/停止时广播，浮窗热重启后本地门控复位
  // 且收不到历史广播 ⇒ 会误判「未入场」而整局不显示战斗卡。notifyState 幂等。
  void listen(EV_OVERLAY_READY, () => {
    notifyState();
  });
  void listen<{ active: boolean; gameActive?: boolean }>(EV_ASSISTANT_FOREGROUND, (event) => {
    // 2026-11-20：gameActive = 只认游戏窗口（Rust 同批新增）；旧壳无该键 ⇒ 回落 active。
    gameForeground =
      typeof event.payload?.gameActive === 'boolean'
        ? event.payload.gameActive
        : event.payload?.active === true;
    if (!running) return;
    poller.setForeground(event.payload?.active === true);
  });
  // ADR-084：协议关键事件（回合动作/力竭/新局/结算/白名单）到达 → ①主轮询立即插一轮
  // （战场帧识别免「档位间隔等待」）②协议镜像即时推进（2s setInterval 退化为兜底）。
  // 横幅侧的即时触发由 assistantBannerWatch 自持的 EV_VISION_KICK 监听承担（职责分离）。
  void listen<{ reason: string }>(EV_VISION_KICK, () => {
    if (!running) return;
    poller.kick();
    void protocolMirrorTick();
  });
}

/** 热键启停自动记录（循环未运行 → 启动；运行中 → 停止）。 */
export async function toggleAssistantAutoLoop(): Promise<void> {
  if (running) {
    await stopAssistantAutoLoop('toggle');
  } else {
    await startAssistantAutoLoopNow();
  }
}

/**
 * 悬浮球单击「开一局」——按**显式意图**启动，不做启停切换（2026-09-18 缺陷修复）。
 *
 * 球窗本地运行态来自主窗经 Rust fan-out 的 `EV_AUTO_STATE` 广播（球窗与主窗 JS 上下文不共享），
 * 可能与主窗真态脱节：广播丢失、或球窗看门狗热重启后 `query` 未回推，球即停留在「未运行」。
 * 旧口径下球此时发 `toggle`，主窗 `toggleAssistantAutoLoop` 见 `running===true` 转入停止路径
 * ⇒ `stopAssistantAutoLoop` → `session.inBattle` 为真时 `settleBattle('draw')`
 * ⇒ 用户实测「对局到一半悬浮球自动退出了对局，明明对局还没结束」（日志 2026-09-16 23:01 / 23:03 复现）。
 *
 * 现口径：主窗为运行态的**唯一权威**——已在运行即**忽略**（用户「开一局」的意图已被满足），
 * 并回推一次真态让球窗配色自愈；未运行才真正启动。停止仍只走球窗「结束对局」确认（`stop_only`）这条显式路径。
 */
async function startAssistantAutoLoopByIntent(): Promise<void> {
  if (running) {
    diagLog('auto', '球单击开一局：主窗已在运行 → 忽略（防球窗态脱节误停）');
    notifyState();
    return;
  }
  await startAssistantAutoLoopNow();
}

/** 当前自动循环状态（扫描页状态芯片渲染用）。 */
export function getAssistantAutoLoopState(): AssistantAutoLoopState {
  return {
    running,
    polling: poller.isPolling,
    phase: session.phase,
    // 通道健康与运行态同源广播（球/面板/扫描页读同一份判定；ADR-265 D2）
    channelDead: captureChannelDead(),
  };
}

/** 敌方随机指示器证据入会话（W51/9A-5②：扫描页手动识别链消费点；自动链内部自消费）。 */
export function notifyEnemyRandomIndicator(): void {
  session.updateEnemyHasRandom(true);
}

/** 订阅自动循环状态变化（返回退订函数）。 */
export function onAssistantAutoLoopState(
  cb: (s: AssistantAutoLoopState) => void,
): () => void {
  stateListeners.push(cb);
  cb(getAssistantAutoLoopState());
  return () => {
    const i = stateListeners.indexOf(cb);
    if (i >= 0) stateListeners.splice(i, 1);
  };
}

/** 2026-10-20：把会话相位同步给镜像 DTO（battleLive）——非对局态浮窗不得显示战斗卡。 */
function syncMirrorBattleLive(): void {
  setMirrorBattleLive(session.phase === 'battle' || session.phase === 'result');
}

function notifyState(): void {
  syncMirrorBattleLive();
  const s = getAssistantAutoLoopState();
  stateListeners.forEach((cb) => cb(s));
  // 跨窗广播运行态（主窗 → 全部窗口）：悬浮球为独立 webview、JS 上下文不共享，
  // 故必须经 Rust fan-out（overlay_auto_state → EV_ASSISTANT_AUTO_STATE），球据 running 换灰 / 蓝两态。
  void invoke('overlay_auto_state', { json: JSON.stringify(s) }).catch(() => {});
}

/**
 * F-51 A1 · 统一游戏边界漏斗（设计稿 §三.3 / 数据流规格 §四）：三个边界（新局 0x3bc /
 * 结算 settle / 停止 stop）的**公共重置只在此声明**——此前散在三处、漏一个出一个的
 * 跨局泄漏类（protocolDeaths/autoRosters/turnHint/starter 缓存/面板残留…）从结构上收口。
 * 各边界特有逻辑（结算落库 / 新局广播+自动重启 / 停止收尾）留在各自路径。
 * 顺序敏感：真值层先清，镜像/引擎态随后（引用真值），门禁最后。
 */
function applyGameBoundaryCommon(): void {
  // **ADR-306 W1**：局边界 = 通道健康场景窗口重开（结算/停止立即退出判定；
  // 新局由战斗视觉帧在 2s 内重新喂入，不误报）。
  noteBattleSceneExit();
  // F-84 步骤 2（ADR-127 §4）：三边界（新局 0x3bc / 结算 settle / 停止 stop）同源 = **显示会话
  // 关闭点**——纪元自增 ⇒ 此前的在飞载荷全部作废（浮窗按 maxEpoch 丢弃）。新局路径需在调用后
  // 按 running 续开（见 0x3bc 处理）；结算/停止路径 **不** 续开（等待用户重新点球入场）。
  // 记账会话（`AssistantBattleSession`/`running`）不在此收尾——显示结束 ≠ 记账结束
  //（用户 2026-10-16 裁定：引擎结束因数据链经多手消费不可绝对保证，不作为真正的结束标准）。
  closeDisplaySession('边界漏斗（新局/结算/停止同源）');
  resetProtocolTruthForNewGame();
  // ★ 视觉对拍会话边界复位（节流键与脉冲基线不跨局）。
  resetVisionCrossCheckForNewGame();
  resetClusterMaps();
  resetProtocolSeam({ dropStarterLineup: true });
  resetBattleMirrorForNewGame();
  resetSharedEngineSession();
  autoRosters = null;
  visionConf.my.fill(0);
  visionConf.enemy.fill(0);
  setProtocolCardEnabled(false);
  resetLineupPanelGate();
  resetTruthGate();
  clearImportedTeam();
  lastCompletedTurnEvents = [];
  setTurnEcho(null, []);
  // ADR-132 P0-①/P0-③：播种槽位映射与校准留痕随边界清（协议真值层侧在
  // resetProtocolTruthForNewGame 内同源清空；此处清 poller 侧镜像）。
  engineSlotMapState = { my: null, enemy: null };
  setEngineSlotMap({ my: null, enemy: null });
  // 2026-10-20：边界后进入「等待新局 0x3bc」态（见 awaitingNewBattleStarter 注释）。
  awaitingNewBattleStarter = true;
  engineSeededRosterSig = '';
  calibrateNoFieldLogged = false;
  // ADR-132 F-95：自动代入去重签名随边界清（下一局名单变化即重新尝试匹配）。
  resetAutoImportDedupe();
  // ADR-137 P-B1：训练样本采集器随边界清（上一局未上传的残留行不带进下一局）。
  assistantTrainingRecorder.reset();
  // ADR-143：回放帧内存随边界清（结算路径已先 takeReplayFrames() 快照再落库）。
  resetReplayFrames();
  diagLog('auto', '边界漏斗：真值/seam/mirror/引擎/视觉roster/门禁/带入 全量复位（新局·结算·停止同源）');
}

/**
 * 会话启动（唯一开局实现；人手点球与 ADR-214 自动开局共用）。
 *
 * @param opts.origin `user`（点球/热键，默认）或 `auto`（协议 0x3bc + 首发呈现轮询）。
 *   只影响日志与提示文案——**两入口走同一路径**，不存在第二条开局逻辑（L1-016）。
 * @param opts.lineupJson 自动开局轮询已构建好的首发面板载荷（含视觉识别结果）。
 *   给了就**替代**「会话启动补推」的协议名单面板；不给 = 现行为（协议名单面板）。
 */
async function startAssistantAutoLoopNow(opts?: {
  origin?: 'user' | 'auto';
  lineupJson?: string | null;
  /** ADR-468 D4：自动开局的原因串（starter_lineup / fallback_starter 文案区分；诊断与球状态面用）。 */
  autoReason?: string;
}): Promise<void> {
  if (running || !isTauri()) return;
  if (recordMode) {
    diagLog('auto', '记录模式：拒绝启动局内识别（协议采集/上报/账本收尾不受影响）');
    notifyState();
    return;
  }
  const origin = opts?.origin ?? 'user';
  // ADR-468 D4：任何开局（含显式点球）解除停局闩——闩只拦「自动重开」，不拦用户意图。
  autoStartStoppedLatch = false;
  // ADR-214：任何开局都作废在飞的自动开局探测（防「探测结束又开一次」）。
  autoStartToken += 1;
  running = true;
  // F-84 步骤 2（ADR-127 §4）：**点球 = 显示会话唯一入口**——开启显示会话（生产侧闸门随之
  // 放行；在此之前一切助手链载荷被丢弃 = 用户口径「数据到达不得自行开视图」）。
  // ADR-214：自动开局的等价性靠「同一函数 + 同一入口语义（用户已在首发界面 = 用户意图）」保证。
  openDisplaySession(
    origin === 'auto'
      ? opts?.autoReason ?? '自动开局（首发 6 只呈现）'
      : '点球开局（唯一会话入口）',
  );
  diagLog('auto', `显示会话开启：${JSON.stringify(getDisplaySessionSnapshot())}`);
  // V51：新会话启动 ⇒ 协议专用战斗卡通道复位（上一局收尾时的禁复活门禁解除）。
  setProtocolCardEnabled(true);
  voter.reset();
  session.reset();
  lastSentinelHash = null;
  lastBattleHash = null;
  lastSceneDiag = '';
  regionCache = null;
  geometryMismatchWarned = false;
  autoRosters = null;
  visionConf.my.fill(0);
  visionConf.enemy.fill(0);
  clearStarterPopupSkillNames();
  starterInspectAttempted = false;
  resetLineupPanelGate();
  // 会话启动补推快路径（2026-09-24，与协议即推会话门禁配套）：用户点球晚于 0x3bc 到达时
  // （订阅事件已错过），此处从协议缓存补推首发面板——点球 → 面板立即出（协议数据源），
  // 不必等视觉轮次。协议未到则空操作，面板仍由后续订阅/视觉链交付。
  // ADR-214：自动开局已持有视觉富化载荷 ⇒ 跳过补推（避免「协议卡先闪一下再被替换」）。
  if (!opts?.lineupJson) pushProtocolOnlyLineupPanel('会话启动补推');
  // P0-C/L-11 定音凭证：版本指纹进日志——「此刻跑的哪套行为」唯一可判（配合语义注释）。
  diagLog('auto', `助手链版本指纹 V${ASSISTANT_CHAIN_VERSION}（敌方技能实际伤害降序/簇手动模式/闭集纠错）`);
  // E-20 / 会话边界：协议真值白名单**不再在此清空**（2026-09-21 换锚）——首发界面打开时刻
  // `0x3bc`（starter_lineup）已把本局我方名单推入接缝，且早于用户点球的典型时刻；此处清空会
  // 恰好抹掉它（缺口台账 L-6 根因）。跨局残留改由三重锚点约束：①局末 stop 处仍复位（下一局
  // 启动前不残留）；②新对局 `0x3bc`/`0x1316` 逐帧覆盖名单；③Rust 侧换钥复位去重游标。
  // E-19 / 会话边界：可见性闸门待落板真值复位（禁跨局残留——上一局未落板真值不得补落本局面板）。
  resetTruthGate();
  mirrorTurn = 0;
  pendingTurnEvents = [];
  // ADR-143：新会话从零开始采集回放帧（上一局残留帧不得跨局）。
  resetReplayFrames();
  bannerDriver = null;
  // 批1 · L-15：横幅监听通道随循环启动复位（上次 stop 已停，此处保险 + 场景态清零）。
  stopBannerWatch();
  lastBattleScene = null;
  // ADR-110：待选面板态随战斗场景态同点位复位（新对局从无面板重新确认）。
  selectionUiTracker.reset();
  // 批2：纠错迟滞/限额随新对局重新武装。
  resetReconcileState();
  // 2026-10-19（实机「已配阵容但乌拉塔只有观测技能」）：**点球开局不得清带入**——
  // 新局 0x3bc 边界（applyGameBoundaryCommon）已先清旧队并 resetAutoImportDedupe，
  // 随后协议名单触发自动代入；此处再清会把**本局刚代入的 6/6 配置**抹掉（日志铁证：
  // 05:49:11 自动代入「潮汐」→ 05:49:14 会话边界清空 → 播种/面板无配置）。
  // 跨局残留由新局边界负责，本处保留带入态。
  lastSkillWritebackKey = '';
  // 2026-11-01：技能面接受账随新局清空（跨局不得沿用上一局的已接受面）
  skillFaceBook.clear();
  // ADR-448 L0：技能面/池审计去重随新局清（同一签名在新局也要能再打一次）
  lastSkillPoolEntryAudit.clear();
  lastSkillFaceCorrectionAudit = '';
  lastSkillFaceFlapLogged = '';
  lastSkillRestoreSig = '';
  lastSkillRestoreAtMs = 0;
  resultFrameStreak = 0;
  heartbeatLastMs = 0;
  bannerEventsTotal = 0;
  battleFramesTotal = 0;
  enemySkillNamesBySlot = new Map();
  enemyPriorSampleBySlot = new Map();
  clearEnemyBeliefSeedAttempts(enemyBeliefSeedAttempts);
  resetEnemyCommonBuild();
  engineSeedAttempted = false;
  // ★ ADR-442：新局/边界复位收束去重游标（否则上一局末回合会把新局首回合当重复）。
  lastCloseAppliedRound = -1;
  engineRealStepSeen = false;
  // 2026-10-20：用户主动开循环 = 显式会话入口（不阻塞在「等 0x3bc」——中盘启动无该帧）。
  awaitingNewBattleStarter = false;
  engineSeededRosterSig = '';
  preparedEngineTurn = -1;
  engineSeedMyStarterResolved = false;
  engineSeedEnemyStarterResolved = false;
  lastStarterFieldProbeAt = 0;
  starterFieldProbeInFlight = false;
  engineActive = false;
  engineSnapshot = null;
  misalignStreak = 0;
  misalignRecoverStreak = 0;
  resetDesyncAndSilenceGuards();
  // 2026-11-01：技能面未落地态随会话复位（新局面还没校正，但不该带上一局的停发进新局——
  // 首个可信面到达时的写入会重新置位）。
  skillFaceStale = false;
  skillFaceUncalibrated = false;
  visualFaceConfirmed = null;
  lastSkillFaceStaleLogged = '';
  lastAdviceAuditKey = '';
  syncAdviceDegraded();
  playerNameProbeAttempts = 0;
  playerNameProbeSessionStart = 0;
  // 2026-10-21（beta 实机跨局名单）：点球常晚于 0x3bc（新局事件已错过）。启动时先对齐
  // 纪元并**立即跑一轮协议真值**——否则首个 tick 在名单还没读到时播种，`engineSeedAttempted`
  // 一旦置位整局不再重试（实机：我方名字整局是上一局队伍，技能却是本局真值）。
  try {
    const epochRaw = await invoke<number>('assistant_protocol_battle_epoch');
    const epochNow = typeof epochRaw === 'number' ? epochRaw : Number(epochRaw);
    if (Number.isFinite(epochNow) && epochNow > 0) {
      const crossedBattle = noteProtocolBattleEpoch(epochNow);
      // 纪元跨局 ⇒ 接缝白名单同源清（防上一局名单作为 getProtocolLineupNames 末位兜底）。
      if (crossedBattle) resetProtocolSeam({ dropStarterLineup: true });
      pollerBattleEpoch = epochNow;
      diagLog('auto', `启动纪元对齐 epoch=${epochNow}（本局名单/簇名将在首轮真值轮询后播种）`);
    }
  } catch {
    /* 旧壳无该命令：保持事件路径行为 */
  }
  await pollProtocolTruthNow();
  // ADR-214：自动开局轮询已把识别跑完 ⇒ 结果直接交付（会话已开，桥层来源闸放行）。
  // 交付必须**早于** poller.start()：一次性门禁先置位，轮询首轮的视觉链随之让位，
  // 不会出现「同一局两块面板」。交付失败则退回协议名单面板（L1-019 留痕不静默）。
  if (opts?.lineupJson) {
    try {
      await deliverLineupPanelJson(opts.lineupJson);
      diagLog('auto', '自动开局：首发面板已用轮询识别结果交付（含头像/形态）');
    } catch (e) {
      diagLog('auto', `自动开局：富化面板交付失败，退回协议名单面板——${String(e)}`);
      pushProtocolOnlyLineupPanel('自动开局降级');
    }
  }
  poller.onPollTick = onPollTick;
  poller.start();
  // 2026-11-04：局外排名/分数通道（独立低频）——局外画面静止，主轮询被哨兵跳帧，
  // 三大厅区域只能靠本通道读（首发排名同源补读，见 probeLobbyRankVisionOnce）。
  startLobbyRankProbe();
  void probeLobbyRankVisionOnce();
  diagLog('auto', '自动循环启动：状态已复位，立即调度首轮');
  notifyState();
  await showBriefNote(
    i18n.t(origin === 'auto' ? 'win_assistant_auto_started_by_lineup' : 'win_assistant_auto_started'),
  );
}

// ── ADR-214：自动开局（协议 0x3bc 触发 + 首发呈现轮询） ──────────────────

/** 自动开局轮询令牌：新局 / 手动开局 / 停止都会自增 ⇒ 在飞探测作废（防双开）。 */
let autoStartToken = 0;
/** 轮询期间对局已开始（`0x131a` 先到）⇒ 不再等首发面板，直接开局。 */
let autoStartBattleStarted = false;
/** 用户主动停后「本局不再自动开局」的抑制位（纪元 + 冷却双条件，见 `stopAssistantAutoLoop`）。 */
let autoStartSuppressedEpoch = -1;
let autoStartSuppressedAt = 0;
/**
 * ADR-468 D4 v3：**停局闩**（用户主动停 ⇒ 置位；下一次结算 battle_settle / 显式开局 ⇒ 清除）。
 * 主判——纪元等值判降为辅。为什么不能只靠等值判：语境②的局中重边界会抬纪元击穿等值窗
 * （静默窗 120s ≫ 冷却 30s），停局后自动重开（「刚关又开」，v2 二审实锤链）。
 */
let autoStartStoppedLatch = false;
/** 「用户主动停后 30s 内不再自动开局」冷却窗（纪元未知时的兜底）。 */
const AUTO_START_SUPPRESS_COOLDOWN_MS = 30_000;
/** 自动开局降级日志只打一次（每局）——记录模式/协议未启等静态原因不刷屏。 */
let autoStartSkipLogged = '';
/** 呈现轮询是否在跑（0x3bc 成簇推送会连续触发；并行探测只会抢截图锁）。 */
let autoStartProbeInFlight = false;

/** 读协议对局纪元（不可用 ⇒ -1 = 未知；旧壳/采集未启动都会走这里）。 */
async function readBattleEpoch(): Promise<number> {
  try {
    const v = await invoke<number>('assistant_protocol_battle_epoch');
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : -1;
  } catch {
    return -1;
  }
}

/** 同一原因只留一句日志（自动开局在每局只跑一次，但静态原因会被多局重复命中）。 */
function logAutoStartSkip(reason: string, message: string): void {
  if (autoStartSkipLogged === reason) return;
  autoStartSkipLogged = reason;
  diagLog('auto-start', message);
}

/**
 * ADR-214 自动开局：`0x3bc`（首发界面**打开**）到达后，轮询判定「我方 6 只已完整呈现」，
 * 然后走与点球完全相同的 `startAssistantAutoLoopNow`。
 *
 * 门禁顺序（缺一不可）：
 * 1. 已运行 ⇒ 不动（点球/热键/本函数的等价性由此保证）；
 * 2. 记录模式 ⇒ 硬闸（承诺「不做局内识别与截图」，自动开局不得绕过）；
 * 3. 设置 = 手动 ⇒ 不动（现读 Rust 持久化，设置热更即时生效）；
 * 4. 用户主动停的本局 ⇒ **停局闩**（ADR-468 D4 v3 主判，结算清除）+ 纪元等值/冷却（辅判）；
 * 5. 目标游戏窗口不可达 ⇒ 探测必然全失败，直接跳过（不空转、不弹空面板）。
 *
 * @param kind 边界来源（`starter_lineup` = 0x3bc 主路径；`fallback_starter` = 0x1316 兜底，
 *   ADR-468——两者走同一路径与门禁，仅原因串不同）。
 *
 * 失败/超时一律**仍然开局**（用户诉求是「自动」而不是「自动或没有」），只在面板内容上降级：
 * 我方识别 ≥4/6 用视觉富化载荷，否则退回协议名单面板。
 */
async function maybeAutoStartFromStarter(kind: 'starter_lineup' | 'fallback_starter'): Promise<void> {
  if (!isTauri() || running) return;
  // 同一时刻只允许一个呈现轮询在跑（0x3bc 成簇推送会连续触发；多轮并行只会抢截图锁）。
  if (autoStartProbeInFlight) return;
  if (recordMode) {
    logAutoStartSkip('record', '自动开局跳过：记录模式（承诺不做局内识别与截图）');
    return;
  }
  let enabled = false;
  try {
    enabled = await invoke<boolean>('assistant_get_auto_start_mode');
  } catch (e) {
    logAutoStartSkip('setting', `自动开局跳过：读取设置失败（按手动处理）——${String(e)}`);
    return;
  }
  if (!enabled) {
    logAutoStartSkip('manual', '自动开局跳过：设置为「手动开局」（点球/热键照常）');
    return;
  }
  // ADR-468 D4 v3：**停局闩优先**——用户主动停止后，直到下一次结算（或显式开局）前
  // 不得自动重开。等值判（下方）降为辅判：语境②的局中重边界会抬纪元击穿等值窗
  // （等值窗过期 + 冷却 30s ≪ 静默窗 120s），闩以「结算」为清除条件，与用户意图严格对齐，
  // 不依赖任何纪元不变量（v2 二审实锤链）。
  if (autoStartStoppedLatch) {
    logAutoStartSkip('stop-latch', '自动开局跳过：停局闩（用户已停止本局，待结算解除）');
    // ADR-472 探针：停局闩跳过事实（H3「停止后不自动重开」的直接证据）。
    void invoke('verify_probe_record', {
      probe: 'fallback_1316',
      facts: { layer: 'panel', kind: 'stop_latch_skip' },
    }).catch(() => {});
    return;
  }
  const epochNow = await readBattleEpoch();
  // 抑制位判据（辅）：**同纪元**（同一局，纪元未知 -1 时不得命中）或**停后 30s 内**。
  const sameEpoch = autoStartSuppressedEpoch > 0 && epochNow === autoStartSuppressedEpoch;
  if (
    autoStartSuppressedAt > 0
    && (sameEpoch || Date.now() - autoStartSuppressedAt < AUTO_START_SUPPRESS_COOLDOWN_MS)
  ) {
    logAutoStartSkip('suppressed', `自动开局跳过：用户已主动结束本局（epoch=${epochNow}/${autoStartSuppressedEpoch}）`);
    return;
  }
  try {
    await invoke('assistant_target_window_size', { processName: getTargetProcessName() });
  } catch (e) {
    logAutoStartSkip('no-window', `自动开局跳过：游戏窗口不可达——${String(e)}`);
    return;
  }

  autoStartSkipLogged = '';
  autoStartToken += 1;
  const token = autoStartToken;
  autoStartBattleStarted = false;
  diagLog(
    'auto-start',
    kind === 'fallback_starter'
      ? '自动开局：fallback_1316 已到（0x3bc 已被官方移除，0x1316 兜底）⇒ **协议名单先行开局**（不再等视觉）'
      : '自动开局：0x3bc 已到（首发界面打开）⇒ **协议名单先行开局**（不再等视觉）',
  );
  // 协议先行：先把名单灌进接缝（白名单 = 识别约束）。
  // 新局边界刚执行过 `resetProtocolSeam({dropStarterLineup:true})`，不补这一步会裸识别。
  try {
    await pollProtocolTruthNow();
  } catch (e) {
    diagLog('auto-start', `自动开局：协议真值预读失败（继续开局）——${String(e)}`);
  }
  // **ADR-306 实机修正（2026-11-08）**：旧实现先跑 `probeStarterLineupPanel` 再开局——
  // 视觉不可用（未标定 / 截图几何不符）时白等 ~5s，且用户这 5s 内点球会抢走开局，
  // 表现成「自动开局没起」。这违反「协议是一级真值」：边界一到就该起，
  // **视觉只做富化、不作前置门控**（L1-020）。
  // 现在：立刻用协议名单开局；视觉富化改为**开局后**后台补齐（成功则覆盖面板）。
  if (token !== autoStartToken || running) return;
  await startAssistantAutoLoopNow({
    origin: 'auto',
    lineupJson: null,
    autoReason:
      kind === 'fallback_starter' ? '自动开局（0x1316 兜底·协议名单）' : '自动开局（首发 6 只呈现）',
  });
  diagLog('auto-start', '自动开局完成（协议名单面板）；视觉富化转后台，不再阻塞开局');
  // ADR-472 探针（fallback_1316 面板层）：自动开局事实（H1 渲染门 + H3 序列锚点；
  // 只报事实不判定，判定单点在 tools/verify/probe_ingest.py）。失败静默（旁路）。
  void invoke('verify_probe_record', {
    probe: 'fallback_1316',
    facts: { layer: 'panel', kind: 'auto_open', source: kind },
  }).catch(() => {});
  // 后台富化：探测到 ≥4/6 槽可信则用视觉面板覆盖（失败不影响已开的局）。
  void (async () => {
    let probed: Awaited<ReturnType<typeof probeStarterLineupPanel>> | null = null;
    autoStartProbeInFlight = true;
    try {
      probed = await probeStarterLineupPanel({
        deadlineMs: STARTER_PROBE_DEFAULTS.deadlineMs,
        shouldAbort: () => token !== autoStartToken || !running || autoStartBattleStarted,
      });
    } catch (e) {
      // 视觉不可用是**已知可能**（未标定/几何不符）：留痕即可，协议面板已上屏。
      diagLog('auto-start', `视觉富化探测失败（保留协议名单面板）：${String(e)}`);
    } finally {
      autoStartProbeInFlight = false;
    }
    const myHits = probed?.myHits ?? 0;
    if (probed?.json && myHits >= 4 && token === autoStartToken && running) {
      await deliverLineupPanelJson(probed.json);
      diagLog('auto-start', `首发面板富化：我方 ${myHits}/6 槽识别可信 ⇒ 已覆盖协议名单面板`);
    } else if (token === autoStartToken && running) {
      diagLog('auto-start', `视觉富化未达标（我方 ${myHits}/6）⇒ 保留协议名单面板`);
    }
  })();
}

/// 2026-10-25：导出供 Beta 启动闸在资格撤销时停循环（对外仍是幂等停止语义）。
export async function stopAssistantAutoLoop(reason: string = 'stop'): Promise<void> {
  // V47：会话边界清「簇→技能/名/归属」映射（与新对局按钮同口径；防下一局用旧局名归属施放）
  resetClusterMaps();
  if (!running) {
    diagLog('auto', `[stop] ctx=${CONTEXT_NONCE} 已未运行（reason=${reason}）——忽略记账，显示面照清（F-84）`);
    // ADR-214：结算后 running 已被置 false，用户再点「结束」也要挂本局抑制位，
    // 否则本局残留的 0x3bc 簇帧会把刚收起的会话再开出来。
    autoStartToken += 1;
    autoStartSuppressedEpoch = await readBattleEpoch();
    autoStartSuppressedAt = Date.now();
    // ADR-468 D4 v3：停局闩（主判，结算清除）——等值判可被语境②局中重边界击穿。
    autoStartStoppedLatch = true;
    // F-84（2026-10-16 用户口径「结束就应该清除面板，不该留到下一局」）：早退分支也执行
    // **幂等**收尾——若本局已自动结算（settleBattle 把 running 置 false），用户再点球确认
    // 「结束对局」时旧实现整段跳过 ⇒ 浮窗若仍有任何残留面板无人清（实机 17:29 类路径）。
    // teardown 只发 hide 事件（清内容 + 无其他面板时真隐藏），重复调用无副作用。
    // 2026-12-25：停止 = 边界——早退分支同样必须关决策点 + 停搜索宿主（幂等，无状态
    // 时空操作）。实机结算后 running 已 false，但在途识别链可能重新播种出幻影决策点
    // 拉起军师 Worker（1.75GB / sims 持续涨），用户点「结束对局」必须能停掉它。
    resetBattleMirrorForNewGame();
    await teardownOverlayWindows();
    return;
  }
  running = false;
  // V51：停止即禁协议专用卡（对局中停止走 settleBattle 已禁；此处覆盖非对局停止路径）。
  setProtocolCardEnabled(false);
  // ADR-214：用户主动停 = **本局不再自动开局**（0x3bc 成簇，Rust 去重规则「同内容间隔
  // ≥20s = 新局」⇒ 停止后仍可能再来一帧；没有抑制位就会「刚关又开」）。
  autoStartToken += 1;
  autoStartSuppressedEpoch = await readBattleEpoch();
  autoStartSuppressedAt = Date.now();
  // ADR-468 D4 v3：停局闩（主判，结算清除）——与上方早退分支同款。
  autoStartStoppedLatch = true;
  // V53：协议镜像 tick 一并停。
  if (protocolMirrorTimer !== null) {
    window.clearInterval(protocolMirrorTimer);
    protocolMirrorTimer = null;
  }
  // ADR-333 P1：身份观测定时器随之停（观测本身与对局无关，但停循环即停采集旁路）。
  if (playerIdentityTimer !== null) {
    window.clearInterval(playerIdentityTimer);
    playerIdentityTimer = null;
  }
  poller.stop();
  // 批1 · L-15：循环停 = 横幅监听通道一并停（对局外不得继续抓帧）。
  stopBannerWatch();
  // 2026-11-04：局外排名/分数通道随循环停（不停会持续抓帧，违反同一条纪律）。
  stopLobbyRankProbe();
  lastBattleScene = null;
  // ADR-110：待选面板态随战斗场景态同点位复位（新对局从无面板重新确认）。
  selectionUiTracker.reset();
  // 批2 幽灵停止定音探针：**无条件**留痕停止原因（旧实现在非对局态静默停止 ⇒
  // 事后无法区分「谁停的」，23:57 局 running 无日志翻 false 即此盲区）。
  diagLog('auto', `[stop] ctx=${CONTEXT_NONCE} 自动循环停止（reason=${reason} inBattle=${session.inBattle} engine=${engineActive}）`);
  notifyState();
  // 手动结束兜底（Android finish 手动兜底同语义）：对局中停止 → **未判定**写历史收尾。
  // ADR-252：这不是「平局」——对局没有结算帧、胜负未判定，记录照存但不进统计池。
  // V53：对局中判定加协议证据通道（视觉死时 session.inBattle 恒 false ⇒ 此前整局不结算）。
  if (session.inBattle || protocolBattleEvidence()) {
    // 2026-09-16 埋点：区分两个来源（协议结算判定 vs 手动停止兜底）。
    diagLog('auto', '手动停止循环：对局中 → 兜底「未判定」收尾（无结算帧，胜负担未判定）');
    await settleBattle('unknown', null, 'manual_stop');
    // ADR-472 探针：停局事实（H3 序列一环；判定单点在 probe_ingest）。
    void invoke('verify_probe_record', {
      probe: 'fallback_1316',
      facts: { layer: 'panel', kind: 'manual_stop' },
    }).catch(() => {});
  } else if (engineActive) {
    engineActive = false;
    try {
      mirrorBattleEnd();
    } catch {
      /* 引擎会话清理失败不阻断停止 */
    }
  }
  // E-20 / 会话边界：停止即复位协议真值（下一局启动前不得残留本局名单）。
  logFaintSummary('会话停止');
  // F-51 A1：三边界统一漏斗（原散列重置收拢：真值/seam/mirror/引擎/视觉roster/门禁/带入）。
  applyGameBoundaryCommon();
  // 批2 v2 收尾全清**置于所有推送之后**（用户预期「一局结束浮窗全销毁」；实机
  // 复现「隐藏后过一会儿又出现」= 旧顺序把 teardown 放在 setTurnEcho 之前，
  // 而 setTurnEcho 内部会推一次状态 ⇒ Rust emit+show 一体把浮窗又拉起）。
  // 战斗卡 + 首发面板 + 谁先手弹窗一并销毁。
  await teardownOverlayWindows();
  await showBriefNote(i18n.t('win_assistant_auto_stopped'));
}

/** 批2 收尾全清：隐藏全部浮窗（幂等；停止与结算收尾共用单点）。 */
async function teardownOverlayWindows(): Promise<void> {
  await Promise.allSettled([hideBattleOverlay(), hideLineupPanel(), hideWhoFirstPanel()]);
}

/** 轮询 tick（同步返回 ENTERED；异步管线完成经 notifyXxx 复位并调度下一轮）。 */
function onPollTick(): PollTickResult {
  void runPollCycle();
  return 'entered';
}

/**
 * 批 10：协议阵亡真值消费（设计契约§二步 3「协议真值给视觉兜底」的阵亡面）。
 *
 * **实机修正（2026-09-22 首局验证）**：首版经 seam 状态中转（protocolFeed listener 写
 * seam 缓存 → poller 轮询读），实机死讯到达后 poller 恒读空——根因 = vite 多入口打包下
 * seam 存在双实例（浮窗图 chunk 与主窗图各一份，事件落在浮窗份、poller 读主窗份）。
 * 修复 = **本模块自挂 Tauri 事件监听**（pet_faint 载荷直采进模块级队列，listener 回调与
 * 消费同模块实例，天然免疫打包分叉）；seam 缓存保留作诊断面，poller 不再依赖。
 *
 * 每轮前置消费（独立于视觉帧——dead_info 到达与画面变化无关，静止帧同样要消费）：
 * 0x1324 dead_info → id→侧/槽（DBT-PROTO-011，已按实机首条翻转：低簇=敌方）→ roster 名
 * → ①存活面板覆盖标记 ②对局动态即时追加「阵亡」动作。roster 未固化的条目**留队列挂起**
 * （对局内 roster 必然先到；上限 PENDING_DEATHS_MAX 防爆），槽位名空不猜不留痕直挂起。
 */
let pendingDeaths: ProtocolPetDeath[] = [];
const PENDING_DEATHS_MAX = 64;
let protocolFaintListenerStarted = false;

/** 批 10：主窗自挂 pet_faint 直采监听（幂等；非 Tauri 环境不挂）。 */
function startProtocolFaintListener(): void {
  if (protocolFaintListenerStarted || !isTauri()) return;
  protocolFaintListenerStarted = true;
  void (async () => {
    const { listen } = await import('@tauri-apps/api/event');
    await listen<{ kind?: string; deathsJson?: string | null }>(EVENT_PROTOCOL_FEED, (event) => {
      const payload = event.payload;
      if (payload?.kind !== 'pet_faint' || typeof payload.deathsJson !== 'string' || !payload.deathsJson) {
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload.deathsJson);
      } catch (e) {
        diagLog('faint', `pet_faint deathsJson 解析失败：${String(e)}`);
        return;
      }
      if (!Array.isArray(parsed)) return;
      const atMs = Date.now();
      let accepted = 0;
      for (const item of parsed) {
        const rec = item as Record<string, unknown>;
        if (
          rec && typeof rec === 'object' &&
          typeof rec.enemyId === 'number' &&
          typeof rec.myId === 'number' &&
          typeof rec.deadType === 'number'
        ) {
          if (pendingDeaths.length >= PENDING_DEATHS_MAX) pendingDeaths.shift();
          pendingDeaths.push({
            enemyId: rec.enemyId,
            myId: rec.myId,
            ownerId: typeof rec.ownerId === 'number' ? rec.ownerId : null,
            deadType: rec.deadType,
            atMs,
          });
          accepted += 1;
        }
      }
      if (accepted > 0) {
        diagLog('faint', `pet_faint 直采 +${accepted}（队列 ${pendingDeaths.length}）`);
        // 实机二局教训（2026-09-22）：runPollCycle 前置消费在实机从未执行到循环体
        // （三守卫均实证为真却零消化零日志，调用链存在未定位断点）——事件到达即在本
        // 回调内直接消化（回调与队列同闭包，免疫一切调用链/实例问题）；轮询侧消费保留
        // 作 roster 晚到的补消化通道。
        try {
          consumeProtocolDeaths('直采回调');
        } catch (e) {
          diagLog('faint', `直采内联消化异常：${String(e)}`);
        }
      }
    });
    diagLog('faint', 'pet_faint 直采监听已挂载（主窗 poller 自持）');
  })();
}

// ═════════════════════════════════════════════════════════════════════════
// ADR-081：0x132c 结算信号（协议终局判定——视觉结算画面降级为兜底）。
// 实锤：2026-10-03 三局，结算帧已落盘而循环滞留「对局中」至手动停止 ⇒ 兜底 draw
// （打完的胜负局被记成 draw/回合 0/名字空）。本监听与 pet_faint 同款「主窗自挂」形态
// （免疫 vite 多入口 seam 双实例，见上）。
// ═════════════════════════════════════════════════════════════════════════
let protocolSettleListenerStarted = false;
/** 已消费结算的对局 id（防同局重放二次 settle；battleId 缺帧时退化为全量 JSON 比对）。 */
let lastSettleBattleId: string | null = null;
let lastSettleJsonSig = '';
/** ADR-124 P2：最近一次结算帧的 realPvp（0x132c f1.f4；世界/PVE 局 = false）。
 *  统计上传闸门用——「真天梯局才上传」，与 ADR-091 上报同口径；未达 = null（不上传，留痕）。 */
let lastSettleRealPvp: boolean | null = null;
/** V60（F-31）：战斗卡闸门——0x3bc（首发阶段）关门，0x1316 确认首发 / 0x131a 首回合开门。
 *  关门期浮窗不得出现战斗卡（上局残留/新局半截数据都不行），首发面板照常。 */
let battleGateOpen = false;

/** 结算码 → 胜负映射（码表 = docs/协议对表_参考口径_20261003.md 实机验证事实）。
 *  WIN 族（2/18/34/66）→ win；LOSE 族（4/68）→ loss；
 *  RUNAWAY(12) → loss（用户金标准裁定 2026-10-03「我投降了应该是我方败，没有平局这一说」）；
 *  10 MONSTER_RUNAWAY（敌方怪物逃/投）→ win（F-65 用户实锤「敌方投降变平局」）；
 *  132/516 → win、260 → loss（与 F-65 码表同口径，仍无独立样本）。
 *
 *  ✅ 2026-11-13 与服务端 `outcome_family` 已对齐（服务端已翻正；依据 = 段位真值：
 *  局13 code 12 时 `f22` 星 120→119、胜点 500→458；alt 链 code 10 均星数上跳）。
 *  改动本映射须同步 `core/battle-server/src/services/pvp_stats.rs::outcome_family`（L1-016）。
 *  批 1（ADR-353）：导出供 decisionSampler 结算行复用（同映射不复制）。 */
export function settleCodeToResult(code: number): AssistantBattleResult {
  // F-65（2026-10-10 参考口径 BATTLE_RESULT_MAP 对齐 + 用户实锤「敌方投降变平局」）：
  // code=10(MONSTER_RUNAWAY)=敌方怪物逃跑/投降 ⇒ 我方胜（旧漏此码恒 draw）。
  if (code === 2 || code === 18 || code === 34 || code === 66 || code === 10 || code === 132 || code === 516) return 'win';
  if (code === 4 || code === 68 || code === 12 || code === 260) return 'loss';
  // ADR-252：未定向码（0 / 未知）＝**未判定**，不是「平局」——未判定局不入统计池。
  return 'unknown';
}

/** ADR-081：协议结算消费（幂等——会话已 ended 由 settleBattle 内 session.finish 承担）。 */
async function onProtocolSettle(settle: {
  resultCode: number;
  resultName: string | null;
  rounds: number | null;
  seconds: number | null;
  /** ADR-218 B2：0x132c 结算帧 battleId（F-104 十进制字符串；缺帧 = null ⇒ 上传 id 回落 legacy）。 */
  battleId: string | null;
}): Promise<void> {
  if (!running) {
    diagLog('auto', `协议结算丢弃：循环未运行（code=${String(settle.resultCode)}）——但关卡照做（F-47⑥）`);
    // F-47⑥（2026-10-08 投降局实锤 15:47:48）：settle 被 running 守卫吞掉 ⇒ teardown 未
    // 发生 ⇒ 球灰了、面板还挂着上一局内容。结算=对局铁边界：无论循环状态，关卡+镜像
    // 复位必须执行（幂等安全；会话记账本就缺席，跳过）。
    resetBattleMirrorForNewGame();
    resetSharedEngineSession();
    setProtocolCardEnabled(false);
    // F-85 晚批 #6：显示会话一并关闭（纪元自增）——旧实现此支不 close，若后续/在飞载荷
    // 以旧纪元抵达仍可能复活（与 !inBattle 支同源隐患）。
    closeDisplaySession('结算·未运行分支（F-85 晚批）');
    // F-84（2026-10-16）：结算 = 对局铁边界，**显示面全清**——旧实现只 emit 战斗卡隐藏，
    // 首发面板/谁先手弹窗残留（用户口径：结束任一路径都应清除面板内容，日志类除外）。
    // teardown = 三面板幂等隐藏（hide 通道，F-84 起清屏不再走空卡）。
    await teardownOverlayWindows();
    return;
  }
  if (!session.inBattle) {
    diagLog('auto', `协议结算丢弃：会话非对局中（code=${String(settle.resultCode)}）——显示面照清（F-84）`);
    // F-84：会话记账缺席不影响显示收尾——协议结算到达即对局结束，面板不得残留
    //（用户口径 2026-10-16「不管是引擎判断还是网络协议收到结束的信号还是手动结束」）。
    // 幂等：重复到达/迟到帧重复调用无副作用；下局 0x3bc 另行全清。
    closeDisplaySession('结算·非对局分支（F-85 晚批）');
    await teardownOverlayWindows();
    return;
  }
  // V59：协议回合数（0x132c rounds）= 权威回合口径——视觉/横幅通道缺失时 turns 为空
  // ⇒ 落库回合数 0（本局实锤 17 回合照常推进）。finish 取 max(turns, 协议值)。
  if (typeof settle.rounds === 'number' && settle.rounds > 0) {
    session.recordProtocolRounds(settle.rounds);
  }
  const result = settleCodeToResult(settle.resultCode);
  // 2026-10-03 埋点口径对齐 recognizeResultFrame：区分「协议权威判定」与「未判定」。
  diagLog(
    'auto',
    `协议结算：result=${settle.resultCode}(${settle.resultName ?? '?'}) rounds=${settle.rounds ?? '?'} seconds=${settle.seconds ?? '?'} → ${result}` +
      (result === 'unknown' && settle.resultCode !== 0 ? '（码值未定向：样本回传后映射）' : ''),
  );
  // ★ ADR-359：结算前**主动 drain 一次**（结算窗口内晚到的施放事件计入 tailFlushLoss，
  // 仍卡重试队列的计入 dropRetryPendingAtEnd）→ 再结算施放↔行对拍，保证等式闭合。
  try {
    // ADR-582 §5 残留②（2026-12-28）：末回合补行已收敛进 settleBattle 快照段（全部
    // endReason 路径——协议结算/手动停止/静默离开/新局边界都盖到，且在边界清空前发）；
    // 此处只发结算行。
    emitSettleFacts({
      ledgerId: null, // 以日志前缀 `<ledgerId>|` 为准（emitter 解析）；JSON 内不重复
      endReason: 'protocol_settle',
      resultCode: typeof settle.resultCode === 'number' ? settle.resultCode : null,
      result,
      rounds: typeof settle.rounds === 'number' ? settle.rounds : null,
      seconds: typeof settle.seconds === 'number' ? settle.seconds : null,
      settledAtMs: Date.now(),
    });
  } catch {
    /* 语料失败不影响结算 */
  }
  try {
    await flushPerformEventsBeforeSettle();
    reportPerformParityAudit();
  } catch {
    /* 对拍失败不影响结算主链 */
  }
  // ★ ADR-358：本局自审计汇总（零发现也明说，不沉默——离线扫日志即可判「这局有没有异常」）。
  try {
    const summary = auditSummaryLine();
    diagLog('auto', summary);
    // ADR-359：上报一条汇总（warn 命中 ⇒ warning；否则 info）。spool 有 5 分钟指纹去重，
    // 因此把计数放进 context（服务端按版本聚合各审计项命中率）。
    const findings = auditFindingsSnapshot();
    reportDiagnostic({
      event: 'panel_self_audit_summary',
      level: findings.some((f) => f.severity === 'warn') ? 'warning' : 'info',
      summary,
      context: { findings, parity: getPerformParityCounters() },
    });
  } catch {
    /* 审计汇总/上报异常不影响结算主链 */
  }
  // ★ ADR-485：修复自验黑匣子结算汇总（未观测显式列出；fail 优先告警；不改结算主链）。
  try {
    const fixSummary = fixVerificationSummaryLine();
    diagLog('auto', fixSummary);
    const checks = fixVerificationSnapshot();
    reportDiagnostic({
      event: 'fix_verification_summary',
      level: checks.some((c) => c.fail > 0) ? 'warning' : 'info',
      summary: fixSummary,
      context: { checks },
    });
  } catch {
    /* 修复自验汇总/上报异常不影响结算主链 */
  }
  // 2026-10-18 Beta：结算结果/段位截图入账本 vision sidecar（立即 + 延迟；结果 UI 通常
  // 晚于 0x132c 出现）。同 ledger_id 去重；账本已切下一局时 Rust 拒绝挂错对局。
  const ledgerId = await (async () => {
    try {
      const raw = await invoke<string>('battle_ledger_info');
      const info = raw ? (JSON.parse(raw) as { ledgerId?: unknown }) : null;
      return info && typeof info.ledgerId === 'string' ? info.ledgerId : null;
    } catch {
      return null;
    }
  })();
  const captureLedgerVision = (stage: string, delayMs: number): void => {
    if (delayMs > 0) {
      setTimeout(() => captureLedgerVision(stage, 0), delayMs);
      return;
    }
    void invoke<string>('battle_ledger_capture_vision', {
      stage,
      screen: 'battle_result',
      processName: getTargetProcessName(),
      ledgerId,
    })
      .then((r) => diagLog('auto', `[ledger·vision] ${stage} 已存：${r}`))
      .catch((e) => diagLog('auto', `[ledger·vision] ${stage} 失败：${String(e)}`));
  };
  captureLedgerVision('settle_immediate', 0);
  captureLedgerVision('settle_1_5s', 1500);
  captureLedgerVision('settle_4s', 4000);
  captureLedgerVision('settle_8s', 8000);
  // 账本导出/上传已上移到结算监听（不依赖 running/点球；见 finalizeLedgerAfterSettle）。
  // ADR-218 B2：游戏 battleId（0x132c，F-104 十进制字符串）透传给 settleBattle ——
  // 统计/逐回合上传的 battleUid 规范化为 `gb_<battleId>`（与 pvp_records 的游戏 id 同源可 join）；
  // 缺帧（null）时 settleBattle 内部回落 legacy 随机 id。
  await settleBattle(result, settle.battleId);
  // ADR-333 P2b：逐回合回放事实（协议真值）随结算上传。**不 await**（best-effort 旁路，
  // 失败只留痕，不得拖延结算后的局外探查）；空 = 本局无回合观测 / 无 battleId ⇒ 跳过。
  void uploadReplayFactsIfAny(settle.battleId);
  // ADR-273 D7（2026-11-04 用户补充「局外是每局必经阶段」）：结算后**立即**进入赛后局外探查
  // （1s × 20 档），抓住「返回大厅」后的首个稳定帧 ⇒ 赛后胜点/排名读数。
  // 不能只靠 5s 兜底定时器：赛后画面可能在 5s 内就切走（再开局），漏读即本局 Δ 不可得。
  schedulePostSettleLobbyProbe();
}

/** ADR-081：主窗自挂协议生命周期直采监听（幂等；非 Tauri 环境不挂）。
 *
 * V57（2026-10-03 断点收口 · 会话生命周期协议驱动化）：同一监听扩展处理三类协议事件——
 * `starter_lineup`（0x3bc）⇒ 会话进首发态、`turn_observation`（0x131a）⇒ 会话进对局态、
 * `battle_settle`（0x132c）⇒ 结算收尾。根因：inBattle 唯一置位=视觉场景判定，标定失配
 * （如 1024×768）时会话恒 idle ⇒ 结算被丢/兜底 draw（三局实锤 + 留痕行钉死
 * 「协议结算丢弃：会话非对局中」）。协议与视觉双源共写同一状态机，先到先迁移。 */
/** ADR-119 D3：最近一局的排名/段位视觉读数（G7 探测写入、resetReconcileState 随新局清零）。
 *  语义 = 全服排名（CORR-RECOG-028；会话字段名 myScore/enemyScore 为历史命名不改展示层）。
 *  新局未命中不落值 ⇒ 上报 rankVision 缺席（不沿用上局——防脏值跨局）。
 *
 *  2026-11-04 口径修正：字段按**来源域**分层——首发写 `myRankText/enemyRankText/
 *  myIndicatorText/enemyIndicatorText`（双方段位+排名），局外写 `myTierText/myScoreText`
 *  （我方段位名+分数）。见 `lib/rankVision.ts`。 */
let latestRankVision: PvpRankVision | null = null;

/**
 * 局外（大厅/排队/领奖）**账号级**观测（ADR-273 D6 契约）。**不随对局复位**——
 * 段位/胜点是账号属性而非对局事实；赛季号变化即失效（跨赛季禁止沿用），
 * `resetReconcileState` 只把它并回 `latestRankVision`。
 */
let lobbyObservation: LobbyRankObservation | null = null;

/** 多帧一致投票器（ADR-273 D7：单帧不落库）。字段各自独立起票。 */
const lobbySeasonVote = new RankFieldConsensus<number>();
const lobbyTierVote = new RankFieldConsensus<string>();
const lobbyRankVote = new RankFieldConsensus<string>();
const lobbyScoreVote = new RankFieldConsensus<number>();

/** 赛季首次观测日（`seasonDayIndex=0` 的锚；`seasonDaySource='first_seen'`）。 */
let lobbySeasonFirstSeen: { seasonNo: number; dateKey: string } | null = null;

/** 上一次成功写入的观测签名（值不变不重复落日志/上报）。 */
let lobbyObservationSig = '';

/** ADR-203 D8：本局是否已上报 `assistant_rank_vision`（结算点每局一次；同一局重复结算不重报）。
 *  随新局复位（见 `resetReconcileState`）。 */
let rankVisionReportedThisBattle = false;

/**
 * ADR-203 D8：结算点上报「本局排名/段位/分数读数命中情况」。
 *
 * 为什么在结算而不是识别时：首发帧会被每轮轮询反复识别，在识别处发会放大成几十条事件；
 * 结算点是本局唯一收束点，且此时 `latestRankVision` 已代表「本局最后一次命中结果」。
 * 「没识别到」也要报——生产 43 局零 rankVision 正是这个缺口（DBT-STATS-016）。
 *
 * 2026-11-04：命中面按域拆开——`rank_hit`（首发双方排名）、`indicator_hit`（首发段位）、
 * `tier_hit`（局外段位名）、`score_hit`（局外分数）。分开才能定位「哪个区域没标定」。
 */
function reportRankVisionOutcome(): void {
  if (rankVisionReportedThisBattle) return;
  rankVisionReportedThisBattle = true;
  trackEvent(TrackEvents.ASSISTANT_RANK_VISION, {
    my_hit: typeof latestRankVision?.myRankText === 'string' && latestRankVision.myRankText !== '',
    enemy_hit:
      typeof latestRankVision?.enemyRankText === 'string' && latestRankVision.enemyRankText !== '',
    indicator_hit:
      (typeof latestRankVision?.myIndicatorText === 'string'
        && latestRankVision.myIndicatorText !== '')
      || (typeof latestRankVision?.enemyIndicatorText === 'string'
        && latestRankVision.enemyIndicatorText !== ''),
    tier_hit: typeof latestRankVision?.myTierText === 'string' && latestRankVision.myTierText !== '',
    score_hit:
      typeof latestRankVision?.myScoreText === 'string' && latestRankVision.myScoreText !== '',
    source: 'vision',
  });
}

/**
 * ADR-177 P0（2026-10-22）：PVP 上报持久化重试队列。
 *
 * 事实源只有在成功上传后才成为事实；原 fire-and-forget 在断网/未登录/webview 崩溃时
 * 会永久丢局。队列落 localStorage（500 条 / ~3.5MB 上限），启动、每局结算、5 分钟定时、
 * 网络恢复时补发；服务端 UNIQUE(account_id, battle_id) 幂等，重传安全。
 */
const pvpUploadQueue = createPvpUploadQueue({
  post: uploadPvpBattleRecord,
  storage: createLocalStoragePvpQueueStorage(),
  now: () => new Date().toISOString(),
  log: (message) => diagLog('pvp-queue', message),
  // ADR-203 D8：异常轮次上报 `upload_queue` 埋点（失败保留重试 / 确定性 4xx 丢弃）。
  // 正常补发不产生事件——该事件量应长期为 0，一涨即说明上报链路有问题。
  onFlush: (r) => {
    trackEvent(TrackEvents.UPLOAD_QUEUE, {
      queue: 'pvp_battle',
      result: r.dropped > 0 && r.failed === 0 ? 'dropped' : 'failed',
      pending: r.pending,
      failed: r.failed,
    });
  },
});

let pvpUploadQueueStarted = false;

/** 启动补发（幂等；非 Tauri 空操作）。由主窗常驻挂载调用，不依赖点球/页面访问。 */
export function startPvpRecordUploadQueue(): void {
  if (pvpUploadQueueStarted || !isTauri()) return;
  pvpUploadQueueStarted = true;
  const stats = pvpUploadQueue.stats();
  diagLog(
    'pvp-queue',
    `启动：待补发 ${stats.pending} 局${stats.lastError ? `｜上次错误 ${stats.lastError}` : ''}`,
  );
  pvpUploadQueue.start({ intervalMs: 5 * 60 * 1000 });
}

/** ADR-091 P2：会话级 PVP 记录上报器（tauri invoke 依赖注入——名单/身份锚点均缺席容忍）。 */
/**
 * 我方游戏号（协议 uin）解析 —— 上传与**本机记录写戳**共用同一口径（L1-016）。
 *
 * ① ADR-080 手动锚点（Rust 文件）最高优先；② 协议真值层自动判定（localStorage）；
 * ③ 都不确定 ⇒ null（不猜；上传仍进行，服务端按未归属局处理）。
 * ADR-343：本机记录 `gameUin` 用它落戳，多账号筛选才能与本机行对齐。
 */
async function resolveOwnPlayerId(): Promise<number | null> {
  try {
    const raw = await invoke<string | null>('load_assistant_own_identity');
    if (raw) {
      const obj = JSON.parse(raw) as { playerId?: unknown; source?: unknown };
      if (typeof obj.playerId === 'number' && obj.playerId > 0) {
        const source = typeof obj.source === 'string' ? obj.source : 'legacy';
        diagLog('pvp-queue', `PVP身份：Rust 锚点 ${obj.playerId}（source=${source}）`);
        return obj.playerId;
      }
    }
  } catch {
    /* 锚点未配置/命令缺席：继续走自动判定 */
  }
  // ② ADR-177 D3 过渡桥：协议真值层已用 roster∩白名单自动判定并持久化到 localStorage。
  //    Rust 身份解析器落地前先消费它，避免用户局继续 myPlayerId=null（胜负不计）。
  const auto = getMyPlayerId();
  if (typeof auto === 'number' && auto > 0) {
    diagLog('pvp-queue', `PVP身份：协议自动判定 ${auto}`);
    return auto;
  }
  // ③ 都不确定 ⇒ null（不猜；记录仍上传，服务端按未归属局只计携带/出场）。
  diagLog('pvp-queue', 'PVP身份：未判定（本局胜负不计，记录仍上传）');
  return null;
}

const pvpRecordUploader = createPvpRecordUploader({
  fetchRoster: async () => {
    try {
      const raw = await invoke<string>('assistant_protocol_roster');
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return []; // 命令缺席 = 旧壳（名单缺席 ⇒ skipped-no-pets，不上报不猜测）
    }
  },
  fetchMyPlayerId: resolveOwnPlayerId,
  fetchRankVision: async () => latestRankVision,
  /** ADR-135 P1.5：对手身份（0x3bc 资料块缓存：role id + 昵称）——服务端身份索引的主键原料。 */
  fetchOpponentIdentity: async () => {
    try {
      const raw = await invoke<string>('assistant_opponent_profile');
      if (!raw) return null;
      const p = JSON.parse(raw) as { nickname?: unknown; roleId?: unknown };
      const roleId = typeof p?.roleId === 'number' && Number.isFinite(p.roleId) && p.roleId > 0 ? p.roleId : null;
      const nickname = typeof p?.nickname === 'string' && p.nickname.trim() ? p.nickname.trim() : null;
      return roleId === null && nickname === null ? null : { roleId, nickname };
    } catch {
      return null; // 命令缺席 / 解析失败 ⇒ 身份缺席（不上报不猜测，L1-019）
    }
  },
  /** ADR-135 P1-b：单局时长摘要（settle 时缓存直拉；含 DBT-PROTO-017 近似声明字段）。 */
  fetchTimingSummary: async () => {
    try {
      const raw = await invoke<string>('assistant_timing_summary');
      if (!raw) return null;
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null; // 命令缺席（旧壳）⇒ 摘要缺席，不上报不猜测
    }
  },
  /** ADR-135 P1-c：局内博弈习惯聚合（wasm 敌手模型导出；缺席容忍、旧壳静默 null）。 */
  fetchHabitSummary: async () => {
    try {
      const { battleEnemyModelSummary } = await import('@web/wasm/battleCore');
      const habit = (battleEnemyModelSummary() as { habit?: unknown } | null)?.habit;
      return habit && typeof habit === 'object' ? (habit as Record<string, unknown>) : null;
    } catch {
      return null; // wasm 未就绪 / 无会话 ⇒ 缺席（不上报不猜测）
    }
  },
  /**
   * ADR-233：逐槽随机位（0x1316 `PetData.pet_type` = 3 随机 / `conf_id=20000000` 兜底）。
   * 结算帧（0x132c）只有随机标记、没有属性 ⇒ 只在局内缓存里取；缺席 = null（不猜）。
   */
  fetchRandomSlots: async () => {
    try {
      const raw = await invoke<string>('assistant_protocol_battle_init_slots');
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { my?: unknown; enemy?: unknown };
      const pick = (side: unknown) => {
        if (!Array.isArray(side)) return undefined;
        const out = side
          .map((s) => {
            const o = s as { slot?: unknown; confId?: unknown; petType?: unknown; unitType?: unknown };
            const isRandom = o?.petType === 3 || isRandomFormConf(o?.confId);
            if (!isRandom) return null;
            const slot = typeof o?.slot === 'number' ? o.slot : null;
            if (slot === null || slot > 5) return null;
            return { slot, unitType: typeof o?.unitType === 'number' ? o.unitType : null };
          })
          .filter((s): s is { slot: number; unitType: number | null } => s !== null)
          .sort((a, b) => a.slot - b.slot);
        return out.length > 0 ? out : undefined;
      };
      const my = pick(parsed?.my);
      const enemy = pick(parsed?.enemy);
      if (!my && !enemy) return null;
      return { ...(my ? { my } : {}), ...(enemy ? { enemy } : {}) };
    } catch {
      return null; // 命令缺席（旧壳）/ 未观测到 0x1316 ⇒ 属性未知，不上报不猜测
    }
  },
  now: () => new Date().toISOString(),
  // ADR-305 AD-4（P2）：我方配置回流——同步读模块态快照（`settleBattle` 在
  // `clearImportedTeam()` 之前调用 handleSettle，故取数时快照仍在；未带入 ⇒ null）。
  fetchMyTeamConfig: async () => getMyTeamConfigSnapshot(),
  /**
   * ADR-405 D5：我方队伍共鸣魔法（协议 `0x132c f35` 优先；带入队配置兜底）。
   * 时序同 `fetchMyTeamConfig`（handleSettle 早于边界清空）⇒ 两源此刻都可读。
   */
  fetchResonanceMagic: async () => getProtocolResonanceName() ?? getImportedResonanceMagic(),
  /**
   * ADR-405 D5：敌方可观测配置（逐只；只写已揭示值，缺省省略）。
   *
   * 来源与口径：
   * - 身份/形态 = `0x1316/0x131a` creature；
   * - 性格 = `f7`（ADR-305 语义未取证 ⇒ `sources` 标明 f7，不得当确认值）；
   * - 血脉 = `f47`（ADR-313 D5：只进统计/语料，不上屏）；
   * - 技能 = `et=35/20` 技能栏（≥2 才采用），其次已观测动态技。
   */
  fetchAdversaryObserved: async () => {
    const enemy = getProtocolBattleCreatures()?.enemy ?? [];
    if (enemy.length === 0) return null;
    const skillList = await loadSkillCatalog().catch(() => []);
    const skillNameById = new Map(skillList.map((s) => [s.id, s.name] as const));
    const barByCluster = getProtocolSkillBarByCluster();
    // ADR-364：敌 creatures 是揭示序稀疏数组 ⇒ 槽号必须按 clusterId 定槽，不得用数组下标。
    const enemyAt = creatureSlotLookup(enemy).at;
    const rows = await Promise.all(
      ([0, 1, 2, 3, 4, 5] as const).flatMap((slot) => {
        const c = enemyAt(slot);
        return c ? [{ slot, c }] : [];
      }).map(async ({ slot, c }) => {
        const sources: string[] = ['0x1316/0x131a'];
        // 2026-12-14：有效性格（nature + f56/f57 覆盖；三字段齐才有值）优先；无覆盖字段
        // （敌侧单视角缺 f56/f57）回退 f7 原文（ADR-305 语义未取证仍由 sources 标明）。
        const effNature = typeof c.effectiveNature === 'number' && c.effectiveNature > 0 ? c.effectiveNature : null;
        const rawNature = typeof c.nature === 'number' && c.nature > 0 ? c.nature : null;
        const natureId = effNature ?? rawNature;
        const natureName = natureId != null ? await natureIdToName(natureId).catch(() => null) : null;
        if (natureName) sources.push(effNature != null ? 'f7+f56/f57' : 'f7');
        const cluster = typeof c.clusterId === 'number' ? c.clusterId : null;
        const bar = cluster != null ? barByCluster.get(cluster) ?? [] : [];
        const fromBar = bar.map((id) => skillNameById.get(id) ?? '').filter((n) => Boolean(n));
        const skillNames =
          fromBar.length >= 2
            ? fromBar
            : (c.dynamicSkills ?? [])
                .map((s) => skillNameById.get(s.skillId) ?? '')
                .filter((n) => Boolean(n));
        if (skillNames.length >= 2) sources.push('et35');
        const el = typeof c.bloodElement === 'string' && c.bloodElement ? c.bloodElement : null;
        if (el) sources.push('f47');
        return {
          slot,
          name: c.petName || c.name || '',
          ...(natureName ? { natureName } : {}),
          ...(el
            ? {
                bloodlineType: (el === 'leader' ? 'leader' : 'type') as 'leader' | 'type',
                bloodlineElement: el === 'leader' ? null : el,
              }
            : {}),
          ...(skillNames.length > 0 ? { skillNames } : {}),
          sources,
        };
      }),
    );
    const observed = rows.filter(
      (r) => r.natureName || r.bloodlineType || (r.skillNames?.length ?? 0) > 0,
    );
    return observed.length > 0 ? observed : null;
  },
  // ADR-177 P0：上传异常交持久化队列（启动/结算/定时/网络恢复补发）。
  enqueue: (record) => {
    void pvpUploadQueue.enqueue(record);
  },
  log: (message) => diagLog('pvp-queue', message),
} satisfies PvpRecordUploaderDeps);

/**
 * ADR-177 P0（2026-10-22）：结算后账本收尾——导出 + 默认上传基础对局包。
 *
 * 2026-12-26 用户裁定：每局仍上传**基础对局包**（完整协议含 raw + 版本/身份元信息，
 * 供训练素材与后台对手画像；基础包不做身份脱敏，仅会话令牌 leaf 遮蔽）；反馈/异常包才
 * 额外附带日志窗口/设置快照等分析材料。原实现只在 `onProtocolSettle` 的 `running` 分支执行；
 * 现由结算监听在所有模式调用（隐藏主窗可执行）：assist 等 10s 让结算截图落盘；record/未运行
 * 1.5s 即导出（无截图可等）。`ledgerId` 先取当前账本，防切局后导错；失败只留痕，不影响结算主链。
 */
function finalizeLedgerAfterSettle(): void {
  void (async () => {
    let ledgerId: string | null = null;
    try {
      const raw = await invoke<string>('battle_ledger_info');
      const info = raw ? (JSON.parse(raw) as { ledgerId?: unknown }) : null;
      ledgerId = info && typeof info.ledgerId === 'string' ? info.ledgerId : null;
    } catch {
      /* 旧壳/无账本：按 null 让 Rust 取当前/最近一局 */
    }
    const delayMs = running ? 10000 : 1500;
    diagLog(
      'ledger',
      `结算收尾：账本 ${ledgerId ?? '-'}，${delayMs}ms 后导出并上传基础包（running=${running}）`,
    );
    setTimeout(() => {
      void invoke<string>('battle_ledger_export', { ledgerId })
        .then(async (p) => {
          diagLog('ledger', `结算后自动导出：${p}`);
          if (ledgerId) await maybeAutoUploadLedger(ledgerId);
        })
        .catch((e) => diagLog('ledger', `结算后自动导出失败：${String(e)}`));
    }, delayMs);
  })();
}

/**
 * ADR-468 D4：`starter_lineup`（0x3bc 主路径）与 `fallback_starter`（0x1316 兜底，官方
 * 移除 0x3bc 后）**共用的新局边界副作用单点**。v2 一审教训：两分支各自罗列会漂移
 * （漏 battleGateOpen / lastSettleRealPvp / 续开 / hideBattleOverlay 四项）——故收敛到
 * 一个函数（L1-016 / L2-011），差异仅 kind 与文案。
 *
 * 副作用清单（与 2026-12-12 前 `starter_lineup` 分支逐项一致）：
 * 漏斗 → 边界时刻 → 解除「等待新局」闸 → 战斗卡门闩复位 → 天梯闸取数清空 →
 * 关+续开显示会话（「续开」= 点球早于边界时保持会话——漏了它就是「悬浮窗不弹」本尊）
 * → hide+跨窗广播 → 相位推进（starter，首个 0x131a 推进 battle）→ ADR-214 自动开局。
 */
function applyProtocolNewGameBoundary(kind: 'starter_lineup' | 'fallback_starter'): void {
  const label3bc = kind === 'starter_lineup';
  // F-51 A1：三边界统一漏斗（原散列重置收拢，见 applyGameBoundaryCommon 注释）。
  applyGameBoundaryCommon();
  // 2026-10-20（F-172）：新局边界时刻——迟到结算判据；「事件已复位」的 5s 判据。
  newGameBoundaryAt = Date.now();
  // 0x3bc / fallback_1316 = 新局硬信号 ⇒ 解除「等待新局」闸（此后才允许协议播种）。
  awaitingNewBattleStarter = false;
  battleGateOpen = false;
  // ADR-124 P2：新对局边界清真天梯闸取数（防上局 realPvp 被虚假结算上传）。
  lastSettleRealPvp = null;
  // F-84 步骤 2（ADR-127 §4）：新局边界 = 显示会话分界——关 + 点球早于边界时续开。
  closeDisplaySession(label3bc ? '新局边界（0x3bc）' : '新局边界（fallback_1316）');
  if (running) {
    openDisplaySession(label3bc ? '新局边界续开（点球早于 0x3bc）' : '新局边界续开（点球早于兜底边界）');
  }
  void (async () => {
    const { emit } = await import('@tauri-apps/api/event');
    // F-84 步骤 2：hide 经桥统一发出（携带当前纪元 ⇒ 浮窗据此作废旧纪元在飞载荷）。
    await hideBattleOverlay();
    // V64（F-39 正修）：广播新对局信号——浮窗等其他 webview 的 truthFeed 实例自行重置。
    await emit('loy:protocol:new-game');
    diagLog('auto', `新对局信号（${kind}）⇒ 边界漏斗 + 战斗卡关门 + 跨窗重置广播（上局卡不残留）`);
  })().catch((e) => diagLog('auto', `战斗卡关门事件失败：${String(e)}`));
  // F-51 A2 修订（2026-10-08 用户澄清交互口径）：不自动重启会话——结算自动收干净 →
  // 开下一局 → 用户点球 → 新首发面板（点球=每局唯一会话入口，2026-09-24 裁定维持）。
  // 自动重启会导致用户点球时撞上已运行会话（实锤：战斗卡+首发一起冒出旧内容）。
  if (running && session.onProtocolStarter()) {
    syncMirrorBattleLive();
    diagLog('auto', `协议开局信号（${kind}）⇒ 会话进入首发态（视觉无关，V57）`);
  }
  // ADR-214：0x3bc / fallback_1316 到达 ⇒ 自动开局探测（未运行且设置=自动时才动手；
  // 已运行/记录模式/手动设置/停局闩一律让位，见函数内门禁）。
  void maybeAutoStartFromStarter(kind);
}

function startProtocolSettleListener(): void {
  if (protocolSettleListenerStarted || !isTauri()) return;
  protocolSettleListenerStarted = true;
  void (async () => {
    const { listen } = await import('@tauri-apps/api/event');
    await listen<{ kind?: string; settleJson?: string | null }>(EVENT_PROTOCOL_FEED, (event) => {
      const payload = event.payload;
      // V57：生命周期前段——0x3bc 开局 / 0x131a 回合推进（仅迁移时留痕）。
      // V60：0x3bc = 新对局硬信号 ⇒ 真相层重置 + 战斗卡关门（F-30 上局残留 / F-31 首发
      // 阶段保留——战斗卡在 0x1316 确认首发或首个 0x131a 回合前不得出现）。
      // ADR-468 D4：`fallback_starter`（0x1316 兜底开局，官方移除 0x3bc 后）与
      // `starter_lineup` 共用同一边界函数（L1-016/L2-011：副作用单点，差异仅 kind/文案）。
      if (payload?.kind === 'starter_lineup' || payload?.kind === 'fallback_starter') {
        applyProtocolNewGameBoundary(payload.kind);
        return;
      }
      if (payload?.kind === 'lineup_whitelist') {
        // V60b 修正（实锤 14:45:39 面板未确认即开门）：0x1316 ≠ 用户确认首发——它只是
        // 首发界面的数据推送（早于用户点击），不能作开门信号。开门唯一信号 = 0x131a
        // （回合观测 = 对局真实开始，双方必已确认）。
        return;
      }
      if (payload?.kind === 'turn_observation') {
        // ADR-214：对局已在打 ⇒ 首发呈现轮询没有意义（首发界面已离开），立刻收手直接开局。
        autoStartBattleStarted = true;
        if (!battleGateOpen) {
          battleGateOpen = true;
          setProtocolCardEnabled(true);
          diagLog('auto', '协议回合观测（0x131a）⇒ 战斗卡开门（对局真实开始，V60b）');
        }
        if (running && session.onProtocolTurn()) {
          syncMirrorBattleLive();
          diagLog('auto', '协议回合观测（0x131a）⇒ 会话进入对局态（视觉无关，V57）');
        }
        return;
      }
      if (payload?.kind !== 'battle_settle' || typeof payload.settleJson !== 'string' || !payload.settleJson) {
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload.settleJson);
      } catch (e) {
        diagLog('auto', `battle_settle settleJson 解析失败：${String(e)}`);
        return;
      }
      const rec = parsed as Record<string, unknown>;
      if (!rec || typeof rec.resultCode !== 'number') return;
      const sig = payload.settleJson;
      // ADR-081 验收修正（2026-10-03 首局实锤「事件已发射但零消费」）：到达即留痕——
      // 守卫值随行打出，断点从此可判（不再存在静默丢弃路径）。
      diagLog(
        'auto',
        `battle_settle 事件到达：code=${String(rec.resultCode)} running=${String(running)} inBattle=${String(session.inBattle)}（sig=${sig.slice(0, 60)}）`,
      );
      // 同局重放防抖：battleId 相同（或无 battleId 时 JSON 签名相同）只消费一次。
      // F-104：battleId 契约 = 十进制字符串（Rust settle_json 产出）。
      // ADR-264 D6：旧 number 兼容分支已删（契约全端落地）；万一收到旧壳 number 形态
      // ⇒ 视为「无 battleId」，退化为下方 JSON 签名去重（不丢事件、不重复消费）。
      const rawBattleId = rec.battleId;
      const battleId = typeof rawBattleId === 'string' && rawBattleId ? rawBattleId : null;
      if (battleId !== null && battleId === lastSettleBattleId) {
        diagLog('auto', `battle_settle 同局重放丢弃（battleId=${String(battleId)}）`);
        return;
      }
      if (battleId === null && sig === lastSettleJsonSig) {
        diagLog('auto', 'battle_settle 同签名重放丢弃（无 battleId）');
        return;
      }
      // 2026-10-20（F-172 实机「连开两局，第二局带入第一局」根因）：新局 0x3bc 边界后，
      // 上一局的 battle_settle 可能迟到（结算包与新局首发包乱序）。旧实现此时照样走
      // onProtocolSettle 的「结算=铁边界」分支：applyGameBoundaryCommon 把**新局**刚到的
      // 名单/引擎会话/显示会话全清，面板回到上一局内容。判据 = 新局边界窗口内 + 本局
      // 尚无任何回合/未进入对局（旧局结算的 rounds 通常 ≥1）。只落 PVP 记录，不碰新局面板。
      const settleRounds = typeof rec.rounds === 'number' ? rec.rounds : null;
      const inNewGameWindow = Date.now() - newGameBoundaryAt < 30_000;
      const noTurnsInThisGame = !session.inBattle && session.data.turns.length === 0;
      // ADR-177 P0：每局结算先补发历史失败记录（幂等；不阻塞本局上报）。
      void pvpUploadQueue.flush();
      if (inNewGameWindow && noTurnsInThisGame) {
        lastSettleBattleId = battleId;
        lastSettleJsonSig = sig;
        diagLog(
          'auto',
          `battle_settle 判为上一局迟到结算（rounds=${settleRounds ?? '-'}；新局首发阶段/本局 0 回合）⇒ 不重置新局面板、不关闭显示会话`,
        );
        void pvpRecordUploader.handleSettle(rec).then((outcome) => {
          diagLog(
            'auto',
            `PVP记录上报（迟到结算·归上一局）：${outcome}（battleId=${String(battleId)}；队列待重试=${pvpUploadQueue.stats().pending}）`,
          );
        });
        return;
      }
      lastSettleBattleId = battleId;
      lastSettleJsonSig = sig;
      // ADR-124 P2：真天梯闸取数（rec.realPvp 由 pvpRecords builder 同源消费；缺失 = null）。
      lastSettleRealPvp = rec.realPvp === true;
      // ADR-177 P0：账本收尾不依赖 running/点球（记录模式也导出/上传；隐藏主窗可执行）。
      finalizeLedgerAfterSettle();
      // ADR-203 D8：先报本局排名读数命中情况（每局一次，先于上传——即使上传被闸跳过也要报，
      // 否则「识别缺口」会被「没上传」二次掩盖）。
      reportRankVisionOutcome();
      // ADR-091 P2：PVP 对局记录云上报（fire-and-forget；世界局/名单缺席被闸静默跳过，
      // 每局一行诊断留痕供对账——上传结果码见 pvpRecords.ts PvpUploadOutcome）。
      void pvpRecordUploader.handleSettle(rec).then((outcome) => {
        diagLog(
          'auto',
          `PVP记录上报：${outcome}（battleId=${String(battleId ?? '-')}；队列待重试=${pvpUploadQueue.stats().pending}）`,
        );
      });
      // ADR-218 B5（2026-10-30）：RTR 上传（fire-and-forget；finalizeLedgerAfterSettle 已
      // finish 账本并快照，take 语义一次一局）。mode/归属 = **原始证据位**（ADR-230：客户端
      // 不自证观战——spectate 推断全部发 pending，服务端派生归属状态）；battleId 在手时
      // 覆盖 battleUid 为 gb_<id>（B2 同源）。失败只留痕（版本化追加 + sha 幂等，下局重传
      // 无副作用；跨局补传随 B17/队列化另批）。
      void (async () => {
        try {
          const truth = await invoke<Record<string, unknown> | null>(
            'assistant_protocol_battle_truth_take',
          );
          if (!truth || typeof truth !== 'object') return;
          const ev = getViewModeEvidence();
          truth.mode = ev.saw0x130b || ev.identityVerdict === 'participate' || ev.saw0x3bc
            ? 'participate'
            : 'pending';
          truth.attribution = {
            has_0x130b: ev.saw0x130b,
            has_0x3bc: ev.saw0x3bc,
          };
          // ADR-472 探针：结算模式事实（H4 观战不误判参证的判读材料；判定单点在 probe_ingest）。
          void invoke('verify_probe_record', {
            probe: 'fallback_1316',
            facts: {
              layer: 'panel',
              kind: 'settle_mode',
              mode: truth.mode,
              has_0x130b: ev.saw0x130b,
              has_0x3bc: ev.saw0x3bc,
              identityVerdict: ev.identityVerdict ?? null,
            },
          }).catch(() => {});
          if (battleId !== null) truth.battleUid = `gb_${battleId}`;
          truth.clientTimestamp = new Date().toISOString();
          const res = await uploadBattleTruth(truth);
          diagLog(
            'auto',
            `RTR 上传（ADR-218 B5）：uid=${String(truth.battleUid)} rev=${String(res.revision ?? '-')} status=${String(res.attributionStatus ?? '-')}`,
          );
        } catch (e) {
          diagLog('auto', `RTR 上传失败（不阻塞收尾）：${e instanceof Error ? e.message : String(e)}`);
        }
      })();
      void onProtocolSettle({
        resultCode: rec.resultCode,
        resultName: typeof rec.resultName === 'string' ? rec.resultName : null,
        rounds: typeof rec.rounds === 'number' ? rec.rounds : null,
        seconds: typeof rec.seconds === 'number' ? rec.seconds : null,
        battleId,
      }).catch((e) => diagLog('auto', `onProtocolSettle 异常：${String(e)}`));
    });
    diagLog('auto', '协议生命周期直采监听已挂载（ADR-081 终局 + V57 开局/回合态，主窗自持）');
  })();
}

/** 批 10 实机验证：本局阵亡三面流水（协议链 / 横幅链），结算与停止时汇总对账。 */
let faintLogProtocol: string[] = [];
let faintLogBanner: string[] = [];

/**
 * 批 10 实机验证汇总：一局结束输出「协议死讯消费链 vs 横幅力竭标记链 vs 覆盖层终态」
 * 三面对账日志——DBT-PROTO-011（id 簇↔侧别假设）的裁决证据单点。输出后清空
 * （结算与停止两处收尾都会过此，幂等清空防跨局残留）。
 */
/**
 * V42c：**收尾形态/名单对账**（用户口径「最好结束的时候还是可以做验证的」）。
 *
 * 对账面：①首发面板 12 槽（用户在面板上确认/手选后的 name+form，`getLastLineupPanelJson`）
 * vs ②协议真值（`getProtocolLineupNames` / `getProtocolLineupForms`，源 = 0x3bc + 0x132c）。
 * 逐槽比对名单是否一致、形态是否一致，差异逐条落 `[verify]` 行（assistant.log 可回查）。
 * 仅记录、不改显示（验证通道；真值口径仍以协议为准）。
 */
async function logLineupVerify(): Promise<void> {
  // ADR-264 D1：真相比对汇总**无条件先落**（名单面板缺席时也要有本局的金丝雀证据；
  // 汇总行自带「可比覆盖率」，diff=0 无覆盖不算一致——L1-019）。
  try {
    diagLog('verify', truthDiffSummaryLine());
  } catch {
    /* 对拍异常不影响收尾链 */
  }
  // V48：预载图鉴（同族容错判据；失败则容错退化为「如实报差异」——不猜）
  try {
    petCatalogForFamily ??= await loadPetCatalog();
  } catch {
    /* 目录不可用：同族容错不生效 */
  }
  try {
    const json = getLastLineupPanelJson();
    const myNames = getProtocolLineupNames('my');
    const enemyNames = getProtocolLineupNames('enemy');
    const myForms = getProtocolLineupForms('my');
    const enemyForms = getProtocolLineupForms('enemy');
    if (!json) {
      diagLog('verify', '收尾对账：本局无首发面板载荷（跳过）');
      return;
    }
    const payload = JSON.parse(json) as {
      myLineup?: Array<{ name?: string; form?: string }>;
      enemyLineup?: Array<{ name?: string; form?: string }>;
    };
    const diffs: string[] = [];
    let same = 0;
    const cmp = (
      side: 'my' | 'enemy',
      list: Array<{ name?: string; form?: string }> | undefined,
      names: string[],
      forms: string[],
    ): void => {
      for (let i = 0; i < 6; i += 1) {
        const panelName = (list?.[i]?.name ?? '').replace(/（.*）$/, '').trim();
        const panelForm = (list?.[i]?.form ?? '').replace(/（.*）$/, '').trim();
        const protoName = (names[i] ?? '').trim();
        const protoForm = (forms[i] ?? '').trim();
        if (!panelName && !protoName) continue;
        if (panelName === protoName) {
          same += 1;
          if (panelForm && protoForm && panelForm !== protoForm) {
            diffs.push(`${side}#${i + 1} ${panelName} 形态 面板「${panelForm}」vs 协议「${protoForm}」`);
          }
          continue;
        }
        // V48 同族容错（用户 2026-09-27 纠正二）：**对局中精灵名可合法变化**——携带火神的
        // 队伍对其用「进化之力」可临时进化为烈火战神 ⇒ 名字不同≠脏数据。同族（图鉴
        // familyId 相同 / 名字互为家族-形态关系）记「同族·名变」而非差异（含进化/形态）。
        if (panelName && protoName && samePetFamily(panelName, protoName)) {
          same += 1;
          diffs.push(`${side}#${i + 1} 同族名变（面板「${panelName}」/ 协议「${protoName}」）——进化或形态差，非脏数据`);
          continue;
        }
        diffs.push(`${side}#${i + 1} 名单 面板「${panelName || '-'}」vs 协议「${protoName || '-'}」`);
      }
    };
    cmp('my', payload.myLineup, myNames, myForms);
    cmp('enemy', payload.enemyLineup, enemyNames, enemyForms);
    diagLog(
      'verify',
      `收尾对账：名单一致 ${same} 槽；差异 ${diffs.length} 条${diffs.length ? `：${diffs.join('；')}` : '（无）'}`,
    );
  } catch (e) {
    diagLog('verify', `收尾对账异常：${String(e)}`);
  }
}

function logFaintSummary(where: string): void {
  void logLineupVerify();
  const overlay = getVisualFainted();
  if (
    faintLogProtocol.length === 0 &&
    faintLogBanner.length === 0 &&
    overlay.my.length === 0 &&
    overlay.enemy.length === 0
  ) {
    diagLog('faint', `[汇总·${where}] 本局无阵亡记录（协议 0 条 / 横幅 0 条 / 覆盖层空）`);
    return;
  }
  diagLog(
    'faint',
    `[汇总·${where}] 协议链 ${faintLogProtocol.length} 条：${faintLogProtocol.join('、') || '-'}；` +
      `横幅链 ${faintLogBanner.length} 条：${faintLogBanner.join('、') || '-'}；` +
      `覆盖层终态 我方=[${overlay.my.join(',')}] 敌方=[${overlay.enemy.join(',')}]` +
      `（侧别灰错时控制台 localStorage 置 deathIdFlip=1 翻转，DBT-PROTO-011）`,
  );
  faintLogProtocol = [];
  faintLogBanner = [];
}

/** 守卫诊断去重键（防每轮刷屏；键变才再打一条）。 */
let lastDeathGuardDiag = '';

let whitelistRepushBound = false;

/**
 * 协议名单后到 → 重推已展示的首发面板（幂等订阅；白名单与 0x132c 名单两源都触发）。
 *
 * V42 修正（2026-09-23 实机：「首发浮窗还是视觉错名」）：
 * - 旧实现只比**我方**名单且「我方无变化即 return」⇒ 敌方名单永远进不了面板（本局实测：
 *   0x132c 12 只已到手，浮窗 6 敌槽仍全是视觉错名）；
 * - 旧实现会把 `state:'loading'` 的载荷也重推（面板卡「识别中」），现只重推 result/lead 态。
 */
function bindLineupWhitelistRepush(): void {
  if (whitelistRepushBound) return;
  whitelistRepushBound = true;
  onProtocolWhitelistChanged(() => repushLineupProtocolNames('白名单'));
  // V42：0x132c 全量名单（含敌方 6 只）比 0x3bc 白名单后到 ⇒ 同样触发重推。
  onProtocolTruthUpdated(() => {
    repushLineupProtocolNames('协议名单');
    // ADR-132 F-95（D2=(b)）：协议名单事件 → 阵容自动代入（名单集合签名去重，name 变化才重试；
    // 0x3bc 昵称期通常未命中，0x1316 形态级/别名归一后即命中——无新增轮询）。
    void maybeAutoImportTeam('协议名单');
    // 2026-10-18：协议携带技能池（实际 7 槽）→ 引擎技能面（双侧；池签名去重）。
    void syncEngineSkillsFromProtocolPool('协议名单');
    // 2026-11-04 用户裁定（视觉降级、协议一级）：协议出战到达即尝试首发校准，不等战场帧。
    calibrateStartersFromProtocol();
  });
}

/**
 * 协议名单后到重推的时效门禁（ms）：与首发载荷「复活」TTL 同语义同量级
 * （见 assistantOverlayBridge `LINEUP_RESURRECT_TTL_MS`）——面板推送时刻起算，
 * 超时不再重推（`showLineupPanel` 会置窗可见；对局中重推 = 把首发界面弹回来）。
 */
const LINEUP_PROTO_REPUSH_TTL_MS = 90_000;

/**
 * V42f：**协议专用首发面板**（不等视觉）——名单来自 0x3bc（我方/敌方各 6，槽序），
 * 槽位 confidence=0 / success=false（诚实：未经视觉确认），`display_source='protocol'`。
 * 作用：倒计时内就能看到 12 只真名与形态级信息，视觉链稍后覆盖为「协议 + 视觉取样」。
 */
function pushProtocolOnlyLineupPanel(why: string): void {
  try {
    // 会话门禁（2026-09-24 实机首局缺陷 + 用户设计口径）：**点球开局 = 唯一会话入口**，
    // 面板只在会话内出现——旧实现协议一到就推（无会话也推），观感「没点球面板自己出来」，
    // 且会话未启动 ⇒ 视觉轮询/场景开关不跑 ⇒ 战斗卡永远不出（半断态）。
    // 恢复原设计交互：点球 → 首发面板（协议数据源，快）→ 好的 → 战斗卡。
    if (!running) {
      diagLog('auto', `协议即推跳过（${why}）：会话未运行（点球开局后才推面板）`);
      return;
    }
    // F-84（2026-10-16）：本局首发窗口已关（真实战斗卡已出）⇒ 面板不再新开——否则面板会以
    // 不可见态推送（浮窗阶段已 battle）并把一次性门禁置位，视觉链整体让位（实机 17:24:51）。
    if (isLineupPanelWindowClosed()) {
      diagLog('auto', `协议即推跳过（${why}）：本局首发窗口已关（战斗卡已出，F-84）`);
      return;
    }
    if (isLineupPanelShownForThisSession()) return; // 视觉链已交付过本局面板 ⇒ 交给重推路径
    const my = getProtocolLineupNames('my');
    const enemy = getProtocolLineupNames('enemy');
    // 2026-11-12 局2 修复（用户实机：排位局首发面板整局不出现）：旧实现在敌方名单 <2 时
    // 【静默 return 且无日志】——而排位（大师以下）敌方白名单**恒为空**（capture 侧口径：
    // “敌方不可见 ⇒ 占位 + 逐只揭示”）⇒ 每一局排位的协议即推都被无声吞掉。
    // 改为：敌方空也照推——敌方槽位呈「未揭示」态（enemyHidden=true），随 0x131a/0x132c
    // 揭示更新（repushLineupProtocolNames 路径不变）。我方 <2 仍跳过（连自己名单都没有
    // ⇒ 面板无内容），但显式留痕（静默空结果 ≠ 没 bug）。
    if (my.length < 2) {
      diagLog('auto', `协议即推跳过（${why}）：我方名单仅 ${my.length} 只（<2，无面板内容）`);
      return;
    }
    const enemyHidden = enemy.length < 2;
    if (enemyHidden) {
      diagLog(
        'auto',
        `协议即推（${why}）：敌方名单空（排位·大师以下不可见）⇒ 敌方槽位按「未揭示」推送（随 0x131a/0x132c 揭示）`,
      );
    }
    // 2026-10-13 用户反馈「点击修正后没有视觉备选，只有搜索」：协议重推载荷此前把
    // 协议名塞进 slot.name 且 confidence=0 ⇒ LineupPanel 的 F-67① 视觉候选（要求
    // 置信度≥0.75）恒空。改：**视觉识别名/置信度优先入 name/ confidence**（显示仍由
    // protocol*Names 基线裁决，resolveSlotName 语义不变），视觉缺席才落协议名。
    const mk = (names: string[], visionNames: (string | null)[], confs: number[], base: number) =>
      Array.from({ length: 6 }, (_, i) => {
        const visionName = (visionNames[i] ?? '').trim();
        return {
          slot: i,
          name: visionName || (names[i] ?? ''),
          confidence: visionName ? confs[i] ?? 0 : 0,
          success: false,
          ...(base ? {} : {}),
        };
      });
    const payload = {
      state: 'result',
      myLineup: mk(my, autoRosters?.my ?? [], visionConf.my, 0),
      enemyLineup: mk(enemy, autoRosters?.enemy ?? [], visionConf.enemy, 6),
      petList: [],
      enemyHidden,
      protocolMyNames: my,
      protocolEnemyNames: enemy,
      // ADR-095 D2：形态/确认名随载荷（LineupPanel 纯视图化——不再读本 webview 的 feed 实例）。
      protocolMyForms: getProtocolLineupForms('my'),
      protocolEnemyForms: getProtocolLineupForms('enemy'),
      protocolMyConfirmed: getProtocolConfirmedNames('my'),
      protocolEnemyConfirmed: getProtocolConfirmedNames('enemy'),
      truth_used: true,
      display_source: 'protocol',
    };
    const json = JSON.stringify(payload);
    setLastLineupPanelJson(json);
    // **登记面板门禁**（2026-09-24 实机首局缺陷）：协议面板推送后必须置位 shown 门禁，
    // 否则即时链的 `state=loading`（「识别中」空面板）与视觉 result 都因「门禁未置位」
    // 依次覆盖协议面板——实机时序：协议名单面板(54s) → loading 空面板(59s，「面板是空的」)
    // → 视觉错名 result(05s，「精灵全变了」)。置位后视觉链整体让位（视觉只做场景开关/
    // 取样，不作重要值——用户 2026-09-23 口径），面板保持协议名单为显示真值。
    markLineupPanelShownForThisSession();
    void showLineupPanel(json);
    diagLog(
      'auto',
      `首发面板**协议即推**（${why}）：不等视觉，我方 ${my.length} 只 / 敌方 ${enemy.length} 只（视觉链稍后覆盖）`,
    );
  } catch (e) {
    diagLog('auto', `协议即推面板失败：${String(e)}`);
  }
}

/** 用当前协议名单（双侧）重推已展示的首发面板；无条件不满足 / 无变化 ⇒ 空操作。 */
function repushLineupProtocolNames(why: string): void {
  // 会话门禁（同 pushProtocolOnlyLineupPanel，2026-09-24）：协议富化/重推也只在会话内发生——
  // 无会话时面板既不该出现，也不该被 TTL 弹回。
  if (!running) return;
  // F-84（2026-10-16）：首发窗口已关（本局已出过真实战斗卡）且面板当前不在屏 ⇒ 不再重推——
  // 否则面板以不可见态推送 + 一次性门禁置位 + 视觉链整体让位（本局面板永久不可达）。
  // 面板仍在屏（getLastLineupPanelAt() > 0，含面板 push 后未被 hide 的窗口期）时照常重推：
  // 0x132c 形态/确认名后到要更新在屏面板（ADR-095 D2 语义不变）。
  if (isLineupPanelWindowClosed() && getLastLineupPanelAt() === 0) return;
  // V42f（用户口径 2026-09-23）：**面板推出不等视觉**——协议首发名单（0x3bc，12 只）一到，
  // 若本局还没推过面板，立刻推一份「协议专用名单」面板（置信度留白、标注协议来源）。
  // 不再等一轮 7 秒的视觉识别（实机：倒计时都快结束还没出面板）。视觉链后续仍会跑并
  // **覆盖/丰富**同一面板（本函数不置门禁；门禁仍归识别结果层，语义不变）。
  const json = getLastLineupPanelJson();
  if (!json) {
    pushProtocolOnlyLineupPanel(why);
    return;
  }
  // V42 时效门禁：面板已隐藏（lastLineupAt=0）或推送已超窗口期 ⇒ 不重推（防弹回首发界面）。
  const shownAt = getLastLineupPanelAt();
  if (shownAt === 0 || Date.now() - shownAt > LINEUP_PROTO_REPUSH_TTL_MS) return;
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return;
  }
  // 只重推已出识别结果的面板（loading/error 态重推无意义且会把面板钉在「识别中」）。
  const state = typeof payload.state === 'string' ? payload.state : '';
  if (state !== 'result' && state !== 'lead_analysis') return;
  const my = getProtocolLineupNames('my');
  const enemy = getProtocolLineupNames('enemy');
  if (my.length === 0 && enemy.length === 0) return;
  // ADR-095 D2：摘要扩为「名单+形态+确认名」——0x132c 形态中途到达 ⇒ 重推（LineupPanel
  // 纯视图化后，形态/确认名的唯一更新通道就是本重推）。
  const myForms = getProtocolLineupForms('my');
  const enemyForms = getProtocolLineupForms('enemy');
  const myConfirmed = getProtocolConfirmedNames('my');
  const enemyConfirmed = getProtocolConfirmedNames('enemy');
  const sameArr = (cur: unknown, next: string[]): boolean =>
    Array.isArray(cur) &&
    cur.length === next.length &&
    cur.every((n, i) => n === next[i]);
  const sameOptArr = (cur: unknown, next: string[]): boolean =>
    (cur === undefined && next.every((n) => !n)) || sameArr(cur, next);
  if (
    sameArr(payload.protocolMyNames, my) &&
    sameArr(payload.protocolEnemyNames, enemy) &&
    sameOptArr(payload.protocolMyForms, myForms) &&
    sameOptArr(payload.protocolEnemyForms, enemyForms) &&
    sameOptArr(payload.protocolMyConfirmed, myConfirmed) &&
    sameOptArr(payload.protocolEnemyConfirmed, enemyConfirmed)
  ) return;
  const next = {
    ...payload,
    protocolMyNames: my,
    protocolEnemyNames: enemy,
    protocolMyForms: myForms,
    protocolEnemyForms: enemyForms,
    protocolMyConfirmed: myConfirmed,
    protocolEnemyConfirmed: enemyConfirmed,
  };
  const nextJson = JSON.stringify(next);
  setLastLineupPanelJson(nextJson);
  void showLineupPanel(nextJson);
  diagLog(
    'auto',
    `浮窗协议名单后到（${why}）→ 重推面板（我方 ${my.length} 只 / 敌方 ${enemy.length} 只，替换视觉名显示）`,
  );
  // ★ ADR-404 C（用户拍板「首发面板：第 6 只后到时自动补上」）：敌方名单后到 ⇒ 已呈现的
  // 首发分析按完整名单自动重算。函数内自判（仅 lead_analysis 态 + 敌方已知名增加才重算），
  // 未命中即空操作；与重推同受上方的会话 / 窗口关闭 / 时效门禁约束（面板不在屏不弹回）。
  void refreshStarterAnalysisForLateEnemy(why);
}

/** V19：confId → 图鉴名 缓存（0x132c 快照 deadConfId 映射；懒加载一次）。 */
const confIdNameCache = new Map<number, string>();
let confIdIndexReady = false;
async function ensureConfIdIndex(): Promise<void> {
  if (confIdIndexReady) return;
  confIdIndexReady = true;
  try {
    const catalog = await loadPetCatalog();
    for (const fam of catalog) {
      for (const fm of fam.forms) {
        if (fm.gameBaseConfId != null && !confIdNameCache.has(fm.gameBaseConfId)) {
          confIdNameCache.set(fm.gameBaseConfId, fm.petName);
        }
      }
    }
    diagLog('faint', `confId 图鉴索引就绪（${confIdNameCache.size} 条）`);
  } catch (e) {
    diagLog('faint', `confId 图鉴索引失败：${String(e)}`);
  }
}

/**
 * V12（2026-09-22 实机三局）：**roster 生效名单**——视觉首发识别（autoRosters）缺席时
 * 以协议白名单兜底合成（与播种 mergedMy/mergedEnemy 同口径：识别优先、白名单补空）。
 * 实机三局实证：误触早开/识别失败 ⇒ autoRosters 恒 null ⇒ 死讯整局挂起（协议名单明明
 * 在白名单里）。本函数是死讯消费与存活呈现的 roster 单一取数面（协议主推进语义）。
 */
function effectiveRosters(): { my: Array<string | null>; enemy: Array<string | null> } | null {
  // V15（2026-09-22 第五局实锤「爬爬死讯挂起」）：取数优先级反转——**引擎快照第一**
  // （播种+协议白名单+视觉揭示的汇合点，敌槽名最全），协议白名单兜底，autoRosters
  // 视觉首发名单并入（同槽引擎优先）。三源逐槽合成，任一源有名即用。
  const homeIdx =
    engineSnapshot && typeof engineSnapshot.home_side_idx === 'number' ? engineSnapshot.home_side_idx : 0;
  const engineMy = engineSnapshot?.sides[homeIdx]?.pets ?? [];
  const engineEnemy = engineSnapshot?.sides[1 - homeIdx]?.pets ?? [];
  const engineName = (i: number, pets: unknown[]): string | null => {
    const n = (pets[i] as { name?: unknown } | undefined)?.name;
    return typeof n === 'string' && n && !n.startsWith('未知精灵') ? n : null;
  };
  // ADR-132 P0-①：引擎源按**播种槽位映射**读（引擎 pets 数组含首发旋转/占位补齐——
  // 直读下标 ≠ 名单槽位；敌方 priorMost 旋转后整段错位是既有隐患，此处收口）。
  const engineSlotOf = (side: 'my' | 'enemy', i: number): number => {
    const map = side === 'my' ? engineSlotMapState.my : engineSlotMapState.enemy;
    return map && map[i] >= 0 ? map[i] : i;
  };
  const wl = getRecognitionWhitelist();
  const wlMy = wl.my ?? [];
  const wlEnemy = wl.enemy ?? [];
  // V52（2026-09-28 局实锤「敌方死亡整局卡『槽N无名单名』」）：seam 白名单在主窗口可能
  // 整局为空（视觉首发链没跑 ⇒ seam 态没写）⇒ 敌方 6 槽全 null ⇒ 敌方死讯永远无法定位。
  // 第 4 源 = **协议名单**（getProtocolLineupNames 读的是本窗 protocolTruthFeed 轮询的
  // Rust SEED_CACHE，与视觉链无关）——0x3bc 一到即有，敌方死亡名不再依赖视觉。
  const protoMy = getProtocolLineupNames('my');
  const protoEnemy = getProtocolLineupNames('enemy');
  // ADR-452 S1（L1-020）：死讯/存活匹配的 roster 以**协议名单**为主；视觉不再参与。
  const row = (i: number): string | null =>
    (protoMy[i] ?? '').trim() ||
    engineName(engineSlotOf('my', i), engineMy) ||
    (wlMy[i]?.[0] ?? null);
  const rowE = (i: number): string | null =>
    (protoEnemy[i] ?? '').trim() ||
    engineName(engineSlotOf('enemy', i), engineEnemy) ||
    (wlEnemy[i]?.[0] ?? null);
  const my = Array.from({ length: 6 }, (_, i) => row(i));
  const enemy = Array.from({ length: 6 }, (_, i) => rowE(i));
  if (my.every((n) => !n) && enemy.every((n) => !n)) return null;
  return { my, enemy };
}

function consumeProtocolDeaths(via = '轮询'): void {
  if (pendingDeaths.length === 0) return;
  const rosters = effectiveRosters();
  const myPid = getMyPlayerId(); // V46.1：ownerId 判别死者的比对基准
  // V53 修正：守卫加**协议证据通道**（turnHint≥1 = 协议判定的对局中）——session.inBattle
  // 是视觉场景投票驱动，视觉整局失配时恒 false ⇒ 死讯整局被拦（本局实锤「敌方阵亡没更新」）。
  const protoBattle = protocolBattleEvidence();
  // 守卫拦截留痕（实机二局教训：静默早退让断点无从定位；同键去重防刷屏）。
  const guard = `running=${running} inBattle=${session.inBattle} protoBattle=${protoBattle} rosters=${rosters ? 'ok' : 'null'}`;
  if ((!running || (!session.inBattle && !protoBattle) || !rosters) && guard !== lastDeathGuardDiag) {
    lastDeathGuardDiag = guard;
    diagLog('faint', `死讯消化守卫拦截（${via}，队列 ${pendingDeaths.length}）：${guard}`);
    return;
  }
  if (!running || (!session.inBattle && !protoBattle) || !rosters) return;
  void ensureConfIdIndex();
  const marks: Array<{ side: 'my' | 'enemy'; petName: string }> = [];
  // 倒序消化：roster 缺名的条目留在原位挂起（重试），其余消化移除。
  for (let i = pendingDeaths.length - 1; i >= 0; i -= 1) {
    const d = pendingDeaths[i];
    // V46.1 消费语义（两局金标准 + ownerId 真实帧实证定案）：
    // dead_info = (敌方侧参与宠 enemyId, 我方侧参与宠 myId, 阵亡者归属玩家 ownerId)。
    // **阵亡者 = ownerId 比对我方 playerId 的那一侧**——f1/f2 顺序不含 dead/killer 角色
    // （第六局型 dead=我方、第七局型 dead=敌方都出现过），除 ownerId 外任何映射都会在
    // 另一局型翻车。ownerId 未携带或我方 playerId 未判定 ⇒ 留队列重试。
    if (d.ownerId == null || myPid == null) {
      diagLog('faint', `死讯待判（留队列重试）：敌${d.enemyId}/我${d.myId} owner=${d.ownerId ?? '-'} 我方pid=${myPid ?? '未判定'}`);
      continue;
    }
    // ★ ADR-393 规则 B：先仲裁身份再判死者。owner 与死者簇簇主吻合却 ≠ 当前判定 ⇒ 身份
    // 判反，先改判再用新身份定侧（否则下方的段基学习会把真我方段学成敌方，整局翻侧）。
    // 只保证**本条起**按正确身份定侧；此前已登记的阵亡不清（无逐条侧别溯源，全清会让
    // HP 归零不可还原）——显式告警，由下一帧真值注入按新身份重建。
    if (arbitrateIdentityOnDeath(d.ownerId, d.myId)) {
      diagLog(
        'faint',
        `死讯按改判身份重算：owner=${d.ownerId} 我方pid=${getMyPlayerId()}（原 ${myPid}）；此前按旧身份登记的阵亡侧别可能错误`,
      );
    }
    const deadIsMy = d.ownerId === getMyPlayerId();
    // 2026-10-13 二次字节级对表定案（用户裁决 + 死讯块解码 + 本局 f1=f2=401 自伤死
    // 实证）：**f2 = 死者、f1 = 击杀者**——Rust 字段名 DEAD_FIELD_DEAD=1/KILLER=2
    // 与实测相反（V53 时代命名无真值锚）。多帧互证：f2=404 乌拉塔死✓ / f2=1 敌独角
    // 兽死✓ / f1=f2 自伤反冲死✓；旧「死者=ownerId 侧参与宠」模型敌侧死亡全错
    //（错名+命数错扣根源）。**禁止留队列阻断**（同簇/同侧一律按 f2=死者消化——
    // 留队列=阵亡不达面板、存活/命格停更的事故源，本局 f1=f2 被闸实锤）。
    const deadId = d.myId; // f2 第一值 = 死者簇
    const killerId = d.enemyId; // f1 第一值 = 击杀者簇（自伤时与死者同值）
    const deadDec = decodeClusterSlot(deadId);
    const deadSideSeg = deadDec?.side ?? null;
    // 2026-10-20（F-181 实机「两个回合动作并到一个回合 / 敌方配置推断串成海豹船长」根因）：
    // 死者侧别**以 ownerId 为唯一权威**（f1/f2 是「参与宠对」，不是固定敌/我）。
    // 旧实现优先 `deadSideSeg`（段基解码）——首局段基尚未学习时默认 low=我，会把
    // 高段死者误判成我/低段，随后 `noteSideSegment` 又按死讯原始 f1/f2 顺序喂段基，
    // 本局（我=低段1-6/敌=高段401-406）被反学成「敌低/我高」⇒ 后续施放归属、
    // 敌方槽位/配置推断全链翻侧。
    const side: 'my' | 'enemy' = deadIsMy ? 'my' : 'enemy';
    if (deadSideSeg != null && deadSideSeg !== side) {
      diagLog(
        'faint',
        `死讯侧别交叉（按 ownerId 定侧）：f2=${deadId} 段侧=${deadSideSeg} owner=${d.ownerId} 我方pid=${myPid} ⇒ 死者=${side}`,
      );
    }
    const slot = deadDec ? deadDec.slot : deadId >= 401 ? deadId - 401 : deadId - 1;
    // ADR-132 P1c（对表定案）：**死者名按簇号直取**（簇名表=协议权威映射）——旧「簇号−段基
    // 当名册下标」在簇序≠槽序时必错位（13:5x 局「化蝶背上别人的死亡」根因）；名册下标仅
    // 作末位兜底（旧行为保留，不猜）。
    const fallbackName = getProtocolNameByCluster(deadId) ?? rosters[side]?.[slot] ?? null;
    // V53 原子取证（2026-09-29 局「火羽死→归因古卷执政官，而古卷执政官终局才上场」）：
    // 三元组+槽+名一行打全——敌侧簇槽序假设（升序=槽序）错格的裁决证据面（我侧已四死验证成立）。
    diagLog(
      'faint',
      `死亡原子：raw(f1=${d.enemyId}/f2=${d.myId} owner=${d.ownerId}) ⇒ dead=${deadId}→槽${slot}→${fallbackName ?? '无名'} killer=${killerId}（myPid=${myPid}）`,
    );
    if (!fallbackName) {
      diagLog('faint', `协议死讯无法定位（留队列重试）：deadId=${deadId}（${side} 槽${slot}无名单名）`);
      continue;
    }
    pendingDeaths.splice(i, 1);
    marks.push({ side, petName: fallbackName });
    // F-43③b：击杀关系喂真值层（f1 = 击杀方簇）——注入行带 killerName
    // ⇒ wasm 按引擎规则源扣命格（帕尔家赎价击杀追加等）。F-44⑦：阵亡事实同步入
    // protocolDeaths（0x1324 et=7 整局不发，死讯是唯一活通道）。
    // 2026-10-14：阵亡/击杀键带侧（镜像局同名互染曾致双亡注入、命格双杀）。
    noteProtocolKill(fallbackName, killerId, side);
    // F-62：死讯同帧的双 id 暴露本局段位分配——喂槽位直解。
    // 2026-10-20（F-181）：**必须按 ownerId 判定的死者侧**还原「敌簇/我簇」再喂——
    // f1/f2 只是参与宠对，直接把 (enemyId,myId) 当敌/我会在「我方阵亡型」以外的局反学段基。
    const enemyClusterId = deadIsMy ? killerId : deadId;
    const myClusterId = deadIsMy ? deadId : killerId;
    noteSideSegment(enemyClusterId, myClusterId);
    // F-44 钥匙扣：击杀者 = 阵亡时刻对侧在场（硬证据）——其侧当前出战
    //（死者侧出战位交给施放账本/后续观察，不猜替补）。
    {
      const killerDec = decodeClusterSlot(killerId);
      const killerSide = killerDec?.side ?? (deadIsMy ? 'enemy' : 'my');
      const killerSlot = killerDec ? killerDec.slot : killerId >= 401 ? killerId - 401 : killerId - 1;
      // ADR-132 P1c：击杀者名同口径按簇直取（名册下标兜底）。
      const killerName = getProtocolNameByCluster(killerId) ?? rosters[killerSide]?.[killerSlot] ?? null;
      // ADR-433 D1：击杀者只是「阵亡时刻对侧在场」的观察，不是一次换人动作 ⇒ 不得派生
      // 换人行（否则把击杀者名当成本侧新出战，造出「A→B（阵亡强制）」假行）。
      if (killerName && killerId != deadId) {
        noteActivePet(killerSide, killerName, { deriveSwitch: false });
      }
      const killerShow = killerName ?? (killerId === deadId ? '自身' : `簇${killerId}`);
      const killerSideShow = killerSide === 'enemy' ? '敌' : '我';
      faintLogProtocol.push(`${side}=${fallbackName}(阵亡id${deadId}←击杀者${killerId == deadId ? '自身' : `${killerSideShow}${killerShow}`})`);
    }
    appendTurnEchoAction({ side, kind: 'faint', text: `${fallbackName} 阵亡` });
    // F-71（2026-10-10 用户实锤「回合中没有阵亡」）：阵亡同时推回合行动桶
    // （dead_info 通道此前只进对局动态区不进回合行动区）。
    pushFaintAction(side, fallbackName);
  }
  if (marks.length > 0) {
    diagLog('faint', `死讯消化 ${marks.length} 条（${via}，余队列 ${pendingDeaths.length}）：${marks.map((m) => `${m.side}=${m.petName}`).join('、')}`);
    // ADR-132 P0-②（2026-10-16）：阵亡事实**即时注入引擎**（不再等 3s 轮询 ⑥）——fainted
    // 标记按行锚（index）落引擎（改名/昵称槽名字失配不再丢行）；出战位切换等换人观测
    // （et=13 / 替补首个施放 actorSlot）到达时由 protocolTruthFeed 侧即时注入（同帧切）。
    flushEngineTruthNow();
    logEngineSwitchAfterFaint(marks);
  }
}

/**
 * ADR-132 P0-②：阵亡后引擎出战位**核对留痕**（诊断面，不改状态）。
 * 引擎 current 仍指向亡宠 ⇒ 明示「等换人观测」（et=13 / 替补首个施放 actorSlot —— 到达
 * 即由协议真值层 flushEngineTruthInjection 同帧切 current_idx，见 noteActivePet）；
 * 已指向他宠 ⇒ 与协议一致。**不猜替补**（F-44 用户口径：换人目标交给施放账本/后续观察）。
 */
function logEngineSwitchAfterFaint(marks: Array<{ side: 'my' | 'enemy'; petName: string }>): void {
  if (!engineActive || !engineSnapshot) return;
  for (const m of marks) {
    const sideIdx = m.side === 'my' ? engineHomeIdx : 1 - engineHomeIdx;
    const sideView = engineSnapshot.sides[sideIdx] ?? null;
    if (!sideView) continue;
    const cur = sideView.pets[sideView.current_idx] ?? null;
    const curName = cur?.name ?? '—';
    const stillOnDead = curName === m.petName;
    diagLog(
      'faint',
      `阵亡入引擎核对：${m.side === 'my' ? '我' : '敌'}「${m.petName}」｜引擎出战=「${curName}」` +
        (stillOnDead
          ? '（仍指向亡宠：等换人观测 et=13/替补首个施放，到达即同帧切）'
          : '（已非同宠：与协议一致）'),
    );
  }
}

/**
 * V53 协议驱动镜像 tick（2026-10-01 用户定调：视觉不得阻塞主链——CORR-RECOG-011 落地）。
 *
 * 独立于视觉轮询每 2s 执行，三步：
 * ①**协议驱动播种**——视觉未交付（档位失配/识别失败/未开视觉）而协议已给名单+回合观测时，
 *   以协议数据直接建引擎会话（名单=0x3bc 双侧、出战位=et=1 施放者槽、我方技能=池真值）；
 * ②**协议回合推进**——协议 turn 领先引擎时占位推进（复用视觉路径同一驱动/提交管线）；
 * ③**镜像推送**（pushMirrorNow，签名去重）——引擎卡流动后协议卡让位，命数/血量/出战位
 *   经注入链持续保真。
 */
let protocolMirrorBusy = false;
/** 上次广播的通道死判定（ADR-265 D2：只在翻转时重播运行态，防每 tick 刷事件）。 */
let pollerChannelDead = false;
/** V53：协议镜像 tick 定时器（startAssistantAutoLoop 挂载 / stopAssistantAutoLoop 清理）。 */
let protocolMirrorTimer: number | null = null;
/**
 * ADR-333 P1：无感身份观测定时器（低频；协议 `0x0102` 档案 → 服务端 `player_identity`）。
 * 与对局生命周期无关（档案只在开盒子帧出现），故不复用 2s 镜像 tick。
 */
let playerIdentityTimer: number | null = null;
/**
 * V53 修正（2026-10-01 局实锤）：**不得以 session.inBattle 作门禁**——它由视觉场景投票
 * 驱动，视觉整局失配（1440x900 档位闸）时恒 false ⇒ 协议播种/推进/死亡消费全被视觉卡死
 * （正是用户点名的「视觉当闸门」反模式）。战斗判定改由协议证据承担：turnHint≥1 即在对局中。
 */
function protocolBattleEvidence(): boolean {
  return (getProtocolSnapshot().turnHint ?? 0) >= 1;
}
/** F-85 晚批 #7（2026-10-16 实机铁证）：`truth.activeSlot` 未设 = **-1**（不是 null）——
 *  直接透传会绕过「未解析」判定：先验 most 假设被跳过（`enemyActiveIdx == null` 不成立）、
 *  `engineSeedXxxStarterResolved` 误置为已解析（校准重启被拒，实机 187138 我=-1/敌=-1 实证）。
 *  归一：≥0 有效（0 基槽位，见 protocolTruthFeed `activeSlot` 注释），其余 null（不猜）。 */
function normalizeActiveSlot(v: number | null | undefined): number | null {
  return typeof v === 'number' && v >= 0 ? v : null;
}

async function protocolMirrorTick(): Promise<void> {
  if (protocolMirrorBusy) return;
  // V53 修正：门禁只看 running——本局证据由下方播种条件（0x3bc 名单，F-85/D2）承担，
  // session.inBattle（视觉驱动）不得再当总闸（本局实锤：视觉死 ⇒ tick 空转整局）。
  if (!running) return;
  // ADR-265 D2：通道健康翻转 ⇒ 立即重播运行态（悬浮球琥珀态 / 面板 chip 读同一份判定）。
  // 只在**翻转**时广播，节拍复用本 tick（2s），不新增常驻定时器。
  const deadNow = captureChannelDead();
  if (deadNow !== pollerChannelDead) {
    pollerChannelDead = deadNow;
    diagLog('auto', `通道健康翻转：channelDead=${deadNow}（运行态重播 → 球/面板同源）`);
    notifyState();
  }
  protocolMirrorBusy = true;
  try {
    // 2026-10-21（beta 实机跨局名单）：0x3bc **事件**漏接自愈——每 tick 读 Rust 纪元，
    // 变化即做与 0x3bc 事件同源的边界复位。为什么必须在这里做：点球通常晚于首发帧
    // （实机 03:33:56 0x3bc / 03:34:44 点球），事件早已错过；旧实现只在事件监听里复位
    // ⇒ 真值/引擎/簇名/带入队整局停在上一局（我方名字=上一局队伍，技能=本局真值）。
    try {
      const epochRaw = await invoke<number>('assistant_protocol_battle_epoch');
      const epochNow = typeof epochRaw === 'number' ? epochRaw : Number(epochRaw);
      if (Number.isFinite(epochNow) && epochNow > 0 && epochNow !== pollerBattleEpoch) {
        const prevEpoch = pollerBattleEpoch;
        pollerBattleEpoch = epochNow;
        noteProtocolBattleEpoch(epochNow); // 真值层复位（与轮询幂等）
        // 事件路径刚做过复位（5s 内）也算「已处理」——tick 与事件可能同帧竞争；
        // 此时只把纪元登记进来，不再重复关/开显示会话。
        const eventJustHandled =
          newGameBoundaryAt > 0 && Date.now() - newGameBoundaryAt < 5000;
        if (!eventJustHandled && prevEpoch > 0) {
          diagLog(
            'auto',
            `新局纪元 ${prevEpoch}→${epochNow}（0x3bc 事件漏接）⇒ 补边界复位：真值/引擎/簇名/带入队全量重建`,
          );
          applyGameBoundaryCommon();
          if (running) openDisplaySession('纪元补边界续开（0x3bc 事件漏接）');
          // 新局 0x3bc 已确认发生 ⇒ 解除「等新局首发」闸；已见过回合观测的战斗卡保持开启。
          awaitingNewBattleStarter = false;
          if (battleGateOpen) setProtocolCardEnabled(true);
        } else if (!eventJustHandled) {
          diagLog('auto', `本局纪元就绪 epoch=${epochNow}（主循环首见）`);
          awaitingNewBattleStarter = false;
        }
      }
    } catch {
      /* 旧壳无该命令：保持事件路径行为 */
    }
    const protoTurn = getProtocolSnapshot().turnHint;
    // A2 · 静默离局：协议动作序号连续 5 分钟无变化 ⇒ 收尾为「未判定」并留痕。
    // 必须有对局证据（turnHint≥1）才生效；停止/新局会复位本组状态。
    const nowMs = Date.now();
    if (protoTurn != null && protoTurn !== lastProtocolTurnHint) {
      lastProtocolTurnHint = protoTurn;
      lastProtocolActivityAt = nowMs;
    } else if (lastProtocolActivityAt === 0) {
      lastProtocolActivityAt = nowMs;
    }
    // 2026-11-20（用户「游戏不在焦点在打字，对局被自动收尾」）：**只有游戏窗口在前台**
    // 才允许按协议静默收尾。用户切到本应用/浏览器打字时协议当然静默，不能据此判离局；
    // 同时刷新 lastProtocolActivityAt，回到游戏后重新计 5 分钟。
    if (!gameForeground) {
      lastProtocolActivityAt = nowMs;
    } else if (
      !silentLeaveInFlight
      && protocolBattleEvidence()
      && lastProtocolActivityAt > 0
      && nowMs - lastProtocolActivityAt >= PROTOCOL_SILENT_LEAVE_MS
    ) {
      silentLeaveInFlight = true;
      const silentSec = Math.round((nowMs - lastProtocolActivityAt) / 1000);
      diagLog(
        'auto',
        `协议静默 ${silentSec}s（阈值 ${Math.round(PROTOCOL_SILENT_LEAVE_MS / 1000)}s，turnHint=${protoTurn ?? '-'}）⇒ 静默离局收尾（未判定）`,
      );
      try {
        await settleBattle('unknown', null, 'silent_leave');
      } finally {
        silentLeaveInFlight = false;
      }
      return;
    }
    // 2026-10-20（跨局身份沿用兜底）：已播种但**名单集合变了**且仍处开局期 ⇒ 重建会话。
    // 实机 01:53:14 场景：结算边界后按 Rust 保留的上局 seed 播种，新名单 01:53:18 到达时
    // 注入层只做改名（renamed:6），旧局槽位/技能/HP 全沿用（敌水灵@0/501 技1）。
    if (engineSeedAttempted && engineSeededRosterSig) {
      const sigNow = rosterSignature(getProtocolLineupNames('my'), getProtocolLineupNames('enemy'));
      // ADR-444 D2.2：重建窗口 = 尚未收束任何回合且没有真实动作 step（truth 注入/prepare 可重放）；
      // 旧判据 `engine turn<=1` 在 turn=2 但 roundNo=0（17:04:08 实机）时误拒重建。
      const earlyPhase =
        (getProtocolTruth().roundNo ?? 0) === 0
        && lastCloseAppliedRound < 1
        && !engineRealStepSeen;
      if (sigNow && sigNow !== engineSeededRosterSig && earlyPhase) {
        diagLog(
          'auto',
          `名单换局 ⇒ 重建引擎会话（不沿用上一局身份）：[${engineSeededRosterSig.slice(0, 90)}] → [${sigNow.slice(0, 90)}]`,
        );
        engineSeedAttempted = false;
        // 会话重建 = 本局 belief 可重 seed（新 wasm 会话需重新注入；与旧局防重挂 Map 同源清）。
        clearEnemyBeliefSeedAttempts(enemyBeliefSeedAttempts);
        engineSeededRosterSig = '';
        engineSeedMyStarterResolved = false;
        engineSeedEnemyStarterResolved = false;
        engineActive = false;
        engineSnapshot = null;
      }
    }
    if (!engineSeedAttempted) {
      const my = getProtocolLineupNames('my');
      const enemy = getProtocolLineupNames('enemy');
      // F-48② 沿革 → F-85 P0（D2，2026-10-16 用户拍板）：**0x3bc 名单证据即可播种**——
      // 旧闸（≤6 → ≥1，见 2026-10-15 根修）仍要求首个回合观测，把整段备战/首回合窗口
      // 挡在会话之外（实机：名单 17:24:48 齐备 / 播种 17:25:17 / 首条建议 17:25:23 ⇒
      // 军师第0回合缺席，F-85）。新局复位链（V60 clear_turn_hint_cache +
      // resetProtocolTruthForNewGame + 边界漏斗）把名单与播种标记同源清空 ⇒「有名单
      // （0x3bc 已到）」本身就是本局证据（F-48② 陈旧 turn 风险随之消失，protoTurn 仅留痕）。
      // 无名单（中盘启动且本案 0x3bc 未捕获）⇒ 不播种，回落视觉路径（战场帧播种，既有不变）。
      // F-85 晚批 #6（2026-10-16 实机「结算后浮层复活」铁证 20:41:58）：显示会话必须**已开启**
      // 才允许播种——结算先关会话、后清名单（roster 保留供协议真值链/结算回填），旧实现 settled 后
      // 在途 tick 仍按「名单证据」建幻影会话（stale 出战位 1/4）并推送复活载荷。与桥层
      // assistant 来源闸（F-84）同口径：数据到达不得自行开视图。
      // 2026-10-20：边界后必须先见新局 0x3bc（`awaitingNewBattleStarter`）——否则会用
      // Rust 保留的上一局 seed 播种（实机「第二局带入第一局」的根因）。
      if (
        (my.length >= 1 || enemy.length >= 1)
        && isDisplaySessionOpen()
        && !awaitingNewBattleStarter
      ) {
        engineSeedAttempted = true; // 本会话由协议播种（防视觉路径再试双播种）
        engineSeededRosterSig = rosterSignature(my, enemy);
        const truth = getProtocolTruth();
        diagLog(
          'auto',
          `引擎播种（**协议名单证据 · F-85**）：备战/开局即建会话（我${my.length}/敌${enemy.length}，协议回合=${protoTurn ?? '-'}，出战位 我=${truth.my?.activeSlot ?? '-'} 敌=${truth.enemy?.activeSlot ?? '-'}——敌首发按先验 most 假设，D1）`,
        );
        try {
          await ensureEngineSessionInner({
            // F-85 晚批 #7：activeSlot 未设 = -1（不是 null）——归一防「已解析」误判
            //（先验 most 假设被跳过 + 校准重启被拒）。
            myActiveIdx: normalizeActiveSlot(truth.my?.activeSlot),
            enemyActiveIdx: normalizeActiveSlot(truth.enemy?.activeSlot),
            mySkillNames: truth.my?.skillNames ?? [],
          } as unknown as BattleFieldRecognitionResult);
          // 2026-10-20（F-145）：播种后立即准备第 1 回合（传动在首回合就上屏，不等收束）。
          prepareNextEngineTurn();
        } catch (e) {
          engineSeedAttempted = false; // 失败可重试（下轮 tick）
          diagLog('auto', `协议驱动播种失败（下轮重试）：${String(e)}`);
        }
      }
      return; // 播种轮不推进（下轮起推）
    }
    // A2：引擎回合领先协议超阈 ⇒ 触发**既有**真值重注入（节流）。ADR-459 P0-1：
    // 降级判定单点在 Rust 收束点对账（`applyDesyncVerdict`），本块不再置 `engineMisaligned`
    // ——旧实现在此自己累计 attempts 并降级，纯协议模式无视觉 field ⇒ 永不解除 ⇒ 整局沉默。
    if (engineActive && protoTurn != null && protoTurn > 0) {
      const engineTurnNow = engineSnapshot?.turn ?? mirrorTurn;
      const gapNow = engineTurnNow - protoTurn;
      const nowMs = Date.now();
      if (shouldReinjectNow(gapNow, lastDesyncReinjectAt, nowMs)) {
        lastDesyncReinjectAt = nowMs;
        diagLog(
          'auto',
          `回合错位：引擎 ${engineTurnNow} > 协议 ${protoTurn}（gap=${gapNow} > ${DESYNC_GAP_THRESHOLD}）⇒ 真值重注入（降级判定由 Rust 收束点守卫单点负责）`,
        );
        flushEngineTruthNow(true);
      }
    }
    // 2026-10-21（用户口径：大师以下对局中要能**逐步获取**敌方精灵与技能）：
    // 敌方名单执行 / 观测技能回写不能只挂在「战场帧视觉识别成功」链上——视觉失效或
    // 大师以下敌不可见时整局不揭示（实机 capabilities.vision=false）。协议链独立驱动：
    // 0x132c/0x131a 给一只填一只（幂等，每名一次），技能随施放观测替换兜底技槽。
    if (engineActive && !engineMisaligned) {
      await enforceProtocolEnemyRoster();
      await syncEnemyObservedSkills();
    }
    if (engineActive && !engineMisaligned && !protocolCloseDriverBound) {
      const curTurn = engineSnapshot?.turn ?? mirrorTurn;
      if (protoTurn != null && protoTurn > curTurn) {
        // ADR-132 P1：直连漏帧保底步进（≥2s tick 兜底通道；主通道 = 协议收束驱动）。
        let caught = 0;
        for (let i = 0; i < PROTOCOL_CATCHUP_MAX_PER_FRAME; i += 1) {
          if (!engineSnapshot || (engineSnapshot.turn ?? 0) >= protoTurn) break;
          if (!stepEngineBoth({ type: 'resonance_only' }, { type: 'resonance_only' })) break;
          caught += 1;
        }
        if (caught > 0) {
          diagLog(
            'auto',
            `协议镜像·漏帧保底（ADR-132 P1）：${caught} 回合：0x131a turn=${protoTurn} → 引擎 ${engineSnapshot?.turn ?? mirrorTurn}`,
          );
          logRoundBoundaryFingerprint(engineSnapshot?.turn ?? protoTurn);
          flushEngineTruthNow();
          commitTurnAdvance([], null, '协议漏帧保底(tick)');
        }
      }
    }
    // F-48③（实锤：本局视觉未交付 ⇒ 战场帧链整段不跑 ⇒ 敌方观测技回写饿死——黑匣子
    // 差异「敌技 显[聚能|撞击] 观测[散手|水星水1]」即此）：回写挂进协议 tick（2s 级，
    // 视觉链在时由战场帧链再跑一次无害——队列幂等）。
    await syncEnemyObservedSkills();
    // 2026-11-04（用户报障「合法动作里还是没有愿力强化」）：引擎播种早于协议共鸣魔法
    // 到达 ⇒ 未自动带入队伍时引擎恒 `has_resonance_magic()=false`，合法动作/愿力冲击
    // 整段缺席。协议一旦给出真值就补注（幂等；补注后预览缓存同拍失效）。
    if (engineActive && !engineMisaligned) {
      const magic = getProtocolResonanceName();
      if (magic && applyProtocolResonanceToEngine(magic)) {
        flushEngineTruthNow();
      }
    }
    pushMirrorNow();
  } finally {
    protocolMirrorBusy = false;
  }
}

/** 单轮管线：截图 → dHash 哨兵 → 场景投票 → 会话驱动识别。 */
async function runPollCycle(): Promise<void> {
  // 防重链叠加（2026-09-16）：看门狗超时不会取消在飞的旧链，此处拦住新轮，避免两条重链
  // 同时竞争截图与 OCR 串行槽（用户所述「卡顿很久」的直接来源）。
  if (cycleInFlight) {
    diagLog('auto', '上一轮识别链未收敛，本轮让位（防重链叠加）');
    poller.notifyOverrun();
    return;
  }
  cycleInFlight = true;
  // 批 10：协议死讯消费前置（哨兵跳帧前的独立真源通道；见 consumeProtocolDeaths 注释）。
  consumeProtocolDeaths();
  // 2026-10-19（实机「火云车/暗突袭无伤害估算 + 信念 rejected skill not carried」）：
  // **观测技先入引擎、再消费伤害观测**——旧顺序先跑信念再回写观测技，导致攻击伤害
  // 无法被当前技能表复现，落 contradiction/拒收。这里把队列先落引擎（幂等），信念可见。
  try {
    await syncEnemyObservedSkills();
  } catch {
    /* 观测技回写失败不阻断识别链 */
  }
  // ADR-102：协议伤害观测消费前置（同死讯口径——独立真源通道，不依赖视觉帧变化；
  // drain 语义取走本环全部记录，异常不阻断识别链）。
  try {
    applyProtocolDamageObservations(drainProtocolDamages());
  } catch (e) {
    diagLog('auto', `[信念·协议] 伤害观测消费异常：${String(e)}`);
  }
  // ADR-112 批：roster hpMax totals 观测消费（生命加点固定链；同伤害观测口径）。
  try {
    applyProtocolTotalsObservations(drainProtocolTotals());
  } catch (e) {
    diagLog('auto', `[信念·totals] 观测消费异常：${String(e)}`);
  }
  // 2026-10-31（用户实机「已经换上精灵 B 了还在推荐精灵 A 的技能」的根因）：
  // 引擎技能面校正此前**只在视觉帧里跑**（`syncMyActiveSkillsFromVision` →
  // `restoreMyActiveSkillsFromTruth`），而静止帧会被哨兵跳帧**提前返回** ⇒ 整局不校正：
  // 引擎当前宠沿用播种时的图鉴/带入技能面，军师 `legal_actions` 就把**本局没带**的技能
  // 当合法动作推出来（实机证据：迪莫携带 折射/冰爪/潮涌/棘突，军师却推荐血脉技
  // 「球状闪电」——该技在 迪莫 学习面里但本局未携带）。
  // 协议携带面（0x131a f25）是独立真源，与视觉帧无关 ⇒ 每轮都过一遍（函数内部：
  // 与真值一致零写入、按签名去重，不会刷屏）。
  try {
    const restored = await restoreMyActiveSkillsFromTruth();
    // 2026-11-04：技能面写回是**原地改引擎态**（不产生新快照对象）⇒ 预览缓存必须作废，
    // 否则本拍面板仍按旧技能面的名字匹配（实机表现：技能区已换面，预估仍「暂无」一拍）。
    // ★ 2026-12-12（issue #142）：只在**真的写回**时作废——旧实现每拍无条件作废，本局
    // 实车 bump 2741 次（assistant.log [epoch] reason=post-restore-skill-face 可复证），
    // 预估缓存形同虚设、面板每拍重算 ~2s。绝大多数拍走「与真值一致零写入」⇒ 不作废。
    if (restored) invalidateDamagePreviewCache('post-restore-skill-face');
  } catch (e) {
    diagLog('auto', `引擎技能面校正异常（不阻断识别链）：${String(e)}`);
  }
  // ADR-257 D2：技能面校准态与写回态分开刷新——未配置队伍且协议携带面未到 ⇒ 军师停发。
  refreshSkillFaceCalibration();
  // ADR-437：画面识别关闭（纯协议模式）——上面的协议真源链已全部跑完，从这里起整段
  // 视觉链（抓帧/哨兵/场景/识别/OCR/视觉对拍）跳过；对局推进仍由协议驱动。
  // 位置在协议前置块之后、抓帧之前：既保留纯协议能力，又保证一次取帧都不会发生
  // （Rust 侧另有同口径硬闸兜底，两层都拒才叫「承诺不读屏」）。
  if (!isVisionCaptureEnabled()) {
    protocolCatchupOnStaticFrame();
    poller.notifyFrameSkipped();
    return;
  }
  const startedAt = Date.now();
  try {
    const capStart = Date.now();
    const cap = await captureTargetWindow(getTargetProcessName());
    const capMs = Date.now() - capStart;
    const img = await decodeImage(cap.data_url);
    const hash = computeDHash(img, 0, 0, cap.width, cap.height);
    if (isSimilarFieldFrame(lastSentinelHash, hash)) {
      diagLog('auto', `哨兵跳帧（画面无变化）耗时=${Date.now() - startedAt}ms（抓帧 ${capMs}）`);
      // 批5 结构修正：协议回合补齐**不得依赖视觉帧变化**——实机引擎卡 turn=7 而协议
      // 走到 12：用户在技能选择期画面静止 ⇒ dHash 判无变化跳帧 ⇒ 补齐永不触发。
      // 协议是独立真源，静止帧同样补齐（幂等：recognizeBattleFrame 内的补齐会先追平）。
      protocolCatchupOnStaticFrame();
      poller.notifyFrameSkipped();
      return;
    }
    lastSentinelHash = hash;
    const detectedBattle = await recognizeFrame(cap, img);
    diagLog(
      'auto',
      `轮次完成 battle=${detectedBattle} 耗时=${Date.now() - startedAt}ms（抓帧 ${capMs}）`,
    );
    poller.notifyRecognitionDone(detectedBattle);
  } catch (e) {
    // 几何失配（截图分辨率 vs 标定档位，见 loadCaptureRegions）走显式提示，与截图不可用区分：
    // 判定不可信即不再产出场景结论，但仍按粗判档慢速重试（窗口切回标定分辨率即自愈，
    // ensureRegions 成功时重新武装本提示）；去重标记防粗判档每轮刷屏。
    if (e instanceof CalibrationGeometryMismatchError && !geometryMismatchWarned) {
      geometryMismatchWarned = true;
      await showBriefNote(
        i18n.t('win_assistant_geometry_mismatch', {
          resolution: `${e.natW}x${e.natH}`,
          file: e.match.entry?.file ?? '-',
          deviation: `${(e.match.deviation * 100).toFixed(1)}%`,
        }),
      );
    }
    diagLog('auto', `轮次失败 耗时=${Date.now() - startedAt}ms err=${String(e)}`);
    poller.notifyCaptureUnavailable();
  } finally {
    cycleInFlight = false;
  }
}

/**
 * 2026-10-19（用户实机：首发 0 回合我方场上精灵识别不出来）：非战斗帧也读一次战斗 HUD。
 *
 * 首发/开场帧常被场景投票判为 `lineup_selection`/`unknown`，`recognizeBattleFrame` 不会跑
 * ⇒ 引擎播种 `myActiveIdx=-1` 落 slot0（实机：首发乌拉塔却显示加油蟹）。这里用 battle
 * 区域（`ally_pet_name`/`ally_hp_percent`，首发 HUD 与战斗同布局）识别我方场上名，
 * 识别到即 `calibrateStartersWithRecognition` 重播种（仅本局尚未记录回合时允许）。
 *
 * 1.2s 节流 + in-flight 闸；识别成功后 `session.data.starterCalibrated` 置位，自然停止。
 */
let lastStarterFieldProbeAt = 0;
let starterFieldProbeInFlight = false;
async function probeStarterFieldOnNonBattleFrame(
  cap: WindowCapture,
  img: HTMLImageElement,
  regions: RegionDefinition[],
): Promise<void> {
  if (starterFieldProbeInFlight || Date.now() - lastStarterFieldProbeAt < 1200) return;
  lastStarterFieldProbeAt = Date.now();
  const battleRegions = regions.filter((r) => r.scene === 'battle');
  if (battleRegions.length === 0) return;
  starterFieldProbeInFlight = true;
  try {
    const headIndex = await ensureHeadIndex();
    const { outcome } = await recognizeBattleField({
      imageEl: img,
      natW: cap.width,
      natH: cap.height,
      screenshotPath: cap.path || null,
      regions: battleRegions,
      scene: 'battle',
      headIndex,
      myRosterNames: fieldRosterNames('my'),
      enemyRosterNames: fieldRosterNames('enemy'),
      // 首发帧不受战场帧差去重影响：同一画面也要读一次（null = 强制识别）。
      lastSourceHash: null,
      whitelist: getRecognitionWhitelist(),
    });
    if (outcome.kind !== 'success') return;
    const field = outcome.result;
    if (field.myActiveIdx == null && field.enemyActiveIdx == null) {
      diagLog(
        'auto',
        `首发界面场上识别未解析：OCR 我=${field.myPetName ?? '-'} 敌=${field.enemyPetName ?? '-'}`,
      );
      return;
    }
    diagLog(
      'auto',
      `首发界面场上识别：我=${field.myActiveIdx ?? '—'} 敌=${field.enemyActiveIdx ?? '—'}（0 回合先发校准）`,
    );
    await calibrateStartersWithRecognition(field);
  } catch (e) {
    diagLog('auto', `首发界面场上识别失败（不阻断）：${String(e)}`);
  } finally {
    starterFieldProbeInFlight = false;
  }
}

/**
 * 2026-10-20（F-165 用户口径）：**7 技窗口探针**——battle / battle_7skills 双栏轮询。
 * 7 技栏只在「进化后待选技能」的有限窗口出现，单靠场景投票（需连续帧一致）容易错过。
 * 先探 1 号格（1 次 OCR，~20ms）：有字才读满 7 格；≥5 格有字即判定 7 技窗口。
 */
async function probeSevenSkillNames(
  cap: WindowCapture,
  regions: RegionDefinition[],
): Promise<string[]> {
  const readSlot = async (slot: number): Promise<string> => {
    const region = regions.find((r) => r.id === `battle7_skill_${slot}_name`);
    if (!region || region.ratio.width_ratio <= 0 || region.ratio.height_ratio <= 0) return '';
    try {
      const rect = regionAbsRect(region, cap.width, cap.height);
      const raw = await invoke<string>('ocr_region', {
        path: cap.path,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      });
      // 2026-10-20（实机日志可读性）：ocr_region 返回的是 `{"blocks":…}` JSON——旧实现直接
      // 拼原始 JSON 上日志（`视觉读到 7/7 技：{"blocks":…}` 完全不可读），这里走 parseOcrText
      // 取纯文本（与场景探针同口径）。
      return parseOcrText(raw ?? '').trim();
    } catch {
      return '';
    }
  };
  const first = await readSlot(1);
  if (!first) return ['', '', '', '', '', '', ''];
  const rest = await Promise.all([2, 3, 4, 5, 6, 7].map((s) => readSlot(s)));
  return [first, ...rest];
}

/** 单帧识别：投票 + 场景分流。返回是否识别到战斗场景（节奏档位依据）。 */
async function recognizeFrame(cap: WindowCapture, img: HTMLImageElement): Promise<boolean> {
  const regions = await ensureRegions(cap.width, cap.height);
  // 玩家名独立探针（fix-probe，2026-09-16）：置于场景分流**之前**。
  // 名字此前只在 detectScene ④回退首发分支（scene='lineup_selection'）探针，首发帧一旦被判成
  // battle / battle_result（精灵名与 winner 区域均有非空假阳性）名字永不上会话 ⇒ 结算必判 draw
  // （用户实测症状「提示平局」，本游戏无平局）。故先补名，任一场景判定都不再影响名字采集。
  await probePlayerNames(cap, regions);
  const det = await detectScene({
    screenshotPath: cap.path,
    regions,
    natW: cap.width,
    natH: cap.height,
    // 结算判据只在对局中采信（sceneDetector ③：唯一判据 = `battle_result_aux_1` 感叹号图标
    // 颜色采样；旧判据 aux_2「我方战况」不可靠已退出判定）。hasBattleContext 门禁保留——
    // 图标是暖色图形可能被暖色动画误触发，且非对局帧命中结算会把首发识别截胡、对局永不推进。
    hasBattleContext: session.phase === 'battle' || session.phase === 'result',
  });

  // 滑窗投票：仅「改变的稳定场景」驱动状态机流转（Android 同语义）。
  const stable = voter.record(det.scene);
  // 场景序列留痕（2026-09-21 实机「整局无结算/回合不推进」诊断缺口）：此前只有 battle=bool
  // 结论落盘，无法区分「从未识别到 battle_result」与「识别到了但收尾链断」。变化才记，不刷屏。
  const sceneDiag = `${det.scene}|${stable ?? '-'}`;
  if (sceneDiag !== lastSceneDiag) {
    lastSceneDiag = sceneDiag;
    diagLog('auto', `场景序列 raw=${det.scene} stable=${stable ?? '-'}`);
  }
  // 2026-10-19（用户实机：首发乌拉塔仍显加油蟹）：0 回合首发/开场帧的场景常被判为
  // lineup_selection/unknown，战场识别链不跑 ⇒ 引擎播种落 slot0（加油蟹）。此处对非战斗
  // 帧也读一次战斗 HUD 的我方场上名，识别到即走首发校准重播种（0 回合内允许）。
  if (
    stable !== 'battle'
    && stable !== 'battle_7skills'
    && engineActive
    && !session.data.starterCalibrated
    && (!engineSeedMyStarterResolved || !engineSeedEnemyStarterResolved)
    // 2026-10-19 用户口径：协议 0x131a creature 已给出我方出战 ⇒ 不再依赖视觉。
    && !getProtocolCreatureActive('my')
  ) {
    void probeStarterFieldOnNonBattleFrame(cap, img, regions);
  }
  if (stable === 'lineup_selection') voter.resetWindow(); // 新对局边界清窗（保留 lastEmitted，防驻留首发页每 3 轮重复输出 → 面板重推）
  // 批3 结算兜底（用户实测两局都只能手动结束）：结算帧从未被检出（aux_1 判定在真
  // 结算屏系统性失效，待取证帧）⇒ 本局结束的**确凿信号**改用「对局中稳定检出新首发
  // 场景」——上一局必然已结束。协议运行时加交叉验证（新 starter_lineup 晚于本局开始），
  // 协议缺席则仅凭场景（首发锚点需 OCR 出「确认首发」，对局中不存在该按钮，误报面小）。
  if (stable === 'lineup_selection' && session.inBattle) {
    const seam = getProtocolSnapshot();
    const protoConfirms =
      seam.status !== 'running' ||
      (seam.starterLineupAt != null && seam.starterLineupAt > session.data.startedAt);
    if (protoConfirms) {
      diagLog('auto', '结算兜底：对局中稳定检出新首发场景（且协议确认新名单）→ 上一局自动收尾');
      // ADR-252：无结算帧 ⇒ **未判定**（不是平局）；记录照存，不进统计池。
      await settleBattle('unknown', null, 'new_game_boundary');
      return false;
    }
  }
  if (stable != null) {
    session.onSceneDetected(desktopSceneToSessionScene(stable));
    // 视觉场景也可能把相位推进到 battle/result（协议缺席时）⇒ 镜像门禁同步。
    syncMirrorBattleLive();
    if ((stable === 'battle' || stable === 'battle_7skills') && session.phase === 'battle') {
      ensureSessionLineupPets();
    }
  }

  // 2026-10-20（F-165）：**battle / battle_7skills 双栏轮询**——见 probeSevenSkillNames 注释。
  let sceneForField: BattleFieldScene = det.scene === 'battle_7skills' ? 'battle_7skills' : 'battle';
  if (det.scene === 'battle' && session.phase === 'battle') {
    const seven = await probeSevenSkillNames(cap, regions);
    const filled = seven.filter(Boolean).length;
    if (filled >= 5) {
      sceneForField = 'battle_7skills';
      const dyn = getProtocolActiveDynamicSkills('my');
      diagLog(
        'auto',
        `[7技窗口] 视觉读到 ${filled}/7 技：${seven.filter(Boolean).join('、')}｜协议动态技 ${dyn.ids.length}/7（${dyn.name || '-'}）`,
      );
    }
  }
  if (det.scene === 'battle' || det.scene === 'battle_7skills') {
    resultFrameStreak = 0;
    // ADR-110（CORR-RECOG-024）：③按钮亮态判定 + ②a 素材采集（战斗头像/换人卡/共鸣魔法）
    // 不阻塞战场识别链（tracker 全链不抛错；采样/采集在 Rust 侧与横幅通道共用串行闸）。
    // 哨兵跳帧的画面不进此处——静止帧按钮态与素材都不变，无损失。
    void selectionUiTracker.trackFrame(getTargetProcessName(), det.scene, regions);
    await recognizeBattleFrame(cap, img, regions, sceneForField);
    return true;
  }
  if (det.scene === 'battle_result') {
    // F-45⑨（2026-10-07 深夜用户裁定「不要自动结束对局」）：**视觉结算帧不再触发收尾**——
    // 实锤：用户切后台编辑文字时，画面不再是游戏，视觉链把桌面内容连判 2 帧「结算界面」
    // ⇒ 确认 ⇒ 自动 draw 落库（第二局 1 回合被记平局）。对局结束**唯一权威 = 协议
    // 0x132c battle_settle**（视觉帧只留痕观察，不驱动任何状态迁移）。
    resultFrameStreak += 1;
    if (resultFrameStreak < RESULT_CONFIRM_FRAMES) {
      diagLog(
        'auto',
        `结算帧候选 ${resultFrameStreak}/${RESULT_CONFIRM_FRAMES}（仅观察——视觉结算已按用户裁定停用收尾，结束以协议 0x132c 为准）`,
      );
    } else {
      resultFrameStreak = 0;
      diagLog(
        'auto',
        `结算帧确认（仅观察不收尾）——F-45⑨ 视觉结算停用：切后台/桌面误判不再自动结束对局；结束唯一权威 = 协议 battle_settle`,
      );
    }
    return true;
  }
  resultFrameStreak = 0;
  // 首发：仅稳定切换时驱动（防驻留首发页每轮重推面板闪烁；Android 会话门禁同语义），
  // 且本局至多一次（对齐 Android lineupPanelShownForThisSession:1893-1901）。
  // 门禁为**跨链路共享**（自动链 / 即时链同源，见 lineupPanelGate），防即时链已推送后
  // ADR-273 D7：局外命中即**立即补读**（主轮询在局外会因静止跳帧，这里只在「刚切到局外」
  // 那一帧跑到——恰好是赛后/赛前读数的黄金时刻）。定时器仅兜底。
  if (stable === 'lobby') {
    void probeLobbyRankVisionOnce('scene');
  }
  // 自动链再用错帧覆盖一次（症状：进入战斗后又弹一次首发界面、精灵全错）。
  if (stable === 'lineup_selection') {
    // ADR-110（CORR-RECOG-024）：首发场景②a素材 = left/right_pet_N_avatar ×12。
    // 与首发面板推送门禁（每局至多一次）解耦——素材按节流持续采集（用户可换阵容）。
    void selectionUiTracker.trackFrame(getTargetProcessName(), 'lineup_selection', regions);
    if (!isLineupPanelShownForThisSession()) {
      markLineupPanelShownForThisSession();
      await recognizeLineupFrame(cap, img, regions, det.texts);
    }
  }
  return false;
}

/**
 * 桌面标定层场景名 → 会话流转 / 样本标签层场景名（两层的唯一映射点，勿在调用处内联复制）。
 *
 * 两层命名刻意分离（非契约分叉）：
 * - 标定资产层（`regions_*.json` 的 `scene` 字段）：`lineup_selection` / `battle` / `battle_7skills`
 *   / `lineup_image` / `battle_result` —— 与参考端共享资产、Flutter 一致；
 * - 跨端契约层（Rust `SceneType` value 域，见 analysis_rec.schema.json 与 Android 词表）：
 *   `starter_select` / `battle_4skills` / `battle_7skills` / `battle_result` / `unknown`。
 *
 * 幂等：未命中（`battle_7skills` / `battle_result` / `unknown` / `lineup_image`）返回原值，
 * 与 Android `RegionConfigLoader.SCENE_MAP.mapSceneType` 同语义（L1-012 单一映射源）。
 */
export function desktopSceneToSessionScene(scene: string): string {
  switch (scene) {
    case 'lineup_selection':
      return 'starter_select';
    case 'battle':
      return 'battle_4skills';
    default:
      return scene;
  }
}

// ── 分场景识别链 ──────────────────────────────────────────────────────

/** 首发帧：12 槽识别 → 推首发面板；玩家名/分数探针入会话（9A-5③）。 */
async function recognizeLineupFrame(
  cap: WindowCapture,
  img: HTMLImageElement,
  regions: RegionDefinition[],
  texts: Record<string, string>,
): Promise<void> {
  if (!running) return; // 批2 v2 收尾闸门（同上）
  const lineupRegions = regions.filter(
    (r) => r.scene === 'lineup_selection' && isMappedLineupRegion(r.id),
  );
  if (lineupRegions.length === 0) {
    diagLog('auto', '首发识别跳过：标定档无 lineup_selection 映射区域');
    return;
  }
  const headIndex = await ensureHeadIndex();
  const results = await recognizeRegions({
    imageEl: img,
    natW: cap.width,
    natH: cap.height,
    screenshotPath: cap.path || null,
    regions: lineupRegions,
    headIndex,
    // E-20：本局协议真值白名单（空 = 全量匹配；未接协议时恒为空 → 行为 = 现状）。
    whitelist: getRecognitionWhitelist(),
  });
  // 玩家名（结算胜负匹配数据源；PC 档无该区域时自然缺省）。
  if (texts.left_player_name) session.updateMyPlayerName(texts.left_player_name);
  if (texts.right_player_name) session.updateEnemyPlayerName(texts.right_player_name);
  // 2026-09-16 埋点：结算胜负完全依赖这两个名字（onResultScene 名字匹配），
  // 此处识别为空 ⇒ 结算必判 draw（本游戏无平局，draw 即判定失败）。
  diagLog(
    'auto',
    `首发玩家名探针：我方="${texts.left_player_name ?? ''}" 敌方="${texts.right_player_name ?? ''}"`,
  );
  // ADR-279：传本帧解码图 ⇒ 段位文本未命中时可走徽章取色兜底（敌方段位只有徽章可读）。
  await probeLineupRankVision(cap, regions, img);
  // 批10B-3①：随机槽问号角标像素探针（Rust detect_question_mark 同阈值移植）。
  // 敌方任一随机槽 → 会话敌方随机标记（与 Android「随机证据自首发识别层进入会话」同源；
  // PC 档无 random_mark 区域时探针恒 false 不硬造）。
  const randomSlots = probeStarterRandomSlots(img, cap.width, cap.height, regions);
  if (randomSlots.enemySlots.some(Boolean)) session.updateEnemyHasRandom(true);
  const nameOf = (regionId: string): string | null => {
    const r = results.find((x) => x.regionId === regionId);
    const name = (r?.matchedName ?? r?.bestCandidateName ?? '').trim();
    // 2026-09-18：低置信猜测也作名透传（`bestCandidateName`）⇒ 判据由「无名」改为「未达可信名
    // 门禁」（`matchedName` 为空即未达），只要低置信即上报猜测与置信度（禁静默；w2/w3 真帧校准
    // 距离分布以此为观测口径）。完全无猜测 = head_big 索引缺失等硬失败。
    if (r?.confidence != null && r.confidence < AVATAR_MATCH_MIN_CONFIDENCE) {
      diagLog(
        'auto',
        `头像低置信猜测：${regionId} 置信 ${r.confidence.toFixed(2)} < ${AVATAR_MATCH_MIN_CONFIDENCE}，猜测「${name || '(无)'}」（该槽 roster 记 ${name ? '猜测名' : '空'}）`,
      );
    }
    return name || null;
  };
  autoRosters = {
    my: Array.from({ length: 6 }, (_, i) => nameOf(`left_pet_${i + 1}_avatar`)),
    enemy: Array.from({ length: 6 }, (_, i) => nameOf(`right_pet_${i + 1}_avatar`)),
  };
  {
    const confOf = (regionId: string): number =>
      results.find((x) => x.regionId === regionId)?.confidence ?? 0;
    visionConf.my = Array.from({ length: 6 }, (_, i) => confOf(`left_pet_${i + 1}_avatar`));
    visionConf.enemy = Array.from({ length: 6 }, (_, i) => confOf(`right_pet_${i + 1}_avatar`));
  }
  // ADR-119 P0：段位/分数区域 OCR 原值落盘（对表语料；与手动链产出点各记一行）。
  noteRankOcr(results);
  const panelPayload: Record<string, unknown> = {
    ...buildResultPayload(results, headIndex, randomSlots),
    auto: true,
      // 协议阵容直显兜底（2026-09-21 用户口径：识别置信低时协议真值应能呈现）：
      // starter_lineup 已把我方 6 只注入接缝白名单——识别为空的槽位由消费端以协议名
      // 呈现（见 LineupPanel 对 slots 空名的协议回填），此处透传协议名单供其使用。
      // V42：敌我双侧（0x132c 全量 12 只，簇升序 = 槽序）——旧实现只传我方，敌方槽在
      // 大师以下（敌方画面不可见，CORR-RECOG-001）只能显示视觉错名。
    protocolMyNames: getProtocolLineupNames('my'),
    protocolEnemyNames: getProtocolLineupNames('enemy'),
  };
  const panelJson = JSON.stringify(panelPayload);
  setLastLineupPanelJson(panelJson);
  await showLineupPanel(panelJson);
  diagLog('auto', `首发面板推送（自动链路·只读）:槽位识别 ${results.length} 项`);
  // ADR-086 B3：首发面板弹出后自动接管读取弹窗配置（每会话一次；AD-5 提示契约在
  // runStarterConfigInspect 内——开始/完成 showBriefNote，禁止点「确认首发」，完成后
  // 留给玩家选首发；范围设置 readStarterInspectScope 两档，'random_only' 只走问号槽）。
  void maybeAutoStarterInspect(randomSlots.mySlots);
}

/** 自动接管读取守卫（每会话一次；失败只留痕不重试——重试会二次占用用户鼠标）。 */
let starterInspectAttempted = false;
async function maybeAutoStarterInspect(randomMySlots: boolean[]): Promise<void> {
  if (starterInspectAttempted) return;
  starterInspectAttempted = true;
  if (!isTauri()) return;
  const scope = readStarterInspectScope();
  const onlySlots = resolveAutoInspectSlots(scope, randomMySlots);
  if (onlySlots != null && onlySlots.length === 0) {
    diagLog('auto', '首发配置读取跳过（random_only 档但本局无问号槽）');
    return;
  }
  diagLog('auto', `首发配置自动接管开始（scope=${scope}，slots=${onlySlots ? onlySlots.map((s) => s + 1).join(',') || '无' : '全部6'}）`);
  try {
    await runStarterConfigInspect(false, onlySlots, true);
  } catch (e) {
    diagLog('auto', `首发配置自动接管失败（如实不重试）：${String(e)}`);
  }
}

/**
 * 单区域 OCR（绝对像素矩形 → `ocr_region` → 去空白文本）。
 * 区域缺失 / 无截图路径 / 零面积占位（已播种未标定）/ OCR 失败 → null。
 */
async function ocrRegionText(
  cap: WindowCapture,
  region: RegionDefinition | undefined,
): Promise<string | null> {
  if (!region || !cap.path) return null;
  if (region.ratio.width_ratio <= 0 || region.ratio.height_ratio <= 0) return null;
  try {
    const rect = regionAbsRect(region, cap.width, cap.height);
    const raw = await invoke<string>('ocr_region', {
      path: cap.path,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    });
    return parseOcrText(raw).trim() || null;
  } catch {
    return null;
  }
}

/**
 * 玩家名独立探针（fix-probe，2026-09-16）：**不依赖场景判分**，每轮先于场景分流补名。
 *
 * 结算胜负唯一判据 = `AssistantBattleSession.onResultScene` 的名字匹配（本游戏无平局，
 * draw 即判定失败）。此前名字只在 `detectScene` ④回退首发分支探针，首发帧被判成
 * battle / battle_result 时名字永不上会话 ⇒ 结算必判 draw。本探针使名字采集与场景判定解耦。
 *
 * 门禁：该侧名字已在会话中即跳过（省 OCR）；两侧齐备整链停探；尝试超上限停探（见
 * PLAYER_NAME_PROBE_MAX_ATTEMPTS）；结算/已结束后不再补名（名字必须在结算前采齐，
 * 结算帧同名区域非玩家名，采信会污染胜负匹配）。
 */
async function probePlayerNames(cap: WindowCapture, regions: RegionDefinition[]): Promise<void> {
  // 批2 玩家名双保险①：对局帧**禁采信**——战斗界面同名区域是别的 UI（实测读出纯数字
  // 「0」「74000000」覆盖首发真名「棒棒糖味猫猫」⇒ 结算必 draw）。名字须在首发阶段
  // 采齐；对局开始后只减不增（宁缺勿脏，L1-019）。
  if (session.phase === 'result' || session.phase === 'ended' || session.phase === 'battle') return;
  // 新对局重新武装：会话数据已复位（名字清空）但计数属上一局 ⇒ 不重置将永不再探、每局必判 draw。
  if (session.data.startedAt !== playerNameProbeSessionStart) {
    playerNameProbeSessionStart = session.data.startedAt;
    playerNameProbeAttempts = 0;
  }
  const needMy = session.data.myPlayerName === '';
  const needEnemy = session.data.enemyPlayerName === '';
  if (!needMy && !needEnemy) return;
  if (playerNameProbeAttempts >= PLAYER_NAME_PROBE_MAX_ATTEMPTS) return;
  playerNameProbeAttempts += 1;
  // 批2 玩家名双保险②：垃圾名拒收。v3 修正（2026-09-22 实机教训）：旧正则
  // `/^[\d\W_]+$/` 的 `\W` **匹配 CJK**（JS 的 \w 只含 ASCII）⇒ 所有中文真名被当垃圾
  // 拒收（实测「棒棒糖味猫猫」「野良友奈」全拒、垃圾「0*B」反而放行）。新口径：
  // 含 ≥1 个 CJK 字符，或含 ≥2 个任意文字字符（字母）；纯数字/标点/单字母组合全拒。
  const plausibleName = (raw: string): boolean => {
    const t = raw.trim();
    if (t.length === 0) return false;
    const cjk = t.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
    const letters = t.match(/\p{L}/gu)?.length ?? 0;
    return cjk >= 1 || letters >= 2;
  };
  const find = (id: string): RegionDefinition | undefined => regions.find((r) => r.id === id);
  const hits: string[] = [];
  if (needMy) {
    const name = await ocrRegionText(cap, find('left_player_name'));
    if (name && plausibleName(name)) {
      session.updateMyPlayerName(name);
      hits.push(`我方="${name}"`);
    } else if (name) {
      diagLog('auto', `玩家名探针拒收垃圾名（我方）："${name}"`);
    }
  }
  if (needEnemy) {
    const name = await ocrRegionText(cap, find('right_player_name'));
    if (name && plausibleName(name)) {
      session.updateEnemyPlayerName(name);
      hits.push(`敌方="${name}"`);
    } else if (name) {
      diagLog('auto', `玩家名探针拒收垃圾名（敌方）："${name}"`);
    }
  }
  if (hits.length > 0) {
    // 批4：缓存命中名（结算兜底——首发期采到但被场景重置冲掉时回填）。
    lastNameProbeHit = { my: session.data.myPlayerName, enemy: session.data.enemyPlayerName };
    diagLog('auto', `玩家名独立探针命中（不依赖场景判分）：${hits.join(' ')}`);
  } else if (playerNameProbeAttempts === PLAYER_NAME_PROBE_MAX_ATTEMPTS) {
    diagLog(
      'auto',
      `玩家名独立探针连续 ${PLAYER_NAME_PROBE_MAX_ATTEMPTS} 次未命中，停探（区域疑似未标定；新对局复位后重新武装）`,
    );
  }
}

/**
 * 首发帧排名 / 段位探针（**替代旧 `probeStarterScores`**）。
 *
 * 2026-11-04 用户口径（ADR-275）：
 * - 首发界面呈现的是**双方段位与排名**，**不包含分数**；
 * - 旧实现读 `left/right_player_rank`（标定名「玩家游戏内分数」）后 `session.updateMyScore`，
 *   把**排名**当**分数**写进会话，敌方排名还被写成敌方分数 ⇒ 口径与采集点矛盾
 *   （CORR-RECOG-028 已裁定「大师以上屏幕值 = 全服排名」）。
 *
 * 现口径：
 * - `left/right_player_rank` → **排名**（`myRankText/enemyRankText`，宽松档解析；
 *   该处显示形态待实拍定案，见 `rankVision.parseRankLoose`）；
 * - `left/right_player_rank_indicator` → **段位**（ADR-273 D5 整串闭集；未命中不写）；
 * - **颜色兜底**（ADR-279）：文本未命中时对指示器区域**取色判定**（`tierColor`）——
 *   徽章每赛季换皮但色相稳定，是敌方段位的唯一可用特征；判不出仍返回 null（不猜）。
 * - **禁止**产出任何分数（`scoreAllowedInDomain('lineup_both')===false`，写前硬闸）。
 * 分数唯一来源 = 局外 `lobby_score`（见 `probeLobbyRankVisionOnce`）。
 */
async function probeLineupRankVision(
  cap: WindowCapture,
  regions: RegionDefinition[],
  img?: HTMLImageElement | null,
): Promise<void> {
  const find = (id: string): RegionDefinition | undefined => regions.find((r) => r.id === id);
  /**
   * ADR-279：区域取色 → 段位档（徽章兜底）。
   *
   * 边界：区域面积 >400×400 直接跳过（那是"没标定好"或"整块 UI"，取色必然被背景污染）；
   * 判不出返回 null（不猜）。取色成本 = 一次 drawImage + 一次 getImageData（区域小，可忽略）。
   */
  const sampleTierByColor = (
    region: RegionDefinition | undefined,
  ): TierFamily | null => {
    if (!img || !region) return null;
    if (region.ratio.width_ratio <= 0 || region.ratio.height_ratio <= 0) return null;
    try {
      const rect = regionAbsRect(region, cap.width, cap.height);
      if (rect.width <= 0 || rect.height <= 0 || rect.width > 400 || rect.height > 400) return null;
      const canvas = document.createElement('canvas');
      canvas.width = rect.width;
      canvas.height = rect.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(img, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
      const data = ctx.getImageData(0, 0, rect.width, rect.height).data;
      const px: Array<[number, number, number]> = [];
      for (let i = 0; i + 3 < data.length; i += 4) px.push([data[i], data[i + 1], data[i + 2]]);
      return classifyTierHsv(dominantHsv(px), { source: 'badge' });
    } catch {
      return null; // canvas 不可用 / 跨域污染 ⇒ 不猜
    }
  };
  const readOf = async (id: string): Promise<string> => {
    try {
      return (await ocrRegionText(cap, find(id))) ?? '';
    } catch {
      return '';
    }
  };
  const [myRankRaw, enemyRankRaw, myTierRaw, enemyTierRaw] = await Promise.all([
    readOf(LINEUP_MY_RANK_REGION),
    readOf(LINEUP_ENEMY_RANK_REGION),
    readOf(LINEUP_MY_TIER_REGION),
    readOf(LINEUP_ENEMY_TIER_REGION),
  ]);
  const myRank = parseRankLoose(myRankRaw);
  const enemyRank = parseRankLoose(enemyRankRaw);
  // 段位：**只认整串闭集**（ADR-273 D5）。未命中一律不写上报面——首发界面之外
  // （设置页/结算页）同一坐标是别的 UI，把原文直填会把乱码当段位（L1-019 不猜）。
  // 原文仍进诊断日志，便于「新赛季档位名变了」的取证。
  let myTier = parseTierText(myTierRaw);
  let enemyTier = parseTierText(enemyTierRaw);
  // ADR-279：文本失败 ⇒ **徽章取色兜底**（每赛季换皮但色相稳定；敌方段位只有徽章可读）。
  // 仅在本帧有解码图时做（`recognizeLineupFrame` 传 img；5s 局外探针不重抓大图）。
  let myTierFromColor = false;
  let enemyTierFromColor = false;
  if (img) {
    if (!myTier) {
      const c = sampleTierByColor(find(LINEUP_MY_TIER_REGION));
      if (c) {
        myTier = { family: c, subLevel: null, canonical: `${c}决斗家` };
        myTierFromColor = true;
      }
    }
    if (!enemyTier) {
      const c = sampleTierByColor(find(LINEUP_ENEMY_TIER_REGION));
      if (c) {
        enemyTier = { family: c, subLevel: null, canonical: `${c}决斗家` };
        enemyTierFromColor = true;
      }
    }
  }
  const myRankText = myRank ? String(myRank.rank) : '';
  const enemyRankText = enemyRank ? String(enemyRank.rank) : '';

  if (myRankText || enemyRankText || myTier || enemyTier) {
    latestRankVision = {
      ...(latestRankVision ?? { source: 'vision' as const }),
      source: 'vision',
      domain: 'lineup_both',
      ...(myRankText ? { myRankText } : {}),
      ...(enemyRankText ? { enemyRankText } : {}),
      ...(myTier ? { myIndicatorText: myTier.canonical } : {}),
      ...(enemyTier ? { enemyIndicatorText: enemyTier.canonical } : {}),
      // ADR-279：标注该段位是「OCR 文本」还是「徽章取色」（颜色判定只有档位、无小段）。
      ...(myTier ? { myTierSource: myTierFromColor ? 'lineup_badge' : 'lineup_text' } : {}),
      ...(enemyTier ? { enemyTierSource: enemyTierFromColor ? 'lineup_badge' : 'lineup_text' } : {}),
      // 名次带随行（ADR-273 D2：名次带是可比的位置标签；裸排名跨期无效）。
      ...(rankBandOf(myRank) ? { myRankBand: rankBandOf(myRank)! } : {}),
      ...(rankBandOf(enemyRank) ? { enemyRankBand: rankBandOf(enemyRank)! } : {}),
      ...(myRank?.capped || enemyRank?.capped ? { rankCapped: true } : {}),
    };
    diagLog(
      'auto',
      `首发排名/段位探针：我方 排名=${myRankText || '-'}${myRank?.capped ? '+' : ''}`
        + ` 段位=${myTier?.canonical ?? '-'}${myTierFromColor ? '(色)' : ''}`
        + `｜敌方 排名=${enemyRankText || '-'}${enemyRank?.capped ? '+' : ''}`
        + ` 段位=${enemyTier?.canonical ?? '-'}${enemyTierFromColor ? '(色)' : ''}`
        + `（原文 我=${myRankRaw || '-'}/${myTierRaw || '-'} 敌=${enemyRankRaw || '-'}/${enemyTierRaw || '-'}；`
        + '首发不含分数，分数只取局外）',
    );
  } else {
    console.info(
      '[auto] 首发排名/段位探针：未命中（候选 left/right_player_rank + left/right_player_rank_indicator）——疑似未标定，排名不上会话',
    );
  }
}

// ── 局外（大厅/排队/领奖）排名·分数通道 ────────────────────────────────
/**
 * 2026-11-04 新增：局外三值（段位名 / 全服排名 / 分数）探针。
 *
 * 为什么独立于主轮询：局外界面**几乎完全静止**，主轮询的 dHash 哨兵会判「画面无变化」
 * 提前 return（`runPollCycle` 哨兵段），永远跑不到场景分流 ⇒ 三大厅区域全史零消费。
 * 故走独立低频定时器，只做 3 次区域 OCR（无全帧解码），代价可忽略。
 *
 * 判据（不依赖场景检测）：
 * - 段位名必须落闭集（`parseTierName`）**或** 分数/排名读到合法数字 —— 二者任一；
 * - 战斗/结算期**整段跳过**（`session.phase === 'battle'|'result'`），防战斗 UI 误读；
 * - 三值逐字段非空覆盖（某帧只读到分数，不得清空段位）。
 */
let lobbyRankTimer: ReturnType<typeof setInterval> | null = null;
/** 赛后加速探针定时器（1s × 20；ADR-273 D7「结算后立即探」）。 */
let settleLobbyProbeTimer: ReturnType<typeof setInterval> | null = null;
let lobbyProbeInFlight = false;
/** 探针触发原因（诊断：`timer` / `settle` / `scene`）——ADR-273 D7 要求三路触发可区分。 */
let lobbyProbeReason: 'timer' | 'settle' | 'scene' = 'timer';

/** 局外探针间隔（**兜底档**：ADR-273 D7 要求结算后立即探 + 局外命中立即补，定时器只兜底）。 */
const LOBBY_RANK_PROBE_INTERVAL_MS = 5_000;

/** 按规范 id（含历史别名）读一个区域文本；区域缺席返回 ''。 */
function makeRegionReader(
  cap: WindowCapture,
  regions: RegionDefinition[],
): (canonicalId: string) => Promise<string> {
  return async (canonicalId: string): Promise<string> => {
    for (const id of regionIdCandidates(canonicalId)) {
      const region = regions.find((r) => r.id === id);
      if (!region) continue;
      try {
        // eslint-disable-next-line no-await-in-loop
        const hit = await ocrRegionText(cap, region);
        if (hit) return hit;
      } catch {
        /* 该 id 读失败 → 试下一个别名 */
      }
    }
    return '';
  };
}

/** 当日日期键（`YYYY-MM-DD`，本地时区）——`seasonDayIndex` 的日历日差基准。 */
function dayKeyOf(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 两个日期键之间的日历日差（向上取整到天；解析失败 = null）。 */
function dayIndexOf(firstSeen: string, now: Date): number | null {
  const a = Date.parse(`${firstSeen}T00:00:00`);
  const b = Date.parse(`${dayKeyOf(now)}T00:00:00`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/**
 * 局外观测持久化（ADR-273 D7「账号级读数…超 TTL（初版 7 天）标 stale，不参与统计」）。
 *
 * 为什么必须落盘：段位/胜点是账号属性、跨局稳定，但进程重启后内存清空 ⇒ 下次启动到
 * 「首次读到局外」之前，首局上报缺 tier/score（实机表现为 rankVision 只有排名没有段位）。
 *
 * 失效规则（读回时校验，任一不满足即丢弃）：
 * - `observedAt` 超过 [`LOBBY_OBS_TTL_MS`]（7 天）⇒ stale；
 * - 赛季号与当前读到的不一致 ⇒ 跨赛季失效（`probeLobbyRankVisionOnce` 覆盖写入）。
 */
const LOBBY_OBS_STORAGE_KEY = 'loy.assistant.lobbyObservation.v1';
const LOBBY_OBS_TTL_MS = 7 * 24 * 3600 * 1000;

/** 从 localStorage 读回上次局外观测（幂等；仅进程启动/首次探针时调用）。 */
function loadLobbyObservationFromStorage(): void {
  if (lobbyObservation) return;
  try {
    const raw = localStorage.getItem(LOBBY_OBS_STORAGE_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw) as Partial<LobbyRankObservation>;
    if (!obj || typeof obj.observedAt !== 'string') return;
    const at = Date.parse(obj.observedAt);
    if (!Number.isFinite(at) || Date.now() - at > LOBBY_OBS_TTL_MS) {
      localStorage.removeItem(LOBBY_OBS_STORAGE_KEY);
      return;
    }
    // 只接受完整形状（字段级校验；不做补全/猜测）。
    if (typeof obj.tierFamily !== 'string' && obj.winPoints == null && obj.ladderRank == null) return;
    lobbyObservation = obj as LobbyRankObservation;
    diagLog(
      'auto',
      `局外观测已从本地恢复：${obj.seasonLabel ?? '-'} · ${obj.tierFamily ?? '-'}`
        + ` 胜点=${obj.winPoints ?? 'null'} 名次带=${obj.rankBand ?? 'null'}`
        + `（观测于 ${obj.observedAt}，TTL 7 天；读到新值即覆盖）`,
    );
  } catch {
    /* 存储不可用/JSON 损坏 ⇒ 静默（下次局外帧重新读屏幕） */
  }
}

/** 写回局外观测（best-effort；失败仅影响重启后的首局上报）。 */
function saveLobbyObservationToStorage(obs: LobbyRankObservation): void {
  try {
    localStorage.setItem(LOBBY_OBS_STORAGE_KEY, JSON.stringify(obs));
  } catch {
    /* 配额/隐私模式 ⇒ 静默 */
  }
}

/**
 * 局外（大厅/排队/领奖）观测探针 —— ADR-273 D7 采集口径。
 *
 * 三路触发（**优先级递减**）：
 * 1. `settle`：结算（`0x132c`）后立即探一次（赛后值）；
 * 2. `scene`：主轮询检测到局外 OCR 命中时立即补一次（进入局外的首个稳定帧）；
 * 3. `timer`：5s 兜底（局外画面静止，主轮询 dHash 会跳帧）。
 *
 * 解析链（ADR-273）：赛季 → 段位（大师区 / 低段区）→ 分支（低段不读排名/胜点）→
 * 多帧一致投票（单帧不落库）→ `LobbyRankObservation`（D6 契约）。
 *
 * 门禁：`inBattle || phase∈{battle,result}` 整段跳过（局外区域在战斗界面坐标上是别的 UI）。
 */
async function probeLobbyRankVisionOnce(reason?: 'timer' | 'settle' | 'scene'): Promise<void> {
  if (!running || lobbyProbeInFlight) return;
  if (session.inBattle || session.phase === 'battle' || session.phase === 'result') return;
  loadLobbyObservationFromStorage();
  if (reason) lobbyProbeReason = reason;
  lobbyProbeInFlight = true;
  try {
    const cap = await captureTargetWindow(getTargetProcessName(), { includeDataUrl: false });
    const regions = await ensureRegions(cap.width, cap.height);
    const readOf = makeRegionReader(cap, regions);
    const [tierMasterRaw, tierLowRaw, rankRaw, scoreRaw, seasonRaw] = await Promise.all([
      readOf(LOBBY_TIER_REGION),
      readOf(LOBBY_TIER_LOW_REGION),
      readOf(LOBBY_RANK_REGION),
      readOf(LOBBY_SCORE_REGION),
      readOf(LOBBY_SEASON_REGION),
    ]);
    const parsed = parseLobbyFrame({
      tierMaster: tierMasterRaw,
      tierLow: tierLowRaw,
      rank: rankRaw,
      score: scoreRaw,
      season: seasonRaw,
    });
    const hasSignal =
      parsed.tier !== null
      || parsed.season !== null
      || parsed.rank !== null
      || parsed.score !== null;
    if (!hasSignal) {
      // 不在局外界面 ⇒ 交给首发帧通道（同一 cap 复用，避免二次抓帧）。
      // 首发界面同样静止，主轮询会被哨兵跳帧，故排名/段位必须在这里补读。
      await probeLineupRankVision(cap, regions);
      return;
    }

    // ── 多帧一致（ADR-273 D7：连续 2 帧同值 或 3 帧中 2 帧同值才提交）──
    // 投票键用**规范值**（段位 canonical / 排名 rank#capped / 胜点数值 / 赛季号），
    // 原始 OCR 噪声不参与比较。
    const seasonVote = lobbySeasonVote.note(parsed.season?.seasonNo);
    const tierVote = lobbyTierVote.note(parsed.tier?.canonical);
    const rankVote = lobbyRankVote.note(
      parsed.rank ? `${parsed.rank.rank}${parsed.rank.capped ? '+' : ''}` : null,
    );
    const scoreVote = lobbyScoreVote.note(parsed.score);

    // 已提交值（无新提交则沿用上一次的稳定值；字段各自独立）。
    const confirmedTier: TierReading | null = tierVote.committed
      ? (parsed.tier as TierReading)
      : (lobbyObservation
        ? {
            family: lobbyObservation.tierFamily as TierReading['family'],
            subLevel: lobbyObservation.tierSubLevel,
            canonical: lobbyObservation.tierFamily
              ? `${lobbyObservation.tierFamily}决斗家${lobbyObservation.tierSubLevel ? ['', 'Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ'][lobbyObservation.tierSubLevel] : ''}`
              : '',
          }
        : null);
    // 段位未知时不要伪造（canonical 空 = 无）。
    const tierForObs = confirmedTier && confirmedTier.canonical ? confirmedTier : null;

    const confirmedRank: RankReading | null = rankVote.committed && parsed.rank
      ? parsed.rank
      : (lobbyObservation?.ladderRank != null
        ? { rank: lobbyObservation.ladderRank, capped: lobbyObservation.rankCapped }
        : null);
    const confirmedScore: number | null = scoreVote.committed && parsed.score != null
      ? parsed.score
      : (lobbyObservation?.winPoints ?? null);

    // 首次读到该赛季 ⇒ 记 `seasonDayIndex=0` 的锚（`seasonDaySource='first_seen'`）。
    const seasonNo = seasonVote.committed ? parsed.season?.seasonNo : lobbyObservation?.seasonNo;
    if (seasonNo != null) {
      if (!lobbySeasonFirstSeen || lobbySeasonFirstSeen.seasonNo !== seasonNo) {
        lobbySeasonFirstSeen = { seasonNo, dateKey: dayKeyOf(new Date()) };
      }
    }
    const seasonDayIndex = lobbySeasonFirstSeen && seasonNo != null
      ? dayIndexOf(lobbySeasonFirstSeen.dateKey, new Date())
      : null;

    const observation = buildLobbyObservation({
      parsed: { ...parsed, season: seasonNo != null ? { seasonNo, seasonLabel: `S${seasonNo}` } : null },
      confirmedTier: tierForObs,
      confirmedRank,
      confirmedScore,
      seasonDayIndex,
      observedAt: new Date().toISOString(),
      observedPhase: 'idle',
    });
    const sig = [
      observation.seasonLabel ?? '-',
      observation.tierFamily ?? '-',
      observation.tierSubLevel ?? '-',
      observation.winPoints ?? '-',
      observation.ladderRank ?? '-',
      observation.rankBand ?? '-',
    ].join('|');
    lobbyObservation = observation;
    // 账号级读数落盘（ADR-273 D7：重启后免重读，7 天 TTL + 赛季变化失效）。
    saveLobbyObservationToStorage(observation);

    // 会话分数 = **局外分数**（语义终于与字段名一致；只在投票通过时写，单帧噪声不入会话）。
    // ADR-275 D2 硬闸显式断言：分数只允许 lobby 域产出（首发域恒 false，防未来改动绕过）。
    if (scoreAllowedInDomain('lobby_self') && scoreVote.committed && observation.winPoints != null) {
      session.updateMyScore(String(observation.winPoints));
    }
    // 上报面（账号级；domain=lobby_self）
    latestRankVision = {
      ...(latestRankVision ?? { source: 'vision' as const }),
      source: 'vision',
      domain: 'lobby_self',
      ...(observation.tierFamily ? { myTierText: formatTierOf(observation) } : {}),
      ...(observation.winPoints != null ? { myScoreText: String(observation.winPoints) } : {}),
      ...(observation.seasonLabel ? { seasonLabel: observation.seasonLabel } : {}),
      ...(observation.seasonNo != null ? { seasonNo: observation.seasonNo } : {}),
      ...(observation.seasonDayIndex != null ? { seasonDayIndex: observation.seasonDayIndex } : {}),
      ...(observation.tierFamily ? { tierFamily: observation.tierFamily } : {}),
      ...(observation.tierSubLevel != null ? { tierSubLevel: observation.tierSubLevel } : {}),
      ...(observation.ladderRank != null ? { lobbyRank: observation.ladderRank } : {}),
      ...(observation.rankBand ? { rankBand: observation.rankBand } : {}),
      ...(observation.rankCapped ? { rankCapped: true } : {}),
      ...(observation.winPointsFloor ? { winPointsFloor: true } : {}),
      masterPoolSize: null,
      percentile: null,
      layoutVariant: observation.layoutVariant,
      probeReason: lobbyProbeReason,
    };
    if (sig !== lobbyObservationSig) {
      lobbyObservationSig = sig;
      diagLog(
        'auto',
        `局外观测（${lobbyProbeReason}）：${formatPositionLabelLite(observation)} 胜点=${observation.winPoints ?? 'null'}`
          + `${observation.winPointsFloor ? '（0 下限）' : ''} 名次带=${observation.rankBand ?? 'null'}`
          + ` 布局=${observation.layoutVariant}`
          + `（原文 段位=${tierMasterRaw || tierLowRaw || '-'} 排名=${rankRaw || '-'} 胜点=${scoreRaw || '-'} 赛季=${seasonRaw || '-'}）`,
      );
    }
  } catch {
    // 抓帧/区域缺失/OCR 失败：静默（下一轮再试；局外通道不参与对局推进）。
  } finally {
    lobbyProbeInFlight = false;
  }
}

/** 段位展示串（`初级决斗家Ⅱ` / `大师决斗家`）。 */
function formatTierOf(obs: LobbyRankObservation): string {
  if (!obs.tierFamily) return '';
  const sub = obs.tierSubLevel ? ['', 'Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ'][obs.tierSubLevel] : '';
  return `${obs.tierFamily}决斗家${sub}`;
}

/** 日志精简版位置串（`S4 · 大师 · top500` / `S4 · 初级决斗家Ⅱ`）。 */
function formatPositionLabelLite(obs: LobbyRankObservation): string {
  const tier = formatTierOf(obs) || '段位未知';
  const band = obs.rankBand ? ` · ${obs.rankBand}` : '';
  return `${obs.seasonLabel ?? '-'} · ${tier}${obs.tierFamily === '大师' ? band : ''}`;
}

/** 启动局外通道（幂等；随主循环启停）。 */
function startLobbyRankProbe(): void {
  if (lobbyRankTimer !== null) return;
  lobbyRankTimer = setInterval(() => {
    void probeLobbyRankVisionOnce('timer');
  }, LOBBY_RANK_PROBE_INTERVAL_MS);
}

function stopLobbyRankProbe(): void {
  if (lobbyRankTimer === null && settleLobbyProbeTimer === null) return;
  if (lobbyRankTimer !== null) {
    clearInterval(lobbyRankTimer);
    lobbyRankTimer = null;
  }
  // 赛后加速探针同停（否则停止后仍每秒抓帧，违反「对局外不得继续抓帧」纪律）。
  if (settleLobbyProbeTimer !== null) {
    clearInterval(settleLobbyProbeTimer);
    settleLobbyProbeTimer = null;
  }
}

/** 赛后局外加速探针（1s × 20；ADR-273 D7「结算后立即探」）。 */
/** 结算后触发一次加速探查（幂等；20 次后自停，避免长期 1s 抓帧）。 */
function schedulePostSettleLobbyProbe(): void {
  if (settleLobbyProbeTimer !== null) return;
  let ticks = 0;
  settleLobbyProbeTimer = setInterval(() => {
    ticks += 1;
    void probeLobbyRankVisionOnce('settle');
    if (ticks >= 20) {
      if (settleLobbyProbeTimer !== null) clearInterval(settleLobbyProbeTimer);
      settleLobbyProbeTimer = null;
    }
  }, 1_000);
}

/**
 * ADR-132 P0-③（2026-10-16，F-97「校准链全史 0 触发」根因修）/ ADR-452 S1：
 * 战场识别的名单入参 = **协议名单**（槽位对齐 6 长数组，空槽 null 不压缩）。
 *
 * 旧实现用 `autoRosters`（视觉首发）补空槽；ADR-452 S1 起视觉零权级（L1-020），
 * 协议缺席 = null（不猜），校准等协议到达再触发。名字匹配侧仍经别名归一
 * （`resolvePetNameForMatch`——昵称 → 物种名，注册于本模块模块态）。
 */
function fieldRosterNames(side: 'my' | 'enemy'): Array<string | null> {
  // ADR-452 S1（L1-020）：名单入参只吃协议名；视觉不再补空槽（协议缺席 = null 不猜）。
  const proto = getProtocolLineupNames(side);
  return Array.from({ length: 6 }, (_, i) => proto[i]?.trim() || null);
}

/** 战场帧：战场识别 → 横幅驱动 + 引擎推进（9A-4）→ 推镜像 + HP 纠偏。 */
async function recognizeBattleFrame(
  cap: WindowCapture,
  img: HTMLImageElement,
  regions: RegionDefinition[],
  scene: BattleFieldScene,
): Promise<void> {
  // 批2 v2 收尾闸门：停止后（in-flight 识别链晚于 stop 完成）禁一切推送——
  // 实机「浮窗隐藏后又出现过一会儿又出现」即 in-flight 链在 stop 后 push
  // （Rust 侧推送是 emit+show 一体，推到即拉起浮窗）。
  // 2026-12-25 实机定因（结算后主窗渲染进程 1.75GB+ / 单核 ~50% / 搜索 sims 持续涨）：
  // 一条耗时 12.1s 的在途识别链在结算边界**之后**才完成——入口 `running` 守卫在
  // 结算中段仍为 true，且跨过边界后无复查 ⇒ 在途链继续走 `ensureEngineSession`，
  // 用结算保留的协议名单 + 自动代入队重新播种 turn=1 幻影会话 → `adopt` 开新决策点
  // → 零预算军师 Worker 永不停机（此后无新协议帧来关闭决策点）。守卫 = 显示会话
  // （结算/停止/新局边界立即 close 且纪元自增）+ running，每次长 await 后复查。
  const boundarySnapshotAtEntry = getDisplaySessionSnapshot();
  if (!running || !boundarySnapshotAtEntry.open) return;
  const boundaryStillAlive = (): boolean => {
    if (!running) return false;
    const now = getDisplaySessionSnapshot();
    return now.open && now.epoch === boundarySnapshotAtEntry.epoch;
  };
  // V51（CORR-RECOG-011 阶段口径）：战斗卡可见性不依赖视觉识别成败——引擎镜像未流动时
  // 先推协议专用卡（名单/回合/动作真值；内部签名去重 + lastSnapshot 让位）。用户 7 症状
  // 之 3「半天不出战斗浮窗」：旧链视觉识别失败 ⇒ 本帧不推卡 ⇒ 卡整局缺席。
  pushProtocolOnlyBattleState('战场帧·引擎未接管');
  // 批2 v3 对局心跳（30s 一行）：回合三方对照（引擎/协议/展示层）+ 引擎态 + 横幅累计。
  battleFramesTotal += 1;
  if (Date.now() - heartbeatLastMs >= HEARTBEAT_INTERVAL_MS) {
    heartbeatLastMs = Date.now();
    const protoTurnNow = getProtocolSnapshot().turnHint;
    const engineDriven = engineActive && !engineMisaligned;
    diagLog(
      'auto',
      `[stat] 心跳：引擎turn=${engineDriven ? (engineSnapshot?.turn ?? mirrorTurn) : mirrorTurn} 协议turn=${protoTurnNow ?? '-'} 引擎=${engineMisaligned ? '降级' : engineActive ? 'on' : 'off'} 横幅累计=${bannerEventsTotal} 战场帧=${battleFramesTotal}`,
    );
  }
  // 2026-10-13 用户口径「首发面板我还没改完就自动进入对局了——不要自动进入对局
  //（但是对局正常记录）」：战场帧**不再自动关首发面板**（旧「战场链不占首发面板」
  // 每帧 hideLineupPanel 顶掉用户编辑中面板）。面板由用户手动关闭；对局记录照常
  //（识别/协议/引擎链均不依赖面板开合）。边界收尾（新局/结算/停止）仍统一隐藏。
  // await hideLineupPanel();
  // 批1 · L-15：记录战斗场景并确保横幅高频监听通道在跑（幂等；deps 每帧刷新引用）。
  lastBattleScene = scene;
  // FB-56/57：战斗视觉帧到达 = 视觉判对局中——盖通道健康度时间戳（内含 30s 节流的
  // Rust 零包计数轮询；适配器零包持续 ⇒ 浮窗「对账」chip 诚实降级，见 captureHealth 模块头）。
  noteVisionBattleFrame();
  ensureBannerWatch();
  const headIndex = await ensureHeadIndex();
  const { outcome, sourceHash } = await recognizeBattleField({
    imageEl: img,
    natW: cap.width,
    natH: cap.height,
    screenshotPath: cap.path || null,
    regions: regions.filter((r) => r.scene === scene),
    scene,
    headIndex,
    // ADR-132 P0-③：名单 = 视觉 ∪ 协议、槽位对齐（见 fieldRosterNames 注释）
    myRosterNames: fieldRosterNames('my'),
    enemyRosterNames: fieldRosterNames('enemy'),
    lastSourceHash: lastBattleHash,
    // E-20：本局协议真值白名单（空 = 全量匹配；未接协议时恒为空 → 行为 = 现状）。
    whitelist: getRecognitionWhitelist(),
  });
  // 长 await 后复查边界：识别期间若已结算/停止/新局，本帧是上一局残影 ⇒ 整帧丢弃
  // （不得用结算保留名单重新播种，2026-12-25 幻影 Worker 定因链第一环）。
  if (!boundaryStillAlive()) {
    diagLog('auto', '战场识别跨过会话边界（结算/停止/新局）⇒ 丢弃本帧（防结算后幻影播种）');
    return;
  }
  if (outcome.kind !== 'success') {
    // 症状 C 埋点（2026-09-18 用户实跑「进入战斗后不弹战斗浮窗」）：旧实现此分支静默早退，
    // 无法区分「战场识别未成功」与「浮窗推送链断裂」。此后每帧未成功均留痕。
    diagLog('auto', `战场帧识别未成功 kind=${outcome.kind} scene=${scene} → 本帧不推战斗卡`);
    return;
  }
  lastBattleHash = sourceHash;
  const field: BattleFieldRecognitionResult = outcome.result;

  // ADR-098 视觉识别流：本帧视觉原始值 + 协议同刻快照 + 三档 diff 落盘（在任何仲裁
  // 消费前采集——记录的是「视觉本来识别出了什么」；对账窗/离线对表语料的数据源）。
  noteVisionField(field);
  for (const e of field.bannerEvents) {
    noteBannerOcr(e.raw, e.type, e.type === 'unknown' && e.droppedAsNoise ? 'noise-dropped' : 'gate-pass', 'poller');
  }

  // 横幅事件 → 回合缓冲（ meaningful 过滤与扫描页同口径）。
  const driver = ensureBannerDriver();
  const meaningful = field.bannerEvents.filter(
    (e) => (e.type !== 'unknown' || !e.droppedAsNoise) && dedupeBannerEvent(e) && isWellFormedBannerEvent(e),
  );
  bannerEventsTotal += meaningful.length;
  // F-43① 协议×视觉仲裁喂料：横幅「使出了X」文本进真值层（视觉 OCR 无误时为真值——
  // 用户口径 2026-10-07；与协议 id 映射名冲突时以横幅名显示）。
  // ADR-276 D1：同时传 `skillName`（解析器已过 ADR-099 闭集对齐），否则仲裁层只能拿 raw
  // 残串做后缀匹配（`会13飞` 不以 `试飞` 结尾 ⇒ 必然失配）。
  for (const e of meaningful) {
    if (typeof e.raw === 'string' && e.raw.includes('使出了')) {
      // ADR-276 T3：侧别随行（横幅区域决定），仲裁按侧取证据。
      noteBannerCastText(e.raw, e.type === 'use_skill' ? e.skillName : null, e.side);
    }
  }
  pendingTurnEvents.push(...meaningful.map((e) => e.raw));

  // 引擎会话（一场对局一次播种；9A-4）。
  await ensureEngineSession(field);
  // 播种本身可能跨过边界（wasm/图鉴异步）——之后的一切状态写入同属上一局残影，一律丢弃。
  if (!boundaryStillAlive()) {
    diagLog('auto', '引擎播种期间跨过会话边界（结算/停止/新局）⇒ 中止本帧后续同步');
    return;
  }
  // 带入纠错（每帧轻查：OCR 场上名 vs 引擎当前，不符即 G4 upsert 换真身）。
  await reconcileMySideWithVision(field);
  // 批2 v2 视觉技能回写：我方技能栏全程可见 ⇒ 引擎出战槽技能以识别为准（用户口径）。
  await syncMyActiveSkillsFromVision(field);
  // 批4 敌方揭示：大师段敌方协议只见 1 只 ⇒ 其余槽整局「未知精灵」占位（只会撞击），
  // 军师全程跟假想敌打（实机「胜率100%保持压制」×N 的直接根因）。战场上 OCR 到
  // 敌方真名即按图鉴常见配置换真身（引擎现成 G4 upsert；配置近似属 L1-019 登记债）。
  await revealEnemyFromVision(field);
  // F-40（2026-10-07）：协议名单强制执行——敌侧幻影/占位槽按协议确证名单换真身，
  // 军师敌方预测（敌方 MCTS 换人目标采样）从此收敛在名单 6 只内。
  await enforceProtocolEnemyRoster();
  // F-46⑥：敌方观测技能回写——协议施放判敌方的在册技能替换敌宠兜底技槽。
  await syncEnemyObservedSkills();

  // 横幅驱动推进（引擎会话活跃 → battleStepBoth 真实推进；否则展示层 turn 计数回落，
  // mirrorTurn 自增在 advanceEngineTurn 回落分支内）。
  // 2026-10-20（F-171 实机 R1：引擎 2→3，多走一回合）：协议收束驱动已绑定时**横幅推进一律让位**，
  // 否则横幅先步进 + 收束再步进 = 引擎永久超前协议一回合（预估/军师/回合号全错位）。
  let advance: BannerAdvanceResult = protocolCloseDriverBound
    ? { status: 'waiting', reason: '数据驱动已绑定（横幅推进让位）' }
    : driver.consumeFrame(meaningful, meaningful.length === 0);
  // ADR-132 P1（2026-10-16）：**协议回合边界 = 漏帧保底**——协议 turn 领先引擎时（收束驱动
  // 未覆盖到的漏帧段）直连保底步进（不再走横幅驱动——协议链在场时横幅已让位，走驱动会空转）。
  // 补齐后强制覆写校准（flush）保证错不累积；≤5/帧防一口气冲过头（连续落后由后续帧续补）。
  {
    const protoTurn = getProtocolSnapshot().turnHint;
    const curTurn = engineActive && !engineMisaligned ? (engineSnapshot?.turn ?? mirrorTurn) : mirrorTurn;
    // 2026-10-20（F-155 源头）：收束驱动已绑定 ⇒ 禁止「提示领先就占位追赶」（见上方注释）。
    if (protocolCloseDriverBound && engineActive && protoTurn != null && protoTurn > curTurn && !placeholderCatchupYieldLogged) {
      placeholderCatchupYieldLogged = true;
      diagLog(
        'auto',
        `占位追赶让位协议收束驱动（0x131a turn=${protoTurn} 引擎=${curTurn}）：等真实动作收束再步进（F-155）`,
      );
    }
    if (!protocolCloseDriverBound && engineActive && protoTurn != null && protoTurn > curTurn) {
      let caught = 0;
      for (let i = 0; i < PROTOCOL_CATCHUP_MAX_PER_FRAME && engineSnapshot && (engineSnapshot.turn ?? 0) < protoTurn; i += 1) {
        if (!stepEngineBoth({ type: 'resonance_only' }, { type: 'resonance_only' })) break;
        caught += 1;
      }
      if (caught > 0) {
        diagLog(
          'auto',
          `协议漏帧保底（ADR-132 P1）：0x131a turn=${protoTurn} 领先引擎 → 保底推进 ${caught} 回合 + 强制覆写校准`,
        );
        logRoundBoundaryFingerprint(engineSnapshot?.turn ?? protoTurn);
        flushEngineTruthNow();
        advance = { status: 'advanced', placeholder: true };
      }
    }
  }
  if (advance.status === 'advanced') {
    // 引擎推进留痕（2026-09-21 实机「回合数只记到 2」）：横幅事件条数 + 推进结论一并落盘，
    // 便于区分「横幅解析无事件」与「事件有但驱动不推进」。
    commitTurnAdvance(
      meaningful.map((e) => e.raw),
      field,
      '主轮询',
    );
  }

  // 首发首帧校准（ADR-032 S2b：实际首发以场上头像识别为准，对齐 Android
  // MainActivity.calibrateStartersWithRecognition:2420-2441）。
  await calibrateStartersWithRecognition(field);

  // 横幅帧**不再隐窗**（2026-09-21 用户口径，覆盖 2026-09-18 的「对齐 Android 当帧门控」实现）：
  // Android 在横幅动画期 `hideBattleOverlay` 不推浮窗，桌面此前照搬 ⇒ 用户实际体验是「打起来浮窗
  // 一直在闪/消失」。现行口径 = **横幅帧照常推镜像**（引擎推进/会话记录本就在上方已完成，推送不
  // 影响推进正确性），仅在日志留痕以便回溯帧密度。
  if (field.isBannerFrame) {
    diagLog('auto', `横幅帧照常推战斗卡（2026-09-21 用户口径：不隐窗）`);
  }

  // ── 线 B1 / B1-2 可见性闸门（E-19 本体）：真值派生显示值的**唯一落板入口**（D-07「禁止旁路」）──
  // §4.7：真值派生的面板显示值（槽位名 / 敌方配置 / 回合号）落面板前，必须已检出对应**视觉可见信号**；
  // 判据不满足 ⇒ 真值缓存不显示（**不丢弃**），可见信号到达后按序（FIFO）补落板。
  // §8.3-4：**视觉识别自身结果不受闸门约束** —— 下方推镜像为视觉源，恒放行、不经判据拦截。
  // 快照 = §8.3-6 单一纯谓词入参（后续收紧口径只改 assistantTruthGate 内谓词一处，本处不动）：
  const truthGateSnap: TruthVisibilitySnapshot = {
    isBannerFrame: field.isBannerFrame, // 横幅帧已于上方隐窗 return ⇒ 此处恒 false
    frameIsStatic: false, // 本帧已过 runPollCycle dHash 哨兵（静态帧在哨兵处即 return，不进本函数）
    sceneStableBattle: true, // 本函数仅在战斗场景分流时进入（recognizeFrame 按 det.scene 分流）
  };
  // 本批（2026-09-19 用户裁定 A「机制+兜底」）：B2 未落地 ⇒ 无真值直显路径 ⇒ 队列恒空、判据按构造成立
  // ⇒ **行为 = 现状**。消费端落地前只观测不抽取（取出即视为已落板，禁止丢弃 —— §8.3-3）。
  if (pendingTruthCount() > 0 && shouldReleaseTruthToPanel(truthGateSnap)) {
    diagLog('auto', `可见性闸门已放行：待落板真值 n=${pendingTruthCount()}（消费端待落地，缓存不丢弃）`);
  }

  // 推镜像：引擎会话活跃时由引擎 DTO 主导（battleStepBoth/battleStart 内部已推），
  // 识别 HP 经 fixHp 通道纠偏（人工纠偏通道复用，识别值即真值）；错位降级/无引擎会话
  // 推 flat 识别镜像（诚实呈现识别值，对齐 Android 降级态展示层语义）。
  if (engineActive && !engineMisaligned) {
    applyEngineHpSync(field);
  } else {
    // 症状 C 埋点（2026-09-18）：旧实现推送异常会向上冒泡并被 runPollCycle 吞掉，
    // 观感即「战斗浮窗不弹且无任何线索」，故此处单独捕获 + 留痕。
    try {
      // V60（F-31）：首发阶段（0x3bc 已到、确认首发/首回合未到）战斗卡关门——
      // flat 镜像不得用新局缓存 + 上局回合拼卡（实锤「T17 回合16」残留）。
      if (!battleGateOpen) {
        return; // 静默：关门期推送即跳过（0x1316/0x131a 到达后恢复）
      }
      // 2026-11-03（回合 20~22 面板清空）：引擎判终局待权威结算期间冻结 flat 卡——
      // flat 卡 turn=mirrorTurn（会话清后为 0）/finished=false，会把 mirror 保住的
      // 「回合 22 完整呈现」反复替换成空卡（用户观感：面板被清空/不稳定）。
      if (isEngineFinishedAwaitingSettle()) {
        return; // 静默：与 mirror「保持 battle 呈现等协议结算」同语义
      }
      await pushBattleState(
        fieldToBattleStateJson(
          field,
          // 2026-10-20：flat 镜像名单同样协议优先（视觉只补空槽）——防 OCR 错名直接上卡。
          fieldRosterNames('my').filter((n): n is string => Boolean(n)),
          mirrorTurn,
          // 2026-10-28：敌方同样给名单兜底候选（隐藏局为空 ⇒ 名字走图鉴闭集，闭集外不上卡）。
          fieldRosterNames('enemy'),
        ),
        // F-84 步骤 2：视觉战场链（助手轮询内）⇒ 标 assistant 来源（受显示会话闸门约束）。
        { origin: 'assistant' },
      );
    } catch (e) {
      diagLog('auto', `战斗镜像推送失败（flat 降级态）：err=${String(e)}`);
    }
  }
}

// ── 引擎错位探针（批10B-6，对齐 Android MainActivity.probeFieldMisalignment:846-878） ──

/** 连续失配降级阈值（Android MISMATCH_DEGRADE_TURNS = 2）。 */
export const MISMATCH_DEGRADE_TURNS = 2;

/**
 * A2 静默离局阈值：协议动作序号（turnHint）连续 5 分钟无变化 ⇒ 视为已离局。
 *
 * 只在「已有对局证据」（turnHint≥1）后生效；5 分钟留出对手长考/网络抖动的余量，
 * 避免把正常对局误杀（A2 验收「不误杀进行中局」）。阈值集中在此，便于按实机调。
 */
export const PROTOCOL_SILENT_LEAVE_MS = 5 * 60_000;

/**
 * 助手链语义版本指纹（P0-C/L-11 定音用，2026-09-21）：每次改动「链路语义」（清空锚点/
 * 播种策略/注入策略等运行期行为）必须 +1，并在 startAssistantAutoLoopNow 打进日志。
 * 运行日志里的版本号即「此刻跑的到底是哪套行为」的唯一凭证（21:46 届「源码新语义、
 * 运行旧行为」的不一致从此可判）。
 * v3 = starter_lineup 带入 + 点球不清白名单 + 敌方占位槽播种 + 队伍带入。
 * v4 = 批1 呈现层闭环（2026-09-22）：横幅高频监听通道（L-15 根治）+ 伤害预估镜像 +
 *  面板协议回填 + VS 出场页鉴别 + 对局动态完成事件快照修复（先取后清）。
 * v5 = 批2 实机修复（2026-09-22）：门禁 localStorage 后端（第二局首发恢复）+ 收尾
 *  浮窗全清 + 幽灵停止探针 + 玩家名双保险 + 纠错三改（roster 命中不动身份/迟滞/
 *  带入配置）+ 协议批量补齐(≤5/帧) + 领先不作失配证据。
 * v6 = 批2 v2 二次实机修复（2026-09-22）：视觉技能回写（出战槽技能以识别为准）+
 *  带入态跨局清零（未带入不再沿用旧队、协议真值重获优先）+ 结算双帧确认（低帧率下
 *  相位门禁放宽为 inBattle）+ 收尾闸门与顺序（停止后 in-flight 链禁推送、teardown
 *  置于所有推送之后）+ 首发浮窗固定像素布局（修三×二网格塌陷回归）。
 * v7 = 批2 v3 一局定音插桩（2026-09-22）：Rust 抓帧耗时分解（枚举/抓帧/落盘/编码）
 *  + 横幅通道跳过 data_url（A/B 耗时）+ 横幅原始 OCR 留痕（去重）+ 伤害预估可用性
 *  计数 + 对局心跳（30s：引擎/协议回合/横幅累计/帧数）+ 首发面板渲染宽探针 +
 *  轮次抓帧分阶段耗时 + 协议补齐中断原因留痕。
 * v8 = 批3（2026-09-22）：抓帧 JPEG 落盘（PNG 1.4s→~50ms，采样物理根因第一刀）+
 *  播种非活动槽技能池前 4（开局「撞击」占位根治）+ 首发面板协议优先呈现（视觉名
 *  不在白名单即协议接管，随机槽显示具体精灵）+ 结算兜底（对局中检出新首发场景 +
 *  协议新名单确认 → 上一局自动收尾）。
 * v9 = 批4（2026-09-22）：敌方揭示 upsert（军师不再打假想敌）+ 名字/技能比对
 *  繁简归一化与编辑距离 ≤1 容错（游戏艺术字体 OCR 误读，用户口径）+ 横幅通道
 *  区域小图直采（capture_window_regions，免全帧编码落盘）+ 结算名字兜底缓存 +
 *  release 构建。
 * v10 = 批9-11（2026-09-22）：首发面板队伍自动匹配默认选中+自动带入（批9）+
 *  协议阵亡真值链（0x1324 dead_info → 存活面板覆盖/操作区即时上屏，deathIdFlip
 *  翻转开关 DBT-PROTO-011）+ 力竭句式解析 + fainted_notice 区域入横幅通道 +
 *  阵亡三面汇总日志（批10）+ 首发取证点击第一阶段（批11）。
 * v11 = 批10续（2026-09-22 实机二局反馈）：死讯直采回调内联消化（轮询消费链断点
 *  免疫）+ DBT-PROTO-011 实机裁决翻转（高簇=我方）+ 存活面板小头像 + 首发协议优先
 *  呈现（视觉降取样）+ 速度线实际速度降序混排 + 预估单值形态 + 协议推进占位回显 +
 *  横幅 3 区域 OCR 并行。
 * v12 = 批10续二（2026-09-22 实机三局反馈）：effectiveRosters 协议兜底（误触早开/
 *  首发识别缺席不再卡死死讯消化）+ 敌方揭示进空槽（旧真身不被覆盖，出场历史留存）
 *  + 视觉技能回写砍全局回退（仅学习面闭集，治「偷装」式误识污染）+ 纠错进化家族
 *  容错（首领化改名不再误判错队，治双圣水守护+槽位挤占）。
 * v13 = 批10续三（2026-09-22 实机四局金标准）：**簇=先后手定案**（低簇=先手方，
 *  每局随机——用户假设+四局自洽；f1=阵亡/f2=击杀字段语义修正）+ deathClusterMy
 *  每局簇模式（默认高簇=我方）+ 技能池威力降序滤「撞击」（占位兜底名禁止呈现，
 *  用户两次强调）+ 呈现层双侧滤撞击。
 * v14 = 批10续四（用户三点口径）：敌方技能按**引擎实际伤害预览降序**（含克制/属性/
 *  双方数值的真威胁，非图鉴威力）；先后手=战斗内结果**不做先验自动判定**（速度区间
 *  重叠时无意义，簇模式保持手动）；OCR 单字误识→技能池闭集 ≤1 容错为通用纠错通道
 *  （「偷装→偷袭」已验证），动作真值（0x131a 回放 f44）另批。
 * v43 = V42o 识别引擎整体切换（2026-09-23，用户拍板 L1-017 长期优雅 > 短期成本）：
 *  桌面头像匹配**唯一实现** = Rust battle-ai 掩码 NCC 管线（Tauri command
 *  `recognize_lineup_v2`，与 Android 生产同函数）；TS pHash 匹配降为「引擎不可用」降级路径。
 *  动因：训练闭环附加索引 `head-templates_template_extra_v*` 只有掩码管线会消费——桌面跑 TS
 *  匹配时训练成果永不生效。新增启动日志「识别引擎就绪（Rust 掩码管线）…」可自证加载内容。
 * v44 = 会话门禁 + 浮窗内容高度（2026-09-24 实机首局缺陷）：①协议即推/重推加会话门禁
 *  ——**点球开局 = 唯一会话入口**，面板只在会话内出现（旧：协议一到就推，无会话也推
 *  ⇒ 半断态：面板出了但视觉轮询/战斗卡链全死）；会话启动时若 0x3bc 已在缓存则立即补推
 *  （保留协议提速，恢复「点球 → 首发面板 → 好的 → 战斗卡」原设计交互）。②浮窗窗口高度
 *  随内容（ResizeObserver → `overlay_resize_height`）——治「右缘全高列空区吞游戏点击 +
 *  盖死右缘停靠悬浮球」（窗口探针实锤：球心 WindowFromPoint 命中浮窗 WebView2 子窗口）。
 *  ③协议面板推送**登记 shown 门禁**——即时链 loading 空面板与视觉 result 因门禁未置位
 *  依次覆盖协议面板（实机：协议名单→loading 空→视觉错名三连）；置位后视觉链整体让位，
 *  面板保持协议名单为显示真值（视觉只做场景开关/取样）。④syncWindow 交互位**双向同步**
 *  ——旧实现只置穿透从不清除，「先非交互后交互」时序下 WS_EX_TRANSPARENT 锁死，
 *  面板可见但点击穿到底层应用（实机「点面板点到别的应用」）。
 * v45 = 会话/管线健壮批（2026-09-24，未及升版的并批合并登记）：采集线程看门狗
 *  （起采 30/60/90s 未完成强制重拉——两实例 open 静默挂起事故根治）+ 幻影换人治理
 *  （池差分双次确认消抖 + 未知名不上屏）+ 技能面板识别无引擎兜底（学习面双向匹配）+
 *  魔法名三空间合并（协议段/104XXX/7010XXX）+ 死讯帧 ownerId 语义换标（f1=敌方宠/
 *  f2=我方宠，六七两局金标准定案）+ 我方 playerId 双兜底（跨局持久化 + 行动回放多数派）。
 * v46 = 手动记录迅捷连记（用户 2026-09-24：迅捷回合「换人+技能」需同回合多段记录，
 *  连记侧选择追加而非覆盖）+ 魔法噪声治理（未知 id 不上屏：f11=装备态静态字段实锤）。
 * v50 = 掉线韧性批（2026-09-28 掉线局 7 症状）：①Rust 管线新钥不再清 0x132c 名单
 *  （重连保留，0x3bc=新对局信号再清）；②名单回退链（0x3bc 首发名+簇槽序填 clusterToName，
 *  enemyPid 扩源 0x131a 池）⇒ 施放行精灵名/敌方真值/死亡附名不再因 0x132c 迟到整局空白；
 *  ③↻ 手动刷新改 purpose=skills_refresh 专用取样管线（不推/不换面板，只回写技能+反馈）；
 *  ④未收录技能 id 屏显收敛（「技能（未收录）」，id 落日志）；⑤日志轮转 KeepAll+20MB
 *  （KeepOne 5MB 曾把整局证据轮转吃掉——11:29 边界截断事故）。
 * v51 = 战斗卡协议驱动可见（CORR-RECOG-011 阶段口径）：镜像层新增 pushProtocolOnlyBattleState
 *  （名单/回合/动作/速度线区间纯协议构建，引擎镜像到达自动让位）；首发确认收面板即推 +
 *  战场帧引擎未接管补推 + pushCurrent 无快照回落 ⇒ 「点好的半天不出战斗卡」修复；速度线
 *  引擎缺槽按协议名单+图鉴区间补位（12 只全呈现）。
 * v52 = 面板事件日志批（用户 2026-09-28 定调「面板上发生了什么都做出来日志，对账不靠肉眼」）：
 *  动作行逐条留痕（[panel] 动作行[skill] …）+ 战斗卡推送摘要（引擎/协议两路径）+ 提示条
 *  落日志 + 技能池累积摘要/真值构建摘要（feed）+ 引擎注入三态留痕（此前失败静默）+ Rust
 *  技能池缓存写入摘要；修复：effectiveRosters 第 4 源 = 协议名单（敌方死亡名不再依赖
 *  seam 白名单——本局敌方死讯整局卡「槽N无名单名」实锤）。
 * v53 = 注入断点修复批（2026-09-29 局面板日志定案）：①wasm 门面漏转发
 *  battle_apply_protocol_truth ⇒ 注入从上线起从未执行（引擎出战位不跟换人/命格卡死的
 *  因）——门面补转发 + feed 改注入器回调（mirror 静态导入注册）；②命数改 roster 存活
 *  计数（引擎 lives 恒卡初值）；③阵亡行即时上屏（回显未建立时不再挂 pending）+ 引擎卡
 *  对局动态回落协议动作行；④速度线成员清单变化留痕（缺席取证）；⑤↻ 手动刷新取证截图
 *  （Rust 复制当帧到 %TEMP%/loy_skills_refresh_*.jpg 并落日志——用户点名）。
 * v54 = 首发弹窗配置读取（ADR-086 B2/B3）：①首发面板弹出后自动接管长按弹窗（每会话一次，
 *  开始/完成 showBriefNote 提示，禁点确认首发）；②设置项两档（全部 6 只默认 / 仅 ? 槽）；
 *  ③引擎播种我方槽技能 = 弹窗真值优先（二次纠正阵容代入误差），无数据回落既有链。
 */
/**
 * 助手链语义版本（每次「链路语义」改动 +1；日志指纹唯一凭证）。
 * v55 = 2026-10-20 实机反馈二批：阵亡强制换人兜底（自换帧/特性触发/出战位回写）、
 *       20s 换人去重窗、recentRounds 回合动态、7 技同族学习面、带入名闭集纠错、
 *       迟到结算防护、协议优先名单。
 */
/**
 * v56 = 2026-10-20 实机三批：死讯段基按 ownerId 定侧纠正（F-181）、0x1324 表演事件
 *       跨帧滚动累积 + drain 消费（F-183）、归属未定事件 TS 重试队列、敌方配置推断
 *       跟随协议出战名（F-182）。
 */
/**
 * v57 = 2026-10-20：第 0 回合敌方首发先验改用 0x1316 队序首名（F-184），
 *       战场帧校准仍为最终裁定。
 */
/**
 * v58 = 2026-10-20：0x131a wrapper state.f2 在场标记接入（F-185）——第 0 回合
 *       敌方出战位走协议真值，不再靠动态技能栏/先验猜；ADR-170 P0 观测契约已落。
 */
/**
 * v59 = 2026-10-20：ADR-170 P1（F-186）——防御方最终减伤乘区进入信念反解 AND
 *       伤害预览（与实战同一查询口）；信念单测 5/5，不再把减伤观测误判矛盾。
 */
/**
 * v60 = 2026-10-20：ADR-170 P1（F-187/F-188）——协议能力等级（2001xxxx）入我方引擎、
 *       特性名与已注册特性 trait_buffs 入引擎（敌我）；伤害公式/预览/信念同源。
 */
/**
 * v61 = 2026-10-20：结算帧到达立即关显示会话+隐藏浮窗（F-189）——防重置后的空账本
 *       （0 回合/替补焦点/图鉴兜底技能）在结算 await 窗口被推上浮窗。
 */
export const ASSISTANT_CHAIN_VERSION = 61;

/**
 * 连续匹配**回升**阈值（P0-5；与降级阈值对称）。
 *
 * 降级态下识别 active 与引擎 current 连续 N 回合一致 ⇒ 视为真值回升，复位降级恢复引擎推进。
 * 回升**以一致性为门禁**（不允许无条件复位）：引擎真错（识别持续与引擎不符）时永不触发，
 * 保持诚实降级而非盲目复位；**协议真值兜底已接线为判据**（E-15，`judgeProtocolAlignment` →
 * `resolveMisalignEvidence`，2026-09-21，ADR-014 AD-6）。
 * **「不可比」不算一致**（P0-5 补强）：识别未拍出当前出战 / 引擎该侧出战阵亡 / 名字反查失败
 * 时无证据，既不推进回升也不清零，降级态保持不变——否则识别全盲也会「自证一致」假回升
 * （P0-2 拒名使 roster 空名增多、反查更易失败，该漏洞会更容易被踩到）。
 * 注意「不可比」只是**视觉无证据**、不是最终结论：视觉不可比而协议读到真值时由协议补位
 * （E-15），故本闸门挡的是「**任何来源**都没有的证据」，不是「视觉没读到」。
 */
export const MISMATCH_RECOVER_TURNS = 2;

/** 单回合对齐证据（三态）：失配 / 一致 / 不可比（无证据）。 */
export type MisalignEvidence = 'mismatch' | 'match' | 'incomparable';

/**
 * 纯函数：**视觉证据 + 协议真值证据 → 单一裁决证据**（E-15 协议真值兜底，ADR-014 AD-6）。
 *
 * 来源口径（用户 2026-09-18 裁定）：
 * - **视觉有证据**（`match` / `mismatch`）⇒ **以视觉为准**，协议不覆盖——协议始终不作推进主源（AD-6 底线）；
 * - **视觉不可比**（本轮没即时读到）**且协议读到** ⇒ **以协议真值为准**，按协议正常推回合
 *   （含降级态下协议一致累计回升 / 协议失配照常累计降级），不得因「视觉为主」就把不可比当最终结论；
 * - 视觉不可比且协议同样不可比（或协议通道未接线，`protocol = null`）⇒ `incomparable`
 *   （无证据：非降级态清零、降级态不推进回升）。
 *
 * 「不可比 ≠ 一致」不变量保持：本函数只让**协议确实读到的**结论补位，绝不把无证据合成为一致。
 *
 * 通道形态：`protocol` 即协议侧注入位，当前调用点恒传 `null`（就位不接线，A.5 取流接线）。
 */
export function resolveMisalignEvidence(
  vision: MisalignEvidence,
  protocol: MisalignEvidence | null,
): MisalignEvidence {
  if (vision !== 'incomparable') return vision;
  if (protocol == null || protocol === 'incomparable') return 'incomparable';
  return protocol;
}

/**
 * 协议侧回合观测容差（用户 2026-09-20 拍板：**±1 回合 或 ±8 秒，取先到者**；依据 = 横幅周期
 * 与引擎推进节奏均为秒级/回合级，首次真机局再校准）。
 *
 * 「取先到者」落地 = 两个界**先到者为准**（min 语义）：回合差与观测新鲜度须**同时**在容差内
 * 才算 match——任一界先越出即失配。这样陈旧观测（采集已停 / 降级前的残值）无法靠「回合数
 * 碰巧接近」自证一致（防降级态假回升），方向与 `MISMATCH_RECOVER_TURNS`「回升须正向证据」
 * 同源。实测校准基线：锚点配对 Δt 0.22~2.91s（协议领先，M1 五局）。
 */
export const PROTOCOL_TURN_TOLERANCE = 1;
export const PROTOCOL_TIME_TOLERANCE_MS = 8_000;
/**
 * 批2：协议回合兜底**批量补齐**上限（每帧）。
 * 实测（2026-09-21 局）协议 turn=35 vs 引擎 8——每帧 1 回合的上限永远追不上
 * 横幅采样缺口，故放开到每帧 5；连续落后多回合由后续帧继续补齐（上限内不冲过头）。
 */
export const PROTOCOL_CATCHUP_MAX_PER_FRAME = 5;

/**
 * 纯函数：**协议回合观测 vs 引擎快照回合 → 单侧对齐证据**（E-15 第二参的协议侧生产者）。
 *
 * - 观测资格：capture `running`（degraded = 协议缺席，视觉主源不倒置）+ 回合观测在场 +
 *   引擎回合在场；缺任一 ⇒ `incomparable`（无证据，非失配）；
 * - 陈旧观测（>8s）⇒ `mismatch`（无自证力，「取先到者」语义）；
 * - `|Δ| ≤ ±1` ⇒ `match`；
 * - **协议领先 >1 ⇒ `incomparable`（批2 修正）**：引擎滞后是横幅漏采的正常代价
 *   （该走批量补齐追平），**不是**「识别与引擎错位」的证据——实测 23:42 局协议 turn=24
 *   vs 引擎 7 被判 mismatch×2 ⇒ 错位降级把引擎关掉，与追赶目标背道而驰；
 * - 引擎反超协议 >1 ⇒ `mismatch`（真失配：引擎幻跳 / 协议观测错位）。
 *
 * 钟源：观测时刻 = 协议帧墙钟（µs，取流宿主机同钟），与 `nowMs`（`Date.now()`）同源可比。
 */
export function judgeProtocolAlignment(
  protocol: { turnHint: number | null; tWallUsec: number | null; status: string },
  engineTurn: number | null,
  nowMs: number,
): MisalignEvidence {
  if (protocol.status !== 'running') return 'incomparable';
  if (protocol.turnHint == null || protocol.tWallUsec == null || engineTurn == null) {
    return 'incomparable';
  }
  const timeOk = nowMs - protocol.tWallUsec / 1000 <= PROTOCOL_TIME_TOLERANCE_MS;
  if (!timeOk) return 'mismatch';
  const delta = protocol.turnHint - engineTurn;
  if (Math.abs(delta) <= PROTOCOL_TURN_TOLERANCE) return 'match';
  if (delta > PROTOCOL_TURN_TOLERANCE) return 'incomparable';
  return 'mismatch';
}

/** 单回合对齐判定结论：是否可比 + 是否失配（可比时的结论）。 */
export interface FieldAlignmentVerdict {
  /** 是否至少有一侧真正被比过（有证据）；false ⇒ 本回合证据为「不可比」。 */
  comparable: boolean;
  /** 任一侧失配（可比侧中有一个对不上）。 */
  mismatched: boolean;
}

/**
 * 纯函数：识别场上精灵 vs 引擎快照 active pet 单回合对齐判定（返回「可比 + 是否失配」）。
 * 引擎 current 精灵按名字反查 roster 下标，与识别 activeIdx（同 roster 空间）比对；
 * 引擎 current 阵亡/名字反查失败/识别未匹配（activeIdx=null）时该侧跳过
 * （对齐 Android「阵亡强制换人期识别滞后属正常，不判失配」），任一侧失配即计一次。
 */
export function judgeFieldAlignment(
  field: BattleFieldRecognitionResult,
  snapshot: BattleSnapshot,
  homeIdx: number,
  rosters: AutoRosters | null,
): FieldAlignmentVerdict {
  if (!rosters) return { comparable: false, mismatched: false };
  let comparable = false;
  const sideMismatch = (
    sideIdx: number,
    activeIdx: number | null,
    rosterNames: (string | null)[],
  ): boolean => {
    if (activeIdx == null) return false; // 识别未匹配出当前出战 → 该侧不可比
    const side = snapshot.sides[sideIdx];
    const cur = side?.pets[side.current_idx];
    if (!cur || cur.fainted) return false; // 阵亡（引擎正在处理强制换人）→ 跳过
    // 名字两侧同时归一化（OCR 按字形输出繁体 vs 引擎侧简体图鉴名，L1-018）
    const curKey = normalizeTradToSimp(catalogNameKey(cur.name));
    const engineRosterIdx = rosterNames.findIndex((n) => {
      if (n == null || n === '') return false;
      const key = normalizeTradToSimp(catalogNameKey(n));
      return key === curKey || curKey.includes(key) || key.includes(curKey);
    });
    if (engineRosterIdx < 0) return false; // 名字反查失败 → 该侧不可比
    comparable = true;
    return engineRosterIdx !== activeIdx;
  };
  const mismatched =
    sideMismatch(homeIdx, field.myActiveIdx, rosters.my) ||
    sideMismatch(1 - homeIdx, field.enemyActiveIdx, rosters.enemy);
  return { comparable, mismatched };
}

/** RM-REC-001（2026-11-10）：敌方视觉揭示取样日志去重名（揭示链停写后仅留痕；新对局清）。 */
let visionRevealSampleLogged = '';
/** 批4 结算名字兜底缓存（首发期探针命中值；会话重置冲掉名字时 settle 回填）。 */
let lastNameProbeHit: { my: string; enemy: string } | null = null;

/** 批2 v2 结算确认帧数（连续命中才收尾，防单帧暖暖色误报；见 recognizeFrame）。 */
const RESULT_CONFIRM_FRAMES = 2;
let resultFrameStreak = 0;
/**
 * V48：两名字是否**同族**（同一精灵家族/形态族谱）——用于容忍「进化之力临时进化」等
 * 对局中合法的名字变化（用户 2026-09-27 纠正二：烈火战神=首领血脉火神经进化之力进化）。
 * 判据：图鉴内两者落在同一 family（familyId 相同），或名字互为家族名/形态名（含「名（形态）」写法）。
 * 目录未加载/查不到 ⇒ 返回 false（不猜，如实报差异）。
 */
let petCatalogForFamily: Awaited<ReturnType<typeof loadPetCatalog>> | null = null;
function samePetFamily(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  try {
    const idx = buildCatalogNameIndex(petCatalogForFamily ?? []);
    const fa = lookupCatalogFuzzy(idx, a)?.family;
    const fb = lookupCatalogFuzzy(idx, b)?.family;
    if (fa && fb) {
      const faId = (fa as { id?: unknown }).id ?? (fa as { familyId?: unknown }).familyId ?? (fa as { name?: unknown }).name;
      const fbId = (fb as { id?: unknown }).id ?? (fb as { familyId?: unknown }).familyId ?? (fb as { name?: unknown }).name;
      if (faId != null && fbId != null && faId === fbId) return true;
    }
  } catch {
    /* 目录不可用 ⇒ 不作同族判定 */
  }
  // 兜底：名字互为包含（家族名 vs 形态名写法，如「火神」vs「烈火战神」不成立，但
  // 「鸭吉吉」vs「鸭吉吉（急急急鸭）」成立）——保守：仅去后缀后一方包含另一方。
  const na = a.replace(/（.*）$/, '').trim();
  const nb = b.replace(/（.*）$/, '').trim();
  return !!na && !!nb && (na.includes(nb) || nb.includes(na));
}

/** RM-REC-001（2026-11-10）：视觉技能取样留痕去重键（原「回写去重」；停写后同键只留痕一次）。 */
let lastSkillWritebackKey = '';
/** ADR-258：视觉 4 技成功写回引擎的**宠名 + 时刻**（30s 内且同名才视为该宠技能面已校准）。
 * RM-REC-001（2026-11-10）后视觉不再写技能面 ⇒ 恒为 null（refreshSkillFaceCalibration
 * 的 visualFace 分支随之失效——军师放行只认协议/带入，证据链等视觉提级后再接回）。 */
let visualFaceConfirmed: { name: string; at: number } | null = null;

/** 批2 v3 对局心跳（30s 一行汇总：回合/引擎态/横幅累计/帧数——单局复盘一行看全）。 */
const HEARTBEAT_INTERVAL_MS = 30_000;
let heartbeatLastMs = 0;
/** 本局横幅事件累计（通道 + 主轮询两源合计）。 */
let bannerEventsTotal = 0;
/** 本局战场帧计数。 */
let battleFramesTotal = 0;

/** 新对局/停止时复位纠错状态（迟滞缓冲 + 限额重新武装）。 */
function resetReconcileState(): void {
  // ADR-100 收尾批（2026-10-12 实锤口径矛盾：局中 4 条阵亡标记、收尾汇总却「无阵亡
  // 记录」）：根因=结算帧晚于下一局 0x3bc 到达（用户秒开下一局）——新局信号先清账本，
  // 晚到的 [汇总·结算收尾] 读到空账。兜底：**清账即汇总**（任何清账前必有
  // 一次三面（协议/横幅/覆盖层）对账留痕，口径矛盾消失；正常时序下与结算处汇总
  // 重复一次，日志 where 标注可辨）。
  logFaintSummary('新局清账兜底');
  lastSkillWritebackKey = '';
  visionRevealSampleLogged = '';
  protocolEnemyEnforced = []; // F-40：名单执行账本随新对局清空
  enemyObservedSkillsByPet.clear(); // F-46⑥：敌方观测技随新对局清空
  enemyObservedSkillCounts.clear(); // 随机技能闸计数同清（跨局不累计观测次数）
  lastNameProbeHit = null;
  bannerSeenText.clear(); // 批5：语义去重窗随新对局清空
  pendingDeaths = []; // 批 10：死讯直采队列随新对局清空
  faintLogProtocol = []; // 批 10 实机验证：三面流水随新对局清空
  faintLogBanner = [];
  resetVisionTrace(); // ADR-098：视觉识别流内存环形随新局清零（落盘/尾缓存跨局保留，按时间线累积）
  // 2026-11-04 / ADR-273 D7：对局读数随新局清零（防上局脏值跨局上报），但**局外账号级
  // 观测保留**——段位/胜点是账号属性，跨局稳定。赛季号变化时下列字段自然被新观测覆盖；
  // 超 TTL（初版 7 天）视为 stale 不参与统计（由消费侧判定，见 ADR-273 D7）。
  latestRankVision = lobbyObservation
    ? {
        source: 'vision',
        domain: 'lobby_self',
        ...(lobbyObservation.tierFamily
          ? {
              myTierText: `${lobbyObservation.tierFamily}决斗家${
                lobbyObservation.tierSubLevel
                  ? ['', 'Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ'][lobbyObservation.tierSubLevel]
                  : ''
              }`,
            }
          : {}),
        ...(lobbyObservation.winPoints != null
          ? { myScoreText: String(lobbyObservation.winPoints) }
          : {}),
        ...(lobbyObservation.seasonLabel ? { seasonLabel: lobbyObservation.seasonLabel } : {}),
        ...(lobbyObservation.seasonNo != null ? { seasonNo: lobbyObservation.seasonNo } : {}),
        ...(lobbyObservation.ladderRank != null ? { lobbyRank: lobbyObservation.ladderRank } : {}),
        ...(lobbyObservation.rankBand ? { rankBand: lobbyObservation.rankBand } : {}),
      }
    : null;
  rankVisionReportedThisBattle = false; // ADR-203 D8：识别命中率埋点每局只报一次（随新局复位）
}

/** 图鉴索引模糊反查（批4：艺术字体 OCR 单字误读的容错——精确键未命中再走编辑距离）。
 *  泛型返回**整个索引值**（V12：纠错进化家族检查需 .family，旧签名把值收窄成 {form}）。 */
/**
 * 2026-10-20（F-163 原则性修复）：**视觉名闭集解析**——视觉只做辅助，任何 OCR 名必须落进
 * 已知名单/图鉴闭集才允许使用，且只允许「完全一致」或「同长度编辑距离 1」的纠错。
 * 旧实现用宽松 fuzzy（nameMatches 包含/近似）直接接受 OCR 串，甚至用于 upsert 换真身 ⇒
 * 「露旁迪迪」这类脏串有机会进入身份链（用户口径：视觉不稳定，禁止把视觉值当真相）。
 * 返回 null = 拒收（调用方留痕，不做任何写入）。
 *
 * 2026-10-28：实现已抽到叶子模块 `visionNameGate`（身份链 / 面板显示链 / 场景判据单一实现），
 * 此处只保留既有调用点（语义与 F-163 完全一致，候选集合仍由调用方决定）。归一化键在
 * `battleFieldRecognition`（本模块与扫描页的共同依赖）模块级注册，避免两处各注册一份口径。
 */
/** 视觉拒收留痕去重（每个脏串只记一次）。
 * RM-REC-001（2026-11-10）：唯一消费者（reconcileMySideWithVision 闭集拒收留痕）随
 * 视觉停写移除；显示链拒收留痕在 battleFieldRecognition / visionNameGate 侧。 */
function lookupCatalogFuzzy<T>(
  byName: Map<string, T>,
  name: string,
): T | undefined {
  const direct = byName.get(catalogNameKey(name));
  if (direct) return direct;
  const key = normalizeTradToSimp(catalogNameKey(name));
  for (const [k, v] of byName) {
    if (nameMatches(k, key)) return v;
  }
  return undefined;
}

/**
 * 2026-10-19（实机「滚雪球预估缺失/技能变图鉴池」根因）：**引擎技能面恢复真值**。
 *
 * 视觉技能回写（历史设计：技能栏可见即真值）在 OCR 噪声下会把引擎当前宠的 4 技写成
 * 「暗突袭/械斗/…」等残串，随后协议池回写只补 1~2 槽 ⇒ 引擎预览名集与实机携带不符，
 * 滚雪球的 counter_* 预估整段消失，只能回落威力/能耗。本函数在每战场帧（视觉解析前）
 * 用**带入队配置 4 技 / 协议实际携带面**校正引擎当前宠技能槽；与真值一致则零写入。
 *
 * 真值优先级：协议携带 4 技（0x131a f25）> 带入队配置（wasm 快照）> 协议已观测 ≥2。
 * 进化后名字变化：用 `petAliasCandidatesFor` 回溯旧名匹配带入配置。
 */
let lastSkillRestoreSig = '';
/**
 * ADR-459 P0-2：技能面写回重试节流。
 *
 * 旧实现同签名第二次到达直接 return ⇒ 写入被引擎侧丢弃/回灌时**永不重试**，整局停在
 * `skill_sync`（实机 12+ 次「已写回 4 槽，等引擎面生效」）。现在同签名但引擎面仍未落地
 * 时按本间隔重试（写回幂等；间隔防 2s tick 逐拍刷屏）。
 */
let lastSkillRestoreAtMs = 0;
let lastSkillTruthGateLogged = '';
/** ADR-448 L0：技能面校正审计去重（cur/truth/source/面集合变化才打）。 */
let lastSkillFaceCorrectionAudit = '';
/**
 * 2026-11-01：**技能面接受账**（防抖）——`key = 宠名`。
 *
 * 实机现象：同一只宠的技能面在两个「协议携带」4 技集合之间每 ~5 秒来回覆盖
 * （07:46:46↔07:46:51 实锤：折射/回旋风暴/麻痹/晒太阳 ↔ 闪燃/火云车/晒太阳/贪婪），
 * 面板技能跟着闪、军师按错面推招式。根因 = 协议真值在换宠瞬态/动态栏滞后时不稳定。
 * 闸门：与已接受面冲突的候选需**连续两次一致**才接受；否则保持已接受面不动并留痕。
 */
const skillFaceBook = new Map<
  string,
  {
    names: string[];
    pending: string | null;
    strikes: number;
    origin?: TruthOrigin;
    /** ADR-354 F3b：写入后引擎面仍未换到目标面的连续次数（未落地诊断用）。 */
    landStrikes?: number;
  }
>();
let lastSkillFaceFlapLogged = '';

/**
 * 精灵学习面（技能名归一集）缓存 —— 2026-11-01「技能面串宠」防线的数据源。
 *
 * 口径：图鉴该宠**同族全部形态**的技能并集（进化前后都能携带，宁宽不误杀）；
 * 目录不可用 → 空集（调用方按「无约束」放行，不因取数失败阻断校正）。
 */
const learnsetNameCache = new Map<string, Set<string>>();

async function learnsetNameSetForPet(petName: string): Promise<Set<string>> {
  const cacheKey = catalogNameKey(petName);
  const cached = learnsetNameCache.get(cacheKey);
  if (cached) return cached;
  try {
    const [skillList, petCatalog] = await Promise.all([loadSkillCatalog(), loadPetCatalog()]);
    const skillById = new Map(skillList.map((s) => [s.id, s] as const));
    const hit = lookupCatalogFuzzy(buildCatalogNameIndex(petCatalog), petName);
    const forms = hit?.family?.forms ?? (hit?.form ? [hit.form] : []);
    const names = new Set<string>();
    for (const f of forms) {
      for (const l of f.skills ?? []) {
        const s = skillById.get(l.skillId);
        if (s?.name) names.add(normalizeTradToSimp(catalogNameKey(s.name)));
      }
    }
    if (names.size > 0) learnsetNameCache.set(cacheKey, names);
    return names;
  } catch {
    return new Set();
  }
}

/**
 * 返回值（2026-12-12 issue #142）：**本轮是否真的写回了引擎技能面**。
 * 绝大多数拍走「与真值一致零写入」路径 ⇒ false。调用方据此决定是否作废伤害预估缓存
 * （旧实现每拍无条件作废，实车 2741 次 bump ⇒ 缓存形同虚设、面板每拍重算 ~2s）。
 */
async function restoreMyActiveSkillsFromTruth(visionNamesHint?: string[]): Promise<boolean> {
  if (!engineActive || engineMisaligned || !engineSnapshot) return false;
  const mySide = engineSnapshot.sides[engineHomeIdx];
  const curIdx = typeof mySide?.current_idx === 'number' ? mySide.current_idx : 0;
  const curPet = mySide?.pets?.[curIdx];
  if (!curPet) return false;
  const curName = typeof curPet.name === 'string' ? curPet.name : '';
  if (!curName) return false;
  // 引擎 current 与协议出战不一致（换人滞后/死亡未切）⇒ 不按当前索引写技能，防串到错宠。
  const truthActive = getProtocolSideTruth('my')?.activeName ?? '';
  // 2026-10-20（F-152 实机 03:40:12/03:44:40）：**无真值身份就不写**。旧守卫写成
  // `if (truthActive) {...}`——activeName 为空时整段检查空转，于是把「施放簇兜底」
  // 算出的**别的宠**技能面写到当前宠（实机：霹雳迪迪 ← 乌拉塔 的 6 技；
  // 翠顶夫人 ← 霹雳迪迪 的 4 技），面板出现「进化新增=别人的技能」。
  if (!truthActive) return false;
  {
    const activeNames = [truthActive, ...petAliasCandidatesFor(truthActive)];
    if (!activeNames.some((n) => nameMatches(n, curName))) return false;
  }
  // ADR-178：**实体分叉防线**——协议出战实体（0x131a creature 出战观察）与引擎当前
  // 宠实体都已知但不等 ⇒ 引擎出战位失配（current_idx 指错/注入滞后），拒写。旧实现
  // 在此把带入配置/施放兜底技能面写进错宠（实机：霹雳迪迪←乌拉塔 6 技、翠顶夫人←
  // 霹雳迪迪 4 技）。activeEntities 实体权威切位后本闸自动放行（过渡拍只挡跨宠写入）。
  {
    const truthEntity = getActiveCreatureEntity('my');
    const curEntity = typeof curPet.entityId === 'number' ? curPet.entityId : null;
    if (truthEntity != null && curEntity != null && truthEntity !== curEntity) {
      const sig = `entity-diverge:${truthEntity}:${curEntity}`;
      if (sig !== lastSkillTruthGateLogged) {
        lastSkillTruthGateLogged = sig;
        diagLog(
          'skill-panel',
          `引擎技能面校正拒写（实体分叉，ADR-178）：协议出战实体 ${truthEntity} ≠ 引擎当前宠「${curName}」实体 ${curEntity}——等 activeEntities 切位后自愈`,
        );
      }
      return false;
    }
  }

  const imported = getImportedMyPets();
  const matchNames = [curName, ...petAliasCandidatesFor(curName)];
  // ADR-178：带入配置选择改**全等优先**——全等命中直接用；无全等再走模糊
  //（nameMatches：带入名与图鉴名口径不齐的历史容错），但模糊候选必须唯一，
  // 多候选（同族形态都带入）跳过留痕，防把别只的配置当本只。
  const importedList = imported ?? [];
  const exactHit = importedList.find(
    (p) => p && matchNames.some((n) => catalogNameKey(String(p.name ?? '')) === catalogNameKey(n)),
  );
  const fuzzyHits = exactHit
    ? []
    : importedList.filter(
        (p) => p && matchNames.some((n) => nameMatches(String(p.name ?? ''), n)),
      );
  if (!exactHit && fuzzyHits.length > 1) {
    const sig = `imported-ambiguous:${curName}:${fuzzyHits.length}`;
    if (sig !== lastSkillTruthGateLogged) {
      lastSkillTruthGateLogged = sig;
      diagLog(
        'skill-panel',
        `带入配置选择歧义（「${curName}」模糊命中 ${fuzzyHits.length} 只：${fuzzyHits
          .map((p) => String(p?.name ?? '?'))
          .join('、')}）→ 跳过本轮校正（ADR-178）`,
      );
    }
    return false;
  }
  const impPet = exactHit ?? fuzzyHits[0] ?? null;
  const impSkills = Array.isArray(impPet?.skills)
    ? (impPet!.skills as Array<Record<string, unknown>>)
    : [];
  const truthSkills = getProtocolSideTruth('my')?.skills ?? [];
  // 2026-11-01（实机「场上精灵没变但技能变成图鉴兜底」）：**只接受完整的 4 技面**。
  // 旧实现 `impSkills.length >= 2` 就把 2~3 技的残缺面整面写进引擎 ⇒ 携带面被截短、
  // 后续又按另一来源补回，形成来回覆盖；残缺数据宁可不写（引擎保持旧面）。
  const source: 'protocol' | 'imported' | null =
    truthSkills.length >= 4 ? 'protocol' : impSkills.length >= 4 ? 'imported' : null;
  if (!source) return false;
  // ADR-448 L0：校正入口审计——cur（引擎当前宠）与 truthActive/truthSkills 是否同一只。
  // 实机串宠就是这个形态：cur=恶魔红钻，truthSkills=椰浆布丁的 4 技。
  {
    const curEntityNow = typeof curPet.entityId === 'number' ? curPet.entityId : null;
    const truthEntityNow = getActiveCreatureEntity('my');
    const auditSig =
      `${curName}|${truthActive}|${source}|${truthEntityNow ?? '-'}|${curEntityNow ?? '-'}|` +
      `${truthSkills.map((s) => s.name).join('/')}|${impSkills.map((s) => String(s.name ?? '')).join('/')}`;
    if (lastSkillFaceCorrectionAudit !== auditSig) {
      lastSkillFaceCorrectionAudit = auditSig;
      diagLog(
        'skill-panel',
        `[技能面·校正] cur=${curName} truthActive=${truthActive || '-'} source=${source}` +
          ` truthSkills=[${truthSkills.map((s) => s.name).join('/') || '-'}]` +
          ` imported=[${impSkills.map((s) => String(s.name ?? '')).join('/') || '-'}]` +
          ` entity(cur/truth)=${curEntityNow ?? '-'}/${truthEntityNow ?? '-'}`,
      );
    }
  }

  let targetSnaps: Array<Record<string, unknown>> = [];
  if (source === 'imported') {
    targetSnaps = impSkills;
  } else {
    const skillList = await loadSkillCatalog().catch(() => []);
    const byName = new Map(skillList.map((s) => [normalizeTradToSimp(catalogNameKey(s.name)), s] as const));
    targetSnaps = truthSkills.map((s) => {
      // ★ 2026-11-14（局14 取证）：**按协议 id 取战斗元数据**（`skillById` 已由游戏
      // `SKILL_CONF` 表补全/校正）。旧实现按名字查图鉴目录：图鉴缺行（我方 42.5% 携带槽）
      // 或名字对不上（研发代号「水1」/「应对！」前缀）⇒ power=0、type=''、category='status'
      // ⇒ 引擎该槽没有伤害预估。名字只作兜底（老部署/补录 id）。
      const proto = getProtocolSkillMeta(s.id);
      const meta = byName.get(normalizeTradToSimp(catalogNameKey(s.name)));
      return {
        name: s.name,
        power: proto?.power ?? meta?.power ?? s.power ?? 0,
        type: proto?.type || meta?.type || s.type || '',
        category: proto?.category ?? meta?.category ?? 'status',
        // 先手仍取图鉴（配置 `skill_priority` 与图鉴 `priority` 量纲不同，见 skillCombatTable 头注）
        priority: meta?.priority ?? 0,
        // 能耗真值透传（2026-10-31）：0 能耗技能保留 0（贮藏 0 能耗计数依赖它）。
        energy_cost: Math.max(0, proto?.energyCost ?? meta?.costBase ?? s.energyCost ?? 1),
        max_hits: meta?.maxHits ?? null,
        has_additional_effects: meta?.hasAdditionalEffects ?? false,
        transmission: meta?.transmission ?? 0,
        has_burst: meta?.hasBurst ?? false,
        counter_type: meta?.counterType ?? '',
        is_combo: meta?.isCombo ?? false,
        is_interrupt: meta?.isInterrupt ?? false,
        is_charge_skill: meta?.isChargeSkill ?? false,
        is_swift: meta?.isSwift ?? false,
        is_common: meta?.isCommon ?? false,
        qiao_bian_scope: meta?.qiaoBianScope ?? null,
      };
    });
  }
  // ★ ADR-350 A（2026-11-17 局17）：入口过 skillNameGuards 单源闸——研发代号（水1 类）
  // 与引擎默认动作（聚能/撞击）一律不进引擎面；局17 实锤「水1」随协议携带面写回 4 槽。
  const targetNames = targetSnaps
    .map((s) => String(s.name ?? ''))
    .filter((n) => n && !isPlaceholderSkillName(n));
  // 2026-11-01：**残缺面不写**——整面写入会按入参长度截断，2~3 技的来源写进去等于
  // 把携带面砍短（实机「技能变图鉴兜底」链条起点）。只有完整 4 技才允许覆盖。
  if (targetNames.length < 4) return false;
  // ADR-263：用**干净携带面**（不含授予技/聚能）；旧 wasm 无该键才回退 `skills`。
  const curNames = (
    Array.isArray(curPet.carried_skill_names)
      ? (curPet.carried_skill_names as string[])
      : (curPet.skills ?? []).map((s) => s.name)
  ).filter((n) => n && !isPlaceholderSkillName(n));
  // ADR-263：**面相等**判据（不是超集）。旧实现只查「目标 4 技是否都在引擎面」——
  // 引擎面若是图鉴前 7/动态 7 技，4 携带技天然都在其中 ⇒ 永远判「已落地」⇒
  // `set_carried_skills` 的整面截断从不执行 ⇒ 图鉴尾巴常驻合法动作（实机军师
  // best=花香/球状闪电，用户一个都没带）。同时要求引擎面来源为真值面：
  // 来源仍是 assumed（播种推测）时必须写一次，把可信度升级并清尾。
  const curCalibrated = curPet.skill_face_source !== 'assumed';
  const sameFace =
    targetNames.length === curNames.length
    && targetNames.every((n) => curNames.some((c) => nameMatches(c, n)));
  const need = !curCalibrated || !sameFace;
  if (!need) {
    // 引擎已是该面且来源为真值面：清掉待确认候选（回到稳定态）。
    const book = skillFaceBook.get(curName);
    if (book) {
      book.pending = null;
      book.strikes = 0;
      book.landStrikes = 0;
    }
    // 2026-11-01（报障 #53）：引擎面已含协议 4 技 ⇒ 军师输入可信，解除停发。
    setSkillFaceStale(false, `${curName} 引擎面已含目标 4 技且无多余尾巴`);
    return false;
  }
  // ★ 2026-11-18 局18（ADR-354 F3a）：sig 取**排序后**目标面——协议携带面帧间顺序翻转
  //（局18 实测：吓退/噩梦纠缠/… ↔ 休息回复/吓退/…），原序 sig 每帧都变 ⇒ 同一面反复
  // 重写 + 「未落地」永不自愈（面相等判据本身序不敏感，被 sig 抢先 return 掩盖了稳定性）。
  const sig = `${curName}|${source}|${[...targetNames].sort().join('|')}`;
  // ADR-459 P0-2：同签名不再永久 return——引擎面仍未落地时按间隔重试（写回幂等）。
  // 旧实现 `if (sig === lastSkillRestoreSig) return` 让「写入被丢弃/回灌」整局无恢复通道。
  if (!shouldAttemptSkillWriteback(sig, lastSkillRestoreSig, lastSkillRestoreAtMs, Date.now())) {
    return false;
  }

  // 2026-11-01 实机复验暴露的**串宠**根因：协议携带面在换宠瞬态给出的是**上一只出战宠**
  // 的技能面（实机 08:52 局：蹦蹦花 ← 武者鸡「火焰箭/啄击/假寐/暴风眼」、海豹船长 ← 蹦蹦花
  // 「针刺射击/藤绞/提气/预备势」、迪莫 ← 音速犬「棘突/冰爪/潮涌/折射」）。
  // 通用判据：**精灵只能携带自己学习面（含同族形态）内的技能** ⇒ 目标面有 ≥2 技落在学习面
  // 之外即判串宠，拒写（保留旧面，等真正的携带面到达或视觉佐证纠偏）。
  {
    // 2026-11-04 实机（用户报「没带的技能在显示」）第二根因：**面会越写越长**。
    // 实机序列：00:20:21 整面写回 4 技（含天洪）→ 00:20:24 技能池又按槽写 1 技
    // （补进星云漩涡）⇒ 目标面变成 5 技；下一轮才被串宠防线拦下，但**引擎已留下 5 技面**
    // ⇒ 面板多出没携带的技。对战精灵携带面恒定 ≤4（动态 7 技是进化后的运行时面，
    // 不走本通道）⇒ **>4 即污染，先于学习面判据硬拒**。
    const checkableAll = targetNames.filter((n) => !n.startsWith('技能（未收录'));
    if (checkableAll.length > 4) {
      const key = `oversize:${curName}:${checkableAll.join('|')}`;
      // ★ ADR-350 A（2026-11-17 局17）：**拒绝 ≠ 死锁**。旧实现裸 return ⇒ 目标面累加
      // 污染后整局无恢复通道，军师 T2~T26 零产出（局17 实锤）。恢复：该宠在
      // skillFaceBook 有**已接受的 4 技好面**时，按好面整面重写一次，把引擎面拉回
      // 已知可信态（快照按图鉴目录重建；任一名查不到目录则放弃恢复，维持停发）。
      let recovered = false;
      const book = skillFaceBook.get(curName);
      const goodNames = (book?.names ?? []).filter((n) => n && !n.startsWith('技能（未收录'));
      if (goodNames.length === 4 && book?.origin) {
        const catalog = await loadSkillCatalog().catch(() => []);
        const byName = new Map(
          catalog.map((s) => [normalizeTradToSimp(catalogNameKey(s.name)), s] as const),
        );
        const rebuilt: Array<Record<string, unknown>> = [];
        for (const n of goodNames) {
          const meta = byName.get(normalizeTradToSimp(catalogNameKey(n)));
          if (!meta) continue;
          rebuilt.push({
            name: n,
            power: meta.power ?? 0,
            type: meta.type ?? '',
            category: meta.category ?? 'status',
            priority: meta.priority ?? 0,
            energy_cost: Math.max(0, meta.costBase ?? 1),
            max_hits: meta.maxHits ?? null,
            has_additional_effects: meta.hasAdditionalEffects ?? false,
            transmission: meta.transmission ?? 0,
            has_burst: meta.hasBurst ?? false,
            counter_type: meta.counterType ?? '',
            is_combo: meta.isCombo ?? false,
          });
        }
        if (rebuilt.length === 4) {
          try {
            const raw = setCarriedSkills(book.origin, engineHomeIdx, curIdx, JSON.stringify(rebuilt));
            if (raw) {
              engineSnapshot = raw as unknown as BattleSnapshot;
              adoptEngineSnapshot('engine', engineSnapshot);
              pushMirrorNow();
              recovered = true;
            }
          } catch {
            /* 恢复写入失败 ⇒ 维持停发（下一拍重试） */
          }
        }
      }
      if (key !== lastSkillFaceFlapLogged) {
        lastSkillFaceFlapLogged = key;
        diagLog(
          'skill-panel',
          `技能面拒绝：${curName} 目标面 ${checkableAll.length} 技（>4 携带上限，判为累加污染）⇒ 不写引擎`
            + (recovered
              ? `；已按已接受好面整面恢复 4 槽（${goodNames.join('/')}），军师停发交由下一拍校验解除`
              : '（无已接受 4 技好面，等可信面到达）'),
        );
      }
      return recovered;
    }
    const learnset = await learnsetNameSetForPet(curName);
    if (learnset.size > 0) {
      const checkable = targetNames.filter((n) => !n.startsWith('技能（未收录'));
      const outside = checkable.filter((n) => {
        const key = normalizeTradToSimp(catalogNameKey(n));
        if (learnset.has(key)) return false;
        for (const l of learnset) {
          if (Math.abs(l.length - key.length) <= 1 && levenshteinAtMost1(l, key)) return false;
        }
        return true;
      });
      // 2026-11-04 实机（用户报「没带的技能在显示」）：伊兰亚龙 协议携带面 4 技里
      // 「天洪 / 星云漩涡」不在图鉴学习面 ⇒ 旧判据（outside>=2）把**真值面**判成串宠拒写，
      // 引擎保留上一只的技能面 ⇒ 面板显示别家的技。
      // 口径修正：学习面是**策展数据**（血脉/专属技常缺收录），协议携带面是**真值**
      // （ADR-257），策展缺项不得否决真值。串宠的真实形态是「整面几乎全是别家技」
      // （实测 08:52 局 4/4、3/4），故按**比例**判：≥2 条且 ≥60% 才拒。
      const ratio = checkable.length > 0 ? outside.length / checkable.length : 0;
      if (outside.length >= 2 && ratio >= 0.6) {
        const key = `cross-pet:${curName}:${outside.join('|')}`;
        if (key !== lastSkillFaceFlapLogged) {
          lastSkillFaceFlapLogged = key;
          diagLog(
            'skill-panel',
            `技能面串宠防线：${curName} 目标面有 ${outside.length}/${checkable.length} 技不在学习面（${outside.join('、')}）⇒ 判为串宠，拒绝覆盖`,
          );
        }
        return false;
      }
    }
  }

  // 2026-11-01 实机「技能每 5 秒在两组之间跳」：协议携带面在同一宠上出现**两个不同 4 技
  // 集合交替**时（换宠瞬态/动态栏滞后），旧实现每拍都照写 ⇒ 面板技能来回闪。
  // 闸门：与已接受面不同 ⇒ 需**连续两次一致**才接受；期间保持已接受面不动。
  // 例外（视觉佐证优先）：候选与「战斗界面技能栏 OCR」的重叠严格大于已接受面 ⇒ 立即采信
  // （实机两组候选 A=折射/回旋风暴/麻痹/晒太阳 vs B=闪燃/火云车/晒太阳/贪婪，视觉读到
  //  火云车|闪燃|晒太阳 ⇒ B 重叠 3 > A 重叠 1，一次就收敛到 B，不被先到的错组锁死）。
  {
    const book = skillFaceBook.get(curName);
    const candidateKey = targetNames.join('|');
    const acceptedKey = book?.names.join('|') ?? '';
    if (book && acceptedKey !== '' && acceptedKey !== candidateKey) {
      const overlapOf = (names: string[]): number => {
        if (!visionNamesHint || visionNamesHint.length === 0) return 0;
        return names.filter((n) => visionNamesHint.some((v) => nameMatches(n, v))).length;
      };
      const candidateOverlap = overlapOf(targetNames);
      const acceptedOverlap = overlapOf(book.names);
      if (candidateOverlap > acceptedOverlap) {
        diagLog(
          'skill-panel',
          `技能面选源（视觉佐证）：${curName} 候选「${targetNames.join('/')}」与技能栏 OCR 重叠 ${candidateOverlap} > 已接受「${book.names.join('/')}」重叠 ${acceptedOverlap} ⇒ 采信候选`,
        );
        book.pending = null;
        book.strikes = 0;
      } else if (candidateOverlap < acceptedOverlap) {
        // 有视觉佐证且候选更差 ⇒ **直接拒绝**（不是「等二次确认」）：否则两组交替时
        // 错组只要连续出现两拍就会被放进来（视觉明明证伪了它）。
        const key = `veto:${curName}:${candidateKey}`;
        if (key !== lastSkillFaceFlapLogged) {
          lastSkillFaceFlapLogged = key;
          diagLog(
            'skill-panel',
            `技能面选源（视觉佐证否决）：${curName} 候选「${targetNames.join('/')}」与技能栏 OCR 重叠 ${candidateOverlap} < 已接受「${book.names.join('/')}」重叠 ${acceptedOverlap} ⇒ 拒绝覆盖`,
          );
        }
        return false;
      } else {
        if (book.pending === candidateKey) book.strikes += 1;
        else {
          book.pending = candidateKey;
          book.strikes = 1;
        }
        if (book.strikes < 2) {
          const key = `flap:${curName}:${book.pending}`;
          if (key !== lastSkillFaceFlapLogged) {
            lastSkillFaceFlapLogged = key;
            diagLog(
              'skill-panel',
              `技能面抖动抑制：${curName} 候选「${targetNames.join('/')}」与已接受「${book.names.join('/')}」冲突，等二次确认（${book.strikes}/2）——期间保持已接受面`,
            );
          }
          return false;
        }
      }
    }
  }

  // 2026-11-01：**整面写入**（面级重建，多余槽截断）——逐槽写会留下图鉴学习面/进化
  // 追加尾巴（实机：4 真技 + 念力膨胀/球状闪电/花香 = 「技能变图鉴兜底」的直接观感）。
  // 引擎未提供该导出（旧 wasm）时回落逐槽写，保证降级不中断。
  // RM-REC-001（2026-11-10）：来源收窄——source='protocol' ⇒ 协议携带面；'imported' ⇒
  // 带入配置（用户阵容配置面）。两条都是 TruthOrigin 合法通道，按实际来源传参。
  const faceOrigin: TruthOrigin = source === 'protocol' ? 'protocol' : 'config';
  let wrote = 0;
  try {
    const raw = setCarriedSkills(faceOrigin, engineHomeIdx, curIdx, JSON.stringify(targetSnaps));
    if (raw) {
      engineSnapshot = raw as unknown as BattleSnapshot;
      wrote = targetSnaps.length;
    }
  } catch {
    /* 整面写入异常 → 下面回落逐槽写 */
  }
  if (wrote === 0) {
    for (let slot = 0; slot < targetSnaps.length && slot < 7; slot += 1) {
      try {
        const raw = replaceRuntimeSkill(faceOrigin, engineHomeIdx, curIdx, slot, JSON.stringify(targetSnaps[slot]));
        if (raw) {
          engineSnapshot = raw as unknown as BattleSnapshot;
          wrote += 1;
        }
      } catch {
        /* 单槽失败不阻断其余槽 */
      }
    }
  }
  if (wrote > 0) {
    lastSkillRestoreSig = sig;
    lastSkillRestoreAtMs = Date.now();
    skillFaceBook.set(curName, { names: [...targetNames], pending: null, strikes: 0, origin: faceOrigin });
    lastSkillFaceFlapLogged = '';
    adoptEngineSnapshot('engine', engineSnapshot);
    pushMirrorNow();
    diagLog(
      'skill-panel',
      `引擎技能面校正（${source === 'protocol' ? '协议携带' : '带入配置'}）：${curName} 整面写回 ${wrote} 槽（原 ${curNames.join('/') || '-'} → ${targetNames.slice(0, 7).join('/')}）`,
    );
    // 2026-11-01（报障 #53）：写入成功只代表**发了**，引擎面下一拍才可见；期间（以及写入被
    // 引擎侧丢弃/回灌的整段）军师仍会按旧面算。置停发，等下一拍 `need===false` 自愈。
    setSkillFaceStale(true, `${curName} 已写回 ${wrote} 槽，等引擎面生效`);
    // ★ 2026-11-18 局18（ADR-354 F3b）：写入回报成功但引擎面长期不换（局18 全局 12+ 次
    // 「已写回 4 槽，等引擎面生效」循环）——连续 5 次未落地即出一条**取证级诊断**
    //（引擎当前下标/协议出战名/两侧面集合），把「写入被谁吃掉」的证据留在日志里。
    {
      const book = skillFaceBook.get(curName);
      const landN = (book?.landStrikes ?? 0) + 1;
      if (book) book.landStrikes = landN;
      // ADR-459 P0-2：未落地计数改为 5/10/之后每 20 次留痕（重试通道开启后仍要有界）。
      if (landN === 5 || landN === 10 || (landN > 10 && landN % 20 === 0)) {
        const truthActive = getProtocolSideTruth('my')?.activeName ?? '';
        diagLog(
          'skill-panel',
          `技能面未落地×${landN} 取证：${curName} 目标[${targetNames.join('/')}] 引擎[${curNames.join('/')}]`
            + `（curIdx=${curIdx} 协议出战=${truthActive || '-'}；写入成功但引擎面未换——疑似写入被别路回灌或下标错位，留证待引擎侧定位）`,
        );
      }
    }
    return true;
  }
  return false;
}

/**
 * ADR-257 D2：刷新「技能面是否校准」。
 *
 * 判据（只认协议/带入，不认使用率/图鉴）：
 * - 协议出战名与引擎当前出战同名，且 `getProtocolSideTruth('my').skills` ≥4（逐只 f12 /
 *   动态栏 / f25 1..4 的协议面）⇒ 已校准；
 * - 或用户带入配置给当前宠 ≥4 技 ⇒ 已校准；
 * - 否则未校准（引擎面 = 图鉴/使用率推演）⇒ 军师停发。
 *
 * 不改变引擎状态；每轮 poll 调用，状态迁移才留痕（幂等）。
 */
function refreshSkillFaceCalibration(): void {
  if (!engineActive || engineMisaligned || !engineSnapshot) {
    setSkillFaceUncalibrated(false, '引擎未就绪/已错位（停发由错位通道负责）');
    return;
  }
  const mySide = engineSnapshot.sides[engineHomeIdx];
  const curIdx = typeof mySide?.current_idx === 'number' ? mySide.current_idx : 0;
  const curPet = mySide?.pets?.[curIdx];
  const curName = typeof curPet?.name === 'string' ? curPet.name : '';
  const truth = getProtocolSideTruth('my');
  const truthActive = truth?.activeName ?? '';
  const samePet = !!truthActive
    && !!curName
    && [truthActive, ...petAliasCandidatesFor(truthActive)].some((n) => nameMatches(n, curName));
  const protoCount = samePet ? (truth?.skills.length ?? 0) : 0;
  const importedList = getImportedMyPets() ?? [];
  const matchNames = curName ? [curName, ...petAliasCandidatesFor(curName)] : [];
  const imp = importedList.find(
    (p) => p && matchNames.some((n) => catalogNameKey(String(p.name ?? '')) === catalogNameKey(n)),
  ) ?? null;
  const impCount = Array.isArray(imp?.skills) ? (imp!.skills as unknown[]).length : 0;
  // ADR-258：出战身份未确认（0x131a onField 非恰好 1 只）⇒ 即使协议面有 4 技也不得算校准：
  // 那是「某只宠」的面，不保证是场上那只（实机：迪莫/罗隐顶替溯源钟）。
  const activeUnconfirmed = isProtocolActiveUnconfirmed('my');
  // ADR-258：视觉 4 技写回成功（30s 内且同一只）也是确认面——协议只给 2~3 技时视觉是唯一完整来源。
  const visualFace = !!visualFaceConfirmed
    && Date.now() - visualFaceConfirmed.at < 30_000
    && !!curName
    && nameMatches(visualFaceConfirmed.name, curName);
  const confirmed = !activeUnconfirmed && (protoCount >= 4 || impCount >= 4 || visualFace);
  setSkillFaceUncalibrated(
    !confirmed,
    confirmed
      ? `${curName || '?'} 协议 ${protoCount} 技 / 带入 ${impCount} 技${visualFace ? ' / 视觉 4 技已写回' : ''}`
      : activeUnconfirmed
        ? `${curName || '?'} 出战身份未确认（onField 非恰好 1 只）——协议 ${protoCount} 技 / 带入 ${impCount} 技`
        : `${curName || '?'} 协议 ${protoCount} 技 / 带入 ${impCount} 技（未配置队伍且协议携带面未到）`,
  );
}

/**
 * ADR-258（2026-11-02 实机）：**用技能栏 OCR 判定出战宠**。
 *
 * 战斗界面底部 4 格技能栏 = 当前出战宠的真实技能。协议 `0x131a` 的 onField 在部分局
 * 不可信（整队列表 / pos=1 首发位误判 / et=35 串栏）⇒ 用 4 个技能与名单内各宠
 * 学习面做闭集匹配：**唯一最高且 ≥3/4 命中**才认定，避免把别只宠的技能面当场上。
 * 只做身份判定（`noteVisualActivePet` 不产换人行），技能面仍由协议/视觉回写各自消费。
 */
async function identifyActivePetFromSkillBar(visionNames: string[]): Promise<string | null> {
  if (visionNames.length < 4) return null;
  try {
    const [skillList, petCatalog] = await Promise.all([loadSkillCatalog(), loadPetCatalog()]);
    const skillById = new Map(skillList.map((s) => [s.id, s] as const));
    const index = buildCatalogNameIndex(petCatalog);
    const roster = (effectiveRosters()?.my ?? []).filter((n): n is string => !!n);
    let best: { name: string; hits: number } | null = null;
    let second = 0;
    for (const petName of roster) {
      const form = lookupCatalogFuzzy(index, petName)?.form;
      const learnset = new Set(
        (form?.skills ?? []).map((l) => skillById.get(l.skillId)?.name).filter(Boolean) as string[],
      );
      if (learnset.size === 0) continue;
      const hits = visionNames.filter((n) => {
        const key = normalizeTradToSimp(catalogNameKey(n));
        for (const l of learnset) {
          const lk = normalizeTradToSimp(catalogNameKey(l));
          if (lk === key || (Math.abs(lk.length - key.length) <= 1 && levenshteinAtMost1(lk, key))) return true;
        }
        return false;
      }).length;
      if (!best || hits > best.hits) {
        if (best) second = Math.max(second, best.hits);
        best = { name: petName, hits };
      } else {
        second = Math.max(second, hits);
      }
    }
    if (!best || best.hits < 3 || best.hits <= second) {
      diagLog(
        'skill-panel',
        `视觉出战判定跳过（不唯一/不足 3 技）：best=${best ? `${best.name} ${best.hits}/${visionNames.length}` : '-'} second=${second} 原始=${visionNames.join('|')}`,
      );
      return null;
    }
    diagLog(
      'skill-panel',
      `视觉出战判定：${best.name} 匹配 ${best.hits}/${visionNames.length}（次高 ${second}）技能=[${visionNames.join('、')}]`,
    );
    return best.name;
  } catch {
    return null;
  }
}

/**
 * 视觉技能**取样**（批2 v2 · 2026-09-22 起为回写链；**2026-11-10 RM-REC-001 起
 * 不再写引擎**，L1-020 视觉零权级）：战斗界面技能栏（skill_N_name 区域）OCR 结果
 * 只用于①出战身份证据（`postVisionEvidence` / `noteVisualActivePet`，证据通道）、
 * ②驱动协议/带入真值校正（`restoreMyActiveSkillsFromTruth`，合法通道）、③7 技窗口
 * 学习面闭集解析的取样留痕与待对账 claim（量化视觉识别准确率）。
 *
 * 历史行为（已废止）：旧实现把 OCR 解析结果逐槽/整面写进引擎技能面——ADR-258 曾把
 * 「视觉 4 技确认」当有效来源，后被 L1-020（2026-11-06 硬化的零权级口径）与
 * CORR-RECOG-053（2026-11-01「人工明确提级前视觉不得写真值」）取代；本函数的引擎
 * 写入随写入口 `TruthOrigin` 收窄一并移除。恢复条件 = 用户显式声明「视觉可用了」。
 */
async function syncMyActiveSkillsFromVision(field: BattleFieldRecognitionResult): Promise<void> {
  // V45（用户定音需求 2026-09-24）：技能面板识别**不再依赖引擎会话**——面板显示的就是
  // 当前出战精灵的真实技能，识别结果既是技能真值也是出战者判据（双向验证）。
  // 旧实现引擎离线/错位即整段跳过 ⇒ 预估长期「暂无可用预估」。引擎在线时仍走回写。
  if (field.isBannerFrame) return;
  // 2026-10-19：先用协议/带入真值校正引擎（视觉解析前；不依赖本帧 OCR 是否可读）。
  // 2026-11-01：把本帧技能栏 OCR 作为**选源佐证**传进去（两组候选冲突时选与视觉一致的）。
  const visionNames = field.mySkillNames.map((n) => n.trim()).filter(Boolean);
  if (visionNames.length < 2) return;
  // ADR-258：先用品技能栏判定**谁在场上**（协议 onField 不可信时的唯一独立证据）。
  // 必须在 `restoreMyActiveSkillsFromTruth` 之前——否则技能面会写到旧出战宠。
  if (visionNames.length >= 4) {
    const visualActive = await identifyActivePetFromSkillBar(visionNames);
    if (visualActive) {
      // ADR-260 P3：视觉技能栏 → Rust 证据（reducer 仲裁；错识别只降置信度）+
      // 本地 override 兜底（快照下一拍到达前的即时渲染）。
      postVisionEvidence('my', visualActive, 4, 4);
      noteVisualActivePet('my', visualActive);
    }
  }
  // ★ 2026-12-12（issue #142）：视觉链同口径——真写回才作废预览缓存（与协议链一致，
  // 见 runPollCycle 内同 reason 注释）。
  if (await restoreMyActiveSkillsFromTruth(field.mySkillNames)) {
    invalidateDamagePreviewCache('post-restore-skill-face');
  }
  // 2026-10-20（F-165 用户口径）：**7 技窗口**——进化后待选技能时技能栏是 7 格，视觉是唯一
  // 能立刻拿到「进化追加 3 技」的来源（协议动态栏可能还没到）。只在该窗口放宽「视觉让位真值」
  // 闸门，且仍走学习面闭集匹配 + 命中 ≥5 才写。
  const sevenWindow = field.scene === 'battle_7skills' && visionNames.length >= 5;
  if (!engineActive || engineMisaligned || !engineSnapshot) {
    // 无引擎兜底：对**我方名单全部精灵**的学习面做匹配，覆盖最高者 = 出战者判据。
    // 本轮只产出诊断与留痕（校准数据），预览填充待标定帧核对后接线。
    try {
      const [skillList, petCatalog] = await Promise.all([loadSkillCatalog(), loadPetCatalog()]);
      const skillById = new Map(skillList.map((s) => [s.id, s] as const));
      const index = buildCatalogNameIndex(petCatalog);
      const roster = (effectiveRosters()?.my ?? []).filter((n): n is string => !!n);
      let best: { name: string; hits: string[] } | null = null;
      for (const petName of roster) {
        const form = lookupCatalogFuzzy(index, petName)?.form;
        const learnset = new Set(
          (form?.skills ?? []).map((l) => skillById.get(l.skillId)?.name).filter(Boolean) as string[],
        );
        if (learnset.size === 0) continue;
        const hits = visionNames.filter((n) => {
          const key = normalizeTradToSimp(catalogNameKey(n));
          for (const l of learnset) {
            const lk = normalizeTradToSimp(catalogNameKey(l));
            if (lk === key || (Math.abs(lk.length - key.length) <= 1 && levenshteinAtMost1(lk, key))) return true;
          }
          return false;
        });
        if (!best || hits.length > best.hits.length) best = { name: petName, hits };
      }
      if (best && best.hits.length >= 2) {
        diagLog('skill-panel', `面板识别（无引擎兜底）：出战判据=「${best.name}」匹配 ${best.hits.length}/${visionNames.length} 技能=[${best.hits.join('、')}]（原始=${visionNames.join('|')}）`);
        // V49 呈现（用户 2026-09-27：手动刷新要立刻看到结果）：识别质量达门槛
        // （命中 ≥ 半数）才上浮窗提示——低质量不上屏（不猜，L1-019）。
        if (best.hits.length >= Math.ceil(visionNames.length / 2)) {
          void showBriefNote(`技能识别：出战「${best.name}」· ${best.hits.join('、')}`).catch(() => {});
        }
      } else {
        diagLog('skill-panel', `面板识别未命中（原始=${visionNames.join('|')}）——区域标定待核对`);
        void showBriefNote('技能识别未命中（技能区不可读/标定待核对）').catch(() => {});
      }
    } catch { /* 目录加载失败静默（下轮再试） */ }
    return;
  }
  const mySide = engineSnapshot.sides[engineHomeIdx];
  const curIdx = typeof mySide?.current_idx === 'number' ? mySide.current_idx : 0;
  const curPet = mySide?.pets?.[curIdx];
  if (!curPet) return;
  // ── RM-REC-001（2026-11-10）· L1-020 视觉零权级：本函数不再写引擎 ────────────
  // 旧实现把技能栏 OCR 解析结果逐槽/整面写进引擎技能面（含「协议/带入缺席时视觉补缺」
  // 的让位闸）——该来源属证据通道（vision），写入口收窄为必填 TruthOrigin 后编译期即
  // 拒绝；按 L1-020（视觉只允许冲突检测与校准提示，禁止写入任何字段、禁止填补协议
  // 缺口）与 codereview 10.12（缺口不得用视觉补），引擎技能面只由上文
  // restoreMyActiveSkillsFromTruth 的协议携带 / 带入配置两条合法通道校正。
  // 保留：出战身份证据（postVisionEvidence / noteVisualActivePet）与 7 技窗口的
  // 学习面闭集解析 + 待对账 claim（证据通道，量化视觉识别准确率）。
  // 恢复写入的唯一条件 = 用户显式声明「视觉可用了」（L1-020 解锁条款），届时须同步
  // 收敛 RM-REC-001 残留 3/4（Rust SkillFaceSource 语义冲突与人工来源表达）。
  if (!sevenWindow) return;
  try {
    const [skillList, petCatalog] = await Promise.all([loadSkillCatalog(), loadPetCatalog()]);
    // 批6 闭集约束（ADR-034 D5 前置闸门方向）：技能解析候选优先限定**当前精灵学习面**
    //（~10 个）而非全图鉴（数千）——闭集内编辑距离容错的误配空间骤减；全局回退仅留痕。
    // 2026-10-20（F-178 实机「进化后伺机而动/极寒领域/超导必须行动后才出现」）：7 技窗口
    // 出现时引擎当前宠名可能仍是**进化前形态**（协议/引擎尚未换名），只查当前形态学习面
    // ⇒ 进化追加的 3 技全被闭集拒绝，视觉明明读到了也不写回，只能等行动后协议技能栏。
    // 7 技窗口改用**同族全部形态学习面并集**（仍为小闭集，非全图鉴），进化新增技可解析。
    const catalogIndex = buildCatalogNameIndex(petCatalog);
    const curHit = lookupCatalogFuzzy(catalogIndex, curPet.name);
    const curForm = curHit?.form;
    const family = curHit?.family;
    const learnset = sevenWindow && family
      ? Array.from(
          new Map(
            family.forms
              .flatMap((f) => f.skills ?? [])
              .map((l) => [l.skillId, l] as const),
          ).values(),
        )
      : curForm?.skills ?? [];
    const skillById = new Map(skillList.map((s) => [s.id, s] as const));
    const learnsetSkills = learnset
      .map((l) => skillById.get(l.skillId))
      .filter((s): s is (typeof skillList)[number] => s != null);
    const learnsetByName = new Map(
      learnsetSkills.map((s) => [normalizeTradToSimp(catalogNameKey(s.name)), s] as const),
    );
    // 批4 容错解析：精确未命中 → 编辑距离 ≤1（艺术字体单字误读，如「冰雹」→「冰④」）。
    // V12（2026-09-22 实机三局反馈「莫名其妙技能」）：**砍掉全局回退**——旧②在全表
    // 编辑距离撞名（「偷装」「超丝及米唐果」式残串撞中无关技能）直接污染引擎技能栏。
    // 用户口径：视觉在可用前只做取样 ⇒ 写回闸门收紧为**仅学习面闭集**（精确 + ≤1 容错），
    // 学习面未命中 = 取样记录留痕、不写回。
    const resolveSkill = (n: string): (typeof skillList)[number] | null => {
      const key = normalizeTradToSimp(catalogNameKey(n));
      const lexact = learnsetByName.get(key);
      if (lexact) return lexact;
      for (const [k, v] of learnsetByName) {
        if (Math.abs(k.length - key.length) <= 1 && levenshteinAtMost1(k, key)) return v;
      }
      return null; // 学习面未命中：不写回（视觉取样留痕走日志）
    };
    const resolved = visionNames
      .map((n) => resolveSkill(n))
      .filter((s): s is (typeof skillList)[number] => s != null);
    // RM-REC-001（2026-11-10）：取样留痕（同键去重；手动刷新清键强制重记）——
    // 只做校准/量化提示，不写引擎（上文停写注释）。
    const sampleKey = `${curIdx}:${resolved.map((s) => s.id).join(',')}`;
    if (sampleKey !== lastSkillWritebackKey) {
      lastSkillWritebackKey = sampleKey;
      diagLog(
        'auto',
        `[7技窗口] 学习面闭集解析（取样留痕，不写引擎）：${resolved.length}/${visionNames.length}：${resolved.map((s) => s.name).join('、') || '-'}（原始=${visionNames.join('|')}）`,
      );
    }
    // F-167 对账 claim（证据通道）：协议技能栏随后到达时自动比对（一致/差异留痕，协议
    // 优先），用于量化视觉 7 技识别准确率。noteVisionSevenSkillFace（视觉锁面、协议让位）
    // 不再调用——协议无条件高于视觉（CORR-BATTLE-045 修订口径 / L1-020 / RM-REC-001）。
    if (resolved.length >= 5) {
      noteVisionSevenSkillClaim(curPet.name, resolved.map((s) => s.id));
    }
  } catch (e) {
    diagLog('auto', `视觉技能取样异常（不影响推进）：${String(e)}`);
  }
}

/**
 * V50 ↻ 手动刷新场上技能（`purpose='skills_refresh'` 截图的**专用管线**，2026-09-28 实机
 * 反馈修正：旧实现复用热键全链 → 整个面板被刷掉重推）。
 *
 * 只做：截图 → 场景判别（须为战斗技能界面）→ 技能区识别 → `syncMyActiveSkillsFromVision`
 * 回写/出战判据 → brief note 反馈。**不推/不换任何面板、不动会话状态、不触结算兜底**。
 * 由 `assistantLineupFlow` 的 purpose 分支调用（识别中互斥锁在调用方管理）。
 */
export async function refreshMyActiveSkillsFromCapture(cap: {
  path: string;
  data_url: string;
  width: number;
  height: number;
}): Promise<void> {
  try {
    const img = await decodeImage(cap.data_url);
    const regions = await loadCaptureRegions(cap.width, cap.height);
    const det = await detectScene({
      screenshotPath: cap.path,
      regions,
      natW: cap.width,
      natH: cap.height,
      hasBattleContext: session.phase === 'battle',
    });
    if (det.scene !== 'battle' && det.scene !== 'battle_7skills') {
      diagLog('skill-panel', `↻ 技能刷新：当前场景=${det.scene} 非战斗技能界面，跳过`);
      void showBriefNote('技能刷新：当前不在战斗技能界面').catch(() => {});
      return;
    }
    const headIndex = await ensureHeadIndex();
    const { outcome } = await recognizeBattleField({
      imageEl: img,
      natW: cap.width,
      natH: cap.height,
      screenshotPath: cap.path || null,
      regions: regions.filter((r) => r.scene === det.scene),
      scene: det.scene,
      headIndex,
      // ADR-132 P0-③：与主链同口径（视觉 ∪ 协议、槽位对齐；名单源单点 fieldRosterNames）
      myRosterNames: fieldRosterNames('my'),
      enemyRosterNames: fieldRosterNames('enemy'),
      whitelist: getRecognitionWhitelist(),
    });
    if (outcome.kind !== 'success') {
      diagLog('skill-panel', `↻ 技能刷新：战场识别未成功 kind=${outcome.kind} scene=${det.scene}`);
      void showBriefNote('技能刷新失败（技能区不可读）').catch(() => {});
      return;
    }
    const field = outcome.result;
    const visionNames = field.mySkillNames.map((n) => n.trim()).filter(Boolean);
    // 手动刷新 = 用户明确意图 ⇒ 清同键节流，强制重评估（防「上次同结果」吞掉本次刷新）。
    lastSkillWritebackKey = '';
    await syncMyActiveSkillsFromVision(field);
    // 引擎在线路径的回写结果没有独立 brief note（无引擎兜底路径自带）⇒ 补一条事实性反馈。
    if (engineActive && !engineMisaligned && visionNames.length > 0) {
      void showBriefNote(`技能区识别：${visionNames.join('、')}`).catch(() => {});
    }
  } catch (e) {
    diagLog('skill-panel', `↻ 技能刷新异常：${String(e)}`);
    void showBriefNote('技能刷新异常（详见日志）').catch(() => {});
  }
}

/**
 * 敌方视觉揭示（批4 · 2026-09-22 起）：旧实现 OCR 到敌方场上真名即 upsert 换真身
 * （含 F-43⑥c/F-163 协议名单闭集闸与幻影回收）。**2026-11-10（RM-REC-001 · L1-020
 * 视觉零权级）起不再写引擎**——敌方揭示属 L1-020 明列的真值面（首发名单/技能面/出战
 * 判定/敌方揭示），只认协议帧/引擎/用户配置；OCR 即便过名单闭集，「闭集内选名/选槽」
 * 仍是视觉赋值（codereview 10.12：缺口不得用视觉补）。
 * 名单面由 `enforceProtocolEnemyRoster`（协议 0x3bc 名单执行）覆盖，出战位由协议
 * onField 真值注入（ADR-258 R1~R3）负责；本函数仅留取样日志（证据通道）。
 * 恢复条件 = 用户显式声明「视觉可用了」（L1-020 解锁条款）。
 */
async function revealEnemyFromVision(field: BattleFieldRecognitionResult): Promise<void> {
  const ocrName = (field.enemyPetName ?? '').trim();
  if (!ocrName || visionRevealSampleLogged === ocrName) return;
  visionRevealSampleLogged = ocrName;
  diagLog(
    'auto',
    `敌方视觉揭示取样留痕（不写引擎，L1-020 零权级）：OCR「${ocrName}」——名单/出战位以协议链为准`,
  );
}

/** F-40：本局已按协议名单执行过的敌名（幂等去重；新对局随 resetReconcileState 清空）。 */
let protocolEnemyEnforced: string[] = [];

/**
 * 敌方默认技能装配（V13「呈现威胁最高技能」→ ADR-093 携带率序升级，2026-10-10）：
 * 图鉴学习面技能按 wiki PVP 使用率参考携带计数降序 top-4（同分威力降序 → 名称升序），
 * 参考零命中回退图鉴威力降序（V13 口径）；「撞击」占位名两档都滤（用户口径不变）。
 * 使用率参考 = 第三方聚合样本（DBT-DATA-024），仅作「常见配装」假设不做实证声明。
 */
async function enemyDefaultSkillIds<T extends { id: number; name: string; power?: number | null }>(
  form: PetFormEntry,
  skillById: Map<number, T>,
): Promise<number[]> {
  const ref = await seedDataSource.loadTrainingReference().catch(() => null);
  const scene = ref ? getFormTrainingRef(ref, form)?.scenes?.pvp : undefined;
  const usage = scene && scene.skills.length > 0
    ? new Map(scene.skills.map((s) => [s.id, s.count]))
    : null;
  const pool = form.skills
    .map((l) => skillById.get(l.skillId))
    .filter((x): x is T => x != null && x.name !== '撞击');
  // ★ ADR-439 D3（2026-12-01 定因）：`pets.json` 学习面 89.8% 形态整表重复（同一技能 link
  // 出现两次）⇒ 不按 id 去重时 top-4 会装成 [热砂, 热砂, 天光, 天光]。此处按 id 唯一化
  // （数据层修复上线前的双保险，且对任何来源的重复 link 都成立）。
  const unique: T[] = [];
  const seenIds = new Set<number>();
  for (const s of pool) {
    if (seenIds.has(s.id)) continue;
    seenIds.add(s.id);
    unique.push(s);
  }
  const hits = unique.reduce((n, s) => n + ((usage?.get(s.id) ?? 0) > 0 ? 1 : 0), 0);
  const sorted = usage && hits > 0
    ? [...unique].sort((a, b) => (usage.get(b.id) ?? 0) - (usage.get(a.id) ?? 0)
        || (b.power ?? 0) - (a.power ?? 0) || a.name.localeCompare(b.name))
    : [...unique].sort((a, b) => (b.power ?? 0) - (a.power ?? 0));
  return sorted.slice(0, 4).map((x) => x.id);
}

/**
 * F-40 槽位决策（**纯函数**，供 smoke 直测）：名单外名字应换入引擎敌侧哪个槽。
 * 占位/空名槽（「未知精灵N」——大师段敌不可见的常态）优先，其次幻影槽（与任何名单名
 * 都无闭包关系）；场上槽避让（存在非场上候选时不选场上，防中途换血打断推演）；返回
 * kind 供留痕；无可落槽 idx=-1（6 槽均被名单闭包占用）。
 */
export function pickEnforceTargetSlot(
  pets: ReadonlyArray<{ name: string | null }>,
  belongsToRoster: (petName: string) => boolean,
  currentIdx: number,
): { idx: number; kind: 'placeholder' | 'phantom' | 'none' } {
  const placeholder: number[] = [];
  const phantom: number[] = [];
  pets.forEach((p, i) => {
    const pn = typeof p?.name === 'string' ? p.name : '';
    if (!pn || pn.startsWith('未知精灵')) {
      placeholder.push(i);
      return;
    }
    if (!belongsToRoster(pn)) phantom.push(i);
  });
  const ordered: Array<{ idx: number; kind: 'placeholder' | 'phantom' }> = [
    ...placeholder.filter((i) => i !== currentIdx).map((idx) => ({ idx, kind: 'placeholder' as const })),
    ...phantom.filter((i) => i !== currentIdx).map((idx) => ({ idx, kind: 'phantom' as const })),
  ];
  if (ordered.length > 0) return ordered[0];
  if (placeholder.includes(currentIdx)) return { idx: currentIdx, kind: 'placeholder' };
  if (phantom.includes(currentIdx)) return { idx: currentIdx, kind: 'phantom' };
  return { idx: -1, kind: 'none' };
}

/**
 * 协议名单强制执行（F-40 · 2026-10-07）——军师敌方预测越池根治。
 *
 * 根因链（ov_320/470 实证）：播种名册 = 视觉∪白名单（**视觉槽优先**），视觉误识别
 * （黑猫巫师→黑猫密探、白金独角兽→彩虹独角兽）或名单晚到 ⇒ 引擎敌侧带「错名真身」上桌；
 * `battle_apply_protocol_truth` 只做互为包含**改名**，完全不同名不命中；敌方揭示链只换
 * 「未知精灵」占位槽 ⇒ 错名真身整局滞留板凳，敌方 MCTS 把幻影宠当换人目标 ⇒ 预测行
 * 出现阵容外精灵名。
 *
 * 修法：协议确证名单（`getProtocolConfirmedNames`，0x132c 物种名优先/0x3bc 兜底）为
 * 敌方阵容唯一权威——名单内名字在引擎敌侧无匹配槽（互含/近形/同进化家族闭包，进化或
 * 首领化改名不误杀）⇒ 按图鉴常见配置 upsert 换入幻影槽（**占位槽优先**，其次与任何
 * 名单名都无闭包关系的槽）。配置近似与批4 敌方揭示同源（L1-019 登记债：收敛路径 =
 * 横幅技能事件 replace_runtime_skill 逐步校正）。每名一次幂等、全部留痕；引擎错位降级
 * 中跳过（错位探针会重启校正，不抢跑换血）。
 */
async function enforceProtocolEnemyRoster(): Promise<void> {
  if (!engineActive || engineMisaligned || !engineSnapshot) return;
  const roster = getProtocolConfirmedNames('enemy').map((n) => n.trim()).filter(Boolean);
  if (roster.length === 0) return;
  const enemyIdx = 1 - engineHomeIdx;
  const pending = roster.filter((n) => !protocolEnemyEnforced.includes(n));
  if (pending.length === 0) return;
  try {
    const [catalog, skillList] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
    const byName = buildCatalogNameIndex(catalog);
    const skillById = new Map(skillList.map((x) => [x.id, x] as const));
    const familyIdOf = (name: string): number | null => lookupCatalogFuzzy(byName, name)?.family.id ?? null;
    // 家族 id 记忆化（lookupCatalogFuzzy 未命中会全表模糊扫，防每帧 O(宠×名单) 次扫描）。
    const familyMemo = new Map<string, number | null>();
    const familyId = (name: string): number | null => {
      if (!familyMemo.has(name)) familyMemo.set(name, familyIdOf(name));
      return familyMemo.get(name) ?? null;
    };
    const rosterFamilyIds = new Set(roster.map((n) => familyId(n)).filter((f): f is number => f != null));
    // 2026-11-10（实机「敌方明明已出场还是未知」）：协议已给出敌方出战位时，先按该槽对齐。
    // 旧落槽策略一律「避让当前槽」⇒ 6 槽全占位时先把 0..4 填满、把出战槽留成「未知精灵1」，
    // 名单不足 6 时永远补不上；面板/伤害预估整局按占位算。出战位是协议真值，不避让。
    // ADR-444 D2.4：`activeSlot` 是 **0 基名单槽**（Rust 投影）；旧实现按 1..6 换算
    // ⇒ 槽 0 被丢、槽 5 映射到 4。越界/未判定 ⇒ -1（不猜）。
    const protoActiveSlot = (() => {
      const a = getProtocolTruth().enemy?.activeSlot ?? -1;
      return a >= 0 && a <= 5 ? a : -1;
    })();
    const activeName = protoActiveSlot >= 0 ? roster[protoActiveSlot] ?? '' : '';
    const orderedPending = activeName
      ? [activeName, ...pending.filter((n) => n !== activeName)]
      : pending;
    for (const name of orderedPending) {
      // 每帧重读引擎敌侧（上一名换入后快照已变；局部引用防陈旧）。
      const side = engineSnapshot.sides[enemyIdx];
      const pets = side?.pets ?? [];
      if (pets.length === 0) return;
      const curIdx = typeof side?.current_idx === 'number' ? side.current_idx : 0;
      const hit = lookupCatalogFuzzy(byName, name);
      if (!hit) {
        protocolEnemyEnforced.push(name);
        diagLog('auto', `名单执行跳过：敌名「${name}」图鉴未命中（幻影保持，等揭示链）`);
        continue;
      }
      // 已在场（名字互含/近形，或同进化家族=进化/首领化改名）⇒ 记账不换。
      const present = pets.some((p) => {
        const pn = typeof p?.name === 'string' ? p.name : '';
        return pn && (nameMatches(pn, name) || familyId(pn) === hit.family.id);
      });
      if (present) {
        // ★ ADR-362（局22 实机「使用率最高的技能一次都没呈现 + 敌方→我方无伤害数字」）：
        // 名字已在场 ≠ 技能面已就绪。大师以下敌方槽常由名单只带**名字**播种（无技能），
        // 旧实现 present 直接记账跳过 ⇒ 该槽整局「配置未知」⇒ 敌方技能无法估伤。
        // 现：该槽真实技能为空 ⇒ 补**先验面**（使用率 top-4 → 威力序，来源标记推断），
        // 保留原 HP/状态（upsert 后立即真值重注入校准）。
        const presentPet = pets.find((p) => {
          const pn = typeof p?.name === 'string' ? p.name : '';
          return pn && (nameMatches(pn, name) || familyId(pn) === hit.family.id);
        });
        const presentIdx = presentPet ? pets.indexOf(presentPet) : -1;
        if (presentIdx >= 0 && needsPriorSkillFace((presentPet?.skills ?? []).map((s) => s?.name))) {
          const defaultSkillIds = await enemyDefaultSkillIds(hit.form, skillById);
          const petObj = mergeObservedSkills(
            toWasmPetForm(
              hit.form,
              null,
              skillById,
              undefined,
              null,
              defaultSkillIds,
              undefined,
              hit.family.forms,
              undefined,
              // 敌方观测：血脉未知保持 None（D5 禁注入协议 f47，亦不伪装本系）。
              false,
            ) as unknown as Record<string, unknown>,
            presentPet,
          );
          const rawPrior = upsertSidePet('protocol', enemyIdx, presentIdx, JSON.stringify(petObj));
          if (rawPrior) {
            engineSnapshot = rawPrior as unknown as BattleSnapshot;
            diagLog(
              'auto',
              `敌方先验技能面：敌槽 ${presentIdx}「${name}」补 ${defaultSkillIds.length} 技`
                + `（使用率 top-4 → 威力序；来源=推断，随施放观测校正）`,
            );
            // upsert 重建了整只宠物 ⇒ 立即按协议真值回写 HP/等级（防预估按满血算）。
            try {
              flushEngineTruthNow(true);
            } catch {
              /* 注入失败不影响主链，下次轮询会再校 */
            }
          }
        }
        protocolEnemyEnforced.push(name);
        continue;
      }
      // 目标槽：占位槽优先，其次幻影槽；场上槽避让（非唯一候选不选，防中途换血打断推演）。
      // **协议出战位例外**：该名就是协议报告的出战宠 ⇒ 直接写它自己的槽（占位才写），
      // 不参与"避让当前槽"（否则出战槽永远停在「未知精灵N」）。
      let target = pickEnforceTargetSlot(
        pets,
        (pn) => roster.some((n) => nameMatches(pn, n)) || rosterFamilyIds.has(familyId(pn) ?? -1),
        curIdx,
      );
      if (protoActiveSlot >= 0 && activeName === name) {
        const p = pets[protoActiveSlot];
        const pn = typeof p?.name === 'string' ? p.name : '';
        if (!pn || pn.startsWith('未知精灵')) {
          target = { idx: protoActiveSlot, kind: 'placeholder' };
        }
      }
      if (target.idx < 0) {
        protocolEnemyEnforced.push(name);
        diagLog('auto', `名单执行跳过：敌名「${name}」无可落槽（6 槽均被名单闭包占用）`);
        continue;
      }
      // V13 同口径 → ADR-093 携带率序（PVP 使用率参考 top-4，零命中回退威力降序；
      // 滤「撞击」占位名——用户口径不变）。
      const defaultSkillIds = await enemyDefaultSkillIds(hit.form, skillById);
      const petObj = mergeObservedSkills(
        toWasmPetForm(
          hit.form,
          null,
          skillById,
          undefined,
          null,
          defaultSkillIds,
          undefined,
          hit.family.forms,
          undefined,
          // 敌方观测：血脉未知保持 None（D5 禁注入协议 f47，亦不伪装本系）。
          false,
        ) as unknown as Record<string, unknown>,
        pets[target.idx],
      );
      const raw = upsertSidePet('protocol', enemyIdx, target.idx, JSON.stringify(petObj));
      if (raw) {
        engineSnapshot = raw as unknown as BattleSnapshot;
        // P2 修正（2026-10-07 只读审查）：仅成功才记账——失败不推入账本（下帧重试），
        // 日志不再出现「未生效却报成功」的假阳性。
        protocolEnemyEnforced.push(name);
        diagLog(
          'auto',
          `名单执行（F-40）：敌名「${name}」→ 敌槽 ${target.idx} 换真身（${target.kind === 'placeholder' ? '占位槽' : '幻影槽'}；参考档常见配装；预测采样收敛回名单内）`,
        );
      } else {
        diagLog('auto', `名单执行失败：敌名「${name}」upsert 未生效（本帧不记账，下帧重试）`);
      }
    }
    // F-43⑥c 残留幻影驱逐：名单全数在场后，板凳/场上仍可能滞留「名单闭包外真名宠」
    //（播种/揭示链历史带入——原位降为占位；引擎已排除占位出换人目标 ⇒ 预测与展示不再
    // 出现幻影名，占位随揭示链换真身）。幂等：占位名跳过；名单未知（<6）整段跳过。
    if (roster.length >= 6) {
      for (let i = 0; i < (engineSnapshot.sides[enemyIdx]?.pets ?? []).length; i += 1) {
        const p = engineSnapshot.sides[enemyIdx]?.pets?.[i];
        const pn = typeof p?.name === 'string' ? p.name : '';
        if (!pn || pn.startsWith('未知精灵')) continue;
        if (roster.some((n) => nameMatches(pn, n)) || rosterFamilyIds.has(familyId(pn) ?? -1)) {
          continue;
        }
        try {
          const raw = upsertSidePet('protocol', enemyIdx, i, JSON.stringify({
            name: `未知精灵${i + 1}`,
            types: ['normal'],
            hp: 120,
            skills: [],
            is_placeholder: true,
          }));
          if (raw) engineSnapshot = raw as unknown as BattleSnapshot;
          diagLog(
            'auto',
            `幻影驱逐（F-43⑥c）：敌槽 ${i}「${pn}」不在名单闭包 → 降为占位（预测换人目标+展示双双出清）`,
          );
        } catch (e) {
          diagLog('auto', `幻影驱逐异常（敌槽 ${i}，不影响推进）：${String(e)}`);
        }
      }
    }
  } catch (e) {
    diagLog('auto', `名单执行异常（不影响推进）：${String(e)}`);
  }
}

/** 归一化名字两两比对（key 相等或包含；与旧 same 判定同源）。 */
/** F-46⑥：敌宠 → 已观测技能名列表（幂等累积；新对局随 resetReconcileState 清空）。 */
const enemyObservedSkillsByPet = new Map<string, string[]>();
/**
 * 2026-10-13 随机技能闸（用户口径「技能释放不完全和精灵绑定」）：随机技三类——
 * 随机自己未携带的技能 / 随机敌方精灵的技能 / 随机我方其他精灵的技能——**单次施放
 * 观测 ≠ 携带证据**（施放可能随机出别人技能）。同宠同技能**两次独立观测**才入池
 * 写回引擎；首次观测只记账留痕（计数），不写技能槽。
 */
const enemyObservedSkillCounts = new Map<string, Map<string, number>>();

/**
 * F-46⑥ 敌方观测技能回写（2026-10-07 深夜用户验收）：协议施放判为敌方且图鉴在册的技能
 * → 引擎敌宠技能槽——**首个非观测槽**原位替换（名单执行带入的「图鉴威力前四」兜底让位
 * 给实际观测技）。敌方技能区/伤害预估从此呈现「对面实际用过什么」而非兜底集合。
 * pet 名可用按名定位，空名落当前出战位（F-44 出战位激活后即真实 caster）。
 */
async function syncEnemyObservedSkills(): Promise<void> {
  if (!engineActive || !engineSnapshot) return;
  const queue = drainEnemyObservedSkills();
  if (queue.length === 0) return;
  const enemyIdx = 1 - engineHomeIdx;
  try {
    const skillList = await loadSkillCatalog();
    const byId = new Map(skillList.map((s) => [s.id, s] as const));
    // 2026-10-20（F-154 实机）：**协议名优先**解析观测技，id 只作兜底。
    // ① 7140330 一类图鉴行会重名/错名（实机 7130330 图鉴写「虫蛊」、协议真名「振翅」⇒
    //    旧 byId 把「虫蛊」写到飞飞钥，用户「飞飞钥没有使用虫蛊」）；
    // ② 应对变体（7021131「应对！吓退」）图鉴无该 id ⇒ 旧实现直接丢弃，铠甲虫永远学不到
    //    吓退。名字归一（剥「应对！」前缀 / 去「（X系）」后缀 / 繁简）后按名字命中基名条目。
    const normObsName = (s: string): string =>
      normalizeTradToSimp(
        catalogNameKey(s.replace(/^应对！/, '').replace(/（[^）]*）\s*$/, '').trim()),
      );
    const byName = new Map(skillList.map((s) => [normObsName(s.name), s] as const));
    let adds = 0;
    let writes = 0;
    for (const obs of queue) {
      const idHit = byId.get(obs.skillId);
      const nameHit = byName.get(normObsName(obs.name));
      const entry = nameHit ?? idHit;
      if (!entry) continue;
      if (nameHit && idHit && nameHit.id !== idHit.id) {
        diagLog(
          'auto',
          `观测技解析口径冲突：id=${obs.skillId} 图鉴名「${idHit.name}」≠ 协议名「${obs.name}」⇒ 以协议名为准（图鉴该 id 行待核）`,
        );
      }
      const side = engineSnapshot.sides[enemyIdx];
      if (!side) break;
      const curIdx = typeof side.current_idx === 'number' ? side.current_idx : 0;
      let petIdx = curIdx;
      if (obs.pet) {
        const hit = side.pets.findIndex(
          (p) => typeof p?.name === 'string' && nameMatches(p.name, obs.pet),
        );
        if (hit >= 0) petIdx = hit;
      }
      const pet = side.pets[petIdx];
      const petName = typeof pet?.name === 'string' ? pet.name : '';
      if (!petName) continue;
      // ADR-132 F-98（2026-10-16）：键 = **宠物名**（旧实现含 petIdx——引擎位次/改名会让
      // 计数与已入池列表断续重置，实机 210206「火焰箭」二次观测仍报 1/2 = 键漂移实证）。
      const key = petName;
      const list = enemyObservedSkillsByPet.get(key) ?? [];
      if (list.some((n) => nameMatches(n, entry.name))) continue;
      // ADR-132 F-98（2026-10-16 用户口径更新，实机 08:1x 批）：**首见即入池**——旧
      // 「随机技能闸 1/2（二次独立观测才写回）」造成敌方技能长期只有 1-2 技（回合动态已
      // 暴露 8+ 技而预估区仍只显 1 技；信念链对未携带技的伤害观测整片
      // 「rejected skill not carried by attacker」）。用户口径：该宠实际用过该技能 ⇒
      // 预测价值优先（随机技误入由「同宠同技去重 + 只替换非观测槽」控制；观测次数仍
      // 记账留痕供回溯与后续口径调整）。
      const counts = enemyObservedSkillCounts.get(key) ?? new Map<string, number>();
      enemyObservedSkillCounts.set(key, counts);
      const seen = (counts.get(entry.name) ?? 0) + 1;
      counts.set(entry.name, seen);
      if (seen === 1) {
        diagLog(
          'auto',
          `敌方观测技能入池（首见即入 · F-98）：${obs.pet || '出战位'}施放过【${entry.name}】——写入引擎预测槽（真值观测，非推断）`,
        );
      }
      list.push(entry.name);
      enemyObservedSkillsByPet.set(key, list);
      adds += 1;
      // 首个「非观测技」槽替换；全是观测技 ⇒ 追加到末槽（≤7）。
      const skillsNow = pet.skills ?? [];
      // 2026-10-31（用户报障 51/52 面板出现「吓退/虫群过境/吓退/虫群过境」双份）：
      // 观测技**已存在于该宠技能面任意槽**时不再写——旧实现只按 slot 顺序替换，
      // 命中槽外的同名默认配装会被再写一份（观测 1 次 = 技能面 2 行）。
      // 观测名已入 `list`（上文）⇒ 后续补缺仍按观测面判定，无需重复记账。
      if (skillsNow.some((s) => nameMatches(s.name, entry.name))) {
        if (seen === 1) {
          diagLog(
            'auto',
            `敌方观测技已在技能面（不重复写）：${obs.pet || petName}【${entry.name}】——默认配装/协议面已含该技`,
          );
        }
        continue;
      }
      let slot = skillsNow.findIndex(
        (s) => !list.some((n) => nameMatches(n, s.name)),
      );
      if (slot < 0) slot = Math.min(skillsNow.length, 6);
      const snap = {
        name: entry.name,
        power: entry.power ?? 0,
        type: entry.type,
        category: entry.category,
        priority: entry.priority,
        // 能耗真值透传（2026-10-31）：0 能耗技能保留 0（贮藏 0 能耗计数依赖它）。
        energy_cost: Math.max(0, entry.costBase),
        max_hits: entry.maxHits,
        has_additional_effects: entry.hasAdditionalEffects,
        transmission: entry.transmission,
        has_burst: entry.hasBurst,
        counter_type: entry.counterType,
        is_combo: entry.isCombo,
        is_interrupt: entry.isInterrupt,
        is_charge_skill: entry.isChargeSkill,
        is_swift: entry.isSwift,
        is_common: entry.isCommon,
        qiao_bian_scope: entry.qiaoBianScope,
      };
      const raw = replaceRuntimeSkill('protocol', enemyIdx, petIdx, slot, JSON.stringify(snap));
      if (raw) {
        engineSnapshot = raw as unknown as BattleSnapshot;
        writes += 1;
      }
      diagLog(
        'auto',
        `敌方观测技能回写（F-46⑥）：${obs.pet || '出战位'}习得【${entry.name}】→ 敌槽 ${petIdx} 技能位 ${slot}（兜底让位；累计 ${list.length} 技）`,
      );
    }
    if (adds > 0) {
      diagLog('auto', `敌方观测技能回写合计：新增 ${adds} 技 / 写入 ${writes} 槽`);
    }
    // 2026-10-19：回写后立即刷新镜像/预估（旧实现只改 engineSnapshot，等下一次推送
    // 才更新；用户悬停观测技恰好落在窗口内 ⇒「引擎预估缺失」）。
    if (writes > 0) {
      adoptEngineSnapshot('engine', engineSnapshot);
      pushMirrorNow();
    }
  } catch (e) {
    diagLog('auto', `敌方观测技能回写异常（不影响推进）：${String(e)}`);
  }
}
/** 编辑距离 ≤1（提前剪枝；banner parser 同款语义，治艺术字体单字误读）。 */
function levenshteinAtMost1(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.length - short.length > 1) return false;
  if (long.length === short.length) {
    let diff = 0;
    for (let i = 0; i < short.length; i += 1) {
      if (short[i] !== long[i] && (diff += 1) > 1) return false;
    }
    return true;
  }
  let i = 0;
  let j = 0;
  let skip = 0;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i += 1;
      j += 1;
    } else {
      skip += 1;
      j += 1;
      if (skip > 1) return false;
    }
  }
  return true;
}

function nameMatches(a: string, b: string): boolean {
  // 批4：两侧同做繁→简归一化（偶发繁形输出）+ 编辑距离 ≤1 容错——**游戏艺术字体**
  // 让 OCR 系统性单字误读（用户口径 2026-09-22：都是简体、字体是游戏字体；实机
  // 「水灵」被连换 3 次即此）。包含式匹配保留（截断/前缀场景）。
  const ka = normalizeTradToSimp(catalogNameKey(a));
  const kb = normalizeTradToSimp(catalogNameKey(b));
  if (ka === kb || ka.includes(kb) || kb.includes(ka)) return true;
  if (Math.abs(ka.length - kb.length) > 1) return false;
  return levenshteinAtMost1(ka, kb);
}

/**
 * 带入/识别冲突纠错（批2 重做，2026-09-22 实机教训；**2026-11-10 RM-REC-001 起
 * 不再写引擎**，L1-020 视觉零权级）。
 *
 * 旧实现：OCR 我方场上名不在引擎 roster（且过协议名单闭包闸）时 upsert 换入带入队
 * 配置 / 图鉴默认面——身份选择与触发均来自视觉，属「以视觉补真值缺口」（codereview
 * 10.12 P0 形态）。协议侧已有合法覆盖：带入队经 `applyImportedTeamToEngine`（按协议
 * 名单槽位映射写入，origin='config'）、名单/出战位经协议真值链。
 * 本函数停写后仅留一条取样日志（证据通道）；恢复条件 = 用户显式声明
 * 「视觉可用了」（L1-020 解锁条款），届时须同步收敛 RM-REC-001 残留 3/4。
 */
async function reconcileMySideWithVision(field: BattleFieldRecognitionResult): Promise<void> {
  const ocrRaw = (field.myPetName ?? '').trim();
  if (!ocrRaw || visionRevealSampleLogged === `my:${ocrRaw}`) return;
  visionRevealSampleLogged = `my:${ocrRaw}`;
  diagLog(
    'auto',
    `我方视觉纠错取样留痕（不写引擎，L1-020 零权级）：OCR「${ocrRaw}」——带入/名单以协议链与带入配置链为准`,
  );
}

/** 单回合是否失配（对齐 Android probeFieldMisalignment 的布尔面；等价 `judgeFieldAlignment().mismatched`）。 */
export function fieldMisalignmentDetected(
  field: BattleFieldRecognitionResult,
  snapshot: BattleSnapshot,
  homeIdx: number,
  rosters: AutoRosters | null,
): boolean {
  return judgeFieldAlignment(field, snapshot, homeIdx, rosters).mismatched;
}

/** 错位探针状态（P0-5；纯 reducer 输入/输出，见 nextMisalignProbe）。 */
export interface MisalignProbeState {
  /** 连续失配回合数（达 MISMATCH_DEGRADE_TURNS 置降级）。 */
  streak: number;
  /** 降级态下连续匹配回合数（达 MISMATCH_RECOVER_TURNS 复位降级）。 */
  recoverStreak: number;
  /** 错位降级态。 */
  degraded: boolean;
}

/** 探针迁移动作（调用方据此显式上报：none / degrade / recover）。 */
export type MisalignProbeAction = 'none' | 'degrade' | 'recover';

/**
 * 纯函数：错位探针状态迁移（P0-5 降级可逆；ADR-014 AD-6「兜底必须双向」「同场不可复位」缺陷修复）。
 *
 * - 失配：连击 +1，达阈值置降级；降级态下失配仅续计（不重复上报 degrade）。
 * - 一致：非降级态直接清零；**降级态**累计 recoverStreak，连续达 MISMATCH_RECOVER_TURNS
 *   ⇒ recover（复位降级 + 两侧连击清零，恢复引擎推进）。
 * - **不可比**（无证据，`MisalignEvidence = 'incomparable'`）：非降级态与「一致」同效（清零）；
 *   **降级态下原样保持**（不推进回升、也不清零）——回升必须有正向一致证据，禁止无证据复位。
 *
 * 回升以一致性为门禁（见 MISMATCH_RECOVER_TURNS 注释）；回升后连击归零 ⇒ 单回合失配不会
 * 立即二次降级（抗抖动，避免「降级 ⇄ 回升」逐回合翻转）。
 */
export function nextMisalignProbe(
  state: MisalignProbeState,
  evidence: MisalignEvidence,
): { state: MisalignProbeState; action: MisalignProbeAction } {
  if (evidence === 'mismatch') {
    const streak = state.streak + 1;
    const degraded = state.degraded || streak >= MISMATCH_DEGRADE_TURNS;
    return {
      state: { streak, recoverStreak: 0, degraded },
      action: degraded && !state.degraded ? 'degrade' : 'none',
    };
  }
  if (!state.degraded) {
    return { state: { streak: 0, recoverStreak: 0, degraded: false }, action: 'none' };
  }
  if (evidence === 'incomparable') return { state, action: 'none' };
  const recoverStreak = state.recoverStreak + 1;
  if (recoverStreak >= MISMATCH_RECOVER_TURNS) {
    return { state: { streak: 0, recoverStreak: 0, degraded: false }, action: 'recover' };
  }
  return { state: { streak: 0, recoverStreak, degraded: true }, action: 'none' };
}

/**
 * 探针落点：失配 → 连击累计，达阈值置降级（停引擎推进回落展示层）；匹配 → 清零。
 * P0-5：降级态下本函数**继续被调用**（调用点不再早退），连续匹配达阈值即回升；
 * 降级 / 回升均为状态节点，经 diagLog 显式上报（落 `assistant.log`，禁静默，AD-014 AD-6）。
 */
function probeFieldMisalignment(field: BattleFieldRecognitionResult): void {
  if (!engineSnapshot) return;
  // P0-5 补强：三态证据（失配 / 一致 / 不可比）——「不可比 ≠ 一致」，
  // 无证据回合在降级态下不推进回升（防识别全盲自证一致假回升）。
  const verdict = judgeFieldAlignment(field, engineSnapshot, engineHomeIdx, autoRosters);
  const visionEvidence: MisalignEvidence = !verdict.comparable
    ? 'incomparable'
    : verdict.mismatched
      ? 'mismatch'
      : 'match';
  // E-15 协议真值兜底通道（2026-09-21 接线）：视觉不可比时由协议回合观测补位判定
  // （judgeProtocolAlignment，容差 ±1 回合且 ≤8s 新鲜；capture 非 running = 协议缺席 ⇒ 不可比）。
  const protocolEvidence = judgeProtocolAlignment(
    getProtocolSnapshot(),
    engineSnapshot.turn ?? null,
    Date.now(),
  );
  if (visionEvidence === 'incomparable' && protocolEvidence !== 'incomparable') {
    diagLog(
      'auto',
      `E-15 协议真值补位：视觉不可比，协议回合观测 turn=${getProtocolSnapshot().turnHint} → ${protocolEvidence}`,
    );
  }
  const evidence = resolveMisalignEvidence(visionEvidence, protocolEvidence);
  const next = nextMisalignProbe(
    { streak: misalignStreak, recoverStreak: misalignRecoverStreak, degraded: visualMisaligned },
    evidence,
  );
  misalignStreak = next.state.streak;
  misalignRecoverStreak = next.state.recoverStreak;
  // ADR-459 P0-1：视觉探针只拥有 `visualMisaligned`；`engineMisaligned` 是派生量
  // （视觉 ∪ Rust 收束点结论），不得在此直接写。
  visualMisaligned = next.state.degraded;
  recomputeEngineMisaligned();
  // M2 2-3（ADR-044 D3）：降级/回升同步到镜像 → 军师停发/恢复（内部等值守卫，幂等）
  // 2026-11-01：改经 syncAdviceDegraded 单点派生——错位恢复不得把「技能面未落地」的停发一起清掉。
  syncAdviceDegraded();
  if (next.action === 'degrade') {
    diagLog(
      'auto',
      `批10B-6 错位探针：识别场上精灵 vs 引擎 active 连续 ${misalignStreak} 回合失配（≥${MISMATCH_DEGRADE_TURNS}），降级展示层推进`,
    );
  } else if (next.action === 'recover') {
    diagLog(
      'auto',
      `P0-5 错位回升：降级态下连续 ${MISMATCH_RECOVER_TURNS} 回合识别与引擎 active 一致，复位降级恢复引擎推进（同场可复位）`,
    );
  }
}

// F-45⑨（2026-10-07 深夜用户裁定「不要自动结束对局」）：原 `recognizeResultFrame`
//（视觉结算帧 → 名字匹配胜负 → settleBattle）已整体停用并移除——切后台时画面不再是
// 游戏，桌面内容被连判 2 帧结算界面 ⇒ 自动 draw 落库（第二局 1 回合被记平局的实锤）。
// 对局结束唯一权威 = 协议 0x132c battle_settle（onProtocolSettle 链）。实现保留于
// git 历史（本提交的父提交），如需恢复须先解决「游戏前台门禁」。

/**
 * ENDED 收尾：写对局历史（assistant_sim 桶 + assistantGuided=1，桌面无 floating_assistant
 * 上传白名单值，归 assistant_sim 语义桶）→ 引擎会话清理 → **隐藏浮窗战斗卡**（结算即隐藏，
 * 对齐 Android MainActivity battle_result → hideBattleOverlay）→ **收尾自动循环**（球转灰，
 * 对齐 disableAutoTracking）→ 模板热更第二触发点（9A-5④，Android MainActivity.kt:1434 同源）。
 * 抑制释放 = session.inBattle 随 finish 置 false（9B 样本贡献链消费点）。
 */
/**
 * ADR-048 F-5 / §6.6：悬浮助手结算后扣费（洛奕币）。
 *
 * 三端一致性的补齐项——此前**只有 Android 扣费**，Windows 用户可免费使用「唯一付费点」，
 * 与 ADR-048 AD-7 商业化锚定冲突（营收漏口）。本函数使其与 Android 同源同语义：
 * - **金额由服务端决定**（只传 `reason`，不硬编码价格，L1-018）；
 * - **幂等键** `floating_{endedAt}`——同一局重放不重复扣（对齐 Android 的 reference_id 语义）；
 * - 成功 → 「洛奕币 -N」；余额不足 → 「洛奕币余额不足」+ 埋 `assistant_coin_insufficient`；
 *   **未登录/失败一律静默**（对齐 Android「静默失败不阻断」）。
 *
 * 文案与 Android `core/common/CoinTip` 逐字对齐（用户 2026-08-25 要求统一轻提示）。
 */
async function chargeAssistantUsage(endedAt: number): Promise<void> {
  try {
    const outcome = await deductCoins('floating_assistant', `floating_${endedAt}`);
    if (outcome.ok) {
      if (outcome.result.deducted > 0) {
        await showBriefNote(i18n.t('win_assistant_coin_spent', { amount: outcome.result.deducted }));
      }
      return;
    }
    if (outcome.reason === 'insufficient_balance') {
      await showBriefNote(i18n.t('win_assistant_coin_insufficient'));
      // 扣币制下最重要的转化信号：用户已认可价值、被货币门槛拦住。
      trackEvent(TrackEvents.ASSISTANT_COIN_INSUFFICIENT, {
        ...(outcome.balance !== null ? { balance: outcome.balance } : {}),
      });
    }
    // not_logged_in / failed：静默（不打扰用户，次日登录/重试自然补上）
  } catch (e) {
    // 扣费属结算收尾的旁支：任何异常都不得冒泡打断收尾（对齐 AD-4.3 非阻断）。
    diagLog('auto', `扣费异常（已忽略）：${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * ADR-124 P2（2026-10-15）：助手局统计上传入队（对齐 Android `BattleUploadRepository`
 * 的 `floating_assistant → assistant_sim` 映射口径——此前 Windows 无此入口，助手天梯局
 * 在「图鉴使用率/胜率」链上整体缺席）。
 *
 * 三道闸（跳过均留痕，不静默）：
 * - **真天梯闸**：`realPvp !== true`（世界/PVE 局，0x132c f1.f4=0）不上传——与 ADR-091
 *   上报同口径，防非排位局污染统计；realPvp 对观战无效（观战排位局也是 true）；
 * - **名单闸**：我方精灵名缺席（快照未装配）不上传（服务端要求 `my_team_spec_json` 非空）；
 * - **归属闸（ADR-220 AD-3，2026-10-29）**：我方 playerId 未命中本局 roster 任一侧
 *   （观战/未归属局）不上传——`uploaded` 数据集无重放作业（ADR-218 §9-5），张冠李戴
 *   只能在采集端挡；判据直读 Rust roster 缓存，不吃 feed 轮询快照（防上一局残留误放行）。
 *
 * 入队即完成（fire-and-forget）：队列由登录 / 应用启动 / 同意隐私政策三处消费；未登录或
 * 未同意隐私 → 服务端 403 视为永久失败丢弃（既有队列语义，不重试）。该统一入口同时记
 * `BATTLE_END` 埋点（与本页此前无埋点相比为新增核心动作口径，见 battleTurnRecorder 注释）。
 */
async function enqueueAssistantStatsUpload(args: {
  recordId: string;
  result: AssistantBattleResult;
  totalTurns: number;
  endedAt: number;
  /** ADR-252 D4：真实结束来源（本局为何被判结束）。 */
  endReason: 'protocol_settle' | 'manual_stop' | 'new_game_boundary' | 'silent_leave';
  snapshots: SettleSnapshots;
  meta: BattleMetaBundle | null;
}): Promise<void> {
  const { recordId, result, totalTurns, endedAt, endReason, snapshots, meta } = args;
  // ADR-252 D3：**未判定局不上传**（与 realPvp 闸双层）——判定失败的局常伴 0 回合 / 名单
  // 不全，进统计池即污染；用户口径 2026-11-01「只算 0 和」。
  if (result !== 'win' && result !== 'loss') {
    diagLog('auto', `统计上传跳过：本局未判定（result=${result}，ADR-252）`);
    return;
  }
  if (lastSettleRealPvp !== true) {
    diagLog('auto', `统计上传跳过：非真天梯局（realPvp=${String(lastSettleRealPvp)}）`);
    return;
  }
  if (snapshots.myPetNames.length === 0) {
    diagLog('auto', '统计上传跳过：我方名单缺席（快照未装配）');
    return;
  }
  // ADR-220 AD-3：观战/未归属局不上传（true=参战可传；false=在场名单里没有本人；
  // null=名单/身份缺席不猜——两者都跳过，宁少勿错）。
  const attributed = await myIdentityAttributedInRosterNow();
  if (attributed !== true) {
    diagLog(
      'auto',
      `统计上传跳过：我方身份未命中本局名单（观战/未归属局，ADR-220；attributed=${String(attributed)}）`,
    );
    return;
  }
  const packVersionNum = meta ? Number.parseInt(meta.packVersion, 10) : NaN;
  try {
    enqueueLocalBattleUpload({
      battleUid: recordId,
      matchType: 'assistant_sim',
      result,
      totalTurns,
      // ADR-252 D4：真实结束来源（未判定局不得标成「生命格归 0 判负」）。
      endReason,
      endedAtMs: endedAt,
      // ADR-137 P-B1（2026-10-17）：助手局逐回合样本随统计行一并上传（DBT-STATS-003
      // 收口）——特征 = 引擎会话我方视角 312 维 state_snapshot（ADR-498 D2 v2 起混合口径：
      // fresh 回合=协议真值校准值 / non-fresh 回合=引擎结算值——观察项 ADR-474 §6.4），
      // 事件 = 收束动作行，动作 = 引擎驱动结构化动作；隐私/登录 403 语义同 stats 通道。
      turns: assistantTrainingRecorder.toTurns(),
      myPetNames: snapshots.myPetNames,
      // ADR-302 D11：形态身份随 spec pets 上报（form_uid 直报，多形态物种精确解析）。
      myPetRefs: snapshots.myPetRefs,
      // ADR-302 D1：随机位随 spec 顶层上报（协议源，结算时序窗口内已采集）。
      randomSlots: snapshots.myRandomSlots,
      opponentPetNames: snapshots.opponentPetNames,
      statsAllowed: true,
      seasonId: meta?.seasonId,
      packId: meta?.packId,
      packVersion: Number.isFinite(packVersionNum) ? packVersionNum : undefined,
      assistantGuided: 1,
    });
    diagLog(
      'auto',
      `统计上传入队（assistant_sim）battleUid=${recordId} 我方 ${snapshots.myPetNames.length} 只 / 敌方 ${snapshots.opponentPetNames.length} 只 / 随机位 ${snapshots.myRandomSlots.length} 只（ADR-302）`,
    );
  } catch (e) {
    diagLog('auto', `统计上传入队失败（不阻断收尾）：${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * 2026-10-18（用户口径「回合记录也应当包含悬浮助手的回合记录」）：把浮窗 ⑥ 对局动态那份
 * **协议回合账本**（Rust round_assembly 收束产物）转成对局记录回合块。
 *
 * 旧实现落库只取 `session.turns`（横幅 OCR 原文）⇒ 对局详情的回合记录与助手所见不一致：
 * 无伤害/剩血/效果/换人行，OCR 漏采时甚至整回合空白。本函数以协议账本为主源、横幅文本
 * 仅补账本缺席的回合（如 40 回合内存上限裁掉的早期回合、协议尚未收束的末回合）。
 *
 * @param rounds 结算前快照的 `getRoundHistory()`（**必须在 applyGameBoundaryCommon 清空前取**）
 * @param fallback 会话累积的横幅文本回合（第 i 项 = 第 i+1 回合）
 */
function buildRecordTurnsFromAssistantRounds(
  rounds: Array<{ round: number; actions: ProtocolActionLine[] }>,
  fallback: string[][],
): BattleTurnEvent[] {
  const byTurn = new Map<number, BattleTurnEvent>();
  for (const r of rounds) {
    const actions = (r.actions ?? []).map((a) => ({
      side: a.side,
      kind: a.kind,
      text: a.text,
      ...(a.damage != null ? { damage: a.damage } : {}),
      ...(a.hpAfter != null ? { hpAfter: a.hpAfter } : {}),
      ...(a.effectId != null ? { effectId: a.effectId } : {}),
    }));
    const events = actions.map((a) => a.text).filter((text) => Boolean(text));
    // 账本收束但本回合零动作（空回合/漏采）：退回该轮横幅文本，不丢回合。
    const fb = events.length > 0 ? [] : (fallback[r.round - 1] ?? []).filter(Boolean);
    byTurn.set(r.round, {
      turn: r.round,
      events: events.length > 0 ? events : fb,
      ...(events.length > 0 ? { structuredActions: actions } : {}),
    });
  }
  // 账本上限 40 回合（protocolTruthFeed.roundHistory）：更早回合 / 横幅多出的尾部回合用文本补齐。
  fallback.forEach((events, i) => {
    const turn = i + 1;
    if (!byTurn.has(turn) && events.some(Boolean)) byTurn.set(turn, { turn, events: events.filter(Boolean) });
  });
  return [...byTurn.values()].sort((a, b) => a.turn - b.turn);
}

/**
 * 结算落库（对局唯一收尾入口）。
 *
 * @param result   已判定 win/loss，或 **unknown（未判定）**——ADR-252：无平局第三态。
 * @param battleId 0x132c 结算帧的游戏 battleId（缺帧 = null ⇒ 记录 id 回落 legacy）。
 * @param endReason ADR-252 D4：**真实结束来源**（旧实现一律写 lives_depleted =
 *  把「手动停止 / 新局边界收尾」标成「生命格归 0 判负」，是假信息）。
 */
async function settleBattle(
  result: AssistantBattleResult,
  battleId?: string | null,
  endReason: 'protocol_settle' | 'manual_stop' | 'new_game_boundary' | 'silent_leave' = 'protocol_settle',
): Promise<void> {
  // F-85 晚批 #6（2026-10-16 实机铁证）：**结算即停协议镜像 tick**——下方 await 段（网络）
  // 里 running 仍为 true，tick 继续跑：名单未清 + engineSeedAttempted 已复位
  //（applyGameBoundaryCommon）⇒ 幻影播种 → 未标来源的镜像推送过桥闸门 → 战斗卡复活
  // 拉窗（20:41:58 全链条实证）。清法同 stop 路径（872-874）；下局点球重新挂载。
  if (protocolMirrorTimer !== null) {
    window.clearInterval(protocolMirrorTimer);
    protocolMirrorTimer = null;
  }
  // 2026-10-13 口径「引擎只能做辅助判据，不能作为对局结束的金标准」：结算落库 =
  // 权威结算信号之一（协议 battle_settle / 新局边界同链），通知镜像放行 finished。
  noteBattleSettled();
  // ADR-468 D4 v3（三审修复）：结算**按收尾来源**解除停局闩——本局真正结束
  // （协议结算 / 新局边界收掉上局 / 静默离开）才清；`manual_stop` 是用户点「结束」的
  // 对局中兜底收尾（ADR-252 未判定收尾，非真实结算），且正是停止调用链自身的内部路径
  // ⇒ 无条件清闩会让停止链自清（「刚关又开」主链复活，三审实锤 1555→1584→6414）。
  if (stopLatchShouldClear(endReason as BattleEndReason)) {
    autoStartStoppedLatch = false;
  }
  // V51：结算收尾 ⇒ 禁协议专用战斗卡（防收尾后迟到阵亡/回显事件经 pushCurrent 回落
  // 把卡片复活弹出——「局末浮窗全销毁」用户口径的守护闸；下局会话启动时复位）。
  setProtocolCardEnabled(false);
  // 2026-10-20（F-189 实机 18:19:12 截图：结算前浮窗跳到 0 回合/图鉴兜底）：结算帧到达
  // **立即**关显示会话（纪元自增，在飞载荷作废）并隐藏浮窗——下方 await（阵容快照/名字/
  // 元数据）期间协议真值会先被重置；旧实现要等这些 await 结束才 hide，重置后的空账本
  // 被推上浮窗（0 回合 + 焦点落到替补槽 ⇒ 图鉴学习面）。显示/记账分离（ADR-127），
  // 提前关显示不影响结算快照/落库。
  closeDisplaySession('结算·立即关门（F-189）');
  // 2026-12-24 反馈引导批：本局点过「🐞 报错」⇒ 结算后浮窗**暂不隐藏**，就地弹
  // 「这局遇到了什么问题？」补充卡片；用户提交/跳过经 reportIssueNote 回传后走统一 hide。
  // 仅协议结算触发（manual_stop 走 stopAssistant 收场漏斗会立即 teardown，弹了也被盖掉——
  // 有意收窄）；new_game_boundary / silent_leave 机会作废（clearPending）。战斗卡不可见时
  // 浮窗收到事件自行回传空应答（不复活窗口）。
  const pendingFeedbackPrompt = peekPendingFeedbackPrompt();
  if (pendingFeedbackPrompt !== null && endReason === 'protocol_settle') {
    void requestOverlayFeedbackPrompt().catch(() => {});
    diagLog('auto', '[反馈引导] 本局点过报错 → 延迟收场，浮窗弹「补充描述」卡片');
  } else {
    clearPendingFeedbackPrompt();
    await hideBattleOverlay();
  }
  // ADR-124 P1（2026-10-15）：**必须在本函数体内边界清空之前**抓双方阵容快照——
  // 下方 `applyGameBoundaryCommon()` 会重置协议真值/视觉名单/带入队（清后不可读）。
  // 失败返回空档（快照缺席 = 图鉴该局不出卡，不猜不阻断收尾）。
  const settleSnapshots = await captureSettleSnapshots();
  // 批4 结算名字兜底：首发期探针命中的名字可能被场景重置冲掉（实机 01:49 采到
  // 「棒棒糖味貓貓」、02:00 结算落库却为空 ⇒ draw）。finish 前用缓存回填。
  if (lastNameProbeHit) {
    if (!session.data.myPlayerName && lastNameProbeHit.my) {
      session.updateMyPlayerName(lastNameProbeHit.my);
    }
    if (!session.data.enemyPlayerName && lastNameProbeHit.enemy) {
      session.updateEnemyPlayerName(lastNameProbeHit.enemy);
    }
  }
  // V56（ADR-081③）：协议源名字回填（先于 finish，根治「结算落库 双方名空串」）——
  // 敌方名 = 0x3bc f92 对手昵称（开局即缓存，跨窗命令直拉）、我方名 = ADR-080 身份
  // 锚点名。失败静默留痕：名字缺失不阻断结算（L1-019）。
  if (!session.data.enemyPlayerName) {
    try {
      const raw = await invoke<string>('assistant_opponent_profile');
      if (raw) {
        const p = JSON.parse(raw) as { nickname?: unknown };
        if (typeof p?.nickname === 'string' && p.nickname) {
          session.updateEnemyPlayerName(p.nickname);
          diagLog('auto', `敌方名回填（0x3bc 对手资料）：${p.nickname}`);
        }
      }
    } catch (e) {
      diagLog('auto', `敌方名回填失败（忽略）：${String(e)}`);
    }
  }
  // ADR-333 D1（2026-11-14）：「昵称协议唯一源」——先读 `0x0102` `player.profile` 的昵称
  // （`assistant_own_profile` 只读查询）。此前这条链只读身份锚点文件，而自动/角标写锚点时
  // `name` 恒为空串 ⇒ 对局记录/云端上传恒显示「我方队伍」（用户 2026-11-14 实机反馈）。
  if (!session.data.myPlayerName) {
    try {
      const profile = await invoke<{ uid?: number | null; name?: string } | null>(
        'assistant_own_profile',
      );
      const name = typeof profile?.name === 'string' ? profile.name.trim() : '';
      if (name) {
        session.updateMyPlayerName(name);
        diagLog('auto', `我方名回填（协议 player.profile，ADR-333 D1）：${name}`);
      } else {
        diagLog('auto', '我方名回填：协议档案未采到（本次进程未收 0x0102）——回落身份锚点');
      }
    } catch (e) {
      diagLog('auto', `我方名回填（协议档案）失败（忽略）：${String(e)}`);
    }
  }
  if (!session.data.myPlayerName) {
    try {
      const raw = await invoke<string | null>('load_assistant_own_identity');
      if (raw) {
        const p = JSON.parse(raw) as { name?: unknown };
        if (typeof p?.name === 'string' && p.name) {
          session.updateMyPlayerName(p.name);
          diagLog('auto', `我方名回填（ADR-080 身份锚点）：${p.name}`);
        }
      }
    } catch (e) {
      diagLog('auto', `我方名回填失败（忽略）：${String(e)}`);
    }
  }
  const draft = session.finish(result);
  // 结算后会话相位 = ended/idle ⇒ 浮窗战斗卡门禁立即关闭（点球重开前不得复活假面板）。
  syncMirrorBattleLive();
  if (!draft) {
    diagLog('auto', `结算收尾跳过：会话已 ended（result=${result}）`);
    return;
  }
  // 2026-10-18（用户口径「回合记录应包含悬浮助手的回合记录」）：**必须在边界清空前**快照
  // 协议回合账本——下方 `applyGameBoundaryCommon()` 会经 resetProtocolTruthForNewGame
  // 清空 roundHistory；清后不可读（与 ADR-124 阵容快照同一时序纪律）。
  const settledRounds = getRoundHistory();
  // 末回合常尚未被回合机收束（收束依赖 poll/边界）——把当前桶一并快照，否则漏掉制胜回合。
  const pendingActions = getPendingRoundActions();
  if (pendingActions.length > 0) {
    const lastClosed = settledRounds[settledRounds.length - 1]?.round ?? 0;
    settledRounds.push({ round: lastClosed + 1, actions: pendingActions });
  }
  // ADR-582 §5 残留②（2026-12-28）：末回合语料补行收敛到此处——此前唯一点在
  // protocol_settle 处理器 ⇒ 手动停止/静默离开/新局边界路径的末回合行不进 ADR-359
  // 语料（回合记录/落库不缺，样本面少一行）。必须在 applyGameBoundaryCommon 清桶前发
  //（getPendingRoundActions 纯读不清桶，与上方回合快照同时序纪律）；settleBattle 早退
  // 路径（会话已 ended 的双结算）此前已发过且桶已清 ⇒ 天然幂等。
  emitPendingRoundFactsIfAny('settle_pending_round');
  // ADR-143：回放帧同样必须在边界清空前快照（边界会 resetReplayFrames）。
  const settledReplayFrames = takeReplayFrames();
  // ADR-493 P5：开局带入时冻结的队卡快照（applyGameBoundaryCommon 会清带入队 ⇒ 必须先抓取）
  const frozenTeamId = getImportedTeamId();
  const frozenGamescriptSnapshot = getImportedGamescriptSnapshot();
  // F-43⑥（2026-10-07 实锤：结算后战斗卡继续收到 turn=6→11 的幻影推进载荷）：结算即停
  // 引擎镜像链——mirror 快照与共享引擎会话双双复位，迟到的协议 tick/真相通知不再把上一
  // 局卡复活推送（面板快速局瘫痪 + 跨局残留内容的直接根面之一）。0x3bc 新局路径本就走
  // 同一复位；此处把停点提前到结算，关闭「结算→下局开局」窗口期的僵尸推送。
  // F-51 A1：散列重置收敛进统一边界漏斗（真值/seam/mirror/引擎/视觉roster/门禁/带入）。
  applyGameBoundaryCommon();
  // F-76b（2026-10-11 用户局 16:49:33 实锤「结算后 3s 僵尸回灌」）：结算边界清 Rust 侧
  // 游戏作用域读面缓存——漏斗清的是 TS 去重态，Rust 缓存仍持上一局载荷 ⇒ 3s 轮询把旧
  // 缓存当新数据复活（首发名单/协议名单/技能池/施放行全线重灌，该秒捕获层零新帧）。
  // **只在结算路径清**：新局 0x3bc 禁清（0x3bc 不重发，清了杀掉刚入库的本局名单）；
  // 停止路径不清（局中重启助手需接续本局——0x132c 同样不重发；且停止后轮询器已停）。
  if (isTauri()) {
    void (async () => {
      await invoke('assistant_capture_flush_game_caches');
    })().catch((e) => diagLog('auto', `结算缓存清空失败（旧壳？忽略）：${String(e)}`));
  }
  // F-44⑧：结算**立即关门**浮窗战斗卡（不等下一局 0x3bc）——结算到下局开局之间
  // overlay 不再滞留上一局渲染内容（用户实锤「开第二局窗口没清空」的窗口期面）。
  if (isTauri()) {
    // F-84 步骤 2：结算关门经桥（携带当前纪元——边界漏斗已关闭显示会话并自增纪元，
    // 浮窗据此作废旧纪元在飞载荷；旧实现直发 EV_OVERLAY_BATTLE_HIDE 不带纪元）。
    await hideBattleOverlay();
  }
  diagLog('auto', '结算收尾：引擎镜像链已停 + 战斗卡关门（迟到 tick 不再推上局卡）');
  // 2026-09-16 埋点：结算落库口径留痕（回合数=0 时为「回合边界未识别」的直接证据）。
  diagLog(
    'auto',
    `结算落库：result=${draft.result} 回合数=${draft.totalTurns} 我方名="${draft.myPlayerName}" 敌方名="${draft.enemyPlayerName}"`,
  );
  // 批 10 实机验证：结算即出本局阵亡汇总（协议真值链 vs 横幅视觉链 vs 覆盖层终态三面
  // 对账——DBT-PROTO-011 侧别假设的裁决证据就在这一行日志里）。
  logFaintSummary('结算收尾');
  // ADR-124 P1（2026-10-15）：落库带**双方阵容快照**（图鉴「实战数据」分区读侧按
  // `{pets:[…]}` 反查）+ 赛季/包元数据——原实现三者皆缺 ⇒ 白名单收了 assistant_sim
  // 但逐只匹配恒 0 条（图鉴该分区对助手用户恒空）。元数据失败不阻断（缺省落空）。
  let battleMeta: BattleMetaBundle | null = null;
  try {
    battleMeta = await getBattleMeta();
  } catch (e) {
    diagLog('auto', `结算元数据（赛季/包）获取失败（忽略）：${e instanceof Error ? e.message : String(e)}`);
  }
  // ADR-218 B2（2026-10-29）：battleUid 规范化 —— 游戏 battleId 在手（0x132c settle，F-104
  // 十进制字符串）时用 `gb_<battleId>`（与 pvp_records 的游戏 id 同源，stats/turns/pvp 三表可
  // join，重传天然幂等）；缺帧（非协议路径/draw 超时）回落 legacy 随机 id（仅占位，待 B17/RTR
  // 的 Android 侧同批对齐）。
  const recordId = battleId
    ? `gb_${battleId}`
    : `floating_${draft.endedAt}_${Math.random().toString(36).slice(2, 7)}`;
  if (battleId) {
    diagLog('auto', `对局身份规范化：battleUid=${recordId}（ADR-218 B2，游戏 battleId 同源）`);
  }
  const packVersionNum = battleMeta ? Number.parseInt(battleMeta.packVersion, 10) : NaN;
  // 2026-10-18：回合记录主源 = 助手协议回合账本（伤害/剩血/换人/阵亡/效果齐全，人工修正也已在账本内）；
  // 横幅文本只在账本缺席回合兜底。协议零回合（旧壳/未起收束机）时与旧行为等价。
  const recordTurns = buildRecordTurnsFromAssistantRounds(settledRounds, draft.turns);
  const recordTotalTurns = Math.max(draft.totalTurns, recordTurns[recordTurns.length - 1]?.turn ?? 0);
  diagLog(
    'auto',
    `回合记录来源：协议账本 ${settledRounds.length} 回合 / 结构化 ${recordTurns.filter((t) => t.structuredActions?.length).length} 回合 / 横幅兜底 ${recordTurns.filter((t) => !t.structuredActions?.length).length} 回合`,
  );
  // ADR-343：本机记录写我方游戏号（多账号筛选按它过滤；与上传同口径，解析不出 ⇒ 不写戳）。
  const localUin = await resolveOwnPlayerId();
  try {
    saveBattleRecord({
      id: recordId,
      playerName: draft.myPlayerName || i18n.t('win_assistant_auto_team_my'),
      opponentName: draft.enemyPlayerName || i18n.t('win_assistant_auto_team_enemy'),
      result: draft.result,
      totalTurns: recordTotalTurns,
      // ADR-252 D4：真实结束来源（协议结算 / 手动停止 / 新局边界收尾）。
      endReason,
      endedAt: draft.endedAt,
      turns: recordTurns,
      matchType: 'assistant_sim',
      source: 'local_sim',
      assistantGuided: 1,
      // ADR-293：游戏对局 id（十进制字符串）——统一对局记录按它精确 join 云端记录（防重复展示）。
      ...(battleId ? { battleId: String(battleId) } : {}),
      // ADR-343：我方游戏号戳（多账号筛选；解析不出则不写，列表归「未标注」）。
      ...(localUin !== null ? { gameUin: localUin } : {}),
      ...(settleSnapshots.myJson ? { myTeamSnapshot: settleSnapshots.myJson } : {}),
      ...(settleSnapshots.opponentJson ? { opponentTeamSnapshot: settleSnapshots.opponentJson } : {}),
      ...(frozenTeamId ? { myTeamId: frozenTeamId } : {}),
      ...(frozenGamescriptSnapshot ? { myGamescriptSnapshot: frozenGamescriptSnapshot } : {}),
      ...(battleMeta?.seasonId ? { seasonId: battleMeta.seasonId } : {}),
      ...(battleMeta?.packId ? { packId: battleMeta.packId } : {}),
      ...(Number.isFinite(packVersionNum) ? { packVersion: packVersionNum } : {}),
      // ADR-583 P3：回合语义版本盖章（ADR-582 起的新记录不经启动迁移重扫）。
      roundSemantics: ROUND_SEMANTICS_ADR582,
    } as BattleRecord);
  } catch (e) {
    await showBriefNote(
      i18n.t('win_assistant_auto_history_failed', { message: e instanceof Error ? e.message : String(e) }),
    );
  }
  // ADR-143（2026-10-18 用户拍板）：回放帧落 IndexedDB（独立于对局记录；按空间上限淘汰）。
  // 只有存在**可用影子帧**才保存——纯行动行回放没有舞台意义，详情页仍显示回合行动列表。
  const replayFrames = withUnavailableReplayFrames(settledReplayFrames, recordTurns);
  const shadowFrameCount = replayFrames.filter((f) => f.shadow.available).length;
  if (shadowFrameCount > 0) {
    void saveReplay({ battleId: recordId, endedAt: draft.endedAt, frames: replayFrames })
      .then((ok) => {
        diagLog(
          'auto',
          `回放帧落库${ok ? '成功' : '失败（不影响对局记录）'}：${replayFrames.length} 回合 / ${shadowFrameCount} 帧有影子`,
        );
        // 2026-11-24：影子帧另传云端（登录态下；单局 ≤1MB、每账号保留最近 50 局）。
        // 失败只影响跨设备回放，不阻断本机——静默降级为「仅本机可看」。
        if (ok && battleId && /^\d+$/.test(String(battleId))) {
          // 服务端 battle_id 只收纯数字（与云端记录 id 同源）；recordId 的 gb_ 前缀仅用于本机缓存键
          void uploadReplayFrames(String(battleId), replayFrames).then((ack) => {
            diagLog(
              'auto',
              ack
                ? `影子帧云上传成功：${ack.frames} 回合 / ${ack.bytes}B`
                : '影子帧云上传失败（跨设备回放不可用；本机回放不受影响）',
            );
          });
        }
      })
      .catch((e) => diagLog('auto', `回放帧落库异常（忽略）：${String(e)}`));
  } else {
    diagLog('auto', `回放帧跳过：本局无可用影子帧（引擎未播种/降级，回合 ${replayFrames.length}）`);
  }
  // ADR-124 P2：真天梯局按 Android 口径补 assistant_sim 统计上传（图鉴「使用次数/胜率」
  // 由此反映助手天梯局；入队即算完成，队列由登录/启动/同意隐私时消费）。
  // ADR-220 AD-3：入队内部含归属闸（async；fire-and-forget 不阻塞收尾/计费）。
  void enqueueAssistantStatsUpload({
    recordId,
    result: draft.result,
    totalTurns: recordTotalTurns,
    endedAt: draft.endedAt,
    endReason,
    snapshots: settleSnapshots,
    meta: battleMeta,
  });
  // ADR-048 F-5 / §6.6：**结算后计费**（与 Android 同语义——Android 在 battle_result
  // 场景识别到、写完对局历史后调 deductFloatingAssistant，"先服务后计费"）。
  // 置于历史落库之后：扣费失败既不丢已产生的对局记录，也不打断后续收尾步骤。
  await chargeAssistantUsage(draft.endedAt);
  // 引擎会话先清（防 battleEnd 隐藏镜像卡与结算隐藏竞态）。
  engineActive = false;
  // 批1 · L-15：结算收尾 = 横幅监听通道停（下一局战场帧重新 ensure）。
  stopBannerWatch();
  lastBattleScene = null;
  // ADR-110：待选面板态随战斗场景态同点位复位（新对局从无面板重新确认）。
  selectionUiTracker.reset();
  if (engineSeedAttempted) {
    try {
      mirrorBattleEnd();
    } catch {
      /* 引擎会话可能不存在（播种失败），忽略 */
    }
  }
  // 结算即隐藏（2026-09-16 用户拍板，对齐 Android battle_result → hideBattleOverlay）：
  // 不再推 `phase:'finished'` 结算视图——Rust overlay_push_battle_state 是 emit + show 一体，
  // 会把浮窗重新拉起并悬挂到用户手动隐藏，与 Android「仅对局中展示」语义相悖；
  // 结算信息只进对局历史（上方 saveBattleRecord）。
  // 批2 收尾全清：不止战斗卡——首发面板/谁先手弹窗一并销毁（用户预期「一局结束浮窗全销毁」）。
  await teardownOverlayWindows();
  // 批2：结算收尾同位复位首发门禁（防跨局压制第二局首发面板）。
  resetLineupPanelGate();
  // 批2 v2：结算收尾清带入态（本局意图结束，下一局需重新带入）。
  clearImportedTeam();
  // 结算即收尾循环（对齐 Android battle_result → disableAutoTracking）：running 置 false 后
  // 下方 notifyState 经 EV_ASSISTANT_AUTO_STATE 广播，球由蓝转灰；再点球即开下一局。
  if (running) {
    running = false;
    poller.stop();
  }
  await showBriefNote(
    i18n.t('win_assistant_auto_settled', {
      result:
        draft.result === 'win'
          ? i18n.t('win_assistant_auto_result_win')
          : draft.result === 'loss'
            ? i18n.t('win_assistant_auto_result_loss')
            // 2026-11-14 局12（用户「明明没有结束为什么判平，明明是我赢了」）：
            // 静默离局/结算帧缺席时 draft.result = unknown，旧实现把 unknown 折成「平」
            // ——把「没收到结算」谎报成「打成平手」。游戏无平局语义（ADR-252 同口径），
            // 未判定就如实说未判定，不伪造结论。
            : i18n.t('win_assistant_auto_result_unknown'),
    }),
  );
  // 9A-5④ 模板热更第二触发点（对局收尾；12h 节流在 updater 内）。
  void checkAndApplyRemoteTemplates()
    .then((r) => {
      if (r.applied) void showBriefNote(i18n.t('win_scan_template_updated', { version: r.version }));
    })
    .catch(() => {});
  // 热更可能落新标定档：失效区域缓存，下场对局重载。
  regionCache = null;
  lastBattleHash = null;
  lastSentinelHash = null;
  notifyState();
}

// ── 引擎会话（9A-4：镜像 wasm 会话导出对接，只调导出不改本体） ───────────

// ── 批1 · L-15 横幅高频监听通道接线 ─────────────────────────────────────

/** 确保横幅监听通道在跑（幂等；战场帧每帧调用，deps 引用每次刷新为最新闭包）。 */
function ensureBannerWatch(): void {
  startBannerWatch({
    isActive: () => running && session.inBattle,
    getScene: () => lastBattleScene,
    getRegions: (natW, natH) => ensureRegions(natW, natH),
    getRosters: () => ({
      my: (autoRosters?.my ?? []).filter((n): n is string => Boolean(n)),
      enemy: (autoRosters?.enemy ?? []).filter((n): n is string => Boolean(n)),
    }),
    feed: feedBannerEvents,
  });
}

/**
 * 横幅通道事件回流（批1 · L-15）：与主轮询同口径 meaningful 过滤 + 事件入
 * pendingTurnEvents 缓冲 + BannerTurnDriver 推进。与主轮询双通道并存：
 * 同一事件 raw 经 driver.consumedEventRaw 去重，只消费一次（先到先得）。
 * 错位探针缺席声明：本通道无战场识别 field 可比，探针仍由主轮询推进点承载
 * （战场帧周期性比对，横幅通道只保推进不断）。
 */
/** 批5 语义去重窗（ms）：同一侧同一归一化文本在窗内视为同一条（OCR 噪声变体）。 */
const BANNER_SEMANTIC_DEDUP_MS = 6_000;
const bannerSeenText = new Map<string, number>();

function dedupeBannerEvent(e: BannerEvent): boolean {
  const norm = (e.raw || '').replace(/[^\p{L}\p{N}]/gu, '');
  if (norm.length === 0) return false;
  const key = `${e.side}:${norm}`;
  const now = Date.now();
  const t = bannerSeenText.get(key);
  if (t != null && now - t < BANNER_SEMANTIC_DEDUP_MS) return false;
  bannerSeenText.set(key, now);
  return true;
}

/** 批6 结构良好门槛：对局动态只进解析成立的事件（技能名 ≥2 字 / 换人有精灵 / 特性投降
 *  直通）——OCR 半截句不再以「乱七八糟文本」形态上屏；推进兜底由协议补齐承担。
 *  批 10：faint 门槛 = 主语反查命中 roster（无主语的力竭句不上屏不标记）。 */
function isWellFormedBannerEvent(e: BannerEvent): boolean {
  if (e.type === 'use_skill') return e.skillName != null && e.skillName.length >= 2;
  if (e.type === 'switch') return e.pet != null;
  if (e.type === 'faint') return e.pet != null;
  return e.type === 'trait' || e.type === 'surrender';
}

export function feedBannerEvents(events: BannerEvent[]): void {
  if (!running) return; // 批2 v2 收尾闸门：停止后（在飞 OCR 链晚到）不投喂不推进
  // ADR-098：横幅事件（含判噪声拒收）先进识别流——此入口承接 watcher 主通道整链产物。
  for (const e of events) {
    noteBannerOcr(e.raw, e.type, e.type === 'unknown' && e.droppedAsNoise ? 'noise-dropped' : 'gate-pass', 'watcher');
  }
  const meaningful = events.filter(
    (e) => (e.type !== 'unknown' || !e.droppedAsNoise) && dedupeBannerEvent(e) && isWellFormedBannerEvent(e),
  );
  if (meaningful.length === 0) return;
  bannerEventsTotal += meaningful.length;
  // ADR-452 S1（L1-020）：横幅力竭（视觉源）**只记冲突**，不再写存活/阵亡面板字段。
  const faintEvents = meaningful.filter(
    (e): e is Extract<BannerEvent, { type: 'faint' }> => e.type === 'faint' && e.pet != null,
  );
  const faintMarks = faintEvents.flatMap((e) =>
    e.pet ? [{ side: e.side as 'my' | 'enemy', petName: e.pet.name }] : [],
  );
  if (faintMarks.length > 0) {
    for (const m of faintMarks) {
      recordVisionConflict(m.side, 'fainted', m.petName, 'banner_force_exhausted');
    }
    faintLogBanner.push(...faintMarks.map((m) => `${m.side}=${m.petName}`));
  }
  // V42g（用户口径 2026-09-23）：「视觉现阶段不可靠 ⇒ 不应把视觉的值作为重要的值带入……
  // 推进不再用视觉」。**横幅通道不再驱动回合推进**：仅做两件不算"真值"的事——
  // ①力竭句 → 视觉冲突记录（L1-020，不写阵亡）；②原文入 pendingTurnEvents 供样本/对账留痕。
  // 推进的唯一来源 = 协议（主轮询的协议回合兜底推进 / 协议动作行）。
  pendingTurnEvents.push(...meaningful.map((e) => e.raw));
  void ensureBannerDriver; // 驱动器保留（仅热更/兼容），不再 consumeFrame
}

/**
 * 回合推进收尾（主轮询 / 横幅通道共用单点）：会话记录 + 错位探针（有 field 时）+
 * 回合边界上报 + NEW-1 对局动态回填面板。
 *
 * 修复（批1）：旧实现在 `pendingTurnEvents = []` **之后**才 `slice()` 回填对局动态
 * ⇒ lastCompletedTurnEvents 恒空数组（面板「对局动态」永远没有双方操作）——
 * 先取完成快照再清空。
 */
function commitTurnAdvance(
  sourceEvents: string[],
  field: BattleFieldRecognitionResult | null,
  source: string,
): void {
  diagLog(
    'auto',
    `引擎推进（${source}）：本通道事件=${sourceEvents.length} 累计=${pendingTurnEvents.length} 引擎=${engineActive && !engineMisaligned ? 'on' : 'off'}`,
  );
  session.recordTurn(pendingTurnEvents);
  // 先取本回合完成事件快照，再清缓冲（顺序颠倒 = 对局动态恒空，见函数头修复说明）。
  const completed = pendingTurnEvents.slice();
  pendingTurnEvents = [];
  // 批10B-6 错位探针（Android probeFieldMisalignment 同位挂点：每次引擎推进成功后比对）
  // P0-5：降级态下**仍须调用**——降级态内 advanceEngineTurn 走回落分支但仍返回 advanced，
  // 探针据此继续比对，连续匹配达 MISMATCH_RECOVER_TURNS 即回升（否则降级同场不可逆）。
  if (engineActive && field) probeFieldMisalignment(field);
  // 批10B-7② 回合边界观测日志（FloatingBattleSession.kt:247-258 观测语义对齐；
  // 桌面无日志面，console 承载供 devtools 排查）
  const turn = engineActive && !engineMisaligned ? (engineSnapshot?.turn ?? mirrorTurn) : mirrorTurn;
  console.info(`[auto] 回合边界 turn=${turn}（${engineActive && !engineMisaligned ? '引擎' : '展示层'}推进 · ${source}）`);
  session.onTurnBoundary(turn);
  // NEW-1 对局动态：把刚完成回合的横幅事件回填面板（上回合双方操作可见 ⇒ 用户可验证推进）
  lastCompletedTurnEvents = completed;
  // 批10续（2026-09-22 用户反馈「操作记录没呈现」）：纯协议占位推进（横幅 0 采）时回显
  // 空数组 ⇒ 面板恒空态。改为显式占位条目（§三-2 禁横幅原文，允许结构化状态说明）——
  // 诚实呈现「回合在推进、动作漏采」，治本（0x1324 动作抽取）另批。
  // V42：协议表演流已给出本回合**实际出招**（0x1324 et=1）⇒ 不再打「动作漏采」占位
  // （浮窗操作区顶部已直显「出招 …」真值；占位反而把真值淹没成「漏采」观感）。
  const protocolCasts = getProtocolTruth().casts;
  const echoActions =
    completed.length > 0
      ? structuredEchoActions(completed, {
          my: (autoRosters?.my ?? []).filter((n): n is string => Boolean(n)),
          enemy: (autoRosters?.enemy ?? []).filter((n): n is string => Boolean(n)),
        })
      : protocolCasts.length > 0
        ? protocolCasts.map((c) => ({
            side: 'my' as const,
            kind: 'skill' as const,
            text: c.skill,
          }))
        : [{ side: 'my' as const, kind: 'protocol' as const, text: i18n.t('win_overlay_actions_protocol_only') }];
  setTurnEcho(turn, echoActions);
}

/** 批8 设计契约§三-2：横幅原文 → 结构化动作（只含技能/换人/阵亡；禁原文上屏）。
 *  无法结构化的行丢弃（宁缺勿脏——用户口径「不应当包含其他的任何信息呈现」）。
 *  批 10：力竭句 side 由主语名 roster 反查（旧「对手/敌方」关键词启发对力竭句恒 my——
 *  力竭句式不含这些词，敌方阵亡全标我方）；roster 缺席回退 my（保持旧行为）。 */
function structuredEchoActions(
  raws: string[],
  rosters?: { my: readonly string[]; enemy: readonly string[] },
): TurnEchoAction[] {
  const myNames = rosters?.my ?? [];
  const enemyNames = rosters?.enemy ?? [];
  const sideOfPet = (pet: string): 'my' | 'enemy' =>
    enemyNames.includes(pet) && !myNames.includes(pet) ? 'enemy' : 'my';
  const out: TurnEchoAction[] = [];
  for (const raw of raws) {
    const side: 'my' | 'enemy' = raw.includes('对手') || raw.includes('敌方') ? 'enemy' : 'my';
    if (raw.includes('使出了')) {
      const m = raw.match(/(.+?)使出了(.+)/);
      if (m) {
        const pet = m[1].replace(/[^一-鿿\w]+$/, '').trim() || '—';
        const skill = m[2].replace(/[!!。.\s]+$/, '').trim();
        if (skill.length >= 2) out.push({ side, kind: 'skill', text: `${pet} 使用【${skill}】` });
      }
    } else if (raw.includes('召唤了')) {
      const m = raw.match(/召唤了(.+)/);
      if (m) {
        const pet = m[1].replace(/[!!。.\s]+$/, '').trim();
        if (pet) out.push({ side, kind: 'switch', text: `换上 ${pet}` });
      }
    } else if (raw.includes('力竭')) {
      const m = raw.match(/(.+?)力竭/);
      const pet = m ? m[1].replace(/[，,、\s]+$/, '').trim() : '';
      out.push({ side: pet ? sideOfPet(pet) : side, kind: 'faint', text: `${pet || '—'} 阵亡` });
    }
  }
  return out;
}

/**
 * 批5：静止帧协议补齐（画面无变化时的独立追平通道，见 runPollCycle 哨兵分支注释）。
 * ADR-132 P1（2026-10-16）：改**直连漏帧保底步进**（不再走横幅驱动——协议链在场时横幅
 * 已让位收束驱动，走驱动会空转不推引擎）；补齐后强制覆写校准（flush，错不累积）。
 */
function protocolCatchupOnStaticFrame(): void {
  if (!running) return;
  // 局2 #7（2026-11-12 失同步根修）：**收束在途窗口**——最近 4s 内有过收束驱动 ⇒ hint
  // 领先大概率是收束事件还在管线里（不是漏帧），立即占位追步会与随后的真实收束构成
  // 同回合双步进（引擎恒领先 +1 ⇒ 军师停发）。真漏帧（收束事件真丢了）表现为 gap 持续
  // 超过窗口，届时照常兜底，恢复能力不损失。
  // ★ 2026-11-13 局7 P4 修正：旧版无条件 4s 抑制 ⇒ 收束间隔 >4s 或画面长期非静止时，
  // 这个**唯一能多步追平**的通道几乎不跑（引擎 23 / 协议 27 一路到终局）。
  // 现规则：只有「引擎几乎已跟上（gap ≤ 1）」时才抑制（那时 hint 领先多半是收束在途）；
  // gap ≥ 2 一律放行——落后是硬事实，必须先追上再谈去重。
  {
    const hintNow = getProtocolSnapshot().turnHint;
    const engineNow = engineActive && engineSnapshot ? (engineSnapshot.turn ?? mirrorTurn) : null;
    const gap = hintNow != null && engineNow != null ? hintNow - engineNow : 0;
    if (gap <= 1 && lastRoundCloseDrivenAt > 0 && Date.now() - lastRoundCloseDrivenAt < 4000) {
      return;
    }
  }
  const protoTurn = getProtocolSnapshot().turnHint;
  const curTurn =
    engineActive && !engineMisaligned ? (engineSnapshot?.turn ?? mirrorTurn) : mirrorTurn;
  if (protoTurn == null || protoTurn <= curTurn) return;
  if (!engineActive || !engineSnapshot) return; // 无引擎会话：不推（展示层计数由横幅链承担）
  let caught = 0;
  for (let i = 0; i < PROTOCOL_CATCHUP_MAX_PER_FRAME; i += 1) {
    if ((engineSnapshot.turn ?? 0) >= protoTurn) break;
    if (!stepEngineBoth({ type: 'resonance_only' }, { type: 'resonance_only' })) break;
    caught += 1;
  }
  if (caught > 0) {
    diagLog(
      'auto',
      `静止帧协议漏帧保底（ADR-132 P1）：${caught} 回合（0x131a turn=${protoTurn}，画面静止视觉帧跳过）+ 强制覆写校准`,
    );
    logRoundBoundaryFingerprint(engineSnapshot.turn ?? protoTurn);
    flushEngineTruthNow();
    commitTurnAdvance([], null, '协议漏帧保底(静止帧)');
  }
}

function ensureBannerDriver(): BannerTurnDriver {
  if (!bannerDriver) {
    const driver = new BannerTurnDriver();
    driver.onAdvance = (myAction, enemyAction) => advanceEngineTurn(myAction, enemyAction);
    bannerDriver = driver;
  }
  return bannerDriver;
}

/** 首发阵容固化进会话（battle 稳定切换后一次；横幅解析反查精灵用）。 */
function ensureSessionLineupPets(): void {
  if (session.myPets.length > 0) return;
  // 2026-10-20（用户口径「视觉只能做辅助，不能把 OCR 错名直接代入」）：会话宠物映射
  // = **协议名单优先**，视觉只补协议空槽。旧实现整份吃 autoRosters（视觉名），实机
  // 「霹雳迪迪」被 OCR 读成「旁路迪迪」后直接成为会话/面板的宠物名。
  // 旧实现还要求 autoRosters 非空——视觉首发失败时协议名单明明在，会话映射反而恒空。
  const protoMy = getProtocolLineupNames('my');
  const protoEnemy = getProtocolLineupNames('enemy');
  // ADR-452 S1（L1-020）：视觉零权级——会话映射只吃协议名单，视觉不再补空槽。
  if (protoMy.every((n) => !(n ?? '').trim()) && protoEnemy.every((n) => !(n ?? '').trim())) {
    return;
  }
  const pick = (proto: string[]): (string | null)[] =>
    Array.from({ length: 6 }, (_, i) => (proto[i] ?? '').trim() || null);
  const toRefs = (names: (string | null)[]): AssistantPetRef[] =>
    names.filter((n): n is string => Boolean(n)).map((n) => ({ displayName: n, petName: n }));
  session.updateLineupPets(
    toRefs(pick(protoMy)),
    toRefs(pick(protoEnemy)),
  );
}

/**
 * 播种引擎会话（一场对局至多一次）：首发 roster + 活跃精灵技能（识别产物）+
 * 敌方匹配配置（网关可用时）→ 镜像 battleStart（内部自动推五窗 DTO）。
 * 任一前提不满足（roster 缺失/图鉴不命中/wasm 未就绪）则保持 flat 识别镜像，不硬造。
 */
async function ensureEngineSession(field: StarterFieldEvidence): Promise<void> {
  if (engineSeedAttempted) return;
  engineSeedAttempted = true;
  // L-12/L-13（2026-09-21 重构）：播种不再依赖「首发视觉识别质量」这一单点——
  // 我方配置优先级 = ①队伍带入（P0-A，全套配置含技能/个体/性格）②视觉识别名 ∪ 协议白名单名（图鉴默认配置兜底，
  //   设计原文「未匹配到的精灵按照该精灵的常见配置预填」）；敌方 = 占位槽 6 只（G4 is_placeholder，
  //   大师下敌不可见 ⇒ 引擎侧本来就应「不预设、逐步填充」，upsert_side_pet 随揭示换真身）。
  // 任一侧有 ≥1 只即播种（旧口径 enemyPets 空即放弃 ⇒ 大师下引擎整局 off，军师全灭）。
  try {
    await ensureEngineSessionInner(field);
  } catch (e) {
    engineActive = false;
    diagLog('auto', `引擎播种异常（保持 flat 镜像）：${String(e)}`);
  }
}

async function ensureEngineSessionInner(field: StarterFieldEvidence): Promise<void> {
  // 2026-12-25：播种有多个异步 await（wasm 初始化/图鉴加载/敌方配置匹配），期间若跨过
  // 显示会话边界（结算/停止/新局 ⇒ closeDisplaySession 纪元自增）⇒ 播种必须中止，
  // 否则会用结算保留名单把上一局重新种成 turn=1 幻影会话并拉起军师 Worker。
  // 判据取显示纪元（手动扫描页也可安全共用：无边界时纪元恒不变）。
  const displayEpochAtSeedEntry = getDisplaySessionSnapshot().epoch;
  // 我方名册合成：视觉识别名 ∪ 协议白名单名（槽序对齐；识别优先，白名单补空）。
  // F-44③：合并顺序 = 协议真值（含用户首发修正，金标准）> 视觉 > 白名单——修正名
  //（如「妙脆角→迪莫」）必须压过未修正的视觉/白名单读数，全链才吃得到。
  const whitelist = getRecognitionWhitelist();
  const wlMyNames = (whitelist.my ?? []).map((p) => p[0]);
  const wlEnemyNames = (whitelist.enemy ?? []).map((p) => p[0]);
  /**
   * ADR-444 D2.1：播种名单优先读 Rust BattleTruth 6 槽视图（slot 已由实体/簇/petId 仲裁、
   * 同名重复已被 upsert 合并）；Rust 槽全空（尚未锚定）才回落 TS 拼装面。
   */
  const protoNamesFromRust = (side: 'my' | 'enemy'): (string | null)[] | null => {
    const slots = getTruthSlots(side);
    if (!slots) return null;
    const names = slots.map((r) => (r?.name ?? null) as string | null);
    return names.some(Boolean) ? names : null;
  };
  const protoMyNames = protoNamesFromRust('my') ?? getProtocolLineupNames('my');
  const protoEnemyNames = protoNamesFromRust('enemy') ?? getProtocolLineupNames('enemy');
  // ADR-452 S1（L1-020）：视觉零权级——`autoRosters`（视觉首发识别）不再作为播种名单来源，
  // 协议缺席 = 空槽/占位。白名单它是 0x3bc/接缝的**协议**面，保留作空槽兜底（S2 再收口）。
  const mergedMy: (string | null)[] = Array.from(
    { length: 6 },
    (_, i) => (protoMyNames[i] ?? '').trim() || wlMyNames[i] || null,
  );
  // 2026-10-21（用户口径：大师以下开局拿不到敌方 6 只 ⇒ 走另一条路径）：
  // 敌方**隐藏局**只认协议已揭示名（0x132c/0x131a），不代视觉/白名单/历史/先验——
  // 开局全空 = 6 个占位，随协议揭示逐一 upsert。大师以上（0x3bc 敌 6 只可见）保持原路径。
  const enemyHiddenAtStart = isEnemyLineupHiddenAtStart();
  const mergedEnemy: (string | null)[] = Array.from(
    { length: 6 },
    (_, i) =>
      (protoEnemyNames[i] ?? '').trim() ||
      (enemyHiddenAtStart ? null : (wlEnemyNames[i] || null)),
  );
  let imported = getImportedMyPets();
  const importedName = getImportedTeamName();
  const importedEpoch = getImportedTeamEpoch();
  const epochNow = getProtocolBattleEpoch();
  // 2026-10-21：带入队是「本局」语义——纪元不一致 = 上一局残留（点球晚于 0x3bc 时
  // applyGameBoundaryCommon 没跑到）。旧实现会整份塞进本局引擎 ⇒ 我方 6 只全错。
  if (imported && importedEpoch > 0 && epochNow > 0 && importedEpoch !== epochNow) {
    diagLog(
      'team-import',
      `带入队跨局残留（带入纪元 ${importedEpoch} ≠ 当前 ${epochNow}）⇒ 丢弃并按本局名单播种`,
    );
    clearImportedTeam();
    imported = null;
  }
  if (imported) {
    diagLog('auto', `播种我方 = 队伍带入「${importedName ?? ''}」（${imported.filter(Boolean).length}/${imported.length} 槽；识别仅交叉校验）`);
  } else {
    const myKnown = mergedMy.filter(Boolean).length;
    const enemyKnown = mergedEnemy.filter(Boolean).length;
    diagLog(
      'auto',
      `播种名册合成：我方协议/白名单 = ${myKnown}/6 [${mergedMy.map((n) => n ?? '-').join('、')}]，敌方 = ${enemyKnown}/6${enemyHiddenAtStart ? '（大师以下·敌方隐藏：占位起步，逐只揭示）' : ''}`,
    );
  }
  try {
    const ready = isBattleWasmReady() ? true : await initBattleWasm();
    if (!ready) return;
    const [catalog, skillList] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
    const byName = buildCatalogNameIndex(catalog);
    const skillIdByName = new Map(skillList.map((s) => [catalogNameKey(s.name), s.id] as const));
    const skillById = new Map(skillList.map((s) => [s.id, s] as const));

    // 敌方配置匹配（网关/登录态不可用时空表；技能名 → 引擎技能 ID）。
    // ★ 2026-12-01（ADR-441 / F2）：**传未过滤的 mergedEnemy**——旧实现先 filter(Boolean)
    // 再匹配，隐藏局（0x132c 揭示前有 null 洞）下 index 被压缩 ⇒ matched 的 slot 与名单槽
    // 错位（此前只写不读没暴露；现在要消费，必须修）。
    let enemyMatchedForSeed: Map<number, EnemyPetConfig> | null = null;
    if (mergedEnemy.some(Boolean)) {
      const enemyPetsForMatch = await buildEnemyMatchPets(mergedEnemy, async (name) => {
        const hit = byName.get(catalogNameKey(name));
        if (!hit) return null;
        // G5 wiki 常见配装兜底（2026-10-14 用户口径：携带率高的几项 > 空技能兜底；
        // 快照缺失回落旧行为）
        const fb = await wikiFallbackForForm(hit.form);
        return {
          formUid: hit.form.formUid,
          fallbackSkills: fb?.skillNames ?? [],
          fallbackNature: fb?.natureName ?? null,
          fallbackIvs: fb?.ivValues ?? null,
        };
      });
      const matched = await matchEnemyConfigs(enemyPetsForMatch);
      enemyMatchedForSeed = matched;
      // M2 2-5（Z-6 ② · ADR-044 D6）：FALLBACK/无配置显式标记，与 Android
      // EnemyConfigMatcher 汇总日志同口径（fallback=读库兜底 / 无配置=完全空，
      // 引擎对无配置槽走裸种族值+技能池兜底）——禁止以「匹配完成」掩盖配置不完整。
      let fallbackCount = 0;
      // ★ 2026-12-01：完整常见配装随槽留存（性格/个体/技能元数据）——**只读估算沙箱**用，
      // 不进引擎真值态（CORR-BATTLE-052④）。六维 = base + 个体 + 性格重算。
      // ADR-514 P1 起 L1/L2 命中配置另经 battle_seed_enemy_belief 进 belief 预设档
      // （观测可修正/矛盾弃置，非显示真值层——052 的显示协议单源口径不变）。
      const nextCommon = new Map<number, EnemyCommonBuildSlot>();
      matched.forEach((cfg, slot) => {
        if (cfg.source === 'fallback') fallbackCount += 1;
        enemySkillNamesBySlot.set(slot, cfg.skillNames);
        // F-85/D1：先验样本量随槽记录（L2 单形态聚合 / 缓存回放 / L1 整队 usage；FALLBACK=0）
        enemyPriorSampleBySlot.set(slot, cfg.sampleCount ?? 0);
        const name = mergedEnemy[slot] ?? '';
        const form = name ? byName.get(catalogNameKey(name))?.form : undefined;
        const ivs = cfg.ivValues
          ? {
              hp: cfg.ivValues.hp ?? 0,
              attack: cfg.ivValues.attack ?? 0,
              magicAttack: cfg.ivValues.magic_attack ?? 0,
              defense: cfg.ivValues.defense ?? 0,
              magicDefense: cfg.ivValues.magic_defense ?? 0,
              speed: cfg.ivValues.speed ?? 0,
            }
          : undefined;
        // 缺个体 ⇒ 与引擎播种同口径（满个体）；缺性格 ⇒ 中性。两者都缺 = 与引擎值等价，
        // 不会把「未知」伪装成新信息（assumptions 里会写清来源）。
        const stats = form
          ? (calculatePetStats(form.baseStats, ivs ?? balancedIvs(), parseNatureModifier(cfg.natureName)) as Stats)
          : null;
        const skills = cfg.skillNames
          .map((n) => skillIdByName.get(catalogNameKey(n)))
          .filter((id): id is number => id != null)
          .map((id) => skillById.get(id))
          .filter((s): s is NonNullable<typeof s> => !!s)
          .map((s) => ({
            name: s.name,
            power: s.power ?? 0,
            type: s.type,
            category: s.category,
          }));
        nextCommon.set(slot, {
          name,
          natureName: cfg.natureName,
          ivValues: cfg.ivValues,
          stats,
          skills,
          source: cfg.source,
          sampleCount: cfg.sampleCount ?? 0,
        });
      });
      setEnemyCommonBySlot(nextCommon);
      const configured = enemyPetsForMatch.filter((p) => p.name).length;
      const unconfigured = configured - matched.size;
      if (fallbackCount > 0 || unconfigured > 0) {
        diagLog(
          'auto',
          `敌方配置不完整：FALLBACK=${fallbackCount} 无配置=${unconfigured}` +
            `/${configured}（无配置槽引擎走裸种族值+技能池；Z-6 完整收口归 M3）`,
        );
      }
    }

    const buildSide = (
      names: (string | null)[],
      activeIdx: number | null,
      activeSkills: string[],
      enemy: boolean,
      /** F-85/D1：敌方先验样本量出参（与 pets 下标对齐；仅 enemy 侧填写）。 */
      priorSamplesOut?: number[],
      /** ADR-132 P0-①：名单槽位出参——每 push 一只记其槽位（命中序 = 紧凑序前半；
       *  供播种槽位映射 buildSeedSlotMap 与注入行锚 `index` 消费）。 */
      hitSlotsOut?: number[],
    ): Record<string, unknown>[] => {
      // ADR-086 B2：首发弹窗读取的真值技能（槽序 = 本表槽序）优先——用户拍板「全部 6 只
      // 读取以局内真值二次纠正阵容代入误差」；无弹窗数据回落既有链（活动槽识别技能/图鉴预填）。
      const popupSkills = enemy ? null : getStarterPopupSkillNames();
      if (popupSkills && popupSkills.size > 0) {
        diagLog('auto', `播种我方技能 = 首发弹窗真值覆盖 ${popupSkills.size} 槽（ADR-086）`);
      }
      // ADR-257 D1（2026-11-02）：**协议携带面优先**——0x131a f25 1..4（出战为动态栏）
      // 已按簇/名字给到全队时，播种直接用真实 4 技，不再按图鉴前 7 预填。
      // 这是「军师推荐未携带技能」的结构根因（图鉴 7 技进 runtime_skills → legal_actions）。
      const protoFaceByName = new Map<string, number[]>();
      {
        const pools = getProtocolSkillPoolBySide();
        for (const e of enemy ? pools.enemy : pools.my) {
          const ids = (e.ids ?? []).filter((id) => skillById.has(id));
          if (ids.length < 2) continue;
          protoFaceByName.set(catalogNameKey(e.name), ids);
          // 池簇名可能是昵称/形态名；物种名双键，防 roster 名与池名口径不一致时漏配。
          const species = resolvePetNameForMatch(e.name);
          if (species && species !== e.name) protoFaceByName.set(catalogNameKey(species), ids);
        }
      }
      // F-50③（2026-10-08 用户实锤：卡瓦重修正成雪山形态后技能池仍是草地形态的）：
      // 槽位形态解析 = 用户首发修正形态 > 协议形态（0x132c confId）> 默认——按形态名在
      // 家族 forms 里选形态条目，学习面/种族值随形态走（不再恒默认形态）。
      const slotForms = getResolvedSlotForms(enemy ? 'enemy' : 'my');
      const pickForm = (
        forms: PetFormEntry[],
        formName: string,
      ): PetFormEntry | null => {
        const fn = (formName ?? '').trim();
        if (!fn) return null;
        const norm = (x: string): string => x.replace(/（.*）$/, '').trim();
        const target = norm(fn);
        const exact = forms.find((f) => norm(f.formName) === target);
        if (exact) return exact;
        const loose = forms.find((f) => norm(f.formName).includes(target) || target.includes(norm(f.formName)));
        return loose ?? null;
      };
      const pets: Record<string, unknown>[] = [];
      // ★ ADR-442（2026-12-01 实机「我的队伍带入却按满个体/中性/无球算」）：
      // 带入队的 pet 对象已含 nature/ivs/bloodline/ball/skills，但播种旧实现恒传
      // null/undefined（`applyImportedTeamToEngine` 又因「会话未建」被跳过）⇒ 引擎从开局
      // 起就没吃用户配置。这里按名建索引，播种时逐槽代入（form 仍取协议形态）。
      const importedByName = new Map<string, Record<string, unknown>>();
      if (!enemy && imported) {
        for (const p of imported) {
          if (!p) continue;
          const n = typeof p.name === 'string' ? p.name : '';
          if (n) importedByName.set(catalogNameKey(n), p);
        }
      }
      names.forEach((name, i) => {
        if (!name) return;
        const hit = byName.get(catalogNameKey(name));
        if (!hit) return;
        // F-50③：形态级条目替换（同族 forms 内按名选，防名字对到别族）。
        const formEntry =
          (slotForms[i] ? pickForm(hit.family.forms, slotForms[i]) : null) ?? hit.form;
        if (formEntry !== hit.form) {
          diagLog('auto', `播种形态（F-50③）：${name} → ${formEntry.formName || 'default'}（${slotForms[i] || '协议缺'}）——技能池/种族值随形态`);
        }
        const isSlot = activeIdx != null && i === activeIdx;
        // 带入配置（仅我方；按名精确命中，缺省 null = 走原兜底）。
        const imp = !enemy ? importedByName.get(catalogNameKey(name)) : undefined;
        const impNature = typeof imp?.nature_name === 'string' && imp.nature_name ? imp.nature_name : null;
        const impBall = typeof imp?.ball_type === 'string' && imp.ball_type && imp.ball_type !== 'none'
          ? imp.ball_type
          : undefined;
        const impIvs = (() => {
          const raw = imp?.ivs as Record<string, unknown> | undefined;
          if (!raw) return undefined;
          const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
          return {
            hp: num(raw.hp),
            attack: num(raw.attack),
            magicAttack: num(raw.magic_attack),
            defense: num(raw.defense),
            magicDefense: num(raw.magic_defense),
            speed: num(raw.speed),
          };
        })();
        const teamBloodline = bloodlineFromSpecFields(imp?.bloodline_type, imp?.bloodline_element);
        // ADR-313 D8：我方协议 f47 优先覆盖带入配置（差异留痕）；敌方禁注入协议血脉（D5 红线）。
        const protoBloodline = enemy ? null : protocolMyBloodlineAtSlot(i);
        if (!enemy && protoBloodline && protoBloodline !== teamBloodline) {
          diagLog(
            'auto',
            `我方血脉协议优先（ADR-313 D8，播种）：槽 ${i + 1}「${name}」带入快照血脉=${teamBloodline ?? '无'}（含缺省兜底）→ 协议 f47=${protoBloodline}`,
          );
          queueFixPending(
            'f47_protocol_bloodline',
            `播种:${i}:${name}`,
            `槽 ${i + 1}「${name}」带入=${teamBloodline ?? '无'}→协议 f47=${protoBloodline}（播种），待引擎快照回读`,
            undefined,
            { petName: name, expected: protoBloodline },
          );
        }
        const impBloodline = protoBloodline ?? teamBloodline;
        // 带入技能（SnapSkill.name）→ 图鉴 id；≥4 技才认整面（残缺面不写，同下方口径）。
        const impSkillIds = Array.isArray(imp?.skills)
          ? (imp.skills as Array<{ name?: unknown }>)
              .map((s) => (typeof s?.name === 'string' ? skillIdByName.get(catalogNameKey(s.name)) : undefined))
              .filter((id): id is number => id != null)
          : [];
        // 2026-11-04（CORR-BATTLE-052④ · 实机「敌方技能总是暂无伤害预估」）：
        // **敌方播种技能面只认协议**，不再用配置推断（`enemySkillNamesBySlot` 来自广场/使用率匹配）。
        // 证据：实机敌方「梦想三三」协议面 = 顶端优势/丛花陷阱…，而引擎播种面 =
        // 防御反击/甜心续航/叠势/破罐破摔（别家配装）⇒ 预估按名匹配全失败 ⇒ 敌方技能恒「暂无预估」。
        // 口径：推断配装可以出现在「可能的威胁技能」候选区（不冒充携带），但**不得进引擎**
        // ——它会让预估/军师按错的技能面演算（L1-019：不猜的数据不进决策链）。
        // 2026-12-23 ADR-514 P1 勘误：敌方培养配置（性格/个体）另经 battleSeedEnemyBelief 进 belief 预设档（观测可修正/矛盾弃置，属性维不属 052④ 管辖）；技能面 seed 待整队强命中信号恢复后另批评估（052④ 边界维持）
        const skillNames = enemy
          ? []
          : (popupSkills?.get(i) ?? (isSlot ? activeSkills : []));
        // 技能名 → id：**两侧同归一化**（2026-09-21 实机「面板上一个技能都没有」）：OCR 出的
        // 技能名可能是繁体（美术字体），而图鉴名是简体 ⇒ 只归一化一侧必然全量失配、静默丢光技能。
        // ★ ADR-442：我方带入队有完整 4 技面时以带入为准（用户配置 > 弹窗/视觉）。
        let selectedSkillIds = !enemy && impSkillIds.length >= 4
          ? impSkillIds
          : skillNames
              .map((n) => skillIdByName.get(catalogNameKey(n)))
              .filter((id): id is number => id != null);
        if (!enemy && impSkillIds.length >= 4 && selectedSkillIds === impSkillIds) {
          diagLog('auto', `播种技能面（我·带入队伍）：${name} ${impSkillIds.length} 技${impBall ? ` · 咕噜球=${impBall}` : ''}${impNature ? ` · 性格=${impNature}` : ''}`);
        }
        // 留痕：读到几个技能名、解析出几个 id、没命中的是哪些（未命中即「面板无技能」的直接原因）
        if (skillNames.length > 0 && selectedSkillIds.length < skillNames.length) {
          const missed = skillNames.filter((n) => skillIdByName.get(catalogNameKey(n)) == null);
          diagLog(
            'auto',
            `技能名→id 未命中 ${missed.length}/${skillNames.length}（${enemy ? '敌' : '我'}侧）：${missed.slice(0, 8).join('|')}`,
          );
        }
        // 批3：我方非活动槽技能兜底（用户实测开局出现「撞击」占位技能）——旧实现非活动槽
        // 技能恒 []，toWasmPetForm 空技能 → 引擎撞击兜底，换上场首帧即显示「撞击」。
        // ADR-257 D1：先吃**协议携带面**（0x131a f25 1..4 / 出战动态栏），有则直接用；
        // 无才按图鉴 learnset 前 7 预填。
        // ADR-263：预填面**必须声明 assumed**（引擎据此硬闸军师）——旧实现靠 TS 停发闸
        // 事后推断，存在首回合冷启动/会话重建窗口（今日实机 09:18:24 已在推荐学习面技）。
        let faceAssumed = false;
        if (selectedSkillIds.length === 0) {
          const protoIds = protoFaceByName.get(catalogNameKey(name)) ?? [];
          if (protoIds.length >= 2) {
            selectedSkillIds = protoIds.slice(0, 7);
            diagLog(
              'auto',
              `播种技能面（${enemy ? '敌' : '我'}·协议携带）：${name} ${selectedSkillIds.length} 技`,
            );
          } else if (!isSlot && !enemy) {
            // F-110（2026-10-16）：我方预填 4→7（battle_7skills 形态实有 7 槽；上场后视觉
            // 回写逐帧校正为真值，预填只是防「撞击」兜底）；敌方不预填。
            selectedSkillIds = formEntry.skills
              .map((l) => l.skillId)
              .filter((id) => skillById.has(id))
              .slice(0, 7);
            faceAssumed = true;
            diagLog(
              'auto',
              `播种技能面（我·图鉴预填·assumed）：${name} ${selectedSkillIds.length} 技（协议携带面未到）`,
            );
          }
        }
        // ADR-263：**残缺面（1~3 技）也是推测面**——视觉/弹窗只读到部分技能时不能宣称
        // 「这就是携带面」（普通形态 4 技、7 技形态 ≥5；其余视为未校准，军师停发）。
        if (!enemy && !faceAssumed && selectedSkillIds.length > 0 && selectedSkillIds.length < 4) {
          faceAssumed = true;
          diagLog(
            'auto',
            `播种技能面（我·残缺 ${selectedSkillIds.length} 技·assumed）：${name}——军师停发至完整携带面到达`,
          );
        }
        // 我方一个技能都解析不出（图鉴缺失等极端情况）⇒ `toWasmPetForm` 会落「撞击」占位面，
        // 同样不是携带面：显式标 assumed（共享构建器不再按空技能自动推断，见 teamToWasm）。
        if (!enemy && !faceAssumed && selectedSkillIds.length === 0) {
          faceAssumed = true;
          diagLog('auto', `播种技能面（我·无技能·assumed）：${name}——撞击占位面，军师停发`);
        }
        pets.push(
          toWasmPetForm(
            formEntry,
            impNature,
            skillById,
            impIvs,
            impBloodline,
            selectedSkillIds,
            impBall,
            hit.family.forms,
            faceAssumed ? 'assumed' : undefined,
            // 我方：缺协议/配置血脉时按用户口径兜底首个系别；敌方：None 是未知（D5 不注入 f47）。
            !enemy,
          ),
        );
        hitSlotsOut?.push(i);
        if (enemy) priorSamplesOut?.push(enemyPriorSampleBySlot.get(i) ?? 0);
      });
      return pets;
    };

    // ADR-132 P2 实机 2026-10-18（敌侧整体错一位根因）：视觉场把「未知」编码为 -1，
    // 旧写法 `?? null` 只挡 null——-1 被当成**旋转量**（rotate 守卫 active<=0 不旋转，
    // 但 buildSeedSlotMap 的 (k-rot) 仍按 -1 旋转）⇒ 名单槽→引擎下标整表 +1 错位（实测
    // 敌[1,2,3,4,5,0]）：敌出战恒指向下一只（古卷执政官≠迪莫）、技能/伤害/阵亡全链错位、
    // 影子仿真自死扣穿命格。未知（<0）一律归一 null（= 不旋转，L1-019 不猜）。
    // 2026-11-04 用户裁定（**视觉完全降级，协议全链路一级**）：首发旋转位以
    // **协议 creature 出战证据**优先（`getProtocolCreatureActive` 直接给 roster 槽），
    // 视觉 `myActiveIdx` 仅在协议尚未给出该侧时作补充——不再让 OCR 决定首发。
    // 旧口径 = 视觉先决定旋转，协议在 Rust reducer 内只补缺口 ⇒ 视觉未稳时首发必错，
    // 只能靠后续「重启会话校正」追平（实机 00:13 播种、00:18 才校正，中间无预估值）。
    const protoMyActive = getProtocolCreatureActive('my');
    const protoEnemyActive = getProtocolCreatureActive('enemy');
    const slotOrNull = (s: number | null | undefined): number | null =>
      typeof s === 'number' && s >= 0 ? s : null;
    const myActiveIdx =
      slotOrNull(protoMyActive?.slot)
      ?? (field.myActiveIdx != null && field.myActiveIdx >= 0 ? field.myActiveIdx : null);
    const enemyActiveIdx =
      slotOrNull(protoEnemyActive?.slot)
      ?? (field.enemyActiveIdx != null && field.enemyActiveIdx >= 0 ? field.enemyActiveIdx : null);
    // 播种首发来源留痕：供首帧校准判断是否需要重启校正（见 calibrateStartersWithRecognition）。
    engineSeedMyStarterResolved = myActiveIdx != null;
    engineSeedEnemyStarterResolved = enemyActiveIdx != null;
    // 活跃精灵转 current_idx=0 语义：构建后按 activeIdx 旋转（引擎以 pets[0] 为首发）。
    const rotate = <T,>(arr: T[], active: number | null): T[] => {
      if (active == null || active <= 0 || active >= arr.length) return arr;
      return [...arr.slice(active), ...arr.slice(0, active)];
    };
    // 我方：带入队优先（槽序旋转后滤空——旋转必须按槽位下标，先转后滤保序）；否则视觉∪白名单识别路径。
    // ADR-132 P0-①：命中槽序出参（播种槽位映射——修正回注/注入行锚的定位依据）。
    // ADR-132 F-95 加固：带入队**按名对位到名单槽序**后再旋转（队槽序与名单槽序不假设一致）。
    const myHitSlots: number[] = [];
    let importedOrdered: Array<Record<string, unknown> | null> | null = null;
    let myPets: Record<string, unknown>[];
    if (imported) {
      importedOrdered = reorderImportedByRoster(imported, mergedMy).map((p, slot) =>
        // ADR-313 D8：我方可带入队配置由协议 f47 血脉覆盖（差异留痕）。
        p ? overlayProtocolMyBloodline(p, slot, '播种') : null,
      );
      myPets = rotate(importedOrdered.slice(), myActiveIdx).filter(
        (p): p is Record<string, unknown> => p !== null,
      );
      // 2026-10-21：带入队与当前名单**零对位**（名字全对不上）⇒ 这不是本局的队伍配置，
      // 丢掉并按名单重建。旧实现此时得到一个空 myPets 再放弃播种（或更糟：错位命中）。
      if (myPets.length === 0) {
        diagLog(
          'team-import',
          `带入队与当前名单零对位（带入[${imported
            .map((p) => (typeof p?.name === 'string' ? p.name : '-'))
            .join('、')}] / 名单[${mergedMy.map((n) => n ?? '-').join('、')}]）⇒ 丢弃带入，按本局名单播种`,
        );
        clearImportedTeam();
        imported = null;
        importedOrdered = null;
        myPets = buildSide(mergedMy, myActiveIdx, (field.mySkillNames ?? []), false, undefined, myHitSlots);
      }
    } else {
      myPets = buildSide(mergedMy, myActiveIdx, (field.mySkillNames ?? []), false, undefined, myHitSlots);
    }
    // 敌方：图鉴可命中名先建（广场匹配配置在 matchEnemyConfigs 段）；缺槽以占位补齐至 6
    //（G4 is_placeholder——大师下敌不可见是常态，引擎侧「不预设、随揭示 upsert 换真身」）。
    // F-85/D1：敌方先验样本量随槽收集（与 enemyPets 下标对齐；占位槽样本 0）。
    const enemyPriorSamples: number[] = [];
    const enemyHitSlots: number[] = [];
    const enemyPets = buildSide(mergedEnemy, enemyActiveIdx, [], true, enemyPriorSamples, enemyHitSlots);
    while (enemyPets.length < 6) {
      enemyPets.push({
        name: `未知精灵${enemyPets.length + 1}`,
        types: ['normal'],
        hp: 120,
        skills: [],
        is_placeholder: true,
      });
      enemyPriorSamples.push(0);
    }
    if (myPets.length === 0) {
      diagLog('auto', '播种放弃：我方一名可配置精灵都没有（无带入、识别/白名单/图鉴全空）');
      return;
    }
    // F-85 晚批 #5（2026-10-16 实机「我方只剩 5 只」定因：「青霜」= 玩家昵称、图鉴未命中
    // 被 buildSide 静默跳过，我方旧实现无补齐 ⇒ 引擎/面板缺槽；敌方早有占位补齐）。同口径
    // 补至 6（is_placeholder：占位不参战、随揭示/形态级到达 upsert 换真身；座次从此恒 6）。
    // 注：昵称槽的**显示真身**由名称链解（rosterFromStarter 弱源让位 creature 形态级）；
    // 引擎配置补齐走形态级 upsert 后续批次（登记）。
    while (myPets.length < 6) {
      myPets.push({
        name: `未知精灵${myPets.length + 1}`,
        types: ['normal'],
        hp: 120,
        skills: [],
        is_placeholder: true,
      });
    }
    // 带入路径已按槽位旋转过，不再二次旋转。
    // ADR-444 D2.3：buildSide 产出的 pets 是**紧凑数组**（空槽跳过），rotate 必须用
    // 「活跃槽 → 紧凑下标」换算；直接用名单槽会因空槽错位（首发显错宠）。
    const myCompactActive = (() => {
      if (myActiveIdx == null) return null;
      const i = myHitSlots.indexOf(myActiveIdx);
      return i >= 0 ? i : myActiveIdx;
    })();
    const myRotated = imported ? myPets : rotate(myPets, myCompactActive);
    // F-85/D1（2026-10-16 拍板）：敌首发未观测（0x3bc 播种）⇒ 先验假设首发。
    // 2026-10-20（F-184 实机「第0回合分辨不出双方首发」）：0x1316 lineup 的**队序首名**
    // 是比历史先验更贴近本局的首发候选（实机敌方 0x1316 首名=帅帅魔偶，而 0x3bc 名单序
    // 把帅帅魔偶排在末位 ⇒ 旧先验 most 选了海豹船长，首回合卡面/配置推断全偏）。
    // 顺序：战场已观测 > 0x1316 队序首名（命中名单） > 历史先验 most。命中即置 0 号槽；
    // 真首发仍由战场帧校准覆盖（这里只是**先验**，日志如实标注）。
    const wlEnemyLead = (wlEnemyNames[0] ?? '').trim();
    const wlEnemyLeadIdx = wlEnemyLead
      ? mergedEnemy.findIndex((n) => !!n && nameMatches(n, wlEnemyLead))
      : -1;
    const enemyLeadIdx =
      enemyActiveIdx ??
      (wlEnemyLeadIdx >= 0
        ? wlEnemyLeadIdx
        : pickPriorMostLeadIdx(enemyPriorSamples.map((sample, index) => ({ index, sample }))));
    if (enemyActiveIdx == null) {
      diagLog(
        'auto',
        `敌方首发假设（${wlEnemyLeadIdx >= 0 ? `0x1316 队序首「${wlEnemyLead}」` : '先验 most · F-85/D1'}）：置 ${enemyLeadIdx} 号槽（先验样本=${enemyPriorSamples[enemyLeadIdx] ?? 0}；真首发由战场帧校准）`,
      );
    }
    const enemyCompactLead = (() => {
      const i = enemyHitSlots.indexOf(enemyLeadIdx);
      return i >= 0 ? i : enemyLeadIdx;
    })();
    const enemyRotated = rotate(enemyPets, enemyCompactLead);
    // ADR-132 P0-①：登记「名单槽位 → 引擎下标」映射（修正回注/注入行锚消费；与上述
    // buildSide 命中序 + 占位补齐 + 旋转完全同序——pets 数组此后只原位 upsert 不重排，
    // 映射整局稳定）。protocolTruthFeed 侧同步登记（注入行携带 index）。
    const mySlotMap = importedOrdered
      ? buildImportedSlotMap(importedOrdered, myActiveIdx)
      : buildSeedSlotMap(myHitSlots, myActiveIdx);
    const enemySlotMap = buildSeedSlotMap(enemyHitSlots, enemyLeadIdx);
    // ADR-178：**播种即挂协议实例锚**——名单槽 s（0x132c 簇段解码 base+slot → entity）
    // → 引擎下标 slotMap[s] 的宠物对象带 `entityId`，随对象旋转/原位 upsert/改名存续。
    // 0x132c 缺席槽不挂（中盘启动），由注入行逐拍回填。**槽位变化安全**：锚挂在宠物
    // 对象上而非独立槽位表——不维护第二份会漂移的映射；占位降级 upsert 由 wasm 侧
    // is_placeholder 语义摘锚。
    const attachEntities = (
      pets: Record<string, unknown>[],
      side: 'my' | 'enemy',
      slotMap: number[] | null,
    ): void => {
      if (!slotMap) return;
      for (let s = 0; s < 6; s += 1) {
        const ent = getRosterEntityBySlot(side, s);
        const ei = slotMap[s];
        if (ent != null && typeof ei === 'number' && ei >= 0 && ei < pets.length) {
          pets[ei].entityId = ent;
        }
      }
    };
    attachEntities(myRotated, 'my', mySlotMap);
    attachEntities(enemyRotated, 'enemy', enemySlotMap);
    engineSlotMapState = { my: mySlotMap, enemy: enemySlotMap };
    setEngineSlotMap(engineSlotMapState);
    diagLog(
      'auto',
      `播种槽位映射（ADR-132 P0-①）：我[${mySlotMap.join(',')}] 敌[${enemySlotMap.join(',')}]（名单槽 → 引擎下标；实体锚随槽挂载 ADR-178）`,
    );
    // 共鸣魔法（2026-11-04）：Team 只存 magicId，带入时已反查成名称；
    // 不传 ⇒ 引擎 has_resonance_magic() 恒 false ⇒ 合法动作里永远没有愿力冲击。
    // boundary-common 归一化：战斗级 `my_resonance_magic`（wasm 方言）优先。
    // 2026-11-04 二轮（实机「合法动作没有愿力」）：**未导入队伍**时导入侧为空 ⇒ 引擎恒 false。
    // 协议 0x132c f35 已给出真值时用它（协议一级），导入配置只作首选源。
    const magicName = getImportedResonanceMagic() || getProtocolResonanceName() || '';
    // ADR-460 P2-2a：军师会话档位 Free → Standard。档位已不携带算力预算（搜索零预算化，
    // 推进由 inline 宿主泵决定），这里选的是**机体配置**——Standard 挂启发式 rollout
    // （ADR-298 D5），Free 的纯随机 rollout 已按零预算口径退役（wasm advisor_for 时间项恒 0）。
    // 2026-12-25：真正写引擎/镜像前复查显示纪元——播种 await 期间发生边界则中止
    //（不创建幻影会话，避免 adopt 打开新决策点拉起永不停机的军师 Worker）。
    if (getDisplaySessionSnapshot().epoch !== displayEpochAtSeedEntry) {
      diagLog('auto', '引擎播种中止：播种期间越过会话边界（结算/停止/新局）');
      return;
    }
    const snap = mirrorBattleStart(
      {
        my: { pets: myRotated },
        enemy: { pets: enemyRotated },
        ...(magicName ? { my_resonance_magic: magicName } : {}),
      },
      'Standard',
    );
    if (magicName) diagLog('auto', `播种携带共鸣魔法：${magicName}（引擎按类型初始化剩余次数）`);
    engineSnapshot = snap;
    resolvePendingFixChecksInSnapshot(snap);
    engineHomeIdx = typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
    engineActive = !snap.finished;
    // ADR-514 P1：会话已建 → L1/L2 命中配置（仅属性维）经 battle_seed_enemy_belief 进
    // belief 预设档。必须在 battleStart 之后（之前无会话必失败），且按 enemySlotMap
    // 把名单槽映射到引擎下标（首发旋转后二者不同空间）。
    if (engineActive && enemyMatchedForSeed) {
      seedEnemyBeliefsFromMatch(enemyMatchedForSeed, {
        epochKey: String(epochNow),
        enemySide: 1 - engineHomeIdx,
        slotMap: enemySlotMap,
      });
    }
    // 新引擎会话 = 新错位基线（批10B-6 探针状态复位；含 P0-5 回升连击）
    misalignStreak = 0;
    misalignRecoverStreak = 0;
    resetDesyncAndSilenceGuards();
    // 新引擎会话 = 新技能面基线（2026-11-01：上一局的「未落地」不得带进新局）
    skillFaceStale = false;
  skillFaceUncalibrated = false;
    lastSkillFaceStaleLogged = '';
    // 每局重置一次性的驱动日志闸（2026-10-18：旧实现跨局不复位 ⇒ 第二局起静默）。
    roundCloseSkipLogged = false;
    // 局2 #7：新会话 = 收束在途窗口重开（否则上局末时间戳压制新局前 4s 兜底）。
    lastRoundCloseDrivenAt = 0;
    engineFinishedWhileLiveLogged = false;
    bannerYieldLogged = false;
    protocolSkillPoolKey = '';
    syncAdviceDegraded();
    // ADR-137 P-B1：播种成功 = 训练样本基线回合（turn 0，开局特征 + 空事件）。
    try {
      assistantTrainingRecorder.setBaseline();
    } catch (e) {
      diagLog('auto', `训练样本基线采集异常（不阻断）：${String(e)}`);
    }
    // 2026-10-18（首回合技能=learnset 兜底根因）：auto-import 与 seed 存在竞态——seed
    // 入口读 `imported` 时导入可能尚未落态（异步 convertTeam），seed 用图鉴预填 7 技
    // （用户「像兜底技能」），要等第一回合 step 才被后续回注纠正。seed 完成后补回注一次
    // （幂等，按名对位；引擎已建 ⇒ apply 走原位 upsert）。
    if (!imported) {
      const lateImported = getImportedMyPets();
      if (lateImported) {
        applyImportedTeamToEngine(lateImported, getProtocolLineupNames('my'), '播种后补回注');
      }
    }
  } catch {
    // 引擎会话播种失败静默：镜像保持 flat 识别态（不硬造对局）。
    engineActive = false;
  }
}

// ── ADR-132 P0-①：引擎播种槽位映射 + 首发修正回注 applier（2026-10-16）────────────

/** 播种槽位映射（名单槽位 → 引擎宠物下标；与 ensureEngineSessionInner 的「命中序 +
 *  占位补齐 + 首发旋转」完全同序）。修正回注/注入行锚据此定位引擎侧宠物。null = 未播种。 */
let engineSlotMapState: { my: number[] | null; enemy: number[] | null } = { my: null, enemy: null };
/** ADR-132 P0-③：首发校准「场上未解析」留痕去重（每局一次；见 calibrateStartersWithRecognition）。 */
let calibrateNoFieldLogged = false;

/** ADR-132 P0-①：名单槽位 → 引擎下标（命中槽按名单序 + 未命中槽升序补占位，再按首发
 *  旋转——与播种 buildSide/pad/rotate 同序；activeIdx 语义 = 紧凑数组旋转位）。 */
export function buildSeedSlotMap(hitSlots: number[], activeIdx: number | null): number[] {
  const order = [...hitSlots];
  for (let i = 0; i < 6; i += 1) if (!hitSlots.includes(i)) order.push(i);
  // 未知首发（-1）不是旋转量——按不旋转（0）处理（2026-10-18 实机：-1 曾把整表转 +1）。
  const rot = activeIdx != null && activeIdx >= 0 ? activeIdx : 0;
  const map = new Array(6).fill(-1) as number[];
  order.forEach((slot, k) => {
    map[slot] = (k - rot + 6) % 6;
  });
  return map;
}

/** ADR-132 P0-①：带入队路径的槽位映射（`rotate(imported, active)` 后滤空——与播种同序）。 */
export function buildImportedSlotMap(
  imported: ReadonlyArray<unknown | null>,
  activeIdx: number | null,
): number[] {
  const rot = activeIdx != null && activeIdx >= 0 ? activeIdx : 0;
  const map = new Array(6).fill(-1) as number[];
  let compact = 0;
  for (let k = 0; k < 6; k += 1) {
    const slot = (k + rot) % 6;
    if (imported[slot] != null) {
      map[slot] = compact;
      compact += 1;
    }
  }
  return map;
}

/** ADR-132 P0-①：修正回注引擎 applier 注册（协议真值层 noteStarterCorrection 回调单点）。 */
registerStarterCorrectionApplier((corr) => {
  // ADR-132 F-95（D2=(b)）：**确认回注 = 金标准名单事件** ⇒ 阵容自动代入（独立于引擎会话
  // 状态；代入成功后由 maybeAutoImportTeam 内回注引擎）。
  void maybeAutoImportTeam('确认回注', corr.names);
  void applyStarterCorrectionToEngine(corr);
});

// ADR-132 P1（2026-10-16）：**协议收束驱动引擎**接线（推进主通道；横幅降兜底）。
// ADR-359：逐回合语料需要引擎回合号 —— 以 enricher 注入（不改收束驱动主链）。
registerRoundFactsEnricher(() => ({
  engineTurn: typeof engineSnapshot?.turn === 'number' ? engineSnapshot.turn : null,
}));
registerRoundCloseDriver((info) => {
  // ADR-264 D1 口径修正（2026-11-04）：**收回合时刻**做回合真相对拍。
  // 旧实现拿「当前时刻」的显示回合 vs truth 当前回合 ⇒ 换回合瞬间必然一边先动一边后动，
  // 实机 15/29 分歧里混着这种滞后噪声，污染「能否退役」的判断。
  // 现改为：闭合回合号 + 收束时刻 ⇒ 问 truth「那一刻你观测到第几回合」，一致才算过。
  noteTruthDiffTurnAtClose(info.round, Date.now());
  // ★ 2026-11-14 画面→面板视觉对拍（用户指令「自己验证，不要每次让我来说」）：
  // **节拍由模块自己管**（★用户指正：技能区呈现时刻不固定、横幅仅 0.x 秒）——
  // 模块内 FIRST_DELAY_MS(350ms) 起、POLL_INTERVAL_MS(150ms) 连续采样至 WINDOW_MS(6s)，
  // 因此这里**不再叠加延迟**（旧版此处 1800ms 会把 0.3s 横幅整段错过）。
  // 差异只落诊断（L1-020：视觉零权级，不写任何真值字段）。内部全兜底不抛。
  const proc = getTargetProcessName();
  if (proc) void runVisionCrossCheck(proc, info.round);
  return driveEngineFromClosedRound(info);
});
/**
 * 2026-10-20（F-155 源头闸）：收束驱动已绑定 ⇒ **禁止按 0x131a 回合提示占位推进**。
 * 旧实现在提示领先时用 resonance_only 把引擎占位推到当前回合，真实动作随后才到 ⇒
 * 要么收束时二次结算（超推）、要么旧守卫直接丢弃该回合（实机 R6 丢失，状态永久少一回合）。
 * 主通道在 ⇒ 引擎必须等真实动作收束后再步进；漏帧由日志暴露，不用占位糊住。
 */
let protocolCloseDriverBound = true;
/** 占位追赶让位日志只打一次（防每帧刷屏）。 */
let placeholderCatchupYieldLogged = false;
/**
 * ★ ADR-442（2026-12-02）：最近已应用 `step` 的收束回合。
 * 同一回合的收束回调可能来两次（bothActed + 迟到动作/结算补收束）——旧实现每次回调都
 * `stepEngineBoth` ⇒ 引擎永久 +1 ⇒ `desync_guard` 归一后 Δ=1 连续命中 ⇒ 整局军师停发。
 * 只拦「同一 round 的重复回调」；F-155 的「超推也按真实动作结算」不受影响。
 */
let lastCloseAppliedRound = -1;
/**
 * ADR-444 D2.2：是否已有**真实动作 step**（有已结算结果 ⇒ 禁止重建）。
 * 由收束主通道/横幅通道的一次真实 step 置位；新局/会话复位清。
 */
let engineRealStepSeen = false;

// 2026-10-18：真值注入只改会话内部态、不产新快照（battle_apply_protocol_truth 契约）——
// 注入后必须回读 `battle_current_snapshot` 刷新视图，否则面板/黑匣子仍是注入前（阵亡漏显）。
registerEngineSnapshotRefresher(() => {
  if (!engineActive) return;
  const snap = battleCurrentSnapshot();
  if (snap) {
    engineSnapshot = snap;
    // 2026-10-18：浮窗镜像同步吃最新引擎快照（配置回注/注入后即时刷新，不等下一回合 step）。
    adoptEngineSnapshot('engine', snap);
    resolvePendingFixChecksInSnapshot(snap);
  }
});

/** 协议技能池回写去重签名（池内容不变零写入）。 */
let protocolSkillPoolKey = '';
/** ADR-448 L0：技能池逐条目审计去重（side|name；内容变化才打）。 */
const lastSkillPoolEntryAudit = new Map<string, string>();
/**
 * 2026-10-18（F-110 续 + 「协议读得出 7 技、面板只显 4」根修）：
 * **协议携带技能池 → 引擎 runtime 技能面同步**（双侧）。
 *
 * 为什么需要：引擎播种技能来自「带入队伍配置 4 技 / 图鉴预填」，而协议 0x131a 的
 * `clusterSkillIds` 才是**实际携带**（本模式实有 7 槽）。视觉技能回写只覆盖可见 4 槽，
 * 且会把导入配置的技能面压回 4 ⇒ 预估/军师只看到 4 技、应对技缺失（等价交换/潮汐
 * 模拟不出效果）。本通道按协议池逐槽 replace（名字同归一化），只增改不删除。
 */
async function syncEngineSkillsFromProtocolPool(source: string): Promise<void> {
  if (!engineActive || !engineSnapshot) return;
  try {
    const pool = getProtocolSkillPoolBySide();
    const key = JSON.stringify({ my: pool.my, enemy: pool.enemy });
    if (key === protocolSkillPoolKey) return;
    protocolSkillPoolKey = key;
    const skillList = await loadSkillCatalog();
    const byId = new Map(skillList.map((s) => [s.id, s] as const));
    for (const side of ['my', 'enemy'] as const) {
      const sideIdx = side === 'my' ? engineHomeIdx : 1 - engineHomeIdx;
      const view = engineSnapshot.sides[sideIdx];
      if (!view) continue;
      for (const entry of pool[side]) {
        // ADR-178：定位 = **实体精确命中 →（实体缺席/未绑定时）全等名字且唯一命中**。
        // 旧实现 `findIndex(nameMatches)`（互含/编辑距离≤1 模糊匹配）首命中可落到
        // 板凳 B（同族形态名互含、同侧同名）——「板凳技能写进出战技能面 ⇒ 军师推荐
        // 非法动作」的主泄漏点，模糊匹配从引擎写路径整体移除（L1-019 宁缺毋错）。
        let petIdx =
          entry.entity != null
            ? view.pets.findIndex(
                (p) => typeof p?.entityId === 'number' && p.entityId === entry.entity,
              )
            : -1;
        if (petIdx < 0) {
          const hits = view.pets
            .map((p, i) =>
              typeof p?.name === 'string' && catalogNameKey(p.name) === catalogNameKey(entry.name)
                ? i
                : -1,
            )
            .filter((i) => i >= 0);
          if (hits.length === 1) {
            petIdx = hits[0];
          } else {
            if (entry.entity != null) {
              diagLog(
                'auto',
                `协议技能池跳过（实体 ${entry.entity} 未绑引擎${hits.length > 1 ? '且同名歧义' : '、全等名未命中'}）：${side === 'my' ? '我' : '敌'}「${entry.name}」（等注入行回填后自愈）`,
              );
            } else if (hits.length > 1) {
              diagLog(
                'auto',
                `协议技能池跳过（无实体且同侧同名 ${hits.length} 只歧义）：${side === 'my' ? '我' : '敌'}「${entry.name}」（DBT-PROTO-019：0x132c 缺席降级，歧义不猜）`,
              );
            }
            continue;
          }
        }
        // 2026-10-31（用户报障 51/52 面板双份技能）：协议池按**名**去重后再写——
        // 旧实现按 id 顺序逐槽覆盖，池里出现同名（不同 id / 观测面与携带面重叠）时
        // 会写成两行同技，且带进引擎合法动作。
        const seenTargetNames = new Set<string>();
        const targets = entry.ids
          .map((id) => byId.get(id))
          .filter((s): s is NonNullable<typeof s> => s != null)
          .filter((s) => {
            const k = catalogNameKey(s.name);
            if (seenTargetNames.has(k)) return false;
            seenTargetNames.add(k);
            return true;
          })
          // 2026-11-04（实机「没带的技能在显示」）：**携带面上限 4**。
          // 旧实现 `.slice(0, 7)` 让 5~7 技的污染池直接写进引擎槽位 ⇒ 面越写越长
          // （实机出现 5 技面，多出的技被面板当携带技展示）。动态 7 技走 f8/f73 动态栏
          // 通道（noteSkillBarUpdate），不复用本写入 ⇒ 这里按 4 截断是安全口径。
          .slice(0, 4);
        if (targets.length > 0 && entry.ids.length > 4) {
          diagLog(
            'auto',
            `协议技能池超 4 技（${side === 'my' ? '我' : '敌'}「${entry.name}」${entry.ids.length} 技）⇒ 判为累加污染，只取前 4`,
          );
        }
        // ADR-448 L0：逐条目审计（entry 的 cluster/entity/池名 vs 引擎命中宠），
        // 回答「串宠从哪条 entry 写进来」——变化才打。
        if (petIdx >= 0) {
          const poolNames = entry.ids.map((id) => byId.get(id)?.name ?? `#${id}`).join('/');
          const engPet = view.pets[petIdx];
          const engEntity = typeof engPet?.entityId === 'number' ? engPet.entityId : null;
          const auditSig =
            `${entry.cluster}|${entry.entity ?? '-'}|${poolNames}|${petIdx}|` +
            `${engPet?.name ?? '-'}|${engEntity ?? '-'}|${targets.map((s) => s.name).join('/')}`;
          const auditKey = `${side}|${entry.name}`;
          if (lastSkillPoolEntryAudit.get(auditKey) !== auditSig) {
            lastSkillPoolEntryAudit.set(auditKey, auditSig);
            diagLog(
              'auto',
              `[技能池·条目] side=${side} name=${entry.name} cluster=${entry.cluster} entity=${entry.entity ?? '-'}` +
                ` pool=[${poolNames}] → enginePet=${engPet?.name ?? '-'}#${petIdx} entity=${engEntity ?? '-'}` +
                ` write=[${targets.map((s) => s.name).join('/') || '-'}]`,
            );
          }
        }
        if (targets.length === 0) continue;
        const existingCount = (view.pets[petIdx].skills ?? []).filter(
          (s) => s.name !== '聚能' && s.name !== '撞击',
        ).length;
        // 2026-10-19（实机「滚雪球预估消失」）：协议池只解析到 1~2 个施放技时，不得覆盖
        // 已有的完整 4 技（带入配置/协议携带）——只补缺，不降级。完整池（≥4）照常回写。
        if (targets.length < 4 && existingCount >= 4) {
          diagLog(
            'auto',
            `协议技能池暂不完整（${side === 'my' ? '我' : '敌'}「${entry.name}」${targets.length} 技 < 已有 ${existingCount} 技）→ 不覆盖完整携带面`,
          );
          continue;
        }
        const curNames = (view.pets[petIdx].skills ?? []).map((s) => s.name);
        let wrote = 0;
        for (let slot = 0; slot < targets.length; slot += 1) {
          const s = targets[slot];
          if (curNames[slot] && catalogNameKey(curNames[slot]) === catalogNameKey(s.name)) continue;
          const snap = {
            name: s.name,
            power: s.power ?? 0,
            type: s.type,
            category: s.category,
            priority: s.priority,
            // 能耗真值透传（2026-10-31）：0 能耗技能保留 0（贮藏 0 能耗计数依赖它）。
            energy_cost: Math.max(0, s.costBase),
            max_hits: s.maxHits,
            has_additional_effects: s.hasAdditionalEffects,
            transmission: s.transmission,
            has_burst: s.hasBurst,
            counter_type: s.counterType,
            is_combo: s.isCombo,
            is_interrupt: s.isInterrupt,
            is_charge_skill: s.isChargeSkill,
            is_swift: s.isSwift,
            is_common: s.isCommon,
            qiao_bian_scope: s.qiaoBianScope,
          };
          const raw = replaceRuntimeSkill('protocol', sideIdx, petIdx, slot, JSON.stringify(snap));
          if (raw) {
            engineSnapshot = raw as unknown as BattleSnapshot;
            wrote += 1;
          }
        }
        if (wrote > 0) {
          diagLog(
            'auto',
            `协议技能池回写（${source}）：${side === 'my' ? '我' : '敌'}「${entry.name}」${wrote} 槽（池 ${targets.length} 技——实际携带面${entry.entity != null ? `；实体 ${entry.entity} 精确定位` : '；无实体降级全等名键'}）`,
          );
        }
      }
    }
    if (protocolSkillPoolKey !== '') pushMirrorNow();
  } catch (e) {
    diagLog('auto', `协议技能池回写异常（不阻断）：${String(e)}`);
  }
}

/**
 * ADR-459 P0-1：消费 Rust 失同步守卫的收束点结论（**唯一写者** `rustDesyncDegraded`）。
 *
 * 旧实现由前端 A2 守卫自己判降级且不可恢复；现在降级/恢复都只见 Rust 的
 * `degraded`（连续 2 次回容忍带自动恢复），前端只负责合成展示态与留痕。
 */
function applyDesyncVerdict(
  d: {
    level: string;
    reason: string;
    engineTurn: number;
    protocolRound: number;
    delta: number;
    healAttempts: number;
    degraded: boolean;
  } | null,
): void {
  if (!d) return;
  const prev = rustDesyncDegraded;
  rustDesyncDegraded = nextRustDesyncDegraded(prev, d);
  if (rustDesyncDegraded === prev) return;
  recomputeEngineMisaligned();
  syncAdviceDegraded();
  notifyState();
  diagLog(
    'auto',
    rustDesyncDegraded
      ? `失同步守卫降级：level=${d.level} 引擎=${d.engineTurn} 协议=${d.protocolRound} Δ=${d.delta} 自愈=${d.healAttempts} ⇒ 本决策点军师停发（下个收束点继续对账，可恢复）`
      : `失同步守卫恢复：level=${d.level} 引擎=${d.engineTurn} 协议=${d.protocolRound} Δ=${d.delta} ⇒ 军师恢复判定`,
  );
}

/**
 * ★ 2026-12-02：回合收束点失同步对账（每回合**一次**，在全部步进结束后调用）。
 *
 * 入参取 `getProtocolTruth().roundNo`（最后已收束回合，刚由 round_assembly 写入）；
 * Rust 侧把协议回合 +1 归到「下一回合指针」再比较（`observe_round_close`）。
 * 失败不影响推进主链（守卫自身有界；缺失 = 没有对账能力，不是"通过"）。
 */
function observeDesyncAtClose(round: number): void {
  if (!engineActive || round <= 0) return;
  try {
    const d = battleDesyncObserve(round, Math.round(Date.now() * 1000));
    applyDesyncVerdict(d);
    if (d && (d.level !== 'ok' || d.reason)) {
      diagLog(
        'auto',
        `失同步对账：level=${d.level} 引擎=${d.engineTurn} 协议=${d.protocolRound} Δ=${d.delta} 自愈=${d.healAttempts}${d.degraded ? ' 已降级' : ''}`,
      );
    }
  } catch {
    /* 对账失败不影响推进主链 */
  }
}

/**
 * ADR-132 P1：协议收束 → 引擎动作对 → `battleStepBoth`（**推进主通道**）。
 *
 * 语义（ADR §2 L1 + §6）：本回合双方动作对由 round_assembly 收束产出；动作解析 = 技能行
 * 取【名】→ 引擎当前出战宠技能表按名匹配（toEngineAction 同管线）；换人行取「→ X（换人）」
 * 目标名 → 存活替补槽。**不可映射/整回合漏采（桶空）⇒ resonance_only 保底推进 + 留痕**
 *（漏帧保底；占位不再累计降级——收束尾部按 ADR-498 D2 v2 freshness 收口：本回合真值有
 * 更新（fresh）⇒ 全量回灌真值校准引擎；无更新（non-fresh）⇒ structural 让路保留引擎结算值
 * （观察项 ADR-474 §6.4 / RM-OVL-042））。
 */
function driveEngineFromClosedRound(info: RoundCloseInfo): void {
  if (!engineActive || !engineSnapshot) return;
  lastRoundCloseDrivenAt = Date.now();
  // 2026-10-18 实机（R17 起引擎恒 17 回合冻结、面板亡 2 却命 0）根因：引擎 `winner` 由
  // **影子仿真自死**扣穿命格触发——finished 是辅助判据，不是判决（ADR-132 §2）。协议仍在
  // 对局 ⇒ 先按真值注入解冻（wasm 侧按协议阵亡数回正命格 + 清 winner），再继续推进。
  if (engineSnapshot.finished) {
    // ADR-498 D2：解冻只需结构层（命格/阵亡/出战位/winner）——hp/energy 让位，防回合内
    // 领先真值在 step 前写入引擎（窗口未开时也不提前写）。
    flushEngineTruthNow(false, true);
    if (!engineSnapshot) return;
    if (engineSnapshot.finished) {
      if (!engineFinishedWhileLiveLogged) {
        engineFinishedWhileLiveLogged = true;
        diagLog('auto', '收束驱动跳过：引擎仍判终局且协议未结算（真值注入未能解冻——本局停止引擎推进，面板按协议真值显示）');
      }
      // **ADR-306 W2（2026-11-08 实机补洞）**：引擎冻结 = 最经典的失同步形态（FB-58），
      // 但这条分支**不调用 battleStepBoth** ⇒ 挂在 step 成功后的对账永远不会跑 ⇒ 守卫
      // 对这个病完全失明。冻结期间也必须在每个收束点对账：Δ 会随协议回合增长，
      // ≥2 即进守卫（自愈耗尽后诚实停发 `engine_desync`），而不是静默冻结到最后。
      try {
        const frozenRound = getProtocolTruth().roundNo;
        if (frozenRound > 0) {
          const d = battleDesyncObserve(frozenRound, Math.round(Date.now() * 1000));
          applyDesyncVerdict(d);
          if (d && (d.level !== 'ok' || d.reason)) {
            diagLog(
              'auto',
              `失同步对账（引擎冻结）：level=${d.level} 引擎=${d.engineTurn} 协议=${d.protocolRound} Δ=${d.delta} 自愈=${d.healAttempts}${d.degraded ? ' 已降级' : ''}`,
            );
          }
        }
      } catch {
        /* 对账失败不影响跳过逻辑 */
      }
      return;
    }
    diagLog('auto', '引擎假终局解冻（协议仍对局）：按协议阵亡真值回正命格后继续推进');
  }
  // 2026-10-18：**先按真值注入对齐出战位再 step**——本轮含「换人 + 新宠出手」时，
  // 旧实现 step 后才注入 ⇒ 引擎仍用换下宠的动作表，技能找不到 → 占位推进，
  // 应对/打断（地刺 vs 羽化加速）整条不生效。
  // ★ ADR-498 D2（2026-12-17）：此处是**收束驱动前**的真值注入——hp/energy 必须走
  // structural 让位：回合内 1324 同步块已把本回合结算结果写进真值 hp/energy，若这里全量
  // 写进引擎，随后 step 按同回合动作再结算一次 ⇒ 双扣（实机局2 花衣蝶 372→230→372，
  // 20:35:13）。结构层（出战位/阵亡/改名/等级/效果）照灌，step 从引擎自己的上回合后状态
  // 起算 ⇒ step 结果 = 真值。
  flushEngineTruthNow(false, true);
  if (!engineSnapshot) return;
  // 局2 #7（2026-11-12 失同步根修）：**回合执行幂等闸**——引擎 turn > info.round ⇒
  // 该回合已被静止帧兜底占位执行过（0x131a hint 先到 + 阵亡回合画面静止 ⇒ 兜底先追步；
  // F-155 又要求真实收束照常结算 ⇒ 同回合双步进，引擎恒领先协议 +1，自愈阶梯耗尽 ⇒
  // 军师整局停发——今晨局实证：协议 turn 1-28 连续 / settle rounds=28 / Δ 于 11-12 回合
  // 首次阵亡处出现后恒定）。此处跳过重复 step，只做强制真值回灌校准（F-136 语义：
  // 占位回合的真实结果由覆写校正，动作不重放）。
  // ★ 2026-12-02 实机定因：判据必须在 `flushEngineTruthNow()` **之后**取——真值注入会带
  // `turn` 合成键（wasm 只进不退），注入前的 `engineSnapshot` 可能是旧的。实机 15:50:50：
  // 入闸时镜像 turn=1（≤R1）放行，flush 后会话已被注入抬到 2，step 再 +1 = 3 ⇒ 永久 +1。
  const engineTurnAtClose = engineSnapshot.turn ?? mirrorTurn;
  if (engineTurnAtClose > info.round) {
    diagLog(
      'auto',
      `收束驱动跳过（回合执行幂等）：R${info.round} 已被兜底通道执行过（引擎 turn=${engineTurnAtClose}）⇒ 只做真值回灌不重放（局2 #7）`,
    );
    // ADR-498 D2 v2：该回合已由兜底通道 step 过（非待 step 窗口）——按 freshness 收口：
    // 本回合真值有更新 ⇒ 清窗 + 全量校准（F-136 语义：占位回合真实结果由覆写校正）；
    // 无更新 ⇒ structural 让路（防滞后旧值覆写）。
    settlePostStepTruth(`收束驱动·幂等分支 R${info.round}`, info.batchLast !== false);
    return;
  }
  // 防超推闸（ADR-132 P1）：引擎已严格超前协议 ⇒ 不再步进（收敛判据=引擎滞后协议时收束
  // 步进带真实动作、hint 先到时由下方保底追平；双向都不会滚雪球）。
  const protoTurnNow = getProtocolSnapshot().turnHint;
  const engineTurnNow = engineSnapshot.turn ?? mirrorTurn;
  // 2026-10-20（F-155 根因二，实机 R6）：**已收束回合的真实动作绝不能被丢弃**。
  // 旧实现在「引擎回合号 > 协议 hint」时直接 return（防超推）——但引擎曾因横幅兜底/空桶
  // 占位多推了一回合，于是该回合的真实动作永远进不了引擎（R6 整回合丢失，此后状态与
  // 军师判断长期少一回合）。现在改为：超推也照常按真实动作结算，只留痕；回合号显示
  // 改读协议真值（mirror turn 用 truth.roundNo），不再依赖引擎回合号对齐。
  if (protoTurnNow != null && engineTurnNow > protoTurnNow && !roundCloseSkipLogged) {
    roundCloseSkipLogged = true;
    diagLog(
      'auto',
      `收束驱动超推但不再丢弃（引擎 ${engineTurnNow} > 协议 hint ${protoTurnNow}）：按真实动作照常结算（F-155）`,
    );
  }
  const pick = (rows: ProtocolActionLine[]): BannerTurnAction => {
    // 2026-10-18（地刺打断失效根因）：旧实现按桶序取**第一条**技能/换人行——本轮
    // 「海豹船长→黑猫巫师（换人）」在前、「黑猫巫师 羽化加速」在后 ⇒ 取到换人，
    // 新宠的羽化加速从未进引擎，地刺自然没有可打断目标。
    // 规则（CORR-BATTLE-012）：同回合同侧「换人 + 施放」本身不可能（阵亡强制/迅捷除外），
    // 桶内同时出现两者时，**施放行才是本回合动作**，换人只作状态记录（由真值注入切位）。
    const skills = rows
      .map((r) => rowToCloseInput(r))
      .filter((inp): inp is { kind: 'skill'; skillName: string; switchToName: null } =>
        inp.kind === 'skill' && !!inp.skillName,
      );
    if (skills.length > 0) {
      const last = skills[skills.length - 1];
      return { kind: 'use_skill', skillName: last.skillName, star: null };
    }
    const switches = rows
      .map((r) => rowToCloseInput(r))
      .filter((inp): inp is { kind: 'switch'; skillName: null; switchToName: string } =>
        inp.kind === 'switch' && !!inp.switchToName,
      );
    if (switches.length > 0) {
      const last = switches[switches.length - 1];
      return { kind: 'switch_pet', petName: last.switchToName };
    }
    return { kind: 'resonance_only' };
  };
  // 2026-10-18：换人目标已阵亡（本轮换入后阵亡/协议死亡先于收束注入）⇒ 引擎换人必被规则
  // 拒绝、白白丢掉本回合动作。降级 resonance_only 保底推进（结果以引擎结算为准；收束尾
  // 按 D2 v2 freshness 收口：本回合真值有更新则全量校准，否则 structural 让路）。
  const targetFainted = (side: 'my' | 'enemy', name: string): boolean => {
    const view = engineSnapshot?.sides[side === 'my' ? engineHomeIdx : 1 - engineHomeIdx];
    const pet = view?.pets.find((p) => nameMatches(p.name, name));
    return !!pet?.fainted;
  };
  let myAct = pick(info.my);
  if (myAct.kind === 'switch_pet' && myAct.petName && targetFainted('my', myAct.petName)) {
    diagLog('auto', `收束驱动：我方换人目标「${myAct.petName}」已阵亡 ⇒ 本回合降级占位推进（R${info.round}）`);
    myAct = { kind: 'resonance_only' };
  }
  let enemyAct = pick(info.enemy);
  if (enemyAct.kind === 'switch_pet' && enemyAct.petName && targetFainted('enemy', enemyAct.petName)) {
    diagLog('auto', `收束驱动：敌方换人目标「${enemyAct.petName}」已阵亡 ⇒ 本回合降级占位推进（R${info.round}）`);
    enemyAct = { kind: 'resonance_only' };
  }
  const my = toEngineAction(myAct, 'my') ?? { type: 'resonance_only' };
  const enemy = toEngineAction(enemyAct, 'enemy') ?? { type: 'resonance_only' };
  const empty = info.my.length === 0 && info.enemy.length === 0;
  const beforeTurn = engineSnapshot.turn ?? mirrorTurn;
  // ★ 2026-11-13 局7 P4：**追平式推进**。
  //
  // 旧实现每次收束只 `stepEngineBoth` 一次 ⇒ 协议每回合前进一回合、引擎也走一回合，
  // **已有差距永远缩不小**（实机：引擎 23 / 协议 27 一路到终局，军师整局停发）。
  // 现规则：本次收束带真实动作先走一步；随后若引擎仍落后协议，用**占位动作**补步
  // （上限 `CLOSE_CATCHUP_MAX`），把差距追平。补步是"占位"不是"编造动作为真"——
  // 引擎会按占位结算。**ADR-498 D2 v2 起本函数尾部按 freshness 收口**（settlePostStepTruth）：
  // 本回合真值有更新（fresh）⇒ 清窗 + 全量回灌真值校准引擎（修正引擎/占位偏差）；无更新
  // （non-fresh）⇒ structural 让路并保留窗口（防滞后旧值覆写 ⇒ A→B→A）；观察项 ADR-474 §6.4。
  // ★ ADR-442（2026-12-02 实机定因）：**同一收束回合重复回调去重**。
  // 实测日志：`R1 bothActed → 引擎回合 2→3`——R1 的收束回调来了两次（bothActed + 迟到动作
  // 二次收束），第一次已把引擎从 1 推到 2，第二次又推到 3 ⇒ 引擎此后**永久 +1**；
  // Rust `desync_guard` 归一后 Δ=1 走「连续 lag」通道，几次收束后判失同步 ⇒ 整局军师停发
  // （实机 15:54 起「引擎与协议回合失同步」）。去重按**已应用的收束回合**（不按引擎 turn：
  // F-155 的「超推但仍须结算」仍然保留——只拦同一 round 的重复回调）。
  const alreadyApplied = info.round <= lastCloseAppliedRound;
  let ok = true;
  if (!alreadyApplied) {
    ok = stepEngineBoth(my, enemy);
    if (ok) {
      lastCloseAppliedRound = info.round;
      // ADR-444 D2.2：真实动作 step（即使 pending 未推进也已有结算）⇒ 之后禁止重建。
      engineRealStepSeen = true;
    }
  }
  if (!ok) {
    // ADR-498 D2：step 失败 ⇒ 本回合真值尚未被引擎消费，保留窗口（不提前全量写入）。
    // 连续失败达阈值 ⇒ 清窗放行全量真值注入（引擎 step 通道异常，保面板/军师真值），
    // 防「持续失败 ⇒ hp/energy 永久停灌」。
    engineRoundStepFailStreak += 1;
    diagLog(
      'auto',
      `收束驱动·step 失败（连续 ${engineRoundStepFailStreak} 次）：保留回合内真值领先窗口`,
    );
    if (engineRoundStepFailStreak >= ENGINE_ROUND_STEP_FAIL_CLEAR) {
      noteEngineRoundStepped();
      engineRoundStepFailStreak = 0;
      diagLog(
        'auto',
        `收束驱动·连续 ${ENGINE_ROUND_STEP_FAIL_CLEAR} 次 step 失败 ⇒ 清窗放行全量真值注入（引擎 step 通道异常，保面板真值）`,
      );
    }
    return;
  }
  engineRoundStepFailStreak = 0;
  if (alreadyApplied) {
    diagLog(
      'auto',
      `收束驱动·重复收束跳过（R${info.round} 已应用，引擎 T${beforeTurn}）：不再重复步进（防永久 +1）`,
    );
  }
  let caught = 0;
  for (let i = 0; i < CLOSE_CATCHUP_MAX; i += 1) {
    const cur = engineSnapshot?.turn ?? mirrorTurn;
    // ★ 2026-12-02：引擎 turn 是「下一回合指针」——收束 R 收尾时应到 **R+1**（已执行完 R）。
    // 旧判据 `cur >= R` 在引擎落后 1 时提前 break（引擎停在 R = 尚未执行 R），此后每个收束
    // 都差 1（Δ=-1 连续命中 lag 通道）。改为「到 R+1 才算追平」。
    if (cur > info.round) break;
    if (!stepEngineBoth({ type: 'resonance_only' }, { type: 'resonance_only' })) break;
    caught += 1;
  }
  if (caught > 0) {
    diagLog(
      'auto',
      `收束驱动·追平（局7 P4）：R${info.round} 落后 ${caught} 回合 ⇒ 占位补步 ${beforeTurn}→${engineSnapshot?.turn ?? mirrorTurn}（tail freshness 收口：fresh 校准 / non-fresh 让路）`,
    );
  }
  const afterTurn = engineSnapshot?.turn ?? mirrorTurn;
  // ★ ADR-356（2026-11-18 局20）：**引擎回合停滞自动发现**——局20 实测 R3 起引擎恒 3→3
  // 卡了 16 回合，面板只显示「暂无引擎建议（会话未就绪或已终局）」，用户无法判断是没建议
  // 还是引擎坏了。现在：连续两回合收束后引擎仍未推进 ⇒ 上屏「数据缺口：引擎回合未推进」，
  // 恢复推进即自动清除（与 Rust 快照缺口同列展示）。
  {
    if (empty) {
      // 漏帧保底不参与停滞判据（那一拍本就允许不动）。
    } else if (afterTurn <= beforeTurn) {
      engineRoundStallStrikes += 1;
      if (engineRoundStallStrikes >= 2) {
        setLocalPanelGap(
          'engine_round_stall',
          `引擎回合未推进：协议已到 R${info.round}，引擎停在 T${afterTurn}（连续 ${engineRoundStallStrikes} 回合）——军师/预估按旧局面出，勿采信`,
        );
      }
    } else {
      engineRoundStallStrikes = 0;
      setLocalPanelGap('engine_round_stall', null);
    }
  }
  if (empty) {
    // 漏帧保底（ADR §2 L1）：整回合漏采仍保底推进 1 回合；尾部按 D2 v2 freshness 收口
    // （fresh=全量校准 / non-fresh=structural 让路；观察项 ADR-474 §6.4）。
    diagLog(
      'auto',
      `收束驱动·漏帧保底（ADR-132 P1）：R${info.round} 整回合漏采（桶空，${info.reason}）→ 保底推进 ${beforeTurn}→${afterTurn}（tail freshness 收口：fresh 校准 / non-fresh 让路）`,
    );
  } else {
    const fmt = (a: BannerTurnAction): string =>
      a.kind === 'use_skill' ? `技能「${a.skillName ?? '?'}」` : a.kind === 'switch_pet' ? `换人→${a.petName ?? '?'}` : '占位';
    diagLog(
      'auto',
      `收束驱动（ADR-132 P1）：R${info.round} ${info.reason} 我=${fmt(myAct)} 敌=${fmt(enemyAct)} → 引擎回合 ${beforeTurn}→${afterTurn}`,
    );
  }
  // 2026-10-18（用户「地刺应打断羽化加速」）：引擎已按本回合真实动作结算；若引擎日志
  // 出现「应对成功（打断）」且目标正是敌方本回合技能，则给**回合动态行**补「被应对打断」
  // 标注（协议行是施放宣告，不代表一定生效；不删行，保协议原文可追溯）。
  {
    const logs = (engineSnapshot?.log ?? []).slice(-12);
    const interruptLogs = logs.filter((l) => l.includes('打断') || l.includes('应对成功'));
    if (interruptLogs.length > 0) {
      diagLog('auto', `引擎应对/打断：${interruptLogs.slice(-2).join(' | ')}`);
    }
    const enemySkill = enemyAct.kind === 'use_skill' ? enemyAct.skillName ?? '' : '';
    if (enemySkill && logs.some((l) => l.includes('打断') && l.includes(enemySkill))) {
      const line = info.enemy.find((a) => a.kind === 'skill' && a.text.includes(enemySkill));
      if (line && !line.text.includes('打断')) {
        const counter = myAct.kind === 'use_skill' ? myAct.skillName ?? '应对' : '应对';
        line.text = `${line.text}（被【${counter}】打断）`;
        diagLog('proto-truth', `回合动态打断标注：${line.text}`);
      }
    }
  }
  // 收束边界：**强维指纹对账（先对账留痕）+ 尾部 freshness 收口（settlePostStepTruth）**：
  // fresh ⇒ 清窗 + 全量回灌真值校准引擎；non-fresh ⇒ structural 让路（差异保留；观察项 ADR-474 §6.4）。
  logRoundBoundaryFingerprint(info.round);
  // 2026-10-20（F-136 根因）：**强制**回灌（内容签名不变也写）——本局 R1 引擎 step 把乌拉塔
  // 重复结算致死，协议载荷与上一拍完全相同 ⇒ 旧去重直接跳过注入 ⇒ 假阵亡滞留 27s（00:39:23→00:39:50）。
  // ★ 2026-12-13 issue #187 定因：此处协议真值**滞后一拍**（step 刚结算的 hp/energy 被旧值
  // 覆写 ⇒ 指纹 A→B→A；#189 首次尝试 structural-only 被复核裁定会破坏 F-136 引擎侧保护，
  // 因为「活着」= `hp>0 && !fainted`，不写 hp ⇒ 假杀宠 un-faint 后 hp 仍 0）。
  // ★ 2026-12-14（用户拍板 C 批）：death_round 感知恢复落地后启用尾部 structural 让路；
  // ★ 2026-12-17 ADR-498 D2 v2（实机复验后修订）：收尾改 freshness 收口 `settlePostStepTruth`——
  // 本回合有 hp/energy 真值更新（窗口开 = fresh）⇒ 清窗 + **全量回灌真值**（引擎校准到
  // 回合终态协议值；引擎伤害/状态模型与协议偏差时不再长期滞后）；无真值更新 ⇒ structural
  // 让路（保 step 刚算出的值，防滞后旧值覆写 ⇒ A→B→A）。其余 4 处 force 回灌调用形态仍为
  // 单参全量（幂等闸 / 回合错位 / 占位覆写 / 准心），窗口开启时受 deferHpEnergy 自动降级 structural。
  settlePostStepTruth(`收束驱动·R${info.round}`, info.batchLast !== false);
  // ★ 2026-12-02：本回合**全部步进结束后**做一次失同步对账（单点；修复追平补步被
  // 误计为多个收束点导致粘性降级）。判定仍在 Rust `desync_guard`，此处只触发 + 留痕。
  observeDesyncAtClose(info.round);
  // 2026-10-18：协议技能池（实际携带面）随收束再同步一次（新观测技/换人后）。
  void syncEngineSkillsFromProtocolPool('回合收束');
  // ADR-143（2026-10-18 用户拍板）：采集本回合**回放影子帧**（回合末 + 已按协议真值校准）。
  // 位置必须在 flushEngineTruthNow 之后、结算边界清空之前；round = 收束回合号（与记录同键）。
  // actions 显式传收束账本的 ordered 快照（缺失时退回本次收束双方行，保证帧/记录同源）。
  const replayActions =
    getRoundHistory().find((r) => r.round === info.round)?.actions ?? [...info.my, ...info.enemy];
  captureReplayFrame({
    round: info.round,
    snap: engineSnapshot,
    actions: replayActions,
    degraded: engineMisaligned,
  });
  // ADR-137 P-B1：收束尾收口后采集本回合训练样本（回合终态；ADR-498 D2 v2 混合口径：
  // fresh 回合特征=协议真值校准值 / non-fresh 回合特征=引擎结算值——观察项 ADR-474 §6.4）。
  recordTrainingTurn(info, my, enemy);
}

/**
 * ADR-137 P-B1：收束回合训练样本采集（异常不阻断推进主链）。
 *
 * - turn = 收束回合号（roundNoAfterIncrement，回合号唯一口径 = 收束事件计数，F-72⑦）；
 * - events = 本回合收束动作行文本（我方 + 敌方，收束序）；
 * - action0/1 = 驱动引擎的结构化动作对（use_skill/switch_pet/resonance_only）；
 * - 特征编码在 recorder.record 内完成（我方视角 engineHomeIdx，回合终态取最新）。
 */
function recordTrainingTurn(
  info: RoundCloseInfo,
  my: unknown,
  enemy: unknown,
): void {
  if (!engineActive) return;
  try {
    assistantTrainingRecorder.record(
      info.round,
      [...info.my, ...info.enemy].map((a) => a.text),
      my,
      enemy,
    );
  } catch (e) {
    diagLog('auto', `训练样本回合采集异常（不阻断）：${String(e)}`);
  }
}

/**
 * ADR-132 P1：收束边界**强维指纹对账**（引擎 vs 协议真值；随后尾部按 ADR-498 D2 v2
 * freshness 收口：fresh ⇒ 全量校准 hp/energy；non-fresh ⇒ structural 仅结构层/差异保留）。
 * 强维 = 回合 / 双方出战位 / 阵亡；HP 对账取协议已观测值（无观测不判）。
 * 弱维（效果 stack / 技能池）与引擎自治维不在此对账（L4b 未落地前只留痕口径，见 ADR §6）。
 */
function logRoundBoundaryFingerprint(round: number): void {
  if (!engineActive || !engineSnapshot) return;
  const tr = getProtocolTruth();
  const diffs: string[] = [];
  // 2026-10-31（用户报障 51 复盘）：阵亡对账**按侧**——同局双方同名精灵（迪莫/彩蝶鲨）
  // 时，纯名字集合会把敌方阵亡算成我方（实机日志「我『迪莫』阵亡 引擎=活 协议=亡」）。
  const deadBySide = {
    my: new Set(getProtocolDeathNamesBySide('my')),
    enemy: new Set(getProtocolDeathNamesBySide('enemy')),
  };
  for (const side of ['my', 'enemy'] as const) {
    const sideIdx = side === 'my' ? engineHomeIdx : 1 - engineHomeIdx;
    const view = engineSnapshot.sides[sideIdx] ?? null;
    if (!view) continue;
    const tag = side === 'my' ? '我' : '敌';
    const deadNames = deadBySide[side];
    const chainActive = (side === 'my' ? tr.my?.activeName : tr.enemy?.activeName) ?? '';
    const cur = view.pets[view.current_idx] ?? null;
    if (chainActive && cur && cur.name && !nameMatches(cur.name, chainActive)) {
      diffs.push(`${tag}出战 引擎「${cur.name}」≠协议「${chainActive}」`);
    }
    const roster = (side === 'my' ? tr.my?.rosterNames : tr.enemy?.rosterNames) ?? [];
    roster.forEach((nm) => {
      if (!nm) return;
      const pet = view.pets.find((p) => nameMatches(p.name, nm));
      if (!pet) return;
      const chainDead = deadNames.has(nm);
      if (chainDead !== pet.fainted) {
        diffs.push(`${tag}「${nm}」阵亡 引擎=${pet.fainted ? '亡' : '活'} 协议=${chainDead ? '亡' : '活'}`);
      }
      const hp = side === 'my' ? tr.my?.hpByName?.[nm] : tr.enemy?.hpByName?.[nm];
      if (hp && hp.hpMax > 0 && pet.max_hp > 0 && Math.abs(hp.hp - pet.hp) > 1) {
        diffs.push(`${tag}「${nm}」HP 引擎=${pet.hp} 协议=${hp.hp}`);
      }
      // ★ ADR-358：**能量域**纳入强维对账（六域之缺项）——协议 et=1 能量终值 vs 引擎。
      // 只对我方判（敌方能量协议不下发）；无观测不判（L1-019）。
      if (side === 'my') {
        const protoEnergy = getProtocolEnergyBySide().my[nm];
        if (typeof protoEnergy === 'number' && typeof pet.energy === 'number'
          && Math.abs(protoEnergy - pet.energy) > 0) {
          diffs.push(`${tag}「${nm}」能量 引擎=${pet.energy} 协议=${protoEnergy}`);
        }
      }
    });
  }
  diagLog(
    'proto-truth',
    `[指纹·强维] R${round}：${diffs.length ? `${diffs.slice(0, 8).join('；')}${diffs.length > 8 ? ` …共${diffs.length}项` : ''}（尾部 freshness 收口：fresh=校准 / non-fresh=structural 保留）` : '无差异'}`,
  );
  // ★ ADR-358：强维差异进自审计（ADR-498 D2 v2：fresh 回合尾部将全量校准归零 / non-fresh
  // 回合 structural 保留；这里只在「同一回合连续出现 ≥2 项」时记 info，供离线统计引擎
  // 对齐率，不打扰玩家）。
  if (diffs.length >= 2) {
    noteAuditFinding({
      id: 'engine_protocol_drift',
      severity: 'info',
      round,
      message: `R${round} 引擎↔协议强维差异 ${diffs.length} 项（尾部 freshness 收口：fresh=校准 / non-fresh=structural 保留）`,
      detail: diffs.slice(0, 8).join('；'),
    });
  } else {
    clearAuditFinding('engine_protocol_drift');
  }
}

/**
 * ADR-132 F-95：**阵容自动代入触发**（协议名单变化 / 确认回注；事件驱动，无新增轮询）。
 * 成功 ⇒ 立即把带入配置按**播种槽位映射**原位回注当前引擎会话（图鉴默认预填让位真配置；
 * HP/阵亡/出战名由真值注入持续保真）；引擎未建 ⇒ 跳过（播种时自动消费带入）。
 */
async function maybeAutoImportTeam(source: string, names?: Array<string | null>): Promise<void> {
  try {
    const roster = names && names.some(Boolean) ? names : getProtocolLineupNames('my');
    const res = await tryAutoImportTeam(roster, source);
    if (!res) return;
    applyImportedTeamToEngine(res.pets, roster, source);
  } catch (e) {
    diagLog('team-import', `自动代入触发异常（不阻断）：${String(e)}`);
  }
}

/** 名单名归一（与 teamImport 的匹配口径同源：零宽/空白 + 繁简 + 昵称别名）。 */
function importMatchNorm(n: string): string {
  return resolvePetNameForMatch(n).replace(/[\u200b-\u200d\ufeff\s]/g, '').trim();
}

/**
 * 2026-10-20（F-180 实机「霹雳迪迪」被带入成「露雳迪迪」）：带入队名字与协议名单做
 * **闭集纠错**——精确未命中时允许同长/±1 编辑距离的唯一候选（艺术字体/手输错字），
 * 多个候选则不猜。命中后引擎宠物名改用协议名单名（配置属性/技能保持不变）。
 */
function findRosterSlotForImported(want: string, rosterNorm: string[]): number {
  if (!want) return -1;
  const exact = rosterNorm.findIndex((n) => n !== '' && n === want);
  if (exact >= 0) return exact;
  const cands: number[] = [];
  rosterNorm.forEach((n, i) => {
    if (!n || n === want) return;
    if (Math.abs(n.length - want.length) <= 1 && levenshteinAtMost1(n, want)) cands.push(i);
  });
  return cands.length === 1 ? cands[0] : -1;
}

/**
 * ADR-132 F-95 加固：带入队（**队槽序**）→ 名单槽序（**按归一名字对位**；不假设两序一致）。
 * 对不上/重复的槽 = null 并留痕（L1-019 不猜）。导出供冒烟向量（纯函数）。
 */
export function reorderImportedByRoster(
  imported: ReadonlyArray<Record<string, unknown> | null>,
  rosterNames: Array<string | null>,
): Array<Record<string, unknown> | null> {
  const out: Array<Record<string, unknown> | null> = new Array(6).fill(null);
  const rosterNorm = rosterNames.map((n) => (n ? importMatchNorm(n) : ''));
  let placed = 0;
  let unmatched = 0;
  for (const pet of imported) {
    if (!pet) continue;
    const name = typeof pet.name === 'string' ? pet.name : '';
    const want = name ? importMatchNorm(name) : '';
    const slot = findRosterSlotForImported(want, rosterNorm);
    if (slot < 0 || out[slot] !== null) {
      unmatched += 1;
      continue;
    }
    const rosterName = (rosterNames[slot] ?? '').trim();
    if (rosterName && rosterName !== name) {
      diagLog('team-import', `带入名纠错（闭集）：「${name}」→「${rosterName}」（配置属性/技能保持）`);
      out[slot] = { ...pet, name: rosterName };
    } else {
      out[slot] = pet;
    }
    placed += 1;
  }
  if (unmatched > 0) {
    diagLog('team-import', `带入队按名对位：就位 ${placed} 槽 / 未对位 ${unmatched} 槽（以名单槽序为准，未对位槽缺席）`);
  }
  return out;
}

/**
 * 带入配置回注引擎（原位 upsert）。
 * **按名字对位**（ADR-132 F-95 加固）：带入队槽序与协议名单槽序**不假设相同**——以归一
 * 名字把「队伍槽 → 名单槽」对位，再经**播种槽位映射**定位引擎下标；对位不上的槽跳过留痕
 * （L1-019）。session 未建 ⇒ 跳过（播种时自动消费带入）。 */
function applyImportedTeamToEngine(
  pets: Array<Record<string, unknown> | null>,
  rosterNames: Array<string | null>,
  source: string,
): void {
  if (!engineActive || !engineSnapshot) {
    diagLog('team-import', `带入配置回注引擎跳过（会话未建；播种将自动消费代入——${source}）`);
    return;
  }
  const map = engineSlotMapState.my;
  if (!map) {
    diagLog('team-import', `带入配置回注跳过：播种槽位映射缺席（${source}）`);
    return;
  }
  const rosterNorm = rosterNames.map((n) => (n ? importMatchNorm(n) : ''));
  let applied = 0;
  let unmatched = 0;
  for (const pet of pets) {
    if (!pet) continue;
    const petName = typeof pet.name === 'string' ? pet.name : '';
    if (!petName) continue;
    const want = importMatchNorm(petName);
    const slot = findRosterSlotForImported(want, rosterNorm);
    if (slot < 0 || map[slot] < 0) {
      unmatched += 1;
      continue;
    }
    // 2026-10-20（F-180）：闭集纠错命中后，引擎宠物名用协议名单名（防「露雳迪迪」这类
    // 带入错字成为身份，后续换人/伤害/状态全链错名）。
    const rosterName = (rosterNames[slot] ?? '').trim();
    const namedPet = rosterName && rosterName !== petName ? { ...pet, name: rosterName } : pet;
    // ADR-313 D8：我方协议 f47 血脉优先覆盖带入配置（差异留痕）。
    const petForUpsert = overlayProtocolMyBloodline(namedPet, slot, '带入回注');
    try {
      // RM-REC-001（2026-11-10）：写入的是**带入队配置**（用户导入的队伍），槽位映射按
      // 协议名单锚定 ⇒ TruthOrigin 走 'config'（用户配置）通道。
      const raw = upsertSidePet('config', engineHomeIdx, map[slot], JSON.stringify(petForUpsert));
      if (raw) {
        engineSnapshot = raw as unknown as BattleSnapshot;
        applied += 1;
      }
    } catch (e) {
      diagLog('team-import', `带入回注「${petName}」异常：${String(e)}`);
    }
  }
  if (applied > 0) {
    flushEngineTruthNow();
    // 2026-10-18（首回合技能不更新根因）：upsert 只改引擎会话态，浮窗 DTO 仍吃 seed
    // 快照 ⇒ 旧实现要等第一回合 step 才显示队伍配置（用户「操作过才更新」）。此处把
    // 最新引擎快照交给镜像立即重推。
    adoptEngineSnapshot('engine', engineSnapshot);
    // 2026-10-18：整只 upsert 会用带入队技能面覆盖协议池已写入的 runtime 技能 ⇒
    // 重置池签名并立即按协议池重同步（实际携带面优先，配置只提供性格/个体/血脉等）。
    protocolSkillPoolKey = '';
    void syncEngineSkillsFromProtocolPool('带入回注');
    diagLog(
      'team-import',
      `带入配置回注引擎：${applied} 槽原位替换（按名对位；真配置生效，HP/阵亡由真值注入续保——${source}）${unmatched > 0 ? `；未对位 ${unmatched} 槽（留痕）` : ''}`,
    );
  } else if (unmatched > 0) {
    diagLog('team-import', `带入配置回注：0 槽可对位（未对位 ${unmatched}——名单/队伍名字口径待查，${source}）`);
  }
}

// ADR-132 P0-①：名字别名归一注册（协议修正别名表 → 战场识别场名匹配 + 横幅主语反查候选；
// 浮窗/扫描页等无协议上下文的调用方不注册 ⇒ 行为与旧版一致，见 battleFieldRecognition）。
registerPetNameAliasProvider({
  normalizeForMatch: resolvePetNameForMatch,
  candidatesFor: petAliasCandidatesFor,
});

/**
 * ADR-132 P0-①：首发修正回注引擎（confirm/rename/form 金标准；2026-10-16 实机
 * 206474「面板『青霜』vs 协议『翠顶夫人』」对账差异根修）。
 *
 * RM-REC-001（2026-11-10）来源标注：写入载荷 = 用户修正的名单/形态（落定的用户裁决
 * ⇒ TruthOrigin 'config'）。另注：CORR-RECOG-054（2026-11-01）已废止首发面板回写真值
 * 的触发链（noteStarterCorrection 现无调用方），本 applier 注册保留为纵深防御通道。
 *
 * - **占位槽**（引擎侧「未知精灵N」——播种时图鉴未命中被跳过、或昵称槽）⇒ **整只换真身**：
 *   图鉴配置 + 用户修正形态（F-50③ 口径「修正形态 > 协议 > 默认」）+ 学习面威力前 4
 *   非「撞击」技（与带入纠错/敌方揭示同口径）；
 * - **在册真身** ⇒ **改名**（flushEngineRenames：同实例改名 ≠ 换人——只改名字 + 引擎侧
 *   登记旧名台账，槽位/HP/命格/状态不动）；
 * - 收尾 flushEngineTruthNow：HP/阵亡/出战名 按其行锚（index）+ 改名台账即时对齐。
 *
 * 失败只留痕不阻断（显示链与记录链不受影响）；会话未建时跳过（下轮播种自带修正）。
 */
async function applyStarterCorrectionToEngine(corr: StarterCorrectionInput): Promise<void> {
  if (!engineActive || !engineSnapshot) {
    diagLog('auto', '修正回注引擎跳过：引擎会话未建（下轮播种即带修正；显示链不受影响）');
    return;
  }
  try {
    const [catalog, skillList] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
    const byName = buildCatalogNameIndex(catalog);
    const skillById = new Map(skillList.map((s) => [s.id, s] as const));
    const sideIdx = corr.side === 'my' ? engineHomeIdx : 1 - engineHomeIdx;
    const sideView = engineSnapshot.sides[sideIdx] ?? null;
    if (!sideView) {
      diagLog('auto', `修正回注引擎跳过：${corr.side === 'my' ? '我' : '敌'}侧视图缺席（引擎快照缺侧）`);
      return;
    }
    const slotMap = corr.side === 'my' ? engineSlotMapState.my : engineSlotMapState.enemy;
    const renames: Array<{ old: string; new: string }> = [];
    let changed = false;
    for (let i = 0; i < 6; i += 1) {
      const prev = (corr.prevNames[i] ?? '').trim();
      const next = (corr.names[i] ?? '').trim();
      if (!next || next === prev) continue;
      const engineIdx = slotMap && slotMap[i] >= 0 ? slotMap[i] : -1;
      const pet = engineIdx >= 0 ? sideView.pets[engineIdx] : undefined;
      if (!pet) {
        diagLog('auto', `修正回注引擎：槽 ${i + 1}「${next}」无槽位映射/无可定位宠物（下轮注入按行锚生效）`);
        continue;
      }
      const isPlaceholder = !pet.name || pet.name.startsWith('未知精灵');
      const hit = byName.get(catalogNameKey(next));
      if (isPlaceholder) {
        if (!hit) {
          diagLog('auto', `修正回注引擎：槽 ${i + 1} 占位槽且「${next}」图鉴未命中 ⇒ 仅改名留真身待揭示`);
          renames.push({ old: pet.name, new: next });
          continue;
        }
        // 用户修正形态优先（F-50③：修正形态 > 协议形态 > 默认）
        const formName = (corr.forms[i] ?? '').trim();
        let formEntry = hit.form;
        if (formName) {
          const norm = (x: string): string => x.replace(/（.*）$/, '').trim();
          const target = norm(formName);
          const picked =
            hit.family.forms.find((f) => norm(f.formName) === target) ??
            hit.family.forms.find(
              (f) => norm(f.formName).includes(target) || target.includes(norm(f.formName)),
            );
          if (picked) formEntry = picked;
        }
        // F-110：我方前 7（7 技形态）、敌方前 4（携带面口径）。
        const cap = corr.side === 'my' ? 7 : 4;
        const defaultSkillIds = formEntry.skills
          .map((l) => skillById.get(l.skillId))
          .filter((x): x is (typeof skillList)[number] => x != null && x.name !== '撞击')
          .sort((a, b) => (b.power ?? 0) - (a.power ?? 0))
          .slice(0, cap)
          .map((x) => x.id);
        const petObj = toWasmPetForm(
          formEntry,
          null,
          skillById,
          undefined,
          // ADR-313 D8：我方协议 f47 血脉优先；敌方不注入协议血脉（D5）。
          corr.side === 'my' ? protocolMyBloodlineAtSlot(i) : null,
          defaultSkillIds,
          undefined,
          hit.family.forms,
          // ADR-263：修正回注用的是图鉴配置（非携带面）⇒ 我方声明 assumed。
          corr.side === 'my' ? 'assumed' : undefined,
          // 敌方观测形态不兜底首个系别血脉（None=未知）。
          corr.side === 'my',
        ) as unknown as Record<string, unknown>;
        const raw = upsertSidePet('config', sideIdx, engineIdx, JSON.stringify(petObj));
        if (raw) engineSnapshot = raw as unknown as BattleSnapshot;
        changed = true;
        diagLog(
          'auto',
          `修正回注引擎（占位换真身）：${corr.side === 'my' ? '我' : '敌'}槽 ${i + 1}「${pet.name}」→「${next}」${formEntry.formName ? `（形态 ${formEntry.formName}）` : ''}——图鉴配置 + 技能池前 4 入仿真`,
        );
      } else if (pet.name !== next) {
        // 2026-10-20（F-143／信念恒矛盾根因）：**改名必须区分「同形态别名」与「换真身」**。
        // 实机：引擎按 0x3bc 昵称「圣火迪莫」播种（光+火、攻 88），用户修正为「迪莫」
        // （光、攻 80）后旧实现只改名 ⇒ 种族值/属性仍是圣火迪莫 ⇒ 本系 1.25 与克制倍率
        // 全错，信念反解 28 条里大半判矛盾。
        // 判据 = 图鉴 formUid：当前名字与修正名的形态不同 ⇒ 整只 upsert 换真身
        //（HP/能量/阵亡随后由 flushEngineTruthNow 按真值续保）；同形态 ⇒ 只改名（同实例）。
        const prevHit = byName.get(catalogNameKey(pet.name));
        const prevUid = prevHit?.form.formUid ?? '';
        const sameForm = !!hit && prevUid === hit.form.formUid;
        if (hit && !sameForm) {
          const formName = (corr.forms[i] ?? '').trim();
          let formEntry = hit.form;
          if (formName) {
            const norm = (x: string): string => x.replace(/（.*）$/, '').trim();
            const target = norm(formName);
            const picked =
              hit.family.forms.find((f) => norm(f.formName) === target) ??
              hit.family.forms.find(
                (f) => norm(f.formName).includes(target) || target.includes(norm(f.formName)),
              );
            if (picked) formEntry = picked;
          }
          const cap = corr.side === 'my' ? 7 : 4;
          const defaultSkillIds = formEntry.skills
            .map((l) => skillById.get(l.skillId))
            .filter((x): x is (typeof skillList)[number] => x != null && x.name !== '撞击')
            .sort((a, b) => (b.power ?? 0) - (a.power ?? 0))
            .slice(0, cap)
            .map((x) => x.id);
          const petObj = toWasmPetForm(
            formEntry,
            null,
            skillById,
            undefined,
            // ADR-313 D8：我方协议 f47 血脉优先；敌方不注入协议血脉（D5）。
            corr.side === 'my' ? protocolMyBloodlineAtSlot(i) : null,
            defaultSkillIds,
            undefined,
            hit.family.forms,
            // ADR-263：同上——改名换真身回注的是图鉴配置面，我方标 assumed。
            corr.side === 'my' ? 'assumed' : undefined,
            // 敌方观测形态不兜底首个系别血脉（None=未知）。
            corr.side === 'my',
          ) as unknown as Record<string, unknown>;
          const raw = upsertSidePet('config', sideIdx, engineIdx, JSON.stringify(petObj));
          if (raw) engineSnapshot = raw as unknown as BattleSnapshot;
          changed = true;
          diagLog(
            'auto',
            `修正回注引擎（改名换真身）：${corr.side === 'my' ? '我' : '敌'}槽 ${i + 1}「${pet.name}」→「${next}」${
              formEntry.formName ? `（形态 ${formEntry.formName}）` : ''
            }——种族值/属性随修正重算（旧形态 ${prevHit?.form.petName ?? pet.name}）`,
          );
        } else {
          renames.push({ old: pet.name, new: next });
        }
      }
    }
    if (renames.length > 0) {
      const receipt = flushEngineRenames(corr.side, renames);
      changed = true;
      diagLog(
        'auto',
        `修正回注引擎（改名，同实例≠换人）：${renames.map((r) => `${r.old}→${r.new}`).join('、')}｜引擎回执 ${receipt ?? '（注入器缺席）'}`,
      );
    }
    if (changed) {
      flushEngineTruthNow();
      adoptEngineSnapshot('engine', engineSnapshot);
      // 2026-10-18：修正回注含整只 upsert（占位换真身）⇒ 技能面可能被图鉴默认覆盖，
      // 立即按协议池（实际携带面）重同步。
      protocolSkillPoolKey = '';
      void syncEngineSkillsFromProtocolPool('修正回注');
      diagLog('auto', `修正回注引擎完成（${corr.side === 'my' ? '我' : '敌'}方）：真值即时注入已触发（HP/阵亡/出战名按行锚对齐）`);
    }
  } catch (e) {
    diagLog('auto', `修正回注引擎异常（不阻断显示链）：${String(e)}`);
  }
}

/**
 * 首发首帧校准（ADR-032 S2b：实际首发以**场上识别**为准，对齐 Android
 * `MainActivity.calibrateStartersWithRecognition:2420-2441`）。
 *
 * 桌面播种（`ensureEngineSession`）本就在**战场帧**进行，并以该帧 `myActiveIdx` /
 * `enemyActiveIdx`（场上精灵名 ↔ 首发 roster 反查）rotate 首发位 ⇒ 首帧播种即天然校准。
 * 本函数补齐 Android 的另一半语义：**播种时该侧场上未解析**（`xxxActiveIdx == null`，
 * 首发落 roster[0] 兜底）而后续帧解析出场上精灵时，重启引擎会话把首发校正过来
 * （等价 Android `startBattleEngineAfterStarterSelect(myStarterIndex, enemyStarterIndex)`）。
 *
 * 重启窗口：仅「本局尚未记录任何回合」（开局首帧期）内允许。回合一旦推进，重启会丢掉引擎
 * 对局进度（横幅驱动已 consume 的回合不可重放）⇒ 此时**不重启并如实落日志**，
 * 不静默冒充「已校准」。幂等经 `session.markStarterCalibrated()`（新对局复位后可再次校准）。
 */
/**
 * 首发校准的视觉证据面（可空）。
 *
 * 2026-11-04 用户裁定「视觉完全降级、协议全链路一级」后，本函数的**主证据是协议**
 * （`getProtocolCreatureActive`），视觉只在该侧协议缺席时补充 ⇒ 调用方可以只传空对象
 * （协议更新驱动的校准路径），不必等战场帧。
 */
interface StarterFieldEvidence {
  myActiveIdx?: number | null;
  enemyActiveIdx?: number | null;
  myPetName?: string | null;
  enemyPetName?: string | null;
  /** 视觉技能栏名（仅带入队播种时作选源佐证；协议一级后可为空）。 */
  mySkillNames?: string[];
}

/**
 * 协议驱动的首发校准入口（`onProtocolTruthUpdated` 钩子）。
 *
 * 为什么需要它：旧实现只在**战场帧**调校准 ⇒ 视觉未稳（场景判不出战斗）时永远不触发，
 * 只能等 OCR 追平（实机 5 分钟空窗）。协议一级后，0x131a creature 给出出战即应校准。
 */
function calibrateStartersFromProtocol(): void {
  if (!engineActive || session.data.starterCalibrated) return;
  void calibrateStartersWithRecognition({});
}

async function calibrateStartersWithRecognition(
  field: StarterFieldEvidence,
): Promise<void> {
  if (!engineActive || session.data.starterCalibrated) return;
  // 2026-11-04 用户裁定（视觉完全降级，协议一级）：首发证据**协议优先**。
  // `getProtocolCreatureActive` 的 slot = roster 内 0 基槽位（与播种 merged 名单同源），
  // 足够直接决定首发；视觉 `field.myActiveIdx` 仅在协议该侧缺席时补充。
  // 旧实现只认视觉 ⇒ 视觉未稳时首发落 roster[0]，要等 OCR 解析到才重启校正
  // （实机间隔 5 分钟 = 这段时间无伤害预估/军师停发）。
  const protoMy = getProtocolCreatureActive('my');
  const protoEnemy = getProtocolCreatureActive('enemy');
  const slotOrNull = (s: number | null | undefined): number | null =>
    typeof s === 'number' && s >= 0 ? s : null;
  // ADR-452 S1（L1-020）：首发槽只认协议 active；视觉槽位不再补位（协议缺席 = 等下一帧）。
  const myStarter = slotOrNull(protoMy?.slot);
  const enemyStarter = slotOrNull(protoEnemy?.slot);
  const myHasField = myStarter != null;
  const enemyHasField = enemyStarter != null;
  if (!myHasField && !enemyHasField) {
    // ADR-132 P0-③：静默早退留痕（F-97 定因诊断面）——本函数曾因此早退 200k 行全史零触发。
    if (!calibrateNoFieldLogged) {
      calibrateNoFieldLogged = true;
      diagLog(
        'auto',
        `首发校准等待：协议出战未给（0x131a creature 我=${protoMy?.name ?? '-'} 敌=${protoEnemy?.name ?? '-'}；` +
          `OCR 我=${field.myPetName ?? '-'} 敌=${field.enemyPetName ?? '-'}；` +
          `名单源 协议${getProtocolLineupNames('my').filter(Boolean).length}名）——协议给出即校准（协议一级）`,
      );
    }
    return; // 两侧都无证据 → 等下一帧（协议到达优先）
  }
  if (!session.markStarterCalibrated()) return;
  const label = `我方=${myStarter ?? '—'} 敌方=${enemyStarter ?? '—'}`;
  const needsReseed =
    (myHasField && !engineSeedMyStarterResolved) ||
    (enemyHasField && !engineSeedEnemyStarterResolved);
  if (!needsReseed) {
    diagLog('auto', `首发校准（场上识别）：${label} —— 播种已按场上索引，无需重启`);
    return;
  }
  const recordedTurns = session.data.turns.length;
  // 「已推进」判据 = 横幅驱动已 consume 回合（会话记录 / 展示层计数）。引擎刚 battleStart
  // 的 turn 基线为 1（实机 17:25 局播种后即显「回合1」）——旧附加判据 `(engineSnapshot?.turn
  // ?? 0) > 0` 在 0x3bc 播种场景恒真，会把 D1「真首发识别→校准刷新」整段挡死（F-85 P0
  // 核对暴露），故移除，仅以「已推进回合」为准。
  if (recordedTurns > 0 || mirrorTurn > 0) {
    diagLog(
      'auto',
      `首发校准：场上识别 ${label}，但本局已推进回合（记录 ${recordedTurns} 回合）→ 不重启引擎（防丢进度，不冒充已校准）`,
    );
    return;
  }
  diagLog('auto', `首发校准（场上识别）：${label} —— 播种时该侧未解析，重启引擎会话校正首发`);
  // 重启 = 清播种标记 + 引擎态后按本帧场上索引重播种（等价 Android 重启引擎；
  // 横幅驱动不重置：已 consume 的帧不得重放）。
  engineSeedAttempted = false;
  // 会话重建 = 本局 belief 可重 seed（新 wasm 会话需重新注入；与旧局防重挂 Map 同源清）。
  clearEnemyBeliefSeedAttempts(enemyBeliefSeedAttempts);
  engineActive = false;
  engineSnapshot = null;
  await ensureEngineSession(field);
}

/** 横幅动作 → 引擎动作 JSON（名字 → 索引；无法落索引 → resonance_only 占位保推进）。 */
function toEngineAction(
  action: BannerTurnAction,
  side: 'my' | 'enemy',
): Record<string, unknown> | null {
  if (!engineSnapshot) return null;
  if (action.kind === 'resonance_only') return { type: 'resonance_only' };
  const sideIdx = side === 'my' ? engineHomeIdx : 1 - engineHomeIdx;
  const sideView = engineSnapshot.sides[sideIdx] ?? null;
  if (!sideView) return null;
  const pet = sideView.pets[sideView.current_idx] ?? null;
  if (action.kind === 'use_skill') {
    // 2026-10-18（地刺打断失效第二刀）：协议显示名带「应对！」前缀/「（X系）」后缀
    //（如【应对！地刺】），引擎 runtime 技能名是基名「地刺」——旧实现精确匹配必失配
    // ⇒ 动作降级 resonance_only，应对/打断整条不生效。基名归一后精确/包含匹配。
    const rawName = action.skillName ?? '';
    const normalizeSkillName = (s: string): string =>
      normalizeTradToSimp(catalogNameKey(s.replace(/^应对！/, '').replace(/（[^）]*）\s*$/, '').trim()));
    const exactIdx = pet && rawName ? pet.skills.findIndex((s) => s.name === rawName) : -1;
    const wanted = rawName ? normalizeSkillName(rawName) : '';
    const idx =
      exactIdx >= 0
        ? exactIdx
        : wanted && pet
          ? pet.skills.findIndex((s) => {
              const n = normalizeSkillName(s.name);
              return n === wanted || (n.length > 0 && wanted.length > 0 && (n.includes(wanted) || wanted.includes(n)));
            })
          : -1;
    if (idx >= 0) return { type: 'use_skill', skill_index: idx, use_resonance: false };
    return { type: 'resonance_only' };
  }
  // switch_pet：按名字查存活替补索引（名字两侧同时归一化：OCR 繁体 vs 引擎简体）。
  const targetName = action.petName;
  const switchIdx = targetName
    ? sideView.pets.findIndex(
        (p, i) =>
          i !== sideView.current_idx &&
          !p.fainted &&
          catalogNameKey(p.name) === catalogNameKey(targetName),
      )
    : -1;
  if (switchIdx >= 0) return { type: 'switch_pet', pet_index: switchIdx, use_resonance: false };
  return { type: 'resonance_only' };
}

/**
 * 引擎级回合推进（BannerTurnDriver onAdvance 对接，9A-4）：
 * 引擎会话活跃 → battleStepBoth 真实推进 + pending 自愈 + 引擎 turn 镜像入会话；
 * 引擎不可用或错位降级（批10B-6）→ 展示层 turn 计数回落（8B-1 语义，返回 true 保持
 * 驱动不积失败计数；对齐 Android degradeBattle 停引擎推进、横幅记录/结算照常）。
 */

/** 2026-10-20（F-145）：已准备的引擎回合号（= 已跑过 1.5–1.9 的 state.turn）。 */
let preparedEngineTurn = -1;

/**
 * 2026-10-20（F-145）：**回合准备提前到回合开始**——把引擎 1.5–1.9（复活/变形/传动前特性/
 * 技能传动/伤害预计算）从「收束后 step」拆出来，每回合开头跑一次，使技能传动与实战同拍
 *（旧实现传动要到回合结束才上屏，实机「械斗永远慢一回合」；换入宠更晚一轮）。
 *
 * 幂等：同一回合只跑一次；`stepEngineBoth` 会消费该标记并跳过 pre-action（Rust 侧保证）。
 * 暂停（回合开始特性致死待选）时在本地解一次换人后重新准备。
 */
function prepareNextEngineTurn(): void {
  if (!engineActive || engineMisaligned || !engineSnapshot || engineSnapshot.finished) return;
  const turn = engineSnapshot.turn ?? mirrorTurn;
  if (preparedEngineTurn === turn) return;
  try {
    let snap = battlePrepareTurn();
    for (let i = 0; i < 4 && snap && snap.pending && !snap.finished; i += 1) {
      const pending = snap.pending;
      if (pending.type === 'switch' && pending.alive.length > 0) {
        // ADR-444 D3.2：协议阵亡 pending 等真实换入观测，驱动层**不得**自动选 alive[0]
        // （猜错会让错宠入场特性先结算、真宠漏结算）。等待态由浮窗/军师显式呈现。
        if (isProtocolWaitingPending(pending)) break;
        snap = battleResolveSwitch(pending.alive[0]);
      } else if (pending.type === 'skill_reselect') {
        snap = battleResolveSkillReselect(pending.side_idx, 0);
      } else if (pending.type === 'evolution') {
        snap = battleResolveEvolution(pending.side_idx, 0);
      } else {
        break;
      }
      const again = battlePrepareTurn();
      if (again) snap = again;
    }
    if (!snap) return;
    engineSnapshot = snap;
    preparedEngineTurn = snap.turn ?? turn;
    if (snap.finished) engineActive = false;
    adoptEngineSnapshot('engine', snap);
  } catch (e) {
    diagLog('auto', `回合准备异常（不阻断）：${String(e)}`);
  }
}
/** 引擎单步核心（battleStepBoth + pending 自愈 + 快照落态）——横幅兜底与协议收束
 *  主通道共用（ADR-132 P1 抽出，行为与旧 advanceEngineTurn 逐步等价）。 */
function stepEngineBoth(
  my: Record<string, unknown>,
  enemy: Record<string, unknown>,
): boolean {
  if (!engineActive || !engineSnapshot || engineSnapshot.finished) return false;
  try {
    let snap = battleStepBoth(my, enemy);
    // pending 自愈（阵亡强制换人/夺目重选/进化方向）：取首个候选自动解，保会话不悬停。
    for (let i = 0; i < 4 && snap.pending && !snap.finished; i += 1) {
      const pending = snap.pending;
      if (pending.type === 'switch' && pending.alive.length > 0) {
        // ADR-444 D3.2：协议阵亡 pending 等真实换入观测，驱动层**不得**自动选 alive[0]
        // （猜错会让错宠入场特性先结算、真宠漏结算）。等待态由浮窗/军师显式呈现。
        if (isProtocolWaitingPending(pending)) break;
        snap = battleResolveSwitch(pending.alive[0]);
      } else if (pending.type === 'skill_reselect') {
        snap = battleResolveSkillReselect(pending.side_idx, 0);
      } else if (pending.type === 'evolution') {
        snap = battleResolveEvolution(pending.side_idx, 0);
      } else {
        break;
      }
    }
    // ★ 2026-11-13 局7 P4：**空转不计入对账**。
    // `lineup_unrevealed`（敌方名单未揭示）等 pending 会让 `battleStepBoth` 返回同一 turn，
    // 旧实现在这里照样跑一次 `battleDesyncObserve` ⇒ 3 次就触发粘性降级（归档日志实证：
    // 「引擎回合 5→5」后紧接「Δ=-2 已降级」）。step 没推进就不是"一次收束点"，不能计 Δ。
    const turnBefore = (engineSnapshot?.turn ?? -1) as number;
    engineSnapshot = snap;
    const turnAfter = (snap.turn ?? -1) as number;
    const stalled = turnBefore >= 0 && turnAfter === turnBefore;
    if (stalled && snap.pending) {
      diagLog(
        'auto',
        `引擎空转待解（pending=${snap.pending.type}）⇒ 本拍不计入失同步对账（局7 P4）`,
      );
    }
    if (snap.finished) engineActive = false;
    // ★ 2026-12-02：**失同步对账移出单步函数**（改由 `driveEngineFromClosedRound` 在
    // 「本回合全部步进（含追平补步）结束后」单点调用一次）。
    // 旧实现每个 `stepEngineBoth` 都 observe：追平循环一步一 observe ⇒ 同一回合内
    // 引擎从 R-2→R-1→R 连续报 Δ=-2/-1，被 Rust 守卫当成多个收束点（立即自愈→耗尽→
    // 粘性降级「本局军师停发」）。对账口径 = 每回合收束一次，不是每步一次。
    // 2026-10-20（F-145）：本回合动作结算完 ⇒ 立即准备下一回合（传动在回合开始上屏）。
    if (!snap.finished) prepareNextEngineTurn();
    return true;
  } catch (e) {
    diagLog('auto', `引擎推进异常：${String(e)}`);
    return false;
  }
}

/** 协议链在场判据（ADR-132 P1 驱动切换门禁：横幅推进让位收束驱动）。 */
function protocolChainLive(): boolean {
  return (getProtocolSnapshot().turnHint ?? 0) >= 1;
}

/** ADR-132 P1：横幅推进让位日志只打一次（防刷屏）。 */
let bannerYieldLogged = false;
/** ADR-132 P1：收束防超推跳过日志只打一次。 */
let roundCloseSkipLogged = false;
// 2026-11-12（局2 #7 失同步根修）：收束驱动时间戳——静止帧兜底
// （protocolCatchupOnStaticFrame）与收束主通道并发的竞态防护（见该函数注释）。
let lastRoundCloseDrivenAt = 0;
/** 局7 P4：收束驱动单次最多补几步（占位推进；尾部按 ADR-498 D2 v2 freshness 收口校准/让路）。 */
const CLOSE_CATCHUP_MAX = 4;
/** ADR-498 D2：收束驱动 step 连续失败阈值——达阈值清窗（兜底，防窗口常开 hp/energy 永久停灌）。 */
const ENGINE_ROUND_STEP_FAIL_CLEAR = 3;
/** ADR-498 D2：收束驱动 step 连续失败计数（成功即清零；会话复位清）。 */
let engineRoundStepFailStreak = 0;
/** ADR-356：引擎回合停滞连续计数（收束后 engine turn 不推进；清零见收束驱动）。 */
let engineRoundStallStrikes = 0;
/** 2026-10-18：引擎假终局且协议未结算的跳过日志只打一次。 */
let engineFinishedWhileLiveLogged = false;

function advanceEngineTurn(
  myAction: BannerTurnAction,
  enemyAction: BannerTurnAction,
): boolean {
  // ADR-132 P1（2026-10-16）：**协议链在场 ⇒ 横幅推进让位收束驱动**（协议收束动作对 →
  // battleStepBoth 为推进主通道；横幅降为协议缺席期兜底）——防同回合双推进把引擎推快。
  // 会话记账（commitTurnAdvance：recordTurn/回显）仍走本路径（回合事实=横幅/协议的展示面），
  // 仅**引擎步进**让位。
  if (protocolChainLive()) {
    if (!bannerYieldLogged) {
      bannerYieldLogged = true;
      diagLog('auto', '横幅推进让位协议收束驱动（ADR-132 P1）：引擎推进主通道 = 协议收束动作对');
    }
    mirrorTurn += 1;
    return true;
  }
  if (!engineActive || !engineSnapshot || engineSnapshot.finished || engineMisaligned) {
    mirrorTurn += 1;
    return true;
  }
  const my = toEngineAction(myAction, 'my');
  const enemy = toEngineAction(enemyAction, 'enemy');
  if (!my || !enemy) {
    mirrorTurn += 1;
    return true;
  }
  const ok = stepEngineBoth(my, enemy);
  // 2026-10-20（F-136）：step 后**强制**回灌协议真值——影子仿真重复结算/自死不得上屏。
  // ADR-498 D2 v2：banner 通道同走 freshness 收口（有真值更新 → 全量校准；否则 structural）。
  if (ok) {
    settlePostStepTruth('banner step');
  }
  return ok;
}

/** 识别 HP → 视觉冲突记录（ADR-452 S1：不再走 fixHp 写引擎；fixHp 仅保留给人工修正）。 */
function applyEngineHpSync(field: BattleFieldRecognitionResult): void {
  // ADR-452 S1（L1-020）：视觉 HP/出战**只记冲突**，不写引擎/truth/显示。
  // 下方旧实现（视觉 HP → fixHp、出战补写）整体停用，S2 删除。
  if (field.myHp != null) {
    recordVisionConflict('my', 'hp', String(field.myHp), 'field_hp');
  }
  if (field.enemyHpPercent != null) {
    recordVisionConflict('enemy', 'hp_pct', String(field.enemyHpPercent), 'field_hp');
  }
  try {
    const noteVisualActive = (
      side: 'my' | 'enemy',
      idx: number | null | undefined,
      name: string | null | undefined,
    ): void => {
      const lineup = getProtocolLineupNames(side);
      const nm = (idx != null ? lineup[idx] ?? '' : '') || (name ?? '').trim();
      if (!nm) return;
      if (!lineup.some((n) => n && nameMatches(n, nm))) return;
      recordVisionConflict(side, 'active_name', nm, 'field_active');
    };
    noteVisualActive('my', field.myActiveIdx, field.myPetName);
    noteVisualActive('enemy', field.enemyActiveIdx, field.enemyPetName);
  } catch {
    /* 视觉冲突记录失败不阻断识别链 */
  }
  return;
}

// ── 引擎会话共享面（t4：手动扫描页消费点，消除双轨） ──────────────────
// 手动扫描页（DesktopAssistantScanPage）与自动链共用同一引擎会话：一场对局一个引擎
// 真相源（engineSnapshot）+ 一个横幅驱动（bannerDriver）。本页不再自持 engine/mirrorTurn
// 副本，仅经以下窄接口注入 roster、喂帧、读会话态（模式对齐 notifyEnemyRandomIndicator）。

/** 注入本场首发 roster（引擎种子）。扫描页首发识别产物入口；自动链内部自赋值。 */
export function setSharedRosters(rosters: AutoRosters | null): void {
  autoRosters = rosters;
}

/** 共享横幅驱动（onAdvance 已接线 advanceEngineTurn = 引擎真实推进 + pending 自愈）。 */
export function ensureSharedBannerDriver(): BannerTurnDriver {
  return ensureBannerDriver();
}

/** 播种共享引擎会话（一场对局一次；前提不满足则保持 flat 识别镜像，不硬造对局）。 */
export function ensureSharedEngineSession(field: BattleFieldRecognitionResult): Promise<void> {
  return ensureEngineSession(field);
}

/**
 * 共享引擎会话当前态。
 * - active：引擎主导镜像（识别 HP 走 fixHp 通道纠偏、不推 flat，防 flat 覆盖引擎 DTO）；
 * - misaligned：错位降级（停引擎推进，回落展示层）；
 * - turn：引擎回合号；引擎未主导（未播种/降级/已结束）时为展示层计数 mirrorTurn。
 * 判定与 recognizeBattleFrame 内联式同源（引擎推进分支 L608-627）。
 */
export function getEngineSessionState(): { active: boolean; misaligned: boolean; turn: number } {
  const engineDriven = engineActive && !engineMisaligned;
  return {
    active: engineDriven,
    misaligned: engineMisaligned,
    turn: engineDriven ? (engineSnapshot?.turn ?? mirrorTurn) : mirrorTurn,
  };
}

/** 识别 HP → 引擎镜像纠偏（扫描页战场帧消费点；语义同自动链 applyEngineHpSync 挂点）。 */
export function syncEngineHpFromField(field: BattleFieldRecognitionResult): void {
  applyEngineHpSync(field);
}

/**
 * 复位共享引擎会话（新对局首发帧；对齐 Android starter_select 复位语义）。
 * 不清 autoRosters——roster 由调用方随复位前 setSharedRosters 注入（本场种子）。
 */
export function resetSharedEngineSession(): void {
  bannerDriver?.reset();
  mirrorTurn = 0;
  pendingTurnEvents = [];
  // 批1 · L-15：手动链复位同源停通道（新对局首发帧语义；战场帧会重新 ensure）。
  stopBannerWatch();
  lastBattleScene = null;
  // ADR-110：待选面板态随战斗场景态同点位复位（新对局从无面板重新确认）。
  selectionUiTracker.reset();
  resetReconcileState();
  enemySkillNamesBySlot = new Map();
  enemyPriorSampleBySlot = new Map();
  clearEnemyBeliefSeedAttempts(enemyBeliefSeedAttempts);
  resetEnemyCommonBuild();
  engineSeedAttempted = false;
  // ★ ADR-442：会话复位同清收束去重游标。
  lastCloseAppliedRound = -1;
  engineRealStepSeen = false;
  // ADR-498 D2：新会话无待消费回合 ⇒ 清「回合内真值领先」窗口 + step 失败计数。
  noteEngineRoundStepped();
  engineRoundStepFailStreak = 0;
  // 2026-10-20（跨局身份沿用）：会话复位 = 边界 ⇒ 未收到新局 0x3bc 前禁止协议播种。
  awaitingNewBattleStarter = true;
  engineSeededRosterSig = '';
  // 2026-10-20（F-145）：回合准备标记随会话复位（新局第 1 回合重新准备）。
  preparedEngineTurn = -1;
  engineSeedMyStarterResolved = false;
  engineSeedEnemyStarterResolved = false;
  lastStarterFieldProbeAt = 0;
  starterFieldProbeInFlight = false;
  engineActive = false;
  engineSnapshot = null;
  misalignStreak = 0;
  misalignRecoverStreak = 0;
  resetDesyncAndSilenceGuards();
  skillFaceStale = false;
  skillFaceUncalibrated = false;
  visualFaceConfirmed = null;
  lastSkillFaceStaleLogged = '';
  lastAdviceAuditKey = '';
  syncAdviceDegraded();
}

// ── 公共件 ────────────────────────────────────────────────────────────

/** 标定区域懒加载（按分辨率缓存；经 assistantLineupFlow 单源。批10B-4 起该单源走
 * regions_override 优先直读——热更落盘即对自动链生效；ENDED 失效缓存加速下局重载）。 */
async function ensureRegions(natW: number, natH: number): Promise<RegionDefinition[]> {
  const key = `${natW}x${natH}`;
  if (regionCache?.key === key) return regionCache.regions;
  const regions = await loadCaptureRegions(natW, natH);
  regionCache = { key, regions };
  // 几何恢复可信（窗口切回标定分辨率 / 用户按当前分辨率标定）：重新武装失配提示。
  geometryMismatchWarned = false;
  return regions;
}

/** 头像特征索引懒加载（失败回落空索引：头像槽全低置信，rank OCR 不受影响）。 */
async function ensureHeadIndex(): Promise<PhashEntry[]> {
  if (headIndexCache) return headIndexCache;
  try {
    headIndexCache = await loadHeadPhashIndex();
  } catch {
    headIndexCache = [];
  }
  // 2026-10-28：把图鉴全量精灵名注册为**视觉名闭集**（面板显示链 / 场景判据的唯一同步闭集）。
  // 位置 = 索引加载点：识别链每帧都先过 ensureHeadIndex，保证注册先于任何一帧识别。
  registerVisionNamePoolFromHeadIndex(headIndexCache);
  return headIndexCache;
}
