#!/usr/bin/env node
/**
 * 页面全量清单生成器（pages_manifest.json）
 *
 * 以 Flutter lib/pages 为唯一主键，自动映射 Android screens / Web pages，
 * 输出"一个不漏"的页面清单。未匹配的三端项留空，由人工补全。
 *
 * 用法：
 *   node tools/consistency/gen_pages_manifest.mjs \
 *     --out temp_references/docs/consistency_specs/pages_manifest.json
 */
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

/* ─────────── 名称归一化工具 ─────────── */
// snake_case → PascalCase
function snakeToPascal(s) {
  return s.split('_').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
}
// 去掉页/屏/标签等后缀，取核心名（全小写比较）
function coreName(stem) {
  return stem
    .replace(/_(page|screen|tab|view|hub)$/i, '')
    .replace(/(Page|Screen|Tab|View|Hub)$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}
// PascalCase 文件 → 核心名（基于 basename，避免目录前缀干扰）
function fileToCore(stem) {
  return coreName(stem.split(/[\\/]/).pop());
}

/* ─────────── 目录扫描 ─────────── */
function listDartFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.dart')) out.push(p);
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}
function listFiles(dir, ext) {
  const out = [];
  if (existsSync(dir)) {
    for (const e of readdirSync(dir)) if (e.endsWith(ext)) out.push(join(dir, e));
  }
  return out;
}

const FLUTTER_DIR = join(ROOT, 'lib', 'pages');
const ANDROID_DIR = join(ROOT, 'android', 'app', 'src', 'main', 'java', 'com', 'loyshowdown', 'app', 'ui', 'screens');
const WEB_DIR = join(ROOT, 'desktop', 'web', 'packages', 'web-app', 'src', 'pages');
const DESKTOP_DIR = join(ROOT, 'desktop', 'web', 'packages', 'desktop-app', 'src', 'pages');
const SPEC_DIR = join(ROOT, 'temp_references', 'docs', 'consistency_specs');

const flutterFiles = listDartFiles(FLUTTER_DIR);
const androidScreens = listFiles(ANDROID_DIR, '.kt');
const webPages = listFiles(WEB_DIR, '.tsx');
const desktopPages = listFiles(DESKTOP_DIR, '.tsx');

/* ─────────── 索引 ─────────── */
// Android: core → 文件
const androidByCore = new Map();
for (const f of androidScreens) {
  const core = fileToCore(relative(ANDROID_DIR, f).replace(/\.kt$/, ''));
  if (!androidByCore.has(core)) androidByCore.set(core, []);
  androidByCore.get(core).push(f);
}
// Web / Desktop: core → 文件（同 key 并列）
const webByCore = new Map();
for (const f of webPages) {
  const core = fileToCore(relative(WEB_DIR, f).replace(/\.tsx$/, ''));
  if (!webByCore.has(core)) webByCore.set(core, []);
  webByCore.get(core).push(f);
}
const desktopByCore = new Map();
for (const f of desktopPages) {
  const core = fileToCore(relative(DESKTOP_DIR, f).replace(/\.tsx$/, ''));
  if (!desktopByCore.has(core)) desktopByCore.set(core, []);
  desktopByCore.get(core).push(f);
}

/* ─────────── 特例映射（命名无法自动匹配的） ─────────── */
const SPECIAL = {
  // flutter 文件 basename core（经 fileToCore 处理，全小写无分隔符） → android screen 文件名
  android: {
    articlecontenteditor: ['ArticleContentEditorScreen.kt'],
    petversionadjustments: ['PetVersionAdjustmentsScreen.kt'],
    floatingbattletest: ['FloatingBattleTestScreen.kt'],
    manualanchor: ['ManualAnchorScreen.kt'],
    battleassistantscan: ['BattleAssistantScanScreen.kt'],
    aibattlematchmaking: ['AiBattleMatchmakingScreen.kt'],
    aibattleready: ['AiBattleReadyScreen.kt'],
    localaibattle: ['LocalAiBattleScreen.kt'],
    debugbattle: ['DebugBattleScreen.kt'],
    postbattlereview: [],
    mysubmissionstimeline: ['MySubmissionsTimelineScreen.kt'],
    announcementlist: ['AnnouncementListScreen.kt'],
    plazalineuplist: ['PlazaLineupScreen.kt'],
    battleassistant: ['AdvisorScreen.kt'],
    damagecalculator: ['DamageCalcScreen.kt'],
    loginregister: ['LoginScreen.kt'],
    regioncalibration: ['RegionCalibrationScreen.kt'],
  },
  // flutter 文件 basename core → web page 文件名
  web: {
    webhome: ['HomePage.tsx'],
    loginregister: ['LoginPage.tsx'],
    // 左右互搏：Flutter DebugBattlePage → Web SelfCombatPage（命名不一致）
    debugbattle: ['SelfCombatPage.tsx'],
  },
};

/* ─────────── 优先级（按功能链路分级，推进顺序） ─────────── */
function priorityFor(id, type) {
  if (type === 'component') return '—';
  const P0 = ['pet_list', 'pet_detail', 'skill_list', 'skill_detail', 'pet_compare', 'type_chart',
    'speed_ranking', 'term_glossary', 'team_list', 'team_edit', 'pet_build', 'showdown_hub',
    'debug_battle', 'battle_list', 'battle_detail', 'damage_calculator', 'ai_battle',
    'local_ai_battle', 'battle_assistant', 'advisor', 'config_hub', 'data_hub',
    'profile', 'tools_hub', 'pokedex_hub', 'transmission'];
  const P1 = ['plaza', 'comment_thread', 'follow_list', 'user_profile', 'message', 'chat',
    'contact', 'article', 'login_register', 'forgot_password', 'email_bind', 'leaderboard',
    'analytics', 'pet_data_detail', 'lineup_scan', 'lineup_share', 'evaluation', 'my_proposals',
    'proposal_submit', 'my_submissions', 'invitation'];
  if (P0.some((k) => id.includes(k))) return 'P0';
  if (P1.some((k) => id.includes(k))) return 'P1';
  return 'P2';
}

/* ─────────── 构建清单 ─────────── */
// 已有规格索引：spec 文件名（去后缀）→ 相对路径
const specFiles = existsSync(SPEC_DIR)
  ? readdirSync(SPEC_DIR).filter((f) => f.endsWith('.spec.json'))
  : [];
const specByPage = new Map();
for (const f of specFiles) {
  specByPage.set(f.replace(/\.spec\.json$/, ''), 'temp_references/docs/consistency_specs/' + f);
}

// 断言报告索引：summary.page → 各平台最近报告（web_check / android_check）
const REPORTS_DIR = join(ROOT, 'tools', 'consistency', 'reports');
const reportByPage = new Map(); // page_id → { web?: {...}, android?: {...} }
if (existsSync(REPORTS_DIR)) {
  for (const f of readdirSync(REPORTS_DIR)) {
    if (!f.endsWith('.json')) continue;
    try {
      const r = JSON.parse(readFileSync(join(REPORTS_DIR, f), 'utf8'));
      const pageId = r.summary?.page;
      if (!pageId) continue;
      if (!reportByPage.has(pageId)) reportByPage.set(pageId, {});
      const entry = reportByPage.get(pageId);
      entry[r.summary.platform] = {
        status: r.summary.failed === 0 ? 'passed' : 'failed',
        failed: r.summary.failed,
        total: r.summary.total,
        report: 'tools/consistency/reports/' + f,
      };
    } catch { /* 忽略非报告 JSON */ }
  }
}

const pages = [];
for (const f of flutterFiles) {
  const rel = relative(FLUTTER_DIR, f);
  const stem = rel.replace(/\.dart$/, '');
  const id = stem.replace(/[\\/]/g, '_');
  const core = fileToCore(stem);
  const isComponent = rel.includes('/widgets/') || rel.includes('/utils/') || rel.includes('/models/')
    || stem.endsWith('_global_nav') || stem.endsWith('_config_tab');

  const page = {
    id,
    type: isComponent ? 'component' : 'page',
    flutter: { path: 'lib/pages/' + rel.replace(/\\/g, '/') },
    android: null,
    web: null,
    windows: null,
    priority: priorityFor(id, isComponent ? 'component' : 'page'),
    spec: specByPage.has(id) ? { path: specByPage.get(id), status: 'created' } : null,
    web_check: reportByPage.get(id)?.web ?? null,
    android_check: reportByPage.get(id)?.android ?? null,
    notes: [],
  };

  // Android 匹配：特例优先，其次自动
  const sp = SPECIAL.android[core];
  if (sp) {
    page.android = sp.length ? { path: 'android/app/src/main/java/com/loyshowdown/app/ui/screens/' + sp[0] } : null;
  } else {
    const hit = androidByCore.get(core);
    if (hit) page.android = { path: 'android/app/src/main/java/com/loyshowdown/app/ui/screens/' + relative(ANDROID_DIR, hit[0]) };
  }
  // Web / Desktop（特例优先，其次自动）
  const wsp = SPECIAL.web?.[core];
  if (wsp) {
    page.web = { path: 'desktop/web/packages/web-app/src/pages/' + wsp[0] };
  } else {
    const wh = webByCore.get(core);
    if (wh) page.web = { path: 'desktop/web/packages/web-app/src/pages/' + relative(WEB_DIR, wh[0]) };
  }
  const dh = desktopByCore.get(core);
  if (dh) page.windows = { path: 'desktop/web/packages/desktop-app/src/pages/' + relative(DESKTOP_DIR, dh[0]) };

  if (!page.android) page.notes.push('android 未匹配');
  if (!page.web) page.notes.push('web 未匹配');
  if (!page.windows) page.notes.push('windows 未匹配');
  pages.push(page);
}

/* ─────────── 汇总 + 输出 ─────────── */
const summary = {
  flutter_pages_total: flutterFiles.length,
  with_android: pages.filter((p) => p.android).length,
  with_web: pages.filter((p) => p.web).length,
  with_windows: pages.filter((p) => p.windows).length,
  unmatched_android: pages.filter((p) => !p.android).map((p) => p.id),
  unmatched_web: pages.filter((p) => !p.web).map((p) => p.id),
  unmatched_windows: pages.filter((p) => !p.windows).map((p) => p.id),
};

const out = {
  schema_version: '1.0',
  generated_at: new Date().toISOString(),
  generated_by: 'tools/consistency/gen_pages_manifest.mjs',
  _note: '以 Flutter lib/pages 为主键；type=component 表示页面子组件（非独立路由）；未匹配项由人工补全。',
  summary,
  pages,
};

const OUT = arg('--out') ?? join(ROOT, 'temp_references', 'docs', 'consistency_specs', 'pages_manifest.json');
writeFileSync(OUT, JSON.stringify(out, null, 2), 'utf8');
console.log(`已生成 ${OUT}`);
console.log(`Flutter 页面总数: ${flutterFiles.length}`);
console.log(`映射成功: android=${summary.with_android} web=${summary.with_web} windows=${summary.with_windows}`);
console.log(`未匹配: android=${summary.unmatched_android.length} web=${summary.unmatched_web.length} windows=${summary.unmatched_windows.length}`);

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : undefined;
}
