/**
 * LLM 军师讲解服务——Web 战斗助手与 Windows 浮窗的**单一共享实现**
 * （ADR-071 S1 讲解档 / S3 深度档 · ADR-073 D7；2026-10-02 由双镜像收敛，
 * 浮窗经 `@web/core/advisorExplain` 别名引用本模块，原 desktop-app
 * `lib/advisorExplain.ts` 已删除，禁止再建第二份）。
 *
 * 数据流（L1-012 同名同义）：
 *   wasm `sessionAdvice()`（E 块建议透传）
 *   → wasm `advisor_context()`（Rust 侧从会话态提取 A/B/C/D/F + provenance）
 *   → `askAssistant()`（ADR-045 BYOK 链；G 指令块折叠进问题前缀）。
 *
 * 两域差异只在 corpus 供给方（ADR-073 D3/D5/D8），实现单源：
 * - D/C 块来源：Web 模拟取引擎战报 log 尾部；浮窗取协议行文本地缓冲
 *   （advisorContextBuffer）。均由消费方经 [AdvisorExplainCorpus] 传入。
 * - 深度档校验后的 DPO 偏好**不落库**（用户 2026-09-28 拍板「暂时不做」，ADR-059
 *   「偏好采集只在悬浮助手域」维持）；本模块只负责组装与流式，校验由消费方执行。
 * - popular_builds 由消费方经服务端 common-builds 链取数后传入（Web 无 Tauri 宿主）。
 */
import { advisorContext, battleLegalActionsEnvelope, sessionAdvice } from '../wasm/battleCore';
import { freshWorkerAdvice } from '../wasm/advisorWorkerHost';
import { askAssistant, type AiRequestThinkingLevel, type AiUsage } from '../api/aiAssistant';

/**
 * ADR-460 P2-2b 军师读数接缝：Worker 宿主形态下会话侧无作业（`sessionAdvice` 恒
 * 「推演中」载荷），优先取 Worker 里程碑装配回传；新鲜度 = 载荷指纹与当前会话指纹
 * （合法动作包络，状态级、与侧无关）一致；无新鲜回传回落会话读操作（inline 装配 /
 * 推演中）。inline 形态下 `freshWorkerAdvice` 恒 null，行为与旧版逐字相同。
 *
 * ★ issue #187（复核 high 修复，2026-12-13）：比对层 = **身份层**（与
 * `advisorWorkerHost.freshWorkerAdvice` 的 payload 侧回落链成对——谁单独改一层，
 * 两枚指纹在身份层启用后永不相等 ⇒ worker 装配恒被丢弃 ⇒ 讲解/深度档的引擎证据块
 * 永久「推演中」占位）。hp/energy/冷却修订不算过期。
 */
export function engineAdviceRawForHost(): string | null {
  let curFp: string | null = null;
  try {
    const env = battleLegalActionsEnvelope(0);
    curFp = env.identity_fingerprint ?? env.state_fingerprint ?? null;
  } catch {
    curFp = null;
  }
  return freshWorkerAdvice(curFp) ?? sessionAdvice();
}

export interface AdvisorExplainHandlers {
  onDelta: (text: string) => void;
  onDone: (usage: AiUsage | null) => void;
  onError: (message: string) => void;
}

export interface AdvisorExplainResult {
  /** 上下文体量（tokens 粗估，UI 可显）。 */
  approxTokens: number;
  gPromptVersion: string;
  /** LLM 原始输出全文（深度档校验用）。 */
  rawOutput: string;
}

export interface AdvisorExplainCorpus {
  /** D 块：跨回合行文（Web 模拟取引擎战报 log 尾部，ADR-073 D8）。 */
  historyLines?: string[];
  /** C 块：已揭示敌方技能（ADR-082 记录模式从敌方技能揭示集传入；空数组 → Rust 侧标「暂无」）。 */
  revealedSkills?: string[];
  /** 敌方配置来源口径（ADR-082：记录模式 = 'protocol' 用户确认真值；缺省 seed_default 显式推测）。 */
  enemyConfigSource?: 'seed_default' | 'protocol';
  /** S3 深度参与档（opt-in）。 */
  mode?: 'explain' | 'deep';
  /** S4：热门配置（{ 精灵名: {…} }，环境统计先验；失败静默缺省）。 */
  popularBuilds?: Record<string, unknown>;
  /** S4：深度档先验注入开关（D2 默认 false = 不注入）。 */
  includeEnginePrior?: boolean;
  /** RM-LINEUP-007 B：我方队卡剧本原始 JSON（`team_gamescript/v1`；缺省不渲染计划块）。 */
  myGamescript?: string | null;
}

/** 讲解上下文文档（G 指令 + A~F 战局上下文，wasm 侧组装产物——可跨窗经事件回路传递）。 */
export interface AdvisorExplainDoc {
  /** G 指令块（短常量任务指令，进 question）。 */
  system: string;
  /** A~F 战局上下文（体量主体，进 context 块）。 */
  user: string;
  approxTokens: number;
  gPromptVersion: string;
  /** F-99（2026-10-16）：分块字数（A_rule/B_pokedex/C_dynamic/D_history/E_engine_eval/F_prior）
   *  ——体量观测用（瘦身前后对表；wasm 侧 stats.block_chars）。 */
  blockChars?: Record<string, number>;
}

/** 主窗 → 浮窗 `EV_OVERLAY_ADVISOR_CONTEXT` 回包载荷（ok:false = 本机无从组装）。 */
export interface AdvisorExplainDocResponse {
  requestId: string;
  ok: boolean;
  system?: string;
  user?: string;
  approxTokens?: number;
  gPromptVersion?: string;
}

/** 单飞行通道：新讲解先中止上一次（SSE 流防并行双写，与浮窗同口径）。 */
let activeController: AbortController | null = null;

/**
 * 组装讲解上下文（wasm 侧）——**只能跑在持有引擎会话的窗口**（Web 战斗页 / 桌面主窗）。
 *
 * 2026-10-15 LLM 上线前置：浮窗无 wasm，取数经事件回路回主窗（ADR-095 同款
 * `advisorExplainContext` 动作 → 本函数 → `EV_OVERLAY_ADVISOR_CONTEXT` 回推 doc），
 * 浮窗只做 `askAdvisorWithDoc` 流式。返回 null = 本机无从组装（wasm 未就绪 /
 * 无活动会话）——调用方按空态降级。
 */
export function buildAdvisorExplainDoc(corpus: AdvisorExplainCorpus): AdvisorExplainDoc | null {
  // ADR-460 P2-2b 读数接缝：worker 宿主形态下会话侧无作业（sessionAdvice 恒「推演中」），
  // 优先取 Worker 里程碑装配回传；无新鲜回传再回落会话读操作。
  const adviceRaw = engineAdviceRawForHost();
  const engineAdvice = adviceRaw ? safeParse(adviceRaw) : null;
  // ADR-459 P1-2：引擎停发（state=unavailable / 带 reason）时不得把停发载荷当 E 块
  // 继续让 LLM 生成建议；返回 null 由 UI 走无上下文降级。
  if (engineAdvice && typeof engineAdvice === 'object') {
    const a = engineAdvice as Record<string, unknown>;
    if (a.state === 'unavailable' || (typeof a.reason === 'string' && a.reason.length > 0)) {
      return null;
    }
  }
  const deep = corpus.mode === 'deep';
  const doc = advisorContext({
    enemy_config_source: corpus.enemyConfigSource ?? 'seed_default',
    mode: deep ? 'deep' : 'explain',
    include_engine_prior: corpus.includeEnginePrior ?? false,
    engine_advice: deep ? undefined : (engineAdvice ?? undefined),
    history_lines: corpus.historyLines ?? [],
    revealed_skills: corpus.revealedSkills ?? [],
    popular_builds: corpus.popularBuilds,
    my_gamescript: corpus.myGamescript ?? undefined,
  });
  if (!doc) return null;

  const system = typeof doc.system_prompt === 'string' ? doc.system_prompt : '';
  const user = typeof doc.user_prompt === 'string' ? doc.user_prompt : '';
  if (!user) return null;
  const stats = (doc.stats ?? {}) as { approx_tokens?: number; block_chars?: unknown };
  // F-99：分块字数（serde_wasm_bindgen 的 BTreeMap 经 to_js = JS Map——两种形态都收）。
  const blockChars: Record<string, number> = {};
  const rawBlocks = stats.block_chars;
  if (rawBlocks instanceof Map) {
    for (const [k, v] of rawBlocks) blockChars[String(k)] = Number(v) || 0;
  } else if (rawBlocks && typeof rawBlocks === 'object') {
    for (const [k, v] of Object.entries(rawBlocks as Record<string, unknown>)) {
      blockChars[k] = Number(v) || 0;
    }
  }
  return {
    system,
    user,
    approxTokens: typeof stats.approx_tokens === 'number' ? stats.approx_tokens : 0,
    gPromptVersion: typeof doc.g_prompt_version === 'string' ? doc.g_prompt_version : '',
    ...(Object.keys(blockChars).length > 0 ? { blockChars } : {}),
  };
}

/**
 * 以已组装的 doc 发起一次 BYOK 流式讲解（网络侧，任意窗口可跑——浮窗用本入口，
 * doc 由主窗经事件回路供给）。返回 null = 流失败 / 被下一次讲解顶掉。
 *
 * [signal]（ADR-460 P3，可选）：调用方自持的取消信号。主窗军师管线容器按决策点
 * 中止在飞请求时传入；不给则保持既有「新讲解先中止上一次」的单飞行语义（浮窗 /
 * Web 战斗页原样）。外部 signal 不占用也不改写模块级 `activeController`——两条
 * 通道各自负责自己的取消，避免跨调用方互相顶掉。
 *
 * [thinkingLevel]：请求级思考档覆盖（2026-12-23 按功能选择器；缺省 `'off'` 保持军师
 * 时敏链默认——高思考档 TTFT 可达分钟级，35s 回合窗内拿不到结果）。
 */
export async function askAdvisorWithDoc(
  doc: AdvisorExplainDoc,
  modelProfileId: string,
  handlers: AdvisorExplainHandlers,
  signal?: AbortSignal,
  thinkingLevel: AiRequestThinkingLevel = 'off',
): Promise<AdvisorExplainResult | null> {
  const { system, user } = doc;

  // ADR-076 P2 / DEF-1 修复：上下文走 `context` 字段（【用户上下文】块注入 system），
  // 不再折叠进 `question` 单串（旧形态数万字符必撞服务端 1000 字符 413 闸，实机讲解从未走通）。
  // `system_prompt`（G 指令，短常量）= 任务指令本体进 question；`user_prompt`（A~F 战局
  // 上下文，体量主体）进 context 块。服务端 system 拼装序：GROUNDED → 用户上下文 → 项目数据。
  let ownController: AbortController | null = null;
  let effectiveSignal: AbortSignal;
  if (signal) {
    effectiveSignal = signal;
  } else {
    activeController?.abort();
    ownController = new AbortController();
    activeController = ownController;
    effectiveSignal = ownController.signal;
  }
  let rawOutput = '';
  try {
    await askAssistant(
      {
        question: system || user,
        style: 'advisor',
        modelProfileId,
        historyLimit: 0,
        // 2026-12-23：默认 off（时敏链）；按功能选择器可传 low/medium/high 覆盖。
        thinkingLevel,
        ...(system && user ? { context: { kind: 'advisor_explain' as const, blocks: [{ title: '战局上下文（规则/双方精灵/局面/历史，引擎真值）', body: user }] } } : {}),
      },
      {
        onMeta: () => {},
        onDelta: (delta) => {
          rawOutput += delta;
          handlers.onDelta(delta);
        },
        onThinking: () => {},
        onDone: handlers.onDone,
        onStreamError: handlers.onError,
      },
      effectiveSignal,
    );
  } catch (err) {
    // 中止（被新一次讲解顶掉 / 决策点作废）：静默；建流前 HTTP/网络失败转 onStreamError（F9 降级）。
    if (effectiveSignal.aborted) return null;
    handlers.onError(err instanceof Error ? err.message : String(err));
    return null;
  } finally {
    if (ownController && activeController === ownController) activeController = null;
  }
  return {
    approxTokens: doc.approxTokens,
    gPromptVersion: doc.gPromptVersion,
    rawOutput,
  };
}

/**
 * 组装讲解上下文并发起一次 BYOK 流式讲解（单窗口自足形态：Web 战斗页用——本窗有
 * wasm 会话；浮窗改走 `buildAdvisorExplainDoc` 主窗取数 + `askAdvisorWithDoc` 流式）。
 *
 * [modelProfileId]：ADR-045 模型档案 id（无档案由调用方拦截提示）。
 * 返回 null 表示本机无从组装（wasm 未就绪 / 无活动会话）——调用方按空态降级。
 */
export async function explainAdvisorTurn(
  modelProfileId: string,
  handlers: AdvisorExplainHandlers,
  corpus: AdvisorExplainCorpus = {},
  thinkingLevel: AiRequestThinkingLevel = 'off',
): Promise<AdvisorExplainResult | null> {
  const doc = buildAdvisorExplainDoc(corpus);
  if (!doc) return null;
  return askAdvisorWithDoc(doc, modelProfileId, handlers, undefined, thinkingLevel);
}

/**
 * 校验 action_id 形态（与 Rust `battle_ai::deep_advisor::action_id_for` 同一词法）：
 * - `use_skill:{i}` / `use_skill:{i}:light` / `use_skill:{i}:dark`
 * - 基础动作可带 `+resonance`（如 `use_skill:3:dark+resonance` / `switch_pet:1+resonance`）
 * - `resonance_only`
 * - `wait`（眩晕时的空动作）
 */
const ACTION_ID_RE =
  /^(?:use_skill:\d+(?::(?:light|dark))?(?:\+resonance)?|switch_pet:\d+(?:\+resonance)?|resonance_only|wait)$/;

function isActionId(id: string): boolean {
  return ACTION_ID_RE.test(id);
}

/** 从 session_advice 五区块 JSON 中提取引擎首选 action_id。
 *  ADR-082：主读 `my_recommendation.action_id`（Rust 侧结构化字段，battle_advisor
 *  2026-10-04 起导出）；旧扁平字段猜测保留为兼容回退（防旧 wasm 产物）。 */
export function extractEnginePick(adviceRaw: string | null): string | null {
  if (!adviceRaw) return null;
  try {
    const advice = JSON.parse(adviceRaw) as Record<string, unknown>;
    const rec = advice.my_recommendation as Record<string, unknown> | string | undefined;
    // 主通道：结构化 action_id（与 deep_advisor 合法动作集同空间）
    if (rec && typeof rec === 'object' && typeof rec.action_id === 'string' && isActionId(rec.action_id)) {
      return rec.action_id;
    }
    if (typeof rec === 'string' && isActionId(rec)) {
      return rec;
    }
    if (rec && typeof rec === 'object') {
      if (typeof rec.skill_index === 'number') return `use_skill:${rec.skill_index}`;
      if (typeof rec.pet_index === 'number') return `switch_pet:${rec.pet_index}`;
    }
    return null;
  } catch {
    return null;
  }
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
