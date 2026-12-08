/**
 * 面板形态广播订阅（ADR-223）：取消先于订阅就绪时，不留重复监听。
 *
 * #75 的独立复核用 advisorModeHost 的订阅实证了这个问题（React StrictMode 的「挂载 → 清理 → 再挂载」
 * 会漏掉一个监听）；面板形态的订阅是同一写法（旧代码被照抄），按 L2-010 一并修、一并测。
 *
 * 运行注：先注册 tests/panelReplayHooks.mjs 再动态加载（模板同 advisorModeHost.test.ts）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

type ListenerMap = Map<string, Array<(e: { payload: unknown }) => void>>;

const EV = 'loy:assistant:panel-form';

test('subscribePanelForm：取消先于订阅就绪 ⇒ 就绪后立即注销（StrictMode「挂载 → 清理 → 再挂载」不留重复监听）', async () => {
  await import('./panelReplayHooks.mjs');
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: (): string | null => null, setItem: (): void => {} },
    configurable: true,
    writable: true,
  });
  const listeners: ListenerMap = new Map();
  (globalThis as unknown as Record<string, unknown>).__PANEL_REPLAY_LISTENERS = listeners;

  const { subscribePanelForm } = await import('../src/lib/assistantPanelForm.ts');
  const seen: string[] = [];
  const first = subscribePanelForm((form) => seen.push(form));
  first(); // 订阅还没就绪就取消
  const second = subscribePanelForm((form) => seen.push(form));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal((listeners.get(EV) ?? []).length, 1);
  for (const handler of [...(listeners.get(EV) ?? [])]) {
    void handler({ payload: { form: 'hud', source: 'test' } });
  }
  assert.deepEqual(seen, ['hud']);
  second();
  assert.equal((listeners.get(EV) ?? []).length, 0);
});
