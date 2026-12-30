/**
 * 左右互搏页（对齐 Flutter DebugBattlePage · 网页版完整流程）
 *
 * 三阶段状态机（对齐 Flutter DebugBattlePhase）：
 * 1. setup（阵容设置）：队伍概览 + 阵容码导入 + 从队伍库选择 + 快速填充 +
 *    主场方选择 + 重演上局 + 开始对局
 * 2. starter（首发选择）：双方首发精灵网格 + 确认首发
 * 3. battle（对战）：双方当前出战卡 + 六维对比（可折叠）+ 效果总览 +
 *    双方操作面板（技能执行/换人/共鸣 + 明暗分支进化）+ 执行回合 + 回合日志 +
 *    支持回放（快照历史）+ 导出调试信息 + Bug 上报
 *
 * 引擎：battle-core WASM（battle_step_both 双方手动互搏）
 * 回放：本地保存每回合快照历史，回放仅遍历历史快照（不重跑引擎）
 * 符合 L1-001（纯逻辑 Rust Core）、L1-003（UI 仅渲染）、L1-012（WASM 边界隔离）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, tint, typography, HarmonyCard, Modal, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { loadPetCatalog, traitIconUrl, type PetFamily } from '../data/petCatalog';
import { loadSkillCatalog, type SkillEntry } from '../data/skillCatalog';
import { loadTeams, type Team } from '../data/teamStore';
import { seedDataSource } from '../data/seedDataSource';
import { saveBattleRecord, buildBattleRecord, inferEndReason, type StructuredTurn } from '../data/battleRecordStore';
// ADR-027：对局数据上传（回合采集 + 入队异常）
import { createTurnRecorder, enqueueLocalBattleUpload, extractPetNames, type TurnRecorder } from '../core/battleTurnRecorder';
import { teamToStatRefs, teamToStatRandomSlots } from '../core/teamStatRefs';
import { generateBattleUid } from '../data/battleUploadStore';
import { getBattleMeta } from '../data/battleMeta';
import { useAuthStore } from '../stores/authStore';
import { EVENT_DISPLAY_SPEED_MILLIS, useBattleSettingsStore } from '../stores/battleSettingsStore';
import {
  initBattleWasm,
  battleStart,
  battleStepBoth,
  battleResolveSwitch,
  battleResolveSkillReselect,
  battleResolveEvolution,
  battleEnd,
  battleCurrentSnapshot,
  getChoiceDescription,
  searchBestActionOnSession,
  searchActionStatsOnSession,
  battleEnemyPredictionSummary,
  battleEnemyModelSummary,
  battlePreviewSkillDamages,
  type BattleSnapshot,
  type BattlePetView,
  type BattlePendingView,
  type SkillDamagePreviewItem,
} from '../wasm/battleCore';
// ADR-073 批1~4：结构化军师面板（迁移自旧 LocalAiBattlePage?assistant=1）+ 伤害预估 + 速度线 + LLM 区块
import { AiAdvicePanel, type AiAdvice } from '../components/battle/AiAdvicePanel';
import { mapAdviceActionRows, type AdviceActionRow } from './selfCombatAdvice';
import LlmAdvisorSection from '../components/battle/LlmAdvisorSection';
import { buildSpeedLineData, type SpeedLineData, type SpeedLineEntry } from '../core/speedLineCore';
import { SpeedLineChart } from '../components/SpeedLineChart';
// ADR-082：记录模式速度观测（技能/换人先后手 → 敌方速度区间实时收窄，2026-10-05 用户提议）
import { inferSpeedObservations, inferTestedPairs } from '../components/battle/manualRecord/speedObservation';
import type { PetFormEntry } from '../data/petCatalog';
// B6：精灵详情面板（6 分区，对齐 Flutter battle_info_panel + sections/；互搏页此前未接任何 side info）
import InfoPanel, { type InfoPanelPet } from '../components/battle/InfoPanel';
import { toWasmPetForm } from '../core/teamToWasm';
import { resolveSlotForm } from '../core/readyPetSynthesis';
import { maybeBuildRandomPetPool } from '../core/randomTeamGenerator';
import { importLineupCode, exportLineupCode, type LineupImportResult } from '../data/lineupCodeService';
import { MARK_LABELS, detectTurnEvents, type TurnEvent } from '../pages/battleView';
import { ASSISTANT_SNAP_KEY, ASSISTANT_SPEEDLINE_KEY, type AssistantSpeedlinePayload } from '../data/aiBattleSeed';
import { generateAdvice, localFallbackAdvice, type I18nText } from '../core/battleAdvice';
import { SetupPhase, StarterPhase, TeamSelectModal } from '../components/selfCombat/SetupPhase';
import { BattlePhase, defaultSideAction, type SideActionState } from '../components/selfCombat/BattlePhase';
import { buildSelfCombatStartSnapshot } from '../components/selfCombat/selfCombatStartSnapshot';
import BattleLogSheet, { type BattleLogTurn } from '../components/battle/BattleLogSheet';
// ADR-336：互搏页动效（2026-11-11 接入，与本地 AI/在线/回放同口径）
import { useBattleMotion } from '../components/battle/motion/useBattleMotion';
import { buildSideOfPet } from '../components/battle/motion/battleSideOfPet';
import { parseEventsJson } from '../components/battle/battleEventView';
import { BugReportDialog } from '../components/selfCombat/BugReportDialog';
import EvolutionDirectionModal from '../components/selfCombat/EvolutionDirectionModal';
import { ReplayBar, ReplayBanner } from '../components/selfCombat/ReplayBar';
// ADR-082：手动记录模式（Web 对战助手 = 手动记录双方操作的悬浮助手，2026-10-04 用户定调）
import ManualRecordPhase from '../components/battle/manualRecord/ManualRecordPhase';
import {
  compileSideAction,
  passiveFallback,
  planEnemyReveals,
  planEvolveUpserts,
  applyUpserts,
  autoPatchCounterSuccess,
  buildTruthPayload,
  applyTruth,
  syncRound,
  buildSnapSkill,
} from '../components/battle/manualRecord/engineSync';
import type { CommittedStep, ManualRoundDraft } from '../components/battle/manualRecord/types';

/** 上局快照 localStorage 键（快速填充 / 重演上局） */
const LAST_BATTLE_KEY = 'loy.self.lastBattle';

// ── B20 UI 折叠偏好持久化（对齐 Flutter debug_battle_ui_prefs_provider：
//    折叠状态属「用户偏好」跨会话保留；读写失败静默回落默认展开） ──
const STATS_COLLAPSED_KEY = 'loy.selfCombat.statsCollapsed';
const LOG_COLLAPSED_KEY = 'loy.selfCombat.logCollapsed';

/** 读折叠偏好（缺失/解析失败 → 默认展开 false） */
function readCollapsedPref(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

/** 写折叠偏好（隐私模式等写入失败静默，对齐 Flutter prefs.setBool catch 空） */
function writeCollapsedPref(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // 忽略：持久化失败不影响本次会话
  }
}

type Phase = 'setup' | 'starter' | 'battle';

interface LastBattle {
  team0: Team;
  team1: Team;
  turnCount: number;
  /** 完整快照序列（重演上局：直接进入只读回放；缺省 = 旧数据无快照） */
  snapshots?: BattleSnapshot[];
}

/** 左右互搏与 AI 对战。
更多功能正在开发中，敬请期待。*/
export default function SelfCombatPage() {
  const { toast } = useToast();
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  /** 战斗助手对局模式/self-combat?assistant=1 + ASSISTANT_SNAP_KEY 快照）：直接进入双方手动对局，跳resetup/starter */
  const assistantMode = searchParams.get('assistant') === '1';
  const [phase, setPhase] = useState<Phase>(assistantMode ? 'battle' : 'setup');
  const [engineReady, setEngineReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** 战斗助手快照引用（assistantMode 重置/重开用） */
  const assistantSnapRef = useRef<Record<string, unknown> | null>(null);
  /** 迅捷技能名集（is_swift；速度推断 v3 迅捷主体=换上者判定）。state+effect 形态：
   *  使用点（记录模式区）在 skillMap 声明（setup 区）之前，直接 useMemo 会 TDZ——
   *  state 先空集，skillMap 加载后 effect 填充（无历史回合时首帧空集无影响）。 */
  const [swiftSkillNames, setSwiftSkillNames] = useState<Set<string>>(new Set());
  /** 我方 petName → 确定速度（双换自动排唯一判定查表；sidecar 就绪后填充）。 */
  const [mySpeedByPetName, setMySpeedByPetName] = useState<Map<string, number>>(new Map());
  /** AI 军师建议（assistantMode 下对队伍1 = side 0 给建议） */
  const [adviceText, setAdviceText] = useState<string | null>(null);
  const [isAnalyzingAdvice, setIsAnalyzingAdvice] = useState(false);
  /** ADR-073 批1：结构化军师面板（迁移自旧 LocalAiBattlePage?assistant=1 路径，D2 收敛单点） */
  const [advice, setAdvice] = useState<AiAdvice | null>(null);
  const [adviceOpen, setAdviceOpen] = useState(false);
  /** ADR-073 批2/批4：打开面板时的伤害预估与速度线（事件路径计算，引擎已就绪） */
  const [damagePreview, setDamagePreview] = useState<SkillDamagePreviewItem[]>([]);
  const [speedLineData, setSpeedLineData] = useState<SpeedLineData | null>(null);
  /** ADR-073 D6：速度线 sidecar（BattleAssistantPage 按首发重排写入的形态身份；缺失 → 无速度线降级） */
  const speedSideRef = useRef<{ myEntries: SpeedLineEntry[]; enemyForms: PetFormEntry[] } | null>(null);
  /** sidecar 异步加载完成信号（useMemo 依赖——ref 变化不触发重算，2026-10-05 修速度线卡不出现） */
  const [speedSideReady, setSpeedSideReady] = useState(0);
  /** 本回合关键事件（强制换人/首领化阵亡，从引擎新增日志解析；对齐 Flutter 暂停 banner 信息） */
  const [turnEvents, setTurnEvents] = useState<TurnEvent[]>([]);
  /** 暂停-恢复：引擎等待玩家选择替换精灵（阵亡）脱离换人；非 null 时展示选择弹窗*/
  const [pendingChoice, setPendingChoice] = useState<BattlePendingView | null>(null);
  /** 本局是否已保存记录（finished 后只保存一次；重置后复位） */
  const savedRef = useRef(false);
  /** 回合日志选择模式（多选导出，对齐 Flutter 日志长按多形态📋 导出 Badget*/
  const [logSelectMode, setLogSelectMode] = useState(false);
  const [logSelected, setLogSelected] = useState<Set<number>>(new Set());
  /** B6：详情面板选中精灵（side + 槽位；null 时缺省我方当前出战） */
  const [infoSel, setInfoSel] = useState<{ side: 0 | 1; petIdx: number } | null>(null);

  // ── ADR-027：逐回合数据采集（特征 312 · 敌方精灵选择+ 事件流，对局结束入队上传──
  const accountId = useAuthStore((s) => s.account?.id) ?? 'guest';
  const turnRecorderRef = useRef<TurnRecorder>(createTurnRecorder());
  /** 上一条已记录的日志（计算每回合事件增量） */
  const lastLogRef = useRef<string[]>([]);
  // 2026-10-30（回合动态分阶段呈现）：结构化事件游标与逐回合归组（完整战报弹窗数据源）
  const lastEventsLenRef = useRef(0);
  const prevTurnRef = useRef(0);
  const [turnLog, setTurnLog] = useState<BattleLogTurn[]>([]);
  const [fullLogOpen, setFullLogOpen] = useState(false);
  /** 本局 WASM 快照（含双方宠物名，用于构造队伍规格） */
  const snapRef = useRef<Record<string, unknown> | null>(null);

  /** 记录一回合推进（双方手动动作均记录；同一 turn_no 分段推进事件追加） */
  const recordTurn = (next: BattleSnapshot, action0?: unknown, action1?: unknown) => {
    const delta = next.log.slice(lastLogRef.current.length);
    turnRecorderRef.current.record(next.turn, delta, action0, action1);
    lastLogRef.current = next.log;
    // 2026-10-30（回合动态分阶段呈现）：结构化事件增量按回合归组（完整战报弹窗数据源，
    // 与 LocalAiBattlePage 同模式）。事件归属 = 结算完成时的回合号（turn 推进前）。
    const allEvents = next.events ?? [];
    const deltaEvents = allEvents.slice(lastEventsLenRef.current);
    lastEventsLenRef.current = allEvents.length;
    if (deltaEvents.length > 0) {
      const ownerTurn = next.turn !== prevTurnRef.current ? prevTurnRef.current : next.turn;
      prevTurnRef.current = next.turn;
      setTurnLog((prev) => {
        const idx = prev.findIndex((t) => t.turn_no === ownerTurn);
        if (idx >= 0) {
          const old = JSON.parse(prev[idx].events_json) as Array<Record<string, unknown>>;
          const merged = [...prev];
          merged[idx] = { turn_no: ownerTurn, events_json: JSON.stringify([...old, ...deltaEvents]) };
          return merged;
        }
        return [...prev, { turn_no: ownerTurn, events_json: JSON.stringify(deltaEvents) }];
      });
    } else {
      prevTurnRef.current = next.turn;
    }
  };

  /** 初始化回合采集（battleStart 后调用：基线回合 turn 0 = 初始特征 + 初始日志） */
  const initTurnRecorder = (snap: Record<string, unknown>, init: BattleSnapshot) => {
    snapRef.current = snap;
    turnRecorderRef.current.reset();
    lastLogRef.current = init.log;
    turnRecorderRef.current.setBaseline();
    // 2026-10-30：结构化事件游标/归组复位 + 开局事件入「开局」组（turn 0）
    lastEventsLenRef.current = init.events?.length ?? 0;
    prevTurnRef.current = init.turn;
    setTurnLog(
      init.events && init.events.length > 0
        ? [{ turn_no: init.turn, events_json: JSON.stringify(init.events) }]
        : [],
    );
  };

  /** 对局结束：构造 user_stats/turns 并入队上传（ADR-027；savedRef 保证只执行一次）。
   *  ADR-082 记录模式：结果/终局原因由用户裁定覆盖（引擎 winner 只是近似投影），
   *  timeline 真源行（[manual-timeline] JSON）追加进对应回合 events——服务端零 schema
   *  改动，对账/训练工具按行前缀解析。 */
  const finishBattleUpload = async (
    next: BattleSnapshot,
    opts?: {
      result?: 'win' | 'loss' | 'unknown';
      endReason?: string;
      assistantGuided?: 0 | 1;
      manualStepsOf?: CommittedStep[];
    },
  ) => {    recordTurn(next); // 兜底采集最后一段（事件去重）
    let turnData = turnRecorderRef.current.toTurns();
    // ADR-082 记录模式：timeline 真源行追加进对应回合 events（训练素材，确定性人工金标准）
    if (opts?.manualStepsOf && opts.manualStepsOf.length > 0) {
      const byRound = new Map(opts.manualStepsOf.map((s) => [s.round, s.draft]));
      turnData = turnData.map((e) => {
        const draft = byRound.get(e.turn_no);
        if (!draft) return e;
        let events: string[] = [];
        try {
          events = JSON.parse(e.events_json) as string[];
        } catch {
          events = [];
        }
        return { ...e, events_json: JSON.stringify([...events, `[manual-timeline] ${JSON.stringify(draft)}`]) };
      });
    }
    // 记录模式（手动记录真实对局）与左右互搏模拟同为 manual_record 通道；
    // 旧 assistant_sim 口径随模拟形态退役（ADR-082：?assistant=1 = 记录真实对局）。
    const matchType = 'manual_record';
    // ADR-252：未判定（引擎 winner 缺席 / 用户未裁定）不是「平局」，不进统计池。
    const result: 'win' | 'loss' | 'unknown' = opts?.result ?? (next.winner === 0 ? 'win' : next.winner === 1 ? 'loss' : 'unknown');
    const snap = snapRef.current as
      | { my?: { pets?: Array<{ name?: string }> }; enemy?: { pets?: Array<{ name?: string }> } }
      | null;
    const myPetNames = extractPetNames(snap?.my?.pets);
    const oppPetNames = extractPetNames(snap?.enemy?.pets);
    // ADR-247：统计形态身份来自队伍 + 图鉴（快照只有名字；名字不作统计键）。
    const myPetRefs = teamToStatRefs(team0, catalog);
    // ADR-302 D8：随机槽随 spec 顶层上报（本地引擎不抽精灵 ⇒ 只有槽位+属性，无抽中精灵）。
    const myRandomSlots = teamToStatRandomSlots(team0);
    const endedAtMs = Date.now();
    const battleUid = generateBattleUid({
      playerId: accountId,
      endedAtMs,
      myTeamJson: JSON.stringify(myPetNames),
      opponentTeamJson: JSON.stringify(oppPetNames),
      result,
      totalTurns: next.turn,
    });
    // 2026-08-25：回填真magic_backpack/赛季元数据（manifest + 服务/analytics/seasons；失败回退默认值）
    const meta = await getBattleMeta();
    const packVersionNum = Number.parseInt(meta.packVersion, 10) || undefined;
    enqueueLocalBattleUpload({
      battleUid,
      matchType,
      result,
      totalTurns: next.turn,
      endReason: opts?.endReason ?? inferEndReason(next.log),
      endedAtMs,
      turns: turnData,
      myPetNames,
      myPetRefs,
      randomSlots: myRandomSlots,
      opponentPetNames: oppPetNames,
      statsAllowed: true, // manual_record 均在 stats 白名单
      // ADR-082 记录模式：本局开过军师面板 = AI 助手指导下进行（训练侧降权口径）；
      // 模拟互搏（非 assistant）恒 0。
      assistantGuided: opts?.assistantGuided ?? (advisorUsedRef.current ? 1 : 0),
      seasonId: meta.seasonId,
      packId: meta.packId,
      packVersion: packVersionNum,
    });
  };

  /** 从回合采集器导出结构化回合记录（对齐 Flutter BattleTurns_list*/
  const buildStructuredTurns = (): StructuredTurn[] | undefined => {
    const entries = turnRecorderRef.current.toTurns();
    if (entries.length === 0) return undefined;
    return entries.map((e) => {
      const myAction = e.action0_json ? safeParseAction(e.action0_json) : undefined;
      const opponentAction = e.action1_json ? safeParseAction(e.action1_json) : undefined;
      return { turn: e.turn_no, myAction, opponentAction };
    });
  };

  /** 安全解析操作 JSON 为 StructuredTurn.action（解析失败返回 undefined） */
  const safeParseAction = (json: string): StructuredTurn['myAction'] => {
    try {
      const obj = JSON.parse(json) as Record<string, unknown>;
      const type = typeof obj.type === 'string' ? obj.type : undefined;
      if (type === 'use_skill') return { type: 'skill', skillId: typeof obj.skill_index === 'number' ? obj.skill_index : undefined };
      if (type === 'switch_pet') return { type: 'switch', switchToSlot: typeof obj.pet_index === 'number' ? obj.pet_index : undefined };
      if (type === 'forfeit') return { type: 'forfeit' };
      return undefined;
    } catch {
      return undefined;
    }
  };

  /** 保存对局记录（统一入口，含阵容快照 + 结构化回合；ADR-082 记录模式可传用户裁定结果）。 */
  const saveBattleRecordFull = async (next: BattleSnapshot, opts?: { result?: 'win' | 'loss' | 'unknown' }) => {
    // 2026-08-25：回填真实赛季元数据（manifest + 服务 /analytics/seasons）
    const meta = await getBattleMeta();
    const packVersionNum = Number.parseInt(meta.packVersion, 10) || undefined;
    saveBattleRecord(buildBattleRecord({
      playerName: team0?.name || t('self_battle_team1'),
      opponentName: team1?.name || t('self_battle_team2'),
      snapshot: next,
      resultOverride: opts?.result,
      // ADR-124 P3（2026-10-15）：快照写 `{pets:[…]}` 契约形状——原实现直接
      // `JSON.stringify(team0)` 落 Team{slots:[…]}，读侧（图鉴实战数据/拆分卡，按
      // `pets` 逐只反查）解析恒空（潜伏型失配）。复用引擎同源的 wasm 配置（含性格/
      // 个体/血脉/技能/球，与 LocalAiBattlePage 快照同形）。
      myTeamSnapshot: team0 ? JSON.stringify({ pets: teamToWasmPets(team0) }) : undefined,
      opponentTeamSnapshot: team1 ? JSON.stringify({ pets: teamToWasmPets(team1) }) : undefined,
      // ADR-493 P5：开局冻结我方队伍 id 与队卡快照（用于复盘计划对照；无队卡 = undefined）
      myTeamId: team0?.id,
      myGamescriptSnapshot: team0?.gameScript ? JSON.stringify(team0.gameScript) : undefined,
      // 本地记录 matchType 与上传侧保持一致：manual_record（ADR-082：记录模式与互搏模拟同通道）
      matchType: 'manual_record',
      isAiOpponent: false,
      structuredTurns: buildStructuredTurns(),
      // ADR-082：军师指导口径 = 本局开过军师面板（记录模式可纯记录不开军师）
      assistantGuided: advisorUsedRef.current ? 1 : 0,
      seasonId: meta.seasonId,
      packId: meta.packId,
      packVersion: packVersionNum,
    }));
  };

  // ── ADR-082：手动记录模式（assistant=1 记录真实对局，真值源 = 用户录入）──
  /** 已提交回合（重放源；撤销整回合 = battleStart + 顺序重放，引擎确定性保证一致）。 */
  const [manualSteps, setManualSteps] = useState<CommittedStep[]>([]);
  const manualStepsRef = useRef<CommittedStep[]>([]);
  const commitManualSteps = (next: CommittedStep[]) => {
    manualStepsRef.current = next;
    setManualSteps(next);
  };
  /** 敌方技能揭示集（pet → 已回填技能名；LLM C 块 revealed_skills 数据源）。 */
  const [revealedByPet, setRevealedByPet] = useState<Map<string, string[]>>(new Map());
  const revealedByPetRef = useRef<Map<string, string[]>>(new Map());
  /** 当前记录回合号（1 起；提交成功推进）。 */
  const [manualRound, setManualRound] = useState(1);
  /** 结算状态（真实对局结果由用户裁定；引擎 finished 不自动触发）。 */
  const [manualSettled, setManualSettled] = useState<'win' | 'loss' | 'runaway' | null>(null);
  /** 进行中的回合（pending 解析链未完成时暂存；resolves 逐条累积）。 */
  const inflightStepRef = useRef<CommittedStep | null>(null);
  /** 本局开过军师面板（assistant_sim 语义判定：上传 assistantGuided）。 */
  const advisorUsedRef = useRef(false);

  /** 手动记录：提交一回合（草稿 → 进化替换 → 揭示回填 → 双动作推进 → pending 链 → 真值注入）。
   *  返回应对成功自动补记后的修正 draft（无补记 = null），供组件同步摘要/★N 计数。 */
  const manualCommit = (draft: ManualRoundDraft): ManualRoundDraft | null => {
    if (!snapshotsRef.current.length) return null;
    let snapshot = snapshotsRef.current[snapshotsRef.current.length - 1];
    try {
      const prevEventCount = snapshot.events?.length ?? 0;
      // ADR-082 余项 4：进化形态替换（先于 reveal/编译——替换重置技能表，索引按新形态算）
      const upserts = planEvolveUpserts(draft, snapshot, (_side, _petName, evolveText) => {
        const fam = catalog.find(
          (f) => f.name === evolveText || evolveText.startsWith(`${f.name}（`) || evolveText.includes(f.name),
        );
        if (!fam) return null;
        const form = fam.forms.find((fm) =>
          fm.formName ? evolveText === `${fam.name}（${fm.formName}）` : evolveText === fam.name,
        ) ?? fam.mainForm;
        const pet = toWasmPetForm(form, null, skillMap, undefined, null, undefined, null, fam.forms);
        return pet ? JSON.stringify(pet) : null;
      });
      snapshot = applyUpserts(upserts, snapshot);
      const { reveals, revealedNext } = planEnemyReveals(draft, snapshot, revealedByPetRef.current, (n) => snapSkillJsonByName.get(n) ?? null);
      revealedByPetRef.current = revealedNext;
      setRevealedByPet(revealedNext);
      const a0 = compileSideAction(0, draft.timeline, snapshot) ?? passiveFallback(0, snapshot);
      const a1 = compileSideAction(1, draft.timeline, snapshot) ?? passiveFallback(1, snapshot);
      const next = syncRound(reveals, a0, a1);
      // 应对成功自动补记（2026-10-05 用户口径）：引擎事件流 is_counter_success → timeline 补前缀
      const { draft: draftPatched, patched } = autoPatchCounterSuccess(draft, prevEventCount, next);
      let draftFinal = patched > 0 ? draftPatched : draft;
      // 双换自动排（2026-10-05 用户口径：选错了也应该自动排）：双方首条均换人且未显式
      // 标先手时，用已知速度唯一判定先后——我方换下者确定速度 vs 敌方换下者当前观测
      // 区间（此前后手推断累积）能分出必然大小 → 注入 firstMove；区间重叠判不出 → 保持
      // 点击顺序（或用户 3 按钮）。
      if (draftFinal.firstMove == null) {
        const mySw = draftFinal.timeline.find((e) => e.side === 'my' && e.kind === 'switch');
        const enSw = draftFinal.timeline.find((e) => e.side === 'enemy' && e.kind === 'switch');
        if (mySw?.from && enSw?.from) {
          const side = speedSideRef.current;
          const enFormId = side?.enemyForms.find((f) => f.petName === enSw.from)?.formId;
          const myV = mySpeedByPetName.get(mySw.from);
          if (enFormId != null && myV != null) {
            const priorRounds = manualSteps.map((st) => ({
              timeline: st.draft.timeline,
              mySpeedByName: new Map<string, number>(),
              enemyFormIdByName: new Map((side?.enemyForms ?? []).map((f) => [f.petName, f.formId])),
              swiftSkills: swiftSkillNames,
              firstMove: st.draft.firstMove,
            }));
            const obs = inferSpeedObservations(priorRounds).get(enFormId);
            const lo = obs?.min ?? -Infinity;
            const hi = obs?.max ?? Infinity;
            if (myV > hi) draftFinal = { ...draftFinal, firstMove: 'my' };
            else if (myV < lo) draftFinal = { ...draftFinal, firstMove: 'enemy' };
          }
        }
      }
      const step: CommittedStep = {
        round: manualRound,
        draft: draftFinal,
        upserts,
        a0,
        a1,
        reveals,
        truth: buildTruthPayload(draftFinal, next),
        resolves: [],
      };
      commitSnapshots([...snapshotsRef.current, next]);
      recordTurn(next, a0, a1);
      if (next.pending) {
        // 引擎暂停（强制换人/技能重选/进化方向）——弹选择（选择 = 记录现实），完成后再收尾
        inflightStepRef.current = step;
        setPendingChoice(next.pending);
        return patched > 0 ? draftFinal : null;
      }
      finalizeManualRound(step, next);
      return patched > 0 ? draftFinal : null;
    } catch (e) {
      setInitError(t('battle_init_failed_with_error', { error: e instanceof Error ? e.message : String(e) }));
      return null;
    }
  };

  /** 手动记录：回合收尾（真值注入 + 视图刷新 + 步骤落账 + 回合推进）。 */
  const finalizeManualRound = (step: CommittedStep, lastSnap: BattleSnapshot) => {
    applyTruth(step.truth);
    const refreshed = battleCurrentSnapshot() ?? lastSnap;
    if (refreshed !== lastSnap) {
      commitSnapshots([...snapshotsRef.current.slice(0, -1), refreshed]);
      recordTurn(refreshed);
    }
    commitManualSteps([...manualStepsRef.current, step]);
    inflightStepRef.current = null;
    setManualRound((r) => r + 1);
  };

  /** 手动记录：撤销整回合（重放式回退：battleStart + 顺序重放前 N-1 步，引擎确定性保证）。 */
  const manualUndoRound = (): boolean => {
    if (!assistantSnapRef.current || manualStepsRef.current.length === 0) return false;
    const keep = manualStepsRef.current.slice(0, -1);
    try {
      battleEnd();
      const init = battleStart(assistantSnapRef.current, 'Free');
      initTurnRecorder(assistantSnapRef.current, init);
      const snaps: BattleSnapshot[] = [init];
      const revealed = new Map<string, string[]>();
      for (const step of keep) {
        let cur = snaps[snaps.length - 1];
        // 进化替换重执行（先于 reveal，与提交时同序）
        cur = applyUpserts(step.upserts, cur);
        // 揭示计划重执行（记录时点在推进前；revealed 计数从既有步聚重建）
        const { reveals, revealedNext } = planEnemyReveals(step.draft, cur, revealed, (n) => snapSkillJsonByName.get(n) ?? null);
        for (const [k, v] of revealedNext) revealed.set(k, v);
        const next = syncRound(reveals, step.a0, step.a1);
        snaps.push(next);
        recordTurn(next, step.a0, step.a1);
        // pending 重放（按记录的 resolves 序列恢复）
        let snap = next;
        for (const r of step.resolves) {
          snap =
            r.kind === 'switch'
              ? battleResolveSwitch(r.value)
              : r.kind === 'skill_reselect'
                ? battleResolveSkillReselect(r.side, r.value)
                : battleResolveEvolution(r.side, r.value);
          snaps.push(snap);
          recordTurn(snap);
        }
        applyTruth(step.truth);
      }
      const finalSnap = battleCurrentSnapshot() ?? snaps[snaps.length - 1];
      if (finalSnap !== snaps[snaps.length - 1]) snaps.push(finalSnap);
      commitSnapshots(snaps);
      revealedByPetRef.current = revealed;
      setRevealedByPet(revealed);
      commitManualSteps(keep);
      setManualRound((r) => Math.max(1, r - 1));
      setPendingChoice(finalSnap.pending ?? null);
      inflightStepRef.current = null;
      return true;
    } catch {
      return false;
    }
  };

  /** ADR-082：记录模式常驻速度线（2026-10-05 用户提议）——随已提交回合的技能/换人
   *  先后顺序实时收窄敌方速度区间（观测推断），同时验证收窄链路。 */
  const manualSpeedLine = useMemo<SpeedLineData | null>(() => {
    const side = speedSideRef.current;
    if (!side || side.enemyForms.length === 0) return null;
    const base = buildSpeedLineData(side.myEntries, side.enemyForms);
    const mySpeedByName = new Map(base.myPoints.map((p) => [p.petName, p.speed]));
    const enemyFormIdByName = new Map(side.enemyForms.map((f) => [f.petName, f.formId]));
    const rounds = manualSteps.map((s) => ({
      timeline: s.draft.timeline,
      mySpeedByName,
      enemyFormIdByName,
      swiftSkills: swiftSkillNames,
      firstMove: s.draft.firstMove,
    }));
    const observations = inferSpeedObservations(rounds);
    return buildSpeedLineData(side.myEntries, side.enemyForms, observations);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualSteps, speedSideReady]);

  /** 已交手对（敌 formId → 我方精灵名集合；括号「测过划掉」数据源）。 */
  const testedByEnemy = useMemo(
    () =>
      inferTestedPairs(
        manualSteps.map((s) => ({
          timeline: s.draft.timeline,
          mySpeedByName: new Map(speedSideRef.current?.myEntries.map((e) => [e.form.petName, 0]) ?? []),
          enemyFormIdByName: new Map(speedSideRef.current?.enemyForms.map((f) => [f.petName, f.formId]) ?? []),
          swiftSkills: swiftSkillNames,
          firstMove: s.draft.firstMove,
        })),
      ),
    [manualSteps],
  );
  /** 敌方大众配置速度（formUid → 常配性格确定速度；common-builds 链，失败缺省不显示）。
   *  个体值按满个体兜底（battleAssistant 一贯口径；近似，仅作参考锚点）。 */
  const [commonSpeedByForm, setCommonSpeedByForm] = useState<Map<number, number>>(new Map());
  useEffect(() => {
    if (!assistantMode) return;
    const side = speedSideRef.current;
    if (!side || speedSideReady === 0 || commonSpeedByForm.size > 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const [{ computeWebFormUid }, { fetchCommonBuilds }, { calculatePetStats, balancedIvs, parseNatureModifier }] =
          await Promise.all([
            import('../api/formationTemplates'),
            import('../api/commonBuilds'),
            import('../wasm/damageCore'),
          ]);
        const uidByFormId = new Map<number, string>();
        const inputs = [];
        for (const f of side.enemyForms) {
          const uid = await computeWebFormUid({
            petName: f.petName,
            formName: f.formName,
            primaryType: f.primaryType,
            secondaryType: f.secondaryType ?? null,
            baseStats: f.baseStats,
          });
          uidByFormId.set(f.formId, uid);
          inputs.push({
            pet_form_uid: uid,
            base_stats: {
              hp: f.baseStats.hp,
              attack: f.baseStats.attack,
              magic_attack: f.baseStats.magicAttack,
              defense: f.baseStats.defense,
              magic_defense: f.baseStats.magicDefense,
              speed: f.baseStats.speed,
            },
          });
        }
        const configs = await fetchCommonBuilds(inputs);
        if (!configs || cancelled) return;
        const m = new Map<number, number>();
        for (const cfg of configs) {
          const formId = [...uidByFormId.entries()].find(([, uid]) => uid === cfg.pet_form_uid)?.[0];
          const form = side.enemyForms.find((f) => f.formId === formId);
          if (formId == null || !form || !cfg.nature_name) continue;
          const stats = calculatePetStats(form.baseStats, balancedIvs(), parseNatureModifier(cfg.nature_name));
          m.set(formId, stats.speed);
        }
        if (!cancelled && m.size > 0) setCommonSpeedByForm(m);
      } catch {
        // 常配标注是增强能力（dev 无后端/未登录失败静默，F9）
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speedSideReady, assistantMode]);

  /** 手动记录：结算（胜/负/对方逃跑；runaway = 对方逃跑判胜，end_reason 区分）。 */
  const manualSettle = (result: 'win' | 'loss' | 'runaway') => {    if (manualSettled) return;
    setManualSettled(result);
    const snap = snapshotsRef.current[snapshotsRef.current.length - 1];
    if (!snap || savedRef.current) return;
    savedRef.current = true;
    const finalResult: 'win' | 'loss' = result === 'runaway' ? 'win' : result;
    void saveBattleRecordFull(snap, { result: finalResult });
    void finishBattleUpload(snap, {
      result: finalResult,
      endReason: result === 'runaway' ? 'opponent_runaway' : inferEndReason(snap.log),
      manualStepsOf: manualStepsRef.current,
    });
  };

  // ── setup 状态──
  const [catalog, setCatalog] = useState<PetFamily[]>([]);
  const [skillMap, setSkillMap] = useState<Map<number, SkillEntry>>(new Map());
  /** ADR-082：图鉴技能名 → SnapSkill JSON（敌方技能揭示回填构造缓存，buildSnapSkill 纯函数）。 */
  const snapSkillJsonByName = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of skillMap.values()) {
      if (s.name && !m.has(s.name)) m.set(s.name, buildSnapSkill(s));
    }
    return m;
  }, [skillMap]);
  // 迅捷名集/我方速度表 effect（skillMap 与 sidecar 就绪后填充；见声明处 TDZ 注释）
  useEffect(() => {
    const set = new Set<string>();
    for (const sk of skillMap.values()) if (sk.isSwift && sk.name) set.add(sk.name);
    setSwiftSkillNames(set);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skillMap]);
  useEffect(() => {
    const side = speedSideRef.current;
    if (!side || speedSideReady === 0) return;
    const base = buildSpeedLineData(side.myEntries, side.enemyForms);
    setMySpeedByPetName(new Map(base.myPoints.map((p) => [p.petName, p.speed])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speedSideReady]);

  const [teams, setTeams] = useState<Team[]>([]);
  /** 共鸣魔法 item_id → 展示名（队伍概览图标 tooltip；数据源 resonance_magics.json） */
  const [magicNameById, setMagicNameById] = useState<Record<number, string>>({});
  const [team0, setTeam0] = useState<Team | null>(null);
  const [team1, setTeam1] = useState<Team | null>(null);
  const [code0, setCode0] = useState('');
  const [code1, setCode1] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [importWarning, setImportWarning] = useState<string | null>(null);
  const [homeSideIdx, setHomeSideIdx] = useState<0 | 1>(0);
  const [teamSelectSide, setTeamSelectSide] = useState<0 | 1 | null>(null);
  const [lastBattle, setLastBattle] = useState<LastBattle | null>(null);

  // ── starter 状态──
  const [starter0, setStarter0] = useState<number | null>(null);
  const [starter1, setStarter1] = useState<number | null>(null);

  // ── battle 状态──
  const [snapshots, setSnapshots] = useState<BattleSnapshot[]>([]);
  /** 快照序列的同步引用（保存上局快照时避免闭包过期） */
  const snapshotsRef = useRef<BattleSnapshot[]>([]);
  const [sideAction0, setSideAction0] = useState<SideActionState>(defaultSideAction());
  const [sideAction1, setSideAction1] = useState<SideActionState>(defaultSideAction());
  /** 共鸣确认分步（对齐 Dart pauseAfterResonance toggle；任一方共鸣生效后暂停） */
  const [resonancePauseConfirm, setResonancePauseConfirm] = useState(false);
  // B20：折叠偏好 localStorage 持久化（刷新保留，对齐 Flutter debug_battle_ui_prefs_provider）
  const [statsCollapsed, setStatsCollapsed] = useState(() => readCollapsedPref(STATS_COLLAPSED_KEY));
  const [logCollapsed, setLogCollapsed] = useState(() => readCollapsedPref(LOG_COLLAPSED_KEY));
  /** 切换六维对比折叠并持久化 */
  const toggleStatsCollapsed = () => {
    const next = !statsCollapsed;
    setStatsCollapsed(next);
    writeCollapsedPref(STATS_COLLAPSED_KEY, next);
  };
  /** 切换回合日志折叠并持久化 */
  const toggleLogCollapsed = () => {
    const next = !logCollapsed;
    setLogCollapsed(next);
    writeCollapsedPref(LOG_COLLAPSED_KEY, next);
  };

  /** 提交快照序列（同href + state，ref 供保存上局快照时读取最新序列） */
  const commitSnapshots = (next: BattleSnapshot[]) => {
    snapshotsRef.current = next;
    setSnapshots(next);
  };

  // ── 回放状态──
  const [replayMode, setReplayMode] = useState(false);
  const [replayIndex, setReplayIndex] = useState(0);
  const [isAutoReplaying, setIsAutoReplaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState(1);
  const autoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // ADR-373：回放速度只压缩横幅步进/换气间隔，不压缩动作时长。
  const eventSpeed = useBattleSettingsStore((s) => s.eventDisplaySpeed);
  const replayStepMs = EVENT_DISPLAY_SPEED_MILLIS[eventSpeed] / replaySpeed;

  // 加载数据 + 初始化失败：WASM + 读上局
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [pets, skillList] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
        if (cancelled) return;
        setCatalog(pets);
        setSkillMap(new Map(skillList.map((s) => [s.id, s])));
        setTeams(loadTeams());
        // 共鸣魔法展示名（setup 队伍概览图标用；加载失败静默，仅缺 tooltip）
        try {
          const magics = await seedDataSource.loadResonanceMagics();
          if (!cancelled) {
            const names: Record<number, string> = {};
            for (const m of magics.resonance_magics ?? []) names[m.item_id] = m.name;
            setMagicNameById(names);
          }
        } catch {
          // 忽略：图标 tooltip 降级为通用文案
        }
        // 读上局（快速填充重演上局）
        try {
          const raw = sessionStorage.getItem(LAST_BATTLE_KEY);
          if (raw) setLastBattle(JSON.parse(raw) as LastBattle);
        } catch {
          // 忽略：无上局
        }
        const ok = await initBattleWasm();
        if (!cancelled) setEngineReady(ok);
        // 战斗助手对局模式：直接读取快照开启双方手动对局（跳过 setup/starter）
        if (ok && assistantMode) {
          try {
            const raw = sessionStorage.getItem(ASSISTANT_SNAP_KEY);
            if (raw) {
              const snap = JSON.parse(raw) as Record<string, unknown>;
              assistantSnapRef.current = snap;
              const init = battleStart(snap, 'Free');
              commitSnapshots([init]);
              // ADR-027：初始化回合采集（基线回）
              initTurnRecorder(snap, init);
              setPhase('battle');
            } else {
              setInitError(t('self_battle_assistant_snapshot_missing'));
            }
            // ADR-073 D6：速度线 sidecar（按 formId 反查图鉴形态，禁止按名猜形态）；
            // 缺失/损坏静默降级为无速度线（诚实缺省，不阻塞对局）
            try {
              const speedRaw = sessionStorage.getItem(ASSISTANT_SPEEDLINE_KEY);
              if (speedRaw) {
                const payload = JSON.parse(speedRaw) as AssistantSpeedlinePayload;
                const formById = new Map<number, PetFormEntry>();
                for (const fam of pets) for (const f of fam.forms) formById.set(f.formId, f);
                const myEntries: SpeedLineEntry[] = [];
                for (const e of payload.my) {
                  const form = formById.get(e.formId);
                  if (form) myEntries.push({ form, natureName: e.natureName, ivs: e.ivs as SpeedLineEntry['ivs'] });
                }
                const enemyForms: PetFormEntry[] = [];
                for (const id of payload.enemyFormIds) {
                  const form = formById.get(id);
                  if (form) enemyForms.push(form);
                }
                speedSideRef.current = myEntries.length > 0 && enemyForms.length > 0 ? { myEntries, enemyForms } : null;
                setSpeedSideReady((v) => v + 1);
              }
            } catch {
              speedSideRef.current = null;
            }
          } catch (e) {
            setInitError(t('battle_init_failed_with_error', { error: e instanceof Error ? e.message : String(e) }));
          }
        }
      } catch (e) {
        if (!cancelled) setInitError(t('battle_init_failed_with_error', { error: e instanceof Error ? e.message : String(e) }));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 卸载时结束会话操作+ 清理回放定时
  useEffect(() => {
    return () => {
      try {
        battleEnd();
      } catch {
        // 未初始化
      }
      if (autoTimerRef.current) clearTimeout(autoTimerRef.current);
    };
  }, []);

  // ── 队伍 → 引擎快照 ──
  const teamToWasmPets = useCallback(
    (team: Team) => {
      // 形态解析走 resolveSlotForm 单点链（readyPetSynthesis.ts）：与 StarterPhase 首发选择
      // 列表同构（2026-10-30 修复选 A 上 B 的索引域错位——旧链 family 查不到直接丢槽，
      // StarterPhase 却按原始槽位号展示，两侧列表不一致）。
      const formMap = new Map<number, (typeof catalog)[number]['forms'][number]>();
      catalog.forEach((fam) => fam.forms.forEach((f) => formMap.set(f.formId, f)));
      return team.slots
        .map((s) => {
          const pet = s.pet;
          if (!pet) return null;
          const form = resolveSlotForm(pet, catalog, formMap);
          // 传槽位技能与咕噜球（对齐 Flutter）
          return form ? toWasmPetForm(form, pet.nature, skillMap, pet.ivs, pet.bloodline, pet.skills, pet.ballType) : null;
        })
        .filter((p): p is NonNullable<typeof p> => Boolean(p));
    },
    [catalog, skillMap],
  );

  /** 当前显示快照（回放时用历史快照，否则用最新） */
  const displaySnapshot = replayMode ? snapshots[replayIndex] ?? snapshots[snapshots.length - 1] : snapshots[snapshots.length - 1];

  const side0 = displaySnapshot?.sides?.[0];
  const side1 = displaySnapshot?.sides?.[1];
  const pet0 = side0 ? side0.pets[side0.current_idx] : null;
  const pet1 = side1 ? side1.pets[side1.current_idx] : null;
  const finished = Boolean(displaySnapshot?.finished);
  const winner = displaySnapshot?.winner ?? null;

  // ── ADR-336：互搏页动效（2026-11-11 接入，与本地 AI 页同口径）。
  //    侧别解析走单点 buildSideOfPet（事件 id = `名字_槽位`，视图 id = instance_id）；
  //    playerSides：wasm 本地局 build_state 固定 p1=side0/p2=side1——镜像互搏（双方同
  //    阵容）下 id 表必然冲突，事件自带 player_id 的动作（出手/阵亡/换人/复活）按它消歧，
  //    damage/status_tick 镜像局仍判不出 ⇒ 不出动作（不猜，L1-019）。
  const sideOfPetForMotion = useMemo(() => {
    const toLike = (side: typeof side0) => (side?.pets ?? []).map((p) => ({ id: String(p.instance_id), name: p.name }));
    return buildSideOfPet(toLike(side0), toLike(side1), { playerSides: { p1: 'my', p2: 'opp' } });
  }, [side0, side1]);
  const motionEvents = useMemo(() => {
    // 实战：最后一组 turnLog = 刚结算完的回合（与本地 AI 页同模式）；
    // 回放：按展示帧取该回合的事件（事件归属 = 结算完成时回合号 turn 推进前 ⇒ turn-1）。
    const entry = replayMode
      ? turnLog.find((t) => t.turn_no === (displaySnapshot?.turn ?? 0) - 1)
      : turnLog[turnLog.length - 1];
    return entry ? parseEventsJson(entry.events_json) : [];
  }, [turnLog, replayMode, displaySnapshot?.turn]);
  const motionState = useBattleMotion(motionEvents, sideOfPetForMotion, true, {
    stepMs: replayMode ? replayStepMs : undefined,
    timeScale: replayMode ? replaySpeed : 1,
  });

  /** 明暗技能集合（ADR-371 已退役：判定改读快照 `skills[].choices`（引擎两级判定
   * 下发，含特性授予），不再按技能名静态查询 WASM——那查不到「长久保存制法给
   * 聚能加暗分支」这类授予场景。） */

  // ── B6：InfoPanel 数据（引擎快照 → 详情投影；特性/技能描述查库注入） ──
  const toInfoPet = useCallback(
    (p: BattlePetView): InfoPanelPet => ({
      id: String(p.instance_id),
      name: p.name,
      types: p.types,
      hp: p.hp,
      maxHp: p.max_hp,
      energy: p.energy,
      energyCap: p.energy_cap,
      speed: p.stats.speed,
      traitName: p.trait_name,
      fainted: p.fainted,
      statusEffects: p.status_effects.map((e) => ({ label: e.type, stacks: e.stacks })),
      statBuffs: p.buffs.map((b) => ({
        label: b.key,
        stacks: b.stacks,
        kind: b.polarity === 'buff' ? 'buff' : b.polarity === 'debuff' ? 'debuff' : 'other',
        // 引擎换算的展示文本（「物攻+100%」）；旧 wasm 产物无该字段 → undefined 回退
        display: b.display,
      })),
      skills: p.skills.map((s) => ({ name: s.name, type: s.type, power: s.power, category: s.category, cost: s.energy_cost })),
    }),
    [],
  );
  /** 特性名 → 描述（图鉴库全形态特性汇总） */
  const traitDescByName = useMemo(() => {
    const map: Record<string, string> = {};
    for (const family of catalog) {
      for (const form of family.forms) {
        if (form.trait?.name && form.trait.description) map[form.trait.name] = form.trait.description;
      }
    }
    return map;
  }, [catalog]);
  /** 特性名 → 图标 URL（会话BM：InfoPanel 特性行图标位，iconId 转 public 路径；缺失走首字兜底） */
  const traitIconByName = useMemo(() => {
    const map: Record<string, string | null> = {};
    for (const family of catalog) {
      for (const form of family.forms) {
        if (form.trait?.name) map[form.trait.name] = traitIconUrl(form.trait.iconId ?? null);
      }
    }
    return map;
  }, [catalog]);
  /** 技能名 → 描述（技能库） */
  const skillDescByName = useMemo(() => {
    const map: Record<string, string> = {};
    for (const s of skillMap.values()) {
      if (s.name && s.description) map[s.name] = s.description;
    }
    return map;
  }, [skillMap]);

  // ── 回放自动播放定时间线（ADR-373：本回合动作演完才推进） ──
  const replayPlanHoldMs = Math.max(
    motionState.durationMs,
    motionState.rowCount * replayStepMs,
  );
  const replayHoldMs = replayPlanHoldMs > 0 ? replayPlanHoldMs + replayStepMs : 1000 / replaySpeed;
  useEffect(() => {
    if (!isAutoReplaying || !replayMode) return undefined;
    const timer = setTimeout(() => {
      setReplayIndex((prev) => {
        const max = snapshots.length - 1;
        if (prev >= max) {
          setIsAutoReplaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, replayHoldMs);
    autoTimerRef.current = timer;
    return () => clearTimeout(timer);
  }, [isAutoReplaying, replayMode, replayHoldMs, snapshots.length, replayIndex]);

  // ── 阵容码导入──
  const importBoth = async () => {
    setIsImporting(true);
    setImportWarning(null);
    try {
      const warnings: string[] = [];
      if (code0.trim()) {
        try {
          const res = await importLineupCode(code0);
          const importedTeam = teamFromImport(t('self_battle_team1'), res.pets, res.resonanceMagic, res.randomSlots, res.slotViews);
          setTeam0(importedTeam);
          warnings.push(...res.warnings.map((w) => `${t('self_battle_team1')}: ${w}`));
        } catch (e) {
          setImportWarning(`${t('self_battle_team1')} ${t('import_failed')}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (code1.trim()) {
        try {
          const res = await importLineupCode(code1);
          const importedTeam = teamFromImport(t('self_battle_team2'), res.pets, res.resonanceMagic, res.randomSlots, res.slotViews);
          setTeam1(importedTeam);
          warnings.push(...res.warnings.map((w) => `${t('self_battle_team2')}: ${w}`));
        } catch (e) {
          setImportWarning(`${t('self_battle_team2')} ${t('import_failed')}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (warnings.length > 0) setImportWarning(warnings.join('; '));
    } finally {
      setIsImporting(false);
    }
  };

  /** 阵容码导入组装 Team（6 槽补空；随机精灵位落 slotType='random'，对齐 TeamEditPage applyImportPreview：
   *  2026-09-28 起按 slotViews 解码顺序落槽，缺失精灵占空槽不前移） */
  const teamFromImport = (
    name: string,
    pets: Team['slots'][number]['pet'][],
    magicName: string | null,
    randomSlots: Array<{ randomType: string | null }> = [],
    slotViews: LineupImportResult['slotViews'] = [],
  ): Team => {
    const magicId = magicName ? magicIdOf(magicName) : null;
    let petCursor = 0;
    let randomCursor = 0;
    return {
      id: `code_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name,
      slots: Array.from({ length: 6 }, (_, i) => {
        const slotId = `slot_${Date.now()}_${i}`;
        const view = slotViews[i];
        if (view?.kind === 'pet') {
          return { slotId, pet: pets[petCursor++], slotType: 'normal' as const, randomType: null };
        }
        if (view?.kind === 'random') {
          const r = randomSlots[randomCursor++];
          if (r) return { slotId, pet: null, slotType: 'random' as const, randomType: r.randomType };
        }
        return { slotId, pet: null, slotType: 'normal' as const, randomType: null };
      }),
      magicId,
      tags: [],
      description: t('self_battle_lineup_code_import'),
      updatedAt: Date.now(),
    };
  };

  /** 共鸣魔法枚举名 → 道具 ID（对齐 /data/resonance_magics.json 的 item_id） */
  const magicIdOf = (name: string): number | null => {
    switch (name) {
      case 'photosynthesisHeal': return 104001;
      case 'willpowerEnhance': return 104002;
      case 'evolutionPower': return 104007;
      default: return null;
    }
  };

  // ── 快速填充（上局阵容配置）──
  const quickFill = () => {
    if (!lastBattle) return;
    setTeam0(lastBattle.team0);
    setTeam1(lastBattle.team1);
  };

  // ── 重演上局（有历史快照：直接进入只读回放，对齐 Flutter 重演上局只读语义；
  //    旧数据无快照：回填双方队伍回首发阶段重开）──
  const replayFromLastRef = useRef(false);
  const replayLast = () => {
    if (!lastBattle) return;
    setTeam0(lastBattle.team0);
    setTeam1(lastBattle.team1);
    if (lastBattle.snapshots && lastBattle.snapshots.length > 0) {
      // 只读回放：恢复快照序列，回放条仅遍历历史快照（不重跑引擎）
      replayFromLastRef.current = true;
      commitSnapshots(lastBattle.snapshots);
      setReplayIndex(lastBattle.snapshots.length - 1);
      setReplayMode(true);
      setIsAutoReplaying(false);
      setPhase('battle');
      return;
    }
    replayFromLastRef.current = false;
    setStarter0(null);
    setStarter1(null);
    setPhase('starter');
  };

  // ── 开始对战（setup → starter）──
  const startBattle = () => {
    if (!team0 || !team1) return;
    setStarter0(null);
    setStarter1(null);
    setPhase('starter');
  };

  // ── 确认首发 → 进入 battle ──
  const confirmStarter = () => {
    if (starter0 == null || starter1 == null || !team0 || !team1) return;
    try {
      battleEnd();
      const myPets = teamToWasmPets(team0);
      const enemyPets = teamToWasmPets(team1);
      // 2026-12-25（用户反馈：左右互搏找不到释放共鸣魔法选项）：
      // 共鸣魔法由引擎按快照 `my_resonance_magic`/`enemy_resonance_magic` 初始化
      // side.resonance_uses_left；此前未透传 ⇒ 次数恒 0 ⇒ BattlePhase 的共鸣入口永不显示。
      // 组装单点见 buildSelfCombatStartSnapshot（自带单测）。
      const snap = buildSelfCombatStartSnapshot({
        myPets,
        enemyPets,
        starter0,
        starter1,
        homeSideIdx,
        team0MagicId: team0.magicId,
        team1MagicId: team1.magicId,
      });
      // 「狂欢开始」随机精灵池（issue #522 契约）：任一侧持有者才注入；无持有者省略键
      //（快照缺省 = 无池，引擎安全降级）。候选培养字段契约见 randomTeamGenerator。
      const carnivalPool = maybeBuildRandomPetPool([...myPets, ...enemyPets], catalog, skillMap);
      if (carnivalPool.length > 0) snap.random_pet_pool = carnivalPool;
      const init = battleStart(snap, 'Free');
      commitSnapshots([init]);
      // ADR-027：初始化回合采集（基线回)return 0
      initTurnRecorder(snap, init);
      setReplayMode(false);
      setReplayIndex(0);
      replayFromLastRef.current = false;
      setSideAction0(defaultSideAction());
      setSideAction1(defaultSideAction());
      // 存上局（快速填体重演用；快照序列随回合推进持续更新）
      const last: LastBattle = { team0, team1, turnCount: 0, snapshots: [init] };
      sessionStorage.setItem(LAST_BATTLE_KEY, JSON.stringify(last));
      setLastBattle(last);
      setPhase('battle');
      setInitError(null);
    } catch (e) {
      setInitError(t('battle_init_failed_with_error', { error: e instanceof Error ? e.message : String(e) }));
    }
  };

  /** 玩家选择精灵替换后恢复对局 */
  // ── 执行回合（双方手动互搏） ──
  const executeTurn = () => {
    if (!engineReady || finished || snapshots.length === 0) return;
    try {
      const buildAction = (a: SideActionState) => {
        const base = a.isSwitch
          ? { type: 'switch_pet' as const, pet_index: a.switchTarget, use_resonance: a.useResonance }
          : { type: 'use_skill' as const, skill_index: a.skillIdx, use_resonance: a.useResonance, skill_choice: a.skillChoice };
        // 共鸣确认分步：武装共鸣且勾选确认 → 顶层暂停标志（引擎 2.1 生效后暂停）
        return a.useResonance && resonancePauseConfirm
          ? { ...base, pause_after_resonance: true }
          : base;
      };
      const next = battleStepBoth(buildAction(sideAction0), buildAction(sideAction1));
      const nextArr = [...snapshotsRef.current, next];
      commitSnapshots(nextArr);
      // ADR-027：采集本回合（双方动作 + 事件增量上传）
      // 解析本回合新增日志中的关键事件（强制换人/首领化阵亡；对齐 Flutter 暂停 banner 信息）
      const prevLogLen = snapshotsRef.current.length > 1 ? snapshotsRef.current[snapshotsRef.current.length - 2].log.length : 0;
      setTurnEvents(detectTurnEvents(next.log.slice(prevLogLen)));
      // 暂停-恢复：引擎等待玩家选择替换精灵（阵亡）脱离换人）→ 弹选择面板
      if (next.pending) setPendingChoice(next.pending);
      // 对局结束：未配置共鸣魔法时保存对局记录（对齐 Flutter battles 表；只保存一次）+ 上传
      if (next.finished && !savedRef.current) {
        savedRef.current = true;
        saveBattleRecordFull(next);
        finishBattleUpload(next);
      }
      setSideAction0(defaultSideAction());
      setSideAction1(defaultSideAction());
      // 更新上局（含完整快照序列，重演上局直接进入回放模式）
      const last = lastBattle;
      if (last) {
        const updated: LastBattle = { ...last, turnCount: next.turn, snapshots: nextArr };
        sessionStorage.setItem(LAST_BATTLE_KEY, JSON.stringify(updated));
        setLastBattle(updated);
      }
    } catch (e) {
      setInitError(t('self_battle_turn_execute_failed'));
    }
  };

  /** 玩家选择替换精灵后恢复对局（暂从云端恢复协议，对齐 Flutter 强制换人弹窗）
   *  恢复后引擎继续执行剩余回合阶段；若再次暂停（另一只精灵脱离阵容）则继续弹选择精灵 */
  const resolveSwitchChoice = (petIndex: number) => {
    try {
      const snap = battleResolveSwitch(petIndex);
      const nextArr = [...snapshotsRef.current, snap];
      commitSnapshots(nextArr);
      // ADR-027：采集本回合后续段（同一 turn_no 事件追加、特征取最新）
      recordTurn(snap);
      // ADR-082 记录模式：暂停恢复后收尾本回合（真值注入+步骤落账+回合推进）
      if (assistantMode && inflightStepRef.current) {
        const step = { ...inflightStepRef.current, resolves: [...inflightStepRef.current.resolves, { kind: 'switch' as const, side: snap.pending?.side_idx ?? 0, value: petIndex }] };
        if (snap.pending) {
          inflightStepRef.current = step;
          setPendingChoice(snap.pending);
          return;
        }
        finalizeManualRound(step, snap);
        return;
      }
      // 恢复后可能再次暂停（同回合后续阵容脱离）→ 继续弹选择
      setPendingChoice(snap.pending ?? null);
      // 恢复后对局结束 未配置共鸣魔法，是否保存对局记录（只保存一次）+ 上传
      if (snap.finished && !savedRef.current) {
        savedRef.current = true;
        saveBattleRecordFull(snap);
        finishBattleUpload(snap);
      }
      // 更新上局快照序列（换人恢复也是回合推进的一部分）
      const last = lastBattle;
      if (last) {
        const updated: LastBattle = { ...last, turnCount: snap.turn, snapshots: nextArr };
        sessionStorage.setItem(LAST_BATTLE_KEY, JSON.stringify(updated));
        setLastBattle(updated);
      }
    } catch (e) {
      setInitError(t('self_battle_switch_resolve_failed'));
      setPendingChoice(null);
    }
  };

  /** 玩家重新选择本回合技能后恢复对局（夺目额外技能重选暂从云端恢复，对齐 Flutter 暂停 banner）
   *  技能索引可指向新授予的额外技能（原技能之外的第 4~6 个） */
  const resolveSkillReselect = (sideIdx: number, skillIndex: number) => {
    try {
      const snap = battleResolveSkillReselect(sideIdx, skillIndex);
      const nextArr = [...snapshotsRef.current, snap];
      commitSnapshots(nextArr);
      // ADR-082 记录模式：暂停恢复后收尾本回合
      if (assistantMode && inflightStepRef.current) {
        const step = { ...inflightStepRef.current, resolves: [...inflightStepRef.current.resolves, { kind: 'skill_reselect' as const, side: sideIdx, value: skillIndex }] };
        if (snap.pending) {
          inflightStepRef.current = step;
          setPendingChoice(snap.pending);
          return;
        }
        finalizeManualRound(step, snap);
        return;
      }
      // 恢复后可能再次暂停（换人 / 再次夺目授技）→ 继续弹选择
      setPendingChoice(snap.pending ?? null);
    } catch (e) {
      setInitError(t('battle_init_failed_with_error', { error: e instanceof Error ? e.message : String(e) }));
      setPendingChoice(null);
    }
  };

  /** 玩家选择进化方向后恢复对局（分支进化方向暂从云端恢复，对齐 Flutter 进化方向弹窗）
   *  方向索引指向 pendingChoice.directions；方向名缺失时传 0（引擎兜底默认进化） */
  const resolveEvolution = (sideIdx: number, choice: number) => {
    try {
      const snap = battleResolveEvolution(sideIdx, choice);
      const nextArr = [...snapshotsRef.current, snap];
      commitSnapshots(nextArr);
      // ADR-082 记录模式：暂停恢复后收尾本回合
      if (assistantMode && inflightStepRef.current) {
        const step = { ...inflightStepRef.current, resolves: [...inflightStepRef.current.resolves, { kind: 'evolution' as const, side: sideIdx, value: choice }] };
        if (snap.pending) {
          inflightStepRef.current = step;
          setPendingChoice(snap.pending);
          return;
        }
        finalizeManualRound(step, snap);
        return;
      }
      // 恢复后可能再次暂停（换人 / 夺目授技 / 再次进化）→ 继续弹选择
      setPendingChoice(snap.pending ?? null);
    } catch (e) {
      setInitError(t('battle_init_failed_with_error', { error: e instanceof Error ? e.message : String(e) }));
      setPendingChoice(null);
    }
  };

  // ── 重置（对齐 Flutter _reset 回战斗开始；assistant 模式用同一快照重开）──
  const resetBattle = () => {
    try {
      battleEnd();
    } catch {
      // ignore
    }
    replayFromLastRef.current = false;
    setReplayMode(false);
    setReplayIndex(0);
    setIsAutoReplaying(false);
    setSideAction0(defaultSideAction());
    setSideAction1(defaultSideAction());
    setAdviceText(null);
    setAdvice(null);
    setAdviceOpen(false);
    setDamagePreview([]);
    setSpeedLineData(null);
    setTurnEvents([]);
    setTurnLog([]);
    setFullLogOpen(false);
    setPendingChoice(null);
    setLogSelectMode(false);
    setLogSelected(new Set());
    savedRef.current = false;
    // ADR-082：记录模式状态整体重置（新对局）
    commitManualSteps([]);
    revealedByPetRef.current = new Map();
    setRevealedByPet(new Map());
    setManualRound(1);
    setManualSettled(null);
    inflightStepRef.current = null;
    advisorUsedRef.current = false;
    // 战斗助手对局：用同一快照重开（记录模式，不经 setup/starter）
    if (assistantMode && assistantSnapRef.current) {
      try {
        const init = battleStart(assistantSnapRef.current, 'Free');
        commitSnapshots([init]);
        // ADR-027：重开同样重置回合采集（同一快照，新对局中）
        initTurnRecorder(assistantSnapRef.current, init);
        setPhase('battle');
        return;
      } catch (e) {
        setInitError(t('battle_init_failed_with_error', { error: e instanceof Error ? e.message : String(e) }));
        return;
      }
    }
    commitSnapshots([]);
    setStarter0(null);
    setStarter1(null);
    setPhase('starter');
  };

  // ── AI 军师建议（assistant 模式核心：对队伍1 = side 0 给出建议；ADR-073 批1~4 结构化面板）──
  const renderI18nText = (a: I18nText) => t(a.key, a.params);
  const requestAdvice = () => {
    const snap = displaySnapshot;
    if (!snap || finished || isAnalyzingAdvice || replayMode || pendingChoice) return;
    advisorUsedRef.current = true; // ADR-082：军师指导口径（上传 assistantGuided）
    setIsAnalyzingAdvice(true);
    setAdvice(null);
    setTimeout(() => {
      const side0 = snap.sides[0];
      const side1 = snap.sides[1];
      const myPet = side0.pets[side0.current_idx];
      const enemyPet = side1 ? side1.pets[side1.current_idx] : null;
      // 存活替补（兜底建议 / 备选枚举共用）
      const switchOptions = side0.pets
        .map((p, i) => ({ p, i }))
        .filter(({ p, i }) => !p.fainted && i !== side0.current_idx);
      let recommendation = '';
      let reason = '';
      let recommendationWinRate: number | undefined;
      let recommendationVisits: number | undefined;
      let actionRows: AdviceActionRow[] | undefined;
      try {
        // 真实 MCTS 统计优先：每动作胜率 + GTO 频率(visits 占比)。
        // winRate 是 Rust 闸门后的值（访问数不足 = null）——本页不判断样本够不够，
        // 样本不足时面板显示访问次数与「样本不足」（ADR-460 D4；用户 2026-12-07：单合法动作
        // 也要显示真实胜率，不出写死的 100%）。
        const stats = searchActionStatsOnSession(0, 'Free');
        if (stats.length > 0) {
          actionRows = mapAdviceActionRows(stats, (action) =>
            renderI18nText(generateAdvice(action, side0.pets, myPet)),
          );
          const top = actionRows[0];
          recommendation = top.text;
          recommendationWinRate = top.winRate ?? undefined;
          recommendationVisits = top.visits;
          reason = t('local_ai_battle_reason_mcts_stats');
        } else {
          // P1-15：会话态搜索（当前 assistant 对局会话即引擎会话，全保真；
          // pet_index 以引擎队伍原顺序 sides[0].pets 为索引）
          const best = searchBestActionOnSession(0, 'Free');
          recommendation = best
            ? renderI18nText(generateAdvice(best, side0.pets, myPet))
            : t('self_battle_advice_empty');
          reason = t('local_ai_battle_reason_mcts_search');
        }
      } catch {
        // MCTS 异常：应用版本地启发式兜底
        recommendation = myPet
          ? renderI18nText(localFallbackAdvice(myPet, switchOptions))
          : t('ai_advice_no_operable_pet');
        reason = t('local_ai_battle_reason_fallback');
      }
      // 敌方预测 + 博弈倾向（真实引擎导出；导出异常/无数据 → null，面板按「数据不足」占位）
      let enemyPrediction: AiAdvice['enemyPrediction'] = null;
      let enemyTendency: AiAdvice['enemyTendency'] = null;
      let boundedExploit: AiAdvice['boundedExploit'] = null;
      try {
        const ep = battleEnemyPredictionSummary('Free');
        if (ep && ep.predictions.length > 0) {
          enemyPrediction = {
            confidence: ep.confidence,
            predictions: ep.predictions.map((p) => ({
              name: p.name,
              probability: p.probability,
              threat: p.threat_level,
            })),
          };
        }
        const em = battleEnemyModelSummary();
        if (em) {
          enemyTendency = {
            primary: em.tendency.primary_style_label,
            primaryProbability: em.tendency.primary_probability,
            secondary: em.tendency.secondary_style_label,
            secondaryProbability: em.tendency.secondary_probability,
            confidenceKey: em.tendency.confidence,
            confidenceLabel: em.tendency.confidence_label,
            suggestion: em.tendency.suggestion,
          };
          // ADR-590：有界剥削读数（enemy_model_summary additive 键；旧产物/关闭缺省无键；
          // 面板只在 gate_open 时渲染行，这里只要键存在就透传）。
          // additive 键在 wasm d.ts 的 EnemyModelSummaryView 上尚未声明，经 unknown 断言读取。
          const be = (em as unknown as Record<string, unknown>).bounded_exploit as
            | AiAdvice['boundedExploit']
            | undefined;
          if (be) {
            boundedExploit = be;
          }
        }
      } catch {
        // 保持 null（面板显示占位），不影响我方建议主流程
      }
      // 备选：优先取统计表中非推荐动作；无统计时回退真实可枚举（其他可用技能 / 健康替补）
      const alternatives: string[] =
        actionRows && actionRows.length > 1 ? actionRows.slice(1, 4).map((r) => r.text) : [];
      if (!actionRows || actionRows.length <= 1) {
        if (myPet) {
          for (const s of myPet.skills) {
            if (s.energy_cost <= myPet.energy && !recommendation.includes(s.name) && alternatives.length < 2) {
              alternatives.push(t('local_ai_battle_alt_skill', { name: s.name, cost: s.energy_cost }));
            }
          }
        }
        for (const { p } of switchOptions) {
          if (!recommendation.includes(p.name) && alternatives.length < 3) {
            alternatives.push(t('local_ai_battle_alt_switch', { name: p.name }));
          }
        }
      }
      // 风险：真实规则提醒
      const risks: string[] = [];
      if (myPet && myPet.max_hp > 0 && myPet.hp / myPet.max_hp < 0.3) {
        risks.push(t('local_ai_battle_risk_my_low_hp'));
      }
      if (enemyPet && enemyPet.max_hp > 0 && enemyPet.hp / enemyPet.max_hp < 0.3) {
        risks.push(t('local_ai_battle_risk_enemy_low_hp'));
      }
      const myState = myPet
        ? t('local_ai_battle_pet_state', {
            name: myPet.name,
            hp: myPet.hp,
            maxHp: myPet.max_hp,
            energy: myPet.energy,
            energyCap: myPet.energy_cap,
          })
        : t('local_ai_battle_no_active_pet');
      const enemyState = enemyPet
        ? t('local_ai_battle_pet_state_enemy', { name: enemyPet.name, hp: enemyPet.hp, maxHp: enemyPet.max_hp })
        : t('local_ai_battle_none');
      const summary = t('local_ai_battle_advice_summary', {
        round: snap.natural_round,
        myAlive: side0.pets.filter((p) => !p.fainted).length,
        myTotal: side0.pets.length,
        enemyAlive: side1 ? side1.pets.filter((p) => !p.fainted).length : 0,
        enemyTotal: side1 ? side1.pets.length : 0,
        myPet: myState,
        enemyPet: enemyState,
      });
      setAdvice({
        summary,
        recommendation,
        reason,
        recommendationWinRate,
        recommendationVisits,
        actionRows,
        alternatives,
        risks,
        turn: snap.turn,
        enemyPrediction,
        enemyTendency,
        boundedExploit,
      });
      // ADR-073 批2/批4：伤害预估（会话态引擎预览）+ 速度线（sidecar 形态 → 我方确定值/敌方图鉴区间）
      setDamagePreview(battlePreviewSkillDamages(0));
      const speedSide = speedSideRef.current;
      setSpeedLineData(speedSide ? buildSpeedLineData(speedSide.myEntries, speedSide.enemyForms) : null);
      setAdviceOpen(true);
      setIsAnalyzingAdvice(false);
    }, 60);
  };

  // ── 进入回放 ──
  const enterReplay = () => {
    if (snapshots.length <= 0) return;
    setIsAutoReplaying(false);
    setReplayIndex(snapshots.length - 1);
    setReplayMode(true);
  };
  const exitReplay = () => {
    setIsAutoReplaying(false);
    setReplayMode(false);
    // 重演上局进入的只读回放：退出回放 = 结束重演（引擎无对应会话，不可续打），
    // 走重置回首发阶段（双方队伍已回填，可直接确认首发重开）
    if (replayFromLastRef.current) {
      replayFromLastRef.current = false;
      resetBattle();
    }
  };

  // ── 导出调试信息到剪贴板 ──
  const exportToClipboard = async () => {
    try {
      const lines: string[] = [];
      if (team0) {
        try {
          const r = await exportLineupCode(team0, catalog, Array.from(skillMap.values()));
          lines.push(t('self_battle_export_lineup_section'), t('self_battle_export_me', { code: r.code }), '');
        } catch {
          // 阵容码导出失败不阻断
        }
      }
      if (team1) {
        try {
          const r = await exportLineupCode(team1, catalog, Array.from(skillMap.values()));
          lines.push(t('self_battle_export_me', { code: r.code }), '');
        } catch {
          // ignore
        }
      }
      const snap = displaySnapshot;
      if (snap) {
        lines.push(
          t('self_battle_export_state_section'),
          t('self_battle_export_phase', { phase: replayMode ? 'replay' : phase }),
          t('self_battle_export_turn', { turn: snap.turn }),
        );
        lines.push(
          t('self_battle_export_home_side', {
            side: snap.home_side_idx == null
              ? t('self_battle_home_unset')
              : snap.home_side_idx === 0 ? t('self_battle_team1') : t('self_battle_team2'),
          }),
        );
        lines.push(t('self_battle_export_weather', { weather: snap.weather, turns: snap.weather_turns > 0 ? `(${snap.weather_turns})` : '' }));
        lines.push(
          t('self_battle_export_lives', {
            team1: t('self_battle_team1'),
            lives1: side0?.lives ?? 0,
            team2: t('self_battle_team2'),
            lives2: side1?.lives ?? 0,
          }),
          '',
        );
        if (winner != null) {
          lines.push(t('self_battle_export_winner', { side: t(winner === 0 ? 'self_battle_team1' : 'self_battle_team2') }), '');
        }
        if (snap.log.length > 0) {
          // 选择模式：仅导出选中行（对齐 Flutter 导出选中内容 📋 导出后清空选择）
          if (logSelectMode && logSelected.size > 0) {
            lines.push(t('self_battle_export_selected_log'));
            snap.log.forEach((l, i) => {
              if (logSelected.has(i)) lines.push(`[${i}] ${l}`);
            });
            setLogSelected(new Set());
            setLogSelectMode(false);
          } else {
            lines.push(t('self_battle_export_all_log'));
            lines.push(...snap.log);
          }
        }
      }
      await navigator.clipboard.writeText(lines.join('\n'));
      toast(t('self_battle_export_success'), 'success');
    } catch {
      toast(t('export_failed'), 'error');
    }
  };

  // ── Bug 上报（对齐 Flutter BugReportDialog：场景分类 + 描述必填 + 复制剪贴板降级） ──
  const [bugReportOpen, setBugReportOpen] = useState(false);
  const bugReport = () => setBugReportOpen(true);

  // ── 加载/错误──
  if (loading) {
    return (
      <div style={{ padding: spacing.xl }}>
        <h1 data-testid="self_title" style={{ ...typography.h2, color: colors.text }}>{t('showdown_self_battle')}</h1>
        <div style={{ ...typography.body, color: colors.textSecondary, marginTop: spacing.md }}>{t('battle_initializing')}</div>
      </div>
    );
  }
  if (initError && phase !== 'battle') {
    return (
      <div style={{ padding: spacing.xl }}>
        <h1 data-testid="self_title" style={{ ...typography.h2, color: colors.text }}>{t('showdown_self_battle')}</h1>
        <div style={{ ...typography.body, color: colors.error, marginTop: spacing.md }}>{initError}</div>
      </div>
    );
  }
  if (!engineReady) {
    return (
      <div style={{ padding: spacing.xl }}>
        <h1 data-testid="self_title" style={{ ...typography.h2, color: colors.text }}>{t('showdown_self_battle')}</h1>
        <div style={{ ...typography.body, color: colors.textSecondary, marginTop: spacing.md }}>{t('battle_engine_not_ready')}</div>
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.xl }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: spacing.lg }}>
        <h1 data-testid="self_title" style={{ ...typography.h2, color: colors.text }}>
          {assistantMode ? t('battle_assistant_title') + ' · ' + t('battle_assistant_start_battle') : t('showdown_self_battle')}
        </h1>
        {phase !== 'setup' && (
          <span data-testid="self_turn" style={{ ...typography.bodySmall, color: colors.textSecondary }}>
            {displaySnapshot?.turn ?? 0} {t('self_battle_turn_unit')}
          </span>
        )}
      </div>

      {/* 2026-10-05 修：battle 相位下初始化错误此前完全不可见（快照缺失/引擎异常 → 无声空壳），
          加错误横幅常显（不阻塞页面其余部分渲染）。 */}
      {initError && phase === 'battle' && (
        <div
          data-testid="battle_init_error_banner"
          style={{
            marginBottom: spacing.md,
            padding: '10px 14px',
            borderRadius: borderRadius.r10,
            border: `1px solid ${colors.error}`,
            background: tint(colors.error, 8),
            color: colors.error,
            fontSize: 13,
            lineHeight: 1.6,
          }}
        >
          {initError}
        </div>
      )}

      {/* 共鸣确认分步横幅：最后一份快照带 pause_after_resonance → 暂停中，
          本回合重选技能后再次「执行回合」（不带标志）即确认恢复 */}
      {phase === 'battle' && displaySnapshot?.pause_after_resonance === true && (
        <div
          data-testid="self_resonance_pause_banner"
          style={{
            marginBottom: 12,
            padding: '10px 14px',
            borderRadius: borderRadius.lg,
            border: '1px solid #0d9488',
            background: 'rgba(13, 148, 136, 0.08)',
            fontSize: 13,
            color: '#0d9488',
            fontWeight: 600,
          }}
        >
          {t('battle_resonance_pause_banner')}
        </div>
      )}

      {phase === 'setup' && (
        <SetupPhase
          team0={team0}
          team1={team1}
          code0={code0}
          code1={code1}
          isImporting={isImporting}
          importWarning={importWarning}
          errorMessage={initError}
          homeSideIdx={homeSideIdx}
          teams={teams}
          magicNameById={magicNameById}
          hasLastBattle={lastBattle != null}
          hasReplayableHistory={Boolean(lastBattle?.snapshots && lastBattle.snapshots.length > 1)}
          lastBattleTurnCount={lastBattle?.turnCount ?? null}
          onCodeChange0={setCode0}
          onCodeChange1={setCode1}
          onImportBoth={importBoth}
          onSelectTeam={(side) => setTeamSelectSide(side)}
          onQuickFill={quickFill}
          onSetHomeSide={setHomeSideIdx}
          onReplayLast={replayLast}
          onStart={startBattle}
        />
      )}

      {phase === 'starter' && (
        <StarterPhase
          team0={team0}
          team1={team1}
          starter0={starter0}
          starter1={starter1}
          catalog={catalog}
          errorMessage={initError}
          onSelect0={setStarter0}
          onSelect1={setStarter1}
          onConfirm={confirmStarter}
        />
      )}

      {phase === 'battle' && (
        <div>
          {replayMode && <ReplayBanner onExit={exitReplay} />}
          {replayMode && (
            /* P2-5（2026-09-16 三端同步对齐 debug_battle_replay_controls：步进/拖动跳转
                前先暂停自动播放，否则跳转目标会被自动步进立即覆盖） */
            <ReplayBar
              currentStep={replayIndex}
              totalSteps={Math.max(0, snapshots.length - 1)}
              canBackward={replayIndex > 0}
              canForward={replayIndex < snapshots.length - 1}
              isAutoReplaying={isAutoReplaying}
              speed={replaySpeed}
              onStepBackward={() => { setIsAutoReplaying(false); setReplayIndex((i) => Math.max(0, i - 1)); }}
              onStepForward={() => { setIsAutoReplaying(false); setReplayIndex((i) => Math.min(snapshots.length - 1, i + 1)); }}
              onToggleAuto={() => setIsAutoReplaying((v) => !v)}
              onJumpToStep={(s) => { setIsAutoReplaying(false); setReplayIndex(Math.max(0, Math.min(snapshots.length - 1, s))); }}
              onSetSpeed={setReplaySpeed}
            />
          )}
          {displaySnapshot && assistantMode && !replayMode && (
            /* ADR-082 记录模式：真值源 = 用户录入（替换悬浮助手的协议真值链），
               军师基于「与现实同步的引擎状态」给建议；回放态仍走 BattlePhase 视图 */
            <div>
              <div style={{ display: 'flex', gap: 8, marginBottom: spacing.sm, flexWrap: 'wrap' }}>
                {/* CORR-BATTLE-006：军师入口仅战斗助手域可见（记录模式 = 战斗助手本体） */}
                <button
                  type="button"
                  data-testid="manual_advisor_btn"
                  onClick={requestAdvice}
                  disabled={finished || isAnalyzingAdvice || pendingChoice != null}
                  style={{
                    padding: '6px 14px',
                    borderRadius: borderRadius.md,
                    border: `1px solid ${colors.primary}`,
                    background: colors.surface,
                    color: colors.primary,
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: finished || isAnalyzingAdvice ? 'default' : 'pointer',
                    opacity: finished || isAnalyzingAdvice ? 0.6 : 1,
                  }}
                >
                  {isAnalyzingAdvice ? t('self_battle_ai_analyzing') : '🤖 ' + t('local_ai_battle_ai_suggestion')}
                </button>
                <button
                  type="button"
                  data-testid="manual_reset_btn"
                  onClick={resetBattle}
                  style={{
                    padding: '6px 14px',
                    borderRadius: borderRadius.md,
                    border: `1px solid ${colors.border}`,
                    background: colors.surface,
                    color: colors.textSecondary,
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  {t('self_battle_reset')}
                </button>
              </div>
              <ManualRecordPhase
                snapshot={displaySnapshot}
                catalog={catalog}
                skillMap={skillMap}
                enemyForms={(speedSideRef.current?.enemyForms ?? []).map((f) => ({ petName: f.petName, formName: f.formName }))}
                revealedByPet={revealedByPet}
                magicNameById={magicNameById}
                roundNo={manualRound}
                canUndoRound={manualSteps.length > 0 && inflightStepRef.current == null}
                onCommit={manualCommit}
                onUndoRound={manualUndoRound}
                onSettle={manualSettle}
                settled={manualSettled != null}
                asideSlot={
                  manualSpeedLine ? (
                    <HarmonyCard style={{ height: '100%' }}>
                      <div style={{ padding: spacing.sm, height: '100%' }}>
                        <div style={{ fontSize: 12, fontWeight: 700, color: colors.textSecondary, marginBottom: 6 }}>
                          {t('battle_assistant_speed_title')}
                        </div>
                        <SpeedLineChart
                          data={manualSpeedLine}
                          testId="manual_speed_chart"
                          testedByEnemy={testedByEnemy}
                          commonSpeedByForm={commonSpeedByForm}
                        />
                      </div>
                    </HarmonyCard>
                  ) : undefined
                }
              />
              {/* 2026-10-04 用户口径：回合日志只显示已记录回合（ManualRecordPhase 内置摘要卡），
                  引擎结算日志不再呈现（近似投影对用户无消费价值，数据仍在 events 上传轨） */}
            </div>
          )}
          {displaySnapshot && (!assistantMode || replayMode) && (
            <BattlePhase
              snapshot={displaySnapshot}
              side0={side0}
              side1={side1}
              pet0={pet0}
              pet1={pet1}
              finished={finished}
              winner={winner}
              statsCollapsed={statsCollapsed}
              logCollapsed={logCollapsed}
              onToggleStats={toggleStatsCollapsed}
              onToggleLog={toggleLogCollapsed}
              sideAction0={sideAction0}
              sideAction1={sideAction1}
              getChoiceDescription={getChoiceDescription}
              hasResonance0={team0?.magicId != null}
              hasResonance1={team1?.magicId != null}
              paused0={pendingChoice != null && pendingChoice.side_idx === 0}
              paused1={pendingChoice != null && pendingChoice.side_idx === 1}
              onChangeAction0={(patch) => setSideAction0((s) => ({ ...s, ...patch }))}
              onChangeAction1={(patch) => setSideAction1((s) => ({ ...s, ...patch }))}
              onExecuteTurn={executeTurn}
              onReset={resetBattle}
              resonancePauseConfirm={resonancePauseConfirm}
              onToggleResonancePauseConfirm={() => setResonancePauseConfirm((v) => !v)}
              onExport={exportToClipboard}
              onEnterReplay={enterReplay}
              onBugReport={bugReport}
              onOpenFullLog={() => setFullLogOpen(true)}
              markLabels={MARK_LABELS}
              adviceText={adviceText}
              isAnalyzingAdvice={isAnalyzingAdvice}
              onRequestAdvice={requestAdvice}
              /* CORR-BATTLE-006：AI 建议入口仅战斗助手模拟（?assistant=1）可见；
                 左右互搏本体属「对战进行中的界面」，不得出现 AI 军师入口 */
              showAdvisor={assistantMode}
              turnEvents={turnEvents}
              motion={motionState}
              logSelectMode={logSelectMode}
              logSelected={logSelected}
              onToggleLogSelectMode={() => {
                setLogSelectMode((v) => !v);
                if (logSelectMode) setLogSelected(new Set());
              }}
              onEnterLogSelectMode={() => {
                // 长按日志行进入选择模式（对齐 Flutter 长按多选；进入时清空旧选中）
                setLogSelectMode(true);
                setLogSelected(new Set());
              }}
              onToggleLogSelect={(i) =>
                setLogSelected((prev) => {
                  const next = new Set(prev);
                  if (next.has(i)) next.delete(i);
                  else next.add(i);
                  return next;
                })
              }
              replayMode={replayMode}
            />
          )}

          {/* B6：精灵详情面板（双方 6 只 HP/状态总览 chips + InfoPanel 6 分区；
              互搏页此前未接任何 side info，此处用引擎快照直接投影） */}
          {displaySnapshot && (side0 || side1) && (
            <HarmonyCard style={{ marginTop: spacing.md }}>
              <div data-testid="self_info_panel_card" style={{ padding: spacing.sm }}>
                <div style={{ ...typography.bodySmall, fontWeight: 700, color: colors.textSecondary, marginBottom: 6 }}>{t('self_battle_pet_details')}</div>
                {([0, 1] as const).map((sideIdx2) => {
                  const side = sideIdx2 === 0 ? side0 : side1;
                  if (!side) return null;
                  const selectedIdx = infoSel && infoSel.side === sideIdx2 ? infoSel.petIdx : side.current_idx;
                  return (
                    <div key={sideIdx2} style={{ marginBottom: sideIdx2 === 0 ? 8 : 0 }}>
                      <div style={{ fontSize: 11, color: sideIdx2 === 0 ? colors.primary : colors.error, marginBottom: 4, fontWeight: 600 }}>
                        {sideIdx2 === 0 ? t('self_battle_team1') : t('self_battle_team2')}
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {side.pets.map((p, i) => {
                          const selected = i === selectedIdx;
                          return (
                            <button
                              key={`${sideIdx2}-${p.instance_id}`}
                              data-testid={`self_info_pet_${sideIdx2}_${i}`}
                              onClick={() => setInfoSel({ side: sideIdx2, petIdx: i })}
                              style={{
                                padding: '4px 10px',
                                borderRadius: borderRadius.round,
                                border: `1.5px solid ${selected ? (sideIdx2 === 0 ? colors.primary : colors.error) : colors.border}`,
                                background: selected ? colors.primarySoft : colors.surfaceSecondary,
                                color: p.fainted ? colors.textTertiary : colors.text,
                                fontSize: 12,
                                cursor: 'pointer',
                                opacity: p.fainted ? 0.6 : 1,
                              }}
                            >
                              {p.name}
                              {i === side.current_idx ? ' ✓' : ''}
                              {p.fainted ? t('self_battle_fainted_suffix') : ''}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
                {(() => {
                  const selSideIdx = infoSel?.side ?? 0;
                  const selSide = selSideIdx === 0 ? side0 : side1;
                  if (!selSide) return null;
                  const idx = infoSel && infoSel.side === selSideIdx ? infoSel.petIdx : selSide.current_idx;
                  const selPet = selSide.pets[idx];
                  if (!selPet) return null;
                  const oppSideInfo = selSideIdx === 0 ? side1 : side0;
                  const oppPetInfo = oppSideInfo ? oppSideInfo.pets[oppSideInfo.current_idx] : null;
                  return (
                    <div style={{ marginTop: spacing.md }}>
                      <InfoPanel
                        pet={toInfoPet(selPet)}
                        isEnemy={selSideIdx === 1}
                        oppositePet={oppPetInfo ? toInfoPet(oppPetInfo) : null}
                        skillDescByName={skillDescByName}
                        traitDescByName={traitDescByName}
                        traitIconByName={traitIconByName}
                        testId="self_info_panel"
                      />
                    </div>
                  );
                })()}
              </div>
            </HarmonyCard>
          )}
        </div>
      )}

      {/* 队伍选择弹窗（从队伍库） */}
      <TeamSelectModal
        open={teamSelectSide != null}
        title={teamSelectSide === 0 ? t('self_battle_select_team1') : t('self_battle_select_team2')}
        teams={teams}
        onClose={() => setTeamSelectSide(null)}
        onSelect={(team) => {
          if (teamSelectSide === 0) setTeam0(team);
          else setTeam1(team);
          setTeamSelectSide(null);
        }}
      />

      {/* ADR-073 批1~4：结构化军师面板（仅 assistant 模式；CORR-BATTLE-006 口径同入口可见性）。
          批2 伤害预估 + 批4 速度线随面板打开时计算；批3 LLM 讲解/深度档挂底部扩展区 */}
      {assistantMode && (
        <AiAdvicePanel
          open={adviceOpen}
          onClose={() => setAdviceOpen(false)}
          advice={advice}
          damagePreview={damagePreview}
          speedLine={speedLineData ? <SpeedLineChart data={speedLineData} testId="advisor_speed_chart" /> : undefined}
          extra={
            <LlmAdvisorSection
              historyLines={displaySnapshot ? displaySnapshot.log.slice(-24) : []}
              enemyForms={speedSideRef.current?.enemyForms ?? []}
              revealedSkills={[...new Set([...revealedByPet.values()].flat())]}
              enemyConfigSource="protocol"
              myGamescript={team0?.gameScript ? JSON.stringify(team0.gameScript) : undefined}
            />
          }
        />
      )}

      {/* 强制换人选择（暂从云端恢复协议：阵容脱离战场选替换精灵，对齐 Flutter 强制换人弹窗）
          引擎暂停等待玩家选择；选择精灵后经 battleResolveSwitch 恢复执行剩余回合 */}
      {pendingChoice?.type === 'switch' && displaySnapshot && (
        <Modal open onClose={() => {}} title={t('self_battle_select_switch_pet')} maxWidth={420}>
          <div style={{ fontSize: 13, color: colors.textSecondary, marginBottom: spacing.md, lineHeight: 1.6 }}>
            {pendingChoice.pet_name} {pendingChoice.is_faint ? t('online_battle_switch_faint') : t('self_battle_left_battlefield')}
            {pendingChoice.side_idx === 0 ? t('self_battle_team1') : t('self_battle_team2')} {t('self_battle_please_select_switch')}
          </div>
          <div data-testid="pending_switch" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {pendingChoice.alive.length === 0 && (
              <div style={{ fontSize: 13, color: colors.textTertiary }}>{t('online_battle_switch_no_available')}</div>
            )}
            {pendingChoice.alive.map((idx) => {
              const p = displaySnapshot.sides[pendingChoice.side_idx]?.pets[idx];
              if (!p) return null;
              return (
                <button
                  key={idx}
                  data-testid={`pending_switch_${idx}`}
                  onClick={() => resolveSwitchChoice(idx)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: borderRadius.r10,
                    border: `1px solid ${colors.borderStrong}`,
                    background: colors.surfaceSecondary,
                    color: colors.text,
                    cursor: 'pointer',
                    fontSize: 13,
                    textAlign: 'left',
                  }}
                >
                  <span style={{ fontWeight: 600 }}>{p.name}</span>
                  <span style={{ fontSize: 12, color: colors.textSecondary }}>
                    HP:{p.hp}/{p.max_hp}
                  </span>
                </button>
              );
            })}
          </div>
        </Modal>
      )}

      {/* 夺目技能重选（暂停-恢复：首领化授予额外技能后重新选择本回合技能，对齐 Flutter 暂停 banner）
          选择后经 battleResolveSkillReselect 恢复执行剩余回合 */}
      {pendingChoice?.type === 'skill_reselect' && displaySnapshot && (
        <Modal open onClose={() => {}} title={t('self_battle_reselect_skill')} maxWidth={460}>
          <div data-testid="skill_reselect_banner" style={{ fontSize: 13, color: colors.warning, marginBottom: spacing.md, lineHeight: 1.6 }}>
            🧬 {pendingChoice.pet_name} {t('self_battle_leader_extra_skill')}          </div>
          <div data-testid="skill_reselect_list" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {(() => {
              const side = displaySnapshot.sides[pendingChoice.side_idx];
              const pet = side?.pets[side.current_idx];
              if (!pet) return <div style={{ fontSize: 13, color: colors.textTertiary }}>{t('self_battle_skill_data_missing')}</div>;
              const extraSet = new Set(pendingChoice.extra_skills);
              return pet.skills.map((s, i) => {
                const isExtra = extraSet.has(s.name);
                return (
                  <button
                    key={i}
                    data-testid={`skill_reselect_${i}`}
                    onClick={() => resolveSkillReselect(pendingChoice.side_idx, i)}
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '10px 12px',
                      borderRadius: borderRadius.r10,
                      border: `1px solid ${isExtra ? colors.warning : colors.borderStrong}`,
                      background: isExtra ? tint(colors.warning, 10) : colors.surfaceSecondary,
                      color: colors.text,
                      cursor: 'pointer',
                      fontSize: 13,
                      textAlign: 'left',
                    }}
                  >
                    <span style={{ fontWeight: 600 }}>{s.name}</span>
                    {isExtra && (
                      <span style={{ fontSize: 10, color: colors.warning, background: tint(colors.warning, 15), borderRadius: borderRadius.sm, padding: '0 4px', lineHeight: '15px' }}>
                        {t('self_battle_new_skill')}                      </span>
                    )}
                    <span style={{ fontSize: 12, color: colors.textSecondary }}>
                      {t('skill_detail_power')}:{s.power} {t('skill_detail_cost')}:{s.energy_cost}
                    </span>
                  </button>
                );
              });
            })()}
          </div>
        </Modal>
      )}

      {/* 进化方向选择（暂从云端恢复：进化之力 + 多首领形态请选择进化方向，对齐 Flutter evolution_direction_dialog 卡片式；
         选择后经 battleResolveEvolution 恢复执行剩余回合） */}
      <EvolutionDirectionModal
        open={pendingChoice?.type === 'evolution'}
        pending={pendingChoice?.type === 'evolution' ? pendingChoice : null}
        onSelect={(sideIdx, choice) => resolveEvolution(sideIdx, choice)}
      />

      {/* Bug 上报弹窗（对齐 Flutter BugReportDialog；已登录走 POST /bug-reports 服务端链路，
          未登录/提交失败降级为复制剪贴板） */}
      {bugReportOpen && displaySnapshot && (
        <BugReportDialog
          snapshotText={JSON.stringify(
            {
              turn: displaySnapshot.turn,
              weather: displaySnapshot.weather,
              winner: displaySnapshot.winner,
              finished: displaySnapshot.finished,
              sides: displaySnapshot.sides.map((s) => ({
                player_name: s.player_name,
                lives: s.lives,
                current_idx: s.current_idx,
                pets: s.pets.map((p) => ({ name: p.name, hp: p.hp, max_hp: p.max_hp, energy: p.energy, fainted: p.fainted })),
              })),
            },
            null,
            2,
          )}
          onClose={() => setBugReportOpen(false)}
        />
      )}

      {/* 完整战报（2026-10-30 回合动态分阶段呈现：结构化事件按回合+阶段分组，与
          LocalAiBattlePage 同组件同模式；文本日志面板 TurnLog 保持长按选择模式不动） */}
      <BattleLogSheet
        open={fullLogOpen}
        onClose={() => setFullLogOpen(false)}
        turns={turnLog}
        state={null}
        myPlayerId="p1"
      />
    </div>
  );
}
