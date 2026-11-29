/**
 * 客户端入口口径守卫（2026-10-29 重写；ADR-231）。
 *
 * 旧版本（2026-09-25 起）只断言「`clientDownload.ts` 常量 == 门户页 href」——两边
 * 一起停在 v1.0.18 也照样绿，且 APK 正则自 1.0.26 起一直红（被当成「既有账」跳过），
 * 于是 Windows 直链漂移 25 天无人发现。现在的守卫改为**扫 Web 源码 + 门户页**：
 * 任何 `dist.loyshowdown.com/{apks,windows}/**.{apk,exe}` 直链一律判红——下载地址
 * 只能由服务端下发（`/beta/installer`），版本/大小读 `/app/latest`。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/client-download.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { BETA_APPLY_PATH, isMobileClient, resolveDownloadViewState } from '../src/utils/clientDownload.ts';
import { SITE_ORIGIN, WEB_APP_BASE_PATH } from '../src/config/externalLinks.ts';

const WEB_APP_ROOT = fileURLToPath(new URL('..', import.meta.url));
const REPO_ROOT = path.resolve(WEB_APP_ROOT, '..', '..', '..', '..');
const PORTAL_PAGES = ['deploy/website/zh/index.html', 'deploy/website/en/index.html'];
/** 门户页里应出现的内测申请绝对地址（Web 端挂载在 /app/ 前缀下）。 */
const BETA_APPLY_ABSOLUTE_URL = `${SITE_ORIGIN}${WEB_APP_BASE_PATH.replace(/\/$/, '')}${BETA_APPLY_PATH}`;

/** 版本化下载直链（APK / EXE）：只允许出现在服务端下发结果里，不允许写进源码。 */
const VERSIONED_DIST_URL =
  /dist\.loyshowdown\.com\/(?:apks|windows)\/[^\s"'<>)]*\.(?:apk|exe)/i;

/** 递归列出目录下的源码文件。 */
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (/\.(tsx?|jsx?)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/** 在受控的 navigator / window 垫片下求值（内核对 navigator 只读，故用 defineProperty）。 */
function withEnv<T>(env: { ua: string; maxTouchPoints?: number; coarse?: boolean; width?: number }, fn: () => T): T {
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const winDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const fakeNavigator = {
    userAgent: env.ua,
    maxTouchPoints: env.maxTouchPoints ?? 0,
  };
  const fakeWindow = {
    innerWidth: env.width ?? 1280,
    matchMedia: (query: string) => ({ matches: query === '(pointer: coarse)' ? env.coarse === true : false }),
  };
  Object.defineProperty(globalThis, 'navigator', { value: fakeNavigator, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true });
  try {
    return fn();
  } finally {
    if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
    else delete (globalThis as { navigator?: unknown }).navigator;
    if (winDesc) Object.defineProperty(globalThis, 'window', winDesc);
    else delete (globalThis as { window?: unknown }).window;
  }
}

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';

test('桌面 UA 判定为非移动端', () => {
  assert.equal(withEnv({ ua: DESKTOP_UA }, isMobileClient), false);
});

test('Android UA 判定为移动端', () => {
  assert.equal(withEnv({ ua: MOBILE_UA }, isMobileClient), true);
});

test('iPhone UA 判定为移动端', () => {
  const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
  assert.equal(withEnv({ ua }, isMobileClient), true);
});

test('iPadOS 桌面化 UA（Macintosh + 多点触控）判定为移动端', () => {
  const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
  assert.equal(withEnv({ ua, maxTouchPoints: 5 }, isMobileClient), true);
  // 同 UA 但无触点（真 mac）→ 桌面端
  assert.equal(withEnv({ ua, maxTouchPoints: 0 }, isMobileClient), false);
});

test('触摸优先 + 窄视口兜底（UA 无移动端关键词）判定为移动端', () => {
  assert.equal(withEnv({ ua: 'SomeCustomUA/1.0', coarse: true, width: 480 }, isMobileClient), true);
  // 触摸优先但宽视口（桌面触屏）→ 桌面端
  assert.equal(withEnv({ ua: 'SomeCustomUA/1.0', coarse: true, width: 1440 }, isMobileClient), false);
  // 窄视口但非触摸（桌面缩窗）→ 桌面端（不得误判）
  assert.equal(withEnv({ ua: 'SomeCustomUA/1.0', coarse: false, width: 480 }, isMobileClient), false);
});

test('下载区渲染态：服务端 available=false 显示「未提供」而非下载按钮或错误', () => {
  // 运营关闭（Android 下载总闸）→ unavailable（有 url 也必须是未提供态）
  assert.equal(resolveDownloadViewState({ available: false, url: null }), 'unavailable');
  assert.equal(
    resolveDownloadViewState({ available: false, url: 'https://example.com/x.apk' }),
    'unavailable',
  );
  // 正常下发 / 取地址中 / 取地址失败
  assert.equal(resolveDownloadViewState({ available: true, url: 'https://example.com/x.apk' }), 'ready');
  assert.equal(resolveDownloadViewState({ available: true, url: null }), 'loading');
  assert.equal(resolveDownloadViewState(undefined), 'loading');
  assert.equal(resolveDownloadViewState(undefined, '获取下载地址失败，请稍后刷新重试'), 'error');
});

test('Web 源码不得内联任何版本化下载直链（下载地址只能由服务端下发）', () => {
  const offenders = walk(path.join(WEB_APP_ROOT, 'src'))
    .filter((file) => VERSIONED_DIST_URL.test(readFileSync(file, 'utf8')))
    .map((file) => path.relative(REPO_ROOT, file).replace(/\\/g, '/'));
  assert.deepEqual(offenders, [], `以下文件仍写死下载直链：${offenders.join(', ')}`);
});

test('门户页只保留内测申请入口，不再有客户端直链', () => {
  for (const rel of PORTAL_PAGES) {
    const html = readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.ok(
      html.includes(BETA_APPLY_ABSOLUTE_URL),
      `${rel} 缺少内测申请入口 ${BETA_APPLY_ABSOLUTE_URL}`,
    );
    assert.ok(!VERSIONED_DIST_URL.test(html), `${rel} 仍含版本化下载直链（应改为跳内测申请页）`);
  }
});
