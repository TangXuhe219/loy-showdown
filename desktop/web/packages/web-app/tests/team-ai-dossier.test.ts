/**
 * 队伍 AI 上下文/挑选解析单测（ADR-368 P6 · 定位 C）。
 *
 * 覆盖：档案含 6 只配置与引擎建议 id；模型回答里的 picks 只接受引擎 id、
 * 去重、最多 3 条、代码块从正文剥离；resolve 回映射。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  aiPatchToOptimization,
  buildTeamAiDossier,
  evaluateTeamAiAnswer,
  parseAiAnswer,
  resolveAiPicks,
  validateAiPatch,
} from '../src/core/teamAiDossier.ts';
import type { LineupAnalysis, LineupAnalysisInput, LineupPetInput } from '../src/wasm/lineupAnalysis.ts';

const team = [
  {
    slot: 0,
    form_uid: 'form1',
    pet_name: '迪莫',
    types: ['light'],
    nature: { name: '胆小' },
    ivs: { speed: 10, magic_attack: 10 },
    bloodline: { kind: 'type', type_name: 'light' },
    trait_name: '最好的伙伴',
    available_bloodlines: [{ kind: 'type', type_name: 'fire' }],
    learnable_skills: [
      { name: '倾泻', cost: 3, category: 'magical', power: 70 },
      { name: '气泡', cost: 3, category: 'magical', power: 100 },
    ],
    skills: [
      { name: '气泡', cost: 3, category: 'magical', power: 100 },
      { name: '寒风吹', cost: 3, category: 'magical', power: 70 },
    ],
  },
] as unknown as LineupPetInput[];

const optimization = (id: string, category: string) => ({
  id,
  category,
  slot: 0,
  pet: '迪莫',
  field: 'nature',
  before: '胆小',
  after: '保守',
  patch: {},
  reasons: [{ kind: 'damage_threshold', text: '对 古卷执政官 的击杀从 3 发→2 发', numbers: [] }],
  expected_gain: '击杀 3→2 发',
  confidence: 0.6,
  source: 'engine',
  depends_on: [],
  fingerprint: 'f',
});

const analysis = {
  analysis_id: 'a1',
  engine_rev: 'lineup-analysis/0.1.0',
  summary: { archetype: { primary: { key: 'balance', label: '均衡' } } },
  packages: [],
  playbooks: [],
  tactical: null,
  profile: { energy: { avg_cost: 2.5, high_cost_count: 0, zero_cost_pets: 0, energy_recovery_pets: 0, counter_skills: 2, cost_curve: [], checks: [] } },
  optimizations: [optimization('opt-nature-0', 'nature'), optimization('opt-skill-0', 'skill')],
  threats: [],
  plan: {},
  matchup: null,
  data_quality: { missing: [], inferred: [], unsupported: [], approximations: [] },
} as unknown as LineupAnalysis;

test('dossier keeps team config and engine optimization ids', () => {
  const body = buildTeamAiDossier(analysis, team);
  assert.match(body, /"analysis_id": "a1"/);
  assert.match(body, /"nature": "胆小"/);
  assert.match(body, /"cost": 3/);
  assert.match(body, /"id": "opt-nature-0"/);
  assert.match(body, /"expected_gain": "击杀 3→2 发"/);
});

test('parseAiAnswer only accepts engine ids and strips the block', () => {
  const raw = [
    '这套偏均衡，先手压血线。',
    '```json',
    JSON.stringify({
      picks: [
        { id: 'opt-nature-0', why: '提高击杀线' },
        { id: 'ghost-id', why: '不存在' },
        { id: 'opt-nature-0', why: '重复' },
        { id: 'opt-skill-0', why: '补技能' },
      ],
    }),
    '```',
  ].join('\n');
  const parsed = parseAiAnswer(raw, new Set(['opt-nature-0', 'opt-skill-0']));
  assert.equal(parsed.narrative, '这套偏均衡，先手压血线。');
  assert.deepEqual(parsed.picks.map((p) => p.id), ['opt-nature-0', 'opt-skill-0']);
});

test('parseAiAnswer tolerates plain narrative and bad json', () => {
  const plain = parseAiAnswer('没有代码块。', new Set());
  assert.equal(plain.narrative, '没有代码块。');
  assert.equal(plain.picks.length, 0);
  const bad = parseAiAnswer('正文\n```json\n{not json}\n```', new Set());
  assert.equal(bad.narrative, '正文\n```json\n{not json}\n```');
});

test('resolveAiPicks maps back and drops stale ids', () => {
  const out = resolveAiPicks(
    [
      { id: 'opt-nature-0', why: 'a' },
      { id: 'gone', why: 'b' },
    ],
    analysis.optimizations,
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].opt.id, 'opt-nature-0');
});

const analysisInput = { team } as unknown as LineupAnalysisInput;

test('parseAiAnswer extracts free-form patches too', () => {
  const raw = [
    '正文',
    '```json',
    JSON.stringify({
      picks: [],
      patches: [
        { kind: 'set_nature', slot: 0, nature_name: '保守', why: '提高伤害' },
        { patch: { kind: 'set_skill', slot: 0, index: 1, skill_name: '倾泻' }, why: '补清印记' },
      ],
    }),
    '```',
  ].join('\n');
  const parsed = parseAiAnswer(raw, new Set());
  assert.equal(parsed.narrative, '正文');
  assert.equal(parsed.patches.length, 2);
  assert.equal(parsed.patches[1].patch.kind, 'set_skill');
});

test('validateAiPatch enforces field/learnable/bloodline', () => {
  const ok = validateAiPatch({ kind: 'set_nature', slot: 0, nature_name: '保守' }, analysisInput);
  assert.ok('patch' in ok && ok.patch.kind === 'set_nature');

  const badSkill = validateAiPatch(
    { kind: 'set_skill', slot: 0, index: 1, skill_name: '不存在' },
    analysisInput,
  );
  assert.ok('error' in badSkill);

  const badBlood = validateAiPatch(
    { kind: 'set_bloodline', slot: 0, bloodline: { kind: 'type', type_name: 'water' } },
    analysisInput,
  );
  assert.ok('error' in badBlood);

  const badIvs = validateAiPatch(
    { kind: 'set_ivs', slot: 0, ivs: { speed: 5 } },
    analysisInput,
  );
  assert.ok('error' in badIvs);
});

test('aiPatchToOptimization wraps a validated patch with fingerprint', () => {
  const patch = { kind: 'set_nature', slot: 0, nature_name: '保守' } as const;
  const opt = aiPatchToOptimization(patch, '提高击杀线', analysisInput, {
    before: { speed_band: { min: 0, median: 0, max: 0, p50: 0, p75: 0, p90: 0, p95: 0 }, coverage_count: 14, threat_answers: 16 },
    after: { speed_band: { min: 0, median: 0, max: 0, p50: 0, p75: 0, p90: 0, p95: 0 }, coverage_count: 14, threat_answers: 18 },
  });
  assert.ok(opt);
  assert.equal(opt.source, 'llm');
  assert.equal(opt.patch.kind, 'set_nature');
  assert.ok(opt.fingerprint.includes('form1'));
  assert.ok(opt.expected_gain.includes('16→18'));
});

test('evaluateTeamAiAnswer counts rejected picks/patches and keeps engine-accepted only', () => {
  const raw = [
    '正文',
    '```json',
    JSON.stringify({
      picks: [
        { id: 'opt-nature-0', why: 'ok' },
        { id: 'ghost-id', why: 'bad' },
      ],
      patches: [
        { kind: 'set_nature', slot: 0, nature_name: '保守', why: 'ok' },
        { kind: 'set_skill', slot: 0, index: 1, skill_name: '不存在', why: 'bad' },
        { kind: 'set_bloodline', slot: 0, bloodline: { kind: 'type', type_name: 'fire' }, why: 'engine-reject' },
      ],
    }),
    '```',
  ].join('\n');
  const result = evaluateTeamAiAnswer(raw, analysis, analysisInput, (_input, patch) =>
    patch.kind === 'set_bloodline'
      ? { accepted: true, improved: false, reason: 'no gain' }
      : { accepted: true, improved: true, reason: 'ok' },
  );
  assert.equal(result.narrative, '正文');
  assert.deepEqual(result.picks.map((p) => p.id), ['opt-nature-0']);
  assert.equal(result.rejectedPicks, 1);
  assert.equal(result.patches.length, 1);
  assert.equal(result.patches[0].patch.kind, 'set_nature');
  assert.equal(result.rejectedPatches, 2);
});

test('evaluateTeamAiAnswer rejects all patches when input missing', () => {
  const raw = '```json\n' + JSON.stringify({ patches: [{ kind: 'set_nature', slot: 0, nature_name: '保守' }] }) + '\n```';
  const result = evaluateTeamAiAnswer(raw, analysis, null, () => ({ accepted: true, improved: true, reason: '' }));
  assert.equal(result.patches.length, 0);
  assert.equal(result.rejectedPatches, 1);
});
