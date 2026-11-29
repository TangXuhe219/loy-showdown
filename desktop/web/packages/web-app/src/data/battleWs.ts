/**
 * 在线对战 WebSocket 客户端（M2c）
 *
 * 服务端契约（core/battle-server/src/referee.rs + battle_protocol::ServerMessage）：
 * - 连接：`{WS_URL}/ws?token=<access_token>&room_id=<room>&player_id=<pid>`
 *   （query token 优先、Authorization header 次之——浏览器 WS 无法带自定义 header）
 * - 出站（客户端 → 服务端）：req_confirm_starter / req_choose_skill /
 *   req_choose_switch_pet / req_choose_evolution_direction / req_forfeit
 * - 入站（服务端 → 客户端）：evt_opponent_joined / evt_battle_start /
 *   evt_opponent_confirmed / evt_await_action / evt_turn_result /
 *   evt_await_switch / evt_await_evolution_direction / evt_battle_end
 * - 心跳（对齐参考端 battle_websocket.dart）：15s 发 req_ping，10s 未收 evt_pong
 *   判静默断开主动重连；evt_pong 拦截在 WS 层不上抛业务
 *
 * ✅ 符合 L1-012（WS 边界收敛于本模块）、L2-016（不散落直调）
 */

import { authApi } from '../api/auth';
import { getAccessToken } from '../stores/authStore';

// ── W21（2026-09-09）：基地址覆盖钩子（桌面打包态修复）──
// 桌面 shim（battleWsDesktopShim）`export *` 透传本模块的 connect* 函数时，这些函数
// 内部对本模块 wsBaseUrl() 的调用走本模块词法作用域，shim 的同名导出覆盖不到——
// 打包态房间 WS 因此落进同源回退（tauri 协议 origin）必败（dev 被 vite 代理掩盖）。
// 钩子让 shim 在模块加载时把网关推导注册进来，内部调用点随之走网关；web 端恒 null 零影响。
let wsBaseUrlOverride: (() => string) | null = null;

/** 注册 WS 基地址覆盖实现（桌面 shim 模块加载即注册；幂等，后注册者生效） */
export function setWsBaseUrlOverride(fn: (() => string) | null): void {
  wsBaseUrlOverride = fn;
}

/** WS 服务地址（开发：VITE_WS_URL 指向本地 battle-server；生产：同源 /ws） */
export function wsBaseUrl(): string {
  if (wsBaseUrlOverride) return wsBaseUrlOverride();
  const fromEnv = import.meta.env.VITE_WS_URL as string | undefined;
  if (fromEnv) return fromEnv.replace(/\/$/, '');
  // 同源兜底：由当前页面协议推导（https→wss / http→ws）
  return `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}`;
}

// ───────────────────────── 拨号前 token 新鲜度 ─────────────────────────
// 服务端 WS 已强制校验 token exp（过期拨号必 401），而 token 在页面挂载时捕获后
// 会被重连反复复用——刷新恢复/长对局心跳重拨都会拿过期 token 撞墙。因此每次
// 拨号（初始+重连）前先确认新鲜度：已过期/临近过期先换新再拼 URL。

/** 临近过期阈值：剩余 <60s 视同过期，先刷新再拨号。 */
const TOKEN_FRESH_MARGIN_MS = 60_000;

/** 解析 JWT exp（毫秒）；非标准 JWT（本地 stub token）或解析失败返回 null → 视为新鲜不拦截。 */
function tokenExpiresAtMs(token: string): number | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as { exp?: unknown };
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * 拨号前取新鲜 token：已过期/临近过期先借 client.ts 既有 401 刷新单飞换新
 * （发一次轻量鉴权请求由响应拦截器刷新并重试，与全局共用同一单飞，不建第二套刷新）；
 * 刷新失败（弱网/服务端不可达）保留会话回退现有 token 继续拨号，由 WS 退避重连兜底。
 */
async function ensureFreshToken(current: string): Promise<string> {
  const exp = tokenExpiresAtMs(current);
  if (exp === null || exp - Date.now() > TOKEN_FRESH_MARGIN_MS) return current;
  try {
    await authApi.fetchMe();
  } catch {
    // 刷新失败不在此清会话（与 App 恢复分流同语义），回退旧 token 交重连兜底
  }
  return getAccessToken() ?? current;
}

// ───────────────────────── 心跳（对齐参考端 battle_websocket.dart） ─────────────────────────

/** 心跳发送间隔：每 15s 发一条 req_ping（参考端 _heartbeatInterval = 15s）。 */
const HEARTBEAT_INTERVAL_MS = 15000;

/** 心跳超时：发 ping 后 10s 内未收 evt_pong 判定静默断开（参考端 _heartbeatTimeout = 10s）。 */
const HEARTBEAT_TIMEOUT_MS = 10000;

// ───────────────────────── 入站消息类型（对齐 ServerMessage 变体） ─────────────────────────

/** 精灵运行时（对齐 PetRuntime） */
export interface WsPet {
  id: string;
  name: string;
  max_hp: number;
  hp: number;
  attack: number;
  magic_attack: number;
  defense: number;
  magic_defense: number;
  speed: number;
  /** 实战六维（含特性条件加成 + buff；ADR-294 面板投影；旧服务端缺省 undefined → 回退基础值） */
  stats_effective?: {
    hp: number;
    attack: number;
    magic_attack: number;
    defense: number;
    magic_defense: number;
    speed: number;
  } | null;
  energy: number;
  /** 能量上限（2026-09-02 后端扩展：与 AI/Android 一致 x/y） */
  energy_cap?: number;
  /** 特性名（2026-09-02 后端扩展：在线精灵卡特性行；旧服务端缺省） */
  trait_name?: string | null;
  /** 状态效果（服务端已下发，Web 类型补齐：poison/burn/freeze/parasite/stun/paralysis） */
  status_effects?: Array<{ status_type: string; stacks: number; parasited_by?: string | null }>;
  /** 增益减益（服务端已下发，label 中文 + kind=buff/debuff/other） */
  stat_buffs?: Array<{ label: string; stacks: number; kind: string; display?: string }>;
  /** 特性增益（2026-09-21 后端扩展，DBT-ENGINE-005 ③a；旧服务端缺省 undefined） */
  trait_buffs?: Record<string, number>;
  /** 特性增益展示文本（「物攻+100%」；缺省 undefined → 回退「名称×层数」） */
  trait_buff_labels?: Record<string, string>;
  types: string[];
  fainted: boolean;
  is_leader_transformed: boolean;
  /** 保留首领特性（曾首领化后退阶仍保留首领特性；协议层 PetRuntime 恒下发，
   * 旧服务端/恢复快照缺省 undefined——消费侧与 is_leader_transformed 同源 || 判定） */
  retains_leader_traits?: boolean;
  skills: WsSkill[];
}

/** 技能运行时（对齐 SkillRuntime） */
export interface WsSkill {
  id: string;
  name: string;
  power: number;
  type: string;
  usable: boolean;
  category: string;
  cost: number;
  display_power: number | null;
  /** 有效能耗（服务端按引擎单源计算；旧服务端缺省 undefined → 回退 cost） */
  effective_cost?: number | null;
  /** 本回合槽位变形来源（复写/取念/借用；ADR-294 AD-5） */
  morph_from?: string | null;
}

/** 单方运行时（对齐 SideRuntime） */
export interface WsSide {
  player_id: string;
  player_name: string;
  pets: WsPet[];
  current_pet_id: string;
  lives: number;
  resonance_uses_left: number;
  resonance_cooldown: number;
  /** 印记（服务端已下发；2026-09-02 Web 类型补齐，供印记行展示） */
  pos_mark?: { type: string; stacks: number } | null;
  neg_mark?: { type: string; stacks: number } | null;
  devotions?: Record<string, number>;
}

/** 对局状态（对齐 BattleState） */
export interface WsBattleState {
  room_id: string;
  turn: number;
  phase: string;
  sides: WsSide[];
  weather: string;
  weather_turns: number;
  winner_id: string | null;
  end_reason: string | null;
}

/** 合法技能选择项（对齐 LegalSkillChoice） */
export interface WsLegalSkillChoice {
  skill_id: string;
  choices: string[];
  light_description: string | null;
  dark_description: string | null;
}

/** 对手阵容预览条目（对齐 PetPreviewSpec，防作弊仅暴露 name/form_name/type1/type2） */
export interface WsPetPreview {
  name: string;
  form_name: string | null;
  type1: string;
  type2: string | null;
  // ── E8 预留扩展（2026-09-08 会话V；字段名对齐 PetSpec 命名）──
  // 服务端 PetPreviewSpec 扩字段前恒 undefined（JSON.parse 缺省不报错，旧载荷零破坏）；
  // 到位后由 OnlineBattlePage evt_opponent_joined 映射进 ReadyPet 可选字段（当前 D2 敌方槽禁点禁详情）。
  /** 六维实际值（max_hp 兼作 HP 档案） */
  max_hp?: number;
  attack?: number;
  magic_attack?: number;
  defense?: number;
  magic_defense?: number;
  speed?: number;
  /** 特性名 */
  trait_name?: string | null;
  /** 等级（服务端无等级概念，预留恒 null） */
  level?: number | null;
  /** 技能预览行（power 0 = 变化技能；cost null = 未下发展示「-」） */
  skills?: Array<{ name: string; type: string; power: number; category: string; cost: number | null }>;
}

/** 服务端推送消息（type 标签判别） */
export type ServerWsMessage =
  | { type: 'evt_opponent_joined'; opponent_name: string; enemy_team: WsPetPreview[]; opponent_avatar_url: string | null }
  | { type: 'evt_opponent_confirmed' }
  | { type: 'evt_battle_start'; state: WsBattleState; state_features?: (string | null)[] | null }
  | { type: 'evt_await_action'; legal_skill_choices: WsLegalSkillChoice[]; turn: number }
  | { type: 'evt_turn_result'; turn: number; state: WsBattleState; events: unknown[]; pending_await_action?: boolean; state_features?: (string | null)[] | null }
  // W35/6C-4（2026-09-09）：协议字段是 source（ServerMessage::EvtAwaitSwitch），
  // 旧类型名 reason 恒 undefined（对齐参考端 battle_session_provider.dart:721 消费 source）。
  | { type: 'evt_await_switch'; alive_pet_ids: string[]; source: string }
  // 会话W（2026-09-08）：服务端补 directions 加法字段（name/trait_name/types，
  // 对齐引擎 LeaderFormInfo）；types 为空数组 = 引擎无形态数据，UI 按名字兜底。
  | { type: 'evt_await_evolution_direction'; directions: Array<{ name: string; trait_name: string | null; types: string[] }> }
  | { type: 'evt_battle_end'; winner_id: string; reason: string; state?: WsBattleState; total_turns?: number }
  // P1-4：断线重连成功后的局面恢复（对齐 ServerMessage::EvtReconnect；
  // pending_your_action 表示重连时是否等待我方行动）。
  | { type: 'evt_reconnect'; state: WsBattleState; awaited_turn: number; legal_skill_choices: WsLegalSkillChoice[]; pending_your_action: boolean }
  // 会话W（2026-09-08）：对手离线/回归（服务端 W13 已下发，补客户端契约；
  // remaining_seconds = 重连宽限剩余秒数，超时未回归服务端判负）。
  | { type: 'evt_opponent_disconnected'; remaining_seconds: number }
  | { type: 'evt_opponent_reconnected' }
  // 会话W16（N2，2026-09-09）：补 code 字段（对齐 wire ServerMessage::EvtError{code,message}；
  // reconnect_failed=重连失败房间已亡 / battle_init_failed=终局无权威局面，均为致命错误）。
  | { type: 'evt_error'; code: string; message: string };

// ───────────────────────── 客户端消息 ─────────────────────────

export interface WsClient {
  send: (obj: unknown) => void;
  close: () => void;
}

/**
 * 建立对局 WS 连接。
 * onMessage 顺序回调每条服务端消息（无内部队列，消费方自行处理状态）。
 */
export function connectBattleWs(
  token: string,
  roomId: string,
  playerId: string,
  onMessage: (msg: ServerWsMessage) => void,
  onClose: (code: number, reason: string) => void,
  onError: (err: Event) => void,
): WsClient {
  let ws: WebSocket | null = null;
  let disposed = false;
  // 拨号前保障 token 新鲜（恢复路径可能持过期 token），刷新完成后再建连；
  // disposed 竞态：close() 先于建连到达则放弃拨号。
  void ensureFreshToken(token).then((fresh) => {
    if (disposed) return;
    const url = `${wsBaseUrl()}/ws?token=${encodeURIComponent(fresh)}&room_id=${encodeURIComponent(
      roomId,
    )}&player_id=${encodeURIComponent(playerId)}`;
    ws = new WebSocket(url);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data as string) as ServerWsMessage;
        onMessage(msg);
      } catch {
        // 解析失败的消息忽略（服务端契约外数据，不阻断连接）
      }
    };
    ws.onclose = (ev) => onClose(ev.code, ev.reason);
    ws.onerror = (ev) => onError(ev);
  });
  return {
    send: (obj) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
    },
    close: () => {
      disposed = true;
      ws?.close();
    },
  };
}

// ───────────────────────── 自动重连封装（P1-4） ─────────────────────────

/** 自动重连客户端（在 [WsClient] 基础上增加重连控制）。 */
export interface AutoReconnectWsClient extends WsClient {
  /** 是否已连接（供 UI 展示重连状态）。 */
  readonly connected: boolean;
  /** 停止重连调度（对局结束 / 用户退出后调用；已连接的连接保持到自然关闭）。 */
  stopReconnect: () => void;
  /** 立即重连（#19：跳过剩余退避等待马上建连；连接中/已连接时为 no-op）。 */
  reconnectNow: () => void;
}

/** 自动重连选项。 */
export interface ReconnectOptions {
  /** 重连退避起点（毫秒，默认 1000）。 */
  initialDelayMs?: number;
  /** 重连退避上限（毫秒，默认 16000 = 对齐参考端 battle_session_provider.dart:407 1s→2s→4s→8s→16s 封顶）。 */
  maxDelayMs?: number;
  /** 连接建立（含初始连接与每次重连成功）回调（会话BA：骨架屏 wsOpen 门控 / 收起断线横幅用）。 */
  onOpen?: () => void;
  /** 会话BA（P3，对齐 battle_page.dart:1281-1300 重连视图）：每次排定重连尝试回调——
   * attempt 从 1 起计（连接成功后复位 0），nextDelayMs = 本次退避等待毫秒。 */
  onRetryAttempt?: (attempt: number, nextDelayMs: number) => void;
}

/**
 * 建立带自动重连的对局 WS（P1-4）。
 *
 * 断线后按指数退避重连同一 room_id/player_id（服务端 referee 支持重连绑定原槽位
 * 并下发 EvtReconnect 同步权威局面，宽限期 30s）。重连成功由服务端 EvtReconnect
 * 事件驱动恢复，无需客户端本地快照。
 *
 * 语义：
 * - [onClose] 仅在**从已连接 → 断开**时回调一次（重连期间的失败不重复打扰 UI）；
 * - [onError] 透传（onclose 会触发重连调度）；
 * - 调用 [stopReconnect] 停止后续重连（如收到 evt_battle_end / 用户退出）。
 */
export function connectBattleWsWithReconnect(
  token: string,
  roomId: string,
  playerId: string,
  onMessage: (msg: ServerWsMessage) => void,
  onClose: (code: number, reason: string) => void,
  onError: (err: Event) => void,
  options: ReconnectOptions = {},
): AutoReconnectWsClient {
  let disposed = false;
  let stopped = false;
  let retryMs = options.initialDelayMs ?? 1000;
  // 会话BF（P3）：封顶对齐参考端 16s（battle_session_provider.dart:456 clamp(1,16)）；
  // 旧值 30000 = 整个宽限期一次退避就吃满，前期重试密度反而低于参考端。
  const maxDelayMs = options.maxDelayMs ?? 16000;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let ws: WebSocket | null = null;
  let connected = false;
  // 拨号前置刷新进行中标记（防 reconnectNow/退避重连在刷新窗口内重复建连）
  let pendingDial = false;
  // 会话BA：重连尝试计数（连接成功复位；供 onRetryAttempt「第 N 次尝试」展示）
  let retryAttempt = 0;

  const buildUrl = (t: string) =>
    `${wsBaseUrl()}/ws?token=${encodeURIComponent(t)}&room_id=${encodeURIComponent(
      roomId,
    )}&player_id=${encodeURIComponent(playerId)}`;

  const dial = (t: string) => {
    ws = new WebSocket(buildUrl(t));
    // 心跳状态（每条连接独立；req_ping/evt_pong 契约见 core/battle-server/src/wire.rs）
    let pongReceived = true;
    let hbTimer: ReturnType<typeof setInterval> | null = null;
    let pongTimeout: ReturnType<typeof setTimeout> | null = null;
    const stopHeartbeat = () => {
      if (hbTimer) clearInterval(hbTimer);
      if (pongTimeout) clearTimeout(pongTimeout);
      hbTimer = null;
      pongTimeout = null;
    };
    ws.onopen = () => {
      connected = true;
      // 重连成功：退避计时复位（下次断线从起点重来）。
      retryMs = options.initialDelayMs ?? 1000;
      retryAttempt = 0;
      options.onOpen?.();
      // 连接建立即启动心跳（对齐参考端「连接建立后启动心跳」）；
      // 超时主动 close → 走下方 onclose 既有路径（onClose 通知 + 退避重连）。
      stopHeartbeat();
      pongReceived = true;
      hbTimer = setInterval(() => {
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        ws.send(JSON.stringify({ type: 'req_ping' }));
        pongReceived = false;
        pongTimeout = setTimeout(() => {
          // 10s 无 pong = NAT 超时/代理掐断等静默断开，主动关闭触发重连
          if (!pongReceived && ws && !disposed && !stopped) ws.close();
        }, HEARTBEAT_TIMEOUT_MS);
      }, HEARTBEAT_INTERVAL_MS);
    };
    ws.onmessage = (ev) => {
      try {
        // 宽类型先收 evt_pong（不在 ServerWsMessage 契约内：心跳响应在 WS 层拦截，
        // 不上抛业务逻辑——对齐参考端 EvtPong 拦截语义）
        const msg = JSON.parse(ev.data as string) as ServerWsMessage | { type: string };
        if (msg.type === 'evt_pong') {
          pongReceived = true;
          if (pongTimeout) clearTimeout(pongTimeout);
          return;
        }
        onMessage(msg as ServerWsMessage);
      } catch {
        // 契约外消息忽略，不阻断连接
      }
    };
    ws.onclose = (ev) => {
      stopHeartbeat();
      const wasConnected = connected;
      connected = false;
      ws = null;
      // 仅「从已连接断开」回调一次（首次断线），重连失败不重复打扰 UI。
      if (wasConnected) onClose(ev.code, ev.reason);
      if (disposed || stopped) return;
      // 指数退避重连（上限 maxDelayMs；服务端宽限期 30s 内重连即可恢复对局）。
      // 会话BA：attempt/delay 先于步长倍增捕获，供「第 N 次尝试 · 下次 X 秒后」展示。
      // 会话BF（P3）：退避间隔附加 ±30% 随机抖动（对齐 battle_session_provider.dart:435-438
      // delay×(random×0.6−0.3)），防服务端重启时多客户端同刻重连惊群；UI 倒计时仍报基准延迟。
      const delay = retryMs;
      const jittered = Math.max(250, Math.round(delay * (1 + (Math.random() * 0.6 - 0.3))));
      timer = setTimeout(open, jittered);
      retryAttempt += 1;
      options.onRetryAttempt?.(retryAttempt, delay);
      retryMs = Math.min(retryMs * 2, maxDelayMs);
    };
    ws.onerror = (ev) => {
      onError(ev);
      // onclose 会触发重连，这里关闭避免重复连接。
      ws?.close();
    };
  };

  // 每次拨号（初始+退避重连+reconnectNow）前先保障 token 新鲜：过期 token 拨号必 401。
  const open = () => {
    if (disposed || stopped || pendingDial) return;
    pendingDial = true;
    void ensureFreshToken(token).then((t) => {
      pendingDial = false;
      if (disposed || stopped) return;
      dial(t);
    });
  };

  open();

  return {
    get connected() {
      return connected;
    },
    send: (obj) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
    },
    stopReconnect: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    // #19：「立即重连」按钮通路——清掉退避计时并复位步长后马上建连。
    // 已连接 / 建连进行中（ws 非空或拨号前置刷新中）时 no-op，避免重复连接；退避步长复位口径与 onopen 一致。
    reconnectNow: () => {
      if (disposed || stopped || connected || ws || pendingDial) return;
      if (timer) clearTimeout(timer);
      timer = null;
      retryMs = options.initialDelayMs ?? 1000;
      open();
    },
    close: () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      ws?.close();
      ws = null;
    },
  };
}
