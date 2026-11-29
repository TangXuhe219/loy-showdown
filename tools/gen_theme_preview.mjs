#!/usr/bin/env node
/**
 * gen_theme_preview.mjs — 主题样张（设计验收用，不是调试面板）
 *
 * 目标：让 4 套主题 × 浅/暗 在**同一套界面结构**下可比。
 * 每套主题渲染一块「应用样张」：顶栏 / 主视觉卡 / 指标 / 列表 / 表单 / 徽标 / 对比度读数。
 * 所有颜色、圆角、投影、字体族均来自 resolveTheme(pack, mode)，页面内不写主题色值。
 *
 * 交互：顶部主题 Tab 用纯 CSS 单选切换（无 JS）。
 * 用法：cd desktop/web/packages/web-app && node --import ./tests/ts-resolve-hook.mjs ../../../../tools/gen_theme_preview.mjs
 * 产物：design/theme-preview.html
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveTheme } from '../desktop/web/packages/shared-ui/src/theme/resolveTheme.ts';
import { builtinThemes } from '../desktop/web/packages/shared-ui/src/theme/builtinThemes.generated.ts';
import { themeCssVars, battleState, ranking } from '../desktop/web/packages/shared-ui/src/theme/tokens.generated.ts';
import { typeColorMap } from '../desktop/web/packages/shared-ui/src/theme/typeColors.ts';

const REPO = resolve(import.meta.dirname, '..');
const OUT = resolve(REPO, 'design/theme-preview.html');

// ── 对比度（WCAG，与 validateTheme.ts 同公式）──────────────────────
const parse = (v) => {
  const s = String(v).trim();
  const hex = s.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const m = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+))?\s*\)$/i);
  return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]] : null;
};
const flatten = (fg, bg) => [
  fg[0] * fg[3] + bg[0] * (1 - fg[3]),
  fg[1] * fg[3] + bg[1] * (1 - fg[3]),
  fg[2] * fg[3] + bg[2] * (1 - fg[3]),
  1,
];
const lum = ([r, g, b]) => {
  const f = (v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (fgS, bgS) => {
  const fg = parse(fgS);
  const bg = parse(bgS);
  if (!fg || !bg) return null;
  const flatBg = bg[3] >= 1 ? bg : flatten(bg, [255, 255, 255, 1]);
  const a = lum(flatten(fg, flatBg));
  const b = lum(flatBg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};
const verdict = (r) => (r === null ? ['', ''] : r >= 4.5 ? ['ok', r.toFixed(2)] : r >= 3 ? ['mid', r.toFixed(2)] : ['bad', r.toFixed(2)]);

const varsOf = (theme, mode) => {
  const r = resolveTheme(theme, mode);
  const out = [];
  const push = (map, values, suffix = '') => {
    for (const [k, name] of Object.entries(map)) {
      if (values?.[k] !== undefined) out.push([name, `${values[k]}${suffix}`]);
    }
  };
  push(themeCssVars.colors, r.colors);
  push(themeCssVars.shadows, r.shadows);
  push(themeCssVars.radius, r.radius);
  push(themeCssVars.durations, r.durations, 'ms');
  if (r.fontFamily) out.push([themeCssVars.fontFamily, r.fontFamily]);
  if (r.easing) out.push([themeCssVars.easing, r.easing]);
  // §9.29 多维参数（resolver 写在 vars 里，这里同步进样张）
  out.push(['--loy-type-scale', String(r.typeScale)]);
  out.push(['--loy-lh-scale', String(r.lineHeightScale)]);
  out.push(['--loy-space-scale', String(r.spacingScale)]);
  out.push(['--loy-border-w', `${r.borderWidth}px`]);
  return { vars: out, resolved: r };
};

const TYPE_SAMPLE = [
  ['grass', '草'],
  ['fire', '火'],
  ['water', '水'],
  ['cute', '萌'],
  ['machine', '机械'],
];

function typeChip(key, label) {
  const t = typeColorMap[key];
  return `<span class="type" style="background:${t.color};color:${t.textColor}">${label}</span>`;
}

/** 单块样张（一个主题 × 一个模式） */
function specimen(theme, mode) {
  const { vars, resolved } = varsOf(theme, mode);
  const css = vars.map(([k, v]) => `${k}:${v}`).join(';');
  const c = resolved.colors;
  const p1 = verdict(contrast(c.onPrimary, c.primary));
  const p2 = verdict(contrast(c.textPrimary, c.background));
  const p3 = verdict(contrast(c.textSecondary, c.surface));
  const chips = TYPE_SAMPLE.map(([k, label]) => typeChip(k, label)).join('');

  return `
  <div class="spec" data-mode="${mode}" style="${css}">
    <div class="spec__bar">
      <div class="spec__brand"><span class="dot"></span><span>洛克王国 · 世界</span></div>
      <div class="spec__nav"><span class="on">图鉴</span><span>队伍</span><span>对战</span><span>社区</span></div>
      <div class="spec__mode">${mode === 'light' ? '浅色' : '暗色'}</div>
    </div>

    <div class="spec__body">
      <div class="hero">
        <div class="hero__eyebrow">当前阵容</div>
        <h3 class="hero__title">雾隐 · 潮汐队</h3>
        <p class="hero__desc">以水系控制为核心，靠速度线压制先手；克制面覆盖草、火、地三系。</p>
        <div class="hero__actions">
          <button class="btn btn--primary">开始对战</button>
          <button class="btn btn--ghost">调整队伍</button>
        </div>
      </div>

      <div class="metrics">
        <div class="metric">
          <div class="metric__label">胜率</div>
          <div class="metric__value">62.5<span>%</span></div>
          <div class="metric__hint up">+4.2 本周</div>
        </div>
        <div class="metric">
          <div class="metric__label">对局</div>
          <div class="metric__value">148</div>
          <div class="metric__hint">近 30 天</div>
        </div>
        <div class="metric">
          <div class="metric__label">平均回合</div>
          <div class="metric__value">11.4</div>
          <div class="metric__hint down">−0.8</div>
        </div>
      </div>

      <div class="grid2">
        <div class="panel">
          <div class="panel__head"><span>近期对局</span><span class="link">全部</span></div>
          <div class="list">
            <div class="list__row">
              <span class="list__name">潮汐之灵</span>${typeChip('water', '水')}
              <span class="list__meta">2 回合前</span><span class="tag tag--win">胜</span>
            </div>
            <div class="list__row">
              <span class="list__name">岩铠守卫</span>${typeChip('grass', '地')}
              <span class="list__meta">1 小时前</span><span class="tag tag--lose">负</span>
            </div>
            <div class="list__row">
              <span class="list__name">雾羽幼兽</span>${typeChip('machine', '翼')}
              <span class="list__meta">昨天</span><span class="tag tag--win">胜</span>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel__head"><span>筛选</span></div>
          <label class="field">
            <span class="field__label">特性关键词</span>
            <input class="input" value="先手 / 增伤" readonly />
          </label>
          <div class="field__label" style="margin-top:12px">属性</div>
          <div class="chips">${chips}</div>
          <div class="badges">
            <span class="badge" style="background:${battleState.resist}">克制</span>
            <span class="badge" style="background:${battleState.weak}">被克制</span>
            <span class="badge" style="background:${ranking.metallicGold};color:#241d0b">首领</span>
            <span class="badge" style="background:${c.error}">失败</span>
            <span class="badge" style="background:${c.success}">成功</span>
          </div>
        </div>
      </div>

      <div class="dims">
        <div class="dim">
          <div class="dim__t">字阶<em>typeScale ×${resolved.typeScale} · 行高 ×${resolved.lineHeightScale}</em></div>
          <div class="typescale">
            <div class="ts ts--d">巨号 Display</div>
            <div class="ts ts--t">标题 Title</div>
            <div class="ts ts--b">正文 Body：检验行高、字距与阅读密度</div>
            <div class="ts ts--l">标签 LABEL</div>
            <div class="ts ts--c">辅助 Caption</div>
          </div>
        </div>
        <div class="dim">
          <div class="dim__t">间距<em>spaceScale ×${resolved.spacingScale}</em></div>
          <div class="space">
            <i style="width:calc(6px * var(--loy-space-scale))"></i><em>6</em>
            <i style="width:calc(10px * var(--loy-space-scale))"></i><em>10</em>
            <i style="width:calc(14px * var(--loy-space-scale))"></i><em>14</em>
            <i style="width:calc(18px * var(--loy-space-scale))"></i><em>18</em>
            <i style="width:calc(26px * var(--loy-space-scale))"></i><em>26</em>
          </div>
        </div>
        <div class="dim">
          <div class="dim__t">圆角<em>radiusScale ×${resolved.radiusScale ?? 1}</em></div>
          <div class="radii"><i class="r1"></i><i class="r2"></i><i class="r3"></i><i class="r4"></i></div>
        </div>
        <div class="dim">
          <div class="dim__t">投影<em>${resolved.shadowStyle}</em></div>
          <div class="elev"><i class="e1"></i><i class="e2"></i><i class="e3"></i></div>
        </div>
        <div class="dim">
          <div class="dim__t">描边<em>${resolved.borderWidth}px</em></div>
          <div class="strokes"><i class="s1"></i><i class="s2"></i></div>
        </div>
        <div class="dim">
          <div class="dim__t">动效<em>fast ${resolved.durations.fast}ms · normal ${resolved.durations.normal}ms</em></div>
          <div class="motion"><span class="m1">悬停我</span><span class="m2"></span></div>
        </div>
      </div>

      <div class="contrast">
        <div class="contrast__item"><span>主按钮 / onPrimary</span><b class="${p1[0]}">${p1[1]}</b></div>
        <div class="contrast__item"><span>正文 / 背景</span><b class="${p2[0]}">${p2[1]}</b></div>
        <div class="contrast__item"><span>次级 / 卡片</span><b class="${p3[0]}">${p3[1]}</b></div>
        <div class="contrast__foot">${theme.name['zh-CN']} · radius ×${resolved.radiusScale ?? 1} · motion ×${resolved.motionScale ?? 1}</div>
      </div>
    </div>
  </div>`;
}

const cssVars = [
  `:root{--bs-weak:${battleState.weak};--bs-resist:${battleState.resist};--rk-gold:${ranking.metallicGold};}`,
  ...builtinThemes.flatMap((t) => ['light', 'dark'].map((m) => varsOf(t, m).vars.map(([k, v]) => `${k}:${v}`).join(';'))),
];

const compare = builtinThemes
  .map((t) => {
    const { vars, resolved } = varsOf(t, 'light');
    const css = vars.map(([k, v]) => `${k}:${v}`).join(';');
    return `<div class="cmp__col" style="${css}">
      <div class="cmp__name">${t.name['zh-CN']}<em>${t.id.replace('builtin.', '')}</em></div>
      <div class="cmp__card">
        <span class="cmp__dot"></span>
        <div class="cmp__lines"><i></i><i></i></div>
      </div>
      <div class="cmp__row">
        <span class="cmp__btn">按钮</span>
        <span class="cmp__chip">徽标</span>
      </div>
      <div class="cmp__row cmp__row--frame"><span class="cmp__frame"></span></div>
      <dl class="cmp__nums">
        <div><dt>card</dt><dd>${resolved.radius.card}px</dd></div>
        <div><dt>ctrl</dt><dd>${resolved.radius.ctrl}px</dd></div>
        <div><dt>border</dt><dd>${resolved.borderWidth}px</dd></div>
        <div><dt>shadow</dt><dd>${resolved.shadowStyle}</dd></div>
        <div><dt>type</dt><dd>×${resolved.typeScale}</dd></div>
        <div><dt>space</dt><dd>×${resolved.spacingScale}</dd></div>
      </dl>
    </div>`;
  })
  .join('');

const groups = builtinThemes
  .map((t, i) => `<section class="group g${i}"><div class="pair">${specimen(t, 'light')}${specimen(t, 'dark')}</div></section>`)
  .join('\n');

const radios = builtinThemes
  .map((_, i) => `<input type="radio" name="theme" id="t${i}" ${i === 0 ? 'checked' : ''} />`)
  .join('\n');

const tabs = builtinThemes
  .map((t, i) => `<label for="t${i}">${t.name['zh-CN']}<em>${t.id.replace('builtin.', '')}</em></label>`)
  .join('\n');

const rules = builtinThemes
  .map(
    (_, i) => `#t${i}:checked ~ .tabs label[for="t${i}"]{color:#fff;background:rgba(255,255,255,.10)}
#t${i}:checked ~ .stage .g${i}{display:block}`,
  )
  .join('\n');

const html = `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>主题样张 · Loy Showdown</title>
<style>
${cssVars.join('\n')}
*{box-sizing:border-box;margin:0;padding:0}
body{
  font-family:"HarmonyOS Sans SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif;
  background:radial-gradient(120% 80% at 50% -10%,#1b1d22 0%,#0b0c0e 55%,#08090a 100%);
  color:#e9ebef;min-height:100vh;padding:40px 32px 72px;-webkit-font-smoothing:antialiased;
}
.wrap{max-width:1320px;margin:0 auto}
.top{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;margin-bottom:22px}
h1{font-size:26px;font-weight:650;letter-spacing:-.02em}
.sub{margin-top:8px;font-size:13px;line-height:1.7;color:#8b9099;max-width:660px}
.sub code{color:#c9ced6;background:rgba(255,255,255,.06);padding:1px 5px;border-radius:4px;font-size:12px}
input[name=theme]{position:absolute;opacity:0;pointer-events:none}
.tabs{display:inline-flex;gap:6px;background:rgba(255,255,255,.04);padding:5px;border-radius:12px;border:1px solid rgba(255,255,255,.06)}
.tabs label{display:flex;flex-direction:column;gap:2px;cursor:pointer;padding:8px 16px;border-radius:9px;font-size:13px;font-weight:600;color:#9aa0a8;transition:background .18s,color .18s}
.tabs label em{font-style:normal;font-size:10.5px;font-weight:400;color:#6b7079;letter-spacing:.02em}
.tabs label:hover{color:#dfe3e8;background:rgba(255,255,255,.05)}
.stage{margin-top:22px}
.cmp{margin-top:22px;border:1px solid rgba(255,255,255,.07);border-radius:16px;padding:16px;background:rgba(255,255,255,.02)}
.cmp__head{font-size:12px;font-weight:650;color:#cfd4db;margin-bottom:12px}
.cmp__head em{font-style:normal;font-weight:400;color:#7c828b;margin-left:8px;font-size:11px}
.cmp__grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}
@media(max-width:900px){.cmp__grid{grid-template-columns:repeat(2,1fr)}}
.cmp__col{background:var(--loy-bg);border-radius:14px;padding:12px;color:var(--loy-text);font-family:var(--loy-font-family),system-ui,sans-serif}
.cmp__name{font-size:12px;font-weight:650;display:flex;align-items:baseline;gap:6px;margin-bottom:10px}
.cmp__name em{font-style:normal;font-size:9.5px;font-weight:400;color:var(--loy-text-4)}
.cmp__card{background:var(--loy-surface);border:var(--loy-border-w) solid var(--loy-border-strong);border-radius:var(--loy-radius-card);box-shadow:var(--loy-shadow-md);padding:12px;display:flex;gap:8px;align-items:center;min-height:64px}
.cmp__dot{width:18px;height:18px;border-radius:50%;background:var(--loy-primary);flex:0 0 auto}
.cmp__lines{flex:1;display:flex;flex-direction:column;gap:5px}
.cmp__lines i{display:block;height:4px;border-radius:2px;background:var(--loy-text-4)}
.cmp__lines i:last-child{width:60%}
.cmp__row{display:flex;gap:8px;align-items:center;margin-top:10px}
.cmp__btn{background:var(--loy-primary);color:var(--loy-on-primary);font-size:11px;font-weight:650;padding:6px 14px;border-radius:var(--loy-radius-ctrl)}
.cmp__chip{background:var(--loy-surface-2);color:var(--loy-text-2);font-size:10px;padding:4px 9px;border-radius:var(--loy-radius-chip);border:var(--loy-border-w) solid var(--loy-border)}
.cmp__row--frame{margin-top:10px}
.cmp__frame{display:block;width:100%;height:26px;border-radius:var(--loy-radius-md);border:var(--loy-border-w) solid var(--loy-border-strong);background:transparent}
.cmp__nums{display:grid;grid-template-columns:1fr 1fr;gap:4px 10px;margin-top:10px;font-size:9.5px}
.cmp__nums div{display:flex;justify-content:space-between;border-top:1px solid var(--loy-border);padding-top:3px}
.cmp__nums dt{color:var(--loy-text-4)}
.cmp__nums dd{color:var(--loy-text-2);font-weight:650;font-variant-numeric:tabular-nums}
.group{display:none}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:20px;align-items:start}
@media(max-width:1080px){.pair{grid-template-columns:1fr}}
.spec{background:var(--loy-bg);color:var(--loy-text);border-radius:18px;overflow:hidden;box-shadow:0 26px 60px -28px rgba(0,0,0,.75),0 0 0 1px rgba(255,255,255,.05);font-family:var(--loy-font-family),system-ui,sans-serif}
.spec__bar{display:flex;align-items:center;gap:18px;padding:12px 18px;background:var(--loy-nav-bg);border-bottom:1px solid var(--loy-border)}
.spec__brand{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:650;color:var(--loy-text)}
.dot{width:7px;height:7px;border-radius:50%;background:var(--loy-primary);box-shadow:0 0 0 3px var(--loy-primary-soft)}
.spec__nav{display:flex;gap:16px;font-size:12px;color:var(--loy-text-3);margin-left:8px}
.spec__nav .on{color:var(--loy-primary);font-weight:650}
.spec__mode{margin-left:auto;font-size:10.5px;letter-spacing:.08em;color:var(--loy-text-4);text-transform:uppercase}
.spec__body{padding:22px 20px 16px;display:flex;flex-direction:column;gap:18px}
.hero{background:var(--loy-surface);border:1px solid var(--loy-border);border-radius:var(--loy-radius-card);padding:20px;box-shadow:var(--loy-shadow-card);position:relative;overflow:hidden}
.hero::after{content:"";position:absolute;right:-50px;bottom:-80px;width:200px;height:200px;border-radius:50%;background:radial-gradient(circle,var(--loy-primary-soft),transparent 70%)}
.hero__eyebrow{font-size:10.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--loy-text-4)}
.hero__title{font-size:21px;font-weight:700;letter-spacing:-.01em;margin-top:8px;color:var(--loy-text)}
.hero__desc{font-size:12.5px;line-height:1.75;color:var(--loy-text-2);margin-top:8px;max-width:34em}
.hero__actions{display:flex;gap:10px;margin-top:16px;position:relative;z-index:1}
.btn{border:none;cursor:pointer;font-family:inherit;font-size:12.5px;font-weight:650;padding:9px 18px;border-radius:var(--loy-radius-ctrl);transition:transform .12s,background .18s}
.btn:active{transform:translateY(1px)}
.btn--primary{background:var(--loy-primary);color:var(--loy-on-primary);box-shadow:var(--loy-shadow-sm)}
.btn--primary:hover{background:var(--loy-primary-hover)}
.btn--ghost{background:transparent;color:var(--loy-text-2);border:1px solid var(--loy-border)}
.btn--ghost:hover{background:var(--loy-surface-2);color:var(--loy-text)}
.metrics{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.metric{background:var(--loy-bg-2);border-radius:var(--loy-radius-md);padding:12px 14px}
.metric__label{font-size:10.5px;color:var(--loy-text-3)}
.metric__value{font-size:20px;font-weight:700;margin-top:4px;letter-spacing:-.01em;color:var(--loy-text)}
.metric__value span{font-size:11px;font-weight:600;color:var(--loy-text-3);margin-left:2px}
.metric__hint{font-size:10.5px;margin-top:3px;color:var(--loy-text-4)}
.metric__hint.up{color:var(--loy-success)}
.metric__hint.down{color:var(--loy-error)}
.grid2{display:grid;grid-template-columns:1.15fr .85fr;gap:12px}
@media(max-width:560px){.grid2{grid-template-columns:1fr}}
.panel{background:var(--loy-surface);border:1px solid var(--loy-border);border-radius:var(--loy-radius-card);padding:14px;box-shadow:var(--loy-shadow-card)}
.panel__head{display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:650;color:var(--loy-text);padding-bottom:10px;border-bottom:1px solid var(--loy-border)}
.link{font-size:11px;font-weight:500;color:var(--loy-primary);cursor:pointer}
.list{display:flex;flex-direction:column}
.list__row{display:flex;align-items:center;gap:8px;padding:9px 0;border-bottom:1px solid var(--loy-border);font-size:12px}
.list__row:last-child{border-bottom:none;padding-bottom:0}
.list__name{color:var(--loy-text);font-weight:600}
.list__meta{margin-left:auto;font-size:10.5px;color:var(--loy-text-4)}
.tag{font-size:10px;font-weight:700;padding:2px 7px;border-radius:999px}
.tag--win{background:var(--loy-success);color:var(--loy-on-primary)}
.tag--lose{background:var(--loy-error);color:var(--loy-on-primary)}
.type{font-size:10px;font-weight:700;padding:2px 7px;border-radius:999px}
.field{display:flex;flex-direction:column;gap:6px;margin-top:12px}
.field__label{font-size:10.5px;color:var(--loy-text-3)}
.input{font-family:inherit;font-size:12px;color:var(--loy-text);background:var(--loy-bg-2);border:1px solid var(--loy-border);border-radius:var(--loy-radius-ctrl);padding:8px 10px;outline:none;width:100%}
.input:focus{border-color:var(--loy-primary);box-shadow:0 0 0 3px var(--loy-primary-soft)}
.chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.badges{display:flex;gap:6px;flex-wrap:wrap;margin-top:12px;padding-top:12px;border-top:1px solid var(--loy-border)}
.badge{font-size:10px;font-weight:700;padding:3px 8px;border-radius:999px;color:#fff}
.dims{display:flex;flex-direction:column}
.dim{display:block;padding:12px 0;border-top:1px solid var(--loy-border)}
.dim:first-child{border-top:none;padding-top:2px}
.dim__t{font-size:11px;font-weight:650;color:var(--loy-text-2);line-height:1.4;margin-bottom:8px;display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.dim__t em{font-style:normal;font-weight:400;font-size:9.5px;color:var(--loy-text-4);letter-spacing:.02em}
.typescale{display:flex;flex-direction:column;gap:3px}
.ts{color:var(--loy-text);line-height:1.4}
.ts--d{font-size:calc(21px * var(--loy-type-scale));font-weight:700;letter-spacing:-.02em}
.ts--t{font-size:calc(15px * var(--loy-type-scale));font-weight:650}
.ts--b{font-size:calc(12.5px * var(--loy-type-scale));color:var(--loy-text-2)}
.ts--l{font-size:calc(10.5px * var(--loy-type-scale));font-weight:700;letter-spacing:.08em;color:var(--loy-text-3)}
.ts--c{font-size:calc(10px * var(--loy-type-scale));color:var(--loy-text-3)}
.space{display:flex;align-items:center;gap:7px;flex-wrap:wrap;padding-top:6px}
.space i{display:block;height:9px;border-radius:2px;background:var(--loy-primary);opacity:.8;flex:0 0 auto}
.space em{font-size:9px;font-style:normal;color:var(--loy-text-4);margin-right:5px}
.radii{display:flex;gap:8px;align-items:center;padding-top:4px}
.radii i{width:30px;height:30px;background:var(--loy-surface);border:var(--loy-border-w) solid var(--loy-border-strong)}
.radii .r1{border-radius:var(--loy-radius-sm)}
.radii .r2{border-radius:var(--loy-radius-md)}
.radii .r3{border-radius:var(--loy-radius-card)}
.radii .r4{border-radius:var(--loy-radius-pill)}
.elev{display:flex;gap:10px;align-items:center;padding-top:4px}
.elev i{width:44px;height:30px;background:var(--loy-surface);border-radius:var(--loy-radius-md);border:1px solid var(--loy-border)}
.elev .e1{box-shadow:var(--loy-shadow-sm)}
.elev .e2{box-shadow:var(--loy-shadow-md)}
.elev .e3{box-shadow:var(--loy-shadow-xl)}
.strokes{display:flex;gap:10px;align-items:center;padding-top:4px}
.strokes i{width:52px;height:22px;border-radius:6px;border:var(--loy-border-w) solid var(--loy-border-strong)}
.strokes .s2{border-width:calc(var(--loy-border-w) * 2)}
.motion{display:flex;align-items:center;gap:10px;padding-top:4px}
.motion .m1{display:inline-flex;align-items:center;justify-content:center;padding:5px 12px;border-radius:var(--loy-radius-ctrl);background:var(--loy-surface);border:1px solid var(--loy-border);color:var(--loy-text-2);font-size:11px;transition:background var(--loy-dur-fast) var(--loy-ease),color var(--loy-dur-fast) var(--loy-ease),transform var(--loy-dur-fast) var(--loy-ease)}
.motion .m1:hover{background:var(--loy-primary);color:var(--loy-on-primary);transform:translateY(-1px)}
.motion .m2{width:8px;height:8px;border-radius:50%;background:var(--loy-accent);transition:transform var(--loy-dur-normal) var(--loy-ease)}
.motion:hover .m2{transform:translateX(26px)}
.contrast{border-top:1px solid var(--loy-border);padding-top:12px;display:flex;gap:18px;flex-wrap:wrap;align-items:center}
.contrast__item{display:flex;align-items:baseline;gap:6px;font-size:10.5px;color:var(--loy-text-3)}
.contrast__item b{font-size:11.5px;font-weight:700;font-variant-numeric:tabular-nums}
.contrast__item b.ok{color:var(--loy-success)}
.contrast__item b.mid{color:var(--loy-warning)}
.contrast__item b.bad{color:var(--loy-error)}
.contrast__foot{margin-left:auto;font-size:10px;color:var(--loy-text-4);letter-spacing:.02em}
footer.foot{margin-top:40px;font-size:11.5px;line-height:1.9;color:#6d727b;max-width:820px}
footer.foot code{color:#b9bfc7;background:rgba(255,255,255,.06);padding:1px 5px;border-radius:4px}
</style>

<div class="wrap">
  <header class="top">
    <div>
      <h1>主题样张</h1>
      <p class="sub">同一套界面结构下对照 4 套主题 × 浅/暗。颜色、圆角、投影、字体族由 <code>resolveTheme()</code> 注入，与运行时同源。</p>
    </div>
  </header>

  ${radios}
  <div class="tabs">${tabs}</div>
  <div class="cmp">
    <div class="cmp__head">几何对照 <em>同一套样张，四套主题的圆角 / 描边 / 阴影语言 / 字阶 / 间距</em></div>
    <div class="cmp__grid">${compare}</div>
  </div>

  <div class="stage">${groups}</div>

  <footer class="foot">
    复现：<code>cd desktop/web/packages/web-app &amp;&amp; node --import ./tests/ts-resolve-hook.mjs ../../../../tools/gen_theme_preview.mjs</code><br/>
    对比度按 WCAG（4.5 正文 / 3.0 大字号与 UI），与 <code>validateTheme.ts</code> 同口径。样张为令牌层演示，不含业务页面真实布局。
  </footer>
</div>

<style>${rules}</style>
</html>`;

mkdirSync(resolve(REPO, 'design'), { recursive: true });
writeFileSync(OUT, `<!-- 由 tools/gen_theme_preview.mjs 生成，勿手改 -->\n${html}`, 'utf-8');
console.log('written', OUT);
