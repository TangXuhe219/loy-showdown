/**
 * 本地 AI 对战页（对齐 Flutter LocalAiBattlePage · 网页版）
 *
 * 核心能力：真 battle-core WASM 引擎结算（Rust Core WASM 通道）
 * - 进入页面：自动用图鉴种子组装双方队伍快照；battleStart 初始化（失败则 Rust 会话兜底）
 * - 玩家侧：选技 / 换人 / 共鸣魔法 / battleStep（AI 侧由 Rust MCTS 决策）
 * 布局对齐 Flutter（UI 对标 6v6 单打对战界面）：
 * - 主区只展示双方「当前出战」精灵大卡（AI 对手只读）+ 回合事件横幅 + 玩家卡；不再把 12 只精灵全部平铺成大卡片；
 * - 「场上阵容」紧凑条固定展示双方状态中的 6 只精灵（头像 + 存活 + 当前出战高亮），
 *   点击我方槽位可快捷选择换人目标
 * - 底部固定操作面板：共鸣魔法 armed 横幅 + 技能/换人切换 + 聚能置顶技能列表 +
 *   换人候选 + AI 建议 / 背包(共鸣) / 结束回合
 * 双兜底：
 * - WASM 未就绪 / 初始化失败：执行回合后结算详情在此显示降级提示（引擎未就绪），不阻塞页
 * - AI 无合法动作：Rust 侧已兜底（generate_fallback_action 首个攻击技能）
 *
 * ✅ 符合 L1-001（纯逻辑 Rust Core）、L1-003（UI 仅渲染）、L1-012（WASM 边界隔离） */
import { useMemo, useState, useRef } from 'react';
import { useEffect } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, Modal, borderRadius } from '@loyshowdown/shared-ui';
import { loadPetCatalog } from '../data/petCatalog';
import { loadSkillCatalog } from '../data/skillCatalog';
import { PLAYER_PET_IDS, AI_PET_IDS, MATCH_SNAP_KEY, buildSnap } from '../data/aiBattleSeed';
import { loadGhostPayload } from '../api/ghostProfile';
import type { Team } from '../data/teamStore';
import { toWasmPetForm } from '../core/teamToWasm';
import { resolveSlotForm } from '../core/readyPetSynthesis';
import {
  initBattleWasm,
  battleStart,
  battleStep,
  battleResolveSwitch,
  battleResolveSkillReselect,
  battleResolveEvolution,
  battleEnd,
  type BattleSnapshot,
  type BattlePetView,
  type BattleSideView,
  type BattleBuffView,
  type BattlePendingView,
  loadExperienceRecords as injectExperienceRecords,
  mergeExperienceRecords as mergeExperiencePrior,
  exportExperienceRecords } from '../wasm/battleCore';
import InfoPanel, { type InfoPanelPet } from '../components/battle/InfoPanel';
import { SwitchSheet, ChoiceSkillSheet, ResonanceArmChip, normalizeResonanceKind } from '../components/battle/BattlePrimitives';
// ADR-053 AD-5：沉浸式对战页（三模式共用；竖屏=敌栏→场地→我栏→行动面板，横屏=左列我/右列敌）
import BattleStage, { type StageSide } from '../components/battle/BattleStage';
import BattleActionPanel, { type PanelSkill } from '../components/battle/BattleActionPanel';
import TeamStatusSheet from '../components/battle/TeamStatusSheet';
import { useBattleLayoutMode } from '../hooks/useBattleLayoutMode';
import { loadTypeChart, multiplierAgainst, type TypeChart } from '../data/typeChartCatalog';
import { EventLog } from '../components/battle/EventLog';
import { battleActivateEvolutionPower, battleCurrentSnapshot } from '../wasm/battleCore';
import { useBattleMotion } from '../components/battle/motion/useBattleMotion';
import { toStageMotion } from '../components/battle/motion/stageMotion';
import { BattleFloatLayer } from '../components/battle/motion/BattleFloatLayer';
import { buildSideOfPet } from '../components/battle/motion/battleSideOfPet';
import { orderPanelSkills } from '../components/battle/skillSlotOrder';
import { parseEventsJson } from '../components/battle/battleEventView';
import BattleLogSheet, { type BattleLogTurn } from '../components/battle/BattleLogSheet';
import { BattleFeedbackButton } from '../components/battle/BattleFeedbackButton';
import { saveBattleRecord, buildBattleRecord, inferEndReason } from '../data/battleRecordStore';
import {
  appendExperienceRecords,
  loadAllExperienceRecords,
  loadExperienceRecords as readStoredExperience,
} from '../data/experienceStore';
// B2：胜率自适应难度选择器（对齐 Flutter local_ai_difficulty_selector/device_tier_mapping）
import { recommendAiTier, type AiTier } from '../core/aiDifficultySelector';
import EvolutionDirectionModal from '../components/selfCombat/EvolutionDirectionModal';
// ADR-027：对局数据上传（回合采集 + 入队异常处理）
import { createTurnRecorder, enqueueLocalBattleUpload, extractPetNames, type TurnRecorder } from '../core/battleTurnRecorder';
import { generateBattleUid } from '../data/battleUploadStore';
import { getBattleMeta } from '../data/battleMeta';
import { enqueueMatchReport } from '../service/matchReportQueue';
import { useAuthStore, getAccessToken } from '../stores/authStore';

/** AI 档位（映射 Rust grade_config：Free/Standard/Elite；对齐选择器 AiTier） */
type AiGrade = AiTier;

/**
 * AI 档位 → aiDifficulty 枚举（2026-09-01 契约修正：intermediate/expert/master，对齐
 * 服务端 report-ai-local 白名单与 Flutter aiDifficultyForConfig / Android gradeToAiDifficulty；
 * 替代旧 casual/normal/hard/expert——后者照搬 Flutter 表注释死值，服务端不存在）：
 * 档位近似映射：Free=中级(intermediate) / Standard=专家(expert) / Elite=大师(master)
 * 仅本地对局记录持久化（上传契约的 ai_difficulty 字段），不参与训练口径
 */
function aiGradeToDifficulty(grade: AiGrade): 'intermediate' | 'expert' | 'master' {
  switch (grade) {
    case 'Free':
      return 'intermediate';
    case 'Elite':
      return 'master';
    default:
      return 'expert';
  }
}

/**
 * WASM 单方 → 沉浸式对战页 `StageSide`（ADR-053 AD-5 适配层，与 `OnlineBattlePage.toStageSide` 同契约）。
 * 血脉不在 WASM 快照里（本地对局无血脉投影）→ 传 null（信息栏不渲染血脉徽章）。
 * 增益标签优先用引擎给的 `display`（「物攻+100%」规范写法），旧产物缺省回落 key。
 */
function toStageSideFromWasm(side: BattleSideView): StageSide {
  const toBuff = (b: BattleBuffView, kind: 'buff' | 'debuff' | 'other') => ({
    label: (b as { display?: string }).display ?? b.key,
    stacks: b.stacks,
    kind,
  });
  return {
    playerName: side.player_name,
    currentIndex: side.current_idx,
    posMark: side.pos_mark ?? null,
    negMark: side.neg_mark ?? null,
    devotions: side.devotions,
    resonanceLeft: side.resonance_uses_left,
    resonanceCooldown: side.resonance_cooldown,
    pets: side.pets.map((p) => ({
      id: String(p.instance_id),
      name: p.name,
      types: p.types,
      hp: p.hp,
      maxHp: p.max_hp,
      energy: p.energy,
      energyCap: p.energy_cap ?? null,
      fainted: p.fainted,
      traitName: p.trait_name ?? null,
      bloodlineType: null,
      bloodlineElement: null,
      statusEffects: (p.status_effects ?? []).map((se) => ({ status_type: se.type, stacks: se.stacks })),
      statBuffs: [
        ...(p.buffs ?? []).map((b) => toBuff(b, b.polarity === 'debuff' ? 'debuff' : 'buff')),
        ...(p.permanent_buffs ?? []).map((b) => toBuff(b, 'buff')),
        ...(p.permanent_debuffs ?? []).map((b) => toBuff(b, 'debuff')),
        // 折射等「内部通道」（2026-11-11 用户实测翼系折射看不到）：连击+1/能耗-1 写在
        // trait_buffs（hitCount/costReduction），此前图标层不渲染 ⇒ 效果在生效但不可见。
        // 层数语义 = 每层 ±1，与引擎聚合消费口径一致（skill_phase_resolver 连击/能耗修正）。
        ...Object.entries(p.trait_buffs ?? {})
          .filter(([k]) => k === 'hitCount' || k === 'costReduction')
          .map(([k, stacks]) => ({
            // 图标对齐游戏资源（buff_lianjicishuzengjia/buff_nenghaojianshao）：
          // 正层数用资源全名命中图标；负层数无对应资源，保留短名走文字 chip。
          label:
            k === 'hitCount'
              ? stacks >= 0 ? '连击次数增加' : '连击'
              : stacks >= 0 ? '能耗减少' : '能耗',
            stacks,
            kind: stacks >= 0 ? 'buff' : 'debuff',
          })),
      ],
    })),
  };
}

/**
 * WASM 精灵 → 中央详情区 `InfoPanelPet`（ADR-053 AD-5；与在线页 `toInfoPanelPet` 同契约）。
 * 六维/技能/特性/状态/增益全部来自引擎快照（单一真相源，UI 零计算）。
 */
function toInfoPanelPetFromWasm(pet: BattlePetView): InfoPanelPet {
  return {
    id: String(pet.instance_id),
    name: pet.name,
    types: pet.types,
    hp: pet.hp,
    maxHp: pet.max_hp,
    energy: pet.energy,
    energyCap: pet.energy_cap ?? null,
    speed: pet.stats_effective?.speed ?? pet.stats?.speed ?? 0,
    traitName: pet.trait_name ?? null,
    fainted: pet.fainted,
    statusEffects: (pet.status_effects ?? []).map((se) => ({ label: se.type, stacks: se.stacks })),
    statBuffs: [
      ...(pet.buffs ?? []).map((b) => ({ label: (b as { display?: string }).display ?? b.key, stacks: b.stacks, kind: b.polarity === 'debuff' ? 'debuff' : 'buff', display: (b as { display?: string }).display })),
      ...(pet.permanent_buffs ?? []).map((b) => ({ label: (b as { display?: string }).display ?? b.key, stacks: b.stacks, kind: 'buff', display: (b as { display?: string }).display })),
      ...(pet.permanent_debuffs ?? []).map((b) => ({ label: (b as { display?: string }).display ?? b.key, stacks: b.stacks, kind: 'debuff', display: (b as { display?: string }).display })),
    ],
    skills: (pet.skills ?? []).map((sk) => ({ name: sk.name, type: sk.type, power: sk.power, category: sk.category, cost: sk.energy_cost ?? null })),
    // 六维优先显实战值（含特性条件加成 + buff；ADR-294 面板投影；旧 wasm 回退基础值）
    stats: pet.stats_effective
      ? {
          hp: pet.stats_effective.hp,
          attack: pet.stats_effective.attack,
          magicAttack: pet.stats_effective.magic_attack,
          defense: pet.stats_effective.defense,
          magicDefense: pet.stats_effective.magic_defense,
          speed: pet.stats_effective.speed,
        }
      : pet.stats
        ? {
            hp: pet.stats.hp,
            attack: pet.stats.attack,
            magicAttack: pet.stats.magic_attack,
            defense: pet.stats.defense,
            magicDefense: pet.stats.magic_defense,
            speed: pet.stats.speed,
          }
        : undefined,
    bloodlineType: null,
    bloodlineElement: null,
  };
}


/** 本地 AI 对战。
更多功能正在开发中，敬请期待。*/
export default function LocalAiBattlePage() {
  const { t } = useTranslation();
  // 技能描述表（长按看效果用；技能目录加载后写入，避免每回合重复查表）
  const skillDescByNameRef = useRef<Map<string, string>>(new Map());
  // ADR-493 P5：开局冻结我方队伍（含 gameScript 队卡快照；种子兜底队 = null）
  const playerTeamRef = useRef<Team | null>(null);
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  // ADR-073 D2：旧战斗助手深链收敛——?assistant=1 一律重定向至 /self-combat?assistant=1
  //（结构化军师面板已迁入 SelfCombatPage；本页回归纯本地 AI 对战，同时消除与
  //  CORR-BATTLE-006「对战进行中界面禁止军师入口」的口径冲突）
  const isLegacyAssistant = searchParams.get('assistant') === '1';
  useEffect(() => {
    if (isLegacyAssistant) navigate('/self-combat?assistant=1', { replace: true });
  }, [isLegacyAssistant, navigate]);
  /** 首发精灵索引（来自首发确认页 ?starter=N，缺省为 0）。
   * 2026-10-30 修复「选第 4 只上场第 3 只」：旧实现把索引钳制到种子队
   * PLAYER_PET_IDS.length-1=2，真实队伍（最多 6 只）的第 4~6 只全被钳成 2。
   * 现只做合法性清洗，真实上限在使用点按实际列表长度钳制（对齐确认页列表口径）。 */
  const starterParam = Number(searchParams.get('starter') ?? 0);
  const starterIndex = Number.isFinite(starterParam) && starterParam >= 0 ? Math.floor(starterParam) : 0;
  const [snapshot, setSnapshot] = useState<BattleSnapshot | null>(null);
  /** 暂停-恢复：引擎等待玩家选择替换精灵（阵亡换人时需展示选择弹窗并锁定操作） */
  const [pendingChoice, setPendingChoice] = useState<BattlePendingView | null>(null);
  /** 本局是否已保存记录（finished 后只保存一次；重置后复位） */
  const savedRef = useRef(false);
  const [engineReady, setEngineReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // B2：初始档位 = 设备基准 + 近 10 场对 AI 胜率自适应（对齐 LocalAiOpponent._selectAdaptiveConfig）；
  // 页面选择 UI 可手动改档（改档重新开局）
  // ADR-054 连带口径：AI 难度在**开局前（首发确认页）一次性选择**，本页不再提供改档入口；
  // 档位经路由 `?grade=` 透传（缺省回落设备/胜率推荐档，兼容直接访问）。
  const [aiGrade] = useState<AiGrade>(() => {
    const g = searchParams.get('grade');
    return g === 'Free' || g === 'Standard' || g === 'Elite' ? (g as AiGrade) : recommendAiTier();
  });

  // ADR-108 P1-1：AI 共鸣魔法经路由 `?aiMagic=` 透传（首发页选定；缺省不携带 =
  // 现状行为）。写入快照 `enemy_resonance_magic` 后引擎按类型初始化敌方剩余
  // 次数，MCTS/rollout 动作池自动出现共鸣变体（LegalActionGenerator）。
  const aiMagicType = (() => {
    const m = searchParams.get('aiMagic');
    return m === 'photosynthesis_heal' || m === 'willpower_enhance' || m === 'evolution_power'
      ? (m as 'photosynthesis_heal' | 'willpower_enhance' | 'evolution_power')
      : null;
  })();

  // ── ADR-027：逐回合数据采集（特征 312 + 敌方精灵选择 + 事件流，对局结束入队上传）──
  const accountId = useAuthStore((s) => s.account?.id) ?? 'guest';
  const turnRecorderRef = useRef<TurnRecorder>(createTurnRecorder());
  /** 上一条已记录的日志（计算每回合事件增量） */
  const lastLogRef = useRef<string[]>([]);
  // 2026-10-30（回合动态分阶段呈现）：结构化事件游标与逐回合归组（完整战报弹窗数据源）
  const lastEventsLenRef = useRef(0);
  const prevTurnRef = useRef(0);
  const [turnLog, setTurnLog] = useState<BattleLogTurn[]>([]);
  /** 本局 WASM 快照（含双方宠物名，用于构造队伍规格） */
  const snapRef = useRef<Record<string, unknown> | null>(null);
  /** E3：AI 对局来源（explicit=主动选择 AI 不用于训练 / fallback=匹配超时静默回退可用于训练） */
  const aiSourceRef = useRef<'explicit' | 'fallback' | null>(null);
  /** ADR-113：选秀模式元数据（非选秀局 = null；打标 draft_pve + report-draft 专用通道） */
  const draftRef = useRef<{ coreId: string; poolVersion: string; draftToken: string } | null>(null);

  /** 记录一回合推进（事件增益 + 玩家动作；AI 动作由引擎内部决策，不落 action） */
  const recordTurn = (next: BattleSnapshot, playerAction?: unknown) => {
    const delta = next.log.slice(lastLogRef.current.length);
    turnRecorderRef.current.record(next.turn, delta, playerAction, undefined);
    lastLogRef.current = next.log;
    // 2026-10-30（回合动态分阶段呈现）：结构化事件增量按回合归组（完整战报弹窗数据源）。
    // 事件归属 = 结算完成时的回合号（turn 推进前）——一步结算内事件全部属于刚打完的回合。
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

  /** 对局结束：按 user_stats/turns 构建并上传对局记录（ADR-027；savedRef 保证只执行一次） */
  const finishBattleUpload = async (next: BattleSnapshot) => {
    recordTurn(next); // 兜底采集最后一段（事件去重）
    const turnData = turnRecorderRef.current.toTurns();
    // ADR-113：选秀局独立打标（素材通道 match_type='draft_pve'，绝不并入 realPvp 口径）
    const matchType = draftRef.current ? 'draft_pve' : 'local_sim';
    // ADR-252：引擎 winner 缺席不是「平局」，是未判定（不进统计池）。
    const result: 'win' | 'loss' | 'unknown' = next.winner === 0 ? 'win' : next.winner === 1 ? 'loss' : 'unknown';
    const snap = snapRef.current as
      | { my?: { pets?: Array<{ name?: string }> }; enemy?: { pets?: Array<{ name?: string }> } }
      | null;
    const myPetNames = extractPetNames(snap?.my?.pets);
    const oppPetNames = extractPetNames(snap?.enemy?.pets);
    const endedAtMs = Date.now();
    const battleUid = generateBattleUid({
      playerId: accountId,
      endedAtMs,
      myTeamJson: JSON.stringify(myPetNames),
      opponentTeamJson: JSON.stringify(oppPetNames),
      result,
      totalTurns: next.turn,
    });
    // 2026-08-25：回填真实赛季元数据（manifest + 服务/analytics/seasons；失败回退默认值）
    const meta = await getBattleMeta();
    const packVersionNum = Number.parseInt(meta.packVersion, 10) || undefined;
    enqueueLocalBattleUpload({
      battleUid,
      matchType,
      result,
      totalTurns: next.turn,
      endReason: inferEndReason(next.log),
      endedAtMs,
      turns: turnData,
      myPetNames,
      opponentPetNames: oppPetNames,
      // local_sim：本地对手AI（ADR-073 D2：assistant_sim 口径收敛至 /self-combat?assistant=1）
      // E3：aiSource 区分显式 AI（explicit，不用于训练）与匹配超时回退（fallback，可用于训练）
      aiSource: aiSourceRef.current ?? 'explicit',
      // 统计通道不含 local_sim（不在 stats 白名单，防口径污染）
      statsAllowed: false,
      assistantGuided: 0,
      seasonId: meta.seasonId,
      packId: meta.packId,
      packVersion: packVersionNum,
    });

    // B1：本地 AI 对局评分上报（POST /match/report-ai-local，进排行榜/rating）。
    // 对齐 Flutter battle_record_provider.reportLocalAiBattle：
    // - 仅真实本地 AI 对局（assistant_sim=点评指导类不上报，不污染评分口径）
    // - 未登录静默跳过；0 回合残局不计入（完整对局才产生上报）
    // - battle_uid 加 'local_' 前缀（服务端幂等键约定，与在线 'r<counter>' 隔离）
    // - 真实难度 aiGradeToDifficulty(aiGrade)；双队完整快照 spec
    // AN：改入离线队列（对齐 match_report_queue_service.dart）——失败退避重试
    // （30s×2^n 上限 6h，最多 10 次），不再 fire-and-forget 即丢；幂等键保证不重复加分
    // ADR-113：选秀局走专用 /match/report-draft（draftToken 一次性 + 小额奖励），
    // 不再叠发 report-ai-local（match_records 由 draft 通道单写，防双记）。
    // ADR-252：未判定局不上报评分（无胜负可计，进池即污染）。
    if (next.turn > 0 && getAccessToken() && (result === 'win' || result === 'loss')) {
      const { myTeamSnapshot, opponentTeamSnapshot } = buildTeamSnapshots();
      const draft = draftRef.current;
      if (draft) {
        enqueueMatchReport({
          id: `draft_${battleUid}`,
          kind: 'draft',
          draftPayload: {
            battleUid: `draft_${battleUid}`,
            draftToken: draft.draftToken,
            coreId: draft.coreId,
            result,
            totalTurns: next.turn,
            playerTeamSpecJson: myTeamSnapshot,
            opponentTeamSpecJson: opponentTeamSnapshot,
          },
        });
      } else {
        enqueueMatchReport({
          id: `local_${battleUid}`,
          kind: 'ai_local',
          payload: {
            battleUid: `local_${battleUid}`,
            result,
            totalTurns: next.turn,
            aiDifficulty: aiGradeToDifficulty(aiGrade),
            // ADR-054：主动 AI 对战（explicit）不计分；仅人人匹配降级（fallback）计分。
            aiSource: aiSourceRef.current ?? 'explicit',
            playerTeamSpecJson: myTeamSnapshot,
            opponentTeamSpecJson: opponentTeamSnapshot,
            packFamilyId: meta.packId,
            packVersion: meta.packVersion,
          },
        });
      }
    }
  };

  /** 构造阵容快照 JSON（myTeamSnapshot / opponentTeamSnapshot） */
  const buildTeamSnapshots = () => {
    const snap = snapRef.current as
      | { my?: Record<string, unknown>; enemy?: Record<string, unknown> }
      | null;
    return {
      myTeamSnapshot: snap?.my ? JSON.stringify(snap.my) : undefined,
      opponentTeamSnapshot: snap?.enemy ? JSON.stringify(snap.enemy) : undefined,
    };
  };

  /** 保存对局记录（统一入口，对齐 Flutter battles + 新增字段） */
  const saveBattleRecordFull = async (next: BattleSnapshot) => {
    const { myTeamSnapshot, opponentTeamSnapshot } = buildTeamSnapshots();
    // 2026-08-25：回填真实赛季元数据（manifest + 服务/analytics/seasons）
    const meta = await getBattleMeta();
    const packVersionNum = Number.parseInt(meta.packVersion, 10) || undefined;
    saveBattleRecord(buildBattleRecord({
      playerName: '',
      opponentName: t('local_ai_battle_ai_opponent'),
      snapshot: next,
      myTeamSnapshot,
      opponentTeamSnapshot,
      // ADR-493 P5：开局冻结我方队伍 id 与队卡快照（种子兜底队无 Team ⇒ undefined）
      myTeamId: playerTeamRef.current?.id,
      myGamescriptSnapshot: playerTeamRef.current?.gameScript
        ? JSON.stringify(playerTeamRef.current.gameScript)
        : undefined,
      // 本地记录 matchType 与上传侧保持一致：pvp_ai=本地 AI 对战（source 显式 local_sim，对齐 Flutter saveBattle）；
      // ADR-113：选秀局独立打标 draft_pve（对局历史/筛选按模式区分）
      matchType: draftRef.current ? 'draft_pve' : 'pvp_ai',
      source: 'local_sim',
      isAiOpponent: true,
      // 2026-08-25：统计口径元数据（AI 档位 Flutter aiDifficulty 枚举）
      aiDifficulty: aiGradeToDifficulty(aiGrade),
      // E3：本地 AI 对局来源（explicit=主动选择不用于训练 / fallback=匹配回退可用于训练）
      aiSource: aiSourceRef.current ?? 'explicit',
      assistantGuided: 0,
      seasonId: meta.seasonId,
      packId: meta.packId,
      packVersion: packVersionNum,
    }));
  };

  // ── 操作面板状态（对齐 Online/Android：点击即行动，无技能/换人切换、无背包弹窗、无 AI 建议）──
  /** 共鸣魔法是否 armed（本轮行动携带 use_resonance；提交后清除） */
  const [armedResonance, setArmedResonance] = useState(false);
  /** 共鸣确认分步（对齐 Dart pauseAfterResonance toggle）：武装共鸣提交时带
   * 顶层 pause_after_resonance，引擎在 2.1 共鸣生效后暂停供查看效果/重选技能 */
  const [resonancePauseConfirm, setResonancePauseConfirm] = useState(false);
  /** 换人 sheet 开关（我方存活非当前精灵） */
  const [switchSheetOpen, setSwitchSheetOpen] = useState(false);
  /** 明暗分支待选技能（点击明暗技能后弹 sheet 再提交；描述随快照，ADR-371） */
  const [choiceSkillPending, setChoiceSkillPending] = useState<{
    skillIdx: number;
    name: string;
    lightDesc?: string | null;
    darkDesc?: string | null;
  } | null>(null);
  /** 本局携带的共鸣魔法引擎类型（null=未携带；未携带时无 armed 开关，对齐 Online） */
  const [equippedMagic, setEquippedMagic] = useState<string | null>(null);

  // 加载图鉴 + 初始化失败：WASM（B2：aiGrade 进 deps——改档即重新开局）
  useEffect(() => {
    let cancelled = false;
    // 重开局复位（首挂载时这些态均为初值，复位等价无害）
    setLoading(true);
    setPendingChoice(null);
    setArmedResonance(false);
    setSwitchSheetOpen(false);
    setChoiceSkillPending(null);
    savedRef.current = false;
    aiSourceRef.current = 'explicit';
    draftRef.current = null;
    (async () => {
      try {
        const [pets, skillList] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
        if (cancelled) return;
        const skillMap = new Map(skillList.map((s) => [s.id, s]));
        skillDescByNameRef.current = new Map(skillList.map((s) => [s.name, s.description]));

        // 初始化失败：WASM（失败静默，走降级提示）
        const ok = await initBattleWasm();
        if (cancelled) return;
        if (!ok) {
          setEngineReady(false);
          setInitError(t('local_ai_battle_engine_load_failed'));
          setLoading(false);
          return;
        }
        setEngineReady(true);

        // 组装双方队伍并开启对局（Rust 会话操作）；快照优先级（对齐三入口）
        // 1. 匹配链路（MATCH_SNAP_KEY）：玩家真实队伍 + AI 随机队（匹配页生成）
        //    1b. 选秀链路（ADR-113）：同键带 lives/draft 扩展字段（盲选3v3·2命格 +
        //        coreId/poolVersion/draftToken 小轴元数据），player.slots 由选秀页构造
        // 2. 兜底：图鉴种子固定队/buildSnap
        //（ADR-073 D2：战斗助手快照链收敛至 SelfCombatPage，本页不再读 ASSISTANT_SNAP_KEY）
        let snap: Record<string, unknown>;
        const matchRaw = sessionStorage.getItem(MATCH_SNAP_KEY);
        if (matchRaw) {
          // 匹配链路：玩家队伍（Team）→ WASM 精灵（按首发重排），AI 队直接用随机队快照
          const matchSnap = JSON.parse(matchRaw) as {
            player?: Team;
            ai?: Array<Record<string, unknown>>;
            aiSource?: string;
            /** ADR-113：命格覆写（服务端 modeRules 下发；缺省 = 引擎默认 4） */
            lives?: number;
            /** ADR-113：小轴元数据（对局结束随 report-draft 上报；draftToken 一次性） */
            draft?: { coreId: string; poolVersion: string; draftToken: string };
          };
          const player = matchSnap.player;
          playerTeamRef.current = player ?? null;
          const aiPets = matchSnap.ai ?? [];
          // E3：记录 AI 对局来源（fallback=匹配超时静默回退，可用于训练；explicit=主动选择 AI）
          aiSourceRef.current = matchSnap.aiSource === 'fallback' ? 'fallback' : 'explicit';
          draftRef.current = matchSnap.draft ?? null;
          const livesOverride = matchSnap.lives && matchSnap.lives > 0 ? matchSnap.lives : null;
          if (player && aiPets.length > 0) {
            // 形态解析走 resolveSlotForm 单点链（readyPetSynthesis.ts）：与首发确认页
            // readyPetsFromTeam 完全同构（同过滤+同形态回落），保证确认页选中的压缩下标
            // = 本列表下标 = 引擎 pets[] 槽序（2026-10-30 前 family 查不到即丢槽，两侧
            // 口径分叉会把确认页第 N 只映射成对战页另一只）。
            const formMap = new Map<number, (typeof pets)[number]['forms'][number]>();
            pets.forEach((fam) => fam.forms.forEach((f) => formMap.set(f.formId, f)));
            const playerPets = player.slots
              .filter((s) => s.pet)
              .map((s) => {
                const form = resolveSlotForm(s.pet!, pets, formMap);
                // 传槽位技能与咕噜球（对齐 Flutter）
                return form ? toWasmPetForm(form, s.pet!.nature, skillMap, s.pet!.ivs, s.pet!.bloodline, s.pet!.skills, s.pet!.ballType) : null;
              })
              .filter((p): p is NonNullable<typeof p> => Boolean(p));
            const reorder = <T,>(arr: T[], lead: number): T[] => {
              if (lead <= 0) return [...arr];
              return [arr[lead], ...arr.slice(0, lead), ...arr.slice(lead + 1)];
            };
            // 首发索引真实上限 = 实际列表长度（?starter=N 来自确认页压缩列表下标；
            // 越界（列表抖动/脏快照）收敛到队首，绝不再钳到种子队长度）
            const lead = Math.min(starterIndex, Math.max(0, playerPets.length - 1));
            snap = {
              my: { pets: reorder(playerPets, lead), ...(livesOverride ? { lives: livesOverride } : {}) },
              enemy: { pets: aiPets, ...(livesOverride ? { lives: livesOverride } : {}) },
              // 共鸣魔法类型透传（引擎按该类型执行此回合操作）
              my_resonance_magic: magicTypeOf(player.magicId),
              // ADR-108 P1-1：AI 侧共鸣（首发页选定；不携带时省键 = 引擎敌方次数 0）
              ...(aiMagicType ? { enemy_resonance_magic: aiMagicType } : {}),
            };
          } else {
            snap = buildSnap(pets, skillMap, PLAYER_PET_IDS, AI_PET_IDS, starterIndex);
          }
        } else {
          snap = buildSnap(pets, skillMap, PLAYER_PET_IDS, AI_PET_IDS, starterIndex);
          playerTeamRef.current = null;
        }
        // ADR-135 P3：训练对手（ghost）——本账号已由运营绑定则取画像并映射为引擎身份键负载；
        // 未绑定 / 拉取失败 / 映射为空 ⇒ undefined（第三参缺省 = 普通 AI；不降级不自造）。
        const ghostJson = await loadGhostPayload((id) => skillMap.get(id)?.name ?? null);
        const init = battleStart(snap, aiGrade, ghostJson);
        // P0-6 对手建模（Web 侧，对齐 Android BattleViewModel）：注入玩家历史行为
        // 记录（最近 N 条）供 Standard/Elite 档 MixedOpponentSampler 预测玩家；
        // 再按 decay 0.3 并入全量历史作全局先验（分组为主、全局兜底）
        try {
          injectExperienceRecords(readStoredExperience());
          mergeExperiencePrior(loadAllExperienceRecords(), 0.3);
        } catch {
          /* 冷启动缺先验不阻塞对局（对齐 FFI 契约） */
        }
        setSnapshot(init);
        // 记录本局携带的共鸣魔法（armed 开关只在携带时展示，对齐 Online）
        setEquippedMagic((snap.my_resonance_magic as string | null) ?? null);
        // ADR-027：初始化回合采集（基线特征 + 初始日志）
        snapRef.current = snap;
        turnRecorderRef.current.reset();
        lastLogRef.current = init.log;
        turnRecorderRef.current.setBaseline();
        // 2026-10-30：结构化事件游标/归组复位 + 开局事件（入场特性等）入「开局」组（turn 0）
        lastEventsLenRef.current = init.events?.length ?? 0;
        prevTurnRef.current = init.turn;
        setTurnLog(
          init.events && init.events.length > 0
            ? [{ turn_no: init.turn, events_json: JSON.stringify(init.events) }]
            : [],
        );
      } catch (e) {
        if (!cancelled) {
          setInitError(t('battle_init_failed_with_error', { error: e instanceof Error ? e.message : String(e) }));
          setLoading(false);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      // 结束当前 Rust 会话（改档重开局/卸载都需释放；未初始化时无会话，异常静默）
      try {
        battleEnd();
      } catch {
        // 忽略：未初始化时无会话
      }
    };
  }, [aiGrade]);

  /** 当前玩家侧（side 0） */
  // ── 沉浸式对战页数据适配（ADR-053 AD-5）：WASM 视图 → 共用 `StageSide` 契约 ──
  const { isLandscape, toggle: toggleLayout } = useBattleLayoutMode();
  const [logModalOpen, setLogModalOpen] = useState(false);
  /** 中央详情区目标（点击立绘/头像打开；null = 空态提示） */
  const [infoPet, setInfoPet] = useState<{ pet: BattlePetView; isEnemy: boolean } | null>(null);
  /** 背包（共鸣魔法）弹层 */
  const [backpackOpen, setBackpackOpen] = useState(false);
  /** 队伍总览侧（'my' | 'opp'；点信息栏 6 槽存活指示器打开） */
  const [teamStatusSide, setTeamStatusSide] = useState<'my' | 'opp' | null>(null);
  const [typeChart, setTypeChart] = useState<TypeChart | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadTypeChart().then((c) => {
      if (!cancelled) setTypeChart(c);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * 观测探针（2026-11-11，排查 #6「折射图标慢一拍」）：
   * 打开方式 = 控制台执行 `localStorage.setItem('loy.buffProbe','1')` 后刷新。
   * 每回合打印我方 buff 摘要（key + 层数），用于判断「快照里到底有没有」——
   * 引擎与导出已由 boundary-common/tests/refraction_export_timing.rs 证明正确，
   * 若这里打印的层数已增长而界面没变 ⇒ React 渲染问题；若这里就没变 ⇒ 快照问题。
   */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.localStorage?.getItem('loy.buffProbe') !== '1') return;
    const pet = snapshot?.sides?.[0]?.pets?.[snapshot?.sides?.[0]?.current_idx ?? 0];
    if (!pet) return;
    const summary = (pet.buffs ?? []).map((b) => `${b.key}:${b.stacks}`).join(',');
    // eslint-disable-next-line no-console
    console.debug(`[buff-probe] turn=${snapshot?.turn} buffs=[${summary}]`);
  }, [snapshot]);

  const playerSide = snapshot?.sides?.[0];
  /** 当前 AI 侧（side 1） */
  const aiSide = snapshot?.sides?.[1];
  /** 玩家当前出战精灵 */
  const playerPet = playerSide ? playerSide.pets[playerSide.current_idx] : null;
  /** AI 当前出战精灵 */
  const aiPet = aiSide ? aiSide.pets[aiSide.current_idx] : null;
  /** 可换人精灵（存活且非当前出战） */
  const switchOptions = useMemo(() => {
    if (!playerSide) return [];
    return playerSide.pets
      .map((p, i) => ({ p, i }))
      .filter(({ p, i }) => !p.fainted && i !== playerSide.current_idx);
  }, [playerSide]);

  const finished = Boolean(snapshot?.finished);
  /** 共鸣暂停中：横幅提示 + 本次提交（不带标志）即确认恢复 */
  const resonancePaused = snapshot?.pause_after_resonance === true;
  const winner = snapshot?.winner;
  const playerWon = finished && winner !== 1;

  /** 双方存活计数 + 天气文案（BattleStatusBar 数据，AI/Online 同槽位） */
  const myAlive = playerSide?.pets.filter((p) => !p.fainted).length ?? 0;
  const enemyAlive = aiSide?.pets.filter((p) => !p.fainted).length ?? 0;
  /** 共鸣魔法是否可 armed（引擎剩余次数 > 0 且无冷却中） */
  const canUseResonance = Boolean(playerSide && playerSide.resonance_uses_left > 0 && playerSide.resonance_cooldown === 0);
  /**
   * 共鸣魔法类型（归一化后的引擎类型）。快照 `my_resonance_magic` 给的是**中文名**
   * （愿力强化/进化之力/光合治愈），而 chip 主题与背包列表都按引擎类型查 —— 不归一化
   * 会出现「装备了但界面什么都没有」（用户 2026-11-11 实机反馈）。
   */
  const magicKind = normalizeResonanceKind(equippedMagic);
  /**
   * 进化之力的额外前置（用户 2026-11-11 口径）：**当前出战精灵必须是首领血脉**。
   * 来源 = 快照 `bloodline_element`（协议 creature f47 → blood_id 19 =「首领血脉」/ element 'leader'，
   * 见 `core/lineup-code/src/tables.rs`）；不猜、不按名字模糊匹配。
   */
  // 口径修正（2026-11-11 用户实测「首领血脉也没法用」）：快照注释明确
  // 「首领血脉时 bloodline_element 为 None、bloodline_type = 'leader'」
  // （boundary-common/snapshot.rs SnapPet）。我上一版读错了字段，恒拦截。
  const activeIsLeaderBloodline =
    playerPet?.bloodline_type === 'leader' || playerPet?.bloodline_element === 'leader';
  const evolutionBlockedByBloodline = magicKind === 'evolution_power' && !activeIsLeaderBloodline;
  const canUseResonanceNow = canUseResonance && !evolutionBlockedByBloodline;

  /**
   * 进化之力「确认即变形」（用户 2026-11-11）：确认后**立即**首领化，再选技能；
   * 不再依赖技能提交时的 use_resonance。分支进化（多首领形态）由引擎挂 pending，
   * 这里直接刷新快照让方向弹窗接管。
   */
  const confirmEvolutionPower = () => {
    try {
      const needsDirection = battleActivateEvolutionPower(0);
      const snap = battleCurrentSnapshot();
      if (snap) {
        setSnapshot(snap);
        setPendingChoice(snap.pending ?? null);
        recordTurn(snap);
      }
      setArmedResonance(false);
      // 分支进化：pending 已挂，方向弹窗会接着弹；无法变形时给一句提示
      // 失败时不编造提示：引擎日志已记录（非首领血脉/已最高阶），UI 只做状态刷新
      void needsDirection;
    } catch {
      setArmedResonance(false);
    }
  };

  /** 对局结束：保存对局记录（只保存一次）+ 上传 */
  const settleFinished = (next: BattleSnapshot) => {
    if (!next.finished || savedRef.current) return;
    savedRef.current = true;
    // P0-6 对手建模：导出本局新增玩家行为记录并落 localStorage（take 语义，
    // 只导出一次；下次对局开头 load 注入 → AI 逐步适应该玩家习惯）
    try {
      appendExperienceRecords(exportExperienceRecords());
    } catch {
      /* 持久化失败不影响结算展示 */
    }
    saveBattleRecordFull(next);
    finishBattleUpload(next);
  };

  /**
   * 消化一回合推进后的返回快照：
   * - skill_reselect（夺目授技重选）：对齐 Dart/Online「保持原技能」语义自动恢复，不弹窗
   * - switch / evolution 暂停 → 交由强制换人 / 进化方向弹窗
   */
  const absorbStepResult = (raw: BattleSnapshot, submittedSkillIndex?: number) => {
    let next = raw;
    for (let guard = 0; guard < 3 && next.pending?.type === 'skill_reselect'; guard++) {
      const p = next.pending;
      next = battleResolveSkillReselect(p.side_idx, p.side_idx === 0 ? (submittedSkillIndex ?? 0) : 0);
      recordTurn(next);
    }
    setSnapshot(next);
    if (next.pending) setPendingChoice(next.pending); // switch / evolution
    settleFinished(next);
  };

  /** 行动守卫：对局未结束且无暂停弹窗时才能操作（对齐 Online：等待我方行动） */
  const canAct = !finished && !pendingChoice;

  /** 提交技能（点击即行动；明暗技能先经 sheet 选分支，再带 skill_choice 提交） */
  const actSkill = (skillIdx: number, skillChoice?: 'light' | 'dark') => {
    if (!snapshot || !canAct) return;
    try {
      const action: Record<string, unknown> = {
        type: 'use_skill',
        skill_index: skillIdx,
        // 进化之力已改为「确认即变形」，不再随技能提交（避免双触发）
        use_resonance: magicKind === 'evolution_power' ? false : armedResonance,
        ...(skillChoice ? { skill_choice: skillChoice } : {}),
        ...(armedResonance && resonancePauseConfirm ? { pause_after_resonance: true } : {}),
      };
      const next = battleStep(action);
      recordTurn(next, action);
      absorbStepResult(next, skillIdx);
      setArmedResonance(false);
      setChoiceSkillPending(null);
    } catch (e) {
      setInitError(t('self_battle_turn_execute_failed'));
      setChoiceSkillPending(null);
    }
  };

  /** 提交换人（换人 sheet 点击即行动） */
  const actSwitch = (petIndex: number) => {
    if (!snapshot || !canAct) return;
    try {
      const action: Record<string, unknown> = {
        type: 'switch_pet',
        pet_index: petIndex,
        // 进化之力已改为「确认即变形」，不再随技能提交（避免双触发）
        use_resonance: magicKind === 'evolution_power' ? false : armedResonance,
        ...(armedResonance && resonancePauseConfirm ? { pause_after_resonance: true } : {}),
      };
      const next = battleStep(action);
      recordTurn(next, action);
      absorbStepResult(next);
      setArmedResonance(false);
      setSwitchSheetOpen(false);
    } catch (e) {
      setInitError(t('self_battle_turn_execute_failed'));
      setSwitchSheetOpen(false);
    }
  };

  /** 双方 → StageSide（ADR-053 AD-5 适配层；快照未就绪时为 null → 页面走加载态） */
  const stageMy = useMemo(() => (playerSide ? toStageSideFromWasm(playerSide) : null), [playerSide]);
  const stageOpp = useMemo(() => (aiSide ? toStageSideFromWasm(aiSide) : null), [aiSide]);

  // ── ADR-336：对战动效（事件驱动）。
  //    侧别解析单点在 buildSideOfPet：引擎事件 id = `名字_槽位`，状态视图 id = `instance_id`，
  //    只认一种会整场判不出侧别（2026-11-10 实机「完全没看到动效」即此因）。
  //    playerSides：wasm 本地局 build_state 固定 p1=side0/p2=side1——事件自带 player_id 时
  //    按它判，镜像对局（同名同槽位）id 表冲突也能消歧（2026-11-11）。
  //    2026-11-11 另修：本页 events 是 wasm 扁平形状，旧 parseEventsJson 会把字段丢成
  //    `payload:{}` ⇒ 动效计划恒空（本地链路动效从未真正亮过）；wireEvent.ts 已修源头。
  const sideOfPetForMotion = useMemo(() => {
    const toLike = (side: BattleSideView | null | undefined) =>
      (side?.pets ?? []).map((p) => ({ id: String(p.instance_id), name: p.name }));
    return buildSideOfPet(toLike(playerSide), toLike(aiSide), { playerSides: { p1: 'my', p2: 'opp' } });
  }, [playerSide, aiSide]);
  const motionEvents = useMemo(() => {
    const last = turnLog[turnLog.length - 1];
    if (!last) return [];
    return parseEventsJson(last.events_json);
  }, [turnLog]);
  const motionState = useBattleMotion(motionEvents, sideOfPetForMotion);

  /** ADR-337：反馈载荷用的逐回合事件（与战报 sheet 同一份 turnLog）。 */
  const feedbackTurns = useMemo(
    () => turnLog.map((t) => ({ turn: t.turn_no, events: parseEventsJson(t.events_json) as unknown[] })),
    [turnLog],
  );

  /** 技能克制倍率表（技能槽克制角标；本地属性表对敌方当前出战补算，与在线页同口径） */
  const effectivenessBySkill = useMemo(() => {
    const map: Record<string, number> = {};
    (playerPet?.skills ?? []).forEach((s) => {
      const isAttackCat = s.category === 'physical' || s.category === 'magical';
      map[s.name] =
        isAttackCat && typeChart && aiPet && aiPet.types.length > 0 && s.type ? multiplierAgainst(typeChart, s.type, aiPet.types) : 1;
    });
    return map;
  }, [playerPet, typeChart, aiPet]);

  /** 玩家选择替换精灵后恢复对局（暂从云端恢复协议） */
  const resolveSwitchChoice = (petIndex: number) => {
    try {
      const next = battleResolveSwitch(petIndex);
      setSnapshot(next);
      // ADR-027：采集本回合后续段（同一 turn_no 事件追加、特征取最新）
      recordTurn(next);
      setPendingChoice(next.pending ?? null);
      // 恢复后对局结束：保存对局记录（只保存一次）+ 上传
      if (next.finished && !savedRef.current) {
        savedRef.current = true;
        saveBattleRecordFull(next);
        finishBattleUpload(next);
      }
    } catch (e) {
      setInitError(t('self_battle_switch_resolve_failed'));
      setPendingChoice(null);
    }
  };

  /** 玩家选择进化方向后恢复对局（分支进化方向暂从云端恢复，对齐 Flutter 进化方向弹窗）
   *  方向索引指向 pendingChoice.directions；方向名缺失时传 0（引擎兜底默认进化）*/
  const resolveEvolution = (sideIdx: number, choice: number) => {
    try {
      const next = battleResolveEvolution(sideIdx, choice);
      setSnapshot(next);
      // ADR-027：采集本回合后续
      recordTurn(next);
      setPendingChoice(next.pending ?? null);
      if (next.finished && !savedRef.current) {
        savedRef.current = true;
        saveBattleRecordFull(next);
        finishBattleUpload(next);
      }
    } catch (e) {
      setInitError(t('local_ai_battle_evolution_resolve_failed'));
      setPendingChoice(null);
    }
  };

  /** 单只精灵状态卡（对齐 Flutter _buildPetCard：名称/属性/特性 + HP + 能量 + 增益减益 chips） */

  if (loading) {
    return (
      <div style={{ padding: spacing.xl }}>
        <h1 data-testid="local_battle_title" style={{ ...typography.h2, color: colors.text }}>{t('local_ai_battle_title')}</h1>
        <div data-testid="battle_loading" style={{ ...typography.body, color: colors.textSecondary, marginTop: spacing.md }}>
          {t('battle_initializing')}        </div>
      </div>
    );
  }

  if (initError) {
    return (
      <div style={{ padding: spacing.xl }}>
        <h1 data-testid="local_battle_title" style={{ ...typography.h2, color: colors.text }}>{t('local_ai_battle_title')}</h1>
        <HarmonyCard style={{ marginTop: spacing.md }}>
          <div data-testid="battle_init_error" style={{ ...typography.body, color: colors.error }}>
            {initError}
          </div>
        </HarmonyCard>
      </div>
    );
  }

  if (!engineReady || !snapshot) {
    return (
      <div style={{ padding: spacing.xl }}>
        <h1 data-testid="local_battle_title" style={{ ...typography.h2, color: colors.text }}>{t('local_ai_battle_title')}</h1>
        <HarmonyCard style={{ marginTop: spacing.md }}>
          <div data-testid="battle_unavailable" style={{ ...typography.body, color: colors.textSecondary }}>
            {t('local_ai_battle_no_engine')}          </div>
        </HarmonyCard>
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.xl }}>
      {/* 无页标题：与在线匹配 / 自建房间统一为「沉浸式整页」（ADR-053 AD-5；参考端人人对战页同形） */}

      {/* 对战主体（**人人匹配 UI 集共用沉浸式布局**；ADR-053 AD-5）——与在线匹配 / 自建房间同一套页面：
          竖屏 敌方信息栏 → 场地（立绘/回合徽章/天气/印记/中央详情）→ 我方信息栏 → 行动面板；
          横屏 左列（我栏 + 场地 + 面板）/ 右列（敌栏）。旧「状态栏 + 敌方卡/日志卡/我方卡 + 操作区」形态下线。
          说明：本地对局为**技能点击即行动**（一段式，注册表 B 类保留）→ 不传 `onEndTurn`（面板不渲染回合结束按钮）。 */}
      {resonancePaused && (
        <div
          data-testid="local_resonance_pause_banner"
          style={{
            marginBottom: spacing.md,
            padding: '10px 14px',
            borderRadius: borderRadius.lg,
            border: `1px solid #0d9488`, /* @theme-fixed: 共鸣提示专用青（功能强调色，非主题面；待语义令牌化） */
            background: 'rgba(13, 148, 136, 0.08)', /* @theme-fixed: 共鸣提示专用青 8% 底 */
            fontSize: 13,
            color: '#0d9488', /* @theme-fixed: 共鸣提示专用青文字 */
            fontWeight: 600,
          }}
        >
          {t('battle_resonance_pause_banner')}
        </div>
      )}
      {stageMy && stageOpp && (
        <BattleStage
          my={stageMy}
          opp={stageOpp}
          turn={snapshot.turn}
          weather={snapshot.weather}
          weatherTurns={snapshot.weather_turns}
          isLandscape={isLandscape}
          motion={toStageMotion(motionState)}
          detail={
            infoPet ? (
              <InfoPanel
                pet={toInfoPanelPetFromWasm(infoPet.pet)}
                isEnemy={infoPet.isEnemy}
                oppositePet={toInfoPanelPetFromWasm((infoPet.isEnemy ? playerPet : aiPet) ?? infoPet.pet)}
                testId="local_info_panel"
              />
            ) : undefined
          }
          onCloseDetail={() => setInfoPet(null)}
          onPickPet={(side) => {
            const target = side === 'opp' ? aiPet : playerPet;
            if (target) setInfoPet({ pet: target, isEnemy: side === 'opp' });
          }}
          onTeamStatus={(side) => setTeamStatusSide(side)}
          floats={<BattleFloatLayer active={motionState.activeFloats} durationMs={motionState.floatDurationMs} />}
          banner={
            snapshot.log.length > 0 ? (
              <div
                data-testid="battle_log_banner"
                style={{ background: colors.surfaceSecondary, borderRadius: borderRadius.r10, border: `1px solid ${colors.border}`, padding: '6px 10px' }}
              >
                <EventLog lines={snapshot.log} maxLines={4} />
              </div>
            ) : undefined
          }
          actionPanel={
            <BattleActionPanel
              // 2026-11-10 用户实机反馈「第 0 回合传动没生效，等价交换应该在 4 号位」：
              // 技能槽此前按 `skills` 的**自然序**渲染，完全忽略引擎的号位顺序 ⇒ 传动在
              // 界面上看不出来。引擎 `skill_slot_order`（槽位 → skills 下标）是唯一真相源，
              // 长度匹配时按它排序；不匹配（旧产物/未初始化）回退自然序。
              skills={((): PanelSkill[] => {
                const specs = playerPet?.skills ?? [];
                const order = playerPet?.skill_slot_order;
                // 2026-11-11 实机「传动仍看不出」真因：`skills` 含「聚能」等运行时技能，
                // 长度恒比 `skill_slot_order`（只覆盖携带技能）多 1 ⇒ 旧的
                // `order.length === specs.length` 判据永远为 false，直接回退自然序，
                // 排序代码从未生效。改为：order 非空即按它取携带技能，其余技能（聚能/授予技）
                // 追加在后面（面板把聚能放进固定槽，不依赖顺序）。
                const ordered = orderPanelSkills(specs, order);
                return ordered.map<PanelSkill>((sk) => ({
                  skill_id: sk.name,
                  name: sk.name,
                  type: sk.type,
                  power: sk.power,
                  category: sk.category,
                  cost: sk.energy_cost,
                  displayPower: null,
                  // 能耗星着色基准：skill_overrides 的 cost_delta 反推基准能耗（引擎单一真相源）
                  baseCost: sk.energy_cost - (playerPet?.skill_overrides?.[sk.name]?.cost_delta ?? 0),
                  // ADR-294：可负担性（有效总能耗）与变形来源由引擎状态直接下发，
                  // 面板按三态渲染（灰显可点 + 只提示，不提交）
                  usable: sk.usable,
                  morphFrom: sk.morph_from ?? null,
                  // 长按看效果（ADR-336 交互补齐）：目录里的技能描述
                  description: skillDescByNameRef.current.get(sk.name) ?? null,
                  cooldownRemaining: playerPet?.skill_cooldowns?.[sk.name] ?? 0,
                  // ADR-371：明暗两级判定随快照下发（固有 + 特性授予，如长久保存
                  // 制法给聚能加暗分支）——弹面板的唯一判据，禁止按技能名静态判。
                  choices: sk.choices ?? null,
                  lightDesc: sk.light_description ?? null,
                  darkDesc: sk.dark_description ?? null,
                }));
              })()}
              selectedSkillId={null}
              onSelectSkill={(s) => {
                const idx = (playerPet?.skills ?? []).findIndex((x) => x.name === s.skill_id);
                if (idx < 0) return;
                // 明暗分支先弹 sheet 选分支（skill_choice 契约）：判定 = 快照 choices
                // 非空（ADR-371 两级判定：固有 + 特性授予；静态按名判定查不到授予，
                // 曾致半朽蜜果灵聚能被直接按明结算）。无分支点击即行动。
                if (s.choices && s.choices.length > 0) {
                  setChoiceSkillPending({
                    skillIdx: idx,
                    name: s.name,
                    lightDesc: s.lightDesc ?? null,
                    darkDesc: s.darkDesc ?? null,
                  });
                } else actSkill(idx);
              }}
              effectiveness={effectivenessBySkill}
              isMyTurn={canAct}
              enabled={canAct}
              extraTools={
                <>
                  {/* ADR-073 D2：AI 建议入口已随 assistant 分支摘除（对战内禁止建议入口，
                      CORR-BATTLE-006；军师面板单点在 /self-combat?assistant=1） */}
                  {equippedMagic && playerSide && playerSide.resonance_uses_left > 0 && (
                    <ResonanceArmChip
                      armed={armedResonance}
                      onToggle={() => setArmedResonance((v) => !v)}
                      disabled={!canUseResonanceNow}
                      disabledReason={
                        evolutionBlockedByBloodline
                          ? t('battle_resonance_reason_no_leader_bloodline')
                          : !canUseResonanceNow
                            ? (playerSide?.resonance_cooldown ?? 0) > 0
                              ? t('battle_resonance_reason_cooldown', { count: playerSide?.resonance_cooldown ?? 0 })
                              : t('battle_resonance_reason_no_uses')
                            : null
                      }
                      label={t('backpack_resonance')}
                      kind={magicKind}
                      testId="resonance_arm_chip"
                      onConfirm={magicKind === 'evolution_power' ? confirmEvolutionPower : undefined}
                    />
                  )}
                  {armedResonance && (
                    <span style={{ fontSize: 12, color: '#0d9488', /* @theme-fixed: 共鸣提示专用青文字 */ alignSelf: 'center' }}>
                      {t('local_ai_battle_resonance_armed', { name: t('backpack_resonance') })}
                    </span>
                  )}
                </>
              }
              onSwitch={playerPet ? () => setSwitchSheetOpen(true) : undefined}
              onBackpack={equippedMagic ? () => setBackpackOpen(true) : undefined}
              chargeEnergyText={playerPet ? `${playerPet.energy}/${playerPet.energy_cap ?? 10}` : null}
              onBattleLog={() => setLogModalOpen(true)}
              onToggleLayout={toggleLayout}
              isLandscape={isLandscape}
              unavailableText={playerPet?.fainted ? t('local_ai_battle_current_fainted') : t('local_ai_battle_no_skill_data')}
            />
          }
        />
      )}

      {/* 背包（共鸣魔法）：对齐参考端 resonance_magic_sheet——只列装备的那一种，
          展示 剩余次数/冷却；可用 → 点行 = armed 待发（再点行或 armed 条「取消」可撤） */}
      <Modal open={backpackOpen} onClose={() => setBackpackOpen(false)} title={t('battle_resonance_sheet_title')} maxWidth={420}>
        {equippedMagic ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
            {(['photosynthesis_heal', 'evolution_power', 'willpower_enhance'] as const)
              .filter((k) => k === magicKind)
              .map((k) => {
                // 键名按**引擎类型**（归一化后）判断；旧版按 camelCase 判断 ⇒ 永远走 else 分支
                const nameKey =
                  k === 'photosynthesis_heal'
                    ? 'battle_resonance_name_photosynthesis'
                    : k === 'evolution_power'
                      ? 'battle_resonance_name_evolution'
                      : 'battle_resonance_name_wish';
                const descKey =
                  k === 'photosynthesis_heal'
                    ? 'battle_resonance_desc_photosynthesis'
                    : k === 'evolution_power'
                      ? 'battle_resonance_desc_evolution'
                      : 'battle_resonance_desc_wish';
                const usable = canUseResonance;
                return (
                  <button
                    key={k}
                    data-testid={`backpack_magic_${k}`}
                    onClick={() => {
                      setArmedResonance((v) => !v);
                      setBackpackOpen(false);
                    }}
                    disabled={!usable}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: spacing.sm,
                      padding: '12px 14px',
                      borderRadius: borderRadius.lg,
                      border: `1px solid ${armedResonance ? colors.primary : colors.borderStrong}`,
                      background: armedResonance ? colors.primarySoft : colors.surface,
                      cursor: usable ? 'pointer' : 'not-allowed',
                      opacity: usable ? 1 : 0.5,
                      textAlign: 'left',
                    }}
                  >
                    <span style={{ fontSize: 22, color: '#009688' /* @theme-fixed: 共鸣星标专用青 */ }}>✦</span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: 'block', fontSize: 14, fontWeight: 600, color: colors.text }}>{t(nameKey)}</span>
                      <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>{t(descKey)}</span>
                    </span>
                    <span style={{ fontSize: 12, color: colors.textTertiary, flexShrink: 0 }}>
                      {playerSide && playerSide.resonance_cooldown > 0
                        ? t('battle_resonance_cooldown', { count: playerSide.resonance_cooldown })
                        : t('battle_resonance_left', { count: playerSide?.resonance_uses_left ?? 0 })}
                    </span>
                  </button>
                );
              })}
            {armedResonance && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 12, color: '#0d9488' }}>{t('local_ai_battle_resonance_armed', { name: t('backpack_resonance') })}</div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: colors.textSecondary, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="local_resonance_pause_confirm"
                    checked={resonancePauseConfirm}
                    onChange={(e) => setResonancePauseConfirm(e.target.checked)}
                  />
                  {t('battle_resonance_pause_confirm')}
                </label>
              </div>
            )}
          </div>
        ) : (
          <div style={{ fontSize: 13, color: colors.textTertiary, textAlign: 'center', padding: spacing.md }}>{t('battle_backpack_none')}</div>
        )}
      </Modal>

      {/* 队伍总览（点信息栏 6 槽存活指示器打开；复用在线页同一 sheet —— 对齐参考端 team_status_sheet） */}
      <TeamStatusSheet
        open={teamStatusSide != null}
        onClose={() => setTeamStatusSide(null)}
        title={teamStatusSide === 'opp' ? t('online_battle_team_status_enemy') : t('online_battle_team_status_my')}
        pets={((teamStatusSide === 'opp' ? aiSide : playerSide)?.pets ?? []).map((p) => ({
          id: String(p.instance_id),
          name: p.name,
          hp: p.hp,
          maxHp: p.max_hp,
          energy: p.energy,
          energyCap: p.energy_cap ?? null,
          types: p.types,
          fainted: p.fainted,
          isCurrent: (teamStatusSide === 'opp' ? aiSide : playerSide)?.current_idx === (teamStatusSide === 'opp' ? aiSide : playerSide)?.pets.indexOf(p),
        }))}
        isEnemy={teamStatusSide === 'opp'}
        onViewPet={(tp) => {
          const sideRef = teamStatusSide === 'opp' ? aiSide : playerSide;
          const found = sideRef?.pets.find((x) => String(x.instance_id) === tp.id);
          setTeamStatusSide(null);
          if (found) setInfoPet({ pet: found, isEnemy: teamStatusSide === 'opp' });
        }}
        testId="local_team_status_sheet"
      />

      {/* 完整战报（2026-10-30 回合动态分阶段呈现：由纯文本 log 换为结构化事件流——
          按回合分块 + 阶段头（phase_start）分组小标题 + 事件行（kind 着色，复用
          battleEventView 渲染规则）；BattleLogSheet 传 state=null，本地事件 id 走
          本地方言兜底链（名字_槽位下标 → 剥后缀；p1/p2 → 我方/敌方）。
          文本日志仍可经战场横幅 EventLog 查看。 */}
      <BattleLogSheet
        open={logModalOpen}
        onClose={() => setLogModalOpen(false)}
        turns={turnLog}
        state={null}
        myPlayerId="p1"
      />

      {/* ADR-337：对战反馈入口（自动带版本 / 引擎指纹 / 逐回合事件 / 当前局面） */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: spacing.sm }}>
        <BattleFeedbackButton
          surface="local-ai"
          turns={feedbackTurns}
          finalState={snapshot}
          battleKind="local_ai"
        />
      </div>

      {/* 强制换人选择（暂从云端恢复协议：玩家侧阵亡/脱离后选择替换精灵，对齐 Flutter 强制换人弹窗） */}
      {pendingChoice?.type === 'switch' && snapshot && (
        <Modal open onClose={() => {}} title={t('local_ai_battle_switch_title')} maxWidth={420}>
          <div style={{ fontSize: 13, color: colors.textSecondary, marginBottom: spacing.md, lineHeight: 1.6 }}>
            {t('local_ai_battle_switch_prompt', { name: pendingChoice.pet_name, reason: pendingChoice.is_faint ? t('local_ai_battle_switch_fainted') : t('local_ai_battle_switch_left') })}
          </div>
          <div data-testid="pending_switch" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {pendingChoice.alive.length === 0 && (
              <div style={{ fontSize: 13, color: colors.textTertiary }}>{t('local_ai_battle_no_switch_available')}</div>
            )}
            {pendingChoice.alive.map((idx) => {
              const p = snapshot.sides[pendingChoice.side_idx]?.pets[idx];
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

      {/* 进化方向选择（对齐 Flutter evolution_direction_dialog：进化之力 + 多首领形态选择方向） */}
      <EvolutionDirectionModal
        open={pendingChoice?.type === 'evolution'}
        pending={pendingChoice?.type === 'evolution' ? pendingChoice : null}
        onSelect={(sideIdx, choice) => resolveEvolution(sideIdx, choice)}
      />

      {/* 换人 sheet（存活非当前精灵；会话AR 行增强传 types/energy/立绘，对齐 Online/Android） */}
      <SwitchSheet
        open={switchSheetOpen}
        onClose={() => setSwitchSheetOpen(false)}
        title={t('local_ai_battle_switch_title')}
        options={switchOptions.map(({ p, i }) => ({ key: String(i), name: p.name, hp: p.hp, maxHp: p.max_hp, fainted: false, types: p.types, energy: p.energy, energyCap: p.energy_cap, spritePetName: p.name }))}
        onPick={(key) => actSwitch(Number(key))}
      />

      {/* 明/暗分支 sheet（明暗技能点击后选分支，带 skill_choice 提交，对齐 Online legal_skill_choices）。
          会话BF（P3）：标题附技能名（pending 自带 name）；按钮措辞统一「明/暗」走共享键。
          P1-5（2026-09-16 三端同步）：强制选择态 dismissible={false}（对齐 skill_choice_sheet.dart
          isDismissible:false + PopScope canPop:false，与 OnlineBattlePage 同口径），点遮罩不关闭。 */}
      <ChoiceSkillSheet
        open={choiceSkillPending != null}
        dismissible={false}
        onClose={() => setChoiceSkillPending(null)}
        onPick={(choice) => choiceSkillPending && actSkill(choiceSkillPending.skillIdx, choice)}
        skillName={choiceSkillPending?.name ?? null}
        lightDesc={choiceSkillPending?.lightDesc ?? null}
        darkDesc={choiceSkillPending?.darkDesc ?? null}
      />

      {/* ADR-073 D2：AI 军师结构化面板已迁出（单点 /self-combat?assistant=1；
          本页属对战进行中界面，禁止建议入口——CORR-BATTLE-006） */}

      {/* 对局结束弹窗（对齐 Flutter AlertDialog：胜/败 + 回合）+ 对局统计（存活数，会话O）+ 返回列表 */}
      {finished && (
        <Modal open onClose={() => navigate('/')} title={playerWon ? t('local_ai_battle_battle_result') : t('local_ai_battle_battle_defeat')} maxWidth={380}>
          <div style={{ textAlign: 'center', padding: spacing.sm }}>
            <div style={{ fontSize: 38, marginBottom: spacing.md }}>{playerWon ? '🏆' : '💀'}</div>
            <div style={{ fontSize: 14, color: colors.text, marginBottom: spacing.sm }}>
              {t('local_ai_battle_total_turns', { turns: snapshot?.turn ?? 0 })}            </div>
            {/* 对局统计：双方存活数（对齐 Flutter 结算统计语义；数据取自最终快照，不编造） */}
            <div data-testid="battle_end_stats" style={{ fontSize: 12, color: colors.textSecondary, marginBottom: spacing.sm }}>
              {t('local_ai_battle_alive_stats', {
                my: myAlive,
                myTotal: playerSide?.pets.length ?? 0,
                enemy: enemyAlive,
                enemyTotal: aiSide?.pets.length ?? 0,
              })}
            </div>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: spacing.md }}>
              {t('local_ai_battle_ai_improves')}            </div>
            <button data-testid="battle_end_back" onClick={() => navigate('/')} style={{ width: '100%', padding: '12px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>
              {t('back')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** 魔法 id → 引擎类型（对齐 data/resonance_magics.json / Flutter ResonanceMagicAttack） */
function magicTypeOf(magicId: number | null | undefined): string | null {
  const map: Record<number, string> = {
    104001: 'photosynthesis_heal', // 光合治愈
    104002: 'willpower_enhance',   // 愿力强化
    104007: 'evolution_power',     // 进化之力
  };
  return magicId != null ? (map[magicId] ?? null) : null;
}
