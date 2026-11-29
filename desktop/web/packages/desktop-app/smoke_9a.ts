/**
 * 批9A 纯函数+节奏+循环冒烟（node 直跑；esbuild 打包时 alias 桩掉 Tauri/镜像/数据依赖）。
 * 覆盖：SceneVoter（滑窗多数投票/变化才输出/平票不稳/currentStable/reset）、
 * AssistantBattleSession（五态流转全集/结算名字匹配/finish 幂等写历史/横幅去重）、
 * AutoRecordPoller（档位阶梯/哨兵节奏/停止/看门狗自愈）、自动循环集成
 * （脚本化场景队列驱动：battle→battle_result 全链 settle → 写历史/隐藏浮窗/收尾停止）。
 * 运行：esbuild smoke_9a.ts --bundle --format=esm --platform=node
 *   --alias:@tauri-apps/api/core=./smoke_9a_stubs/tauri_core.mjs（其余 alias 见 run 命令）
 *   --outfile=smoke_9a.out.mjs && node smoke_9a.out.mjs
 */
import * as assert from 'node:assert';
import { SceneVoter } from './src/lib/sceneVoter';
import {
  AssistantBattleSession,
  type AssistantBattleRecordDraft,
} from './src/lib/assistantBattleSession';
import {
  AutoRecordPoller,
  SENTINEL_INTERVAL_MS,
  COARSE_INTERVAL_MS,
  IDLE_BACKOFF_MS,
  MAX_CONSECUTIVE_IDLE,
  MAX_TICK_MS,
  nextIntervalMs,
} from './src/lib/assistantAutoPoller';
import {
  setCaptureBehavior,
} from './smoke_9a_stubs/assistantCapture.mjs';
import {
  emitToSubscriptions,
} from './smoke_9a_stubs/tauri_event.mjs';
import {
  hiddenBattleOverlays,
  pushedBattleStates,
  briefNotes,
  pushBattleState,
} from './smoke_9a_stubs/assistantOverlayBridge.mjs';
// F-84（2026-10-16）：首发窗口门禁真实模块（叶子；零依赖，node 可跑）
import {
  isLineupPanelWindowClosed,
  resetLineupPanelGate,
} from './src/lib/lineupPanelGate';
// F-84 步骤 2（2026-10-16）：显示会话单一权威（叶子；闸门 + 纪元自增语义锁）
import {
  closeDisplaySession,
  getDisplayEpoch,
  isDisplaySessionOpen,
  openDisplaySession,
  stampDisplayEpoch,
} from './src/lib/assistantDisplaySession';
import {
  feedScene,
} from './smoke_9a_stubs/sceneDetector.mjs';
import {
  savedRecords,
} from './smoke_9a_stubs/web_data.mjs';
import {
  toggleAssistantAutoLoop,
  getAssistantAutoLoopState,
  onAssistantAutoLoopState,
  notifyEnemyRandomIndicator,
  startAssistantAutoLoop,
  EV_ASSISTANT_AUTO_TOGGLE,
  judgeProtocolAlignment,
  resolveMisalignEvidence,
  nextMisalignProbe,
} from './src/lib/assistantAutoPoller';

void assert;
// F-84 批解堵（2026-10-16）：poller 运行期使用 `window.setInterval/setTimeout`（V53 协议镜像
// tick 等），node 产物无 window ⇒ 本套件自该批起在第 5 节 `startAssistantAutoLoop()` 处即崩
//（既有账，本批一并解堵）。最小 Web 环境 shim：window 指向 globalThis + 内存 localStorage——
// 后者必须提供：`typeof window !== 'undefined'` 分支（seam 阵亡环 / truthFeed 别名表 /
// lineupPanelGate 门禁）在 shim 后从死代码变活，缺 localStorage 会 TypeError（首版 shim 实锤）。
const memStorage = new Map<string, string>();
(globalThis as unknown as { window?: unknown }).window ??= globalThis;
(globalThis as unknown as { localStorage?: unknown }).localStorage ??= {
  getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
  setItem: (k: string, v: string) => {
    memStorage.set(k, String(v));
  },
  removeItem: (k: string) => {
    memStorage.delete(k);
  },
  clear: () => memStorage.clear(),
  key: (i: number) => [...memStorage.keys()][i] ?? null,
  get length() {
    return memStorage.size;
  },
};
let pass = 0;
function ok(name: string, cond: boolean): void {
  if (!cond) {
    console.error(`FAIL ${name}`);
    process.exitCode = 1;
  } else {
    pass += 1;
  }
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ── 1. SceneVoter（SceneVoter.kt:27-73 语义） ──────────────────────────
{
  const v = new SceneVoter<string>();
  ok('voter 未达阈值不输出', v.record('a') === null && v.record('a') === null);
  ok('voter 达阈值输出一次', v.record('a') === 'a');
  ok('voter 稳定值不重复输出', v.record('a') === null);
  ok('voter currentStable', v.currentStable === 'a');
  // 窗口逐出：a×5 后 b×3 → 第三张 b 达多数且异于上次输出
  const v2 = new SceneVoter<string>();
  ['a', 'a', 'a', 'a', 'a', 'b', 'b'].forEach((x) => v2.record(x));
  ok('voter 逐出后新值达多数输出', v2.record('b') === 'b');
  // 平票不稳（threshold=3 严格大于次高）
  const v3 = new SceneVoter<string>();
  const seq = ['a', 'a', 'b', 'b', 'c'];
  ok('voter 平票不稳不输出', seq.every((x) => v3.record(x) === null));
  // reset 清窗
  const v4 = new SceneVoter<string>();
  ['a', 'a'].forEach((x) => v4.record(x));
  v4.reset();
  ok('voter reset 清空 currentStable', v4.currentStable === null);
  ok('voter reset 后重新投票', v4.record('a') === null && v4.record('a') === null && v4.record('a') === 'a');
  // resetWindow（2026-09-18 新局边界专用）：只清窗、保留 lastEmitted
  const v5 = new SceneVoter<string>();
  ['a', 'a', 'a'].forEach((x) => v5.record(x)); // 输出过 a（lastEmitted='a'）
  v5.resetWindow();
  ok('voter resetWindow 保留 currentStable', v5.currentStable === 'a');
  ok('voter resetWindow 后驻留同场景不重复输出',
    v5.record('a') === null && v5.record('a') === null && v5.record('a') === null);
  ok('voter resetWindow 后新场景仍能输出',
    (v5.record('b'), v5.record('b'), v5.record('b')) === 'b');
}

// ── 2. AssistantBattleSession（FloatingBattleSession.kt 五态机） ────────
{
  const s = new AssistantBattleSession();
  ok('session 初始 IDLE', s.phase === 'idle' && !s.inBattle);
  s.onSceneDetected('starter_select');
  ok('starter_select → STARTER_SELECT', s.phase === 'starter_select' && s.inBattle && s.data.startedAt > 0);
  s.updateMyPlayerName('Alice');
  s.onSceneDetected('starter_select');
  ok('STARTER_SELECT 重复不重置', s.phase === 'starter_select' && s.data.myPlayerName === 'Alice');
  s.onSceneDetected('battle_4skills');
  ok('battle_* → BATTLE', s.phase === 'battle');
  s.onSceneDetected('battle_result');
  ok('battle_result → RESULT', s.phase === 'result');
  s.updateEnemyPlayerName('Bob');
  ok('结算名字匹配 我方→win', s.onResultScene('Alice') === 'win');
  ok('结算名字匹配 敌方→loss', s.onResultScene('Bob') === 'loss');
  ok('结算名字不匹配→draw', s.onResultScene('Carol') === 'draw');
  ok('结算名字空→draw', s.onResultScene(null) === 'draw');
  s.recordTurn(['我方使用火花', '敌方使用撞击']);
  s.onTurnBoundary(3);
  ok('onTurnBoundary 镜像', s.data.currentTurn === 3);
  const drafts: AssistantBattleRecordDraft[] = [];
  const s2 = new AssistantBattleSession({ onFinished: (d) => drafts.push(d) });
  s2.onSceneDetected('battle_4skills');
  ok('IDLE 直入 BATTLE（已在局中）', s2.phase === 'battle' && s2.data.startedAt > 0);
  s2.onSceneDetected('starter_select');
  ok('BATTLE 中 starter_select 不打断', s2.phase === 'battle');
  s2.onSceneDetected('battle_result');
  s2.recordBannerEvents([{ raw: 'x', type: 'use_skill' }]);
  s2.recordBannerEvents([{ raw: 'x', type: 'use_skill' }]);
  ok('横幅同 raw 去重', s2.bannerEvents.length === 1);
  s2.updateLineupPets([{ displayName: 'a', petName: 'a' }], []);
  ok('updateLineupPets 清横幅', s2.bannerEvents.length === 0);
  s2.updateMyScore('2');
  s2.updateMyScore('');
  s2.updateMyScore('2');
  ok('分数非空防抖', s2.data.myScore === '2');
  ok('markStarterCalibrated 幂等', s2.markStarterCalibrated() === true && s2.markStarterCalibrated() === false);
  const draft = s2.onResultScene(null) === 'draw' ? s2.finish('draw') : null;
  ok('finish → ENDED + 草稿', s2.phase === 'ended' && draft !== null && draft.result === 'draw' && draft.totalTurns === 0);
  ok('finish 回调注入一次', drafts.length === 1 && drafts[0] === draft);
  ok('finish 幂等', s2.finish('win') === null);
  ok('ENDED 后 battle_* 开新局', (s2.onSceneDetected('battle_4skills'), s2.phase === 'battle' && s2.data.starterCalibrated === false));
  ok('RESULT 仅自 BATTLE（starter_select 不流转）', (() => {
    const x = new AssistantBattleSession();
    x.onSceneDetected('starter_select');
    x.onSceneDetected('battle_result');
    return x.phase === 'starter_select';
  })());
  s.updateEnemyHasRandom(true);
  s.updateMyRandomSlots([{ slot: 2, randomType: 'unknown' }]);
  ok('随机标记/槽位 setter', s.data.enemyHasRandom === true && s.data.myRandomSlots.length === 1);
  s.reset();
  ok('reset 归 IDLE', s.phase === 'idle' && !s.inBattle && s.data.myRandomSlots.length === 0);
}

// ── 3. 档位阶梯（AutoRecordPoller.kt idleAwareInterval） ────────────────
{
  ok('档位 对局内=200ms', nextIntervalMs(0) === SENTINEL_INTERVAL_MS && SENTINEL_INTERVAL_MS === 200);
  ok('档位 对局外=3s', nextIntervalMs(1) === COARSE_INTERVAL_MS && COARSE_INTERVAL_MS === 3000);
  ok('档位 空转超限=8s', nextIntervalMs(MAX_CONSECUTIVE_IDLE + 1) === IDLE_BACKOFF_MS && IDLE_BACKOFF_MS === 8000);
  ok('看门狗 4s', MAX_TICK_MS === 4000);
}

// ── 4. Poller 实时节奏（哨兵档自续 / 停止 / 看门狗自愈） ─────────────────
{
  const p = new AutoRecordPoller();
  let ticks = 0;
  p.onPollTick = () => {
    ticks += 1;
    return 'frame_skipped';
  };
  p.start();
  await sleep(120);
  ok('poller start 立即 tick', ticks >= 1 && p.isPolling);
  await sleep(650);
  const during = ticks;
  ok('poller 哨兵档自续（~200ms/轮）', during >= 3);
  p.stop();
  const stoppedAt = ticks;
  await sleep(500);
  ok('poller stop 停止调度', ticks === stoppedAt && !p.isPolling);

  const w = new AutoRecordPoller();
  let wTicks = 0;
  w.onPollTick = () => {
    wTicks += 1;
    return 'entered'; // 永不复位 → 看门狗 4s 强制自愈
  };
  w.start();
  // 2026-09-16「治卡顿」修正后，看门狗超时按**粗判档**（COARSE_INTERVAL_MS=3000）重排，
  // 给在飞重链留收敛时间（旧行为按哨兵档 200ms 立即重排 → 重链叠加卡顿）。
  // 故等待窗口须为 看门狗 4s + 粗判档 3s（留 0.8s 余量）。
  await sleep(MAX_TICK_MS + COARSE_INTERVAL_MS + 800);
  ok('watchdog 超时自愈再调度', wTicks >= 2);
  w.stop();

  const c = new AutoRecordPoller();
  let cFirst = -1;
  c.onPollTick = () => {
    if (cFirst < 0) cFirst = Date.now();
    return 'capture_unavailable';
  };
  c.start();
  await sleep(100);
  ok('capture_unavailable 首 tick 即回', cFirst > 0);
  c.stop();
}

// ── 4b. E-15 协议真值裁决（批2 语义修正固化，2026-09-22） ─────────────────
// 「协议领先 = 引擎滞后（incomparable，该走批量补齐追平），不是失配证据」——
// 23:42 实机反例：协议 turn=24 vs 引擎 7 被判 mismatch×2 ⇒ 错位降级把引擎关掉。
{
  const proto = (turnHint: number | null, tWallUsec: number | null, status = 'running') => ({
    turnHint,
    tWallUsec,
    status,
  });
  const now = 1_000_000_000_000; // 参考 nowMs
  const fresh = now * 1000; // 同刻 µs
  ok('E-15 容差内（Δ≤1 且新鲜）→ match', judgeProtocolAlignment(proto(5, fresh), 5, now) === 'match');
  ok(
    'E-15 陈旧观测（>8s）→ mismatch（无自证力）',
    judgeProtocolAlignment(proto(5, (now - 9000) * 1000), 5, now) === 'mismatch',
  );
  ok(
    'E-15 协议领先 >1（引擎滞后）→ incomparable（该追不判失配）',
    judgeProtocolAlignment(proto(24, fresh), 7, now) === 'incomparable',
  );
  ok(
    'E-15 引擎反超协议 >1（真失配）→ mismatch',
    judgeProtocolAlignment(proto(3, fresh), 9, now) === 'mismatch',
  );
  ok('E-15 协议缺席 → incomparable', judgeProtocolAlignment(proto(5, fresh, 'idle'), 5, now) === 'incomparable');
  ok('E-15 视觉有证据时协议不覆盖', resolveMisalignEvidence('match', 'mismatch') === 'match');
  ok('E-15 视觉不可比 + 协议 match → match（补位）', resolveMisalignEvidence('incomparable', 'match') === 'match');
  ok('E-15 双不可比 → incomparable（不合成一致）', resolveMisalignEvidence('incomparable', 'incomparable') === 'incomparable');
  const s0 = { streak: 0, recoverStreak: 0, degraded: false };
  const d1 = nextMisalignProbe(s0, 'mismatch');
  const d2 = nextMisalignProbe(d1.state, 'mismatch');
  ok('错位降级：连续失配 2 回合置降级', d2.state.degraded && d2.action === 'degrade');
  const r1 = nextMisalignProbe(d2.state, 'incomparable');
  ok('降级态不可比不复位（无证据不回升）', r1.state.degraded && r1.action === 'none');
  const r2 = nextMisalignProbe(nextMisalignProbe(d2.state, 'match').state, 'match');
  ok('降级态连续一致 2 回合复位（同场可回升）', !r2.state.degraded && r2.action === 'recover');
}

// ── 5. 自动循环集成（脚本场景队列：battle → lineup 干扰 → battle_result 收尾） ──
{
  startAssistantAutoLoop();
  ok('loop 挂载订阅 toggle', getAssistantAutoLoopState().running === false);
  let stateSeen: string | null = null;
  onAssistantAutoLoopState((s) => {
    stateSeen = s.phase;
  });

  // 前 2 次截图失败（CAPTURE_UNAVAILABLE 路径），第 3 次起成功
  let captureAttempts = 0;
  setCaptureBehavior(async () => {
    captureAttempts += 1;
    if (captureAttempts <= 2) throw new Error('backend gone');
    return { path: '/tmp/f.png', title: 't', width: 100, height: 100, data_url: '' };
  });

  // 场景队列：battle×3（稳定→BATTLE）→ lineup×1（干扰帧，不被稳定）→ battle×2 →
  // battle_result×3（稳定→RESULT→settle）；battle 帧走 skipped outcome（无区域）不推进
  feedScene('battle');
  feedScene('battle');
  feedScene('battle');
  feedScene('lineup_selection');
  feedScene('battle');
  feedScene('battle');
  feedScene('battle_result', { winner_player_name: 'Alice' });
  feedScene('battle_result', { winner_player_name: 'Alice' });
  feedScene('battle_result', { winner_player_name: 'Alice' });

  await toggleAssistantAutoLoop();
  ok('loop 启动态', getAssistantAutoLoopState().running === true);
  // 等待 9 帧：3×失败(粗判 3s×2)+battle 稳定(3×200ms)+lineup(3s)+battle×2(200ms)+result 稳定(3×200ms)
  await sleep(11500);

  ok('loop 会话经 BATTLE（IDLE 直入）', stateSeen === 'ended' || getAssistantAutoLoopState().phase === 'ended');
  ok('loop settle 写历史（assistant_sim/draw）', savedRecords.length === 1
    && savedRecords[0].matchType === 'assistant_sim'
    && savedRecords[0].result === 'draw'
    && savedRecords[0].assistantGuided === 1
    && savedRecords[0].source === 'local_sim');
  // 结算即隐藏 / 结算即收尾（2026-09-16 用户拍板，对齐 Android battle_result 收尾）：
  // 不再推 finished 结算视图（Rust push 命令 emit + show 一体会把浮窗重新拉起），改为隐藏浮层。
  ok('loop 结算不再推 finished 结算视图', !pushedBattleStates.some((j) => {
    try {
      return (JSON.parse(j) as { phase?: string }).phase === 'finished';
    } catch {
      return false;
    }
  }));
  ok('loop 结算即隐藏浮窗战斗卡', hiddenBattleOverlays.length >= 1);
  ok('loop settle brief note', briefNotes.some((n) => n.includes('win_assistant_auto_settled')));
  ok('loop 释放抑制（inBattle=false）', getAssistantAutoLoopState().phase === 'ended');
  // 结算即收尾循环：running 随收尾置 false（球由蓝转灰；再点球即开下一局）。
  // 原「手动 toggle 停止」断言由下方 toggle 事件链覆盖，此处不再重复手动 stop。
  ok('loop 结算即收尾（running=false，球转灰）', getAssistantAutoLoopState().running === false);

  // toggle 事件链（Rust 广播 → 前端启停；未运行态下首个 toggle = 开新一局）
  emitToSubscriptions(EV_ASSISTANT_AUTO_TOGGLE, {});
  await sleep(50);
  ok('toggle 事件启动循环', getAssistantAutoLoopState().running === true);
  notifyEnemyRandomIndicator();
  emitToSubscriptions(EV_ASSISTANT_AUTO_TOGGLE, {});
  await sleep(50);
  ok('toggle 事件停止循环', getAssistantAutoLoopState().running === false);
  ok('停止 note', briefNotes.some((n) => n.includes('win_assistant_auto_stopped')));
}

// ── 6. F-84 首发窗口门禁（真实卡 ⇒ 窗口关；边界复位 ⇒ 重开） ──
{
  resetLineupPanelGate();
  ok('F-84：边界复位后首发窗口为开', !isLineupPanelWindowClosed());
  // 经桩桥推一张真实战斗卡（桩与生产同语义：pushBattleState 内部 closeLineupPanelWindow）
  await pushBattleState('{"type":"battle_state"}');
  ok('F-84：真实战斗卡推送 ⇒ 首发窗口关闭', isLineupPanelWindowClosed());
  resetLineupPanelGate();
  ok('F-84：resetLineupPanelGate 与一次性门禁同源复位窗口', !isLineupPanelWindowClosed());
}

// ── 7. F-84 步骤 2：显示会话（闸门 + 纪元自增 ≡ 旧纪元载荷作废） ──
{
  closeDisplaySession('测试·边界');
  const e0 = getDisplayEpoch();
  ok('F-84b：边界关闭后无显示会话（未点球）', !isDisplaySessionOpen());
  openDisplaySession('测试·点球');
  ok('F-84b：点球开启显示会话（唯一入口）', isDisplaySessionOpen());
  ok('F-84b：开启不自增纪元（沿用关时新号，无需开启广播）', getDisplayEpoch() === e0);
  closeDisplaySession('测试·结算');
  ok('F-84b：关闭自增纪元（关一次即作废此前一切载荷）', getDisplayEpoch() === e0 + 1);
  const stamped = JSON.parse(stampDisplayEpoch('{"type":"battle_state"}')) as { displayEpoch?: number };
  ok('F-84b：纪元盖戳写入 displayEpoch', stamped.displayEpoch === getDisplayEpoch());
  ok('F-84b：坏 JSON 原样返回（不伪装成功）', stampDisplayEpoch('not-json') === 'not-json');
}

console.log(`\nsmoke_9a: ${pass} passed${process.exitCode ? '（含 FAIL）' : ''}`);
// F-84 批解堵（2026-10-16，同 window shim 注释）：本套件末节真启停自动循环，会留下模块级定时器
//（协议镜像 tick / poller 档位 / 看门狗）⇒ node 进程不自行退出；按结果码显式退出。
process.exit(process.exitCode ?? 0);
