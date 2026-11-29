/**
 * 统一搜索核心（SearchCore）生成器 —— 拼音表 / 繁简表 / 契约向量，一次产出双端生成物。
 *
 * 目的（ADR-121）：把「搜索」收敛成一套契约（`docs/kb/pages/搜索统一核心.md`），
 * 各端只做消费。拼音能力此前仅 Web 有（运行时 pinyin-pro）、Android 完全没有；
 * 本生成器把**拼音数据**变成一份可复现的静态表，双端消费同一份数据、同一套算法，
 * 从而保证「同一查询在两端命中同一集合」（L1-016 隔离变化点 / L1-012 同名同义契约）。
 *
 * 产出（全部禁止手改，改数据只改本脚本）：
 *   1. desktop/web/packages/web-app/src/core/search/searchTables.generated.ts
 *   2. android/core/data/src/main/java/com/loyshowdown/core/data/search/SearchTables.kt
 *   3. docs/data/search_contract_vectors.json（人可读，机器可读）
 *   4. desktop/web/packages/web-app/tests/search-contract-vectors.generated.ts
 *   5. android/core/data/src/test/java/com/loyshowdown/core/data/search/SearchContractVectors.kt
 *
 * 数据来源与口径：
 *   - 拼音读音：`pinyin-pro`（web-app 依赖，离线可用），`multiple:true` 取**全部读音**
 *     （多音字查询任一读音都能命中，比单读音表更稳）；'ü' 统一折叠为 'v'（与输入法习惯一致）。
 *   - 字符集：种子数据 / Web 图鉴数据 / 阵容表（性格名）中的全部 CJK 字符
 *     ∪ Rust 繁简表字符（游戏文本域常用字），共约 5.7k 字（≈49KB），
 *     未收录字符不生成拼音（中文子串匹配仍生效，不静默失败）。
 *   - 繁简表：从 `core/battle-ai/src/text_normalize.rs` 的 `TRAD_TO_SIMP`（唯一真相源）解析，
 *     Web 端因此获得与 Android（UniFFI `normalizeTradToSimp`）**逐字一致**的折叠数据。
 *
 * 用法：
 *   node tools/gen_search_assets.mjs           # 生成
 *   node tools/gen_search_assets.mjs --check   # 校验产物是否过期（CI/提交前）
 *
 * ✅ 符合 L1-016（数据单一真相源 + 机械派生）、L2-004（纯数据产物，可独立单测）
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const CHECK = process.argv.includes('--check');

const require = createRequire(resolve(ROOT, 'desktop/web/packages/web-app/package.json'));
const { pinyin } = require('pinyin-pro');

/** CJK 判定（Ext-A / 基本区 / 兼容区 / Ext-B）——只对这些字符生成拼音条目。 */
function isCjk(cp) {
  return (
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x2fa1f)
  );
}

/** 拼音数据与字符集的文本来源（相对仓库根）——新增数据文件时必须登记在此。 */
const PINYIN_TEXT_SOURCES = [
  'assets/seed_data',
  'desktop/web/packages/web-app/public/data',
  'desktop/web/packages/web-app/src/core/lineupTables.generated.json',
];

/** 繁简表唯一真相源（Rust）。 */
const TRAD_TABLE_SOURCE = 'core/battle-ai/src/text_normalize.rs';

// ─────────────────────────── 1. 字符集与拼音表 ───────────────────────────

function collectChars() {
  const chars = new Set();
  const addText = (text) => {
    for (const ch of text) if (isCjk(ch.codePointAt(0))) chars.add(ch);
  };

  const pushDir = (rel) => {
    const dir = resolve(ROOT, rel);
    if (!existsSync(dir)) return;
    for (const name of readdirSorted(dir)) {
      if (!name.endsWith('.json')) continue;
      addText(readFileSync(resolve(dir, name), 'utf8'));
    }
  };

  pushDir(PINYIN_TEXT_SOURCES[0]);
  pushDir(PINYIN_TEXT_SOURCES[1]);
  addText(readFileSync(resolve(ROOT, PINYIN_TEXT_SOURCES[2]), 'utf8'));
  // Rust 繁简表字符（含大量游戏文本域常用字，覆盖用户自造标题/昵称的常见字）
  addText(readFileSync(resolve(ROOT, TRAD_TABLE_SOURCE), 'utf8'));
  return chars;
}

function readdirSorted(dir) {
  // 排序保证生成结果与文件系统顺序无关（可复现）
  return readdirSync(dir).sort();
}

/** 'ü' → 'v'（含带调形式，pinyin-pro 在 toneType none 下只输出 ü，这里一并兜底）。 */
function foldLatinReading(reading) {
  return reading.replace(/[üǖǘǚǜ]/g, 'v');
}

function buildPinyinEntries(chars) {
  const entries = [];
  for (const ch of [...chars].sort((a, b) => a.codePointAt(0) - b.codePointAt(0))) {
    let readings = pinyin(ch, { multiple: true, type: 'array', toneType: 'none' });
    if (!Array.isArray(readings)) readings = [String(readings)];
    readings = [...new Set(readings.map(foldLatinReading).filter((r) => r && r !== ch))];
    if (readings.length === 0) continue;
    entries.push([ch, readings.join(' ')]);
  }
  return entries;
}

// ─────────────────────────── 2. 繁简表 ───────────────────────────

function buildTradEntries() {
  const src = readFileSync(resolve(ROOT, TRAD_TABLE_SOURCE), 'utf8');
  const pairs = [...src.matchAll(/\('(.)', '(.)'\)/g)].map((m) => [m[1], m[2]]);
  const map = new Map();
  for (const [trad, simp] of pairs) if (trad !== simp) map.set(trad, simp);
  return [...map.entries()].sort((a, b) => a[0].codePointAt(0) - b[0].codePointAt(0));
}

// ─────────────────────────── 3. 契约向量 ───────────────────────────

/**
 * 契约向量：双端单测**执行同一份**，任何一端算法漂移即红（L1-016 防分叉）。
 * `fold` 字段 = 该用例注入的繁简折叠表（Android JVM 单测无 .so，注入小表验证「折叠应用于双方」的算法语义）。
 */
const VECTORS = {
  version: 1,
  normalize: [
    { in: '火龙', out: '火龙' },
    { in: '火 龙', out: '火龙' },
    { in: '  火\t龙\n', out: '火龙' },
    { in: 'Ｆull－width１２３', out: 'full-width123' },
    { in: '霹雳\u200B迪迪', out: '霹雳迪迪' },
    { in: '无\u00A0敌', out: '无敌' },
    { in: '無敵戰神DQ', out: '无敌战神dq', fold: { 無: '无', 敵: '敌', 戰: '战' } },
    { in: 'Nü', out: 'nv' },
    { in: 'ＡＢＣ', out: 'abc' },
  ],
  matchField: [
    { field: '火龙', keyword: '龙', match: true },
    { field: '火龙', keyword: 'huolong', match: true },
    { field: '火龙', keyword: 'hl', match: true },
    { field: '火龙', keyword: 'huo', match: true },
    { field: '火龙', keyword: 'huolo', match: true },
    { field: '火龙', keyword: 'long', match: true },
    { field: '超级火龙', keyword: 'huolong', match: true },
    { field: '火龙', keyword: 'hua', match: false },
    { field: '火龙', keyword: '水箭龟', match: false },
    { field: '长耳兔', keyword: 'changertu', match: true },
    { field: '长耳兔', keyword: 'zhangertu', match: true },
    { field: '长耳兔', keyword: 'cet', match: true },
    { field: '重光', keyword: 'chongguang', match: true },
    { field: '重光', keyword: 'zhongguang', match: true },
    { field: '女娲', keyword: 'nvwa', match: true },
    { field: '女娲', keyword: 'nüwa', match: true },
    { field: '无敌战神DQ', keyword: 'wudi', match: true },
    { field: '无敌战神DQ', keyword: 'dq', match: true },
    { field: '无敌战神DQ', keyword: '戰神', match: true, fold: { 戰: '战' } },
    { field: '火 龙', keyword: '火龙', match: true },
    { field: '火 龙', keyword: 'hl', match: true },
    { field: '霹雳\u200B迪迪', keyword: 'pilididi', match: true },
    { field: '数字技能120', keyword: '120', match: true },
    { field: '能力提升（大）', keyword: 'nenglitisheng', match: true },
    { field: '能力提升（大）', keyword: '大', match: true },
    { field: '技能威力', keyword: 'wl', match: true },
    { field: '技能威力', keyword: 'weili', match: true },
    { field: '', keyword: '火', match: false },
    { field: '火龙', keyword: '', match: false },
  ],
  parseKeywords: [
    { query: '火龙 水箭龟', out: ['火龙', '水箭龟'] },
    { query: '火龙,水箭龟', out: ['火龙', '水箭龟'] },
    { query: '火龙，水箭龟、草', out: ['火龙', '水箭龟', '草'] },
    { query: '火龙;水箭龟；草', out: ['火龙', '水箭龟', '草'] },
    { query: '  火龙   火龙  ', out: ['火龙'] },
    { query: 'Ａ Ｂ', out: ['a', 'b'] },
    { query: '', out: [] },
    { query: ' ,，;；、  ', out: [] },
  ],
  filter: [
    {
      name: '单关键词命中',
      items: [
        { id: 'a', fields: ['火龙', '火系'] },
        { id: 'b', fields: ['水箭龟', '水系'] },
      ],
      query: '火龙',
      expect: ['a'],
    },
    {
      name: '多关键词 AND 优先',
      items: [
        { id: 'a', fields: ['火龙', '火系'] },
        { id: 'b', fields: ['火龙草', '草系'] },
      ],
      query: '火龙 草',
      expect: ['b'],
    },
    {
      name: 'AND 空则 OR 回退（命中词数降序，同数保持原序）',
      items: [
        { id: 'a', fields: ['火龙', '火系'] },
        { id: 'b', fields: ['水箭龟', '水系'] },
      ],
      query: '火龙 水',
      expect: ['a', 'b'],
    },
    {
      name: '拼音首字母命中',
      items: [
        { id: 'a', fields: ['火龙', '火系'] },
        { id: 'b', fields: ['水箭龟', '水系'] },
      ],
      query: 'hl',
      expect: ['a'],
    },
    {
      name: '空查询返回全量（原序）',
      items: [
        { id: 'a', fields: ['火龙'] },
        { id: 'b', fields: ['水系'] },
      ],
      query: '  ',
      expect: ['a', 'b'],
    },
    {
      name: '描述字段参与（名称未命中）',
      items: [
        { id: 'a', fields: ['某技能', '对目标造成156点固定伤害'] },
        { id: 'b', fields: ['另一技能', '提升自身物攻'] },
      ],
      query: '156',
      expect: ['a'],
    },
    {
      name: '零宽/全角归一后命中',
      items: [
        { id: 'a', fields: ['霹雳\u200B迪迪'] },
        { id: 'b', fields: ['火龙'] },
      ],
      query: '霹雳迪迪',
      expect: ['a'],
    },
    {
      name: '繁简折叠（查询繁体，字段简体）',
      items: [
        { id: 'a', fields: ['无敌战神'] },
        { id: 'b', fields: ['火龙'] },
      ],
      query: '無敵',
      fold: { 無: '无', 敵: '敌' },
      expect: ['a'],
    },
    {
      name: '缺席字段（null）不炸',
      items: [
        { id: 'a', fields: [null, '火龙'] },
      ],
      query: 'hl',
      expect: ['a'],
    },
  ],
  rank: [
    {
      name: '精确 > 前缀 > 包含',
      fields: [
        { id: 'contains', fields: [['超级火龙', 0]] },
        { id: 'exact', fields: [['火龙', 0]] },
        { id: 'prefix', fields: [['火龙果', 0]] },
      ],
      query: '火龙',
      expectOrder: ['exact', 'prefix', 'contains'],
    },
    {
      name: '字段优先级参与（名称优先于描述）',
      fields: [
        { id: 'desc', fields: [['某技能', 0], ['威力提升火龙', 1]] },
        { id: 'name', fields: [['火龙之力', 0]] },
      ],
      query: '火龙',
      // desc: 描述字段 level=2 → 20+1=21；name: 前缀 level=1 → 10+0=10
      expectOrder: ['name', 'desc'],
    },
    {
      name: 'AND 模式任一关键词全字段未命中 → 落选',
      fields: [
        { id: 'a', fields: [['火龙', 0]] },
        { id: 'b', fields: [['水箭龟', 0]] },
      ],
      query: '火龙 水',
      expectOrder: ['a', 'b'], // AND 空 → OR 回退
    },
  ],
};

// ─────────────────────────── 4. 产物渲染 ───────────────────────────

const PINYIN_TABLE = buildPinyinEntries(collectChars())
  .map(([ch, readings]) => `${ch}:${readings}`)
  .join(';');
const TRAD_TABLE = buildTradEntries()
  .map(([trad, simp]) => `${trad}:${simp}`)
  .join(';');

function header(comments) {
  return comments.map((l) => (l ? `// ${l}` : '//')).join('\n');
}

const READ_ME = [
  '由 tools/gen_search_assets.mjs 生成，禁止手改（改数据请改生成器后重跑）。',
  '重跑：node tools/gen_search_assets.mjs ｜ 校验：node tools/gen_search_assets.mjs --check',
  '',
  '数据口径（ADR-121 统一搜索核心）：',
  '- PINYIN_TABLE：字符 → 全部读音（空格分隔，多音字全收；ü 折叠为 v）',
  '- TRAD_TABLE：繁体字 → 简体字（源自 core/battle-ai/src/text_normalize.rs 唯一真相源）',
];

const webTables = `${header(READ_ME)}

/** 拼音表条目数 / 繁简表条目数 / 数据指纹（生成时统计，供自检与文档引用）。 */
export const SEARCH_TABLES_META = {
  pinyinEntries: ${PINYIN_TABLE.split(';').length},
  tradEntries: ${TRAD_TABLE.split(';').length},
  pinyinBytes: ${Buffer.byteLength(PINYIN_TABLE, 'utf8')},
  generatedBy: 'tools/gen_search_assets.mjs',
} as const;

/** 字符 → '读音1 读音2'（';' 分隔条目，':' 分隔字符与读音）。 */
export const PINYIN_TABLE = '${PINYIN_TABLE}';

/** 繁体字 → 简体字（';' 分隔条目，':' 分隔，唯一真相源见文件头）。 */
export const TRAD_SIMP_TABLE = '${TRAD_TABLE}';
`;

/** Kotlin 单条字符串常量安全预算（DEX modified-UTF8 上限 65535 字节，astral 字符 6 字节/个）。 */
const KOTLIN_CHUNK_BYTES = 24000;

/** 估算 DEX modified-UTF8 字节数（BMP 非 ASCII 3 字节、ASCII 1 字节、astral 代理对 6 字节）。 */
function dexBytes(text) {
  let total = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    total += cp < 0x80 ? 1 : cp > 0xffff ? 6 : 3;
  }
  return total;
}

function kotlinChunks(name, text) {
  const chunks = [];
  let current = '';
  let bytes = 0;
  for (const ch of text) {
    const size = dexBytes(ch);
    if (bytes + size > KOTLIN_CHUNK_BYTES) {
      chunks.push(current);
      current = '';
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  if (current) chunks.push(current);
  return chunks;
}

function kotlinChunkConstants(name, text) {
  return kotlinChunks(name, text)
    .map((c, i) => `    private const val ${name}_${i} = "${c}"`)
    .join('\n');
}

function kotlinConcat(name, text) {
  return kotlinChunks(name, text)
    .map((_, i) => `            append(${name}_${i})`)
    .join('\n');
}

const kotlinTables = `package com.loyshowdown.core.data.search

/*
${READ_ME.map((l) => ` * ${l}`).join('\n').replace(/^ \* $/gm, ' *')}
 *
 * ✅ 符合 L1-012（跨语言同名同义契约）、L1-016（数据单一真相源 + 机械派生）
 */
internal object SearchTables {

    const val PINYIN_ENTRIES = ${PINYIN_TABLE.split(';').length}
    const val TRAD_ENTRIES = ${TRAD_TABLE.split(';').length}

${kotlinChunkConstants('PINYIN', PINYIN_TABLE)}

${kotlinChunkConstants('TRAD', TRAD_TABLE)}

    val PINYIN_TABLE: String by lazy {
        buildString {
${kotlinConcat('PINYIN', PINYIN_TABLE)}
        }
    }

    val TRAD_SIMP_TABLE: String by lazy {
        buildString {
${kotlinConcat('TRAD', TRAD_TABLE)}
        }
    }
}
`;

const vectorsJson = `${JSON.stringify(VECTORS, null, 2)}\n`;

const vectorsTs = `${header([
  '由 tools/gen_search_assets.mjs 生成，禁止手改。',
  '契约向量（ADR-121）：双端单测执行同一份，见 docs/data/search_contract_vectors.json。',
])}

export const SEARCH_CONTRACT_VECTORS = ${JSON.stringify(VECTORS, null, 2)} as const;
`;

/** Kotlin 侧向量：用 JSON 原样内联（测试端用 gson 解析），保证与 Web 逐字节一致。 */
const vectorsKt = `package com.loyshowdown.core.data.search

${header([
  '由 tools/gen_search_assets.mjs 生成，禁止手改。',
  '契约向量（ADR-121）：与 docs/data/search_contract_vectors.json / Web 测试同一份。',
])}
internal object SearchContractVectors {

    /** 契约向量 JSON（原始文本，测试端用 gson 解析）。 */
    val JSON: String = """${vectorsJson.trimEnd()}"""
}
`;

// ─────────────────────────── 5. 写出 / 校验 ───────────────────────────

const OUTPUTS = [
  ['desktop/web/packages/web-app/src/core/search/searchTables.generated.ts', webTables],
  ['android/core/data/src/main/java/com/loyshowdown/core/data/search/SearchTables.kt', kotlinTables],
  ['docs/data/search_contract_vectors.json', vectorsJson],
  ['desktop/web/packages/web-app/tests/search-contract-vectors.generated.ts', vectorsTs],
  [
    'android/core/data/src/test/java/com/loyshowdown/core/data/search/SearchContractVectors.kt',
    vectorsKt,
  ],
];

let stale = 0;
for (const [rel, content] of OUTPUTS) {
  const abs = resolve(ROOT, rel);
  const normalized = content.replace(/\r\n/g, '\n');
  if (CHECK) {
    const current = existsSync(abs) ? readFileSync(abs, 'utf8').replace(/\r\n/g, '\n') : null;
    if (current !== normalized) {
      console.error(`✗ 产物过期：${rel}（跑 node tools/gen_search_assets.mjs 重新生成）`);
      stale += 1;
    } else {
      console.log(`✓ ${rel}`);
    }
  } else {
    writeFileSync(abs, normalized, 'utf8');
    console.log(`写入 ${rel}`);
  }
}

if (CHECK && stale > 0) process.exit(1);
if (CHECK) console.log('搜索资产产物均为最新。');
else console.log(`完成：拼音 ${PINYIN_TABLE.split(';').length} 字 / 繁简 ${TRAD_TABLE.split(';').length} 对。`);
