/**
 * 分享链接构造单测（2026-10-17，分享链接漏 /app 前缀缺陷修复）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/share-url.test.ts
 *
 * 覆盖 utils/shareUrl 的 buildShareUrl：
 * - 输出恒为 `{origin}/app/{appPath}`（Web 端 SPA 公开深链）；
 * - origin 优先级：桌面网关桥域名 → Web 当前站点 → SITE_ORIGIN 回退；
 * - 桌面壳页面源（tauri.localhost / tauri://localhost）绝不拼进分享链接。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildShareUrl } from '../src/utils/shareUrl.ts';
import { SITE_ORIGIN, WEB_APP_BASE_PATH } from '../src/config/externalLinks.ts';

/** 在受控 window 垫片下求值（无 window 时传 undefined，模拟纯 Node 环境）。 */
function withWindow<T>(fakeWindow: unknown, fn: () => T): T {
  const winDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
  if (fakeWindow === undefined) {
    delete (globalThis as { window?: unknown }).window;
  } else {
    Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true });
  }
  try {
    return fn();
  } finally {
    if (winDesc) Object.defineProperty(globalThis, 'window', winDesc);
    else delete (globalThis as { window?: unknown }).window;
  }
}

/** Web 形态 window：页面源即站点源，无桌面网关桥。 */
function webWindow(origin: string) {
  return { location: { origin } };
}

/** 桌面壳形态 window：页面源 tauri.localhost，可带网关桥。 */
function desktopWindow(apiBase?: string | (() => string | null)) {
  return {
    location: { origin: 'http://tauri.localhost' },
    ...(apiBase !== undefined ? { __LOY_GATE_API_BASE__: apiBase } : {}),
  };
}

test('纯 Node 环境（无 window）回退 SITE_ORIGIN', () => {
  assert.equal(withWindow(undefined, () => buildShareUrl('articles/x')), `${SITE_ORIGIN}${WEB_APP_BASE_PATH}articles/x`);
});

test('Web 生产：当前站点 origin + /app/ 前缀', () => {
  const url = withWindow(webWindow('https://loyshowdown.com'), () => buildShareUrl('articles/1785102144744080-aac0'));
  assert.equal(url, 'https://loyshowdown.com/app/articles/1785102144744080-aac0');
});

test('Web 非官网域名部署：分享目标为当前站点（自部署语义）', () => {
  const url = withWindow(webWindow('https://gw.example.com'), () => buildShareUrl('builds/1'));
  assert.equal(url, 'https://gw.example.com/app/builds/1');
});

test('桌面壳无桥：tauri.localhost 绝不进分享链接，回退 SITE_ORIGIN', () => {
  const url = withWindow(desktopWindow(), () => buildShareUrl('builds/1'));
  assert.equal(url, `${SITE_ORIGIN}${WEB_APP_BASE_PATH}builds/1`);
});

test('桌面壳 + 网关桥（函数形态）：取网关域名，自定义网关也正确', () => {
  const url = withWindow(desktopWindow(() => 'https://gw.example.com/api'), () => buildShareUrl('articles/x'));
  assert.equal(url, 'https://gw.example.com/app/articles/x');
});

test('桌面壳 + 网关桥（对象形态）：与函数形态等价', () => {
  const bridge = { apiBase: () => 'https://gw.example.com/api' };
  const url = withWindow(desktopWindow(bridge as unknown as () => string | null), () => buildShareUrl('articles/x'));
  assert.equal(url, 'https://gw.example.com/app/articles/x');
});

test('网关桥返回 null / 不可解析：回退 SITE_ORIGIN', () => {
  assert.equal(
    withWindow(desktopWindow(() => null), () => buildShareUrl('articles/x')),
    `${SITE_ORIGIN}${WEB_APP_BASE_PATH}articles/x`,
  );
  assert.equal(
    withWindow(desktopWindow(() => 'not-a-url'), () => buildShareUrl('articles/x')),
    `${SITE_ORIGIN}${WEB_APP_BASE_PATH}articles/x`,
  );
});

test('tauri://localhost（自定义协议源）同样回退 SITE_ORIGIN', () => {
  const url = withWindow({ location: { origin: 'tauri://localhost' } }, () => buildShareUrl('articles/x'));
  assert.equal(url, `${SITE_ORIGIN}${WEB_APP_BASE_PATH}articles/x`);
});

test('appPath 前导斜杠归一（两种写法等价）', () => {
  const a = withWindow(webWindow('https://loyshowdown.com'), () => buildShareUrl('articles/x'));
  const b = withWindow(webWindow('https://loyshowdown.com'), () => buildShareUrl('/articles/x'));
  assert.equal(a, b);
  assert.equal(a, 'https://loyshowdown.com/app/articles/x');
});
