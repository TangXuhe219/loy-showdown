/**
 * 在线对战页（M2c · 服务端权威结算）
 *
 * 数据流：匹配页撮合后跳入 → 建立 WS（ws?token=&room_id=&player_id=）→
 * 首发确认（req_confirm_starter）→ evt_battle_start → 回合循环：
 *   evt_await_action（req_choose_skill）→ evt_turn_result（刷新双方状态）
 * 暂停处理：evt_await_switch → 换人弹窗（req_choose_switch_pets）；
 *            evt_await_evolution_direction → 方向弹窗（req_choose_evolution_direction）
 * 结束：evt_battle_end → POST /match/report（幂等）→ 精灵速度排行，同速分组展示胜负 + 跳转入口
 *
 * 布局对齐 AI 对战页：双方当前出战精灵 + 场上阵容配置 + 底部技能操作区
 * ✅ 符合 L1-003（UI 仅渲染，对局状态来自 store）、L1-014（状态提升全局）、L1-012（WS 边界收敛于 battleWs） */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, tint, typography, HarmonyCard, Modal, TypeIcon, useToast, battleState as battleStateTokens, borderRadius } from '@loyshowdown/shared-ui';
import { Frown, Trophy, X } from 'lucide-react';
import { connectBattleWsWithReconnect, type ServerWsMessage, type WsBattleState, type WsPet, type WsSide } from '../data/battleWs';
// 形态级头像（敌方预览 form_name → 小头像；CORR-RECOG-003 多形态同名可区分）。
import { petHeadUrlByPetNameForm } from '../data/petCatalog';
import { reportMatch } from '../api/battle';
import { enqueueMatchReport } from '../service/matchReportQueue';
// C12：自建房间对局结束后关闭房间会话（对齐 Flutter onBattleEndReturn close）
import { leaveRoom } from '../api/rooms';
// ADR-048 F-4：对局结束埋点（核心动作 B）。
import { trackEvent } from '../service/eventTracker';
import { TrackEvents } from '../analytics/trackEvents.generated';
import { getAccessToken, useAuthStore } from '../stores/authStore';
import { useOnlineBattleStore, consumeRecoveryPending, peekBattleRecovery, type ReadyPet } from '../stores/onlineBattleStore';
import { useCustomRoomStore } from '../stores/customRoomStore';
// ADR-027：在线对局逐回合数据上传（pvp_human，仅事件流）
import type { TurnUploadEntry, TurnsUploadMeta } from '../api/analyticsUpload';
import { enqueueBattleUpload } from '../core/battleUploader';
import { generateBattleUid } from '../data/battleUploadStore';
// B3：在线对局写本地战绩（/battles 可见）+ pvp_human/pvp_room 口径区分
import { saveBattleRecord, type BattleRecord } from '../data/battleRecordStore';
import { getBattleMeta } from '../data/battleMeta';
import { consumeBattleKind, markRoomBattleTransfer, type OnlineBattleKind } from '../data/battleKindMarker';
import { TYPE_LABELS, labelOf } from './battleView';
import { loadTypeChart, multiplierAgainst, type TypeChart } from '../data/typeChartCatalog';
import { ChoiceSkillSheet, ResonanceArmChip, SwitchSheet, resonanceTypeOfMagicId } from '../components/battle/BattlePrimitives';
import BattleReadyStage from '../components/battle/BattleReadyStage';
// ADR-053 AD-5：沉浸式对战页（三模式共用；竖屏=敌栏→场地→我栏→行动面板，横屏=左列我/右列敌）
import BattleStage, { type StageSide } from '../components/battle/BattleStage';
import BattleActionPanel from '../components/battle/BattleActionPanel';
// 朝向模式（auto→landscape→portrait 循环；与首发确认页共用同一 hook 与断点）
import { useBattleLayoutMode } from '../hooks/useBattleLayoutMode';
// B7：回合事件浮层（对齐 Flutter turn_event_banner，逐条渐进展示 + eventDisplaySpeed）
import TurnEventBanner from '../components/battle/TurnEventBanner';
// B13：队伍状态总览 sheet（双方 6 只 HP/状态，对齐 Flutter team_status_sheet）
import TeamStatusSheet from '../components/battle/TeamStatusSheet';
// B6：精灵详情面板（6 分区，对齐 Flutter battle_info_panel + sections/）
import InfoPanel, { type InfoPanelPet } from '../components/battle/InfoPanel';
// B6：技能库描述注入（技能详情分区）；B18：结构化事件 → 战报文本行
import { loadSkillCatalog } from '../data/skillCatalog';
// 会话AD（P2）：战报裸技能 id 解析（注册全局解析器，battleEventView 各消费方零改动生效）
import { buildSkillNameResolver, eventToView, parseEventsJson, registerSkillNameResolver } from '../components/battle/battleEventView';
// B4：赛后阵容点评 sheet（仅匹配类对局展示，自建房间排除）
import PostBattleReviewSheet from '../components/battle/PostBattleReviewSheet';
// B11：分支进化方向选择 sheet（消费 evt_await_evolution_direction.directions，替代硬编码方向 0）
import EvolutionDirectionSheet from '../components/battle/EvolutionDirectionSheet';
// B12：完整战斗日志 sheet（全量分回合，替代 EventLog 尾部 6 行截断的只读视图）
import BattleLogSheet from '../components/battle/BattleLogSheet';
import { BattleFeedbackButton } from '../components/battle/BattleFeedbackButton';
// ADR-336：对战动效（计划驱动）——浮字层按拍与横幅同刻显示（原「WS 回调批量提取」退役）
import { BattleFloatLayer } from '../components/battle/motion/BattleFloatLayer';
import { useBattleMotion } from '../components/battle/motion/useBattleMotion';
import { toStageMotion } from '../components/battle/motion/stageMotion';
import { buildSideOfPet } from '../components/battle/motion/battleSideOfPet';
// 会话BA（P3）：血脉徽章（对齐 bloodline_badge.dart；仅己方渲染，敌方防泄露不构造）

/** B14：客户端对局奖励提示数值（对齐 Flutter CoinRewardConfig：胜 +2 / 负或平 +1；
 * 服务端每日上限耗尽时实际到账 0，客户端提示仍展示，属预期低概率场景） */
const COIN_REWARD_WIN = 2;
const COIN_REWARD_LOSE = 1;

/** 会话W16（N2）：reconnect_failed 致命判定窗口（对齐服务端断线宽限 30s）——
 * 窗内视为瞬态（快速刷新时新连接先于旧连接 close 到达，首拒重试即愈），超窗全败 = 死房 */
const RECONNECT_FATAL_WINDOW_MS = 30000;

/** 我方侧在 sides 中的索引（按 player_id 匹配 store.playerId*/
function mySideIndex(state: WsBattleState | null, myId: string | null): number {
  if (!state || !myId) return 0;
  return state.sides.findIndex((s) => s.player_id === myId) >= 0
    ? state.sides.findIndex((s) => s.player_id === myId)
    : 0;
}

/** 当前出战精灵 */
/**
 * WS 单方 → 沉浸式对战页 `StageSide`（ADR-053 AD-5 适配层）。
 * 血脉仅我方投影（敌方防泄露不传，对齐 side_info_bar isEnemy 分支）：由 lookup 按 pet id 反查 ReadyPet。
 */
function toStageSide(
  side: WsSide,
  bloodlineLookup?: (petId: string) => { bloodlineType?: string | null; bloodlineElement?: string | null } | undefined,
): StageSide {
  return {
    playerName: side.player_name,
    currentIndex: side.pets.findIndex((p) => p.id === side.current_pet_id),
    posMark: side.pos_mark ?? null,
    negMark: side.neg_mark ?? null,
    devotions: side.devotions,
    resonanceLeft: side.resonance_uses_left,
    resonanceCooldown: side.resonance_cooldown,
    pets: side.pets.map((p) => {
      const bl = bloodlineLookup?.(p.id);
      return {
        id: p.id,
        name: p.name,
        types: p.types,
        hp: p.hp,
        maxHp: p.max_hp,
        energy: p.energy,
        energyCap: p.energy_cap ?? null,
        fainted: p.fainted,
        traitName: p.trait_name ?? null,
        bloodlineType: bl?.bloodlineType ?? null,
        bloodlineElement: bl?.bloodlineElement ?? null,
        statusEffects: p.status_effects ?? [],
        statBuffs: p.stat_buffs ?? [],
      };
    }),
  };
}

function currentPet(side: WsSide | undefined): WsPet | null {
  if (!side) return null;
  return side.pets.find((p) => p.id === side.current_pet_id) ?? side.pets[0] ?? null;
}

/** 会话AV（P2）：克制关系徽章（克制=绿圈向上三角 / 抵抗=红圈向下三角 / 普通=白圈圆点；3倍/0.25倍加外圈）。
 *  v1.9 裁定：克制/抵抗色以参考端 type_matchup_grid.dart:111-112 权威（AppColors.success/error）
 *  为准 = colors.success #64BB5C / colors.error #E84026（原 Material 绿红弃用）。
 *  倍率由调用方按 typeChartCatalog 对敌方当前出战精灵补算（协议无 type_effectiveness）。 */
function EffectivenessBadge({ effectiveness }: { effectiveness: number }) {
  const isSuper = effectiveness > 1;
  const isResist = effectiveness < 1;
  const ring = isSuper ? colors.success : isResist ? colors.error : colors.surface;
  const double = effectiveness >= 2.5 || effectiveness <= 0.35;
  return (
    <span
      title={`×${effectiveness}`}
      style={{
        width: 18,
        height: 18,
        borderRadius: '50%',
        background: ring,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        border: '1px solid rgba(0,0,0,0.3)', // @theme-fixed: 属性徽标描边（固定中性，保证任意属性底上都可辨）
        boxShadow: double ? `0 0 0 2px ${ring}66` : undefined,
        fontSize: 10,
        lineHeight: 1,
        color: isSuper || isResist ? colors.onPrimary : colors.textSecondary,
        flexShrink: 0,
      }}
    >
      {isSuper ? '▲' : isResist ? '▼' : '●'}
    </span>
  );
}


/** 会话AV（P2）：结算统计单格（对齐 battle_page.dart _StatChip：图标 + 标签小字 + 数值） */
function EndStatChip({ icon, label, value, color }: { icon: string; label: string; value: string; color?: string }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <span style={{ fontSize: 16 }}>{icon}</span>
      <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-start', lineHeight: 1.3 }}>
        <span style={{ fontSize: 10, color: colors.textTertiary }}>{label}</span>
        <span style={{ fontSize: 15, fontWeight: 700, color: color ?? colors.text }}>{value}</span>
      </span>
    </span>
  );
}

/** B6：WsPet → InfoPanel 详情投影。会话BF（P3）：六维（WsPet 四维+hp+speed 已下发）
 * + 血脉（bloodline 仅己方由调用方从 myReadyPets 反查传入；敌方防泄露不传，对齐 side_info_bar.dart isEnemy 分支）。 */
function toInfoPanelPet(p: WsPet, bloodline?: { bloodlineType?: string | null; bloodlineElement?: string | null }): InfoPanelPet {
  return {
    id: p.id,
    name: p.name,
    types: p.types,
    hp: p.hp,
    maxHp: p.max_hp,
    energy: p.energy,
    energyCap: p.energy_cap ?? null,
    speed: p.stats_effective?.speed ?? p.speed,
    traitName: p.trait_name ?? null,
    fainted: p.fainted,
    statusEffects: (p.status_effects ?? []).map((se) => ({ label: se.status_type, stacks: se.stacks })),
    statBuffs: [
      ...(p.stat_buffs ?? []).map((b) => ({ label: b.label, stacks: b.stacks, kind: b.kind, display: b.display })),
      // 折射等「内部通道」上图标（2026-11-11，与本地页同口径）：连击/能耗减免写在
      // trait_buffs（Record<key, stacks>），此前图标层不渲染 ⇒ 效果在生效但不可见。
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
    traitBuffLabels: p.trait_buff_labels ?? {},
    trait_buffs: p.trait_buffs ?? {},
    skills: p.skills.map((s) => ({ name: s.name, type: s.type, power: s.power, category: s.category, cost: s.cost })),
    // 六维优先显实战值（含特性条件加成 + buff；ADR-294 面板投影）——
    // 引擎伤害链本就走 effective_stats，旧面板只报 spec.stats 基础值
    // ⇒ 玩家看到「特性加伤没上面板」。
    stats: p.stats_effective
      ? {
          hp: p.stats_effective.hp,
          attack: p.stats_effective.attack,
          magicAttack: p.stats_effective.magic_attack,
          defense: p.stats_effective.defense,
          magicDefense: p.stats_effective.magic_defense,
          speed: p.stats_effective.speed,
        }
      : {
          hp: p.max_hp,
          attack: p.attack,
          magicAttack: p.magic_attack,
          defense: p.defense,
          magicDefense: p.magic_defense,
          speed: p.speed,
        },
    bloodlineType: bloodline?.bloodlineType ?? null,
    bloodlineElement: bloodline?.bloodlineElement ?? null,
  };
}

/** D4（会话V）：ReadyPet → InfoPanel 只读投影（无运行时状态：满血/零能量/无状态效果；
 * stats 缺省（敌方预览未合成）按 0 降级，弱点/特性/技能分区仍可渲染）。
 * 会话BF（P3）：stats 六维透传进 InfoPanel 六维分区 + 血脉透传（ready 详情弹窗徽标）。 */
function readyPetToInfoPanelPet(p: ReadyPet): InfoPanelPet {
  return {
    id: p.id,
    name: p.name,
    types: p.types,
    hp: p.stats?.hp ?? 0,
    maxHp: p.stats?.hp ?? 0,
    energy: 0,
    energyCap: null,
    speed: p.stats?.speed ?? 0,
    traitName: p.traitName ?? null,
    fainted: false,
    statusEffects: [],
    statBuffs: [],
    skills: p.skills ?? [],
    stats: p.stats
      ? {
          hp: p.stats.hp,
          attack: p.stats.attack,
          magicAttack: p.stats.magicAttack,
          defense: p.stats.defense,
          magicDefense: p.stats.magicDefense,
          speed: p.stats.speed,
        }
      : undefined,
    bloodlineType: p.bloodlineType ?? null,
    bloodlineElement: p.bloodlineElement ?? null,
  };
}


function ensureSkeletonKeyframes(): void {
  if (typeof document === 'undefined' || document.getElementById('ba-skeleton-keyframes')) return;
  const style = document.createElement('style');
  style.id = 'ba-skeleton-keyframes';
  style.textContent = `
@keyframes baSkeletonPulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}`;
  document.head.appendChild(style);
}

/** 骨架灰块（BK④：surfaceSecondary 随暗色档自动生效，原 rgba(0,0,0,0.08) 暗底黑叠黑不可见） */
function SkeletonBlock({ w, h, radius = 4 }: { w?: number | string; h: number; radius?: number }) {
  return (
    <div
      style={{
        width: w,
        height: h,
        borderRadius: radius,
        background: colors.surfaceSecondary,
        animation: 'baSkeletonPulse 1.4s ease-in-out infinite',
      }}
    />
  );
}

/** 骨架圆（头像位；BK④ 同 SkeletonBlock 换 token 底色） */
function SkeletonCircle({ diameter }: { diameter: number }) {
  return <div style={{ width: diameter, height: diameter, borderRadius: '50%', background: colors.surfaceSecondary, animation: 'baSkeletonPulse 1.4s ease-in-out infinite', flexShrink: 0 }} />;
}

// ── BK①：重连脉冲点动画（对齐 battle_page.dart _PulsingDots；独立注入——刷新恢复局
//    挂载即有 battleState 不渲染骨架屏，骨架 keyframes 未注入时本动画仍需生效） ──
function ensureReconnectDotsKeyframes(): void {
  if (typeof document === 'undefined' || document.getElementById('bk-reconnect-dots-keyframes')) return;
  const style = document.createElement('style');
  style.id = 'bk-reconnect-dots-keyframes';
  style.textContent = `
@keyframes bkReconnectDotPulse {
  0%, 100% { opacity: 0.25; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1); }
}`;
  document.head.appendChild(style);
}

/** BK①：重连中脉冲点（三点渐次脉冲，嵌入断线横幅行首） */
function PulsingDots() {
  ensureReconnectDotsKeyframes();
  return (
    <span data-testid="online_reconnect_dots" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          style={{
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: colors.warning,
            animation: 'bkReconnectDotPulse 1.1s ease-in-out infinite',
            animationDelay: `${i * 0.18}s`,
          }}
        />
      ))}
    </span>
  );
}

/**
 * 会话BA（P3）：对战连接中骨架屏（对齐 battle_page.dart _BattleLoadingSkeleton 四段：
 * 敌方信息栏 / 空白场地 / 我方信息栏 / 技能栏 4 按钮位）——WS 建连期替代空数据页，
 * 让用户感知「对局正在加载」。
 */
function BattleLoadingSkeleton() {
  ensureSkeletonKeyframes();
  const sideBar = (isEnemy: boolean) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: isEnemy ? tint(colors.error, 8) : tint(colors.info, 8) }}>
      {!isEnemy && <SkeletonCircle diameter={44} />}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6, alignItems: isEnemy ? 'flex-end' : 'flex-start' }}>
        <SkeletonBlock w={100} h={12} />
        <SkeletonBlock w="80%" h={8} />
      </div>
      {isEnemy && <SkeletonCircle diameter={44} />}
    </div>
  );
  return (
    <div data-testid="online_battle_skeleton">
      {sideBar(true)}
      <div
        style={{
          height: 170,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: `linear-gradient(180deg, ${tint(colors.error, 6)}, ${colors.background}, ${tint(colors.info, 6)})`,
        }}
      >
        <SkeletonBlock w={160} h={14} />
      </div>
      {sideBar(false)}
      {/* 技能栏骨架：4 个等宽按钮位 */}
      <div style={{ display: 'flex', gap: 8, padding: 8 }}>
        <div style={{ flex: 1 }}>
          <SkeletonBlock w="100%" h={44} radius={10} />
        </div>
        <div style={{ flex: 1 }}>
          <SkeletonBlock w="100%" h={44} radius={10} />
        </div>
        <div style={{ flex: 1 }}>
          <SkeletonBlock w="100%" h={44} radius={10} />
        </div>
        <div style={{ flex: 1 }}>
          <SkeletonBlock w="100%" h={44} radius={10} />
        </div>
      </div>
    </div>
  );
}

/** 在线对战、悬浮战斗助手等依赖服务端/悬浮窗的功能将在后续阶段对齐（见 ADR-005 §二）。*/
export default function OnlineBattlePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // 逐字段 selector 订阅（L1-011）：此前整店订阅，store 里任何字段变更（含每条
  // pushLog 写入的 turnLog）都会重渲染整页；action 引用稳定，单独订阅零重渲染。
  const roomId = useOnlineBattleStore((s) => s.roomId);
  const playerId = useOnlineBattleStore((s) => s.playerId);
  const opponentName = useOnlineBattleStore((s) => s.opponentName);
  const battleState = useOnlineBattleStore((s) => s.battleState);
  // ── ReadyStage（首发确认）状态：我方出战队 / 对手阵容预览 / 双方确认标记 ──
  const myReadyPets = useOnlineBattleStore((s) => s.myReadyPets);
  const enemyTeam = useOnlineBattleStore((s) => s.enemyTeam);
  const myConfirmed = useOnlineBattleStore((s) => s.myConfirmed);
  const enemyConfirmed = useOnlineBattleStore((s) => s.enemyConfirmed);
  const awaitAction = useOnlineBattleStore((s) => s.awaitAction);
  const awaitSwitch = useOnlineBattleStore((s) => s.awaitSwitch);
  const awaitEvolution = useOnlineBattleStore((s) => s.awaitEvolution);
  const end = useOnlineBattleStore((s) => s.end);
  const report = useOnlineBattleStore((s) => s.report);
  const setBattleState = useOnlineBattleStore((s) => s.setBattleState);
  const setAwaitAction = useOnlineBattleStore((s) => s.setAwaitAction);
  const setAwaitSwitch = useOnlineBattleStore((s) => s.setAwaitSwitch);
  const setAwaitEvolution = useOnlineBattleStore((s) => s.setAwaitEvolution);
  const setEnemyTeam = useOnlineBattleStore((s) => s.setEnemyTeam);
  const setMyConfirmed = useOnlineBattleStore((s) => s.setMyConfirmed);
  const setEnemyConfirmed = useOnlineBattleStore((s) => s.setEnemyConfirmed);
  const pushLog = useOnlineBattleStore((s) => s.pushLog);
  const setEnd = useOnlineBattleStore((s) => s.setEnd);
  const setReport = useOnlineBattleStore((s) => s.setReport);

  const wsRef = useRef<ReturnType<typeof connectBattleWsWithReconnect> | null>(null);
  /** 会话W16（N2）：首次 reconnect_failed 时刻（null=无）；连接恢复或对局活跃即清零 */
  const reconnectFailedAtRef = useRef<number | null>(null);
  /** 首发确认是否已发送中…*/
  const starterSentRef = useRef(false);
  /** 首发选择（默认第 0 只；发送 req_confirm_starter 前本地高亮） */
  const [selectedStarterId, setSelectedStarterId] = useState<string | null>(myReadyPets[0]?.id ?? null);
  /** 首发确认倒计时（服务端 STARTER_CONFIRM_TIMEOUT_SECS=30；客户端本地近似展示） */
  const [readySeconds, setReadySeconds] = useState(30);
  // ── #19：断线重连 UI 形态（宽限倒计时 + 立即重连按钮；自动重连逻辑在 battleWs 未动） ──
  const [wsDisconnected, setWsDisconnected] = useState(false);
  /** 服务端断线宽限期倒计时（referee 宽限 30s；归 0 后横幅转「超出宽限」文案） */
  const [graceSeconds, setGraceSeconds] = useState(30);
  // ── 会话W（2026-09-08）：对手离线/回归横幅（服务端 EvtOpponentDisconnected/
  // EvtOpponentReconnected W13 已下发，本批补消费位；null = 对手在线） ──
  const [oppOfflineSeconds, setOppOfflineSeconds] = useState<number | null>(null);
  // ── 会话BA（P2）：回合结束确认提交段（对齐 battle_page.dart battleUiState）——
  // selectedSkillId/pendingSwitchId 为本地选中态（可反悔重选），经「回合结束」统一提交；
  // 技能与换人互斥（选一方清另一方）。 ──
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [pendingSwitchId, setPendingSwitchId] = useState<string | null>(null);
  // ── 会话BA（P2）→ ADR-336（2026-11-11）：伤害飘字改由动效计划按拍驱动
  // （BattleFloatLayer 消费 motionState.activeFloats，与横幅同刻），
  // 原「evt_turn_result 批量提取 + id 发号 + onDone 回收」三件套退役。 ──
  // ── 会话BA（P3）：WS 建连门控（骨架屏）+ 重连进度（第 N 次尝试 · 下次 X 秒后） ──
  const [wsOpen, setWsOpen] = useState(false);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [retrySeconds, setRetrySeconds] = useState(0);

  // 首发确认倒计时：开战或双方已确认后停止；到 0 后保持显示（服务端将按超时判胜/作废）
  useEffect(() => {
    if (battleState || (myConfirmed && enemyConfirmed) || readySeconds <= 0) return;
    const timer = setTimeout(() => setReadySeconds((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(timer);
  }, [readySeconds, battleState, myConfirmed, enemyConfirmed]);

  // #19：断线宽限倒计时（对齐服务端 referee 断线宽限期 30s；断线横幅展示用）
  useEffect(() => {
    if (!wsDisconnected || graceSeconds <= 0) return;
    const timer = setTimeout(() => setGraceSeconds((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(timer);
  }, [wsDisconnected, graceSeconds]);

  // 会话BA（P3）：重连尝试「下次 X 秒后」本地递减（onRetryAttempt 每次尝试重置）
  useEffect(() => {
    if (!wsDisconnected || retrySeconds <= 0) return;
    const timer = setTimeout(() => setRetrySeconds((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(timer);
  }, [wsDisconnected, retrySeconds]);

  // 会话W：对手离线宽限倒计时（remaining_seconds 由服务端下发，与 referee 宽限期同源）
  useEffect(() => {
    if (oppOfflineSeconds == null || oppOfflineSeconds <= 0) return;
    const timer = setTimeout(() => setOppOfflineSeconds((s) => (s == null ? s : Math.max(0, s - 1))), 1000);
    return () => clearTimeout(timer);
  }, [oppOfflineSeconds]);
  /** 是否已上报（end 后只上报一次） */
  const reportRef = useRef(false);
  // ── ADR-027：逐回合事件流采集（pvp_human，仅事件F12 维特征服务端未下发） ──
  const onlineTurnsRef = useRef<TurnUploadEntry[]>([]);
  const lastTurnRef = useRef(0);
  const uploadQueuedRef = useRef(false);
  /** 已消费的服务端累计事件数（服务端 events 累计递增；客户端按长度切每回合增量） */
  const lastEventsLenRef = useRef(0);
  /** B3：本局口径（pvp_human=匹配/挑战；pvp_room=自建房间，排除训练与点评）。
   * useState 惰性初始化：consumeBattleKind 读后即清，仅本组件首帧消费一次。
   * 会话AD（P1 刷新恢复）：恢复的对局若为房间局，此处重打 pvp_room 标记
   * （首次挂载已消费清除；放在本页挂载时机，避免恢复快照残留误标下一场匹配局）。 */
  const [battleKind] = useState<OnlineBattleKind>(() => {
    if (peekBattleRecovery()?.isRoomBattle) markRoomBattleTransfer();
    return consumeBattleKind();
  });
  /** B4：赛后点评 sheet 关闭标记（跳过/提交成功后不再弹出） */
  const [reviewDismissed, setReviewDismissed] = useState(false);
  /** B11：进化方向候选（evt_await_evolution_direction.directions；store 不可放，页面本地态即可——弹窗生命周期不跨页） */
  const [evoDirections, setEvoDirections] = useState<Array<{ name: string; trait_name: string | null }>>([]);
  /** B12：完整战斗日志 sheet 开关（数据源 = onlineTurnsRef 逐回合事件增量） */
  const [logSheetOpen, setLogSheetOpen] = useState(false);
  // ── B7：本回合事件增量（新回合到达触发 TurnEventBanner 渐进展示） ──
  const [turnEventsJson, setTurnEventsJson] = useState<string | null>(null);
  // ── B5：主动换人 sheet 开关（对齐 Flutter ActionMode.switch） ──
  const [activeSwitchOpen, setActiveSwitchOpen] = useState(false);
  // ── B13：队伍状态总览 sheet（'my' / 'opp'） ──
  const [teamStatusSide, setTeamStatusSide] = useState<'my' | 'opp' | null>(null);
  // ── B6：精灵详情（InfoPanel；pet + 是否敌方） ──
  const [infoPet, setInfoPet] = useState<{ pet: WsPet; isEnemy: boolean } | null>(null);
  // ── D4（会话V）：ready 阶段详情（只读 InfoPanel；数据源 = 合成 ReadyPet，不依赖 battleState） ──
  const [readyInfoPet, setReadyInfoPet] = useState<ReadyPet | null>(null);
  /** B6：技能名 → 描述（技能库注入 InfoPanel 技能详情分区；加载失败静默降级为无描述） */
  const [skillDescByName, setSkillDescByName] = useState<Record<string, string>>({});
  // ── 会话AV（P2）：敌方精灵已释放技能名（InfoPanel 防泄露过滤，对齐 _visibleSkills；
  //    数据源 = evt_turn_result 增量 damage 事件，attacker_id → 已解析技能名集合） ──
  const [enemyUsedSkills, setEnemyUsedSkills] = useState<Record<string, string[]>>({});
  const skillNameResolverRef = useRef<((raw: string) => string) | null>(null);
  const { toast } = useToast();
  /** B14：奖励 toast 已展示标记（evt_battle_end 只 toast 一次） */
  const rewardToastShownRef = useRef(false);

  const myId = playerId;
  const accountId = useAuthStore((s) => s.account?.id) ?? 'guest';
  // D3：顶栏双方名（我方=注册昵称兜底用户名，对齐 CustomRoomPanel playerNameOf 口径；
  // 对手=evt_opponent_joined.opponent_name，未加入前显示等待文案）
  const authAccount = useAuthStore((s) => s.account);
  const authPlayer = useAuthStore((s) => s.player);
  const myReadyName = authPlayer?.nickname || authAccount?.username || t('online_battle_fallback_player');
  const oppReadyName = opponentName ?? t('online_battle_wait_opponent_join');
  const sideIdx = mySideIndex(battleState, myId);
  const mySide: WsSide | undefined = battleState?.sides[sideIdx];
  const oppSide: WsSide | undefined = battleState?.sides[1 - sideIdx];
  const myPet = currentPet(mySide);
  const oppPet = currentPet(oppSide);
  /** 我方宠物 id → 展示名（本方行动回显用；state 未就绪/未命中兜底原 id，对齐 :605 nameLookup 口径） */
  const myPetNameOf = (id: string): string => mySide?.pets.find((p) => p.id === id)?.name ?? id;

  // B6：技能描述库（名字 → 描述；对齐 Flutter skillSupplementByNameProvider 的描述补全）。
  // 会话AD（P2）：顺带注册全局技能名解析器（战报 skill_name 裸 id 兜底翻译）。
  useEffect(() => {
    let cancelled = false;
    loadSkillCatalog()
      .then((list) => {
        if (cancelled) return;
        const map: Record<string, string> = {};
        for (const s of list) {
          if (s.name && s.description) map[s.name] = s.description;
        }
        setSkillDescByName(map);
        const resolver = buildSkillNameResolver(list);
        skillNameResolverRef.current = resolver;
        registerSkillNameResolver(resolver);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // 会话AD（P1 刷新恢复）：恢复挂载提示（仅恢复起局的一次；对局中恢复随后由
  // evt_reconnect 的「已恢复对战」toast 覆盖，ready 阶段恢复由此提示补位）。
  useEffect(() => {
    if (consumeRecoveryPending()) toast(t('online_battle_recovered_session'), 'success');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── 行动面板本地状态（对齐 AI/Android：共鸣 armed 开关 + 明暗分支） ──
  const [armed, setArmed] = useState(false);
  const [choicePending, setChoicePending] = useState<{ skillId: string; lightDesc?: string | null; darkDesc?: string | null } | null>(null);
  // ── 会话BF（P3）：技能长按/右键详情（对齐 action_panel.dart:365 onLongPress →
  //    battle_page.dart:457-459 showSkillDetail 中央详情；web 以轻量 Modal 承载） ──
  const [skillDetail, setSkillDetail] = useState<{ id: string; name: string; type: string; power: number; category: string; cost: number; displayPower: number | null } | null>(null);
  const openSkillDetail = (s: { skill_id: string; name: string; type: string; power: number; category: string; cost: number; displayPower: number | null }) =>
    setSkillDetail({ id: s.skill_id, name: s.name, type: s.type, power: s.power, category: s.category, cost: s.cost, displayPower: s.displayPower });
  /** 服务端合法技能/明暗分支映射（legal_skill_choices） */
  const legalBySkill = useMemo(() => new Map((awaitAction ?? []).map((c) => [c.skill_id, c])), [awaitAction]);
  /** 双方存活计数 + 天气文案（BattleStatusBar 数据） */
  const myAlive = mySide?.pets.filter((p) => !p.fainted).length ?? 0;
  const oppAlive = oppSide?.pets.filter((p) => !p.fainted).length ?? 0;

  /** 可点技能：await_action（legal_skill_choices 优先），否则当前宠技能面。
   * ADR-294 AD-4：**不再按 usable 过滤**——不可负担的技能要保留在面板上（灰显 + 点击只提示），
   * 否则「能量不足就把格子藏起来」会让玩家看不到自己的技能、也拿不到原因。 */
  const usableSkills = useMemo(() => {
    if (awaitAction && awaitAction.length > 0) {
      return awaitAction.map((c) => {
        const skill = myPet?.skills.find((s) => s.id === c.skill_id);
        return {
          skill_id: c.skill_id,
          name: skill?.name ?? c.skill_id,
          power: skill?.power ?? 0,
          category: skill?.category ?? '',
          cost: skill?.cost ?? 0,
          type: skill?.type ?? '',
          displayPower: skill?.display_power ?? null,
          // 可负担性/变形来源取服务端槽位真值（与 legal 列表一一对应）
          usable: skill?.usable ?? true,
          morphFrom: skill?.morph_from ?? null,
        };
      });
    }
    return (myPet?.skills ?? []).map((s) => ({
      skill_id: s.id,
      name: s.name,
      power: s.power ?? 0,
      category: s.category,
      cost: s.cost,
      type: s.type,
      displayPower: s.display_power,
      usable: s.usable,
      morphFrom: s.morph_from ?? null,
    }));
  }, [awaitAction, myPet]);

  /** 会话BF（P2）：我方行动态判定（对齐 battle_page.dart:733 isWait = legalSkillChoices.isEmpty 的反义）。
   * awaitAction 为 null 或空数组均视为等待态：技能网格整体替换为 spinner 提示（action_panel.dart _WaitingHint），
   * 「回合结束」pill / 换人 / 共鸣 armed 同源互斥；暂停事件（强制换人/进化方向）已清 awaitAction 一并落等待态。 */
  const isMyTurn = Boolean(awaitAction && awaitAction.length > 0);

  // ── 朝向模式（对战页与首发确认页共用同一 hook：auto→landscape→portrait 循环，跨会话保留）──
  const { isLandscape, toggle: toggleLayout } = useBattleLayoutMode();

  // ── 沉浸式对战页数据适配（ADR-053 AD-5）：WS 形状 → 共用 `StageSide`/`StagePet` 契约 ──
  const stageMy = useMemo<StageSide | null>(
    () => (mySide ? toStageSide(mySide, (id) => myReadyPets.find((p) => p.id === id)) : null),
    [mySide, myReadyPets],
  );
  const stageOpp = useMemo<StageSide | null>(() => (oppSide ? toStageSide(oppSide) : null), [oppSide]);

  // ── ADR-336：对战动效（事件驱动）。───────────────────────────────────
  // 侧别必须同时认两种 id：引擎事件带 `名字_槽位`，状态视图带 `instance_id`/协议 id。
  // 只认一种 ⇒ 整场判不出侧别 ⇒ 零动效（2026-11-10 实机事故）。
  // playerSides：事件自带 player_id（skill_used/faint/switch 等）按它判——镜像对局
  // （双方同名同槽位）id 表会冲突，玩家 id 是无歧义证据（2026-11-11 收紧：冲突⇒判不出）。
  const sideOfPetForMotion = useMemo(() => {
    const sides = battleState?.sides ?? [];
    const myIdx = myId == null ? -1 : sides.findIndex((s) => s.player_id === myId);
    if (myIdx < 0) return undefined;
    const toLike = (s: (typeof sides)[number]) => (s.pets ?? []).map((p) => ({ id: String(p.id), name: p.name }));
    const others = sides.map((s, i) => ({ s, i })).filter(({ i }) => i !== myIdx);
    // 敌方可能多侧（观战/多人），全部并入 opp。
    const oppPets = others.flatMap(({ s }) => toLike(s));
    const playerSides: Record<string, 'my' | 'opp'> = {};
    sides.forEach((s, i) => {
      if (s.player_id) playerSides[s.player_id] = i === myIdx ? 'my' : 'opp';
    });
    return buildSideOfPet(toLike(sides[myIdx]), oppPets, { playerSides });
  }, [battleState, myId]);
  const motionEvents = useMemo(() => (turnEventsJson ? parseEventsJson(turnEventsJson) : []), [turnEventsJson]);
  const motionState = useBattleMotion(motionEvents, sideOfPetForMotion, Boolean(battleState));

  /** ADR-337：反馈载荷用的逐回合事件（与战报 sheet 同一份增量账本）。 */
  const feedbackTurns = useMemo(
    () =>
      onlineTurnsRef.current.map((t) => ({
        turn: t.turn_no,
        events: parseEventsJson(t.events_json) as unknown[],
      })),
    // battleState.turn 每回合推进 ⇒ 触发重算（ref 本身不触发渲染）
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [battleState?.turn],
  );


  // ── 会话AV（P2）：克制图表（技能卡克制徽章/威力着色，对齐 skill_button typeEffectiveness；
  //    协议无 type_effectiveness 字段，本地 typeChartCatalog 对敌方当前出战精灵补算） ──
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

  /** 技能克制倍率表（技能槽克制角标；协议无 type_effectiveness，本地按属性表对敌方当前出战补算） */
  const effectivenessBySkill = useMemo(() => {
    const map: Record<string, number> = {};
    usableSkills.forEach((s) => {
      const isAttackCat = s.category === 'physical' || s.category === 'magical';
      map[s.skill_id] =
        isAttackCat && typeChart && oppPet && oppPet.types.length > 0 && s.type ? multiplierAgainst(typeChart, s.type, oppPet.types) : 1;
    });
    return map;
  }, [usableSkills, typeChart, oppPet]);

  // 建立 WS 连接（自动重连；roomId/playerId 就绪后；对局结束后停止重连）
  useEffect(() => {
    if (!roomId || !myId) return;
    const token = getAccessToken();
    if (!token) {
      navigate('/login');
      return;
    }
    const client = connectBattleWsWithReconnect(
      token,
      roomId,
      myId,
      (msg) => handleMessage(msg),
      (_code, _reason) => {
        // 连接关闭：若对局未结束视为异常断开，自动重连（battleWs 内部退避 1s→16s 封顶+±30% 抖动，
        // 服务端宽限期 30s 内重连绑定原槽位并下发 evt_reconnect 恢复局面）
        pushLog(t('online_battle_log_ws_closed'));
        // #19：断线横幅 + 服务端宽限期倒计时展示（自动重连逻辑未动，仅补 UI 形态）
        setWsDisconnected(true);
        setGraceSeconds(30);
        // 会话BA（P3）：断开即收起骨架屏门控（重连期间 battleState 缺失时不再误显加载骨架）
        setWsOpen(false);
      },
      () => pushLog(t('online_battle_log_ws_error')),
      {
        // 会话BA（P3）：连接建立（含重连成功）→ 骨架屏退场 + 断线横幅收起
        //（横幅语义是「断线重连中」，连接已恢复即收；局面恢复仍由 evt_reconnect toast 表达）
        onOpen: () => {
          setWsOpen(true);
          setWsDisconnected(false);
          setRetryAttempt(0);
          setRetrySeconds(0);
        },
        // 会话BA（P3）：重连进度（对齐 battle_page.dart:1281-1300「第 N 次尝试 · 下次 X 秒后」）
        onRetryAttempt: (attempt, nextDelayMs) => {
          setRetryAttempt(attempt);
          setRetrySeconds(Math.max(1, Math.ceil(nextDelayMs / 1000)));
        },
      },
    );
    wsRef.current = client;
    return () => {
      client.close();
      wsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, myId]);

  /**
   * ADR-027：对局结束入队逐回合数据（pvp_human 仅事件流，state_snapshot 留空）
   * 结果按我方视角（winner_id enemyId 比对）；battle_uid 内容哈希幂等
   */
  const enqueueOnlineTurnsUpload = (winnerId: string, finalState?: WsBattleState) => {
    if (uploadQueuedRef.current) return;
    uploadQueuedRef.current = true;
    const turns = onlineTurnsRef.current;
    if (turns.length === 0) return;
    // ADR-252：winnerId 空 = 未判定（取消/异常），不是「平局」。
    const result: 'win' | 'loss' | 'unknown' = winnerId === '' ? 'unknown' : winnerId === myId ? 'win' : 'loss';
    // ADR-252 D3：未判定局不上传逐回合样本（无终局标签，进训练池即污染）。
    if (result !== 'win' && result !== 'loss') return;
    const totalTurns = lastTurnRef.current;
    const myPets = (finalState?.sides[sideIdx]?.pets ?? []).map((p) => p.name ?? '');
    const oppPets = (finalState?.sides[1 - sideIdx]?.pets ?? []).map((p) => p.name ?? '');
    const endedAtMs = Date.now();
    const battleUid = generateBattleUid({
      playerId: myId ?? accountId,
      endedAtMs,
      myTeamJson: JSON.stringify(myPets),
      opponentTeamJson: JSON.stringify(oppPets),
      result,
      totalTurns,
    });
    const meta: TurnsUploadMeta = {
      battle_uid: battleUid,
      schema_version: 1,
      app_version: 'web',
      build_number: 'web',
      pack_id: 'com.loy',
      pack_version: 1,
      match_type: battleKind === 'draft_pvp' ? 'draft_pvp' : 'pvp_human',
      result,
      season_id: '',
      total_turns: totalTurns,
      ended_at: new Date(endedAtMs).toISOString(),
      assistant_guided: 0,
    };
    enqueueBattleUpload({ turns: { meta, turns } });
  };

  /**
   * B3（=BUG-7）：对局结束写本地战绩，使 /battles 列表可见在线对局。
   * 对齐 Flutter battle_entry saveBattle：source='online_ranked'、matchType 按
   * pvp_human/pvp_room 口径（Web 本地记录 5 值白名单统一落 pvp_human，room 区分
   * 仅作用于训练/点评排除，见 battleKindMarker）。训练/点评类（assistant_sim 等）
   * 不经本页，天然排除。
   */
  const saveOnlineBattleRecord = async (
    winnerId: string,
    finalState?: WsBattleState,
    reason?: string,
    frozenTeamCard?: { myTeamId?: string | null; myGamescriptSnapshot?: string | null },
  ) => {
    try {
      // 终局快照实时定位我方侧（不依赖 WS 建连时的闭包 sideIdx，防首帧错位）
      const state = finalState ?? battleState;
      const idx = mySideIndex(state, myId);
      // ADR-252：winnerId 空 = 未判定（取消/异常），不是「平局」。
    const result: 'win' | 'loss' | 'unknown' = winnerId === '' ? 'unknown' : winnerId === myId ? 'win' : 'loss';
    // ADR-252 D3：未判定局不上传逐回合样本（无终局标签，进训练池即污染）。
    if (result !== 'win' && result !== 'loss') return;
      // B18：ID→名字反查表（结构化事件 tile 渲染用；终局快照权威构建）
      const nameLookup: Record<string, string> = {};
      for (const s of state?.sides ?? []) {
        if (s.player_id) nameLookup[s.player_id] = s.player_name;
        for (const p of s.pets ?? []) nameLookup[p.id] = p.name;
      }
      const petNameOf = (id: string) => nameLookup[id] ?? t('battle_unknown_pet_short', { id: id.slice(0, 4) });
      const playerNameOf = (id: string) => nameLookup[id] ?? t('battle_unknown_player_short', { id: id.slice(0, 4) });
      const record: BattleRecord = {
        id: `battle_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        playerName: state?.sides[idx]?.player_name ?? '',
        opponentName: state?.sides[1 - idx]?.player_name ?? opponentName ?? '',
        result,
        totalTurns: state?.turn ?? lastTurnRef.current,
        endReason: reason || 'all_pets_fainted',
        endedAt: Date.now(),
        // B18：完整结构化事件（不截断）+ 可读文本行（对齐 BattleEventTile 文案）
        turns: onlineTurnsRef.current.map((t) => {
          const evs = parseEventsJson(t.events_json);
          return {
            turn: t.turn_no,
            structuredEvents: evs.map((e) => JSON.stringify(e)),
            events: evs
              .filter((e) => e.kind !== 'phase_start')
              .map((e) => eventToView(e, petNameOf, playerNameOf, myId).text),
          };
        }),
        matchType: battleKind === 'draft_pvp' ? 'draft_pvp' : 'pvp_human',
        source: 'online',
        isAiOpponent: false,
        assistantGuided: 0,
        nameLookup,
        // ADR-493 P5：开局冻结的我方队伍 id / 队卡快照（在线匹配/房间/征召时写入 store）
        ...(frozenTeamCard?.myTeamId ? { myTeamId: frozenTeamCard.myTeamId } : {}),
        ...(frozenTeamCard?.myGamescriptSnapshot
          ? { myGamescriptSnapshot: frozenTeamCard.myGamescriptSnapshot }
          : {}),
      };
      // 回填赛季/数据包元数据（失败不阻塞落盘，与本地 AI 记录口径一致）
      const meta = await getBattleMeta().catch(() => null);
      if (meta) {
        record.seasonId = meta.seasonId;
        record.packId = meta.packId;
        const pv = Number.parseInt(meta.packVersion, 10);
        if (Number.isFinite(pv)) record.packVersion = pv;
      }
      saveBattleRecord(record);
    } catch {
      // 本地战绩落盘失败静默（不影响对局结束主流程）
    }
  };

  /** 消息分发（按 WS 协议消费服务端事件） */
  const handleMessage = (msg: ServerWsMessage) => {
    switch (msg.type) {
      case 'evt_opponent_joined': {
        // 对手加入（ReadyStage 开局）：写入对手昵称 + 头像（C6：WS 通道透传，替代恒 null 的
        // HTTP 轮询 opponent_avatar_url）+ 阵容预览。
        // 会话AD（E8，2026-09-09）：服务端 PetPreviewSpec 已扩六维/特性/等级/技能（会话W 落
        // core 侧，battleWs.WsPetPreview 可选字段会话V 预留）→ 映射进敌方 ReadyPet 可选字段；
        // 旧服务端字段缺失时维持 name/type 降级（敌方槽详情开放与否仍按 D2 口径，UI 未扩）。
        useOnlineBattleStore.setState({
          opponentName: msg.opponent_name,
          opponentAvatarUrl: msg.opponent_avatar_url ?? null,
        });
        setEnemyTeam(
          msg.enemy_team.map((p, i) => ({
            id: `${p.name}-${i}`,
            name: p.name,
            // 形态级展示（CORR-RECOG-003 多形态同名必须可区分）：form_name 由服务端
            // PetSpec.form_name 透传；头像按 (名, 形态) 取形态级小头像（与广场卡同口径），
            // 缺席（旧服务端/默认形态）→ null 走首字占位（现状零破坏）。
            formName: p.form_name ?? null,
            iconUrl: p.form_name ? petHeadUrlByPetNameForm(p.name, p.form_name) : null,
            types: [p.type1, p.type2].filter((x): x is string => Boolean(x)),
            ...(p.max_hp != null
              ? {
                  stats: {
                    hp: p.max_hp,
                    attack: p.attack ?? 0,
                    magicAttack: p.magic_attack ?? 0,
                    defense: p.defense ?? 0,
                    magicDefense: p.magic_defense ?? 0,
                    speed: p.speed ?? 0,
                  },
                }
              : {}),
            traitName: p.trait_name ?? null,
            level: p.level ?? null,
            skills: p.skills ?? [],
          })),
        );
        pushLog(t('online_battle_log_opponent_joined', { name: msg.opponent_name }));
        break;
      }
      case 'evt_opponent_confirmed':
        setEnemyConfirmed(true);
        pushLog(t('online_battle_log_opponent_confirmed'));
        break;
      case 'evt_battle_start': {
        reconnectFailedAtRef.current = null;
        setBattleState(msg.state);
        // ADR-027：基线回合（turn 0，事件流空基础+ 服务端下发的开局特征
        const baselineFeature = mySideIndex(msg.state, myId) === 0 ? msg.state_features?.[0] : msg.state_features?.[1];
        onlineTurnsRef.current = [{
          turn_no: 0,
          events_json: '[]',
          state_snapshot: typeof baselineFeature === 'string' ? baselineFeature : undefined,
        }];
        lastTurnRef.current = 0;
        lastEventsLenRef.current = 0;
        uploadQueuedRef.current = false;
        setTurnEventsJson(null);
        setEnemyUsedSkills({});
        // 会话BA：新对局清空本地选中态（防上一局残留）；飘字随动效计划换局自动清空
        setSelectedSkillId(null);
        setPendingSwitchId(null);
        // 对手昵称：从消息 state 实时解析（不依赖闭包 sideIdx，避免未就绪错位
        const opp = msg.state.sides.find((s) => s.player_id !== myId)?.player_name;
        if (opp) useOnlineBattleStore.setState({ opponentName: opp });
        pushLog(t('online_battle_log_battle_start', { turn: msg.state.turn }));
        break;
      }
      case 'evt_await_action':
        // 会话BA（P2）：新回合本地选中态复位（对齐 resetActionSelection 语义——
        // 提交路径已清，此处兜底服务端驱动的新回合不残留上一回合目标）
        setSelectedSkillId(null);
        setPendingSwitchId(null);
        setAwaitAction(msg.legal_skill_choices);
        break;
      case 'evt_turn_result': {
        setBattleState(msg.state);
        setAwaitAction(null);
        // ADR-027：累积逐回合事件增量（服务端 turn_events 累计递增，按长度切本回合新增）
        const events = msg.events ?? [];
        const deltaEvents = events.slice(lastEventsLenRef.current);
        lastEventsLenRef.current = events.length;
        const turnFeature = mySideIndex(msg.state, myId) === 0 ? msg.state_features?.[0] : msg.state_features?.[1];
        const entry: TurnUploadEntry = {
          turn_no: msg.turn,
          events_json: JSON.stringify(deltaEvents),
          state_snapshot: typeof turnFeature === 'string' ? turnFeature : undefined,
        };
        const idx = onlineTurnsRef.current.findIndex((t) => t.turn_no === msg.turn);
        if (idx >= 0) onlineTurnsRef.current[idx] = entry;
        else onlineTurnsRef.current.push(entry);
        lastTurnRef.current = msg.turn;
        // B7：新回合事件增量 → TurnEventBanner 弹出（逐条渐进展示）
        setTurnEventsJson(deltaEvents.length > 0 ? JSON.stringify(deltaEvents) : null);
        // 会话AV（P2）：从增量 damage 事件提取敌方已释放技能（attacker_id → 技能名），
        // 供 InfoPanel 敌方详情防泄露过滤（对齐 _visibleSkills 从历史 damage 事件提取）。
        if (deltaEvents.length > 0) {
          const usedDelta: Record<string, string[]> = {};
          for (const raw of deltaEvents) {
            const ev = (raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}) as Record<string, unknown>;
            if (ev.kind !== 'damage') continue;
            const payload = (ev.payload && typeof ev.payload === 'object' ? ev.payload : {}) as Record<string, unknown>;
            const attackerId = payload['attacker_id'];
            const rawSkill = payload['skill_name'];
            if (typeof attackerId !== 'string' || typeof rawSkill !== 'string') continue;
            const skillName = skillNameResolverRef.current?.(rawSkill) ?? rawSkill;
            if (!skillName) continue;
            (usedDelta[attackerId] ??= []).push(skillName);
          }
          if (Object.keys(usedDelta).length > 0) {
            setEnemyUsedSkills((prev) => {
              const next = { ...prev };
              for (const [petId, names] of Object.entries(usedDelta)) {
                next[petId] = [...(next[petId] ?? []), ...names];
              }
              return next;
            });
          }
          // 伤害飘字：ADR-336 起由动效计划按拍驱动（见 motionState / floats），不再批量提取。
        }
        pushLog(t('online_battle_log_turn_end', { turn: msg.turn }));
        break;
      }
      case 'evt_await_switch':
        // W35/6C-4（2026-09-09）：协议字段是 source，旧读 msg.reason 恒 undefined。
        // 会话BF（P3）：暂停事件清 awaitAction（对齐 battle_session_provider.dart:731
        // EvtAwaitSwitch legalSkillChoices 恒置空 → isWait 真 → 行动面板转等待态）。
        setAwaitAction(null);
        setAwaitSwitch({ alivePetIds: msg.alive_pet_ids, reason: msg.source });
        pushLog(t('online_battle_log_choose_switch', { reason: msg.source }));
        break;
      case 'evt_await_evolution_direction':
        // B11：保存服务端下发的方向候选（name + trait_name），弹窗选择后按索引发送。
        // 会话BF（P3）：同上清 awaitAction（对齐 provider.dart:760 EvtAwaitEvolutionDirection 置空）。
        setAwaitAction(null);
        setEvoDirections(msg.directions ?? []);
        setAwaitEvolution(true);
        pushLog(t('online_battle_log_choose_evolution'));
        break;
      case 'evt_battle_end': {
        // 对局结束：停止自动重连（防止断线后重复加入已结束房间）。
        wsRef.current?.stopReconnect();
        if (msg.state) setBattleState(msg.state);
        // 会话AD（P1，2026-09-09）：取消局（match_cancelled：winner_id 空）分流——
        // 不写本地战绩、不入逐回合训练上传、不发奖励提示（服务端对取消局不持久化
        // 不发币，提示会虚标）；结算屏「对局取消」标题口径维持不变。
        const cancelledEnd = msg.winner_id === '';
        // ADR-493 P5：setEnd 会清空开局冻结队卡快照（防跨局串队）⇒ 先抓取再落本地记录
        const frozenTeamCard = cancelledEnd
          ? null
          : {
              myTeamId: useOnlineBattleStore.getState().myTeamId,
              myGamescriptSnapshot: useOnlineBattleStore.getState().myGamescriptSnapshot,
            };
        setEnd(msg.winner_id, msg.reason);
        pushLog(t('online_battle_log_match_end', { reason: msg.reason }));
        // ADR-048 F-4：对局结束埋点（**核心动作 B**，北极星口径）。
        // **取消局不计入**——服务端对取消局既不持久化也不发币（见上条注释），
        // 它不等于「用户完成了一局」；计入会让核心动作虚高（与本地路径「中断不落库」同口径）。
        // 在线权威结果在服务端，evt_battle_end 是本地能确认本局已结束的确定点。
        if (!cancelledEnd) {
          trackEvent(TrackEvents.BATTLE_END, {
            match_type: battleKind,
            result: msg.winner_id === myId ? 'win' : 'loss',
            total_turns: msg.state?.turn ?? 0,
          });
        }
        // B14：对局奖励到账提示（对齐 Flutter battle_entry.dart:287-293 + CoinRewardConfig）：
        // 仅有效对局口径（pvp_human；pvp_room 对齐 Flutter matchType 白名单不提示），
        // 胜 +2 / 非 win（负/平）+1；服务端在对局首次持久化时发放（每日上限 20 币），
        // 每日上限耗尽时服务端静默不发，客户端提示仍展示（对齐 Flutter 注释的预期低概率场景）。
        if (!cancelledEnd && battleKind === 'pvp_human' && !rewardToastShownRef.current) {
          rewardToastShownRef.current = true;
          const reward = msg.winner_id !== '' && msg.winner_id === myId ? COIN_REWARD_WIN : COIN_REWARD_LOSE;
          toast(t('online_battle_coin_reward', { reward }), 'success');
        }
        // B3：写本地战绩（/battles 可见在线对局，=BUG-7）；取消局不落库（会话AD）。
        if (!cancelledEnd) {
          void saveOnlineBattleRecord(msg.winner_id, msg.state, msg.reason, frozenTeamCard ?? undefined);
          // ADR-027：终局入队逐回合数据（不依赖上报结果，双通道独立）。
          // pvp_room（自建房间）排除训练上传，对齐 Flutter startRoomBattle stateFeatures 空。
          if (battleKind === 'pvp_human') void enqueueOnlineTurnsUpload(msg.winner_id, msg.state);
        }
        void doReport();
        break;
      }
      // P1-4：断线重连成功，服务端下发权威局面（EvtReconnect）→ 恢复状态。
      case 'evt_reconnect':
        // 会话W16（N2）：重连绑定成功 → reconnect_failed 致命窗口计时清零
        reconnectFailedAtRef.current = null;
        setBattleState(msg.state);
        setAwaitSwitch(null);
        setAwaitEvolution(false);
        setTurnEventsJson(null);
        // 会话BA：恢复局面不继承断线前本地选中态（服务端 pending_your_action 才是真相源）
        setSelectedSkillId(null);
        setPendingSwitchId(null);
        // 重连时若等待我方行动，恢复操作面板；否则清空。
        setAwaitAction(msg.pending_your_action ? msg.legal_skill_choices : null);
        pushLog(t('online_battle_log_reconnected', { turn: msg.awaited_turn }));
        // #19：重连成功 → 收起断线横幅（宽限倒计时一并停止）
        setWsDisconnected(false);
        // B17：重连成功改 toast 提示（对齐 Flutter battle_page 断线恢复 AppMessage 语义），
        // 日志行保留。对手回归/离线事件协议已由服务端 W13 下发（会话W 2026-09-08 补消费）。
        toast(t('online_battle_reconnected_toast'), 'success');
        break;
      // 会话W（2026-09-08）：对手断线（服务端启动重连宽限期，超时未回归判负）→ 横幅提示留守方。
      case 'evt_opponent_disconnected':
        setOppOfflineSeconds(msg.remaining_seconds);
        pushLog(t('online_battle_log_opponent_offline'));
        break;
      // 会话W：对手回归 → 收横幅 + toast。
      case 'evt_opponent_reconnected':
        setOppOfflineSeconds(null);
        toast(t('online_battle_opponent_back_toast'), 'success');
        pushLog(t('online_battle_log_opponent_back'));
        break;
      // 会话AD（P1 刷新恢复配套）：服务端错误透传战报日志（此前静默丢弃；
      // 刷新恢复遇房间已销毁等死端时日志可见，便于定位）。
      // 会话W16（N2，2026-09-09）：致命错误出路。注意 reconnect_failed 有瞬态：
      // 快速刷新时新 WS 比服务端处理旧连接 close 更早到达，try_reconnect 因
      // disconnected 未置位被拒一次，退避重试下一次即成功（实测）——故 30s 宽限窗
      // （对齐服务端断线宽限）内只记日志继续重试，窗内仍全败才视为死房：停重连 +
      // reset 清恢复凭据（sessionStorage 一并清）+ toast 回匹配页。
      // battle_init_failed（房间 Ended 无权威局面）不可自愈，立即致命。其余 code
      //（bad_json 等非致命）维持日志透传。
      case 'evt_error': {
        if (msg.code === 'reconnect_failed') {
          const firstAt = reconnectFailedAtRef.current;
          if (firstAt !== null && Date.now() - firstAt > RECONNECT_FATAL_WINDOW_MS) {
            reconnectFailedAtRef.current = null;
            wsRef.current?.stopReconnect();
            useOnlineBattleStore.getState().reset();
            toast(t('online_battle_reconnect_failed'), 'error');
            navigate('/online-match');
            return;
          }
          if (firstAt === null) reconnectFailedAtRef.current = Date.now();
          pushLog(msg.message);
          break;
        }
        if (msg.code === 'battle_init_failed') {
          wsRef.current?.stopReconnect();
          useOnlineBattleStore.getState().reset();
          toast(msg.message, 'error');
          navigate('/online-match');
          return;
        }
        pushLog(msg.message);
        break;
      }
      default:
        break;
    }
  };

  /** 对局上报（幂等；end 后触发一次） */
  const doReport = async () => {
    if (reportRef.current || !roomId) return;
    reportRef.current = true;
    try {
      const res = await reportMatch(roomId);
      setReport(res);
      // W40/7C-4：服务端 match_id 改数字序号，展示随迁 match_uuid（旧 UUID 值）。
      pushLog(t('online_battle_log_report_success', { matchId: res.match_uuid ?? res.match_id }));
    } catch {
      // AN：上报失败不再丢失——入离线队列退避重试（对齐 match_report_queue_service.dart；
      // 队列按 room_id 幂等去重，此处复位 reportRef 允许下次触发直调重试）
      enqueueMatchReport({ id: `room_${roomId}`, kind: 'room', roomId });
      pushLog(t('online_battle_log_report_queued'));
      reportRef.current = false;
    }
  };

  /** 发送首发确定*/
  const sendStarter = (petId: string) => {
    // BK①：断线硬闸——首发确认发入死连接会被静默丢弃且 starterSentRef 永久阻止重发
    if (wsDisconnected) return;
    if (starterSentRef.current || !wsRef.current) return;
    starterSentRef.current = true;
    wsRef.current.send({ type: 'req_confirm_starter', starter_pet_id: petId });
    setMyConfirmed(true);
    pushLog(t('online_battle_log_starter_confirmed'));
  };

  /**
   * 发送技能选择（可带共鸣 armed 与明暗分支 skill_choice，对齐 Android/服务端契约）。
   * 会话BA（P2）：唯一提交口（「回合结束」按钮触发），提交即清空本地选中态。
   */
  const sendSkill = (skillId: string, opts: { useResonance?: boolean; skillChoice?: 'light' | 'dark' } = {}) => {
    // BK①：断线硬闸——防发入死连接后下方清空 awaitAction/选中态造成本地状态丢失
    if (wsDisconnected) return;
    if (!wsRef.current) return;
    wsRef.current.send({
      type: 'req_choose_skill',
      skill_id: skillId,
      use_resonance: opts.useResonance ?? false,
      ...(opts.skillChoice ? { skill_choice: opts.skillChoice } : {}),
    });
    setAwaitAction(null);
    setArmed(false);
    setChoicePending(null);
    setSelectedSkillId(null);
    setPendingSwitchId(null);
    // 回显走技能名解析器（同 :745 战报事件口径；图鉴未就绪/未命中兜底原 id）
    pushLog(t('online_battle_log_use_skill', { skillId: skillNameResolverRef.current?.(skillId) ?? skillId }));
  };

  /** 发送换队*/
  const sendSwitch = (petId: string) => {
    // BK①：断线硬闸（强制换人 sheet 确认入口；防死连接发送后清 awaitSwitch 丢失暂停态）
    if (wsDisconnected) return;
    if (!wsRef.current) return;
    wsRef.current.send({ type: 'req_choose_switch_pet', target_pet_id: petId });
    setAwaitSwitch(null);
    pushLog(t('online_battle_log_switch_pet', { petId: myPetNameOf(petId) }));
  };

  /**
   * 会话BA（P2）：「回合结束」统一提交（对齐 battle_page.dart _submitAction）：
   * - 换人优先（互斥：选了换人就不提交技能），走 req_switch_pet 可携带共鸣 armed；
   * - 技能：E8 分支技能先挂起明暗选择面板（sheet 恒强制对齐 skill_choice_sheet
   *   isDismissible:false），选择后经 onPick→sendSkill 提交；普通技能直接提交；
   * - 未选任何操作 → 提示「请先选择操作」（非「请先选择技能」）。
   */
  const submitTurnAction = () => {
    // BK①：断线硬闸（「回合结束」统一提交入口；断线中 send 走已死 socket 静默丢）
    if (wsDisconnected) return;
    if (!awaitAction) return;
    if (pendingSwitchId) {
      if (!wsRef.current) return;
      wsRef.current.send({ type: 'req_switch_pet', target_pet_id: pendingSwitchId, use_resonance: armed });
      setAwaitAction(null);
      setArmed(false);
      setPendingSwitchId(null);
      setSelectedSkillId(null);
      pushLog(t('online_battle_log_switch_pet', { petId: myPetNameOf(pendingSwitchId) }));
      return;
    }
    if (selectedSkillId) {
      const legal = legalBySkill.get(selectedSkillId);
      if (legal && legal.choices && legal.choices.length > 0) {
        setChoicePending({ skillId: legal.skill_id, lightDesc: legal.light_description, darkDesc: legal.dark_description });
        return; // 挂起：分支选择后由 ChoiceSkillSheet.onPick 提交
      }
      sendSkill(selectedSkillId, { useResonance: armed });
      return;
    }
    toast(t('online_battle_pick_action_hint'), 'info');
  };

  /** 发送进化方向（B11：弹窗选择的方向索引；方向数据缺失时兜底 0 = 默认方向） */
  const sendEvolution = (directionIndex: number) => {
    // BK①：断线硬闸（进化方向 sheet 确认入口；防死连接发送后清 awaitEvolution 丢失暂停态）
    if (wsDisconnected) return;
    if (!wsRef.current) return;
    wsRef.current.send({ type: 'req_choose_evolution_direction', direction_index: directionIndex });
    setAwaitEvolution(false);
    pushLog(t('online_battle_log_evolution_chosen'));
  };

  /** 投降 */
  const handleForfeit = () => {
    if (!wsRef.current) return;
    wsRef.current.send({ type: 'req_forfeit' });
    pushLog(t('online_battle_log_forfeited'));
  };

  /**
   * C12/D3：关闭自建房间会话（DELETE 离开/销毁 + customRoomStore 复位归 idle，
   * CustomRoomPanel 再挂载时自动回初始选队态；对齐 Flutter onBattleEndReturn close()）。
   * 仅房间会话残留时触发；DELETE 对已结束房间失败静默（对齐 Android runCatching）。
   */
  const closeRoomSession = () => {
    const crs = useCustomRoomStore.getState();
    if (crs.roomId) leaveRoom(crs.roomId).catch(() => undefined);
    crs.reset();
  };

  // C12：自建房间对局结束 → 关闭房间会话并复位（匹配对局 pvp_human 无房间会话，不触发）
  useEffect(() => {
    if (!end || battleKind !== 'pvp_room') return;
    closeRoomSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [end, battleKind]);

  /** D3：ReadyStage 顶栏退出（对齐 Flutter ready_page 退出 BattleFeature：关 WS + 房间会话清理 + 回首页） */
  const handleReadyExit = () => {
    wsRef.current?.close();
    wsRef.current?.stopReconnect();
    if (battleKind === 'pvp_room') closeRoomSession();
    useOnlineBattleStore.getState().reset();
    navigate('/');
  };

  // ── 渲染 ──
  // 会话BA（P3）：WS 建连期骨架屏门控（无权威局面且连接未建立）
  const showSkeleton = !battleState && !wsOpen;
  // 无撮合信引导回匹配页
  if (!roomId) {
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center' }}>
        <p style={{ ...typography.body, color: colors.textSecondary }}>{t('online_battle_not_found')}</p>
        <button
          onClick={() => navigate('/online-match')}
          style={{ marginTop: spacing.lg, padding: '10px 28px', borderRadius: borderRadius.md, border: 'none', background: colors.primary, color: colors.onPrimary, cursor: 'pointer', fontWeight: 600, fontSize: 14 }}
        >
          {t('online_battle_go_match')}        </button>
      </div>
    );
  }

  // 结束态：胜负 + 上报结果 + 跳转（match_cancelled 胜者为固执行回合后，结算详情将在此显示「对局取消」）
  if (end) {
    // ADR-252：winner 空 = **未判定**（对局取消 / 异常结束），不是「平局」——游戏无平局。
    // 仅 reason 含 cancel 的作废局显示「对局取消」，其余 winner 空局显示「未判定」。
    const cancelled = !end.winnerId && (end.reason ?? '').includes('cancel');
    const undecided = !end.winnerId && !cancelled;
    const iWon = !cancelled && !undecided && end.winnerId === myId;
    const endTitle = cancelled
      ? t('online_battle_match_cancelled')
      : undecided
        ? t('online_battle_unknown')
        : iWon
          ? t('online_battle_victory')
          : t('online_battle_defeat');
    const endColor = cancelled || undecided ? colors.textSecondary : iWon ? battleStateTokens.positive : colors.error;
    // B4：赛后点评入口条件（对齐 Flutter battle_entry:309-321）——仅匹配类对局
    // （pvp_human；自建房间 pvp_room 排除点评消费）且拿到对方阵容时展示
    const oppPetNames = (oppSide?.pets ?? []).map((p) => p.name).filter(Boolean);
    const showReview = battleKind === 'pvp_human' && !reviewDismissed && oppPetNames.length > 0;
    // 会话AV（P2）：结算统计条（对齐 battle_page.dart _StatChip 三格：总回合/己方存活/对手存活）
    const endTotalTurns = battleState?.turn ?? lastTurnRef.current;
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center' }}>
        {/* 胜/负大图标（对齐 battle_page.dart:1514-1518 emoji_events / sentiment_dissatisfied；取消局不展示） */}
        {!cancelled && (
          <div data-testid="online_end_icon" style={{ marginBottom: spacing.md }}>
            {iWon ? <Trophy size={64} color={battleStateTokens.gold} /> : <Frown size={64} color={colors.textTertiary} />}
          </div>
        )}
        <h1 data-testid="online_end_title" style={{ ...typography.h2, color: endColor, marginBottom: spacing.md }}>
          {endTitle}
        </h1>
        <p style={{ ...typography.body, color: colors.textSecondary, marginBottom: spacing.lg }}>
          {t('online_battle_end_reason', { reason: end.reason })}
          {report ? `  ｜ ${t('battle_detail_title')}（${report.is_idempotent ? t('online_battle_idempotent') : t('online_battle_new_record')}）` : ''}
        </p>
        {/* 统计条：总回合 / 己方存活 x/y / 对手存活 x/y（对齐 battle_page.dart:1538-1579，取消局数据不可得不渲染） */}
        {!cancelled && (
          <div
            data-testid="online_end_stats"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: spacing.md,
              padding: '12px 16px',
              borderRadius: borderRadius.lg,
              border: `0.5px solid ${colors.border}`,
              background: colors.surfaceSecondary,
              marginBottom: spacing.lg,
            }}
          >
            <EndStatChip icon="⏱" label={t('online_battle_end_stat_turns')} value={String(endTotalTurns)} />
            <span style={{ width: 1, height: 28, background: colors.border }} />
            <EndStatChip
              icon="🐾"
              label={t('online_battle_end_stat_my_alive')}
              value={`${myAlive}/${mySide?.pets.length ?? 0}`}
              color={battleStateTokens.positive}
            />
            <span style={{ width: 1, height: 28, background: colors.border }} />
            <EndStatChip
              icon="🛡"
              label={t('online_battle_end_stat_opp_alive')}
              value={`${oppAlive}/${oppSide?.pets.length ?? 0}`}
              color={battleStateTokens.negative}
            />
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'center', gap: spacing.sm }}>
          <button
            onClick={() => navigate('/leaderboard')}
            style={{ padding: '10px 24px', borderRadius: borderRadius.md, border: `1px solid ${colors.borderStrong}`, background: colors.surface, color: colors.text, cursor: 'pointer', fontSize: 14 }}
          >
            {t('online_battle_view_leaderboard')}</button>
          <button
            data-testid="online_end_full_log_btn"
            onClick={() => setLogSheetOpen(true)}
            style={{ padding: '10px 24px', borderRadius: borderRadius.md, border: `1px solid ${colors.borderStrong}`, background: colors.surface, color: colors.text, cursor: 'pointer', fontSize: 14 }}
          >
            {t('online_battle_full_log')}</button>
          <button
            onClick={() => navigate('/online-match')}
            style={{ padding: '10px 24px', borderRadius: borderRadius.md, border: 'none', background: colors.primary, color: colors.onPrimary, cursor: 'pointer', fontWeight: 600, fontSize: 14 }}
          >
            {t('online_battle_another_round')}
          </button>
        </div>

        {/* B12：结算态完整战斗日志（全量分回合回看） */}
        <BattleLogSheet open={logSheetOpen} onClose={() => setLogSheetOpen(false)} turns={onlineTurnsRef.current} state={battleState} myPlayerId={myId} />

        {/* B4：赛后阵容点评 sheet（跳过/提交成功/对局记录未同步后关闭） */}
        {showReview && (
          <PostBattleReviewSheet
            open
            roomId={roomId}
            opponentName={oppSide?.player_name ?? opponentName ?? null}
            opponentPetNames={oppPetNames}
            onClose={() => setReviewDismissed(true)}
          />
        )}
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.lg, position: 'relative' }}>
      {/* #19：断线重连横幅（宽限倒计时 + 立即重连；自动重连退避未动，仅补 UI 形态；
          结束态在上方提前 return，天然不展示） */}
      {wsDisconnected && (
        <div
          data-testid="online_reconnect_banner"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexWrap: 'wrap',
            gap: spacing.sm,
            padding: '8px 12px',
            borderRadius: borderRadius.r10,
            border: `1px solid ${tint(colors.warning, 40)}`,
            background: tint(colors.warning, 8),
            marginBottom: spacing.sm,
            fontSize: 13,
            fontWeight: 600,
            color: colors.warning,
          }}
        >
          <PulsingDots />
          <span>
            {graceSeconds > 0
              ? t('online_battle_reconnect_countdown', { seconds: graceSeconds })
              : t('online_battle_reconnect_grace_expired')}
          </span>
          <button
            data-testid="online_reconnect_now"
            onClick={() => wsRef.current?.reconnectNow()}
            style={{
              padding: '4px 14px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.warning,
              color: '#fff',
              cursor: 'pointer',
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            {t('online_battle_reconnect_now')}
          </button>
          {/* 会话BA（P3）：重连进度（对齐 battle_page.dart:1281-1300「第 N 次尝试 · 下次 X 秒后」） */}
          {retryAttempt > 0 && (
            <span
              data-testid="online_reconnect_attempt"
              style={{ width: '100%', textAlign: 'center', fontSize: 12, fontWeight: 500, opacity: 0.9 }}
            >
              {t('online_battle_reconnect_attempt', { attempt: retryAttempt, seconds: retrySeconds })}
            </span>
          )}
        </div>
      )}
      {/* 会话W（2026-09-08）：对手离线横幅（服务端宽限期倒计时；对手回归时随
          EvtOpponentReconnected 收起；结束态在上方提前 return，天然不展示） */}
      {oppOfflineSeconds != null && (
        <div
          data-testid="online_opponent_offline_banner"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: spacing.sm,
            padding: '8px 12px',
            borderRadius: borderRadius.r10,
            border: `1px solid ${tint(colors.warning, 40)}`,
            background: tint(colors.warning, 8),
            marginBottom: spacing.sm,
            fontSize: 13,
            fontWeight: 600,
            color: colors.warning,
          }}
        >
          <span>
            {oppOfflineSeconds > 0
              ? t('online_battle_opponent_offline_banner', { seconds: oppOfflineSeconds })
              : t('online_battle_opponent_offline_expired')}
          </span>
        </div>
      )}
      {/* 对战主体（**人人匹配 UI 集共用沉浸式布局**；ADR-053 AD-5 / §3.3）
          竖屏：敌方信息栏 → 场地 → 我方信息栏 → 行动面板；横屏：左列（我栏 + 场地 + 面板）/ 右列（敌栏）。
          场地内 = 双方立绘 + 回合徽章 + 天气 + 印记/状态 chips + 伤害浮字 + 中央信息面板（点立绘/头像打开，
          点场地空白关闭）；信息栏 = 立绘头像 + 名字 + 属性 + 血脉徽章 + 特性 + HP（我方精确/敌方百分比）
          + 能量胶囊 + 队伍状态点行 + 增减益/异常 chips。
          旧「顶部三元信息行 + 状态栏 + 敌方卡/日志卡/我方卡 + 操作区」形态按本 ADR 收敛（卡片列 → 沉浸布局）。 */}
      {battleState && stageMy && stageOpp && (
        <BattleStage
          my={stageMy}
          opp={stageOpp}
          turn={battleState.turn}
          weather={battleState.weather}
          weatherTurns={battleState.weather_turns}
          isLandscape={isLandscape}
          motion={toStageMotion(motionState)}
          detail={
            infoPet ? (
              <InfoPanel
                pet={toInfoPanelPet(
                  infoPet.pet,
                  // 会话BF（P3）：血脉仅己方投影（敌方防泄露不传，对齐 side_info_bar isEnemy 分支）
                  infoPet.isEnemy
                    ? undefined
                    : (() => {
                        const mine = myReadyPets.find((p) => p.id === infoPet.pet.id);
                        return mine ? { bloodlineType: mine.bloodlineType, bloodlineElement: mine.bloodlineElement } : undefined;
                      })(),
                )}
                isEnemy={infoPet.isEnemy}
                oppositePet={toInfoPanelPet((infoPet.isEnemy ? myPet : oppPet) ?? infoPet.pet)}
                skillDescByName={skillDescByName}
                usedSkillNames={infoPet.isEnemy ? enemyUsedSkills[infoPet.pet.id] ?? [] : undefined}
                testId="online_info_panel"
              />
            ) : undefined
          }
          onCloseDetail={() => setInfoPet(null)}
          onPickPet={(side) => {
            const target = side === 'opp' ? oppPet : myPet;
            if (target) setInfoPet({ pet: target, isEnemy: side === 'opp' });
          }}
          onTeamStatus={(side) => setTeamStatusSide(side === 'my' ? 'my' : 'opp')}
          floats={<BattleFloatLayer active={motionState.activeFloats} durationMs={motionState.floatDurationMs} />}
          banner={<TurnEventBanner eventsJson={turnEventsJson} state={battleState} myPlayerId={myId} />}
          actionPanel={
            <BattleActionPanel
              skills={usableSkills}
              chargeEnergyText={myPet ? `${myPet.energy}/${myPet.energy_cap ?? 10}` : null}
              selectedSkillId={selectedSkillId}
              onSelectSkill={(s) => {
                // BK①：断线硬闸（操作面板整体已按 enabled 锁定，此处兜键盘绕行）
                if (wsDisconnected) return;
                // 技能与换人互斥：选技能时清除换人目标（对齐 onChooseSkill）
                setSelectedSkillId(s.skill_id);
                setPendingSwitchId(null);
              }}
              onSkillDetail={openSkillDetail}
              effectiveness={effectivenessBySkill}
              isMyTurn={isMyTurn}
              enabled={!wsDisconnected}
              extraTools={
                <>
                  {/* 换人待提交胶囊（两阶段提交态；保留 = 注册表 B 类有意演进） */}
                  {pendingSwitchId && (
                    <span
                      data-testid="online_pending_switch_chip"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 8px', borderRadius: borderRadius.round, background: tint(colors.primary, 8), border: `1px solid ${tint(colors.primary, 33)}`, fontSize: 12, fontWeight: 600, color: colors.primary }}
                    >
                      {t('online_battle_pending_switch', { name: myPetNameOf(pendingSwitchId) })}
                      <button
                        data-testid="online_pending_switch_cancel"
                        onClick={() => setPendingSwitchId(null)}
                        aria-label={t('online_battle_cancel_select')}
                        style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', color: colors.primary, display: 'inline-flex' }}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  )}
                  {/* 共鸣 armed（携带且剩余 > 0；门禁对齐 action_panel canResonance） */}
                  {mySide && mySide.resonance_uses_left > 0 && (
                    <ResonanceArmChip
                      armed={armed}
                      onToggle={() => setArmed((v) => !v)}
                      disabled={!isMyTurn || (mySide.resonance_cooldown ?? 0) > 0}
                      kind={resonanceTypeOfMagicId(myReadyPets[0]?.magicId)}
                      label={t('backpack_resonance')}
                      testId="online_resonance_arm_chip"
                    />
                  )}
                </>
              }
              onSwitch={() => setActiveSwitchOpen(true)}
              onForfeit={handleForfeit}
              onBattleLog={() => setLogSheetOpen(true)}
              onToggleLayout={toggleLayout}
              isLandscape={isLandscape}
              onEndTurn={submitTurnAction}
            />
          }
        />
      )}
      {/* 会话BA（P3）：WS 建连期骨架屏（无权威局面且连接未建立时，以四段骨架替代空数据页，
          对齐 battle_page.dart BattleSessionConnecting → _BattleLoadingSkeleton） */}
      {showSkeleton && <BattleLoadingSkeleton />}

      {/* 首发确认区（对战开始前 · ReadyStage；**人人匹配 UI 集共用整页**，ADR-053 AD-4）
          参考端形态 = ready_page.dart 整页（顶栏 / 双方 6 槽位 / 中央详情区 / 底部操作栏，横竖屏双布局）；
          本页此前为「顶栏 + 单网格 + 详情弹窗」的内嵌变体，现收敛为共用组件（AI / 在线 / 房间同页）。
          注意：此时服务端尚未推送 evt_battle_start（battleState 为 null），我方精灵取自
          匹配页持久化到 store 的 myReadyPets（id 与服务端 spec.id 一致，供定位首发）。 */}
      {!battleState && !showSkeleton && (
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          <BattleReadyStage
            myPets={myReadyPets}
            enemyPets={enemyTeam}
            selectedIndex={Math.max(0, myReadyPets.findIndex((p) => p.id === selectedStarterId))}
            onSelectIndex={(i) => setSelectedStarterId(myReadyPets[i]?.id ?? null)}
            onShowDetail={(i) => setReadyInfoPet((prev) => (prev && prev.id === myReadyPets[i]?.id ? null : myReadyPets[i] ?? null))}
            myConfirmed={myConfirmed}
            enemyConfirmed={enemyConfirmed}
            myPlayerName={myReadyName}
            enemyPlayerName={oppReadyName}
            countdownSeconds={readySeconds}
            roomId={battleKind === 'pvp_room' ? roomId : null}
            onExit={handleReadyExit}
            onConfirm={() => {
              if (selectedStarterId) sendStarter(selectedStarterId);
            }}
            confirmDisabled={!selectedStarterId || wsDisconnected}
            statusText={
              myConfirmed && enemyConfirmed
                ? t('online_battle_ready_both_confirmed')
                : enemyConfirmed
                  ? t('online_battle_ready_enemy_confirmed')
                  : myConfirmed
                    ? t('online_battle_ready_my_confirmed')
                    : t('online_battle_ready_waiting', { seconds: readySeconds })
            }
            detail={readyInfoPet ? <InfoPanel pet={readyPetToInfoPanelPet(readyInfoPet)} isEnemy={false} skillDescByName={skillDescByName} testId="online_ready_info_panel" /> : undefined}
          />
        </HarmonyCard>
      )}

      {/* B6：精灵详情 InfoPanel（当前/后备精灵 6 分区；对手行取对方场上当前精灵做速度对比） */}
      <Modal open={!!infoPet} onClose={() => setInfoPet(null)} title={t('online_battle_pet_info')} maxWidth={520}>
        {infoPet && (
          <div style={{ padding: `${spacing.sm} 0` }}>
            <InfoPanel
              pet={toInfoPanelPet(
                infoPet.pet,
                // 会话BF（P3）：血脉仅己方投影（敌方防泄露不传，对齐 side_info_bar isEnemy 分支）
                infoPet.isEnemy
                  ? undefined
                  : (() => {
                      const mine = myReadyPets.find((p) => p.id === infoPet.pet.id);
                      return mine ? { bloodlineType: mine.bloodlineType, bloodlineElement: mine.bloodlineElement } : undefined;
                    })(),
              )}
              isEnemy={infoPet.isEnemy}
              oppositePet={toInfoPanelPet((infoPet.isEnemy ? myPet : oppPet) ?? infoPet.pet)}
              skillDescByName={skillDescByName}
              usedSkillNames={infoPet.isEnemy ? enemyUsedSkills[infoPet.pet.id] ?? [] : undefined}
              testId="online_info_panel"
            />
          </div>
        )}
      </Modal>


      {/* 明/暗分支 sheet（E8 选择系统，对齐 Android legal_skill_choices）。
          会话AV（P3）：强制选择（对齐 skill_choice_sheet.dart isDismissible:false +
          PopScope canPop:false——服务端暂停等待选择，点遮罩不关闭，必须选明或暗） */}
      <ChoiceSkillSheet
        open={choicePending != null}
        dismissible={false}
        onClose={() => {
          /* forced：服务端暂停等待分支选择，不可关闭 */
        }}
        onPick={(choice) => choicePending && sendSkill(choicePending.skillId, { useResonance: armed, skillChoice: choice })}
        // 会话BF（P3）：标题附技能名（出战技能表命中优先，未命中走全局技能名解析器，再兜底原始 id）
        skillName={
          choicePending
            ? myPet?.skills.find((s) => s.id === choicePending.skillId)?.name ??
              skillNameResolverRef.current?.(choicePending.skillId) ??
              choicePending.skillId
            : null
        }
        lightDesc={choicePending?.lightDesc ?? null}
        darkDesc={choicePending?.darkDesc ?? null}
      />

      {/* 会话BF（P3）：技能长按/右键详情 Modal（对齐 battle_page.dart showSkillDetail
          中央详情的 web 化；描述走技能库 skillDescByName，威力显示 displayPower 兜底 power） */}
      {skillDetail && (
        <Modal open onClose={() => setSkillDetail(null)} title={skillDetail.name} maxWidth={340}>
          {(() => {
            const isAttackCat = skillDetail.category === 'physical' || skillDetail.category === 'magical';
            const eff =
              isAttackCat && typeChart && oppPet && oppPet.types.length > 0 && skillDetail.type
                ? multiplierAgainst(typeChart, skillDetail.type, oppPet.types)
                : 1;
            const displayPower = skillDetail.displayPower ?? skillDetail.power;
            const desc = skillDescByName[skillDetail.name] ?? null;
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {skillDetail.type && <TypeIcon type={skillDetail.type} size={14} />}
                  {skillDetail.type && <span style={{ fontSize: 12, color: colors.text }}>{labelOf(TYPE_LABELS, skillDetail.type)}</span>}
                  {isAttackCat && <EffectivenessBadge effectiveness={eff} />}
                  <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('battle_info_power', { power: displayPower > 0 ? displayPower : '——' })}</span>
                  <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('battle_skill_cost', { cost: skillDetail.cost })}</span>
                </div>
                {desc && <div style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1.6 }}>{desc}</div>}
              </div>
            );
          })()}
        </Modal>
      )}

      {/* 强制换人 sheet（B5：对齐 Flutter showSwitchPetSheet(forced:true)——
          选择 + 确认两步、展示 HP；onClose 空实现 = 不可点遮罩关闭，必须选择） */}
      <SwitchSheet
        open={!!awaitSwitch}
        onClose={() => {
          /* forced：服务端暂停等待选择，不可关闭（对齐 barrierDismissible:false） */
        }}
        mode="confirm"
        confirmLabel={t('online_battle_forced_switch_confirm')}
        title={t('online_battle_forced_switch_title')}
        options={(awaitSwitch?.alivePetIds ?? []).map((pid) => {
          const p = mySide?.pets.find((x) => x.id === pid);
          return p
            ? { key: pid, name: p.name, hp: p.hp, maxHp: p.max_hp, fainted: false, types: p.types, energy: p.energy, energyCap: p.energy_cap, spritePetName: p.name }
            : { key: pid, name: pid, hp: 0, maxHp: 0, fainted: false };
        })}
        onPick={(pid) => sendSwitch(pid)}
      />

      {/* B5：主动换人 sheet（我方存活非当前精灵；会话BA：确认后置为待提交目标，
          与技能互斥，由「回合结束」统一提交——对齐 battle_page.dart 提交链路注释） */}
      <SwitchSheet
        open={activeSwitchOpen}
        onClose={() => setActiveSwitchOpen(false)}
        mode="confirm"
        title={t('online_battle_switch_sheet_title')}
        options={(mySide?.pets ?? [])
          .filter((p) => p.id !== mySide?.current_pet_id && !p.fainted)
          .map((p) => ({ key: p.id, name: p.name, hp: p.hp, maxHp: p.max_hp, fainted: false, types: p.types, energy: p.energy, energyCap: p.energy_cap, spritePetName: p.name }))}
        onPick={(pid) => {
          setPendingSwitchId(pid);
          setSelectedSkillId(null);
          setActiveSwitchOpen(false);
        }}
      />

      {/* B13：队伍状态总览 sheet（双方 6 只 HP/能量/状态；点存活精灵进详情） */}
      <TeamStatusSheet
        open={teamStatusSide != null}
        onClose={() => setTeamStatusSide(null)}
        title={teamStatusSide === 'opp' ? t('online_battle_team_status_enemy') : t('online_battle_team_status_my')}
        pets={((teamStatusSide === 'opp' ? oppSide : mySide)?.pets ?? []).map((p) => ({
          id: p.id,
          name: p.name,
          hp: p.hp,
          maxHp: p.max_hp,
          energy: p.energy,
          energyCap: p.energy_cap ?? null,
          types: p.types,
          fainted: p.fainted,
          isCurrent: p.id === (teamStatusSide === 'opp' ? oppSide : mySide)?.current_pet_id,
        }))}
        isEnemy={teamStatusSide === 'opp'}
        onViewPet={(tp) => {
          const src = teamStatusSide === 'opp' ? oppSide : mySide;
          const found = src?.pets.find((x) => x.id === tp.id);
          setTeamStatusSide(null);
          if (found) setInfoPet({ pet: found, isEnemy: teamStatusSide === 'opp' });
        }}
        testId="online_team_status_sheet"
      />

      {/* B11：进化方向选择弹窗（消费服务端 directions，强制选择；方向数据缺失兜底默认方向 0） */}
      <EvolutionDirectionSheet open={awaitEvolution} directions={evoDirections} onPick={sendEvolution} />

      {/* B12：完整战斗日志 sheet（全量分回合；数据 = 逐回合服务端事件增量 + 权威局面 ID→名字反查） */}
      <BattleLogSheet open={logSheetOpen} onClose={() => setLogSheetOpen(false)} turns={onlineTurnsRef.current} state={battleState} myPlayerId={myId} />

      {/* ADR-337：对战反馈入口（自动带版本 / 引擎指纹 / 逐回合事件 / 当前局面） */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: spacing.sm }}>
        <BattleFeedbackButton
          surface="online-battle"
          turns={feedbackTurns}
          finalState={battleState}
          roomId={roomId}
          battleKind={battleKind}
        />
      </div>
    </div>
  );
}
