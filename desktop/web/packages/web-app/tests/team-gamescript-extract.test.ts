/**
 * ADR-471 S2：描述→草稿抽取的纯函数回归锁（LLM 本身 mocked——只锁解析/归一/落卡三层）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/team-gamescript-extract.test.ts
 *
 * ✅ 符合 L2-004（纯逻辑单测）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  actionHintToAction,
  applyPinsToSteps,
  buildEntityAnalysisQuestion,
  buildExtractionQuestion,
  buildStructuredDescription,
  draftToSteps,
  entityChoiceValues,
  EXTRACTION_PROMPT_VERSION,
  parseEntityList,
  parseExtractionDraft,
  rewriteDescription,
} from '../src/data/gamescriptExtract.ts';
import { buildSkillNameIndex, resolveSkillHint } from '../src/data/gamescriptSkillMatch.ts';

test('prompt v6：并列关系（动作 rel + 做法 routes/routeRelation）进结构化输出', () => {
  assert.equal(EXTRACTION_PROMPT_VERSION, 'v6');
  const q = buildExtractionQuestion();
  assert.ok(q.includes('通用打法剧本'), '核心口径：从具体对局提炼通用剧本');
  assert.ok(q.includes('合并为一步'), '宏观合并规则（宁粗勿细）');
  assert.ok(q.includes('"note"'), '每步可带执行要点（对齐示例卡的关键判断）');
  assert.ok(q.includes('"routes"'), 'v6：步骤级并列做法 routes');
  assert.ok(q.includes('"routeRelation"'), 'v6：做法关系 routeRelation');
  assert.ok(q.includes('"rel"'), 'v6：动作级关系 rel');
  assert.ok(q.includes('seq|or|all') && q.includes('or = 或者') && q.includes('all = 并列'), 'v6：两种并列语义（或者/并列）');
  assert.ok(q.includes('共鸣魔法'), '动作口径=共鸣魔法（2026-12-13 用户纠正确认，禁叫道具）');
  assert.ok(q.includes('只填具体动作'), 'actions 只允许具体动作（条件/连招描述进 note）');
  assert.ok(q.includes('禁止编造'), '没把握留空，禁止编造动作');
  assert.ok(!q.includes('setup_weather'), 'prompt 不应包含词表 id（归一是下游职责）');
  const e = buildEntityAnalysisQuestion();
  assert.ok(e.includes('{"pets"') && e.includes('不要纠正'));
});

test('指认回刷：步骤文本残留原文写法替换成正式名（goal/note/item 名；skill ref 不动）', () => {
  const pins = new Map([['布咕咕', '怖哭菇']]);
  const steps = [
    {
      goal: '布咕咕白嫖印记',
      pet: null,
      actions: [
        { type: 'item' as const, ref: '布咕咕的收益' },
        { type: 'skill' as const, ref: 7160430 },
        { type: 'switch_in' as const },
      ],
      note: '布咕咕被萌化也没关系',
    },
  ];
  const out = applyPinsToSteps(steps, pins);
  assert.equal(out[0].goal, '怖哭菇白嫖印记');
  assert.equal(out[0].note, '怖哭菇被萌化也没关系');
  // item 自由名回刷
  const item = out[0].actions[0];
  assert.equal(item.type, 'item');
  assert.equal((item as { ref: string }).ref, '怖哭菇的收益');
  // skill ref 数字不动
  assert.deepEqual(out[0].actions[1], { type: 'skill', ref: 7160430 });
});

test('一段 prompt：只抽精灵名原文写法（文案走 context 块，不含在 question 里）', () => {
  const q = buildEntityAnalysisQuestion();
  assert.ok(q.includes('{"pets"'));
  assert.ok(q.includes('不要纠正'), '明确要求保留原文写法（指认在归一层做）');
  assert.ok(!q.includes('布咕咕'), '文案本体走 context 块，不在 question 内');
});

test('一段解析：parseEntityList 容忍围栏并去噪', () => {
  const raw = '```json\n{"pets":["布咕咕","狗子","布咕咕"]}\n```';
  assert.deepEqual(parseEntityList(raw), ['布咕咕', '狗子', '布咕咕']);
  assert.equal(parseEntityList('{"steps":[]}'), null);
  assert.equal(parseEntityList(''), null);
});

test('改写：指认表按最长优先替换描述副本（原文参数不被修改）', () => {
  const desc = '布咕咕白嫖印记，狗子双换逼出菲菲奥';
  const pins = new Map([
    ['布咕咕', '怖哭菇'],
    ['狗子', '音速犬'],
    ['菲菲奥', '飞飞钥'],
  ]);
  const out = rewriteDescription(desc, pins);
  assert.equal(out, '怖哭菇白嫖印记，音速犬双换逼出飞飞钥');
  assert.equal(desc, '布咕咕白嫖印记，狗子双换逼出菲菲奥', '原描述参数不得被修改');
});

test('解析：剥 ``` 围栏 + 取 JSON 对象（LLM 常见输出形态）', () => {
  const raw = '好的，整理如下：\n```json\n{"pets":["怖哭菇"],"steps":[{"name":"叠印记","pet":"怖哭菇","actions":["许愿池"]}]}\n```\n以上。';
  const d = parseExtractionDraft(raw);
  assert.ok(d);
  assert.deepEqual(d.pets, ['怖哭菇']);
  assert.equal(d.steps.length, 1);
  assert.equal(d.steps[0].name, '叠印记');
});

test('解析：无 JSON / steps 非数组 / 空步名 → null（不编造）', () => {
  assert.equal(parseExtractionDraft('今天天气不错'), null);
  assert.equal(parseExtractionDraft('{"pets":[]}'), null);
  assert.equal(parseExtractionDraft('{"steps":[{"pet":"x"}]}'), null);
  assert.equal(parseExtractionDraft(''), null);
});

test('动作映射：技能目录命中=协议 id；“换”系=switch_in；其余=item 自由名', () => {
  const skills = buildSkillNameIndex([
    { ref: 7160430, name: '冬至' },
    { ref: 7001120, name: '超维投射' },
  ]);
  assert.deepEqual(actionHintToAction('冬至', skills), { type: 'skill', ref: 7160430 });
  assert.deepEqual(actionHintToAction('换入输出', skills), { type: 'switch_in' });
  assert.deepEqual(actionHintToAction('回血药', skills), { type: 'item', ref: '回血药' });
  assert.equal(actionHintToAction('  ', skills), null);
});

test('技能归一：同音误写（超位投射→超维投射）/ 装饰前缀（应对！）/ 双 id 携带优先 / 多命中拒猜', () => {
  const index = buildSkillNameIndex([
    { ref: 7160430, name: '冬至' },
    { ref: 7001120, name: '超维投射' },
    { ref: 7190280, name: '超维投射' },
    { ref: 1, name: '测试甲' },
    { ref: 2, name: '测试假' },
  ]);
  // 同音（wei/维位 去声调相同）→ 技能 id（ref 最小确定性）
  assert.deepEqual(actionHintToAction('超位投射', index), { type: 'skill', ref: 7001120 });
  // 「应对！」前缀 / 系别后缀按原名查表（与 skillIconUrl 同口径）
  assert.deepEqual(actionHintToAction('应对！冬至', index), { type: 'skill', ref: 7160430 });
  assert.deepEqual(actionHintToAction('冬至（冰系）', index), { type: 'skill', ref: 7160430 });
  // 同名双 id：队伍携带者优先
  assert.equal(
    resolveSkillHint('超维投射', index, new Set([7190280]))?.ref,
    7190280,
    '同名双 id 取队伍实际携带的那个',
  );
  // 拼音多命中（测试甲/测试假 同为 ceshijia，输入不是精确名）→ 拒猜 null
  assert.equal(resolveSkillHint('测式甲', index), null);
});

test('落卡：成员过归一层→队内反查；未命中保留原名进待指认清单；goal 保留 LLM 原文', () => {
  const draft = {
    steps: [
      { name: '怖哭菇白嫖印记', pet: '布咕咕', actions: ['许愿池'] },
      { name: '换输出推队', pet: '音速犬', actions: ['换入'] },
      { name: '对手上来就打', pet: null, actions: [] },
    ],
  };
  const r = draftToSteps(draft, {
    normalizeCtx: {
      catalogNames: ['怖哭菇', '音速犬'],
      teamNames: ['怖哭菇'],
      aliasMap: new Map([['音速犬', '音速犬']]),
    },
    skillIndex: buildSkillNameIndex([]),
    memberByName: new Map([['怖哭菇', { family_id: 501, form_id: 901 }]]),
  });
  // 布咕咕→怖哭菇（别名/拼音层，fixture 用别名表确定性断言）→ 队内反查得 member
  assert.deepEqual(r.steps[0].member, { family_id: 501, form_id: 901 });
  // 音速犬别名命中图鉴名，但不在队内 → member null + 待指认
  assert.equal(r.steps[1].member, null);
  assert.deepEqual(r.unresolvedMembers, ['音速犬']);
  // 无成员步不进待指认
  assert.equal(r.steps[2].member, null);
  assert.equal(r.steps[2].goal, '对手上来就打');
  assert.equal(r.steps[0].goal, '怖哭菇白嫖印记', 'goal 保留 LLM 原文（自由输入口径）');
});

test('指认下拉可选值：当前选择必须始终在列（受控 select 无同值 option = 空白「选完没反应」）', () => {
  const base = { resolved: '怖哭菇', candidates: ['怖哭菇', '怖须菇'] };
  // ① 选中值 = 归一结果（最常见：默认项被用户重选一遍）⇒ 必须出现且不重复
  assert.deepEqual(entityChoiceValues({ ...base, choice: '怖哭菇' }), ['怖哭菇', '怖须菇']);
  // ② 选中值 = 候选之一 ⇒ 必须出现（上一版误过滤，select 空白）
  assert.deepEqual(entityChoiceValues({ ...base, choice: '怖须菇' }), ['怖哭菇', '怖须菇']);
  // ③ 选中值来自图鉴自由路径（既非归一结果也非候选）⇒ 追加在末尾
  assert.deepEqual(entityChoiceValues({ ...base, choice: '音速犬' }), ['怖哭菇', '怖须菇', '音速犬']);
  // ④ 未选择：只列归一结果 + 候选（空串不产生 option）
  assert.deepEqual(entityChoiceValues({ ...base, choice: '' }), ['怖哭菇', '怖须菇']);
  // ⑤ 归一失败只有候选 / 全空：不产生空值 option
  assert.deepEqual(entityChoiceValues({ resolved: null, candidates: ['A·形态'], choice: '' }), ['A']);
  assert.deepEqual(entityChoiceValues({ resolved: null, candidates: [], choice: '' }), []);
  // ⑥ 形态后缀按家族名取值，与 option value 同口径；选择命中候选家族名不重复
  assert.deepEqual(entityChoiceValues({ resolved: null, candidates: ['A·形态', 'B'], choice: 'A' }), ['A', 'B']);
});

test('结构化描述：从 steps 反向生成（正式名/编号/动作/要点），不依赖原文能否被替换', () => {
  const text = buildStructuredDescription({
    teamMemberNames: ['怖哭菇', '音速犬'],
    steps: [
      {
        goal: '开局压能',
        member: { family_id: 501, form_id: 901 },
        actions: [
          { type: 'item', ref: '愿力强化' },
          { type: 'skill', ref: 7160430 },
        ],
        note: '先压能量再上冬至',
      },
      { goal: '换输出推队', member: null, actions: [{ type: 'switch_in' }], note: null },
      { goal: '', member: null, actions: [], note: null },
    ],
    memberNameOf: (m) => (m ? '怖哭菇' : null),
    actionLabelOf: (a) =>
      a.type === 'switch_in' ? '换入' : a.type === 'skill' ? '冬至' : String(a.ref ?? ''),
  });
  assert.equal(
    text,
    [
      '【阵容】怖哭菇、音速犬',
      '',
      '【打法】',
      '1. 开局压能（怖哭菇）：愿力强化 → 冬至',
      '   要点：先压能量再上冬至',
      '2. 换输出推队：换入',
      '3. 第 3 步',
    ].join('\n'),
  );
  // 无步骤 = 空串（调用方不替换原文）
  assert.equal(
    buildStructuredDescription({ teamMemberNames: [], steps: [], memberNameOf: () => null, actionLabelOf: () => '' }),
    '',
  );
});

test('解析 v6：动作 rel 与步骤并列做法 routes/routeRelation（兼容旧字符串动作/alts）', () => {
  const raw = JSON.stringify({
    pets: ['怖哭菇', '蓝鸟'],
    steps: [
      {
        name: '开局铺场',
        pet: '怖哭菇',
        actions: [
          { text: '愿力强化', rel: 'seq' },
          { text: '冬至', rel: 'seq' },
          { text: '聚能', rel: 'or' },
        ],
        routes: [
          {
            label: '蓝鸟先上',
            pet: '蓝鸟',
            actions: [{ text: '换入', rel: 'seq' }],
            note: '对面压能就换',
          },
        ],
        routeRelation: 'all',
        note: '铺场',
      },
    ],
  });
  const d = parseExtractionDraft(raw);
  assert.ok(d);
  const s = d.steps[0];
  assert.deepEqual(s.actions, [
    { text: '愿力强化', join: 'seq' },
    { text: '冬至', join: 'seq' },
    { text: '聚能', join: 'or' },
  ]);
  assert.equal(s.routeRelation, 'all');
  assert.equal(s.routes.length, 1);
  assert.equal(s.routes[0].label, '蓝鸟先上');
  assert.equal(s.routes[0].pet, '蓝鸟');
  assert.deepEqual(s.routes[0].actions, [{ text: '换入', join: 'seq' }]);
  assert.equal(s.routes[0].note, '对面压能就换');
  // 旧版纯字符串动作 + 旧 alts 仍可解析（不丢历史）
  const legacy = parseExtractionDraft(
    '{"steps":[{"name":"x","actions":["A","B"],"alts":["或者C"]}]}',
  );
  assert.deepEqual(legacy?.steps[0].actions.map((a) => a.text), ['A', 'B']);
  assert.deepEqual(legacy?.steps[0].alts, ['或者C']);
});

test('落卡 v6：动作关系 join 归一（首动作 seq…冲突重置）+ 并列做法 routes 落契约', () => {
  const skills = buildSkillNameIndex([
    { ref: 7160430, name: '冬至' },
    { ref: 7001120, name: '超维投射' },
  ]);
  const draft = parseExtractionDraft(
    JSON.stringify({
      pets: ['怖哭菇'],
      steps: [
        {
          name: '铺场',
          pet: '怖哭菇',
          actions: [
            { text: '冬至', rel: 'or' },
            { text: '超维投射', rel: 'or' },
            { text: '换入', rel: 'all' },
          ],
          routes: [{ label: '备用', pet: '蓝鸟', actions: [{ text: '换入', rel: 'seq' }], note: '要点' }],
          routeRelation: 'all',
        },
      ],
    }),
  )!;
  const r = draftToSteps(draft, {
    normalizeCtx: { catalogNames: ['怖哭菇', '蓝鸟'], teamNames: ['怖哭菇'], aliasMap: new Map() },
    skillIndex: skills,
    memberByName: new Map([
      ['怖哭菇', { family_id: 501, form_id: 901 }],
      ['蓝鸟', { family_id: 502 }],
    ]),
  });
  const step = r.steps[0];
  assert.deepEqual(step.actions, [
    { type: 'skill', ref: 7160430 },
    { type: 'skill', ref: 7001120, join: 'or' },
    { type: 'switch_in' },
  ]);
  assert.equal(step.routeRelation, 'all');
  assert.deepEqual(step.routes, [
    {
      label: '备用',
      member: { family_id: 502 },
      actions: [{ type: 'switch_in' }],
      note: '要点',
    },
  ]);
  assert.deepEqual(r.unresolvedMembers, []);
});

test('指认回刷 v3：并列做法 label/note/item 动作也替换（join 保留）', () => {
  const pins = new Map([['布咕咕', '怖哭菇']]);
  const steps = [
    {
      goal: 'x',
      member: null,
      actions: [],
      routes: [
        {
          label: '布咕咕先上',
          note: '布咕咕的收益',
          actions: [
            { type: 'item' as const, ref: '布咕咕的收益' },
            { type: 'skill' as const, ref: 7160430, join: 'or' as const },
          ],
        },
      ],
      note: null,
    },
  ];
  const out = applyPinsToSteps(steps, pins);
  assert.equal(out[0].routes?.[0].label, '怖哭菇先上');
  assert.equal(out[0].routes?.[0].note, '怖哭菇的收益');
  assert.deepEqual(out[0].routes?.[0].actions?.[0], { type: 'item', ref: '怖哭菇的收益' });
  assert.deepEqual(out[0].routes?.[0].actions?.[1], { type: 'skill', ref: 7160430, join: 'or' });
});

test('结构化描述 v3：动作关系（或者/并列）与步骤并列做法投影', () => {
  const text = buildStructuredDescription({
    teamMemberNames: ['怖哭菇', '蓝鸟'],
    steps: [
      {
        goal: '铺场',
        member: { family_id: 501 },
        actions: [
          { type: 'item', ref: '愿力强化' },
          { type: 'skill', ref: 7160430 },
          { type: 'skill', ref: 7001120, join: 'or' },
          { type: 'switch_in' },
        ],
        routes: [
          {
            label: '蓝鸟先上',
            member: { family_id: 502 },
            actions: [{ type: 'skill', ref: 7001120 }],
            note: '对面压能就换',
          },
          { label: '直接压能' },
        ],
        routeRelation: 'all',
        note: '先铺场',
      },
    ],
    memberNameOf: (m) =>
      m?.family_id === 501 ? '怖哭菇' : m?.family_id === 502 ? '蓝鸟' : null,
    actionLabelOf: (a) =>
      a.type === 'switch_in'
        ? '换入'
        : a.type === 'skill'
          ? a.ref === 7160430
            ? '冬至'
            : '超维投射'
          : String(a.ref ?? ''),
  });
  assert.equal(
    text,
    [
      '【阵容】怖哭菇、蓝鸟',
      '',
      '【打法】',
      '1. 铺场（怖哭菇）：愿力强化 → （冬至 或 超维投射） → 换入',
      '   要点：先铺场',
      '   并列：蓝鸟先上；蓝鸟：超维投射；要点：对面压能就换',
      '   并列：直接压能',
    ].join('\n'),
  );
});

test('结构化描述 v3：旧 alts 语义恒为「或者」，不随 routeRelation=all 错标并列', () => {
  const text = buildStructuredDescription({
    teamMemberNames: [],
    steps: [
      {
        goal: 'x',
        member: null,
        actions: [],
        routeRelation: 'all',
        alts: ['旧做法'],
        note: null,
      },
    ],
    memberNameOf: () => null,
    actionLabelOf: () => '',
  });
  assert.equal(text, ['【打法】', '1. x', '   或者：旧做法'].join('\n'));
});
