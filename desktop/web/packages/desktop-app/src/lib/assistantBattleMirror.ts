/**
 * battleCore 桌面镜像适配层（W11/J2 · W38/7A 五窗状态镜像 + userAction 分发器）。
 *
 * 为什么存在：浮窗五窗消费端（OverlayRoot，EV_OVERLAY_BATTLE_STATE）需要全量状态镜像与
 * 交互回传闭环；本地对局（互搏 / AI 对战）的状态推进全在 web-app wasm 封装 `wasm/battleCore`
 * 的 battleStart / battleStep / battleStepBoth / battleResolve* 内，页面组件不向外发事件，
 * 且 web-app 源禁改——本适配经 vite resolveId 重定向（vite.config.ts `desktop-battle-core-shim`
 * 插件，模式对齐 W4 battleWsDesktopShim）把桌面构建内所有 battleCore 导入落到本文件：
 * `export *` 透传全部类型与函数，仅本地覆写**状态变更**函数——调用真实实现后把返回快照
 * 序列化为参考端 OverlayBattleState DTO（对照 lib/models/overlay/battle_overlay_state.dart）
 * 镜像到浮窗；battleEnd 时隐藏。OnlineBattlePage 走服务端事件流不经 wasm，其镜像行区
 * （7A-5）等 W42 落地后接入，同样走 pushBattleState 入口。
 *
 * 镜像 JSON 契约（对齐参考端 battle_overlay_state.dart toJson，camelCase）：
 * { schemaVersion, type:'battle_state', visible, turn, weather, phase, my, enemy,
 *   staticInfo, advice, confirmAvailable, finished, winner }；浮窗侧另兼容旧扁平
 * { my_name, my_hp（我方当前血量绝对值）, enemy_hp_percent（敌方百分比）, ... } 形状
 * （扫描页 fieldToBattleStateJson 生产端）。
 *
 * userAction 分发（对齐参考端 BattleOverlayStateMirror.handleUserAction，7A-2）：
 * fixHp / fixDamage / selectSkill / selectCharge / switchPet / pinEnemySkill /
 * setEnemyAction / setEnemySwitch / requestAdvice / confirmOperation / battle_end_settled。
 * 即时交互（选中高亮等）在浮窗本地完成，仅最终确认值经 userAction 回传到此。
 * 确认操作 → showWhoFirstPanel（7A-3，对齐 battle_assistant_page.dart:1176-1178；
 * 参考端调用恒默认参 false/false，不复刻击杀预判算法）。
 *
 * 有意偏离（记录于会话记忆）：本地 wasm 会话的敌方动作在 battleStep 时才由 MCTS 决策，
 * confirmAvailable 无法像参考端那样要求 enemyAction!=null，退化为「battle 相位 + 我方
 * 已选动作 + 非分析中」；敌方 IV 推断无本地等价物，staticInfo.buildInferences 恒空。
 * （技能伤害预测区间 wasm 导出已补齐——批1 2026-09-22 `battle_preview_skill_damages`，
 * skills[].mostLikely/min/max/hpPct 现由引擎预览填充，fixDamage 纠偏值仍优先覆盖。）
 *
 * 本文件 import 的 `@web/wasm/battleCore` 由插件 importer 排除规则放行到真实模块，
 * 不构成自指重定向；battleAdvice 仅类型导入 battleCore，无运行时循环。
 */
import i18n from '@web/i18n';
import { localFallbackAdvice, type I18nText } from '@web/core/battleAdvice';
import type { TruthOrigin } from '@web/lib/truthOrigin';
import {
  battleEnemyBeliefSummary,
  battleInitialLives,
  battleObserveEnemyEvent,
  battleOverrideState,
  battlePoisonProbe,
  battlePreviewCounterDamage,
  battlePreviewSkillDamagesV2,
  battleSpeedLine,
  battleEnemyActionValues,
  battleFingerprintDiff,
  battleStateProjection,
  type EnemyActionValues,
  type EnemyBeliefSummary,
  // ADR-404 F：带拒算原因的版本（阵亡换人间隙 ≠ wasm 未就绪，文案要如实）
  battlePreviewSkillVariantsDetailed,
  battleReadFieldState,
  // ADR-452 D10：无状态先手规则（天气层；不依赖引擎会话）
  battleRuleFirstMove,
  battleResetEnemyBeliefs,
  battleSeedEnemyBelief,
  battleSkillBoard,
  // ★ ADR-423 P0.5：薄预估（不依赖引擎会话；只读展示）
  battleQuickDamage,
  // ADR-456 P0：本回合末状态结算预览（存量 DoT + 冻结死线 + 雪天 + 免疫）
  battleStatusSettlement,
  battleBenchEntryPreview,
  battleThreatKoRows,
  battleLegalActions,
  battleLegalActionsEnvelope,
  battleWishStrikeView,
  sessionAdvice,
  sessionSwitchOptions,
  sessionSacrificePlans,
  // ADR-460 P2-2a/2b：军师搜索宿主（作业三件套 + 快照导出 + 构建标记；sessionAdvice 是 inline 读操作）
  advisorJobStart,
  advisorJobStep,
  advisorJobStop,
  advisorSessionSnapshotExport,
  buildCanary,
  // ADR-487：信念世界合法域/配置/先验（主窗与 Worker 同源安装；旧产物缺导出 ⇒ null 降级）
  installBeliefWorldDomain,
  setAdvisorBeliefConfig,
  beliefWorldDomainGeneration,
  installPriorBundle,
  priorBundleGeneration,
  teamPlanLine,
  advisorSetPlanPrior,
  type CounterDamagePreview,
  type LegalActionView,
  type SkillDamagePreviewItem,
  type TeamPlanLineView,
  type TeamPlanObservedAction,
} from '@web/wasm/battleCore';
// ADR-460 P2-2b：Worker 宿主客户端（主线程侧；不 import 门面，见该文件头注）。
import {
  advisorWorkerMemPeakMb,
  advisorWorkerState,
  clearWorkerAdvice,
  freshWorkerAdvice,
  onAdvisorWorkerState,
  onWorkerAdvice,
  postAdvisorSnapshot,
  startAdvisorWorker,
  stopAdvisorJob,
} from '@web/wasm/advisorWorkerHost';
// ADR-048 F-5：运营埋点。本模块跑在**主窗**（overlay.html 是独立渲染进程，经 EV_OVERLAY_BATTLE_STATE
// 接收状态），故与 main.tsx 同窗、共用同一个 tracker 实例——不会在浮窗另起会话。
import { trackEvent } from '@web/service/eventTracker';
import { TrackEvents } from '@web/analytics/trackEvents.generated';
// 2026-10-19（用户口径）：技能兜底 = 阵容配置 4 技 → PVP 使用率前 4 → 图鉴学习面；
// 使用率数据来自 wiki 培养参考（第三方聚合，DBT-DATA-019），主窗异步加载后随 DTO 透传。
import { isLeaderForm, loadPetCatalog, normalizeNameForLookup, type PetFormEntry } from '@web/data/petCatalog';
import { loadSkillCatalog, type SkillEntry } from '@web/data/skillCatalog';
// ADR-487：信念多世界宿主载荷（与 Worker init 共用同一份；失败保持旧单世界行为）
import { loadAdvisorBeliefWorkerPayload } from '@web/core/beliefDomain';
import {
  getFormTrainingRef,
  loadTrainingReferenceCached,
  usageSkillFaces,
  type TrainingReferenceData,
} from '@web/data/trainingReference';
import { emptyAdvice, mapSessionAdviceJson, type OverlayAdvice } from './assistantAdviceBlocks';
import {
  createDecisionPointTracker,
  decisionPointCoordinatesMismatch,
  shouldComputeAdvice,
  formatDecisionPointEvent,
  formatDecisionPointLife,
  type DecisionPointState,
} from './advisorDecisionPoint';
import { createFingerprintTrace } from './advisorFingerprintTrace';
import { readAdviceBest } from './advisorPayloadDiagnostics';
import { isPlaceholderSkillName } from './skillNameGuards';
// ADR-582 §5：countsAsAction 桥的 canonical kind 消歧单点（纯函数零依赖，可直测）。
import { resolveBridgeCanonicalKind } from './roundAssemblyCounts';
import { getFrozenGamescriptSnapshot } from './assistantTeamCardSnapshot';
// ADR-452 S4：E 层派生契约（provenance/range/basedOn/stale；不计算数值）
import { buildDerivedState, makeDerivedField, unavailableField, type DerivedFieldMeta, type DerivedState as DerivedStateType } from './derivedState';
// 线 B1 / B1-4：溯源契约（零依赖叶子模块；仅类型与缺省值，不参与显示值选择）
import {
  DEFAULT_TRUTH_TRACE,
  readDeathClusterMy,
  setDeathClusterMy,
  type DisplaySource,
} from './assistantProtocolSeam';
import {
  isTauri,
  diagLog,
  diagWarn,
  getTargetProcessName,
  isSampleContributionEnabled,
  isSamplePushEnabled,
  EV_OVERLAY_DEEP_VERDICT,
  EV_OVERLAY_ADVISOR_CONTEXT,
  EV_OVERLAY_SKILL_VARIANTS,
} from './assistantCapture';
// 2026-12-23 命中素材批：预测行 session 键（display epoch，与偏好对同款形态）。
import { getDisplayEpoch } from './assistantDisplaySession';
// ADR-206 B2 遗留收口：防御候选来自生成产物（携带率先验），已观测技优先——见文件头口径。
import { defenseCandidatesFor, loadDefenseCandidates } from '../overlay/defenseCandidates';
// ADR-206 D7 第一级：本服真实单技能携带率（主窗拉取 + 6h 缓存；阈值以下不下发百分比）。
import { ensureSkillUsage, type SkillUsageSnapshot } from './assistantSkillUsagePriors';
import { readAdvisorMode } from '@web/core/advisorMode';
// 2026-10-15 LLM 上线前置：讲解上下文取数回主窗（浮窗无 wasm）——共享实现单源组装。
import { buildAdvisorExplainDoc, type AdvisorExplainCorpus, type AdvisorExplainDoc } from '@web/core/advisorExplain';
// ADR-095：深度档校验裁定回推浮窗（事件广播）+ 偏好落盘命令。
import { emit as tauriEmit } from '@tauri-apps/api/event';
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
// 2026-12-23 命中素材批：敌方预测观测落盘（predict/actual 双行；纯逻辑在独立模块）。
import {
  installPredictionRowIo,
  noteAdvicePredictions,
  noteRoundCloseEnemy,
  resetPredictionRows,
} from './enemyPredictionRows';
// 2026-12-23：决策样本记录「模型选了什么」（与人类 chosen / 结算行同 session 关联）。
import { noteDecisionAdvisorAdvice } from './decisionSampler';
// 2026-10-18：报错快照上传服务器（管理端 feedback 列表 type=assistant_report 可查）。
import { submitAssistantReport } from '@web/api/assistantReports';
import { feedbackApi } from '@web/api/feedback';
import {
  buildFeedbackNoteContent,
  FEEDBACK_NOTE_MAX_CHARS,
  normalizeFeedbackTags,
} from './overlayFeedbackNote';
import { consumePendingFeedbackPrompt, noteFeedbackReported } from './overlayFeedbackPrompt';
// V39：协议真值馈送（浮窗消费面——技能池/出战簇/名单）
import {
  getProtocolLineupForms,
  getProtocolLineupNames,
  getProtocolConfForSlot,
  getProtocolBattleCreatures,
  // ADR-357：协议当前能耗（动态技能栏 f9）——冲撞类「永久-1」不用前端复刻规则
  getProtocolSkillCost,
  // ADR-364：号位/物种解析助手（f25 槽位表 + 昵称/形态名→物种查表键）
  getDynamicSkillSlotsForPet,
  resolveSpeciesName,
  getConfIdForPetName,
  // ADR-359：技能面逐槽对拍（协议原始 equippedIds + 簇面原始视图）
  getProtocolEquippedIdsForSlot,
  getProtocolClusterFace,  isProtocolActiveUnconfirmed,
  isVisualSkillFaceActive,
  postSkillPrior,
  getProtocolSideTruth,
  // ADR-473 诊断批：簇技能栏（黑匣子展示⊆真值对拍；真值只用已 sanitize 口径，
  // 原始 slots 留在 protocolTruthFeed 供 pos 诊断）+ id→名解析（无 id 行真值名集合）
  getProtocolSkillBarByCluster,
  getProtocolSkillNameById,
  getActiveCreatureEntity,
  isProtocolPetDead,
  getProtocolTruth,
  // ★ 2026-11-14 供给区（机幕方舟随机 3 只）随镜像下发——浮窗生产者已退役。
  getProtocolSupplyPets,
  // 2026-11-13 局6（批5）：对拍闸用——协议 equippedIds（有序=号位真值）按槽取名。
  getProtocolEquippedNamesForSlot,
  getRoundInProgressActions,
  getProtocolDeathNamesBySide,
  // 2026-12-02（假阵亡黑匣子）：I1/I2/death_hp_conflict 计数（只读，不参与判定）。
  getProtocolInvariantCounts,
  getEnemyObservedLog,
  getRoundHistory,
  correctRoundAction,

  protocolSkillNameOf,
  // ★ ADR-423 P0.5：使用率候选技能名归一（与技能格同一正名单点）。
  canonSkillName,
  getProtocolEnergyByName,
  getProtocolEnergyBySide,
  getEngineSlotMap,
  getProtocolBattleEpoch,
  isEnemyLineupHiddenAtStart,
  getProtocolActiveDynamicSkills,
  // ADR-369 全展：动态栏技能（首领化额外 3 技）按协议 id 取权威元数据并入面
  getProtocolSkillMeta,
  // ADR-456 P0：技能附带的异常层数（按官方文案解析；P1 换引擎）
  getSkillMetaByName,
  // ADR-260 单一真相：出战位显示优先读 Rust 仲裁快照（TS 侧 proto 只作补充）。
  getTruthActive,
  getTruthActiveInfo,
  getTruthConflicts,
  // ADR-454 D6/D9：技能面跨侧拒绝计数 + sideAudit（黑匣子归因）
  getSkillFaceSideRejects,
  getTruthSideAudit,
  getTruthSkillFace,
  getTruthSnapshotAt,
  // ADR-452 S4：P 层快照身份 + 协议天气键（派生块 basedOn/stale / 先手规则）
  getTruthSnapshotIdentity,
  getProtocolWeatherKey,
  protocolSkillsByPet,
  protocolSkillsByPetBySide,
  // ADR-257 D1：逐只协议携带面（PetData.f12 is_equipped）——「这一只」真值
  protocolCarriedSkillsByPetBySide,
  petAliasCandidatesFor,
  petEvolutionOriginalNames,
  onProtocolTruthUpdated,
  registerEngineInjector,
  registerPoisonProbe,
  registerRoundAssemblerBridge,
  setManualAttribution,
  dumpAllState,
  reorderRoundAction,
  moveActionToRound,
  insertRoundAction,
  getUnmappedEffectsReport,
  unmappedEffectsSummary,
  isTraitId,
  getPanelGaps,
  getPanelSkillsKind,
  // ★ ADR-423 D2：能力矩阵（军师证据门槛/降级结论）
  getProtocolCapability,
  // ★ ADR-444 D4.2：对位实测（攻方→受方→技能）查询
  getProtocolObservedDamageForPair,
  // ★ 2026-12-02：未命中原因审计（side/slot/skill 哪一层拒了；只读诊断）
  auditProtocolObservedDamageForPair,
  // ★ 2026-11-28：奉献层数取协议累计（游戏 ×N 同源），引擎值只作无观测回落。
  getProtocolDevotionsBySide,
  // ★ 2026-12-15：et=29 共鸣施放观测（敌方非愿力强化 ⇒ 愿力格不画；ADR-313 D4）。
  getObservedResonanceMagic,
  // ★ 2026-12-23 命中素材批：回合收束观察者（敌方实际动作回填预测行）。
  subscribeRoundClose,
  // ★ 2026-12-30 RM-TRUTH-003 关联：能力等级账身份匹配（簇名表可能混玩家昵称，
  //   严格字串相等会把「力量增效 ×10 层」静默查成 0 ⇒ 我方推断伤害丢增益）。
  samePetIdentity,
  // ADR-588 §3：先手观测随行带能力等级快照的 speed 层（与伤害观测同源单点）。
  statStageSnapshotByPet,
  WISH_RESONANCE_SKILL_ID,
  type ProtocolSideTruth,
  type ProtocolDamageObs,
  type ProtocolDotObs,
  type ProtocolActionLine,
} from './protocolTruthFeed';
// ADR-569 批2.5：漂移哨兵（生产检测点）——引擎伤害事件/观测行入账 + 结算出账单。
import {
  finalizeBattleDriftSummary,
  recordBattleDriftEngineSnapshot,
  recordBattleDriftObservedRows,
  resetBattleDriftForNewGame,
  setBattleDriftUnmappedProvider,
} from './battleDriftSummary';
// ADR-456 P0：状态结算视图 + 技能附带异常层数（图鉴文案估算；P1 换完整引擎）
import { parseStatusSettlement, type StatusSettlementView } from './statusSettlement';
import { parseSkillStatusDelta, type StatusDelta } from './skillStatusDelta';
// ADR-457：星陨构成 → 技能格视图（引擎 preview v2 行 → 视图字段；纯函数）
import { counterStarfallCellOf, starfallCellOf, type SkillCellStarfall } from './starfallCell';
// ADR-364：号位槽序纯函数（协议 f25 槽值排序——skillSlotComposition 零依赖可单测）
import { sortByProtocolSlots } from './skillSlotComposition';
// ★ ADR-404 G+H：技能条新增格（随机技候选 / 敌方愿力「威胁最高」/ 奉献消费方规则）——
// 主窗适配层按「当前选中的精灵」装配，随镜像 DTO 下发。
import { computeSkillStrip, type SkillStripExtras } from './assistantSkillStrip';
import { remapQuickDamageBySlot } from './quickDamageSlots';
import { commonBuildForEngineIdx, commonStatsForQuickPayload, getEnemyCommonBySlot } from './enemyCommonBuild';
import { chooseActiveName } from './activeTruthMerge';
// ADR-444 D4.4：伤害呈现解析器（实测/估算/历史/亡宠/场下单点）。
import { resolveDamagePresentation } from './damagePresentation';
import { computeBonusSpeed, getTraitSpeedBonuses } from '@web/data/traitSpeedBonusPreview';
// ADR-377 G27-6：愿力冲击 → 引擎伤害预览条目（索引优先 + 名字回落，纯函数可单测）
import { pickWishStrikePreview } from './wishStrikePreview';
// ADR-544 D4：换人竞态下「引擎当前出战宠是否协议当前出战宠」纯函数判据（先验候选不得串宠）。
import { engineActiveMatchesProtoActive } from './enemyActiveIdentity';
// ADR-358：能耗偏差进自审计（展示已用协议真值；偏差本身留痕供离线统计）
import { clearAuditFinding, noteAuditFinding } from './panelSelfAudit';
// ADR-485：修复自验黑匣子（协议观测伤害类修复自动判定：色散 / 运行时号位）
import { fixCheckForSkillName, noteFixTrigger, noteFixVerdict } from './fixVerification';
// ADR-359：面板面 vs 协议面的纯判据（多重集合 / 观测子集）
import { compareObservedSubset, compareSkillFace } from './auditCompare';
// ADR-221 D5：观战判定 ⇒ 撤销带入队注入（播种早于模式判定，只能撤不能防）。
import { clearImportedTeam } from './assistantTeamImport';
// FB-56/57（2026-11-03）：流量采集通道健康度只读投影（零依赖叶子；轮询由 poller 战斗帧驱动）。
// ★ 2026-11-26：推断页视角自动跟随设置（设置页写入；随 DTO 下发浮窗）。
import { readFocusAutoFollow } from '@web/core/overlayFocusAuto';
import { captureChannelHealth } from './assistantCaptureHealth';
import { phoneModeHintNow, phoneModeHintText } from './phoneHotspot';

/**
 * 通道死因的 brief note 文案（两处装配路径共用，L2-011 不复制）。
 *
 * 热点模式（ADR-355 批 2 健康度附注）：零包且向导卡喂过环境快照时，附上可行动的
 * 热点提示（热点未开 / 等手机连 / 无 WAN 网卡）——不替用户猜，提示码由
 * `phoneModeHintCode` 纯函数从环境快照推导。
 */
function captureDeadBriefNote(h: { reason: string; lagSeconds: number }): string {
  const phoneHint = phoneModeHintNow();
  const phoneSuffix = phoneHint ? `；热点模式：${phoneModeHintText(phoneHint)}` : '';
  // ★ 2026-11-26（用户实机「已 2 回合但回合 1 未收束」+ 质疑「密钥失败」解释不成立）：
  // `protocol_drift` 的判据已收紧为「本局**一条**对战消息都未解出」（Rust `capture_health`
  // 按对局边界计数）——所以这句「本局一条都没解出」是实测结论，不再把「密钥失效」当默认归因。
  // 本局解出过对战消息、只是没有新回合/动作的，走 `battle_lag` 分支（停滞），不说协议未识别。
  return h.reason === 'protocol_drift'
    ? '⚠ 协议未识别（帧在流但本局一条对战消息都未解出）——游戏可能已更新，或采集没拿到这条连接的密钥；请更新助手后重开一局'
    : h.reason === 'battle_lag'
      ? `⚠ 战报停滞 ${h.lagSeconds}s（通道在动但没有新回合/动作）——面板内容可能不完整，回合记录会停在最后一拍`
      : `⚠ 流量采集通道未建立（适配器零包）——回合/技能/军师无数据源，请检查采集网卡${phoneSuffix}`;
}
// ADR-264 D1：真相比对金丝雀（只读对拍 truth vs 十本账；不参与渲染）。
import { noteTruthDiffSurfaces, recordTruthDiff } from './truthCompare';
// ADR-221 D2/D5：显示层模式三态机（零依赖叶子；载荷 viewMode / 逃生门 / 观战五闸）。
import {
  applyViewModeOverride,
  getViewMode,
  getViewModeOverride,
  viewModeEvidenceDigest,
  type ViewModeOverrideAction,
} from './assistantViewMode';
import { wishVariantLabel, PROTOCOL_BUILTIN_SKILL_NAMES, protocolSkillNameToEngine, isCounterVariantSkillName } from '../data/protocolBuiltinSkills';
// ADR-172（2026-10-20）：会话五段轨迹（报错快照携带；开发机聚类归因）。
import { DESKTOP_APP_VERSION } from './appVersion';
import {
  resetSessionTrace,
  setSessionTraceMeta,
  recordTraceTurn,
  recordTraceDamage,
  getSessionTrace,
  sessionTraceSummary,
  type TraceDamage,
  type TracePanelSide,
  type TraceSideState,
  type TraceSkillState,
} from './assistantSessionTrace';
import { uploadLedger, type LedgerUploadResult } from './assistantLedgerUpload';
import { buildEvidenceContextJson, collectReportSettings } from './assistantEvidenceContext';
// ADR-369：战前分析留存（开局生成；军师 tab 常驻 + 对局后回看——浮窗经 DTO 读快照）
import { getLatestStarterAnalysis, getStarterAnalysisHistory } from './starterAnalysisStore';

// V53：注册引擎注入器（静态导入门面真函数——feed 动态 import 拿到的门面曾漏转发该导出，
// 注入从未执行；此处模块加载即注册，wasm 未初始化时函数自身抛错由 feed 三态留痕）。
registerEngineInjector((payloadJson: string): string => battleApplyProtocolTruth(payloadJson));
// 2026-10-19：毒层反推探针注入（protocolTruthFeed 不静态 import battleCore——防循环依赖白屏）。
registerPoisonProbe((side, damage) => battlePoisonProbe(side, damage));

// ADR-569 批2.5：漂移哨兵的未映射效果账接线（依赖倒置同上——battleDriftSummary 保持
// 零静态依赖可单测，账本读数由镜像注入）。
setBattleDriftUnmappedProvider(() => getUnmappedEffectsReport());

// ADR-094（2026-10-10）：注册回合状态机桥（同 V53 依赖倒置模式——决策单源 = Rust
// core/protocol-wire round_assembly，经 wasm 五导出；feed 只做执行器。F-72⑦：回合号
// 只由收束事件推进，TurnAdvance 决策已删——poll 入参 hint 仅契约兼容，Rust 侧不消费）。
// wasm 未初始化时门面抛错由 feed 的桥留痕（日志一次，不回退本地实现——双真相源=病灶）。
registerRoundAssemblerBridge({
  action: (side, countsAsAction, counter) => {
    roundAssemblyAction({ side, countsAsAction, counter });
  },
  // ADR-218 D5.1：counter 规则单源（protocol-wire 经 wasm `round_assembly_derive_action`）。
  // 旧 wasm 产物无该导出 / buff 无 canonical kind ⇒ 回退旧文本判据（与 feed 回退一致，
  // 行为不变；wasm 产物重建后自动收敛到单源）。trait 桶恒 isTrait=true（特性行不参与
  // 应对判定，ADR-187 G17——旧 TS 实现缺排除，即 F1 登记的分叉点）。magic 桶在 counter
  // 侧无携带/使用歧义（非 cast 恒 false）直接短路；counts 侧歧义见 deriveCountsAsAction。
  deriveCounter: (describe, kind, skillId) => {
    const fallback = () => describe.includes('应对');
    if (kind === 'magic') return false;
    const canonical = resolveBridgeCanonicalKind(kind, {});
    if (!canonical) return fallback();
    const out = roundAssemblyDeriveAction({
      sideOrDirection: '',
      kind: canonical,
      isTrait: canonical === 'cast' && (kind === 'trait' || isTraitId(skillId)),
      describe,
    });
    return out ? out.counter : fallback();
  },
  // ADR-582 §5：countsAsAction 规则单源（与 deriveCounter 同一 wasm 导出）。两个「字符串
  // 解析不出 canonical kind」边角由 facts 消歧（resolveBridgeCanonicalKind 单点）：damage
  // 行走 skill 桶（meta.damageLine）⇒ damage；阵亡强制换人走 switch 桶（meta.forcedSwitch）
  // ⇒ forced_switch（Rust parse ADR-582 §5 起接受该 derive 桥显式词汇）。旧 wasm 产物不
  // 识别 forced_switch ⇒ 导出报错 ⇒ roundAssemblyDeriveAction 返回 null ⇒ 调用点回退
  // 显式实参（行为不变）。buff / magic（携带使用未分型）⇒ null 同理回退。
  deriveCountsAsAction: (describe, kind, skillId, facts) => {
    const canonical = resolveBridgeCanonicalKind(kind, facts);
    if (!canonical) return null;
    const out = roundAssemblyDeriveAction({
      sideOrDirection: '',
      kind: canonical,
      isTrait: canonical === 'cast' && (kind === 'trait' || isTraitId(skillId)),
      describe,
    });
    return out ? out.countsAsAction : null;
  },
  boundary: (hint) => JSON.parse(roundAssemblyBoundary({ hint })).decisions ?? [],
  poll: (hint) => JSON.parse(roundAssemblyPoll({ hint })).decisions ?? [],
  actedState: () => {
    const s = JSON.parse(roundAssemblyState()) as { actedMy?: boolean; actedEnemy?: boolean };
    return { my: s.actedMy === true, enemy: s.actedEnemy === true };
  },
  reset: () => {
    roundAssemblyReset();
  },
});

/**
 * V42d：本侧**显示名单**（用户口径「首发 12 只都有，浮窗还显示 3 个未知」）——
 * 取协议统一名单（0x3bc 首发优先、恒 6 只、槽序），**不用** 0x132c 局中快照（可能只含部分宠物）。
 * 形态按**名**对齐（跨源下标体系不同，禁按下标取）。
 */
function protocolLineupFor(side: 'my' | 'enemy'): { names: string[]; forms: string[] } {
  return { names: getProtocolLineupNames(side), forms: getProtocolLineupForms(side) };
}

/**
 * RM-UI-030：宠的协议形态名（名单形态按身份匹配；唯一命中才返回，不猜）。
 *
 * 多形态家族（如乌拉塔 极昼/极夜）按名字串查头像会落进索引字典序 tie-break 选错形态；
 * 协议形态名随速度点/推断页 DTO 透传，渲染端走 `petHeadUrlByPetNameForm(物种名, 形态名)`。
 * 名单同侧重名（同名多形态）时身份命中不唯一 ⇒ 返回空串，由消费端回落既有名字链。
 */
function protocolFormForPetName(side: 'my' | 'enemy', petName: string): string {
  const names = getProtocolLineupNames(side);
  const forms = getProtocolLineupForms(side);
  let hit = -1;
  for (let i = 0; i < names.length && i < forms.length; i += 1) {
    if (names[i] && samePetIdentity(names[i], petName)) {
      if (hit >= 0) return '';
      hit = i;
    }
  }
  return hit >= 0 ? forms[hit] ?? '' : '';
}

/** 名字归一（去空白/形态括号后缀；引擎名 ↔ 协议名单名互校用）。 */
function bareName(n: string): string {
  return n.replace(/[（(].*?[)）]$/, '').replace(/\s+/g, '').trim();
}

/** 名字匹配（与 lineupNameFor 同口径的「互为包含」；并发编辑补的调用点用）。 */
function nameMatches(a: string, b: string): boolean {
  const ka = bareName(a);
  const kb = bareName(b);
  return !!ka && !!kb && (ka === kb || ka.includes(kb) || kb.includes(ka));
}

/**
 * ★ ADR-404 G+H：技能条新增格（随机技候选 / 敌方愿力威胁）针对的「当前选中精灵」的引擎下标。
 *
 * - 推断页钉选了场下槽（`pin` = 1..6，`stripFocusPins` 回流）⇒ 槽表反查引擎下标（与号位板同一映射；
 *   查不到回落同名槽，不猜别的精灵）；
 * - 否则 = 出战位：**协议出战名优先**（引擎 `current_idx` 在播种先验 / 换人帧可能滞后，见
 *   `enemyBeliefForDisplay` 同款处理），查不到才用 `current_idx`；
 * - 无精灵可指 ⇒ -1（适配层不产出随机格 / 威胁格，界面不留假格）。
 *
 * 返回值同时说明「实际按谁算」：`pinned` = 用了钉选槽（回显给浮窗做一致性校验）；钉选槽在引擎里
 * 查不到而回落出战位时 `pinned=false`——浮窗据此判断这份附加数据属于哪只精灵，绝不拿别的精灵的数顶上。
 */
function stripFocusOf(
  snap: BattleSnapshot,
  sideKey: 'my' | 'enemy',
  pin: number | null,
): { idx: number; pinned: boolean } {
  const homeIdx = typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
  const side = snap.sides[sideKey === 'my' ? homeIdx : 1 - homeIdx];
  const pets = side?.pets ?? [];
  // ADR-454 后续（2026-12-03 实机「黑猫死了技能条还是彗星」）：钉选槽**已阵亡**时不得
  // 继续按它出技能条/预估——协议阵亡名单与引擎 fainted 任一命中即视为死槽。
  const deadPet = (p: { name?: string; fainted?: boolean } | undefined): boolean =>
    !!p && (p.fainted === true || (!!p.name && isProtocolPetDead(sideKey, p.name)));
  if (pin != null) {
    const truth = getProtocolSideTruth(sideKey);
    const rosterName = getProtocolLineupNames(sideKey)[pin - 1] ?? '';
    // ★ 2026-11-28 热修（用户「还是满屏横线」）：**钉选映射必须自证**。
    // 旧实现直接把 `slotMap[pin-1]` 当引擎下标；槽表缺失/旋转时它会指到另一只精灵，
    // 选中对预估于是按错宠算 ⇒ 板行 skillId 对不上 ⇒ 整面退回旧链路（对侧全空）。
    // 现判据：映射出的引擎宠必须与名单该槽名字有交集，否则不信映射。
    const mapped = getEngineSlotMap()[sideKey]?.[pin - 1];
    const mappedIdx = typeof mapped === 'number' && mapped >= 0 ? mapped : pin - 1;
    const mappedOk =
      mappedIdx >= 0
      && !!pets[mappedIdx]
      && !deadPet(pets[mappedIdx])
      && (!rosterName || nameMatches(pets[mappedIdx].name, rosterName));
    // 钉选槽 == 协议出战槽：出战名是更硬的锚（换人后引擎下标可能滞后一拍）。
    if (truth && truth.activeSlot === pin - 1 && truth.activeName) {
      const byName = pets.findIndex(
        (p) => typeof p?.name === 'string' && nameMatches(p.name, truth.activeName),
      );
      if (byName >= 0 && !deadPet(pets[byName])) return { idx: byName, pinned: true };
    }
    if (mappedOk) return { idx: mappedIdx, pinned: true };
    if (rosterName) {
      // 映射不可信 ⇒ 按名单名在引擎面里找同名（槽表之外的最后一道可信锚）。
      const byRoster = pets.findIndex(
        (p) => typeof p?.name === 'string' && nameMatches(p.name, rosterName) && !deadPet(p),
      );
      if (byRoster >= 0) return { idx: byRoster, pinned: true };
    }
    if (mappedIdx >= 0 && pets[mappedIdx] && !deadPet(pets[mappedIdx])) {
      return { idx: mappedIdx, pinned: true };
    }
  }
  const protoActive = getProtocolSideTruth(sideKey)?.activeName ?? '';
  if (protoActive) {
    const idx = pets.findIndex((p) => typeof p?.name === 'string' && nameMatches(p.name, protoActive));
    if (idx >= 0 && !deadPet(pets[idx])) return { idx, pinned: false };
  }
  const cur = side?.current_idx;
  if (typeof cur === 'number' && pets[cur] && !deadPet(pets[cur])) {
    return { idx: cur, pinned: false };
  }
  // 无存活可指（出战空/钉选死槽）⇒ 显式 -1，界面不拿死宠的技能面顶上。
  return { idx: -1, pinned: false };
}

/**
 * ★ ADR-423 P0.5：薄预估（**只读展示**，不依赖引擎会话/号位板/图鉴全量）。
 *
 * 触发场景：引擎 preview 因「占位宠 / 敌方技能未揭示 / 号位板缺 / 图鉴缺条」而空白时，
 * 面板仍可按「已知六维 + 协议能力等级 + 技能威力/系别」给出**带假设标注**的估算。
 *
 * 纪律：①公式在 Rust 单点（`damage_core::calculate_damage`，`battle_quick_damage`）；
 * ②本结果**禁止**回灌引擎 / 军师 / 合法动作（假设不进决策链，L1-019）；③`assumptions`
 * 原样随 DTO 下发，呈现层必须展示「估算」标记。
 */
export interface QuickDamageRow {
  damage: number;
  totalDamage: number;
  hpPercent: number;
  assumptions: string[];
}
export interface QuickDamageSlot {
  /** 号位板技能（skillId → 估算）。 */
  byId: Record<string, QuickDamageRow>;
  /** 使用率/候选技能（规范名 → 估算；板行不含的面）。 */
  byName: Record<string, QuickDamageRow>;
}
export type QuickDamageMap = {
  my: Record<string, QuickDamageSlot>;
  enemy: Record<string, QuickDamageSlot>;
};

function protocolStageOf(side: 'my' | 'enemy', petName: string, stat: string): number {
  const list = getProtocolTruth()?.statStages?.[side] ?? [];
  const key = normalizeNameForLookup(petName);
  if (!key) return 0;
  let sum = 0;
  for (const e of list) {
    if (!e || e.stat !== stat) continue;
    // ★ 2026-12-30（用户实测「我方力量增效推断伤害没增益」定因）：等级账键名来自
    // clusterToName——我方 creature 快照帧的 `name` 字段是**玩家昵称**（petName 缺席时
    // 回填进簇名表），而引擎宠名是物种名 ⇒ 旧严格字串相等恒 miss ⇒ 攻击等级静默查 0，
    // 薄预估丢增益（敌方侧因 statStageSnapshotByPet 走 samePetIdentity 而幸存）。
    // 匹配升级 = 精确相等 OR 身份匹配（别名/昵称/物种名收敛），与敌方快照同口径。
    if (normalizeNameForLookup(e.pet) === key || samePetIdentity(e.pet, petName)) sum += e.value;
  }
  return sum;
}

/**
 * RM-TRUTH-003 关联：薄预估假设行显式列出已计的能力等级（用户可核对「力量增效有没有算进去」）。
 * 零层不出行（假设区只留既有两条）。
 */
const stageAssumptionLines = (
  atk: { attack: number; magic_attack: number },
  def: { defense: number; magic_defense: number },
): string[] => {
  const fmt = (v: number): string => (v > 0 ? `+${v}` : `${v}`);
  const out: string[] = [];
  if (atk.attack !== 0) out.push(`已计攻方物攻 ${fmt(atk.attack)} 层`);
  if (atk.magic_attack !== 0) out.push(`已计攻方魔攻 ${fmt(atk.magic_attack)} 层`);
  if (def.defense !== 0) out.push(`已计守方物防 ${fmt(def.defense)} 层`);
  if (def.magic_defense !== 0) out.push(`已计守方魔防 ${fmt(def.magic_defense)} 层`);
  return out;
};

/**
 * RM-TRUTH-003 关联（2026-12-30）：damageCore wasm 一次性懒初始化。
 *
 * 薄预估的特性威力查询走 `queryTraitPower`（`@web/wasm/damageCore`）：其 wasmReady 由
 * damageCore 自己的 `initWasm()` 置位（与 battleCore 共用同一 wasm 实例，loader 别名归一；
 * desktop-app 启动链只调过 `initBattleWasm`，不会置位 damageCore 的 wasmReady）。
 * 首拍可能缺特性乘区（初始化未完成 ⇒ queryTraitPower 返回 null ⇒ 该拍不喂 final_modifier，
 * 假设行保持「未计特性与天气」），初始化后随面板刷新自然带上（cache key 含 traitReady）。
 */
let damageWasmInitStarted = false;
function ensureDamageWasmInit(): void {
  if (damageWasmInitStarted) return;
  damageWasmInitStarted = true;
  void (async () => {
    try {
      await initDamageWasm();
    } catch (e) {
      diagLog(
        'panel',
        `[薄预估] damageCore wasm 初始化失败（特性威力乘区不启用）：${e instanceof Error ? e.message : String(e)}`,
      );
    }
  })();
}

/**
 * RM-TRUTH-003 关联：薄预估攻/守方形态解析（特性威力乘区需要特性注册名与守方形态上下文）。
 * 口径与 usageFacesForDto 同一条身份链：① confId（结构键）→ ② 名|协议形态 → ③ 物种主形态；
 * 解析不到返回 null ⇒ 调用方不喂 final_modifier（不猜，L1-019）。
 */
function quickFormForPet(
  side: 'my' | 'enemy',
  idx: number,
  name: string | undefined,
): PetFormEntry | null {
  if (!name || !usageFormByKey || !usageFormByPet) return null;
  const forms = getProtocolLineupForms(side);
  const formName = idx >= 0 ? forms[idx] ?? '' : '';
  const species = resolveSpeciesName(name);
  const conf =
    (idx >= 0 ? getProtocolConfForSlot(side, idx) : null) ??
    getConfIdForPetName(name) ??
    (species !== name ? getConfIdForPetName(species) : null);
  const byConf = conf != null ? usageFormByConf?.get(conf) ?? null : null;
  return (
    byConf ??
    usageFormByKey.get(`${bareName(name)}|${bareName(formName)}`) ??
    usageFormByPet.get(bareName(name)) ??
    (species !== name
      ? usageFormByKey.get(`${bareName(species)}|${bareName(formName)}`) ??
        usageFormByPet.get(bareName(species))
      : null) ??
    null
  );
}

/**
 * RM-TRUTH-003 关联：薄预估特性威力查询（攻击技行专用、每行一次）。
 * - 仅 `determinate === true` 才返回 powerPercent（小数比例，1.0 = +100%；引擎单点 L1-018）；
 * - determinate=false / 查询失败 / 无特性 / 攻方特性或守方形态未解析 ⇒ 返回 null（不喂，L1-019）；
 * - 守方形态用于 `enemyHasLeaderForm` 上下文；未解析时跳过不喂（不猜）。
 */
function quickTraitPower(
  attackerForm: PetFormEntry | null,
  defenderForm: PetFormEntry | null,
  skillName: string | undefined,
  skillType: string | undefined,
  selfTypes: string[],
  carriedSkillTypes: string[],
): { traitName: string; powerPercent: number } | null {
  const traitName = attackerForm?.trait?.name;
  const nm = (skillName ?? '').trim();
  const tp = (skillType ?? '').trim();
  if (!traitName || !defenderForm || !nm || !tp) return null;
  const query: TraitPowerQuery = {
    traitName,
    skillName: nm,
    skillType: tp,
    skillIsAttack: true,
    selfTypes,
    ...(carriedSkillTypes.length > 0 ? { selfCarriedSkillTypes: carriedSkillTypes } : {}),
    enemyHasLeaderForm: defenderForm.formType === 'leader',
  };
  const res = queryTraitPower(query);
  if (!res || res.determinate !== true) return null;
  return { traitName, powerPercent: res.powerPercent };
}

/** 特性乘区假设行（有/无都必须可见：没喂时仍保留「未计特性与天气」原行）。 */
function quickTraitAssumption(feed: { traitName: string; powerPercent: number }): string {
  return `已计特性威力 +${Math.round(feed.powerPercent * 100)}%（${feed.traitName}）`;
}

/**
 * 薄预估的段数：图鉴 `maxHits` 是唯一来源（号位板行不带段数）。
 *
 * - 命中（id 或规范名任一）且 `maxHits > 1` ⇒ 按上限段数估算，并**标为假设**
 *   （实际段数可能更少，如连击类 1..N）；
 * - 图鉴缺行 / maxHits ≤1 / 数据未就绪 ⇒ 单段 + 由 Rust 侧追加「段数未知」假设。
 * 禁止在这里拍一个「看起来合理」的段数（L1-019）。
 */
/**
 * ADR-456 P0：协议状态账 → 结算预览的显式层数入参。
 *
 * 口径：只取**当前出战宠**的条目；该宠在 statusBoard 有任何条目 ⇒ 五项全量下发
 *（含 0，协议说清 0 就覆盖引擎陈旧层）；一条都没有（尚未观测）⇒ undefined，
 * 让引擎按自身账回落。毒印与中毒按标签区分：含「印记」只算毒印。
 */
function protocolStatusStacksForSide(side: 'my' | 'enemy'): string | undefined {
  const tr = getProtocolTruth();
  const active = side === 'my' ? tr.my?.activeName : tr.enemy?.activeName;
  const rows = tr.statusBoard?.[side] ?? [];
  const activeKey = active ? normalizeNameForLookup(active) : '';
  const own = activeKey ? rows.filter((e) => normalizeNameForLookup(e.pet) === activeKey) : rows;
  if (own.length === 0) return undefined;
  // 只认状态条的**精确标签**：效果/印记族里可能有「毒中毒」(#20171971) 这类
  // 名称含「中毒」但并非中毒状态的条目；用 includes 会把它误算成毒层（2026-12-04 实机）。
  const sumExact = (label: string): number =>
    own.reduce(
      (n, e) => n + ((e.label ?? '') === label ? Math.max(0, Math.round(e.stacks ?? 0)) : 0),
      0,
    );
  return JSON.stringify({
    poisonMark: sumExact('中毒印记'),
    poison: sumExact('中毒'),
    burn: sumExact('灼烧'),
    parasite: sumExact('寄生'),
    freeze: sumExact('冻结'),
  });
}

/**
 * ADR-457：协议状态板 → 受击方「星陨印记」层数。
 *
 * 引擎 marks 可能未同步协议印记（与 DoT 同理）⇒ 预览吃协议真值覆盖。
 * `null` = 尚未观测（让引擎账回落）；数字 = 明确层数（0 也是明确 0，不是未知）。
 */
function protocolStarfallLayersForSide(side: 'my' | 'enemy'): number | null {
  const tr = getProtocolTruth();
  const active = side === 'my' ? tr.my?.activeName : tr.enemy?.activeName;
  const rows = tr.statusBoard?.[side] ?? [];
  if (!active || rows.length === 0) return null;
  const activeKey = normalizeNameForLookup(active);
  const own = rows.filter((e) => normalizeNameForLookup(e.pet) === activeKey);
  if (own.length === 0) return null;
  return own.reduce(
    (n, e) => n + ((e.label ?? '') === '星陨印记' ? Math.max(0, Math.round(e.stacks ?? 0)) : 0),
    0,
  );
}

function quickHits(
  skillId: string | number | undefined,
  name?: string,
): { hits: number; assumed: boolean } {
  const id = Number(skillId);
  const entry =
    (Number.isFinite(id) && id > 0 ? usageSkillMap?.get(id) : undefined) ??
    (name ? usageSkillByName?.get(name) ?? usageSkillByName?.get(canonSkillName(name)) : undefined);
  const mh = entry?.maxHits ?? null;
  if (typeof mh === 'number' && mh > 1) return { hits: Math.min(10, mh), assumed: true };
  return { hits: 1, assumed: false };
}

/** 薄预估摘要只在变化时留痕（对比字符串；供实机日志机判 QUICK-EST）。 */
let quickDamageLogKey = '';
/**
 * ★ 2026-12-02（用户「非场上精灵伤害算得有点慢」）：薄预估结果缓存。
 *
 * 同一快照对象存活期间 DTO 可能被重建多次（协议帧/诊断/推送节流），而薄预估的输入
 * （回合、选中对、两只宠的状态/六维/等级、两侧号位板）都没变 ⇒ 旧实现每次重建都把
 * 每只宠的 4~18 条技能逐条调一遍 wasm。键取「输入指纹」，命中直接复用（只读消费方
 * 不修改返回值；`remapQuickDamageBySlot` 会另建对象）。
 */
/**
 * 2026-12-02：由**单条**缓存改为有界多键（8 条）。
 * 实机同回合内也每 2–3s 一次 miss：焦点/板行/能力等级可能在两个上下文间交替，
 * 单条缓存会被互相顶掉（100% miss）。多键让"最近用过的几个上下文"都能命中；
 * 键仍是内容指纹，命中语义不变。
 */
const QUICK_DAMAGE_CACHE_MAX = 8;
const quickDamageCache = new Map<string, QuickDamageMap | null>();
/** 2026-12-02：上一次 miss 的逐项指纹（定位「哪一项输入每拍在变」；不参与缓存判定）。 */
let quickDamagePrevParts: Array<[string, string]> | null = null;
const QUICK_KEY_LABELS = [
  'turn',
  'focus.my',
  'focus.enemy',
  'myPet',
  'enemyPet',
  'myStages',
  'enemyStages',
  'myCommon',
  'enemyCommon',
  'myBoard',
  'enemyBoard',
  'traitReady',
] as const;
function quickKeyHash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
function quickDamageKeyParts(
  snap: BattleSnapshot,
  focus: { my: { idx: number }; enemy: { idx: number } },
  homeIdx: number,
): { key: string; parts: Array<[string, string]> } {
  const slim = (p: BattleSnapshot['sides'][number]['pets'][number] | undefined): unknown =>
    p
      ? [p.name, p.hp, p.max_hp, p.battleLevel, p.level, p.fainted, p.stats, p.types]
      : null;
  const myPet = snap.sides[homeIdx]?.pets?.[focus.my.idx];
  const enPet = snap.sides[1 - homeIdx]?.pets?.[focus.enemy.idx];
  // 能力等级 / 敌方常见配装六维也会改变估算结果，但不一定换 turn ⇒ 一并入键
  // （否则同一回合内的增益变化会读到上一拍的旧数字）。
  const stages = (side: 'my' | 'enemy', name: string | undefined): unknown =>
    name
      ? ['物攻', '魔攻', '物防', '魔防'].map((k) => protocolStageOf(side, name, k))
      : null;
  const values: unknown[] = [
    snap.turn ?? null,
    focus.my.idx,
    focus.enemy.idx,
    slim(myPet),
    slim(enPet),
    stages('my', myPet?.name),
    stages('enemy', enPet?.name),
    focus.my.idx >= 0 ? commonBuildForEngineIdx('enemy', focus.my.idx, getEngineSlotMap().enemy)?.stats ?? null : null,
    focus.enemy.idx >= 0 ? commonBuildForEngineIdx('enemy', focus.enemy.idx, getEngineSlotMap().enemy)?.stats ?? null : null,
    focus.my.idx >= 0 ? battleSkillBoard('my', focus.my.idx) : null,
    focus.enemy.idx >= 0 ? battleSkillBoard('enemy', focus.enemy.idx) : null,
    // RM-TRUTH-003 关联：特性前缀（图鉴形态表 + damageCore wasm）就绪状态入键，
    // 就绪翻转 ⇒ 重算，避免首拍（未就绪）结果被缓存钉死。
    `${usageFormByKey ? 1 : 0}:${isDamageWasmReady() ? 1 : 0}`,
  ];
  const parts = values.map(
    (v, i) => [QUICK_KEY_LABELS[i], JSON.stringify(v)] as [string, string],
  );
  return { key: JSON.stringify(values), parts };
}

function buildQuickDamage(
  snap: BattleSnapshot,
  focus: { my: { idx: number }; enemy: { idx: number } },
): QuickDamageMap | null {
  if (!derivationsAllowed()) return null;
  // 特性威力查询依赖 damageCore wasm（首拍可能未就绪 ⇒ 该拍不喂，初始化后随刷新补上）。
  ensureDamageWasmInit();
  const homeIdx = typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
  const __tKeyStart = mirrorNowMs();
  const { key: __cacheKey, parts: __keyParts } = quickDamageKeyParts(snap, focus, homeIdx);
  const __tKeyEnd = mirrorNowMs();
  const cached = quickDamageCache.get(__cacheKey);
  if (cached !== undefined) {
    // LRU：命中即挪到队尾（Map 保持插入序）。
    quickDamageCache.delete(__cacheKey);
    quickDamageCache.set(__cacheKey, cached);
    return cached;
  }
  // 2026-12-02：miss 时记录「哪一项输入变了」——2s 全枚举只在 miss 时发生，
  // 先证明是哪个键输入每拍在变（turn/focus/stats/stages/board），再谈优化。
  const __changed = quickDamagePrevParts
    ? __keyParts
        .filter(([label, v]) => (quickDamagePrevParts!.find(([l]) => l === label)?.[1] ?? '') !== v)
        .map(([label]) => label)
    : null;
  const engineSide = (side: 'my' | 'enemy'): number => (side === 'my' ? homeIdx : 1 - homeIdx);
  const out: QuickDamageMap = { my: {}, enemy: {} };
  const enemySlotMap = getEngineSlotMap().enemy;
  /** 跳过原因计数（实机「满屏横线」时一行日志就能定位是哪个前提缺）。 */
  const skipped: Record<string, number> = {};
  const skip = (k: string): void => {
    skipped[k] = (skipped[k] ?? 0) + 1;
  };
  /** 2026-12-04 实机（我方 0 板 0 率）：板源缺失时回退协议携带面；失败原因留痕。 */
  let boardFallback = 0;
  let quickOk = 0;
  let quickFail = 0;
  const quickFailSamples: string[] = [];
  for (const side of ['my', 'enemy'] as const) {
    const other: 'my' | 'enemy' = side === 'my' ? 'enemy' : 'my';
    const attackerIdx = focus[side].idx;
    const defenderIdx = focus[other].idx;
    if (attackerIdx < 0 || defenderIdx < 0) {
      skip('no_focus');
      continue;
    }
    const attacker = snap.sides[engineSide(side)]?.pets?.[attackerIdx];
    const defender = snap.sides[engineSide(other)]?.pets?.[defenderIdx];
    if (!attacker || !defender) {
      skip('missing_pet');
      continue;
    }
    if (attacker.fainted || defender.fainted) {
      skip('fainted');
      continue;
    }
    /**
     * ★ 2026-12-01（ADR-441 / F2）：敌方六维优先用**常见配装**重算值（base + 个体 + 性格，
     * `matchEnemyConfigs` 产物）。攻守两侧都换——用满个体/中性性格算「我方打敌方」会系统性
     * 低估/高估。只进估算载荷（`battle_quick_damage`），不写回引擎真值态（CORR-BATTLE-052④）。
     * ★ 2026-12-12（实机回归修复）：常见配装六维是 camelCase（`magicAttack`），载荷契约
     * 是 snake_case ⇒ 必须经 `commonStatsForQuickPayload` 归一，否则每条估算都
     * `bad_json: missing field 'magic_attack'`（12-02 起板行/率行整局全灭的直接根因）。
     */
    const commonAttacker =
      side === 'enemy' ? commonBuildForEngineIdx('enemy', attackerIdx, enemySlotMap) : undefined;
    const commonDefender =
      other === 'enemy' ? commonBuildForEngineIdx('enemy', defenderIdx, enemySlotMap) : undefined;
    const attackerStats = commonAttacker?.stats
      ? commonStatsForQuickPayload(commonAttacker.stats)
      : attacker.stats;
    const defenderStats = commonDefender?.stats
      ? commonStatsForQuickPayload(commonDefender.stats)
      : defender.stats;
    const configNote = commonAttacker || commonDefender
      ? '估算：敌方配置=常见配装（性格/个体）'
      : '估算：配置按当前已知值（敌方性格/个体未定）';
    /**
     * ★ 占位宠（`未知精灵N`，120HP/空技能面）**禁止**出估算——引擎给空面兜「撞击」，
     * 按它算出的数字是假真值（L1-019「错数字比没数字更贵」）。占位只说明「这只还没识别」，
     * 呈现层照旧显示「—」与识别缺口，不出数。
     */
    const isPlaceholder = (n: string | undefined): boolean => !!n && n.startsWith('未知精灵');
    if (isPlaceholder(attacker.name) || isPlaceholder(defender.name)) {
      skip('placeholder');
      continue;
    }
    if (!attackerStats || !defenderStats) {
      skip('no_stats');
      continue;
    }
    const boardRaw = battleSkillBoard(side, attackerIdx);
    let rows: Array<Record<string, unknown>> = [];
    if (!boardRaw) {
      // 2026-12-04 实机（我方整局 0 板）：引擎号位板缺席时，退回**协议携带面**
      // （ADR-257/452：逐只 f12 携带面是真值）——估算仍按「已知六维 + 技能威力/系别」，
      // 并保留 assumptions「估算」。仍然全空才 skip(no_board)。
      boardFallback += 1;
      const faces = protocolCarriedSkillsByPetBySide()[side] ?? {};
      let face = faces[attacker.name];
      if (!face) {
        const hit = Object.keys(faces).find((n) => nameMatches(n, attacker.name));
        if (hit) face = faces[hit];
      }
      if (!face || face.length === 0) {
        skip('no_board');
        continue;
      }
      rows = face.map((s) => {
        const meta = getProtocolSkillMeta(s.id);
        return {
          skillId: s.id,
          name: s.name,
          power: s.power,
          type: s.type,
          category: meta?.category ?? '',
        };
      });
    } else {
      try {
        const parsed = JSON.parse(boardRaw) as { skills?: unknown };
        rows = Array.isArray(parsed.skills) ? (parsed.skills as Array<Record<string, unknown>>) : [];
      } catch {
        skip('board_json');
        continue;
      }
    }
    if (rows.length === 0) {
      skip('board_empty');
      continue;
    }
    const perSlot: QuickDamageSlot = { byId: {}, byName: {} };
    // RM-TRUTH-003 关联：攻守形态按身份链解析（解析不到 ⇒ 不喂 final_modifier，不猜）。
    const attackerForm = quickFormForPet(side, attackerIdx, attacker.name);
    const defenderForm = quickFormForPet(other, defenderIdx, defender.name);
    const carriedTypes = rows
      .map((r) => (typeof r.type === 'string' ? r.type.trim() : ''))
      .filter((t) => !!t);
    const attackerSelfTypes = attacker.types ?? [];
    /** 攻击技行特性查询（每行一次；determinate 才出结果）。 */
    const feedTrait = (name: string | undefined, type: string | undefined) =>
      quickTraitPower(attackerForm, defenderForm, name, type, attackerSelfTypes, carriedTypes);
    for (const row of rows) {
      const skillId = String(row.skillId ?? '');
      const category = String(row.category ?? '');
      if (!skillId || (category !== 'physical' && category !== 'magical')) continue;
      const effectivePower = typeof row.effectivePower === 'number' ? row.effectivePower : 0;
      const basePower = typeof row.power === 'number' ? row.power : 0;
      const power = effectivePower > 0 ? effectivePower : basePower;
      if (power <= 0) continue;
      const element = typeof row.type === 'string' && row.type ? row.type : undefined;
      const rowName = typeof row.name === 'string' ? row.name : undefined;
      const h = quickHits(skillId, rowName);
      const atkStages = {
        attack: protocolStageOf(side, attacker.name, '物攻'),
        magic_attack: protocolStageOf(side, attacker.name, '魔攻'),
      };
      const defStages = {
        defense: protocolStageOf(other, defender.name, '物防'),
        magic_defense: protocolStageOf(other, defender.name, '魔防'),
      };
      const traitFeed = feedTrait(rowName, element);
      const payload = {
        attacker: { ...attackerStats, types: attacker.types ?? [] },
        defender: { ...defenderStats, types: defender.types ?? [] },
        skill: { power, category, ...(element ? { element } : {}), hits: h.hits },
        attacker_level: attacker.battleLevel ?? attacker.level ?? 60,
        // RM-TRUTH-003 关联：特性威力%（小数比例）与伤害线性同乘 ⇒ final_modifier = 1 + powerPercent
        // （仅 determinate 时喂；未喂时字段缺省，不猜）。
        ...(traitFeed ? { final_modifier: 1 + traitFeed.powerPercent } : {}),
        // 统一口径：用 spec 六维（pet.stats）+ **协议能力等级**重建，双方对称；
        // 引擎 stats_effective 含仿真增量，用它会把引擎漂移混进估算。
        attacker_stages: { ...atkStages, defense: 0, magic_defense: 0 },
        defender_stages: { attack: 0, magic_attack: 0, ...defStages },
        assumptions: [
          configNote,
          traitFeed ? quickTraitAssumption(traitFeed) : '未计特性与天气',
          ...stageAssumptionLines(atkStages, defStages),
          ...(h.assumed ? [`连击按图鉴上限 ${h.hits} 段（实际可能更少）`] : []),
        ],
      };
      const res = battleQuickDamage(JSON.stringify(payload));
      if (!res?.ok || typeof res.total_damage !== 'number') {
        quickFail += 1;
        if (quickFailSamples.length < 2) {
          const why = typeof res?.reason === 'string' && res.reason ? res.reason : 'no_result';
          quickFailSamples.push(`${skillId}:${why}`);
        }
        continue;
      }
      quickOk += 1;
      const total = res.total_damage;
      perSlot.byId[skillId] = {
        damage: typeof res.damage === 'number' ? res.damage : total,
        totalDamage: total,
        hpPercent: typeof res.hp_percent === 'number' ? res.hp_percent : 0,
        assumptions: Array.isArray(res.assumptions) ? res.assumptions : [],
      };
    }
    /**
     * ★ 用户「敌方有使用率技能为什么不算」：板行只覆盖**协议携带面**；使用率面（本服统计 /
     * BWIKI）在协议揭示前是唯一可用的技能面。这里对选中宠的使用率候选逐条估算（**标估算**），
     * 让候选格也有数字；只读展示，不进决策链。
     */
    // ★ 2026-12-02（用户实机「我方已配置阵容，为什么还出现天洪」）：我方有带入技能面 =
    // 用户配置的完整技能面，使用率候选一律不算（浮窗格同口径已关）——候选不属于本局，
    // 再算数字只会让「没带的技能」看起来可用。敌方未知，候选估算保留。
    const hasImportedFace = side === 'my' && (importedSkillsByPet[attacker.name]?.length ?? 0) > 0;
    try {
      const usage = hasImportedFace ? [] : (usageFacesForDto().usage?.[side]?.[attacker.name] ?? []);
      for (const face of usage.slice(0, 6)) {
        const nm = canonSkillName(face?.name ?? '');
        const power = typeof face?.power === 'number' ? face.power : 0;
        const category = String(face?.category ?? '');
        if (!nm || power <= 0 || (category !== 'physical' && category !== 'magical')) continue;
        const h = quickHits(undefined, face?.name ?? nm);
        const usageAtkStages = {
          attack: protocolStageOf(side, attacker.name, '物攻'),
          magic_attack: protocolStageOf(side, attacker.name, '魔攻'),
        };
        const usageDefStages = {
          defense: protocolStageOf(other, defender.name, '物防'),
          magic_defense: protocolStageOf(other, defender.name, '魔防'),
        };
        const traitFeed = feedTrait(face?.name ?? nm, face?.type);
        const payload = {
          attacker: { ...attackerStats, types: attacker.types ?? [] },
          defender: { ...defenderStats, types: defender.types ?? [] },
          skill: {
            power,
            category,
            ...(face?.type ? { element: face.type } : {}),
            hits: h.hits,
          },
          attacker_level: attacker.battleLevel ?? attacker.level ?? 60,
          ...(traitFeed ? { final_modifier: 1 + traitFeed.powerPercent } : {}),
          attacker_stages: { ...usageAtkStages, defense: 0, magic_defense: 0 },
          defender_stages: { attack: 0, magic_attack: 0, ...usageDefStages },
          assumptions: [
            '估算：技能面来自使用率（未观测携带）',
            traitFeed ? quickTraitAssumption(traitFeed) : '未计特性与天气',
            ...stageAssumptionLines(usageAtkStages, usageDefStages),
            ...(h.assumed ? [`连击按图鉴上限 ${h.hits} 段（实际可能更少）`] : []),
          ],
        };
        const res = battleQuickDamage(JSON.stringify(payload));
        if (!res?.ok || typeof res.total_damage !== 'number') {
          quickFail += 1;
          if (quickFailSamples.length < 2) {
            const why = typeof res?.reason === 'string' && res.reason ? res.reason : 'no_result';
            quickFailSamples.push(`usage:${nm}:${why}`);
          }
          continue;
        }
        quickOk += 1;
        perSlot.byName[nm] = {
          damage: typeof res.damage === 'number' ? res.damage : res.total_damage,
          totalDamage: res.total_damage,
          hpPercent: typeof res.hp_percent === 'number' ? res.hp_percent : 0,
          assumptions: Array.isArray(res.assumptions) ? res.assumptions : [],
        };
      }
    } catch {
      /* 使用率面不可用 ⇒ 不出估算（不猜） */
    }
    /**
     * ★ 2026-12-01（ADR-441 / F2）：常见配装技能面逐条估算——使用率面缺席（BWIKI 无样本/
     * L1 队伍模板才有）时，用 `matchEnemyConfigs` 的技能名补候选格数字。只读、标「估算」，
     * 不写引擎真值态（CORR-BATTLE-052④）。按名去重，已由板行/使用率算过的不重复。
     */
    if (commonAttacker && commonAttacker.skills.length > 0) {
      const boardNameKeys = new Set(
        Object.keys(perSlot.byId).map((k) => canonSkillName(k)).filter(Boolean),
      );
      for (const face of commonAttacker.skills.slice(0, 8)) {
        const nm = canonSkillName(face.name);
        const category = String(face.category ?? '');
        if (!nm || face.power <= 0 || (category !== 'physical' && category !== 'magical')) continue;
        if (perSlot.byName[nm] || boardNameKeys.has(nm)) continue;
        const h = quickHits(undefined, face.name);
        const commonAtkStages = {
          attack: protocolStageOf(side, attacker.name, '物攻'),
          magic_attack: protocolStageOf(side, attacker.name, '魔攻'),
        };
        const commonDefStages = {
          defense: protocolStageOf(other, defender.name, '物防'),
          magic_defense: protocolStageOf(other, defender.name, '魔防'),
        };
        const traitFeed = feedTrait(face.name, face.type);
        const payload = {
          attacker: { ...attackerStats, types: attacker.types ?? [] },
          defender: { ...defenderStats, types: defender.types ?? [] },
          skill: {
            power: face.power,
            category,
            ...(face.type ? { element: face.type } : {}),
            hits: h.hits,
          },
          attacker_level: attacker.battleLevel ?? attacker.level ?? 60,
          ...(traitFeed ? { final_modifier: 1 + traitFeed.powerPercent } : {}),
          attacker_stages: { ...commonAtkStages, defense: 0, magic_defense: 0 },
          defender_stages: { attack: 0, magic_attack: 0, ...commonDefStages },
          assumptions: [
            '估算：技能面来自常见配装（未观测携带）',
            traitFeed ? quickTraitAssumption(traitFeed) : '未计特性与天气',
            ...stageAssumptionLines(commonAtkStages, commonDefStages),
            ...(h.assumed ? [`连击按图鉴上限 ${h.hits} 段（实际可能更少）`] : []),
          ],
        };
        const res = battleQuickDamage(JSON.stringify(payload));
        if (!res?.ok || typeof res.total_damage !== 'number') {
          quickFail += 1;
          if (quickFailSamples.length < 2) {
            const why = typeof res?.reason === 'string' && res.reason ? res.reason : 'no_result';
            quickFailSamples.push(`usage:${nm}:${why}`);
          }
          continue;
        }
        quickOk += 1;
        perSlot.byName[nm] = {
          damage: typeof res.damage === 'number' ? res.damage : res.total_damage,
          totalDamage: res.total_damage,
          hpPercent: typeof res.hp_percent === 'number' ? res.hp_percent : 0,
          assumptions: Array.isArray(res.assumptions) ? res.assumptions : [],
        };
      }
    }
    if (Object.keys(perSlot.byId).length + Object.keys(perSlot.byName).length > 0) {
      out[side][String(attackerIdx)] = perSlot;
    }
  }
  const countRows = (m: Record<string, QuickDamageSlot>): { board: number; usage: number } =>
    Object.values(m).reduce(
      (acc, slot) => ({
        board: acc.board + Object.keys(slot.byId).length,
        usage: acc.usage + Object.keys(slot.byName).length,
      }),
      { board: 0, usage: 0 },
    );
  const mine = countRows(out.my);
  const theirs = countRows(out.enemy);
  const skipText = Object.entries(skipped)
    .map(([k, n]) => `${k}=${n}`)
    .join('·');
  const diagText =
    `${boardFallback > 0 ? ` ｜fallbackFace=${boardFallback}` : ''}` +
    `${quickOk > 0 ? ` ｜quickOk=${quickOk}` : ''}` +
    `${quickFail > 0 ? ` ｜quickFail=${quickFail}(${quickFailSamples.join(',')})` : ''}`;
  const sig = `t${snap.turn ?? '?'}|${mine.board}+${mine.usage}|${theirs.board}+${theirs.usage}|${skipText}|f${boardFallback}|q${quickOk}/${quickFail}`;
  if (sig !== quickDamageLogKey) {
    quickDamageLogKey = sig;
    diagLog(
      'panel',
      `[薄预估] 行数：我方 ${mine.board}板+${mine.usage}率 / 敌方 ${theirs.board}板+${theirs.usage}率` +
        `（turn=${snap.turn ?? '?'}${skipText ? ` ｜跳过 ${skipText}` : ''}${diagText}）`,
    );
  }
  const __result =
    Object.keys(out.my).length + Object.keys(out.enemy).length > 0 ? out : null;
  const __tEnd = mirrorNowMs();
  if (__tEnd - __tKeyStart >= 400) {
    const changedText = __changed
      ? __changed.length
        ? __changed.join(',')
        : '无(值相同)'
      : '首次';
    diagLog(
      'panel',
      `[薄预估·键] miss：变=${changedText}｜key=${quickKeyHash(__cacheKey)}` +
        `｜key ${(__tKeyEnd - __tKeyStart).toFixed(1)}ms / damage ${(__tEnd - __tKeyEnd).toFixed(1)}ms` +
        `（turn=${snap.turn ?? '?'}）`,
    );
  }
  quickDamagePrevParts = __keyParts;
  quickDamageCache.set(__cacheKey, __result);
  if (quickDamageCache.size > QUICK_DAMAGE_CACHE_MAX) {
    const oldest = quickDamageCache.keys().next().value;
    if (oldest !== undefined) quickDamageCache.delete(oldest);
  }
  return __result;
}

/**
 * V42d（用户口径 2026-09-23「敌方莫名变成圣火迪莫」）：**协议名单在场且协议出战簇未知时**，
 * 用「互为包含」把引擎/视觉名**校正回协议名**（实测：视觉揭示链把敌方写成「圣火迪莫」，
 * 而协议首发名单里该宠物是「迪莫」——视觉把同族形态读错了）。
 * 匹配而非猜测：无交集返回 null（保持引擎名，不覆盖正确值）。
 */
function lineupNameFor(engineName: string | undefined, names: string[] | null): string | null {
  if (!engineName || !names || names.length === 0) return null;
  const key = bareName(engineName);
  if (!key) return null;
  for (const n of names) {
    const k = bareName(n);
    if (k && (k === key || key.includes(k) || k.includes(key))) return n;
  }
  return null;
}
import {
  hideBattleOverlay,
  onOverlayAction,
  onWhoFirstSelected,
  pushBattleState,
  showBriefNote,
  showWhoFirstPanel,
} from './assistantOverlayBridge';
import {
  battleApplyProtocolTruth,
  battleEnd as realBattleEnd,
  battleResolveEvolution as realResolveEvolution,
  battleResolveSkillReselect as realResolveSkillReselect,
  battleResolveSwitch as realResolveSwitch,
  battleStart as realBattleStart,
  battleStep as realBattleStep,
  battleStepBoth as realBattleStepBoth,
  // ADR-351 P3 Batch C：PanelSnapshot/v2 装配入口（core/wasm `battle_panel_snapshot`）。
  battlePanelSnapshot,
  roundAssemblyAction,
  roundAssemblyBoundary,
  roundAssemblyPoll,
  roundAssemblyReset,
  roundAssemblyState,
  roundAssemblyDeriveAction,
  deepDecisionValidate,
  // ADR-404 D：奉献相关技能 / 特性名单（引擎规则能力导出；奉献面板显隐判据的唯一名单源）
  battleDevotionRelatedNames,
} from '@web/wasm/battleCore';
import type { BattlePetView, BattleSideView, BattleSnapshot } from '@web/wasm/battleCore';
// RM-TRUTH-003 关联（2026-12-30）：特性威力查询在 damageCore（非 battleCore）。
// 与 battleCore 共用同一 wasm 产物/实例（loader 别名归一），但 damageCore 的 wasmReady
// 由它自己的 initWasm() 置位 —— 故本模块首次做薄预估前懒初始化一次（见 ensureDamageWasmInit）。
import {
  initWasm as initDamageWasm,
  isWasmReady as isDamageWasmReady,
  queryTraitPower,
  type TraitPowerQuery,
} from '@web/wasm/damageCore';
import type { BenchEntryPreviews } from '../overlay/pageModel';
// ADR-404 D：奉献相关性匹配（零依赖纯函数，单测见 tests/devotion_relevance.test.ts）
import {
  describeDevotionHit,
  sideDevotionHit,
  sideDevotionHitByCommonSkills,
  topCommonSkillNames,
  type DevotionRelatedNames,
} from './devotionRelevance';

export * from '@web/wasm/battleCore';

// ── 参考 DTO 形状（对照 lib/models/overlay/battle_overlay_state.dart）──

/**
 * 速度线页 DTO（ADR-206 D3/D8 · B4）。
 *
 * 行 = 我方槽 i ↔ 敌方槽 i（槽序配对，**不按速度混排**——混排会让人读不出谁对位谁）。
 * `enemyTheoryMin/Max` = 引擎按 IV 0..=60 × 速度性格方向枚举的理论区间；
 * `enemyObsMin/Max` = 敌方信念收窄后的区间（null = 无观测）。
 * **哨兵**：占位槽（未揭示）区间为 0/0 ⇒ UI 必须显示 `?`，禁止当作真实 0 速。
 */
export interface OverlaySpeedRow {
  myIdx: number;
  enemyIdx: number;
  myName: string;
  enemyName: string;
  mySpeed: number | null;
  enemyTheoryMin: number;
  enemyTheoryMax: number;
  enemyObsMin: number | null;
  enemyObsMax: number | null;
  /** 先手不确定（我方速度落在敌方最终区间内）。 */
  uncertain: boolean;
  /** 依据（如「区间已收窄 104~120（信念 3 解）」）。 */
  obsBasis: string | null;
  /** ★ 2026-12-01（ADR-441 / E2）：特性速度加成（主值+有效值两段；排序用有效值）。 */
  myTraitName?: string;
  mySpeedBonus?: number;
  mySpeedEffective?: number;
  enemyTraitName?: string;
  enemyTraitBonusText?: string;
  enemyTheoryMinEffective?: number;
  enemyTheoryMaxEffective?: number;
  enemyObsMinEffective?: number;
  enemyObsMaxEffective?: number;
  /**
   * RM-UI-030：协议形态名（我方/敌方各自随行透传；速度线页头像先走
   * `petHeadUrlByPetNameForm(物种名, 形态名)` 精确解析，缺省回落名字链）。
   * 配对行同时含我/敌两侧，单字段无法区分 ⇒ 分侧字段。
   */
  myForm?: string;
  enemyForm?: string;
}

export interface OverlaySpeedPage {
  dreamland: boolean;
  rows: OverlaySpeedRow[];
}

/** 单技能镜像（power/energyCost/fixed 为桌面扩展字段，参考端消费端未知键忽略） */
export interface OverlaySkillInfo {
  index: number;
  name: string;
  /** ADR-444 D4.2：协议技能 id（实测对位匹配键；引擎面缺省 = undefined）。 */
  skillId?: number;
  type: string;
  /** 技能分类（physical/magical/defense/status；2026-10-19 悬停防御联动消费）。 */
  category?: string;
  mostLikely: number;
  min: number;
  max: number;
  hpPct: number;
  selected: boolean;
  power: number;
  energyCost: number;
  /**
   * ADR-456 P0：本技能本次施放新增的异常层数（官方文案解析，含应对分支）。
   * P1 换完整引擎单技能预览；缺省 = 文案无「获得N层」或解析不到（UI 标未计入）。
   */
  statusDelta?: { base: StatusDelta; counter?: StatusDelta };
  /** ADR-451 D3：剩余冷却回合（引擎 `skill_cooldowns` 直出；缺省 = 无冷却/旧 wasm）。 */
  cooldown?: number;
  /** fixDamage 纠偏标记（mostLikely 即纠偏值） */
  fixed?: boolean;
  /** 2026-10-19：若本技能被对侧「听桥/硬门」应对，反伤到本技能使用者的伤害范围。
   *  数据源 = wasm `battle_preview_counter_damage`（与实时结算同公式）。 */
  counter?: CounterDamagePreview;
  /** 2026-10-19：对侧硬门（固定 90 威力）反伤范围。 */
  counterFixed?: CounterDamagePreview;
  /** 2026-10-19：本技能应对成功伤害（引擎 preview counter_*；可能结果，不依赖对侧实际动作）。 */
  counterDamage?: number;
  counterHpPct?: number;
  counterHpPctMin?: number;
  counterHpPctMax?: number;
  counterCapable?: boolean;
  /**
   * 2026-10-20（ADR-170 / 落雷）：引擎实际参与伤害计算的有效威力
   * （基础 × 倍率 + 固定加威 + 永久 power_delta），面板展示用；缺省 = power。
   */
  effectivePower?: number;
  /** 永久威力增量累计（落雷每次离场 +40；0/缺省 = 无累计）。 */
  powerDelta?: number;
  /** ADR-457：星陨斩杀构成（引擎 preview v2 行；缺省 = 无星陨层/旧 wasm）。 */
  starfall?: SkillCellStarfall;
  /** ADR-457：应对成功视图的星陨构成（缺省 = 无应对分支）。 */
  counterStarfall?: SkillCellStarfall;
  /**
   * ADR-444 D4.2：当前对位（攻方→受方→技能）最近一次**协议实测**。
   * 只随 DTO 下发事实；主/副值取舍由 `damagePresentation` 单点决定。
   */
  observedDamage?: number;
  observedRound?: number | null;
  observedTarget?: string | null;
  observedHits?: number;
  observedAtMs?: number | null;
  observedActorAlive?: boolean | null;
  observedTargetAlive?: boolean | null;
  /** 呈现解析结果（source/primary/warning/label）；旧消费端忽略。 */
  damagePresentation?: {
    source: 'observed' | 'estimate' | 'none';
    primary: number;
    primaryPct: number;
    label: string;
    secondary?: string;
    warning?: 'model_mismatch' | 'dead_actor' | 'dead_target' | 'bench_simulation';
    reason?: string;
  };
}

/**
 * ADR-401 批A：乘区证据（矛盾观测的 obs/模型 比值，本端模型 vs 观测的真实差距）。
 *
 * **只读证据，不参与配置解**（证据与结论分离，L1-019）：属性信念仍按「矛盾不污染」
 * 口径保留旧解；本块用于推断页展示「为何暂时推不出」与机制缺口的量化归因。
 */
export interface OverlayMultiplierEvidence {
  /** 样本数（有界 24）。 */
  samples: number;
  /** 观测高于模型上限的样本数（比值 > 1）。 */
  over: number;
  /** 观测低于模型下限的样本数（比值 < 1，如未建模减伤）。 */
  under: number;
  /** 上限侧比值中位数（无该侧样本 ⇒ null）。 */
  overMedianRatio: number | null;
  /** 下限侧比值中位数（无该侧样本 ⇒ null）。 */
  underMedianRatio: number | null;
  /** 逐条样本（技能名 + 观测 + 模型区间 + 方向 + 比值）。 */
  items: Array<{
    skill: string;
    observed: number;
    modelMin: number;
    modelMax: number;
    over: boolean;
    ratio: number;
  }>;
}

/** 单侧镜像（我方/敌方同构） */
export interface OverlaySideState {
  activeName: string;
  activeForm: string;
  /**
   * ★ 2026-11-28（用户「敌方精灵换上场之后为什么不跟随」）：**出战槽（0 基）**。
   *
   * 浮窗不能再靠「名字匹配」推出战位（昵称/物种/形态名三套命名空间 + 敌方换人后
   * 名字未及时归一 ⇒ 恒判 -1，推断页就不跟随了）。协议真值 `ProtocolSideTruth.activeSlot`
   * 直接随 DTO 下发；-1/缺省 = 未判定（浮窗回落 onField 推断）。
   */
  activeSlot?: number;
  /** ADR-444 D1.3：槽基（恒 0；消费端禁止猜）。 */
  activeSlotBase?: 0;
  /** ADR-444 D1.3：Rust 仲裁来源（on_field/switch/cast/vision_skill_bar/none）。 */
  activeSource?: string;
  /** ADR-444 D1.4：未确认原因（identity_conflict/slot_unassigned/...；null = 已确认）。 */
  activeReason?: string | null;
  /** ★ ADR-364：出战名物种桥（昵称/形态名 → 图鉴物种名；主窗解析、DTO 携带）。 */
  activeSpeciesName?: string;
  /** ★ ADR-367：供给区归属者（机幕方舟）已阵亡 ⇒ 随机 3 只不可再换入，面板隐藏供给区。 */
  supplyOwnerFainted?: boolean;
  /** ADR-172：出战名是先验猜测（协议尚无出战证据；与浮窗显示层同字段）。 */
  activeGuess?: boolean;
  /**
   * ADR-258（2026-11-02 实机）：**出战身份未确认**——0x131a onField 不是恰好 1 只
   * （多只/零只/旧壳整队）。此时技能面/伤害/合法动作一律不得当「场上」展示。
   */
  activeUnconfirmed?: boolean;
  /** 2026-10-19（萌化/进化真身）：引擎当前形态名（`spec.name`）。protocol 名在退化后
   *  仍是原形态（0x132c 名单不变），显示层在 `moeStacks > 0` 时优先本字段。 */
  engineActiveName?: string;
  /** 萌化层数（引擎 `moe_stacks`；0 = 未萌化）。 */
  moeStacks?: number;
  /** 瞬态全技能减能（trait_buffs.costReduction；换人清除）。 */
  costReduction?: number;
  /** 永久全技能减能（赤子之心；trait_buffs.permanentCostReduction；换人保留/击鼓传花继承）。 */
  permanentCostReduction?: number;
  /** 引擎当前六维（退化/进化后为真实生效值；未变化时与配置一致）。 */
  engineStats?: {
    hp: number;
    attack: number;
    magic_attack: number;
    defense: number;
    magic_defense: number;
    speed: number;
  } | null;
  /** ADR-340 D3：战斗内当前等级（显示 `Lv{n}`；与静态 level 不同的原因由等级本身说明）。 */
  battleLevel?: number;
  /** 降级层数（>0 时 UI 加 ↓ 提示）。 */
  levelDownStacks?: number;
  /**
   * ADR-390：队伍级奉献累计（协议 `0x1324 buff_change` 注入引擎后的快照值）。
   * 键 = `power/combo/poison/energy/lifesteal`（协议五类），值 = 本局累计层数。
   * 缺省/空 = 本局未见（不显示，不补 0）。
   */
  devotions?: Record<string, number>;
  /**
   * ★ ADR-404 D：该侧是否与奉献相关（用户口径：只有队伍里的精灵有奉献相关的特性或技能——
   * 观测或可能携带都算——才呈现奉献层数统计面板）。判据 = 引擎导出的奉献名单 × 图鉴
   * 学习面 / 特性 × 出战位已观测技能面。`devotionSource` = 最硬证据的人话
   *（如「特性「振奋虫心」」）。名单 / 图鉴不可用 ⇒ 不发键（消费端按旧口径：有层数才显示）。
   */
  devotionRelevant?: boolean;
  devotionSource?: string | null;
  hp: number;
  hpMax: number;
  hpPct: number;
  hpSource: string;
  hpConfidence: number;
  skills: OverlaySkillInfo[];
  /** 2026-10-18：技能面来源（protocol=协议实际携带；engine=配置/预填，首回合待 0x131a）。 */
  skillsSource?: 'protocol' | 'engine';
  /**
   * ★ 2026-12-23（ADR-514 修 · 敌方协议面附带先验候选）：仅敌方 `useProtoSkills` 整面替换时
   * 携带——引擎先验面（`pet?.skills`）中不在协议面、非占位、经 `canonSkillName` 正名的技名。
   * 显示层只作兜底候选（排在「本服/BWIKI/引擎面/常见配装」之后），不改引擎真值语义。
   * 全空时不带字段。
   */
  priorSkillNames?: string[];
  /** ADR-258：技能面由战斗技能栏 OCR 4 技校准（当前出战的那一只）。 */
  skillsVisual?: boolean;
  /** 2026-10-19：本帧技能面为空、沿用上一帧非空集合（回合边界/池帧空档；不冒充新观测）。 */
  skillsCached?: boolean;
  aliveCount: number;
  pinnedSkills: string[];
  switchPetIndices: number[];
  switchPetNames: string[];
  resonanceMagicName: string | null;
  canUseResonance: boolean;
  /**
   * ★ ADR-377 G27-1（2026-11-21 用户裁定）：本侧**出战宠是否为首领化形态**（= 技能上限 7）。
   *
   * 用途（浮窗技能格分配，`composeSkillSlots.maxSkills`）：首领化只由共鸣「进化之力」在
   * 对战内触发（petCatalog `isLeaderForm` 口径），而**一队只有一种共鸣魔法** ⇒ 该队不可能
   * 同时带「愿力强化」⇒ 该侧愿力格整体不参与分配。
   * 图鉴未加载 / 名字对不上 ⇒ 不发键（消费端按常规精灵处理——不猜，L1-019）。
   */
  activeIsLeaderForm?: boolean;
  /**
   * ★ ADR-377 G27-1：本侧**任一只**是首领化形态（含已换下场的）。
   *
   * 愿力排除是**队伍级**事实（共鸣一队一种）：首领化出现过 ⇒ 该队共鸣 = 进化之力 ⇒
   * 全队不可能带愿力强化。出战宠已换下（当前不是首领形态）时本键仍为 true。
   * 与 `activeIsLeaderForm`（决定 7 技上限）分开：上限看当前出战，共鸣看全队。
   */
  hasLeaderForm?: boolean;
  /**
   * ★ 2026-12-15（实机：敌方使用光合治愈后仍显示愿力冲击）：本侧已观测到**非愿力强化**的
   * 共鸣魔法施放（`et=29` 角色技：光合治愈 7010010 / 进化之力 7010070 等）⇒ 一队一种共鸣
   * ⇒ 本侧不可能携带愿力强化 ⇒ 呈现层不画愿力格（ADR-313 D4）。缺省/未观测 = 不排除。
   */
  wishForbidden?: boolean;
  /**
   * ★ ADR-404 G+H（用户 2026-11-25）：随机技格数据——该侧**当前选中的精灵**（出战位或浮窗钉选的
   * 场下槽）的已知 / 推断面里有变形技（借用 / 复写 / 取念）时才带。候选由主窗按协议 / 图鉴 /
   * 使用率取，按**对对侧当前选中精灵**的预估伤害降序（`assistantSkillStrip`）。缺省 = 无变形技。
   */
  randomSkill?: SkillStripExtras['myRandom'];
  /**
   * ★ ADR-404 G+H：愿力冲击「威胁最高」格数据（敌方血脉游戏内不可见 ⇒ 引擎对全属性各算一遍取
   * 最高，针对对侧当前选中精灵）。缺省 = 任一侧精灵位未知 / 协议-only 卡（无引擎）。
   */
  wishThreat?: SkillStripExtras['enemyWishThreat'];
  /**
   * ★ 2026-11-26（实机「我方伤害没呈现」「点后备精灵伤害不跟随」）：选中对的逐技预估
   * （攻方 = 本侧选中精灵的板行，受方 = 对侧选中精灵；与板行**同序**，按 slot 升序）。
   * 浮窗在回显槽位与当前选中一致时用它填板行伤害（低于旧「按名匹配引擎当前宠预览」的先验）。
   */
  selectionPreview?: SkillStripExtras['mySelection'];
  /**
   * ★ ADR-404 G+H：`randomSkill` / `wishThreat` 是按本侧哪个名单槽（0 基）算的；null = 跟随场上。
   * 浮窗只在该槽与当前选中槽一致时使用这两类格（回流异步 / 事件丢失时的防错）。
   */
  stripFocusSlot?: number | null;
  /** ADR-114 A2（2026-10-14 用户拍板方案 A）：愿力冲击替换提示——本侧出战 creature
   *  动态技能栏（131a wrapper state f8/f73）出现 77000xx 变体时非 null；愿力强化仅
   *  当回合生效，替换消失即 null（strip 随之消失）。数据源=协议 creature（敌方侧
   *  dyn 实测暂空，T5 愿力局终证后自然点亮——无数据不渲染，不猜）。 */
  wishReplacement: { name: string; short: string; slot: number | null } | null;
  /**
   * 愿力冲击决策期技能面（2026-10-31 加法字段）：引擎 `state_json` 可选键
   * `wish_strike` 投影——携带愿力强化 + 系别血脉的当前出战精灵才非 null。
   * 浮窗技能区单独成行（**不并入 skills 行数契约**）；`usable=false` 仍保留行。
   * 旧载荷无该键 ⇒ undefined（不渲染，与旧版本一致）。
   */
  wishStrike?: {
    name: string;
    type: string;
    power: number;
    energyCost: number;
    usable: boolean;
    /** ADR-313 D1：行动面下标（= `runtime_skills_for_side` 末位）——按它与预览数组对齐。 */
    index?: number;
    /** 未应对伤害（% 受击方最大生命；与技能行同口径）。 */
    hpPct?: number;
    hpPctMin?: number;
    hpPctMax?: number;
    /** ★ 2026-11-20（用户裁定「愿力冲击没有呈现伤害预估」）：未应对伤害**绝对值**
     *  （与技能行 typical 同口径——敌方视角主值显示绝对值时用）。 */
    damage?: number;
    /** 应对成功（对手使用状态技，威力 +150%）伤害。 */
    counterHpPct?: number;
    /** ★ ADR-404 B：应对成功伤害**绝对值**（技能格默认呈现应对值）。 */
    counterDamage?: number;
    counterHpPctMin?: number;
    counterHpPctMax?: number;
    /**
     * ★ CORR-RECOG-065 §4（2026-11-21 用户裁定）：本侧共鸣剩余次数（引擎
     * `side.resonance_uses_left`）。用满 2 次（=0）⇒ 愿力格**不画**（不是灰显占位）。
     * 缺省 = 旧载荷/旧 wasm（消费端按「仍可能」处理，行为不变）。
     */
    usesLeft?: number;
    /**
     * ★ ADR-451 修正（2026-12-03 用户口径）：共鸣剩余冷却回合（引擎
     * `side.resonance_cooldown`）。愿力冲击受愿力强化影响**有冷却** ⇒ >0 时该格灰显
     * +「CD n」角标（与普通技能同口径：只灰真在冷却的，不是恒定灰）。
     * 缺省 = 旧载荷/旧 wasm（不灰显，行为不变）。
     */
    cooldown?: number;
  } | null;
  /** 批8 存活状态面板（设计契约§三-8）：本侧全 roster（名称+阵亡态），两行小头像渲染。
   *  V42：`form` = 协议形态名（0x132c confId → 图鉴 form；空/缺省 = 无名，见 protocolTruthFeed）。 */
  roster: Array<{
    name: string;
    fainted: boolean;
    form?: string;
    /** ★ ADR-340/ADR-350 C：战斗内当前等级（协议 f91 优先；引擎规则值仅在协议缺席时回落）。 */
    level?: number;
    /** ★ ADR-364：物种桥（昵称/形态名 → 图鉴物种名；主窗解析、DTO 携带）。 */
    speciesName?: string;
    traitName?: string;
    /** 性格（引擎 `nature_name`：我方来自带入队，敌方为当前假设/推断值）。 */
    natureName?: string;
    /** 我方逐维个体文案（带入队可给；引擎快照不透 IV，敌方恒缺省）。 */
    ivText?: string;
  }>;
  /** ADR-452 S4：名单来源——protocol = P 层协议名单；engine_placeholder = 无协议时的引擎占位
   *  （非对局/扫描模式；不参与阵亡判定，显式标注避免被当协议真值）。 */
  rosterSource?: 'protocol' | 'engine_placeholder';
  /** 第 5 条（2026-10-13 用户反馈）：性格/个体推算（ADR-097 P2 信念解；仅敌方填）。
   *  extremes = 六维面板值区间（min/max；观测收窄后的 IV×性格联立解集包络）。
   *  ADR-112 批：+ configs = 加点配置摘要（性格候选 + 逐维个体区间，用户口径
   *  「呈现实际加点配置而非只六维区间」）。 */
  belief?: {
    /** 2026-10-18：推算对象名（空态也显示「谁」）+ 观测对账计数（applied/矛盾/拒收）——
     *  空面板不再「什么都没有」，而是如实说明「为什么还没有推断」。 */
    petName?: string;
    hasBelief?: boolean;
    applied?: number;
    contradictions?: number;
    rejected?: number;
    lastReason?: string;
    solutions: number;
    extremes: { min: Record<string, number>; max: Record<string, number> } | null;
    configs?: {
      natures: Array<{ increased: string | null; decreased: string | null }>;
      iv_ranges: Record<string, [number, number]>;
    } | null;
    /** ADR-401 批A：乘区证据（矛盾观测的 obs/模型 比值；无 ⇒ 缺省）。 */
    multiplierEvidence?: OverlayMultiplierEvidence | null;
  } | null;
  /** ADR-112 批：全槽位推算出口（点阵容 chips 看对应精灵的推断配置，没有就没有）。
   *  按 roster 槽位序；无信念槽 = null（不猜不编）。仅敌方填。 */
  beliefsBySlot?: Array<{
    name: string;
    hasBelief?: boolean;
    applied?: number;
    contradictions?: number;
    rejected?: number;
    lastReason?: string;
    solutions: number;
    extremes: { min: Record<string, number>; max: Record<string, number> } | null;
    configs: {
      natures: Array<{ increased: string | null; decreased: string | null }>;
      iv_ranges: Record<string, [number, number]>;
    } | null;
    /** ADR-401 批A：乘区证据（矛盾观测的 obs/模型 比值；无 ⇒ 缺省）。 */
    multiplierEvidence?: OverlayMultiplierEvidence | null;
  } | null>;
}

/** 速度线数据点（鱼骨图） */
export interface OverlaySpeedPoint {
  name: string;
  /** 已知速度（引擎/我方实测）；**0 = 未知**（此时看 speedMin/Max）。 */
  speed: number;
  isEnemy: boolean;
  /**
   * V42e：速度**区间**（种族值 + 中性性格，IV 0..60 上下界；`calculateOtherStat` 同式）。
   * 用户口径 2026-09-23：「速度不知道就显示最高和最低的范围，这样解析到先后手也能够判定速度」。
   * 仅当 `speed === 0`（真值未知）时给区间——真值存在时不给（避免误导，L1-019）。
   */
  speedMin?: number;
  speedMax?: number;
  /**
   * 区间来源（A1，2026-11-04）：`exact` = 已知速度；`dex` = 图鉴种族值理论区间；
   * `belief` = 先手观测收窄后的区间。只用于来源标注，不改数值（L1-019）。
   */
  speedSource?: 'exact' | 'dex' | 'belief';
  /** RM-UI-030：协议形态名（速度线/推断页头像精确形态用；缺省 = 未知，回落名字链）。 */
  form?: string;
}

/** 浮窗③静态信息 */
export interface OverlayStaticInfo {
  buildInferences: string[];
  speedLine: OverlaySpeedPoint[];
  bestPlay: string;
}

/** 浮窗④AI 军师展示字段契约 = assistantAdviceBlocks.OverlayAdvice（M2 2-2 起单一来源） */

/** 全量状态镜像（一次推送的完整快照） */
/** 2026-10-19：传动/号位面板（主窗 wasm `battle_skill_board` 产出；含替补）。 */
export interface OverlaySkillBoardSkill {
  slot: number;
  skillIndex: number;
  /** 引擎技能 id（SkillBoardRow.skillId；2026-11-14 局12 新增）——用于走权威名表正名。 */
  skillId?: string;
  name: string;
  type: string;
  category: string;
  power: number;
  energyCost: number;
  transmission: number;
  positionPowerBonus: number;
  permanentPowerDelta: number;
  effectivePower: number;
  positionCostDelta: number;
  permanentCostDelta: number;
  effectiveEnergyCost: number;
  /** ★ ADR-357：本行能耗取的是**协议 f9 真值**（true）而非引擎值（undefined/false）。 */
  protocolCostApplied?: boolean;
}
export interface OverlaySkillBoardData {
  side: 'my' | 'enemy';
  petIndex: number;
  petName: string;
  isActive: boolean;
  order: number[];
  skills: OverlaySkillBoardSkill[];
  previewOrders: number[][];
  previewNames: string[][];
  /** 2026-10-19：本回合实际号位校准信息（引擎 phase_context / pet 计数）。 */
  turn?: number;
  /** 场下号位冻结（引擎只对 current_pet 执行传动阶段）。 */
  slotOrderFrozen?: boolean;
  lastTransmissionChanges?: string[];
  transmissionConsumed?: number;
  extraTransmissionThisTurn?: number;
  extraTransmissionPosition?: number;
}

/**
 * ADR-244 D3：阵亡/脱离补位窗口。
 *
 * 窗口来源（用户 2026-10-31 裁定「双源取先到 + 互证」）：
 * - `engine`：引擎快照 `pending.type='switch'`（我方位）；
 * - `protocol`：协议阵亡名单命中我方当前出战（`isProtocolPetDead`）；
 * - `both`：两源都到（互证一致）。
 * 候选/估值来自 wasm `session_switch_options()`（引擎 alive_indices + 价值网）；
 * 引擎尚未暂停（只有协议信号）时 `rankSource='pending'`、候选为空——**不编候选**。
 */
export interface OverlayForcedSwitchCandidate {
  pet: string;
  petIndex: number;
  /** 0..1 */
  hpPct: number;
  speed: number;
  /** `null` = 无价值网（不排名，不编胜率）。 */
  winRate: number | null;
}

export interface OverlayForcedSwitch {
  active: boolean;
  deadPet: string;
  source: 'engine' | 'protocol' | 'both';
  candidates: OverlayForcedSwitchCandidate[];
  rankSource: 'value_net' | 'unranked' | 'pending';
  note: string;
  /** 2026-12-24：窗口类型——阵亡补位 / 技能脱离强制换人（风隐等）。 */
  kind?: 'faint' | 'detach' | 'force';
  /** 触发脱离的技能名（协议名；kind=detach 时有值）。 */
  reason?: string;
  /** 双方均被迫换人（风隐/无风）：enemyCandidates 有值。 */
  bothSides?: boolean;
  /** 敌方可能换上的候选（仅 bothSides；按补位后我方胜率升序，越低越不利）。 */
  enemyCandidates?: OverlayForcedSwitchCandidate[];
}

export interface OverlayBattleState {
  source: string;
  schemaVersion: number;
  type: string;
  visible: boolean;
  turn: number;
  weather: string;
  /**
   * ADR-456 P0：双方在场精灵的本回合末状态结算（只读 E 层；Rust `battle_status_settlement`）。
   * 键 = 精灵所属侧；B 面板每列的**受方**取对侧。缺省 = 旧 wasm/无会话（显示不可用）。
   */
  statusSettlement?: { my: StatusSettlementView | null; enemy: StatusSettlementView | null };
  /** ADR-452 S4 / D10：先手规则（Rust 规则内核；`unknown` = 旧 DTO/规则导出缺席）。 */
  firstMoveRule?: 'normal' | 'reversed' | 'unknown';
  /** ADR-452 S4：E 层派生块（provenance/range/basedOn/stale；P 层字段不在此）。 */
  derived?: DerivedStateType;
  phase: string;
  /** RM-LINEUP-007 B：我方剧本计划线视图（缺省 = 无剧本/wasm 旧产物）。 */
  planLine?: TeamPlanLineView | null;
  my: OverlaySideState;
  enemy: OverlaySideState;
  /**
   * ★ 2026-11-14 供给区（机幕方舟随机 3 只，789 槽）随镜像下发——浮窗生产者已退役
   * （overlayMain ADR-095 D4），浮窗实例直调 getProtocolSupplyPets 恒空（不显示根因）。
   */
  supply?: {
    my: Array<{
      cluster: number;
      name: string;
      hp: number;
      hpMax: number;
      nature?: number | null;
      skillIds?: number[];
      onField?: boolean;
      confId?: number;
    }>;
    enemy: Array<{
      cluster: number;
      name: string;
      hp: number;
      hpMax: number;
      nature?: number | null;
      skillIds?: number[];
      onField?: boolean;
      confId?: number;
    }>;
  };
  /** ADR-206 B4：速度线页 DTO（槽序配对 + 引擎区间）。 */
  speedPage?: OverlaySpeedPage | null;
  /** ADR-206 D4/B5：E4 敌方动作价值表（我方视角胜率 + 最优应对）；null = 无价值估算。 */
  enemyActionValues?: EnemyActionValues | null;
  /** ADR-257 D1：逐只协议携带面（f12 `is_equipped`）——技能区最高优先级。 */
  carriedSkillsByPetBySide?: {
    my: Record<string, Array<{ id: number; name: string; type: string; power: number; energyCost: number }>>;
    enemy: Record<string, Array<{ id: number; name: string; type: string; power: number; energyCost: number }>>;
  } | null;
  /**
   * ★ ADR-404 G+H：引擎导出的「受奉献加成技能」规则（啃咬 / 虫群 + 每层威力 / 连击 / 能耗）——
   * 浮窗技能格据此标注当前加成；前端不自备名单（L1-018）。引擎未就绪 / 旧包缺导出 ⇒ 不发键。
   */
  devotionConsumers?: SkillStripExtras['devotionConsumers'] | undefined;
  /** ADR-257 D3：引擎合法动作全集（只读投影；面板分阶段呈现）。 */
  legalActions?: {
    my: LegalActionView[];
    enemy: LegalActionView[];
  } | null;
  /** ADR-244 D3/D5：阵亡补位窗口（双源取先到）——「换谁上」建议；缺省/undefined = 无窗口。 */
  forcedSwitch?: OverlayForcedSwitch | null;
  /** ADR-244 D4②：牺牲计划（换 A 送掉 → 强制阵亡接 B）；缺省 = 无计划/不适用。 */
  sacrificePlans?: Array<{ sacrifice: string; successor: string; winRate: number }> | null;
  /**
   * ★ ADR-423 P0.5：薄预估（只读展示；键 = 引擎下标 → skillId → 估算行）。
   * 只在引擎真值预估缺席时被消费；禁止回灌决策链。
   */
  quickDamage?: QuickDamageMap | null;
  /** 2026-10-19：两侧 6 槽号位/传动面板（键=名单槽位字符串；缺省=旧载荷/无引擎）。 */
  skillBoards?: {
    my: Record<string, OverlaySkillBoardData>;
    enemy: Record<string, OverlaySkillBoardData>;
  };
  /** ADR-383：替补入场预估（键=名单槽位字符串；仅 bench 且 changed 时渲染）。 */
  benchEntryPreviews?: BenchEntryPreviews;
  staticInfo: OverlayStaticInfo;
  advice: OverlayAdvice;
  /**
   * ★ ADR-423 D2：**能力矩阵**（模式 × 功能可用性 + 单一结论码）。
   *
   * 判定单源 = Rust `protocol_wire::capability`；浮窗据此：
   * ① 顶部降级条显示**一句结论**（不是「可能原因罗列」）；
   * ② 军师证据门槛（`rows[advisor] !== 'available'` ⇒ 不呈现胜率/建议）；
   * ③ 技能格「实际」兜底的依据（`observedDamage` 是否该有）。
   * 缺省（旧载荷/未采）⇒ 消费端按「未知」处理，不得当「全部可用」。
   */
  capability?: {
    mode: string;
    conclusion: string;
    /** 结论的**用户可见一句话**（浮窗直接渲染；文案单点在装配端，浮窗不做映射）。 */
    conclusionText?: string;
    rows: Array<{ feature: string; status: 'available' | 'conditional' | 'unsupported' }>;
    facts?: Record<string, unknown>;
  } | null;
  /**
   * ADR-221 D2（2026-10-29）：显示层模式三态。`spectate` = 观战（浮窗只开验证面、
   * 侧别标签换「观战目标方/对手方」、军师/推断停）；`unknown` = 模式判定中（同样按
   * 简化布局呈现，头部标「判定中」）。旧载荷缺省 undefined ⇒ 消费端按 participate
   * 兼容（行为不变）。
   */
  viewMode?: 'unknown' | 'participate' | 'spectate';
  /** ADR-221 D2：手动锁定态（浮窗高亮「我在打/我在看」按钮用；null = 自动）。 */
  viewModeOverride?: 'unknown' | 'participate' | 'spectate' | null;
  /**
   * ★ 2026-11-26（用户口径）：推断页「视角自动跟随」设置。`true`/缺省 = 换人后视角自动回到该侧场上
   * 精灵；`false` = 保持用户点选的精灵（只有它阵亡/不在场才回场上）。主窗读设置页写入的 localStorage
   * 后随 DTO 下发（浮窗是独立 WebView2 profile，读不到主窗 localStorage）。
   */
  focusAutoFollow?: boolean;
  confirmAvailable: boolean;
  finished: boolean;
  winner: number | null;
  /**
   * 2026-10-20（实机「结算后点球出现战斗面板」）：当前是否真在对局中
   * （会话 phase = battle/result）。`false` ⇒ 浮窗不得显示战斗卡。
   * 旧载荷缺省 undefined ⇒ 消费端按 true 兼容（本地对局页行为不变）。
   */
  battleLive?: boolean;
  /**
   * B1-4 溯源（D-06 混源收敛）：本镜像显示值是否消费了协议真值。
   * 本 DTO 的显示值来自引擎会话快照（非协议真值）⇒ 恒缺省 `false`；B1-2 闸门放行真值
   * 成为显示值来源后（消费端落地）由落板点改写，**不得在此处近似推断**（L1-019）。
   */
  truth_used: boolean;
  /** B1-4 溯源：显示值来源三态。引擎镜像 ⇒ 恒缺省 `'vision'`。 */
  display_source: DisplaySource;
  /**
   * NEW-1 对局动态（2026-09-21）：最近**完成回合**的横幅事件原文（时序）。
   * 来源 = 视觉横幅解析（poller 在推进点回填）；缺省/undefined = 本局尚无完成回合。
   * 用户验收口径：「上一回合双方的操作」可见即可验证推进是否正常。
   */
  turnEcho?: { turn: number | null; actions: TurnEchoAction[] };
  /**
   * F-78（2026-10-11 实机验收根修）：**协议回合真值块（主窗权威）**——浮窗回合头/
   * 操作区自此只读 DTO，不再读各 webview 本地的 protocolTruthFeed 实例（F-39 双实例
   * 架构下浮窗本地实例的回合机依赖 wasm 而浮窗不初始化 wasm ⇒ 实机「回合恒 0」）。
   * 字段源 = 主窗 truth feed（决策单源 Rust round_assembly 的执行结果）。
   */
  protocol?: {
    /** 协议回合号（开局 0；每收束 +1——F-72⑦：回合号唯一推进=收束事件）。 */
    roundNo: number;
    /** 最近一条协议动作行（短行；无 = null）。 */
    lastAction: string | null;
    /** 最近一条共鸣魔法行（无 = null）。 */
    lastMagic: string | null;
    /** 上回合收束动作行（magic→switch→trait→skill→faint 拼序）。 */
    roundActions: Array<{
      side: string;
      kind: string;
      text: string;
      /** ADR-104：伤害行结构化值（渲染/修正消费）。 */
      damageLine?: boolean;
      damage?: number | null;
      hpAfter?: number | null;
      /** ADR-104：buff 行效果 id（名修正锚）。 */
      effectId?: number | null;
    }>;
    /** 2026-10-20（F-155）：**本回合进行中**动作（未收束桶；浮窗实时呈现，不再等下一回合）。 */
    roundInProgress?: {
      round: number;
      actions: Array<{
        side: string;
        kind: string;
        text: string;
        /** 2026-11-02：该行动到达时刻（ms）——浮窗对进行中回合显示 +Δs（动作公开化）。 */
        t?: number;
        damageLine?: boolean;
        damage?: number | null;
        hpAfter?: number | null;
        effectId?: number | null;
      }>;
    };
    /** 2026-10-20（F-170）：最近 3 个已收束回合（含迟到补记行；回合动态有限历史窗）。 */
    recentRounds?: Array<{
      round: number;
      actions: Array<{
        side: string;
        kind: string;
        text: string;
        damageLine?: boolean;
        damage?: number | null;
        hpAfter?: number | null;
        effectId?: number | null;
      }>;
    }>;
    /** 归属待定技能（浮窗点选回路 → 主窗 setManualAttribution）。 */
    pending: Array<{ skillId: number; name: string }>;
    /** 用户口径 2026-10-13：能力等级状态栏（「物攻10」净层数；换人/阵亡清零，引擎规则一致）。 */
    statStages?: {
      my?: Array<{ pet: string; stat: string; value: number }>;
      enemy?: Array<{ pet: string; stat: string; value: number }>;
    };
    /**
     * 面板数据缺口（P2.3d，机读码；来自 Rust `PanelSnapshot.gaps`）。
     * 浮窗据此显示「数据缺口：敌方名单未到 · 出战未判定」——不填值、不猜（L1-019）。
     */
    panelGaps?: string[];
    /** 每槽技能面来源（`PanelSnapshot.skillsKind`；槽 1..6）。只用于「推测面」标注。 */
    panelSkillsKind?: { my?: Record<string, string>; enemy?: Record<string, string> };
    /** ★ ADR-369：战前分析（开局生成；军师 tab 常驻 + 对局后回看）。历史只带摘要。 */
    starterAnalysis?: {
      at: number;
      mySummary: string;
      enemySummary: string;
      recommendedSlot: number | null;
      text: string;
      dataNotes: string[];
      sections: Array<{ title: string; lines: string[] }>;
      history: Array<{ at: number; mySummary: string; enemySummary: string; recommendedSlot: number | null }>;
    } | null;
    /** 2026-10-14 用户口径升级：状态栏 v2（增益/减益/特性/印记/效果全族，对战同款）。 */
    statusBoard?: {
      my?: Array<{ pet: string; kind: string; label: string; stacks?: number }>;
      enemy?: Array<{ pet: string; kind: string; label: string; stacks?: number }>;
    };
    /** 2026-10-15：逐宠已知技能面（配置推算联动「点哪只看哪只」）。 */
    skillsByPet?: Record<string, Array<{ name: string; type: string; power: number; energyCost: number }>>;
    /** 2026-10-19：按侧逐宠技能面（镜像同名不串池）。 */
    skillsByPetBySide?: {
      my: Record<string, Array<{ name: string; type: string; power: number; energyCost: number }>>;
      enemy: Record<string, Array<{ name: string; type: string; power: number; energyCost: number }>>;
    };
    /** 2026-10-19：我方带入配置的逐宠 4 技（替补技能区显示配置，不落图鉴学习面）。 */
    importedSkillsByPet?: Record<string, Array<{ name: string; type: string; power: number; energyCost: number }>>;
    /** 2026-10-19：进化改名旧名候选（新名 → 旧名；按侧）——浮窗按新名查配置/观测/使用率
     *  时先回溯旧名（进化只改显示名，配置/历史键仍是旧名）。 */
    petAliasCandidatesBySide?: {
      my: Record<string, string[]>;
      enemy: Record<string, string[]>;
    };
    /** 2026-10-19：仅**进化**旧名（不含昵称修正；浮窗进化新增技能区只认此表）。 */
    petEvolutionAliasesBySide?: {
      my: Record<string, string[]>;
      enemy: Record<string, string[]>;
    };
    /** 2026-10-19：PVP 使用率前 4 技（配置/观测缺席时的兜底）。 */
    usageSkillsBySide?: { my: UsageSideFaces; enemy: UsageSideFaces };
    /** 2026-10-19：使用率剩余候选（高威胁攻击 + 防御，最多 3；不冒充携带）。 */
    candidateSkillsBySide?: { my: UsageSideFaces; enemy: UsageSideFaces };
    /** ★ 2026-12-01（ADR-441 / F2）：敌方常见配装技能名（按名单名；候选格呈现，不冒充携带）。 */
    commonSkillsBySide?: { enemy: Record<string, string[]> };
    /** ADR-105：逐宠协议血量（petCard 协议叠加；键=精灵名）。 */
    hpByName?: Record<string, { hp: number; hpMax: number }>;
    /** ADR-105：逐宠协议能量（et=1 f26 终值）。 */
    energyByName?: Record<string, number>;
    /** 2026-10-18（镜像局同名串侧根修）：**按侧**血量/能量——同名宠两侧各取各的；
     *  旧合并 name 键表在「双方同形态乌拉塔」时血/能互相覆盖（双方一起掉）。 */
    hpBySide?: { my: Record<string, { hp: number; hpMax: number }>; enemy: Record<string, { hp: number; hpMax: number }> };
    energyBySide?: { my: Record<string, number>; enemy: Record<string, number> };
    /**
     * ADR-351 P3 Batch C（2026-11-17）：PanelSnapshot/v2（主窗 wasm `battle_panel_snapshot`
     * 装配；schema `panel_snapshot/v2`，契约 = core/protocol-wire panel_truth.rs）。
     * 浮窗 B2/B3/B5/B6/B10 的显示串/折算/焦点裁决**只消费本快照**，禁止本地推导副本
     * （L1-016）。缺席（wasm 失败 / 旧载荷）⇒ 无键，消费端按 unknown 渲染、不崩。
     */
    panel?: unknown;
    /**
     * B10「本拍所发钉选」回执（槽 1..=6；null = 跟随场上）：本快照装配时 PanelInput.focus
     * 实际携带的钉选（敌方优先，Android carryFocus 同口径）。浮窗据此守卫——钉选状态与
     * 回执一致的那一拍才采纳快照的回落裁决（Android `applySnapshotFocus` 同款）。
     */
    panelFocusSent?: { my: number | null; enemy: number | null };
  };
  /**
   * F-51 B/C 段 · 监督台⑦回合 tab 数据（随卡捎带）：
   * - fieldState：引擎推演场面字段（weather/freeze/energy/marks，battleReadFieldState 解析）；
   * - rounds：回合历史账本（truth feed 收束累积，近 12 回合）；
   * - lastDiff：最近黑匣子差异摘要（无差异空串）。
   */
  supervision?: {
    fieldState?: unknown;
    rounds?: Array<{
      /** 2026-11-01：`true` = 进行中（未收束）回合的动作行。 */
      open?: boolean;
      round: number;
      actions: Array<{
        side: string;
        kind: string;
        text: string;
        damageLine?: boolean;
        damage?: number | null;
        hpAfter?: number | null;
        effectId?: number | null;
      }>;
    }>;
    lastDiff?: string;
    /**
     * ADR-264 D6-4：**受击威胁表**（敌方当前技能面按「对我方预估伤害」降序，最多 4 条）。
     *
     * 原语 = wasm `battle_preview_skill_damages(敌侧)`；本字段只做聚合/排序，**不自算伤害**
     * （L1-018：数值只信引擎）。`undefined` = 无引擎会话/无敌方技能面 ⇒ 不显示。
     */
    threatTable?: Array<{
      name: string;
      /** 最可能伤害（绝对值）。 */
      damage: number;
      /** 伤害区间（绝对值；配置未知时由 Rust 全枚举聚合）。 */
      min: number;
      max: number;
      /** 占我方当前 HP 百分比区间。 */
      hpPctMin: number;
      hpPctMax: number;
      /** 按最可能伤害估算的击杀回合数（null = 伤害 0 / HP 未知）。 */
      koTurns: number | null;
    }>;
    /**
     * FB-56/57（2026-11-03）：流量采集通道未建立（适配器零包）诚实降级——`true` ⇒ 浮窗
     * 回合 tab 用通道提示替换「对账：无差异」（两边全空的平凡真 ≠ 一切正常，L1-019）。
     * 判定单源 = assistantCaptureHealth（视觉战斗活跃 + 会话已起 + 采集总帧 0 持续 ≥90s）。
     */
    captureDead?: boolean;
    /**
     * ADR-306 W1：通道降级（帧在流但对战族消息停滞 `battle_lag`）——比 dead 轻，
     * 但同样**不得**让面板看起来一切正常：需标注「战报停滞 N 秒」。
     */
    captureDegraded?: boolean;
    /** 机读原因码：`capture_zero` / `protocol_drift` / `battle_lag`（空 = 无异常）。 */
    captureReason?: string;
    /** `battle_lag` 的停滞秒数（非该原因 = 0）。 */
    captureLagSeconds?: number;
    /** 判定时刻采集总帧（诊断用；0 = 零包实锤）。 */
    captureTotalFrames?: number;
    /** 当前绑定网卡名（提示文案内呈现，帮助用户对上 net_diag 结论）。 */
    captureIface?: string;
    /**
     * ADR-264 D2：驱动丢包计数（`null`/缺省 = 驱动未知，**不伪造 0**）。
     * >0 ⇒ 面板「对账：无差异」标注为「N 帧丢包内无差异」（平凡真不许冒充干净）。
     */
    capturePsDrop?: number | null;
    /** 驱动收包计数（诊断 title 用；与 totalFrames 互证适配器层是否在收）。 */
    capturePsRecv?: number | null;
  };
}

/** 我方计划动作（镜像本地态；参考端等价 controller.setMyAction） */
interface PlannedAction {
  type: 'skill' | 'switch';
  index: number;
  useResonance: boolean;
}

// ── V42e：图鉴基础速度（按精灵名；懒加载一次，供「速度未知 ⇒ 显示区间」）──
/** 精灵名（含形态名）→ 种族速度。 */
const baseSpeedByName = new Map<string, number>();
let baseSpeedLoading = false;
function ensureBaseSpeedIndex(): void {
  if (baseSpeedLoading) return;
  baseSpeedLoading = true;
  void (async () => {
    try {
      const { loadPetCatalog } = await import('@web/data/petCatalog');
      const cat = await loadPetCatalog();
      for (const fam of cat) {
        for (const fm of fam.forms ?? []) {
          if (typeof fm.baseStats?.speed === 'number' && fm.petName) {
            const key = fm.formName ? `${fm.petName}（${fm.formName}）` : fm.petName;
            if (!baseSpeedByName.has(fm.petName)) baseSpeedByName.set(fm.petName, fm.baseStats.speed);
            if (!baseSpeedByName.has(key)) baseSpeedByName.set(key, fm.baseStats.speed);
          }
        }
      }
      diagLog('speed', `图鉴速度索引就绪 ${baseSpeedByName.size} 条（速度未知时按种族值给区间）`);
    } catch {
      /* 图鉴不可用：区间缺席（不猜） */
    }
  })();
}

/**
 * 速度区间（种族值 + 中性性格）：`1.1*base + iv*0.55 + 10`（`damageCore.calculateOtherStat` 同式），
 * IV 下界 0 / 上界 60（`balancedIvs` 同口径）。名字未命中图鉴 ⇒ null。
 */
function speedRangeFor(name: string): { min: number; max: number } | null {
  ensureBaseSpeedIndex();
  const base = baseSpeedByName.get(name) ?? baseSpeedByName.get(name.replace(/（.*）$/, ''));
  if (typeof base !== 'number') return null;
  const stat = (iv: number): number => Math.floor(1.1 * base + iv * 0.55 + 10);
  return { min: stat(0), max: stat(60) };
}

// ── ADR-097 P4 · 先手观测双源 + 速度线信念区间（2026-10-11）──────────────────

/** 自动先手观测去重键（按回合号，新局随 resetSessionState 清零）。 */
let lastAutoSpeedObsRound = 0;
/** 信念版本号：镜像侧每次成功送达观测 +1（速度区间缓存失效条件）。 */
let beliefVersion = 0;

/**
 * ADR-112 批 · roster hpMax → totals 单维观测消费（「生命加点固定」链）：
 * HP total 真值反解 HP 个体×性格候选——生命维先钉死，性格（全维共享）随之收窄，
 * 防御段个体分解歧义大减（用户口径「血量定了再做防御段推断就简单」）。
 * 入台账（同锚替换语义），与伤害/先手观测同链可撤回重放。
 */
export function applyProtocolTotalsObservations(recs: Array<{ rowKey: string; enemySlot: number; hpTotal: number }>): void {
  if (recs.length === 0) return;
  if (!protoAutoObserveEnabled()) return;
  if (!lastSnapshot) return;
  const homeIdx = typeof lastSnapshot.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
  const enemySide = 1 - homeIdx;
  const enemyRoster = getProtocolSideTruth('enemy')?.rosterNames ?? [];
  for (const r of recs) {
    // 2026-10-18：同 damage——补协议槽位名，wasm 按名定位引擎宠（旋转槽位不再错宠）。
    const resp = recordBeliefObs(
      r.rowKey,
      {
        type: 'totals',
        side: enemySide,
        pet_slot: r.enemySlot,
        pet_name: enemyRoster[r.enemySlot] ?? '',
        totals: { hp: r.hpTotal },
      },
      'roster totals',
    );
    diagLog(
      'panel',
      `[信念·totals] 敌槽${r.enemySlot} hpMax=${r.hpTotal}（生命加点固定链）：${resp ? resp.status : '未送达'}${resp?.reason ? ` ${resp.reason}` : ''}`,
    );
  }
}

// ── ADR-112 防线4 · 观测台账 + 撤回重放 ─────────────────────────────────────
// 信念观测从「直推 wasm」改为「先入台账、再推 wasm」：台账是事实源（有序、可撤回），
// Rust 信念解集是派生态。撤回 = 删台账条目 → battle_reset_enemy_beliefs() → 存活
// 观测按序全量重放（applied/contradictions 计数随重放重算，非累积）。
// 锚点语义：同锚点**替换**（修正两次不累积矛盾观测）；锚点 = 行 rowKey（协议伤害行/
// 修正重观测）或 `fix:${side}:${skillName}`（fixDamage）或 `speed:${source}`（先手）。

/** 台账条目（ev = battle_observe_enemy_event 的事件载荷，重放原样重发）。 */
interface BeliefObsEntry {
  anchor: string;
  ev: Record<string, unknown>;
}
const beliefObsJournal: BeliefObsEntry[] = [];

/**
 * ADR-529（2026-12-24 用户口径）：先验预设 seed 台账。
 *
 * `replayBeliefObs` 会先 `battle_reset_enemy_beliefs` 清空全部敌方信念再重放观测；
 * 旧实现没有重挂预设 ⇒ 任何一次替换/撤回重放（如先手观测换锚、fixDamage）都会让
 * 先验基线永久丢失、只剩观测解——「先验 + 局内观测」的校准链断裂。重放必须先按
 * 台账重挂 seed（完整性格+六维个体），再按序重放观测（只收窄不覆盖）。
 */
export interface BeliefSeedJournalEntry {
  side: number;
  petSlot: number;
  natureName: string;
  /** hp/attack/magic_attack/defense/magic_defense/speed（内部 0~60）。 */
  ivs: readonly [number, number, number, number, number, number];
  source: string;
}
const beliefSeedJournal = new Map<string, BeliefSeedJournalEntry>();

/** 记录一次成功的 preset seed（键 = side:petSlot，同槽新 seed 覆盖旧条目）。 */
export function recordBeliefSeedForReplay(entry: BeliefSeedJournalEntry): void {
  beliefSeedJournal.set(`${entry.side}:${entry.petSlot}`, entry);
}

/** 新局/会话复位清空 seed 台账（禁跨局重挂上一局预设）。 */
export function clearBeliefSeedForReplay(): void {
  beliefSeedJournal.clear();
}

/** 重放前重挂全部先验预设；返回成功条数（旧 wasm/无会话时失败不抛）。 */
function replayBeliefSeedJournal(): number {
  let ok = 0;
  for (const e of beliefSeedJournal.values()) {
    try {
      const raw = battleSeedEnemyBelief(
        e.side,
        e.petSlot,
        e.natureName,
        ...e.ivs,
        e.source,
      );
      if (raw.includes('"seeded"')) ok += 1;
    } catch {
      /* 单槽重挂失败留痕在汇总里，不阻断观测重放 */
    }
  }
  return ok;
}

/** 观测入账并推送 wasm（同锚点替换 = 先撤后推，防重复修正累积矛盾观测）。 */
function recordBeliefObs(
  anchor: string,
  ev: Record<string, unknown>,
  label: string,
): {
  status: string;
  reason?: string;
  applied?: number;
  /** ADR-401 批A：观测后乘区证据样本数（仅 damage 矛盾累积时有值）。 */
  multiplierSamples?: number;
} | null {
  const dup = beliefObsJournal.findIndex((x) => x.anchor === anchor);
  const replaced = dup >= 0;
  if (replaced) beliefObsJournal.splice(dup, 1);
  beliefObsJournal.push({ anchor, ev });
  if (replaced) {
    // 同锚点替换 ⇒ 旧观测已进解集，须整链重放（新值顶旧值）。
    replayBeliefObs(`${label}·替换重放`);
    const s = battleEnemyBeliefSummary(
      typeof ev.side === 'number' ? ev.side : 1,
      typeof ev.pet_slot === 'number' ? ev.pet_slot : 0,
    );
    return {
      status: 'applied',
      ...(s ? { applied: s.applied } : {}),
      ...(s?.multiplier_evidence ? { multiplierSamples: s.multiplier_evidence.samples } : {}),
    };
  }
  const r = battleObserveEnemyEvent(JSON.stringify(ev));
  if (!r) return null;
  beliefVersion += 1;
  return {
    status: r.status,
    ...(r.reason ? { reason: r.reason } : {}),
    ...(r.belief ? { applied: r.belief.applied } : {}),
    ...(r.belief?.multiplier_samples ? { multiplierSamples: r.belief.multiplier_samples } : {}),
  };
}

/** 撤回观测（按锚点）：删台账条目 + 全量重放。返回是否命中台账。 */
function retractBeliefObs(anchor: string, label: string): boolean {
  const idx = beliefObsJournal.findIndex((x) => x.anchor === anchor);
  if (idx < 0) return false;
  beliefObsJournal.splice(idx, 1);
  replayBeliefObs(label);
  return true;
}

/** 全量重放（撤回/替换后调用）：reset 敌方信念 → 重挂先验 seed → 台账按序重推。 */
function replayBeliefObs(reason: string): void {
  const ok = battleResetEnemyBeliefs();
  beliefVersion += 1;
  // ADR-529：先验是校准链的基线，重放必须重挂（旧实现丢预设 ⇒ 观测成了无先验的裸解）。
  const reseeded = replayBeliefSeedJournal();
  let applied = 0;
  for (const { ev } of beliefObsJournal) {
    const r = battleObserveEnemyEvent(JSON.stringify(ev));
    if (r?.status === 'applied') applied += 1;
  }
  diagLog(
    'panel',
    `[信念] 撤回重放（${reason}）：reset=${ok ? '成功' : '未送达（wasm 旧产物）'} 预设重挂 ${reseeded}/${beliefSeedJournal.size} 台账 ${beliefObsJournal.length} 条重推，applied ${applied}`,
  );
}

/**
 * 先手观测推入信念链（双源共用）：
 * - manual = 浮窗「谁先手」人工确认（用户点选 = 金标准，对齐手动记录纪律）；
 * - auto = feed 收束门控推导（双方 priority=0 技能、桶内事件序首动方，闭区间语义）。
 * our_speed 不传——Rust 从会话我方出战有效速度派生（L1-018：速度口径归引擎）。
 */
function pushSpeedOrderingObservation(
  ordering: 'enemy_first' | 'our_first',
  source: 'manual' | 'auto',
): void {
  if (!lastSnapshot) return;
  const homeIdx = typeof lastSnapshot.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
  const enemySide = 1 - homeIdx;
  const enemySlot = lastSnapshot.sides[enemySide]?.current_idx ?? 0;
  const enemyPetName =
    lastSnapshot.sides[enemySide]?.pets?.[enemySlot]?.name ??
    getProtocolSideTruth('enemy')?.activeName ??
    '';
  // ADR-588 §3：速度维度先手反解需要把敌方速度能力等级折进比较基准（否则反解 base
  // 面板吸收等级效应，与种子 Typed Speed 叠加双计）。随事件带采集快照的 speed 净层数
  // （与伤害观测同源 statStageSnapshotByPet；键缺失不猜——历史台账旧事件不带该键，
  // Rust 保持旧行为不折算）。
  const enemySpeedStage = statStageSnapshotByPet('enemy', enemyPetName)?.speed;
  const enemySpeedStages =
    typeof enemySpeedStage === 'number' && Number.isFinite(enemySpeedStage)
      ? { enemy_stages: { speed: enemySpeedStage } }
      : {};
  // ADR-529：先手观测锚点按「回合 + 敌方引擎槽」分条——旧实现全auto共用 `speed:auto`
  // 一个锚点，每回合替换且整链重放 ⇒ 回合间加速度约束累积丢失；按回合分条后每条
  // 观测都作为独立约束进入同一份完整（性格+六维个体）解集。
  const roundNo =
    getProtocolTruth().roundNo || (typeof lastSnapshot.turn === 'number' ? lastSnapshot.turn : 0);
  let anchor = `speed:${source}:${roundNo}:${enemySlot}`;
  if (source === 'manual') {
    // 人工确认 = 金标准：若同槽已有自动推导条目，复用其锚点替换（不叠加矛盾观测）。
    for (let i = beliefObsJournal.length - 1; i >= 0; i -= 1) {
      const e = beliefObsJournal[i];
      if (
        e.anchor.startsWith('speed:auto:') &&
        e.ev.type === 'speed' &&
        e.ev.pet_slot === enemySlot
      ) {
        anchor = e.anchor;
        break;
      }
    }
  }
  // ADR-112 防线4：入台账（同锚点替换——人工重选先手 = 修正旧观测，不累积矛盾）。
  const r = recordBeliefObs(
    anchor,
    {
      type: 'speed',
      side: enemySide,
      pet_slot: enemySlot,
      // wasm 优先按名定位引擎宠（槽位仅兜底）：名单槽/引擎槽旋转时防收窄错宠。
      ...(enemyPetName ? { pet_name: enemyPetName } : {}),
      ordering,
      ...enemySpeedStages,
    },
    `先手·${source}`,
  );
  const b = r?.applied;
  diagLog(
    'panel',
    `[信念] 先手观测（${source === 'manual' ? '人工确认' : '自动推导'}）${ordering === 'enemy_first' ? '敌先手 ⇒ 敌速≥我速' : '我先手 ⇒ 敌速≤我速'}：${r ? r.status : '未送达（wasm 缺导出）'}${b != null ? `（累计applied=${b}）` : ''}${r?.reason ? ` ${r.reason}` : ''}`,
  );
}

/** feed 自动先手观测消费（pushCurrent 尾部驱动；按回合号幂等）。 */
function maybePushAutoSpeedObservation(): void {
  const so = getProtocolTruth().speedObservation;
  if (!so || so.roundNo <= lastAutoSpeedObsRound) return;
  lastAutoSpeedObsRound = so.roundNo;
  pushSpeedOrderingObservation(so.enemyFirst ? 'enemy_first' : 'our_first', 'auto');
}

/** ADR-102：协议自动伤害观测总开关（localStorage '0' = 关；缺省开——读一次缓存）。 */
const PROTO_AUTO_OBSERVE_KEY = 'loyshowdown_desktop_assistant.protoAutoObserve';
let protoAutoObserveCache: boolean | null = null;
function protoAutoObserveEnabled(): boolean {
  if (protoAutoObserveCache !== null) return protoAutoObserveCache;
  try {
    const v =
      typeof window !== 'undefined' ? window.localStorage?.getItem(PROTO_AUTO_OBSERVE_KEY) : null;
    protoAutoObserveCache = v !== '0';
  } catch {
    protoAutoObserveCache = true;
  }
  return protoAutoObserveCache;
}

/**
 * ADR-102：协议伤害观测消费（poller 每轮 drain 送入）——敌方配置信念链的**自动观测源**
 * （ADR-097 P3 观测链此前唯一源 = 人工 fixDamage）。
 *
 * 口径：协议 damage = 未截断**单段**真伤害（25 帧离线对表：连击逐段下发，7130130 五连击
 * 17×5 / hp 逐步递减）⇒ **hit_count=1 逐段观测**（多段 = 多条独立观测，不经引擎段数换算，
 * 观测语义自洽于 damage_reverse 的 per-hit 公式）。
 * **ADR-112 防线1**：方向/敌方槽位在采集时刻已冻结于观测本体（enemySlot/slotSource/
 * direction/rowKey），此处只读不重算——旧「消费时 current_idx 回落」= 换人时序错归的
 * 结构根因，已删；槽位缺席（enemySlot=null）⇒ 丢弃留痕（不猜，防线3）。
 * 源头闸（truthFeed）已滤特性段/未收录/无威力固定伤害族 + 方向不可定；此处 wasm 信念链
 * 矛盾计数/拒收兜底，逐条 [信念·协议] 留痕（对账语料）。观测入台账（行 rowKey 锚点，
 * 修正/删行可撤回重放）。
 */
/**
 * 2026-10-20（F-138②）：敌方**能力等级净层数**（协议 et=2 真值）→ 观测事件的上下文。
 *
 * 信念反解只枚举敌方个体×性格，**不知道**敌方身上的攻/防等级（鼓劲/加固/减益技）。
 * 用户口径（2026-10-20）：洛克无暴击、无随机浮动，增益减益必须进公式——否则观测伤害
 * 落在模型可达区间外，整条被判 contradiction（本局 28 条只有 1 条 applied）。
 * 返回 undefined = 协议无该宠等级记录（不猜，模型按 0 层处理）。
 */
function enemyStatStageMap(petName: string): Record<string, number> | undefined {
  if (!petName) return undefined;
  const rows = getProtocolTruth().statStages.enemy.filter((r) => nameMatches(r.pet, petName));
  if (rows.length === 0) return undefined;
  const out: Record<string, number> = {};
  for (const r of rows) {
    const key =
      r.stat === '物攻' ? 'attack'
      : r.stat === '魔攻' ? 'magic_attack'
      : r.stat === '物防' ? 'defense'
      : r.stat === '魔防' ? 'magic_defense'
      : r.stat === '速度' ? 'speed'
      : '';
    if (key) out[key] = (out[key] ?? 0) + r.value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
/** ADR-433 D5：同一技能**连续** contradiction 计数（非矛盾回执即清零；随局重置）。 */
const contradictionStreakBySkill = new Map<string, number>();
export function applyProtocolDamageObservations(recs: ProtocolDamageObs[]): void {
  if (recs.length === 0) return;
  // ADR-569 批2.5：漂移哨兵——观测行进账（rowKey 去重；与信念开关无关，协议事实照收）。
  recordBattleDriftObservedRows(recs);
  // ADR-172：观测到达前确保当前回合轨迹已存在（伤害按 roundNo 归回合）。
  try {
    captureSessionTracePoint();
  } catch {
    /* 轨迹采集失败不阻断观测 */
  }
  if (!protoAutoObserveEnabled()) {
    diagLog('panel', `[信念·协议] 自动观测已关（localStorage protoAutoObserve=0），丢弃 ${recs.length} 条`);
    return;
  }
  if (!lastSnapshot) return; // 无会话 ⇒ 信念链未建，观测无处落（不阻显示链）
  const traceRoundNo = getProtocolTruth().roundNo || lastSnapshot.turn;
  const homeIdx = typeof lastSnapshot.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
  const enemySide = 1 - homeIdx;
  // 2026-10-18（推算恒无观测根因）：`enemySlot` 是**协议名单槽位**，wasm 侧却按
  // `pets[pet_slot]`（**引擎下标**，按先验首发旋转过）取宠 ⇒ 技能查错宠（乱打被拒）。
  // 随观测带协议槽位对应的**名字**，wasm 优先按名定位引擎宠（槽位仅兜底）。
  const enemyRoster = getProtocolSideTruth('enemy')?.rosterNames ?? [];
  let droppedNoSlot = 0;
  for (const r of recs) {
    // ★ ADR-433 D3：连击/多段技的**后续段**（目标已死 = 打尸体）只入 trace，不喂信念。
    // 判据在采集侧冻结（`damage + overflow ≤ 0`）；`damage` 是「若目标仍在」的名义值，
    // 对属性反解无新约束——旧实现每段各计一条观测/一次矛盾，一次 5 段施放被灌成 5 条。
    if (r.comboFollowup) {
      recordTraceDamage({
        atMs: r.atMs,
        roundNo: traceRoundNo,
        attackerSide: r.direction === 'attacker' ? 'enemy' : 'my',
        skill: r.skillName,
        skillId: r.skillId,
        observed: r.damage,
        hpAfter: r.hpAfter,
        overflow: r.overflow,
        beliefStatus: 'dropped',
        beliefReason: 'combo_followup',
        rowKey: r.rowKey,
      });
      continue;
    }
    // ADR-112 防线1/3：归属只读冻结值——槽位解不出丢弃留痕（不猜）。
    if (r.enemySlot == null || r.enemySlot < 0) {
      droppedNoSlot += 1;
      // ADR-172：归属失败本身就是动作真值阶段的证据（不能只留一个计数）。
      recordTraceDamage({
        atMs: r.atMs,
        roundNo: traceRoundNo,
        attackerSide: r.direction === 'attacker' ? 'enemy' : 'my',
        skill: r.skillName,
        skillId: r.skillId,
        observed: r.damage,
        hpAfter: r.hpAfter,
        overflow: r.overflow,
        beliefStatus: 'dropped',
        beliefReason: 'enemy_slot_unresolved',
        rowKey: r.rowKey,
      });
      continue;
    }
    const enemyName = enemyRoster[r.enemySlot] ?? '';
    // 2026-12-02（19 vs 182~273 定因）：把攻/守两侧的**未映射效果**随观测带入 wasm 文案。
    // 只做留痕（不改判定）：下一局矛盾行会直接写「未映射效果 90减伤」，可对回机制缺口台账。
    // 2026-12-25：我方出战名/敌方能力等级优先读采集时刻冻结值（消费时可能已换人/阶段已变）。
    const myActiveName = r.ourPetName ?? getProtocolSideTruth('my')?.activeName ?? '';
    // RM-TRUTH-003 D1（2026-12-29 #104/#109 定因）：敌攻我时防守方 = 伤害行**受击宠**
    // （协议 target 名，采集冻结）；defender 方向我方是攻方，仍用出战名。旧口径 ourPetName
    // = 采集时刻出战名——换人 → 同回合受击（R13 卡瓦重：换入首回合被俯冲猛击 1035）时
    // 是换人前旧宠（恶魔狼，恶系），引擎按旧宠算克制（翼→恶 ×1）而真受击宠草系应 ×2
    // ⇒ 观测落模型区间外判假矛盾；R8 光→影狸（幽）×2 缺失同理（我方其余宠全不克光系，
    // ×1 对任何错身选择都成立）。target 名缺席回落旧口径（不猜）。
    const defenderPetName =
      r.direction === 'attacker' ? r.targetPetName || r.ourPetName : r.ourPetName;
    const petHit = (p: string, name: string): boolean =>
      !!name && (p === name || p.includes(name) || name.includes(p));
    const unmappedEffects = getUnmappedEffectsReport()
      .filter(
        (e) =>
          (e.side === 'enemy' && e.pets.some((p) => petHit(p, enemyName))) ||
          (e.side === 'my' && e.pets.some((p) => petHit(p, myActiveName))),
      )
      .slice(0, 6)
      .map((e) => ({ id: e.id, name: e.name, side: e.side }));
    // 2026-10-20（F-138②）：敌方能力等级随观测送入（wasm 按技能分类取攻/防维，
    // 折算攻防等级系数）——增益/减益不入公式时，观测伤害必落在模型区间外。
    const enemyStages = r.enemyStages ?? enemyStatStageMap(enemyName);
    // ★ ADR-404（2026-11-24 实机）：协议显示名 → 引擎技能名。观测来的「愿力冲击（武系）」/
    // 「应对！闪燃」在引擎技能面里是「愿力冲击」/「闪燃」；不归一 ⇒ wasm 按名查携带面恒 miss
    // ⇒ 428 点的愿力观测被 `rejected skill not carried` 整条丢弃。
    const engineSkillName = protocolSkillNameToEngine(r.skillName);
    const ev = {
      type: 'damage',
      side: enemySide,
      pet_slot: r.enemySlot,
      pet_name: enemyName,
      direction: r.direction,
      // ★ 2026-11-25：喂信念用**协议原名**（保留「应对！」前缀与「（X系）」后缀）——引擎侧
      // `base_skill_name` 统一归一；愿力冲击的伤害类型直接取自后缀（敌方血脉在引擎里恒空，
      // 不能依赖它）。`engineSkillName` 只用于本地预览按名查找。
      skill_name: r.skillName,
      observed_damage: r.damage,
      hit_count: 1,
      // 2026-12-25：我方出战名借 wasm 按名定位（引擎槽位/换人滞后时不再错用 current_idx）。
      // RM-TRUTH-003 D1：敌攻我时改用受击宠名（defenderPetName），见上。
      ...(defenderPetName ? { our_pet_name: defenderPetName } : {}),
      // 2026-12-25：攻方威力增幅效果快照（协议 et=2 原值；模型按已知效果族折威力%）。
      ...(r.attackerEffects && r.attackerEffects.length > 0
        ? { attacker_effects: r.attackerEffects }
        : {}),
      ...(enemyStages ? { enemy_stages: enemyStages } : {}),
      // ADR-404：应对通道事实（采集时刻冻结）——信念模型据此走应对威力分支。
      // 名字已归一掉「应对！」前缀，必须显式带标记，否则模型按基础威力建模。
      ...(r.counterChannel ? { counter_success: true } : {}),
      // ADR-404 A5：受击方同回合防御技（引擎回合末清减伤，事后观测读不到 ⇒ 随观测带入）。
      ...(r.defenderDefenseSkill ? { defender_defense_skill: r.defenderDefenseSkill } : {}),
      // 2026-12-02（实机 19 vs 182~273 定因用）：原始行锚点随观测进 wasm diag，
      // 矛盾文案可直接对回协议行（skill_id/actor/target/rowKey）；不参与判定。
      skill_id: r.skillId,
      actor_slot: r.actorSlot,
      target_cluster: r.targetCluster,
      row_key: r.rowKey,
      ...(unmappedEffects.length > 0 ? { unmapped_effects: unmappedEffects } : {}),
    };
    const resp = recordBeliefObs(r.rowKey, ev, '协议观测');
    // ADR-485：命中已知修复相关技能时自动判修复自验（条件只在真实施放时触发；
    // 本局没施放 ⇒ 保持 unobserved，不要求用户复刻特殊条件）。
    {
      const fixId = fixCheckForSkillName(r.skillName);
      if (fixId) {
        const fixDetail =
          `【${r.skillName}】观测${r.damage} → 信念 ${resp ? resp.status : '未送达'}`
          + `${resp?.reason ? `（${resp.reason}）` : ''}`;
        noteFixTrigger(fixId, fixDetail, traceRoundNo);
        if (resp?.status === 'applied') noteFixVerdict(fixId, true, fixDetail, traceRoundNo);
        else if (resp?.status === 'contradiction') noteFixVerdict(fixId, false, fixDetail, traceRoundNo);
      }
    }
    // ★ ADR-433 D5：反解 contradiction 连续 ≥5 条同一技能 ⇒ **WARN**（此前全链 INFO，
    // 真故障混在信息流里筛不出来）。连续计数只按「同一 skillId 连续观测」；任何非矛盾
    // 回执或换技能都会清零——避免把整局累计矛盾当成连续故障。
    if (resp?.status === 'contradiction') {
      const streakKey = String(r.skillId ?? r.skillName);
      const streak = (contradictionStreakBySkill.get(streakKey) ?? 0) + 1;
      contradictionStreakBySkill.set(streakKey, streak);
      if (streak === 5) {
        diagWarn(
          'panel',
          `[信念·协议] 连续 ${streak} 条矛盾【${r.skillName}】——乘区/技能面可能缺位（ADR-433 D4/D5；本局后续同类不再升级）`,
        );
      }
    } else {
      contradictionStreakBySkill.delete(String(r.skillId ?? r.skillName));
    }
    // ADR-172：伤害公式阶段证据——观测值 + 当时引擎预估 + 信念回执。
    // 预估按快照缓存（previewsFor），同一快照内不重复全枚举；口径 = 观测到达后引擎已推进，
    // 因此标记 predictedAt=post-observation（离线差分时可选择重放时刻）。
    {
      const attackerSideIdx = r.direction === 'attacker' ? enemySide : homeIdx;
      const myTruth = getProtocolSideTruth('my');
      const actorName = r.direction === 'attacker' ? enemyName : (myTruth?.activeName ?? '');
      const targetName = r.direction === 'attacker' ? (myTruth?.activeName ?? '') : enemyName;
      let predicted: number | null = null;
      let predictedHpPct: number | null = null;
      try {
        const pvAll = previewsFor(lastSnapshot, 'observation');
        const list = attackerSideIdx === homeIdx ? pvAll.my : pvAll.enemy;
        // ADR-404：与信念喂入同口径归一（引擎预览名无「应对！」前缀 / 无「（X系）」后缀）。
        const hit = list.find((p) => normTraceName(p.name) === normTraceName(engineSkillName));
        if (hit) {
          predicted = hit.damage;
          predictedHpPct = hit.hp_percent;
        }
      } catch {
        /* 预估缺席不阻断观测 */
      }
      const traceDamage: TraceDamage = {
        atMs: r.atMs,
        roundNo: traceRoundNo,
        attackerSide: attackerSideIdx === homeIdx ? 'my' : 'enemy',
        ...(actorName ? { actor: actorName } : {}),
        ...(targetName ? { target: targetName } : {}),
        skill: r.skillName,
        skillId: r.skillId,
        observed: r.damage,
        predicted,
        predictedHpPct,
        hpAfter: r.hpAfter,
        overflow: r.overflow,
        ...(resp?.status ? { beliefStatus: resp.status } : {}),
        ...(resp?.reason ? { beliefReason: resp.reason } : {}),
        predictedAt: 'post-observation',
        rowKey: r.rowKey,
      };
      recordTraceDamage(traceDamage);
    }
    const killText = r.overflow != null && r.overflow < 0 ? `（击杀·溢出${-r.overflow}）` : '';
    const slotText = r.slotSource === 'fallback' ? '·出战位回落' : '';
    diagLog(
      'panel',
      `[信念·协议] ${r.direction === 'attacker' ? '敌→我' : '我→敌'}【${r.skillName}】单段${r.damage}${killText} 槽${r.enemySlot}${slotText}：${resp ? resp.status : '未送达（wasm 未就绪）'}${resp?.reason ? ` ${resp.reason}` : ''}${resp?.multiplierSamples ? ` ·乘区证据${resp.multiplierSamples}条` : ''}`,
    );
  }
  if (droppedNoSlot > 0) {
    diagLog('panel', `[信念·协议] ${droppedNoSlot} 条槽位无证据丢弃（敌方槽位解不出，不猜）`);
  }
}

/**
 * 2026-12-25：协议 DoT tick 观测消费（中毒/中毒印记/灼烧/寄生）。
 *
 * 敌方身上的状态 tick 伤害只依赖受方 maxHp × 层数 × 属性克制 × 受方减免——送入 Rust
 * `observe_dot_candidates` 反解 HP 个体 × 性格 HP 方向候选，与直伤/先手同一份解集收窄。
 * 我方身上的 DoT 不携带敌方配置信息（maxHp 已知）⇒ 采集层不投递（不浪费观测配额）。
 */
export function applyProtocolDotObservations(recs: ProtocolDotObs[]): void {
  if (recs.length === 0) return;
  if (!protoAutoObserveEnabled()) {
    diagLog('panel', `[信念·DoT] 自动观测已关（localStorage protoAutoObserve=0），丢弃 ${recs.length} 条`);
    return;
  }
  if (!lastSnapshot) return;
  const homeIdx = typeof lastSnapshot.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
  const enemySide = 1 - homeIdx;
  const enemyRoster = getProtocolSideTruth('enemy')?.rosterNames ?? [];
  for (const r of recs) {
    if (r.enemySlot == null || r.enemySlot < 0) continue;
    if (!(r.stacks > 0) || !(r.observedDamage > 0)) continue;
    const enemyName = enemyRoster[r.enemySlot] ?? '';
    const ev = {
      type: 'dot',
      side: enemySide,
      pet_slot: r.enemySlot,
      ...(enemyName ? { pet_name: enemyName } : {}),
      kind: r.kind,
      stacks: r.stacks,
      observed_damage: r.observedDamage,
      row_key: r.rowKey,
    };
    const resp = recordBeliefObs(r.rowKey, ev, '状态伤害');
    diagLog(
      'panel',
      `[信念·DoT] 敌【${enemyName || `槽${r.enemySlot}`}】${r.kind} ${r.stacks}层 tick=${r.observedDamage}：${resp ? resp.status : '未送达'}${resp?.reason ? ` ${resp.reason}` : ''}`,
    );
  }
}

/** 信念速度区间缓存（key = 敌槽位；失效 = 快照引用或 beliefVersion 变化）。 */
const beliefRangeCache = new Map<number, { snap: unknown; ver: number; range: { min: number; max: number } | null }>();

/**
 * 敌方某槽位的信念速度区间（观测收窄后 = 信念两极；无信念/无导出 → null）。
 * 速度线消费口径：**取「图鉴推算区间 ∪ 信念区间」中更窄者**（信念仅在窄于结构
 * 推算时才替代显示——未约束维不会把区间显示变宽）。
 */
function beliefSpeedRangeFor(enemySessionSide: number, slot: number): { min: number; max: number } | null {
  if (!lastSnapshot) return null;
  const hit = beliefRangeCache.get(slot);
  if (hit && hit.snap === lastSnapshot && hit.ver === beliefVersion) return hit.range;
  const s = battleEnemyBeliefSummary(enemySessionSide, slot);
  const range =
    s?.extremes && typeof s.extremes.min.speed === 'number'
      ? { min: s.extremes.min.speed, max: s.extremes.max.speed }
      : null;
  beliefRangeCache.set(slot, { snap: lastSnapshot, ver: beliefVersion, range });
  return range;
}

// ── 镜像会话本地态（跨 battleStep 保持，battleStart/battleEnd 重置）──

/** 本会话是否镜像过战斗（决定 battleEnd 是否需要隐藏浮窗；纯浏览器 dev 无 Tauri 通道） */
let mirrored = false;
/**
 * 2026-10-20（实机「结算后点球出现战斗面板」）：当前是否真在对局中（会话 phase =
 * battle/result）。悬浮球点球会开启助手会话并播种引擎；非对局态必须让浮窗**不显示战斗卡**，
 * 否则结算后点球会弹出「回合1 battle」假面板。
 *
 * 缺省 true = 本地对局页等无 autoPoller 的调用面保持原行为；助手主窗由 autoPoller
 * 在会话相位变化时写入。
 */
let mirrorBattleLive = true;
export function setMirrorBattleLive(live: boolean): void {
  mirrorBattleLive = live === true;
}
/** 最近一次快照（userAction 状态变更后重建 DTO 推送用） */
let lastSnapshot: BattleSnapshot | null = null;
/** 报错按钮最近一次受理时间（ms；10s 内重复点击直接丢弃——报错 62/63 同局重复上报）。 */
let lastReportAtMs = 0;

/**
 * 2026-10-19：我方带入配置的逐宠技能面（`assistantTeamImport` 写入；mirror 不反向 import
 * 该模块——两者已有 teamImport → mirror 的单向依赖，反向会形成循环依赖白屏）。
 * 用途：替补宠技能区显示阵容配置的 4 技，而不是协议池缺失时回落图鉴学习面。
 */
export interface ImportedSkillFace {
  name: string;
  type: string;
  power: number;
  energyCost: number;
  /** ★ ADR-367：技能 id（teams.json 的 skills 本是 id→条目映射；旧实现丢弃 id
   *  ⇒ 名字只能按旧图鉴名上屏（7070290「相位移动」vs 现名「过山车」）⇒ 按名匹配
   *  伤害预估 miss。可选：旧队伍记录无 id 时回落名字正名。 */
  id?: number;
}
let importedSkillsByPet: Record<string, ImportedSkillFace[]> = {};
export function setImportedSkillsByPet(map: Record<string, ImportedSkillFace[]>): void {
  importedSkillsByPet = map ?? {};
}

/**
 * 带入队的逐宠个体文案（ADR-206 遗留：引擎快照不透出逐维 IV）。
 *
 * 只用于**展示**（推断页配置行 / 速度线二级窗）；数值真值仍是引擎算出的 stats。
 * 键 = 精灵名（同一队内不重名；重名时后写覆盖，展示层可接受）。
 */
let importedIvTextByPet: Record<string, string> = {};
export function setImportedIvTextByPet(map: Record<string, string>): void {
  importedIvTextByPet = map ?? {};
}


/** 2026-10-19：逐侧逐宠最近一次非空技能面（回合边界/池帧空档沿用，防瞬回学习面全量）。
 *  会话级——resetSessionState 清空；键按归一名字（进化旧名/新名共享同一只）。 */
const lastSkillsBySidePet = new Map<string, OverlaySkillInfo[]>();
function lastSkillsKey(side: 'my' | 'enemy', name: string): string {
  return `${side}|${(name ?? '').replace(/[​-‍﻿]/g, '').replace(/\s+/g, '')}`;
}

/** 2026-10-19：PVP 使用率技能面（前 4 携带 + 剩余高威胁/防御候选）。 */
export interface OverlayUsageSkillFace {
  name: string;
  type: string;
  category: string;
  power: number;
  energyCost: number;
  count?: number;
}
type UsageSideFaces = Record<string, OverlayUsageSkillFace[]>;
let usageTrainingData: TrainingReferenceData | null = null;
let usageFormByKey: Map<string, PetFormEntry> | null = null;
let usageFormByPet: Map<string, PetFormEntry> | null = null;
/**
 * 2026-11-13 局11：**confId → 形态**（结构键索引）。
 *
 * 使用率面原只按「宠物名|形态名」查 form，名字一漂（进化/首领化/昵称/新宠无名）就缺席，
 * 面板掉回图鉴学习面（用户实机：「有 Bwiki 使用率，怎么能到图鉴」）。confId 是游戏身份
 * （0x132c f12 = 图鉴 `game_base_conf_id` 同空间），改用它优先命中。
 */
let usageFormByConf: Map<number, PetFormEntry> | null = null;
let usageSkillMap: Map<number, SkillEntry> | null = null;
/** 技能图鉴按**规范名**索引（薄预估取 `maxHits`：段数来自图鉴，不硬编码 1 段）。 */
let usageSkillByName: Map<string, SkillEntry> | null = null;
let usageFacesCacheKey = '';
let usageFacesCache: { usage: { my: UsageSideFaces; enemy: UsageSideFaces }; candidates: { my: UsageSideFaces; enemy: UsageSideFaces } } = {
  usage: { my: {}, enemy: {} },
  candidates: { my: {}, enemy: {} },
};
let usageFacesLogged = false;
void (async () => {
  // 2026-10-31（实机「可能携带恒空」）：原 Promise.all 一损俱损——任一 reject 则
  // 四个数据源全部静默保持 null，使用率技能面永不就绪且无任何日志。改 allSettled
  // 逐项落地 + 失败留痕（哪个源挂了一眼可见）。
  const [tr, families, skills] = await Promise.allSettled([
    loadTrainingReferenceCached(),
    loadPetCatalog(),
    loadSkillCatalog(),
  ]);
  try {
    if (tr.status === 'fulfilled' && tr.value) usageTrainingData = tr.value;
    else diagLog('panel', `[使用率] 培养参考加载失败（先验第②级空，回落学习面）：${tr.status === 'rejected' ? String(tr.reason) : 'null'}`);
    const famVal = families.status === 'fulfilled' ? families.value : null;
    const skillVal = skills.status === 'fulfilled' ? skills.value : null;
    if (!famVal) diagLog('panel', '[使用率] 图鉴(families)加载失败');
    if (!skillVal) diagLog('panel', '[使用率] 技能表加载失败');
    const pets: PetFormEntry[] = (famVal ?? []).flatMap((f) => f.forms ?? []);
    if (pets.length > 0) {
      const byKey = new Map<string, PetFormEntry>();
      const byPet = new Map<string, PetFormEntry>();
      const byConf = new Map<number, PetFormEntry>();
      for (const f of pets) {
        const pk = bareName(f.petName);
        if (f.gameBaseConfId != null && f.gameBaseConfId > 0 && !byConf.has(f.gameBaseConfId)) {
          byConf.set(f.gameBaseConfId, f);
        }
        if (!pk) continue;
        byKey.set(`${pk}|${bareName(f.formName)}`, f);
        if (!byPet.has(pk) || f.isPrimaryForm) byPet.set(pk, f);
      }
      usageFormByKey = byKey;
      usageFormByPet = byPet;
      usageFormByConf = byConf;
    }
    if (skillVal) {
      usageSkillMap = new Map(skillVal.map((s) => [s.id, s] as const));
      // 名字索引同时收「图鉴原名」与「规范名」：别名表可能在本次加载之后才就绪，
      // 只收规范名会让早加载场景永远 miss（段数退回单段）。
      const byName = new Map<string, SkillEntry>();
      for (const s of skillVal) {
        const raw = (s.name ?? '').trim();
        if (raw && !byName.has(raw)) byName.set(raw, s);
        const canon = canonSkillName(s.name);
        if (canon && !byName.has(canon)) byName.set(canon, s);
      }
      usageSkillByName = byName;
    }
  } catch (e) {
    diagLog('panel', `[使用率] 数据源初始化异常：${e instanceof Error ? e.message : String(e)}`);
  }
})();

/**
 * 当前名单的逐宠使用率技能面（主窗同步计算；数据未就绪/无使用率命中 → 空表）。
 * 口径见 `usageSkillFaces`：前 4 = 携带样本计数前 4；候选 = 剩余 3（高威力攻击 + 防御）。
 */
/**
 * ★ 2026-12-01（ADR-441 / F2）：敌方常见配装技能名（按名单名）。仅作候选面呈现依据；
 * 空配置/空技能面 ⇒ 不出键（浮窗回落「无使用率数据」的诚实空态）。
 */
function commonSkillsBySideForDto(): { enemy: Record<string, string[]> } {
  const enemy: Record<string, string[]> = {};
  for (const cfg of getEnemyCommonBySlot().values()) {
    if (!cfg.name || cfg.skills.length === 0) continue;
    enemy[cfg.name] = cfg.skills.map((s) => s.name);
  }
  return { enemy };
}

function usageFacesForDto(): typeof usageFacesCache {
  if (!usageTrainingData || !usageFormByKey || !usageFormByPet || !usageSkillMap) {
    return usageFacesCache;
  }
  // 缓存键须含 conf（roster 到达会补 conf、名字可能不变 ⇒ 只按名字做键会读到旧面）
  // 与 species（昵称/形态名 → 物种解析依赖 creature 到达，名字不变时物种会补上）。
  const key = (['my', 'enemy'] as const)
    .map((side) => {
      const names = getProtocolLineupNames(side);
      const confs = names.map((_, i) => getProtocolConfForSlot(side, i) ?? '');
      const species = names.map((n) => resolveSpeciesName(n ?? ''));
      return `${names.join('|')}#${getProtocolLineupForms(side).join('|')}#${confs.join(',')}#${species.join('|')}`;
    })
    .join('##');
  if (key === usageFacesCacheKey) return usageFacesCache;
  const out = {
    usage: { my: {} as UsageSideFaces, enemy: {} as UsageSideFaces },
    candidates: { my: {} as UsageSideFaces, enemy: {} as UsageSideFaces },
  };
  for (const side of ['my', 'enemy'] as const) {
    const names = getProtocolLineupNames(side);
    const forms = getProtocolLineupForms(side);
    for (let i = 0; i < names.length; i += 1) {
      const name = names[i];
      if (!name) continue;
      // ★ ADR-364（局25 实机「敌方观测到 1 技后其余位置全被移除」定因）：昵称/形态名宠
      // 在②③全 miss ⇒ 使用率面整面缺席 ⇒ k 收敛只剩已观测格、其余位置「被移除」。
      // 补 species 兜底链：resolveSpeciesName（昵称/形态名→物种）+ getConfIdForPetName
      // 兑 conf；查表与输出键都按 名单名/物种名/形态名 多挂（消费端 keys=[activeName, form]
      // 与名单名不同命名空间——主窗解析、DTO 携带，浮窗不解析）。
      const species = resolveSpeciesName(name);
      const conf = getProtocolConfForSlot(side, i)
        ?? getConfIdForPetName(name)
        ?? (species !== name ? getConfIdForPetName(species) : null);
      // ① confId（结构键，免疫名字漂移）→ ② 名|形态 → ③ 物种主形态（旧口径，末位）。
      const byConf = conf != null ? usageFormByConf?.get(conf) ?? null : null;
      const form = byConf
        ?? usageFormByKey.get(`${bareName(name)}|${bareName(forms[i] ?? '')}`)
        ?? usageFormByPet.get(bareName(name))
        ?? (species !== name
          ? usageFormByKey.get(`${bareName(species)}|${bareName(forms[i] ?? '')}`)
            ?? usageFormByPet.get(bareName(species))
          : null);
      if (!form) continue;
      const faces = usageSkillFaces(
        { ...form, skills: form.skills ?? [] },
        usageTrainingData,
        usageSkillMap,
        4,
      );
      if (!faces) continue;
      const outKeys = [name, species, forms[i] ?? ''].filter(
        (n, idx, arr) => !!n && arr.indexOf(n) === idx,
      );
      for (const k of outKeys) {
        out.usage[side][k] = faces.carried;
        out.candidates[side][k] = faces.candidates;
      }
    }
  }
  usageFacesCacheKey = key;
  usageFacesCache = out;
  if (!usageFacesLogged) {
    usageFacesLogged = true;
    diagLog(
      'panel',
      `使用率技能面就绪：我 ${Object.keys(out.usage.my).length} 只 / 敌 ${Object.keys(out.usage.enemy).length} 只（前 4 携带 + 剩余候选）`,
    );
  }
  return out;
}

// 2026-10-13 用户口径「引擎只能做辅助判据，不能作为对局结束的金标准」：终局判定的
// 权威信号（协议 battle_settle / 结算落库 / 新局边界）唯一闸——snap.finished 只留痕。
let authoritativeSettled = false;

/**
 * 2026-11-03（回合 20~22 面板清空根因收口）：**引擎已自判终局且权威结算未到**。
 * 此窗口内 mirror 保持「battle 呈现等协议结算」（不采信引擎终局），但 poller 的
 * flat 识别卡（fieldToBattleStateJson，turn=mirrorTurn=0、finished 恒 false）仍会
 * 每帧推送，与最后一张真实卡交替 ⇒ 面板被空版本反复接管（用户观感「面板被清空」）。
 * flat 推送须在本窗口内冻结（与 mirror 保护同语义）。
 */
export function isEngineFinishedAwaitingSettle(): boolean {
  return !authoritativeSettled && !!lastSnapshot && lastSnapshot.finished === true;
}

/** 权威结算到达（settleBattle / onProtocolSettle 调用）——此后镜像 phase 才允许 finished。 */
export function noteBattleSettled(): void {
  if (!authoritativeSettled) {
    authoritativeSettled = true;
    diagLog('mirror', '权威结算到达 ⇒ 镜像 phase 允许 finished（引擎判终局降为辅助留痕）');
    // ADR-569 批2.5：漂移哨兵按局结算一次（构建账单 → 探针入队；异常静默）。
    void finalizeBattleDriftSummary();
  }
}

/**
 * V63（F-39，用户 2026-10-04 实锤「连续开局浮窗残留上一局内容」）：新对局信号（0x3bc）
 * ⇒ 镜像层整体重置。根因：V60 的真相层重置只清了 protocolTruthFeed，**镜像侧
 * lastSnapshot/阵亡覆盖层未清**——新局战斗卡开门后 pushCurrent 复播旧局快照（旧名单
 * /旧回合拼新局数据）。由 autoPoller 生命周期监听在 0x3bc 时调用（与
 * resetProtocolTruthForNewGame 同链）。
 */
export function resetBattleMirrorForNewGame(): void {
  // 2026-12-16 实机定因（对局结算后主窗渲染进程单核 100% + 内存 2.5GB→3GB 持续涨）：
  // 协议结算（0x132c）走 applyGameBoundaryCommon → 本函数；旧实现只清快照/建议缓存，
  // 未关闭决策点 tracker、也未停军师搜索宿主。结算尾部 `mirrorBattleEnd()` 又因本函数
  // 已把 `mirrored` 清零而跳过 `resetSessionState()`——而 `decisionTracker.reset()` /
  // `resetAdvisorSearchHost()`（向 Worker 发 stop）原本只挂在那里与引擎终局分支
  //（2026-12-25 起引擎 `snap.finished` 分支不再关决策点/停搜索，权威结算路径的本处即唯一停算点）。
  // 结果：Worker 的零预算 pumpLoop 继续推上一局最后一个决策点，永不停止（搜索树内存
  // 安全阀重建只能封顶不能停机，CPU 保持满载、内存高水位只升不降）。
  // 边界（新局 / 结算 / 停止）同源：这里显式关决策点（发 closed ⇒ stopAdvisorPump，
  // inline 停泵 / Worker 发 stop）并清搜索宿主缓存。幂等：无状态 / 无作业时空操作。
  decisionTracker.reset();
  resetAdvisorSearchHost();
  lastSnapshot = null;
  mirrored = false;
  authoritativeSettled = false;
  // ADR-569 批2.5：漂移哨兵累计随新局复位（上一局已结算上报或作废）。
  resetBattleDriftForNewGame();
  // ADR-433 D5：矛盾连续计数随局清（跨局累计会把上一局的 4 条算进本局）。
  contradictionStreakBySkill.clear();
  // ADR-529：先验 seed 台账随局清（禁跨局重挂上一局预设）。
  beliefSeedJournal.clear();
  // ADR-445 D3.5：新局信念版本必须自增——否则相同 ctxHash 会命中上一局由旧信念
  // 算出的预估区间（独立复核 2026-12-02 更正：旧实现只清台账/速度缓存，版本不自增）。
  beliefVersion += 1;
  // 2026-12-02：假阵亡黑匣子 diff 去重签名随新局清（计数本体在 protocolTruthFeed 随局清）。
  lastInvariantDiffSig = '';
  // ADR-473 诊断批：`[face·source]` 去重签名随新局清（同一簇在下一局必须重新留痕）。
  faceSourceLogged.clear();
  priorFaceLogged.clear();
  // 2026-12-02：薄预估缓存/指纹随新局清（新局内容可能恰好与上一局首拍相同）。
  quickDamageCache.clear();
  // 2026-12-02：实测对位日志去重随新局清（同一对位跨局不应吞掉本局首条）。
  observedPairHitLogged.clear();
  observedPairAuditLogged.clear();
  // ADR-447 P1a：内容键非单调（D2 落地后尤其），新局必须清预览缓存并重置计数。
  previewHashCache.clear();
  resetPreviewInstrumentation();
  quickDamagePrevParts = null;
  // 2026-11-04：共鸣魔法补注账随新局清（上一局的愿力强化不得跳过新局的补注）。
  engineResonanceApplied = '';
  enemyPins.clear();
  // ADR-351 B10（Batch C）：钉选回流态随新局清（钉选不跨局保留，ADR-118 D3 同口径）。
  panelFocusPins.my = null;
  panelFocusPins.enemy = null;
  // ★ ADR-404 G+H：推断页选中槽同口径随新局清。
  stripFocusPins.my = null;
  stripFocusPins.enemy = null;
  // 2026-10-15 实机批 #8（「对局结束面板残留：回合 0 但场面/军师/速度线还在」）：
  // 边界重置此前只清快照/覆盖层，**军师缓存未清** ⇒ 残留上局建议；补清 + 推清空卡
  //（展示面立即归零，不等下一轮 tick）。
  planLineCache = null;
  planLineLogSig = '';
  planPriorLogSig = '';
  planReplanAdvice = null;
  adviceData = null;
  // 2026-12-23：深度档接管覆盖随新局/会话重置清（特性归属不跨局同款口径）。
  deepPickOverride = null;
  // 2026-12-23 命中素材批：预测 pending 与去重键随新局清（观测不跨局）。
  resetPredictionRows();
  enemyActionValuesData = null;
  skillUsageForActive = null;
  skillUsagePetName = '';
  bestPlayText = '';
  adviceDegraded = false;
  adviceComputePending = false;
  // F-43⑤：推送签名/合并窗随新局复位（上局签名不得吞掉新局首推）。
  lastPushedMirrorJson = '';
  mirrorPushPendingJson = null;
  if (mirrorPushFlushTimer !== null) {
    window.clearTimeout(mirrorPushFlushTimer);
    mirrorPushFlushTimer = null;
  }
  // F-84（2026-10-16 用户口径 + 实机日志铁证）：边界「清屏」**不再以空战斗卡走数据通道**。
  // 旧实现（2026-10-15 为空卡 `pushClearedBattleCard`）：空卡与真实数据同通道，浮窗无法区分
  // 「清屏」与「内容」，会把空卡当数据 setBattleVisible(true)，并在 starter 期把阶段翻到
  // battle（实机 17:24:48：匹配到即自动弹出战斗浮层 + 首发面板整局不可达）；200ms 尾沿合并窗
  // 还让清屏卡晚于 teardown 到达 ⇒ 手动结束后面板复活（实机 17:29:32）。改走 hide 通道
  // （清内容 + 阶段回 idle + 无其他面板时真隐藏），与结算/停止既有 hide 同源、幂等。
  clearBattleCardForBoundary('边界重置');
}

/**
 * 边界清屏（结算 / 新局 / 停止同源，**F-84 由「推空卡」改为「发隐藏」**）：清内容 + 阶段
 * 回 idle + 无其他面板时真实隐藏窗口（浮窗 `EV_OVERLAY_BATTLE_HIDE` 监听器语义）。
 * 改道原因见调用点注释；幂等——hide 监听器可重复到达，重复调用无副作用。
 */
function clearBattleCardForBoundary(reason: string): void {
  void hideBattleOverlay().catch(() => {});
  diagLog('panel', `边界清屏（${reason}）：hide 通道清战斗卡（F-84，空卡通道退役）`);
}
let myAction: PlannedAction | null = null;
let enemyAction: { type: 'skill' | 'switch'; index: number } | null = null;
const enemyPins = new Set<string>();
/**
 * 人工纠偏血量（对齐参考端 fieldState.correctHp → hpSource=manual）。
 * 两侧语义不对称（同识别层标定档）：我方为当前血量**绝对值**（不设 0-100 上限），
 * 敌方为**百分比**（0-100）。
 * 2026-10-19：**按精灵名**存（旧实现按侧存单值，换人后新宠继承上一只血量）。
 */
interface HpOverride {
  value: number;
  name: string;
  /** 写入时刻（2026-10-19）：换下再换上的旧纠偏值不得复用（视觉链持续写新值）。 */
  at: number;
  /** 2026-10-19：屏幕「N/M」的 M（视觉最大真值；优先于本地配置/协议快照的 max）。 */
  max?: number;
}
const hpOverrides: { my?: HpOverride; enemy?: HpOverride } = {};

/** 纠偏值归属名解析（无 action.name 时回落到当前出战名；两源皆空 = 不写，避免套错宠）。 */
/** F-163 不变量留痕去重（每个侧|名 只记一次）。 */
const identityInvariantLogged = new Set<string>();

function currentDisplayActiveName(side: 'my' | 'enemy'): string {
  const t = getProtocolSideTruth(side);
  if (t?.activeName) return t.activeName;
  if (!lastSnapshot) return '';
  const homeIdx = typeof lastSnapshot.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
  const view = lastSnapshot.sides[side === 'my' ? homeIdx : 1 - homeIdx];
  const idx = typeof view?.current_idx === 'number' ? view.current_idx : 0;
  return view?.pets?.[idx]?.name ?? '';
}
/** 人工纠偏伤害（技能名 → 纠偏值；对齐参考端 setSkillDisplayDamage） */
const damageOverrides = new Map<string, number>();
/** AI 军师缓存（requestAdvice 异步计算；thinking 态先行推送） */
let adviceData: OverlayAdvice | null = null;

/**
 * 2026-12-23 深度档直接接管：当前决策点的 LLM 选招覆盖（协议宣告口径同 traitName 通道——
 * 只在「同一决策点 + 动作仍在合法集」时生效；换点/换局/回落自动失效）。
 * 用户拍板（2026-12-23）：设置页文案承诺「LLM 在引擎合法动作集内选招，非法自动回落引擎」
 * 自本批兑现——auto 第二意见的 llm_pick 写回主卡（带来源标注 + 引擎建议并列）。
 */
let deepPickOverride: {
  turn: number | null;
  fingerprint: string | null;
  seq: number | null;
  llmPick: string;
  enginePick: string | null;
} | null = null;

/**
 * 2026-12-23 命中素材批：敌方预测观测落盘的 IO 安装 + 收束观察者（模块级一次性）。
 * - IO：appendRow → Tauri `append_enemy_prediction_row`（Rust 闸校验后落
 *   `enemy_prediction_rows.jsonl`）；失败静默（观测链不阻断建议主链）+ diagLog 留痕。
 * - 观察者：回合收束 → 敌方实际动作按「协议技能 id → 名 → 合法集 label 匹配」归一到
 *   引擎 action_id 空间（失败 = 不落 actual 行，诚实缺口不猜——L1-019）。
 */
installPredictionRowIo({
  nowMs: () => Date.now(),
  readSessionId: () => `display-${getDisplayEpoch()}`,
  readProtocolRound: () => {
    try {
      const round = getProtocolTruth().roundNo;
      return typeof round === 'number' ? round : null;
    } catch {
      return null;
    }
  },
  appendRow: (rowJson) => {
    void tauriInvoke('append_enemy_prediction_row', { row: rowJson }).catch((e) => {
      diagLog('advisor', `[预测行] 落盘失败（观测链静默）：${String(e).slice(0, 120)}`);
    });
  },
});
subscribeRoundClose((info) => {
  noteRoundCloseEnemy(info, enemyActionOfLine);
});

/**
 * 当前**敌方**合法动作集快照（enemyActionIdOfLine 的 label→action_id 匹配源；预测的
 * action_id 空间 = 敌方动作列同源，见 logEnemyActionValues）。空 = 引擎无活动会话，
 * 调用方按 null 不落行处理。
 */
function currentLegalActionsSnapshot(): Array<{ action_id: string; label: string }> {
  try {
    const homeIdx = typeof lastSnapshot?.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
    return battleLegalActionsEnvelope(1 - homeIdx).actions.map((a) => ({
      action_id: a.action_id,
      label: a.label,
    }));
  } catch {
    return [];
  }
}

/**
 * 敌方动作行 → 引擎 action_id + 展示名（合法集 label 匹配；失败 null 不落行）。
 * 2026-12-23：回合收束时引擎可能已切到下一拍（合法集不包含本回合实际动作），改为
 * 同时参考建议产出时刻的敌方合法动作快照；技能名优先 id→名，缺失回落行文「【…】」。
 */
let enemyLegalAtAdvice: Array<{ action_id: string; label: string }> = [];
function enemyActionOfLine(line: ProtocolActionLine): { actionId: string; name: string } | null {
  if (line.side !== 'enemy') return null;
  const seen = new Set<string>();
  const actions = [...currentLegalActionsSnapshot(), ...enemyLegalAtAdvice].filter((a) => {
    const k = `${a.action_id}|${a.label}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (actions.length === 0) return null;
  if (line.kind === 'switch') {
    // 换人行：label 形如「换人→X」（switchToName 结构化字段优先）。
    if (!line.switchToName) return null;
    const hit = actions.find((a) => a.label.includes(line.switchToName!));
    return hit ? { actionId: hit.action_id, name: `换人→${line.switchToName}` } : null;
  }
  if (line.kind === 'skill') {
    const skillNameFromText = line.text.match(/【(.+?)】/)?.[1] ?? '';
    const name =
      (line.skillId != null ? protocolSkillNameOf(line.skillId) : null) || skillNameFromText;
    if (!name) return null;
    const hit = actions.find(
      (a) => a.label === name || a.label.startsWith(`${name}｜`) || a.label === `${name}＋共鸣`,
    );
    return hit ? { actionId: hit.action_id, name } : null;
  }
  return null;
}

/**
 * 登记深度档 LLM 选招（advisorLlmPipeline 在 `deep_decision_validate` 校验通过后调用；
 * llmPick 为空 = 清除——回落/超时/作废）。fingerprint/turn 来自 LLM 输出所属决策点。
 */
export function noteDeepPickOverride(identity: {
  turn: number | null;
  fingerprint: string | null;
  seq?: number | null;
}, llmPick: string | null, enginePick: string | null): void {
  if (!llmPick) {
    if (deepPickOverride) {
      diagLog('advisor', `[深度档·接管] 清除（回落/作废）`);
      deepPickOverride = null;
    }
    return;
  }
  deepPickOverride = {
    turn: identity.turn ?? null,
    fingerprint: identity.fingerprint ?? null,
    seq: identity.seq ?? null,
    llmPick,
    enginePick,
  };
  diagLog(
    'advisor',
    `[深度档·接管] llm=${llmPick} 引擎=${enginePick ?? '-'} turn=${identity.turn ?? '-'}（写回主卡，标注 pickedBy=llm）`,
  );
}

/**
 * E4 敌方动作价值表（ADR-206 D4 · B5）：随军师建议同一拍刷新。
 *
 * 为什么跟 advice 一起算：建支付矩阵要跑 rollout（百毫秒级），只能放在已经
 * 让出渲染帧的那段同步计算里（computeAdvice 的 setTimeout）；随快照逐帧算会卡 UI。
 * null = 引擎无会话 / 矩阵不可构建 ⇒ 军师页右列标「暂无价值估算」。
 */
let enemyActionValuesData: EnemyActionValues | null = null;

/**
 * 敌方当前出战精灵的单技能携带率（ADR-206 D7 第一级）。
 *
 * 只在 `sample_sufficient=true` 时随 DTO 下发（阈值以下给百分比比不给更误导，L1-019）；
 * 未达闸 ⇒ 视图侧回落 BWIKI 参考 / 学习面。刷新点与军师建议同拍（每回合一次）。
 */
let skillUsageForActive: SkillUsageSnapshot | null = null;
let skillUsagePetName = '';
/** 我方最优打法一句话（军师搜索结果回填浮窗③） */
let bestPlayText = '';
/** 结算评价是否已回传（防重复，对齐参考端 _settlementSubmitted） */
let settlementSubmitted = false;
/** 对局结束评价回调（默认空实现；落库接线归对局页域，见会话记忆挂账） */
let onBattleEndSettled: ((rating: number, tags: string[]) => void) | null = null;
/** userAction 分发器是否已订阅事件桥 */
let dispatcherBound = false;

/** 本局数据降级（引擎错位 → 停发军师；M2 2-3/ADR-044 D3，poller 经 setAdviceDegraded 通知，P0-5 可同场复位） */
let adviceDegraded = false;
/** 降级理由（2026-11-01 报障 #53）：`skill_sync` = 技能面未落地（非引擎错位），面板文案区分。 */
let adviceDegradedReason: 'misalign' | 'skill_sync' | 'skill_uncalibrated' | null = null;
/** ADR-459 D5：停发审计去重键（原因/坐标变化才打一行 `[advice-audit]`）。 */
let lastAdviceAuditSig = '';
/** 军师计算在途标记（thinking 态期间忽略新触发，防重入叠加） */
let adviceComputePending = false;
/** ADR-460 D1：计算在途时又来新的计算请求 ⇒ 记一笔，算完立刻补算（旧实现在途直接返回 = 吞请求）。 */
let adviceRecomputeQueued = false;
/** ADR-460 D7：决策点事件序号，单调递增、不随会话复位（浮窗按它去重记审计行）。 */
let decisionEventSeq = 0;
/** ADR-460 D1：当前决策点（null = 无引擎身份 / 会话已复位）。 */
let decisionPoint: DecisionPointState | null = null;
/** ADR-474 D8：当前决策点存续期间最近一次读到的搜索模拟数（寿命摘要用；开新点即清）。 */
let decisionPointSims: number | null = null;
/** ADR-474 D8：敌方动作列上一次留痕的签名（内容没变不重复打）。 */
let lastEnemyActionLogSig = '';
/** 决策点评估的 trailing 去抖窗口（毫秒）：吸收同一拍内连续的真值注入 / step。 */
const DECISION_POINT_DEBOUNCE_MS = 150;
/**
 * ADR-452 S1（L1-020）：视觉阵亡写入面已退役——视觉只写 `visionConflicts`，不再写
 * 存活/阵亡字段。保留导出供旧汇总调用；恒空，避免旧调用点断裂（S2 删除）。
 */
export function getVisualFainted(): { my: string[]; enemy: string[] } {
  return { my: [], enemy: [] };
}

/** I18nText → 渲染文本（BE 键化消费点：镜像 DTO 承载字符串，渲染须在推送前完成） */
export function renderI18nText(text: I18nText): string {
  return i18n.t(text.key, text.params ?? {}) as string;
}

/** 出战精灵（side.current_idx 越界容错）。 */
function activePet(side: BattleSideView | null): BattlePetView | null {
  if (!side) return null;
  return side.pets[side.current_idx] ?? null;
}

/** HP 百分比（0-100 整数；max_hp≤0 容错为 0）。 */
function hpPercent(pet: BattlePetView | null): number {
  if (!pet || pet.max_hp <= 0) return 0;
  return Math.round((pet.hp / pet.max_hp) * 100);
}

/** 钳制为 0-100 整数（血条宽度 / 百分比展示用；**不适用于我方血量绝对值**）。 */
function clampPct(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** 军师/兜底共用的换人候选（存活且非当前出战）。 */
function switchOptions(side: BattleSideView | null): Array<{ p: BattlePetView; i: number }> {
  if (!side) return [];
  const out: Array<{ p: BattlePetView; i: number }> = [];
  side.pets.forEach((p, i) => {
    if (i !== side.current_idx && !p.fainted) out.push({ p, i });
  });
  return out;
}

/** 序列化单侧镜像（我方/敌方同构；技能「聚能」置顶但保留原索引）。 */
/**
 * ADR-401 批A：Rust `multiplier_evidence`（snake）→ DTO（camel；缺省/空 ⇒ null）。
 * 只读证据（矛盾观测的 obs/模型 比值），不参与配置解。
 */
function mapMultiplierEvidence(
  raw: EnemyBeliefSummary['multiplier_evidence'] | undefined,
): OverlayMultiplierEvidence | null {
  if (!raw || !Array.isArray(raw.items) || raw.items.length === 0) return null;
  return {
    samples: raw.samples,
    over: raw.over,
    under: raw.under,
    overMedianRatio: raw.over_median_ratio,
    underMedianRatio: raw.under_median_ratio,
    items: raw.items.map((it) => ({
      skill: it.skill,
      observed: it.observed,
      modelMin: it.model_min,
      modelMax: it.model_max,
      over: it.over === true,
      ratio: it.ratio,
    })),
  };
}

/** ADR-401 批A：乘区证据变化留痕去重（sig = 样本数 + 分侧中位）。 */
const lastMultiplierEvidenceSig = new Map<string, string>();

/** ADR-401 批A：乘区证据首见/变化留一行日志（不刷屏；报告 logTail 可回溯）。 */
function logMultiplierEvidence(petName: string, ev: OverlayMultiplierEvidence | null): void {
  if (!ev) return;
  const sig = `${ev.samples}|${ev.overMedianRatio ?? '-'}|${ev.underMedianRatio ?? '-'}`;
  if (lastMultiplierEvidenceSig.get(petName) === sig) return;
  lastMultiplierEvidenceSig.set(petName, sig);
  const parts: string[] = [];
  if (ev.over > 0 && ev.overMedianRatio != null) {
    parts.push(`超模型×${ev.overMedianRatio.toFixed(2)}（${ev.over} 次）`);
  }
  if (ev.under > 0 && ev.underMedianRatio != null) {
    parts.push(`低于模型×${ev.underMedianRatio.toFixed(2)}（${ev.under} 次）`);
  }
  const skills = [...new Set(ev.items.map((i) => i.skill).filter(Boolean))].slice(0, 4).join('/');
  diagLog(
    'panel',
    `[信念·乘区] 敌「${petName}」乘区证据 ${ev.samples} 条：${parts.join('、') || '-'}${skills ? `（技能 ${skills}）` : ''}——属性解停发，比值仅供归因（ADR-401）`,
  );
}

/** ADR-448 L0：性格/个体推断缺失审计去重。 */
const lastBeliefGapAudit = new Set<string>();
function auditBeliefConfigGap(b: EnemyBeliefSummary): void {
  if ((b.configs?.natures?.length ?? 0) > 0) return;
  const key = `${b.pet_name}|${b.has_belief}|${b.applied}|${b.contradictions}|${b.rejected}|${b.solution_count}|${b.last_reason}`;
  if (lastBeliefGapAudit.has(key)) return;
  lastBeliefGapAudit.add(key);
  diagLog(
    'panel',
    `[性格推断·缺失] pet=${b.pet_name || '-'} has_belief=${b.has_belief} applied=${b.applied}` +
      ` contradictions=${b.contradictions} rejected=${b.rejected} solutions=${b.solution_count}` +
      ` last=${b.last_reason || '-'} reason=no-configs（性格/个体无解或未入账）`,
  );
}

/**
 * 第 5 条（2026-10-13 用户反馈）：敌方性格/个体推算展示值——ADR-097 P2 信念解
 * （`battle_enemy_belief_summary`）的六维面板值区间包络。wasm 未就绪/无信念 ⇒ null（不猜）。
 */
function enemyBeliefForDisplay(): OverlaySideState['belief'] {
  try {
    const snap = lastSnapshot;
    if (!snap) return null;
    const homeIdx = typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
    const enemySide = 1 - homeIdx;
    const side = snap.sides[enemySide];
    let slot = side?.current_idx ?? 0;
    // 2026-10-20（F-182 实机「敌方首发帅帅魔偶，配置推断显示海豹船长」）：**配置推断的
    // 主视角必须跟协议出战名**——引擎 current_idx 在播种先验/换人帧可能滞后或指向先验
    // 首发（海豹船长），而协议已明确场上=帅帅魔偶。按名字在引擎 pets 里反查槽位，
    // 命中即用该槽信念；查不到（引擎尚未 upsert 真身）才回落 current_idx（不猜）。
    const protoActive = getProtocolSideTruth('enemy')?.activeName ?? '';
    if (protoActive) {
      const idx = (side?.pets ?? []).findIndex(
        (p) => typeof p?.name === 'string' && nameMatches(p.name, protoActive),
      );
      if (idx >= 0) slot = idx;
    }
    const b = battleEnemyBeliefSummary(enemySide, slot);
    if (!b) return null;
    auditBeliefConfigGap(b);
    // ADR-401 批A：乘区证据（只读；推断页展示 + 报告携带 + 变化留痕）。
    const multiplierEvidence = mapMultiplierEvidence(b.multiplier_evidence);
    logMultiplierEvidence(b.pet_name, multiplierEvidence);
    // 2026-10-18：**空态也返回**（hasBelief=false + 计数/原因）——旧实现无信念即 null，
    // 面板整块消失（用户「配置推算完全没有显示」）；现在至少能看到观测被拒/矛盾的原因。
    return {
      petName: b.pet_name,
      hasBelief: b.has_belief,
      applied: b.applied,
      contradictions: b.contradictions,
      rejected: b.rejected,
      lastReason: b.last_reason,
      solutions: b.solution_count,
      extremes: b.extremes,
      configs: b.configs ?? null,
      multiplierEvidence,
    };
  } catch {
    return null;
  }
}

/**
 * ADR-112 批：全槽位推算出口（用户口径「点底部阵容 chips 看对应精灵的推断配置，
 * 没有就没有」）——敌方 roster 每槽一条信念摘要（性格候选 + 个体区间 + 六维包络），
 * 无信念槽 = null（不猜不编）。面板 chips 点选消费。
 */
function enemyBeliefsBySlot(): OverlaySideState['beliefsBySlot'] {
  try {
    const snap = lastSnapshot;
    if (!snap) return undefined;
    const homeIdx = typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
    const enemySide = 1 - homeIdx;
    const pets = snap.sides[enemySide]?.pets ?? [];
    // 2026-10-18（推算点选错槽根因）：引擎敌方 pets 数组按先验首发**旋转**，而 UI 的
    // roster/chips 是**协议名单槽序**——旧实现直接按引擎下标返回 beliefsBySlot，点第 N
    // 槽看到的其实是另一只的信念。现按**协议名单名**对位到引擎宠再取信念（无命中 = null）。
    const roster =
      getProtocolSideTruth('enemy')?.rosterNames?.filter((n): n is string => !!n) ??
      pets.map((p) => p.name);
    return roster.map((name) => {
      const slot = pets.findIndex(
        (p) => typeof p?.name === 'string' && nameMatches(p.name, name),
      );
      if (slot < 0) return null;
      const b = battleEnemyBeliefSummary(enemySide, slot);
      if (!b) return null;
      auditBeliefConfigGap(b);
      // ADR-401 批A：乘区证据随槽携带（chips 点选/报告 beliefsBySlot 同源）。
      const multiplierEvidence = mapMultiplierEvidence(b.multiplier_evidence);
      logMultiplierEvidence(b.pet_name || pets[slot].name, multiplierEvidence);
      // 2026-10-18：空槽也返回（计数/原因随行；chips 点选后能看到「为什么还没推出来」）。
      return {
        name: b.pet_name || pets[slot].name,
        hasBelief: b.has_belief,
        applied: b.applied,
        contradictions: b.contradictions,
        rejected: b.rejected,
        lastReason: b.last_reason,
        solutions: b.solution_count,
        extremes: b.extremes,
        configs: b.configs ?? null,
        multiplierEvidence,
      };
    });
  } catch {
    return undefined;
  }
}

/**
 * 2026-12-25：对局记录敌方配置推断快照（局内观测/先验校准后的 belief 解集投影）。
 *
 * 用途：结算时落进本机 `opponentTeamSnapshot.pets[].inferred` 与云端上传
 * `adversaryObserved[].inferred`，让对局记录展示「识别到的全部信息」：
 * 性格候选（实际生效性格以观测推断为准，不展示可能被道具改过的协议 f7）+
 * 逐维个体区间（内部 0..60；前端按用户刻度 ÷6）+ 六维面板区间（引擎公式）。
 *
 * 时序纪律：必须在 `applyGameBoundaryCommon()`（清会话）**之前**调用；结算监听入口
 * 先抓一次。抓取前把 `0x132c` roster 的敌方 `hpMax` 作为 HP total 观测灌进信念
 * （最强约束：可直接钉死 HP 个体与性格 HP 方向），再读 `battle_enemy_belief_summary`。
 */
export interface EnemyInferenceSnapshot {
  solutions: number;
  applied: number;
  contradictions: number;
  seedSource: string | null;
  natures: Array<{ increased: string | null; decreased: string | null }>;
  ivRanges: Record<string, [number, number]>;
  statRange: { min: Record<string, number>; max: Record<string, number> } | null;
}

let settleEnemyInferencesBySlot: Array<EnemyInferenceSnapshot | null> = [];
let settleEnemyInferencesByName = new Map<string, EnemyInferenceSnapshot>();

/** 结算时点抓取敌方每槽推断快照（幂等覆盖；返回按协议名单槽序的数组）。 */
export function captureSettleEnemyInferences(): Array<EnemyInferenceSnapshot | null> {
  settleEnemyInferencesBySlot = [];
  settleEnemyInferencesByName.clear();
  try {
    const snap = lastSnapshot;
    if (!snap) return [];
    const homeIdx = typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
    const enemySide = 1 - homeIdx;
    const pets = snap.sides[enemySide]?.pets ?? [];
    const truthEnemy = getProtocolSideTruth('enemy');
    const roster =
      truthEnemy?.rosterNames?.filter((n): n is string => !!n) ?? pets.map((p) => p.name);
    // ① 0x132c roster 敌方 hpMax → HP total 观测（最强约束；只在结算拿到，此前 totals 队列
    //    在结算复位时丢失 ⇒ 历史实现从未消费过）。名称取协议名单原值（与 totals 消费同口径）。
    const hpRecs: Array<{ rowKey: string; enemySlot: number; hpTotal: number }> = [];
    roster.forEach((name, slot) => {
      const hp = truthEnemy?.hpByName?.[name];
      if (hp && typeof hp.hpMax === 'number' && hp.hpMax > 0) {
        hpRecs.push({ rowKey: `totals:hp:settle:${slot}`, enemySlot: slot, hpTotal: hp.hpMax });
      }
    });
    if (hpRecs.length > 0) {
      applyProtocolTotalsObservations(hpRecs);
      diagLog('panel', `[结算·推断快照] 敌方 hpMax totals 注入 ${hpRecs.length} 槽`);
    }
    // ② 逐槽读 belief 解集投影（按协议名单名对位引擎槽，与 beliefsBySlot 同单点）。
    for (let i = 0; i < roster.length; i += 1) {
      const name = roster[i];
      if (!name) continue;
      const slot = pets.findIndex(
        (p) => typeof p?.name === 'string' && nameMatches(p.name, name),
      );
      if (slot < 0) continue;
      const b = battleEnemyBeliefSummary(enemySide, slot);
      if (!b || !b.has_belief) continue;
      const cfg = b.configs;
      const natures = Array.isArray(cfg?.natures)
        ? cfg!.natures.map((n) => ({ increased: n.increased ?? null, decreased: n.decreased ?? null }))
        : [];
      const ivRanges: Record<string, [number, number]> = {};
      if (cfg && cfg.iv_ranges && typeof cfg.iv_ranges === 'object') {
        for (const [k, v] of Object.entries(cfg.iv_ranges)) {
          if (Array.isArray(v) && v.length >= 2 && typeof v[0] === 'number' && typeof v[1] === 'number') {
            ivRanges[k] = [v[0], v[1]];
          }
        }
      }
      const statRange =
        b.extremes && b.extremes.min && b.extremes.max
          ? {
              min: { ...(b.extremes.min as Record<string, number>) },
              max: { ...(b.extremes.max as Record<string, number>) },
            }
          : null;
      if (natures.length === 0 && Object.keys(ivRanges).length === 0 && !statRange) continue;
      const item: EnemyInferenceSnapshot = {
        solutions: typeof b.solution_count === 'number' ? b.solution_count : 0,
        applied: typeof b.applied === 'number' ? b.applied : 0,
        contradictions: typeof b.contradictions === 'number' ? b.contradictions : 0,
        seedSource: typeof b.seed_source === 'string' && b.seed_source ? b.seed_source : null,
        natures,
        ivRanges,
        statRange,
      };
      settleEnemyInferencesBySlot[i] = item;
      settleEnemyInferencesByName.set(name, item);
      diagLog(
        'panel',
        `[结算·推断快照] 敌槽${i} ${name}：解=${item.solutions} 性格候选=${item.natures.length} 个体维=${Object.keys(item.ivRanges).length} 面板=${statRange ? '有' : '无'}（seed=${item.seedSource ?? '-'}）`,
      );
    }
  } catch (e) {
    diagLog('panel', `[结算·推断快照] 抓取异常（忽略）：${String(e)}`);
  }
  return settleEnemyInferencesBySlot;
}

/** 取已抓取的结算推断（按协议槽序或名单名；未抓/无解 ⇒ null）。 */
export function getSettleEnemyInference(
  key: number | string,
): EnemyInferenceSnapshot | null {
  if (typeof key === 'number') return settleEnemyInferencesBySlot[key] ?? null;
  return settleEnemyInferencesByName.get(key) ?? null;
}

/** 新局/边界复位清空结算推断缓存（防跨局残留进下一次记录；L1-019）。 */
export function clearSettleEnemyInferences(): void {
  settleEnemyInferencesBySlot = [];
  settleEnemyInferencesByName.clear();
}

/** 愿力格「无预览条目」留痕去重（每侧/下标/名字一次，避免每帧刷屏）。 */
const wishPreviewMissLogged = new Set<string>();

// ── ★ ADR-377 G27-1（2026-11-21 用户裁定）：首领化形态名集合（图鉴懒加载一次） ──────
//
// 首领化形态只能由共鸣「进化之力」在对战内触发（图鉴 `isLeaderForm`：form_type =
// leader / variant_leader），而**一队只有一种共鸣魔法** ⇒ 出战宠是首领化 ⇒ 该队不可能
// 同时带「愿力强化」⇒ 浮窗该侧愿力格整体不参与分配（7 技上限亦同源）。
// 键 = petName（首领形态自有名，如「彩虹独角兽」而非家族名「白金独角兽」）。
// 图鉴不可用 ⇒ 集合空 ⇒ 判 false（不猜，L1-019；愿力格按旧口径保留）。
const leaderFormNames = new Set<string>();
let leaderFormLoading = false;
function ensureLeaderFormIndex(): void {
  if (leaderFormLoading) return;
  leaderFormLoading = true;
  void (async () => {
    try {
      const cat = await loadPetCatalog();
      for (const fam of cat) {
        for (const fm of fam.forms ?? []) {
          if (!isLeaderForm(fm)) continue;
          if (fm.petName) leaderFormNames.add(normalizeNameForLookup(fm.petName));
        }
      }
    } catch {
      /* 图鉴不可用：不做首领化判定（消费端按未判定处理，不猜） */
    }
  })();
}

/** 出战名是否为首领化形态（名字归一后整名命中；别名/昵称/未加载 ⇒ false 不猜）。 */
function isLeaderFormActive(activeName: string): boolean {
  ensureLeaderFormIndex();
  const n = normalizeNameForLookup(activeName);
  return n !== '' && leaderFormNames.has(n);
}

// ── ADR-404 D：奉献相关性索引 ────────────────────────────────────────────────
//
// 用户口径（2026-11-24）：「只有队伍里的精灵有奉献相关的特性或技能（不管是观测还是可能
// 携带的都算）才会呈现奉献的层数统计面板。」
//
// - **名单** = 引擎规则能力导出 `battleDevotionRelatedNames`（声明了 Devotion 能力的技能 /
//   特性效果实现）——本文件不含任何名单字面量（L1-018）；
// - **学习面 / 特性** = 图鉴（「可能携带」）；**已观测携带** = 出战位技能面（协议 + 引擎）；
// - 异步装载同 `leaderFormNames` 模式：未就绪 ⇒ 不判相关（不猜、不回退自备名单），
//   就绪后下一次 DTO 重建即生效。
const devotionPetFacts = new Map<string, { learnset: string[]; traits: string[] }>();
let devotionNames: DevotionRelatedNames | null = null;
let devotionIndexLoading = false;
let devotionNamesMissingLogged = false;
function ensureDevotionIndex(): void {
  if (devotionIndexLoading) return;
  devotionIndexLoading = true;
  void (async () => {
    try {
      const [catalog, skillCatalog] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
      const names = battleDevotionRelatedNames();
      if (!names) {
        if (!devotionNamesMissingLogged) {
          devotionNamesMissingLogged = true;
          diagLog('panel', '[奉献] 引擎未导出奉献名单（wasm 未就绪 / 旧产物）⇒ 奉献面板按旧口径处理，不回退自备名单');
        }
        return;
      }
      const skillNameById = new Map(skillCatalog.map((s) => [s.id, s.name] as const));
      for (const fam of catalog) {
        for (const fm of fam.forms ?? []) {
          // 学习面技能 id → 协议权威名（图鉴旧名与引擎名有不一致的前科），回落图鉴名。
          const learnset = (fm.skills ?? [])
            .map((link) => protocolSkillNameOf(link.skillId) ?? skillNameById.get(link.skillId) ?? null)
            .filter((n): n is string => !!n);
          const traits = [fm.trait?.name, fm.leaderTraitName].filter(
            (n): n is string => typeof n === 'string' && n !== '',
          );
          // 键 = 物种名（家族名 / 形态自有名），与 roster.speciesName 同一归一口径。
          for (const key of [fam.name, fm.petName]) {
            const k = normalizeNameForLookup(key ?? '');
            if (k) devotionPetFacts.set(k, { learnset, traits });
          }
        }
      }
      devotionNames = names;
      diagLog(
        'panel',
        `[奉献] 相关性索引就绪：引擎名单 ${names.skills.length} 技 / ${names.traits.length} 特，图鉴 ${devotionPetFacts.size} 键`,
      );
    } catch {
      /* 图鉴不可用：不做奉献相关性判定（不猜，L1-019） */
    }
  })();
}

/** 一侧队伍的奉献相关性（未就绪 / 无证据 ⇒ 不发键）。 */
function devotionRelevanceFields(
  roster: Array<{ name: string; speciesName?: string }>,
  activeName: string,
  activeSkillNames: ReadonlyArray<string>,
): { devotionRelevant?: boolean; devotionSource?: string } {
  ensureDevotionIndex();
  if (!devotionNames) return {};
  const hit = sideDevotionHit(
    roster.map((r) => ({
      pet: r.name,
      facts: {
        // 已观测携带只对**出战位**成立（场下精灵的携带面走「可能携带」= 学习面）。
        carried: r.name === activeName ? activeSkillNames : [],
        ...(devotionPetFacts.get(normalizeNameForLookup(r.speciesName ?? r.name)) ?? {
          learnset: [],
          traits: [],
        }),
      },
    })),
    devotionNames,
  );
  return hit ? { devotionRelevant: true, devotionSource: describeDevotionHit(hit) } : {};
}

/**
 * ★ 用户口径（2026-12-01）：**敌方**奉献面板按「敌方 6 只的常见技能前 10 是否含奉献
 * 消费技（啃咬 / 虫群）」判定——不再用学习面「可能携带」（那样敌方几乎恒亮空区）。
 *
 * 数据源 = 训练参考 `scenes.pvp.skills`（携带样本计数，DBT-DATA-019）；名单 = 引擎
 * `devotionConsumers`（L1-018 不自备字面量）。数据未就绪 ⇒ 不发键（不显示，不猜）。
 */
function enemyDevotionRelevanceByCommonSkills(
  roster: Array<{ name: string; speciesName?: string; form?: string }>,
): { devotionRelevant?: boolean; devotionSource?: string } {
  ensureDevotionIndex();
  const consumers = devotionNames?.consumers ?? [];
  if (consumers.length === 0 || !usageTrainingData) return {};
  const pets = roster.map((r) => {
    const petKey = bareName((r.speciesName ?? r.name) || r.name);
    const formName = r.form ?? '';
    const form =
      (formName ? usageFormByKey?.get(`${petKey}|${bareName(formName)}`) : undefined)
      ?? usageFormByPet?.get(petKey)
      ?? usageFormByPet?.get(bareName(r.name));
    if (!form) return { pet: r.name, commonSkills: [] };
    const ref = getFormTrainingRef(usageTrainingData, form);
    return {
      pet: r.name,
      commonSkills: topCommonSkillNames(ref?.scenes?.pvp?.skills ?? [], 10),
    };
  });
  const hit = sideDevotionHitByCommonSkills(pets, consumers.map((c) => c.name));
  return hit ? { devotionRelevant: true, devotionSource: `常见技能前10「${hit.name}」` } : {};
}

/**
 * ★ ADR-423 D1：技能项的实际伤害字段（协议 et=4 直读；无观测 ⇒ 不出现该键）。
 *
 * 只做形状转换（去掉 skillId/actorSlot 等账本内部字段）：数值本身由 Rust 单源聚合，
 * 此处禁止重算/累加（L1-016）。
 */
/**
 * ★ ADR-423 D2：能力矩阵结论 → **一句**用户可见文案（结论式降级，禁止原因罗列）。
 *
 * 口径（用户 2026-11-27 问题 4）：先说「这个模式/场景能不能给」，再说过哪些功能停了；
 * 不写「可能原因：A/B/C」让用户自己猜。文案随镜像下发（浮窗是独立 WebView，读不到主窗 i18n）。
 */
export function capabilityConclusionText(
  cap: { mode?: string; conclusion?: string } | null | undefined,
): string {
  switch (cap?.conclusion) {
    case 'no_turn_stream':
      // 不声明模式（结算前 mode 不可判；供给区来自机幕方舟宠的特性，不是模式信号）。
      return '本局未收到回合流（PVE/本地演算或采集未接上均可能）：军师停发，预估/伤害按实际到达的数据呈现；名单与供给正常';
    case 'local_simulation':
      // 旧包兼容（1.1.2 早期候选车发过该码）；语义并入 no_turn_stream。
      return '本局未收到回合流：军师停发，预估/伤害按实际到达的数据呈现；名单与供给正常';
    case 'no_session_key':
      return '尚未接入会话密钥：协议数据缺口（不是模式问题）——军师停发，按提示重启客户端登录';
    case 'stream_stalled':
      return '回合流已停滞（超过 90s 无新帧）：军师与预估暂停，等待链路恢复';
    case 'waiting_turn_stream':
      return '正在等待回合流（开局窗口内）：军师暂不可用';
    case 'turn_stream_active':
      return '回合流正常';
    default:
      return '证据不足：军师建议停发（不做无据推演）';
  }
}

/**
 * ADR-444 D4.2/D4.4：给技能行挂「当前对位实测」+ 呈现解析结果。
 *
 * 主值不写回 `mostLikely`（推断页只呈现预估，用户 2026-11-28 口径）；HUD 伤害 chips
 * 走 `damagePresentation`（实测可用 ⇒ 协议优先）。身份匹配 = 协议名单槽 + 名字兜底。
 */
/** 实测对位日志去重（同一对位/技能只留一行；新局清空——2026-12-02）。 */
const observedPairHitLogged = new Set<string>();
const observedPairAuditLogged = new Set<string>();

function attachObservedDamage(
  skills: OverlaySkillInfo[],
  side: 'my' | 'enemy',
  ownSlot: number | null,
  ownName: string,
  oppSlot: number | null,
  oppName: string,
): void {
  if (skills.length === 0) return;
  // 攻方身份不可判（无槽无名字）⇒ 不能把别人的实测挂到当前技能行。
  if (ownSlot == null && !ownName) return;
  const oppSide: 'my' | 'enemy' = side === 'my' ? 'enemy' : 'my';
  const norm = (s: string): string => (s || '').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, '');
  let attached = 0;
  for (const sk of skills) {
    const row = getProtocolObservedDamageForPair({
      actorSide: side,
      actorSlot: ownSlot,
      actorName: ownName,
      targetSide: oppSide,
      targetSlot: oppSlot,
      targetName: oppName,
      skillId: sk.skillId ?? null,
      skillName: sk.name,
    });
    if (!row) continue;
    attached += 1;
    const hitKey = `${side}|${ownSlot ?? '-'}|${oppSlot ?? '-'}|${sk.skillId ?? sk.name}|${row.round ?? '-'}|${row.damage}`;
    if (!observedPairHitLogged.has(hitKey)) {
      observedPairHitLogged.add(hitKey);
      diagLog(
        'panel',
        `[实测·对位] ${side} ${ownName || '-'}#${ownSlot ?? '-'}→${oppName || '-'}#${oppSlot ?? '-'}｜${sk.name} 实测 ${row.damage}（${row.round ?? '-'}回合；协议 actor=${row.actorSlot ?? '-'} target=${row.targetCluster ?? '-'}；roster ${row.actorRosterSlot ?? '-'}→${row.targetRosterSlot ?? '-'}）`,
      );
    }
    sk.observedDamage = row.damage;
    sk.observedRound = row.round;
    sk.observedTarget = row.targetName ?? null;
    sk.observedHits = row.hits;
    sk.observedAtMs = row.atMs;
    sk.observedActorAlive = row.actorAliveAtCast ?? null;
    sk.observedTargetAlive = row.targetAliveAtCast ?? null;
    const sameTarget =
      (oppSlot != null && typeof row.targetRosterSlot === 'number' && row.targetRosterSlot === oppSlot) ||
      (!!oppName && !!row.targetName && norm(row.targetName) === norm(oppName));
    const presentation = resolveDamagePresentation(
      {
        estimate:
          sk.mostLikely > 0
            ? {
                mostLikely: sk.mostLikely,
                hpPct: sk.hpPct,
                hpPctMin: sk.min > 0 ? sk.min : null,
                hpPctMax: sk.max > 0 ? sk.max : null,
              }
            : null,
        observed: {
          damage: row.damage,
          round: row.round,
          targetName: row.targetName ?? null,
          hits: row.hits,
          actorAlive: row.actorAliveAtCast ?? null,
          targetAlive: row.targetAliveAtCast ?? null,
          atMs: row.atMs,
        },
        sameTarget,
        // 防御技已记录 ⇒ 已知条件变化，不判模型错。
        knownConditionChange: row.defenseUsed === true,
      },
      side === 'my' ? 'my' : 'enemy',
    );
    sk.damagePresentation = {
      source: presentation.source,
      primary: presentation.primary,
      primaryPct: presentation.primaryPct,
      label: presentation.label,
      ...(presentation.secondary ? { secondary: presentation.secondary } : {}),
      ...(presentation.warning ? { warning: presentation.warning } : {}),
      ...(presentation.reason ? { reason: presentation.reason } : {}),
    };
  }
  // 2026-12-02：整对位一条都没挂上 ⇒ 打一次审计（side/slot/skill 哪层拒的），
  // 取代「实测没上屏但日志无痕」。按 对位+首技 去重，避免每拍刷屏。
  if (attached === 0) {
    const auditKey = `${side}|${ownSlot ?? '-'}|${oppSlot ?? '-'}|${skills[0].skillId ?? skills[0].name}`;
    if (!observedPairAuditLogged.has(auditKey)) {
      observedPairAuditLogged.add(auditKey);
      const audit = auditProtocolObservedDamageForPair({
        actorSide: side,
        actorSlot: ownSlot,
        actorName: ownName,
        targetSide: oppSide,
        targetSlot: oppSlot,
        targetName: oppName,
        skillId: skills[0].skillId ?? null,
        skillName: skills[0].name,
      });
      if (audit.rows > 0) {
        diagLog(
          'panel',
          `[实测·对位] 未命中 ${side} ${ownName || '-'}#${ownSlot ?? '-'}→${oppName || '-'}#${oppSlot ?? '-'}｜首技=${skills[0].name}｜账 ${audit.rows} 行｜原因 ${JSON.stringify(audit.reasons)}｜样例 ${JSON.stringify(audit.sample.slice(0, 2))}`,
        );
      }
    }
  }
}

/** ADR-451 D3：本侧每宠技能剩余冷却（`field_state.cooldowns` 直出；异常/旧 wasm ⇒ 空表）。 */
function skillCooldownsForSide(sideKey: 'my' | 'enemy'): Map<string, Record<string, number>> {
  try {
    const raw = battleReadFieldState();
    if (!raw) return new Map();
    const parsed = JSON.parse(raw) as {
      sides?: Array<{ pets?: Array<{ name?: string; cooldowns?: Record<string, number> }> }>;
    };
    const home = typeof lastSnapshot?.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
    const idx = sideKey === 'my' ? home : 1 - home;
    const pets = parsed.sides?.[idx]?.pets ?? [];
    const out = new Map<string, Record<string, number>>();
    for (const p of pets) {
      if (p?.name) out.set(p.name, p.cooldowns ?? {});
    }
    return out;
  } catch {
    return new Map();
  }
}

function buildSide(
  side: BattleSideView | null,
  fieldSource: string,
  overrideAbs: HpOverride | undefined,
  overridePct: HpOverride | undefined,
  damageByName: Map<string, number>,
  selected: PlannedAction | { type: 'skill' | 'switch'; index: number } | null,
  pinned: string[],
  resonanceMagicName: string | null,
  /** 批1 呈现层闭环：引擎伤害预览（按技能名匹配；空 = 无预览，回落威力/能耗展示）。 */
  preview: SkillDamagePreviewItem[],
  /** 2026-10-19：按技能威力索引的对侧听桥/硬门反伤范围（悬停展示用；缺省 = 不显示）。 */
  counterByPower?: Map<number, CounterDamagePreview | null>,
  /** 2026-10-19：对侧硬门固定 90 威力反伤（不随技能威力变化）。 */
  counterFixed?: CounterDamagePreview | null,
  /**
   * V39/V42：**本侧协议真值**（0x131a 技能池 + 0x132c 名单/出战簇；null/空 = 走引擎）。
   * 用户口径 2026-09-23：「浮窗没消费协议解析结果」——此为浮窗侧消费面入口：
   * - 技能区 = 协议实际技能池（含图鉴属性/威力/能耗），消除「敌方技能显示撞击」类误报；
   * - 存活面板 = 协议 6 只名单（消除引擎占位名「未知精灵2..6」）；
   * - 出战名 = 协议簇→名单名（视觉/导入队的错名不再上屏）。
   */
  proto?: ProtocolSideTruth | null,
  /** V42d：本侧标识（协议统一名单口径选择用；与 proto 同期传入）。 */
  sideKey: 'my' | 'enemy' = 'my',
): OverlaySideState {
  const pet = activePet(side);
  // ADR-114 A2（方案 A）：本侧愿力冲击替换——出战 creature 动态技能栏（131a wrapper
  // state f8/f73）命中 77000xx 变体即非 null；愿力强化仅当回合生效，栏内变体消失即
  // null。敌方侧 dyn 实测暂空（T5 终证后自然点亮）；无数据不显示（不猜）。
  const wishReplacement = (() => {
    const creatures = getProtocolBattleCreatures();
    if (!creatures) return null;
    const holders =
      sideKey === 'my'
        ? creatures.myOnField.length > 0
          ? [creatures.myOnField[0]]
          : []
        : creatures.enemy;
    for (const c of holders) {
      for (const d of c.dynamicSkills ?? []) {
        const label = wishVariantLabel(d.skillId);
        if (label) return { name: label.name, short: label.short, slot: d.slot };
      }
    }
    return null;
  })();
  // V42f（用户口径：血量真值取协议，视觉/引擎值不作计算真值）：
  // 协议 0x132c 有该出战精灵的 hp/hpMax ⇒ **以真值为准**；无真值才回落到引擎推断值。
  // 2026-10-19（实机「首回合显加油蟹/换人后名字不更新」）：出战名回退链禁止把**引擎下标**
  // 直接当名单槽读——播种按首发旋转后两者不同空间（槽表 my[3,4,5,0,1,2]）。链：
  // 协议出战名 → 引擎当前宠名（按名单名归一）→ 槽表反查名单槽 → 旧下标兜底。
  const normKey = (s: string): string => s.replace(/[​-‍﻿]/g, '').replace(/\s+/g, '');
  const activeLineup = proto ? getProtocolLineupNames(sideKey) : [];
  const enginePetName = (() => {
    const nm = pet?.name ?? '';
    if (!nm || nm.startsWith('未知精灵')) return '';
    return lineupNameFor(nm, activeLineup) || nm;
  })();
  // 2026-11-04（ADR-260 单一真相 · 实机 R4 反例）：协议出战名的**首选源 = Rust
  // BattleTruth 快照**（`getTruthActive`，ADR-260 仲裁结果），TS 侧 `proto.activeName`
  // 只作补充。实机 R4：真相=梦想三三，面板却显燃薪虫——因为下面还留着「协议 A 血 0 ⇒
  // 判已败 ⇒ 回落引擎当前宠」的老兜底，而引擎当前宠是配置推断出来的别家宠。
  // 口径（CORR-BATTLE-052③ 补齐）：**出战名只认协议真值**；协议没给就空态（待判定），
  // 不再用引擎/名单槽/旧败血启发式补——那些都是推断，会把别的宠当场上。
  const rustActiveName = getTruthActive(sideKey) ?? '';
  // ★ 2026-12-01（ADR-441 / C2）：TS 协议观察**晚于** Rust 快照读取 ⇒ 以 TS 为准。
  // 旧实现无条件 `rust || ts`，Rust 快照轮询慢 ⇒ 活宠换人面板滞后 3–7s（本局 12:17:50→57）。
  // 视觉补写不写时间戳（L1-020），死亡名两侧都不上屏（isDead 在合并里判）。
  const protoActiveName = chooseActiveName({
    rustName: rustActiveName,
    tsName: proto?.activeName ?? '',
    tsObservedAt: proto?.activeObservedAt ?? 0,
    rustSnapshotAt: getTruthSnapshotAt(),
    // ADR-444 D1.3：Rust 侧证据时刻（usec→ms）——比「快照读取时刻」更能代表 Rust 观察的新旧。
    rustObservedAt: (getTruthActiveInfo(sideKey)?.atUsec ?? 0) / 1000,
    isDead: (nm) => isProtocolPetDead(sideKey, nm),
  });
  // 2026-10-19（用户实机：化茧免疫后不萌化 / 赤子之心萌化&永久减能不上屏）：
  // 萌化由引擎 `add_moe_stacks` 执行退化（spec.name/六维/maxHp 全变），协议名单
  // 仍是原形态名。此处透传引擎真身与效果层，显示层在 moe>0 时优先
  // `engineActiveName`（头像/名称/六维），identity 仍用 `activeName`（协议真值）。
  const moeStacks = pet?.moe_stacks ?? 0;
  const engineDevolved = moeStacks > 0;
  const engineActiveName = pet?.name ?? '';
  // 2026-10-21（ID34 实机：开局名单正确，进对局后我方出战名变成名单里没有的「锤头鹳」）：
  // F-163 旧口径只留痕、仍把非法引擎名上屏——用户看到的是“自己的精灵变成别人”。
  // 现改为**显示兜底**：引擎名（归一后）不在协议名单且名单非空 ⇒ 该名不参与出战名回退链，
  // 让协议出战名/槽表名接管；非法名仍写日志（不掩盖上游），但绝不作为身份上屏。
  if (engineActiveName && activeLineup.length > 0) {
    const k = normKey(enginePetName || engineActiveName);
    const inRoster = activeLineup.some((n) => normKey(n) === k)
      || petEvolutionOriginalNames(sideKey, enginePetName || engineActiveName).length > 0
      || petAliasCandidatesFor(enginePetName || engineActiveName).length > 0;
    if (!inRoster && !identityInvariantLogged.has(`${sideKey}|${engineActiveName}`)) {
      identityInvariantLogged.add(`${sideKey}|${engineActiveName}`);
      diagLog(
        'panel',
        `[不变量] 引擎出战名「${engineActiveName}」不在协议名单（归一=${enginePetName || '-'}）——显示回退协议/槽表，原名仅留痕`,
      );
    }
  }
  const costReduction = pet?.trait_buffs?.costReduction ?? 0;
  const permanentCostReduction = pet?.trait_buffs?.permanentCostReduction ?? 0;
  // 2026-11-04（用户实机时间线澄清）：阵亡**强制换人间隙**里协议真值明确「无在场」
  // （`双方真值构建 my(6名/出战=-)`），玩家此时尚未选择换上谁。旧回退链会拿引擎当前宠
  // 补位——而引擎此刻仍指向**刚死的那只**（faint 日志「引擎出战=亡宠，等换人观测」）
  // ⇒ 面板把亡宠连同残血（实机 @17/401）和残留技能面当成在场显示。
  // 口径：死者名字**不得**作为出战名上屏（空态 = 待换人，诚实呈现）。
  const deadOrEmpty = (nm: string): boolean => !nm || isProtocolPetDead(sideKey, nm);
  // 出战名 = 协议真值单源（见上注）。死者不得上屏（阵亡名单 或 HP 归零）。
  // 协议缺席 ⇒ 空态「待判定」，**不用引擎当前宠/名单槽补位**（那是推断，会把别家宠当场上）。
  const resolvedActiveName = deadOrEmpty(protoActiveName) ? '' : protoActiveName;
  // 2026-10-19（实机「血量不更新/新宠继承上一只血量」）：纠偏值必须**按精灵**匹配——
  // 旧实现按侧存单值，换人后把上一只的绝对值/百分比直接套到新宠（白金独角兽继承
  // 乌拉塔 111、晶石蜗继承彩虹独角兽 24）。名字不匹配 ⇒ 不采纳（下一帧识别新宠再写）。
  const overrideMatches = (o: HpOverride | undefined): o is HpOverride =>
    !!o
    && resolvedActiveName !== ''
    && normKey(o.name) === normKey(resolvedActiveName)
    && Date.now() - o.at <= 12_000;
  const absOverride = overrideMatches(overrideAbs) ? overrideAbs.value : undefined;
  const pctOverride = overrideMatches(overridePct) ? overridePct.value : undefined;
  const protoHp = protoActiveName ? proto?.hpByName?.[protoActiveName] : undefined;
  const overrideHpMax =
    overrideMatches(overrideAbs) && typeof overrideAbs.max === 'number' && overrideAbs.max > 0
      ? overrideAbs.max
      : undefined;
  // 萌化退化后 maxHp 由引擎按退化阶重算：协议 hpMax 仍是原形态旧值，
  // 此时以引擎真值为准（否则血条按旧上限显示，看起来「没变化」）。
  const hpMax = overrideHpMax
    ?? (engineDevolved ? pet?.max_hp : protoHp?.hpMax)
    ?? pet?.max_hp
    ?? 0;
  // 人工纠偏两侧语义不对称：我方纠偏为**绝对值**（直接落 hp，百分比由 hp/hpMax 反推）；
  // 敌方只有**百分比**（hp 无真值，保持引擎值）。
  let hp = engineDevolved ? pet?.hp ?? protoHp?.hp ?? 0 : protoHp?.hp ?? pet?.hp ?? 0;
  let hpPct = hpPercent(pet);
  if (!engineDevolved && protoHp && protoHp.hpMax > 0) hpPct = Math.max(0, Math.min(100, Math.round((protoHp.hp / protoHp.hpMax) * 100)));
  // 2026-10-20（F-136② / F-126 口径收紧）：**协议有该宠血量时，视觉纠偏不再覆盖**——
  // 视觉绝对值/百分比降级为「协议缺席期间的补位」。旧实现无条件覆盖 ⇒ OCR 噪声
  //（本局 1/47/117/417 连跳）压过协议真值，且把 171 当上限写成 171/171「满血」。
  const protoTrusted = !!protoHp && protoHp.hpMax > 0;
  const applyAbsOverride = !protoTrusted && absOverride !== undefined;
  const applyPctOverride = !protoTrusted && pctOverride !== undefined;
  const hasOverride = applyAbsOverride || applyPctOverride;
  if (applyAbsOverride) {
    hp = Math.max(0, Math.round(absOverride));
    hpPct = hpMax > 0 ? clampPct((hp / hpMax) * 100) : 0;
  } else if (applyPctOverride) {
    hpPct = clampPct(pctOverride);
    // 2026-10-12 用户实锤「敌方血量从不更新（恒 384/384）」：百分比纠偏此前只写 hpPct，
    // hp 绝对值仍取协议快照初值（hpByName 是开局满血快照、局中不刷新）——战斗卡摘要
    // 与血条消费的是 hp，视觉纠偏等于被显示层丢弃。百分比必须回写换算后的绝对值。
    if (hpMax > 0) hp = Math.round((hpPct / 100) * hpMax);
  }
  // 预览按技能名匹配（对齐 Android applyDamagePreview 的槽位映射；镜像 skills 来自
  // 快照导出、预览 index 来自 runtime_skills，两索引空间可能错位，name 匹配安全降级）。
  // 2026-10-14：名字归一化匹配（零宽/空白同族病——精确匹配漏配 ⇒ 我方预估全空 ⇒
  // 显示回落威力/能耗，实机反馈）。键与查询同走归一（去零宽+去空白）。
  const previewByName = new Map(preview.map((p) => [normKey(p.name), p]));
  // 2026-10-31（用户报障「浮窗技能区没有愿力冲击」）：引擎决策期技能面可选键
  // `wish_strike`（boundary-common state_json；仅当前出战精灵、携带愿力强化 + 系别
  // 血脉时下发）。**不并入 skills 行数契约**——浮窗技能区单独成行（名/系别/能耗 +
  // 可用态）；旧快照无该键 ⇒ null（不渲染，与旧版本一致）。
  const wishStrike = (() => {
    // ADR-454 后续（2026-12-04 实机「我方没有愿力技能」）：引擎 current_idx 在出战阵亡后
    // 可能仍指向亡宠（等 et=13/替补首个施放），此时 `pet` 是尸体 ⇒ wish_strike 不挂、
    // 引擎视图也按尸体算。愿力格必须按**真值出战**取宠：引擎当前存活优先，否则回落
    // 协议 active 名对应的引擎行。
    const wishPet = (() => {
      if (pet && pet.fainted !== true) return pet;
      const truthActive = getProtocolSideTruth(sideKey)?.activeName ?? '';
      if (truthActive) {
        const hit = (side?.pets ?? []).find(
          (p) => typeof p?.name === 'string' && nameMatches(p.name, truthActive) && p.fainted !== true,
        );
        if (hit) return hit;
      }
      return pet;
    })();
    const w = wishPet?.wish_strike;
    if (!w) {
      // ★ ADR-451 D2（2026-12-03）：**引擎侧愿力视图接线**。
      // 旧实现只读快照 `wish_strike` 键，而 wasm `state_json` 从不写该键 ⇒ 我方愿力格
      // 永远为空，只能靠协议 `wishReplacement`（协议一断即消失）。现在直接调
      // `wish_strike_view`：属性由**实际血脉**决定（协议 f47 优先，引擎配置兜底），
      // 伤害/应对伤害/可用态同源；不可用显式留 reason，不猜。
      if (sideKey === 'my') {
        const homeIdx =
          typeof lastSnapshot?.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
        const creatures = getProtocolBattleCreatures();
        const creature =
          creatures?.myOnField?.[0] ??
          creatures?.my?.find((c) => typeof c.bloodElement === 'string' && c.bloodElement) ??
          null;
        const view = battleWishStrikeView(homeIdx, true, {
          bloodElement: creature?.bloodElement ?? null,
          resonance: resonanceMagicName,
          tieSeed: (lastSnapshot?.turn ?? 0) * 1000 + homeIdx,
        });
        const engineKey = `engine-wish|${sideKey}|${wishPet?.name ?? '-'}|${
          view?.available ? `on|${view.element_source ?? '-'}` : view?.excluded_reason ?? view?.reason ?? 'null'
        }`;
        if (!wishPreviewMissLogged.has(engineKey)) {
          wishPreviewMissLogged.add(engineKey);
          diagLog(
            'wish',
            view?.available
              ? `愿力视图就绪（引擎·血脉源）：my「${wishPet?.name ?? '-'}」${view.name} type=${view.type} src=${view.element_source} dmg=${view.damage ?? '-'} pct=${view.hp_percent ?? '-'} counter=${view.counter_damage ?? '-'} usable=${view.usable ?? '-'}`
              : `愿力视图不可用（引擎）：my「${wishPet?.name ?? '-'}」reason=${view?.excluded_reason ?? view?.reason ?? 'null'}（不猜属性/伤害）`,
          );
        }
        if (view?.available) {
          return {
            name: view.name ?? '愿力冲击',
            type: view.type ?? '',
            power: view.power ?? 0,
            energyCost: view.energy_cost ?? 0,
            usable: view.usable === true,
            ...(typeof view.index === 'number' ? { index: view.index } : {}),
            ...(typeof side?.resonance_uses_left === 'number'
              ? { usesLeft: side.resonance_uses_left }
              : {}),
            // ★ ADR-451 修正（2026-12-03 用户口径）：共鸣冷却 >0 ⇒ 愿力格灰显。
            // 只透传引擎直出值（旧 wasm 无该键 ⇒ 不灰显，行为不变）。
            ...(typeof view.resonance_cooldown === 'number'
              ? { cooldown: view.resonance_cooldown }
              : {}),
            ...(typeof view.damage === 'number' ? { damage: view.damage } : {}),
            ...(typeof view.hp_percent === 'number' ? { hpPct: view.hp_percent } : {}),
            ...(typeof view.hp_percent_min === 'number' ? { hpPctMin: view.hp_percent_min } : {}),
            ...(typeof view.hp_percent_max === 'number' ? { hpPctMax: view.hp_percent_max } : {}),
            ...(typeof view.counter_damage === 'number'
              ? { counterDamage: view.counter_damage }
              : {}),
            ...(typeof view.counter_hp_percent === 'number'
              ? { counterHpPct: view.counter_hp_percent }
              : {}),
            ...(typeof view.counter_hp_percent_min === 'number'
              ? { counterHpPctMin: view.counter_hp_percent_min }
              : {}),
            ...(typeof view.counter_hp_percent_max === 'number'
              ? { counterHpPctMax: view.counter_hp_percent_max }
              : {}),
          };
        }
        return null;
      }
      // ★ ADR-377 G27-6 取证闭环：引擎预览含愿力冲击（= 引擎侧已授予）但快照该宠无
      // `wish_strike` ⇒ 断在引擎快照/侧别（不是呈现层）。每侧一次留痕，下局可直接判。
      if (preview.some((p) => p.name.includes('愿力冲击'))) {
        const missKey = `${sideKey}|dto-missing|${wishPet?.name ?? '-'}`;
        if (!wishPreviewMissLogged.has(missKey)) {
          wishPreviewMissLogged.add(missKey);
          diagLog(
            'preview',
            `愿力面缺失：${sideKey}「${wishPet?.name ?? '-'}」引擎预览含愿力冲击，但快照无 wish_strike（查引擎侧别/序列化）`,
          );
        }
      }
      return null;
    }
    // ADR-313 D1：伤害按 `index` 与预览数组对齐（同一 `runtime_skills_for_side` 索引空间）。
    // 旧载荷无 `index` ⇒ 按名匹配（归一化，兼容旧 .so/wasm）；ADR-377 G27-6 起索引未中
    // 也按名回落（名字只做展示层归一），两者都无 ⇒ 只显示威力/能耗并留痕。
    const wishIndex = typeof w.index === 'number' ? w.index : undefined;
    const pv = pickWishStrikePreview(preview, { index: wishIndex, name: w.name });
    if (!pv) {
      const missKey = `${sideKey}|${wishIndex ?? '-'}|${w.name}`;
      if (!wishPreviewMissLogged.has(missKey)) {
        wishPreviewMissLogged.add(missKey);
        diagLog(
          'preview',
          `愿力冲击无引擎预览条目：${sideKey}「${w.name}」index=${wishIndex ?? '-'}；预览名集[${preview.map((p) => p.name).join('/')}]——只显威力/能耗，不猜伤害`,
        );
      }
    }
    return {
      name: w.name,
      type: w.type,
      power: w.power,
      energyCost: w.energy_cost,
      usable: w.usable === true,
      // CORR-RECOG-065 §4：共鸣剩余次数（=0 ⇒ 消费端不画愿力格；缺省 = 旧载荷按仍可能）。
      ...(typeof side?.resonance_uses_left === 'number'
        ? { usesLeft: side.resonance_uses_left }
        : {}),
      ...(wishIndex !== undefined ? { index: wishIndex } : {}),
      ...(pv
        ? {
            hpPct: pv.hp_percent,
            hpPctMin: pv.hp_percent_min,
            hpPctMax: pv.hp_percent_max,
            // ★ 2026-11-20：绝对伤害一并随附（技能行 typical 同口径；面板双口径显示）。
            damage: pv.damage,
            // ★ ADR-404 B：应对成功绝对值（技能格默认呈现应对值；与未应对值同构）。
            counterDamage: pv.counter_damage,
            counterHpPct: pv.counter_hp_percent,
            counterHpPctMin: pv.counter_hp_percent_min,
            counterHpPctMax: pv.counter_hp_percent_max,
          }
        : {}),
    };
  })();
  let skills: OverlaySkillInfo[] = [];
  // ★ 2026-12-23（ADR-514 修）：敌方协议面整面替换时附带先验候选技名（显示层兜底用）。
  let priorSkillNames: string[] = [];
  const protoSkillCount = proto?.skills.length ?? 0;
  const engineSkillCount = pet?.skills.length ?? 0;
  // 2026-10-19（实机滚雪球预估缺失）：协议池对出战宠可能只有 1~2 个施放技（不含携带 4 技）；
  // 只有协议面 **≥4 或比引擎更完整** 才用协议，否则用引擎（已按带入配置/协议恢复）——否则
  // DTO 只带 1~2 技，即使引擎已恢复 4 技，浮窗也拿不到其余技能的 preview/counter 字段。
  // 2026-10-20（F-173 实机「热砂/叶绿光束哪去了」）：**敌方侧例外**——引擎预填（聚能/撞击）
  // 是猜测，协议已观测（0x131a 携带 ∪ 实际施放）才是真值；旧启发式在 proto 1~3 技时让
  // 引擎 2 技胜出，回合动态已出现的技能从敌方技能区消失。敌方有协议面就用协议面。
  const useProtoSkills =
    protoSkillCount > 0
    && (sideKey === 'enemy' || protoSkillCount >= 4 || protoSkillCount >= engineSkillCount);
  if (useProtoSkills) {
    // ADR-473 诊断批：**整面替换**生效处留一行来源日志——技能面到底来自协议整面还是引擎
    // （展示面 4 技 vs 真值 7 技的误报排查靠它定位来源）。同簇同内容不重复打。
    if (sideKey === 'enemy') {
      const sourceCluster = proto?.activeCluster ?? 0;
      const sourceIds = (proto?.skills ?? []).map((ps) => ps.id);
      const sourceSig = `${getProtocolBattleEpoch()}:${sourceCluster}:${sourceIds.join(',')}`;
      if (!faceSourceLogged.has(sourceSig)) {
        faceSourceLogged.add(sourceSig);
        diagLog(
          'mirror',
          `[face·source] 敌方技能面整面替换为协议面：簇 ${sourceCluster} ${sourceIds.length} 技（来源 et=35/20 收束；使用率观测行保留在下拉）`,
        );
      }
      // ★ 2026-12-23（ADR-514 修）：协议面整面替换后，把引擎先验面（使用率 top-4 播种）
      // 里不在协议面的技名随 DTO 附带，供显示层兜底候选（不压协议/使用率来源）。
      // 正名经 canonSkillName，排除协议同名 + 占位技；全空时不带字段。
      // ★ ADR-544 D4（2026-12-25 实机）：换人瞬间协议已切新宠、引擎 current 仍停上一只
      // （13:12:13 卡瓦重→银月狼王：银月狼王 DTO 被挂上卡瓦重的 筛管奔流/冰雹/冰锥；
      // 13:13:02 银月狼王→布灵布灵：布灵布灵 DTO 被挂上 泥浆铠甲/地刺）——引擎技能面
      // 不属于当前协议出战宠时**不挂**（宁缺毋错，下一拍两边对齐再补）。
      const priorOwnerSame = engineActiveMatchesProtoActive({
        engineName: pet?.name ?? '',
        protoName: resolvedActiveName,
        engineEntityId: typeof pet?.entityId === 'number' ? pet.entityId : null,
        protoEntityId: getActiveCreatureEntity(sideKey),
        aliasesOf: (n) => petAliasCandidatesFor(n),
        sameName: nameMatches,
        speciesKey: (n) => normKey(resolveSpeciesName(n)),
      });
      const protoCanonNames = new Set((proto?.skills ?? []).map((ps) => canonSkillName(ps.name)));
      if (priorOwnerSame) {
        for (const sk of pet?.skills ?? []) {
          const nm = canonSkillName(sk.name);
          if (!nm || isPlaceholderSkillName(nm) || protoCanonNames.has(nm)) continue;
          if (priorSkillNames.includes(nm)) continue;
          priorSkillNames.push(nm);
        }
      }
      if (priorSkillNames.length > 0) {
        const priorSig = `${getProtocolBattleEpoch()}:${sourceCluster}:${priorSkillNames.join('/')}`;
        if (!priorFaceLogged.has(priorSig)) {
          priorFaceLogged.add(priorSig);
          diagLog(
            'mirror',
            `[face·prior] 敌方协议面附带先验候选 ${priorSkillNames.length} 技：[${priorSkillNames.join('/')}]`,
          );
        }
      }
    }
    // V42：协议真值技能池（0x131a 实际携带技能）——名/属性/威力/能耗取自协议+图鉴；
    // 伤害预估按技能名匹配引擎预览（槽位索引空间不同，名字匹配安全降级）。
    // 2026-10-14 实机批 item4：显示名经人工修正/协议段前缀（「应对！」「（X系）」）变换后
    // 与引擎预估名不同 ⇒ 名不中时按**技能 id 规范名**再查（协议段表 > 图鉴名）；仍不中
    // 才回落威力/能耗并留痕一次（「操作阶段预估回落」的名不匹配类根因即此）。
    skills = (proto?.skills ?? []).map((ps, index) => {
      const fixed = damageByName.get(ps.name);
      const canonical = PROTOCOL_BUILTIN_SKILL_NAMES[ps.id] ?? protocolSkillNameOf(ps.id) ?? '';
      // 2026-10-31（用户报障「愿力冲击不在技能伤害预估里」）：协议展示名带**系别后缀**
      //（「愿力冲击（恶系）」= 变体 id 专属），而引擎预览名为裸名「愿力冲击」（引擎侧
      // 按技能名注册应对效果，不带系别后缀）⇒ 前两轮匹配都落空，面板恒回落威力/能耗。
      // 去掉末尾「（X系）」再查一次（仅展示层名字归一，不参与任何数值推导）。
      const withoutElement = (s: string): string => s.replace(/（[^（）]*系）$/, '');
      const pv =
        previewByName.get(normKey(ps.name)) ??
        (canonical ? previewByName.get(normKey(canonical)) : undefined) ??
        previewByName.get(normKey(withoutElement(ps.name))) ??
        (canonical ? previewByName.get(normKey(withoutElement(canonical))) : undefined);
      // 人工修伤（fixDamage）改变直伤基数 ⇒ 不挪用引擎星陨构成（避免构成与主数字不一致）。
      const starfall = fixed === undefined ? starfallCellOf(pv) : null;
      const counterStarfall = fixed === undefined ? counterStarfallCellOf(pv) : null;
      if (!fixed && !pv && ps.name) {
        const missKey = `${ps.id}:${normKey(ps.name)}`;
        if (!previewMissLogged.has(missKey)) {
          previewMissLogged.add(missKey);
          diagLog(
            'preview',
            `预估名不匹配回落威力/能耗：展示「${ps.name}」#${ps.id} 规范「${canonical || '-'}」；预估名集[${preview.map((p) => p.name).join('/')}]`,
          );
        }
      }
      return {
        index,
        name: ps.name,
        skillId: ps.id,
        type: ps.type,
        ...(pv?.category ? { category: pv.category } : {}),
        // fixDamage 纠偏（人工实测值）优先；否则引擎预览最可能伤害。
        mostLikely: fixed ?? pv?.damage ?? 0,
        min: pv ? pv.hp_percent_min : 0,
        max: pv ? pv.hp_percent_max : 0,
        hpPct: pv ? pv.hp_percent : 0,
        counterDamage: pv?.counter_damage ?? 0,
        counterHpPct: pv?.counter_hp_percent ?? 0,
        counterHpPctMin: pv?.counter_hp_percent_min ?? 0,
        counterHpPctMax: pv?.counter_hp_percent_max ?? 0,
        counterCapable: pv?.counter_capable === true,
        selected: selected?.type === 'skill' && selected.index === index,
        power: ps.power,
        // 2026-10-20（落雷累计）：引擎实际计算用的有效威力 + 永久增量，
        // 不是图鉴基础威力（ps.power 恒 35 是用户看到「落雷没叠」的直接原因）。
        effectivePower: pv?.effective_power ?? ps.power,
        powerDelta: pv?.power_delta ?? 0,
        energyCost: ps.energyCost,
        ...(starfall ? { starfall } : {}),
        ...(counterStarfall ? { counterStarfall } : {}),
        ...(fixed !== undefined ? { fixed: true } : {}),
        ...(counterByPower?.get(pv?.power ?? ps.power)
          ? { counter: counterByPower.get(pv?.power ?? ps.power)! }
          : {}),
        ...(counterFixed ? { counterFixed } : {}),
      };
    });
  } else {
    (pet?.skills ?? []).forEach((sk, index) => {
      const fixed = damageByName.get(sk.name);
      const pv = previewByName.get(normKey(sk.name));
      const starfall = fixed === undefined ? starfallCellOf(pv) : null;
      const counterStarfall = fixed === undefined ? counterStarfallCellOf(pv) : null;
      skills.push({
        index,
        name: sk.name,
        type: sk.type,
        category: sk.category,
        // fixDamage 纠偏（人工实测值）优先；否则引擎预览最可能伤害。
        mostLikely: fixed ?? pv?.damage ?? 0,
        min: pv ? pv.hp_percent_min : 0,
        max: pv ? pv.hp_percent_max : 0,
        hpPct: pv ? pv.hp_percent : 0,
        counterDamage: pv?.counter_damage ?? 0,
        counterHpPct: pv?.counter_hp_percent ?? 0,
        counterHpPctMin: pv?.counter_hp_percent_min ?? 0,
        counterHpPctMax: pv?.counter_hp_percent_max ?? 0,
        counterCapable: pv?.counter_capable === true,
        selected:
          selected?.type === 'skill' && selected.index === index,
        power: sk.power,
        effectivePower: pv?.effective_power ?? sk.power,
        powerDelta: pv?.power_delta ?? 0,
        energyCost: sk.energy_cost,
        ...(starfall ? { starfall } : {}),
        ...(counterStarfall ? { counterStarfall } : {}),
        ...(fixed !== undefined ? { fixed: true } : {}),
        ...(counterByPower?.get(pv?.power ?? sk.power)
          ? { counter: counterByPower.get(pv?.power ?? sk.power)! }
          : {}),
        ...(counterFixed ? { counterFixed } : {}),
      });
    });
  }
  // 聚能固定置顶（对齐参考端 _buildSkillList；index 仍为原列表下标）
  skills.sort((a, b) => (a.name === '聚能' ? -1 : b.name === '聚能' ? 1 : 0));
  // ★ ADR-451 D3：技能剩余冷却（引擎 field_state.cooldowns 直出）——两支（协议/引擎）
  // 统一补齐；命中技能名或去「（X系）」后缀后的裸名。只写 >0，消费端据此灰显+角标。
  {
    const cdByPet = skillCooldownsForSide(sideKey);
    const cd = pet?.name ? cdByPet.get(pet.name) : undefined;
    if (cd && Object.keys(cd).length > 0) {
      skills = skills.map((s) => {
        const bare = s.name.replace(/（[^（）]*系）$/, '');
        const remaining = cd[s.name] ?? cd[bare] ?? 0;
        return remaining > 0 ? { ...s, cooldown: remaining } : s;
      });
    }
  }
  // 2026-10-20（F-173）：技能区**只呈现真实携带/观测技**——通用动作（聚能）、引擎占位
  // （撞击）、协议内部动作码（赋予效果用技能）与无语义占位名一律不上屏（旧实现把
  // 「赋予效果用技能」当成乌拉塔第 1 技）。
  // ★ ADR-351 P3 Batch C（2026-11-17）：原镜像生产侧自持的 `HIDDEN_DISPLAY_SKILL_NAMES`
  // 名单（第三副本，缺 pak 代号/「测试用」规则——P1 已登记过期）**删除**，过滤改走
  // 单源谓词 `skillNameGuards.isPlaceholderSkillName`（局12 口径；与 Rust
  // `placeholder_skills.rs` / Android `SkillNameGuards.kt` 同源，双端 fixture 一致性测试
  // 锁漂移）。薄壳保留原因：本处过滤的是 **DTO skills 富行面**（含 min/max/power 等
  // 快照字符串面无法承载的元数据），快照 `displaySkills`（Rust 单表直出）承接的是
  // 逐槽纯名面——两者数据形态不同，待技能富行面也下沉快照后本壳随之退役（收敛路径）。
  skills = skills.filter((sk) => !isPlaceholderSkillName(sk.name));
  // ★ ADR-369 全展（用户拍板：首领化 7 技不折叠）：动态技能栏（0x131a f8/f73，进化后
  // 7 技真值，经 morph 槽折叠后 ≤7）里**有而当前面没有**的技能补成面行——协议面通常只
  // 4 技（携带），首领化授予的额外 3 技只在动态栏 ⇒ 不补，「全展」也看不到它们。
  // 数值全部取协议 id 权威表（getProtocolSkillMeta）+ 引擎预览按名匹配；动态栏属于
  // **另一只**（换人后残留）时不补（名字必须与本拍出战一致，含物种桥）。
  {
    const dyn = getProtocolActiveDynamicSkills(sideKey);
    const dynNameOk = !!dyn.name && !!resolvedActiveName
      && (normKey(dyn.name) === normKey(resolvedActiveName)
        || normKey(resolveSpeciesName(dyn.name)) === normKey(resolveSpeciesName(resolvedActiveName)));
    if (dynNameOk && dyn.ids.length > 0) {
      let added = 0;
      for (const id of dyn.ids) {
        const meta = getProtocolSkillMeta(id);
        if (!meta?.name || isPlaceholderSkillName(meta.name)) continue;
        if (skills.some((s) => normKey(s.name) === normKey(meta.name))) continue;
        const pv = previewByName.get(normKey(meta.name));
        const starfall = starfallCellOf(pv);
        skills.push({
          index: skills.length,
          name: meta.name,
          type: meta.type,
          ...(meta.category ? { category: meta.category } : {}),
          mostLikely: pv?.damage ?? 0,
          min: pv ? pv.hp_percent_min : 0,
          max: pv ? pv.hp_percent_max : 0,
          hpPct: pv ? pv.hp_percent : 0,
          selected: false,
          power: meta.power,
          effectivePower: pv?.effective_power ?? meta.power,
          energyCost: meta.energyCost,
          ...(starfall ? { starfall } : {}),
        });
        added += 1;
      }
      if (added > 0) {
        diagLog('preview', `动态栏并入面（${sideKey} ${resolvedActiveName}）：+${added} 技（全展）`);
      }
    }
  }
  // ADR-456 P0：技能「本次施放新增异常层数」——按官方文案解析（含基础/应对两分支）。
  // P1 换完整引擎单技能预览后本段退役；解析不到 = 无 statusDelta（UI 标未计入）。
  skills = skills.map((s) => {
    const delta = parseSkillStatusDelta(getSkillMetaByName(s.name)?.description);
    return delta ? { ...s, statusDelta: delta } : s;
  });
  // 2026-10-19（实机「回合临近结束技能全变技能池」）：本帧技能面为空（池帧空档/边界）时
  // 沿用**本局该宠最近一次非空集合**，不得落图鉴学习面全量；会话边界清空。
  // 2026-11-12（局2 #3/#5）：**敌方引擎猜测面不入缓存**——敌方 useProtoSkills=false 时的
  // 面来自引擎预填/上一只的先验，写进逐宠缓存会把错面固化（换人后 B 挂 A 技能、跨宠
  // 技能残留的放大器）。我方引擎面=带入配置播种（真值），缓存照旧。
  let skillsCached = false;
  const cacheKey = lastSkillsKey(sideKey, resolvedActiveName);
  const cacheWriteAllowed = useProtoSkills || sideKey === 'my';
  if (resolvedActiveName) {
    if (skills.length > 0 && cacheWriteAllowed) {
      lastSkillsBySidePet.set(cacheKey, skills.map((s) => ({ ...s })));
    } else if (skills.length === 0) {
      const cached = lastSkillsBySidePet.get(cacheKey);
      if (cached && cached.length > 0) {
        skills = cached.map((s) => ({ ...s }));
        skillsCached = true;
      }
    }
  }
  const candidates = switchOptions(side);
  // 批8 存活状态面板（设计契约§三-8）：全 roster 名称+阵亡态。
  // 批 10：协议 dead_info / 横幅力竭的阵亡**覆盖**引擎态（引擎占位回合会与现实 diverge）；
  // V42：**名单优先协议真值**（0x132c 6 只）——引擎侧占位名（「未知精灵2..6」）不再上屏；
  // 阵亡态 = 覆盖层 ∪ 引擎同名阵亡；aliveCount（命格）保持引擎值（覆盖层无命格语义，不造近似）。
  const engineRoster = (side?.pets ?? []).map((p) => ({
    name: p.name,
    fainted: p.fainted,
    // ADR-340/ADR-350 C：战斗内当前等级（引擎三通道/协议 f91）；缺省回落静态等级。
    level: p.battleLevel && p.battleLevel > 0 ? p.battleLevel : p.level,
  }));
  /** ADR-223 P1-2：按名回查引擎侧原始 pet（取 nature_name 供 HUD「性格/个体」行）。 */
  const engineByName = new Map((side?.pets ?? []).map((p) => [p.name ?? '', p]));
  /** nature_name 可能为 null ⇒ 收窄成 string | undefined（缺值不补键）。 */
  const natureOf = (n: string): string | undefined => engineByName.get(n)?.nature_name ?? undefined;
  /** 按名回查等级：引擎 battleLevel（f91 注入后权威）→ 静态 level → 协议 f91。 */
  const engineLevelOf = (n: string): number | undefined => {
    const p = engineByName.get(n);
    if (!p) return undefined;
    return p.battleLevel && p.battleLevel > 0 ? p.battleLevel : p.level;
  };
  const protoLevelOf = (n: string): number | undefined => {
    const v = n ? proto?.levelByName?.[n] : undefined;
    return typeof v === 'number' && v > 0 ? v : undefined;
  };
  // ADR-260 P0-2（2026-11-02）：**协议死亡登记 > HP**——死亡原子（et=7/dead_info）是终态；
  // hpByNameAll 已在登记点归零，此处直接以死亡名单短路，消掉「死讯已到、HP 未刷新」窗口。
  const protoDeathsThisSide = new Set(getProtocolDeathNamesBySide(sideKey));
  const protoDead = (n: string): boolean => protoDeathsThisSide.has(n);
  // V42d：名单源 = 统一口径（恒 6 只，首发优先）；形态按名对齐（手选/协议皆按名并入）。
  const lineup = proto ? protocolLineupFor(sideKey) : null;
  // ★ ADR-364：物种桥（昵称/形态名 → 图鉴物种名）随 DTO 携带——浮窗生产者已退役，
  // 浮窗实例 resolveSpeciesName 恒空（7 槽位「同一只变两只」的机制性根因）。
  // 主窗解析、DTO 携带；不变时也带（消费端匹配键对称）。
  const speciesNameOf = (n: string): string => (n ? resolveSpeciesName(n) : '');
  const formLookup: Record<string, string> = { ...(proto?.formByName ?? {}) };
  if (lineup) {
    lineup.names.forEach((n, i) => {
      const f = (lineup.forms[i] ?? '').trim();
      if (n && f && !formLookup[n]) formLookup[n] = f;
    });
  }
  const hasProtocolLineup = (lineup?.names.length ?? 0) > 0;
  const roster =
    hasProtocolLineup
      ? (lineup?.names ?? []).map((name) => {
          // ADR-452 S4：阵亡 = 协议终态单源；引擎 fainted 只进 E 派生块，不参与并集。
          // 等级协议 f91 优先（ADR-338 真值），引擎等级仅作协议缺席时的派生回落。
          const level = protoLevelOf(name) ?? engineLevelOf(name);
          return {
            name,
            fainted: protoDead(name),
            ...(level ? { level } : {}),
            ...(speciesNameOf(name) ? { speciesName: speciesNameOf(name) } : {}),
            ...(formLookup[name] ? { form: formLookup[name] } : {}),
            // ADR-223 P1-2（走查）：HUD 左块「性格/个体」读 roster 两键，此前只在本文件
            // 另一处 DTO 透传 ⇒ HUD 恒拿不到。此处按名回查引擎侧性格 + 带入队个体文案，
            // 与 :2209-2211 同口径；缺数据不补键（HUD 侧条件渲染，不伪造）。
            ...(natureOf(name) ? { natureName: natureOf(name) } : {}),
            ...(importedIvTextByPet[name] ? { ivText: importedIvTextByPet[name] } : {}),
          };
        })
      : engineRoster.map((p) => ({
          name: p.name,
          // ADR-452 S4：无协议名单（非对局/协议未起）时保留引擎名作占位，但阵亡仍只认协议。
          fainted: protoDead(p.name),
          ...(p.level > 0 ? { level: p.level } : {}),
          ...(speciesNameOf(p.name) ? { speciesName: speciesNameOf(p.name) } : {}),
          ...(natureOf(p.name) ? { natureName: natureOf(p.name) } : {}),
          ...(importedIvTextByPet[p.name] ? { ivText: importedIvTextByPet[p.name] } : {}),
        }));
  // ★ 2026-12-15：敌方已观测共鸣魔法施放（et=29 角色技）且非愿力强化 ⇒ 一队一种共鸣
  // ⇒ 该队不可能带愿力强化 ⇒ 愿力格不画（ADR-313 D4；光合治愈 / 进化之力同义）。
  const observedResonance = sideKey === 'enemy' ? getObservedResonanceMagic('enemy') : null;
  const wishForbidden = observedResonance != null && observedResonance.skillId !== WISH_RESONANCE_SKILL_ID;
  return {
    rosterSource: hasProtocolLineup ? 'protocol' : 'engine_placeholder',
    // ADR-390：队伍级奉献累计（协议注入引擎后由快照带出；空 = 本局未见，不补 0）。
    // ★ 2026-11-28（用户「奉献层数不对」）：优先=**协议本局累计**（游戏内 ×N 同源）；
    // 该侧无协议观测（聚合缺席）才回落引擎值。两者不混加（口径不同，L1-019）。
    ...(() => {
      const protoDev = getProtocolDevotionsBySide()?.[sideKey];
      const chosen = protoDev && Object.keys(protoDev).length > 0 ? protoDev : side?.devotions;
      return chosen && Object.keys(chosen).length > 0 ? { devotions: { ...chosen } } : {};
    })(),
    // ★ ADR-404 D + 用户口径（2026-12-01）：我方按「携带/特性/学习面」判定；**敌方**按
    // 「6 只的常见技能前 10 是否含奉献消费技（啃咬/虫群）」判定——学习面几乎人人可学，
    // 用它会让敌方常驻空奉献区。
    ...(sideKey === 'enemy'
      ? enemyDevotionRelevanceByCommonSkills(roster)
      : devotionRelevanceFields(
          roster,
          resolvedActiveName,
          [...(pet?.skills ?? []).map((sk) => sk.name), ...(proto?.skills ?? []).map((sk) => sk.name)].map(
            (n) => protocolSkillNameToEngine(n),
          ),
        )),
    // 第 5 条（2026-10-13 用户反馈）：敌方性格/个体推算（ADR-097 P2 信念解区间；我方已知不推算）。
    ...(sideKey === 'enemy' ? { belief: enemyBeliefForDisplay(), beliefsBySlot: enemyBeliefsBySlot() } : {}),
    // V42d：协议出战簇名 > 协议名单**互校**后的引擎名（消「圣火迪莫」类视觉错形）> 引擎原值
    // 2026-10-19：回退链见函数头 resolvedActiveName（禁止用引擎下标直读名单槽——首发旋转后
    // 两索引不同空间，实机「首回合显加油蟹」「换人后名字不更新」即此）。
    activeName: resolvedActiveName,
    // ★ 2026-11-28：**出战槽（0 基）随 DTO 下发**——浮窗跟随换人/推断页取当前对不再靠
    // 名字匹配（昵称/物种/形态三套命名空间；敌方换人后名字未归一时恒 -1 ⇒ 不跟随的根因）。
    // ★ 2026-12-01（实机 12:18:29 阵亡后到 12:18:43 仍「实显 敌=恶魔狼(技5 命0)」）：
    // **阵亡槽不得作为显示焦点下发**——`clearStaleActiveOnDeath` 只清 activeName，slot 会
    // 留到下一只被观测（3–12s）；推断页优先信 activeSlot ⇒ 焦点/技能面钉在尸体上。
    // 引擎侧 current_idx 的阵亡回合保留由注入载荷负责（回放不变量），这里只收显示面。
    ...(typeof proto?.activeSlot === 'number'
      && proto.activeSlot >= 0
      && roster[proto.activeSlot]?.fainted !== true
      ? {
          activeSlot: proto.activeSlot,
          activeSlotBase: 0 as const,
          ...(proto.activeSource ? { activeSource: proto.activeSource } : {}),
          ...(proto.activeReason != null ? { activeReason: proto.activeReason } : {}),
        }
      : {}),
    // ★ ADR-364：出战名的物种桥（昵称「罗隐」→ 图鉴「翠顶夫人」）——浮窗按它与
    // roster.speciesName 对齐「同一只」（7 槽位/重复卡根因；见 speciesNameOf 注释）。
    ...(speciesNameOf(resolvedActiveName) ? { activeSpeciesName: speciesNameOf(resolvedActiveName) } : {}),
    // ★ ADR-377 G27-1（2026-11-21）：出战宠是否首领化形态（7 技上限 + 全队无愿力）。
    // 只发 positive（图鉴未加载/对不上 ⇒ 不发键，消费端按常规精灵处理——不猜）。
    ...(isLeaderFormActive(resolvedActiveName) ? { activeIsLeaderForm: true } : {}),
    // ★ ADR-377 G27-1：队伍级首领化证据（含已换下场的首领形态）——共鸣一队一种，
    // 出现过首领化 ⇒ 该队共鸣 = 进化之力 ⇒ 愿力格全队不参与（与「是否当前出战」解耦）。
    ...(roster.some((r) => isLeaderFormActive(r.name)) || isLeaderFormActive(resolvedActiveName)
      ? { hasLeaderForm: true }
      : {}),
    // ★ 2026-12-15（实机：敌方使用光合治愈后仍显示愿力冲击）：观测到敌方施放非愿力强化的
    // 共鸣魔法（et=29 角色技）⇒ 排除愿力强化 ⇒ 愿力格不画（ADR-313 D4）。
    ...(wishForbidden ? { wishForbidden: true } : {}),
    // ★ ADR-367（规则A 呈现联动，2026-11-20 用户裁定）：供给区 = 机幕方舟「狂欢开始」
    // 随机 3 只。方舟阵亡 ⇒ 引擎规则上随机宠不可再换入（switch_in_candidates 已强制），
    // 面板同步隐藏供给区尾部。锚定 = 图鉴物种名（speciesName 桥，免疫昵称/形态名）。
    ...(roster.some((r) => (r.speciesName ?? r.name) === '机幕方舟' && r.fainted)
      ? { supplyOwnerFainted: true }
      : {}),
    // 2026-10-20（F-153）：无协议出战证据 ⇒ 当前名来自播种先验/兜底，浮窗标「（先验）」。
    ...(protoActiveName ? {} : { activeGuess: resolvedActiveName !== '' }),
    // ADR-258：出战身份未确认（0x131a onField 非恰好 1 只）⇒ 技能/伤害/合法动作不得当场上。
    ...(isProtocolActiveUnconfirmed(sideKey) ? { activeUnconfirmed: true } : {}),
    // 萌化退化后协议形态名是原形态旧值，显示层改认引擎名（activeForm 置空避免括号错形）。
    ...(engineDevolved ? { engineActiveName } : {}),
    ...(moeStacks > 0 ? { moeStacks } : {}),
    ...(costReduction > 0 ? { costReduction } : {}),
    ...(permanentCostReduction > 0 ? { permanentCostReduction } : {}),
    // ADR-453 速度项（P3）：HUD 显示优先读 `stats_effective`（含特性/咕噜球/buff），
    // 基础 `stats` 只在旧 wasm 产物缺省时回落。伤害估算不走此字段（见 :648 警告）。
    engineStats: pet?.stats_effective ?? pet?.stats ?? null,
    // ADR-340 D3 → 2026-11-14 修订（85ea08f 实机反馈）：**等级常显**——f91（battleLevel）
    // 缺席时回落静态 level。旧口径「与静态 level 相同就不显示」作废：没被降级的精灵
    // battleLevel 缺席 ⇒ 面板一个 Lv 都不出（用户报「双方等级都没有」）。降层 ↓ 标记
    // 仍只在真实降层（levelDownStacks>0）时出现，不猜。
    // ★ 2026-11-17 局17（ADR-350 C）：第三回落 = 协议 f91 真值（proto.levelByName）——
    // 局17 实测引擎侧两键整局缺席（播种不带 level），f91 明明在 0x131a 每帧下发却只喂
    // 引擎不喂面板 ⇒ 双方整场零 Lv。按名回落（先引擎名后归一名，昵称/别名互通），敌我同构。
    ...(() => {
      const petLevel =
        (pet as { battleLevel?: number; level?: number; name?: string } | null | undefined) ?? undefined;
      let fromProto: number | undefined;
      for (const k of [petLevel?.name, resolvedActiveName]) {
        if (typeof k === 'string' && k) {
          const lv = proto?.levelByName?.[k];
          if (typeof lv === 'number' && lv > 0) {
            fromProto = lv;
            break;
          }
        }
      }
      const petBattle = typeof petLevel?.battleLevel === 'number' ? petLevel.battleLevel : undefined;
      const petStatic = typeof petLevel?.level === 'number' ? petLevel.level : undefined;
      const final = petBattle ?? petStatic ?? fromProto;
      return typeof final === 'number' ? { battleLevel: final } : {};
    })(),
    ...(typeof (pet as { levelDownStacks?: number } | null | undefined)?.levelDownStacks ===
      'number' && (pet as { levelDownStacks: number }).levelDownStacks > 0
      ? { levelDownStacks: (pet as { levelDownStacks: number }).levelDownStacks }
      : {}),
    // V42：出战形态（协议 confId → 图鉴 form；如「鸭吉吉 · 急急急鸭」）
    activeForm: engineDevolved ? '' : proto?.activeForm || '',
    hp,
    hpMax,
    hpPct,
    hpSource: hasOverride ? 'manual' : engineDevolved ? 'engine' : protoHp ? 'protocol' : fieldSource,
    hpConfidence: hasOverride ? 1.0 : 0.92,
    skills,
    // 2026-10-18（首回合技能面来源）：protocol = 0x131a 实际携带；engine = 队伍配置/
    // 引擎预填（首回合协议池尚未下发——用户「操作过才更新」的诚实标注面）。
    skillsSource: useProtoSkills ? 'protocol' : 'engine',
    ...(priorSkillNames.length > 0 ? { priorSkillNames } : {}),
    ...(isVisualSkillFaceActive(sideKey) ? { skillsVisual: true } : {}),
    ...(skillsCached ? { skillsCached: true } : {}),
    // 命格（命数）：**保持引擎 lives 值**——用户口径（2026-09-29）：阵亡扣的命格**不恒为 1**
    // （卡瓦重/帕尔萨斯/翼王等扣 >1），存活计数不等于命格。引擎 lives 此前恒卡初值的因 =
    // 协议死亡从未注入引擎（V53 注入断点修复后应真实变动）；V53 曾短暂改 roster 存活计数，
    // 即刻回退。命数取值入面板摘要留痕（取证面）。
    aliveCount: side?.lives ?? 0,
    roster,
    pinnedSkills: [...pinned],
    switchPetIndices: candidates.map((c) => c.i),
    // V42：换人候选名按**槽位序**改名（协议 0x132c 名单；引擎宠物索引 = 播种槽序，两者同空间）
    // ——索引保持引擎值（userAction 语义不变），仅显示名消费协议真值。
    switchPetNames: candidates.map((c) => {
      const names = proto ? getProtocolLineupNames(sideKey) : [];
      return names[c.i] ?? c.p.name;
    }),
    resonanceMagicName,
    canUseResonance: (side?.resonance_uses_left ?? 0) > 0 && (side?.resonance_cooldown ?? 1) === 0,
    // ADR-114 A2（方案 A）：愿力冲击替换提示（本侧出战 creature 动态技能栏 77000xx）。
    wishReplacement,
    // 2026-10-31：愿力冲击决策期技能面（引擎 state_json 可选键；缺省不渲染）。
    wishStrike,
  };
}

/**
 * 伤害预览缓存（批1 呈现层闭环）：key = 快照对象引用（battleStep 每回合返回新对象，
 * WeakMap 自动失效）。避免 pushCurrent 高频重推（fixHp/turnEcho/userAction）反复触发
 * Rust 全枚举（受击方 IV×性格 3750 组合/技能，L1-015）。
 */
type CachedPreviewBundle = {
  /** 缓存代次（见 `invalidateDamagePreviewCache`）。 */
  epoch: number;
  my: SkillDamagePreviewItem[];
  enemy: SkillDamagePreviewItem[];
  /** 2026-10-19：本侧技能被对侧听桥/硬门应对时的反伤（按技能威力索引）。 */
  counterForMySkills: Map<number, CounterDamagePreview | null>;
  counterForEnemySkills: Map<number, CounterDamagePreview | null>;
  counterFixedForMySkills: CounterDamagePreview | null;
  counterFixedForEnemySkills: CounterDamagePreview | null;
};

const previewCache = new WeakMap<BattleSnapshot, CachedPreviewBundle>();
/**
 * ADR-444 D5.1：内容哈希缓存——上下文没变（同一回合的重推/协议注入拍）直接复用，
 * 不再对双侧做 3750 组合全枚举。旧 wasm 无 `damage_context_hash` ⇒ 回落对象缓存。
 *
 * ADR-445 D3.5：键 = `ctxHash:beliefVersion`——信念解集收窄会改变 extremes ⇒ 预估
 * 区间随之变，但 `damage_context_hash` 只覆盖 BattleState、不含信念（独立复核
 * 2026-12-02 确认），旧键会吐旧区间。版本在 record/撤回/重放/**新局 reset** 时自增。
 */
const previewHashCache = new Map<string, CachedPreviewBundle>();

/**
 * ADR-445 D3.5：预估内容缓存键（导出供单测锁定键构成）。
 * ADR-457：追加 `settlementKey`——协议状态板覆盖后的回合末结算参与「合计/所需层数」，
 * 不入键会导致同一 ctxHash 下毒层变化仍吐旧数。
 */
export function previewCacheKeyOf(
  ctxHash: number,
  beliefRev: number,
  settlementKey = '0:0',
): string {
  return `${ctxHash}:${beliefRev}:${settlementKey}`;
}
/**
 * 2026-11-04：**原地改引擎态 ⇒ 预览必须重算**。
 *
 * 缓存键是快照对象引用，而「补注共鸣魔法 / 回写技能槽」这类写回不产生新快照
 * ⇒ 旧实现会一直吐修改前的预估（实机表现：愿力强化已进引擎，但面板/军师那一拍
 * 仍无愿力冲击）。改代次即可精确失效，不必伪造快照对象。
 */
let previewEpoch = 0;

/** 使全部伤害预估缓存失效（写回引擎态后调用；下一拍重算）。 */
export function invalidateDamagePreviewCache(reason = 'unknown'): void {
  previewEpoch += 1;
  // ADR-448 L0：代次自增原因留痕——回答「为什么每拍都 miss」。
  diagLog('preview', `[epoch] bump=${previewEpoch} reason=${reason}`);
}

/**
 * 2026-11-04（用户报障「合法动作里还是没有愿力强化」）：**协议共鸣魔法补注引擎**。
 *
 * 根因链：引擎播种发生在备战/开局（`mirrorBattleStart`），而共鸣魔法真值由协议
 * 0x132c f35 / 0x131a 给出，**晚于**播种；旧实现只从「已自动带入的队伍」读
 * magicId（`getImportedResonanceMagic`），未带入时恒空 ⇒
 * `side.team_spec.resonance_magic = None` ⇒ `has_resonance_magic()` false ⇒
 * 合法动作既没有 `+共鸣` 分支也没有 `resonance_only`，愿力冲击也不授予。
 *
 * 这里用 wasm `battle_override_state({resonance:[...]})` 原位补写（次数按
 * `resonance_max_uses` 同一张表初始化，已消耗不复活）。幂等：同名只写一次。
 */
let engineResonanceApplied = '';
export function applyProtocolResonanceToEngine(name: string): boolean {
  const n = name.trim();
  if (!n || n === engineResonanceApplied) return false;
  const out = battleOverrideState('protocol', JSON.stringify({ resonance: [{ side: 0, name: n }] }));
  if (!out) {
    diagLog('skill-panel', `共鸣魔法补注失败（无引擎会话/wasm 未就绪）：${n}`);
    return false;
  }
  engineResonanceApplied = n;
  invalidateDamagePreviewCache('resonance');
  // ADR-474 D8：共鸣补注直接写引擎会话，不经过快照采纳 / 镜像两个采样点——这里补采一次，
  // 否则这次写入造成的指纹变化会被记到下一个采样点名下（归因错位）。
  fingerprintTrace.sample('resonance');
  diagLog(
    'skill-panel',
    `引擎补注共鸣魔法：${n}（协议真值；合法动作 + 愿力冲击预览随之启用）`,
  );
  return true;
}
/** 2026-10-14 item4：预估名不匹配回落留痕去重（每 (id,展示名) 一次）。 */
const previewMissLogged = new Set<string>();
/**
 * ADR-473 诊断批：`[face·source]` 去重签名（键 = `簇:id列表`）——同一簇内容没变不重复打。
 * 随新局 / 会话重置清（见 resetBattleMirrorForNewGame / resetSessionState）。
 */
const faceSourceLogged = new Set<string>();
/**
 * ★ 2026-12-23（ADR-514 修）：`[face·prior]` 去重签名（键 = `纪元:簇:名/名…`），
 * 随新局 / 会话重置清（与 faceSourceLogged 同点）。
 */
const priorFaceLogged = new Set<string>();

/**
 * 取（或算一次）双侧伤害预览；wasm 未就绪/无会话 → 两侧空数组（无预览，安全降级）。
 *
 * ADR-414 AD-3（2026-11-26 复核 R-02）**不做推算**的落点说明：本函数是「引擎逐技预估」的
 * 共用计算口，既供**面板 DTO**（**确认观战**时必须为空 ⇒ 在 `snapshotToMirrorJson` 用
 * `derivationsAllowed()` 拦，不调本函数），也供**取证链**（ADR-172 伤害公式阶段证据
 * `观测值 vs 当时引擎预估`、`fixDamage` 段数换算）——取证链属 ADR-414 AD-2「机制修正 /
 * 伤害校验语料」开的口径，不是渲染推算，故本函数内部不加模式闸（否则会削掉语料证据）。
 */
export type PreviewCause =
  | 'mirrorTick'
  | 'pushCurrent'
  | 'snapshot'
  | 'observation'
  | 'fixDamage'
  | 'enemySwitch'
  | 'statusSkill'
  | 'unknown';

/** 2026-12-02 ADR-447 P1a：预览缓存命中/重算/淘汰计数（新局清零；纯诊断）。 */
const previewStats = {
  hit: 0,
  miss: 0,
  evict: 0,
  byCause: new Map<string, { hit: number; miss: number }>(),
  byTurn: new Map<number, { hit: number; miss: number }>(),
};
/** ADR-448 L0：预估缺失审计去重（side|pet|slot|skill|reason）。 */
const lastMissingPreviewAudit = new Set<string>();
/** DTO 装配总次数与耗时直方图（<50/50–100/100–300/300–1000/>1000ms；P1a 纯诊断）。 */
let dtoBuildTotal = 0;
const dtoBuildHist = [0, 0, 0, 0, 0];
/** 上一次 miss 的键逐项指纹（定位「哪一项输入每拍在变」；不参与缓存判定）。 */
let previewPrevParts: Array<[string, string]> | null = null;
function notePreviewStat(cause: PreviewCause, hit: boolean, turn?: number | null): void {
  const row = previewStats.byCause.get(cause) ?? { hit: 0, miss: 0 };
  if (hit) {
    previewStats.hit += 1;
    row.hit += 1;
  } else {
    previewStats.miss += 1;
    row.miss += 1;
  }
  previewStats.byCause.set(cause, row);
  const t = typeof turn === 'number' ? turn : -1;
  const trow = previewStats.byTurn.get(t) ?? { hit: 0, miss: 0 };
  if (hit) trow.hit += 1;
  else trow.miss += 1;
  previewStats.byTurn.set(t, trow);
}
function resetPreviewInstrumentation(): void {
  previewStats.hit = 0;
  previewStats.miss = 0;
  previewStats.evict = 0;
  previewStats.byCause.clear();
  previewStats.byTurn.clear();
  lastMissingPreviewAudit.clear();
  lastBeliefGapAudit.clear();
  previewPrevParts = null;
  dtoBuildTotal = 0;
  dtoBuildHist[0] = 0;
  dtoBuildHist[1] = 0;
  dtoBuildHist[2] = 0;
  dtoBuildHist[3] = 0;
  dtoBuildHist[4] = 0;
}
/** 预览路径归因：有信念且能出 extremes ⇒ 2 变体；否则 wasm 内 3750 全枚举（ADR-447 §1.2 A7）。 */
function previewPathInfo(snap: BattleSnapshot): {
  path: 'belief_extremes' | 'enum3750' | 'unknown';
  variants: number;
  solutions: number;
  enemySlot: number;
} {
  try {
    const homeIdx = typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
    const enemySide = 1 - homeIdx;
    const enemySlot = snap.sides[enemySide]?.current_idx ?? 0;
    const raw = battleEnemyBeliefSummary(enemySide, enemySlot);
    const b = raw ?? null;
    const solutions = typeof b?.solution_count === 'number' ? b.solution_count : 0;
    if (b?.has_belief === true && b?.extremes != null) {
      return { path: 'belief_extremes', variants: 2, solutions, enemySlot };
    }
    return { path: 'enum3750', variants: 3750, solutions, enemySlot };
  } catch {
    return { path: 'unknown', variants: 0, solutions: 0, enemySlot: -1 };
  }
}

function previewsFor(snap: BattleSnapshot, cause: PreviewCause = 'unknown'): {
  my: SkillDamagePreviewItem[];
  enemy: SkillDamagePreviewItem[];
  counterForMySkills: Map<number, CounterDamagePreview | null>;
  counterForEnemySkills: Map<number, CounterDamagePreview | null>;
  counterFixedForMySkills: CounterDamagePreview | null;
  counterFixedForEnemySkills: CounterDamagePreview | null;
} {
  const __tStart = mirrorNowMs();
  const ctxHash =
    typeof snap.damage_context_hash === 'number' && Number.isFinite(snap.damage_context_hash)
      ? snap.damage_context_hash
      : null;
  const homeIdx0 = typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
  /**
   * ADR-457：协议状态板真值覆盖后的回合末结算（DoT）计入「合计/所需层数」，
   * 与常驻结算条同源；异常 ⇒ 0（不让预估整块失败）。
   */
  const settlementTickOf = (side: 'my' | 'enemy'): number => {
    try {
      return (
        parseStatusSettlement(
          battleStatusSettlement(side, protocolStatusStacksForSide(side)),
        )?.tickTotal ?? 0
      );
    } catch {
      return 0;
    }
  };
  const settleMy = settlementTickOf('my');
  const settleEnemy = settlementTickOf('enemy');
  // ADR-457：星陨层数也取协议真值（null = 未观测 ⇒ 引擎账回落 -1）。
  const starMy = protocolStarfallLayersForSide('my');
  const starEnemy = protocolStarfallLayersForSide('enemy');
  const settlementKey = `${settleMy}:${settleEnemy}:${starMy ?? 'u'}:${starEnemy ?? 'u'}`;
  const parts: Array<[string, string]> = [
    ['ctx', String(ctxHash ?? 'none')],
    ['belief', String(beliefVersion)],
    ['epoch', String(previewEpoch)],
    ['home', String(homeIdx0)],
    ['myActive', String(snap.sides[homeIdx0]?.current_idx ?? -1)],
    ['enemyActive', String(snap.sides[1 - homeIdx0]?.current_idx ?? -1)],
    ['settleMy', String(settleMy)],
    ['settleEnemy', String(settleEnemy)],
    ['starMy', String(starMy ?? 'u')],
    ['starEnemy', String(starEnemy ?? 'u')],
  ];
  // ADR-445 D3.5：信念版本入键（信念收窄改变 extremes，但 ctxHash 不含信念）。
  // ADR-457：结算值入键（协议层数变化会改合计/所需层数）。
  const cacheKey = ctxHash != null
    ? previewCacheKeyOf(ctxHash, beliefVersion, settlementKey)
    : null;
  let hit = cacheKey != null ? previewHashCache.get(cacheKey) : previewCache.get(snap);
  // 代次不符 ⇒ 就地改过引擎态（补注共鸣/回写技能槽），旧值作废重算。
  if (hit && hit.epoch !== previewEpoch) hit = undefined;
  if (hit) {
    // LRU：命中即挪到队尾（Map 保持插入序）。
    if (cacheKey != null) {
      previewHashCache.delete(cacheKey);
      previewHashCache.set(cacheKey, hit);
    }
    notePreviewStat(cause, true, snap.turn);
    previewPrevParts = parts;
    return hit;
  }
  notePreviewStat(cause, false, snap.turn);
  // 仅 miss 时才读信念摘要归因（命中路径保持零额外 wasm 调用）。
  const pathInfo = previewPathInfo(snap);
  const homeIdx = homeIdx0;
  // ADR-457：受方结算 + 受方星陨层随预览入参（我方技打敌方 ⇒ 敌；敌方技打我 ⇒ 我）。
  const my = battlePreviewSkillDamagesV2(homeIdx, settleEnemy, starEnemy ?? -1);
  const enemy = battlePreviewSkillDamagesV2(1 - homeIdx, settleMy, starMy ?? -1);
  // 2026-10-19：听桥/硬门反伤范围。听桥威力 = 被应对技能威力，因此按「对侧技能威力」
  // 逐档预计算（同一快照内缓存；每次快照至多 2×4 档）。wasm 旧产物缺导出 ⇒ 全 null。
  const counterMap = (counteringSideIdx: number, skills: SkillDamagePreviewItem[]) => {
    const out = new Map<number, CounterDamagePreview | null>();
    for (const p of new Set(skills.filter((s) => s.power > 0).map((s) => s.power))) {
      out.set(p, battlePreviewCounterDamage(counteringSideIdx, p));
    }
    return out;
  };
  hit = {
    epoch: previewEpoch,
    my,
    enemy,
    // 我方技能被敌方防御技能应对 ⇒ 反击方 = 敌方。
    counterForMySkills: counterMap(1 - homeIdx, my),
    // 敌方技能被我方防御技能应对 ⇒ 反击方 = 我方。
    counterForEnemySkills: counterMap(homeIdx, enemy),
    // 硬门：固定 90 威力（与技能威力无关）。
    counterFixedForMySkills: battlePreviewCounterDamage(1 - homeIdx, 90),
    counterFixedForEnemySkills: battlePreviewCounterDamage(homeIdx, 90),
  };
  // F-58 诊断（用户实锤「我方/敌方伤害预估完全反了」）：产出时打 home 指针+双方出战名，
  // 与面板并读一次即可定位是 home 判反还是 current_idx 错位。
  {
    const myPet = snap.sides[homeIdx]?.pets?.[snap.sides[homeIdx].current_idx ?? 0]?.name ?? '-';
    const enPet = snap.sides[1 - homeIdx]?.pets?.[snap.sides[1 - homeIdx].current_idx ?? 0]?.name ?? '-';
    diagLog('preview', `预估侧别诊断：home=${homeIdx} 我侧出战=${myPet} 敌侧出战=${enPet}（my ${hit.my.length} 条 / enemy ${hit.enemy.length} 条）`);
  }
  if (cacheKey != null) {
    // 有界 LRU（ADR-447 P1a：旧实现 64 上限直接 clear，周期性制造全 miss）。
    if (previewHashCache.size >= 64) {
      const oldest = previewHashCache.keys().next().value;
      if (oldest !== undefined) {
        previewHashCache.delete(oldest);
        previewStats.evict += 1;
      }
    }
    previewHashCache.set(cacheKey, hit);
  } else {
    previewCache.set(snap, hit);
  }
  // ADR-447 P1a：键逐项 diff + 路径/变体数/耗时——「哪一项每拍在变、走 2 极还是 3750」一次可读。
  const __tEnd = mirrorNowMs();
  const changed = previewPrevParts
    ? parts
        .filter(([label, v]) => (previewPrevParts!.find(([l]) => l === label)?.[1] ?? '') !== v)
        .map(([label]) => label)
    : [];
  diagLog(
    'preview',
    `[预估·键] miss cause=${cause} path=${pathInfo.path} variants=${pathInfo.variants} solutions=${pathInfo.solutions}` +
      ` enemySlot=${pathInfo.enemySlot} ctx=${ctxHash ?? '-'} belief=${beliefVersion} epoch=${previewEpoch}` +
      ` 变=${changed.length ? changed.join(',') : '首次'} ${(__tEnd - __tStart).toFixed(1)}ms turn=${snap.turn ?? '-'}`,
  );
  // 批2 v3 可用性留痕（每快照一次）：双侧条目数常驻日志——「预览没显示」从此可分
  // 「wasm 导出未加载（0 条）」vs「有值但消费端/浮窗没渲染（N 条）」。
  diagLog(
    'preview',
    `伤害预估产出：my=${hit.my.length} 条 enemy=${hit.enemy.length} 条 turn=${snap.turn ?? '-'}` +
      `（cause=${cause} path=${pathInfo.path} variants=${pathInfo.variants} ${(__tEnd - __tStart).toFixed(1)}ms）`,
  );
  previewPrevParts = parts;
  return hit;
}

/**
 * 推算产出闸：**只拦 `spectate`（确认在观战）**，`unknown`（判定未落定）不再拦。
 *
 * 2026-11-28 用户口径（原文）：「协议真值的唯一性是只在某些地方，不应该成为整个系统的
 * 绊脚石」——协议真值对**它承载的字段**权威（伤害/回合/增益），但「模式还没判定出来」
 * 不等于「不能算」：`unknown` 只说明证据还没到，逐技估算仍可由协议名单+号位板+六维算出，
 * 且本来就在「推断」语义下（标估算/假设，不冒充真值）。旧口径（ADR-414 AD-3 ③：unknown
 * 也拦）导致 PVE/无回合流场景（机幕方舟）整块推断/速度线被隐藏 ⇒ 已按本条改写，
 * 旧条中「spectate 不推算」部分继续有效（观战视角是指派视角，「敌技→我方」无意义）。
 */
function derivationsAllowed(): boolean {
  return getViewMode() !== 'spectate';
}

/** 推算类产出的空表（与 `previewsFor` 同型；**确认观战**时用，禁补 0 禁猜，L1-019）。 */
function emptyPreviews(): ReturnType<typeof previewsFor> {
  return {
    my: [],
    enemy: [],
    counterForMySkills: new Map(),
    counterForEnemySkills: new Map(),
    counterFixedForMySkills: null,
    counterFixedForEnemySkills: null,
  };
}

/**
 * V53：协议动作行 → 回显兜底（横幅回显缺席时的对局动态数据源）。
 * kind 映射：magic → protocol（TurnEchoAction 无 magic 类）；side unknown 归 my。
 */
function protocolTurnEchoFallback(): OverlayBattleState['turnEcho'] {
  const tr = getProtocolTruth();
  if (tr.roundActions.length === 0) return undefined;
  return {
    turn: tr.roundNo,
    actions: tr.roundActions.map((a) => ({
      side: a.side === 'enemy' ? 'enemy' : 'my',
      kind: a.kind === 'magic' ? 'protocol' : a.kind,
      text: a.text,
    })),
  };
}

/**
 * F-78（2026-10-11 实机验收根修）：协议回合真值块——**主窗权威**的回合号/动作区数据，
 * 随战斗卡 DTO 捎带给浮窗（浮窗自此不再读本地 feed 实例——其回合机在浮窗 webview 无
 * wasm 而恒死，实机「回合恒 0」的根因）。跑在主窗 ⇒ getProtocolTruth() 即决策单源
 * （Rust round_assembly）的执行结果。
 */
function protocolTruthBlock(
  panel?: Record<string, unknown>,
  panelFocusSent?: { my: number | null; enemy: number | null },
): NonNullable<OverlayBattleState['protocol']> {
  const tr = getProtocolTruth();
  const usageFaces = usageFacesForDto();
  // ADR-105：血量/能量逐宠协议真值（petCard 协议叠加——场面血条能量不再只读引擎）。
  const hpByName: Record<string, { hp: number; hpMax: number }> = {
    ...(tr.my?.hpByName ?? {}),
    ...(tr.enemy?.hpByName ?? {}),
  };
  // 2026-10-19：进化显示名 → 旧名候选（浮窗按新名查配置/观测/使用率时回溯旧键）。
  const aliasFor = (names: Array<string | undefined>): Record<string, string[]> => {
    const out: Record<string, string[]> = {};
    for (const n of names) {
      const name = (n ?? '').trim();
      if (!name || out[name]) continue;
      const aliases = petAliasCandidatesFor(name);
      if (aliases.length > 0) out[name] = aliases;
    }
    return out;
  };
  const petAliasCandidatesBySide = {
    my: aliasFor([tr.my?.activeName, ...(tr.my?.rosterNames ?? [])]),
    enemy: aliasFor([tr.enemy?.activeName, ...(tr.enemy?.rosterNames ?? [])]),
  };
  const evoFor = (
    side: 'my' | 'enemy',
    names: Array<string | undefined>,
  ): Record<string, string[]> => {
    const out: Record<string, string[]> = {};
    for (const n of names) {
      const name = (n ?? '').trim();
      if (!name || out[name]) continue;
      const evo = petEvolutionOriginalNames(side, name);
      if (evo.length > 0) out[name] = evo;
    }
    return out;
  };
  const petEvolutionAliasesBySide = {
    my: evoFor('my', [tr.my?.activeName, ...(tr.my?.rosterNames ?? [])]),
    enemy: evoFor('enemy', [tr.enemy?.activeName, ...(tr.enemy?.rosterNames ?? [])]),
  };
  return {
    roundNo: tr.roundNo,
    lastAction: tr.lastAction,
    lastMagic: tr.lastMagic,
    roundActions: tr.roundActions.map((a) => ({
      side: a.side === 'enemy' ? 'enemy' : 'my',
      kind: a.kind,
      text: a.text,
      ...(a.damageLine ? { damageLine: true } : {}),
      ...(a.damage != null ? { damage: a.damage } : {}),
      ...(a.hpAfter != null ? { hpAfter: a.hpAfter } : {}),
      ...(a.statusKind ? { statusKind: a.statusKind } : {}),
      ...(a.effectId != null ? { effectId: a.effectId } : {}),
    })),
    // 2026-10-20（F-170 补显）：最近 3 个已收束回合——迟到的阵亡强制换人/归因修正可能
    // 写在上一回合，只读最后一回合会让该行「完全不显示」。有限历史窗（3 回合）既保留
    // 真实归属，又能在回合动态里看到补记行。
    recentRounds: getRoundHistory().slice(-3).map((r) => ({
      round: r.round,
      actions: r.actions.map((a) => ({
        side: a.side === 'enemy' ? 'enemy' : 'my',
        kind: a.kind,
        text: a.text,
        ...(a.damageLine ? { damageLine: true } : {}),
        ...(a.damage != null ? { damage: a.damage } : {}),
        ...(a.hpAfter != null ? { hpAfter: a.hpAfter } : {}),
        ...(a.statusKind ? { statusKind: a.statusKind } : {}),
        ...(a.effectId != null ? { effectId: a.effectId } : {}),
      })),
    })),
    // 2026-10-20（F-155）：本回合进行中动作——浮窗实时呈现（不再等下一回合帧/双方行动齐）。
    ...(() => {
      const inprog = getRoundInProgressActions();
      if (inprog.actions.length === 0) return {};
      return {
        roundInProgress: {
          round: inprog.round,
          actions: inprog.actions.map((a) => ({
            side: a.side === 'enemy' ? 'enemy' : 'my',
            kind: a.kind,
            text: a.text,
            ...(a.damageLine ? { damageLine: true } : {}),
            ...(a.damage != null ? { damage: a.damage } : {}),
            ...(a.hpAfter != null ? { hpAfter: a.hpAfter } : {}),
            ...(a.statusKind ? { statusKind: a.statusKind } : {}),
            ...(a.effectId != null ? { effectId: a.effectId } : {}),
          })),
        },
      };
    })(),
    pending: tr.pendingUnattributed.map((p) => ({ skillId: p.skillId, name: p.name })),
    // 用户口径 2026-10-13：能力等级状态栏（「物攻10」净层数；换人/阵亡清零，引擎规则一致）。
    statStages: tr.statStages,
    // P2.3d：面板缺口随 DTO 下发（浮窗 webview 无 Tauri 桥，必须由主窗权威块捎带）。
    // ★ ADR-361（局22 实机「面板明明显示技能却报我方技能面无证据」）：Rust PanelSnapshot 的
    // `*:skill_face_unavailable` 只反映**Rust 真值源**（f12/池），不知道 TS 侧已有协议面
    // ⇒ 对面已可判时该缺口是**假警报**（并挤掉真缺口）。这里按「协议面是否完整」过滤：
    // 有面 ⇒ 不报（显示与真值都有证据）；无面 ⇒ 保留（诚实报缺）。
    panelGaps: (() => {
      const gaps = getPanelGaps();
      return gaps.filter((g) => {
        const m = /^(my|enemy):(\d+):skill_face_unavailable$/.exec(g);
        if (!m) return true;
        const side = m[1] as 'my' | 'enemy';
        const slot = Number(m[2]) - 1;
        if (!(slot >= 0 && slot <= 5)) return true;
        const face = getProtocolEquippedIdsForSlot(side, slot);
        if (face.ids.length > 0) return false;
        // ★ 2026-11-20（Q2 实证：局26 全 19 回合 0x131a skill_pools 只含我方簇 1–9，
        // 敌方簇 401+ **协议结构上不下发**）：「敌方技能面无证据」永远清不掉 —— 结构性
        // 限制而非瞬态缺口；常驻横幅会把真缺口淹成噪声 ⇒ 敌方侧不再上报该码（观测+先验
        // 仍在技能格上如实标注来源）。
        if (side === 'enemy') return false;
        // ★ ADR-367（局26 实机假缺口：「我方技能面无证据」同时 4 格显「已携带（带入配置）」）：
        // 桌面 Rust 适配器 v1 自述 skills 传空 ⇒ skill_face_unavailable 恒发；ADR-361 的
        // 过滤只认协议池（0x131a），不知道**带入配置面**也是证据源 ⇒ 必须同样豁免。
        const petName = getProtocolLineupNames(side)[slot] ?? '';
        if (petName && (importedSkillsByPet[petName]?.length ?? 0) > 0) return false;
        return true;
      });
    })(),
    // A1：技能面来源随 DTO 下发；浮窗只据此标「推测面/技能池/引擎面」，不猜（L1-019）。
    panelSkillsKind: { my: getPanelSkillsKind('my'), enemy: getPanelSkillsKind('enemy') },
    // ★ ADR-369（用户拍板：开局生成 + 军师 tab 常驻 + 对局后保留可回看）：战前分析随
    // DTO 下发（浮窗模块态不互通；主窗留存在本地仓）。历史只带摘要（完整正文不逐帧推）。
    starterAnalysis: (() => {
      const latest = getLatestStarterAnalysis();
      if (!latest) return null;
      return {
        ...latest,
        history: getStarterAnalysisHistory()
          .slice(0, 5)
          .map((h) => ({
            at: h.at,
            mySummary: h.mySummary,
            enemySummary: h.enemySummary,
            recommendedSlot: h.recommendedSlot,
          })),
      };
    })(),
    // ★ ADR-404 G+H（2026-11-25）：原 `morphInfoBySide`（随机 / 变形观测）只服务于 ADR-363 的
    // 「随机范围 / 本回合」两个交互格，交互格已按用户拍板删除 ⇒ 不再随 DTO 下发（产出即丢弃）。
    // 2026-10-14：状态栏 v2（增益/减益/特性/印记/效果全族）。
    statusBoard: tr.statusBoard,
    hpByName,
    energyByName: getProtocolEnergyByName(),
    hpBySide: { my: tr.my?.hpByName ?? {}, enemy: tr.enemy?.hpByName ?? {} },
    energyBySide: getProtocolEnergyBySide(),
    // 2026-10-15 用户口径：逐宠技能面（配置推算联动「点哪只看哪只」；替补宠无引擎预估
    // 如实显功率/能耗）。2026-10-19：按侧输出（镜像同名不串池）。
    skillsByPet: protocolSkillsByPet(),
    skillsByPetBySide: protocolSkillsByPetBySide(),
    importedSkillsByPet,
    petAliasCandidatesBySide,
    petEvolutionAliasesBySide,
    usageSkillsBySide: usageFaces.usage,
    candidateSkillsBySide: usageFaces.candidates,
    // ★ 2026-12-01（ADR-441 / F2）：敌方常见配装技能名（按名单名下发）——浮窗作**候选格**
    // 呈现（标「常见配装·未观测」）；数字来自主窗薄预估（byName），不写引擎真值态。
    commonSkillsBySide: commonSkillsBySideForDto(),
    // ADR-206 D7 第一级：只有达样本闸的才下发（阈值以下必须在视图侧回落，L1-019）。
    ...(skillUsageForActive && skillUsageForActive.sufficient
      ? {
          skillUsageByPet: {
            [skillUsageForActive.petName]: {
              sufficient: true,
              accounts: skillUsageForActive.accounts,
              entries: skillUsageForActive.entries.map((e) => ({
                skill_name: e.skill_name,
                share: e.share,
              })),
            },
          },
        }
      : {}),
    // ADR-351 P3 Batch C：PanelSnapshot/v2 + B10 钉选回执随协议块捎带（缺席 = 无键，
    // 浮窗消费端按 unknown 渲染）。
    ...(panel ? { panel } : {}),
    ...(panelFocusSent ? { panelFocusSent } : {}),
  };
}

/**
 * 快照 → 五窗状态镜像 JSON（无法构成镜像时返回 null）。
 *
 * phase 语义：finished | pending.type（switch/skill_reselect/evolution）| battle，
 * 与旧扁平镜像契约保持兼容（浮窗 normalizer 双读）。
 *
 * **2026-10-13 用户口径：引擎只能做辅助判据，不能作为对局结束的金标准**——phase=
 * 'finished' 只认权威结算（协议 battle_settle / 结算落库 / 新局边界），引擎
 * snap.finished 仅留痕不作判据（实机 R15 命账误扣致引擎假终局 finished@11 →
 * finished/battle 双载荷对打 → 面板长空白重绘=重大事故根因）。
 */
/**
 * 2026-10-19（用户口径）：两侧 6 槽「号位/传动」面板 —— 按快照缓存（每回合/每次快照只算一次）。
 *
 * 引擎侧键空间：`slotMap[名单槽] → 引擎 pets 下标`（首发旋转后两者不同源）。
 * 替补同样可查（wasm 内部克隆状态、临时把 current_idx 指向目标宠，只读不改会话）。
 */
const skillBoardCache = new WeakMap<
  BattleSnapshot,
  { my: Record<string, OverlaySkillBoardData>; enemy: Record<string, OverlaySkillBoardData> }
>();

/** 2026-11-14：学习面预填抑制的留痕去重（同宠只记一次，防每帧刷屏）。 */
let lastAssumedBoardLogged = '';
/** ADR-357：号位板能耗取协议真值的留痕去重。 */
let lastProtocolCostLogged = '';

/**
 * ★ ADR-359：**号位板审计快照**（面板侧真值，供技能面逐槽对拍）。
 *
 * 为什么要单独留一份：正式 DTO 会因「未知精灵 / 名单互证失败 / 学习面预填 >4 行 /
 * 占位名全剔」而整板不上屏——对拍时**必须知道是「板被抑制」还是「协议面不一致」**，
 * 否则会把已正确抑制的板误报成差异（局12 教训）。
 */
export interface SkillBoardAuditRow {
  side: 'my' | 'enemy';
  slot: number;
  engineIdx: number;
  petName: string;
  /** 正式 DTO 是否产出了该槽板（false ⇒ 不对拍，只看 suppressionReason）。 */
  present: boolean;
  /** 未产出原因（engine_placeholder / roster_mismatch / no_board / parse_error / all_placeholder / assumed_learning_face）。 */
  suppressionReason: string | null;
  /** wasm 板原始行数（占位过滤前）。 */
  rawSkillCount: number;
  /** 面板行技能 id（占位过滤后；旧产物缺 skillId 时不入列）。 */
  ids: number[];
  names: string[];
}

let lastSkillBoardAudit: { my: SkillBoardAuditRow[]; enemy: SkillBoardAuditRow[] } = { my: [], enemy: [] };

/** ADR-359：最近一次号位板构建的审计快照（只读副本）。 */
export function getSkillBoardAuditSnapshot(): { my: SkillBoardAuditRow[]; enemy: SkillBoardAuditRow[] } {
  return {
    my: lastSkillBoardAudit.my.map((r) => ({ ...r, ids: [...r.ids], names: [...r.names] })),
    enemy: lastSkillBoardAudit.enemy.map((r) => ({ ...r, ids: [...r.ids], names: [...r.names] })),
  };
}

/** ADR-359：技能面逐槽对拍（面板板 ids vs 协议池面；敌方只做观测子集）。 */
let lastFaceAuditSig = '';
function auditSkillFaces(audit: { my: SkillBoardAuditRow[]; enemy: SkillBoardAuditRow[] }): void {
  const nameOf = (id: number): string => protocolSkillNameOf(id) ?? `#${id}`;
  const mismatches: string[] = [];
  for (const r of audit.my) {
    if (!r.present) continue;
    const face = getProtocolEquippedIdsForSlot('my', r.slot);
    if (face.source === 'none' || face.ids.length === 0) continue; // 不可判（不报假警）
    const cmp = compareSkillFace(r.ids, face.ids);
    if (cmp.verdict !== 'mismatch') continue;
    mismatches.push(
      `#${r.slot + 1} ${r.petName}（源=${face.source} 簇=${face.cluster}）`
        + ` 面板多[${cmp.onlyPanel.map(nameOf).join('/') || '-'}]`
        + ` 协议多[${cmp.onlyProtocol.map(nameOf).join('/') || '-'}]`,
    );
  }
  const sig = mismatches.join(' || ');
  if (sig !== lastFaceAuditSig) {
    lastFaceAuditSig = sig;
    if (mismatches.length > 0) {
      noteAuditFinding({
        id: 'skill_face_vs_pool',
        severity: 'warn',
        message: `面板技能面与协议池面不一致 ${mismatches.length} 槽：${mismatches.slice(0, 2).join('；')}`,
        detail: mismatches.join(' || '),
      });
    } else {
      clearAuditFinding('skill_face_vs_pool');
    }
  }
  // 敌方：协议不给携带面 ⇒ 只做「面板 ⊆ 已观测施放 ∪ 学习面」的部分证据提示。
  const unobserved: string[] = [];
  for (const r of audit.enemy) {
    if (!r.present) continue;
    const face = getProtocolEquippedIdsForSlot('enemy', r.slot);
    if (face.source === 'none') continue;
    const clusterFace = getProtocolClusterFace(face.cluster);
    const cmp = compareObservedSubset(r.ids, clusterFace.castIds, clusterFace.skillIds);
    if (!cmp.explainable || cmp.unexplained.length === 0) continue;
    unobserved.push(`#${r.slot + 1} ${r.petName} 未观测/未学:${cmp.unexplained.map(nameOf).join('/')}`);
  }
  const esig = unobserved.join(' || ');
  if (esig !== lastEnemyFaceAuditSig) {
    lastEnemyFaceAuditSig = esig;
    if (unobserved.length > 0) {
      noteAuditFinding({
        id: 'enemy_face_unobserved',
        severity: 'info',
        message: `敌方面板技能有 ${unobserved.length} 槽无法由观测/学习面解释（协议不给敌方携带面，仅提示）`,
        detail: unobserved.join(' || '),
      });
    } else {
      clearAuditFinding('enemy_face_unobserved');
    }
  }
}
let lastEnemyFaceAuditSig = '';

function skillBoardsForSnapshot(snap: BattleSnapshot): {
  my: Record<string, OverlaySkillBoardData>;
  enemy: Record<string, OverlaySkillBoardData>;
} {
  const cached = skillBoardCache.get(snap);
  if (cached) return cached;
  const homeIdx = typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
  const slotMaps = getEngineSlotMap();
  const out = {
    my: {} as Record<string, OverlaySkillBoardData>,
    enemy: {} as Record<string, OverlaySkillBoardData>,
  };
  const audit: { my: SkillBoardAuditRow[]; enemy: SkillBoardAuditRow[] } = { my: [], enemy: [] };
  for (const sideKey of ['my', 'enemy'] as const) {
    const engineSideIdx = sideKey === 'my' ? homeIdx : 1 - homeIdx;
    const enginePets = snap.sides[engineSideIdx]?.pets ?? [];
    const slotMap = slotMaps[sideKey];
    const lineup = getProtocolLineupNames(sideKey);
    for (let slot = 0; slot < 6; slot += 1) {
      const engineIdx = slotMap && slotMap[slot] >= 0 ? slotMap[slot] : slot;
      const enginePet = enginePets[engineIdx];
      const engineName = typeof enginePet?.name === 'string' ? enginePet.name : '';
      const row: SkillBoardAuditRow = {
        side: sideKey,
        slot,
        engineIdx,
        petName: engineName,
        present: false,
        suppressionReason: null,
        rawSkillCount: 0,
        ids: [],
        names: [],
      };
      audit[sideKey].push(row);
      if (!engineName || engineName.startsWith('未知精灵')) {
        row.suppressionReason = 'engine_placeholder';
        continue;
      }
      const rosterName = lineup[slot] ?? '';
      // 槽表/名字互证：名单有名且与引擎名完全无交集 ⇒ 槽表可能错位，宁缺勿错（L1-019）。
      if (rosterName && !nameMatches(rosterName, engineName)) {
        row.suppressionReason = 'roster_mismatch';
        continue;
      }
      const raw = battleSkillBoard(sideKey, engineIdx);
      if (!raw) {
        row.suppressionReason = 'no_board';
        continue;
      }
      try {
        const parsed = JSON.parse(raw) as OverlaySkillBoardData;
        if (!parsed || !Array.isArray(parsed.skills)) {
          row.suppressionReason = 'parse_error';
          continue;
        }
        row.rawSkillCount = parsed.skills.length;
        // ★ 2026-11-14 局12：**学习面预填不得冒充号位**。
        // 真值面（协议携带/带入配置）双双缺席时，播种走「图鉴学习面 assumed」——实机日志
        // `播种技能面（我·图鉴预填·assumed）：机幕方舟 7 技（协议携带面未到）`，随后号位板
        // 把学习面按 4 格显示，名字里混进 pak 占位名（水1 / S3流明坎德拉B）⇒ 用户看到乱码号位。
        // 结构判据（不猜）：**游戏携带上限 = 4**，>4 行的板必然是学习面预填 ⇒ 整板不上屏
        //（面板落「配置未知/待协议」，比编造号位诚实）。占位代号名同法剔除。
        const realRows = parsed.skills.filter((s) => !isPlaceholderSkillName(s.name));
        if (realRows.length !== parsed.skills.length) {
          diagLog(
            'panel',
            `号位板剔除 pak 占位代号名 ${parsed.skills.length - realRows.length} 条（${sideKey}#${slot} ${engineName}）`,
          );
        }
        if (realRows.length === 0) {
          row.suppressionReason = 'all_placeholder';
          continue;
        }
        if (realRows.length > 4) {
          row.suppressionReason = 'assumed_learning_face';
          const k = `assumed-board:${sideKey}:${engineName}`;
          if (k !== lastAssumedBoardLogged) {
            lastAssumedBoardLogged = k;
            diagLog(
              'panel',
              `号位板抑制（${sideKey} ${engineName}）：${realRows.length} 行 = 图鉴学习面预填，非实际携带 ⇒ 不上屏（等协议/带入面）`,
            );
          }
          continue;
        }
        // 2026-11-14 局12：**按 id 走权威名表正名**（7070290 图鉴旧名「相位移动」、当前 pak「过山车」）。
        // 只正名不改数值；解不出名前保持原样（不猜）。
        const renamed = realRows.map((row) => {
          const idNum = Number(row.skillId);
          const canon = Number.isFinite(idNum) && idNum > 0 ? protocolSkillNameOf(idNum) : null;
          return canon && canon !== row.name ? { ...row, name: canon } : row;
        });
        // ★ ADR-357（2026-11-18 局20）：**能耗读协议真值**（动态技能栏 f9 cost_energy）。
        // 引擎只对「天洪/水刃」类应对减耗建模，冲撞类「回合末永久-1」未注册 ⇒ 号位板
        // effectiveEnergyCost 恒 7（用户「能耗一直是7不会自己减」）。协议给的是**已计
        // 修正后的当前能耗**，按「精灵身份 + 技能 id」命中即覆盖展示值；查不到不猜。
        const withCost = renamed.map((sk) => {
          const idNum = Number(sk.skillId);
          if (!Number.isFinite(idNum) || idNum <= 0) return sk;
          const protoCost =
            getProtocolSkillCost(sideKey, engineName, idNum)
            ?? (rosterName ? getProtocolSkillCost(sideKey, rosterName, idNum) : null);
          if (protoCost == null || protoCost === sk.effectiveEnergyCost) return sk;
          const k = `cost:${sideKey}:${engineName}:${idNum}:${protoCost}`;
          if (k !== lastProtocolCostLogged) {
            lastProtocolCostLogged = k;
            diagLog(
              'panel',
              `号位板能耗取协议真值（f9）：${sideKey} ${engineName} #${idNum} 引擎=${sk.effectiveEnergyCost} → 协议=${protoCost}`,
            );
            // ADR-358：引擎缺该减耗规则 ⇒ 偏差留痕（info；离线可统计「哪些技能引擎未建模」）。
            noteAuditFinding({
              id: 'energy_cost_mismatch',
              severity: 'info',
              message: `引擎能耗未含修正：${engineName} #${idNum} 引擎=${sk.effectiveEnergyCost} 协议=${protoCost}`,
            });
          }
          return { ...sk, effectiveEnergyCost: protoCost, protocolCostApplied: true };
        });
        // ★ ADR-364（2026-11-19 局25 实机「我方方舟的技能号位不对」）：**号位取协议 f25 真值**。
        // 引擎板行序/行内 slot 来自传动模型推演，与游戏实际 f25 槽值可以不一致（局25 实证：
        // 协议 f25 = 齿轮切开(1) 轴承支撑(2) 过山车(3) 等价交换(4)，引擎板却显「1号位过山车」）。
        // 号位是游戏界面上的事实 ⇒ 行序与行内 slot 一律按协议槽值重排/重标（L1-018/L1-019）；
        // 协议无槽值的行不动（排尾、保留引擎 slot 标签——行上「引擎推演」来源已如实标注）。
        const protoSlots =
          getDynamicSkillSlotsForPet(sideKey, engineName)
          ?? (rosterName ? getDynamicSkillSlotsForPet(sideKey, rosterName) : null);
        const relabeled = protoSlots
          ? sortByProtocolSlots(
              withCost.map((sk) => {
                const ps = protoSlots.get(Number(sk.skillId));
                return ps != null && ps >= 1 ? { ...sk, slot: ps } : sk;
              }),
              (sk) => {
                const ps = protoSlots.get(Number(sk.skillId));
                return ps != null && ps >= 1 ? ps : undefined;
              },
            )
          : withCost;
        out[sideKey][String(slot)] = { ...parsed, skills: relabeled };
        // ADR-359：审计快照（正式 DTO 不变；这里只记录「产出了什么」）。
        row.present = true;
        row.ids = withCost
          .map((sk) => Number(sk.skillId))
          .filter((n) => Number.isFinite(n) && n > 0);
        row.names = withCost.map((sk) => sk.name);
      } catch {
        row.suppressionReason = 'parse_error';
        /* 单槽解析失败不阻断其余槽 */
      }
    }
  }
  lastSkillBoardAudit = audit;
  auditSkillFaces(audit);
  skillBoardCache.set(snap, out);
  return out;
}

/** ADR-383：替补入场预估（只算场下；状态缓存随号位板对象生命周期）。 */
const benchPreviewCache = new WeakMap<object, BenchEntryPreviews>();

function benchEntryPreviewsForBoards(boards: {
  my: Record<string, OverlaySkillBoardData>;
  enemy: Record<string, OverlaySkillBoardData>;
}): BenchEntryPreviews {
  const cached = benchPreviewCache.get(boards);
  if (cached) return cached;
  const make = (
    side: 'my' | 'enemy',
    map: Record<string, OverlaySkillBoardData>,
  ): Record<string, NonNullable<BenchEntryPreviews['my']>[string]> => {
    const out: Record<string, NonNullable<BenchEntryPreviews['my']>[string]> = {};
    for (const [slot, board] of Object.entries(map)) {
      // 上场宠不走入场预估（当前伤害走既有预览）。
      if (board.isActive) continue;
      const preview = battleBenchEntryPreview(side, board.petIndex, true);
      if (preview) out[slot] = preview;
    }
    return out;
  };
  const result: BenchEntryPreviews = {
    my: make('my', boards.my),
    enemy: make('enemy', boards.enemy),
  };
  benchPreviewCache.set(boards, result);
  return result;
}

// ── ADR-172 会话轨迹采集 ─────────────────────────────────────────────────────
//
// 只在「回合/协议动作/军师摘要/黑匣子差异」变化时采集（推送 2/s，不能每次重建）。
// 同回合多次采集由 trace 模块合并：协议先到、引擎后到、面板再推都能补齐。

let lastTraceCaptureSig = '';
/** ADR-551 P1：timeline 追加失败只告警一次（旧壳无命令/账本未建时静默降级）。 */
let timelinePersistWarned = false;

/** 名字归一（去零宽/空白；与 buildSide 的 normKey 同口径，模块级供伤害轨迹复用）。 */
function normTraceName(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, '');
}

function traceSkillFromPanel(sk: OverlaySkillInfo): TraceSkillState {
  return {
    name: sk.name,
    power: sk.power,
    ...(typeof sk.effectivePower === 'number' ? { effectivePower: sk.effectivePower } : {}),
    ...(typeof sk.powerDelta === 'number' && sk.powerDelta !== 0 ? { powerDelta: sk.powerDelta } : {}),
    ...(typeof sk.mostLikely === 'number' ? { mostLikely: sk.mostLikely } : {}),
    ...(typeof sk.hpPct === 'number' ? { hpPct: sk.hpPct } : {}),
    ...(typeof sk.energyCost === 'number' ? { energyCost: sk.energyCost } : {}),
  };
}

function tracePanelSide(side: OverlaySideState): TracePanelSide {
  return {
    activeName: side.activeName ?? '',
    ...(side.activeGuess ? { activeGuess: true } : {}),
    hp: side.hp,
    hpMax: side.hpMax,
    ...(typeof side.hpPct === 'number' ? { hpPct: side.hpPct } : {}),
    ...(side.skillsSource ? { skillsSource: side.skillsSource } : {}),
    ...(side.skillsCached ? { skillsCached: true } : {}),
    skills: (side.skills ?? []).map(traceSkillFromPanel),
  };
}

function traceStateSide(side: BattleSideView): TraceSideState {
  const pets = side.pets ?? [];
  const active = pets[side.current_idx ?? 0];
  const overrides = Object.entries(active?.skill_overrides ?? {})
    .filter(
      ([, o]) =>
        o.power_delta !== 0 || o.cost_delta !== 0 || o.power_multiplier !== 1,
    )
    .slice(0, 12)
    .map(([name, o]) => ({
      name,
      powerDelta: o.power_delta,
      costDelta: o.cost_delta,
      powerMultiplier: o.power_multiplier,
    }));
  const traitBuffs = active?.trait_buffs ?? {};
  return {
    activeName: active?.name ?? '',
    // ADR-340 D3：呈现「当前等级」（协议 f91 / 引擎三通道），旧产物缺省 ⇒ 回退静态 level。
    battleLevel: active?.battleLevel ?? active?.level ?? 0,
    levelDownStacks: active?.levelDownStacks ?? 0,
    hp: active?.hp ?? 0,
    hpMax: active?.max_hp ?? 0,
    ...(typeof active?.energy === 'number' ? { energy: active.energy } : {}),
    aliveCount: pets.filter((p) => !p.fainted).length,
    roster: pets.map((p) => {
      return {
        name: p.name ?? '',
        hp: p.hp ?? 0,
        hpMax: p.max_hp ?? 0,
        fainted: p.fainted === true,
        // E9（ADR-206 D6）：每只精灵特性随行（推断页配置行展示用）。引擎快照
        // spec.trait_name 已由播种/注入路径按形态补全（桌面 traitFor / 安卓
        // PetForm.traitName / wasm F-188 只增不清），此处仅透传。
        ...(p.trait_name ? { traitName: p.trait_name } : {}),
        // ADR-206 B4：性格随引擎快照透出（敌方为当前假设值，展示端必须标注推断）；
        // 个体仅我方带入队可给（引擎不透出逐维 IV，缺失即不显示，不编）。
        ...(p.nature_name ? { natureName: p.nature_name } : {}),
        // ADR-206 遗留：个体文案只有我方带入队能提供（引擎不透 IV）；敌方不编。
        ...(importedIvTextByPet[p.name ?? ''] ? { ivText: importedIvTextByPet[p.name ?? ''] } : {}),
      };
    }),
    skills: (active?.skills ?? []).map((s) => ({
      name: s.name,
      power: s.power,
      energyCost: s.energy_cost,
      ...(active?.skill_overrides?.[s.name]?.power_delta
        ? { powerDelta: active.skill_overrides[s.name].power_delta }
        : {}),
    })),
    engine: {
      ...(active?.trait_name ? { traitName: active.trait_name } : {}),
      ...(Object.keys(traitBuffs).length > 0 ? { traitBuffs } : {}),
      ...(overrides.length > 0 ? { skillOverrides: overrides } : {}),
      buffCount: active?.buffs?.length ?? 0,
      permanentBuffCount: active?.permanent_buffs?.length ?? 0,
      permanentDebuffCount: active?.permanent_debuffs?.length ?? 0,
      ...(typeof active?.moe_stacks === 'number' && active.moe_stacks > 0
        ? { moeStacks: active.moe_stacks }
        : {}),
    },
  };
}

/**
 * 采集当前回合的五段证据。`dto` 缺省 = 用最近一次已推送镜像是解析（不重建，防递归/重复枚举）。
 * `force` = 报错点击时强制刷新当前回合面板字段。
 */
export function captureSessionTracePoint(
  dto?: OverlayBattleState,
  snap?: BattleSnapshot,
  force = false,
): void {
  const snapNow = snap ?? lastSnapshot;
  if (!snapNow || !Array.isArray(snapNow.sides) || snapNow.sides.length < 2) return;
  const truthNow = getProtocolTruth();
  let dtoNow: OverlayBattleState | null = dto ?? null;
  if (!dtoNow && lastPushedMirrorJson) {
    try {
      dtoNow = JSON.parse(lastPushedMirrorJson) as OverlayBattleState;
    } catch {
      dtoNow = null;
    }
  }
  const sig = `${snapNow.turn}|${truthNow.roundNo}|${truthNow.roundActions.length}|${truthNow.casts.length}|${dtoNow?.advice?.summary ?? ''}|${lastBlackboxDiff}|${truthNow.statusBoard?.my?.length ?? 0}:${truthNow.statusBoard?.enemy?.length ?? 0}|${truthNow.statStages?.my?.length ?? 0}:${truthNow.statStages?.enemy?.length ?? 0}`;
  if (!force && sig === lastTraceCaptureSig) return;
  lastTraceCaptureSig = sig;

  const homeIdx = typeof snapNow.home_side_idx === 'number' ? snapNow.home_side_idx : 0;
  const mySide = snapNow.sides[homeIdx];
  const enemySide = snapNow.sides[1 - homeIdx];
  if (!mySide || !enemySide) return;
  const advice = dtoNow?.advice;
  const traceTurn: Parameters<typeof recordTraceTurn>[0] = {
    roundNo: truthNow.roundNo || snapNow.turn,
    engineTurn: snapNow.turn,
    capturedAt: new Date().toISOString(),
    protocol: {
      roundNo: truthNow.roundNo,
      actions: truthNow.roundActions.map((a: ProtocolActionLine) => ({
        side: a.side,
        kind: a.kind,
        text: a.text,
        ...(a.pet ? { pet: a.pet } : {}),
        ...(a.skillId != null ? { skillId: a.skillId } : {}),
        ...(a.damage != null ? { damage: a.damage } : {}),
        ...(a.hpAfter != null ? { hpAfter: a.hpAfter } : {}),
        ...(a.statusKind ? { statusKind: a.statusKind } : {}),
        ...(a.endOfTurn ? { endOfTurn: true } : {}),
      })),
      casts: truthNow.casts.map((c) => c.skill),
      pendingUnattributed: truthNow.pendingUnattributed.length,
      speedObservation: truthNow.speedObservation,
      statStages: truthNow.statStages,
      statusBoard: truthNow.statusBoard,
    },
    state: { my: traceStateSide(mySide), enemy: traceStateSide(enemySide) },
    effects: {
      my: truthNow.statusBoard?.my ?? [],
      enemy: truthNow.statusBoard?.enemy ?? [],
    },
    damage: [],
    ...(dtoNow
      ? {
          panel: {
            my: tracePanelSide(dtoNow.my),
            enemy: tracePanelSide(dtoNow.enemy),
            ...(advice
              ? {
                  advice: {
                    state: advice.state,
                    thinking: advice.thinking === true,
                    summary: advice.summary,
                    bestAction: advice.bestAction,
                    myWinRate: advice.myWinRate,
                    myWinRateDelta: advice.myWinRateDelta,
                    enemyPrediction: advice.enemyPrediction,
                    tendency: advice.tendency,
                    degraded: advice.degraded === true,
                    degradedReason: advice.degradedReason ?? null,
                  },
                }
              : {}),
            ...(lastBlackboxDiff ? { blackboxDiff: lastBlackboxDiff } : {}),
          },
        }
      : {}),
  };
  recordTraceTurn(traceTurn);
  // ADR-551 P1：整局时间线（match_timeline/v1）追加到当前账本目录 timeline.ndjson，
  // 随导出/上传 zip 自动携带（不再只有 5 回合环形缓冲）。失败不阻断主链、只告警一次。
  try {
    void tauriInvoke('battle_ledger_timeline_append', {
      recordJson: JSON.stringify({
        schema: 'match_timeline/v1',
        kind: 'trace',
        ...traceTurn,
      }),
    }).catch((e) => {
      if (!timelinePersistWarned) {
        timelinePersistWarned = true;
        diagLog('panel', `[时间线] 追加失败（不阻断；旧壳/账本未建时正常降级）：${String(e)}`);
      }
    });
  } catch (e) {
    if (!timelinePersistWarned) {
      timelinePersistWarned = true;
      diagLog('panel', `[时间线] 追加异常（不阻断）：${String(e)}`);
    }
  }
}

/**
 * 速度线页 DTO（ADR-206 D3/D8 · B4）：槽序配对 + 引擎区间。
 *
 * 区间全部来自引擎（E8 `battle_speed_line`）——此前是「图鉴种族值结构推算 + 信念二选窄」
 * 双源，且与 Android 各自算一套（L1-018 禁止）。这里只做配对、是否不确定的判定与文案。
 */
function buildSpeedPage(snap: BattleSnapshot): OverlaySpeedPage | null {
  const homeIdx = typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
  const mine = battleSpeedLine(homeIdx);
  const theirs = battleSpeedLine(1 - homeIdx);
  if (!mine && !theirs) return null;
  const myPets = snap.sides[homeIdx]?.pets ?? [];
  const enemyPets = snap.sides[1 - homeIdx]?.pets ?? [];
  /**
   * ★ 2026-12-01（ADR-441 / E2）：特性速度加成。数值单源 = 引擎 WASM
   * `trait_speed_bonus_preview`（`traitSpeedBonusPreview.ts` 只算式不持表）。
   * 速度线此前主值口径不含特性 ⇒ 用户「迪莫特性加攻防速，速度线没变化」。
   * 现按「主值（配置）+ 含特性有效值」两段给：排序用有效值，显示主值+`+N`。
   */
  const traitDelta = (
    traitName: string | null | undefined,
    base: number,
    ball: string | null | undefined,
  ): { delta: number; text: string; name: string } | null => {
    if (!traitName || base <= 0) return null;
    // ★ ADR-442：带球种查询——「契约的形状」按球取档；未知/未配置 ⇒ 空（不猜）。
    const bonuses = getTraitSpeedBonuses(traitName, ball ?? '');
    if (bonuses.length === 0) return null;
    let delta = 0;
    const parts: string[] = [];
    for (const b of bonuses) {
      delta += computeBonusSpeed(base, b);
      const pct = b.type === 'multiplier'
        ? Math.round((b.multiplier ?? 0) * b.stacks * 100)
        : null;
      parts.push(pct != null ? `+${pct}%` : `+${(b.flatValue ?? 0) * b.stacks}`);
    }
    return { delta, text: parts.join('·'), name: traitName };
  };
  const count = Math.max(mine?.length ?? 0, theirs?.length ?? 0, myPets.length, enemyPets.length);
  // ADR-529：速度行槽位改按协议名单槽输出——引擎 pets 数组按首发旋转过，直接用引擎下标会把
  // 速度行高亮/选中、性格/个体映射（名单槽空间）错配到另一只宠；名称对位后统一到名单槽。
  const myRosterNames = getProtocolLineupNames('my');
  const enemyRosterNames = getProtocolLineupNames('enemy');
  const rosterSlotOf = (names: string[], name: string, fallback: number): number => {
    if (!name || names.length === 0) return fallback;
    const exact = names.findIndex((n) => n === name);
    if (exact >= 0) return exact;
    const loose = names.findIndex((n) => !!n && nameMatches(n, name));
    return loose >= 0 ? loose : fallback;
  };
  const rows: OverlaySpeedRow[] = [];
  for (let i = 0; i < count && i < 6; i += 1) {
    const m = mine?.[i];
    const e = theirs?.[i];
    const myName = m?.name || myPets[i]?.name || '';
    const enemyName = e?.name || enemyPets[i]?.name || '';
    if (!myName && !enemyName) continue;
    // RM-UI-030：协议形态名（速度线页头像精确形态用）。
    const myForm = myName ? protocolFormForPetName('my', myName) : '';
    const enemyForm = enemyName ? protocolFormForPetName('enemy', enemyName) : '';
    const mySpeed = (m?.speed ?? myPets[i]?.stats?.speed ?? 0) > 0 ? (m?.speed ?? myPets[i]?.stats?.speed ?? 0) : null;
    const theoryMin = e?.theory_min ?? 0;
    const theoryMax = e?.theory_max ?? 0;
    const obsMin = e?.belief_min ?? null;
    const obsMax = e?.belief_max ?? null;
    const effMin = obsMin ?? theoryMin;
    const effMax = obsMax ?? theoryMax;
    const uncertain = mySpeed != null && theoryMax > 0 && mySpeed >= effMin && mySpeed <= effMax;
    const basis =
      obsMin != null && obsMax != null
        ? `已收窄 ${obsMin}~${obsMax}`
        : theoryMax > 0
          ? `理论 ${theoryMin}~${theoryMax}`
          : null;
    // 特性来源：速度行名命中的引擎宠（名字对不上时按同槽兜底）。
    const myPetForTrait = myPets.find((p) => m?.name && p.name === m.name) ?? myPets[i];
    const enemyPetForTrait = enemyPets.find((p) => e?.name && p.name === e.name) ?? enemyPets[i];
    // ★ 2026-12-23 速度线小修批：有效速度优先取引擎 `stats_effective`（含特性条件加成 +
    // buff 层数；与 HUD ADR-453 P3 同口径）——旧路径 traitDelta 只含特性、漏 buff 增减速。
    // stats_effective 已含特性 ⇒ 不得再叠 traitDelta（双计）；旧 wasm 缺省时回落 traitDelta。
    const myEffFromEngine =
      typeof myPetForTrait?.stats_effective?.speed === 'number' && myPetForTrait.stats_effective.speed > 0
        ? myPetForTrait.stats_effective.speed
        : null;
    const myTrait = traitDelta(myPetForTrait?.trait_name, mySpeed ?? 0, myPetForTrait?.ball_type);
    const enemyTraitMin = traitDelta(enemyPetForTrait?.trait_name, theoryMin, enemyPetForTrait?.ball_type);
    const enemyTraitMax = traitDelta(enemyPetForTrait?.trait_name, theoryMax, enemyPetForTrait?.ball_type);
    const enemyTraitObsMin = obsMin != null
      ? traitDelta(enemyPetForTrait?.trait_name, obsMin, enemyPetForTrait?.ball_type)
      : null;
    const enemyTraitObsMax = obsMax != null
      ? traitDelta(enemyPetForTrait?.trait_name, obsMax, enemyPetForTrait?.ball_type)
      : null;
    rows.push({
      myIdx: rosterSlotOf(myRosterNames, myName, i),
      enemyIdx: rosterSlotOf(enemyRosterNames, enemyName, i),
      myName,
      enemyName,
      ...(myForm ? { myForm } : {}),
      ...(enemyForm ? { enemyForm } : {}),
      mySpeed,
      enemyTheoryMin: theoryMin,
      enemyTheoryMax: theoryMax,
      enemyObsMin: obsMin,
      enemyObsMax: obsMax,
      uncertain,
      obsBasis: basis,
      // ★ 2026-12-23 小修批：阵亡标记（协议阵亡名单 ∪ 引擎 fainted，与钉选死槽同口径）。
      ...(myName && (myPets[i]?.fainted === true || isProtocolPetDead('my', myName))
        ? { myFainted: true }
        : {}),
      ...(enemyName && (enemyPets[i]?.fainted === true || isProtocolPetDead('enemy', enemyName))
        ? { enemyFainted: true }
        : {}),
      ...(myEffFromEngine != null && mySpeed != null
        ? {
            mySpeedEffective: myEffFromEngine,
            mySpeedBonus: myEffFromEngine - mySpeed,
            ...(myPetForTrait?.trait_name ? { myTraitName: myPetForTrait.trait_name } : {}),
          }
        : myTrait
          ? {
              myTraitName: myTrait.name,
              mySpeedBonus: myTrait.delta,
              mySpeedEffective: (mySpeed ?? 0) + myTrait.delta,
            }
          : {}),
      ...(enemyTraitMax
        ? {
            enemyTraitName: enemyTraitMax.name,
            enemyTraitBonusText: enemyTraitMax.text,
            enemyTheoryMinEffective: theoryMin + (enemyTraitMin?.delta ?? 0),
            enemyTheoryMaxEffective: theoryMax + (enemyTraitMax.delta ?? 0),
            ...(obsMin != null && enemyTraitObsMin
              ? { enemyObsMinEffective: obsMin + enemyTraitObsMin.delta }
              : {}),
            ...(obsMax != null && enemyTraitObsMax
              ? { enemyObsMaxEffective: obsMax + enemyTraitObsMax.delta }
              : {}),
          }
        : {}),
    });
  }
  if (rows.length === 0) return null;
  return { dreamland: (snap.weather ?? '').toLowerCase() === 'dreamland', rows };
}

// ── ADR-351 P3 Batch C（2026-11-17）：PanelSnapshot/v2 装配 ────────────────────
//
// Windows 引擎会话在主窗 wasm（`@web/wasm/battleCore`）⇒ PanelSnapshot v2 由本文件
// （唯一 DTO 生产者）装配：v2 输入全部在握（速度行/伤害行/回合桶/军师/引擎下标/
// buff 账/roster·hp），经 wasm `battle_panel_snapshot`（Batch A 导出）出快照，挂 DTO
// `protocol.panel`。浮窗自此只排版（L1-003 收紧），本地显示推导副本随消费迁移删除。

/** B10 钉选回流态（浮窗 → 主窗 userAction；槽 1..=6，null = 跟随场上）。 */
const panelFocusPins: { my: number | null; enemy: number | null } = { my: null, enemy: null };

/** 钉选回流入口（userAction `panelFocusMy` / `panelFocusEnemy`；非法槽位按跟随处理）。 */
function setPanelFocusPin(side: 'my' | 'enemy', slot: number | null): void {
  const v =
    slot != null && Number.isInteger(slot) && slot >= 1 && slot <= 6 ? slot : null;
  if (panelFocusPins[side] === v) return;
  panelFocusPins[side] = v;
  pushCurrent();
}

/**
 * ★ ADR-404 G+H：技能条「当前选中的精灵」回流态（浮窗推断页 → 主窗 userAction `stripFocus`）。
 *
 * **与上面的 `panelFocusPins` 是两份不同的 UI 状态**：那份来自存活面板 chips / HUD 的钉选；这份来自
 * 推断页点头像——推断页自持选中态（`InferencePage` 的 `pinMy` / `effMySlot`），不会写那份。
 * 随机技格与敌方愿力威胁格按「对当前选中的精灵」算，必须读这一份：读成那份 ⇒ 点选场下精灵时
 * 技能条里混进按场上那只算出来的格（错数字比没数字更贵）。
 * 槽 1..=6；null = 跟随场上。只影响技能条附加数据的装配，不参与快照 focus 裁决。
 */
const stripFocusPins: { my: number | null; enemy: number | null } = { my: null, enemy: null };

/** 推断页选中槽回流入口；非法槽位按跟随处理；值没变不重建 DTO。 */
function setStripFocusPin(side: 'my' | 'enemy', slot: number | null): void {
  const v =
    slot != null && Number.isInteger(slot) && slot >= 1 && slot <= 6 ? slot : null;
  if (stripFocusPins[side] === v) return;
  stripFocusPins[side] = v;
  // ★ ADR-442 诊断：推断页选中回流是否到达、值是多少（换人后「—」定因用）。
  diagLog('skill-panel', `[strip-focus] ${side} pin=${v ?? 'null'}（推断页选中回流）`);
  // 交互回流：立即推（不吃 200ms 合并窗），用户点场下精灵看预估不再「等一下」。
  pushCurrent(true);
}

/**
 * B6：回合动态结构化桶 → `RoundsFact` 契约 JSON（camelCase 顶层 / snake_case 行，
 * 与 `protocol_rounds_json` 行契约逐字同名）。RoundsView 逐行中文串由 Rust
 * `panel_display::build_rounds_view` 单源成文（拍板1）。
 *
 * 行映射纪律：**原始行字段值零改写**（damage/hp_after/describe 原值透传），仅键名
 * 映射到契约。名字定位 = 阵容槽位合成簇（my: 1..6 / enemy: 401..406，与 Rust
 * `slot_of` 解码一致），构成 Rust `name_of` 回退链的 roster/creature/lineup 输入。
 *
 * 成文链保留面（如实登记，见 ADR-351 P3 Batch C 记录）：回合动态的可修正账本
 * （2026-10-22 用户裁定 = 唯一回合动态面）以 TS 文本为修正媒介（correctRoundAction
 * 重建 / rowToCloseInput 反解驱动引擎收束）⇒ TS 成文链保留；快照行对**结构化字段
 * 缺席**的行（magic/switch 的 from/to 与 cast 的名字不可定槽）走 ADR-187 G20 `text`
 * 原样上屏通道（透传，非本地推导）。
 */
function buildRoundsFact(): Record<string, unknown> | undefined {
  const hist = getRoundHistory();
  const inprog = getRoundInProgressActions();
  if (hist.length === 0 && inprog.actions.length === 0) return undefined;
  const lineupMy = getProtocolLineupNames('my');
  const lineupEnemy = getProtocolLineupNames('enemy');
  const clusterOfName = (side: 'my' | 'enemy', name: string): number | null => {
    const n = (name ?? '').trim();
    if (!n) return null;
    const names = side === 'my' ? lineupMy : lineupEnemy;
    const idx = names.findIndex((x) => x && nameMatches(x, n));
    return idx >= 0 ? (side === 'my' ? idx + 1 : idx + 401) : null;
  };
  const toRow = (a: ProtocolActionLine): Record<string, unknown> => {
    const direction = a.side === 'my' ? 'c2s' : a.side === 'enemy' ? 's2c' : 'unknown';
    // G20 文本透传（结构化字段缺席 / 名字不可定槽 / 携带溢出后缀——见函数头登记）。
    const passthrough = (): Record<string, unknown> => ({
      kind: 'cast',
      direction,
      text: a.text,
      ...(a.skillId != null ? { skill_id: a.skillId } : {}),
      ...(a.t != null ? { t_wall_usec: a.t * 1000 } : {}),
    });
    const sideKey: 'my' | 'enemy' | null = a.side === 'my' || a.side === 'enemy' ? a.side : null;
    if (a.kind === 'skill' && !a.damageLine) {
      const describe = a.skillId != null ? protocolSkillNameOf(a.skillId) : null;
      const cluster = sideKey && a.pet ? clusterOfName(sideKey, a.pet) : null;
      if (!describe || cluster == null) return passthrough();
      return {
        kind: 'cast',
        direction,
        actor_cluster: cluster,
        describe,
        ...(a.skillId != null ? { skill_id: a.skillId } : {}),
        ...(a.t != null ? { t_wall_usec: a.t * 1000 } : {}),
      };
    }
    if (a.kind === 'skill' && a.damageLine) {
      const cluster = sideKey && a.pet ? clusterOfName(sideKey, a.pet) : null;
      // ★溢出后缀红线（ADR-351 分歧登记表「B6 溢出后缀」）：溢出量是协议同步块的
      // live 字段，rounds 行契约无 overflow、亦不可由行内既有字段推导（需击前血量）
      // ⇒ 携带溢出的伤害行透传 TS 文本（后缀不静默丢）；待扩 rounds 行契约后下沉。
      if (cluster == null || (typeof a.overflow === 'number' && a.overflow > 0)) {
        return passthrough();
      }
      return {
        kind: 'damage',
        direction,
        target_cluster: cluster,
        target_side: sideKey,
        ...(a.damage != null ? { damage: a.damage } : {}),
        ...(a.hpAfter != null ? { hp_after: a.hpAfter } : {}),
        ...(a.skillId != null ? { skill_id: a.skillId } : {}),
        ...(a.t != null ? { t_wall_usec: a.t * 1000 } : {}),
      };
    }
    if (a.kind === 'trait') {
      const describe = a.skillId != null ? protocolSkillNameOf(a.skillId) : null;
      const cluster = sideKey && a.pet ? clusterOfName(sideKey, a.pet) : null;
      if (!describe || cluster == null) return passthrough();
      return {
        kind: 'cast',
        direction,
        actor_cluster: cluster,
        describe,
        special: 'trait',
        ...(a.skillId != null ? { skill_id: a.skillId } : {}),
        ...(a.t != null ? { t_wall_usec: a.t * 1000 } : {}),
      };
    }
    if (a.kind === 'faint') {
      const cluster = sideKey && a.pet ? clusterOfName(sideKey, a.pet) : null;
      if (cluster == null) return passthrough();
      return {
        kind: 'death',
        direction,
        target_cluster: cluster,
        target_side: sideKey,
        ...(a.t != null ? { t_wall_usec: a.t * 1000 } : {}),
      };
    }
    // magic（from/to 仅存在于文本——账本修正媒介）等：G20 透传。
    return passthrough();
  };
  const clean = (names: string[]) => names.map((n) => (n ?? '').trim()).filter(Boolean);
  return {
    roundNo: getProtocolTruth().roundNo,
    closed: hist.map((r) => ({ round: r.round, rows: r.actions.map(toRow) })),
    current: inprog.actions.map(toRow),
    // tail 沿用现值：回合账本 40 上限（supervision.rounds 全量携带口径，ADR-243）。
    tail: 40,
    names: {
      clusterNames: [],
      roster: [
        ...lineupMy.map((name, i) => ({ clusterId: i + 1, slot: i + 1, side: 'my', name: name ?? '' })),
        ...lineupEnemy.map((name, i) => ({ clusterId: i + 401, slot: i + 1, side: 'enemy', name: name ?? '' })),
      ],
      creatureMy: clean(lineupMy),
      creatureEnemy: clean(lineupEnemy),
      lineupMy: clean(lineupMy),
      lineupEnemy: clean(lineupEnemy),
    },
  };
}

/** PanelSnapshot 装配失败留痕去重（wasm 缺导出/解析失败只记一次，防每帧刷屏）。 */
let panelSnapshotFailLogged = '';

/**
 * 装配 PanelInput v2 → wasm `battle_panel_snapshot` → 快照对象（失败 ⇒ 不带 panel 键）。
 *
 * 输入面（全部为既在握数据，零新通道）：出战/替补槽 = 协议名单 + 逐宠 HP 真值（出战槽
 * 用镜像合并值，与面板当前显示同源）；buff 账 = 引擎 fieldState 冻结层数（B5）；速度行
 * = E8 速度页（B2）；伤害行 = 双侧技能富行的百分比字段（B3）；rounds = 结构化桶（B6）；
 * focus = 钉选回流态（B10，敌方优先 = Android carryFocus 口径）。
 * **不装配**：B4 config（引擎信念包络面 vs 快照单配置五槽语义不同，随 Android B4 待
 * 用户拍板——ADR-351 B4 待决）；B8 advisor（Windows 无军师单行消费方）；B9 revealed
 * （两端一致暂缓）——三项均显式登记于 ADR-351 P3 Batch C 记录。
 */
function buildPanelSnapshotAttach(
  snap: BattleSnapshot | null,
  ctx: {
    myMirror: OverlaySideState;
    enemyMirror: OverlaySideState;
    speedPage: OverlaySpeedPage | null;
    staticEnemy: OverlaySpeedPoint | null;
    fieldState: unknown;
  },
): { panel?: Record<string, unknown>; panelFocusSent?: { my: number | null; enemy: number | null } } {
  const tr = getProtocolTruth();
  const homeIdx = typeof snap?.home_side_idx === 'number' ? snap.home_side_idx : 0;
  const focus =
    panelFocusPins.enemy != null
      ? { side: 'enemy', slot: panelFocusPins.enemy }
      : panelFocusPins.my != null
        ? { side: 'my', slot: panelFocusPins.my }
        : undefined;
  const sidesPets =
    (
      ctx.fieldState as
        | { sides?: Array<{ pets?: Array<{ name?: string; freeze?: number }> }> }
        | null
    )?.sides ?? [];
  const slotFacts = (sideKey: 'my' | 'enemy', mirror: OverlaySideState): Array<Record<string, unknown>> => {
    const names = getProtocolLineupNames(sideKey);
    const forms = getProtocolLineupForms(sideKey);
    const truthSide = sideKey === 'my' ? tr.my : tr.enemy;
    const hpByName = truthSide?.hpByName ?? {};
    const truthActiveSlot = truthSide?.activeSlot ?? -1;
    const engineSide = snap ? snap.sides[sideKey === 'my' ? homeIdx : 1 - homeIdx] : null;
    const engineFaintedByName = new Map(
      (engineSide?.pets ?? []).map((p) => [p.name ?? '', p.fainted === true]),
    );
    const engineSideIdx = sideKey === 'my' ? homeIdx : 1 - homeIdx;
    const fieldPets = sidesPets[engineSideIdx]?.pets ?? [];
    return names.map((name, i): Record<string, unknown> => {
      // ★ 2026-12-01：阵亡槽不得再标 onField——死亡到补位之间是**诚实空态**，
      // 不能让焦点环/速度线继续跟随尸体（activeSlot 本身仍留着给引擎注入用）。
      const isActive = truthActiveSlot === i && mirror.roster?.[i]?.fainted !== true;
      const hpTruth = name ? hpByName[name] : undefined;
      // 出战槽 HP = 镜像合并值（协议 > 引擎 > 人工纠偏——与面板当前显示同源，仅拼串
      // 下沉）；替补槽 = 协议逐宠真值（缺席 ⇒ 不带键 = unknown，不猜）。
      const hpRaw = isActive ? mirror.hp : hpTruth?.hp;
      const hpMaxRaw = isActive ? mirror.hpMax : hpTruth?.hpMax;
      const pet = name ? fieldPets.find((p) => p.name === name) : undefined;
      const freeze = typeof pet?.freeze === 'number' && pet.freeze > 0 ? pet.freeze : 0;
      return {
        slot: i + 1,
        ...(name ? { name } : {}),
        ...(forms[i] ? { formUid: forms[i] } : {}),
        // 出战未判定（activeSlot<0）⇒ 全槽不带 onField（unknown，不猜）。
        ...(truthActiveSlot >= 0 ? { onField: isActive } : {}),
        ...(typeof hpRaw === 'number' && Number.isFinite(hpRaw) ? { hp: Math.max(0, Math.round(hpRaw)) } : {}),
        ...(typeof hpMaxRaw === 'number' && hpMaxRaw > 0 ? { hpMax: Math.round(hpMaxRaw) } : {}),
        // buff 账：引擎 fieldState 有该宠 ⇒ Some（空账 = 无冻结）；无该宠 ⇒ None（unknown）。
        ...(pet
          ? {
              buffs: [
                ...(freeze > 0
                  ? [{ name: '冻结', stacks: freeze, displayStyle: null, hidden: false, displayable: true }]
                  : []),
              ],
            }
          : {}),
        ...(name && engineFaintedByName.get(name) === true ? { engineFainted: true } : {}),
      };
    });
  };
  const damageRows = (skills: OverlaySkillInfo[]): Array<Record<string, unknown>> =>
    skills.map((sk) => {
      const p = sk.damagePresentation;
      const useObserved = p?.source === 'observed' && p.primary > 0;
      return {
        ...(sk.name ? { name: sk.name } : {}),
        min: sk.min,
        max: sk.max,
        mostLikely: sk.mostLikely,
        hpPct: sk.hpPct,
        // ADR-444 D4.2：协议实测可用 ⇒ HUD 伤害 chips 以实测为主值（面板不给假估算）。
        ...(useObserved
          ? {
              observed: p.primary,
              observedLabel: p.label,
              ...(p.warning ? { warning: p.warning } : {}),
            }
          : {}),
      };
    });
  const input = {
    // epoch = 对局纪元（跨局递增、局内稳定）——**不得用 Date.now()**：DTO 内容签名
    // 去重（pushBattleStateCoalesced / lastProtocolOnlyJson）会把逐拍变化的毫秒当
    // 内容差异 ⇒ 去重失效、每拍重推（F-43⑤「883 次/局推瘫面板」同源事故）。
    epoch: getProtocolBattleEpoch() || 0,
    ...(tr.roundNo > 0
      ? { turn: tr.roundNo }
      : typeof snap?.turn === 'number'
        ? { turn: snap.turn }
        : {}),
    engineActive: true,
    my: slotFacts('my', ctx.myMirror),
    enemy: slotFacts('enemy', ctx.enemyMirror),
    ...(focus ? { focus } : {}),
    ...(typeof snap?.sides[homeIdx]?.current_idx === 'number'
      ? { engineActiveMy: snap.sides[homeIdx].current_idx }
      : {}),
    ...(typeof snap?.sides[1 - homeIdx]?.current_idx === 'number'
      ? { engineActiveEnemy: snap.sides[1 - homeIdx].current_idx }
      : {}),
    ...(ctx.enemyMirror.activeName ? { enemyActiveName: ctx.enemyMirror.activeName } : {}),
    speedRows: (ctx.speedPage?.rows ?? []).map((r) => ({
      ...(r.enemyName ? { enemyName: r.enemyName } : {}),
      ...(r.enemyObsMin != null ? { enemyObsMin: r.enemyObsMin } : {}),
      ...(r.enemyObsMax != null ? { enemyObsMax: r.enemyObsMax } : {}),
      enemyTheoryMin: r.enemyTheoryMin ?? 0,
      enemyTheoryMax: r.enemyTheoryMax ?? 0,
    })),
    ...(ctx.staticEnemy
      ? {
          staticSpeedEnemy: {
            speed: ctx.staticEnemy.speed ?? 0,
            ...(ctx.staticEnemy.speedMin != null ? { speedMin: ctx.staticEnemy.speedMin } : {}),
            ...(ctx.staticEnemy.speedMax != null ? { speedMax: ctx.staticEnemy.speedMax } : {}),
          },
        }
      : {}),
    damageRatioRows: damageRows(ctx.enemyMirror.skills),
    damageHpMaxRows: damageRows(ctx.myMirror.skills),
    ...(ctx.enemyMirror.hpMax > 0 ? { defenderHpMax: Math.round(ctx.enemyMirror.hpMax) } : {}),
    ...(() => {
      const fact = buildRoundsFact();
      return fact ? { rounds: fact } : {};
    })(),
  };
  const raw = battlePanelSnapshot(JSON.stringify(input));
  if (!raw) {
    if (panelSnapshotFailLogged !== 'no-export') {
      panelSnapshotFailLogged = 'no-export';
      diagLog('panel', 'PanelSnapshot 装配缺席：wasm 无 battle_panel_snapshot 导出/未就绪（消费端按 unknown 渲染）');
    }
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && !('error' in parsed)) {
      return { panel: parsed, panelFocusSent: { my: panelFocusPins.my, enemy: panelFocusPins.enemy } };
    }
    if (panelSnapshotFailLogged !== 'error') {
      panelSnapshotFailLogged = 'error';
      diagLog('panel', `PanelSnapshot 装配失败（wasm 返回 error，按快照缺席处理）：${raw.slice(0, 200)}`);
    }
  } catch {
    if (panelSnapshotFailLogged !== 'bad-json') {
      panelSnapshotFailLogged = 'bad-json';
      diagLog('panel', 'PanelSnapshot 装配失败：快照 JSON 解析异常（按缺席处理，不回落本地推导）');
    }
  }
  return {};
}

/** 2026-12-02：假阵亡黑匣子 diff 去重签名（计数不变不重复刷行；新局清空）。 */
let lastInvariantDiffSig = '';

let planLineCache: { key: string; view: TeamPlanLineView | null } | null = null;
/** 黑匣子去重签名：计划线/搜索先验状态变化才打一行（`[advisor-plan]`），供打完一局机读判读。 */
let planLineLogSig = '';
let planPriorLogSig = '';

/** RM-AI-031 呈现路：确定性重规划建议（wasm `advisor_set_plan_prior` 回包 replanAdvice；建议非动作）。 */
export interface PlanReplanAdviceView {
  kind: string;
  step_index?: number | null;
  detail: string;
  reasons?: string[];
}

/** 最近一次 syncAdvisorPlanPrior 回包里的重规划建议（无触发 / 无剧本 / 旧 wasm ⇒ null）。 */
let planReplanAdvice: PlanReplanAdviceView | null = null;

/** 从协议回合账本投影我方动作（计划线展示与搜索偏置提示共用，避免两处分叉）。 */
function collectPlanObservedActions(): TeamPlanObservedAction[] {
  const observed: TeamPlanObservedAction[] = [];
  for (const round of getRoundHistory()) {
    for (const a of round.actions) {
      if (a.side !== 'my' || a.damageLine) continue;
      if (!['skill', 'switch', 'magic', 'trait'].includes(a.kind)) continue;
      observed.push({
        kind: a.kind,
        text: a.text,
        skill_id: a.skillId ?? null,
        switch_to_name: a.switchToName ?? null,
      });
    }
  }
  return observed;
}

/**
 * RM-LINEUP-007 B：把我方当前计划步写入 wasm 会话（搜索根层软偏置；不写真值）。
 * 逻辑在 Rust `team_plan::plan_prior_hint` 单源；无剧本/旧 wasm 缺导出 ⇒ 静默不偏置。
 */
function syncAdvisorPlanPrior(): void {
  try {
    const script = getFrozenGamescriptSnapshot();
    if (!script) return;
    const observed = collectPlanObservedActions();
    const applied = advisorSetPlanPrior(script, observed);
    // RM-AI-031 呈现路：解析回包 replanAdvice（建议非动作；无触发/旧 wasm/解析失败 ⇒ null 不编）。
    let replan: PlanReplanAdviceView | null = null;
    if (applied) {
      try {
        const parsed = JSON.parse(applied) as { replanAdvice?: PlanReplanAdviceView | null };
        const ra = parsed?.replanAdvice;
        if (ra && typeof ra === 'object' && typeof ra.detail === 'string' && ra.detail) {
          replan = ra;
        }
      } catch {
        /* 解析失败 = 无建议 */
      }
    }
    planReplanAdvice = replan;
    // RM-LINEUP-007 B 黑匣子：同步结果（applied/none/no_session + 当前计划步）变化才留痕。
    // 偏差/完成 ⇒ wasm 返回 none 并清空会话提示；实机日志可据此判「偏离后不再强推计划步」。
    const sig = `${applied ?? 'null'}|${observed.length}`;
    if (sig !== planPriorLogSig) {
      planPriorLogSig = sig;
      diagLog('advisor-plan', `prior=${applied ?? 'null'} observed=${observed.length}`);
    }
  } catch {
    /* 计划偏置失败不得阻断军师搜索 */
  }
}

/**
 * RM-LINEUP-007 B：我方剧本计划线（展示用）。
 *
 * 输入 = 开局冻结的 `team_gamescript/v1` 快照 + 协议回合账本里的我方动作；解析/推进/
 * 偏离判定在 Rust `battle_ai::team_plan`（wasm `team_plan_line_json`），TS 只做投影缓存。
 * 无剧本 / 旧 wasm 缺导出 ⇒ null（不渲染计划块，不影响军师）。
 */
function currentPlanLineForDto(): TeamPlanLineView | null {
  let script: string | null = null;
  try {
    script = getFrozenGamescriptSnapshot();
  } catch {
    script = null;
  }
  if (!script) return null;
  const observed = collectPlanObservedActions();
  const key = `${script.length}:${script}|${observed
    .map((a) => `${a.kind}:${a.skill_id ?? ''}:${a.text}`)
    .join('|')}`;
  if (planLineCache && planLineCache.key === key) return planLineCache.view;
  const view = teamPlanLine(script, observed);
  planLineCache = { key, view };
  // RM-LINEUP-007 B 黑匣子：计划线状态（步骤 done/current/deviated/todo、当前步、偏离）变化才留痕，
  // 用户实机只需说「打完了」，日志即可判 H1 计划线是否显示/推进/偏离替换，不靠截图口述（L1-019 不猜）。
  const logSig = view
    ? JSON.stringify({
        status: view.status,
        total: view.total,
        current: view.current_index,
        label: view.current_label,
        detail: view.current_detail,
        completed: view.completed,
        steps: view.steps,
        deviation: view.deviation,
        warnings: view.warnings,
        observed: observed.length,
      })
    : 'null';
  if (logSig !== planLineLogSig) {
    planLineLogSig = logSig;
    diagLog('advisor-plan', `line=${logSig}`);
  }
  return view;
}

export function snapshotToMirrorJson(snap: BattleSnapshot, cause: PreviewCause = 'unknown'): string | null {  if (!snap || !Array.isArray(snap.sides) || snap.sides.length < 2) return null;
  // ★ 2026-12-02（用户「非场上精灵伤害算得有点慢，rust 不是很快吗」）：**先量再优化**。
  // ADR-447 P1a：每次装配都计入直方图/总次数；明细行仍按总耗时阈值与签名去重防刷屏。
  dtoBuildTotal += 1;
  const dtoBuildSeq = dtoBuildTotal;
  const __t0 = mirrorNowMs();
  const homeIdx = typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
  const mySide = snap.sides[homeIdx] ?? null;
  const enemySide = snap.sides[1 - homeIdx] ?? null;
  // ADR-447 P1a.1：装配内容键短哈希（同上下文 p95 / 同快照 ≤1 的机械分组用；非缓存判定）。
  const __buildKeyHash = quickKeyHash(
    `${homeIdx}|${snap.damage_context_hash ?? '-'}|${beliefVersion}|${previewEpoch}|${snap.turn ?? '-'}`,
  );
  // ADR-414 AD-3：观战/判定中不算预估（省算力 + 语义干净；空表 ⇒ 下游技能格/威胁表全缺席）。
  const previews = derivationsAllowed() ? previewsFor(snap, cause) : emptyPreviews();
  const __tPreviews = mirrorNowMs();
  if (snap.finished && !authoritativeSettled) {
    diagLog('mirror', `引擎判终局（辅助判据·不采信）：snap.finished=true 但权威结算未到——保持 battle 呈现等协议结算`);
  }
  const phase = authoritativeSettled
    ? 'finished'
    : snap.pending
      ? snap.pending.type
      : 'battle';
  // ── ADR-244 D3：阵亡/脱离补位窗口（双源取先到 + 互证）─────────────────────
  // 源 A（引擎）= 快照 `pending.type='switch'` 且请求方 = 我方；
  // 源 B（协议）= 协议阵亡名单命中我方当前出战（换人后 activeName 变化即自愈关闭）。
  // 两源都到 ⇒ `both`；只有协议到（引擎尚未暂停）⇒ 候选为空、`rankSource='pending'`，
  // **不编候选**（L1-019）；只有引擎到 ⇒ `engine`。
  // ADR-244 D4②：牺牲计划（「换 A 送掉 → 强制阵亡接 B」）——仅在非补位窗口计算，
  // wasm 侧已按「已分胜负 / 补位窗口优先 / 无价值网」返回 null（不编计划）。
  let sacrificePlans: Array<{ sacrifice: string; successor: string; winRate: number }> | null = null;
  const __tPlan0 = mirrorNowMs();
  let __tSacrifice = __tPlan0;
  let forcedSwitch: OverlayForcedSwitch | null = null;
  {
    const homePets = mySide?.pets ?? [];
    const myActiveName = (homePets[typeof mySide?.current_idx === 'number' ? mySide.current_idx : 0]?.name ?? '').trim();
    const engineReq =
      snap.pending && snap.pending.type === 'switch' && snap.pending.side_idx === homeIdx
        ? snap.pending
        : null;
    const protoDead = myActiveName ? isProtocolPetDead('my', myActiveName) : false;
    if (!engineReq && !protoDead) {
      const rawPlans = sessionSacrificePlans();
      if (rawPlans) {
        try {
          const parsed = JSON.parse(rawPlans) as {
            plans?: Array<{ sacrifice?: string; successor?: string; winRate?: number }>;
          };
          const rows = (parsed.plans ?? [])
            .map((p) => ({
              sacrifice: String(p.sacrifice ?? ''),
              successor: String(p.successor ?? ''),
              winRate: Number(p.winRate ?? 0),
            }))
            .filter((p) => p.sacrifice && p.successor);
          if (rows.length > 0) sacrificePlans = rows;
        } catch {
          /* 解析失败 = 不展示（不编数据） */
        }
      }
    }
    __tSacrifice = mirrorNowMs();
    if (engineReq || protoDead) {
      let candidates: OverlayForcedSwitchCandidate[] = [];
      let enemyCandidates: OverlayForcedSwitchCandidate[] = [];
      let rankSource: OverlayForcedSwitch['rankSource'] = 'pending';
      let note = '';
      // 2026-12-24：脱离强制换人（风隐等）通过 pending.source 前缀 `protocol_detach`
      // 识别；wasm switch_options 另给 kind/reason/bothSides/enemyCandidates（单源）。
      const pendingSource = String((engineReq as { source?: unknown } | null)?.source ?? '');
      const detachSource = pendingSource.startsWith('protocol_detach');
      let kind: NonNullable<OverlayForcedSwitch['kind']> = detachSource
        ? 'detach'
        : engineReq && engineReq.is_faint === false
          ? 'force'
          : 'faint';
      let reason = detachSource
        ? pendingSource.replace(/^protocol_detach:/, '').replace(/:both$/, '')
        : '';
      let bothSides = detachSource && pendingSource.endsWith(':both');
      const mapCand = (c: {
        pet?: string;
        petIndex?: number;
        hpPct?: number;
        speed?: number;
        winRate?: number | null;
      }): OverlayForcedSwitchCandidate => ({
        pet: String(c.pet ?? ''),
        petIndex: Number(c.petIndex ?? -1),
        hpPct: Number(c.hpPct ?? 0),
        speed: Number(c.speed ?? 0),
        winRate: typeof c.winRate === 'number' ? c.winRate : null,
      });
      if (engineReq) {
        const raw = sessionSwitchOptions();
        if (raw) {
          try {
            const parsed = JSON.parse(raw) as {
              available?: boolean;
              source?: string;
              note?: string;
              kind?: string;
              reason?: string;
              bothSides?: boolean;
              candidates?: Array<{ pet?: string; petIndex?: number; hpPct?: number; speed?: number; winRate?: number | null }>;
              enemyCandidates?: Array<{ pet?: string; petIndex?: number; hpPct?: number; speed?: number; winRate?: number | null }>;
            };
            if (parsed.available && Array.isArray(parsed.candidates)) {
              candidates = parsed.candidates.map(mapCand);
              rankSource = parsed.source === 'value_net' ? 'value_net' : 'unranked';
              note = String(parsed.note ?? '');
              if (parsed.kind === 'faint' || parsed.kind === 'detach' || parsed.kind === 'force') {
                kind = parsed.kind;
              }
              if (typeof parsed.reason === 'string') reason = parsed.reason;
              if (typeof parsed.bothSides === 'boolean') bothSides = parsed.bothSides;
              if (Array.isArray(parsed.enemyCandidates) && parsed.bothSides) {
                enemyCandidates = parsed.enemyCandidates.map(mapCand);
              }
            }
          } catch {
            /* 解析失败 = 不展示候选（不编数据） */
          }
        }
      }
      forcedSwitch = {
        active: true,
        deadPet: (engineReq?.pet_name ?? myActiveName) || '—',
        source: engineReq && protoDead ? 'both' : engineReq ? 'engine' : 'protocol',
        candidates,
        rankSource,
        note,
        kind,
        ...(reason ? { reason } : {}),
        ...(bothSides ? { bothSides: true } : {}),
        ...(enemyCandidates.length > 0 ? { enemyCandidates } : {}),
      };
    }
  }
  const __tSwitch = mirrorNowMs();
  const advice: OverlayAdvice = {
    ...(adviceData ?? emptyAdvice()),
    degraded: adviceDegraded,
    degradedReason: adviceDegraded ? adviceDegradedReason : null,
  };
  const planLine = currentPlanLineForDto();
  const __tAdvice = mirrorNowMs();
  // 批10续（2026-09-22 用户反馈）：速度线按**实际速度降序全局混排**（旧：先我方全队再
  // 敌方全队——不反映速度序）。我方/敌方区分交给渲染端维度（色彩+字体），排序只认速度。
  const speedLine: OverlaySpeedPoint[] = [];
  // ADR-529：敌方速度 = 校准配置投影（先验 seed + 局内观测同一解集）；Rust 单点
  // `battle_speed_line` 与 belief summary 共用同一份解集，TS 只做配对/渲染。
  const enemyCalibratedSpeedRows = battleSpeedLine(1 - homeIdx);
  for (const side of [mySide, enemySide]) {
    const isEnemy = side === enemySide;
    const lineupNames = getProtocolLineupNames(isEnemy ? 'enemy' : 'my');
    (side?.pets ?? []).forEach((p, i) => {
      if (p.fainted) return;
      // 2026-10-18（速度线错名/大白狗串位根因）：引擎敌方 pets 数组按**先验首发旋转**
      //（slotMap 例 `敌[5,0,1,2,4,3]`），`lineupNames[i]` 是协议名单槽序——两者下标
      // 不同源，旧实现按 i 取名会把名字整排错位（大白狗出现在别的槽/看起来像多出一只）。
      // 引擎宠名 = 协议注入后的名字（与名单同源），优先用它；仅占位槽回落名单名。
      const placeholder = !p.name || p.name.startsWith('未知精灵');
      const nm = placeholder ? (lineupNames[i] ?? p.name ?? '') : p.name;
      if (!nm) return;
      // RM-UI-030：协议形态名随速度点透传（头像精确形态用；缺省 = 未知）。
      const form = protocolFormForPetName(isEnemy ? 'enemy' : 'my', nm);
      if (isEnemy) {
        // 旧实现先看 `p.stats.speed > 0` 判 exact——敌我引擎播种后该值恒 >0（只是先验
        // 满个体/播种配置），导致速度线永不吃信念/观测收窄，且与速度线页双来源。
        // 现统一：校准解集（先验+观测）→ 区间/单点；无解集才回落 Rust 理论区间。
        const beliefRange = lastSnapshot ? beliefSpeedRangeFor(1 - homeIdx, i) : null;
        if (beliefRange && beliefRange.max > 0) {
          const exact = beliefRange.min === beliefRange.max;
          speedLine.push(
            exact
              ? { name: nm, speed: beliefRange.min, isEnemy, speedSource: 'belief', ...(form ? { form } : {}) }
              : {
                  name: nm,
                  speed: 0,
                  isEnemy,
                  speedMin: beliefRange.min,
                  speedMax: beliefRange.max,
                  speedSource: 'belief',
                  ...(form ? { form } : {}),
                },
          );
          return;
        }
        const row = enemyCalibratedSpeedRows?.[i];
        const theoryMin = typeof row?.theory_min === 'number' ? row.theory_min : null;
        const theoryMax = typeof row?.theory_max === 'number' ? row.theory_max : null;
        if (theoryMin != null && theoryMax != null && theoryMax > 0) {
          speedLine.push({
            name: nm,
            speed: 0,
            isEnemy,
            speedMin: theoryMin,
            speedMax: theoryMax,
            speedSource: 'dex',
            ...(form ? { form } : {}),
          });
          return;
        }
        // 旧 wasm（无 battle_speed_line）降级：图鉴结构区间（当前产物不走到这里）。
        const fallback = speedRangeFor(nm);
        speedLine.push(
          fallback
            ? {
                name: nm,
                speed: 0,
                isEnemy,
                speedMin: fallback.min,
                speedMax: fallback.max,
                speedSource: 'dex',
                ...(form ? { form } : {}),
              }
            : { name: nm, speed: 0, isEnemy, ...(form ? { form } : {}) },
        );
        return;
      }
      const known = p.stats.speed;
      if (known > 0) {
        speedLine.push({ name: nm, speed: known, isEnemy, speedSource: 'exact', ...(form ? { form } : {}) });
        return;
      }
      // 我方速度未知（引擎该侧无数据）⇒ 给图鉴种族值区间（用户口径：显区间比显 0 有用）
      const range = speedRangeFor(nm);
      speedLine.push(
        range
          ? {
              name: nm,
              speed: 0,
              isEnemy,
              speedMin: range.min,
              speedMax: range.max,
              speedSource: 'dex',
              ...(form ? { form } : {}),
            }
          : { name: nm, speed: 0, isEnemy, ...(form ? { form } : {}) },
      );
    });
    // V51 速度线补位（2026-09-28 用户症状 2「双方 12 只都有，部分精灵速度不呈现」）：
    // 引擎快照该侧 pets 不足 6（敌方未播种/部分播种）时，**协议名单剩余槽**按图鉴区间
    // 补齐——名字/槽序 = 0x3bc 协议真值，速度区间 = 种族值结构推算（V42e 同口径），
    // 引擎槽位到达后自然被上面的真值路径覆盖（渐进富化）。
    const engineCount = (side?.pets ?? []).length;
    const lineupForms = protocolLineupFor(isEnemy ? 'enemy' : 'my').forms;
    for (let i = engineCount; i < lineupNames.length && i < 6; i += 1) {
      const nm = lineupNames[i];
      if (!nm) continue;
      const form = lineupForms[i] ?? '';
      const range = speedRangeFor(nm);
      speedLine.push(
        range
          ? {
              name: nm,
              speed: 0,
              isEnemy,
              speedMin: range.min,
              speedMax: range.max,
              ...(form ? { form } : {}),
            }
          : { name: nm, speed: 0, isEnemy, ...(form ? { form } : {}) },
      );
    }
  }
  speedLine.sort((a, b) => b.speed - a.speed);
  // V53 速度线成员取证（2026-09-29 局「布灵布灵整局未上速度线」）：成员清单变化才记一行
  // ——缺席/错位/重名从此有直接证据（引擎槽位 vs 协议名单映射的核对面）。
  {
    const memberKey = speedLine.map((p) => `${p.isEnemy ? '敌' : '我'}${p.name}`).join('|');
    if (memberKey !== lastSpeedMemberKey) {
      lastSpeedMemberKey = memberKey;
      diagLog('panel', `速度线成员(${speedLine.length})：${memberKey}`);
    }
  }
  const __tSpeed = mirrorNowMs();
  // FB-56/57：通道健康度（本函数作用域一次读取；轮询节奏由 poller 侧节流控制）。
  const captureHealth = captureChannelHealth();
  // justDied = 首次跨过「零包 ≥90s」阈的边沿（模块单例，双路径共享只触发一次）——
  // 面板 chip 只在回合 tab 可见，brief note 负责跨 tab 提醒（FB-57 主诉即「没数据也没人告诉我」）。
  if (captureHealth.justDied) {
    // ADR-306 W1：按原因码给可行动提示（不是「软件坏了」而是「哪条链路断了」）。
    void showBriefNote(captureDeadBriefNote(captureHealth)).catch(() => {});
  }
  // ADR-298 D4-1：建议与合法集必须来自**同一决策点**。
  // 两侧 turn/state_fingerprint 任一不一致 ⇒ 停发推荐，保留 summary/annotations
  // （局面事实仍有效），显式标 decision_point_mismatch。
  // 旧引擎产物无坐标 = "未知"，不冒充一致（L1-019）。
  const __tLegal0 = mirrorNowMs();
  const legalEnvHome = battleLegalActionsEnvelope(homeIdx);
  const __tLegal = mirrorNowMs();
  const legalIdentityFp = legalEnvHome.identity_fingerprint ?? legalEnvHome.state_fingerprint ?? null;
  const decisionPointComparable =
    legalEnvHome.turn != null &&
    legalIdentityFp != null &&
    advice.decisionTurn != null &&
    advice.decisionIdentityFingerprint != null;
  const decisionPointMismatch =
    decisionPointComparable &&
    (advice.decisionTurn !== legalEnvHome.turn ||
      advice.decisionIdentityFingerprint !== legalIdentityFp);
  // ★ issue #187 裁定 (b) 的合法性守闸：身份层一致（同一决策点）但**推荐动作已不在当前
  // 合法集**（能量被修订拉低 ⇒ 技能非法；或引擎侧技能面更新）⇒ 同样停发推荐——身份层
  // 判「同一决策点」，合法性单独判。主键优先（action_id 与引擎同空间），展示名兜底
  // （旧载荷无主键时不猜，按名匹配一次）。
  const legalIds = new Set(legalEnvHome.actions.map((a) => a.action_id));
  const legalLabels = new Set(legalEnvHome.actions.map((a) => a.label));
  const bestIllegal =
    !decisionPointMismatch &&
    decisionPointComparable &&
    advice.state === 'ok' &&
    advice.bestAction != null &&
    advice.bestAction !== '' &&
    !legalIds.has(advice.bestActionId ?? ' ') &&
    (advice.bestActionId != null || !legalLabels.has(advice.bestAction));
  const adviceGateReason = decisionPointMismatch
    ? 'decision_point_mismatch'
    : bestIllegal
      ? 'best_action_illegal'
      : null;
  // ★ ADR-459 D5：引擎已经给出停发载荷（state=unavailable + reason）时，**不得**再被
  // 决策点坐标闸改写成 `decision_point_unknown`——那会丢掉上游原因（engine_desync /
  // skill_face_uncalibrated 的引擎回合号、解除条件全在载荷里）。坐标闸只作用于
  // 「有建议但坐标不可比」的旧产物（ADR-450 D4 原意）。
  const adviceStale =
    advice.state === 'ok' && (!decisionPointComparable || decisionPointMismatch || bestIllegal);
  const adviceGuarded: OverlayAdvice = adviceStale
    ? {
        ...advice,
        bestAction: '',
        // 停发 = 整个推荐块作废：名字 / 结构化主键一起清（ADR-474 D2 复核——只清 bestAction
        // 时，label 残留会被 adviceBestActionName 的「label 优先」重新发布成「推荐：X」）。
        bestActionLabel: '',
        bestActionId: null,
        myWinRate: null,
        myWinRateDelta: null,
        alternatives: [],
        actionValues: [],
        unavailableReason: adviceGateReason ?? 'decision_point_unknown',
        // L1-019：停发必须给出可见原因，不能只留一个空建议块。
        summary: decisionPointMismatch
          ? '建议与当前合法动作集不是同一决策点（阵容/回合已推进）——本轮建议作废，等下一次刷新'
          : bestIllegal
            ? '推荐动作在当前合法动作集之外（能量/技能面已被修订）——等搜索刷新后再显示'
            : '建议与合法动作集无法比对（载荷缺决策点坐标）——本轮不展示旧建议，等下一次刷新',
      }
    : advice;
  // ★ ADR-423 D2：**军师证据门槛**（能力矩阵单源判定）。
  //
  // 用户 2026-11-27 实机问题 4：机幕方舟（本地模拟）里军师照发「胜率 87% + 虫群＋共鸣」——
  // 证据不足却自信作答，比不答更有害。门槛：`advisor !== available` ⇒ 停发胜率/建议/备选，
  // 只留一句**结论**（不是原因罗列），局面事实 summary 保留。
  const capability = getProtocolCapability();
  const advisorStatus = capability?.rows?.find((r) => r.feature === 'advisor')?.status ?? null;
  // ADR-459 D5：能力矩阵闸只在**没有更具体原因**时接管（引擎已停发时保留 engine_desync /
  // skill_face_uncalibrated；否则诊断会被泛化成 capability_unsupported）。
  const capabilityStop = advisorStatus !== null && advisorStatus !== 'available';
  const adviceGated: OverlayAdvice =
    capabilityStop && adviceGuarded.unavailableReason == null
      ? {
          ...adviceGuarded,
          state: 'unavailable',
          bestAction: '',
          bestActionLabel: '',
          bestActionId: null,
          myWinRate: null,
          myWinRateDelta: null,
          longTermWinRate: null,
          alternatives: [],
          actionValues: [],
          unavailableReason: 'capability_unsupported',
          summary: capabilityConclusionText(capability),
        }
      : adviceGuarded;
  // ── 2026-12-23 深度档直接接管：校验通过的 LLM 选招写回主卡 ──
  // 门禁（全部满足才写回，任一不满足 = 自动回落引擎，与设置页文案一致）：
  // ①深度档；②advice 处于 ok（引擎有建议可比对）；③override 属于当前决策点
  // （turn+fingerprint 与 advice 载荷坐标一致——ADR-459 P1-1 旧输出拒绝）；④llm_pick
  // 仍在当前合法集（能量修订/技能面更新后非法即回落）。胜率/动作价值表不替换（LLM 不产数值）。
  let adviceFinal: OverlayAdvice = adviceGated;
  const deepOv = deepPickOverride;
  if (
    readAdvisorMode() === 'deep' &&
    deepOv &&
    adviceGated.state === 'ok' &&
    adviceGated.decisionTurn != null &&
    deepOv.turn === adviceGated.decisionTurn &&
    (deepOv.fingerprint == null || adviceGated.decisionIdentityFingerprint == null
      ? true
      : deepOv.fingerprint === adviceGated.decisionIdentityFingerprint) &&
    legalIds.has(deepOv.llmPick)
  ) {
    const llmLabel =
      legalEnvHome.actions.find((a) => a.action_id === deepOv.llmPick)?.label ?? deepOv.llmPick;
    const engineLabel =
      adviceGated.bestActionLabel || adviceGated.bestAction || '';
    adviceFinal = {
      ...adviceGated,
      pickedBy: 'llm',
      bestAction: deepOv.llmPick,
      bestActionLabel: llmLabel,
      bestActionId: deepOv.llmPick,
      engineBestAction: adviceGated.bestAction,
      engineBestActionId: adviceGated.bestActionId,
      // 引擎建议不丢：置入 alternatives 首位（若不在表中），供浮窗并列呈现两源对照。
      alternatives:
        engineLabel && !adviceGated.alternatives.some((alt) => alt.name === engineLabel)
          ? [{ name: engineLabel, winRate: adviceGated.myWinRate }, ...adviceGated.alternatives]
          : adviceGated.alternatives,
    };
  }
  // 2026-12-23：决策样本「模型选了什么」快照（与 decisionSampler 的 chosen/结算行同 session）。
  // 只记录有建议的事实，不参与任何建议计算。
  if (adviceFinal.state === 'ok' && (adviceFinal.bestAction || adviceFinal.bestActionId)) {
    noteDecisionAdvisorAdvice({
      source: adviceFinal.pickedBy === 'llm' ? 'llm' : 'engine',
      state: adviceFinal.state,
      bestActionId: adviceFinal.bestActionId ?? null,
      bestAction: adviceFinal.bestAction ?? '',
      bestActionLabel: adviceFinal.bestActionLabel ?? null,
      engineBestActionId: adviceFinal.engineBestActionId ?? null,
      alternatives: (adviceFinal.alternatives ?? []).map((alt) => ({
        name: alt.name,
        winRate: alt.winRate ?? null,
      })),
      decisionSeq: decisionEventSeq,
      decisionTurn: adviceFinal.decisionTurn ?? null,
      decisionFingerprint: adviceFinal.decisionFingerprint ?? null,
      decisionIdentityFingerprint: adviceFinal.decisionIdentityFingerprint ?? null,
    });
  }
  // ADR-459 D5：每次停发/原因变化打一行机读审计（含能力矩阵闸——旧实现该分支无日志）。
  {
    const auditReason =
      adviceGated.state === 'unavailable' ? adviceGated.unavailableReason ?? 'none' : 'ok';
    const clearedBy =
      auditReason === 'skill_face_uncalibrated'
        ? 'skill_face_writeback'
        : auditReason === 'capability_unsupported'
          ? 'capability_recheck'
          : auditReason === 'ok'
            ? '-'
            : 'next_decision_point';
    const auditSig = `${auditReason}|${legalEnvHome.turn ?? '-'}|${advice.decisionTurn ?? '-'}|${advice.decisionFingerprint ?? '-'}`;
    if (auditSig !== lastAdviceAuditSig) {
      lastAdviceAuditSig = auditSig;
      diagLog(
        'advice-audit',
        `state=${adviceGated.state} reason=${auditReason} scope=decision turn=${adviceGated.state === 'unavailable' ? (legalEnvHome.turn ?? advice.decisionTurn ?? '-') : (advice.decisionTurn ?? '-')} fingerprint=${advice.decisionFingerprint ?? '-'} legalTurn=${legalEnvHome.turn ?? '-'} missing=${adviceGated.unavailableMissingFields.join(',') || '-'} clearedBy=${clearedBy}`,
      );
    }
  }
  // ── ADR-351 P3 Batch C：PanelSnapshot/v2 装配（B2/B3/B5/B6/B10 输入全在握）──
  // 侧镜像/速度页/fieldState 提升为单次计算（DTO 字面量与快照装配共用同一份数据）。
  // ★ ADR-404 G+H（用户 2026-11-25）：技能条新增格——随机技候选 / 敌方愿力「威胁最高」/ 奉献
  // 消费方规则。出击者与受击者都取「当前选中的精灵」：推断页钉选了场下槽就用该槽
  // （`stripFocusPins`，推断页自己的选中态回流，变化即重建 DTO），否则跟出战位。
  // 引擎不可算时各格自带原因码（不编数字）。
  const stripFocus = {
    my: stripFocusOf(snap, 'my', stripFocusPins.my),
    enemy: stripFocusOf(snap, 'enemy', stripFocusPins.enemy),
  };
  // ★ ADR-423 P0.5：薄预估（选中对 × 板行；引擎真值预估缺席时的兜底，只读展示）。
  // ★ 2026-12-01：产出键 = **引擎下标**，浮窗按**名单槽**读（首发旋转后两者不同空间）
  // ⇒ DTO 出口单点换算成名单槽键（`quickDamageSlots.ts`），否则每卡读的是另一只宠的估算。
  const quickDamage = remapQuickDamageBySlot(buildQuickDamage(snap, stripFocus), getEngineSlotMap());
  const __tQuick = mirrorNowMs();
  const strip = computeSkillStrip(snap, {
    my: stripFocus.my.idx,
    enemy: stripFocus.enemy.idx,
  });
  const __tStrip = mirrorNowMs();
  const myMirror: OverlaySideState = {
    ...buildSide(
      mySide,
      'engine',
      hpOverrides.my,
      undefined,
      damageOverrides,
      myAction,
      [],
      null,
      previews.my,
      previews.counterForMySkills,
      previews.counterFixedForMySkills,
      getProtocolSideTruth('my'),
      'my',
    ),
    ...(strip.myRandom ? { randomSkill: strip.myRandom } : {}),
    // ★ 2026-11-26：选中对的逐技预估（板行同序）。浮窗按回显槽位闸门消费。
    selectionPreview: strip.mySelection,
    // ★ 回显：本侧随机技格 / 敌方愿力威胁格是按哪个槽算的（null = 跟随场上）。浮窗只在与当前
    //   选中槽一致时使用——回流是异步的，点选后到重算回包之间不能显示按别的精灵算出来的数。
    stripFocusSlot: stripFocus.my.pinned && stripFocusPins.my != null ? stripFocusPins.my - 1 : null,
  };
  const enemyMirror: OverlaySideState = {
    ...buildSide(
      enemySide,
      'engine',
      undefined,
      hpOverrides.enemy,
      damageOverrides,
      enemyAction,
      [...enemyPins],
      null,
      previews.enemy,
      previews.counterForEnemySkills,
      previews.counterFixedForEnemySkills,
      getProtocolSideTruth('enemy'),
      'enemy',
    ),
    ...(strip.enemyRandom ? { randomSkill: strip.enemyRandom } : {}),
    ...(strip.enemyWishThreat ? { wishThreat: strip.enemyWishThreat } : {}),
    selectionPreview: strip.enemySelection,
    stripFocusSlot: stripFocus.enemy.pinned && stripFocusPins.enemy != null ? stripFocusPins.enemy - 1 : null,
  };
  // ADR-444 D4.2：当前对位实测挂到双方技能行（HUD 伤害 chips 走协议优先呈现）。
  {
    const protoMy = getProtocolSideTruth('my');
    const protoEnemy = getProtocolSideTruth('enemy');
    const mySlot =
      typeof myMirror.activeSlot === 'number' && myMirror.activeSlot >= 0
        ? myMirror.activeSlot
        : protoMy?.activeSlot ?? null;
    const enemySlot =
      typeof enemyMirror.activeSlot === 'number' && enemyMirror.activeSlot >= 0
        ? enemyMirror.activeSlot
        : protoEnemy?.activeSlot ?? null;
    attachObservedDamage(myMirror.skills, 'my', mySlot, myMirror.activeName, enemySlot, enemyMirror.activeName);
    attachObservedDamage(enemyMirror.skills, 'enemy', enemySlot, enemyMirror.activeName, mySlot, myMirror.activeName);
  }
  // ADR-448 L0：预估缺失审计——面板上 power>0 但没有 mostLikely 的行，区分
  // 「quick 已算出但没合并进主行」与「根本没有预览」。回答「使用率技能为什么全是 —」。
  {
    const auditMissing = (side: 'my' | 'enemy', mirrorState: OverlaySideState): void => {
      const slot = typeof mirrorState.activeSlot === 'number' ? mirrorState.activeSlot : -1;
      const q = quickDamage?.[side]?.[String(slot)];
      for (const sk of mirrorState.skills) {
        if (!(sk.power > 0) || sk.mostLikely > 0) continue;
        const qHit = q?.byName?.[sk.name]
          ?? (sk.skillId != null ? q?.byId?.[sk.skillId] : undefined);
        const reason = qHit ? 'quick-present-not-merged' : 'no-preview';
        const key = `${side}|${mirrorState.activeName}|${slot}|${sk.skillId ?? sk.name}|${reason}`;
        if (lastMissingPreviewAudit.has(key)) continue;
        lastMissingPreviewAudit.add(key);
        diagLog(
          'preview',
          `[预估·缺失] side=${side} pet=${mirrorState.activeName || '-'} slot=${slot}` +
            ` skill=${sk.name}#${sk.skillId ?? '-'} power=${sk.power}` +
            ` quick=${qHit ? '有' : '无'} reason=${reason}`,
        );
      }
    };
    auditMissing('my', myMirror);
    auditMissing('enemy', enemyMirror);
  }
  const speedPage = buildSpeedPage(snap);
  const fieldStateRaw = safeJsonParseOrNull(battleReadFieldState());
  const panelAttach = buildPanelSnapshotAttach(snap, {
    myMirror,
    enemyMirror,
    speedPage,
    staticEnemy: speedLine.find((p) => p.isEnemy) ?? null,
    fieldState: fieldStateRaw,
  });
  // ADR-383：号位板只构建一次——替补预估以同一对象为缓存键（旧写法调两次
  // `skillBoardsForSnapshot`，WeakMap 永远命中不了，且每次刷新都把全部替补重算一遍）。
  const skillBoardsForDto = skillBoardsForSnapshot(snap);
  const __tBoards = mirrorNowMs();
  const benchPreviewsForDto = benchEntryPreviewsForBoards(skillBoardsForDto);
  const __tBench = mirrorNowMs();
  // ── ADR-452 S4：E 层派生块（只标 provenance/stale，不改数值；P/L 字段不进此块）──
  // 天气先手规则由 Rust 规则内核判（D10）；协议天气键优先，引擎天气仅作无协议时的同源字符串。
  const firstMoveRule = battleRuleFirstMove(getProtocolWeatherKey() ?? snap.weather ?? '');
  const derived = (() => {
    const identity = getTruthSnapshotIdentity();
    const computedAt = mirrorNowMs();
    const engineTurn = typeof snap.turn === 'number' ? snap.turn : null;
    const rangeOf = (side: 'my' | 'enemy'): [number, number] | null => {
      let lo = Infinity;
      let hi = -Infinity;
      let cells = 0;
      for (const slot of Object.values(quickDamage?.[side] ?? {})) {
        for (const row of [
          ...Object.values(slot.byId ?? {}),
          ...Object.values(slot.byName ?? {}),
        ]) {
          const d = row.totalDamage;
          if (typeof d !== 'number' || !Number.isFinite(d)) continue;
          lo = Math.min(lo, d);
          hi = Math.max(hi, d);
          cells += 1;
        }
      }
      return cells > 0 ? [lo, hi] : null;
    };
    const fields: Record<string, DerivedFieldMeta> = {};
    for (const side of ['my', 'enemy'] as const) {
      const range = rangeOf(side);
      const key = `quickDamage.${side}`;
      fields[key] = range
        ? makeDerivedField({
            source: 'engine',
            range,
            basedOnEpoch: identity.epoch,
            basedOnTurn: engineTurn,
            inputHash: identity.inputHash,
            computedAt,
            identity,
            // 引擎回合落后协议 ⇒ 本轮派生对当前 P 已过期（不得当当前值显示）。
            stale: identity.turn !== null && engineTurn !== null && engineTurn < identity.turn,
          })
        : unavailableField({
            source: 'engine',
            reason: quickDamage ? 'no_preview_cells' : 'derivations_disabled',
            computedAt,
            basedOnEpoch: identity.epoch,
            basedOnTurn: engineTurn,
            inputHash: identity.inputHash,
          });
    }
    return buildDerivedState({ identity, computedAt, fields });
  })();
  // ADR-456 P0：本回合末状态结算（只读 E 层）——两侧各一次；协议 statusBoard 层数覆盖引擎账。
  // 旧 wasm 无该导出 ⇒ parse 返回 null，DTO 不带键（界面显示不可用，不编数字）。
  const statusSettlement = {
    my: parseStatusSettlement(battleStatusSettlement('my', protocolStatusStacksForSide('my'))),
    enemy: parseStatusSettlement(battleStatusSettlement('enemy', protocolStatusStacksForSide('enemy'))),
  };
  const dto: OverlayBattleState = {
    source: 'desktop_local_battle',
    schemaVersion: 1,
    type: 'battle_state',
    visible: true,
    // ADR-244 D3/D5：阵亡补位窗口（无窗口 = 不出现该字段）
    ...(forcedSwitch ? { forcedSwitch } : {}),
    ...(sacrificePlans ? { sacrificePlans } : {}),
    // 2026-10-20（F-155）：回合号以**协议真值**为准——引擎回合号可能因占位/超前与协议错位，
    // 旧实现直接显示 snap.turn ⇒ 面板「回合 22」而协议已 24（预估/军师的时机观感全错）。
    turn: (() => {
      const tr = getProtocolTruth();
      return tr.roundNo > 0 ? tr.roundNo : snap.turn;
    })(),
    weather: snap.weather,
    ...(statusSettlement.my || statusSettlement.enemy ? { statusSettlement } : {}),
    firstMoveRule,
    derived,
    phase,
    battleLive: mirrorBattleLive,
    my: myMirror,
    enemy: enemyMirror,
    // ★ 2026-11-14 供给区随镜像下发（浮窗生产者已退役，OverlayRoot 只消费视图——
    // 789 槽在浮窗实例直调 getter 恒空的根因修复）。
    supply: {
      my: getProtocolSupplyPets('my'),
      enemy: getProtocolSupplyPets('enemy'),
    },
    staticInfo: { buildInferences: [], speedLine, bestPlay: bestPlayText },
    speedPage,
    enemyActionValues: enemyActionValuesData,
    // ADR-257 D1：逐只协议携带面（f12）——技能区优先于 usage/learnset 的「这一只」真值。
    carriedSkillsByPetBySide: protocolCarriedSkillsByPetBySide(),
    // ★ ADR-404 G+H：受奉献加成技能的规则（引擎导出；未就绪不发键，浮窗不做奉献标注）。
    ...(strip.devotionConsumers ? { devotionConsumers: strip.devotionConsumers } : {}),
    // ADR-257 D3：引擎合法动作全集（只读投影；我方/敌方各一份，面板分阶段呈现）。
    legalActions: {
      my: legalEnvHome.actions,
      enemy: battleLegalActions(1 - homeIdx),
    },
    // ADR-298 D4-1：坐标不一致时 adviceGuarded 已停发推荐（不静默沿用旧建议）。
    // ★ ADR-423 D2：能力矩阵军师门槛（adviceGated = 再叠一层模式级停发）。
    // ADR-460 D1.5/D7：建议产物携带决策点序号。
    // 2026-12-23：深度档接管在守闸/能力门之后（adviceFinal）——停发态不吃 LLM 覆盖。
    // 档位随行（用户预览反馈：主卡顶部小字标当前档位，与设置联动、只展示）。
    advice: { ...adviceFinal, decisionSeq: decisionEventSeq, advisorMode: readAdvisorMode() },
    ...(planLine ? { planLine } : {}),
    ...(planReplanAdvice ? { planReplanAdvice } : {}),
    ...(capability
      ? { capability: { ...capability, conclusionText: capabilityConclusionText(capability) } }
      : {}),
    viewMode: currentViewMode(),
    viewModeOverride: getViewModeOverride(),
    // ★ 2026-11-26（用户口径：「回合推进了视角会自动切，可在设置开启或关闭，默认开启」）：
    // 推断页视角自动跟随（浮窗独立 profile 读不到主窗 localStorage ⇒ 随 DTO 下发）。
    focusAutoFollow: readFocusAutoFollow(),
    skillBoards: skillBoardsForDto,
    ...(quickDamage ? { quickDamage } : {}),
    benchEntryPreviews: benchPreviewsForDto,
    confirmAvailable: phase === 'battle' && myAction !== null && !advice.thinking,
    // ★ CORR-UI-006 / ADR-127（2026-12-25 实机）：`finished`/`winner` 只在**权威结算**后
    // 发布（同 phase 闸）。旧实现直出 `snap.finished`/`snap.winner`，引擎假终局/结算前
    // 收尾窗口会把卡头提前翻成「我方胜利/敌方胜利」——引擎判终局只允许留痕，不得驱动显示。
    finished: authoritativeSettled && snap.finished,
    winner: authoritativeSettled ? snap.winner : null,
    // F-51 B/C 段 · 监督台「回合」tab 数据（随卡捎带，浮窗纯展示）：
    // - fieldState：引擎推演的场面字段（天气/冻结/能量/印记，battleReadFieldState）；
    // - rounds：回合历史账本（truth feed 收束累积）；
    // - lastDiff：最近一次黑匣子差异摘要（无差异 = 空串）。
    supervision: {
      fieldState: fieldStateRaw,
      // ADR-243（2026-10-31）：原来只带最近 12 回合（slice(-12)）——实机 18 回合的局
      // 后半段直接看不到，用户读成「回合记录只有个位数」。账本本身有 40 回合上限
      //（protocolTruthFeed roundHistory），整份随卡携带即可（每回合几行文本，体积可忽略）。
      // 2026-11-01 用户口径：「回合动态应当动作到达就呈现，不必等回合闭合」——
      // 把**进行中回合**（未收束动作桶）作为 `open:true` 的一行并入账本最前，
      // 浮窗按「R N（进行中）」渲染；收束后自然被正式回合取代（不会重复）。
      rounds: (() => {
        const open = getRoundInProgressActions();
        const hist = getRoundHistory();
        // 2026-11-02 用户口径（「动作公开化也要能看某个动作什么时候到的」）：随行携带到达
        // 时刻 `t`（ms），浮窗对**进行中回合**渲染相对首行的 +Δs；已收束回合不显示时间。
        const withT = (acts: ReadonlyArray<{ t?: number }>) => acts;
        void withT;
        return open.actions.length > 0
          ? [{ round: open.round, actions: open.actions, open: true }, ...hist]
          : hist;
      })(),
      lastDiff: lastBlackboxDiff,
      // FB-56/57（2026-11-03）：适配器零包诚实降级（判定单源见 assistantCaptureHealth 模块头）。
      captureDead: captureHealth.dead,
      captureDegraded: captureHealth.degraded,
      captureReason: captureHealth.reason,
      captureLagSeconds: captureHealth.lagSeconds,
      captureTotalFrames: captureHealth.totalFrames,
      captureIface: captureHealth.iface,
      // ADR-264 D2：丢包计数随卡携带（null = 驱动未知）——浮窗据此把「对账：无差异」
      // 标注为「N 帧丢包内无差异」（平凡真不许冒充干净，L1-019）。
      capturePsDrop: captureHealth.psDrop,
      capturePsRecv: captureHealth.psRecv,
      // ADR-316 D3：受击威胁表改由 **Rust 单点** 产出（wasm `battle_threat_ko_rows`
      // ←→ FFI `threat_ko_rows_json`，实现 `panel_content::threat_ko_rows`）。
      // 2026-11-08 前此处是 TS `buildThreatTable`（与 Rust 同算法第三份实现）
      // ——渲染层禁止再排序/截断/换单位（L1-016）。
      threatTable: (() => {
        // ADR-414 AD-3（R-02）：**确认观战**时不产出受击威胁/KO 预估——上游预览表已清空，
        // 此处再显式把关（同一口径双保险，避免未来口径漂移时静默推出推算）。判定未落定
        // （unknown）不拦：估算本来就标「推断」，见 `derivationsAllowed` 头注。
        if (!derivationsAllowed()) return undefined;
        const idx = typeof mySide?.current_idx === 'number' ? mySide.current_idx : 0;
        const p = mySide?.pets?.[idx];
        const myHp = p && typeof p.hp === 'number' && p.hp > 0 ? p.hp : null;
        const rows = battleThreatKoRows(previews.enemy, myHp);
        return rows.length > 0 ? rows : undefined;
      })(),
    },
    // F-78：协议回合真值块（主窗权威）——浮窗回合头/操作区唯一数据源（见类型注释）。
    // ADR-351 P3 Batch C：随块捎带 PanelSnapshot/v2 与 B10 钉选回执（缺席 = 无键）。
    protocol: protocolTruthBlock(panelAttach.panel, panelAttach.panelFocusSent),
    // B1-4 溯源：引擎镜像显示值不消费协议真值 ⇒ 缺省 false/'vision'（规范 §三缺省口径）
    ...DEFAULT_TRUTH_TRACE,
    // NEW-1 对局动态回显（最近完成回合的横幅事件；undefined = 尚无完成回合）
    // V53：横幅回显缺席（视觉弱 ⇒ turnEchoData null）时**回落协议动作行**——对局动态
    // 不再整局空白（阵亡/换人/魔法与技能同源成行，kind 分类渲染由浮窗 kindTag 承担）。
    turnEcho: turnEchoData ?? protocolTurnEchoFallback(),
  };
  // V52 面板事件日志：战斗卡推送摘要（引擎路径）——「面板此刻显示什么」可从日志重建：
  // 回合/双方出战+血量/存活阵亡数/技能数/速度线点数。每推一行（推送频率 = 回合+交互级）。
  {
    const alive = (s: OverlaySideState) =>
      `${s.activeName || '-'}@${Math.round(s.hp)}/${Math.round(s.hpMax)} 技${s.skills.length} 亡${s.roster.filter((r) => r.fainted).length}/${s.roster.length} 命${s.aliveCount}`;
    const homeIdxLog = typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
    diagLog(
      'panel',
      `战斗卡[引擎] 回合${dto.turn} ${phase} 我(${alive(dto.my)}) 敌(${alive(dto.enemy)}) 速度线${speedLine.length}点 军师${advice.summary ? '在' : advice.thinking ? '算' : '空'}`
        // ★ ADR-442 诊断：引擎**内部**出战下标（与 DTO 的协议出战名是两套；换人卡死时这里先露馅）。
        + ` 引擎位 我=${snap.sides[homeIdxLog]?.current_idx ?? '-'}/敌=${snap.sides[1 - homeIdxLog]?.current_idx ?? '-'}`,
    );
    // F-47 面板黑匣子（用户口径 2026-10-08：「面板上任何一个东西动了，都要快照一下……应当
    // 消费什么，和实际显示什么都要有」）：每次**内容变化**的推送（pushBattleStateCoalesced
    // 已按内容签名去重 ⇒ 此处不会被重复内容刷屏）落一行「应显（协议真值）vs 实显（本 DTO）」
    // 快照 + 差异清单。任何分叉当回合即可从日志发现，离线对账不再靠肉眼。
    {
      // 2026-10-31（用户报障 51 复盘）：阵亡对账**按侧**取名单——同局双方同名精灵
      // （迪莫/彩蝶鲨）时，纯名字集合会让敌方阵亡被报成我方「漏显」（假差异）。
      const deathsBySide = {
        my: new Set(getProtocolDeathNamesBySide('my')),
        enemy: new Set(getProtocolDeathNamesBySide('enemy')),
      };
      const deathsCount = deathsBySide.my.size + deathsBySide.enemy.size;
      const observedAll = getEnemyObservedLog().slice(-8);
      const diff: string[] = [];
      const looseEq = (a: string, b: string): boolean =>
        !a || !b || a.includes(b) || b.includes(a);
      // D6.1：敌技对拍只认**当前出战宠**（协议 truth active）的观测；跨宠不报。
      const enemyActiveTruth =
        getProtocolSideTruth('enemy')?.activeName || getTruthActiveInfo('enemy')?.pet || '';
      const observed = enemyActiveTruth
        ? observedAll.filter((o) => looseEq(o.pet ?? '', enemyActiveTruth))
        : observedAll;
      const truthConflicts = getTruthConflicts();
      if (truthConflicts.length > 0) {
        diff.push(
          `[identity_conflict] Rust 冲突留痕 ${truthConflicts.length} 条（最近：${truthConflicts[truthConflicts.length - 1]}）`,
        );
      }
      const sideDiff = (key: 'my' | 'enemy', view: OverlaySideState, truthSide: ProtocolSideTruth | null) => {
        const label = key === 'my' ? '我' : '敌';
        const deaths = deathsBySide[key];
        const info = getTruthActiveInfo(key);
        const tActive = truthSide?.activeName ?? info?.pet ?? '';
        // D6.2/D6.4：时间戳取 BattleTruth at_usec（usec→ms 显式换算）；证据过旧只留诊断、
        // **不判差异**（两源新鲜才判）。
        const atMs = info && info.atUsec > 0 ? Math.round(info.atUsec / 1000) : null;
        const fresh = atMs == null || Date.now() - atMs <= 15_000;
        const src = `${info?.evidence ?? truthSide?.activeSource ?? '-'}${atMs != null ? `@${atMs}ms` : ''}`;
        if (tActive && !looseEq(view.activeName ?? '', tActive)) {
          if (!fresh) {
            diff.push(`[identity_conflict] ${label}出战证据陈旧（${src}），不判差异`);
          } else {
            const code = info && info.confirmed !== true
              ? 'identity_conflict'
              : (view.activeName || '').includes(tActive) || tActive.includes(view.activeName || '')
                ? 'ambiguous_name'
                : 'identity_conflict';
            diff.push(`[${code}] ${label}出战 显「${view.activeName || '-'}」≠真「${tActive}」（源=${src}）`);
          }
        }
        const tRoster = truthSide?.rosterNames ?? [];
        // D6.3：同名多槽（昵称/物种混排）单独成码，避免被逐槽差异淹没。
        const dupNames = tRoster.filter((n, i) => !!n && tRoster.findIndex((m) => m === n) !== i);
        if (dupNames.length > 0) {
          diff.push(`[same_name_multi_slot] ${label}名单同名多槽：${[...new Set(dupNames)].join('/')}`);
        }
        (view.roster ?? []).slice(0, 6).forEach((r, i) => {
          const tn = tRoster[i] ?? '';
          if (tn && r.name && !looseEq(r.name, tn)) {
            diff.push(`[roster_conflict] ${label}槽${i} 显「${r.name}」≠真「${tn}」`);
          }
        });
        const tDead = tRoster.filter((n) => deaths.has(n));
        const shownDead = (view.roster ?? []).filter((r) => r.fainted).map((r) => r.name);
        for (const d of tDead) {
          if (!shownDead.some((s) => looseEq(s ?? '', d))) {
            diff.push(`[roster_conflict] ${label}阵亡漏显 真「${d}」已死显活`);
          }
        }
        for (const s of shownDead) {
          if (s && !tDead.some((d) => looseEq(s, d))) {
            diff.push(`[engine_false_death] ${label}阵亡误显 显「${s}」死真活`);
          }
        }
      };
      sideDiff('my', dto.my, getProtocolSideTruth('my'));
      sideDiff('enemy', dto.enemy, getProtocolSideTruth('enemy'));
      // 2026-12-02（实机假阵亡）：面板与协议死亡名单**同源**时，`engine_false_death`
      // 永远判不出上游假死。这里补两类独立判据（只留痕，不改判定/登记）：
      //  - I1/I2：已登记死亡仍行动/受伤（协议行事实）；
      //  - death_hp_conflict：death_atom 后快照又见 HP>0（revive_suspect）。
      {
        const inv = getProtocolInvariantCounts();
        const sig = `${inv.deadActing}|${inv.deadDamaged}|${inv.deathHpConflicts}`;
        const any = inv.deadActing + inv.deadDamaged + inv.deathHpConflicts > 0;
        if (any && sig !== lastInvariantDiffSig) {
          lastInvariantDiffSig = sig;
          if (inv.deadActing + inv.deadDamaged > 0) {
            diff.push(
              `[dead_pet_acting] I1×${inv.deadActing} I2×${inv.deadDamaged}（死亡登记后仍行动/受伤——假死候选）`,
            );
          }
          if (inv.deathHpConflicts > 0) {
            diff.push(
              `[death_hp_conflict] ${inv.deathHpConflicts} 条（death_atom 后 HP>0——假死/复活候选）`,
            );
          }
        }
      }
      // 敌方观测技：显示的敌出战技与全部观测无一命中 ⇒ 兜底未换/回写未达。
      const shownEnemySkills = (dto.enemy.skills ?? []).map((s) => s.name);
      if (observed.length > 0 && shownEnemySkills.length > 0) {
        const hit = observed.some((o) => shownEnemySkills.some((s) => looseEq(s, o.name)));
        if (!hit) {
          diff.push(`敌技 显[${shownEnemySkills.slice(0, 4).join('|')}] 观测[${[...new Set(observed.map((o) => o.name))].slice(0, 4).join('|')}]`);
        }
      }
      // ADR-454 D9 / ADR-473 诊断批：敌技与真值面对拍。
      // 2026-12-13 误报修：真值面可以 >4 技（进化 7 技），展示面按 UI 只裁 4 技 ⇒ 旧实现用
      // 「真值缺失于展示」判 mismatch，正常裁剪也必然红。改为**按 id 集合**判：展示面 ⊆
      // 真值面（且展示非空）= 正常裁剪；只有展示里出现真值没有的 id 才是真 mismatch。
      {
        const enemyTruth = getProtocolSideTruth('enemy');
        // 真值取源（复核收口）：只用**已 sanitize 的口径**——簇技能栏与 side 真值面中较长者。
        // 原始 slots（raw，未清洗、残面后到覆盖）只作 pos 诊断，不进对拍：其宽集（历史残留槽、
        // 未收录 id、20M 段特性等被 sanitize 丢弃的行）会把真 mismatch 吞成「在真值超集里」；
        // 残面覆盖还会把长度打到 <4 让整段失明。
        const enemyCluster = enemyTruth?.activeCluster ?? 0;
        const dedupeIds = (xs: Array<number | undefined>): number[] => [
          ...new Set(xs.filter((n): n is number => typeof n === 'number' && n > 0)),
        ];
        const barList = dedupeIds(
          enemyCluster > 0 ? (getProtocolSkillBarByCluster().get(enemyCluster) ?? []) : [],
        );
        const sideList = dedupeIds((enemyTruth?.skills ?? []).map((s) => s.id));
        const truthIds = sideList.length > barList.length ? sideList : barList;
        const shownRows = dto.enemy.skills ?? [];
        const shownIds = dedupeIds(shownRows.map((s) => s.skillId));
        if (truthIds.length >= 4 && shownIds.length > 0) {
          const truthSet = new Set(truthIds);
          const extra = [...new Set(shownIds.filter((id) => !truthSet.has(id)))];
          if (extra.length > 0) {
            diff.push(
              `[face_mismatch] 敌技 展示含真值外id[${extra.slice(0, 7).join('|')}] 真[${truthIds.slice(0, 7).join('|')}] 显[${shownIds.slice(0, 7).join('|') || '-'}]`,
            );
          }
        }
        // 无 id 的行（引擎面 / ADR-369 动态栏补行）⇒ 按名集合同口径比：展示 ⊆ 真值即正常裁剪。
        // 不再要求「shownIds 全空」才跑名比较——补行混在有 id 行里时也要看得见（复核 medium-2）。
        // 真值名集合 = side 面名 ∪ **已清洗协议通道**（簇技能栏 + 动态栏）id 解出的名：ADR-369
        // 补行不带 skillId 且其名构造性在当前面外（动态栏来源），不并进真值就会每个快照必报
        //（复核定向 fail 的系统性误报）。
        const noIdNames = [
          ...new Set(
            shownRows
              .filter((s) => !(typeof s.skillId === 'number' && s.skillId > 0))
              .map((s) => s.name)
              .filter(Boolean),
          ),
        ];
        const allowedNames = new Set((enemyTruth?.skills ?? []).map((s) => s.name).filter(Boolean));
        for (const id of [...barList, ...getProtocolActiveDynamicSkills('enemy').ids]) {
          const n = getProtocolSkillNameById(id);
          if (n) allowedNames.add(n);
        }
        if (noIdNames.length > 0 && allowedNames.size >= 4) {
          const extraNames = noIdNames.filter((n) => ![...allowedNames].some((t) => looseEq(t, n)));
          if (extraNames.length > 0) {
            diff.push(
              `[face_mismatch] 敌技 无id行含真值外名[${extraNames.slice(0, 7).join('|')}] 面[${[...allowedNames].slice(0, 7).join('|')}] 显[${noIdNames.slice(0, 7).join('|') || '-'}]`,
            );
          }
        }
        // 真值面 <4（残面 / truth 为空但展示非空）：不可比，保持原口径不报。
      }
      // ADR-454 D9：跨侧面 / 槽锚 / 面缺失三档归因（本拍新增才报，防刷屏）。
      {
        const audit = getTruthSideAudit();
        let rejects = audit?.faceSideRejects ?? getSkillFaceSideRejects();
        if (rejects < lastFaceSideRejects) lastFaceSideRejects = 0; // 新局计数归零
        if (rejects > lastFaceSideRejects) {
          diff.push(
            `[cross_side_face] 本拍新增跨侧面拒绝 ${rejects - lastFaceSideRejects} 次（累计 ${rejects}）`,
          );
        }
        lastFaceSideRejects = rejects;
        for (const side of ['my', 'enemy'] as const) {
          const label = side === 'my' ? '我' : '敌';
          const shown = ((side === 'my' ? dto.my.roster : dto.enemy.roster) ?? []);
          const empty = shown.filter((r) => !r.name).length;
          const un = side === 'my' ? audit?.myUnanchored : audit?.enemyUnanchored;
          if (empty > 0 && (un ?? 0) > 0) {
            diff.push(
              `[slot_unanchored] ${label}槽空 ${empty} 个 / 未锚定 ${un} 只——槽锚缺失（非名单缺失）`,
            );
          }
          const info = getTruthActiveInfo(side);
          const shownSkills = (side === 'my' ? dto.my.skills : dto.enemy.skills) ?? [];
          if (info?.confirmed && shownSkills.length > 0) {
            if (info.cluster == null) {
              diff.push(
                `[face_unresolved] ${label}出战「${info.pet || '-'}」无簇——技能面不可比（不按名回落）`,
              );
            } else if (getTruthSkillFace(side, info.cluster) == null) {
              diff.push(
                `[face_unresolved] ${label}出战「${info.pet || '-'}」簇${info.cluster} 无确认面（显已用 ${shownSkills.length} 技）`,
              );
            }
          }
        }
      }
      diagLog(
        'panel',
        `[黑匣子] R${dto.turn} 应显 我=${getProtocolSideTruth('my')?.activeName || '-'} 敌=${getProtocolSideTruth('enemy')?.activeName || '-'} 亡=[我:${[...deathsBySide.my].slice(-3).join('/') || '-'} 敌:${[...deathsBySide.enemy].slice(-3).join('/') || '-'}](${deathsCount}) 敌观测=[${observed.map((o) => o.name).join('|') || '-'}] | 实显 我=${dto.my.activeName || '-'}(技${dto.my.skills.length} 命${dto.my.aliveCount}) 敌=${dto.enemy.activeName || '-'}(技${dto.enemy.skills.length} 命${dto.enemy.aliveCount}) | ${diff.length > 0 ? `差异${diff.length}: ${diff.join('；')}` : '本拍无新增差异（≠ 一致；分母见对拍汇总）'}`,
      );
      // F-51 B 段：差异摘要留存（监督台 tab 展示 + 新局由漏斗/推送自然过期）。
      lastBlackboxDiff = diff.length > 0 ? `R${dto.turn}: ${diff.join('；')}` : '';
      // ★ 2026-11-14 局12（用户「技能位置还是不对」）——**号位可核对证据**：
      // 每回合并排留痕「面板号位序」与「协议 equippedIds 序」。
      // 协议序 = 传动前固定序（账本 18~31 回合恒定实证）；面板序 = 引擎传动后当前序。
      // 二者本就轮转，只有并排打印（含传动标记）才能判断引擎传动是少推还是多推一次；
      // 只打印不判定（不猜），下一局按行核对即可定位。
      {
        // 出战槽 = 名单里 activeName 所在槽（dto 无 activeSlot 字段，按名回查，查不到不猜）。
        const mySlotNow = (() => {
          const n = dto.my.activeName;
          if (!n) return -1;
          return (dto.my.roster ?? []).findIndex((r) => r.name === n);
        })();
        if (mySlotNow >= 0) {
          const board = dto.skillBoards?.my?.[String(mySlotNow)];
          const shown = (board?.skills ?? [])
            .slice()
            .sort((a, b) => a.slot - b.slot)
            .map((r) => `${r.slot}.${r.name}${r.transmission > 0 ? `(传${r.transmission})` : ''}`);
          const truth = getProtocolEquippedNamesForSlot('my', mySlotNow);
          if (shown.length > 0 || truth.length > 0) {
            diagLog(
              'panel',
              `[号位对拍] R${dto.turn} ${dto.my.activeName || '-'} 面板[${shown.join(' | ') || '-'}] 协议[${truth.join(' | ') || '-'}]`,
            );
          }
        }
      }
    }
  }
  // ADR-172：五段证据随镜像变化采集（内部按 turn/动作/军师/黑匣子签名去重）。
  captureSessionTracePoint(dto, snap);
  // ADR-264 D1：真相比对金丝雀（只读；不改 dto/账本）。放在 dto 定稿后、单一构建路径内
  // ——ten-books 退役判据（连续 3 局 diff=0）的证据源；内部按 (surface,field) 去重，
  // 每局日志有界，truth 未确认的面自动不计入分母（覆盖率见汇总行）。
  noteTruthDiffSurfaces({
    legacyActive: { my: dto.my.activeName, enemy: dto.enemy.activeName },
    legacySkill: {
      my: getProtocolActiveDynamicSkills('my'),
      enemy: getProtocolActiveDynamicSkills('enemy'),
    },
  });
  // ★ 2026-11-13 局6（批5）：「显示 = 真值」对拍补齐两个此前**完全没有机械对拍**的面——
  // ① roster：6 槽名单（用户「敌方全未 / 只显示两只」过去只能靠人眼发现）
  // ② board：号位-传动序（用户「号位多传动一回合」同源）
  // 只在两侧都有值时记录（truth 缺席 = 不可比，不算一致），共用同一个 tracker 与覆盖率。
  {
    const tr = getProtocolTruth();
    // 镜像侧已有 nameMatches（含归一），此处只做「名字序列」比较，用同口径归一化。
    const normName = (s: string) => s.trim();
    for (const side of ['my', 'enemy'] as const) {
      const truthRoster = tr[side]?.rosterNames ?? [];
      const shownRoster = ((side === 'my' ? dto.my.roster : dto.enemy.roster) ?? []).map(
        (r) => r.name ?? '',
      );
      const n = Math.min(truthRoster.length, shownRoster.length, 6);
      if (n > 0) {
        const fmt = (arr: string[]): string =>
          arr.slice(0, n).map((x) => normName(x || '')).join('/');
        const t = fmt(truthRoster);
        const l = fmt(shownRoster);
        if (t && t !== '///// ') recordTruthDiff('roster', `roster.${side}`, l, t);
      }
      // 号位：**协议 equippedIds（有序=号位真值）vs 面板号位行顺序**——这才是「号位对不对」
      // 的唯一可比对口径（引擎 board.order 与显示同源，自比无意义）。
      const dtoBoard = (side === 'my' ? dto.skillBoards?.my : dto.skillBoards?.enemy) ?? {};
      const shownRoster2 = (side === 'my' ? dto.my.roster : dto.enemy.roster) ?? [];
      for (const slot of [0, 1, 2, 3, 4, 5]) {
        const truthFace = getProtocolEquippedNamesForSlot(side, slot);
        if (truthFace.length < 2) continue; // 面未就绪：不可比
        const board = (dtoBoard as Record<string, { skills?: Array<{ slot: number; name: string }> }>)[
          String(slot)
        ];
        const rows = (board?.skills ?? []).slice().sort((a, b) => a.slot - b.slot);
        if (rows.length < 2) continue;
        // ★ 2026-11-13 局9 修正：**只比集合，不比顺序**。
        // 协议 `equippedIds` 实测是「传动前固定序」（账本 18~31 回合顺序恒定，只有成员
        // 随过山车变化），而 board 的 order 是「引擎传动后当前号位」——二者天然是轮转关系，
        // 按顺序比会把正常的传动判成"号位错"（假阳性，实机日志已见大量轮转差异）。
        // 顺序正确性由「引擎传动推演 vs 游戏内实测」验收，不在本闸范围内。
        const shown = rows.map((r) => normName(r.name)).sort().join('/');
        const truth = truthFace.map((n) => normName(n)).sort().join('/');
        const petName = shownRoster2[slot]?.name ?? '';
        recordTruthDiff('board', `board.${side}.${slot}`, `${petName}:${shown}`, `${petName}:${truth}`);
      }
    }
  }
  // ★ 2026-12-02 ADR-447 P1a：分段耗时 + 直方图。明细行仍去重防刷屏；
  // 直方图/总次数每 20 次无条件打一行（去重会掩盖真实装配次数，复核修正 7/8）。
  const __tEnd = mirrorNowMs();
  const __totalMs = __tEnd - __t0;
  const __bucket =
    __totalMs < 50 ? 0 : __totalMs < 100 ? 1 : __totalMs < 300 ? 2 : __totalMs < 1000 ? 3 : 4;
  dtoBuildHist[__bucket] += 1;
  if (dtoBuildSeq % 20 === 0) {
    // ADR-447 P1a.1（mimo v3 M5）：byCause/byTurn/keyHash 必须真正打出来，否则
    // 「受击 0 全枚举」「同 turn 命中率」「同上下文 p95」都不可机械归因。
    const __byCause = [...previewStats.byCause.entries()]
      .map(([c, v]) => `${c}:${v.hit}/${v.miss}`)
      .join(',');
    const __byTurn = [...previewStats.byTurn.entries()]
      .sort((a, b) => a[0] - b[0])
      .slice(-3)
      .map(([t, v]) => `t${t}:${v.hit}/${v.miss}`)
      .join(',');
    diagLog(
      'panel',
      `[预估·计数] builds=${dtoBuildSeq} prevHit=${previewStats.hit} prevMiss=${previewStats.miss}` +
        ` prevEvict=${previewStats.evict} key=${__buildKeyHash} cause=${cause} turn=${snap.turn ?? '?'}` +
        ` byCause=[${__byCause}] byTurn=[${__byTurn}]` +
        ` hist=<50:${dtoBuildHist[0]}/50-100:${dtoBuildHist[1]}/100-300:${dtoBuildHist[2]}/300-1000:${dtoBuildHist[3]}/>1000:${dtoBuildHist[4]}`,
    );
  }
  if (__totalMs >= 40) {
    const key = `${snap.turn ?? '?'}|${Math.round(__totalMs / 100)}`;
    if (key !== lastMirrorPerfKey) {
      lastMirrorPerfKey = key;
      const __planMs = __tSwitch - __tPlan0;
      const __sacrificeMs = __tSacrifice - __tPlan0;
      const __switchMs = __tSwitch - __tSacrifice;
      const __adviceMs = __tAdvice - __tSwitch;
      const __speedMs = __tSpeed - __tAdvice;
      const __legalMs = __tLegal - __tLegal0;
      const __miscMs = __tEnd - __tBench + Math.max(0, __tLegal0 - __tSpeed);
      diagLog(
        'panel',
        `[perf] build#${dtoBuildSeq} ${__totalMs.toFixed(1)}ms（previews ${(__tPreviews - __t0).toFixed(1)}` +
          ` / plan ${__planMs.toFixed(1)}(牺牲 ${__sacrificeMs.toFixed(1)}/换人 ${__switchMs.toFixed(1)})` +
          ` / advice ${__adviceMs.toFixed(1)} / speed ${__speedMs.toFixed(1)} / legal ${__legalMs.toFixed(1)}` +
          ` / quick ${(__tQuick - __tLegal).toFixed(1)} / strip ${(__tStrip - __tQuick).toFixed(1)}` +
          ` / boards ${(__tBoards - __tStrip).toFixed(1)} / bench ${(__tBench - __tBoards).toFixed(1)}` +
          ` / misc ${__miscMs.toFixed(1)}；cause=${cause}；key=${__buildKeyHash}；turn=${snap.turn ?? '?'}）`,
      );
    }
  }
  return JSON.stringify(dto);
}

/** 毫秒计时（浮窗/主窗都在 Chromium 环境；performance 缺席时退回 Date.now）。 */
let lastMirrorPerfKey = '';
function mirrorNowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * NEW-1 对局动态回显态：最近完成回合的横幅事件（poller 在引擎推进点回填）。
 * 独立于快照——横幅解析与引擎快照是两条产线，回显随下一次推送捎带。
 */
let turnEchoData: { turn: number | null; actions: TurnEchoAction[] } | null = null;

/** 批 10：echo 尚未建立时挂起的动作（下一回合 setTurnEcho 时合并，防开局首死讯丢失）。 */
let pendingEchoActions: TurnEchoAction[] = [];

/** 回填对局动态（poller 推进点调用；立即推一次让面板及时刷新）。 */
/** 对局动态结构化动作（批8 设计契约§三-2：只含技能/换人/阵亡，禁止横幅原文）。
 *  批10续 增 `protocol`：协议占位推进的状态说明条目（横幅 0 采时诚实呈现，非动作）。 */
export interface TurnEchoAction {
  side: 'my' | 'enemy';
  /** V53：trait 独立成类（用户口径：特性呈现特性，不挂技能前缀）。ADR-104：buff（协议效果行）。 */
  kind: 'skill' | 'switch' | 'trait' | 'faint' | 'protocol' | 'buff';
  /** 结构化文案，如「花衣蝶 使用【冰雹】」「换上 迪莫」「冰钻布鲁斯 阵亡」。 */
  text: string;
}

export function setTurnEcho(turn: number | null, actions: TurnEchoAction[]): void {
  turnEchoData = { turn, actions: [...pendingEchoActions, ...actions].slice(-10) };
  pendingEchoActions = [];
  pushCurrent();
}

/**
 * 批 10：向当前对局动态**追加**一条动作（协议阵亡真值到达时即时上屏，不等下一回合
 * 回显——dead_info 帧与横幅回合推进异步，等合并会滞后一整回合）。无 echo（本局尚无
 * 完成回合）时挂起，由下一回合 setTurnEcho 承载。
 */
export function appendTurnEchoAction(action: TurnEchoAction): void {
  if (!turnEchoData) {
    // V53（2026-09-29 用户反馈「阵亡/换人类动作从不上回合记录」）：不再只挂 pending——
    // 横幅回显整局未建立时（视觉横幅弱 ⇒ setTurnEcho 永不到来）pending 永远不可见。
    // 无回显即**当场建回显**显示该动作（协议阵亡行即时上屏）；setTurnEcho 后续到来时
    // 仍按原语义合并 pending。
    turnEchoData = { turn: null, actions: [action] };
    pendingEchoActions = [];
    pushCurrent();
    return;
  }
  turnEchoData = { turn: turnEchoData.turn, actions: [...turnEchoData.actions, action].slice(-10) };
  pushCurrent();
}

/**
 * F-43⑤（2026-10-07 实锤：单局 8 分钟战斗卡整卡重推 883 次 ≈1.8 次/秒，快速局面板瘫痪）：
 * 内容签名去重 + 尾沿合并节流——内容不变的推送直接丢弃；200ms 窗口内的多次推送请求
 * 合并为最后一次（风暴源 = 真相通知/回显追加/镜像推进多源同拍触发 pushCurrent）。
 */
let lastPushedMirrorJson = '';
let mirrorPushFlushTimer: number | null = null;
let mirrorPushPendingJson: string | null = null;
const MIRROR_PUSH_COALESCE_MS = 200;

function pushBattleStateCoalesced(json: string, immediate = false): void {
  if (json === lastPushedMirrorJson) return; // 同内容重推 = 纯重绘开销，丢弃
  mirrorPushPendingJson = json;
  /**
   * ★ 2026-12-02（用户「点场下精灵看伤害要等一下」）：**交互回流立即推**，不吃 200ms 合并窗。
   * 合并窗是为同拍多源推送去抖（协议/引擎/回显）；用户在推断页点选属单次交互，延迟体感
   * 直接来自这段等待 ⇒ immediate=true 时取消待发定时器并同步推最新内容。
   */
  if (immediate) {
    if (mirrorPushFlushTimer !== null) {
      window.clearTimeout(mirrorPushFlushTimer);
      mirrorPushFlushTimer = null;
    }
    if (json === lastPushedMirrorJson) return;
    lastPushedMirrorJson = json;
    mirrorPushPendingJson = null;
    pushBattleState(json).catch(() => {});
    return;
  }
  if (mirrorPushFlushTimer !== null) return; // 窗口内已有待推——尾沿合并
  mirrorPushFlushTimer = window.setTimeout(() => {
    mirrorPushFlushTimer = null;
    const out = mirrorPushPendingJson;
    mirrorPushPendingJson = null;
    if (out == null || out === lastPushedMirrorJson) return;
    lastPushedMirrorJson = out;
    pushBattleState(out).catch(() => {});
  }, MIRROR_PUSH_COALESCE_MS);
}

/** 重建并推送最近快照的镜像（无会话快照时空操作）。 */
function pushCurrent(immediate = false): void {
  if (!isTauri()) return;
  if (!lastSnapshot) {
    // V51：引擎镜像未流动 ⇒ 回落协议专用卡（死亡标记/回合回显等显示层更新即时可达；
    // 签名去重在 pushProtocolOnlyBattleState 内部，lastSnapshot 到达后本分支自然失效）。
    pushProtocolOnlyBattleState('pushCurrent 回落');
    return;
  }
  // ADR-097 P4：feed 自动先手观测（幂等按回合号；观测会话侧生效后再推状态）
  maybePushAutoSpeedObservation();
  /**
   * ★ 2026-11-28（用户「双方都没有伤害预估/敌方重复/候选不见」）：**DTO 装配失败必须留痕并
   * 不掀掉调用方**。旧实现裸调 `snapshotToMirrorJson`，任一组装异常（历史：训练参考空形状
   * `{}` 触发 TypeError）会把异常抛给 wasm step / 事件回调，导致**后续不再推送**——浮窗停在
   * 旧数据上（看起来像「重复/缺格/满屏横线」）。现在：失败只跳过本拍、按错误签名去重留痕，
   * 下一拍仍会重试（装配块本身已按块降级，双重保险）。
   */
  let json: string | null = null;
  try {
    json = snapshotToMirrorJson(lastSnapshot, 'pushCurrent');
  } catch (e) {
    const msg = e instanceof Error ? `${e.message}` : String(e);
    if (msg !== lastDtoBuildError) {
      lastDtoBuildError = msg;
      diagLog('panel', `DTO 装配异常（本拍跳过，下一拍重试）：${msg}`);
      // 可见反馈：面板不再「静默停更」（用户看到旧数据会以为是业务缺陷）。
      void showBriefNote(`面板装配异常，本拍未刷新：${msg.slice(0, 120)}`).catch(() => {});
    }
    return;
  }
  if (!json) return;
  pushBattleStateCoalesced(json, immediate);
}

/** 最近一次 DTO 装配异常（按消息去重留痕；成功后不清，防抖刷屏）。 */
let lastDtoBuildError = '';

/** F-51 B 段：最近一次黑匣子差异摘要（监督台「回合」tab 差异区数据源）。 */
let lastBlackboxDiff = '';
/** ADR-454 D9：跨侧面拒绝计数游标（本拍新增才报；新局计数归零自动复位）。 */
let lastFaceSideRejects = 0;

/** 安全 JSON 解析（null/坏串 → null；监督台字段用）。 */
function safeJsonParseOrNull(raw: string | null): unknown | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** V53：最近一次引擎镜像推送签名（pushMirrorNow 去重——协议 tick 每 2s 调用，内容不变不推）。 */
let lastMirrorPushedJson = '';

/**
 * V53 协议镜像 tick 的推送口（assistantAutoPoller 每 2s 调用）：重建并推引擎镜像。
 * 内容签名去重（同 JSON 不重复 emit——推频率 = tick，实际推送 = 内容变化时）。
 * 无快照 = 回落协议卡（pushCurrent 语义）。
 */
export function pushMirrorNow(): void {
  if (!isTauri()) return;
  if (!lastSnapshot) {
    pushProtocolOnlyBattleState('pushMirrorNow 回落');
    return;
  }
  const json = snapshotToMirrorJson(lastSnapshot, 'mirrorTick');
  if (!json || json === lastMirrorPushedJson) return;
  lastMirrorPushedJson = json;
  // F-84 步骤 2：pushMirrorNow = 助手链专属入口（唯一调用方 poller 的协议镜像 tick）⇒
  // 标 assistant 来源（无显示会话不推）。引擎镜像经 battleStep* 的推送（本地对局页共用）
  // 不标来源——那类显示不属助手会话（ADR-127 §4）。
  pushBattleState(json, { origin: 'assistant' }).catch(() => {});
}

// ── V51：协议驱动战斗卡（CORR-RECOG-011 阶段口径——视觉/引擎不阻塞可见性）──

/** 最近一次协议专用卡 JSON（签名去重，内容变化才重推）。 */
let lastProtocolOnlyJson = '';
/** V53：速度线成员取证签名（变化才记）。 */
let lastSpeedMemberKey = '';

/**
 * V51 会话门禁：局末收尾后**禁**协议专用卡（防迟到事件经 pushCurrent 回落把卡片在
 * 对局结束后复活弹出）；新会话启动时由 poller 复位（poller 是会话态唯一知情者）。
 */
let protocolCardEnabled = true;
export function setProtocolCardEnabled(v: boolean): void {
  protocolCardEnabled = v;
}

/**
 * V51 协议专用战斗卡（2026-09-28 用户 7 症状之 3「点好的半天不出战斗浮窗」）：
 * 战斗卡可见性此前 = 「视觉战场识别成功 → 引擎镜像推送」双前置，视觉弱/引擎缺席时卡
 * 迟迟不出现。按 CORR-RECOG-011 阶段口径改为**协议驱动可见**：名单（0x3bc/0x132c）+
 * 回合（0x131a）+ 动作（0x1322/0x1324）一到即出卡；**引擎镜像一旦流动（lastSnapshot
 * 非空）本通道自动让位**（渐进富化，不互相顶替——对局动态/阵亡覆盖层两侧同源消费）。
 *
 * 调用点：①首发面板确认收起（好的）即推（用户口径「首发浮窗结束就应当直接显示战斗浮窗」）；
 * ②战场帧引擎未接管时补推（poller `recognizeBattleFrame` 顶部，签名去重防刷屏）。
 */
export function pushProtocolOnlyBattleState(reason: string): void {
  if (!isTauri()) return;
  if (!protocolCardEnabled) return; // 局末已收尾：禁复活（迟到事件通道）
  if (lastSnapshot) return; // 引擎镜像已流动 ⇒ 让位（信息密度更高）
  const truth = getProtocolTruth();
  const myNames = getProtocolLineupNames('my');
  const enemyNames = getProtocolLineupNames('enemy');
  if (myNames.length === 0 && enemyNames.length === 0) return; // 无名单不猜（L1-019）
  const mkSide = (side: 'my' | 'enemy') => {
    const t = side === 'my' ? truth.my : truth.enemy;
    const names = side === 'my' ? myNames : enemyNames;
    const forms = getProtocolLineupForms(side);
    const hp = t?.activeName ? t.hpByName?.[t.activeName] : undefined;
    const roster = names.map((name, i) => ({
      name,
      // ADR-452 S1（L1-020）：协议终态唯一；视觉阵亡不再并入。
      fainted: isProtocolPetDead(side, name),
      ...(forms[i] ? { form: forms[i] } : {}),
    }));
    return {
      activeName: t?.activeName ?? '',
      activeForm: t?.activeForm ?? '',
      hp: hp?.hp ?? 0,
      hpMax: hp?.hpMax ?? 0,
      hpPct: hp && hp.hpMax > 0 ? Math.max(0, Math.min(100, Math.round((hp.hp / hp.hpMax) * 100))) : 0,
      hpSource: hp ? 'protocol' : 'engine',
      hpConfidence: 0.92,
      skills: (t?.skills ?? []).map((ps, index) => ({
        index,
        name: ps.name,
        type: ps.type,
        mostLikely: 0,
        min: 0,
        max: 0,
        hpPct: 0,
        selected: false,
        power: ps.power,
        energyCost: ps.energyCost,
      })),
      // V60（F-29，用户金标准 2026-10-03）：命格 = 游戏规则初值（battle-core
      // rule_export「一方 4 点生命格」）——旧实现取「存活精灵数」=6 起步是错的（精灵数≠命格：
      // 阵亡不恒掉命格、击杀可扣 2）。真实消耗规则待协议观察学习（台账 F-29a），
      // 在此之前显示规则初值、不随阵亡递减（L1-019：错误数字比没有数字更伤）。
      // V65（L1-018 收敛，2026-10-04）：初值改经 wasm `initial_lives` 查询引擎唯一真源
      // （battle-core `BattleSide::INITIAL_LIVES`），本处不再持字面量；`?? 4` 仅覆盖
      // wasm 未就绪竞态（助手启动链 autoPoller 先 initBattleWasm，实战到不了这里）。
      aliveCount: battleInitialLives() ?? 4,
      pinnedSkills: [] as string[],
      switchPetIndices: [] as number[],
      switchPetNames: [] as string[],
      resonanceMagicName: null,
      canUseResonance: false,
      // ADR-114 A2：降级快照侧无 creature 动态栏数据（不猜）。
      wishReplacement: null,
      roster,
      // ★ 2026-12-01：协议专用卡同样带协议奉献聚合（此前缺此键 ⇒ 引擎未镜像时
      // 芯片恒 0，用户观感「奉献不叠加」；与引擎路径同源单点）。
      ...(() => {
        const dev = getProtocolDevotionsBySide()?.[side];
        return dev && Object.keys(dev).length > 0 ? { devotions: { ...dev } } : {};
      })(),
      // 敌方奉献区按「常见技能前 10 含啃咬/虫群」判定（与引擎路径同口径）。
      ...(side === 'enemy' ? enemyDevotionRelevanceByCommonSkills(roster) : {}),
    };
  };
  // 速度线：引擎速度真值缺席 ⇒ 图鉴种族值区间（V42e 同口径：区间=结构推算非近似）。
  const speedLine: OverlaySpeedPoint[] = [];
  for (const side of ['my', 'enemy'] as const) {
    const names = side === 'my' ? myNames : enemyNames;
    const forms = getProtocolLineupForms(side);
    for (let i = 0; i < names.length; i += 1) {
      const nm = names[i];
      if (isProtocolPetDead(side, nm)) continue; // 阵亡不进速度线（协议终态；S1 视觉零权）
      const form = forms[i] ?? '';
      const range = speedRangeFor(nm);
      speedLine.push(
        range
          ? {
              name: nm,
              speed: 0,
              isEnemy: side === 'enemy',
              speedMin: range.min,
              speedMax: range.max,
              speedSource: 'dex',
              ...(form ? { form } : {}),
            }
          : { name: nm, speed: 0, isEnemy: side === 'enemy', ...(form ? { form } : {}) },
      );
    }
  }
  speedLine.sort((a, b) => b.speed - a.speed);
  // FB-56/57：通道健康度（协议-only 路径 = 通道死时最常见形态，诚实降级必须可达）。
  const captureHealth = captureChannelHealth();
  if (captureHealth.justDied) {
    // ADR-306 W1：按原因码给可行动提示（不是「软件坏了」而是「哪条链路断了」）。
    void showBriefNote(captureDeadBriefNote(captureHealth)).catch(() => {});
  }
  // ── ADR-351 P3 Batch C：协议专用卡同装配 PanelSnapshot/v2 ──
  // 引擎缺席期（V51 卡存在的意义）BattleHud 的速度/HP 行同样只认快照——本路径用协议
  // 真值（hpByName / 名单 / 图鉴速度区间 staticSpeedEnemy / rounds 桶）装配，无引擎
  // 下标与 fieldState（对应输入不带 ⇒ 快照如实 unknown），防「切快照消费后协议期
  // 显示面整段空白」的降级回归。
  const mySideDto = mkSide('my');
  const enemySideDto = mkSide('enemy');
  const panelAttach = buildPanelSnapshotAttach(null, {
    myMirror: mySideDto,
    enemyMirror: enemySideDto,
    speedPage: null,
    staticEnemy: speedLine.find((p) => p.isEnemy) ?? null,
    fieldState: null,
  });
  const capability = getProtocolCapability();
  const advisorStatus = capability?.rows?.find((r) => r.feature === 'advisor')?.status ?? null;
  const dto: OverlayBattleState = {
    source: 'desktop_protocol_only',
    schemaVersion: 1,
    type: 'battle_state',
    visible: true,
    turn: truth.roundNo,
    weather: 'none',
    phase: 'battle',
    battleLive: mirrorBattleLive,
    my: mySideDto,
    enemy: enemySideDto,
    staticInfo: { buildInferences: [], speedLine, bestPlay: '' },
    advice: {
      ...emptyAdvice(),
      degraded: adviceDegraded,
      degradedReason: adviceDegraded ? adviceDegradedReason : null,
      // ADR-459 D5：协议专用卡（引擎缺席期）同样要带停发原因——旧实现只有空态，
      // 能力矩阵结论只挂引擎卡 ⇒ 此路径永远「无原因」（review 结论 13）。
      ...(advisorStatus !== null && advisorStatus !== 'available'
        ? {
            state: 'unavailable' as const,
            unavailableReason: 'capability_unsupported' as const,
            summary: capabilityConclusionText(capability),
          }
        : {}),
    },
    viewMode: currentViewMode(),
    viewModeOverride: getViewModeOverride(),
    // ★ 2026-11-26：视角自动跟随（协议-only 卡同样随卡下发，浮窗行为一致）。
    focusAutoFollow: readFocusAutoFollow(),
    confirmAvailable: false,
    finished: false,
    winner: null,
    truth_used: true,
    display_source: 'protocol',
    // F-78：协议回合真值块（主窗权威）——与引擎路径同源（protocolTruthBlock）。
    // ADR-351 P3 Batch C：随块捎带 PanelSnapshot/v2 与 B10 钉选回执（缺席 = 无键）。
    protocol: protocolTruthBlock(panelAttach.panel, panelAttach.panelFocusSent),
    // 对局动态直显协议动作行（kind 映射：magic → protocol ——TurnEchoAction 无 magic 类）
    turnEcho:
      truth.roundActions.length > 0
        ? {
            turn: truth.roundNo,
            actions: truth.roundActions.map((a) => ({
              side: a.side === 'enemy' ? 'enemy' : 'my',
              kind: a.kind === 'magic' ? 'protocol' : a.kind,
              text: a.text,
            })),
          }
        : undefined,
    // FB-56/57（2026-11-03）：通道死诚实降级随卡携带（协议-only DTO 此前无 supervision 块，
    // 浮窗 rounds 恒空 = FB-57「尚无已收束回合」+「对账：无差异」的直因形态）。
    supervision: {
      captureDead: captureHealth.dead,
      captureDegraded: captureHealth.degraded,
      captureReason: captureHealth.reason,
      captureLagSeconds: captureHealth.lagSeconds,
      captureTotalFrames: captureHealth.totalFrames,
      captureIface: captureHealth.iface,
      capturePsDrop: captureHealth.psDrop,
      capturePsRecv: captureHealth.psRecv,
    },
    // ADR-459 D5：能力矩阵随协议专用卡下发（旧实现只在引擎卡附加 ⇒ 引擎缺席期
    // 浮窗/军师页拿不到结论，只能显示无原因空白）。
    ...(capability
      ? { capability: { ...capability, conclusionText: capabilityConclusionText(capability) } }
      : {}),
  };
  const json = JSON.stringify(dto);
  if (json === lastProtocolOnlyJson) return;
  lastProtocolOnlyJson = json;
  diagLog(
    'mirror',
    `协议专用战斗卡推送（${reason}）：回合${truth.roundNo} 我方${myNames.length}/敌方${enemyNames.length} 只·速度线${speedLine.length} 点（引擎镜像到达后自动让位）`,
  );
  // F-84 步骤 2：本函数 = 助手链专属入口（调用方仅 poller/flow）⇒ 标 assistant 来源，
  // 受显示会话闸门约束（无会话不推）+ 桥统一盖纪元戳。
  pushBattleState(json, { origin: 'assistant' }).catch(() => {});
}

/**
 * 2026-10-18（首回合技能/配置不更新根因）：引擎会话的**非 step 写入**（带入配置 upsert、
 * 真值注入、技能池回写）只改会话内部态，浮窗 DTO 仍吃 `lastSnapshot`（seed 视图）——
 * 旧实现要等第一回合 `battleStepBoth` 才更新（用户「必须操作过才更新」）。
 * 本出口把主窗最新引擎快照交给镜像并立即推送（配平「配置回注/注入即显」）。
 *
 * [origin]（RM-REC-001 · L1-020，2026-11-10 收窄）：被采纳快照的来源，必填第一参
 * （`TruthOrigin` = protocol | engine | config）。本出口采纳的是**引擎会话**产出的快照
 * （step / 写回 / truth 注入后的会话态）⇒ 全部调用点恒传 `'engine'`；参数存在是为了
 * 让「镜像吃进非引擎产物」的调用在编译期就被 `TruthOrigin` 拦下（视觉/OCR 快照不得进）。
 */
export function adoptEngineSnapshot(origin: TruthOrigin, snap: BattleSnapshot | null): void {
  void origin; // 纯编译期收窄（镜像只吃引擎产物快照；视觉/OCR 来源编译期即被拒）
  if (!snap || !Array.isArray(snap.sides) || snap.sides.length < 2) return;
  if (snap === lastSnapshot) return;
  lastSnapshot = snap;
  // ADR-474 D8：真值注入 / 技能面回写 / 带入回注后的状态写入——指纹变了就留一行字段级差异。
  fingerprintTrace.sample('adopt');
  mirrored = true;
  pushCurrent();
  // ADR-460 D1：非快照写入（真值注入 / 技能面回写 / 带入回注）后评估决策点。
  decisionTracker.notify('adopt');
}

/** 记录最近快照并推送镜像（无 Tauri 通道时仅记账，供分发器技能名解析）。 */
function mirrorSnapshot(snap: BattleSnapshot): void {
    if (!snap || !Array.isArray(snap.sides) || snap.sides.length < 2) return;
    lastSnapshot = snap;
    // ADR-569 批2.5：漂移哨兵——引擎伤害事件（会话累计，整体替换缓存）随手入账。
    recordBattleDriftEngineSnapshot(snap);
    // ADR-474 D8：引擎 step / 回合推进后的状态写入——指纹变了就留一行字段级差异。
    fingerprintTrace.sample('mirror');
  if (!isTauri()) return;
  const json = snapshotToMirrorJson(snap, 'snapshot');
  if (!json) return;
  mirrored = true;
  pushBattleState(json).catch(() => {});
  // M2 2-2：每回合快照镜像后自动触发军师五区块（终局除外）——浮窗纯展示化后
  // requestAdvice 已无页面发送者，此处为唯一生产触发点（对齐 Android
  // launchAdvisor 逐回合语义； thinking 在途时内部去重跳过）。
  // ADR-460 D1：改由决策点事件触发（身份或可用性变化才算；trailing 去抖吸收连续 step）。
  // ★ CORR-UI-006 / ADR-127（2026-12-25 实机）：引擎 `snap.finished` 仅辅助判据、**不驱动
  // 决策点关闭/停搜索**。旧实现在这里 `decisionTracker.reset()` + `resetAdvisorSearchHost()`，
  // 结果是：①真收尾窗口（协议结算迟到 20s）军师立刻变成「推演中（0 次）+ 暂无建议」；
  // ②引擎**假终局**（如 2026-12-12 命账误扣后对局实际还打了 8 回合）军师整段停算。
  // 真正停算只认权威结算（`settleBattle` → `applyGameBoundaryCommon` → 边界漏斗里
  // `decisionTracker.reset()` + `resetAdvisorSearchHost()`）；这里只有权威结算已到才关门，
  // 否则照常（引擎判终局期间保留既有作业/建议，假终局解冻后自然继续）。
  if (snap.finished && authoritativeSettled) {
    decisionTracker.reset();
    fingerprintTrace.reset();
    resetAdvisorSearchHost();
  } else decisionTracker.notify('mirror');
}

/**
 * 会话复位收尾（新局播种 / 终局）：Worker 宿主不留上一局的装配终态。**顺序敏感**
 * （复核 #84 [high]）：先 stopAdvisorPump(true)——此时 postedKey 还在，`stop` 消息能
 * 发到 Worker（其终态装配回执即使迟到，也会被 host 的 jobKey 丢弃 + 新鲜度判拦下）；
 * 然后再清装配缓存与幂等键。反序会把「停 worker 作业」的兜底条件先拆掉。
 */
function resetAdvisorSearchHost(): void {
  stopAdvisorPump(true);
  clearWorkerAdvice();
  advisorWorkerPostedKey = '';
}

/**
 * 外部快照喂入镜像态（导出供纯函数冒烟与未来在线对局镜像行区复用；
 * 本地 wasm 路径经上方覆写函数自动走 mirrorSnapshot）。
 */
export function syncMirrorSnapshot(snap: BattleSnapshot): void {
  mirrorSnapshot(snap);
}

/** 重置回合内计划态（回合执行后 / 新对局开始时调用）。 */
function resetTurnPlan(): void {
  myAction = null;
  enemyAction = null;
}

/** 重置全会话镜像态（battleStart 开新局时调用）。 */
function resetSessionState(): void {
  resetTurnPlan();
  enemyPins.clear();
  hpOverrides.my = undefined;
  hpOverrides.enemy = undefined;
  damageOverrides.clear();
  // ADR-097 P4：先手观测去重键 + 信念区间缓存随会话复位（信念本体在 Rust 会话，随 battleStart 自清）
  lastAutoSpeedObsRound = 0;
  beliefRangeCache.clear();
  // ADR-445 D3.5：会话复位同时推进信念版本，作废按旧信念算出的预估缓存。
  beliefVersion += 1;
  // ADR-112 防线4：观测台账随会话清空（禁跨局残留撤回错局观测）。
  beliefObsJournal.length = 0;
  // ADR-529：先验 seed 台账同源清空（新局由 poller 按新匹配重新登记）。
  beliefSeedJournal.clear();
  adviceData = null;
  // 2026-12-23：深度档接管覆盖随新局/会话重置清（特性归属不跨局同款口径）。
  deepPickOverride = null;
  // 2026-12-23 命中素材批：预测 pending 与去重键随会话复位清（观测不跨局）。
  resetPredictionRows();
  enemyLegalAtAdvice = [];
  enemyActionValuesData = null;
  skillUsageForActive = null;
  skillUsagePetName = '';
  adviceDegraded = false;
  adviceComputePending = false;
  adviceRecomputeQueued = false;
  decisionTracker.reset();
  fingerprintTrace.reset();
  // ADR-474 D8：诊断留痕的去重状态随会话清（否则新局第一行可能被上一局末尾的签名吞掉）。
  decisionPointSims = null;
  lastEnemyActionLogSig = '';
  // ADR-460 P2-2b：搜索宿主随会话复位（清上一局装配终态 + 停泵）。
  resetAdvisorSearchHost();
  bestPlayText = '';
  settlementSubmitted = false;
  turnEchoData = null;
  pendingEchoActions = [];
  lastSkillsBySidePet.clear();
  // ADR-473 诊断批：`[face·source]` 去重签名随会话复位清。
  faceSourceLogged.clear();
  priorFaceLogged.clear();
}

// ── AI 军师（浮窗④；requestAdvice 异步计算，对齐参考端 c.requestAnalysis）──

/** 会话态 MCTS 搜索 → 军师字段 + 浮窗③ bestPlay（失败降级本地启发式，不编造概率）。 */
/**
 * 降级停发通知（M2 2-3 · ADR-044 D3）：poller 的引擎错位降级态（P0-5 可同场复位）
 * 经此同步到镜像。置位时清残留建议（诚实停发，同 Android degradeBattle 清流），
 * 复位后下一回合自动恢复计算。
 */
export function setAdviceDegraded(
  flag: boolean,
  reason?: 'misalign' | 'skill_sync' | 'skill_uncalibrated',
): void {
  const nextReason: 'misalign' | 'skill_sync' | 'skill_uncalibrated' | null =
    flag ? (reason ?? 'misalign') : null;
  // 2026-11-01（报障 #53）：理由变化也要推送——同一条「停发」在两种根因下文案不同。
  if (adviceDegraded === flag && adviceDegradedReason === nextReason) return;
  adviceDegraded = flag;
  adviceDegradedReason = nextReason;
  if (flag) {
    adviceData = null;
    // ADR-459 D5：停发时派生展示必须同步清空——旧实现只清 adviceData，敌方动作列
    // 仍按上一拍旧值渲染（用户看到「停发」却还有敌方胜率表）。
    enemyActionValuesData = null;
  }
  // ADR-460 D1：停发解除 = 可用性恢复 ⇒ 同一入口补算（旧实现只推送不补算）。
  decisionTracker.notify('availability');
  pushCurrent();
}

/**
 * ADR-460 P2-2a/2b：军师搜索宿主（两形态，开关可回滚）。
 *
 * - **worker（默认）**：决策点开启 ⇒ `advisorSessionSnapshotExport()` 取无损快照
 *   postMessage（transfer）给搜索 Worker；Worker 内独立 wasm 实例零预算推进
 *   （`advisor_job_step` 切片），里程碑装配回传，`computeAdvice` 读回传 JSON
 *   （新鲜度 = 载荷指纹与当前决策点一致，否则回落推演中载荷）。主窗完全不出搜索
 *   与装配的长阻塞（V-WIN-155「主窗 200ms+ 同步调用 0 次」由本形态达成）。
 *   启动握手比对 `build_canary`；不一致（`engine_version_mismatch`）或 Worker
 *   加载失败 ⇒ **本页会话内降级 inline**（军师不停发——先有效；审计行留痕，
 *   ADR §8.10 登记为对 §3「握手不一致停发」的有意精化：inline 宿主始终在场，
 *   停发只在唯一宿主不可用时发生）。
 * - **inline**：P2-2a 的主线程定时泵——决策点开启 ⇒ `advisorJobStart()` + 120ms×25
 *   迭代/片（≈20ms/片）；已知偏差：里程碑装配单次可达 ≈250ms（opening）。
 *
 * 两种形态共用决策点 tracker 事件驱动与「同决策点幂等（活着不重开 = 不丢树）」。
 */
let advisorJobId = 0;
let advisorJobFpKey = '';
let advisorPumpTimer: ReturnType<typeof setInterval> | null = null;
/** worker 形态：已投递快照的决策点键（幂等位）。 */
let advisorWorkerPostedKey = '';
/** worker 握手失败/产物不支持 ⇒ 本页会话内固定 inline（换页或重开可恢复）。 */
let advisorWorkerDegraded = false;
/** 已就「快照暂不可用」留过痕的决策点键（瞬态原因按决策点去重，见开泵入口注释）。 */
let advisorWorkerNoSnapshotKey = '';
/** inline 泵的下一刷新里程碑（样本翻倍、首个 64；与 wasm 读操作缓存同口径）。 */
let advisorInlineMilestone = 64;
/** Worker 内存峰值已写日志的值（-1 = 尚未写过）。 */
let lastWorkerMemLogged = -1;
/** 泵节奏：间隔与每片迭代数（P2-0 标定值；改动须同步 ADR-460 §8.9 与 V-WIN-155 判据）。 */
const ADVISOR_PUMP_INTERVAL_MS = 120;
const ADVISOR_PUMP_ITERS = 25;
let advisorWorkerWired = false;

/** 宿主开关（回滚位）：localStorage `advisor_host_mode` = 'inline' 强制 inline；默认 worker。
 *  **模块加载时读一次并粘住**（复核 #84 [low]）：运行中翻转会令浮窗（sessionAdvice）与
 *  讲解/深度档（worker 装配）显示两套不同样本数的数字——回滚 = 改键 + 刷新页面。 */
const ADVISOR_HOST_MODE_DEFAULT = (() => {
  try {
    return localStorage.getItem('advisor_host_mode') === 'inline' ? 'inline' : 'worker';
  } catch {
    return 'worker';
  }
})();
function advisorHostMode(): 'inline' | 'worker' {
  if (advisorWorkerDegraded) return 'inline';
  return ADVISOR_HOST_MODE_DEFAULT;
}

/**
 * 搜索作业幂等键 = `回合|身份层指纹`（issue #187：`identity.fingerprint` 已是身份层——
 * hp/energy/冷却校正（revised）不换键 ⇒ 不重开作业 ⇒ 不丢树；只有身份层变化
 * （换人/阵亡/回合推进）才开新作业）。
 */
function advisorJobFpKeyOf(state: DecisionPointState | null): string {
  const turn = state?.identity.turn ?? '-';
  const fp = state?.identity.fingerprint ?? '-';
  return fp === '-' && turn === '-' ? '' : `${turn}|${fp}`;
}

/** 停当前决策点的搜索（两形态）。`withToken` = 置停止令牌并清身份（决策点关闭/降级）；
 *  作业被会话侧覆盖时不带 token——那个作业已不属于我们。 */
function stopAdvisorPump(withToken: boolean): void {
  if (advisorPumpTimer != null) {
    clearInterval(advisorPumpTimer);
    advisorPumpTimer = null;
  }
  if (withToken && advisorJobId > 0) {
    try {
      advisorJobStop(advisorJobId);
    } catch {
      /* 作业已不存在：无事可做 */
    }
  }
  if (withToken) {
    advisorJobId = 0;
    advisorJobFpKey = '';
    if (advisorHostMode() === 'worker' || advisorWorkerPostedKey) {
      stopAdvisorJob();
      advisorWorkerPostedKey = '';
    }
  }
}

function startAdvisorPump(jobId: number): void {
  stopAdvisorPump(false);
  advisorJobId = jobId;
  advisorInlineMilestone = 64;
  advisorPumpTimer = setInterval(() => {
    let alive = false;
    let sims = 0;
    try {
      const raw = advisorJobStep(advisorJobId, ADVISOR_PUMP_ITERS);
      alive = raw != null;
      if (raw) {
        try {
          sims = (JSON.parse(raw) as { my_simulations?: number }).my_simulations ?? 0;
        } catch {
          sims = 0;
        }
      }
    } catch {
      alive = false;
    }
    if (!alive) {
      // 作业被会话事件清表/覆盖（新局播种、对局结束）——泵自停，等下一个决策点事件重开。
      diagLog('advice-audit', `kind=advisor-job gone job=${advisorJobId} pump=off`);
      advisorJobId = 0;
      advisorJobFpKey = '';
      if (advisorPumpTimer != null) {
        clearInterval(advisorPumpTimer);
        advisorPumpTimer = null;
      }
      return;
    }
    // 2026-12-10 实机定因：inline 泵推进后**没有人读进度**——computeAdvice 只在决策点事件
    // 触发，策略点是「开新作业时算一次」，于是主卡永远停在「推演中（0 次）」，H1/H2 全废。
    // 与 wasm 读操作缓存同口径：样本翻倍（首个 64）触发一次刷新，N 持续增长、达标切百分比。
    if (sims >= advisorInlineMilestone) {
      advisorInlineMilestone = sims + Math.max(64, sims);
      computeAdvice();
    }
  }, ADVISOR_PUMP_INTERVAL_MS);
}

/** worker 形态：确保 Worker 已握手；未 ready 时挂「ready 后重投」回调（幂等键保证单发）。 */
function ensureAdvisorWorkerStarted(): void {
  const st = advisorWorkerState();
  if (st.status === 'ready' || st.status === 'starting') return;
  const canary = buildCanary();
  if (!canary) {
    // 旧产物无 canary 导出：无法握手 ⇒ inline。
    advisorWorkerDegraded = true;
    diagLog('advice-audit', 'kind=advisor-worker degrade reason=no_canary（旧 wasm 产物）');
    return;
  }
  startAdvisorWorker(canary);
}

/** worker 形态接线（一次）：握手失败 ⇒ 本页会话降级 inline；ready ⇒ 重投当前决策点；
 *  装配回传 ⇒ 补算（adviceData 刷新走同一入口）。 */
function wireAdvisorWorkerOnce(): void {
  if (advisorWorkerWired) return;
  advisorWorkerWired = true;
  onAdvisorWorkerState((st) => {
    // 降级判据 = 握手失败或带失败原因的终态（复核 #84 [medium]：ready 后 Worker 崩溃
    // 置 stopped+failReason，原实现只认 handshake_failed 会留死信箱）。
    const failed =
      st.status === 'handshake_failed' || (st.status !== 'ready' && st.status !== 'starting' && !!st.failReason);
    if (failed) {
      if (!advisorWorkerDegraded) {
        advisorWorkerDegraded = true;
        advisorWorkerPostedKey = '';
        // 降级即清 worker 装配缓存（复核 #84 [low]：防讲解/深度档继续读到 worker 旧数字
        // 与浮窗 inline 读数不一致）。
        clearWorkerAdvice();
        diagLog(
          'advice-audit',
          `kind=advisor-worker degrade reason=${st.failReason ?? '-'} workerCanary=${st.workerCanary ?? '-'} mainCanary=${st.mainCanary ?? '-'}（本页会话固定 inline，军师不停发）`,
        );
        // 降级即按 inline 补当前决策点（若正处于开放态）。
        openAdvisorJobForDecisionPoint();
      }
      return;
    }
    if (st.status === 'ready') {
      // ADR-469 D2：两岗结果带失败原因。`cell:1/leaf:1` 的既有 grep 口径保持不变；
      // 失败时附可读原因（如 `0(http_404)`）——网缺失 = 纯 rollout 降级 + 响亮留痕，不停发。
      const netTag = (n: { ok: boolean; reason?: string } | null | undefined): string =>
        n ? `${n.ok ? 1 : 0}${n.reason ? `(${n.reason})` : ''}` : '-';
      diagLog(
        'advice-audit',
        `kind=advisor-worker ready canary=${st.canary ?? '-'} nets=cell:${netTag(st.valueNets?.cell)}/leaf:${netTag(st.valueNets?.leaf)}`,
      );
      // 启动期间到达的决策点在 ready 后补投（幂等键防重复）。
      openAdvisorJobForDecisionPoint();
    }
  });
  onWorkerAdvice(() => {
    // C7 读数：Worker 的 wasm 线性内存峰值（口径 = Worker 侧 buffer，非 renderer RSS）。
    const peak = advisorWorkerMemPeakMb();
    if (peak !== lastWorkerMemLogged) {
      lastWorkerMemLogged = peak;
      diagLog('advice-audit', `kind=advisor-worker mem peak=${peak}MB`);
    }
    // Worker 出了新装配 ⇒ 按既有链路刷新建议展示（含新鲜度回落逻辑）。
    computeAdvice();
  });
}

/** 决策点事件驱动的开搜索入口（onEvent 调用）。幂等：同决策点已开 ⇒ 不动（重开 = 丢树）。 */
function openAdvisorJobForDecisionPoint(): void {
  // ★ CORR-UI-006 / ADR-127（2026-12-25 实机）：结束闸只看权威结算；引擎 `snap.finished`
  // 可能为假终局，据此停泵会让军师在真实对局继续时永久停在「推演中（0 次）」。
  if (!lastSnapshot || authoritativeSettled) {
    stopAdvisorPump(true);
    return;
  }
  // 复核 #82 [medium]：停泵要「粘」——观战/降级期间局面推进照样发 opened/superseded
  // 事件，无条件开泵会让搜索在停发窗口复活（白算 + 双树长到 1500 节点，与
  // 「观战局停算军师」政策冲突）。可用性回 ok 时 availability 事件自然重开。
  if ((decisionPoint?.availability ?? 'ok') !== 'ok') {
    stopAdvisorPump(true);
    return;
  }
  const key = advisorJobFpKeyOf(decisionPoint);
  if (!key) {
    stopAdvisorPump(true);
    return;
  }
  // ADR-487：首次决策点补装（battleStart 之外的会话来源；幂等）。
  ensureAdvisorBeliefInstalled();
  // RM-LINEUP-007 B：开作业/导出快照前先把当前计划步提示写入会话（无剧本/偏离/完成 ⇒ 清空）。
  syncAdvisorPlanPrior();
  if (beliefWorldDomainGeneration() === 0 && !advisorBeliefPendingLogged) {
    advisorBeliefPendingLogged = true;
    diagLog(
      'advice-audit',
      `kind=advisor-belief pending turn=${decisionPoint?.identity.turn ?? '-'}（域尚未装完：本决策点按单世界，装完下一决策点生效）`,
    );
  }
  if (advisorHostMode() === 'worker') {
    wireAdvisorWorkerOnce();
    ensureAdvisorWorkerStarted();
    const st = advisorWorkerState();
    if (st.status !== 'ready') {
      // 未 ready：ready 回调里会重投（本函数幂等键尚未置位）。
      if (advisorWorkerDegraded) {
        // 握手已判失败 ⇒ inline 路径接管。
        openInlineAdvisorJob(key);
      }
      return;
    }
    if (key === advisorWorkerPostedKey) return;
    const snapshot = advisorSessionSnapshotExport();
    if (!snapshot) {
      // 2026-12-10 实机定因：开局决策点（turn=1）时会话尚未播种完成 ⇒ 快照为空，这是
      // **瞬态**（本决策点先 inline，下个决策点再试 Worker），不是版本错位/旧产物。
      // 旧实现把它当永久降级（`advisorWorkerDegraded = true`，本页会话从此 inline）——
      // 而 inline 又无刷新机制，整局军师停在「推演中 0 次」。改为按决策点键去重的重试。
      if (advisorWorkerNoSnapshotKey !== key) {
        advisorWorkerNoSnapshotKey = key;
        diagLog(
          'advice-audit',
          `kind=advisor-worker retry_later reason=no_snapshot_export turn=${decisionPoint?.identity.turn ?? '-'}（本决策点 inline，下一决策点重试 Worker）`,
        );
      }
      openInlineAdvisorJob(key);
      return;
    }
    if (postAdvisorSnapshot(snapshot)) {
      advisorWorkerPostedKey = key;
      advisorWorkerNoSnapshotKey = '';
      // inline 泵若还挂着（降级残留）清掉：worker 是当前唯一搜索宿主；inline 幂等键
      // 一并清（复核 #84 [low]：防后续降级接管时 openInlineAdvisorJob 误判「同点已开」）。
      if (advisorPumpTimer != null) {
        clearInterval(advisorPumpTimer);
        advisorPumpTimer = null;
        advisorJobId = 0;
      }
      advisorJobFpKey = '';
      diagLog('advice-audit', `kind=advisor-worker job turn=${decisionPoint?.identity.turn ?? '-'} bytes=${snapshot.byteLength}`);
    } else {
      openInlineAdvisorJob(key);
    }
    return;
  }
  openInlineAdvisorJob(key);
}

/** inline 形态开泵（原 P2-2a 路径）。 */
function openInlineAdvisorJob(key: string): void {
  if (key === advisorJobFpKey && advisorPumpTimer != null) return;
  advisorJobFpKey = key;
  syncAdvisorPlanPrior();
  const started = advisorJobStart();
  if (started && started.jobId > 0) {
    startAdvisorPump(started.jobId);
    diagLog(
      'advice-audit',
      `kind=advisor-job opened job=${started.jobId} turn=${decisionPoint?.identity.turn ?? '-'} pump=${ADVISOR_PUMP_INTERVAL_MS}ms×${ADVISOR_PUMP_ITERS}`,
    );
  } else {
    // jobId=0：无会话/已终局/硬闸（停发载荷由 computeAdvice 经 sessionAdvice 读到同口径）。
    stopAdvisorPump(true);
  }
}

/** ADR-460 D1：决策点 tracker——状态写入后 trailing 去抖评估，身份/可用性变化才触发计算。 */
const decisionTracker = createDecisionPointTracker({
  debounceMs: DECISION_POINT_DEBOUNCE_MS,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  nowMs: () => Date.now(),
  // issue #187 / ADR-474 §6.2：决策点身份 = (turn, 身份层指纹)。身份层 = 谁在场/谁活着/
  // 谁阵亡——hp/energy/冷却校正不再构成新决策点（2026-12-13 实机定因：收束回灌滞后把
  // hp 覆写回旧值 ⇒ 全指纹 A→B→A ⇒ 18 个决策点 17 个被顶 ⇒ 搜索从零重爬、LLM 16/16
  // 在途被杀）。旧 wasm 未透出 identity_fingerprint ⇒ 回落全指纹 = 原行为（两 PR 都合入
  // 后自动激活身份层）。
  readIdentity: () => {
    try {
      const homeIdx = typeof lastSnapshot?.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
      const env = battleLegalActionsEnvelope(homeIdx);
      return {
        turn: env.turn ?? null,
        fingerprint: env.identity_fingerprint ?? env.state_fingerprint ?? null,
      };
    } catch {
      return { turn: null, fingerprint: null };
    }
  },
  // 修订层观测：全状态指纹单独读（同一次信封调用拿不到两个键时分开调，wasm 读为 µs 级）。
  readVolatileFingerprint: () => {
    try {
      const homeIdx = typeof lastSnapshot?.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
      return battleLegalActionsEnvelope(homeIdx).state_fingerprint ?? null;
    } catch {
      return null;
    }
  },
  // 观战局也算一种「不可用」：观战 ⇒ 参战的翻转要能重新触发计算。
  readAvailability: () =>
    getViewMode() === 'spectate' ? 'spectate' : adviceDegraded ? (adviceDegradedReason ?? 'misalign') : 'ok',
  onEvent: (verdict, source, ended) => {
    decisionPoint = verdict.state;
    decisionEventSeq += 1;
    diagLog('advice-audit', `kind=decision ${formatDecisionPointEvent(verdict, source)} seq=${decisionEventSeq}`);
    // ADR-474 D8：决策点结束（被取代 / 关闭）留一行寿命摘要——一局 45 个点时，靠它读出
    // 每个点活了多久、期间搜了多少次。
    if (ended && (verdict.kind === 'superseded' || verdict.kind === 'closed')) {
      // 2026-12-13（issue #187）：livedMs 必须与 tracker 同钟——tracker 的 nowMs 是 Date.now()
      // 墙钟（见上方 createDecisionPointTracker 配置），mirrorNowMs() 是 performance.now 尺度，
      // 两者相减恒负被 formatDecisionPointLife 的 Math.max(0,…) 钳成 0（实机 livedMs 全 0）。
      diagLog(
        'advice-audit',
        `kind=decision-point-close ${formatDecisionPointLife(ended, Date.now(), decisionPointSims)} endReason=${verdict.kind} seq=${decisionEventSeq}`,
      );
    }
    // 开新点 ⇒ 期间模拟数重新计。
    if (verdict.kind === 'opened' || verdict.kind === 'superseded') decisionPointSims = null;
    // ADR-460 P2-2a：决策点驱动搜索作业。开启/被取代 = 开新作业并起泵（幂等）；
    // 关闭 / 可用性转差（降级、观战）= 停泵置停止令牌（装配转 finished，读者看到最终态）。
    if (verdict.kind === 'opened' || verdict.kind === 'superseded') {
      openAdvisorJobForDecisionPoint();
    } else if (verdict.kind === 'closed') {
      stopAdvisorPump(true);
      // 复核 #84 [high]：closed 态携带的是**旧决策点**的指纹——若留着它当新鲜度参照，
      // 迟到的 worker 终态装配（载荷=旧指纹）会与之匹配放行，新局首帧显示上局终态。
      // 决策点关闭 = 新鲜度参照即刻失效。
      decisionPoint = null;
    } else if (verdict.kind === 'availability') {
      if (verdict.to === 'ok') openAdvisorJobForDecisionPoint();
      else stopAdvisorPump(true);
    } else if (verdict.kind === 'revised') {
      // issue #187：修订层校正（hp/energy/冷却变了、身份层没变）——决策点没换：
      // 不 close、不清 sims、不开新作业（重开 = 丢树）、不停泵、不动 LLM 在飞请求；
      // 只刷一次建议读数（computeAdvice 读 continuing search 的当前装配，便宜）。
      // decisionPoint 已在回调首行更新（revision +1）。
    }
    if (shouldComputeAdvice(verdict)) computeAdvice();
  },
});

/** ADR-474 D8：指纹差异留痕（只读；引擎差异导出缺席时如实写「不可用」）。 */
const fingerprintTrace = createFingerprintTrace({
  readProjection: () => {
    const p = battleStateProjection();
    return p
      ? { turn: p.turn, fingerprint: p.state_fingerprint, fields: p.fields, droppedFields: p.droppedFields }
      : null;
  },
  diffAgainst: (prevFields) => battleFingerprintDiff(prevFields),
  log: (line) => diagLog('advice-audit', line),
});

/**
 * 计算并推送浮窗④军师五区块（M2 2-2 · ADR-044 D1/D2）。
 *
 * 数据源 = wasm `session_advice()` 五区块 JSON（军师语义单源 battle-ai，与 FFI
 * `session_advice` / Android 对战页同一实现；原 TS 自组装 generateAdvice 拼串 +
 * enemy 预测/倾向双导出拼装已弃用）。算力预算 = 会话 ai_grade（battleStart 传入，
 * 引擎侧 grade_config 派生，L1-018）。
 *
 * ✅ E-11 已收敛（ADR-122 P3-2，2026-10-15）：本路径（battle_advisor 纯估值 +
 * 决策标注）与 Android 浮窗单动作主卡（searchBestActionOnSession，前置启发式已关）
 * 同源同义——旧「三规则止损短路固定胜率」与「主卡前置启发式」均已废/关，
 * 两入口建议值/胜率可比。
 *
 * 触发：每回合快照镜像后自动触发（mirrorSnapshot，对齐 Android launchAdvisor
 * 逐回合语义；浮窗纯展示化后 requestAdvice 已无页面发送者，保留作调试通道）。
 * 降级态拒算（2-3）；计算期间转降级 → 丢弃结果。wasm 级失败 → localFallbackAdvice
 * 本地启发式兜底（E-12 降级兜底口径：仅覆盖「残血换人 / 最高威力技能」，缺
 * 「击杀威胁」「严重劣势」，非等价止损语义，仅保证建议不为空）。
 */
/**
 * ADR-221 D2/D5：载荷装配时读取模式三态；进入 spectate 的那一刻同批执行显示侧
 * 硬闸——①撤带入队注入（播种早于模式判定，防不住只能撤：clearImportedTeam）+
 * ②军师停算（computeAdvice 顶部同判）。数据侧五闸的另三处（身份/段基/统计上传）
 * 分别在 protocolTruthFeed 与 enqueueAssistantStatsUpload（ADR-220 AD-3）。
 */
let spectateGatesLogged = false;
/**
 * ADR-414 AD-3 ⑤（2026-11-26）：判定落定留痕——模式从 unknown 落定（或 spectate 单向升格为
 * participate）时记一行诊断，供误判率回归复核。面板手动仲裁已下线（AD-3 ③），判定是否
 * 稳定只能靠这条日志 + `viewModeEvidenceDigest` 的证据位取证。回 unknown（换局复位）时清空。
 */
let lastSettledViewMode: 'unknown' | 'participate' | 'spectate' = 'unknown';
function currentViewMode(): 'unknown' | 'participate' | 'spectate' {
  const m = getViewMode();
  if (m === 'unknown') {
    lastSettledViewMode = 'unknown';
  } else if (m !== lastSettledViewMode) {
    lastSettledViewMode = m;
    diagLog('auto', `模式判定落定 → ${m}（${viewModeEvidenceDigest()}）`);
  }
  if (m === 'spectate') {
    if (!spectateGatesLogged) {
      spectateGatesLogged = true;
      clearImportedTeam();
      diagLog('auto', `观战判定生效（ADR-221 D5）：带入队撤销 + 军师停算（${viewModeEvidenceDigest()}）`);
    }
  } else {
    spectateGatesLogged = false; // 升参局（证据后到）恢复，再入观战重新撤
  }
  return m;
}

function computeAdvice(): void {
  // ADR-221 D5：观战局停算军师——胜率/建议以「我的决策」为中心，观战局语义失效；
  // 白算浪费 + 错误视角数据进信念库（feedback 42 局「胜率 100%」即此产物）。
  if (getViewMode() === 'spectate') return;
  // CORR-BATTLE-011 同源闸：**权威结算**后停算（清屏卡接管）；引擎 snap.finished 只是
  // 辅助判据——2026-10-15 修「军师判终局」误导：旧闸把引擎自判终局当停算/宣判依据，
  // 实为命账误扣/双亡注入的放大器。引擎自判终局继续进计算，在 unavailable 文案
  // 如实区分「引擎自判（暂不作数）」与「无活动会话」，不替引擎宣判。
  if (!lastSnapshot || authoritativeSettled) return;
  const snapAt = lastSnapshot;
  if (adviceDegraded) return;
  if (adviceComputePending) {
    adviceRecomputeQueued = true; // ADR-460 D1：在途不丢请求
    return;
  }
  adviceComputePending = true;
  adviceData = { ...emptyAdvice(), thinking: true };
  pushCurrent();
  // 让 thinking 态先上屏再跑军师分析（analyze 同步阻塞，setTimeout 让出渲染帧）
  setTimeout(() => {
    adviceComputePending = false;
    if (adviceDegraded) {
      // 计算期间转入降级 → 丢弃结果（停发优先，不推送过期建议）
      adviceRecomputeQueued = false;
      pushCurrent();
      return;
    }
    let searchMs: number | null = null;
    let sims: number | null = null;
    // ADR-474 D8：同一份建议载荷里顺带取首选动作的 Q / 访问数（诊断字段；缺失留空）。
    let bestQ: number | null = null;
    let bestVisits: number | null = null;
    let next: OverlayAdvice;
    let engineAdviceOk = true;
    try {
      const searchStart = mirrorNowMs();
      // ADR-460 P2-2b 读数接缝：worker 形态读 Worker 里程碑装配回传（新鲜度 = 载荷
      // 指纹与当前决策点一致，否则回落）；inline 形态读会话侧读操作（含「推演中」载荷）。
      const raw =
        advisorHostMode() === 'worker'
          ? freshWorkerAdvice(decisionPoint?.identity.fingerprint ?? null) ?? sessionAdvice()
          : sessionAdvice();
      searchMs = Math.max(0, Math.round(mirrorNowMs() - searchStart));
      // ADR-474 D8：首选动作的 Q / 访问数 / 模拟数走诊断旁路（不进展示 DTO）。
      const readout = readAdviceBest(raw);
      sims = readout.simulations;
      bestVisits = readout.bestVisits;
      bestQ = readout.bestQ;
      decisionPointSims = sims;
      next = mapSessionAdviceJson(raw);
      logAdviceSearchStats(raw);
      // ADR-206 D7：本服技能携带率（第一级）——按敌方当前出战精灵名刷新，异步不阻塞。
      {
        const enIdx = snapAt.sides[1 - (typeof snapAt.home_side_idx === 'number' ? snapAt.home_side_idx : 0)]?.current_idx ?? 0;
        const enName =
          snapAt.sides[1 - (typeof snapAt.home_side_idx === 'number' ? snapAt.home_side_idx : 0)]?.pets?.[enIdx]?.name ?? '';
        if (enName && enName !== skillUsagePetName && readAdvisorMode() !== 'local') {
          skillUsagePetName = enName;
          skillUsageForActive = null;
          void ensureSkillUsage(enName).then((r) => {
            // 名字在等待期间又变了 / 已切到纯本地档 → 丢弃（防慢回包覆盖新对手 / 本地档上传）。
            if (skillUsagePetName !== enName || readAdvisorMode() === 'local') return;
            skillUsageForActive = r.snapshot;
            // ADR-452 S3：使用率先验作为 L 层静态输入上报（只填空；observed 优先）。
            if (r.snapshot?.sufficient) {
              const cluster = getTruthActiveInfo('enemy')?.cluster ?? 0;
              postSkillPrior(
                enName,
                cluster,
                r.snapshot.entries.map((e) => e.skill_name),
              );
            }
            if (r.snapshot) pushCurrent();
          });
        }
      }
      // B5：敌方动作价值（E4）与建议同拍刷新；失败保持 null（右列降级，不冒充）。
      // ADR-459 D5：引擎已停发 ⇒ 不跑 E4 且清空派生展示（旧实现停发仍显示上一拍敌方列）。
      if (next.state === 'unavailable') {
        enemyActionValuesData = null;
      } else {
        try {
          const e4StartedAt = mirrorNowMs();
          enemyActionValuesData = battleEnemyActionValues();
          logEnemyActionValues(enemyActionValuesData, e4StartedAt);
        } catch {
          enemyActionValuesData = null;
          skillUsageForActive = null;
          skillUsagePetName = '';
        }
      }
      // 2026-10-14「item3 做完整」诚实口径：session_advice()=null（引擎无活动会话/
      // 已判定终局——实机 2026-10-14 根因：镜像局阵亡串侧注入致命格双杀、引擎判终局，
      // 军师随之停摆）≠「三规则未触发」。旧实现把两种态都伪装成后者 + 胜率 0%（误导）。
      if (next.state === 'unavailable') {
        // ADR-263：引擎侧「技能面未校准」停发——保留引擎文案（点名出战宠 + 原因），
        // **不得**改写成「无活动会话」，也**不得**落到下方本地启发式兜底。
        next = {
          ...next,
          summary:
            next.unavailableReason === 'skill_face_uncalibrated'
              ? next.summary
                || '技能面未校准：引擎尚未确认我方出战宠的携带技能（协议/带入/视觉面未落地），军师已停发——不推荐未携带技能'
              : next.unavailableReason === 'engine_desync'
                // ADR-459 D3：**本决策点**停发（收束点继续对账，连续回容忍带即恢复）；
                // 错过的回合效果仍缺失，**不得**回落本地启发式把错位包装成可信。
                ? next.summary
                  || '引擎与协议回合失同步，本决策点军师停发——收束点继续对账，恢复后自动续算'
                : next.unavailableReason === 'state_incomplete'
                  // ADR-459 D3：坐标可对但决策依赖字段缺失（冷却/蓄力等）——不补齐不推荐。
                  ? next.summary
                    || '本决策点状态不完整（缺少重锚字段），军师已停发——不补齐不推荐'
                  : snapAt.finished
                    ? '引擎自判对局结束（结算数据未到，暂不作数）——建议随引擎会话恢复'
                    : '军师暂不可用：引擎无活动会话（播种未就绪）——动作价值/胜率随引擎会话恢复',
        };
      } else if (!next.summary) {
        next = { ...next, summary: '局面正常，无紧急威胁标注' };
      }
    } catch {
      engineAdviceOk = false;
      const fallbackSide = lastSnapshot
        ? lastSnapshot.sides[
            typeof lastSnapshot.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0
          ] ?? null
        : null;
      // ADR-263：引擎异常也不得从推测面出建议——技能面 assumed 时禁止本地兜底
      // （兜底按 currentPet.skills 挑最高威力技，等于绕过引擎硬闸推荐未携带技）。
      const fallbackPet = fallbackSide?.pets?.[fallbackSide.current_idx];
      const faceAssumed = fallbackPet?.skill_face_source === 'assumed';
      next = {
        ...emptyAdvice(),
        unavailableReason: faceAssumed ? 'skill_face_uncalibrated' : null,
        summary: faceAssumed
          ? '技能面未校准：引擎尚未确认我方出战宠的携带技能（协议/带入/视觉面未落地），军师已停发——不推荐未携带技能'
          : renderI18nText(localFallbackAdvice(activePet(fallbackSide), switchOptions(fallbackSide))),
      };
    }
    // ADR-460 D4：饱和 / 平局 / 样本是否充分的判定已下沉 Rust（advisor_presentation.rs），TS 只映射；2026-11-01「饱和即整表清空」与 F-139「平局优先非换人」两段自判在此删除。
    // ★ ADR-450 D6：引擎/建议同拍审计。用途 = 下一局直接判「pending 有没有建 /
    // legal 是否只剩换人 / advice 为何空 / 与 legal 交集多少」，不再靠截图猜。
    // 失败静默（取证不得阻断建议）。
    try {
      const auditHome = typeof snapAt.home_side_idx === 'number' ? snapAt.home_side_idx : 0;
      const legalNow = battleLegalActionsEnvelope(auditHome);
      const brief = (idx: number): string => {
        const side = snapAt.sides[idx];
        const cur = side?.pets?.[side.current_idx];
        return `cur=${side?.current_idx ?? '-'}:${cur?.name ? cur.name : '-'}${cur?.fainted ? '(死)' : ''}`;
      };
      const pend = snapAt.pending as unknown as
        | { type?: string; side_idx?: number; source?: string; waiting?: boolean; alive?: number[] }
        | null
        | undefined;
      const legalLabels = legalNow.actions.map((a) => a.label);
      const adviceLabels = next.actionValues.map((v) => v.name);
      const inter = adviceLabels.filter((l) => legalLabels.includes(l)).length;
      // issue #187：审计口径与显示闸（adviceGuarded）同语义——「同一决策点」按身份层判，
      // 全指纹只作参考值并排打印（revFp= 建议载荷的全指纹，供修订层漂移取证）。
      const legalIdentityNow = legalNow.identity_fingerprint ?? legalNow.state_fingerprint ?? null;
      const comparable =
        legalNow.turn != null &&
        legalIdentityNow != null &&
        next.decisionTurn != null &&
        next.decisionIdentityFingerprint != null;
      const mismatch =
        comparable &&
        (next.decisionTurn !== legalNow.turn ||
          next.decisionIdentityFingerprint !== legalIdentityNow);
      // 与 adviceGuarded 的 bestIllegal 同口径（主键优先、展示名兜底）——审计孪生里的
      // 闸因复算，保证 gate= 行与真实停发判定一致。
      const legalIdsNow = new Set(legalNow.actions.map((a) => a.action_id));
      const bestHereIllegal =
        !mismatch &&
        comparable &&
        next.state === 'ok' &&
        next.bestAction != null &&
        next.bestAction !== '' &&
        !legalIdsNow.has(next.bestActionId ?? ' ') &&
        (next.bestActionId != null || !legalLabels.includes(next.bestAction));
      diagLog(
        'engine-audit',
        `turn=${snapAt.turn ?? '-'} fp=${legalNow.state_fingerprint ?? '-'} legalTurn=${legalNow.turn ?? '-'}` +
          ` my[${brief(auditHome)}] en[${brief(1 - auditHome)}]` +
          ` pending=${pend ? `${pend.type ?? '?'}@side${pend.side_idx ?? '-'} src=${pend.source ?? '-'} wait=${pend.waiting ?? '-'} alive=${pend.alive?.length ?? 0}` : '-'}` +
          ` legal=${legalNow.actions.length}:[${legalLabels.slice(0, 10).join('/')}]`,
      );
      diagLog(
        'advice-audit',
        `state=${next.state} reason=${next.unavailableReason ?? '-'} missing=${next.unavailableMissingFields.join(',') || '-'} best=${next.bestAction || '-'}` +
          ` acts=${adviceLabels.length} inter=${inter}/${adviceLabels.length}` +
          ` decTurn=${next.decisionTurn ?? '-'} decIdFp=${next.decisionIdentityFingerprint ?? '-'} revFp=${next.decisionFingerprint ?? '-'}` +
          ` legalTurn=${legalNow.turn ?? '-'} legalIdFp=${legalIdentityNow ?? '-'} legalFp=${legalNow.state_fingerprint ?? '-'}` +
          ` stale=${!comparable ? 'unknown' : mismatch ? 'mismatch' : 'ok'}` +
          // 定向复验 [low]：显示闸停发原因在此行机读留痕（adviceGuarded 的 mismatch /
          // best_action_illegal / unknown 三态；ok = 不停发）——出问题可从本行直接回溯闸因。
          ` gate=${!comparable ? 'unknown' : mismatch ? 'mismatch' : bestHereIllegal ? 'best_action_illegal' : 'ok'}` +
          // ADR-513 P1：openedAtMs 是 tracker 的墙钟（Date.now）；sinceOpenMs 必须同钟，
          // 旧实现混用 mirrorNowMs()（performance.now）⇒ 恒负钳 0，延迟读数全失真。
          ` seq=${decisionEventSeq} sinceOpenMs=${decisionPoint ? Math.max(0, Math.round(Date.now() - decisionPoint.openedAtMs)) : '-'} searchMs=${searchMs ?? '-'} sims=${sims ?? '-'} suff=${next.sufficiency ?? '-'} ready=${next.recommendationReady ? 1 : 0} status=${next.searchStatus} bestQ=${bestQ != null ? bestQ.toFixed(3) : '-'} bestVisits=${bestVisits ?? '-'}`,
      );
    } catch {
      /* 审计失败不阻断建议 */
    }
    // 2026-12-23 命中素材批：seq 与浮窗 DTO（adviceFinal 装配）同源打点——predict 行的
    // join 键 (session, seq, turn) 由此锚定（mapSessionAdviceJson 不产 seq）。
    next = { ...next, decisionSeq: decisionEventSeq };
    adviceData = next;
    // 2026-12-23 命中素材批：建议到达即登记敌方预测（predict 行；同决策点去重）。
    // 同时缓存本决策点的敌方合法动作集（actual 行归一兜底：回合收束时引擎可能已推进）。
    try {
      const homeIdx = typeof snapAt.home_side_idx === 'number' ? snapAt.home_side_idx : 0;
      const env = battleLegalActionsEnvelope(1 - homeIdx);
      if (env.actions.length > 0) {
        enemyLegalAtAdvice = env.actions.map((a) => ({ action_id: a.action_id, label: a.label }));
      }
    } catch {
      /* 观测旁路：失败不阻断 */
    }
    noteAdvicePredictions(next);
    bestPlayText = next.bestAction || next.summary;
    // L-8 验收观测（2026-09-21）：军师每回合计算落一行日志——此前成功路径零日志，
    // 实机无法区分「军师没算」与「算了没显示」（assistant.log 经 assistant_diag_log 落盘）。
    diagLog(
      'advisor',
      `军师回合建议已产出：engine=${engineAdviceOk ? 'wasm' : '本地兜底'} turn=${lastSnapshot?.turn ?? '-'} summary=${String(next.summary ?? '').slice(0, 60)}｜best=${next.bestAction || '-'} alts=[${next.alternatives.slice(0, 3).map((a) => `${a.name}@${a.winRate == null ? '—' : (a.winRate * 100).toFixed(0) + '%'}`).join('/')}] 动作数=${next.actionValues.length}`,
    );
    // ADR-048 F-5：建议送达即埋点（核心动作 C，北极星口径）。
    // 落此处而非浮窗渲染回调——渲染会随重组／事件重放重复触发，这里是「一轮建议真正产出」的单点。
    // **降级路径不计入 advice_shown**：本地兜底建议不是引擎交付的价值，计入会把核心动作指标算高；
    // 它改为记 `feature_error`（L3），既保住指标口径又不掩盖「引擎建议失败」这一事实。
    if (engineAdviceOk) {
      // 不带 `grade`：桌面端**没有军师档位概念**（该选择器为 Android 独有，见
      // FloatingBattleEngineManager.VALID_ADVISOR_GRADES），故此属性在 Windows 缺席。
      // 属性按平台可缺省是刻意设计（字典的 properties 非必填），看板按 platform 分组解读。
      trackEvent(TrackEvents.ASSISTANT_ADVICE_SHOWN);
    } else {
      trackEvent(TrackEvents.FEATURE_ERROR, {
        feature: 'assistant_advice',
        error_kind: 'parse',
        severity: 'warning',
      });
    }
    pushCurrent();
    // ADR-460 D1：计算期间新到的计算请求 ⇒ 立即按当前引擎状态补算（经新的 setTimeout，不增栈深）。
    if (adviceRecomputeQueued) {
      adviceRecomputeQueued = false;
      computeAdvice();
    }
  }, 30);
}

// ── userAction 分发（悬浮窗 → 镜像，7A-2；对齐参考端 handleUserAction）──

/** 按技能索引解析技能名（side='enemy' 查敌侧；越界返回 null）。 */
function skillNameAt(side: 'my' | 'enemy', skillIndex: number): string | null {
  if (!lastSnapshot) return null;
  const homeIdx = typeof lastSnapshot.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
  const sideView = side === 'enemy' ? lastSnapshot.sides[1 - homeIdx] : lastSnapshot.sides[homeIdx];
  const pet = activePet(sideView ?? null);
  const sk = pet?.skills[skillIndex];
  return sk ? sk.name : null;
}

/**
 * 报错快照上传前的隐私掩码（2026-10-18）：只掩码**可识别人账号**类键，
 * 展示名/精灵名/技能名保留（否则管理端无法定位「名字错在哪」）。
 * 本地文件仍保留完整内容（用户本机）；上传副本走本函数。
 */
const REPORT_SECRET_KEYS = /^(playerId|player_id|uin|roleId|role_id|accountId|account_id|qq|token|secret|password|authorization)$/i;
/**
 * ADR-474 D8：敌方动作列一行留痕（纯诊断）——列里有哪些动作及估值、引擎合法集里有哪些
 * 没进列（被裁剪的集合；裁剪原因引擎暂未透出）。
 * 只在「谁在列 / 谁没进列 / 来源」变化时打：估值每拍都在微变，去重签名不含估值，否则等于不去重。
 */
function logEnemyActionValues(data: EnemyActionValues | null, startedAtMs: number): void {
  if (!data) return;
  const rows = data.enemy_actions ?? [];
  // 敌方合法集取不到时如实写「未知」，不与「合法动作全在列」混成同一个符号。
  let legalIds: string[] | null = null;
  try {
    const homeIdx = typeof lastSnapshot?.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
    legalIds = battleLegalActionsEnvelope(1 - homeIdx).actions.map((a) => a.action_id);
  } catch {
    /* 取不到敌方合法集时不猜 */
  }
  const listed = new Set(rows.map((r) => r.action_id));
  const notListedIds = legalIds ? legalIds.filter((id) => !listed.has(id)) : null;
  const notListed =
    notListedIds == null ? '未知（取不到敌方合法集）' : notListedIds.length > 0 ? notListedIds.join('/') : '无';
  const sig = `${data.source}|${rows.map((r) => r.action_id).join(',')}|${notListed}`;
  if (sig === lastEnemyActionLogSig) return;
  lastEnemyActionLogSig = sig;
  diagLog(
    'advice-audit',
    `[e4·敌方列] source=${data.source} build=${data.build_ms ?? '-'}ms（墙钟${Math.max(0, Math.round(mirrorNowMs() - startedAtMs))}ms）` +
      ` 行=[${rows.map((r) => `${r.action_id}:${r.label}=${(r.my_win_rate * 100).toFixed(0)}%`).join(' | ')}]` +
      ` 未入列(合法但不在列)=${notListed}`,
  );
}

/**
 * 军师搜索诊断（2026-11-06）：把 MCTS 迭代数与各动作访问数打进助手日志。
 *
 * 为什么需要：军师"建议无法理解"的现场证据只有这一个——
 * ①`simulations` < 合法动作数 ⇒ 根层还有动作没被评估过，动作价值表不完整，
 *   此时 best 只是"被评估过的那几个里最好的"（DBT-ML-014）；
 * ②`action_visits` 里没有技能键 ⇒ 技能子节点根本没进树（旧 LIFO 展开序偏置）；
 * ③两个都健康 ⇒ 问题在价值函数/标签，不在搜索结构。
 *
 * 只落日志，不进 DTO（浮窗渲染不需要它）。解析失败静默——诊断不得干扰主流程。
 */
function logAdviceSearchStats(raw: string | null | undefined): void {
  if (!raw || typeof raw !== 'string') return;
  try {
    const j = JSON.parse(raw) as {
      my_recommendation?: {
        simulations?: number | null;
        action_id?: string;
        action_visits?: Record<string, number> | null;
        action_win_rates?: Record<string, number> | null;
      };
    };
    const rec = j.my_recommendation;
    if (!rec) return; // 停发载荷（skill_face_uncalibrated 等）无搜索数据
    const visits = rec.action_visits ?? {};
    const rates = rec.action_win_rates ?? {};
    const n = Object.keys(visits).length;
    const top = Object.entries(visits)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([k, v]) => `${k}=${v}/Q${(rates[k] ?? 0).toFixed(2)}`)
      .join(' ');
    const sims = rec.simulations;
    const starved = typeof sims === 'number' && n > 0 && sims < n;
    diagLog(
      'advisor',
      `[搜索] sims=${sims ?? '未透出'} 动作数=${n} best=${rec.action_id ?? '-'}` +
        `${starved ? ' ⚠️迭代数<动作数（价值表不完整）' : ''}｜${top}`,
    );
  } catch {
    /* 诊断失败不影响主流程 */
  }
}

function redactReportValue(value: unknown, key = ''): unknown {
  if (REPORT_SECRET_KEYS.test(key) && (typeof value === 'string' || typeof value === 'number')) {
    return '***';
  }
  if (Array.isArray(value)) return value.map((v) => redactReportValue(v));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactReportValue(v, k);
    }
    return out;
  }
  return value;
}

/**
 * 日志文本脱敏（2026-10-21）：报错快照自动带日志尾，日志里可能有令牌/身份键。
 *
 * 结构化字段走 `redactReportValue`（按键名）；日志是自由文本，只能用模式兜底：
 * Bearer/JWT、`token=...`/`password=...`、`playerId=...`/`uin=...` 等。展示名/精灵名/
 * 技能名保留（管理端要定位“名字错在哪”）；不保证覆盖所有格式，敏感度高的值不上日志。
 */
function sanitizeLogText(text: string): string {
  return text
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{10,}/gi, '$1***')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '***JWT***')
    .replace(
      /\b(access_token|refresh_token|token|password|passwd|secret|api_key|authorization)=([^&\s"']+)/gi,
      '$1=***',
    )
    .replace(
      /\b(playerId|player_id|uin|roleId|role_id|accountId|account_id|f13|qq)=([0-9]{4,})/gi,
      '$1=***',
    )
    .replace(
      /"(playerId|player_id|uin|roleId|role_id|accountId|account_id|f13|qq)"\s*:\s*"?-?[0-9]{4,}"?/g,
      '"$1":***',
    );
}

/**
 * 处理浮窗引擎的用户最终确认动作（W38 消费端）。
 *
 * 无会话快照（如扫描页静态镜像）时状态变更类动作安全丢弃。
 */
/**
 * 受击方（attacker 的对侧）当前出战精灵的候选防御技（E1 after_defense 入参）。
 *
 * 取数：`overlay_defense_candidates.json`（形态学习面 ∩ 防御技，PVP 携带率序）
 * 按受击方名字/形态匹配，截前 3 条。引擎侧只用 `name + reduction`（减伤走引擎
 * 真实乘区通道），所以这里不做任何乘算。
 */
async function defenseCandidatesForDefender(
  attackerSide: number,
): Promise<Array<{ name: string; reduction: number }>> {
  if (!lastSnapshot) return [];
  const home = typeof lastSnapshot.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
  const mySide = lastSnapshot.sides[home] ?? null;
  const enemySide = lastSnapshot.sides[1 - home] ?? null;
  const defender = attackerSide === 0 ? enemySide : mySide;
  if (!defender) return [];
  const pet = defender.pets[defender.current_idx];
  if (!pet?.name) return [];
  const data = await loadDefenseCandidates();
  // BattlePetView 无 form_name 字段（协议形态名在 roster.form / 名单层），按名字兜底匹配。
  return defenseCandidatesFor(data, pet.name, null)
    .slice(0, 3)
    .map((c) => ({ name: c.name, reduction: c.reduction }));
}

/**
 * ADR-095 / ADR-460 D5.4+D6：主窗深度意见校验（手动浮窗与 auto 第二意见共用单点）。
 *
 * [notifyVerdict] = true（手动）：既有行为不变——回推 `EV_OVERLAY_DEEP_VERDICT` 给浮窗、
 * 落 `assistant_preferences.jsonl`、上报服务端；false（auto 第二意见）：只返回校验结果
 * （偏好对 `llm_pick` 用），不回推裁定文案、不写既有偏好双轨——避免 auto 静默改变
 * DPO 样本口径。
 * 返回 null = 无输出 / wasm 不可用 / 校验抛错（调用方按 llm_pick=null 处理）。
 */
export interface DeepDecisionVerdict {
  status: string;
  action: string | null;
  llmPick: string | null;
  record: Record<string, unknown>;
}

export function runDeepDecisionValidate(
  rawOutput: string,
  enginePick: string | null,
  notifyVerdict = true,
  expectedPoint?: { turn: number | null; fingerprint: string | null },
): DeepDecisionVerdict | null {
  if (!rawOutput) return null;
  try {
    let verdict = deepDecisionValidate(rawOutput, enginePick, 'seed_default');
    if (!verdict) return null;
    // ADR-459 P1-1：LLM 输出必须属于当前决策点；deep_decision_validate 本身只拿
    // 「当前会话合法集」校验 action_id，若旧回合的输出恰好仍合法会被误采纳。
    if (expectedPoint && (expectedPoint.turn != null || expectedPoint.fingerprint != null)) {
      const env = battleLegalActionsEnvelope(0);
      const currentFp = env.identity_fingerprint ?? env.state_fingerprint ?? null;
      if (decisionPointCoordinatesMismatch(expectedPoint, { turn: env.turn, fingerprint: currentFp })) {
        const fallback = deepDecisionValidate('', enginePick, 'seed_default');
        if (fallback) {
          const record = (fallback.record ?? {}) as Record<string, unknown>;
          record.fallback_reason = '决策点坐标不一致（LLM 输出属于旧决策点）';
          verdict = { ...fallback, status: 'fallback', record };
        } else {
          verdict = {
            ...verdict,
            status: 'fallback',
            final_action: null,
            record: { fallback_reason: '决策点坐标不一致（LLM 输出属于旧决策点）' },
          };
        }
        diagLog(
          'panel',
          `[深度档·校验] 决策点已变化，拒绝旧输出（expected ${expectedPoint.turn ?? '-'}/${expectedPoint.fingerprint ?? '-'} current ${env.turn ?? '-'}/${currentFp ?? '-'}）`,
        );
      }
    }
    const actionName = verdict.final_action ?? null;
    const record = (verdict.record ?? {}) as Record<string, unknown>;
    const llmPick =
      typeof record.llm_pick === 'string' && record.llm_pick ? record.llm_pick : null;
    if (notifyVerdict) {
      void tauriEmit(EV_OVERLAY_DEEP_VERDICT, {
        status: verdict.status,
        action: actionName ?? '?',
      }).catch(() => {});
      // 本地 JSONL 落盘（离线兜底；失败静默——旁路数据 F9）。
      void tauriInvoke('assistant_log_preference', {
        recordJson: JSON.stringify(record),
      }).catch(() => {});
      // 服务端上报（跨端汇总；未登录/失败静默）。
      void import('@web/api/aiAssistant')
        .then(({ reportAdvisorPreference }) =>
          reportAdvisorPreference(
            record as unknown as Parameters<typeof reportAdvisorPreference>[0],
            'floating_window',
          ),
        )
        .catch(() => {});
    }
    diagLog(
      'panel',
      `[深度档·校验] ${verdict.status} → ${actionName ?? '?'}${
        notifyVerdict ? '（偏好已落双轨）' : '（auto 第二意见，不回推）'
      }`,
    );
    return { status: verdict.status, action: actionName, llmPick, record };
  } catch (e) {
    diagLog('panel', `[深度档·校验] 主窗执行失败：${String(e)}`);
    return null;
  }
}

export function handleOverlayUserAction(payload: string): void {
  let action: Record<string, unknown>;
  try {
    action = JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return;
  }
  const name = typeof action.action === 'string' ? action.action : '';
  const numOf = (k: string): number | null =>
    typeof action[k] === 'number' ? (action[k] as number) : null;
  switch (name) {
    case 'diagDump': {
      // F-69：一键全量状态dump（用户看到面板不对时按🔍按钮触发，写入日志）。
      // F-78：请求制——浮窗不再自带 dump（本地实例回合机无 wasm 恒死、无诊断价值），
      // 无 dump 字段 ⇒ 主窗 dump 自己的权威状态（决策单源执行结果全在此）。
      const dump = typeof action.dump === 'string' ? action.dump : '';
      if (dump) {
        diagLog('panel', `[全量dump] ${dump}`);
      } else {
        diagLog('panel', `[全量dump·主窗] ${dumpAllState()}`);
      }
      break;
    }
    case 'reportIssue': {
      // 2026-10-18 用户口径：浮窗🐞报错按钮——把「浮窗实际显示态」交主窗，主窗补
      // 协议真值 + 引擎快照 + 全部槽位推算，落文件（可离线逐字段对「应显 vs 实显」），
      // 同时**上传服务器**（管理端 feedback 列表按 type=assistant_report 查看）。
      // 2026-10-18 Beta：报错必须带 battle_ledger 的 ledger_id，并把本局账本导出到
      // Downloads/LoyShowdown/ledger_exports/<id>/（NDJSON + raw + manifest），
      // 这样用户一条反馈就能对应到可回放的 A 级数据。
      // 2026-11-10（报错 62/63 复盘）：同一局同一回合 0.7s 内连点两次会落两条几乎
      // 相同的报告（管理端无处合并）。此处按「局+回合」做 10s 防抖：第二次直接丢弃，
      // 只在日志留痕（同一份证据不需要取两遍）。
      const reportTurn = typeof (action.view as { turn?: unknown } | null)?.turn === 'number'
        ? ((action.view as { turn: number }).turn)
        : -1;
      const nowMs = Date.now();
      if (lastReportAtMs > 0 && nowMs - lastReportAtMs < 10_000) {
        diagLog('panel', `[报错快照] 忽略重复点击（距上次 ${nowMs - lastReportAtMs}ms < 10s，R${reportTurn}）`);
        return;
      }
      lastReportAtMs = nowMs;
      const view = action.view ?? null;
      const settingsSnapshot = collectReportSettings();
      void (async () => {
        void showBriefNote('报错证据包上传中…').catch(() => {});
        // ADR-172：报错时强制刷新当前回合的五段证据（面板字段可能刚变化）。
        try {
          captureSessionTracePoint(undefined, undefined, true);
        } catch {
          /* 轨迹采集失败不阻断报错 */
        }
        let ledgerInfo: Record<string, unknown> | null = null;
        let ledgerExportPath: string | null = null;
        let visionAudit: unknown = null;
        try {
          const raw = await tauriInvoke<string>('battle_ledger_info');
          ledgerInfo = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
        } catch (e) {
          diagLog('panel', `[账本] 状态读取失败（不影响反馈）：${String(e)}`);
        }
        try {
          const raw = await tauriInvoke<string>('battle_ledger_vision_audit');
          visionAudit = raw ? JSON.parse(raw) : null;
        } catch (e) {
          diagLog('panel', `[账本] 视觉证据审计失败（不影响反馈）：${String(e)}`);
        }
        const ledgerId = typeof ledgerInfo?.ledgerId === 'string' ? ledgerInfo.ledgerId : '';
        let ledgerUpload: LedgerUploadResult | null = null;
        let ledgerUploadError: string | null = null;
        try {
          const ledgerIdForExport = ledgerId || null;
          ledgerExportPath = await tauriInvoke<string>('battle_ledger_export', {
            ledgerId: ledgerIdForExport,
          });
          diagLog('panel', `[账本] 已导出本局：${ledgerExportPath}`);
          // 2026-12-25 报错证据包（P0）：raw 默认包含（落账前已令牌 leaf 遮蔽）、同 zip 附
          // 本局日志窗口（8MB 脱敏）+ 设置/上下文快照；await 结果并结构化写回
          // feedback env_info.evidence（不再 fire-and-forget，失败也留痕）。
          const uploadPromise = uploadLedger(ledgerIdForExport, 'report', true, true, {
            extrasJson: buildEvidenceContextJson(ledgerIdForExport, 'report'),
            includeLogWindow: true,
            // ADR-551 P2：未登录/无网关/网络失败 ⇒ 证据包落本地待传队列，下次结算自动补传。
            queueOnFailure: true,
          });
          ledgerUpload = await Promise.race([
            uploadPromise,
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 60_000)),
          ]);
          if (!ledgerUpload) ledgerUploadError = 'upload_timeout_or_unavailable';
          else {
            diagLog(
              'panel',
              `[报错证据] 账本 zip ${
                ledgerUpload.queued ? '已入本地待传队列(稍后补传)' : ledgerUpload.skipped ? '已上传(跳过)' : '上传完成'
              } ` +
                `raw=${ledgerUpload.includeRaw === true}${ledgerUpload.rawOmitted ? `(降级:${ledgerUpload.rawOmitted})` : ''} ` +
                `sha=${(ledgerUpload.sha256 ?? '').slice(0, 12)} size=${Math.round((ledgerUpload.size ?? 0) / 1024)}KB`,
            );
          }
        } catch (e) {
          ledgerUploadError = String(e);
          diagLog('panel', `[账本] 导出/上传失败（可能本局尚未捕获）：${String(e)}`);
        }
        // ADR-172：版本戳是聚类前提（不同构建的报错不能混在一起判断）。
        const revOf = (k: string): string | undefined =>
          typeof ledgerInfo?.[k] === 'string' ? (ledgerInfo[k] as string) : undefined;
        setSessionTraceMeta({
          appVersion: DESKTOP_APP_VERSION,
          ...(revOf('engineRev') ? { engineRev: revOf('engineRev')! } : {}),
          ...(revOf('dataRev') ? { dataRev: revOf('dataRev')! } : {}),
          ...(revOf('parserRev') ? { parserRev: revOf('parserRev')! } : {}),
        });
        const sessionTrace = getSessionTrace();
        // 2026-10-21：日志尾 + 全量协议状态 + 引擎槽表/纪元。目标 = 一条报错即可定位，
        // 不再要求用户手动找 assistant.log（日志可能有 100MB，且用户找不到路径）。
        let logTail: Record<string, unknown> | null = null;
        try {
          const raw = await tauriInvoke<string>('assistant_log_tail', {
            maxBytes: 512 * 1024,
          });
          const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
          if (parsed && typeof parsed.text === 'string') {
            logTail = {
              path: parsed.path,
              bytes: parsed.bytes,
              truncated: parsed.truncated === true,
              // 2026-11-10（报错 61）：日志尾可能取到「几天前就不再写入的旧文件」——
              // 透传新鲜度，管理端一眼识别「这份日志不是当次局」（本地也留一行告警）。
              ageSec: parsed.ageSec,
              stale: parsed.stale === true,
              text: sanitizeLogText(parsed.text),
            };
            if (parsed.stale === true) {
              diagLog(
                'panel',
                `[报错快照] 日志尾已 ${String(parsed.ageSec ?? '?')}s 未更新（${String(parsed.path ?? '')}）——本局日志可能未落在该文件`,
              );
            }
          }
        } catch (e) {
          diagLog('panel', `[报错快照] 日志尾读取失败（不阻断）：${String(e)}`);
        }
        let stateDump: unknown = null;
        try {
          stateDump = JSON.parse(dumpAllState());
        } catch {
          /* dump 失败不阻断快照上传 */
        }
        const engineDiagnostics = (() => {
          try {
            return {
              slotMap: getEngineSlotMap(),
              battleEpoch: getProtocolBattleEpoch(),
              enemyLineupHiddenAtStart: isEnemyLineupHiddenAtStart(),
              myDynamicSkills: getProtocolActiveDynamicSkills('my'),
              enemyDynamicSkills: getProtocolActiveDynamicSkills('enemy'),
              creatures: getProtocolBattleCreatures(),
            };
          } catch (e) {
            return { error: String(e) };
          }
        })();
        const environment = {
          targetProcess: getTargetProcessName(),
          dpr: typeof window !== 'undefined' ? window.devicePixelRatio : 0,
          screen:
            typeof window !== 'undefined'
              ? `${window.screen.width}x${window.screen.height}`
              : '',
          inner:
            typeof window !== 'undefined'
              ? `${window.innerWidth}x${window.innerHeight}`
              : '',
          sampleContribution: isSampleContributionEnabled(),
          samplePush: isSamplePushEnabled(),
          userAgent:
            typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 200) : '',
        };
        const bundle = {
          capturedAt: new Date().toISOString(),
          source: 'overlay-report-button',
          privacy: 'playerId/uin/roleId/accountId 类键与日志文本中的令牌/身份键已掩码（展示名保留）',
          build: {
            appVersion: DESKTOP_APP_VERSION,
            engineRev: revOf('engineRev') ?? null,
            dataRev: revOf('dataRev') ?? null,
            parserRev: revOf('parserRev') ?? null,
            traceSchema: sessionTrace.schema,
          },
          ledger: ledgerInfo,
          ledgerExportPath,
          visionAudit,
          overlayView: view,
          protocolTruth: getProtocolTruth(),
          engineSnapshot: lastSnapshot,
          // 2026-10-21：协议全量状态（名单/白名单/确认名单/修正/近 3 回合/死讯/段基），
          // 用于判断“出战名/动作归属与名单不一致”发生在哪一层。
          stateDump,
          engineDiagnostics,
          environment,
          // 2026-12-25 反馈闭环 P0：现场设置快照（视觉采集/军师档位/上传开关/隐私版本等）
          settings: settingsSnapshot,
          logTail,
          // 2026-12-25 反馈闭环 P0：证据包结果与结构化 ledger 关联（管理端不再靠摘要文本解析）。
          evidence: {
            schema: 'feedback_evidence/v1',
            ledgerId: ledgerId || null,
            ledgerUploaded: ledgerUpload?.ok === true,
            includeRaw: ledgerUpload?.includeRaw === true,
            rawOmitted: ledgerUpload?.rawOmitted ?? null,
            extrasOmitted: ledgerUpload?.extrasOmitted === true,
            sha256: ledgerUpload?.sha256 ?? null,
            size: ledgerUpload?.size ?? null,
            files: ledgerUpload?.files ?? null,
            extras: ledgerUpload?.extras ?? [],
            skipped: ledgerUpload?.skipped === true,
            // ADR-551 P2：未上传但已落本地待传队列（稍后自动补传；服务端会再出现该 ledgerId）
            queued: ledgerUpload?.queued === true,
            ...(ledgerUploadError
              ? { error: ledgerUploadError }
              : ledgerUpload
                ? {}
                : { error: 'ledger_upload_unavailable' }),
          },
          beliefsBySlot: enemyBeliefsBySlot(),
          advice: adviceData,
          fieldState: (() => {
            try {
              const raw = battleReadFieldState();
              return raw ? JSON.parse(raw) : null;
            } catch {
              return null;
            }
          })(),
          // ADR-172：最近 5 回合五段证据（动作/状态/机制/伤害/面板）。这是「按阶段归因」
          // 的核心载荷；只传点击瞬间快照无法定位过去回合的根因。
          sessionTrace,
          // ADR-171（2026-10-20）：机制覆盖台账——本局「协议看到、引擎没实现」的效果 id
          // 逐条随快照上传（id/base/名称/侧/层数/宠物/首末见），机制缺口自动汇总。
          mechanismCoverage: {
            unmappedEffects: getUnmappedEffectsReport(),
          },
        };
        const payload = JSON.stringify(bundle);
        try {
          const path = await tauriInvoke<string>('assistant_report_issue', { payloadJson: payload });
          diagLog('panel', `[报错快照] 已写出：${path}（${payload.length} 字节）`);
        } catch (e) {
          diagLog('panel', `[报错快照] 写文件失败（${String(e)}）——转内联日志`);
          diagLog('panel', `[报错快照·内联] ${payload}`);
        }
        // 服务器上传（隐私：playerId/uin 等键掩码；失败不阻断本地留档）。
        const v = (view ?? {}) as Record<string, unknown>;
        const enemy = (v.enemy ?? {}) as Record<string, unknown>;
        const belief = (enemy.belief ?? null) as Record<string, unknown> | null;
        const proto = (v.protocol ?? {}) as Record<string, unknown>;
        const acts = Array.isArray(proto.roundActions)
          ? (proto.roundActions as Array<{ text?: string }>)
          : [];
        // ADR-401 批A：矛盾观测的乘区证据随摘要上报（管理端首屏即可判「推不出 ≠ 坏了」，
        // 而是存在未建模乘区；比值只作归因，不折算属性解）。
        const multEv = (belief?.multiplierEvidence ?? null) as {
          samples?: number;
          overMedianRatio?: number | null;
          underMedianRatio?: number | null;
        } | null;
        const multText = multEv && Number(multEv.samples ?? 0) > 0
          ? ` 乘区${String(multEv.samples)}条${
              multEv.overMedianRatio != null ? `≈超模型×${Number(multEv.overMedianRatio).toFixed(2)}` : ''
            }${multEv.underMedianRatio != null ? `(低侧×${Number(multEv.underMedianRatio).toFixed(2)})` : ''}`
          : '';
        const beliefText = (belief
          ? belief.hasBelief
            ? `解${String(belief.solutions ?? 0)} 观测${String(belief.applied ?? 0)}·矛盾${String(belief.contradictions ?? 0)}·拒收${String(belief.rejected ?? 0)}`
            : `无有效观测(${String(belief.lastReason ?? '-')})`
          : '无') + multText;
        const gapText = unmappedEffectsSummary();
        const traceText = sessionTraceSummary();
        // 2026-10-28（v1.0.25 报错 `敌=三 推算=无 轨迹5回合/伤害0条` 复盘）：摘要缺「数据通道
        // 是否建立」——一条 0 伤害的报错到底是“功能坏了”还是“本局根本没抓到实测数据”，
        // 首屏无法分辨，只能翻 stateDump。现把 seam 状态前置进摘要（内部诊断用词，非用户文案：
        // CORR-UI-013 只约束 UI 呈现）。
        const seam = (stateDump as { seam?: { status?: unknown; degraded?: unknown } } | null)?.seam;
        const seamStatus = typeof seam?.status === 'string' ? seam.status : '';
        const channelText =
          seamStatus === 'running'
            ? '实测=已建立'
            : seamStatus === 'degraded'
              ? '实测=未建立（需重启游戏客户端登录）'
              : seamStatus === 'idle'
                ? '实测=空闲'
                : '';
        // ADR-172：摘要带轨迹（回合数/伤害数/阶段标记），管理端列表首屏即可判断证据是否完整。
        // 2026-10-21：摘要最前置 appVersion——先判“旧包”，避免拿 1.0.18 的报错追已修问题。
        const evidenceText = ledgerId
          ? ledgerUpload?.ok
            ? ` 证据=${ledgerUpload.rawOmitted ? '账本(raw降级)' : ledgerUpload.includeRaw ? 'raw' : '账本'}${ledgerUpload.skipped ? '(已有)' : '已上传'}`
            : ledgerUpload?.queued
              ? ' 证据=本地待传队列(稍后补传)'
              : ' 证据=账本未上传'
          : '';
        const summary = `v${DESKTOP_APP_VERSION} ${ledgerId ? `[ledger=${ledgerId}] ` : ''}R${String(v.turn ?? '?')} ${String(v.phase ?? '?')} 敌=${String(enemy.activeName ?? '?')}${channelText ? ` ${channelText}` : ''} 推算=${beliefText}${gapText ? ` 机制缺口=${gapText}` : ''}${traceText ? ` ${traceText}` : ''}${evidenceText}｜${acts
          .slice(-8)
          .map((a) => a.text ?? '')
          .filter(Boolean)
          .join(' / ')}`;
        const redacted = redactReportValue(bundle) as Record<string, unknown>;
        try {
          const r = await submitAssistantReport(summary, redacted);
          diagLog('panel', `[报错快照] 已上传服务器 id=${r.id}（管理端反馈列表 type=assistant_report 可查）`);
          // 2026-10-19 用户口径：点击需轻反馈——上传完成推 brief note（按钮即时态 + 最终结果）。
          void showBriefNote(`报错快照已上传（id=${r.id}，管理端可查）`).catch(() => {});
          // 2026-12-24 反馈引导批：登记「本局点过报错」→ 结算时浮窗弹「补充描述」卡片
          // （id 挂回同一条反馈线程；settleBattle 读 pending 决定延迟收场）。
          noteFeedbackReported({ feedbackId: r.id, ledgerId: ledgerId || null });
        } catch (e) {
          diagLog('panel', `[报错快照] 上传失败（${String(e)}）——本地文件/日志已保留`);
          void showBriefNote('报错快照已存本地（上传失败，日志留路径）').catch(() => {});
          // 上传失败也登记（feedbackId=null）：局末仍可补描述 → 提交时回退独立条目。
          noteFeedbackReported({ feedbackId: null, ledgerId: ledgerId || null });
        }
      })();
      break;
    }
    case 'reportIssueNote': {
      // 2026-12-24 反馈引导批：局末「补充描述」卡片回传（tags + note；两者皆空 = 跳过/
      // 战斗卡不可见时不弹卡的自动应答）。主窗负责上传 + 统一 hide 收场（结算时延迟的那步）。
      const noteTags = normalizeFeedbackTags(action.tags);
      const noteText =
        typeof action.note === 'string'
          ? action.note.trim().slice(0, FEEDBACK_NOTE_MAX_CHARS)
          : '';
      const pendingPrompt = consumePendingFeedbackPrompt();
      void (async () => {
        if (noteTags.length > 0 || noteText) {
          const content = buildFeedbackNoteContent(noteTags, noteText);
          let ok = false;
          if (pendingPrompt?.feedbackId != null) {
            try {
              await feedbackApi.reply(pendingPrompt.feedbackId, content, noteTags);
              ok = true;
              diagLog('panel', `[局末补充] 已挂到反馈 #${pendingPrompt.feedbackId}（标签: ${noteTags.join('/')}）`);
            } catch (e) {
              diagLog('panel', `[局末补充] 线程回复失败（${String(e)}）→ 回退独立条目`);
            }
          }
          if (!ok) {
            // 回退：独立 assistant_report 条目（description 前缀 [局末补充][ledger=..] 关联）。
            try {
              const ledgerTag = pendingPrompt?.ledgerId ? `[ledger=${pendingPrompt.ledgerId}] ` : '';
              await submitAssistantReport(`[局末补充] ${ledgerTag}${content}`, {
                tags: noteTags,
                note: noteText,
                ledgerId: pendingPrompt?.ledgerId ?? null,
              });
              ok = true;
              diagLog('panel', '[局末补充] 已按独立条目上传（管理端 type=assistant_report）');
            } catch (e) {
              diagLog('panel', `[局末补充] 独立条目上传失败（${String(e)}）——文字丢弃留痕`);
            }
          }
          void showBriefNote(
            ok ? '反馈已补充，感谢！' : '补充反馈上传失败（可在主窗「反馈」页重新提交）',
          ).catch(() => {});
        } else {
          void showBriefNote('已跳过补充描述').catch(() => {});
        }
        // 统一收场：结算时被延迟的 hide 在这里补上（对齐「结算·立即关门」语义）。
        void hideBattleOverlay().catch(() => {});
      })();
      break;
    }
    case 'setViewMode': {
      // ADR-414 AD-3 ③（2026-11-26）：**面板手动仲裁 UI 已下线**（ADR-221 D2 逃生门 / ADR-268
      // 面板人工锁定同废）——判定改为稳定自动识别（正证粘滞 + 单向升格）。本分派口仅保留
      // 为诊断/应急通道（无常规 UI 调用方），锁定后协议证据不再自动翻转。
      const mode = (action.mode as ViewModeOverrideAction | undefined) ?? 'auto';
      const applied = applyViewModeOverride(mode);
      diagLog('panel', `[ADR-414 诊断口] 手动模式仲裁：${mode} → 生效 ${applied}（${viewModeEvidenceDigest()}）`);
      pushCurrent();
      break;
    }
    case 'uploadLedger': {
      // 2026-10-20 Beta 数据管道：浮窗 ⬆ 一键上传（主窗持 token/网关；Rust 打包 zip）。
      const includeRaw = action.includeRaw === true;
      void (async () => {
        void showBriefNote('账本上传中…').catch(() => {});
        const r = await uploadLedger(null, 'manual_overlay', includeRaw, true);
        if (r?.ok) {
          void showBriefNote(
            `账本已上传（${Math.round((r.size ?? 0) / 1024)}KB，${r.includeRaw ? '含raw' : '不含raw'}）`,
          ).catch(() => {});
        } else {
          void showBriefNote('账本上传失败/未登录（本地导出已保留）').catch(() => {});
        }
      })();
      break;
    }
    case 'manualAttribution': {
      // F-78：浮窗归属点选回传（user-action 事件回路）——主窗真函数生效（自愈表写入 +
      // 动作行补进本回合 + notify 重推），浮窗本地实例不再承接。
      {
        const skillId = numOf('skillId');
        const side2 = action.side === 'my' || action.side === 'enemy' ? action.side : null;
        if (skillId === null || side2 === null) return;
        const ok = setManualAttribution(skillId, side2, '');
        diagLog('panel', `[归属·点选] userAction manualAttribution #${skillId}→${side2} ${ok ? '已生效' : '未入列（去重或已归属）'}`);
      }
      break;
    }
    case 'requestVariants': {
      // ADR-206 D6（B2 遗留）：浮窗无 wasm ⇒ E1 三场景在主窗算，按 reqId 回推。
      const reqId = typeof action.reqId === 'string' ? action.reqId : '';
      const attackerSide = numOf('attackerSide') === 1 ? 1 : 0;
      const skillJson =
        action.skillJson && typeof action.skillJson === 'object'
          ? (action.skillJson as Record<string, unknown>)
          : null;
      if (!reqId || !skillJson) break;
      // ★ 2026-12-02（用户新功能）：点击**防御技能格** ⇒ 看对方攻击技被该防御技减伤后的
      // 伤害范围。方向语义与普通三场景相反：`attackerSide` 此时是**防御方**（点的是哪一侧
      // 的技能格），对方 = 1-attackerSide。减伤走引擎真实通道（E1 after_defense），
      // 前端不做任何乘算（L1-018/L1-019）。
      const defenseSkill =
        action.defenseSkill && typeof action.defenseSkill === 'object'
          ? (action.defenseSkill as { name?: unknown; reduction?: unknown })
          : null;
      const defenseName = typeof defenseSkill?.name === 'string' ? defenseSkill.name : '';
      const defenseReduction =
        typeof defenseSkill?.reduction === 'number' && Number.isFinite(defenseSkill.reduction)
          ? Math.min(1, Math.max(0, defenseSkill.reduction))
          : 0;
      void (async () => {
        let json: string | null = null;
        let reason: string | null = null;
        try {
          // 浮窗只给 name/type/category/energy（无图鉴数据），**真威力必须在主窗补**：
          // 否则 E1 会按 power=0 算出一片 0 伤害（比不显示更误导）。
          const catalog = await loadSkillCatalog();
          if (defenseName) {
            // ── 防御技能场景 ──
            const snapshot = lastSnapshot;
            const home = typeof snapshot?.home_side_idx === 'number' ? snapshot.home_side_idx : 0;
            const defSide = attackerSide;
            const oppSide = defSide === 0 ? 1 : 0;
            const oppStrip: 'my' | 'enemy' = oppSide === home ? 'my' : 'enemy';
            const oppIdx = snapshot?.sides?.[oppSide]?.current_idx ?? -1;
            const boardRaw = oppIdx >= 0 ? battleSkillBoard(oppStrip, oppIdx) : null;
            if (!boardRaw) {
              reason = 'no_board';
              diagLog('overlay', `防御场景不可算：对方（${oppStrip}）无号位板（idx=${oppIdx}）`);
            } else {
              let rows: Array<{ slot?: unknown; skillId?: unknown; name?: unknown }> = [];
              try {
                const parsed = JSON.parse(boardRaw) as {
                  skills?: Array<{ slot?: unknown; skillId?: unknown; name?: unknown }>;
                };
                rows = (parsed.skills ?? [])
                  .slice()
                  .sort((a, b) => Number(a.slot ?? 0) - Number(b.slot ?? 0));
              } catch {
                reason = 'board_parse_error';
              }
              const byId = new Map<number, SkillEntry>();
              const byName = new Map<string, SkillEntry>();
              for (const sk of catalog) {
                byId.set(sk.id, sk);
                byName.set(canonSkillName(sk.name), sk);
              }
              const out: Array<{
                name: string;
                reduction: number;
                damage: number;
                hp_percent: number;
                hp_percent_min: number;
                hp_percent_max: number;
              }> = [];
              if (!reason) {
                for (const row of rows) {
                  const rawId = Number(row.skillId);
                  const byIdHit = Number.isFinite(rawId) && rawId > 0 ? byId.get(rawId) : undefined;
                  const entry =
                    byIdHit ??
                    (typeof row.name === 'string' && row.name
                      ? byName.get(canonSkillName(row.name))
                      : undefined);
                  if (!entry) continue;
                  const category = String(entry.category ?? '');
                  const power = typeof entry.power === 'number' ? entry.power : 0;
                  if ((category !== 'physical' && category !== 'magical') || power <= 0) continue;
                  const detail = battlePreviewSkillVariantsDetailed(
                    oppSide,
                    {
                      name: entry.name,
                      power,
                      type: entry.type ?? 'normal',
                      category,
                      energy_cost: entry.costBase ?? 0,
                    },
                    [{ name: defenseName, reduction: defenseReduction }],
                  );
                  const ad = detail.preview?.after_defense?.[0];
                  if (!detail.preview) {
                    reason = detail.reason ?? 'engine_rejected';
                    break;
                  }
                  if (!ad) continue;
                  out.push({
                    // 行名 = **对方攻击技**（`ad.name` 是防御技名，不是这一行要展示的对象）。
                    name: entry.name,
                    reduction: ad.reduction,
                    damage: ad.damage,
                    hp_percent: ad.hp_percent,
                    hp_percent_min: ad.hp_percent_min,
                    hp_percent_max: ad.hp_percent_max,
                  });
                }
                if (!reason) {
                  // 伤害高的排前面（用户看「最疼的那几招」）；同值维持板行序。
                  out.sort((a, b) => b.hp_percent - a.hp_percent);
                  json = JSON.stringify({
                    ok: true,
                    defense_skill: defenseName,
                    reduction: out[0]?.reduction ?? defenseReduction,
                    rows: out,
                  });
                  diagLog(
                    'overlay',
                    `防御场景（${oppStrip} 打 ${defenseName} −${Math.round(defenseReduction * 100)}%）：${out.length} 条${out.length > 0 ? `，最高 ${out[0].name} ${out[0].hp_percent}%` : ''}`,
                  );
                }
              }
            }
          } else {
            const hit = catalog.find((sk) => sk.name === (skillJson.name as string));
            const resolved = {
              ...skillJson,
              power: typeof skillJson.power === 'number' && skillJson.power > 0
                ? skillJson.power
                : (hit?.power ?? 0),
              type: hit?.type ?? skillJson.type ?? 'normal',
              category: hit?.category ?? skillJson.category ?? 'physical',
              energy_cost: hit?.costBase ?? skillJson.energy_cost ?? 0,
            };
            if (!hit) {
              diagLog('overlay', `E1 三场景：图鉴无此技能「${String(skillJson.name)}」，按传入值演算`);
            }
            // 防御候选 = 受击方（attacker 的对侧）当前出战精灵的「形态学习面 ∩ 防御技」，
            // 按 PVP 携带率排序取前 3（已观测技由引擎快照注入的技能面覆盖先验，见
            // defenseCandidates 文件头 L1-019 口径）。
            const candidates = await defenseCandidatesForDefender(attackerSide);
            // ADR-404 F：带拒算原因回包——阵亡换人间隙的「出战位不可战」不是 wasm 没就绪，
            // 旧回包把原因丢在包装层 ⇒ 浮窗只能显示一句失实的笼统文案。
            const detail = battlePreviewSkillVariantsDetailed(attackerSide, resolved, candidates);
            json = detail.preview ? JSON.stringify(detail.preview) : null;
            reason = detail.reason;
            if (!detail.preview) {
              diagLog(
                'overlay',
                `E1 三场景不可算（attackerSide=${attackerSide}）：${detail.reason ?? '未知原因'}`,
              );
            }
          }
        } catch {
          json = null;
          reason = 'wasm_unavailable';
        }
        void tauriEmit(EV_OVERLAY_SKILL_VARIANTS, { reqId, json, reason }).catch(() => {});
      })();
      break;
    }
    case 'deepDecisionValidate': {
      // ADR-095：深度档 LLM 输出校验回主窗执行（浮窗无 wasm；主窗 wasm 有引擎会话）。
      // 校验 + 偏好双轨落库（ADR-082 D6）全在主窗；裁定经 EV_OVERLAY_DEEP_VERDICT 回推
      // 浮窗渲染文案。ADR-460 D5.4：单点实现在 runDeepDecisionValidate（auto 第二意见复用）。
      const rawOutput = typeof action.rawOutput === 'string' ? action.rawOutput : '';
      const enginePick =
        typeof action.enginePick === 'string' && action.enginePick ? action.enginePick : null;
      if (!rawOutput) return;
      runDeepDecisionValidate(rawOutput, enginePick, true);
      break;
    }
    case 'advisorExplainContext': {
      // 2026-10-15 LLM 上线前置：讲解上下文取数回主窗（浮窗无 wasm；ADR-095 只迁了
      // deep 校验、取数此前漏迁——浮窗调 advisorContext 恒 null）。组装走共享实现
      // buildAdvisorExplainDoc，doc 经 EV_OVERLAY_ADVISOR_CONTEXT 按 requestId 回推，
      // 浮窗只做 BYOK 流式（askAdvisorWithDoc）。
      {
        const requestId = typeof action.requestId === 'string' ? action.requestId : '';
        if (!requestId) return;
        const reply = (ok: boolean, doc?: AdvisorExplainDoc) => {
          void tauriEmit(EV_OVERLAY_ADVISOR_CONTEXT, { requestId, ok, ...(doc ?? {}) }).catch(
            () => {},
          );
        };
        try {
          const strList = (k: string): string[] | undefined =>
            Array.isArray(action[k])
              ? (action[k] as unknown[]).filter((x): x is string => typeof x === 'string')
              : undefined;
          const corpus: AdvisorExplainCorpus = {
            historyLines: strList('historyLines'),
            revealedSkills: strList('revealedSkills'),
            enemyConfigSource: action.enemyConfigSource === 'protocol' ? 'protocol' : 'seed_default',
            mode: action.mode === 'deep' ? 'deep' : 'explain',
            includeEnginePrior: action.includeEnginePrior === true,
            popularBuilds:
              action.popularBuilds && typeof action.popularBuilds === 'object'
                ? (action.popularBuilds as Record<string, unknown>)
                : undefined,
            myGamescript:
              typeof action.myGamescript === 'string' ? action.myGamescript : undefined,
          };
          const doc = buildAdvisorExplainDoc(corpus);
          reply(doc != null, doc ?? undefined);
          // F-99（2026-10-16 文档瘦身）：日志带**分块字数**（瘦身前后的对表口径；approx 单位
          // = 字符数——旧日志写 tokens 系单位误标，此处改正）。
          const blockNote = doc?.blockChars
            ? `｜分块 ${Object.entries(doc.blockChars)
                .map(([k, v]) => `${k.replace(/_.*$/, '')}:${v}`)
                .join(' ')}`
            : '';
          diagLog(
            'panel',
            `[LLM讲解·取数] 主窗组装${doc ? `成功（≈${doc.approxTokens} 字）${blockNote}` : '无从组装（无会话/wasm 未就绪）'}`,
          );
        } catch (e) {
          diagLog('panel', `[LLM讲解·取数] 主窗组装失败：${String(e)}`);
          reply(false);
        }
      }
      break;
    }
    case 'openModelSettings': {
      // ADR-436 D4：浮窗 LLM 区未配置模型 API 时点击「前往配置」→ 唤起主窗并直达模型配置页。
      void import('@tauri-apps/api/window')
        .then(async ({ getCurrentWindow }) => {
          const w = getCurrentWindow();
          await w.unminimize().catch(() => {});
          await w.show().catch(() => {});
          await w.setFocus().catch(() => {});
        })
        .catch(() => {});
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('loy:main-navigate', { detail: '/ai-assistant/models' }));
      }
      break;
    }
    case 'correctAction': {
      // F-52 · 行动修正（半手动正主）：payload={round,index,name?,side?,pet?}——行动行
      // 精灵名/技能名可点修正回传。转发真值层 correctRoundAction（行文重建+自愈表+语料留痕）。
      // 2026-10-12 用户实锤「点 A 精灵出现 C」根因：此处曾只提取 name/side、**pet 字段
      // 被丢弃**——精灵修正发送 {pet,side}，pet 从未到达 correctRoundAction ⇒ 行文精灵名
      // 永远保持旧值（side 翻转生效掩盖了 pet 丢失）。浮窗精灵/技能候选两态：
      // 精灵修正发 pet+side，技能修正发 name。
      {
        const round = numOf('round');
        const index = numOf('index');
        if (round === null || index === null) return;
        const name2 = typeof action.name === 'string' ? action.name : undefined;
        const side2 = action.side === 'my' || action.side === 'enemy' ? action.side : undefined;
        const pet2 = typeof action.pet === 'string' ? action.pet : undefined;
        // CORR-RECOG-019：换人行双子单位（pet=换出 / petTo=换上）皆可改。
        const petTo2 = typeof action.petTo === 'string' ? action.petTo : undefined;
        // ADR-104：伤害行数值修正（hp/damage）——数值型，prompt 采集。
        const hp2 = typeof action.hp === 'number' && Number.isFinite(action.hp) ? Math.max(0, Math.round(action.hp)) : undefined;
        const dmg2 = typeof action.damage === 'number' && Number.isFinite(action.damage) ? Math.max(0, Math.round(action.damage)) : undefined;
        // 2026-10-14 修正交互全套：删除行 / 改事件类型透传。
        const del2 = action.del === true;
        const kind2 = typeof action.kind === 'string' ? action.kind : undefined;
        // ADR-112 防线4：修正前抓行锚点（del 后行不可查；rowKey 为观测台账撤回锚）。
        const lineBefore = getRoundHistory().find((r) => r.round === round)?.actions[index] ?? null;
        const rowAnchor = lineBefore?.rowKey ?? `manual:R${round}#${index}`;
        const ok = correctRoundAction(round, index, {
          ...(name2 ? { name: name2 } : {}),
          ...(side2 ? { side: side2 } : {}),
          ...(pet2 ? { pet: pet2 } : {}),
          ...(petTo2 ? { petTo: petTo2 } : {}),
          ...(hp2 !== undefined ? { hp: hp2 } : {}),
          ...(dmg2 !== undefined ? { damage: dmg2 } : {}),
          ...(del2 ? { del: true } : {}),
          ...(kind2 ? { kind: kind2 as ProtocolActionLine['kind'] } : {}),
        });
        diagLog('panel', `[修正·行动] userAction correctAction R${round}#${index} pet=${pet2 ?? '-'} petTo=${petTo2 ?? '-'} name=${name2 ?? '-'} side=${side2 ?? '-'} hp=${hp2 ?? '-'} damage=${dmg2 ?? '-'} → ${ok ? '已生效' : '目标行未找到'}`);
        if (ok && lastSnapshot) {
          // ADR-112 防线4：伤害观测随行修正撤回重观测——删行/改类型/改伤害值/重指归属
          // 都会改变「该观测是否成立、值对不对、记谁头上」⇒ 一律先撤旧行观测（命中台账才撤）。
          const lineAfter = del2 ? null : (getRoundHistory().find((r) => r.round === round)?.actions[index] ?? null);
          const observationChanged =
            lineBefore?.damageLine === true &&
            (del2 || kind2 !== undefined || dmg2 !== undefined || pet2 !== undefined || side2 !== undefined);
          if (observationChanged) {
            retractBeliefObs(rowAnchor, `修正 R${round}#${index}`);
          }
          // 重观测：行仍是伤害行且有伤害值/技能名 ⇒ 按修正后行文重建观测（人工=金标准）。
          if (lineAfter?.damageLine && lineAfter.damage != null && lastSnapshot) {
              // ADR-404：喂信念用**协议原名**（引擎侧统一归一「应对！」/「（X系）」，愿力系别取自后缀）。
              const skillName = protocolSkillNameOf(lineAfter.skillId ?? null);
              if (lineAfter.pet && skillName) {
              const counterChannel = isCounterVariantSkillName(skillName);
              // 方向：受击方（line.side）=敌方 ⇒ 我技 ⇒ defender；受击我方 ⇒ 敌技 ⇒ attacker。
              const homeIdx = typeof lastSnapshot.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
              const enemySide = 1 - homeIdx;
              const direction = lineAfter.side !== 'enemy' ? 'attacker' : 'defender';
              // ADR-112 防线1：槽位解自**行本体快照**（修正后受击宠名 → 敌方 pets 名单），
              // 解不出回落 current_idx 并留痕（人工语义=用户正看着当前屏，可接受）。
              const enemyPets = lastSnapshot.sides[enemySide]?.pets ?? [];
              const byName = enemyPets.findIndex((p) => p.name === lineAfter.pet);
              const enemySlot = byName >= 0 ? byName : lastSnapshot.sides[enemySide]?.current_idx ?? 0;
              const slotSource = byName >= 0 ? 'row' : 'current';
              const r = recordBeliefObs(
                rowAnchor,
                {
                  type: 'damage',
                  side: enemySide,
                  pet_slot: enemySlot,
                  direction,
                  skill_name: skillName,
                  observed_damage: Math.round(lineAfter.damage),
                  hit_count: 1,
                  ...(counterChannel ? { counter_success: true } : {}),
                },
                `修正观测 R${round}#${index}`,
              );
              diagLog(
                'panel',
                `[信念·修正] 人工伤害 R${round}#${index}【${skillName}】单段${lineAfter.damage} 槽${enemySlot}·${slotSource}：${r ? r.status : '未送达'}${r?.reason ? ` ${r.reason}` : ''}`,
              );
            }
          }
        }
        if (ok) pushCurrent();
      }
      break;
    }
    case 'reorderAction': {
      // 2026-10-14 修正交互全套（用户口径「拖动排序」）：同回合内行序调整。
      {
        const round = numOf('round');
        const from = numOf('from');
        const to = numOf('to');
        if (round === null || from === null || to === null) return;
        const ok = reorderRoundAction(round, from, to);
        diagLog('panel', `[修正·排序] reorderAction R${round} ${from}→${to} ${ok ? '已生效' : '无效参数/目标回合缺失'}`);
        if (ok) pushCurrent();
      }
      break;
    }
    case 'moveAction': {
      // 2026-10-14 实机批 item2（用户口径「把行动直接拖到下一回合，更直观」）：
      // 跨回合拖动归置（回放账本行归属改判；不动引擎回合状态机）。
      {
        const fromRound = numOf('fromRound');
        const from = numOf('from');
        const toRound = numOf('toRound');
        const toIndex = numOf('toIndex');
        if (fromRound === null || from === null || toRound === null) return;
        const ok = moveActionToRound(fromRound, from, toRound, toIndex ?? undefined);
        diagLog('panel', `[修正·跨回合归置] moveAction R${fromRound}#${from} → R${toRound} ${ok ? '已生效' : '无效参数'}`);
        if (ok) pushCurrent();
      }
      break;
    }
    case 'insertAction': {
      // 2026-10-14 修正交互全套（用户口径「像手动记录面板那样手动记录发生的事情」）：
      // 补录动作行（OverlayRoot 组好行文，真值层只落账）。
      {
        const round = numOf('round');
        const raw = typeof action.line === 'object' && action.line !== null
          ? (action.line as Record<string, unknown>)
          : null;
        if (round === null || !raw) return;
        const side: 'my' | 'enemy' = raw.side === 'my' || raw.side === 'enemy' ? raw.side : 'my';
        const kind = typeof raw.kind === 'string' ? raw.kind : 'skill';
        const text = typeof raw.text === 'string' ? raw.text : '';
        if (!text) return;
        const line = {
          side,
          kind: kind as ProtocolActionLine['kind'],
          text,
          ...(typeof raw.pet === 'string' && raw.pet ? { pet: raw.pet } : {}),
          ...(typeof raw.name === 'string' && raw.name ? { name: raw.name } : {}),
        };
        const ok = insertRoundAction(round, line);
        diagLog('panel', `[修正·补录] insertAction R${round}「${text}」${ok ? '已生效' : '目标回合缺失'}`);
        if (ok) pushCurrent();
      }
      break;
    }
    case 'fieldOverride': {
      // F-51 D 段 · 监督台人工修正写回（设计稿 §2.3「人工裁决 = 唯一真值」）：
      // payload = battle_override_state 的部分更新 JSON（weather/pets[].hp|energy|freeze）。
      // 成功 ⇒ 引擎态即时校准 + 留痕对账语料；失败 ⇒ 显式留痕不静默（L1-019）。
      {
        const payloadRaw = typeof action.payload === 'object' && action.payload !== null
          ? JSON.stringify(action.payload)
          : null;
        if (!payloadRaw) return;
        const before = battleReadFieldState();
        // RM-REC-001（2026-11-10）：人工裁决（「人工修正 = 唯一真值」，设计稿 §2.3）=
        // 用户在监督台落定的修正值 ⇒ TruthOrigin 走 'config'（用户配置）通道；人工录入
        // 落成 config 后方可进真值（truthOrigin.ts 的 manual 口径）。
        const after = battleOverrideState('config', payloadRaw);
        if (after) {
          // ADR-474 D8：人工修正直接写引擎会话（血量 / 能量 / 冻结都在指纹投影里），
          // 不经过快照采纳 / 镜像两个采样点——这里补采一次，让指纹差异行归到「人工修正」名下。
          fingerprintTrace.sample('manual-override');
          diagLog('panel', `[修正] fieldOverride 写回成功：${payloadRaw.slice(0, 160)}（引擎态已校准）`);
          pushCurrent();
        } else {
          diagLog('panel', `[修正] fieldOverride 写回失败（无会话/wasm 未就绪）：${payloadRaw.slice(0, 120)}`);
        }
        void before;
      }
      break;
    }
    case 'fixHp': {
      const value = numOf('value');
      if (value === null) return;
      const side = action.side === 'enemy' ? 'enemy' : 'my';
      const name = typeof action.name === 'string' && action.name.trim()
        ? action.name.trim()
        : currentDisplayActiveName(side);
      // 2026-10-19：无名不写（旧实现无条件套到「当前出战」——换人瞬间的识别值会把
      // 上一只血量灌给新宠/灌给引擎自动切换的猜测宠）。
      if (!name) return;
      // 两侧语义不对称：我方为当前血量**绝对值**（不设 0-100 上限），敌方为**百分比**（钳 0-100）。
      // 2026-10-19：我方附带屏幕「N/M」的 M（视觉最大真值）；M 必须 ≥ 当前值才采信。
      const max = numOf('max');
      const safeMax = max != null && max > 0 && max >= Math.round(value) ? Math.round(max) : undefined;
      const stored: HpOverride = side === 'enemy'
        ? { value: clampPct(value), name, at: Date.now() }
        : { value: Math.max(0, Math.round(value)), name, at: Date.now(), ...(safeMax ? { max: safeMax } : {}) };
      if (side === 'enemy') hpOverrides.enemy = stored;
      else hpOverrides.my = stored;
      pushCurrent();
      break;
    }
    case 'fixDamage': {
      const skillIndex = numOf('skillIndex');
      const value = numOf('value');
      if (skillIndex === null || value === null || skillIndex < 0) return;
      const side = action.side === 'enemy' ? 'enemy' : 'my';
      const skillName = skillNameAt(side, skillIndex);
      if (!skillName) return;
      // P0 连击总量口径对齐（2026-10-11）：人工实测输入 = 屏显**单次**伤害
      // （对齐 Android resolve_displayed_damage 语义），段数由引擎派生（L1-018，
      // 禁前端旁路乘算规则——此处只做「单次 × 引擎给的段数」的口径换算存储）。
      // 旧 wasm 产物无 hit_count → 按 1 段原样存（与 P0 前旧口径一致）。
      const pvRow = lastSnapshot
        ? previewsFor(lastSnapshot, 'fixDamage')[side].find((r) => r.name === skillName)
        : undefined;
      const hitCount = pvRow?.hit_count && pvRow.hit_count > 0 ? Math.round(pvRow.hit_count) : 1;
      const total = Math.round(value) * hitCount;
      damageOverrides.set(skillName, total);
      // ADR-097 P3：人工实测 = 已验证观测 → 推入敌方配置信念链（对账留痕）。
      // 敌方技能 → attacker 方向（约束敌进攻维）；我方技能 → defender 方向（约束敌防御维）。
      // ADR-112 防线4：入台账（同键 `fix:${side}:${skillName}` 替换——同技能重复 fixDamage
      // = 修正旧观测而非累积矛盾观测）。
      if (lastSnapshot) {
        const homeIdx =
          typeof lastSnapshot.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
        const enemySide = 1 - homeIdx;
        const enemySlot = lastSnapshot.sides[enemySide]?.current_idx ?? 0;
        const r = recordBeliefObs(
          `fix:${side}:${skillName}`,
          {
            type: 'damage',
            side: enemySide,
            pet_slot: enemySlot,
            direction: side === 'enemy' ? 'attacker' : 'defender',
            // ADR-404：键与 damageOverrides 保持面板显示名；喂信念同送该名（引擎侧统一归一）。
            skill_name: skillName,
            observed_damage: total,
            hit_count: hitCount,
            ...(isCounterVariantSkillName(skillName) ? { counter_success: true } : {}),
          },
          'fixDamage',
        );
        if (r) {
          diagLog(
            'panel',
            `[信念] fixDamage观测 ${side === 'enemy' ? '敌→我' : '我→敌'}【${skillName}】单次${Math.round(value)}×${hitCount}段=${total}：${r.status}${r.reason ? ` ${r.reason}` : ''}`,
          );
        } else {
          diagLog('panel', `[信念] fixDamage观测未送达（wasm 未就绪/旧产物），总量按 ${hitCount} 段口径存`);
        }
      }
      pushCurrent();
      break;
    }
    case 'selectSkill': {
      const skillIndex = numOf('skillIndex');
      if (skillIndex === null || skillIndex < 0) return;
      myAction = { type: 'skill', index: skillIndex, useResonance: action.useResonance === true };
      pushCurrent();
      break;
    }
    case 'selectCharge': {
      // 聚能：所有精灵默认拥有的状态技能，镜像侧解析索引（对齐参考端注释语义）
      if (!lastSnapshot) return;
      const homeIdx = typeof lastSnapshot.home_side_idx === 'number' ? lastSnapshot.home_side_idx : 0;
      const pet = activePet(lastSnapshot.sides[homeIdx] ?? null);
      const chargeIdx = (pet?.skills ?? []).findIndex((s) => s.name === '聚能');
      if (chargeIdx < 0) return;
      myAction = { type: 'skill', index: chargeIdx, useResonance: action.useResonance === true };
      pushCurrent();
      break;
    }
    case 'switchPet': {
      const targetIndex = numOf('targetIndex');
      if (targetIndex === null || targetIndex < 0) return;
      myAction = { type: 'switch', index: targetIndex, useResonance: action.useResonance === true };
      pushCurrent();
      break;
    }
    case 'pinEnemySkill': {
      const skillIndex = numOf('skillIndex');
      const skillName = skillIndex === null ? null : skillNameAt('enemy', skillIndex);
      if (!skillName) return;
      if (enemyPins.has(skillName)) enemyPins.delete(skillName);
      else enemyPins.add(skillName);
      pushCurrent();
      break;
    }
    // ADR-351 B10（Batch C）：浮窗钉选回流（钉选 UI 状态留浮窗，裁决权交快照
    // resolve_focus）。槽 1..=6（浮窗 0 基已 +1）；null = 跟随场上。
    case 'panelFocusMy': {
      setPanelFocusPin('my', numOf('slot'));
      break;
    }
    case 'panelFocusEnemy': {
      setPanelFocusPin('enemy', numOf('slot'));
      break;
    }
    // ★ ADR-404 G+H：推断页「当前选中的精灵」回流（技能条随机格 / 敌方愿力威胁格按它算）。
    case 'stripFocus': {
      const side2 = action.side === 'my' || action.side === 'enemy' ? action.side : null;
      if (side2) setStripFocusPin(side2, numOf('slot'));
      break;
    }
    case 'setEnemyAction': {
      const skillIndex = numOf('skillIndex');
      if (skillIndex === null || skillIndex < 0) return;
      enemyAction = { type: 'skill', index: skillIndex };
      pushCurrent();
      break;
    }
    case 'setEnemySwitch': {
      const targetIndex = numOf('targetIndex');
      if (targetIndex === null || targetIndex < 0) return;
      enemyAction = { type: 'switch', index: targetIndex };
      pushCurrent();
      break;
    }
    case 'toggleDeathCluster': {
      // V15：浮窗一键切换簇模式（簇=先后手每局随机；翻转 localStorage 并即时重推）。
      const cur = readDeathClusterMy();
      setDeathClusterMy(cur === 'high' ? 'low' : 'high');
      break;
    }
    case 'requestAdvice':
      computeAdvice();
      break;
    case 'confirmOperation':
      // 7A-3 确认操作 → 弹谁先手（对齐 battle_assistant_page.dart:1176-1178；
      // 参考端调用恒默认参 false/false，不复刻击杀预判算法）
      void showWhoFirstPanel(JSON.stringify({ myMayDie: false, enemyMayDie: false })).catch(() => {});
      break;
    case 'battle_end_settled': {
      if (settlementSubmitted) return;
      settlementSubmitted = true;
      const rating = numOf('rating') ?? 0;
      const tags = Array.isArray(action.tags) ? (action.tags as unknown[]).filter((t): t is string => typeof t === 'string') : [];
      onBattleEndSettled?.(rating, tags);
      break;
    }
    default:
      break;
  }
}

/** 订阅事件桥（幂等）：userAction → 分发器；谁先手选择 → 短暂提示（对齐已记录先手）。 */
function bindDispatcher(): void {
  if (dispatcherBound) return;
  dispatcherBound = true;
  // V40：协议真值变化（技能池/出战名）→ 立即重推浮窗（3s 轮询到货即刷新，不等下一回合）。
  onProtocolTruthUpdated(() => pushCurrent());
  onOverlayAction((json) => handleOverlayUserAction(json));
  onWhoFirstSelected((json) => {
    // ADR-097 P4：人工「谁先手」确认 = 金标准速度观测（闭区间语义）→ 信念链。
    try {
      const v = JSON.parse(json) as { myWentFirst?: boolean };
      if (typeof v.myWentFirst === 'boolean') {
        pushSpeedOrderingObservation(v.myWentFirst ? 'our_first' : 'enemy_first', 'manual');
        pushCurrent();
      }
    } catch {
      /* 坏载荷：仅保留提示，不推观测 */
    }
    void showBriefNote(i18n.t('win_overlay_who_first_selected_note')).catch(() => {});
  });
}

/** 注册对局结算评价回调（浮窗结算视图确认/跳过后触发；rating 0=跳过）。 */
export function setOnBattleEndSettled(fn: (rating: number, tags: string[]) => void): void {
  onBattleEndSettled = fn;
}

// ── wasm 状态变更函数覆写（镜像点）──

// ── ADR-487：主窗信念域/配置安装（异步一次性；Worker init 走同一份载荷同源安装）──
let advisorBeliefInstallPromise: Promise<void> | null = null;
let advisorBeliefPendingLogged = false;
function ensureAdvisorBeliefInstalled(): void {
  if (advisorBeliefInstallPromise) return;
  advisorBeliefInstallPromise = (async () => {
    try {
      const payload = await loadAdvisorBeliefWorkerPayload();
      if (!payload) return;
      if (beliefWorldDomainGeneration() === 0) {
        installBeliefWorldDomain(payload.domainJson);
      }
      if (beliefWorldDomainGeneration() > 0) {
        // ADR-487 / DBT-AI-003 ①：主窗 wasm 先验安装与 Worker init 同源（同一 payload.priorJson，
        // Tauri 下由 `bundledPrior.ts` 经 IPC 读取数据包同一文件）；initBattleWasm 已装过则
        // 按 generation>0 跳过，避免重复安装。
        let priorInstalled = priorBundleGeneration() > 0;
        if (!priorInstalled && payload.priorJson) {
          priorInstalled = installPriorBundle(payload.priorJson);
        }
        setAdvisorBeliefConfig(payload.configJson);
        diagLog(
          'advice-audit',
          `kind=advisor-belief installed gen=${beliefWorldDomainGeneration()} prior=${priorInstalled ? 1 : 0}` +
            (payload.priorReason ? ` prior_reason=${payload.priorReason}` : ''),
        );
      }
    } catch (e) {
      /* 信念多世界是可选增强：失败保持旧单世界（disabled）；进度 belief 缺省 */
      diagLog('advice-audit', `kind=advisor-belief degrade reason=${String(e)}（保持单世界）`);
    }
  })();
}

export function battleStart(...args: Parameters<typeof realBattleStart>): BattleSnapshot {
  bindDispatcher();
  resetSessionState();
  // ADR-172：新局清空五段轨迹（跨局不复用；版本戳保留，报错时再补 ledger 版本）。
  resetSessionTrace({ appVersion: DESKTOP_APP_VERSION });
  const snap = realBattleStart(...args);
  mirrorSnapshot(snap);
  ensureAdvisorBeliefInstalled();
  return snap;
}

export function battleStep(...args: Parameters<typeof realBattleStep>): BattleSnapshot {
  const snap = realBattleStep(...args);
  resetTurnPlan();
  mirrorSnapshot(snap);
  return snap;
}

export function battleStepBoth(...args: Parameters<typeof realBattleStepBoth>): BattleSnapshot {
  const snap = realBattleStepBoth(...args);
  resetTurnPlan();
  mirrorSnapshot(snap);
  return snap;
}

export function battleResolveSwitch(
  ...args: Parameters<typeof realResolveSwitch>
): BattleSnapshot {
  const snap = realResolveSwitch(...args);
  mirrorSnapshot(snap);
  return snap;
}

export function battleResolveSkillReselect(
  ...args: Parameters<typeof realResolveSkillReselect>
): BattleSnapshot {
  const snap = realResolveSkillReselect(...args);
  mirrorSnapshot(snap);
  return snap;
}

export function battleResolveEvolution(
  ...args: Parameters<typeof realResolveEvolution>
): BattleSnapshot {
  const snap = realResolveEvolution(...args);
  mirrorSnapshot(snap);
  return snap;
}

export function battleEnd(): boolean {
  const result = realBattleEnd();
  // 2026-12-16：会话收尾清理与 `mirrored` 解耦——协议结算路径先经
  // resetBattleMirrorForNewGame() 把 mirrored 清零，旧写法 `if (mirrored)` 会整段跳过
  // resetSessionState()（决策点重置、军师搜索 Worker 停止、覆盖层缓存清理全丢）⇒
  // 上一局最后决策点的搜索永不停。隐藏浮窗仍只在「曾镜像过」时做，防误清手动面板。
  const wasMirrored = mirrored;
  mirrored = false;
  lastSnapshot = null;
  resetSessionState();
  if (wasMirrored && isTauri()) void hideBattleOverlay().catch(() => {});
  return result;
}
