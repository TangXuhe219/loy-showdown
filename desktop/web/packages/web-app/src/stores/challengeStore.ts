/**
 * 神秘人挑战状态管理（Zustand · M3 C3 挑战浮层）
 *
 * 数据流：常驻在线 WS（onlineChannel）收到 EvtMatchChallenge → 写入本 store →
 * ChallengeToast 浮层展示（倒计时）→ 用户「应战」→ POST /match/challenge/accept
 * → matched 写入 onlineBattleStore 跳转对局页；error（taken/expired/...）就地提示。
 *
 * ✅ 符合 L1-014（状态提升全局容器）、L1-005（UI 经 store 取数）
 */
import { create } from 'zustand';

/** 一条待响应挑战（对齐 EvtMatchChallenge） */
export interface ActiveChallenge {
  challengeId: string;
  /** 弹窗倒计时（秒，服务端下发，本地每秒递减） */
  expiresInSeconds: number;
  packFamilyId: string;
  /** 收到时刻（本地时间戳，倒计时锚点） */
  receivedAt: number;
}

export interface ChallengeState {
  /** 当前待响应挑战（null = 无） */
  challenge: ActiveChallenge | null;
  /** 应战处理中 */
  accepting: boolean;
  /** 应战失败提示（taken / expired 等，浮层内展示后自动清除） */
  error: string | null;

  // ── Actions ──
  /** 收到挑战广播（覆盖旧挑战） */
  onChallenge: (challengeId: string, expiresInSeconds: number, packFamilyId: string) => void;
  /** 关闭浮层（忽略挑战） */
  dismiss: () => void;
  setAccepting: (v: boolean) => void;
  setError: (msg: string | null) => void;
}

export const useChallengeStore = create<ChallengeState>((set) => ({
  challenge: null,
  accepting: false,
  error: null,

  onChallenge: (challengeId, expiresInSeconds, packFamilyId) =>
    set({
      challenge: { challengeId, expiresInSeconds, packFamilyId, receivedAt: Date.now() },
      error: null,
    }),
  dismiss: () => set({ challenge: null, error: null }),
  setAccepting: (accepting) => set({ accepting }),
  setError: (error) => set({ error }),
}));
