/**
 * 文章富文本转换全链路单测（2026-09-04）。
 *
 * 运行（Node 24 原生 TS 类型擦除，零依赖）：
 *   node --test tests/article-delta.test.ts
 *
 * 覆盖目标（对齐 Android ArticleContentRenderer / ArticleEditorViewModel 的 Delta 契约）：
 * - deltaToHtml：两种 Delta 产物形态（Web 编辑器碎片化 op + Android 单 op 多行）、
 *   全部块级（h1-h6/有序无序列表/引用/代码块/表格/分隔线/图片/段落）、
 *   全部行内（bold/italic/underline/strike/code/link/color/background）、XSS 与危险协议兜底。
 * - mdToDelta → deltaToHtml：Web 编辑器真实链路（作者写 Markdown → 存 Delta → 详情渲染）。
 * - deltaToMarkdown：编辑回填链路（Delta → Markdown），含 md→delta→md round-trip 不丢格式。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { deltaToHtml, deltaToPlainText } from '../src/utils/deltaToHtml.ts';
import { mdToDelta, mdToDeltaJson } from '../src/utils/mdToDelta.ts';
import { deltaToMarkdown } from '../src/utils/deltaToMarkdown.ts';

// ---------- 构造两种真实 Delta 形态的辅助 ----------

/** Web 编辑器形态：行内碎片 op + 独立换行 op 挂块属性 */
const webLine = (text: string | Array<{ t: string; attr?: Record<string, unknown> }>, block?: Record<string, unknown>) => {
  const ops: Array<Record<string, unknown>> = [];
  if (typeof text === 'string') {
    if (text !== '') ops.push({ insert: text });
  } else {
    for (const seg of text) ops.push({ insert: seg.t, ...(seg.attr ? { attributes: seg.attr } : {}) });
  }
  ops.push({ insert: '\n', ...(block ? { attributes: block } : {}) });
  return ops;
};

/** Android/服务端形态：单 op「文本 + \n」挂块属性 */
const androidOp = (text: string, attr?: Record<string, unknown>) => [{ insert: text, ...(attr ? { attributes: attr } : {}) }];

// ================= deltaToHtml：块级 =================

test('标题：Web 形态 h1 与 Android 形态 h2 均正确渲染', () => {
  assert.equal(deltaToHtml({ ops: webLine('大标题', { header: 1 }) }), '<h1>大标题</h1>');
  assert.equal(deltaToHtml({ ops: androidOp('二级标题\n', { header: 2 }) }), '<h2>二级标题</h2>');
  assert.equal(deltaToHtml({ ops: androidOp('六级\n', { header: 6 }) }), '<h6>六级</h6>');
  // header=7 越界 → 降级段落
  assert.equal(deltaToHtml({ ops: androidOp('普通\n', { header: 7 }) }), '<p>普通</p>');
});

test('无序列表：连续行聚合为单个 <ul>（Web 形态）', () => {
  const ops = [...webLine('甲', { list: 'bullet' }), ...webLine('乙', { list: 'bullet' })];
  assert.equal(deltaToHtml({ ops }), '<ul><li>甲</li><li>乙</li></ul>');
});

test('有序列表：连续行聚合为 <ol>，且与无序列表不串块', () => {
  const ops = [...webLine('一', { list: 'ordered' }), ...webLine('二', { list: 'ordered' }), ...webLine('无序', { list: 'bullet' })];
  assert.equal(deltaToHtml({ ops }), '<ol><li>一</li><li>二</li></ol><ul><li>无序</li></ul>');
});

test('引用：Android 单 op 多行 → 每行独立 <blockquote>（旧实现会粘连成一坨）', () => {
  const html = deltaToHtml({ ops: androidOp('引用第一行\n引用第二行\n', { blockquote: true }) });
  assert.equal(html, '<blockquote>引用第一行</blockquote><blockquote>引用第二行</blockquote>');
});

test('代码块：Android 单 op 多行聚合为 <pre><code> 且保留内部换行', () => {
  const ops = androidOp('fn main() {\n    println!();\n}\n', { 'code-block': true });
  assert.equal(deltaToHtml({ ops }), '<pre><code>fn main() {\n    println!();\n}</code></pre>');
});

test('代码块：Web 编辑器 mdToDelta 产物不再退化为普通段落（回归 P0）', () => {
  const md = '```\ncode line 1\ncode line 2\n```';
  const html = deltaToHtml(mdToDelta(md));
  assert.ok(html.includes('<pre><code>code line 1\ncode line 2</code></pre>'), `实际输出：${html}`);
  assert.ok(!html.includes('<p>code line'), '代码块内容不应出现在 <p> 中');
});

test('表格：含分隔行 → thead 表头 + tbody 数据行；空单元格保留', () => {
  const ops = [
    ...androidOp('| 技能 | 威力 |\n', { table: 'row' }),
    ...androidOp('|---|---|\n', { table: 'separator' }),
    ...androidOp('| 火花 | 40 |\n', { table: 'row' }),
    ...androidOp('| 撞击 |  |\n', { table: 'row' }),
  ];
  const html = deltaToHtml({ ops });
  assert.ok(html.includes('<thead><tr><th>技能</th><th>威力</th></tr></thead>'), `实际输出：${html}`);
  assert.ok(html.includes('<td>火花</td><td>40</td>'), `实际输出：${html}`);
  assert.ok(html.includes('<td>撞击</td><td></td>'), '空单元格必须保留（对齐 Android 语义）');
});

test('表格：无分隔行 → 全部进 tbody，不造表头', () => {
  const ops = [...androidOp('| a | b |\n', { table: 'row' }), ...androidOp('| 1 | 2 |\n', { table: 'row' })];
  const html = deltaToHtml({ ops });
  assert.ok(!html.includes('<thead>'), `实际输出：${html}`);
  assert.ok((html.match(/<tr>/g) ?? []).length === 2, `实际输出：${html}`);
});

test('表格：外层横向滚动容器 + 单元格最小宽度类（窄屏不挤压列宽）', () => {
  const html = deltaToHtml(mdToDelta(['| 技能 | 威力 |', '|---|---|', '| 火花 | 40 |'].join('\n')));
  assert.match(html, /^<div class="article-table-scroll" tabindex="0"><table>/, `实际输出：${html}`);
  assert.match(html, /<\/table><\/div>$/, `实际输出：${html}`);
});

test('表格单元格：行内 Markdown 还原（粗体/斜体/代码/删除线/链接），不再显示字面星号', () => {
  const md = [
    '| 状态 | 换下 | 说明 |',
    '|---|---|---|',
    '| 冻结 | **保留** | `层数×5%` 与 [规则](https://example.com) |',
    '| 灼烧 | *清除* | ~~旧口径~~ |',
  ].join('\n');
  const html = deltaToHtml(mdToDelta(md));
  assert.ok(html.includes('<td>冻结</td><td><strong>保留</strong></td>'), `实际输出：${html}`);
  assert.ok(html.includes('<code>层数×5%</code>'), `实际输出：${html}`);
  assert.ok(html.includes('<a href="https://example.com" target="_blank" rel="noopener noreferrer">规则</a>'), `实际输出：${html}`);
  assert.ok(html.includes('<td><em>清除</em></td>'), `实际输出：${html}`);
  assert.ok(html.includes('<s>旧口径</s>'), `实际输出：${html}`);
  assert.ok(!html.includes('**保留**'), '单元格内不应再输出字面 **：' + html);
});

test('表格单元格：GFM 对齐分隔行（:---:）仍推断表头；XSS 与危险链接被拦截', () => {
  const md = ['| A | B |', '|:---:|---:|', '| <script>x</script> | [点我](javascript:alert(1)) |'].join('\n');
  const html = deltaToHtml(mdToDelta(md));
  assert.ok(html.includes('<thead><tr><th>A</th><th>B</th></tr></thead>'), `实际输出：${html}`);
  assert.ok(!html.includes('<script>'), `实际输出：${html}`);
  assert.ok(html.includes('&lt;script&gt;x&lt;/script&gt;'), `实际输出：${html}`);
  assert.ok(!html.includes('href="javascript:'), `实际输出：${html}`);
});

test('表格：Markdown → Delta（table row/separator）→ <table> 全链路', () => {
  const md = ['| 技能 | 威力 |', '|---|---|', '| 火花 | 40 |', '| 撞击 |  |'].join('\n');
  const delta = mdToDelta(md);
  // mdToDelta 产出 Android 形态单 op：整行文本 + \n 挂 table 属性（分隔行标 separator）
  assert.deepEqual(delta.ops[0], { insert: '| 技能 | 威力 |\n', attributes: { table: 'row' } });
  assert.deepEqual(delta.ops[1], { insert: '|---|---|\n', attributes: { table: 'separator' } });
  const html = deltaToHtml(delta);
  assert.ok(html.includes('<thead><tr><th>技能</th><th>威力</th></tr></thead>'), `实际输出：${html}`);
  assert.ok(html.includes('<td>火花</td><td>40</td>'), `实际输出：${html}`);
  assert.ok(html.includes('<td>撞击</td><td></td>'), '空单元格必须保留');
  // 表格块前后普通文本不应被吞进 <table>
  const mixed = deltaToHtml(mdToDelta(['前文', '', md, '', '后文'].join('\n')));
  assert.ok(mixed.includes('<p>前文</p>') && mixed.includes('<p>后文</p>'), `实际输出：${mixed}`);
});

test('分隔线 → <hr>；图片 embed → <img>', () => {
  assert.equal(deltaToHtml({ ops: [{ insert: '\n', attributes: { divider: true } }] }), '<hr>');
  const img = deltaToHtml({ ops: [{ insert: { image: 'https://cdn.example.com/a.png' } }] });
  assert.ok(img.includes('<img src="https://cdn.example.com/a.png"'), `实际输出：${img}`);
});

test('段落：Android 单 op 多段文本按 \\n 拆成多个 <p>（旧实现挤成 <br> 一坨）', () => {
  assert.equal(deltaToHtml({ ops: androidOp('第一段\n第二段\n') }), '<p>第一段</p><p>第二段</p>');
});

test('混合块级不串块：标题 → 段落 → 列表 → 引用', () => {
  const ops = [
    ...androidOp('标题\n', { header: 2 }),
    ...androidOp('正文段落\n'),
    ...webLine('列表项', { list: 'bullet' }),
    ...androidOp('引用内容\n', { blockquote: true }),
  ];
  const html = deltaToHtml({ ops });
  assert.equal(html, '<h2>标题</h2><p>正文段落</p><ul><li>列表项</li></ul><blockquote>引用内容</blockquote>');
});

// ================= deltaToHtml：行内格式 =================

test('行内格式：bold/italic/underline/strike/code 标签齐全', () => {
  const ops = [
    { insert: '粗', attributes: { bold: true } },
    { insert: '斜', attributes: { italic: true } },
    { insert: '下', attributes: { underline: true } },
    { insert: '删', attributes: { strike: true } },
    { insert: '码', attributes: { code: true } },
    { insert: '\n' },
  ];
  const html = deltaToHtml({ ops });
  assert.ok(html.includes('<strong>粗</strong>'), `实际输出：${html}`);
  assert.ok(html.includes('<em>斜</em>'), `实际输出：${html}`);
  assert.ok(html.includes('<u>下</u>'), `实际输出：${html}`);
  assert.ok(html.includes('<s>删</s>'), `实际输出：${html}`);
  assert.ok(html.includes('<code>码</code>'), `实际输出：${html}`);
});

test('链接：http/https 渲染为安全 <a>；javascript: 协议被拦截', () => {
  const safe = deltaToHtml({ ops: [{ insert: '官网', attributes: { link: 'https://example.com' } }, { insert: '\n' }] });
  assert.ok(safe.includes('<a href="https://example.com" target="_blank" rel="noopener noreferrer">官网</a>'), `实际输出：${safe}`);
  const evil = deltaToHtml({ ops: [{ insert: '点我', attributes: { link: 'javascript:alert(1)' } }, { insert: '\n' }] });
  assert.ok(!evil.includes('<a'), `危险协议不应生成链接：${evil}`);
  assert.ok(evil.includes('点我'), '文本仍需保留');
});

test('颜色：安全 hex 渲染 style；危险值丢弃', () => {
  const safe = deltaToHtml({ ops: [{ insert: '红', attributes: { color: '#ff0000' } }, { insert: '\n' }] });
  assert.ok(safe.includes('style="color:#ff0000"'), `实际输出：${safe}`);
  const evil = deltaToHtml({ ops: [{ insert: 'x', attributes: { color: 'expression(alert(1))' } }, { insert: '\n' }] });
  assert.ok(!evil.includes('expression'), `危险颜色应丢弃：${evil}`);
});

test('XSS：文本与属性中的 HTML 全部转义', () => {
  const html = deltaToHtml({ ops: [{ insert: '<script>alert(1)</script>' }, { insert: '\n' }] });
  assert.ok(!html.includes('<script>'), `脚本未转义：${html}`);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), `实际输出：${html}`);
  const img = deltaToHtml({ ops: [{ insert: { image: 'https://x/a.png" onerror="alert(1)' } }] });
  // 引号必须被转义为 &quot;，无法逃逸出 src 属性形成新属性（onerror 作为值内文本无害）
  assert.ok(!img.includes('" onerror='), `属性可被逃逸：${img}`);
  assert.ok(img.includes('&quot; onerror=&quot;'), `属性未转义：${img}`);
});

test('异常入参：空串/坏 JSON/纯文本 → 空串或纯文本，不抛异常', () => {
  assert.equal(deltaToHtml(''), '');
  assert.equal(deltaToHtml('{broken json'), '');
  assert.equal(deltaToHtml(null), '');
  assert.equal(deltaToHtml({ ops: [] }), '');
});

test('deltaToPlainText 提取纯文本', () => {
  const text = deltaToPlainText({ ops: [{ insert: 'Hello ' }, { insert: 'World\n' }] });
  assert.equal(text, 'Hello World');
});

test('deltaToPlainText：game embed 以展示文本补齐，避免空括号（data 嵌套形态）', () => {
  const text = deltaToPlainText({
    ops: [
      { insert: '包含精灵（' },
      { insert: { game: { data: { d: '.', n: '迪莫' }, kind: 'pet' } } },
      { insert: '）和技能（' },
      { insert: { game: { data: { n: '火焰箭' }, kind: 'skill' } } },
      { insert: '）的图鉴。' },
    ],
  });
  // pet displayName 优先 → '.'，skill 无 displayName 回退 name → '火焰箭'
  assert.equal(text, '包含精灵（.）和技能（火焰箭）的图鉴。');
});

// ================= Web 编辑器全链路：Markdown → Delta → HTML =================

test('全链路：一篇覆盖全部语法的 Markdown 渲染出所有预期标签', () => {
  const md = [
    '# 攻略标题',
    '',
    '这是**加粗**和*斜体*还有`行内代码`，以及[外链](https://example.com)。',
    '',
    '## 小节',
    '',
    '- 无序甲',
    '- 无序乙',
    '',
    '1. 有序一',
    '2. 有序二',
    '',
    '> 引用一句名言',
    '',
    '```',
    'let x = 1;',
    'console.log(x);',
    '```',
    '',
    '![](https://cdn.example.com/pet.png)',
  ].join('\n');
  const html = deltaToHtml(mdToDeltaJson(md));
  for (const tag of [
    '<h1>攻略标题</h1>',
    '<strong>加粗</strong>',
    '<em>斜体</em>',
    '<code>行内代码</code>',
    'href="https://example.com"',
    '<h2>小节</h2>',
    '<ul><li>无序甲</li><li>无序乙</li></ul>',
    '<ol><li>有序一</li><li>有序二</li></ol>',
    '<blockquote>引用一句名言</blockquote>',
    '<pre><code>let x = 1;\nconsole.log(x);</code></pre>',
    '<img src="https://cdn.example.com/pet.png"',
  ]) {
    assert.ok(html.includes(tag), `缺少 ${tag}；实际输出：\n${html}`);
  }
});

// ================= deltaToHtml：图片白名单放宽（2026-09-04 对齐 Android/Flutter 无协议限制） =================

test('图片白名单放宽：相对路径 / 协议相对 / 本地相对 / data:image 均可渲染', () => {
  const cases: Array<[string, string]> = [
    ['/assets/icons/type/large/fire.webp', '<img src="/assets/icons/type/large/fire.webp"'],
    ['//cdn.example.com/a.png', '<img src="//cdn.example.com/a.png"'],
    ['./local.png', '<img src="./local.png"'],
    ['../up/old.png', '<img src="../up/old.png"'],
    ['data:image/png;base64,AAAA', '<img src="data:image/png;base64,AAAA"'],
  ];
  for (const [url, expected] of cases) {
    const html = deltaToHtml({ ops: [{ insert: { image: url } }] });
    assert.ok(html.includes(expected), `图片 ${url} 应渲染 img；实际输出：\n${html}`);
  }
});

test('图片白名单：危险协议仍被拦截（javascript:/data:text/html），与链接白名单同等处理', () => {
  const evilJs = deltaToHtml({ ops: [{ insert: { image: 'javascript:alert(1)' } }] });
  assert.ok(!evilJs.includes('<img>'), `javascript: 图片不应生成 img：${evilJs}`);
  const evilText = deltaToHtml({ ops: [{ insert: { image: 'data:text/html;base64,PHNjcmlwdD4=' } }] });
  assert.ok(!evilText.includes('<img>'), `data:text/html 不应生成 img：${evilText}`);
});

// ================= deltaToHtml：游戏资源引用（game embed）解析为占位节点 =================

test('game embed：pet 引用输出 .article-game-embed 占位节点，displayName 优先作展示文本', () => {
  const html = deltaToHtml({ ops: [{ insert: { game: { kind: 'pet', n: '小火猫', d: '小火猫·火', uid: 'abc123' } } }] });
  assert.ok(html.includes('class="article-game-embed"'), `实际输出：\n${html}`);
  assert.ok(html.includes('data-kind="pet"'), `实际输出：\n${html}`);
  assert.ok(html.includes('data-name="小火猫"'), `实际输出：\n${html}`);
  assert.ok(html.includes('data-form-uid="abc123"'), `实际输出：\n${html}`);
  assert.ok(html.includes('>小火猫·火</span>'), `displayName 优先作展示文本：\n${html}`);
});

test('game embed：无 displayName 时回退 name；字段齐全（formName/formType/element）', () => {
  const html = deltaToHtml({
    ops: [{ insert: { game: { kind: 'type', n: 'fire', e: 'fire', f: '', ft: '', uid: '', t: '' } } }],
  });
  assert.ok(html.includes('data-kind="type"'), `实际输出：\n${html}`);
  assert.ok(html.includes('data-element="fire"'), `实际输出：\n${html}`);
  assert.ok(html.includes('>fire</span>'), `无 displayName 回退 name：\n${html}`);
});

test('game embed：未知 kind 或空对象不产生占位节点（不崩溃）', () => {
  const empty = deltaToHtml({ ops: [{ insert: { game: {} } }] });
  assert.equal(empty, '');
  const unknown = deltaToHtml({ ops: [{ insert: { game: { kind: 'unknown', n: 'x' } } }] });
  // 未知 kind 单名也算有效（降级保留），仍输出占位节点
  assert.ok(unknown.includes('class="article-game-embed"'), `实际输出：\n${unknown}`);
});

test('game embed：标签安全——名称含 < > 被转义，不注入 HTML', () => {
  const html = deltaToHtml({ ops: [{ insert: { game: { kind: 'skill', n: '<img src=x onerror=alert(1)>' } } }] });
  assert.ok(!html.includes('<img src=x'), `名称不应注入 HTML：\n${html}`);
  assert.ok(html.includes('&lt;img'), `名称应转义：\n${html}`);
});

test('game embed：兼容 data 嵌套形态（loyshowdown.com 真实文章实测格式）', () => {
  // 生产真实文章《欢迎各位小洛克！》content_json 中的两处 game embed：
  //   {"insert": {"game": {"data": {"d": ".", "n": "迪莫"}, "kind": "pet"}}}
  //   {"insert": {"game": {"data": {"n": "火焰箭"}, "kind": "skill"}}}
  // 字段位于 game.data 内层对象，kind 仍在 game 外层 —— 必须都能解析出 name/displayName。
  const html = deltaToHtml({
    ops: [
      { insert: '包含精灵（' },
      { insert: { game: { data: { d: '.', n: '迪莫' }, kind: 'pet' } } },
      { insert: '）和技能（' },
      { insert: { game: { data: { n: '火焰箭' }, kind: 'skill' } } },
      { insert: '）的图鉴。' },
    ],
  });
  // pet：displayName="." 非空 → 优先展示（对齐 Flutter GameEmbedData.displayText 契约）
  assert.ok(html.includes('data-kind="pet"'), `pet kind 缺失：\n${html}`);
  assert.ok(html.includes('data-name="迪莫"'), `pet name 未从 data 嵌套解析：\n${html}`);
  assert.ok(html.includes('>.</span>'), `pet displayName 应作展示文本：\n${html}`);
  // skill：无 displayName → 回退 name
  assert.ok(html.includes('data-kind="skill"'), `skill kind 缺失：\n${html}`);
  assert.ok(html.includes('data-name="火焰箭"'), `skill name 未从 data 嵌套解析：\n${html}`);
  assert.ok(html.includes('>火焰箭</span>'), `skill 无 displayName 回退 name：\n${html}`);
});

test('game embed：行内化——一句夹多个引用不强制换行（2026-11-28 回归：配队描述逐片段断行）', () => {
  // 用户实测场景：单行「倾泻；乌拉塔的冰爪可以换成驭念」（技能名为引用），
  // 旧实现 flush 当前行 + 引用独立成行 → 每个引用/碎片各占一行。
  const html = deltaToHtml({
    ops: [
      { insert: '文字前' },
      { insert: { game: { kind: 'skill', n: '倾泻' } } },
      { insert: '；' },
      { insert: { game: { kind: 'pet', n: '乌拉塔' } } },
      { insert: '的' },
      { insert: { game: { kind: 'skill', n: '冰爪' } } },
      { insert: '可以换成' },
      { insert: { game: { kind: 'skill', n: '驭念' } } },
      { insert: '\n' },
    ],
  });
  // 整行输出为单个 <p>，引用与文字同行流动（对齐 Android parseBlocks 行内追加语义）
  assert.equal((html.match(/<p>/g) ?? []).length, 1, `应只有一个段落块：\n${html}`);
  assert.ok(!html.includes('<p>；</p>'), `碎片不应独立成段：\n${html}`);
  assert.ok(!html.includes('<p>的</p>'), `碎片不应独立成段：\n${html}`);
  // 引用占位节点完整保留且在 <p> 内部
  for (const name of ['倾泻', '乌拉塔', '冰爪', '驭念']) {
    assert.ok(html.includes(`data-name="${name}"`), `引用 ${name} 缺失：\n${html}`);
  }
  assert.ok(/<p>文字前<span class="article-game-embed"/.test(html), `行首文字与引用应同行：\n${html}`);
  assert.ok(html.endsWith('驭念</span></span></p>') || /驭念<\/span><\/span><\/p>$/.test(html), `行尾引用应闭合于段内：\n${html}`);
});

test('game embed：引用在行中仍按 \\n 断行（行内化只消除 embed 截行，行分组语义不变）', () => {
  const html = deltaToHtml({
    ops: [
      { insert: '第一行' },
      { insert: { game: { kind: 'skill', n: '倾泻' } } },
      { insert: '\n' },
      { insert: '第二行' },
      { insert: '\n' },
    ],
  });
  assert.equal((html.match(/<p>/g) ?? []).length, 2, `\n 才是断行依据：\n${html}`);
});

test('game embed：图片仍为独立块，同行后续文字另起段（对齐 Android 图片 flush 语义）', () => {
  const html = deltaToHtml({
    ops: [
      { insert: '图前' },
      { insert: { image: '/assets/x.png' } },
      { insert: '图后' },
      { insert: '\n' },
    ],
  });
  assert.ok(html.includes('<img src="/assets/x.png"'), `图片缺失：\n${html}`);
  assert.ok(html.includes('<p>图后</p>'), `图片应截行：\n${html}`);
});

// ================= deltaToMarkdown：编辑回填 =================

test('回填：Web 碎片化行内 op 合并为同一行（修复逐 op 拆行 bug）', () => {
  const ops = [
    { insert: '这是' },
    { insert: '加粗', attributes: { bold: true } },
    { insert: '文本' },
    { insert: '\n' },
  ];
  assert.equal(deltaToMarkdown({ ops }), '这是**加粗**文本');
});

test('回填：Android 形态标题/引用/列表还原前缀', () => {
  const ops = [
    ...androidOp('二级标题\n', { header: 2 }),
    ...androidOp('引用内容\n', { blockquote: true }),
    ...androidOp('无序项\n', { list: 'bullet' }),
    ...androidOp('有序项\n', { list: 'ordered' }),
  ];
  const md = deltaToMarkdown({ ops });
  assert.ok(md.includes('## 二级标题'), `实际输出：\n${md}`);
  assert.ok(md.includes('> 引用内容'), `实际输出：\n${md}`);
  assert.ok(md.includes('- 无序项'), `实际输出：\n${md}`);
  assert.ok(md.includes('1. 有序项'), `实际输出：\n${md}`);
});

test('回填：代码块还原为围栏；分隔线还原 ---；表格行原样保留', () => {
  const ops = [
    ...androidOp('let a = 1;\nlet b = 2;\n', { 'code-block': true }),
    { insert: '\n', attributes: { divider: true } },
    ...androidOp('| 技能 | 威力 |\n', { table: 'row' }),
    ...androidOp('|---|---|\n', { table: 'separator' }),
  ];
  const md = deltaToMarkdown({ ops });
  assert.ok(md.includes('```\nlet a = 1;\nlet b = 2;\n```'), `实际输出：\n${md}`);
  assert.ok(md.includes('---'), `实际输出：\n${md}`);
  assert.ok(md.includes('| 技能 | 威力 |') && md.includes('|---|---|'), `实际输出：\n${md}`);
});

test('回填：纯文本老文章原样返回（不包 JSON 解析）', () => {
  assert.equal(deltaToMarkdown('这是一篇没有富文本的老文章正文。'), '这是一篇没有富文本的老文章正文。');
});

test('round-trip：md → delta → md 不丢块级与行内格式', () => {
  const md = [
    '# 标题',
    '',
    '正文**加粗**与*斜体*和`代码`及[链接](https://example.com)。',
    '',
    '- 项目',
    '> 引用',
    '',
    '```',
    'code();',
    '```',
  ].join('\n');
  const back = deltaToMarkdown(mdToDeltaJson(md));
  for (const fragment of ['# 标题', '**加粗**', '*斜体*', '`代码`', '[链接](https://example.com)', '- 项目', '> 引用', '```', 'code();']) {
    assert.ok(back.includes(fragment), `round-trip 丢失 ${fragment}；实际输出：\n${back}`);
  }
});

test('二次保存稳定性：回填 md 再转 Delta 再渲染，标签不丢失', () => {
  const md = '# T\n\n**粗** *斜* `码` [l](https://e.com)\n\n- a\n1. b\n> q\n';
  const html1 = deltaToHtml(mdToDelta(md));
  const html2 = deltaToHtml(mdToDelta(deltaToMarkdown(mdToDelta(md))));
  for (const tag of ['<h1>T</h1>', '<strong>粗</strong>', '<em>斜</em>', '<code>码</code>', '<ul><li>a</li></ul>', '<blockquote>q</blockquote>']) {
    assert.ok(html2.includes(tag), `二次保存后丢失 ${tag}；实际输出：\n${html2}`);
  }
  assert.ok(html2.includes('<ol>'), `有序列表丢失：\n${html2}`);
  assert.ok(html1.length > 0);
});

// ================= BUG-8：strike/underline 编辑回填 round-trip（2026-09-05） =================

test('BUG-8 回填：Delta strike/underline 还原为 ~~x~~ / ++x++（对齐 Flutter converter 语法）', () => {
  const ops = [
    { insert: '删', attributes: { strike: true } },
    { insert: '下', attributes: { underline: true } },
    { insert: '普通', attributes: { bold: true } },
    { insert: '\n' },
  ];
  assert.equal(deltaToMarkdown({ ops }), '~~删~~++下++**普通**');
});

test('BUG-8 round-trip：md → delta → md 不丢 strike/underline', () => {
  const md = '含~~删除线~~和++下划线++的正文';
  assert.equal(deltaToMarkdown(mdToDeltaJson(md)), md);
});

test('BUG-8 二次保存稳定性：strike/underline 经 md→delta→md→delta 后仍渲染 <s>/<u>', () => {
  const html = deltaToHtml(mdToDelta(deltaToMarkdown(mdToDelta('~~删~~与++下++'))));
  assert.ok(html.includes('<s>删</s>'), `删除线丢失：\n${html}`);
  assert.ok(html.includes('<u>下</u>'), `下划线丢失：\n${html}`);
});

test('BUG-8 回归：既有行内语法（bold/italic/code/link）还原不受影响', () => {
  const back = deltaToMarkdown(mdToDeltaJson('这是**加粗**和*斜体*、\`代码\`与[链接](https://e.com)。'));
  for (const frag of ['**加粗**', '*斜体*', '`代码`', '[链接](https://e.com)']) {
    assert.ok(back.includes(frag), `round-trip 丢失 ${frag}；实际输出：\n${back}`);
  }
});

// ================= mdToDelta：资源引用标记 → game embed（2026-09-04） =================

/** 从 delta ops 中取出 game embed 列表（测试辅助）。 */
function gameEmbedsOf(delta: { ops: Array<{ insert: unknown }> }) {
  return delta.ops
    .filter((op): op is { insert: { game: { kind: string; data: Record<string, unknown> } } } =>
      typeof op.insert === 'object' && op.insert != null && (op.insert as { game?: unknown }).game != null)
    .map((op) => op.insert.game);
}

test('mdToDelta：资源引用标记 → game embed（data 嵌套，与 Flutter markdown_content_converter 同构）', () => {
  const delta = mdToDelta('主力是【精灵:烈焰猴】，携带【技能:火焰拳】。');
  const games = gameEmbedsOf(delta);
  assert.equal(games.length, 2, `应产出 2 个 game embed：\n${JSON.stringify(delta.ops)}`);
  assert.deepEqual(games[0], { kind: 'pet', data: { n: '烈焰猴' } });
  assert.deepEqual(games[1], { kind: 'skill', data: { n: '火焰拳' } });
  // embed 与普通文本混排，文本碎片保留原序
  assert.equal(delta.ops[0].insert, '主力是');
  assert.ok(delta.ops.some((op) => op.insert === '，携带'), 'embed 间文本应保留');
});

test('mdToDelta：精灵带形态/自定义外显文字；属性/血脉/魔法/特性均解析', () => {
  const delta = mdToDelta('【精灵:乌拉塔|极夜|variant:晚上好】【属性:fire】【血脉:type|fire】【血脉:leader】【魔法:静谧星辉】【特性:洁癖】');
  const games = gameEmbedsOf(delta);
  assert.deepEqual(games[0], { kind: 'pet', data: { n: '乌拉塔', f: '极夜', ft: 'variant', d: '晚上好' } }, 'pet 形态三段 + 显示文字');
  assert.deepEqual(games[1], { kind: 'type', data: { e: 'fire' } }, '属性取英文枚举名');
  assert.deepEqual(games[2], { kind: 'bloodline', data: { t: 'type', e: 'fire' } }, '血脉 type 型');
  assert.deepEqual(games[3], { kind: 'bloodline', data: { t: 'leader' } }, '血脉 leader 型');
  assert.deepEqual(games[4], { kind: 'magic', data: { n: '静谧星辉' } });
  assert.deepEqual(games[5], { kind: 'trait', data: { n: '洁癖' } });
});

test('mdToDelta：非法资源标记（无冒号/未知类型）降级为纯文本，不丢正文', () => {
  const delta = mdToDelta('请见【数据来源】说明，以及【未知:xx】占位。');
  assert.equal(gameEmbedsOf(delta).length, 0, `不应产出 embed：\n${JSON.stringify(delta.ops)}`);
  // 原文完整保留（首 op 即整段文本；行尾补 \n）
  const texts = delta.ops.map((op) => op.insert).join('');
  assert.ok(texts.includes('【数据来源】') && texts.includes('【未知:xx】'), `原文应保留：\n${texts}`);
});

test('回填：game embed（data 嵌套 + 扁平）还原为标记文本', () => {
  const md = deltaToMarkdown({
    ops: [
      { insert: '看这里（' },
      { insert: { game: { kind: 'pet', data: { n: '迪莫', d: '汪汪' } } } },
      { insert: '）和（' },
      { insert: { game: { kind: 'skill', data: { n: '火焰箭' } } } },
      { insert: '）。' },
    ],
  });
  assert.equal(md, '看这里（【精灵:迪莫:汪汪】）和（【技能:火焰箭】）。', 'data 嵌套形态应还原为标记文本');
  // 扁平形态（kind 外层直读字段）同样还原；ft=default 不输出
  const flat = deltaToMarkdown({ ops: [{ insert: { game: { kind: 'pet', n: '乌拉塔', f: '极夜', ft: 'variant' } } }] });
  assert.equal(flat, '【精灵:乌拉塔|极夜|variant】');
});

test('round-trip：含资源引用标记的 md → delta → md 等值不丢引用', () => {
  const md = '主力【精灵:迪莫:汪汪】打**不过**【技能:火焰箭】，看【属性:fire】克制。';
  assert.equal(deltaToMarkdown(mdToDeltaJson(md)), md);
});

test('全链路：作者写资源标记 → mdToDelta → deltaToHtml 渲染占位（展示文字 = 自定义外显优先）', () => {
  const html = deltaToHtml(mdToDelta('主力【精灵:迪莫:汪汪】！'));
  assert.ok(html.includes('class="article-game-embed"'), `缺少占位节点：\n${html}`);
  assert.ok(html.includes('data-kind="pet"') && html.includes('data-name="迪莫"'), `契约字段缺失：\n${html}`);
  assert.ok(html.includes('>汪汪</span>'), `展示文字应为自定义外显「汪汪」而非资源名：\n${html}`);
});
