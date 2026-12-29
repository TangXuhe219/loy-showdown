/**
 * 对局复盘剧本 `battle_review/v1`：提示词组装 + JSON 解析 + 质量/证据校验（ADR-493 · D2/D8）
 *
 * 口径：
 * - 模型只做「选择/压缩/推断」，事实来自 `battle_digest/v1`；所有意图/判断为 `inferred`；
 * - 不信任模型自证：schema 严格校验、证据引用必须命中 digest 回合/动作、实体白名单
 *   （`mvp_name` 必须在实际出场名单）、候选打法必须过 `team_gamescript/v1` 写门且条件
 *   状态只能是 `inferred`/`unresolved`、无队卡快照时 `plan_comparison` 必须为 null；
 * - 分享卡亮点做数值回查：引言里出现的数字必须能在所引回合的 digest 中找到，
 *   不通过的 bullet 丢弃并记 warning（剩余不足由调用方回退确定性文案）；
 * - 纯逻辑（仅 JSON 解析 + WebCrypto 哈希），无网络/UI。
 * 契约：`docs/contracts/battle_review_v1.md` §3/§6。
 *
 * ✅ 符合 L1-003（纯逻辑）、L1-019（推断/实测分标、不编造）、L2-004（可独立单测）
 */
import type { BattleDigest, BattleDigestRound } from './battleDigest';
import { validateGamescript, isConditionTrusted, type GamescriptWhen } from '../data/teamGamescript';

export const BATTLE_REVIEW_SCHEMA = 'battle_review/v1' as const;
/**
 * 提示词版本：
 * - v2（2026-12-16）：补输出契约嵌套字段说明（v1 只给顶层键，真实模型无法稳定命中校验门）；
 * - v3（2026-12-29）：user 上下文新增【域语义】块（共鸣魔法·进化之力=首领化、
 *   同回合换人+进化=同一精灵连体动作），配合 digest 进化行确定性标注消歧
 *   「同回合换人+进化主体是否同一只」（2026-12-29 用户反馈中置信问题；ADR-493 消费口径）。
 */
export const BATTLE_REVIEW_PROMPT_VERSION = 'battle-review-v3' as const;

/** 与 `ai_assistant` 服务端 context 正文上限 60_000 留余量。 */
const MAX_USER_CONTEXT_CHARS = 55_000;

export interface EvidenceRef {
  turn: number;
  action_index?: number;
}

export interface ReviewKeyRound {
  turn: number;
  reason: string;
  evidence: EvidenceRef[];
}

export interface ReviewSummary {
  one_liner: string;
  win_condition: string;
  key_rounds: ReviewKeyRound[];
}

export interface IntentInference {
  text: string;
  confidence: 'high' | 'medium' | 'low';
  source: 'inferred';
}

export interface RoundReview {
  turn: number;
  my_action: string;
  opp_action: string;
  outcome: string;
  my_intent: IntentInference | null;
  opp_intent: IntentInference | null;
  turning_point: boolean;
  evidence: EvidenceRef[];
}

export type TacticalPatternRelation = 'covered' | 'variant' | 'new' | 'unknown';

/** 独到打法模式（D8 洞察反哺回路采集信号；不自动写任何数据）。 */
export interface TacticalPattern {
  text: string;
  relation_to_plan: TacticalPatternRelation;
  evidence: EvidenceRef[];
}

/** 计划/条件表达未覆盖的条件（D8 反馈信号；不自动改词表/契约）。 */
export interface ConditionGap {
  text: string;
  suggested_goal: string | null;
  evidence: EvidenceRef[];
}

export interface ReviewInsights {
  my_mistakes: Array<{ text: string; evidence: EvidenceRef[] }>;
  opp_mistakes: Array<{ text: string; evidence: EvidenceRef[] }>;
  if_replay: Array<{ text: string }>;
  tactical_patterns?: TacticalPattern[];
  condition_gaps?: ConditionGap[];
}

export type PlanComparisonStatus = 'followed' | 'deviated' | 'not_triggered' | 'not_applicable' | 'unknown';

export interface PlanComparisonItem {
  step_index: number;
  goal: string | null;
  status: PlanComparisonStatus;
  actual_turns: number[];
  note: string;
  evidence?: EvidenceRef[];
}

export interface CandidateAdvice {
  target: 'team_gamescript';
  kind: 'step_draft';
  /** `team_gamescript/v1` 步骤的合法子集（经 validateGamescript 校验）。 */
  draft: Record<string, unknown>;
  rationale: string;
  evidence: EvidenceRef[];
  trust: 'inferred';
}

export interface ShareSection {
  headline: string;
  bullets: Array<{ text: string; evidence: EvidenceRef[] }>;
  mvp_name: string | null;
}

export interface ReviewGenerator {
  provider: string;
  model: string | null;
  profile_id: string | null;
  approx_tokens: number | null;
}

export interface BattleReview {
  schema: typeof BATTLE_REVIEW_SCHEMA;
  prompt_version: string;
  generated_at: string;
  generator: ReviewGenerator;
  source: {
    digest_schema: 'battle_digest/v1';
    digest_hash: string;
    coverage: BattleDigest['coverage'];
    team_script_snapshot_hash: string | null;
  };
  summary: ReviewSummary;
  rounds: RoundReview[];
  insights: ReviewInsights;
  plan_comparison: PlanComparisonItem[] | null;
  candidate_advice: CandidateAdvice[];
  share: ShareSection;
  warnings: string[];
}

export interface BattleReviewPromptDoc {
  system: string;
  user: string;
  approxTokens: number;
  promptVersion: string;
}

export interface BattleReviewPromptOptions {
  /**
   * 开局冻结的队伍剧本快照（`team_gamescript/v1` 原样 JSON）。只把**可信步骤**
   * （无条件 / explicit / confirmed 且 expr 不含 unresolved）喂给模型；
   * 步骤原始下标保留（plan_comparison.step_index 指向原快照下标）。
   */
  teamScript?: { schema?: unknown; steps?: unknown } | null;
  teamScriptSnapshotHash?: string | null;
}

const OPENAI_PROVIDERS = ['anthropic_messages', 'openai_chat', 'openai_responses'] as const;

/**
 * 域语义块（进 user 上下文，不进 system——system 走服务端 question 闸 1000 字符）。
 * 只给引擎已裁定的规则（真相源：规则卡 rule-resonance-magic / rule-turn-action-exclusivity；
 * CORR-BATTLE-014/019/027），不给数值猜测；与 digest 进化行上的确定性标注配合，
 * 消解「同回合换人+进化是否同一主体」类歧义（2026-12-29 用户反馈）。
 */
const BATTLE_REVIEW_DOMAIN_NOTES = [
  '【域语义（引擎规则，判定辅助；摘要中被标注「域语义」的行已按此消歧，直接采用不再降置信）】',
  '- 共鸣魔法·进化之力 = 首领化：首领血脉精灵使用后当场变形（如 雪影娃娃→雪影冰灵），变形前后两个名字指同一只精灵，禁止当作两只；每场限 1 次。',
  '- 首领化算作上场：触发入场特性（与换入同等看待）。',
  '- 同回合出现「换人 + 进化之力」不是两个主体的独立动作：进化之力只作用于刚换入的当前出战精灵，二者是同一精灵的连体动作（换入者当场首领化）。',
].join('\n');

/** 短指令（服务端 question 闸 1000 字符；实测约 600 字以内）。 */
export const BATTLE_REVIEW_SYSTEM_PROMPT = [
  '你是《洛奕对战》对局复盘分析器。只输出一个符合 battle_review/v1 的 JSON 对象，不要输出解释、Markdown 或代码块围栏。',
  '规则：',
  '1) 所有事实只能来自【对局摘要】；禁止虚构精灵、技能、数值或事件。',
  '2) key_rounds / mistakes / share.bullets / candidate_advice / rounds 的 evidence 必须引用摘要中真实存在的 turn（可选 action_index），不得越界。',
  '3) 意图与判断全部是推断：intent.source 恒为 "inferred"，candidate_advice[].trust 恒为 "inferred"。',
  '4) share 用于分享卡精简：headline ≤24 字；bullets 1~3 条每条 ≤50 字，只选最关键亮点，文中出现的数字必须能在所引回合找到；mvp_name 必须是我方或敌方实际出场过的精灵名或 null。',
  '5) 只有当用户上下文提供【队伍剧本（可信步骤）】时才输出 plan_comparison（按 step_index 逐项对照实际，无把握用 unknown）；否则 plan_comparison 必须是 null。',
  '6) candidate_advice 最多 3 条，draft 是 team_gamescript/v1 步骤草稿（字段 goal/description/when/member/actions/routes）；when.status 只能是 "inferred" 或 "unresolved"，无把握输出 []。',
  '7) 无法确定用 null/空数组，不猜；输出 JSON 顶层键：schema, summary, rounds, insights, plan_comparison, candidate_advice, share, warnings。',
  '8) 可选 insights.tactical_patterns（≤3，relation_to_plan=covered/variant/new/unknown）与 insights.condition_gaps（≤3）作为持续改进信号，每条须带合法 evidence；无把握就不输出。',
].join('\n');

/**
 * `battle_review/v1` 输出契约（放进上下文块，供模型逐字遵循字段名与上限）。
 * 2026-12-16 实机修复：原提示词只列顶层键，模型不知道嵌套字段名（summary.one_liner /
 * rounds[].my_action / insights.my_tactical_patterns 等），真实 BYOK 输出无法通过
 * `parseBattleReview` 严格校验。服务端 `SYSTEM_PROMPT_BATTLE_REVIEW` 同步内置同口径契约
 * （兼容已发布客户端）；两端字段与上限须与 `parseBattleReview` 同步维护。
 */
export const BATTLE_REVIEW_OUTPUT_SPEC = `顶层只能包含以下 8 个键，字段名必须逐字一致，不得输出其它顶层键（不要输出 prompt_version/generated_at 等）：
{"schema":"battle_review/v1","summary":{...},"rounds":[...],"insights":{...},"plan_comparison":null,"candidate_advice":[],"share":{...},"warnings":[]}
字段格式与限制：
- schema 固定为 "battle_review/v1"。
- summary={"one_liner":"1~60字","win_condition":"≤120字","key_rounds":[{"turn":摘要中存在的回合号,"reason":"1~120字","evidence":[证据...]}]}；key_rounds 最多 3 条，可为 []。
- rounds=[{"turn":摘要中存在的回合号,"my_action":"≤80字","opp_action":"≤80字","outcome":"≤80字","my_intent":{"text":"1~120字","confidence":"high|medium|low","source":"inferred"}或null,"opp_intent":同,"turning_point":true或false,"evidence":[证据...]}]；最多 200 条，可只列关键回合，但每条 evidence 至少 1 个合法引用。
- insights={"my_mistakes":[{"text":"1~150字","evidence":[证据...]}],"opp_mistakes":[...],"if_replay":[{"text":"≤150字"}],"tactical_patterns":[{"text":"1~120字","relation_to_plan":"covered|variant|new|unknown","evidence":[证据...]}],"condition_gaps":[{"text":"1~120字","suggested_goal":"≤120字或null","evidence":[证据...]}]}；my_mistakes/opp_mistakes 各最多 10 条，if_replay/tactical_patterns/condition_gaps 各最多 3 条；无内容输出 []。
- 证据（evidence）={"turn":摘要 rounds 中真实存在的回合号} 或 {"turn":该回合号,"action_index":该回合 actions 的 index（0≤index<actions长度）}；严禁引用不存在的回合或越界 action_index；凡出现 evidence 字段都必须为非空数组（至少 1 条合法引用）。
- plan_comparison：仅当上下文提供【队伍剧本（可信步骤）】时才输出数组，否则必须为 null；每项 {"step_index":步骤下标（对应可信步骤的 step_index 且小于总步骤数）,"goal":"≤100字或null","status":"followed|deviated|not_triggered|not_applicable|unknown","actual_turns":[摘要中存在的回合号...],"note":"≤120字"}。
- candidate_advice：无十足把握一律输出 []；若输出最多 3 条，每条 {"target":"team_gamescript","kind":"step_draft","draft":{"goal":"步骤名","description":"≤300字","member":null,"actions":[]},"rationale":"1~150字","evidence":[证据...],"trust":"inferred"}；draft 必须含 goal(string)、description(string)、member(null)、actions(数组)；when 可省略，若给只能 {"text":"文字","status":"inferred"或"unresolved","expr":{"kind":"unresolved"}}；status 禁止 explicit/confirmed；任何字段没把握就输出 []（避免整份拒收）。
- share={"headline":"1~24字","bullets":[{"text":"1~50字","evidence":[证据...]}],"mvp_name":"精灵名或null"}；bullets 1~3 条；文字中的数字必须能在所引回合找到；mvp_name 只能是摘要中 appeared=true 的精灵原名，没有则 null。
- warnings=字符串数组（每条≤200字，可为 []）。
所有长度按字符数计；无法确定用 null/空数组，不猜；只输出 JSON。`;

/** 只保留可信步骤（无条件 / explicit+confirmed 且 expr 不含 unresolved），保留原 step_index。 */
export function trustedTeamScriptSteps(
  teamScript: { schema?: unknown; steps?: unknown } | null | undefined,
): { totalSteps: number; steps: Array<{ step_index: number; step: Record<string, unknown> }> } | null {
  if (!teamScript || typeof teamScript !== 'object') return null;
  const steps = teamScript.steps;
  if (!Array.isArray(steps)) return null;
  const out: Array<{ step_index: number; step: Record<string, unknown> }> = [];
  steps.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const step = raw as Record<string, unknown>;
    const when = step.when;
    if (when !== undefined && when !== null) {
      if (typeof when !== 'object' || Array.isArray(when)) return;
      if (!isConditionTrusted(when as GamescriptWhen)) return;
    }
    out.push({ step_index: index, step });
  });
  return { totalSteps: steps.length, steps: out };
}

/** 组装复盘提示词（system 进 question，user 进 context 块）。 */
export function buildBattleReviewPrompt(
  digest: BattleDigest,
  opts: BattleReviewPromptOptions = {},
): BattleReviewPromptDoc {
  const trusted = trustedTeamScriptSteps(opts.teamScript);
  const blocks: string[] = [
    `【输出格式 battle_review/v1（必须严格逐字匹配字段名）】\n${BATTLE_REVIEW_OUTPUT_SPEC}`,
    `【对局摘要 battle_digest/v1（唯一事实来源；observed）】\n${JSON.stringify(digest)}`,
    BATTLE_REVIEW_DOMAIN_NOTES,
  ];
  if (trusted && trusted.steps.length > 0) {
    blocks.push(
      `【队伍剧本（可信步骤；step_index 为原快照下标，仅用于 plan_comparison）】\n${JSON.stringify(trusted.steps)}`,
    );
  }
  let user = blocks.join('\n\n');
  if (Array.from(user).length > MAX_USER_CONTEXT_CHARS) {
    user = `${Array.from(user).slice(0, MAX_USER_CONTEXT_CHARS - 40).join('')}\n…（超出上下文预算截断，未包含内容不得推断）`;
  }
  const system = BATTLE_REVIEW_SYSTEM_PROMPT;
  return {
    system,
    user,
    approxTokens: Math.ceil((system.length + user.length) / 2),
    promptVersion: BATTLE_REVIEW_PROMPT_VERSION,
  };
}

// ── 解析/校验 ────────────────────────────────────────────────────────────────

export interface BattleReviewParseMeta {
  promptVersion?: string;
  generatedAt: string;
  generator: ReviewGenerator;
  digestHash?: string;
  teamScript?: { schema?: unknown; steps?: unknown } | null;
  teamScriptSnapshotHash?: string | null;
}

export type BattleReviewParseResult =
  | { ok: true; review: BattleReview }
  | { ok: false; errors: string[] };

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const charLen = (s: string): number => Array.from(s).length;
const maxLen = (s: string, n: number): boolean => charLen(s) <= n;

/** 转义 JSON 字符串内部未转义的控制字符（弱模型常在字符串里输出裸换行/制表符）。 */
function escapeRawControlCharsInStrings(text: string): string {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) {
        esc = false;
        out += ch;
      } else if (ch === '\\') {
        esc = true;
        out += ch;
      } else if (ch === '"') {
        inStr = false;
        out += ch;
      } else {
        const code = ch.charCodeAt(0);
        if (code < 0x20) {
          if (ch === '\n') out += '\\n';
          else if (ch === '\r') out += '\\r';
          else if (ch === '\t') out += '\\t';
          else out += `\\u${code.toString(16).padStart(4, '0')}`;
        } else {
          out += ch;
        }
      }
    } else {
      if (ch === '"') inStr = true;
      out += ch;
    }
  }
  return out;
}

function parseJsonLoose(text: string): Record<string, unknown> | null {
  const attempts = [
    text,
    () => escapeRawControlCharsInStrings(text),
    () => escapeRawControlCharsInStrings(text).replace(/,\s*([}\]])/g, '$1'),
    () => text.replace(/,\s*([}\]])/g, '$1'),
  ];
  for (const a of attempts) {
    const candidate = typeof a === 'function' ? a() : a;
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (isObj(parsed)) return parsed;
    } catch {
      /* 尝试下一种修复 */
    }
  }
  return null;
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  // 剥代码块围栏（任意位置围栏：模型常在 JSON 前后加解释）
  const fenceMatches = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)]
    .map((m) => (m[1] || '').trim())
    .filter(Boolean);
  if (fenceMatches.length > 0) {
    text = fenceMatches.find((x) => x.includes('{')) ?? fenceMatches[0];
  }
  if (!text.startsWith('{')) {
    const start = text.indexOf('{');
    if (start < 0) return null;
    text = text.slice(start);
  }
  const end = text.lastIndexOf('}');
  if (end < 0) return null;
  text = text.slice(0, end + 1);
  return parseJsonLoose(text);
}

export async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return '';
  const buf = await subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function validateEvidenceList(
  raw: unknown,
  roundByTurn: Map<number, BattleDigestRound>,
  label: string,
  errors: string[],
  requireNonEmpty: boolean,
): EvidenceRef[] {
  if (!Array.isArray(raw)) {
    errors.push(`${label}：evidence 必须为数组`);
    return [];
  }
  const out: EvidenceRef[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    const at = `${label}[${i}]`;
    if (!isObj(item)) {
      errors.push(`${at}：必须是对象`);
      continue;
    }
    const turn = item.turn;
    if (!isInt(turn) || turn <= 0) {
      errors.push(`${at}：turn 必须为正整数`);
      continue;
    }
    const round = roundByTurn.get(turn);
    if (!round) {
      errors.push(`${at}：turn=${turn} 不存在于摘要`);
      continue;
    }
    const ai = item.action_index;
    if (ai !== undefined && ai !== null) {
      if (!isInt(ai) || ai < 0 || ai >= round.actions.length) {
        errors.push(`${at}：action_index=${String(ai)} 越界`);
        continue;
      }
      out.push({ turn, action_index: ai });
    } else {
      out.push({ turn });
    }
  }
  if (requireNonEmpty && out.length === 0) errors.push(`${label}：evidence 不能为空`);
  return out;
}

function validateIntent(raw: unknown, label: string, errors: string[]): IntentInference | null {
  if (raw === undefined || raw === null) return null;
  if (!isObj(raw)) {
    errors.push(`${label}：intent 必须为对象或 null`);
    return null;
  }
  if (!isStr(raw.text) || charLen(raw.text.trim()) === 0 || !maxLen(raw.text, 120)) {
    errors.push(`${label}.text：需为 1..120 字文字`);
  }
  if (raw.confidence !== 'high' && raw.confidence !== 'medium' && raw.confidence !== 'low') {
    errors.push(`${label}.confidence：必须为 high/medium/low`);
  }
  if (raw.source !== 'inferred') {
    errors.push(`${label}.source：必须为 "inferred"`);
  }
  return {
    text: isStr(raw.text) ? raw.text : '',
    confidence: raw.confidence === 'high' || raw.confidence === 'medium' || raw.confidence === 'low' ? raw.confidence : 'low',
    source: 'inferred',
  };
}

/** 候选草稿里任意层级的 when 状态只能是 inferred/unresolved（禁止 explicit/confirmed）。 */
function findUntrustedDraftWhen(raw: unknown, path = 'draft'): string | null {
  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i++) {
      const hit = findUntrustedDraftWhen(raw[i], `${path}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (!isObj(raw)) return null;
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'when' && isObj(v)) {
      if (v.status !== 'inferred' && v.status !== 'unresolved') {
        return `${path}.when.status=${String(v.status)}（候选打法仅允许 inferred/unresolved）`;
      }
    }
    const hit = findUntrustedDraftWhen(v, `${path}.${k}`);
    if (hit) return hit;
  }
  return null;
}

function bulletNumbersAllowed(text: string, evidence: EvidenceRef[], roundByTurn: Map<number, BattleDigestRound>): boolean {
  const nums = text.match(/\d+(?:\.\d+)?/g) ?? [];
  if (nums.length === 0) return true;
  const allowed = new Set<string>();
  for (const ref of evidence) {
    const round = roundByTurn.get(ref.turn);
    if (!round) continue;
    allowed.add(String(ref.turn));
    const pool = JSON.stringify({ turn: round.turn, active: round.active, actions: round.actions, deaths: round.deaths });
    for (const m of pool.match(/-?\d+(?:\.\d+)?/g) ?? []) allowed.add(m);
  }
  return nums.every((n) => allowed.has(n));
}

/**
 * 解析并校验模型原始输出 → `battle_review/v1`。
 *
 * 校验不通过返回 `{ok:false, errors}`（调用方重试一次或回退确定性分享卡）。
 * 分享卡 bullet 数值回查不通过时**只丢弃该 bullet** 并写入 warnings；
 * 全部丢弃也返回 `ok:true`（`share.bullets=[]`，调用方回退确定性文案）。
 */
export async function parseBattleReview(
  raw: string,
  digest: BattleDigest,
  meta: BattleReviewParseMeta,
): Promise<BattleReviewParseResult> {
  const errors: string[] = [];
  const obj = extractJsonObject(raw);
  if (!obj) return { ok: false, errors: ['输出不是合法 JSON 对象'] };

  if (obj.schema !== BATTLE_REVIEW_SCHEMA) {
    errors.push(`schema 必须为 "${BATTLE_REVIEW_SCHEMA}"`);
  }
  const allowedTop = new Set([
    'schema',
    'summary',
    'rounds',
    'insights',
    'plan_comparison',
    'candidate_advice',
    'share',
    'warnings',
  ]);
  for (const k of Object.keys(obj)) {
    if (!allowedTop.has(k)) errors.push(`未知顶层字段：${k}`);
  }

  const roundByTurn = new Map<number, BattleDigestRound>();
  for (const r of digest.rounds) roundByTurn.set(r.turn, r);
  const roundTurns = new Set(digest.rounds.map((r) => r.turn));
  const warningsRaw = Array.isArray(obj.warnings) ? obj.warnings : [];
  const warnings: string[] = [];
  if (obj.warnings !== undefined && !Array.isArray(obj.warnings)) errors.push('warnings 必须为数组');
  for (const w of warningsRaw) {
    if (isStr(w) && maxLen(w, 200)) warnings.push(w);
  }

  // summary
  let summary: ReviewSummary = { one_liner: '', win_condition: '', key_rounds: [] };
  if (!isObj(obj.summary)) {
    errors.push('summary 必须为对象');
  } else {
    const s = obj.summary;
    if (!isStr(s.one_liner) || charLen(s.one_liner.trim()) === 0 || !maxLen(s.one_liner, 60)) {
      errors.push('summary.one_liner 需为 1..60 字');
    }
    if (!isStr(s.win_condition) || !maxLen(s.win_condition, 120)) {
      errors.push('summary.win_condition 需为 ≤120 字文字');
    }
    const keyRounds: ReviewKeyRound[] = [];
    if (!Array.isArray(s.key_rounds) || s.key_rounds.length > 3) {
      errors.push('summary.key_rounds 必须为 ≤3 项数组');
    } else {
      s.key_rounds.forEach((kr, i) => {
        if (!isObj(kr)) {
          errors.push(`summary.key_rounds[${i}] 必须为对象`);
          return;
        }
        const turn = kr.turn;
        if (!isInt(turn) || !roundTurns.has(turn)) errors.push(`summary.key_rounds[${i}].turn 不存在`);
        if (!isStr(kr.reason) || charLen(kr.reason) === 0 || !maxLen(kr.reason, 120)) {
          errors.push(`summary.key_rounds[${i}].reason 需为 1..120 字`);
        }
        const evidence = validateEvidenceList(kr.evidence, roundByTurn, `summary.key_rounds[${i}]`, errors, true);
        keyRounds.push({
          turn: isInt(turn) ? turn : -1,
          reason: isStr(kr.reason) ? kr.reason : '',
          evidence,
        });
      });
    }
    summary = {
      one_liner: isStr(s.one_liner) ? s.one_liner : '',
      win_condition: isStr(s.win_condition) ? s.win_condition : '',
      key_rounds: keyRounds,
    };
  }

  // rounds
  const rounds: RoundReview[] = [];
  if (!Array.isArray(obj.rounds)) {
    errors.push('rounds 必须为数组');
  } else {
    if (obj.rounds.length > 200) errors.push('rounds 条目过多（>200）');
    obj.rounds.forEach((rr, i) => {
      const lbl = `rounds[${i}]`;
      if (!isObj(rr)) {
        errors.push(`${lbl} 必须为对象`);
        return;
      }
      const turn = rr.turn;
      if (!isInt(turn) || !roundTurns.has(turn)) errors.push(`${lbl}.turn 不存在于摘要`);
      const bounded = (v: unknown, name: string, max: number): string => {
        if (!isStr(v) || !maxLen(v, max)) errors.push(`${lbl}.${name} 需为 ≤${max} 字文字`);
        return isStr(v) ? v : '';
      };
      const myAction = bounded(rr.my_action, 'my_action', 80);
      const oppAction = bounded(rr.opp_action, 'opp_action', 80);
      const outcome = bounded(rr.outcome, 'outcome', 80);
      if (typeof rr.turning_point !== 'boolean') errors.push(`${lbl}.turning_point 必须为布尔`);
      const myIntent = validateIntent(rr.my_intent, `${lbl}.my_intent`, errors);
      const oppIntent = validateIntent(rr.opp_intent, `${lbl}.opp_intent`, errors);
      const evidence = validateEvidenceList(rr.evidence, roundByTurn, lbl, errors, true);
      rounds.push({
        turn: isInt(turn) ? turn : -1,
        my_action: myAction,
        opp_action: oppAction,
        outcome,
        my_intent: myIntent,
        opp_intent: oppIntent,
        turning_point: rr.turning_point === true,
        evidence,
      });
    });
  }

  // insights
  let insights: ReviewInsights = { my_mistakes: [], opp_mistakes: [], if_replay: [] };
  if (!isObj(obj.insights)) {
    errors.push('insights 必须为对象');
  } else {
    const ins = obj.insights;
    const mistakesOf = (rawList: unknown, label: string): Array<{ text: string; evidence: EvidenceRef[] }> => {
      const out: Array<{ text: string; evidence: EvidenceRef[] }> = [];
      if (rawList === undefined) return out;
      if (!Array.isArray(rawList)) {
        errors.push(`${label} 必须为数组`);
        return out;
      }
      if (rawList.length > 10) errors.push(`${label} 条目过多（>10）`);
      rawList.forEach((item, i) => {
        if (!isObj(item)) {
          errors.push(`${label}[${i}] 必须为对象`);
          return;
        }
        if (!isStr(item.text) || charLen(item.text) === 0 || !maxLen(item.text, 150)) {
          errors.push(`${label}[${i}].text 需为 1..150 字`);
        }
        const evidence = validateEvidenceList(item.evidence, roundByTurn, `${label}[${i}]`, errors, true);
        out.push({ text: isStr(item.text) ? item.text : '', evidence });
      });
      return out;
    };
    const myMistakes = mistakesOf(ins.my_mistakes, 'insights.my_mistakes');
    const oppMistakes = mistakesOf(ins.opp_mistakes, 'insights.opp_mistakes');
    const ifReplay: Array<{ text: string }> = [];
    if (ins.if_replay !== undefined) {
      if (!Array.isArray(ins.if_replay)) errors.push('insights.if_replay 必须为数组');
      else {
        if (ins.if_replay.length > 3) errors.push('insights.if_replay 最多 3 条');
        ins.if_replay.forEach((item, i) => {
          if (!isObj(item) || !isStr(item.text) || !maxLen(item.text, 150)) {
            errors.push(`insights.if_replay[${i}] 需为 {text ≤150 字}`);
            return;
          }
          ifReplay.push({ text: item.text });
        });
      }
    }
    let patterns: TacticalPattern[] | undefined;
    if (ins.tactical_patterns !== undefined) {
      if (!Array.isArray(ins.tactical_patterns)) {
        errors.push('insights.tactical_patterns 必须为数组');
      } else {
        if (ins.tactical_patterns.length > 3) errors.push('insights.tactical_patterns 最多 3 条');
        patterns = [];
        ins.tactical_patterns.forEach((item, i) => {
          const lbl = `insights.tactical_patterns[${i}]`;
          if (!isObj(item)) {
            errors.push(`${lbl} 必须为对象`);
            return;
          }
          if (!isStr(item.text) || charLen(item.text) === 0 || !maxLen(item.text, 120)) {
            errors.push(`${lbl}.text 需为 1..120 字`);
          }
          const rel = item.relation_to_plan;
          const validRel = rel === 'covered' || rel === 'variant' || rel === 'new' || rel === 'unknown';
          if (!validRel) errors.push(`${lbl}.relation_to_plan 必须为 covered/variant/new/unknown`);
          const evidence = validateEvidenceList(item.evidence, roundByTurn, lbl, errors, true);
          patterns!.push({
            text: isStr(item.text) ? item.text : '',
            relation_to_plan: validRel ? (rel as TacticalPatternRelation) : 'unknown',
            evidence,
          });
        });
      }
    }
    let gaps: ConditionGap[] | undefined;
    if (ins.condition_gaps !== undefined) {
      if (!Array.isArray(ins.condition_gaps)) {
        errors.push('insights.condition_gaps 必须为数组');
      } else {
        if (ins.condition_gaps.length > 3) errors.push('insights.condition_gaps 最多 3 条');
        gaps = [];
        ins.condition_gaps.forEach((item, i) => {
          const lbl = `insights.condition_gaps[${i}]`;
          if (!isObj(item)) {
            errors.push(`${lbl} 必须为对象`);
            return;
          }
          if (!isStr(item.text) || charLen(item.text) === 0 || !maxLen(item.text, 120)) {
            errors.push(`${lbl}.text 需为 1..120 字`);
          }
          if (
            item.suggested_goal !== null &&
            item.suggested_goal !== undefined &&
            (!isStr(item.suggested_goal) || !maxLen(item.suggested_goal, 120))
          ) {
            errors.push(`${lbl}.suggested_goal 需为 ≤120 字或 null`);
          }
          const evidence = validateEvidenceList(item.evidence, roundByTurn, lbl, errors, true);
          gaps!.push({
            text: isStr(item.text) ? item.text : '',
            suggested_goal: isStr(item.suggested_goal) ? item.suggested_goal : null,
            evidence,
          });
        });
      }
    }
    insights = {
      my_mistakes: myMistakes,
      opp_mistakes: oppMistakes,
      if_replay: ifReplay,
      ...(patterns !== undefined ? { tactical_patterns: patterns } : {}),
      ...(gaps !== undefined ? { condition_gaps: gaps } : {}),
    };
  }

  // team script snapshot facts for plan_comparison
  const trusted = trustedTeamScriptSteps(meta.teamScript);
  const teamScriptTotal = trusted?.totalSteps ?? null;
  const hasSnapshot = Boolean(
    teamScriptTotal !== null && (meta.teamScriptSnapshotHash ?? null) !== null,
  );

  // plan_comparison
  let planComparison: PlanComparisonItem[] | null = null;
  if (obj.plan_comparison !== undefined && obj.plan_comparison !== null) {
    if (!hasSnapshot) {
      errors.push('plan_comparison 需要开局冻结的队伍剧本快照（当前缺失，必须为 null）');
    } else if (!Array.isArray(obj.plan_comparison)) {
      errors.push('plan_comparison 必须为数组或 null');
    } else {
      const list: PlanComparisonItem[] = [];
      obj.plan_comparison.forEach((pc, i) => {
        const lbl = `plan_comparison[${i}]`;
        if (!isObj(pc)) {
          errors.push(`${lbl} 必须为对象`);
          return;
        }
        if (!isInt(pc.step_index) || pc.step_index < 0 || pc.step_index >= (teamScriptTotal ?? 0)) {
          errors.push(`${lbl}.step_index 越界`);
        }
        if (pc.goal !== null && pc.goal !== undefined && (!isStr(pc.goal) || !maxLen(pc.goal, 100))) {
          errors.push(`${lbl}.goal 需为 ≤100 字或 null`);
        }
        const status = pc.status;
        const validStatus =
          status === 'followed' ||
          status === 'deviated' ||
          status === 'not_triggered' ||
          status === 'not_applicable' ||
          status === 'unknown';
        if (!validStatus) errors.push(`${lbl}.status 非法`);
        const actualTurns: number[] = [];
        if (!Array.isArray(pc.actual_turns)) {
          errors.push(`${lbl}.actual_turns 必须为数组`);
        } else {
          pc.actual_turns.forEach((t, j) => {
            if (!isInt(t) || !roundTurns.has(t)) errors.push(`${lbl}.actual_turns[${j}] 不存在于摘要`);
            else actualTurns.push(t);
          });
        }
        if (!isStr(pc.note) || !maxLen(pc.note, 120)) errors.push(`${lbl}.note 需为 ≤120 字`);
        const item: PlanComparisonItem = {
          step_index: isInt(pc.step_index) ? pc.step_index : -1,
          goal: isStr(pc.goal) ? pc.goal : null,
          status: validStatus ? (status as PlanComparisonStatus) : 'unknown',
          actual_turns: actualTurns,
          note: isStr(pc.note) ? pc.note : '',
        };
        if (pc.evidence !== undefined && pc.evidence !== null) {
          item.evidence = validateEvidenceList(pc.evidence, roundByTurn, `${lbl}.evidence`, errors, false);
        }
        list.push(item);
      });
      planComparison = list;
    }
  }
  if (hasSnapshot && planComparison === null && obj.plan_comparison === undefined) {
    // 缺省按 null 合法，不强制模型逐项对照
  }

  // candidate_advice
  const candidates: CandidateAdvice[] = [];
  if (obj.candidate_advice !== undefined && obj.candidate_advice !== null) {
    if (!Array.isArray(obj.candidate_advice)) {
      errors.push('candidate_advice 必须为数组');
    } else {
      if (obj.candidate_advice.length > 3) errors.push('candidate_advice 最多 3 条');
      obj.candidate_advice.forEach((ca, i) => {
        const lbl = `candidate_advice[${i}]`;
        if (!isObj(ca)) {
          errors.push(`${lbl} 必须为对象`);
          return;
        }
        if (ca.target !== 'team_gamescript') errors.push(`${lbl}.target 必须为 "team_gamescript"`);
        if (ca.kind !== 'step_draft') errors.push(`${lbl}.kind 必须为 "step_draft"`);
        if (ca.trust !== 'inferred') errors.push(`${lbl}.trust 必须为 "inferred"`);
        if (!isStr(ca.rationale) || charLen(ca.rationale) === 0 || !maxLen(ca.rationale, 150)) {
          errors.push(`${lbl}.rationale 需为 1..150 字`);
        }
        const evidence = validateEvidenceList(ca.evidence, roundByTurn, lbl, errors, true);
        if (!isObj(ca.draft)) {
          errors.push(`${lbl}.draft 必须为对象`);
          return;
        }
        const badWhen = findUntrustedDraftWhen(ca.draft, `${lbl}.draft`);
        if (badWhen) errors.push(badWhen);
        const draftErrors = validateGamescript({ schema: 'team_gamescript/v1', steps: [ca.draft] });
        for (const de of draftErrors) errors.push(`${lbl}.draft：${de}`);
        candidates.push({
          target: 'team_gamescript',
          kind: 'step_draft',
          draft: ca.draft,
          rationale: isStr(ca.rationale) ? ca.rationale : '',
          evidence,
          trust: 'inferred',
        });
      });
    }
  }

  // share
  let share: ShareSection = { headline: '', bullets: [], mvp_name: null };
  if (!isObj(obj.share)) {
    errors.push('share 必须为对象');
  } else {
    const sh = obj.share;
    if (!isStr(sh.headline) || charLen(sh.headline) === 0 || !maxLen(sh.headline, 24)) {
      errors.push('share.headline 需为 1..24 字');
    }
    const bullets: Array<{ text: string; evidence: EvidenceRef[] }> = [];
    if (!Array.isArray(sh.bullets)) {
      errors.push('share.bullets 必须为数组');
    } else {
      if (sh.bullets.length > 3) errors.push('share.bullets 最多 3 条');
      sh.bullets.forEach((b, i) => {
        const lbl = `share.bullets[${i}]`;
        if (!isObj(b)) {
          errors.push(`${lbl} 必须为对象`);
          return;
        }
        if (!isStr(b.text) || charLen(b.text) === 0 || !maxLen(b.text, 50)) {
          errors.push(`${lbl}.text 需为 1..50 字`);
        }
        const evidence = validateEvidenceList(b.evidence, roundByTurn, lbl, errors, true);
        if (!isStr(b.text)) return;
        if (evidence.length > 0 && !bulletNumbersAllowed(b.text, evidence, roundByTurn)) {
          warnings.push(`${lbl} 数值回查未通过，已丢弃`);
          return;
        }
        bullets.push({ text: b.text, evidence });
      });
    }
    let mvp: string | null = null;
    if (sh.mvp_name !== null && sh.mvp_name !== undefined) {
      if (!isStr(sh.mvp_name)) {
        errors.push('share.mvp_name 必须为精灵名或 null');
      } else {
        const appeared = new Set<string>();
        for (const side of ['my', 'opp'] as const) {
          for (const pet of digest.teams[side]) {
            if (pet.appeared === true) appeared.add(pet.name);
          }
        }
        if (!appeared.has(sh.mvp_name)) {
          errors.push(`share.mvp_name="${sh.mvp_name}" 不是实际出场过的精灵`);
        } else {
          mvp = sh.mvp_name;
        }
      }
    }
    share = {
      headline: isStr(sh.headline) ? sh.headline : '',
      bullets,
      mvp_name: mvp,
    };
  }

  if (errors.length > 0) return { ok: false, errors };

  const digestHash = meta.digestHash ?? `sha256:${await sha256Hex(JSON.stringify(digest))}`;
  const provider = meta.generator.provider;
  const generator: ReviewGenerator = {
    provider: OPENAI_PROVIDERS.includes(provider as (typeof OPENAI_PROVIDERS)[number]) ? provider : provider || 'unknown',
    model: meta.generator.model ?? null,
    profile_id: meta.generator.profile_id ?? null,
    approx_tokens: meta.generator.approx_tokens ?? null,
  };

  const review: BattleReview = {
    schema: BATTLE_REVIEW_SCHEMA,
    prompt_version: meta.promptVersion ?? BATTLE_REVIEW_PROMPT_VERSION,
    generated_at: meta.generatedAt,
    generator,
    source: {
      digest_schema: 'battle_digest/v1',
      digest_hash: digestHash,
      coverage: digest.coverage,
      team_script_snapshot_hash: hasSnapshot ? meta.teamScriptSnapshotHash ?? null : null,
    },
    summary,
    rounds,
    insights,
    plan_comparison: planComparison,
    candidate_advice: candidates,
    share,
    warnings,
  };
  return { ok: true, review };
}

/**
 * 确定性分享亮点回退（无 LLM / 校验失败 / bullets 被清空时用）。
 * 只用 digest 已观测字段：取高伤害或击杀动作最多 2 条 + 末回合（若不同）；不造 mvp。
 */
export function buildDeterministicShare(digest: BattleDigest): ShareSection {
  const resultLabel = digest.result === 'win' ? '胜利' : digest.result === 'loss' ? '失败' : '未判定';
  const headline = `${resultLabel} · ${digest.total_turns} 回合`;
  const scored: Array<{ score: number; turn: number; action_index: number; text: string }> = [];
  for (const r of digest.rounds) {
    for (const a of r.actions) {
      if (!a.text) continue;
      const isDeath = r.deaths.some((d) => a.text.includes(d.name));
      const isDamage = a.damage !== null && a.damage > 0;
      if (!isDeath && !isDamage) continue;
      const score = (isDeath ? 1_000_000 : 0) + (a.damage ?? 0);
      scored.push({ score, turn: r.turn, action_index: a.index, text: a.text });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.turn - b.turn || a.action_index - b.action_index);
  const bullets: ShareSection['bullets'] = [];
  for (const hit of scored) {
    if (bullets.length >= 2) break;
    const text = Array.from(hit.text).slice(0, 50).join('');
    bullets.push({ text, evidence: [{ turn: hit.turn, action_index: hit.action_index }] });
  }
  if (bullets.length === 0 && digest.rounds.length > 0) {
    const last = digest.rounds[digest.rounds.length - 1];
    const text = last.actions[0]?.text
      ? Array.from(last.actions[0].text).slice(0, 50).join('')
      : `R${last.turn} 回合结束`;
    bullets.push({
      text,
      evidence: [{ turn: last.turn, ...(last.actions[0] ? { action_index: last.actions[0].index } : {}) }],
    });
  }
  return { headline, bullets, mvp_name: null };
}
