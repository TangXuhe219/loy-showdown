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
  draftToSteps,
  entityChoiceValues,
  parseEntityList,
  parseExtractionDraft,
  rewriteDescription,
} from '../src/data/gamescriptExtract.ts';

test('prompt v3：通用剧本口径（禁单局回合记录）+ 不含文案本体 + 共鸣魔法口径', () => {
  const q = buildExtractionQuestion();
  assert.ok(q.includes('通用打法剧本'), '核心口径：从具体对局提炼通用剧本');
  assert.ok(q.includes('禁止'), '禁止「第 X 回合」式单局记录');
  assert.ok(q.includes('"note"'), '每步可带执行要点（对齐示例卡的关键判断）');
  assert.ok(q.includes('共鸣魔法'), '动作口径=共鸣魔法（2026-12-13 用户纠正确认，禁叫道具）');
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

test('动作映射：技能目录命中=协议 id；「换」系=switch_in；其余=item 自由名', () => {
  const skills = new Map<string, number>([['冬至', 7160430]]);
  assert.deepEqual(actionHintToAction('冬至', skills), { type: 'skill', ref: 7160430 });
  assert.deepEqual(actionHintToAction('换入输出', skills), { type: 'switch_in' });
  assert.deepEqual(actionHintToAction('回血药', skills), { type: 'item', ref: '回血药' });
  assert.equal(actionHintToAction('  ', skills), null);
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
    skillNameById: new Map(),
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
