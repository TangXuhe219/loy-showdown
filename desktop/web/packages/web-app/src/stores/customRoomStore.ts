/**
 * 自建房间状态管理（Zustand · M2b）
 *
 * 数据流（对齐 Android CustomRoomViewModel + Flutter CustomRoom 状态机）：
 *   idle → creating（createRoom/joinByCode 请求中）→ active（等待对手）→ 轮询 status
 *     → starting/in_battle → setStarting（移交在线对战页，停止轮询）
 *   error：创建/加入/开始失败、房间 not_found、网络异常
 *
 * 轮询由 store 持有（对齐 Android ViewModel startPolling/stopPolling）：
 * - 2s 间隔 GET /rooms/{id}/status（同时刷新服务端 last_seen_at，供房主 start 在线判定）
 * - starting/in_battle → 停止轮询并移交对战；not_found → 置错误
 * - 网络抖动静默（服务端房间超时兜底）
 *
 * ✅ 符合 L1-014（状态提升全局容器）、L2-007（读写分离）
 */
import { create } from 'zustand';
import i18n from '../i18n';
import { roomStatus } from '../api/rooms';

/** 房间轮询间隔（毫秒，对齐 Android POLL_INTERVAL_MS = 2000） */
const POLL_INTERVAL_MS = 2000;

/** 房间阶段（对齐 Android UiState 状态组合） */
export type RoomStage = 'idle' | 'creating' | 'active' | 'starting' | 'error';

export interface CustomRoomState {
  // ── 阶段 ──
  stage: RoomStage;
  error: string | null;

  // ── 房间信息 ──
  isHost: boolean;
  roomId: string;
  playerId: string;
  /** 6 位房间码（仅房主分享用；服务端轮询回填兜底） */
  roomCode: string;
  /** 对手昵称（未加入 = null） */
  opponentName: string | null;
  /** 房主「开始对战」按钮 enabled 判定 */
  opponentJoined: boolean;
  /** 房间对战格式（服务端权威：start 后进征召页/对战页的依据；null = 尚未拿到 status） */
  format: 'singles66' | 'draft3v3' | null;

  // ── Actions ──
  setLoading: () => void;
  setActive: (p: { isHost: boolean; roomId: string; playerId: string; roomCode: string; format?: 'singles66' | 'draft3v3' }) => void;
  setError: (msg: string) => void;
  setOpponent: (name: string | null) => void;
  /** 开始对战（房主 start 成功 / 客端轮询到 starting）→ 停轮询、移交对战页 */
  setStarting: () => void;
  /** 复位（离开/关闭；只停轮询，不发网络请求） */
  reset: () => void;
  /** 启动 2s 轮询（创建/加入成功后调用） */
  startPolling: () => void;
  /** 停止轮询 */
  stopPolling: () => void;
}

/** 轮询定时器（module 级单例，单页应用单实例可接受） */
let pollTimer: ReturnType<typeof setInterval> | null = null;

export const useCustomRoomStore = create<CustomRoomState>((set, get) => ({
  stage: 'idle',
  error: null,
  isHost: false,
  roomId: '',
  playerId: '',
  roomCode: '',
  opponentName: null,
  opponentJoined: false,
  format: null,

  setLoading: () => set({ stage: 'creating', error: null }),

  setActive: ({ isHost, roomId, playerId, roomCode, format }) =>
    set({
      stage: 'active',
      error: null,
      isHost,
      roomId,
      playerId,
      roomCode,
      opponentName: null,
      opponentJoined: false,
      format: format ?? null,
    }),

  setError: (error) => set({ stage: 'error', error }),

  setOpponent: (opponentName) => set({ opponentName, opponentJoined: Boolean(opponentName) }),

  setStarting: () => {
    get().stopPolling();
    set({ stage: 'starting', error: null });
  },

  reset: () => {
    get().stopPolling();
    set({
      stage: 'idle',
      error: null,
      isHost: false,
      roomId: '',
      playerId: '',
      roomCode: '',
      opponentName: null,
      opponentJoined: false,
      format: null,
    });
  },

  startPolling: () => {
    get().stopPolling();
    const poll = async () => {
      const { stage, roomId, playerId } = get();
      if (stage !== 'active' || !roomId) return;
      try {
        const res = await roomStatus(roomId, playerId);
        if (res.status === 'starting' || res.status === 'in_battle') {
          // 房主已开始/已进入对局 → 先校准格式（客端据此进征召页/对战页），再停止轮询
          if (res.format) set({ format: res.format });
          get().setStarting();
          return;
        }
        if (res.status === 'not_found') {
          set({ stage: 'error', error: i18n.t('custom_room_error_closed') });
          get().stopPolling();
          return;
        }
        // waiting/ready/ended：更新对手信息 + 房间码/格式服务端回填兜底
        set({
          opponentName: res.opponent_name || null,
          opponentJoined: Boolean(res.opponent_name),
          roomCode: res.room_code || get().roomCode,
          format: res.format ?? get().format,
        });
      } catch {
        // 网络抖动静默（单次失败不中断轮询；连续失败由服务端房间超时兜底，对齐 Android）
      }
    };
    void poll();
    pollTimer = setInterval(poll, POLL_INTERVAL_MS);
  },

  stopPolling: () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  },
}));
