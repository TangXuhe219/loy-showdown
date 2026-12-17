/**
 * ADR-464 S2：队伍剧本（team_gamescript/v1）——类型、词表加载、读写两侧校验。
 *
 * 契约 SSOT = `docs/contracts/team_gamescript_v1.md`（校验分级/降级语义以契约为准）；
 * goal 词表 SSOT = `assets/seed_data/gamescript_goal_vocab.json`（ADR-466 D1 单源），
 * 本包运行时副本 = `public/gamescript/goal_vocab.json`（由 tests/team-gamescript-vocab-sync.test.ts
 * 锁与种子逐字段一致，种子更新后需同步拷贝——漂移测试会红）。
 *
 * 设计口径（CORR-LINEUP-020 同型预防）：
 * - **通道透传保真**：`Team.gameScript` 存原样 JSON（含云端来的畸形数据），解析/降级只在渲染层做，
 *   禁止在存储/同步层重整形或静默丢弃——否则下一次上云会把 Web 写入的剧本冲掉。
 * - **写门（编辑态）**：`validateGamescript` 结构级校验（契约 §3 编辑态列），拒收该步/该份，
 *   不阻塞队伍本身保存；选择器只产出合法值（goal 出词表、skill 出协议 id 空间、item 出白名单）。
 * - **读门（渲染态）**：`parseTeamGamescript` 容忍解析，逐项降级标记
 *   （invalid_structure / goal_unknown / vocab_missing / member_unresolved / action_unresolved），
 *   三态渲染（正常 / 降级标注 / 无剧本区）由消费方按 status 与 issues 呈现（ADR-464 D10）。
 *
 * ✅ 符合 L1-019（降级显式不伪造）、L2-004（纯逻辑可单测）；作者面不出现谓词/权重/版本号（ADR-464 D6）。
 */

// ── 契约常量（docs/contracts/team_gamescript_v1.md §1） ─────────────────────

export const GAMESCRIPT_SCHEMA = 'team_gamescript/v1' as const;
/**
 * 常用共鸣魔法建议清单（**口径=共鸣魔法**，2026-12-13 用户纠正确认：该动作语义是
 * 「使用共鸣魔法」，界面与文档禁叫「道具」；wire 字段名 `item` 为 v1 契约兼容保留）。
 * 自由输入不限定（2026-12-12 裁定不变）；读取态对不在清单内的名称仍标
 * `action_unresolved` 降级（消费端可能无法执行），但照常渲染不丢。
 * 取值 = 绑定表 leader_items（进化之力 / 愿力强化）。
 */
export const GAMESCRIPT_SUGGESTED_ITEMS: readonly string[] = ['进化之力', '愿力强化'];
export const GAMESCRIPT_MAX_STEPS = 8;
export const GAMESCRIPT_MAX_ACTIONS = 8;
export const GAMESCRIPT_MAX_ROUTES = 4;
export const GAMESCRIPT_MAX_NOTE = 200;
/** 序列化体积上限（契约 §1；超出 = 结构级错误）。 */
export const GAMESCRIPT_MAX_BYTES = 4096;

// ── 类型（透传保真：存储层只认形状最宽的 JSON 对象） ────────────────────────

export interface GamescriptMemberJson {
  family_id: number;
  form_id?: number;
}

export type GamescriptActionType = 'skill' | 'item' | 'switch_in';

/** 条件解析状态（契约 v1.5）：explicit/confirmed 可供可信消费；inferred/unresolved 需人工确认。 */
export type GamescriptConditionStatus = 'explicit' | 'inferred' | 'confirmed' | 'unresolved';
export type GamescriptStatusName = 'poison' | 'burn' | 'freeze' | 'parasite' | 'stun' | 'paralysis';

/**
 * 结构化条件表达式（契约 v1.5）：
 * - 逻辑组合 all_of / any_of / not；
 * - 资源阈值 hp_pct（0..100）/ energy（整数）；
 * - 异常状态 self/opponent_has_status（+可选 min_stacks）；
 * - `self_defense_skill_ready` = 可使用防御技能时（防御技冷却完成且能量足够；用户口径「有盾点盾」）；
 * - `opponent_expected_attack` / `opponent_expected_status` = 预计对手会出攻击/状态技能（策略判断）；
 * - `unresolved` = 无法可靠结构化（显式标记，消费方不得当作无条件）。
 */
export type GamescriptConditionExpr =
  | { kind: 'all_of'; items: GamescriptConditionExpr[] }
  | { kind: 'any_of'; items: GamescriptConditionExpr[] }
  | { kind: 'not'; item: GamescriptConditionExpr }
  | {
      kind:
        | 'self_hp_pct_below'
        | 'self_hp_pct_at_least'
        | 'opponent_hp_pct_below'
        | 'opponent_hp_pct_at_least';
      value: number;
    }
  | {
      kind:
        | 'self_energy_below'
        | 'self_energy_at_least'
        | 'opponent_energy_below'
        | 'opponent_energy_at_least';
      value: number;
    }
  | {
      kind: 'self_has_status' | 'opponent_has_status';
      status: GamescriptStatusName;
      min_stacks?: number;
    }
  | { kind: 'self_defense_skill_ready' }
  | { kind: 'opponent_expected_attack' }
  | { kind: 'opponent_expected_status' }
  | { kind: 'unresolved' };

export interface GamescriptWhen {
  /** 条件原文（展示/溯源；explicit 时须能在原描述中找到）。 */
  text: string;
  /** explicit=原文明确；inferred=推断/预测；confirmed=用户确认；unresolved=待确认。 */
  status: GamescriptConditionStatus;
  expr: GamescriptConditionExpr;
}

/** 条件表达式里是否含 unresolved（未确认）节点。 */
export function conditionHasUnresolved(expr: GamescriptConditionExpr): boolean {
  switch (expr.kind) {
    case 'unresolved':
      return true;
    case 'all_of':
    case 'any_of':
      return expr.items.some(conditionHasUnresolved);
    case 'not':
      return conditionHasUnresolved(expr.item);
    default:
      return false;
  }
}

/** 条件是否可信（explicit/confirmed 且不含 unresolved）：仅可信条件可用于确定性消费。 */
export function isConditionTrusted(when: GamescriptWhen): boolean {
  return (when.status === 'explicit' || when.status === 'confirmed') && !conditionHasUnresolved(when.expr);
}

/**
 * 动作与本做法内「上一个动作」的关系（契约 v1.3，2026-12-14 用户裁定「两种并列都要」）：
 * - `seq`（缺省，兼容 v1）：顺序执行（→）；
 * - `or`：或者（二选一/多选一，任选其一满足即可）；
 * - `all`：并列（都要做，不分先后）。
 *
 * 连续非 `seq` 且关系相同的动作归为同一个关系组；组之间隐含顺序。
 * 旧数据无 `join` 字段 = 全部顺序；旧消费端（Rust 队卡适配）忽略该字段仍按顺序读主序列，
 * 不报错、不丢动作（契约 §1.1 兼容说明）。
 */
export type GamescriptActionJoin = 'seq' | 'or' | 'all';

export interface GamescriptActionJson {
  type: GamescriptActionType;
  /** skill = 协议 id（7xxxxxx，禁 7999xxx/9000xxx 旧空间）；item = 白名单名；switch_in 无 ref。 */
  ref?: number | string;
  /** v1.3：与上一个动作的关系；缺省 = 'seq'（顺序）。 */
  join?: GamescriptActionJoin;
  /** v1.5：该动作的执行条件（独立结构化字段，不写进 description）。 */
  when?: GamescriptWhen;
}

/** 步骤内多条「做法」之间的关系：`or` = 或者（任选其一）；`all` = 并列（都做，不分先后）。 */
export type GamescriptRouteRelation = 'or' | 'all';

/**
 * 一步里的「并列做法」（契约 v1.3）：
 * 一步 = 一个战术阶段；阶段内可以有多种可互换（or）或都要做（all）的做法。
 * 主做法仍存在 step.member / step.actions / step.note（兼容旧消费端），本结构只存额外做法。
 * 任一条做法可只填文字说明（label），也可填成员+动作序列+要点。
 */
export interface GamescriptRouteJson {
  /** 做法说明文字（可空；自由文本做法 / 旧版 alts 文本迁移用）。 */
  label?: string;
  /** 执行成员（缺省/null = 不指定，谁在场上都算）。 */
  member?: GamescriptMemberJson | null;
  /** 做法内动作序列（可带 join 关系；缺省 = 空数组）。 */
  actions?: GamescriptActionJson[];
  /** 该做法的执行要点（可空，≤200 字）。 */
  note?: string | null;
  /** v1.5：做法说明/条件说明（与步骤描述分离；≤300 字）。 */
  description?: string;
  /** v1.5：该做法的适用条件（结构化）。 */
  when?: GamescriptWhen;
}

export interface GamescriptStepJson {
  goal: string;
  member: GamescriptMemberJson | null;
  actions: GamescriptActionJson[];
  /** v1.3：额外并列做法（主做法 = member/actions/note；本数组 = 其余 0..4 条做法）。 */
  routes?: GamescriptRouteJson[];
  /** v1.3：主做法与 routes 的关系；缺省 = 'or'（或者，兼容 v1.2 文本 alts 语义）。 */
  routeRelation?: GamescriptRouteRelation;
  /**
   * 旧 v1.2 自由文本并列做法（读取兼容保留；语义同「或者」）。编辑器可显示/删除；
   * 新写入优先用 routes 结构化做法，不强制迁移旧文本（保真原则）。
   */
  alts?: string[];
  note: string | null;
  /** v1.5：整步整体描述/目标/判断（大步骤级，与做法 description 严格分层）。 */
  description?: string;
  /** v1.5：该步骤的适用条件（结构化）。 */
  when?: GamescriptWhen;
}

/** 动作关系分组（纯函数；UI 渲染 / 描述投影 / 测试共用同一口径）。 */
export interface GamescriptActionGroup {
  /** 'seq' = 单个顺序动作；'or'/'all' = 并列关系组。 */
  relation: GamescriptActionJoin;
  actions: GamescriptActionJson[];
}

/**
 * 按 join 关系把动作序列切成组：group 之间是顺序，group 内是 `or` 或 `all`。
 * 关系定义在「与前一个动作」之间。例：
 * `[A, B(join=or), C(join=or), D(seq), E(join=all)]`
 * → `[ (A 或 B 或 C) → (D 并列 E) ]`（返回 2 组：relation='or' [A,B,C]；relation='all' [D,E]）。
 * 单个动作的 group relation 恒为 'seq'（表示顺序节点，不含并列语义）。
 */
export function groupGamescriptActions(actions: readonly GamescriptActionJson[]): GamescriptActionGroup[] {
  const groups: GamescriptActionGroup[] = [];
  let current: GamescriptActionGroup | null = null;
  for (let i = 0; i < actions.length; i++) {
    const action = actions[i];
    const join: GamescriptActionJoin = action.join === 'or' || action.join === 'all' ? action.join : 'seq';
    if (i === 0 || join === 'seq') {
      current = { relation: 'seq', actions: [action] };
      groups.push(current);
      continue;
    }
    if (current == null) {
      current = { relation: 'seq', actions: [action] };
      groups.push(current);
      continue;
    }
    if (current.relation === 'seq' && current.actions.length === 1) {
      // 上一个动作原本是独立顺序动作，当前动作声明了 `or/all` → 两者合并为一个关系组
      current.relation = join;
      current.actions.push(action);
    } else if (current.relation === join) {
      current.actions.push(action);
    } else {
      // 关系冲突（写门会拒收；读取/容错路径按新顺序动作处理，不丢动作）
      current = { relation: 'seq', actions: [action] };
      groups.push(current);
    }
  }
  return groups;
}

/**
 * 在一个已有动作序列后面追加动作时，允许设置的 join 集合（关系组约束）：
 * - 空序列：只能 seq；
 * - 末尾动作属于非 seq 关系组：只能 `seq`（新起顺序组）或沿用同组关系（去重）；
 * - 末尾是单个顺序动作：`seq` / `or` / `all` 都可（与末尾动作组成关系组）。
 * UI 用它禁用冲突选项，避免"选了或者却被静默归一成顺序"的错觉（ADR-482）。
 */
export function nextActionJoinOptions(actions: readonly GamescriptActionJson[]): GamescriptActionJoin[] {
  if (actions.length === 0) return ['seq'];
  const groups = groupGamescriptActions(actions);
  const last = groups[groups.length - 1];
  const rel: GamescriptActionJoin = last && last.actions.length > 1 ? last.relation : 'seq';
  return rel === 'seq' ? ['seq', 'or', 'all'] : ['seq', rel];
}

/**
 * 在顺序边界处把一步的动作拆成两段（步骤粒度人工调细，ADR-482）：
 * `at` = 第二步首个动作的下标（1..len-1）；要求 `actions[at]` 不是 `or/all` 关系
 * （不能把一组并列动作从中间劈开，否则语义丢失）；拆出的第二段首动作 join 归位为 seq。
 * 返回 null = 该位置不可拆（调用方不提供/不执行该拆点）。
 */
export function splitGamescriptActions(
  actions: readonly GamescriptActionJson[],
  at: number,
): [GamescriptActionJson[], GamescriptActionJson[]] | null {
  if (!Number.isInteger(at) || at <= 0 || at >= actions.length) return null;
  const firstOfTail = actions[at];
  if (firstOfTail.join === 'or' || firstOfTail.join === 'all') return null;
  return [
    actions.slice(0, at),
    actions.slice(at).map((a, idx) => {
      if (idx !== 0) return a;
      const copy: GamescriptActionJson = { ...a };
      delete copy.join;
      return copy;
    }),
  ];
}

/**
 * 把动作关系整理为合法序列（草稿/编辑器容错）：首个动作恒为 seq；连续非 seq 组关系不一致时
 * 丢弃冲突动作的 join（按顺序动作重新起组），避免把混合关系带进写门拒收。
 */
export function normalizeActionJoins(actions: GamescriptActionJson[]): GamescriptActionJson[] {
  let groupRelation: GamescriptActionJoin = 'seq';
  const out: GamescriptActionJson[] = [];
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i];
    const rawJoin = a.join as unknown;
    // 非法 join 值（云端脏数据/手改）直接剥离为 seq，不留到写门里变成不可见的拒收源（复核 W4）。
    const validJoin = rawJoin === 'seq' || rawJoin === 'or' || rawJoin === 'all';
    const join: GamescriptActionJoin = rawJoin === 'or' || rawJoin === 'all' ? rawJoin : 'seq';
    const stripJoin = (): GamescriptActionJson => {
      const rest: GamescriptActionJson = { ...a };
      delete rest.join;
      return rest;
    };
    if (i === 0 || join === 'seq' || !validJoin) {
      groupRelation = 'seq';
      out.push(rawJoin !== undefined ? stripJoin() : a);
      continue;
    }
    if (groupRelation === 'seq' || groupRelation === join) {
      if (groupRelation === 'seq') groupRelation = join;
      out.push(a);
    } else {
      out.push(stripJoin());
      groupRelation = 'seq';
    }
  }
  return out;
}

/**
 * 修改第 index 个动作与上一个动作的关系（编辑器连接钮），并保持关系组语义连贯（复核 W3）：
 * - `nextJoin === 'seq'`：仅移除该动作 join（原非 seq 组在此拆分：前缀保留原组，后半从本动作起重新成组）；
 * - 其他关系：若该动作属于一个多动作关系组（含后续沿用同关系的动作），把整组关系切换为 `nextJoin`
 *   （而不是只改本动作导致后续动作的 join 冲突被 normalize 静默删掉）；
 * - 单动作组：直接设置 join（与前一个单动作组成关系组），再经 normalize 兜底。
 */
export function changeGamescriptActionJoin(
  actions: readonly GamescriptActionJson[],
  index: number,
  nextJoin: GamescriptActionJoin,
): GamescriptActionJson[] {
  const list = actions.map((a) => ({ ...a }));
  if (index <= 0 || index >= list.length) return normalizeActionJoins(list);
  // 计算关系组区间（与 groupGamescriptActions 同口径，但保留下标）。
  const ranges: Array<{ start: number; end: number; relation: GamescriptActionJoin }> = [];
  let curStart = 0;
  let curRel: GamescriptActionJoin = 'seq';
  for (let k = 1; k < list.length; k++) {
    const raw = list[k].join as unknown;
    const j: GamescriptActionJoin = raw === 'or' || raw === 'all' ? raw : 'seq';
    if (j === 'seq' || (raw !== undefined && raw !== 'seq' && raw !== 'or' && raw !== 'all')) {
      ranges.push({ start: curStart, end: k - 1, relation: curRel });
      curStart = k;
      curRel = 'seq';
    } else if (curRel === 'seq' && k - 1 === curStart) {
      curRel = j;
    } else if (curRel === j) {
      // 继续同组
    } else {
      ranges.push({ start: curStart, end: k - 1, relation: curRel });
      curStart = k;
      curRel = 'seq';
    }
  }
  ranges.push({ start: curStart, end: list.length - 1, relation: curRel });
  const range = ranges.find((r) => index >= r.start && index <= r.end) ?? { start: index, end: index, relation: 'seq' };
  const groupSize = range.end - range.start + 1;
  if (nextJoin === 'seq') {
    delete list[index].join;
    return normalizeActionJoins(list);
  }
  if (groupSize > 1 && range.relation !== 'seq') {
    // 整组切换关系（组首动作保持 seq join）
    for (let k = range.start + 1; k <= range.end; k++) {
      list[k] = { ...list[k], join: nextJoin };
    }
    return normalizeActionJoins(list);
  }
  list[index] = { ...list[index], join: nextJoin };
  return normalizeActionJoins(list);
}

/**
 * 队伍剧本原样 JSON（Team.gameScript / SavedTeamSpec.game_script / 快照 game_script 同一形状）。
 * 云端/旧数据可能是任意畸形对象——字段层级按 unknown 容忍，由 parseTeamGamescript 判定。
 */
export interface TeamGamescriptJson {
  schema?: unknown;
  vocab_version?: unknown;
  steps?: unknown;
}

// ── goal 词表（运行时副本 = public/gamescript/goal_vocab.json；漂移由测试锁定） ──

export interface GoalVocabEntry {
  id: string;
  name: string;
  definition: string;
}

export interface GoalVocab {
  /** null = 词表资产缺失（契约 §4：全部 goal 面 vocab_missing，显示原 id，不 500 不静默）。 */
  version: string | null;
  goals: GoalVocabEntry[];
}

let vocabCache: GoalVocab | null = null;

/** 加载 goal 词表（失败/缺失 → { version: null, goals: [] } 显式降级；结果进程内缓存）。 */
export async function loadGoalVocab(): Promise<GoalVocab> {
  if (vocabCache) return vocabCache;
  try {
    const url = `${import.meta.env.BASE_URL}gamescript/goal_vocab.json`;
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = (await res.json()) as {
      vocab_version?: unknown;
      goals?: unknown;
    };
    const goals = Array.isArray(raw.goals)
      ? raw.goals.flatMap((g) => {
          if (typeof g !== 'object' || g === null) return [];
          const o = g as Record<string, unknown>;
          if (typeof o.id !== 'string' || o.id === '') return [];
          return [
            {
              id: o.id,
              name: typeof o.name === 'string' ? o.name : o.id,
              definition: typeof o.definition === 'string' ? o.definition : '',
            },
          ];
        })
      : [];
    vocabCache = {
      version: typeof raw.vocab_version === 'string' ? raw.vocab_version : null,
      goals,
    };
  } catch {
    // 词表资产缺失（404/解析失败）= 契约 §4 降级态，不是错误：编辑器 goal 选择器为空 +
    // 渲染面显示原 id，绝不 500、绝不静默伪造。
    vocabCache = { version: null, goals: [] };
  }
  return vocabCache;
}

/** 测试缝：注入/清空词表缓存（生产代码勿用）。 */
export function __setGoalVocabCacheForTest(v: GoalVocab | null): void {
  vocabCache = v;
}

// ── 写门：结构级校验（契约 §3 编辑态列；纯函数） ────────────────────────────

/** skill.ref 合法空间：7xxxxxx 协议 id；禁 7999xxx（旧 id 空间）与 9000xxx 段。 */
export function isLegalSkillRef(ref: unknown): ref is number {
  return (
    typeof ref === 'number' &&
    Number.isInteger(ref) &&
    ref >= 7_000_000 &&
    ref < 7_999_000
  );
}

/** 组装一步（编辑器「添加一步」入口；产出恒过 validateGamescript 的该步部分）。 */
export function newGamescriptStep(goalId: string): GamescriptStepJson {
  return { goal: goalId, member: null, actions: [], note: null };
}

function validateMemberField(raw: unknown, label: string, errors: string[]): void {
  if (raw === null || raw === undefined) return;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`${label}：member 必须为对象或 null`);
    return;
  }
  const m = raw as Record<string, unknown>;
  if (typeof m.family_id !== 'number' || !Number.isInteger(m.family_id) || m.family_id <= 0)
    errors.push(`${label}：member.family_id 必须为正整数`);
  if (m.form_id !== undefined && (typeof m.form_id !== 'number' || !Number.isInteger(m.form_id) || m.form_id <= 0))
    errors.push(`${label}：member.form_id 必须为正整数`);
}

/**
 * 动作数组结构校验（步骤主序列与并列做法共用同一实现）。
 * 关系组约束（契约 v1.3）：`join` 仅允许 seq/or/all；首动作必须为 seq（或省略）；
 * 连续非 seq 动作的关系必须一致，组间必须用 seq 动作分隔（组间顺序）。
 */
function validateActionList(raw: unknown, label: string, errors: string[]): void {
  if (!Array.isArray(raw)) {
    errors.push(`${label}：actions 必须为数组`);
    return;
  }
  if (raw.length > GAMESCRIPT_MAX_ACTIONS)
    errors.push(`${label}：动作数不得超过 ${GAMESCRIPT_MAX_ACTIONS}`);
  let groupRelation: GamescriptActionJoin = 'seq';
  raw.forEach((a, j) => {
    const aLabel = `${label} 第 ${j + 1} 个动作`;
    if (typeof a !== 'object' || a === null) {
      errors.push(`${aLabel}：不是对象`);
      groupRelation = 'seq';
      return;
    }
    const act = a as Record<string, unknown>;
    if (act.type !== 'skill' && act.type !== 'item' && act.type !== 'switch_in') {
      errors.push(`${aLabel}：type 必须为 skill/item/switch_in`);
      groupRelation = 'seq';
      return;
    }
    if (act.type === 'skill') {
      if (!isLegalSkillRef(act.ref))
        errors.push(`${aLabel}：技能 ref 必须为 7xxxxxx 协议 id（禁 7999xxx/9000xxx 旧 id 空间）`);
    } else if (act.type === 'item') {
      // 2026-12-12 用户裁定：道具自由输入（清单降级为提示）；写门只拦空 ref。
      if (typeof act.ref !== 'string' || act.ref.trim() === '')
        errors.push(`${aLabel}：道具名不能为空`);
    }
    const joinRaw = act.join;
    if (joinRaw !== undefined && joinRaw !== null && joinRaw !== 'seq' && joinRaw !== 'or' && joinRaw !== 'all') {
      errors.push(`${aLabel}：join 必须为 seq/or/all`);
      groupRelation = 'seq';
      return;
    }
    const join: GamescriptActionJoin = joinRaw === 'or' || joinRaw === 'all' ? joinRaw : 'seq';
    if (j === 0) {
      if (join !== 'seq') errors.push(`${aLabel}：第一个动作不能设置并列关系（前面没有动作）`);
      groupRelation = 'seq';
    } else if (join === 'seq') {
      groupRelation = 'seq';
    } else if (groupRelation === 'seq') {
      groupRelation = join;
    } else if (groupRelation !== join) {
      errors.push(`${aLabel}：同一组并列关系必须一致（先用顺序动作分隔）`);
    }
  });
}

/**
 * 结构级校验（整份）。返回错误列表（中文、可直接展示）；空数组 = 合法。
 * 只判结构（契约 §3 结构级行）；goal 是否在词表 / member 是否在队内属引用级，
 * 由选择器从源头保证（词表下拉 / 队内槽位），此处不查（读取态才有降级路径）。
 */
export function validateGamescript(gs: unknown): string[] {
  if (typeof gs !== 'object' || gs === null) return ['剧本数据不是对象'];
  const o = gs as Record<string, unknown>;
  if (o.schema !== GAMESCRIPT_SCHEMA) return [`schema 必须为 "${GAMESCRIPT_SCHEMA}"`];
  const steps = o.steps;
  if (!Array.isArray(steps)) return ['steps 必须为数组'];
  if (steps.length < 1 || steps.length > GAMESCRIPT_MAX_STEPS)
    return [`步数必须在 1..${GAMESCRIPT_MAX_STEPS}（当前 ${steps.length}）`];
  const errors: string[] = [];
  steps.forEach((s, i) => {
    const label = `第 ${i + 1} 步`;
    if (typeof s !== 'object' || s === null) {
      errors.push(`${label}：不是对象`);
      return;
    }
    const st = s as Record<string, unknown>;
    // goal 空 = 编辑中间态合法（用户删光重打）；读取态按 goal_unknown 降级，
    // 不再作为写门错误（2026-12-12 用户实测反馈：拒收回弹导致「没法全删除」）。
    if (typeof st.goal !== 'string') errors.push(`${label}：步骤名称必须是文字`);
    validateMemberField(st.member, label, errors);
    validateActionList(st.actions, label, errors);
    if (st.note !== null && st.note !== undefined && (typeof st.note !== 'string' || st.note.length > GAMESCRIPT_MAX_NOTE))
      errors.push(`${label}：备注不得超过 ${GAMESCRIPT_MAX_NOTE} 字`);
    // v1.2 旧自由文本并列（兼容保留）
    if (st.alts !== undefined && st.alts !== null) {
      if (!Array.isArray(st.alts)) {
        errors.push(`${label}：alts 必须为数组`);
      } else {
        if (st.alts.length > 4) errors.push(`${label}：并列做法不得超过 4 条`);
        for (const a of st.alts) {
          if (typeof a !== 'string' || a.trim() === '')
            errors.push(`${label}：并列做法必须为非空文字`);
          else if (a.length > GAMESCRIPT_MAX_NOTE)
            errors.push(`${label}：并列做法不得超过 ${GAMESCRIPT_MAX_NOTE} 字`);
        }
      }
    }
    // v1.3 结构化并列做法（步骤级）
    if (st.routeRelation !== undefined && st.routeRelation !== null && st.routeRelation !== 'or' && st.routeRelation !== 'all')
      errors.push(`${label}：routeRelation 必须为 or/all`);
    if (st.routes !== undefined && st.routes !== null) {
      if (!Array.isArray(st.routes)) {
        errors.push(`${label}：routes 必须为数组`);
      } else {
        if (st.routes.length > GAMESCRIPT_MAX_ROUTES)
          errors.push(`${label}：并列做法不得超过 ${GAMESCRIPT_MAX_ROUTES} 条`);
        st.routes.forEach((r, k) => {
          const rLabel = `${label} 第 ${k + 1} 条并列做法`;
          if (typeof r !== 'object' || r === null || Array.isArray(r)) {
            errors.push(`${rLabel}：不是对象`);
            return;
          }
          const rt = r as Record<string, unknown>;
          if (rt.label !== undefined && rt.label !== null) {
            if (typeof rt.label !== 'string') errors.push(`${rLabel}：label 必须为文字`);
            else if (rt.label.length > GAMESCRIPT_MAX_NOTE)
              errors.push(`${rLabel}：label 不得超过 ${GAMESCRIPT_MAX_NOTE} 字`);
          }
          if (rt.note !== undefined && rt.note !== null) {
            if (typeof rt.note !== 'string') errors.push(`${rLabel}：note 必须为文字或 null`);
            else if (rt.note.length > GAMESCRIPT_MAX_NOTE)
              errors.push(`${rLabel}：note 不得超过 ${GAMESCRIPT_MAX_NOTE} 字`);
          }
          validateMemberField(rt.member, rLabel, errors);
          if (rt.actions !== undefined) validateActionList(rt.actions, rLabel, errors);
        });
      }
    }
  });
  // 体积上限最后判（错误信息更具体优先）。
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(gs)).length;
    if (bytes > GAMESCRIPT_MAX_BYTES) errors.push(`序列化体积 ${bytes}B 超上限 ${GAMESCRIPT_MAX_BYTES}B`);
  } catch {
    errors.push('剧本无法序列化');
  }
  return errors;
}

// ── 读门：容忍解析 + 降级标记（契约 §3 读取态列 / §4 降级语义） ─────────────

export type GamescriptIssue =
  | 'goal_unknown'
  | 'vocab_missing'
  | 'member_unresolved'
  | 'action_unresolved'
  | 'relation_invalid';

export interface ParsedGamescriptAction {
  action: GamescriptActionJson;
  /** 归一后的关系（缺省 = 'seq'；非法 join 读取态按 'seq' 降级并标 relation_invalid）。 */
  join: GamescriptActionJoin;
  /** skill 的可读名（skillNameById 命中时；item=白名单名；switch_in=null）。 */
  label: string | null;
  unresolved: boolean;
}

/** 读取态的一条做法（v1.3 结构化并列做法 / 旧版 alts 文本兼容）。 */
export interface ParsedGamescriptRoute {
  /** 做法说明文字（可空）。 */
  label: string | null;
  /** 来源 = 旧 v1.2 alts 自由文本（只读兼容，无结构化动作）。 */
  legacyText: boolean;
  member: GamescriptMemberJson | null;
  memberResolved: boolean | null;
  actions: ParsedGamescriptAction[];
  note: string | null;
  issues: GamescriptIssue[];
}

export interface ParsedGamescriptStep {
  index: number;
  goal: string;
  /**
   * 词表规范 id（**消费端归一口径**）：`goal` 命中词表 id **或中文名**时为该 id；
   * null = goal_unknown（自由文本/空名：无谓词可判，但**不丢步**）。
   *
   * 2026-12-13 修正：编辑器存的是词表**中文名**（`newGamescriptStep(goals[0].name)`，
   * 用户也从 datalist 选中文名），旧读取态只认 id ⇒ 编辑器生成的步全部误标
   * goal_unknown，且引擎消费需要的规范 id 直接丢失（ADR-466 词表/谓词按 id 索引）。
   */
  goalId: string | null;
  /** 词表命中的中文名；未知/词表缺失 = null（显示原 id，契约为唯一降级口径）。 */
  goalName: string | null;
  member: GamescriptMemberJson | null;
  /** 成员解析结果：true=在队内可解析 / false=member_unresolved / null=未提供解析上下文。 */
  memberResolved: boolean | null;
  actions: ParsedGamescriptAction[];
  /** v1.3 主做法与并列做法的关系（缺省 'or'）。 */
  routeRelation: GamescriptRouteRelation;
  /** 并列做法（含旧版 alts 文本，按原顺序；主做法不在此列，见 step.member/actions/note）。 */
  routes: ParsedGamescriptRoute[];
  /** 旧 v1.2 alts 原文（兼容消费方；同 routes 中的 legacyText 条目）。 */
  alts: string[];
  note: string | null;
  issues: GamescriptIssue[];
}

export type GamescriptParseStatus = 'missing' | 'invalid_structure' | 'ok';

export interface ParsedGamescript {
  status: GamescriptParseStatus;
  /** 原样透传值（结构非法时也保留，供「显示原始数据」类调试；正常渲染只读 steps）。 */
  raw: TeamGamescriptJson | null;
  vocabVersion: string | null;
  steps: ParsedGamescriptStep[];
}

export interface GamescriptResolveContext {
  /** goal 词表（loadGoalVocab 结果；version=null ⇒ 全部 goal 标 vocab_missing）。 */
  vocab: GoalVocab | null;
  /** 成员身份是否可解析到当前队伍（编辑器回显/广场详情传队内六槽身份集）。 */
  isMemberKnown?: (member: GamescriptMemberJson) => boolean;
  /** 协议 id → 技能名（图鉴技能目录；命中填 label，未命中标 action_unresolved）。 */
  skillNameById?: Map<number, string>;
}

function parseMemberField(
  raw: unknown,
  ctx: GamescriptResolveContext | undefined,
  issues: GamescriptIssue[],
): { member: GamescriptMemberJson | null; memberResolved: boolean | null } {
  if (raw === null || raw === undefined) return { member: null, memberResolved: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { member: null, memberResolved: null };
  const m = raw as Record<string, unknown>;
  if (typeof m.family_id !== 'number' || !Number.isInteger(m.family_id) || m.family_id <= 0)
    return { member: null, memberResolved: null };
  const member: GamescriptMemberJson = {
    family_id: m.family_id,
    ...(typeof m.form_id === 'number' ? { form_id: m.form_id } : {}),
  };
  if (!ctx?.isMemberKnown) return { member, memberResolved: null };
  const memberResolved = ctx.isMemberKnown(member);
  if (!memberResolved) issues.push('member_unresolved');
  return { member, memberResolved };
}

function parseActionList(
  raw: unknown,
  ctx: GamescriptResolveContext | undefined,
  issues: GamescriptIssue[],
): ParsedGamescriptAction[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((a) => {
    if (typeof a !== 'object' || a === null) return [];
    const act = a as Record<string, unknown>;
    const type = act.type;
    let label: string | null = null;
    let unresolved = false;
    if (type === 'skill') {
      if (isLegalSkillRef(act.ref)) {
        label = ctx?.skillNameById?.get(act.ref) ?? null;
        unresolved = ctx?.skillNameById != null && label === null;
      } else {
        unresolved = true;
      }
      if (unresolved) issues.push('action_unresolved');
    } else if (type === 'item') {
      // 自由输入道具名照常显示（label=名称本身）；不在常用清单 = 消费端可能无法
      // 执行 ⇒ 降级标注（不丢、不拦——2026-12-12 自由输入裁定，L1-019）。
      if (typeof act.ref === 'string' && act.ref !== '') {
        label = act.ref;
        unresolved = !GAMESCRIPT_SUGGESTED_ITEMS.includes(act.ref);
      } else {
        unresolved = true;
      }
      if (unresolved) issues.push('action_unresolved');
    } else if (type !== 'switch_in') {
      unresolved = true;
      issues.push('action_unresolved');
    }
    let join: GamescriptActionJoin = 'seq';
    if (act.join !== undefined && act.join !== null) {
      if (act.join === 'seq' || act.join === 'or' || act.join === 'all') join = act.join;
      else if (!issues.includes('relation_invalid')) issues.push('relation_invalid');
    }
    const actionOut: GamescriptActionJson = { type, ref: act.ref } as GamescriptActionJson;
    if (join !== 'seq') actionOut.join = join;
    return [{ action: actionOut, join, label, unresolved }];
  });
}

/**
 * 容忍解析（渲染/消费门）。任何输入都不抛错：
 * - 缺字段/null → status='missing'（消费方渲染「无剧本区」）；
 * - 结构非法（schema 错 / steps 非数组 / 步不是对象）→ status='invalid_structure'（不渲染剧本区，
 *   契约 §3 读取态：整份标 invalid_structure）；
 * - 合法 → 逐步降级标记（goal_unknown / vocab_missing / member_unresolved / action_unresolved /
 *   relation_invalid），**不丢步、不伪造**（ADR-464 D10 / L1-019）。
 */
export function parseTeamGamescript(
  raw: TeamGamescriptJson | null | undefined,
  ctx?: GamescriptResolveContext,
): ParsedGamescript {
  if (raw === null || raw === undefined) {
    return { status: 'missing', raw: null, vocabVersion: ctx?.vocab?.version ?? null, steps: [] };
  }
  const vocab = ctx?.vocab ?? null;
  const vocabMissing = !vocab || vocab.version === null;
  const goalNameById = new Map((vocab?.goals ?? []).map((g) => [g.id, g.name]));
  const goalIdByName = new Map((vocab?.goals ?? []).map((g) => [g.name, g.id]));
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { status: 'invalid_structure', raw, vocabVersion: vocab?.version ?? null, steps: [] };
  }
  const o = raw as Record<string, unknown>;
  if (o.schema !== GAMESCRIPT_SCHEMA || !Array.isArray(o.steps)) {
    return { status: 'invalid_structure', raw, vocabVersion: vocab?.version ?? null, steps: [] };
  }
  // 单步畸形：契约读取态口径 = 整份 invalid_structure（不渲染），不猜不救。
  // 必须先整体校验——旧实现把 steps.length=0 写在 forEach 回调里，后续合法步会继续 push 成 ok，
  // 导致畸形步被静默丢弃且状态误报（2026-12-14 独立复核 E1）。
  if (o.steps.some((s) => typeof s !== 'object' || s === null || Array.isArray(s))) {
    return { status: 'invalid_structure', raw, vocabVersion: vocab?.version ?? null, steps: [] };
  }
  const steps: ParsedGamescriptStep[] = [];
  (o.steps as Array<Record<string, unknown>>).forEach((st, index) => {
    const issues: GamescriptIssue[] = [];
    const goal = typeof st.goal === 'string' ? st.goal : '';
    // 读门归一：goal 允许存 id 或词表中文名（v1.1 自由输入；编辑器存中文名）→ 统一得规范 id。
    const goalTrimmed = goal.trim();
    const goalId = vocabMissing || goalTrimmed === ''
      ? null
      : goalNameById.has(goalTrimmed)
        ? goalTrimmed
        : goalIdByName.get(goalTrimmed) ?? null;
    if (vocabMissing) {
      issues.push('vocab_missing');
    } else if (goalId == null) {
      issues.push('goal_unknown');
    }
    const goalName = goalId != null ? goalNameById.get(goalId) ?? null : null;
    const { member, memberResolved } = parseMemberField(st.member, ctx, issues);
    const actions = parseActionList(st.actions, ctx, issues);
    let routeRelation: GamescriptRouteRelation = 'or';
    if (st.routeRelation !== undefined && st.routeRelation !== null) {
      if (st.routeRelation === 'all' || st.routeRelation === 'or') routeRelation = st.routeRelation;
      else if (!issues.includes('relation_invalid')) issues.push('relation_invalid');
    }
    const routes: ParsedGamescriptRoute[] = [];
    if (Array.isArray(st.routes)) {
      for (const r of st.routes) {
        if (typeof r !== 'object' || r === null || Array.isArray(r)) continue;
        const rt = r as Record<string, unknown>;
        const rIssues: GamescriptIssue[] = [];
        const rMember = parseMemberField(rt.member, ctx, rIssues);
        const rActions = parseActionList(rt.actions, ctx, rIssues);
        for (const issue of rIssues) {
          if (!issues.includes(issue)) issues.push(issue);
        }
        routes.push({
          label: typeof rt.label === 'string' && rt.label.trim() !== '' ? rt.label : null,
          legacyText: false,
          member: rMember.member,
          memberResolved: rMember.memberResolved,
          actions: rActions,
          note: typeof rt.note === 'string' ? rt.note : null,
          issues: rIssues,
        });
      }
    }
    // 旧 v1.2 自由文本并列：兼容读取为纯文本做法（legacyText=true），不丢不猜。
    const alts: string[] = Array.isArray(st.alts)
      ? (st.alts as unknown[]).filter((a): a is string => typeof a === 'string' && a.trim() !== '')
      : [];
    for (const a of alts) {
      routes.push({
        label: a,
        legacyText: true,
        member: null,
        memberResolved: null,
        actions: [],
        note: null,
        issues: [],
      });
    }
    const note = typeof st.note === 'string' ? st.note : null;
    steps.push({
      index,
      goal,
      goalId,
      goalName,
      member,
      memberResolved,
      actions,
      routeRelation,
      routes,
      alts,
      note,
      issues,
    });
  });
  return {
    status: steps.length > 0 ? 'ok' : 'invalid_structure',
    raw,
    vocabVersion: vocab?.version ?? null,
    steps,
  };
}
