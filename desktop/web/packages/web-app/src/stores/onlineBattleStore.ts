/**
 * 在线对战状态管理（Zustand · M2c）
 *
 * 数据流（对齐 Flutter OnlineBattle 链路 + 服务端权威零信任）：
 *   入队 → queued → wait 轮询 → matched(room_id/player_id) → WS 连接 →
 *   首发确认 → evt_battle_start → 回合循环(await_action/turn_result/暂停) →
 *   evt_battle_end → POST /match/report → finished
 *
 * 对局事件流（battleState/awaitAction/awaitSwitch/turnLog）由对局页驱动 store，
 * 页面切换（匹配页→对局页）不丢失撮合结果；WS 连接对象由对局页持有。
 *
 * ✅ 符合 L1-004（先设计数据流）、L1-014（状态提升全局容器）、L2-007（读写分离）
 */
import { create } from 'zustand';
import type { WsBattleState, WsLegalSkillChoice } from '../data/battleWs';

export type OnlinePhase = 'idle' | 'queued' | 'matched' | 'battling' | 'finished' | 'error';

/** 六维实际值（calculatePetStats 口径：种族值 + 个体值 + 性格修正，同 teamToServerSpec） */
export interface ReadyPetStats {
  hp: number;
  attack: number;
  magicAttack: number;
  defense: number;
  magicDefense: number;
  speed: number;
}

/** 技能预览行（口径对齐 InfoPanel.skills；power 0 = 变化技能） */
export interface ReadyPetSkillPreview {
  name: string;
  type: string;
  power: number;
  category: string;
  cost: number | null;
}

/**
 * 首发确认阶段的精灵展示条目（ReadyStage）。
 * `id` 与服务端 spec.id 一致（`${name}-${slotIndex}`），用于 `req_confirm_starter`
 * 定位首发精灵索引（服务端 find_starter_index 按 spec.id 匹配，兜底 0）。
 *
 * D4 完整预览扩展（2026-09-08 会话V）：`stats/nature/traitName/skills` 由合成层
 * （core/readyPetSynthesis.ts）从图鉴/技能库填充，供 ready 详情卡只读展示；
 * 可选缺省 = 敌方预览（WsPetPreview 防作弊仅 name/type，E8 服务端扩字段后才可补齐）。
 */
export interface ReadyPet {
  id: string;
  name: string;
  /** 形态显示名（如「雪山附近的样子」）：同名多形态（4×卡瓦重）的形态级展示身份。
   * 我方 = 合成层按 formId 解析；敌方 = 服务端 PetPreviewSpec.form_name 透传
   * （旧服务端缺省 undefined → 槽位按名字级呈现，零破坏）。 */
  formName?: string | null;
  iconUrl: string | null;
  types: string[];
  /** 六维实际值（缺省 = 未合成，详情卡按空态降级） */
  stats?: ReadyPetStats;
  /** 性格名（含修正说明，如「聪明 魔攻+ 物攻-」；null = 未设置） */
  nature?: string | null;
  /** 特性名（图鉴形态特性；null = 无） */
  traitName?: string | null;
  /** 会话BA（P3）：血脉类型（'type'=系别 / 'leader'=首领；缺省 = 未合成或无血脉）。
   * WsPet 无血脉字段（防泄露），己方精灵卡徽章由本字段按 pet id 反查渲染。 */
  bloodlineType?: string | null;
  /** 系别血脉属性名（仅 bloodlineType==='type' 时有意义） */
  bloodlineElement?: string | null;
  /** 携带技能预览（空技能槽由合成层回填撞击兜底，同 teamToServerSpec 口径） */
  skills?: ReadyPetSkillPreview[];
  /** 等级（预留：Web 队伍配置与服务端 PetSpec 均无等级概念，恒 null） */
  level?: number | null;
  /** 会话BF（P3）：队伍携带共鸣魔法 item_id（Team.magicId 透传，队伍级字段逐宠冗余；
   * 缺省 = 旧恢复快照/敌方预览。在线 armed chip 三型文案由 resonanceTypeOfMagicId 推导）。 */
  magicId?: number | null;
}

export interface OnlineBattleState {
  // ── 匹配阶段 ──
  phase: OnlinePhase;
  roomId: string | null;
  /** 服务端分配的侧标识（撮合响应 player_id） */
  playerId: string | null;
  /** 对方昵称（evt_opponent_joined 或撮合响应） */
  opponentName: string | null;
  /** 对方头像 URL（C6：evt_opponent_joined.opponent_avatar_url 经 WS 透传；
   * 服务端未下发时为 null，消费端回落首字母。仅新增字段，既有 action 未改） */
  opponentAvatarUrl: string | null;
  error: string | null;

  // ── 首发确认阶段（ReadyStage） ──
  /** 我方出战精灵（匹配页已选队伍持久化，供首发选择） */
  myReadyPets: ReadyPet[];
  /** ADR-493 P5：开局冻结我方队伍 id / 队卡快照 JSON（匹配页/房间/挑战选定队伍时写入；
   *  落本地记录 BattleRecord.myTeamId / myGamescriptSnapshot，供复盘 plan_comparison 对照）。 */
  myTeamId: string | null;
  myGamescriptSnapshot: string | null;
  /** 对手阵容预览（evt_opponent_joined.enemy_team；仅 p0 主持端会收到） */
  enemyTeam: ReadyPet[];
  /** 我方是否已确认首发（发送 req_confirm_starter 后置 true） */
  myConfirmed: boolean;
  /** 对方是否已确认首发（收到 evt_opponent_confirmed 后置 true） */
  enemyConfirmed: boolean;

  // ── 对局阶段 ──
  /** 最新对局状态（evt_battle_start / evt_turn_result 携带） */
  battleState: WsBattleState | null;
  /** 等待我方技能选择（evt_await_action；null = 非我方行动回合） */
  awaitAction: WsLegalSkillChoice[] | null;
  /** 强制换人暂停（evt_await_switch） */
  awaitSwitch: { alivePetIds: string[]; reason: string } | null;
  /** 分支进化方向暂停（evt_await_evolution_direction） */
  awaitEvolution: boolean;
  /** 对局事件摘要（turnLog 行，供页面展示/调试） */
  turnLog: string[];

  // ── 对局结束 / 上报 ──
  end: { winnerId: string; reason: string } | null;
  /** 上报结果（服务端契约：W40/7C-4 起 match_id=数字序号，UUID 移 match_uuid） */
  report: { match_id: number; match_uuid?: string | null; is_idempotent: boolean } | null;

  // ── Actions ──
  setPhase: (phase: OnlinePhase) => void;
  setMatched: (roomId: string, playerId: string, opponentName: string | null) => void;
  setError: (msg: string | null) => void;
  /** 持久化我方出战精灵（匹配页在入队/撮合成功时写入） */
  setReadyPets: (pets: ReadyPet[]) => void;
  /** ADR-493 P5：冻结开局我方队伍 id 与队卡快照（无队伍/选秀现场队传 null）。 */
  setMyTeamCard: (teamId: string | null, gamescriptSnapshot: string | null) => void;
  /** 写入对手阵容预览（evt_opponent_joined.enemy_team） */
  setEnemyTeam: (pets: ReadyPet[]) => void;
  setMyConfirmed: (on: boolean) => void;
  setEnemyConfirmed: (on: boolean) => void;
  setBattleState: (state: WsBattleState) => void;
  setAwaitAction: (choices: WsLegalSkillChoice[] | null) => void;
  setAwaitSwitch: (data: { alivePetIds: string[]; reason: string } | null) => void;
  setAwaitEvolution: (on: boolean) => void;
  pushLog: (line: string) => void;
  setEnd: (winnerId: string, reason: string) => void;
  setReport: (report: { match_id: number; match_uuid?: string | null; is_idempotent: boolean }) => void;
  /** 清空对局态（离开/重开） */
  reset: () => void;
}

/** 初始快照 */
const initial = {
  phase: 'idle' as OnlinePhase,
  roomId: null,
  playerId: null,
  opponentName: null,
  opponentAvatarUrl: null,
  error: null,
  myReadyPets: [] as ReadyPet[],
  myTeamId: null as string | null,
  myGamescriptSnapshot: null as string | null,
  enemyTeam: [] as ReadyPet[],
  myConfirmed: false,
  enemyConfirmed: false,
  battleState: null,
  awaitAction: null,
  awaitSwitch: null,
  awaitEvolution: false,
  turnLog: [],
  end: null,
  report: null,
};

// ── 会话AD（2026-09-09）：对局刷新恢复（sessionStorage 最小持久化）──
// roomId/playerId 随内存 store 在刷新后丢失 → 对局中刷新无法回到房间。服务端
// referee.try_reconnect 对 Ready/Starting 补发对手预览/确认态、对 InBattle 下发
// EvtReconnect 权威局面，因此只需持久化恢复最小集合：模块加载时回填 store，
// OnlineBattlePage 既有 WS effect 感知 roomId/playerId 后自动建连拼上重连。
// battleState/turnLog 等运行态不持久化（由服务端权威回放）；setEnd/reset 清除。
const RECOVERY_KEY = 'loy.online_battle.recovery';

/** 恢复快照（最小集合） */
interface BattleRecovery {
  roomId: string;
  playerId: string;
  opponentName: string | null;
  myReadyPets: ReadyPet[];
  /** ADR-493 P5：开局冻结队卡（刷新恢复后仍可随结算落库）。 */
  myTeamId?: string | null;
  myGamescriptSnapshot?: string | null;
  myConfirmed: boolean;
  /** 自建房间局（CustomRoomPanel 移交前已打 loy.battle.kind=pvp_room 标记；
   * 刷新后标记被消费，由 OnlineBattlePage 挂载时按此重打） */
  isRoomBattle: boolean;
}

function loadRecovery(): BattleRecovery | null {
  try {
    const raw = sessionStorage.getItem(RECOVERY_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as BattleRecovery;
    if (!v || typeof v.roomId !== 'string' || !v.roomId || typeof v.playerId !== 'string' || !v.playerId) return null;
    return v;
  } catch {
    return null;
  }
}

function saveRecovery(v: BattleRecovery | null): void {
  try {
    if (v) sessionStorage.setItem(RECOVERY_KEY, JSON.stringify(v));
    else sessionStorage.removeItem(RECOVERY_KEY);
  } catch {
    // 隐私模式等存储不可用：静默（仅退化为刷新不可恢复）
  }
}

function patchRecovery(patch: Partial<BattleRecovery>): void {
  const cur = loadRecovery();
  if (cur) saveRecovery({ ...cur, ...patch });
}

const recovered = loadRecovery();
/** 本次启动是否以恢复快照起局（OnlineBattlePage mount 提示一次性消费；setMatched 开新对局即失效） */
let recoveryPending = recovered != null;

/** 消费「本次挂载为刷新恢复」标记（页面 toast 用，读后即清） */
export function consumeRecoveryPending(): boolean {
  const v = recoveryPending;
  recoveryPending = false;
  return v;
}

/** 只读恢复快照（OnlineBattlePage 挂载时判定房间局、重打 pvp_room 标记用） */
export function peekBattleRecovery(): BattleRecovery | null {
  return loadRecovery();
}

export const useOnlineBattleStore = create<OnlineBattleState>((set) => ({
  ...initial,
  // 会话AD：恢复快照回填（phase 置 matched，页面跳过「无撮合信息」重定向并自动重连）
  ...(recovered
    ? {
        phase: 'matched' as OnlinePhase,
        roomId: recovered.roomId,
        playerId: recovered.playerId,
        opponentName: recovered.opponentName ?? null,
        myReadyPets: Array.isArray(recovered.myReadyPets) ? recovered.myReadyPets : [],
        myTeamId: typeof recovered.myTeamId === 'string' && recovered.myTeamId ? recovered.myTeamId : null,
        myGamescriptSnapshot:
          typeof recovered.myGamescriptSnapshot === 'string' && recovered.myGamescriptSnapshot
            ? recovered.myGamescriptSnapshot
            : null,
        myConfirmed: recovered.myConfirmed === true,
      }
    : {}),

  setPhase: (phase) => set({ phase }),
  // 会话AD：新对局上下文——清上一局对局阶段残留（end/battleState 残留会让旧结算屏/
  // 旧终盘盖住下局 ready 网格，turnLog 残留串局）。myReadyPets 例外：匹配页与房间
  // 移交均在 setMatched 之前写入本局新值，此处清空会误伤（W15 断链回归），
  // 旧队伍残留改在 setEnd 终局边界清空兜底。
  setMatched: (roomId, playerId, opponentName) =>
    set((s) => {
      // 恢复快照落盘：isRoomBattle 取 CustomRoomPanel markRoomBattleTransfer（同步先行）
      // 写下的 loy.battle.kind 标记；匹配/挑战链路无标记恒 pvp_human。开新对局后
      // 「刷新恢复」语义即失效（recoveryPending 一并清）。
      let isRoomBattle = false;
      try {
        isRoomBattle = sessionStorage.getItem('loy.battle.kind') === 'pvp_room';
      } catch {
        isRoomBattle = false;
      }
      saveRecovery({
        roomId,
        playerId,
        opponentName,
        myReadyPets: s.myReadyPets,
        myTeamId: s.myTeamId,
        myGamescriptSnapshot: s.myGamescriptSnapshot,
        myConfirmed: s.myConfirmed,
        isRoomBattle,
      });
      recoveryPending = false;
      return {
        phase: 'matched',
        roomId,
        playerId,
        opponentName,
        error: null,
        enemyTeam: [],
        myConfirmed: false,
        enemyConfirmed: false,
        battleState: null,
        awaitAction: null,
        awaitSwitch: null,
        awaitEvolution: false,
        turnLog: [],
        end: null,
        report: null,
        opponentAvatarUrl: null,
      };
    }),
  setError: (error) => set({ error, phase: error ? 'error' : 'queued' }),
  setReadyPets: (myReadyPets) =>
    set(() => {
      patchRecovery({ myReadyPets });
      return { myReadyPets };
    }),
  setMyTeamCard: (myTeamId, myGamescriptSnapshot) =>
    set(() => {
      patchRecovery({ myTeamId, myGamescriptSnapshot });
      return { myTeamId, myGamescriptSnapshot };
    }),
  setEnemyTeam: (enemyTeam) => set({ enemyTeam }),
  setMyConfirmed: (myConfirmed) =>
    set(() => {
      patchRecovery({ myConfirmed });
      return { myConfirmed };
    }),
  setEnemyConfirmed: (enemyConfirmed) => set({ enemyConfirmed }),
  setBattleState: (battleState) => set({ battleState }),
  setAwaitAction: (awaitAction) => set({ awaitAction }),
  setAwaitSwitch: (awaitSwitch) => set({ awaitSwitch }),
  setAwaitEvolution: (awaitEvolution) => set({ awaitEvolution }),
  pushLog: (line) => set((s) => ({ turnLog: [...s.turnLog.slice(-49), line] })),
  // 会话AD：终局即清恢复快照（房间已被服务端结算，重连无意义）+ 清 myReadyPets
  //（跨局旧队伍残留在此边界兜底：下一局未接预览填充的链路显示空态而非旧队伍）。
  setEnd: (winnerId, reason) =>
    set(() => {
      saveRecovery(null);
      return {
        end: { winnerId, reason },
        phase: 'finished',
        myReadyPets: [],
        myTeamId: null,
        myGamescriptSnapshot: null,
      };
    }),
  setReport: (report) => set({ report }),
  reset: () =>
    set(() => {
      saveRecovery(null);
      recoveryPending = false;
      return { ...initial };
    }),
}));
