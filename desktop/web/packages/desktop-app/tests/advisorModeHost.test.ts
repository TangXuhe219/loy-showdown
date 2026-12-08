/**
 * #75：桌面端 AI 军师档位跨窗同步（advisorModeHost）行为单测 + 接线守卫。
 *
 * 运行注：被测模块依赖 `@tauri-apps/api/core|event` 与 `@web/*`——先注册
 * tests/panelReplayHooks.mjs 再动态加载（模板同 panel_self_audit.test.ts）。Tauri 桩可编程：
 * `globalThis.__PANEL_REPLAY_INVOKE(cmd, args)` 充当 Rust 命令；`globalThis.__PANEL_REPLAY_LISTENERS`
 * 里是已注册的事件监听，手动触发 = 模拟 Rust 广播。
 *
 * 背景：主窗与浮窗分属独立的 WebView2 数据目录、不共享 localStorage，档位此前只存
 * localStorage ⇒ 设置页选的档位浮窗看不到（2026-12-08 候选包实测复现）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

type Host = typeof import('../src/lib/advisorModeHost.ts');
type ListenerMap = Map<string, Array<(e: { payload: unknown }) => void>>;
type InvokeImpl = (cmd: string, args: unknown) => Promise<unknown>;

let mod: Host | null = null;
const load = async (): Promise<Host> => {
  if (!mod) {
    await import('./panelReplayHooks.mjs');
    mod = await import('../src/lib/advisorModeHost.ts');
  }
  return mod;
};

const MODE_KEY = 'assistant_advisor_mode';
const LEGACY_KEY = 'assistant_deep_mode';

/** 本窗 localStorage（内存）。 */
let store = new Map<string, string>();
/** 经桩记录到的 Rust 命令调用。 */
let calls: Array<{ cmd: string; args: unknown }> = [];
/** Rust 侧 `assistant_mode.json` 里的档位；null = 没选过。 */
let hostRecord: string | null = null;
/** 模拟无 Tauri / 命令不可用。 */
let invokeFails = false;

function installEnv(init: Record<string, string> = {}): void {
  store = new Map<string, string>(Object.entries(init));
  calls = [];
  hostRecord = null;
  invokeFails = false;
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (k: string): string | null => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string): void => {
        store.set(k, v);
      },
      removeItem: (k: string): void => {
        store.delete(k);
      },
    },
    configurable: true,
    writable: true,
  });
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.__PANEL_REPLAY_LISTENERS = new Map() as ListenerMap;
  globals.__PANEL_REPLAY_INVOKE = (async (cmd: string, args: unknown): Promise<unknown> => {
    if (invokeFails) throw new Error('no tauri');
    calls.push({ cmd, args });
    if (cmd === 'assistant_advisor_mode_get') return hostRecord;
    if (cmd === 'assistant_advisor_mode_set') {
      hostRecord = (args as { mode: string }).mode;
      return hostRecord;
    }
    throw new Error(`unexpected invoke: ${cmd}`);
  }) as InvokeImpl;
}

const setCalls = (): Array<{ mode: string }> =>
  calls
    .filter((c) => c.cmd === 'assistant_advisor_mode_set')
    .map((c) => c.args as { mode: string });

/** 触发已注册的监听（= 模拟 Rust 广播）。 */
function fire(event: string, payload: unknown): void {
  const listeners = (globalThis as unknown as Record<string, unknown>).__PANEL_REPLAY_LISTENERS as ListenerMap;
  for (const handler of listeners.get(event) ?? []) {
    void handler({ payload });
  }
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

// ── 纯判定 ──

test('planAdvisorModeSync：Rust 有记录 ⇒ 以它为准，不重新上传', async () => {
  const { planAdvisorModeSync } = await load();
  for (const role of ['main', 'overlay'] as const) {
    assert.deepEqual(planAdvisorModeSync('deep', 'explain', role), { mirror: 'deep', upload: null });
    assert.deepEqual(planAdvisorModeSync('local', null, role), { mirror: 'local', upload: null });
  }
});

test('planAdvisorModeSync：Rust 没记录 + 主窗有显式选择 ⇒ 替用户上传；没选过 ⇒ 什么都不做', async () => {
  const { planAdvisorModeSync } = await load();
  assert.deepEqual(planAdvisorModeSync(null, 'explain', 'main'), { mirror: null, upload: 'explain' });
  assert.deepEqual(planAdvisorModeSync(null, null, 'main'), { mirror: null, upload: null });
  // 非法值 = 没记录
  assert.deepEqual(planAdvisorModeSync('free', 'local', 'main'), { mirror: null, upload: 'local' });
});

test('planAdvisorModeSync：浮窗从不上传（它那份存储里只有自己的缺省或快捷切换留下的值）', async () => {
  const { planAdvisorModeSync } = await load();
  assert.deepEqual(planAdvisorModeSync(null, 'deep', 'overlay'), { mirror: null, upload: null });
  assert.deepEqual(planAdvisorModeSync('explain', 'deep', 'overlay'), { mirror: 'explain', upload: null });
});

// ── 与 Rust 的对齐（经桩） ──

test('主窗同步：Rust 有记录 ⇒ 镜像到本窗 localStorage，不上传', async () => {
  installEnv({ [MODE_KEY]: 'local' });
  hostRecord = 'deep';
  const { syncAdvisorModeFromHost } = await load();
  await syncAdvisorModeFromHost('main');
  assert.equal(store.get(MODE_KEY), 'deep');
  assert.deepEqual(setCalls(), []);
});

test('主窗同步：Rust 没记录、本窗显式选过 ⇒ 替用户上传（升级后已有选择不丢）', async () => {
  installEnv({ [MODE_KEY]: 'explain', [LEGACY_KEY]: '0' });
  const { syncAdvisorModeFromHost } = await load();
  await syncAdvisorModeFromHost('main');
  assert.deepEqual(setCalls(), [{ mode: 'explain' }]);
  assert.equal(store.get(MODE_KEY), 'explain');
});

test('主窗同步：本窗只剩旧深度开关 ⇒ 按 deep 上传', async () => {
  installEnv({ [LEGACY_KEY]: '1' });
  const { syncAdvisorModeFromHost } = await load();
  await syncAdvisorModeFromHost('main');
  assert.deepEqual(setCalls(), [{ mode: 'deep' }]);
});

test('主窗同步：没选过 ⇒ 不上传，也不把缺省值写成本窗的显式选择', async () => {
  installEnv();
  const { syncAdvisorModeFromHost } = await load();
  await syncAdvisorModeFromHost('main');
  assert.deepEqual(setCalls(), []);
  assert.equal(store.has(MODE_KEY), false);
  assert.equal(store.has(LEGACY_KEY), false);
});

test('浮窗同步：Rust 没记录时不上传（即使本窗存储里有值）', async () => {
  installEnv({ [MODE_KEY]: 'deep' });
  const { syncAdvisorModeFromHost } = await load();
  await syncAdvisorModeFromHost('overlay');
  assert.deepEqual(setCalls(), []);
  assert.equal(store.get(MODE_KEY), 'deep');
});

test('同步：Rust 返回非法值 ⇒ 当作没记录', async () => {
  installEnv({ [MODE_KEY]: 'explain' });
  hostRecord = 'free';
  const { syncAdvisorModeFromHost } = await load();
  await syncAdvisorModeFromHost('main');
  assert.deepEqual(setCalls(), [{ mode: 'explain' }]);
});

test('同步：命令不可用 ⇒ 不抛、保持本窗现状', async () => {
  installEnv({ [MODE_KEY]: 'explain' });
  invokeFails = true;
  const { syncAdvisorModeFromHost } = await load();
  await syncAdvisorModeFromHost('main');
  assert.equal(store.get(MODE_KEY), 'explain');
  assert.deepEqual(setCalls(), []);
});

// ── 写入口与广播 ──

test('writeAdvisorModeSynced：先写本窗 localStorage，再交 Rust 落盘 + 广播', async () => {
  installEnv();
  const { writeAdvisorModeSynced } = await load();
  writeAdvisorModeSynced('deep');
  assert.equal(store.get(MODE_KEY), 'deep');
  assert.equal(store.get(LEGACY_KEY), '1');
  assert.deepEqual(setCalls(), [{ mode: 'deep' }]);
});

test('writeAdvisorModeSynced：命令不可用 ⇒ 本窗仍生效', async () => {
  installEnv();
  invokeFails = true;
  const { writeAdvisorModeSynced } = await load();
  writeAdvisorModeSynced('explain');
  assert.equal(store.get(MODE_KEY), 'explain');
  await tick();
});

test('subscribeAdvisorMode：收到广播 ⇒ 先镜像到本窗 localStorage，再回调；非法载荷忽略；可取消', async () => {
  installEnv({ [MODE_KEY]: 'local' });
  const { subscribeAdvisorMode } = await load();
  const seen: string[] = [];
  const un = subscribeAdvisorMode((m) => seen.push(m));
  await tick();
  fire('loy:assistant:advisor-mode', { mode: 'explain' });
  assert.equal(store.get(MODE_KEY), 'explain');
  assert.deepEqual(seen, ['explain']);
  fire('loy:assistant:advisor-mode', { mode: 'bogus' });
  fire('loy:assistant:advisor-mode', undefined);
  assert.equal(store.get(MODE_KEY), 'explain');
  assert.deepEqual(seen, ['explain']);
  un();
  await tick();
  fire('loy:assistant:advisor-mode', { mode: 'deep' });
  assert.equal(store.get(MODE_KEY), 'explain', '取消后不再镜像');
});

// ── 接线守卫（扫源码，防止哪一处绕开统一入口） ──

const src = (rel: string): string => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

test('接线：设置页与浮窗快捷切换都走 writeAdvisorModeSynced，不再直接写 localStorage 档位', () => {
  const settings = src('pages/SettingsPage.tsx');
  assert.match(settings, /writeAdvisorModeSynced\(m\)/);
  assert.equal(settings.includes('writeAdvisorMode(m)'), false);
  assert.match(settings, /subscribeAdvisorMode\(/);
  assert.match(settings, /syncAdvisorModeFromHost\('main'\)/);
  const section = src('overlay/AdvisorExplainSection.tsx');
  assert.match(section, /writeAdvisorModeSynced\(next\)/);
  assert.equal(section.includes('writeAdvisorMode(next)'), false);
  assert.match(section, /subscribeAdvisorMode\(\(m\) => setMode\(m\)\)/);
});

test('接线：主窗入口与浮窗根都做同步（先订阅后同步）', () => {
  const main = src('main.tsx');
  const mainSubAt = main.indexOf('subscribeAdvisorMode();');
  const mainSyncAt = main.indexOf("syncAdvisorModeFromHost('main')");
  assert.ok(mainSubAt > 0 && mainSyncAt > mainSubAt, '主窗：先订阅、后同步');
  const root = src('overlay/OverlayRoot.tsx');
  const rootSubAt = root.indexOf('subscribeAdvisorMode(');
  const rootSyncAt = root.indexOf("syncAdvisorModeFromHost('overlay')");
  assert.ok(rootSubAt > 0 && rootSyncAt > rootSubAt, '浮窗根：先订阅、后同步');
});

test('契约：事件名 Rust 与前端逐字一致；命令名两侧对应；桥接模块不自己拼存储键', () => {
  const rust = readFileSync(
    new URL('../../../../src-tauri/src/assistant_mode.rs', import.meta.url),
    'utf8',
  );
  assert.ok(rust.includes('"loy:assistant:advisor-mode"'), 'Rust 侧事件名');
  const capture = src('lib/assistantCapture.ts');
  assert.ok(capture.includes("'loy:assistant:advisor-mode'"), '前端事件常量');
  for (const tier of ['"local"', '"explain"', '"deep"']) {
    assert.ok(rust.includes(tier), `Rust 侧合法档位含 ${tier}`);
  }
  const host = src('lib/advisorModeHost.ts');
  // 读经 readExplicitAdvisorMode、写经 writeAdvisorMode：存储键名只在 @web/core/advisorMode 一处
  assert.equal(host.includes('localStorage.'), false);
  for (const cmd of ['assistant_advisor_mode_get', 'assistant_advisor_mode_set']) {
    assert.ok(rust.includes(`fn ${cmd}(`), `Rust 侧命令 ${cmd}`);
    assert.ok(host.includes(`'${cmd}'`), `前端调用 ${cmd}`);
  }
});
