/**
 * 通道健康度投影（ADR-306 W1 · 2026-11-07 起**判定在 Rust**，本模块只做投影与节流）。
 *
 * ## 变更原因（旧版是平台判定，已作废）
 *
 * 旧版（2026-11-03 FB-56/57 应急版）在 TS 里判 `totalFrames == 0 && 视觉战斗帧活跃`。
 * 该判据**只覆盖「零包」一种形态**，且与 Android 的 `protocolSilent` 是两套实现（L1-016）：
 * - 帧在流但解不出对战族消息（协议版本漂移/密钥失效）⇒ 旧版判不出来；
 * - 协议确认对局中但 0x131a/0x1324 长期停滞（CORR-BATTLE-047 电脑卡同型）⇒ 旧版判不出来。
 *
 * 现在三态 + 原因码由 `protocol_wire::capture_health`（Rust 单点，与 Android FFI 同一份）
 * 产出，Tauri 采集线程喂事实（帧数 / 解出的消息号 / 场景提示），经
 * `assistant_protocol_capture_stats.channelHealth` 下发。本模块职责只剩：
 * ①按需喂场景提示（`assistant_capture_scene`）②缓存最近一次快照并投影给 UI。
 *
 * ## 消费纪律（L1-019）
 *
 * - `dead`：**禁止**渲染「对账：无差异」这类两边全空的平凡真；
 * - `degraded`：面板必须显式标注通道降级，不得看起来一切正常；
 * - `idle`（未起采/不在对局）：**不适用**，不显示任何通道横幅。
 */

/** 最近一次轮询到的通道健康快照（null = 未轮询到 / 旧壳无 channelHealth 字段）。 */
let lastHealth: {
  state: 'idle' | 'healthy' | 'degraded' | 'dead';
  reason: string;
  justChanged: boolean;
  sceneBattle: boolean;
  totalFrames: number;
  sceneBattleFrames: number;
  battleScopeFrames: number;
  lagSeconds: number;
  started: boolean;
  iface: string;
  psRecv: number | null;
  psDrop: number | null;
  psIfdrop: number | null;
} | null = null;

/** 最近一次统计轮询时刻（节流）。 */
let lastPollAt = 0;
/** 一次性提示已通告（防 brief note 轰炸）。 */
let announced = false;

/** 轮询节流：面板刷新粒度足够；命令只读原子量 + 一把状态锁。 */
const POLL_INTERVAL_MS = 5_000;
/** 场景提示喂送节流（Tauri 命令是 IPC，按 ~2s 粒度足够；Rust 侧 60s 过期）。 */
const SCENE_FEED_INTERVAL_MS = 2_000;
let lastSceneFeedAt = 0;

/**
 * 每战斗视觉帧调用（主窗 poller 战场链高频点）。
 *
 * 职责：①喂 Rust「对局场景成立」（W1 的输入，**不是真值**，L1-020）
 * ②按节流触发一次统计轮询（拿最新三态）。
 */
export function noteVisionBattleFrame(): void {
  const now = Date.now();
  if (now - lastSceneFeedAt >= SCENE_FEED_INTERVAL_MS) {
    lastSceneFeedAt = now;
    void feedScene(true);
  }
  if (now - lastPollAt >= POLL_INTERVAL_MS) {
    lastPollAt = now;
    void pollStats();
  }
}

/** 明确离开对局（结算/浮窗收场）时调用：立即退出判定，不等 60s 过期。 */
export function noteBattleSceneExit(): void {
  void feedScene(false);
}

async function feedScene(sceneBattle: boolean): Promise<void> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('assistant_capture_scene', { sceneBattle });
  } catch {
    // 非 Tauri 环境 / 旧壳无该命令：静默（旧壳下 channelHealth 也不存在 ⇒ 恒不判死）。
  }
}

async function pollStats(): Promise<void> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const raw = await invoke<string>('assistant_protocol_capture_stats');
    const parsed = JSON.parse(String(raw)) as {
      started?: boolean;
      totalFrames?: number;
      iface?: string;
      psRecv?: number | null;
      psDrop?: number | null;
      psIfdrop?: number | null;
      channelHealth?: {
        state?: string;
        reason?: string;
        justChanged?: boolean;
        sceneBattle?: boolean;
        totalFrames?: number;
        sceneBattleFrames?: number;
        battleScopeFrames?: number;
        lagSeconds?: number;
        started?: boolean;
      } | null;
    };
    const numOrNull = (v: unknown): number | null =>
      typeof v === 'number' && Number.isFinite(v) ? v : null;
    const ch = parsed.channelHealth;
    if (!ch || typeof ch.state !== 'string') {
      // 旧壳（无 channelHealth）⇒ 保持 null：诚实地说「没有证据」，不伪造健康/死亡。
      lastHealth = null;
      return;
    }
    const state =
      ch.state === 'dead' || ch.state === 'degraded' || ch.state === 'healthy'
        ? ch.state
        : 'idle';
    lastHealth = {
      state,
      reason: typeof ch.reason === 'string' ? ch.reason : '',
      justChanged: ch.justChanged === true,
      sceneBattle: ch.sceneBattle === true,
      totalFrames: typeof ch.totalFrames === 'number' ? ch.totalFrames : 0,
      sceneBattleFrames:
        typeof ch.sceneBattleFrames === 'number' ? ch.sceneBattleFrames : 0,
      battleScopeFrames:
        typeof ch.battleScopeFrames === 'number' ? ch.battleScopeFrames : 0,
      lagSeconds: typeof ch.lagSeconds === 'number' ? ch.lagSeconds : 0,
      started: parsed.started === true,
      iface: typeof parsed.iface === 'string' ? parsed.iface : '',
      psRecv: numOrNull(parsed.psRecv),
      psDrop: numOrNull(parsed.psDrop),
      psIfdrop: numOrNull(parsed.psIfdrop),
    };
  } catch {
    lastHealth = null;
  }
}

/**
 * 通道是否死亡（常驻入口/悬浮球用；只读投影，**无副作用**）。
 *
 * 与 `captureChannelHealth` 共用同一份缓存，但**不消费**一次性边沿 ⇒ 不会把面板的
 * 「刚死」提示吃掉。
 */
export function captureChannelDead(): boolean {
  return lastHealth?.state === 'dead';
}

/**
 * 通道健康度投影（主窗镜像构建 view 时消费）。
 *
 * `justDied` = 本轮查询首次看到 `dead` 或 `degraded`（边沿，供一次性用户提示）。
 * `reason` 机读码：`capture_zero`（零包）/ `protocol_drift`（帧在流但解不出对战族消息）
 * / `battle_lag`（对局中但战报停滞）——文案由调用方按码给（L1-007）。
 */
export function captureChannelHealth(): {
  dead: boolean;
  degraded: boolean;
  state: 'idle' | 'healthy' | 'degraded' | 'dead';
  reason: string;
  justDied: boolean;
  lagSeconds: number;
  totalFrames: number;
  /** 本次对局累计解出的对战族消息数（>0 即证明协议在动；`protocol_drift` 判据）。 */
  battleScopeFrames: number;
  started: boolean;
  iface: string;
  psRecv: number | null;
  psDrop: number | null;
  psIfdrop: number | null;
} {
  const state = lastHealth?.state ?? 'idle';
  const dead = state === 'dead';
  const degraded = state === 'degraded';
  const justDied = (dead || degraded) && !announced;
  if (justDied) announced = true;
  if (!dead && !degraded) announced = false;
  return {
    dead,
    degraded,
    state,
    reason: lastHealth?.reason ?? '',
    justDied,
    lagSeconds: lastHealth?.lagSeconds ?? 0,
    totalFrames: lastHealth?.totalFrames ?? 0,
    battleScopeFrames: lastHealth?.battleScopeFrames ?? 0,
    started: lastHealth?.started ?? false,
    iface: lastHealth?.iface ?? '',
    psRecv: lastHealth?.psRecv ?? null,
    psDrop: lastHealth?.psDrop ?? null,
    psIfdrop: lastHealth?.psIfdrop ?? null,
  };
}
