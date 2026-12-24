/**
 * ADR-460 P3（前半）：主窗军师 LLM 管线容器纯核心单测。
 *
 * 覆盖验收口径：
 * - opened → sufficient 只触发一次；同决策点重复 sufficient 不重发；
 * - superseded 中止在飞请求（AbortController.abort 被调用）并留痕；
 * - 身份过期的回包丢弃（不写 DTO、不产生第二行审计）；
 * - card_hidden / state_not_ok / mode_local / no_profile 分支不发请求；
 * - 每决策点恰一行 `[llm-audit] kind=decision`；
 * - 深度档自动第二意见（D5.4）：身份解析后自动恰一次；在飞时手动不双发；
 * - 偏好对（D6）：下一回合收束回填 user_actual；三 pick 对齐；缺失整行丢弃；
 * - DTO 携带 profileName / hasProfile / 正文 / 进行中态 / 决策指纹。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

// 源码内相对导入为 vite 风格无扩展名（'./x'）；先装解析钩子再动态加载被测模块。
await import('./panelReplayHooks.mjs');
const { AdvisorLlmPipelineCore, isSufficientSignal, buildAdvisorLlmFailureDto, ADVISOR_LLM_REQUEST_TIMEOUT_MS } = await import(
  '../src/lib/advisorLlmPipeline.ts'
);

type Core = InstanceType<typeof AdvisorLlmPipelineCore>;
type Dto = ReturnType<Core['getDto']>;
type Observation = Parameters<Core['observe']>[0];

interface AskRecord {
  doc: unknown;
  profileId: string;
  handlers: { onDelta: (text: string) => void; onError: (message: string) => void };
  signal: AbortSignal;
  resolve: (value: { rawOutput: string } | null) => void;
}

interface Harness {
  core: Core;
  audits: string[];
  dtos: Dto[];
  asks: AskRecord[];
  aborts: number;
  deepValidations: Array<{
    rawOutput: string;
    enginePick: string | null;
    includeEnginePrior: boolean;
    notifyVerdict: boolean;
    expectedPoint: { turn: number | null; fingerprint: string | null };
    result: { llmPick: string | null } | null;
  }>;
  timeouts: Array<{ fn: () => void; ms: number; cancelled: boolean }>;
  pairs: Array<Record<string, unknown>>;
  protocolRound: number | null;
  sessionId: string;
  /** 深度校验 mock 返回的 llm_pick（null = 回落 / 解析失败）。 */
  deepPick: string | null;
  ensureProfilesCalls: number[];
  mode: 'local' | 'explain' | 'deep';
  profile: { hasProfile: boolean; loading: boolean; error: boolean; profileId: string | null; name: string };
  cardVisible: boolean;
  displayOpen: boolean;
  buildDocCalls: Array<{ mode?: string; includeEnginePrior?: boolean; myGamescript?: string }>;
  buildDoc: () => { system: string; user: string; approxTokens: number; gPromptVersion: string } | null;
  /** RM-LINEUP-007 B：getCorpus 透传的我方队卡剧本快照（缺省 null）。 */
  myGamescript: string | null;
  /** B 轨 B0：emitDecisionTrace 侧车事件（ADR-530）。 */
  traces: Array<Record<string, unknown>>;
}

function makeHarness(overrides: Partial<Harness> = {}): Harness {
  const h = {
    audits: [] as string[],
    dtos: [] as Dto[],
    asks: [] as AskRecord[],
    aborts: 0,
    deepValidations: [] as Harness['deepValidations'],
    timeouts: [] as Harness['timeouts'],
    pairs: [] as Array<Record<string, unknown>>,
    protocolRound: 1 as number | null,
    sessionId: 'sess_test',
    deepPick: 'use_skill:1' as string | null,
    ensureProfilesCalls: [] as number[],
    mode: 'explain' as 'local' | 'explain' | 'deep',
    profile: { hasProfile: true, loading: false, error: false, profileId: 'p1', name: '模型A' },
    cardVisible: true,
    displayOpen: true,
    buildDocCalls: [] as Harness['buildDocCalls'],
    buildDoc: () => ({ system: 'sys', user: 'ctx', approxTokens: 10, gPromptVersion: 'v1' }),
    myGamescript: null as string | null,
    traces: [] as Array<Record<string, unknown>>,
    ...overrides,
  } as unknown as Harness;
  const core = new AdvisorLlmPipelineCore({
    nowMs: () => 1000,
    readMode: () => h.mode,
    readProfile: () => h.profile,
    readCardVisible: () => h.cardVisible,
    isDisplaySessionOpen: () => h.displayOpen,
    ensureProfiles: (force) => {
      h.ensureProfilesCalls.push(force ? 1 : 0);
    },
    getCorpus: () => ({
      historyLines: [],
      revealedSkills: [],
      enemyNames: ['敌方'],
      myGamescript: h.myGamescript,
    }),
    fetchPopularBuilds: async () => undefined,
    buildDoc: (corpus) => {
      h.buildDocCalls.push(corpus as Harness['buildDocCalls'][number]);
      return h.buildDoc();
    },
    ask: (doc, profileId, handlers, signal) =>
      new Promise((resolve) => {
        h.asks.push({ doc, profileId, handlers, signal, resolve });
      }),
    validateDeep: (rawOutput, enginePick, includeEnginePrior, notifyVerdict, expectedPoint) => {
      const result = h.deepPick ? { llmPick: h.deepPick } : null;
      h.deepValidations.push({
        rawOutput,
        enginePick,
        includeEnginePrior,
        notifyVerdict,
        expectedPoint,
        result,
      });
      return result;
    },
    emitAudit: (body) => {
      h.audits.push(body);
    },
    broadcast: (dto) => {
      h.dtos.push(dto);
    },
    createAbortController: () => {
      const controller = new AbortController();
      return {
        signal: controller.signal,
        abort: () => {
          h.aborts += 1;
          controller.abort();
        },
      };
    },
    scheduleTimeout: (fn, ms) => {
      const entry = { fn, ms, cancelled: false };
      h.timeouts.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    readProtocolRound: () => h.protocolRound,
    readSessionId: () => h.sessionId,
    appendPreferencePair: (row) => {
      h.pairs.push(row as unknown as Record<string, unknown>);
    },
    emitDecisionTrace: (event) => {
      h.traces.push(event as unknown as Record<string, unknown>);
    },
  });
  h.core = core;
  return h;
}

/** 让 startRequest 里的 async 链（popularBuilds → buildDoc → ask）跑完。 */
async function pump(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function obs(overrides: Partial<Observation> = {}): Observation {
  return {
    seq: 1,
    turn: 1,
    fingerprint: 'fp1',
    sufficiency: null,
    state: 'ok',
    thinking: false,
    enemyNames: ['敌方'],
    enginePick: 'use_skill:0',
    enginePickIsActionId: true,
    actionIds: { 技能A: 'use_skill:0', 技能B: 'use_skill:1' },
    ...overrides,
  };
}

function auditsFor(h: Harness, seq: number): string[] {
  return h.audits.filter((line) => line.includes(`seq=${seq} `));
}

test('isSufficientSignal：sufficient / converged 才算够', () => {
  assert.equal(isSufficientSignal('sufficient'), true);
  assert.equal(isSufficientSignal('converged'), true);
  assert.equal(isSufficientSignal('insufficient'), false);
  assert.equal(isSufficientSignal(null), false);
});

test('opened → sufficient 只触发一次；同决策点重复 sufficient 不重发', async () => {
  const h = makeHarness();
  h.core.observe(obs());
  await pump();
  assert.equal(h.asks.length, 0, '未 sufficient 不发');

  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1);

  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1, '同决策点至多一次');

  h.asks[0].handlers.onDelta('你好');
  h.asks[0].resolve({ rawOutput: '你好' });
  await pump();
  assert.equal(auditsFor(h, 1).length, 1);
  assert.match(auditsFor(h, 1)[0], /outcome=ran/);
  const dto = h.dtos[h.dtos.length - 1];
  assert.equal(dto.text, '你好');
  assert.equal(dto.phase, 'done');
  assert.equal(dto.hasRequest, true);
  assert.equal(dto.decisionFingerprint, 'fp1');
  assert.equal(dto.profileName, '模型A');
  assert.equal(dto.hasProfile, true);
});

test('DTO 携带功能选择器元数据（profiles / selectedProfileId / thinkingLevel）', () => {
  const h = makeHarness();
  h.profile = {
    hasProfile: true,
    loading: false,
    error: false,
    profileId: 'p2',
    name: '模型B',
    profiles: [
      { id: 'p1', name: '模型A', model: 'm1', protocol: 'openai_chat', thinkingLevel: 'high' },
      { id: 'p2', name: '模型B', model: 'm2', protocol: 'anthropic_messages', thinkingLevel: 'low' },
    ],
    thinkingLevel: 'low',
  } as Harness['profile'];
  h.core.observe(obs());
  const dto = h.dtos[h.dtos.length - 1] ?? h.core.getDto();
  assert.deepEqual(dto.profiles.map((p) => p.id), ['p1', 'p2']);
  assert.equal(dto.selectedProfileId, 'p2');
  assert.equal(dto.thinkingLevel, 'low');
});

test('RM-LINEUP-007 B：我方剧本快照透传到 buildDoc', async () => {
  const snapshot = '{"schema":"team_gamescript/v1","steps":[]}';
  const h = makeHarness({ myGamescript: snapshot });
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1);
  assert.equal(h.buildDocCalls[0].myGamescript, snapshot);
});

test('superseded：中止在飞请求 + 留痕；过期回包丢弃且不产生第二行审计', async () => {
  const h = makeHarness();
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1);

  // 新决策点：序号前进 + 身份变化（thinking 拍）。
  h.core.observe(obs({ seq: 2, turn: 2, fingerprint: 'fp2', thinking: true }));
  assert.equal(h.aborts, 1, '在飞请求必须真正 abort');
  assert.equal(auditsFor(h, 1).length, 1);
  assert.match(auditsFor(h, 1)[0], /outcome=failed/);
  assert.match(auditsFor(h, 1)[0], /reason=decision_superseded/);

  // 旧请求迟到回包：不得写 DTO / 补审计。
  h.asks[0].handlers.onDelta('旧结果');
  h.asks[0].resolve({ rawOutput: '旧结果' });
  await pump();
  assert.equal(auditsFor(h, 1).length, 1, '旧决策点仍只一行');
  assert.equal(h.dtos[h.dtos.length - 1].text, '');

  // 新决策点 sufficient → 新请求；完成后 seq=2 恰一行。
  h.core.observe(obs({ seq: 2, turn: 2, fingerprint: 'fp2', sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 2);
  h.asks[1].resolve({ rawOutput: '新结果' });
  await pump();
  assert.equal(auditsFor(h, 2).length, 1);
  assert.match(auditsFor(h, 2)[0], /outcome=ran/);
});

test('card_hidden：卡片收起不发；收起期间到达的 sufficient 在展开后补发一次', async () => {
  const h = makeHarness({ cardVisible: false });
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 0);

  h.cardVisible = true;
  h.core.noteCardVisible();
  await pump();
  assert.equal(h.asks.length, 1, '展开后补发');
});

test('card_hidden：整点未展开 ⇒ close 记 skipped card_hidden', () => {
  const h = makeHarness({ cardVisible: false });
  h.core.observe(obs());
  h.core.close('hide');
  assert.equal(auditsFor(h, 1).length, 1);
  assert.match(auditsFor(h, 1)[0], /outcome=skipped/);
  assert.match(auditsFor(h, 1)[0], /reason=card_hidden/);
});

test('state_not_ok：引擎停发不发请求，关闭记 state_not_ok', () => {
  const h = makeHarness();
  h.core.observe(obs({ state: 'unavailable', sufficiency: 'sufficient' }));
  assert.equal(h.asks.length, 0);
  h.core.close('settle');
  assert.match(auditsFor(h, 1)[0], /reason=state_not_ok/);
});

test('state=unavailable：在飞请求中止、正文撤回，旧回包丢弃', async () => {
  const h = makeHarness();
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1);
  h.asks[0].handlers.onDelta('本轮讲解正文');
  assert.equal(h.dtos[h.dtos.length - 1].text, '本轮讲解正文');

  h.core.observe(obs({ sufficiency: 'sufficient', state: 'unavailable' }));
  assert.equal(h.aborts, 1, '停发必须中止在飞请求');
  assert.equal(h.dtos[h.dtos.length - 1].text, '', '撤回后当前正文必须为空');
  assert.match(auditsFor(h, 1)[0], /outcome=failed/);
  assert.match(auditsFor(h, 1)[0], /reason=state_not_ok/);
  assert.equal(h.timeouts[0]?.cancelled, true, '撤回必须取消请求截止计时');

  h.asks[0].handlers.onDelta('迟到片段');
  h.asks[0].resolve({ rawOutput: '迟到结果' });
  await pump();
  assert.equal(h.dtos[h.dtos.length - 1].text, '', '旧回包不得写回');
  assert.equal(auditsFor(h, 1).length, 1, '仍只一行审计');
});

test('计算中占位（thinking:true + unavailable）不中止在飞请求 / 不撤回正文 / 不记失败审计', async () => {
  const h = makeHarness();
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1);
  h.asks[0].handlers.onDelta('正文');
  assert.equal(h.dtos[h.dtos.length - 1].text, '正文');

  // computeAdvice 每次重算开头写入 emptyAdvice()+thinking:true：seq 沿用当前点、身份暂缺。
  h.core.observe(
    obs({ turn: null, fingerprint: null, sufficiency: null, state: 'unavailable', thinking: true }),
  );
  assert.equal(h.aborts, 0, '计算中占位不得中止在飞请求');
  assert.equal(h.dtos[h.dtos.length - 1].text, '正文', '计算中占位不得撤回正文');
  assert.equal(auditsFor(h, 1).length, 0, '计算中占位不得记失败审计');

  h.asks[0].resolve({ rawOutput: '最终结果' });
  await pump();
  assert.equal(auditsFor(h, 1).length, 1);
  assert.match(auditsFor(h, 1)[0], /outcome=ran/);
});

test('深度档：state 曾 ok 但当前 unavailable 时不再自动发第二意见', async () => {
  const h = makeHarness({ mode: 'deep' });
  h.core.observe(obs({ state: 'ok' }));
  await pump();
  assert.equal(h.asks.length, 1);
  h.core.observe(obs({ state: 'unavailable' }));
  // 新点：身份变化，当前 unavailable ⇒ 不自动发起
  h.core.observe(obs({ seq: 2, turn: 2, fingerprint: 'fp2', state: 'unavailable' }));
  await pump();
  assert.equal(h.asks.length, 1, 'state 不可用不得自动发起 deep 第二意见');
});

test('请求截止：超时中止并落 timeout 审计，正文撤回', async () => {
  const h = makeHarness();
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1);
  assert.equal(h.timeouts.length, 1);
  assert.equal(h.timeouts[0].ms, ADVISOR_LLM_REQUEST_TIMEOUT_MS);
  h.asks[0].handlers.onDelta('未完成的半截正文');

  h.timeouts[0].fn();
  assert.equal(h.aborts, 1);
  assert.equal(h.dtos[h.dtos.length - 1].text, '');
  assert.equal(h.dtos[h.dtos.length - 1].phase, 'error');
  assert.match(auditsFor(h, 1)[0], /outcome=failed/);
  assert.match(auditsFor(h, 1)[0], /reason=timeout/);

  h.asks[0].resolve({ rawOutput: '超时后回包' });
  await pump();
  assert.equal(auditsFor(h, 1).length, 1, '超时后回包不产生第二行');
  assert.equal(h.dtos[h.dtos.length - 1].text, '');
});

test('mode_local：纯本地档任何路径无请求（档案预载也不发生）', () => {
  const h = makeHarness();
  h.mode = 'local';
  h.core.noteSessionActive();
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  h.core.manual(false);
  assert.equal(h.asks.length, 0);
  assert.equal(h.ensureProfilesCalls.length, 0, '纯本地档零网络（含档案预载）');
  h.core.close('hide');
  assert.match(auditsFor(h, 1)[0], /reason=mode_local/);
});

test('no_profile：无档案不发请求，并触发预载', () => {
  const h = makeHarness();
  h.profile = { hasProfile: false, loading: false, error: false, profileId: null, name: '' };
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  assert.equal(h.asks.length, 0);
  assert.ok(h.ensureProfilesCalls.length > 0);
  h.core.close('hide');
  assert.match(auditsFor(h, 1)[0], /reason=no_profile/);
});

test('never_sufficient：讲解档未达 sufficient 就关闭 ⇒ never_sufficient', () => {
  const h = makeHarness();
  h.core.observe(obs({ sufficiency: 'insufficient' }));
  h.core.close('hide');
  assert.match(auditsFor(h, 1)[0], /reason=never_sufficient/);
});

test('深度档 D5.4：身份解析后自动恰好一次（不等 sufficient）+ trigger=auto', async () => {
  const h = makeHarness({ mode: 'deep' });
  h.core.observe(obs({ sufficiency: 'insufficient' }));
  await pump();
  assert.equal(h.asks.length, 1, '深度档不依赖 sufficient，开点即自动发一次');
  assert.equal(h.buildDocCalls[0].mode, 'deep');
  assert.equal(h.buildDocCalls[0].includeEnginePrior, false, 'auto 默认不注入先验');

  // 同决策点重复观测 / sufficient / 再开点前：不重发。
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1, '同决策点 auto 至多一次');

  h.asks[0].resolve({ rawOutput: 'use_skill:1' });
  await pump();
  assert.equal(auditsFor(h, 1).length, 1);
  assert.match(auditsFor(h, 1)[0], /outcome=ran/);
  assert.match(auditsFor(h, 1)[0], /trigger=auto/);
  assert.equal(h.deepValidations.length, 1);
  assert.equal(h.deepValidations[0].notifyVerdict, false, 'auto 第二意见不回推裁定');
  assert.deepEqual(
    h.deepValidations[0].expectedPoint,
    { turn: 1, fingerprint: 'fp1' },
    'deep 校验必须携带 LLM 输出所属决策点坐标',
  );

  // 第二个决策点再触发一次 auto（每点各一次）。
  h.core.observe(obs({ seq: 2, turn: 2, fingerprint: 'fp2' }));
  await pump();
  assert.equal(h.asks.length, 2);
  h.asks[1].resolve({ rawOutput: 'use_skill:0' });
  await pump();
  assert.equal(auditsFor(h, 2).length, 1);
  assert.match(auditsFor(h, 2)[0], /trigger=auto/);
});

test('深度档：auto 在飞时手动不双发；auto 完成后手动不再发（每点一行取舍）', async () => {
  const h = makeHarness({ mode: 'deep' });
  h.core.observe(obs());
  await pump();
  assert.equal(h.asks.length, 1, 'auto 已发起');

  h.core.manual(true);
  await pump();
  assert.equal(h.asks.length, 1, '在飞时手动 = 复用在飞（不新发）');
  assert.equal(h.dtos[h.dtos.length - 1].notice?.kind, 'in_flight');

  h.asks[0].resolve({ rawOutput: 'use_skill:1' });
  await pump();
  h.core.manual(true);
  await pump();
  assert.equal(h.asks.length, 1, 'auto 完成后手动不再发第二次（保持每点一行审计）');
  assert.equal(auditsFor(h, 1).length, 1);
});

test('深度档手动路径（点开启 explain、中途切深）：校验回推 + 恰一行', async () => {
  const h = makeHarness(); // openMode=explain，讲解档未 sufficient ⇒ 不自动触发
  h.core.observe(obs({ sufficiency: 'insufficient' }));
  await pump();
  assert.equal(h.asks.length, 0);

  h.mode = 'deep';
  h.core.manual(true);
  await pump();
  assert.equal(h.asks.length, 1);
  assert.equal(h.buildDocCalls[0].mode, 'deep');
  assert.equal(h.buildDocCalls[0].includeEnginePrior, true);

  h.asks[0].resolve({ rawOutput: 'use_skill:1' });
  await pump();
  assert.equal(h.deepValidations.length, 1);
  assert.equal(h.deepValidations[0].rawOutput, 'use_skill:1');
  assert.equal(h.deepValidations[0].enginePick, 'use_skill:0');
  assert.equal(h.deepValidations[0].notifyVerdict, true, '手动校验回推裁定');
  assert.equal(auditsFor(h, 1).length, 1);
  assert.match(auditsFor(h, 1)[0], /outcome=ran/);
  assert.match(auditsFor(h, 1)[0], /trigger=manual/);

  h.core.close('hide');
  assert.equal(auditsFor(h, 1).length, 1);
});

test('深度档：auto 从未真正发起（profileId 缺 ⇒ 建流早退）⇒ 关闭记 auto_never_started', () => {
  // 档案对象存在但 profileId 缺失：auto 条件通过后建流早退，从未真正发起请求。
  const h = makeHarness({
    mode: 'deep',
    profile: { hasProfile: true, loading: false, error: false, profileId: null, name: '模型A' },
  });
  h.core.observe(obs());
  h.core.close('hide');
  assert.equal(auditsFor(h, 1).length, 1);
  assert.match(auditsFor(h, 1)[0], /reason=never_sufficient/);
  assert.match(auditsFor(h, 1)[0], /detail=auto_never_started/);
});

test('在飞时手动触发被拒：不产生第二个请求（每决策点至多一次）', async () => {
  const h = makeHarness();
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1);
  h.core.manual(false);
  await pump();
  assert.equal(h.asks.length, 1);
  assert.equal(h.dtos[h.dtos.length - 1].notice?.kind, 'in_flight');
});

test('doc_build_failed：上下文组装失败 ⇒ failed + 一行', async () => {
  const h = makeHarness({ buildDoc: () => null });
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 0);
  assert.equal(auditsFor(h, 1).length, 1);
  assert.match(auditsFor(h, 1)[0], /outcome=failed/);
  assert.match(auditsFor(h, 1)[0], /reason=doc_build_failed/);
});

test('stream_error：流失败 ⇒ failed + notice 原文', async () => {
  const h = makeHarness();
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  h.asks[0].handlers.onError('上游 502');
  h.asks[0].resolve(null);
  await pump();
  assert.match(auditsFor(h, 1)[0], /reason=stream_error/);
  assert.match(auditsFor(h, 1)[0], /detail=上游_502/);
  const dto = h.dtos[h.dtos.length - 1];
  assert.deepEqual(dto.notice, { kind: 'stream_error', detail: '上游 502' });
});

// ── 复核必修 1：身份折叠层（挂起等身份，不折叠 / 不中止 / 不重发） ──────────────

test('身份滞后：新 seq+空态挂起，身份回来同一 ⇒ 不中止、不重发、仍只一行', async () => {
  const h = makeHarness();
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1);

  // 新决策点事件 seq 已前进，但建议载荷身份仍为空（反例 A/B 的触发拍）。
  h.core.observe(obs({ seq: 2, turn: null, fingerprint: null, thinking: true }));
  assert.equal(h.aborts, 0, '身份未知不得误中止在飞请求');
  assert.equal(h.asks.length, 1, '身份未知不得重发');
  assert.equal(h.audits.length, 0, '身份未知不得落旧点行');

  // 身份回来且与当前点一致 ⇒ 折进当前点（可用性/刷新），不新开点、不重发。
  h.core.observe(obs({ seq: 2, turn: 1, fingerprint: 'fp1', sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.aborts, 0, '身份一致不得中止');
  assert.equal(h.asks.length, 1, '身份一致不得重发');

  h.asks[0].resolve({ rawOutput: 'ok' });
  await pump();
  assert.equal(h.audits.length, 1, '同一决策点仍只一行');
  assert.match(h.audits[0], /outcome=ran/);

  h.core.close('hide');
  assert.equal(h.audits.length, 1, 'close 不得补第二行');
});

test('身份滞后：新 seq+空态挂起，身份回来不同 ⇒ 仅一次中止 + 每点一行', async () => {
  const h = makeHarness();
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1);

  h.core.observe(obs({ seq: 2, turn: null, fingerprint: null, thinking: true }));
  assert.equal(h.aborts, 0);
  assert.equal(h.asks.length, 1);

  // 身份解析为不同决策点 ⇒ 此时才允许 supersede。
  h.core.observe(obs({ seq: 2, turn: 2, fingerprint: 'fp2', sufficiency: 'sufficient' }));
  assert.equal(h.aborts, 1, '身份不同才中止旧请求');
  await pump();
  assert.equal(h.asks.length, 2, '新决策点允许一次新请求');
  assert.equal(auditsFor(h, 1).length, 1);
  assert.match(auditsFor(h, 1)[0], /reason=decision_superseded/);

  h.asks[1].resolve({ rawOutput: 'ok2' });
  await pump();
  assert.equal(auditsFor(h, 2).length, 1);
  assert.match(auditsFor(h, 2)[0], /outcome=ran/);
  h.core.close('hide');
  assert.equal(h.audits.length, 2, '两个决策点各一行');
});

test('挂起身份始终不来：close 时给挂起点补一行（best-effort，反例 A 的终局）', async () => {
  const h = makeHarness();
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  h.asks[0].resolve({ rawOutput: 'ok' });
  await pump();
  assert.equal(auditsFor(h, 1).length, 1);

  h.core.observe(obs({ seq: 2, turn: null, fingerprint: null, thinking: true }));
  h.core.close('settle');

  assert.equal(auditsFor(h, 1).length, 1, '旧点不重复');
  assert.equal(auditsFor(h, 2).length, 1, '挂起的新点必须有一行');
  assert.match(auditsFor(h, 2)[0], /reason=/);
  assert.match(auditsFor(h, 2)[0], /detail=identity_unresolved/);
});

test('3 个决策点混合结局（skip / 成功 / 在飞 superseded）⇒ 终局恰 3 行', async () => {
  const h = makeHarness();
  // 点 1：卡片收起，未 sufficient（skip）。
  h.cardVisible = false;
  h.core.observe(obs({ seq: 1, turn: 1, fingerprint: 'fp1' }));
  // 点 2：身份不同 ⇒ supersede 点 1（skip），卡片可见后 sufficient 成功。
  h.cardVisible = true;
  h.core.observe(obs({ seq: 2, turn: 2, fingerprint: 'fp2', sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1);
  h.asks[0].resolve({ rawOutput: 'ok' });
  await pump();
  // 点 3：新身份 ⇒ supersede 点 2（已落行不再补）；sufficient 在飞，close 时中止并落
  // decision_superseded。
  h.core.observe(obs({ seq: 3, turn: 3, fingerprint: 'fp3', sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 2);
  h.core.close('hide');
  assert.equal(h.aborts, 1, '在飞点 close 必须真正中止');

  assert.equal(h.audits.length, 3, '终局恰 3 行');
  for (const seq of [1, 2, 3]) {
    assert.equal(auditsFor(h, seq).length, 1, `seq=${seq} 恰一行`);
  }
  assert.match(auditsFor(h, 1)[0], /reason=card_hidden/);
  assert.match(auditsFor(h, 2)[0], /outcome=ran/);
  assert.match(auditsFor(h, 3)[0], /reason=decision_superseded/);
});

test('两个挂起 seq + 新身份中局解析 ⇒ 旧点与挂起点都有行、行数 = seq 数', () => {
  const h = makeHarness();
  h.core.observe(obs({ seq: 1, turn: 1, fingerprint: 'fp1' }));
  h.core.observe(obs({ seq: 2, turn: null, fingerprint: null, thinking: true }));
  h.core.observe(obs({ seq: 3, turn: null, fingerprint: null, thinking: true }));
  // 新身份在 seq4 解析为不同决策点：应先补 seq2/seq3 挂起行，再 supersede 旧点。
  h.core.observe(obs({ seq: 4, turn: 2, fingerprint: 'fp2' }));
  h.core.close('hide');

  assert.equal(h.audits.length, 4, 'seq1~seq4 各一行');
  for (const seq of [1, 2, 3, 4]) {
    assert.equal(auditsFor(h, seq).length, 1, `seq=${seq} 恰一行`);
  }
  assert.match(auditsFor(h, 2)[0], /detail=identity_unresolved/);
  assert.match(auditsFor(h, 3)[0], /detail=identity_unresolved/);
});

test('开点无档案、中途配好：reason=no_profile 且 profile=no（不再自相矛盾）', () => {
  const h = makeHarness();
  h.profile = { hasProfile: false, loading: false, error: false, profileId: null, name: '' };
  h.core.observe(obs({ seq: 1, turn: 1, fingerprint: 'fp1' }));
  // 点存续期间档案配好（当前 profile=yes），但历史行仍按开点快照落。
  h.profile = { hasProfile: true, loading: false, error: false, profileId: 'p1', name: '模型A' };
  h.core.close('hide');

  const line = auditsFor(h, 1)[0];
  assert.match(line, /reason=no_profile/);
  assert.match(line, /profile=no/);
  assert.equal(line.includes('profile=yes'), false);
});

test('skip 原因用点开启时的档位快照：中途切到 local 不改历史行原因', () => {
  const h = makeHarness();
  h.core.observe(obs({ seq: 1, turn: 1, fingerprint: 'fp1' })); // openMode=explain
  h.mode = 'local';
  h.core.close('hide');
  assert.match(auditsFor(h, 1)[0], /reason=never_sufficient/);
});

test('安装失败降态 DTO：available=false + pipeline_failed 原因可读', () => {
  const dto = buildAdvisorLlmFailureDto('store import failed', 'explain', 123);
  assert.equal(dto.available, false);
  assert.equal(dto.phase, 'error');
  assert.equal(dto.hasProfile, false);
  assert.deepEqual(dto.notice, { kind: 'pipeline_failed', detail: 'store import failed' });
});

test('首点身份滞后：空态不伪造匿名点，身份回来才开点并触发一次', async () => {
  const h = makeHarness();
  h.core.observe(obs({ seq: 1, turn: null, fingerprint: null, thinking: true, sufficiency: 'sufficient' }));
  assert.equal(h.asks.length, 0, '身份未知不得发请求');
  assert.equal(h.audits.length, 0, '不得为匿名点落行');
  assert.equal(h.dtos.length, 0, '不得广播匿名点 DTO');

  h.core.observe(obs({ seq: 1, turn: 1, fingerprint: 'fp1', sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1);
  h.asks[0].resolve({ rawOutput: 'ok' });
  await pump();
  assert.equal(h.audits.length, 1);
  assert.match(h.audits[0], /outcome=ran/);
});

test('多个挂起 seq 身份始终不来：close 时每个未落行点各补一行（best-effort）', async () => {
  const h = makeHarness();
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  h.asks[0].resolve({ rawOutput: 'ok' });
  await pump();
  assert.equal(auditsFor(h, 1).length, 1);

  h.core.observe(obs({ seq: 2, turn: null, fingerprint: null, thinking: true }));
  h.core.observe(obs({ seq: 3, turn: null, fingerprint: null, thinking: true }));
  h.core.close('settle');

  assert.equal(h.audits.length, 3, '旧点 1 行 + 两个挂起点各 1 行');
  for (const seq of [1, 2, 3]) {
    assert.equal(auditsFor(h, seq).length, 1, `seq=${seq} 恰一行`);
  }
  assert.match(auditsFor(h, 2)[0], /detail=identity_unresolved/);
  assert.match(auditsFor(h, 3)[0], /detail=identity_unresolved/);
});

// ── ADR-460 D6：偏好对（观测，非训练） ─────────────────────────────────────

test('偏好对：深度 ran 后下一回合收束回填 —— engine/llm/user 三 pick 对齐', async () => {
  const h = makeHarness({ mode: 'deep', protocolRound: 5 });
  h.core.observe(obs({ seq: 7, turn: 5, fingerprint: 'fp5' }));
  await pump();
  assert.equal(h.asks.length, 1);
  h.asks[0].resolve({ rawOutput: '{"action_id":"use_skill:1"}' });
  await pump();

  // 决策点开启于协议回合 5 ⇒ 动作属于回合 6 收束；收束只缓存，点关闭才落行。
  h.core.noteRoundClosed({
    round: 6,
    my: [{ kind: 'skill', skillName: '技能B', switchToName: null }],
  });
  assert.equal(h.pairs.length, 0, '收束只缓存 user_actual，点关闭才落行');

  // 同一回合重复收束不覆盖；关闭后恰一行。
  h.core.noteRoundClosed({
    round: 6,
    my: [{ kind: 'switch', skillName: null, switchToName: '备用宠' }],
  });
  h.core.close('hide');
  assert.equal(h.pairs.length, 1);
  assert.deepEqual(h.pairs[0], {
    ts: 1000,
    session: 'sess_test',
    seq: 7,
    turn: 5,
    fp: 'fp5',
    mode: 'deep',
    engine_pick: 'use_skill:0',
    llm_pick: 'use_skill:1',
    user_actual: 'use_skill:1',
    agree_engine: false,
    agree_llm: true,
    sufficiency: null,
  });
});

test('偏好对：user_actual 解析不出 ⇒ 整行丢弃（不留半行）', async () => {
  const h = makeHarness({ mode: 'deep', protocolRound: 5 });
  h.core.observe(obs({ seq: 7, turn: 5, fingerprint: 'fp5' }));
  await pump();
  h.asks[0].resolve({ rawOutput: '{"action_id":"use_skill:1"}' });
  await pump();

  // 技能名不在该点建议 actionIds 表里（含明暗歧义）⇒ 关闭时整行丢弃。
  h.core.noteRoundClosed({
    round: 6,
    my: [{ kind: 'skill', skillName: '未知技能', switchToName: null }],
  });
  // 非动作行（特性 / 阵亡）也不产行。
  h.core.noteRoundClosed({
    round: 6,
    my: [{ kind: 'faint', skillName: null, switchToName: null }],
  });
  h.core.close('hide');
  assert.equal(h.pairs.length, 0, '解析不出 user_actual ⇒ 不留半行');
});

test('偏好对：无深度意见 ⇒ llm_pick=null、agree_llm=null；引擎一致时 agree_engine=true', async () => {
  const h = makeHarness({ mode: 'deep', protocolRound: 2, deepPick: null });
  h.core.observe(obs({ seq: 3, turn: 2, fingerprint: 'fp2' }));
  await pump();
  h.asks[0].resolve({ rawOutput: '不是 JSON' });
  await pump();

  h.core.noteRoundClosed({
    round: 3,
    my: [{ kind: 'skill', skillName: '技能A', switchToName: null }],
  });
  h.core.close('hide');
  assert.equal(h.pairs.length, 1);
  assert.equal(h.pairs[0].llm_pick, null);
  assert.equal(h.pairs[0].agree_llm, null);
  assert.equal(h.pairs[0].user_actual, 'use_skill:0');
  assert.equal(h.pairs[0].agree_engine, true);
});

test('偏好对：换人动作回填 + 非下一回合收束不配对（不猜时间窗）', async () => {
  const h = makeHarness({
    mode: 'deep',
    protocolRound: 4,
  });
  h.core.observe(obs({ seq: 9, turn: 4, fingerprint: 'fp4' }));
  await pump();
  h.asks[0].resolve({ rawOutput: '{"action_id":"switch_pet:2"}' });
  await pump();

  // 收束回合不是 decisionRound + 1 ⇒ 不配对。
  h.core.noteRoundClosed({
    round: 6,
    my: [{ kind: 'switch', skillName: null, switchToName: '技能A' }],
  });
  h.core.close('hide');
  assert.equal(h.pairs.length, 0);

  // 正确窗口：回合 5 收束、换人目标经 actionIds 的「换上·X」反查。
  const h2 = makeHarness({ mode: 'deep', protocolRound: 4, deepPick: 'switch_pet:2' });
  h2.core.observe(obs({ seq: 9, turn: 4, fingerprint: 'fp4', actionIds: { '换上·备用宠': 'switch_pet:2' } }));
  await pump();
  h2.asks[0].resolve({ rawOutput: '{"action_id":"switch_pet:2"}' });
  await pump();
  h2.core.noteRoundClosed({
    round: 5,
    my: [{ kind: 'switch', skillName: null, switchToName: '备用宠' }],
  });
  h2.core.close('hide');
  assert.equal(h2.pairs.length, 1);
  assert.equal(h2.pairs[0].user_actual, 'switch_pet:2');
  assert.equal(h2.pairs[0].agree_llm, true);
});

test('偏好对：收束后决策点被下一个点 supersede ⇒ 旧点关闭即落行（不重复）', async () => {
  const h = makeHarness({ mode: 'deep', protocolRound: 5 });
  h.core.observe(obs({ seq: 7, turn: 5, fingerprint: 'fp5' }));
  await pump();
  h.asks[0].resolve({ rawOutput: '{"action_id":"use_skill:1"}' });
  await pump();
  h.core.noteRoundClosed({
    round: 6,
    my: [{ kind: 'skill', skillName: '技能B', switchToName: null }],
  });

  // 下一决策点（身份不同）⇒ supersede 旧点，旧点带 user_actual 即落行。
  h.core.observe(obs({ seq: 8, turn: 6, fingerprint: 'fp6' }));
  await pump();
  assert.equal(h.pairs.length, 1);
  assert.equal(h.pairs[0].seq, 7);
  assert.equal(h.pairs[0].user_actual, 'use_skill:1');

  h.core.close('hide');
  assert.equal(h.pairs.length, 1, '旧点不得二次落行');
});

test('偏好对：收束先到、深度意见后到 ⇒ 点关闭时 llm_pick 已定稿（不落 null 半成品）', async () => {
  const h = makeHarness({ mode: 'deep', protocolRound: 5 });
  h.core.observe(obs({ seq: 7, turn: 5, fingerprint: 'fp5' }));
  await pump();
  assert.equal(h.asks.length, 1, 'auto 深度在飞');

  // 用户先出手：收束到达时请求仍 in-flight ⇒ 只缓存 user_actual。
  h.core.noteRoundClosed({
    round: 6,
    my: [{ kind: 'skill', skillName: '技能B', switchToName: null }],
  });
  assert.equal(h.pairs.length, 0);

  // 深度意见随后 ran（同点仍 current）⇒ llm_pick 定稿。
  h.asks[0].resolve({ rawOutput: '{"action_id":"use_skill:1"}' });
  await pump();
  assert.match(auditsFor(h, 7)[0], /outcome=ran/);

  // 点关闭时才落行：三 pick 同源、llm_pick 非 null。
  h.core.close('hide');
  assert.equal(h.pairs.length, 1);
  assert.equal(h.pairs[0].llm_pick, 'use_skill:1');
  assert.equal(h.pairs[0].user_actual, 'use_skill:1');
  assert.equal(h.pairs[0].agree_llm, true);
});

test('偏好对：close(settle) 后迟到收束不得兜底落行（清空 + 守卫双保险）', () => {
  const h = makeHarness({ protocolRound: 1 });
  h.core.observe(obs({ seq: 1, turn: 1, fingerprint: 'fp1' }));
  // 同回合身份变化 ⇒ 旧点进 pending（无 user_actual），随后 close。
  h.core.observe(obs({ seq: 2, turn: 2, fingerprint: 'fp2' }));
  const internals = h.core as unknown as {
    pendingPairs: Array<Record<string, unknown>>;
    roundCloseArmed: boolean;
  };
  assert.ok(internals.pendingPairs.length > 0, '前置：确有等待收束的 pending');

  h.core.close('settle');
  assert.equal(internals.pendingPairs.length, 0, 'close 必须清空 pending（防线 A）');
  assert.equal(internals.roundCloseArmed, false, 'close 必须关闭收束回填（防线 B）');

  // 模拟「清空防线被绕过」：残留一条旧代际 pending ⇒ 守卫必须独立拦下。
  internals.pendingPairs.push({
    ts: 1000,
    session: 'sess_old',
    seq: 99,
    turn: 99,
    fp: 'fp99',
    mode: 'deep',
    enginePick: 'use_skill:0',
    enginePickIsActionId: true,
    llmPick: null,
    sufficiency: null,
    actionIds: { 技能A: 'use_skill:0' },
    decisionRound: 1,
    userActual: null,
  });
  h.core.noteRoundClosed({
    round: 2,
    my: [{ kind: 'skill', skillName: '技能A', switchToName: null }],
  });
  assert.equal(h.pairs.length, 0, '关闭后旧会话收束不得落任何行');
});

test('偏好对：close(hide) 后迟到收束不得兜底落行（同口径）', () => {
  const h = makeHarness({ protocolRound: 1 });
  h.core.observe(obs({ seq: 1, turn: 1, fingerprint: 'fp1' }));
  h.core.observe(obs({ seq: 2, turn: 2, fingerprint: 'fp2' }));
  const internals = h.core as unknown as {
    pendingPairs: Array<Record<string, unknown>>;
    roundCloseArmed: boolean;
  };

  h.core.close('hide');
  assert.equal(internals.pendingPairs.length, 0, 'close 必须清空 pending（防线 A）');
  assert.equal(internals.roundCloseArmed, false, 'close 必须关闭收束回填（防线 B）');

  // 同 settle：清空防线被绕过时，守卫必须独立拦下旧代际 pending。
  internals.pendingPairs.push({
    ts: 1000,
    session: 'sess_old',
    seq: 99,
    turn: 99,
    fp: 'fp99',
    mode: 'deep',
    enginePick: 'use_skill:0',
    enginePickIsActionId: true,
    llmPick: null,
    sufficiency: null,
    actionIds: { 技能A: 'use_skill:0' },
    decisionRound: 1,
    userActual: null,
  });
  h.core.noteRoundClosed({
    round: 2,
    my: [{ kind: 'skill', skillName: '技能A', switchToName: null }],
  });
  assert.equal(h.pairs.length, 0);
});

test('偏好对：close 后即使残留 pending 也不得兜底（守卫独立生效）', () => {
  const h = makeHarness({ protocolRound: 1 });
  h.core.observe(obs({ seq: 1, turn: 1, fingerprint: 'fp1' }));
  h.core.close('settle');

  // 模拟「清空防线被绕过」：关闭后残留一条旧代际 pending。
  const internals = h.core as unknown as {
    pendingPairs: Array<Record<string, unknown>>;
  };
  internals.pendingPairs.push({
    ts: 1000,
    session: 'sess_old',
    seq: 99,
    turn: 99,
    fp: 'fp99',
    mode: 'deep',
    enginePick: 'use_skill:0',
    enginePickIsActionId: true,
    llmPick: null,
    sufficiency: null,
    actionIds: { 技能A: 'use_skill:0' },
    decisionRound: 1,
    userActual: null,
  });

  h.core.noteRoundClosed({
    round: 2,
    my: [{ kind: 'skill', skillName: '技能A', switchToName: null }],
  });
  assert.equal(h.pairs.length, 0, '旧代际 pending 不得经 close 后的收束落行');
});

test('偏好对：close 后新决策点重新武装收束回填（管线可复用）', async () => {
  const h = makeHarness({ protocolRound: 3 });
  h.core.observe(obs({ seq: 1, turn: 1, fingerprint: 'fp1' }));
  h.core.close('hide');

  h.protocolRound = 5;
  h.core.observe(obs({ seq: 5, turn: 5, fingerprint: 'fp5' }));
  await pump();
  h.core.noteRoundClosed({
    round: 6,
    my: [{ kind: 'skill', skillName: '技能A', switchToName: null }],
  });
  h.core.close('hide');
  assert.equal(h.pairs.length, 1, '新对局必须能正常回填');
  assert.equal(h.pairs[0].seq, 5);
});

test('偏好对：engine_pick 展示名回退 ⇒ agree_engine=null（不伪造 false）', async () => {
  const h = makeHarness({ mode: 'deep', protocolRound: 1, deepPick: 'use_skill:0' });
  h.core.observe(
    obs({
      seq: 1,
      turn: 1,
      fingerprint: 'fp1',
      enginePick: '技能A',
      enginePickIsActionId: false,
    }),
  );
  await pump();
  h.asks[0].resolve({ rawOutput: '{"action_id":"use_skill:0"}' });
  await pump();

  h.core.noteRoundClosed({
    round: 2,
    my: [{ kind: 'skill', skillName: '技能A', switchToName: null }],
  });
  h.core.close('hide');
  assert.equal(h.pairs.length, 1);
  assert.equal(h.pairs[0].engine_pick, '技能A');
  assert.equal(h.pairs[0].user_actual, 'use_skill:0');
  assert.equal(h.pairs[0].agree_engine, null, '跨词法比较必须记未知');
  assert.equal(h.pairs[0].agree_llm, true);
});

// ── ADR-474 D7/D8：耗时拆分 / 决策点唯一序号 / 会话汇总（追加，不改既有用例） ──────

interface ClockAsk {
  handlers: { onDelta: (text: string) => void; onError: (message: string) => void };
  resolve: (value: { rawOutput: string } | null) => void;
}

/**
 * 追加用例专用最小依赖：`nowMs` 由用例推进（既有 `makeHarness` 的时钟固定为 1000，
 * 无法区分各段耗时；不改它，这里自建）。
 */
function makeClockHarness(opts: {
  emitSummary?: (body: string) => void;
  readLocalNetAttempts?: () => number;
} = {}): {
  core: Core;
  audits: string[];
  summaries: string[];
  asks: ClockAsk[];
  tick(ms: number): void;
} {
  let now = 0;
  const audits: string[] = [];
  const summaries: string[] = [];
  const asks: ClockAsk[] = [];
  const core = new AdvisorLlmPipelineCore({
    nowMs: () => now,
    readMode: () => 'explain',
    readProfile: () => ({ hasProfile: true, loading: false, error: false, profileId: 'p1', name: '模型A' }),
    readCardVisible: () => true,
    isDisplaySessionOpen: () => true,
    ensureProfiles: () => {},
    getCorpus: () => ({ historyLines: [], revealedSkills: [], enemyNames: ['敌方'] }),
    fetchPopularBuilds: async () => {
      now += 10;
      return undefined;
    },
    buildDoc: () => {
      now += 20;
      return { system: 'sys', user: 'ctx', approxTokens: 10, gPromptVersion: 'v1' };
    },
    ask: (_doc, _profileId, handlers) =>
      new Promise((resolve) => {
        asks.push({ handlers, resolve });
      }),
    validateDeep: () => null,
    emitAudit: (body) => {
      audits.push(body);
    },
    broadcast: () => {},
    createAbortController: () => {
      const controller = new AbortController();
      return { signal: controller.signal, abort: () => controller.abort() };
    },
    readProtocolRound: () => 1,
    readSessionId: () => 'sess_test',
    appendPreferencePair: () => {},
    ...(opts.emitSummary
      ? {
          emitSummary: (body: string) => {
            summaries.push(body);
            opts.emitSummary?.(body);
          },
        }
      : {}),
    ...(opts.readLocalNetAttempts
      ? { readLocalNetAttempts: opts.readLocalNetAttempts }
      : {}),
  });
  return {
    core,
    audits,
    summaries,
    asks,
    tick(ms: number) {
      now += ms;
    },
  };
}

test('耗时拆分：跑完一次请求的审计行含 pt= 与四段耗时（都是数字）', async () => {
  const h = makeClockHarness();
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1);

  // 时钟：请求发出 at 0 → fetch +10 → doc +20 → 等首字 +60 → 结束再 +5。
  h.tick(60);
  h.asks[0].handlers.onDelta('首字');
  h.tick(5);
  h.asks[0].resolve({ rawOutput: '首字' });
  await pump();

  const line = auditsFor(h, 1)[0];
  assert.ok(line, '本决策点恰一行审计');
  assert.match(line, / pt=1 /);
  assert.match(line, / fetch_ms=10 /);
  assert.match(line, / doc_ms=20 /);
  assert.match(line, / ttft_ms=60 /);
  assert.match(line, / total_ms=95 /);
  assert.match(line, / ms=95 /);
});

test('同一决策点的可用性事件推进 seq：审计行 pt 不变、seq 取推进后的值', () => {
  const h = makeClockHarness();
  h.core.observe(obs({ seq: 1, sufficiency: 'insufficient' }));
  // 同身份、seq 前进 = 可用性事件（点没换）。
  h.core.observe(obs({ seq: 2, sufficiency: 'insufficient' }));
  h.core.close('hide');

  assert.equal(auditsFor(h, 1).length, 0, '行落在推进后的 seq 上');
  const line = auditsFor(h, 2)[0];
  assert.ok(line);
  assert.match(line, / pt=1 /, 'pt 是决策点唯一序号，不随可用性事件变');
  assert.match(line, / seq=2 /);
  assert.match(line, / reason=never_sufficient/);
});

test('emitSummary：close 落一行 [llm-summary] 含 points=；未提供则不产生额外审计行', () => {
  const summaries: string[] = [];
  const h = makeClockHarness({ emitSummary: (body) => summaries.push(body) });
  h.core.observe(obs({ sufficiency: 'insufficient' }));
  h.core.close('hide');
  assert.equal(summaries.length, 1);
  assert.match(summaries[0], /^\[llm-summary\] /);
  assert.match(summaries[0], /points=1/);
  assert.match(summaries[0], /skipped=1/);
  assert.equal(h.audits.length, 1, '逐点审计行不被汇总行搅动');

  const h2 = makeClockHarness();
  h2.core.observe(obs({ sufficiency: 'insufficient' }));
  h2.core.close('hide');
  assert.equal(h2.summaries.length, 0);
  assert.equal(h2.audits.length, 1, '未提供 emitSummary ⇒ 无额外行');

  // 空会话（没有任何决策点）⇒ 不落汇总。
  const h3 = makeClockHarness({ emitSummary: (body) => summaries.push(body) });
  h3.core.close('hide');
  assert.equal(h3.audits.length, 0);
  assert.equal(h3.summaries.length, 0);
});

test('emitSummary：撤回计数 / p95 耗时 / local 网络计数落汇总（ADR-513 P1）', async () => {
  const summaries: string[] = [];
  let netAttempts = 0;
  const h = makeClockHarness({
    emitSummary: (body) => summaries.push(body),
    readLocalNetAttempts: () => netAttempts,
  });
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1);
  h.tick(40);
  h.asks[0].handlers.onDelta('在飞讲解');
  // state 不可用 ⇒ 中止在飞请求并撤回正文，计一次 withdraw。
  h.core.observe(obs({ sufficiency: 'sufficient', state: 'unavailable' }));
  h.core.close('hide');

  assert.equal(summaries.length, 1);
  const line = summaries[0];
  assert.match(line, /withdraw=1/);
  assert.match(line, /local_net=0/);
  // med / p95 同源数组：有样本时必须为数字（不是 `-`）。
  assert.match(line, /p95_life_ms=\d+/);
  assert.match(line, /p95_total_ms=\d+/);
  assert.doesNotMatch(line, /p95_life_ms=-/);
  assert.doesNotMatch(line, /p95_total_ms=-/);
  // 无 readLocalNetAttempts 时记 null（`-`），不伪造成 0。
  const summaries2: string[] = [];
  const h2 = makeClockHarness({ emitSummary: (body) => summaries2.push(body) });
  h2.core.observe(obs({ sufficiency: 'insufficient' }));
  h2.core.close('hide');
  assert.match(summaries2[0], /local_net=-/);
  assert.equal(netAttempts, 0);
});

test('B 轨 B0：决策点结论侧车 emitDecisionTrace 输出 LLM 臂真实元数据', async () => {
  const h = makeHarness({ sessionId: 'display-1' });
  h.profile = {
    hasProfile: true,
    loading: false,
    error: false,
    profileId: 'p1',
    name: '模型A',
    profiles: [
      { id: 'p1', name: '模型A', model: 'mimo-v2', protocol: 'openai_chat', thinkingLevel: 'off' },
    ],
    thinkingLevel: 'off',
  } as Harness['profile'];
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 1);
  h.asks[0].handlers.onDelta('建议');
  h.asks[0].resolve({ rawOutput: '建议 use_skill:1' });
  await pump();
  const ev = h.traces.find((t) => t.turn === 1 && t.outcome === 'ran');
  assert.ok(ev, 'emitDecisionTrace 应收到 ran 事件');
  assert.equal(ev!.sessionId, 'display-1');
  assert.equal(ev!.stateFingerprint, 'fp1');
  assert.equal(ev!.identityFingerprint, 'fp1');
  assert.equal(ev!.profileId, 'p1');
  assert.equal(ev!.model, 'mimo-v2');
  assert.equal(ev!.thinkingLevel, 'off');
  assert.equal(ev!.state, 'ok');
  assert.equal(ev!.promptVersion, null);
  assert.equal(ev!.outcome, 'ran');
});
