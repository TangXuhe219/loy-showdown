#!/usr/bin/env node
/**
 * 规格骨架批量生成器（gen_spec_skeleton.mjs）
 *
 * 对每个 Flutter 页面做轻量静态分析（正则启发式），生成「页面一致规格」骨架：
 * - meta：page_id / page_name（类名或注释）/ frozen_reference
 * - layout：Scaffold/AppBar 检测、TabBar 标签提取、内容类型（ListView/GridView/Table…）
 * - elements：从 _SectionCard(title:) 等标题提取为元素候选
 * - platform_variants：自动检测 kIsWeb / Platform.isXxx 分支（记录文件:行）
 * - interactions：回调触发候选（onTap/onPressed/onChanged/onSubmitted…）
 *
 * 生成结果标记 _auto_generated: true + _audit_status: draft，必须人工审校后才可
 * 用于断言（审校 = 补全 sections/relationships/locator 等）。
 *
 * 用法：
 *   node tools/consistency/gen_spec_skeleton.mjs \
 *     [--pages pet_list_page,type_chart_page]   # 默认：manifest 中所有未建 spec 的 page
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { resolve, relative, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SPEC_DIR = join(ROOT, 'temp_references', 'docs', 'consistency_specs');
const MANIFEST = join(SPEC_DIR, 'pages_manifest.json');
const FLUTTER_DIR = join(ROOT, 'lib', 'pages');

/* ─────────── 工具 ─────────── */
function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : undefined;
}
function snakeToPascal(s) {
  return s.split('_').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
}

/* ─────────── Dart 静态分析（启发式） ─────────── */
/** 提取页面类名 */
function extractPageClass(src) {
  const m = src.match(/class\s+(_\w+|[A-Z]\w*)\s+extends\s+(?:ConsumerStatefulWidget|StatefulWidget|StatelessWidget|ConsumerWidget)\b/);
  return m ? m[1] : null;
}

/** 提取 build 方法区域（粗略：最近的一个 build( 到文件尾部，够用） */
function buildRegion(src) {
  const idx = src.lastIndexOf('Widget build(');
  return idx >= 0 ? src.slice(idx) : src;
}

/** Tab 标签（Tab(text:) / Tab(label: Text()） */
function extractTabs(src) {
  const tabs = [];
  const re = /Tab\(\s*(?:text|label):\s*(?:Text\()?['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) tabs.push(m[1]);
  return tabs;
}

/** Section 标题（_SectionCard(title:) / SectionHeader('x') / _SectionHeader） */
function extractSectionTitles(src) {
  const titles = [];
  const re1 = /(?:_SectionCard|SectionCard|_SectionHeader|SectionHeader)\(\s*(?:title|text):\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re1.exec(src))) titles.push(m[1]);
  const re2 = /title:\s*Text\('([^']+)'\)/g;
  while ((m = re2.exec(src))) titles.push(m[1]);
  return [...new Set(titles)];
}

/** 布局原语 */
function detectLayoutPrimitives(src) {
  const found = [];
  for (const p of ['CustomScrollView', 'ListView.builder', 'GridView.builder', 'TabBar', 'Table(', 'TextField', 'SegmentedButton', 'ChoiceChip', 'DropdownButton', 'NestedScrollView', 'SliverPersistentHeader', 'ResponsiveScaffold']) {
    if (src.includes(p)) found.push(p.replace('(', ''));
  }
  return [...new Set(found)];
}

/** 平台差异分支（kIsWeb / Platform.isXxx），记录 文件:行 */
function extractPlatformVariants(src) {
  const items = [];
  const lines = src.split('\n');
  const re = /\b(kIsWeb|Platform\.(isAndroid|isIOS|isWindows|isLinux|isMacOS|isFuchsia))\b/;
  lines.forEach((line, i) => {
    const m = line.match(re);
    if (m) {
      const loc = `lib/pages/…:${i + 1}`;
      const desc = `${m[1]} 分支（平台差异点，需人工判定 allowed=true/false）`;
      items.push({ id: `pv_auto_${items.length + 1}`, location: loc, description: desc.trim(), variant: 'other', platforms: [], allowed: false, note: '[AUTO] 待人工审校' });
    }
  });
  return items;
}

/** 交互回调候选 */
function extractCallbacks(src) {
  const found = [];
  const re = /(onTap|onPressed|onChanged|onSubmitted|onSelectionChanged|onSelected|onChecked)\s*:/g;
  let m;
  while ((m = re.exec(src))) if (!found.includes(m[1])) found.push(m[1]);
  return found;
}

/* ─────────── 骨架构建 ─────────── */
function buildSkeleton(pageId, flutterPath) {
  const abs = join(FLUTTER_DIR, flutterPath.replace(/^lib\/pages\//, ''));
  const src = existsSync(abs) ? readFileSync(abs, 'utf8') : '';
  const cls = extractPageClass(src) ?? snakeToPascal(pageId.split('_').pop());
  const region = buildRegion(src);
  const tabs = extractTabs(src);
  const sectionTitles = extractSectionTitles(src);
  const primitives = detectLayoutPrimitives(region);
  const platformItems = extractPlatformVariants(src);
  const callbacks = extractCallbacks(region);

  // scaffold 骨架
  const scaffold = [];
  if (primitives.includes('ResponsiveScaffold') || src.includes('Scaffold(') || src.includes('AppBar(')) {
    const titleM = src.match(/title:\s*(?:const\s*)?Text\('([^']+)'\)/);
    scaffold.push({ id: 'appbar', type: 'AppBar', title_rule: titleM ? `页面标题（${titleM[1]}）` : '待审校', sticky: true });
  }
  if (primitives.includes('TabBar') && tabs.length > 0) {
    scaffold.push({ id: 'tabbar', type: 'TabBar', tabs, sticky: true });
  }
  if (primitives.includes('TabBar')) {
    scaffold.push({ id: 'tab_content', type: 'TabView', children: tabs.map((_, i) => `tab_${i + 1}`) });
  } else {
    // 内容类型细化：列表（ListTile）/ 网格 / 表格 / 其他
    let type = 'ScrollList|Grid';
    if (primitives.includes('GridView.builder')) type = 'Grid';
    else if (src.includes('ListTile')) type = 'List';
    else if (primitives.includes('Table(')) type = 'Table';
    scaffold.push({ id: 'content', type, note: '单页内容（自动检测）' });
  }

  // tabs 骨架：有 Tab → 每个 Tab 一个 section 列表；无 Tab → 单页
  const layoutTabs = [];
  if (tabs.length > 0) {
    tabs.forEach((label, i) => {
      layoutTabs.push({
        id: `tab_${i + 1}`,
        label,
        type: 'scroll_list',
        sections: sectionTitles.map((t, j) => ({ order: j + 1, ref: `sec_${j + 1}`, note: `[AUTO] ${t}` })),
      });
    });
  } else {
    layoutTabs.push({
      id: 'main_content',
      label: '列表',
      type: 'scroll_list',
      sections: sectionTitles.map((t, j) => ({ order: j + 1, ref: `sec_${j + 1}`, note: `[AUTO] ${t}` })),
    });
  }

  // elements 骨架：从 section 标题生成候选
  const elements = {};
  sectionTitles.forEach((t, j) => {
    elements[`sec_${j + 1}`] = { id: `sec_${j + 1}`, component: 'SectionCard', semantics: `[AUTO] ${t}（待审校）` };
  });

  // interactions 骨架
  const interactions = {};
  callbacks.forEach((cb, i) => {
    interactions[`auto_cb_${i + 1}`] = { trigger: `[AUTO] ${cb} 回调`, behavior: '待审校', expect: '待审校' };
  });

  const spec = {
    meta: {
      schema_version: '1.0',
      page_id: pageId,
      page_name: cls ?? pageId,
      frozen_reference: `${flutterPath}（2026-08-22 骨架自动生成；对齐基准=Flutter）`,
      related_files: {
        flutter: flutterPath,
        android: null,
        web: null,
        windows: null,
      },
      verification_level: '结构/功能级一致（不要求像素级外观）',
      _auto_generated: true,
      _audit_status: 'draft',
    },
    entry: { route: '', params: [], default_form_rule: '' },
    layout: {
      _note: '[AUTO] 骨架：需人工审校补全 sections/relationships/responsive。',
      scaffold,
      tabs: layoutTabs,
      responsive: { _note: '待审校' },
    },
    elements,
    relationships: { _note: '待人工补全（可复用 pet_detail 的 rel_* 模式）', scaffold: [] },
    interactions,
    features: {},
    data_contracts: {},
    platform_variants: {
      _note: '[AUTO] kIsWeb/Platform 分支检测；allowed 需人工判定。',
      items: platformItems,
    },
    known_gaps: { _note: '待审校', web: [], android: { item: '待用规格复检', gap: '待逐项断言', level: '待定' } },
  };

  // 回填三端路径（从 manifest）
  return spec;
}

/* ─────────── 主流程 ─────────── */
function main() {
  if (!existsSync(MANIFEST)) {
    console.error('缺少 manifest：请先运行 gen_pages_manifest.mjs');
    process.exit(2);
  }
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  const want = arg('pages')?.split(',').filter(Boolean);

  let generated = 0;
  let skipped = 0;
  let refreshed = 0;
  for (const page of manifest.pages) {
    if (page.type !== 'page') continue; // 组件不生成规格
    if (want && !want.includes(page.id)) continue;
    const outPath = join(SPEC_DIR, `${page.id}.spec.json`);
    if (existsSync(outPath)) {
      // 已审校（reviewed）的规格保护，不覆盖；draft 骨架可重新生成刷新
      const existing = JSON.parse(readFileSync(outPath, 'utf8'));
      if (existing.meta?._audit_status === 'reviewed') {
        skipped++;
        continue;
      }
      refreshed++;
    }
    const spec = buildSkeleton(page.id, page.flutter.path);
    if (page.android) spec.meta.related_files.android = page.android.path;
    if (page.web) spec.meta.related_files.web = page.web.path;
    if (page.windows) spec.meta.related_files.windows = page.windows.path;
    if (page.priority) spec.meta.priority_hint = page.priority;
    writeFileSync(outPath, JSON.stringify(spec, null, 2), 'utf8');
    generated++;
  }
  console.log(`[gen-spec] 生成 ${generated} 个规格骨架；刷新 draft ${refreshed}；跳过已审校 ${skipped}`);
  console.log(`[gen-spec] 输出目录：${SPEC_DIR}`);
  console.log(`[gen-spec] 注意：全部为 draft 骨架，须人工审校（补全 sections/relationships + _audit_status=reviewed）`);
}

main();
