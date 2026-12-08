/**
 * #75：桌面端 AI 军师档位跨窗同步（advisorModeHost）行为单测 + 接线守卫。
 *
 * 运行注：被测模块依赖 `@tauri-apps/api/core|event` 与 `@web/*`——先注册
 * tests/panelReplayHooks.mjs 再动态加载（模板同 panel_self_audit.test.ts）。Tauri 桩可编程：
 * `globalThis.__PANEL_REPLAY_INVOKE(cmd, args)` 充当 Rust 命令；`globalThis.__PANEL_REPLAY_LISTENERS`
 * 里是已注册的事件监听；`globalThis.__PANEL_REPLAY_EMITS` 收集前端发出的事件。桩里 emit 不投递，
 * 由本文件的 pump() 按真实语义投递（Rust 的 set 会广播到全部窗口，前端 emit 也是广播）。
 *
 * 时序模式（握手用例用）：realtime(true) 之后事件发出即投递、不排队；gate(事件名) 给「该事件的监听登记」
 * 挂一道闸，release() 之后才登记——用来构造「对端的监听还没登记完时我已经发过一次」这类交错，
 * 钉住「先挂好监听、再发」这个握手支点（桩默认同步登记，不这样构造的话把它删了测试照样绿）。
 *
 * 两个窗口怎么模拟：主窗与浮窗各有一份 localStorage、一个 window（EventTarget）、一张监听表；桥接模块
 * 按窗口各加载一份实例（import 带 query），操作某个窗口之前先把它的存储 / window / 监听表切到全局——
 * 与真实环境一致：每个窗口只看得见自己的存储。
 *
 * 背景：主窗与浮窗分属独立的 WebView2 数据目录、不共享 localStorage，档位此前只存
 * localStorage ⇒ 设置页选的档位浮窗看不到（2026-12-08 候选包实测复现）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type ListenerMap = Map<string, Array<(e: { payload: unknown }) => void>>;
type Role = 'main' | 'overlay';

const MODE_KEY = 'assistant_advisor_mode';
const LEGACY_KEY = 'assistant_deep_mode';
const EV_MODE = 'loy:assistant:advisor-mode';
const EV_REPORT = 'loy:assistant:advisor-mode-legacy-report';
const EV_REQUEST = 'loy:assistant:advisor-mode-legacy-request';

interface FakeWindow {
  name: string;
  store: Map<string, string>;
  listeners: ListenerMap;
  target: EventTarget;
}

/** 经桩记录到的 Rust 命令调用。 */
let calls: Array<{ cmd: string; args: unknown }> = [];
/** 本用例里 Rust 档位写入被调用的次数（防回传循环的上限，见 resetAll 里的桩）。 */
let setInvokeCount = 0;
/** 本用例里写入调用是否触顶（= 出现了回传循环）。触顶后桩抛的错会被被测代码吞掉，所以另记一个标志，由 settle / pump / 断言取数函数统一判失败。 */
let runaway = false;
const RUNAWAY_MSG = '档位写入调用触顶：出现了「广播 → 镜像 → 转交」一类的回传循环（见 resetAll 里的桩）';
/** Rust 侧 `assistant_mode.json` 里的档位；null = 没选过。 */
let hostRecord: string | null = null;
/** 模拟无 Tauri / 命令不可用。 */
let invokeFails = false;
/** 前端发出、等待投递的事件（Rust 广播 + 前端 emit 共用一条队列）。 */
let emitted: Array<{ event: string; payload: unknown }> = [];
let windows: FakeWindow[] = [];

function makeStorage(store: Map<string, string>): Storage {
  return {
    getItem: (k: string): string | null => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string): void => {
      store.set(k, v);
    },
    removeItem: (k: string): void => {
      store.delete(k);
    },
  } as unknown as Storage;
}

function resetAll(): void {
  calls = [];
  setInvokeCount = 0;
  runaway = false;
  hostRecord = null;
  invokeFails = false;
  emitted = [];
  windows = [];
  active = null;
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.__PANEL_REPLAY_EMITS = emitted;
  globals.__PANEL_REPLAY_EMIT_NOW = undefined;
  globals.__PANEL_REPLAY_LISTEN_GATES = undefined;
  globals.__PANEL_REPLAY_INVOKE = (async (cmd: string, args: unknown): Promise<unknown> => {
    if (invokeFails) throw new Error('no tauri');
    calls.push({ cmd, args });
    if (cmd === 'assistant_advisor_mode_get') return hostRecord;
    if (cmd === 'assistant_advisor_mode_set') {
      setInvokeCount += 1;
      // 时序模式下事件当场投递、不经过 pump 的上限：写入调用一直增加 = 出现了回传循环，在这里掐断，
      // 让用例以「多出来的写入调用」判失败，而不是微任务一直排下去卡死
      if (setInvokeCount > 50) {
        runaway = true;
        throw new Error(`${RUNAWAY_MSG}（已 ${setInvokeCount} 次）`);
      }
      hostRecord = (args as { mode: string }).mode;
      // 与 Rust 一致：落盘之后广播给全部窗口（发起的那个窗也收）
      emitEvent(EV_MODE, { mode: hostRecord });
      return hostRecord;
    }
    throw new Error(`unexpected invoke: ${cmd}`);
  });
}

/** 发出一个事件：时序模式下当场投递，否则进队列等 pump()。 */
function emitEvent(event: string, payload: unknown): void {
  const globals = globalThis as unknown as Record<string, unknown>;
  if (typeof globals.__PANEL_REPLAY_EMIT_NOW === 'function') deliver(event, payload);
  else emitted.push({ event, payload });
}

/** 时序模式开关：开了之后前端 emit（桩）当场投递到各窗已登记的监听。 */
function realtime(on: boolean): void {
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.__PANEL_REPLAY_EMIT_NOW = on ? emitEvent : undefined;
  globals.__PANEL_REPLAY_LISTEN_GATES = on ? {} : undefined;
}

/** 给「某个事件的监听登记」挂一道闸；release() 之后才登记。 */
function gate(event: string): { release: () => void } {
  let release!: () => void;
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  const globals = globalThis as unknown as Record<string, Record<string, () => Promise<void>>>;
  (globals.__PANEL_REPLAY_LISTEN_GATES ??= {})[event] = () => opened;
  return { release };
}

function addWindow(name: string, init: Record<string, string> = {}): FakeWindow {
  const w: FakeWindow = {
    name,
    store: new Map(Object.entries(init)),
    listeners: new Map(),
    target: new EventTarget(),
  };
  windows.push(w);
  return w;
}

/**
 * 「当前是哪个窗口」跟着异步上下文走（AsyncLocalStorage）：某个窗口的桥接安装、它发出的事件被处理、它触发的
 * 命令返回之后的续体，读到的都是它自己的存储——与真实环境一致（每个窗口是独立的 JS 环境），两个窗口的安装
 * 交错进行时也不会串。不在任何窗口上下文里的调用退到最后一次 activate() 的那个窗口。
 */
const context = new AsyncLocalStorage<FakeWindow>();
let active: FakeWindow | null = null;
const current = (): FakeWindow => context.getStore() ?? active!;
const inWindow = <T>(w: FakeWindow, fn: () => T): T => context.run(w, fn);

function installGlobals(): void {
  const globals = globalThis as unknown as Record<string, unknown>;
  Object.defineProperty(globals, 'localStorage', {
    configurable: true,
    get: () => makeStorage(current().store),
  });
  // Node 自带 EventTarget / CustomEvent：拿 EventTarget 顶替 window
  Object.defineProperty(globals, 'window', { configurable: true, get: () => current().target });
  Object.defineProperty(globals, '__PANEL_REPLAY_LISTENERS', {
    configurable: true,
    get: () => current().listeners,
  });
}
installGlobals();

/** 把某个窗口设成「不在窗口上下文里的调用」的缺省窗口（单窗用例用）。 */
function activate(w: FakeWindow): void {
  active = w;
}

/** 等监听注册（桩里是微任务）与桥接里的 await 链跑完。期间出现过回传循环（写入调用触顶）⇒ 直接判失败。 */
const settle = (): Promise<void> =>
  new Promise((resolve, reject) => {
    setTimeout(() => (runaway ? reject(new Error(RUNAWAY_MSG)) : resolve()), 0);
  });

/**
 * 把一个事件按广播语义投递：每个窗口在它自己的上下文里、用它自己的存储 / 监听表收。
 * 没有监听这个事件的窗口不参与。
 */
function deliver(event: string, payload: unknown): void {
  const snapshots = windows
    .map((w) => ({ w, handlers: [...(w.listeners.get(event) ?? [])] }))
    .filter((entry) => entry.handlers.length > 0);
  for (const { w, handlers } of snapshots) {
    inWindow(w, () => {
      for (const handler of handlers) void handler({ payload });
    });
  }
}

/** 推进事件队列，直到没有新事件（每轮先让 await 链跑完）。事件一直冒出来 = 出现了回传循环，直接判失败。 */
async function pump(rounds = 8): Promise<void> {
  let deliveries = 0;
  for (let i = 0; i < rounds; i += 1) {
    await settle();
    while (emitted.length > 0) {
      deliveries += 1;
      assert.ok(deliveries <= 200, `事件投递未收敛（已投递 ${deliveries} 次）：疑似「广播 → 镜像 → 转交」循环`);
      const next = emitted.shift()!;
      deliver(next.event, next.payload);
    }
  }
}

// 取数函数先看有没有出现过回传循环：只断言终态的用例，靠这一步在循环被掐断后照样判失败
const setCalls = (): Array<{ mode: string }> => {
  assert.ok(!runaway, RUNAWAY_MSG);
  return calls
    .filter((c) => c.cmd === 'assistant_advisor_mode_set')
    .map((c) => c.args as { mode: string });
};

const listenerCount = (w: FakeWindow, event: string): number => {
  assert.ok(!runaway, RUNAWAY_MSG);
  return (w.listeners.get(event) ?? []).length;
};

const stateOf = (w: FakeWindow): { mode: string | null; legacy: string | null } => {
  assert.ok(!runaway, RUNAWAY_MSG);
  return { mode: w.store.get(MODE_KEY) ?? null, legacy: w.store.get(LEGACY_KEY) ?? null };
};

async function loadHost(win = 'single'): Promise<typeof import('../src/lib/advisorModeHost.ts')> {
  await import('./panelReplayHooks.mjs');
  return import(`../src/lib/advisorModeHost.ts?win=${win}`);
}

async function loadCore(): Promise<typeof import('@web/core/advisorMode')> {
  await import('./panelReplayHooks.mjs');
  return import('@web/core/advisorMode');
}

type BridgeOptions = typeof import('../src/lib/advisorModeHost.ts').AdvisorModeBridgeOptions;

/**
 * 给窗口装桥接（每个窗口一份模块实例）。浮窗一侧缺省当作主浮窗面板（会报旧选择）；
 * 卡片 HUD / 技能池 / 野怪卡小窗用 `{ reportsLegacyChoice: false }`。
 */
async function installBridge(w: FakeWindow, role: Role, options: BridgeOptions = {}): Promise<void> {
  activate(w);
  const host = await loadHost(w.name);
  await inWindow(w, () => host.installAdvisorModeBridge(role, { reportsLegacyChoice: role === 'overlay', ...options }));
}

/** 在某个窗口里模拟用户切档（走真实的 writeAdvisorMode）。 */
async function userPicks(w: FakeWindow, mode: 'local' | 'explain' | 'deep'): Promise<void> {
  activate(w);
  const core = await loadCore();
  inWindow(w, () => core.writeAdvisorMode(mode));
}

// ── 纯判定 ──

test('planAdvisorModeSync：Rust 有记录 ⇒ 以它为准，不重新上传', async () => {
  const { planAdvisorModeSync } = await loadHost();
  for (const role of ['main', 'overlay'] as const) {
    assert.deepEqual(planAdvisorModeSync('deep', 'explain', role), { mirror: 'deep', upload: null });
    assert.deepEqual(planAdvisorModeSync('local', null, role), { mirror: 'local', upload: null });
  }
});

test('planAdvisorModeSync：Rust 没记录 + 主窗有显式选择 ⇒ 替用户上传；没选过 ⇒ 什么都不做', async () => {
  const { planAdvisorModeSync } = await loadHost();
  assert.deepEqual(planAdvisorModeSync(null, 'explain', 'main'), { mirror: null, upload: 'explain' });
  assert.deepEqual(planAdvisorModeSync(null, null, 'main'), { mirror: null, upload: null });
  // 非法值 = 没记录
  assert.deepEqual(planAdvisorModeSync('free', 'local', 'main'), { mirror: null, upload: 'local' });
});

test('planAdvisorModeSync：浮窗从不上传（它那份存储里可能只有旧版本快捷开关留下的值）', async () => {
  const { planAdvisorModeSync } = await loadHost();
  assert.deepEqual(planAdvisorModeSync(null, 'deep', 'overlay'), { mirror: null, upload: null });
  assert.deepEqual(planAdvisorModeSync('explain', 'deep', 'overlay'), { mirror: 'explain', upload: null });
});

// ── 与 Rust 的对齐（单窗） ──

test('主窗同步：Rust 有记录 ⇒ 镜像到本窗 localStorage，不上传', async () => {
  resetAll();
  const w = addWindow('sync-main-mirror', { [MODE_KEY]: 'local' });
  activate(w);
  hostRecord = 'deep';
  const { syncAdvisorModeFromHost } = await loadHost();
  await syncAdvisorModeFromHost('main');
  assert.deepEqual(stateOf(w), { mode: 'deep', legacy: '1' });
  assert.deepEqual(setCalls(), []);
});

test('主窗同步：Rust 没记录、本窗显式选过 ⇒ 替用户上传（升级后已有选择不丢）', async () => {
  resetAll();
  const w = addWindow('sync-main-upload', { [MODE_KEY]: 'explain', [LEGACY_KEY]: '0' });
  activate(w);
  const { syncAdvisorModeFromHost } = await loadHost();
  await syncAdvisorModeFromHost('main');
  assert.deepEqual(setCalls(), [{ mode: 'explain' }]);
  assert.equal(stateOf(w).mode, 'explain');
});

test('主窗同步：本窗只剩旧深度开关 ⇒ 按 deep 上传', async () => {
  resetAll();
  const w = addWindow('sync-main-legacy', { [LEGACY_KEY]: '1' });
  activate(w);
  const { syncAdvisorModeFromHost } = await loadHost();
  await syncAdvisorModeFromHost('main');
  assert.deepEqual(setCalls(), [{ mode: 'deep' }]);
});

test('主窗同步：没选过 ⇒ 不上传，也不把缺省值写成本窗的显式选择', async () => {
  resetAll();
  const w = addWindow('sync-main-fresh');
  activate(w);
  const { syncAdvisorModeFromHost } = await loadHost();
  await syncAdvisorModeFromHost('main');
  assert.deepEqual(setCalls(), []);
  assert.deepEqual(stateOf(w), { mode: null, legacy: null });
});

test('浮窗同步：Rust 没记录时不上传（即使本窗存储里有值）', async () => {
  resetAll();
  const w = addWindow('sync-overlay', { [MODE_KEY]: 'deep' });
  activate(w);
  const { syncAdvisorModeFromHost } = await loadHost();
  await syncAdvisorModeFromHost('overlay');
  assert.deepEqual(setCalls(), []);
  assert.equal(stateOf(w).mode, 'deep');
});

test('同步：Rust 返回非法值 ⇒ 当作没记录', async () => {
  resetAll();
  const w = addWindow('sync-invalid', { [MODE_KEY]: 'explain' });
  activate(w);
  hostRecord = 'free';
  const { syncAdvisorModeFromHost } = await loadHost();
  await syncAdvisorModeFromHost('main');
  assert.deepEqual(setCalls(), [{ mode: 'explain' }]);
});

test('同步：命令不可用 ⇒ 不抛、保持本窗现状', async () => {
  resetAll();
  const w = addWindow('sync-offline', { [MODE_KEY]: 'explain' });
  activate(w);
  invokeFails = true;
  const { syncAdvisorModeFromHost } = await loadHost();
  await syncAdvisorModeFromHost('main');
  assert.equal(stateOf(w).mode, 'explain');
  assert.deepEqual(setCalls(), []);
});

// ── 写入转交（窗口级：不挑组件） ──

test('桥接装好后：本窗任何地方调 writeAdvisorMode ⇒ 转交 Rust，且只转交一次', async () => {
  resetAll();
  const w = addWindow('fwd-on');
  await installBridge(w, 'main');
  await pump();
  calls = [];
  await userPicks(w, 'deep');
  assert.deepEqual(stateOf(w), { mode: 'deep', legacy: '1' });
  assert.deepEqual(setCalls(), [{ mode: 'deep' }]);
});

test('镜像不回传：Rust 广播到达 ⇒ 只写本窗存储，不再转交 Rust（否则「广播 → 镜像 → 转交」会循环）', async () => {
  resetAll();
  const w = addWindow('fwd-mirror', { [MODE_KEY]: 'local' });
  await installBridge(w, 'overlay');
  await pump();
  calls = [];
  activate(w);
  deliver(EV_MODE, { mode: 'explain' });
  await pump();
  assert.equal(stateOf(w).mode, 'explain');
  assert.deepEqual(setCalls(), [], '镜像不得再触发 set');
});

test('没装桥接（Web 端 / 单测）：writeAdvisorMode 只写本窗存储，不碰 Rust', async () => {
  resetAll();
  const w = addWindow('fwd-off');
  await userPicks(w, 'explain');
  await pump();
  assert.equal(stateOf(w).mode, 'explain');
  assert.deepEqual(setCalls(), []);
});

test('转交只认三档：不是三档的事件载荷忽略', async () => {
  resetAll();
  const w = addWindow('fwd-invalid');
  await installBridge(w, 'main');
  await pump();
  calls = [];
  activate(w);
  w.target.dispatchEvent(new CustomEvent('loy:advisor-mode-written', { detail: 'free' }));
  w.target.dispatchEvent(new CustomEvent('loy:advisor-mode-written', { detail: undefined }));
  await pump();
  assert.deepEqual(setCalls(), []);
});

test('转交：命令不可用 ⇒ 本窗已生效，不产生未处理的拒绝', async () => {
  resetAll();
  const w = addWindow('fwd-offline');
  await installBridge(w, 'main');
  await pump();
  invokeFails = true;
  const unhandled: unknown[] = [];
  const onUnhandled = (err: PromiseRejectionEvent): void => {
    unhandled.push(err);
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    await userPicks(w, 'explain');
    await pump();
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
  assert.equal(stateOf(w).mode, 'explain');
  assert.deepEqual(unhandled, []);
});

test('卸载桥接后不再转交，也不再收广播', async () => {
  resetAll();
  const w = addWindow('fwd-dispose');
  activate(w);
  const host = await loadHost(w.name);
  const dispose = await host.installAdvisorModeBridge('main');
  await pump();
  dispose();
  calls = [];
  await userPicks(w, 'deep');
  deliver(EV_MODE, { mode: 'explain' });
  await pump();
  assert.deepEqual(setCalls(), []);
  assert.equal(stateOf(w).mode, 'deep', '广播不再被镜像（只剩本窗自己写的那次）');
});

// ── 订阅 ──

test('subscribeAdvisorMode：收到广播 ⇒ 先镜像到本窗 localStorage，再回调；非法载荷忽略；可取消', async () => {
  resetAll();
  const w = addWindow('sub-basic', { [MODE_KEY]: 'local' });
  activate(w);
  const { subscribeAdvisorMode } = await loadHost();
  const seen: string[] = [];
  const un = subscribeAdvisorMode((m) => seen.push(m));
  await settle();
  deliver(EV_MODE, { mode: 'explain' });
  assert.equal(stateOf(w).mode, 'explain');
  assert.deepEqual(seen, ['explain']);
  deliver(EV_MODE, { mode: 'bogus' });
  deliver(EV_MODE, undefined);
  assert.equal(stateOf(w).mode, 'explain');
  assert.deepEqual(seen, ['explain']);
  un();
  assert.equal(listenerCount(w, EV_MODE), 0);
});

test('subscribeAdvisorMode：取消先于订阅就绪 ⇒ 就绪后立即注销（StrictMode「挂载 → 清理 → 再挂载」不留重复监听）', async () => {
  resetAll();
  const w = addWindow('sub-race');
  activate(w);
  const { subscribeAdvisorMode } = await loadHost();
  const seen: string[] = [];
  const first = subscribeAdvisorMode((m) => seen.push(m));
  first(); // 订阅还没就绪就取消
  const second = subscribeAdvisorMode((m) => seen.push(m));
  await settle();
  assert.equal(listenerCount(w, EV_MODE), 1);
  deliver(EV_MODE, { mode: 'deep' });
  assert.deepEqual(seen, ['deep']);
  second();
  assert.equal(listenerCount(w, EV_MODE), 0);
});

// ── 主窗裁决浮窗报来的旧选择 ──

test('adoptReportedAdvisorMode：Rust 已有记录 ⇒ 不动（kept）', async () => {
  resetAll();
  const w = addWindow('adopt-kept');
  activate(w);
  hostRecord = 'local';
  const { adoptReportedAdvisorMode } = await loadHost();
  assert.equal(await adoptReportedAdvisorMode('deep'), 'kept');
  assert.deepEqual(setCalls(), []);
});

test('adoptReportedAdvisorMode：Rust 没记录、主窗有显式选择 ⇒ 上传主窗的（设置页里选的优先于浮窗里点的）', async () => {
  resetAll();
  const w = addWindow('adopt-main', { [MODE_KEY]: 'explain' });
  activate(w);
  const { adoptReportedAdvisorMode } = await loadHost();
  assert.equal(await adoptReportedAdvisorMode('deep'), 'main');
  assert.deepEqual(setCalls(), [{ mode: 'explain' }]);
});

test('adoptReportedAdvisorMode：Rust 没记录、主窗也没选过 ⇒ 采用浮窗报上来的', async () => {
  resetAll();
  const w = addWindow('adopt-reported');
  activate(w);
  const { adoptReportedAdvisorMode } = await loadHost();
  assert.equal(await adoptReportedAdvisorMode('deep'), 'reported');
  assert.deepEqual(setCalls(), [{ mode: 'deep' }]);
});

test('adoptReportedAdvisorMode：命令不可用 ⇒ failed，什么都不写', async () => {
  resetAll();
  const w = addWindow('adopt-offline');
  activate(w);
  invokeFails = true;
  const { adoptReportedAdvisorMode } = await loadHost();
  assert.equal(await adoptReportedAdvisorMode('deep'), 'failed');
  assert.deepEqual(setCalls(), []);
});

// ── 两窗端到端（升级路径与启动顺序） ──

test('全新用户：主窗与浮窗都没选过 ⇒ 不落记录；设置页选「讲解」⇒ Rust 落盘并广播，浮窗存储跟上', async () => {
  resetAll();
  const main = addWindow('e2e-fresh-main');
  const overlay = addWindow('e2e-fresh-overlay');
  await installBridge(overlay, 'overlay');
  await installBridge(main, 'main');
  await pump();
  assert.equal(hostRecord, null);
  assert.deepEqual(setCalls(), []);

  await userPicks(main, 'explain');
  await pump();
  assert.equal(hostRecord, 'explain');
  assert.equal(stateOf(main).mode, 'explain');
  assert.equal(stateOf(overlay).mode, 'explain', '浮窗经广播镜像');
});

test('浮窗里的快捷开关 ⇒ 转交 Rust 并广播，主窗存储跟上（设置页选中态的来源）', async () => {
  resetAll();
  const main = addWindow('e2e-toggle-main');
  const overlay = addWindow('e2e-toggle-overlay');
  await installBridge(main, 'main');
  await installBridge(overlay, 'overlay');
  await pump();

  await userPicks(overlay, 'deep');
  await pump();
  assert.equal(hostRecord, 'deep');
  assert.equal(stateOf(main).mode, 'deep');
});

test('旧用户 A：只在设置页选过 ⇒ 升级后首次启动由主窗交上去，浮窗跟上', async () => {
  resetAll();
  const main = addWindow('e2e-a-main', { [MODE_KEY]: 'explain', [LEGACY_KEY]: '0' });
  const overlay = addWindow('e2e-a-overlay');
  await installBridge(overlay, 'overlay');
  await installBridge(main, 'main');
  await pump();
  assert.equal(hostRecord, 'explain');
  assert.equal(stateOf(overlay).mode, 'explain');
});

test('旧用户 B：主窗先启动、浮窗后挂载；只在浮窗点过「深度」⇒ 浮窗挂载时上报，主窗采用，两窗一致', async () => {
  resetAll();
  const main = addWindow('e2e-b-main');
  await installBridge(main, 'main');
  await pump();
  assert.equal(hostRecord, null, '主窗没选过 ⇒ 不落记录');
  const overlay = addWindow('e2e-b-overlay', { [MODE_KEY]: 'deep', [LEGACY_KEY]: '1' });
  await installBridge(overlay, 'overlay');
  await pump();
  assert.equal(hostRecord, 'deep');
  assert.equal(stateOf(main).mode, 'deep', '设置页显示的就是浮窗实际在跑的档位');
  assert.equal(stateOf(overlay).mode, 'deep');
});

test('旧用户 B′：浮窗先启动、主窗后起来（浮窗的主动上报落空）⇒ 主窗起来后问一句，浮窗再报 ⇒ 仍被采用', async () => {
  resetAll();
  const overlay = addWindow('e2e-b2-overlay', { [MODE_KEY]: 'deep' });
  await installBridge(overlay, 'overlay');
  await pump();
  assert.equal(hostRecord, null, '主窗还没起来，上报没人收');
  const main = addWindow('e2e-b2-main');
  await installBridge(main, 'main');
  await pump();
  assert.equal(hostRecord, 'deep');
  assert.equal(stateOf(main).mode, 'deep');
});

test('旧用户 C：设置页选过「讲解」、浮窗点过「深度」（两处不一致）⇒ 设置页的选择优先，浮窗被拉齐', async () => {
  for (const overlayFirst of [false, true]) {
    resetAll();
    const main = addWindow(overlayFirst ? 'e2e-c2-main' : 'e2e-c1-main', { [MODE_KEY]: 'explain' });
    const overlay = addWindow(overlayFirst ? 'e2e-c2-overlay' : 'e2e-c1-overlay', { [MODE_KEY]: 'deep' });
    if (overlayFirst) {
      await installBridge(overlay, 'overlay');
      await installBridge(main, 'main');
    } else {
      await installBridge(main, 'main');
      await installBridge(overlay, 'overlay');
    }
    await pump();
    assert.equal(hostRecord, 'explain');
    assert.equal(stateOf(main).mode, 'explain');
    assert.equal(stateOf(overlay).mode, 'explain', '浮窗的旧选择被设置页的选择取代');
  }
});

test('旧用户 D：浮窗只剩三档上线前的深度开关 ⇒ 按 deep 上报并采用', async () => {
  resetAll();
  const main = addWindow('e2e-d-main');
  const overlay = addWindow('e2e-d-overlay', { [LEGACY_KEY]: '1' });
  await installBridge(overlay, 'overlay');
  await installBridge(main, 'main');
  await pump();
  assert.equal(hostRecord, 'deep');
  assert.equal(stateOf(main).mode, 'deep');
});

test('从没选过的用户：两窗轮流启动都不落记录，缺省规则不被固化', async () => {
  for (const mainFirst of [true, false]) {
    resetAll();
    const main = addWindow(mainFirst ? 'e2e-e1-main' : 'e2e-e2-main');
    const overlay = addWindow(mainFirst ? 'e2e-e1-overlay' : 'e2e-e2-overlay');
    if (mainFirst) {
      await installBridge(main, 'main');
      await installBridge(overlay, 'overlay');
    } else {
      await installBridge(overlay, 'overlay');
      await installBridge(main, 'main');
    }
    await pump();
    assert.equal(hostRecord, null);
    assert.deepEqual(setCalls(), []);
    assert.deepEqual(stateOf(main), { mode: null, legacy: null });
    assert.deepEqual(stateOf(overlay), { mode: null, legacy: null });
  }
});

// ── 握手时序：钉住「先挂好监听、再发」（时序模式：事件发出即投递，监听登记可挂闸） ──

test('握手时序 ①：主窗的「应答」监听还没登记完时浮窗已经上报过一次（落空）⇒ 主窗登记完再问一句，仍能收到', async () => {
  resetAll();
  realtime(true);
  const main = addWindow('hs-main-gated');
  const overlay = addWindow('hs-main-gated-overlay', { [MODE_KEY]: 'deep' });
  const mainGate = gate(EV_REPORT);
  const mainInstalling = installBridge(main, 'main'); // 停在「应答」监听的闸前
  await settle();
  await installBridge(overlay, 'overlay'); // 浮窗装完：主动上报当场发出，主窗的应答监听还没登记 ⇒ 落空
  assert.equal(hostRecord, null);
  mainGate.release();
  await mainInstalling;
  await settle();
  await settle();
  assert.equal(hostRecord, 'deep');
  assert.equal(stateOf(main).mode, 'deep');
});

test('握手时序 ②：主窗开始问的时候浮窗的「询问」监听还没登记（这一问落空）⇒ 浮窗登记完后的主动上报补上', async () => {
  resetAll();
  realtime(true);
  const main = addWindow('hs-overlay-gated-main');
  const overlay = addWindow('hs-overlay-gated-overlay', { [MODE_KEY]: 'deep' });
  const mainGate = gate(EV_REPORT);
  const overlayGate = gate(EV_REQUEST);
  const mainInstalling = installBridge(main, 'main');
  await settle(); // 主窗停在「应答」监听的闸前
  const overlayInstalling = installBridge(overlay, 'overlay');
  await settle(); // 浮窗停在「询问」监听的闸前
  mainGate.release(); // 主窗登记完 ⇒ 发出询问；浮窗的询问监听还没登记 ⇒ 落空
  await mainInstalling;
  assert.equal(hostRecord, null);
  overlayGate.release(); // 浮窗登记完 ⇒ 主动上报
  await overlayInstalling;
  await settle();
  await settle();
  assert.equal(hostRecord, 'deep');
  assert.equal(stateOf(main).mode, 'deep');
});

test('只有主浮窗面板上报旧选择：卡片 HUD / 技能池 / 野怪卡小窗里存的是镜像，不上报、也不采用', async () => {
  resetAll();
  realtime(true);
  const main = addWindow('reporter-main');
  await installBridge(main, 'main');
  const sidePanel = addWindow('reporter-side', { [MODE_KEY]: 'deep' });
  await installBridge(sidePanel, 'overlay', { reportsLegacyChoice: false });
  await settle();
  assert.equal(hostRecord, null, '非主面板的存量值不该被采用');
  assert.equal(stateOf(sidePanel).mode, 'deep', '它自己的存储原样保留，等 Rust 有记录时再镜像');

  const mainPanel = addWindow('reporter-panel', { [MODE_KEY]: 'explain' });
  await installBridge(mainPanel, 'overlay');
  await settle();
  await settle();
  assert.equal(hostRecord, 'explain');
  assert.equal(stateOf(main).mode, 'explain');
});

// ── 接线与收口（扫源码） ──

const SRC_DIR = fileURLToPath(new URL('../src/', import.meta.url));
const WEB_SRC_DIR = fileURLToPath(new URL('../../web-app/src/', import.meta.url));
const read = (rel: string): string => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

function listSourceFiles(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|tsx)$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

const toRel = (root: string, file: string): string =>
  path.relative(path.resolve(root, '..', '..'), file).split(path.sep).join('/');

test('接线：主窗入口与浮窗根各装一次桥接（窗口级：不挑组件）', () => {
  const main = read('main.tsx');
  assert.match(main, /installAdvisorModeBridge\('main'\)/);
  // 必须在持久化初始化之前就装好：转交写入全靠它，晚装一会儿 = 那段时间里的切档进不了 Rust，
  // 之后还会被「以 Rust 为准」改回去
  const bridgeAt = main.indexOf("installAdvisorModeBridge('main')");
  const persistenceAt = main.indexOf('void Promise.all([initTeamPersistence()');
  assert.ok(bridgeAt > 0 && persistenceAt > bridgeAt, '主窗桥接在模块顶层、早于持久化初始化');
  assert.equal(main.includes('subscribeAdvisorMode('), false, '主窗入口不再单独订阅（桥接里已含）');
  const root = read('overlay/OverlayRoot.tsx');
  assert.match(root, /installAdvisorModeBridge\('overlay'/);
  // 旧选择只有主浮窗面板上报：卡片 HUD / 技能池 / 野怪卡小窗被排除在外
  assert.match(
    root,
    /const reportsLegacyChoice = panel !== 'hud' && panel !== 'skillpool' && panel !== 'wildcard';/,
  );
  assert.equal(root.includes('syncAdvisorModeFromHost('), false, '浮窗根不再单独同步（桥接里已含）');
});

test('接线：设置页与浮窗讲解块照常调 writeAdvisorMode（窗口根已转交 Rust），选中态订阅广播', () => {
  const settings = read('pages/SettingsPage.tsx');
  assert.match(settings, /writeAdvisorMode\(m\)/);
  assert.match(settings, /subscribeAdvisorMode\(/);
  assert.match(settings, /syncAdvisorModeFromHost\('main'\)/);
  const section = read('overlay/AdvisorExplainSection.tsx');
  assert.match(section, /writeAdvisorMode\(next\)/);
  assert.match(section, /subscribeAdvisorMode\(\(m\) => setMode\(m\)\)/);
});

test('收口：Rust 档位命令只在 advisorModeHost.ts 里调用；桌面端没有第二套「同步写入口」', () => {
  const offenders = listSourceFiles(SRC_DIR).filter(
    (file) =>
      /['"]assistant_advisor_mode_(get|set)['"]/.test(readFileSync(file, 'utf8')) &&
      !file.endsWith(path.join('lib', 'advisorModeHost.ts')),
  );
  assert.deepEqual(offenders, []);
  const host = read('lib/advisorModeHost.ts');
  assert.equal(host.includes('writeAdvisorModeSynced'), false, '逐组件改写入口的做法已撤回');
});

test('收口：任何地方都不得绕过 advisorMode.ts 直接写档位键（否则窗口根转交不到）', () => {
  const directWrite = /setItem\(\s*['"`]assistant_advisor_mode/;
  const offenders = [...listSourceFiles(SRC_DIR), ...listSourceFiles(WEB_SRC_DIR)].filter((file) =>
    directWrite.test(readFileSync(file, 'utf8')),
  );
  assert.deepEqual(offenders, []);
});

test('写点清单（只是让改动在评审里可见；新增写点是允许的，窗口根会自动转交 Rust）', () => {
  const writers = [...listSourceFiles(SRC_DIR), ...listSourceFiles(WEB_SRC_DIR)]
    .filter((file) => /(?<![\w$])writeAdvisorMode\(/.test(readFileSync(file, 'utf8')))
    .map((file) => toRel(file.startsWith(WEB_SRC_DIR) ? WEB_SRC_DIR : SRC_DIR, file))
    .sort();
  assert.deepEqual(writers, [
    'desktop-app/src/overlay/AdvisorExplainSection.tsx',
    'desktop-app/src/pages/SettingsPage.tsx',
    'web-app/src/components/battle/LlmAdvisorSection.tsx',
    'web-app/src/core/advisorMode.ts',
    'web-app/src/pages/SettingsPage.tsx',
  ]);
});

test('契约：广播事件名 Rust 与前端逐字一致；迁移握手的两个事件名互不相同', () => {
  const rust = readFileSync(
    new URL('../../../../src-tauri/src/assistant_mode.rs', import.meta.url),
    'utf8',
  );
  assert.ok(rust.includes('"loy:assistant:advisor-mode"'), 'Rust 侧广播事件名');
  const capture = read('lib/assistantCapture.ts');
  for (const name of [EV_MODE, EV_REPORT, EV_REQUEST]) {
    assert.ok(capture.includes(`'${name}'`), `前端事件常量 ${name}`);
    assert.equal(capture.split(`'${name}'`).length - 1, 1, `${name} 只定义一次`);
  }
  assert.notEqual(EV_REPORT, EV_MODE);
  assert.notEqual(EV_REQUEST, EV_MODE);
  assert.notEqual(EV_REPORT, EV_REQUEST);
  for (const tier of ['"local"', '"explain"', '"deep"']) {
    assert.ok(rust.includes(tier), `Rust 侧合法档位含 ${tier}`);
  }
  for (const cmd of ['assistant_advisor_mode_get', 'assistant_advisor_mode_set']) {
    assert.ok(rust.includes(`fn ${cmd}(`), `Rust 侧命令 ${cmd}`);
  }
});

test('收口（Rust）：四个写入口的读-合并-写都在持久化锁内（锁外读会吞掉别的窗口刚写的键）', () => {
  const rust = readFileSync(
    new URL('../../../../src-tauri/src/assistant_mode.rs', import.meta.url),
    'utf8',
  );
  const bodies = [
    'fn write_bool_key(',
    'fn write_panel_form(',
    'fn write_overlay_font_scale(',
    'fn write_advisor_mode(',
  ];
  for (const signature of bodies) {
    const start = rust.indexOf(signature);
    assert.ok(start > 0, `${signature} 存在`);
    const lockAt = rust.indexOf('PERSISTENCE_LOCK', start);
    const readAt = rust.indexOf('read_mode_json(app)', start);
    const writeAt = rust.indexOf('atomic_write(&path', start);
    assert.ok(lockAt > start && readAt > lockAt && writeAt > readAt, `${signature}：锁 → 读 → 写`);
  }
});
