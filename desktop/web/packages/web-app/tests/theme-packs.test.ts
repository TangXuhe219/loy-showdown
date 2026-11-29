/**
 * 主题引擎契约测试（ADR-274 P0）
 *
 * 覆盖：内置包合规、基底等价性、稀疏回落、倍率 clamp、用户覆盖、非法输入拒绝、
 *       对比度门槛、变量层安全性、解析确定性、schema 一致性。
 *
 * ✅ 符合 L2-004（核心逻辑脱离平台单测）、ADR-274 §9 P0 验收（单测 ≥ 25 例）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { builtinThemes } from '../../shared-ui/src/theme/builtinThemes.generated.ts';
import { resolveTheme } from '../../shared-ui/src/theme/resolveTheme.ts';
import { validateTheme, parseThemePack } from '../../shared-ui/src/theme/validateTheme.ts';
import { resolvedToCss } from '../../shared-ui/src/theme/applyThemeVars.ts';
import { themeBase, tokensVersion } from '../../shared-ui/src/theme/tokens.generated.ts';
import {
  importThemePack,
  isUserPack,
  serializeThemePack,
  themeFileName,
  toUserCopy,
  withOverrides,
} from '../../shared-ui/src/theme/themePackIO.ts';
import type { ThemePack } from '../../shared-ui/src/theme/themeTypes.ts';

const packById = (id: string): ThemePack => {
  const found = builtinThemes.find((p) => p.id === id);
  assert.ok(found, `内置主题缺失：${id}`);
  return found as ThemePack;
};

const minimalPack = (over: Partial<ThemePack> = {}): ThemePack => ({
  schemaVersion: 1,
  id: 'user.test',
  name: { 'zh-CN': '测试' },
  version: '1.0.0',
  modes: { light: {}, dark: {} },
  ...over,
});

test('内置主题 4 套且 id 唯一', () => {
  assert.equal(builtinThemes.length, 4);
  const ids = builtinThemes.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^builtin\./);
});

test('内置主题全部通过校验（结构 + 值 + 对比度）', () => {
  for (const pack of builtinThemes) {
    const d = validateTheme(pack);
    assert.deepEqual(d.errors, [], `${pack.id} 校验失败：${d.errors.join('；')}`);
  }
});

test('mist 与基底逐键一致（升级零视觉变化）', () => {
  for (const mode of ['light', 'dark'] as const) {
    const r = resolveTheme(packById('builtin.mist'), mode);
    assert.deepEqual(r.colors, themeBase.colors[mode]);
    assert.deepEqual(r.shadows, themeBase.shadows[mode]);
  }
});

test('稀疏覆盖：只写 light.primary 时 dark 完全回落基底', () => {
  const pack = minimalPack({ modes: { light: { colors: { primary: '#112233' } } } });
  const light = resolveTheme(pack, 'light');
  const dark = resolveTheme(pack, 'dark');
  assert.equal(light.colors.primary, '#112233');
  assert.deepEqual(dark.colors, themeBase.colors.dark);
});

test('未声明的整段回落（dark 缺省 → 用基底暗色）', () => {
  const pack = minimalPack({ modes: { light: { colors: { background: '#FFFFFF' } } } });
  const dark = resolveTheme(pack, 'dark');
  assert.equal(dark.colors.background, themeBase.colors.dark.background);
});

test('圆角倍率按各包声明值生效（不写死具体倍率，允许调性调整）', () => {
  for (const id of ['builtin.paper', 'builtin.ember', 'builtin.midnight']) {
    const pack = packById(id);
    const scale = pack.visual?.radiusScale ?? 1;
    assert.equal(
      resolveTheme(pack, 'light').radius.card,
      Math.min(40, Math.round(themeBase.radius.card * scale)), // 40 = RADIUS_MAX_PX 上限
      `${id} 圆角未按 visual.radiusScale 生效`,
    );
  }
});

test('圆角 full 档不参与缩放（9999 语义不可被压扁）', () => {
  const r = resolveTheme(packById('builtin.ember'), 'light', { radiusScale: 1.5 });
  assert.equal(r.radius.full, themeBase.radius.full);
});

test('圆角倍率越界被 clamp（0.1 → 0.5，9 → 1.5）', () => {
  const low = resolveTheme(packById('builtin.mist'), 'light', { radiusScale: 0.1 });
  const high = resolveTheme(packById('builtin.mist'), 'light', { radiusScale: 9 });
  assert.equal(low.radius.card, Math.round(themeBase.radius.card * 0.5));
  // card 28 × 1.5 = 42，被 RADIUS_MAX_PX(40) 截断——上限优先于倍率
  assert.equal(high.radius.card, 40);
});

test('动效倍率 0 = 关闭动效（全部时长归零）', () => {
  const r = resolveTheme(packById('builtin.mist'), 'light', { motionScale: 0 });
  for (const v of Object.values(r.durations)) assert.equal(v, 0);
});

test('用户 accent 覆盖生效；非法 accent 被忽略并记 warning', () => {
  const ok = resolveTheme(packById('builtin.mist'), 'light', { accent: '#123456' });
  assert.equal(ok.colors.accent, '#123456');
  const bad = resolveTheme(packById('builtin.mist'), 'light', { accent: 'red;background:url(x)' });
  assert.equal(bad.colors.accent, themeBase.colors.light.accent);
  assert.ok(bad.diagnostics.warnings.some((w) => w.includes('accent')));
});

test('字体族只接受枚举档，未知档回落 harmony', () => {
  const r = resolveTheme(packById('builtin.mist'), 'light', {
    fontFamily: 'comic' as unknown as 'serif',
  });
  assert.match(r.fontFamily, /HarmonyOS Sans/);
  assert.ok(r.diagnostics.errors.length > 0);
});

test('未知颜色键不生效（记 warning，不写脏变量）', () => {
  const pack = minimalPack({ modes: { light: { colors: { notAToken: '#FFFFFF' } } } });
  const r = resolveTheme(pack, 'light');
  assert.equal(r.vars['--loy-notatoken'], undefined);
  assert.ok(r.diagnostics.warnings.some((w) => w.includes('notAToken')));
});

test('validateTheme：未知顶层字段（css/js）直接拒绝', () => {
  for (const bad of [{ css: 'body{color:red}' }, { js: 'alert(1)' }, { script: '<script>' }]) {
    const d = validateTheme({ ...minimalPack(), ...bad });
    assert.equal(d.ok, false);
    assert.ok(d.errors.some((e) => e.includes('未知字段')));
  }
});

test('validateTheme：schemaVersion / id / version / name 必填且格式正确', () => {
  assert.equal(validateTheme({ ...minimalPack(), schemaVersion: 2 }).ok, false);
  assert.equal(validateTheme({ ...minimalPack(), id: 'Mist' }).ok, false);
  assert.equal(validateTheme({ ...minimalPack(), id: 'evil.mist' }).ok, false);
  assert.equal(validateTheme({ ...minimalPack(), version: '1.0' }).ok, false);
  assert.equal(validateTheme({ ...minimalPack(), name: {} }).ok, false);
});

test('validateTheme：颜色值注入被拒（分号/url/expression）', () => {
  for (const value of [
    '#FFFFFF;background:url(http://x)',
    'url(https://evil/p.png)',
    'expression(alert(1))',
    '#GGGGGG',
  ]) {
    const d = validateTheme(minimalPack({ modes: { light: { colors: { primary: value } } } }));
    assert.equal(d.ok, false, `应拒绝：${value}`);
  }
});

test('validateTheme：低对比正文被拒（浅灰文字 + 白底）', () => {
  const d = validateTheme(
    minimalPack({ modes: { light: { colors: { textPrimary: '#EEEEEE', background: '#FFFFFF' } } } }),
  );
  assert.equal(d.ok, false);
  assert.ok(d.errors.some((e) => e.includes('对比度')));
});

test('validateTheme：minTokensVersion 高于当前 → 拒绝', () => {
  const d = validateTheme({ ...minimalPack(), minTokensVersion: '99.0.0' });
  assert.equal(d.ok, false);
  assert.ok(d.errors.some((e) => e.includes('minTokensVersion')));
});

test('validateTheme：preview 必须是内联图（远程 URL 拒绝）', () => {
  assert.equal(
    validateTheme({ ...minimalPack(), meta: { preview: 'https://evil/x.png' } }).ok,
    false,
  );
  assert.equal(
    validateTheme({ ...minimalPack(), meta: { preview: 'data:image/png;base64,AAAA' } }).ok,
    true,
    '合法内联 data URL 应通过',
  );
  assert.equal(
    validateTheme({ ...minimalPack(), meta: { preview: 'data:image/svg+xml;base64,AAAA' } }).ok,
    false,
    '只允许 webp/png（svg 可携带脚本）',
  );
});

test('validateTheme：倍率越界只记 warning，不阻断', () => {
  const d = validateTheme({ ...minimalPack(), visual: { radiusScale: 9 } });
  assert.equal(d.ok, true);
  assert.ok(d.warnings.some((w) => w.includes('radiusScale')));
});

test('parseThemePack：坏 JSON 返回 null + 错误', () => {
  const r = parseThemePack('{oops');
  assert.equal(r.pack, null);
  assert.equal(r.diagnostics.ok, false);
});

test('parseThemePack：合法包通过', () => {
  const r = parseThemePack(JSON.stringify(minimalPack()));
  assert.ok(r.pack);
  assert.equal(r.diagnostics.ok, true);
});

test('变量层安全：resolvedToCss 不含注入字符且键名合法', () => {
  const r = resolveTheme(packById('builtin.midnight'), 'dark');
  const css = resolvedToCss(r);
  assert.ok(css.startsWith(':root{'));
  assert.ok(!/[<>]/.test(css));
  for (const key of Object.keys(r.vars)) assert.match(key, /^--loy-[a-z0-9-]+$/);
});

test('变量层完整性：颜色 / 阴影 / 圆角 / 动效 / 字体均落到变量', () => {
  const r = resolveTheme(packById('builtin.midnight'), 'dark');
  assert.ok(r.vars['--loy-primary']);
  assert.ok(r.vars['--loy-shadow-card']);
  assert.ok(r.vars['--loy-radius-card']?.endsWith('px'));
  assert.ok(r.vars['--loy-dur-normal']?.endsWith('ms'));
  assert.ok(r.vars['--loy-font-family']);
});

test('解析确定性：同输入两次结果完全一致', () => {
  const a = resolveTheme(packById('builtin.ember'), 'dark', { radiusScale: 1.1 });
  const b = resolveTheme(packById('builtin.ember'), 'dark', { radiusScale: 1.1 });
  assert.deepEqual(a, b);
});

test('theme.schema.json 覆盖所有内置包字段（文档与实现不漂移）', () => {
  const schemaPath = path.resolve(import.meta.dirname, '../../../../../packages/design-tokens/theme.schema.json');
  const schema = JSON.parse(readFileSync(schemaPath, 'utf-8')) as {
    properties: Record<string, unknown>;
  };
  for (const pack of builtinThemes) {
    for (const key of Object.keys(pack)) {
      assert.ok(key in schema.properties, `schema 缺字段定义：${key}`);
    }
  }
});

test('令牌版本已进入解析产物（主题包可按版本守卫）', () => {
  assert.match(tokensVersion, /^\d+\.\d+(\.\d+)?$/);
});

// ── P3：导入 / 导出 / 另存为（ADR-274 §5.4）──────────────────────────────

test('序列化 → 导入 往返保持同一包（id / 版本 / 颜色不变）', () => {
  const pack = minimalPack({
    id: 'user.roundtrip',
    version: '1.2.3',
    modes: { light: { colors: { primary: '#123456' } } },
  });
  const back = importThemePack(serializeThemePack(pack));
  assert.ok(back.pack);
  assert.equal(back.pack?.id, 'user.roundtrip');
  assert.equal(back.pack?.version, '1.2.3');
  assert.equal(back.pack?.modes.light?.colors?.primary, '#123456');
});

test('导入拒绝内置命名空间（builtin.* 只能随包发布）', () => {
  const r = importThemePack(serializeThemePack(minimalPack({ id: 'builtin.evil' })));
  assert.equal(r.pack, null);
  assert.ok(r.diagnostics.errors.some((e) => e.includes('user.*')));
});

test('导入拒绝坏 JSON / 低对比 / 注入值', () => {
  assert.equal(importThemePack('{oops').pack, null);
  const lowContrast = minimalPack({ id: 'user.low', modes: { light: { colors: { textPrimary: '#EEEEEE', background: '#FFFFFF' } } } });
  assert.equal(importThemePack(serializeThemePack(lowContrast)).pack, null);
  const injected = minimalPack({ id: 'user.inj', modes: { light: { colors: { primary: '#fff;background:url(x)' } } } });
  assert.equal(importThemePack(serializeThemePack(injected)).pack, null);
});

test('另存为副本：id 强制 user.*，名称加副本标记，版本重置', () => {
  const copy = toUserCopy(packById('builtin.midnight'), { radiusScale: 1.25 });
  assert.ok(isUserPack(copy));
  assert.ok(copy.id.startsWith('user.'));
  assert.match(copy.name['zh-CN'] ?? '', /副本/);
  assert.equal(copy.version, '1.0.0');
  assert.equal(copy.visual?.radiusScale, 1.25);
});

test('导出合并覆盖：accent 写入两种模式，visual 三档写入', () => {
  const merged = withOverrides(packById('builtin.paper'), {
    accent: '#123456',
    radiusScale: 1.1,
    motionScale: 0,
    fontFamily: 'serif',
  });
  assert.equal(merged.modes.light?.colors?.accent, '#123456');
  assert.equal(merged.modes.dark?.colors?.accent, '#123456');
  assert.equal(merged.visual?.radiusScale, 1.1);
  assert.equal(merged.visual?.motionScale, 0);
  assert.equal(merged.visual?.fontFamily, 'serif');
});

test('导出文件名只含安全字符且以 .loytheme 结尾', () => {
  const name = themeFileName(minimalPack({ id: 'user.my-theme', version: '2.0.0' }));
  assert.match(name, /^[a-zA-Z0-9._-]+\.loytheme$/);
});

// ── 主题行为回归门（黄金夹具）──────────────────────────────────────────

test('解析结果与黄金夹具逐值一致（改令牌/主题/解析器必须显式更新夹具）', () => {
  const goldenPath = path.resolve(
    import.meta.dirname,
    '../../../../../packages/design-tokens/themes/__fixtures__/resolved.golden.json',
  );
  const golden = JSON.parse(readFileSync(goldenPath, 'utf-8')) as Record<
    string,
    Record<'light' | 'dark', unknown>
  >;
  for (const pack of builtinThemes) {
    for (const mode of ['light', 'dark'] as const) {
      const r = resolveTheme(pack, mode);
      const actual = {
        colors: r.colors,
        shadows: r.shadows,
        radius: r.radius,
        durations: r.durations,
        fontFamily: r.fontFamily,
        easing: r.easing,
      };
      assert.deepEqual(actual, golden[pack.id]?.[mode], `${pack.id}/${mode} 解析结果偏离黄金夹具`);
    }
  }
});
