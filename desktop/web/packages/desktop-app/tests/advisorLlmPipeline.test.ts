/**
 * ADR-460 P3（前半）：主窗军师 LLM 管线容器纯核心单测。
 *
 * 覆盖验收口径：
 * - opened → sufficient 只触发一次；同决策点重复 sufficient 不重发；
 * - superseded 中止在飞请求（AbortController.abort 被调用）并留痕；
 * - 身份过期的回包丢弃（不写 DTO、不产生第二行审计）；
 * - card_hidden / state_not_ok / mode_local / no_profile 分支不发请求；
 * - 每决策点恰一行 `[llm-audit] kind=decision`；
 * - 深度档本批仅手动（自动不触发；手动触发 + 校验回推）；
 * - DTO 携带 profileName / hasProfile / 正文 / 进行中态 / 决策指纹。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

// 源码内相对导入为 vite 风格无扩展名（'./x'）；先装解析钩子再动态加载被测模块。
await import('./panelReplayHooks.mjs');
const { AdvisorLlmPipelineCore, isSufficientSignal, buildAdvisorLlmFailureDto } = await import(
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
  deepValidations: Array<{ rawOutput: string; enginePick: string | null; includeEnginePrior: boolean }>;
  ensureProfilesCalls: number[];
  mode: 'local' | 'explain' | 'deep';
  profile: { hasProfile: boolean; loading: boolean; error: boolean; profileId: string | null; name: string };
  cardVisible: boolean;
  displayOpen: boolean;
  buildDocCalls: Array<{ mode?: string; includeEnginePrior?: boolean }>;
  buildDoc: () => { system: string; user: string; approxTokens: number; gPromptVersion: string } | null;
}

function makeHarness(overrides: Partial<Harness> = {}): Harness {
  const h = {
    audits: [] as string[],
    dtos: [] as Dto[],
    asks: [] as AskRecord[],
    aborts: 0,
    deepValidations: [] as Harness['deepValidations'],
    ensureProfilesCalls: [] as number[],
    mode: 'explain' as 'local' | 'explain' | 'deep',
    profile: { hasProfile: true, loading: false, error: false, profileId: 'p1', name: '模型A' },
    cardVisible: true,
    displayOpen: true,
    buildDocCalls: [] as Harness['buildDocCalls'],
    buildDoc: () => ({ system: 'sys', user: 'ctx', approxTokens: 10, gPromptVersion: 'v1' }),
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
    getCorpus: () => ({ historyLines: [], revealedSkills: [], enemyNames: ['敌方'] }),
    fetchPopularBuilds: async () => undefined,
    buildDoc: (corpus) => {
      h.buildDocCalls.push(corpus as Harness['buildDocCalls'][number]);
      return h.buildDoc();
    },
    ask: (doc, profileId, handlers, signal) =>
      new Promise((resolve) => {
        h.asks.push({ doc, profileId, handlers, signal, resolve });
      }),
    validateDeep: (rawOutput, enginePick, includeEnginePrior) => {
      h.deepValidations.push({ rawOutput, enginePick, includeEnginePrior });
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

test('深度档：自动不触发（D5.4 登记下一批）；手动触发 + 校验回推 + 恰一行', async () => {
  const h = makeHarness({ mode: 'deep' });
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  await pump();
  assert.equal(h.asks.length, 0, '深度档本批仅手动');

  h.core.manual(true);
  await pump();
  assert.equal(h.asks.length, 1);
  assert.equal(h.buildDocCalls.length, 1);
  assert.equal(h.buildDocCalls[0].mode, 'deep');
  assert.equal(h.buildDocCalls[0].includeEnginePrior, true);

  h.asks[0].resolve({ rawOutput: 'use_skill:1' });
  await pump();
  assert.equal(h.deepValidations.length, 1);
  assert.equal(h.deepValidations[0].rawOutput, 'use_skill:1');
  assert.equal(h.deepValidations[0].enginePick, 'use_skill:0');
  assert.equal(auditsFor(h, 1).length, 1);
  assert.match(auditsFor(h, 1)[0], /outcome=ran/);
  assert.match(auditsFor(h, 1)[0], /trigger=manual/);

  // 关闭后不得再补第二行。
  h.core.close('hide');
  assert.equal(auditsFor(h, 1).length, 1);
});

test('深度档：无手动请求时关闭记 never_sufficient（detail=auto_deep_deferred）', () => {
  const h = makeHarness({ mode: 'deep' });
  h.core.observe(obs({ sufficiency: 'sufficient' }));
  h.core.close('hide');
  assert.match(auditsFor(h, 1)[0], /reason=never_sufficient/);
  assert.match(auditsFor(h, 1)[0], /detail=auto_deep_deferred/);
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
