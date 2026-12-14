/**
 * ADR-471 S2：从队伍描述文案抽取「打法步骤草稿」。
 *
 * 职责分离（ADR-471 D5）：**LLM 只负责读懂打法结构**（成员/步骤名/动作短语），
 * 产出容忍文本；**归一与落卡是确定性代码**（gamescriptNormalize + 本文件）。
 * LLM 输出永远是草稿——用户在步卡里逐条确认/修改后才保存（ADR-471 D1）；
 * 描述文本本身永不被改写（用户手工整理的原文是独立价值）。
 *
 * prompt 随源码版本化（12-factor F2）；通道 = BYOK 档案路径（ADR-471 D4-a，
 * 用户 2026-12-13 拍板），经 `api/aiAssistant.askAssistant` ephemeral 调用
 * （不落会话历史；BYOK 档案下 key 服务端加密持有，请求只带 model_profile_id）。
 *
 * ✅ 符合 L1-019/L1-020（LLM 草稿非真值、降级显式）、L2-004（解析/落卡纯函数可单测）。
 */
import { normalizePetName, type NormalizeCtx } from './gamescriptNormalize';
import { resolveSkillHint, type SkillNameIndex } from './gamescriptSkillMatch';
import {
  groupGamescriptActions,
  normalizeActionJoins,
  type GamescriptActionJson,
  type GamescriptActionJoin,
  type GamescriptMemberJson,
  type GamescriptRouteJson,
  type GamescriptRouteRelation,
  type GamescriptStepJson,
} from './teamGamescript';

/** 抽取 prompt 版本（改动 prompt 文本必须 bump；消费端可回传版本号排查质量回归）。 */
export const EXTRACTION_PROMPT_VERSION = 'v6';

/**
 * 一阶段问题（智能重排·实体分析，用户 2026-12-13 定义流程）：只抽**描述里涉及的精灵名原文写法**
 * （保留错别字），归一与指认交给上层——LLM 不判断「对不对」，只列「有哪些」。
 * 文案本体走 `context` 块（服务端 question 上限 1000 字符、context 60K——`ai_assistant.rs`）。
 */
export function buildEntityAnalysisQuestion(): string {
  return [
    '请分析这段洛克王国对局解说（见附带文案），列出文中提到的所有精灵名。',
    '要求：只列精灵名（不要技能名/道具名/共鸣魔法/人名）；保留原文写法（包括错别字/同音字）；按出现顺序去重；不要纠正、不要脑补。',
    '只输出 JSON：{"pets":["…","…"]}',
  ].join('\n');
}

/** 一阶段输出解析：{"pets":[...]} 容忍解析（复用围栏剥离口径）；失败 = null。 */
export function parseEntityList(raw: string): string[] | null {
  if (!raw) return null;
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const o = parsed as Record<string, unknown>;
  if (!Array.isArray(o.pets)) return null;
  const pets = (o.pets as unknown[]).filter((x): x is string => typeof x === 'string' && x.trim() !== '');
  return pets;
}

/**
 * 二阶段输入改写：按用户指认（原文写法 → 正式名）改写描述副本（最长优先替换，防子串先吞）。
 * 纯函数；**只改写副本**，不落盘。2026-12-13 ADR-475 D1 起编辑器主路径改用
 * `buildStructuredDescription`（从 steps 反向生成结构化文本）；本函数保留为
 * 「只替换原文名字、不重构」的备用能力（当前 UI 未调用，回归测试仍覆盖）。
 */
export function rewriteDescription(
  description: string,
  pins: ReadonlyMap<string, string>,
): string {
  let out = description;
  const entries = [...pins.entries()].sort((a, b) => b[0].length - a[0].length);
  for (const [raw, formal] of entries) {
    if (raw && formal && raw !== formal) out = out.split(raw).join(formal);
  }
  return out;
}

/**
 * 二阶段问题（基于**改写后**的文案抽步骤结构）。文案本体走 `context` 块
 * （question 上限 1000 字符——413 闸；context 60K，`ai_assistant.rs` 同口径）。
 * 刻意**不做归一**：LLM 只负责「读懂打法结构」，翻译成规范名是确定性代码的活。
 *
 * v4（2026-12-13 用户实走反馈）：actions 只允许「技能原名 / 共鸣魔法名 / 换入」，
 * 条件与判断一律进 note——旧 prompt 允许自由短语，导致大量条件句被落成「共鸣魔法」。
 * v6（2026-12-14 用户裁定「两种并列都要」）：动作关系 rel（seq/or/all）+ 步骤并列做法
 * routes/routeRelation——可互换（或者）与都做不分先后（并列）均结构化表达。
 */
export function buildExtractionQuestion(): string {
  return [
    '附带的文案是某一场**具体对局**的解说。请从这场对局里提炼出这套队伍的**通用打法剧本**，整理成结构化 JSON，只输出 JSON，不要输出别的文字。',
    '关键：剧本是「这支队伍一般怎么打」的先验，不是这一局的逐回合记录——忽略具体对手、具体回合数和单局偶发细节，把同类操作归纳成里程碑式步骤。**若两个步骤属于同一阶段，合并为一步**——宁粗勿细。',
    '要求：',
    '1. pets = 这套队伍的成员名（沿用文案写法）；',
    '2. steps = 通用打法步骤（每步 {name, pet, actions, routes, routeRelation, note}）：',
    '   - name = 步骤标题（短语，如「开局压能」「中期轮转」「反打兜底」；**禁止**写成「第 X 回合…」这类单局记录）；',
    '   - pet = 该步主执行精灵（可空）；',
    '   - actions = 动作列表，每个动作 {"text":"…","rel":"seq|or|all"}：**text 只填具体动作**（附带的「队伍携带技能」里的技能原名、附带的「共鸣魔法」清单里的名字、或「换入」）；**不要填条件、判断、连招描述**（这些进 note）；没把握就留空，禁止编造；',
    '     * rel = 这个动作与**上一个动作**的关系：seq = 顺序（默认，可省略）；or = 或者（两个/多个动作二选一、可互换）；all = 并列（都要做，不分先后）；',
    '     * 连续同关系的动作归为一组（如 [A, B(rel=or), C(rel=or)] = A或B或C）；换关系前先放一个 seq 动作分隔；',
    '   - routes = **并列做法**（可空，0~4 条）：同一步里若有多条**完整的不同做法**（例如「狗子先上」或者「蓝鸟先上」两种开局），逐条放入：{"label":"说明","pet":"执行精灵","actions":[…],"note":"要点"}；**不要**把并列做法拆成多个步骤；',
    '   - routeRelation = 主做法与 routes 的关系：or = 或者（任选其一，默认）；all = 并列（都要做，不分先后）；',
    '   - note = 该步的执行要点或判断条件（可空，如「有盾点盾」「15 层印记谁来谁死」）；',
    '3. 技能名/精灵名一律沿用文案写法（同音字由系统归一，不要自己改）；动作名的正式写法以附带清单为准；',
    '4. steps 按打法先后顺序，3~8 步为宜；只提炼文案明确表达的打法，不要脑补；',
    '5. 只输出 JSON：{"pets":["…"],"steps":[{"name":"…","pet":"…","actions":[{"text":"…","rel":"seq"}],"routes":[],"routeRelation":"or","note":"…"}]}',
  ].join('\n');
}

/** 抽取草稿里的单个动作（text + 与上一个动作的关系；LLM 输出归一后的中间形态）。 */
export interface ExtractionDraftAction {
  text: string;
  join: GamescriptActionJoin;
}

/** 抽取草稿里的一条并列做法。 */
export interface ExtractionDraftRoute {
  label: string | null;
  pet: string | null;
  actions: ExtractionDraftAction[];
  note: string | null;
}

export interface ExtractionDraftStep {
  name: string;
  pet: string | null;
  actions: ExtractionDraftAction[];
  routes: ExtractionDraftRoute[];
  routeRelation: GamescriptRouteRelation;
  /** 旧 prompt（v5 及以前）的 alts 文本并列——容忍解析，不丢。 */
  alts: string[];
  note: string | null;
}

/**
 * 动作列表容忍解析：接受 v6 对象 `{text, rel|join}` 与旧版纯字符串（= seq）。
 * 首个动作恒为 seq；超过 8 个截断（契约上限）。
 */
function parseDraftActions(raw: unknown): ExtractionDraftAction[] {
  if (!Array.isArray(raw)) return [];
  const out: ExtractionDraftAction[] = [];
  for (const item of raw) {
    let text = '';
    let join: GamescriptActionJoin = 'seq';
    if (typeof item === 'string') {
      text = item.trim();
    } else if (typeof item === 'object' && item !== null) {
      const o = item as Record<string, unknown>;
      const t = o.text ?? o.name ?? o.action;
      if (typeof t === 'string') text = t.trim();
      const rel = o.rel ?? o.join;
      if (rel === 'or' || rel === 'all' || rel === 'seq') join = rel;
    }
    if (!text) continue;
    if (out.length === 0) join = 'seq';
    out.push({ text, join });
    if (out.length >= 8) break;
  }
  return out;
}

function parseDraftRoutes(raw: unknown): ExtractionDraftRoute[] {
  if (!Array.isArray(raw)) return [];
  const out: ExtractionDraftRoute[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const o = item as Record<string, unknown>;
    const label = typeof o.label === 'string' && o.label.trim() !== '' ? o.label.trim() : null;
    const pet = typeof o.pet === 'string' && o.pet.trim() !== '' ? o.pet.trim() : null;
    const actions = parseDraftActions(o.actions);
    const note = typeof o.note === 'string' && o.note.trim() !== '' ? o.note.trim() : null;
    if (!label && !pet && actions.length === 0 && !note) continue;
    out.push({ label, pet, actions, note });
    if (out.length >= 4) break;
  }
  return out;
}

/** LLM 原始输出 → 草稿（容忍解析：剥 ``` 围栏、取首个平衡 JSON 段；失败 = null）。 */
export function parseExtractionDraft(raw: string): {
  pets: string[];
  steps: ExtractionDraftStep[];
} | null {
  if (!raw) return null;
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const o = parsed as Record<string, unknown>;
  if (!Array.isArray(o.steps)) return null;
  const steps = (o.steps as unknown[]).flatMap((s) => {
    if (typeof s !== 'object' || s === null) return [];
    const st = s as Record<string, unknown>;
    const name = typeof st.name === 'string' ? st.name.trim() : '';
    if (!name) return [];
    const pet = typeof st.pet === 'string' && st.pet.trim() !== '' ? st.pet.trim() : null;
    const actions = parseDraftActions(st.actions);
    const routes = parseDraftRoutes(st.routes);
    const routeRelation: GamescriptRouteRelation = st.routeRelation === 'all' ? 'all' : 'or';
    const alts = Array.isArray(st.alts)
      ? (st.alts as unknown[]).map((a) => (typeof a === 'string' ? a.trim() : '')).filter((a) => a !== '').slice(0, 4)
      : [];
    const note = typeof st.note === 'string' && st.note.trim() !== '' ? st.note.trim() : null;
    return [{ name, pet, actions, routes, routeRelation, alts, note }];
  });
  if (steps.length === 0) return null;
  const pets = Array.isArray(o.pets)
    ? (o.pets as unknown[]).filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    : [];
  return { pets, steps: steps.slice(0, 8) };
}

/**
 * 指认行下拉的可选值（去重；顺序 = 归一结果 → 拼音候选 → 当前选择）。
 *
 * **不变式：`choice` 非空 ⇒ 一定出现在返回值里**。受控 `<select value={choice}>` 若没有
 * 同值 option，浏览器置 `selectedIndex=-1` 显示空白——用户看到的就是「从图鉴选完了没反应」
 * （2026-12-13 二次反馈：上一版只在「选中值既不在候选也≠归一结果」时补动态项，
 * 而 `candidates` 含归一结果本身、候选去重又反向排除了 `choice`，所以选中最可能的那个
 * 或任一候选时仍是空白）。候选带形态后缀（`名·形态`）时按家族名取值，与 option value 同口径。
 */
export function entityChoiceValues(input: {
  resolved: string | null;
  candidates?: readonly string[];
  choice: string;
}): string[] {
  const out: string[] = [];
  const push = (v: string | null | undefined) => {
    if (v && !out.includes(v)) out.push(v);
  };
  push(input.resolved);
  for (const c of input.candidates ?? []) push(c.split('·')[0]);
  push(input.choice);
  return out;
}

/** 描述体量防线上 413 的保守截断（服务端 context 上限 60K 字符；留 prompt/字段余量）。 */
export const MAX_DESCRIPTION_CHARS = 50_000;

/** 截断超长描述（并在 UI 提示已截断）。 */
export function clampDescription(description: string): { text: string; truncated: boolean } {
  if (description.length <= MAX_DESCRIPTION_CHARS) return { text: description, truncated: false };
  return { text: description.slice(0, MAX_DESCRIPTION_CHARS), truncated: true };
}

/**
 * 指认表回刷（双保险）：把**用户已指认的原文写法**在步骤文本里替换成正式名——
 * 覆盖 goal/note、旧 alts、并列做法的 label/note 与 item 类动作名（「改过名又用回原名」
 * 的兜底，2026-12-13 实走反馈；即便二段 LLM 没完全遵循改写后的文案，落卡文本仍与指认一致）。
 */
export function applyPinsToSteps(
  steps: GamescriptStepJson[],
  pins: ReadonlyMap<string, string>,
): GamescriptStepJson[] {
  const entries = [...pins.entries()].sort((a, b) => b[0].length - a[0].length);
  const sub = (text: string): string => {
    let out = text;
    for (const [raw, formal] of entries) out = out.split(raw).join(formal);
    return out;
  };
  const subActions = (actions: GamescriptActionJson[]): GamescriptActionJson[] =>
    actions.map((a) =>
      a.type === 'item' && typeof a.ref === 'string'
        ? { ...a, ref: sub(a.ref) }
        : a,
    );
  return steps.map((s) => ({
    ...s,
    goal: sub(s.goal),
    note: s.note ? sub(s.note) : s.note,
    alts: Array.isArray(s.alts) ? s.alts.map((a) => sub(a)) : s.alts,
    actions: subActions(s.actions),
    routes: Array.isArray(s.routes)
      ? s.routes.map((r) => ({
          ...r,
          label: r.label ? sub(r.label) : r.label,
          note: r.note ? sub(r.note) : r.note,
          actions: Array.isArray(r.actions) ? subActions(r.actions) : r.actions,
        }))
      : s.routes,
  }));
}

/**
 * 动作短语 → 契约动作（2026-12-13 v4 口径）：
 * - 「换」系 → switch_in；
 * - 技能目录命中（精确名 → 去声调拼音唯一命中，见 gamescriptSkillMatch）→ skill 协议 id
 *   （同名的双 id 优先取队伍已携带者）；
 * - 其余 → item 自由名（**未识别**；是否共鸣魔法由上层按种子清单判定，界面不冒充）。
 */
export function actionHintToAction(
  hint: string,
  skillIndex: SkillNameIndex,
  preferredRefs?: ReadonlySet<number>,
): GamescriptStepJson['actions'][number] | null {
  const t = hint.trim();
  if (!t) return null;
  if (/换入|换上|上场/.test(t)) return { type: 'switch_in' };
  const hit = resolveSkillHint(t, skillIndex, preferredRefs);
  if (hit) return { type: 'skill', ref: hit.ref };
  return { type: 'item', ref: t };
}

export interface DraftToStepsResult {
  steps: GamescriptStepJson[];
  /** 归一后仍对不上队内槽位的成员提示原文（上层出「指认/改选」引导，不丢步）。 */
  unresolvedMembers: string[];
}

/**
 * 草稿 → 契约 steps：
 * - 成员提示 → 归一层（队内锚定/精确/拼音/别名）→ 正式名 → **队内槽位反查**得
 *   {family_id, form_id}；对不上队内 = member null + 记录原文（上层出指认引导，不丢步）；
 * - 动作短语 → 技能归一层（精确/拼音）命中 = skill 协议 id；「换」系 = switch_in；
 *   其余 = item 自由名（上层再按共鸣魔法清单区分「共鸣魔法/未识别」，界面不冒充）；
 * - 步名（goal）保留 LLM 原文（自由输入口径；不在词表读取态 goal_unknown 降级，已兼容）。
 */
export function draftToSteps(
  draft: {
    steps: Array<{
      name: string;
      pet: string | null;
      /** v6 对象动作或旧版字符串动作（容忍两种草稿形态）。 */
      actions: Array<string | ExtractionDraftAction>;
      routes?: ExtractionDraftRoute[];
      routeRelation?: GamescriptRouteRelation;
      alts?: string[];
      note?: string | null;
    }>;
  },
  ctx: {
    normalizeCtx: NormalizeCtx;
    /** 技能名索引（loadSkillCatalog 派生；精确 → 去声调拼音，见 gamescriptSkillMatch）。 */
    skillIndex: SkillNameIndex;
    /** 队伍已携带技能 ref（同名双 id 优先集；缺省按 ref 最小确定性取值）。 */
    carriedSkillRefs?: ReadonlySet<number>;
    /** 队内可指派成员：正式名/显示名 → {family_id, form_id}（由 team.slots 派生）。 */
    memberByName: Map<string, { family_id: number; form_id?: number }>;
  },
): DraftToStepsResult {
  const unresolvedMembers: string[] = [];
  const resolveMember = (pet: string | null): GamescriptMemberJson | null => {
    if (!pet) return null;
    const r = normalizePetName(pet, ctx.normalizeCtx);
    const resolvedName = r.resolved ?? pet;
    const m = ctx.memberByName.get(resolvedName);
    if (m) {
      return { family_id: m.family_id, ...(m.form_id != null ? { form_id: m.form_id } : {}) };
    }
    if (!unresolvedMembers.includes(pet)) unresolvedMembers.push(pet);
    return null;
  };
  const mapActions = (list: Array<string | ExtractionDraftAction>): GamescriptActionJson[] => {
    const mapped = list
      .flatMap((item) => {
        const d: ExtractionDraftAction =
          typeof item === 'string' ? { text: item, join: 'seq' } : item;
        const action = actionHintToAction(d.text, ctx.skillIndex, ctx.carriedSkillRefs);
        if (!action) return [];
        return [d.join && d.join !== 'seq' ? { ...action, join: d.join } : action];
      })
      .slice(0, 8);
    return normalizeActionJoins(mapped);
  };
  const steps: GamescriptStepJson[] = draft.steps.map((s) => {
    const member = resolveMember(s.pet);
    const actions = mapActions(s.actions);
    const note = typeof s.note === 'string' && s.note !== '' ? s.note : null;
    const routes: GamescriptRouteJson[] = (Array.isArray(s.routes) ? s.routes : [])
      .flatMap((r) => {
        const label = typeof r.label === 'string' && r.label.trim() !== '' ? r.label.trim() : undefined;
        const routeMember = resolveMember(r.pet ?? null);
        const routeActions = mapActions(Array.isArray(r.actions) ? r.actions : []);
        const routeNote = typeof r.note === 'string' && r.note !== '' ? r.note : null;
        if (!label && !routeMember && routeActions.length === 0 && !routeNote) return [];
        const out: GamescriptRouteJson = {};
        if (label) out.label = label;
        if (routeMember) out.member = routeMember;
        if (routeActions.length > 0) out.actions = routeActions;
        if (routeNote) out.note = routeNote;
        return [out];
      })
      .slice(0, 4);
    const alts = Array.isArray(s.alts) ? s.alts.slice(0, 4) : [];
    const step: GamescriptStepJson = { goal: s.name, member, actions, note };
    if (routes.length > 0) {
      step.routes = routes;
      step.routeRelation = s.routeRelation === 'all' ? 'all' : 'or';
    }
    if (alts.length > 0) step.alts = alts;
    return step;
  });
  return { steps, unresolvedMembers };
}

/**
 * ADR-475 D1：把已确认的 steps 投影成**结构化描述文本**（纯函数）。
 *
 * 2026-12-13 用户实走反馈：「步骤都生成了，原文还是那个鬼样子」——旧实现只把原文里的
 * 精灵名做同音替换（`rewriteDescription`），ASR 噪声与口语叙述原样保留，且 LLM 若把名字
 * 直接写成正式名（pets 列表里没有原文写法）就一个替换都发生不了。改为**从 steps 反向生成**
 * 描述：成员表 + 编号打法，正式名、动作、要点全部与卡片同源（不依赖原文能否匹配）。
 *
 * 格式（固定可读，供人看也供 AI 当队伍上下文）：
 * ```
 * 【阵容】怖哭菇、音速犬
 * 【打法】
 * 1. 开局压能（怖哭菇）：愿力强化 → 冬至
 *    要点：先压能量再上冬至
 *    或者：蓝鸟（飞飞钥）：技能A → 技能B
 * ```
 * 动作关系投影（契约 v1.3）：顺序 `→`；或者组 `（A 或 B）`；并列组 `（A + B 并列）`。
 * 步骤并列做法逐条另起一行（按 routeRelation 标 `或者：` / `并列：`）；旧 alts 文本同口径。
 * 返回空串 = 不替换（steps 为空，调用方保持原描述不动）。
 */
export function buildStructuredDescription(input: {
  /** 队伍六槽成员名（按槽位顺序；随机槽/空槽已由调用方过滤）。 */
  teamMemberNames: readonly string[];
  steps: readonly GamescriptStepJson[];
  /** 成员身份 → 队内显示名（查不到返回 null，不伪造）。 */
  memberNameOf: (member: GamescriptMemberJson | null) => string | null;
  /** 动作 → 展示名（skill=正式技能名 / item=原文 / switch_in=「换入」）。 */
  actionLabelOf: (action: GamescriptActionJson) => string;
}): string {
  if (input.steps.length === 0) return '';
  const formatActions = (actions: readonly GamescriptActionJson[]): string => {
    const parts: string[] = [];
    for (const group of groupGamescriptActions(actions)) {
      const labels = group.actions
        .map(input.actionLabelOf)
        .map((x) => x.trim())
        .filter((x) => x !== '');
      if (labels.length === 0) continue;
      if (group.relation === 'or' && labels.length > 1) parts.push(`（${labels.join(' 或 ')}）`);
      else if (group.relation === 'all' && labels.length > 1) parts.push(`（${labels.join(' + ')} 并列）`);
      else parts.push(labels.join(' → '));
    }
    return parts.join(' → ');
  };
  const lines: string[] = [];
  const members = input.teamMemberNames.filter((n) => n.trim() !== '');
  if (members.length > 0) lines.push(`【阵容】${members.join('、')}`, '');
  lines.push('【打法】');
  input.steps.forEach((step, i) => {
    const memberName = input.memberNameOf(step.member);
    const head = `${i + 1}. ${step.goal.trim() || `第 ${i + 1} 步`}${memberName ? `（${memberName}）` : ''}`;
    const actionText = formatActions(step.actions);
    lines.push(actionText !== '' ? `${head}：${actionText}` : head);
    if (step.note && step.note.trim() !== '') lines.push(`   要点：${step.note.trim()}`);
    const relLabel = step.routeRelation === 'all' ? '并列' : '或者';
    for (const route of step.routes ?? []) {
      const routeMember = route.member ? input.memberNameOf(route.member) : null;
      const routeActions = formatActions(route.actions ?? []);
      const pieces: string[] = [];
      if (route.label && route.label.trim() !== '') pieces.push(route.label.trim());
      if (routeMember && routeActions) pieces.push(`${routeMember}：${routeActions}`);
      else if (routeMember) pieces.push(routeMember);
      else if (routeActions) pieces.push(routeActions);
      if (route.note && route.note.trim() !== '') pieces.push(`要点：${route.note.trim()}`);
      if (pieces.length > 0) lines.push(`   ${relLabel}：${pieces.join('；')}`);
    }
    // 旧 v1.2 alts 契约语义恒为「或者」（§1 字段表），不随 routeRelation 改写。
    for (const alt of step.alts ?? []) {
      if (alt.trim() !== '') lines.push(`   或者：${alt.trim()}`);
    }
  });
  return lines.join('\n');
}
