/**
 * i18n 插值语法回归（2026-11-09 用户报障「数据范围 {since} ~ {until} …」原样上屏）。
 *
 * 根因：i18next 默认插值前后缀是 `{{ }}`，而 `data_hub_provenance_*` 等键照 Flutter 习惯写成
 * 单花括号 `{name}` ⇒ 占位符不被替换，用户直接看到模板原文。
 *
 * 本测试锁两类事实：
 * 1. 任何语言包都不含单花括号占位符（同类缺陷一次扫干净，不靠人眼）；
 * 2. 两个语言包键集合完全一致（缺键会静默回落中文，属同一类「看起来对但没生效」）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/i18n-interpolation.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import i18next from 'i18next';

const HERE = dirname(fileURLToPath(import.meta.url));
const LOCALES = resolve(HERE, '../src/i18n/locales');

function load(locale: string): Record<string, string> {
  return JSON.parse(readFileSync(resolve(LOCALES, `${locale}.json`), 'utf8'));
}

/** 单花括号占位符（排除 i18next 合法的 `{{name}}`）。 */
const SINGLE_BRACE = /(?<!\{)\{[a-zA-Z_][a-zA-Z0-9_]*\}(?!\})/;

test('语言包不含单花括号占位符（i18next 只认 {{ }}）', () => {
  for (const locale of ['zh-CN', 'en-US']) {
    const dict = load(locale);
    const offenders = Object.entries(dict)
      .filter(([, value]) => typeof value === 'string' && SINGLE_BRACE.test(value))
      .map(([key]) => key);
    assert.deepEqual(offenders, [], `${locale} 存在单花括号占位符：${offenders.join(', ')}`);
  }
});

test('数据范围信息条键使用双花括号插值', () => {
  for (const locale of ['zh-CN', 'en-US']) {
    const dict = load(locale);
    for (const key of ['data_hub_provenance_range', 'data_hub_provenance_games_only']) {
      const value = dict[key];
      assert.ok(value, `${locale} 缺键 ${key}`);
      for (const name of ['games', 'users']) {
        assert.ok(value.includes(`{{${name}}}`), `${locale}.${key} 缺 {{${name}}}`);
      }
    }
  }
});

test('两个语言包键集合一致', () => {
  const zh = Object.keys(load('zh-CN')).sort();
  const en = Object.keys(load('en-US')).sort();
  assert.deepEqual(zh, en);
});

test('信息条经 i18next 真实插值后无残留占位符', async () => {
  const instance = i18next.createInstance();
  await instance.init({
    lng: 'zh-CN',
    fallbackLng: 'zh-CN',
    resources: { 'zh-CN': { translation: load('zh-CN') } },
    interpolation: { escapeValue: false },
    initImmediate: false,
  });
  const text = instance.t('data_hub_provenance_range', {
    since: '2026-11-05',
    until: '2026-11-08',
    games: 63,
    users: 10,
  });
  assert.ok(!text.includes('{'), `插值后仍含花括号：${text}`);
  assert.ok(text.includes('2026-11-05') && text.includes('63') && text.includes('10'), text);
  const gamesOnly = instance.t('data_hub_provenance_games_only', { games: 63, users: 10 });
  assert.ok(!gamesOnly.includes('{'), `插值后仍含花括号：${gamesOnly}`);
});

/**
 * 2026-11-20 用户实机截图「更新到 v{{version}}」：**调用方没传插值参数**。
 *
 * 旧 UpdateBanner 的确认框标题写成 `t('win_update_confirm_title')`，而词条是
 * `更新到 v{{version}}` ⇒ i18next 原样输出占位符。语言包本身合法（上一条单花括号检查抓不到），
 * 断点在调用处。本测试扫源码里**单参数字面量**调用 `t('key')`，若该键的词条含 `{{…}}` 即判错。
 *
 * 口径（防误报）：只认 `t('literal')` 且参数列表紧跟右括号的形态；带第二参数（哪怕多行）、
 * 变量键、`t(\`…\`)` 一律跳过——它们不在本缺陷类里。
 */
test('t() 调用不得漏传插值参数（词条含 {{…}} 却只传键名）', () => {
  const REPO_ROOT = resolve(HERE, '../../../../..');
  const SRC_DIRS = [
    resolve(REPO_ROOT, 'desktop/web/packages/web-app/src'),
    resolve(REPO_ROOT, 'desktop/web/packages/desktop-app/src'),
  ];
  const dicts = {
    zh: load('zh-CN'),
    en: load('en-US'),
  } as const;
  /** 单参数字面量调用：t('key') —— 右括号前没有逗号/参数。 */
  const SINGLE_ARG_CALL = /\bt\(\s*'([A-Za-z0-9_.:-]+)'\s*\)/g;

  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'dist') continue;
      const full = resolve(dir, name);
      if (statSync(full).isDirectory()) out.push(...walk(full));
      else if (name.endsWith('.ts') || name.endsWith('.tsx')) out.push(full);
    }
    return out;
  };

  const offenders: string[] = [];
  for (const dir of SRC_DIRS) {
    for (const file of walk(dir)) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(SINGLE_ARG_CALL)) {
        const key = m[1];
        const zh = dicts.zh[key];
        const en = dicts.en[key];
        const valued = [zh, en].filter((v): v is string => typeof v === 'string');
        if (valued.some((v) => v.includes('{{'))) {
          const line = text.slice(0, m.index ?? 0).split('\n').length;
          offenders.push(`${file.replace(REPO_ROOT + '/', '')}:${line} t('${key}')`);
        }
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `以下调用漏传插值参数（会原样显示 {{…}}）：\n${offenders.join('\n')}`,
  );
});
