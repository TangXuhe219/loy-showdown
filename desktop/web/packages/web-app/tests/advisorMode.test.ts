/**
 * AI 军师档位读取规则单测（用户 2026-12-07 裁定：默认纯小模型；ADR-071 D1）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/advisorMode.test.ts
 *
 * 覆盖：
 * - 没选过档位（键不存在 / 值不是三档之一）⇒ 'local'；
 * - 显式选过 ⇒ 三档原样返回；
 * - 旧键 `assistant_deep_mode`：三档上线前开过深度模式（'1'）⇒ 'deep'；'0' ⇒ 'local'；
 * - 显式选择优先于旧键；
 * - localStorage 抛异常 ⇒ 'local'；
 * - 写入后读回一致，旧键同步双写；
 * - `writeAdvisorMode` 写完广播 `ADVISOR_MODE_WRITTEN_EVENT`（桌面壳各窗的根靠它把写入转交 Rust，#75）；
 * - `mirrorAdvisorMode` 只写存储、不广播（镜像不能再转交回 Rust）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ADVISOR_MODE_WRITTEN_EVENT,
  mirrorAdvisorMode,
  readAdvisorMode,
  readExplicitAdvisorMode,
  writeAdvisorMode,
} from '../src/core/advisorMode.ts';

const MODE_KEY = 'assistant_advisor_mode';
const LEGACY_DEEP_KEY = 'assistant_deep_mode';

type Mode = 'local' | 'explain' | 'deep';

/** 用内存 Map 顶替浏览器的 localStorage；返回这个 Map 供断言落盘值。 */
function installStorage(init: Record<string, string> = {}): Map<string, string> {
  const map = new Map<string, string>(Object.entries(init));
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (k: string): string | null => (map.has(k) ? map.get(k)! : null),
      setItem: (k: string, v: string): void => {
        map.set(k, v);
      },
      removeItem: (k: string): void => {
        map.delete(k);
      },
    },
    configurable: true,
    writable: true,
  });
  return map;
}

test('没选过档位（两个键都没有）⇒ 纯本地', () => {
  installStorage();
  assert.equal(readAdvisorMode(), 'local');
});

test('键存在但值不是三档之一 ⇒ 当作没选过 ⇒ 纯本地', () => {
  installStorage({ [MODE_KEY]: 'bogus', [LEGACY_DEEP_KEY]: '0' });
  assert.equal(readAdvisorMode(), 'local');
});

test('显式选过的三档原样返回', () => {
  const modes: Mode[] = ['local', 'explain', 'deep'];
  for (const m of modes) {
    installStorage({ [MODE_KEY]: m, [LEGACY_DEEP_KEY]: m === 'deep' ? '1' : '0' });
    assert.equal(readAdvisorMode(), m);
  }
});

test('旧键 assistant_deep_mode：开过深度模式 ⇒ deep；没开过 ⇒ 纯本地', () => {
  installStorage({ [LEGACY_DEEP_KEY]: '1' });
  assert.equal(readAdvisorMode(), 'deep');
  installStorage({ [LEGACY_DEEP_KEY]: '0' });
  assert.equal(readAdvisorMode(), 'local');
});

test('显式选择优先于旧键', () => {
  installStorage({ [MODE_KEY]: 'local', [LEGACY_DEEP_KEY]: '1' });
  assert.equal(readAdvisorMode(), 'local');
});

test('localStorage 抛异常 ⇒ 纯本地', () => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (): string | null => {
        throw new Error('SecurityError');
      },
      setItem: (): void => {
        throw new Error('SecurityError');
      },
    },
    configurable: true,
    writable: true,
  });
  assert.equal(readAdvisorMode(), 'local');
});

test('写入后读回一致，旧键同步双写', () => {
  const map = installStorage({ [LEGACY_DEEP_KEY]: '1' });
  const cases: Array<[Mode, string]> = [
    ['local', '0'],
    ['explain', '0'],
    ['deep', '1'],
  ];
  for (const [mode, legacy] of cases) {
    writeAdvisorMode(mode);
    assert.equal(readAdvisorMode(), mode);
    assert.equal(map.get(MODE_KEY), mode);
    assert.equal(map.get(LEGACY_DEEP_KEY), legacy);
  }
});

test('readExplicitAdvisorMode：没选过 / 值非法 ⇒ null（缺省值不算「选过」）', () => {
  installStorage();
  assert.equal(readExplicitAdvisorMode(), null);
  installStorage({ [LEGACY_DEEP_KEY]: '0' });
  assert.equal(readExplicitAdvisorMode(), null);
  installStorage({ [MODE_KEY]: 'bogus', [LEGACY_DEEP_KEY]: '0' });
  assert.equal(readExplicitAdvisorMode(), null);
});

test('readExplicitAdvisorMode：显式选过的三档原样返回，旧深度开关开着算 deep，显式优先', () => {
  const modes: Mode[] = ['local', 'explain', 'deep'];
  for (const m of modes) {
    installStorage({ [MODE_KEY]: m });
    assert.equal(readExplicitAdvisorMode(), m);
  }
  installStorage({ [LEGACY_DEEP_KEY]: '1' });
  assert.equal(readExplicitAdvisorMode(), 'deep');
  installStorage({ [MODE_KEY]: 'local', [LEGACY_DEEP_KEY]: '1' });
  assert.equal(readExplicitAdvisorMode(), 'local');
});

test('readExplicitAdvisorMode：localStorage 抛异常 ⇒ null', () => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (): string | null => {
        throw new Error('SecurityError');
      },
      setItem: (): void => {
        throw new Error('SecurityError');
      },
    },
    configurable: true,
    writable: true,
  });
  assert.equal(readExplicitAdvisorMode(), null);
});

/** 用 EventTarget 顶替 window（Node 自带 EventTarget / CustomEvent）；返回收到的 detail 列表。 */
function installWindow(): unknown[] {
  const target = new EventTarget();
  const seen: unknown[] = [];
  target.addEventListener(ADVISOR_MODE_WRITTEN_EVENT, (e) => {
    seen.push((e as CustomEvent<unknown>).detail);
  });
  Object.defineProperty(globalThis, 'window', { value: target, configurable: true, writable: true });
  return seen;
}

test('writeAdvisorMode 写完广播 ADVISOR_MODE_WRITTEN_EVENT（detail = 档位）——桌面壳各窗的根靠它把写入转交 Rust', () => {
  installStorage({ [LEGACY_DEEP_KEY]: '1' });
  const seen = installWindow();
  writeAdvisorMode('explain');
  assert.deepEqual(seen, ['explain']);
  assert.equal(readAdvisorMode(), 'explain');
});

test('mirrorAdvisorMode 只写存储、不广播（镜像不是用户的直接操作，不能再转交回 Rust，否则会循环）', () => {
  installStorage();
  const seen = installWindow();
  mirrorAdvisorMode('deep');
  assert.equal(readAdvisorMode(), 'deep');
  assert.equal(readExplicitAdvisorMode(), 'deep');
  assert.deepEqual(seen, []);
});

test('没有 window（非浏览器 / 单测）⇒ writeAdvisorMode 只写存储，不抛', () => {
  delete (globalThis as { window?: unknown }).window;
  installStorage();
  assert.doesNotThrow(() => writeAdvisorMode('local'));
  assert.equal(readAdvisorMode(), 'local');
});
