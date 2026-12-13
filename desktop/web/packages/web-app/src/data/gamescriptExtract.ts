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
import type { GamescriptStepJson } from './teamGamescript';

/** 抽取 prompt 版本（改动 prompt 文本必须 bump；消费端可回传版本号排查质量回归）。 */
export const EXTRACTION_PROMPT_VERSION = 'v3';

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
 * 纯函数；**只改写副本**，用户描述原文永不被改写（ADR-471 D5）。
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
 */
export function buildExtractionQuestion(): string {
  return [
    '附带的文案是某一场**具体对局**的解说。请从这场对局里提炼出这套队伍的**通用打法剧本**，整理成结构化 JSON，只输出 JSON，不要输出别的文字。',
    '关键：剧本是「这支队伍一般怎么打」的先验，不是这一局的逐回合记录——忽略具体对手、具体回合数和单局偶发细节，把同类操作归纳成里程碑式步骤。',
    '要求：',
    '1. pets = 这套队伍的成员名（沿用文案写法）；',
    '2. steps = 通用打法步骤（每步 {name, pet, actions, note}）：',
    '   - name = 步骤标题（短语，如「开局压能」「中期轮转」「反打兜底」；**禁止**写成「第 X 回合…」这类单局记录）；',
    '   - pet = 该步主执行精灵（可空）；',
    '   - actions = 该步的动作/技能/共鸣魔法/换入短语（沿用文案写法）；',
    '   - note = 该步的执行要点或判断条件（可空，如「有盾点盾」「15 层印记谁来谁死」）；',
    '3. steps 按打法先后顺序，3~8 步为宜；只提炼文案明确表达的打法，不要脑补；',
    '4. 精灵/技能名一律沿用文案写法（同音字由系统归一，不要自己改）；',
    '5. 只输出 JSON：{"pets":["…"],"steps":[{"name":"…","pet":"…","actions":["…"],"note":"…"}]}',
  ].join('\n');
}

/** LLM 原始输出 → 草稿（容忍解析：剥 ``` 围栏、取首个平衡 JSON 段；失败 = null）。 */
export function parseExtractionDraft(raw: string): {
  pets: string[];
  steps: Array<{ name: string; pet: string | null; actions: string[]; note: string | null }>;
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
    const actions = Array.isArray(st.actions)
      ? (st.actions as unknown[])
          .map((a) => (typeof a === 'string' ? a.trim() : ''))
          .filter((a) => a !== '')
          .slice(0, 8)
      : [];
    const note = typeof st.note === 'string' && st.note.trim() !== '' ? st.note.trim() : null;
    return [{ name, pet, actions, note }];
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
 * 覆盖 goal/note 与 item 类动作名（「改过名又用回原名」的兜底，2026-12-13 实走反馈；
 * 即便二段 LLM 没完全遵循改写后的文案，落卡文本仍与指认一致）。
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
  return steps.map((s) => ({
    ...s,
    goal: sub(s.goal),
    note: s.note ? sub(s.note) : s.note,
    actions: s.actions.map((a) =>
      a.type === 'item' && typeof a.ref === 'string'
        ? { ...a, ref: sub(a.ref) }
        : a,
    ),
  }));
}

/** 动作短语 → 契约动作（技能名命中目录=skill 协议 id；「换」系=switch_in；其余=共鸣魔法/自由名）。 */
export function actionHintToAction(
  hint: string,
  skillNameById: Map<string, number>,
): GamescriptStepJson['actions'][number] | null {
  const t = hint.trim();
  if (!t) return null;
  if (/换入|换上|上场/.test(t)) return { type: 'switch_in' };
  const skillId = skillNameById.get(t);
  if (skillId != null && skillId >= 7_000_000 && skillId < 7_999_000) return { type: 'skill', ref: skillId };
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
 * - 动作短语 → 技能目录命中 = skill 协议 id / 「换」系 = switch_in / 其余 = item 自由名；
 * - 步名（goal）保留 LLM 原文（自由输入口径；不在词表读取态 goal_unknown 降级，已兼容）。
 */
export function draftToSteps(
  draft: { steps: Array<{ name: string; pet: string | null; actions: string[]; note?: string | null }> },
  ctx: {
    normalizeCtx: NormalizeCtx;
    /** 技能名 → 协议 id（loadSkillCatalog 派生）。 */
    skillNameById: Map<string, number>;
    /** 队内可指派成员：正式名/显示名 → {family_id, form_id}（由 team.slots 派生）。 */
    memberByName: Map<string, { family_id: number; form_id?: number }>;
  },
): DraftToStepsResult {
  const unresolvedMembers: string[] = [];
  const steps: GamescriptStepJson[] = draft.steps.map((s) => {
    let member: GamescriptStepJson['member'] = null;
    if (s.pet) {
      const r = normalizePetName(s.pet, ctx.normalizeCtx);
      const resolvedName = r.resolved ?? s.pet;
      const m = ctx.memberByName.get(resolvedName);
      if (m) {
        member = { family_id: m.family_id, ...(m.form_id != null ? { form_id: m.form_id } : {}) };
      } else if (!unresolvedMembers.includes(s.pet)) {
        unresolvedMembers.push(s.pet);
      }
    }
    const actions = s.actions
      .map((a) => actionHintToAction(a, ctx.skillNameById))
      .filter((a): a is NonNullable<ReturnType<typeof actionHintToAction>> => a !== null)
      .slice(0, 8);
    const note = typeof s.note === 'string' && s.note !== '' ? s.note : null;
    return { goal: s.name, member, actions, note };
  });
  return { steps, unresolvedMembers };
}
