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
export const GAMESCRIPT_MAX_NOTE = 200;
/** 序列化体积上限（契约 §1；超出 = 结构级错误）。 */
export const GAMESCRIPT_MAX_BYTES = 4096;

// ── 类型（透传保真：存储层只认形状最宽的 JSON 对象） ────────────────────────

export interface GamescriptMemberJson {
  family_id: number;
  form_id?: number;
}

export type GamescriptActionType = 'skill' | 'item' | 'switch_in';

export interface GamescriptActionJson {
  type: GamescriptActionType;
  /** skill = 协议 id（7xxxxxx，禁 7999xxx/9000xxx 旧空间）；item = 白名单名；switch_in 无 ref。 */
  ref?: number | string;
}

export interface GamescriptStepJson {
  goal: string;
  member: GamescriptMemberJson | null;
  actions: GamescriptActionJson[];
  /**
   * 并列做法（契约 v1.2，2026-12-13 用户裁定：宏观视角下可互换的选择要**并列**而非
   * 拆成多步/塞进顺序动作——如「狗子或者蓝鸟先上」「舞者/狗子/帕尔都可以站场」）。
   * 自由文本不限定（同 goal 口径）；0..4 条；读取态原样显示为「或者：…」。
   */
  alts?: string[];
  note: string | null;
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
    if (st.member !== null && st.member !== undefined) {
      if (typeof st.member !== 'object') {
        errors.push(`${label}：member 必须为对象或 null`);
      } else {
        const m = st.member as Record<string, unknown>;
        if (typeof m.family_id !== 'number' || !Number.isInteger(m.family_id) || m.family_id <= 0)
          errors.push(`${label}：member.family_id 必须为正整数`);
        if (m.form_id !== undefined && (typeof m.form_id !== 'number' || !Number.isInteger(m.form_id) || m.form_id <= 0))
          errors.push(`${label}：member.form_id 必须为正整数`);
      }
    }
    if (!Array.isArray(st.actions)) {
      errors.push(`${label}：actions 必须为数组`);
    } else {
      if (st.actions.length > GAMESCRIPT_MAX_ACTIONS)
        errors.push(`${label}：动作数不得超过 ${GAMESCRIPT_MAX_ACTIONS}`);
      st.actions.forEach((a, j) => {
        if (typeof a !== 'object' || a === null) {
          errors.push(`${label} 第 ${j + 1} 个动作：不是对象`);
          return;
        }
        const act = a as Record<string, unknown>;
        if (act.type !== 'skill' && act.type !== 'item' && act.type !== 'switch_in') {
          errors.push(`${label} 第 ${j + 1} 个动作：type 必须为 skill/item/switch_in`);
          return;
        }
        if (act.type === 'skill') {
          if (!isLegalSkillRef(act.ref))
            errors.push(`${label} 第 ${j + 1} 个动作：技能 ref 必须为 7xxxxxx 协议 id（禁 7999xxx/9000xxx 旧 id 空间）`);
        } else if (act.type === 'item') {
          // 2026-12-12 用户裁定：道具自由输入（清单降级为提示）；写门只拦空 ref。
          if (typeof act.ref !== 'string' || act.ref.trim() === '')
            errors.push(`${label} 第 ${j + 1} 个动作：道具名不能为空`);
        }
      });
    }
    if (st.note !== null && st.note !== undefined && (typeof st.note !== 'string' || st.note.length > GAMESCRIPT_MAX_NOTE))
      errors.push(`${label}：备注不得超过 ${GAMESCRIPT_MAX_NOTE} 字`);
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
  | 'action_unresolved';

export interface ParsedGamescriptAction {
  action: GamescriptActionJson;
  /** skill 的可读名（skillNameById 命中时；item=白名单名；switch_in=null）。 */
  label: string | null;
  unresolved: boolean;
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

/**
 * 容忍解析（渲染/消费门）。任何输入都不抛错：
 * - 缺字段/null → status='missing'（消费方渲染「无剧本区」）；
 * - 结构非法（schema 错 / steps 非数组 / 步不是对象）→ status='invalid_structure'（不渲染剧本区，
 *   契约 §3 读取态：整份标 invalid_structure）；
 * - 合法 → 逐步降级标记（goal_unknown / vocab_missing / member_unresolved / action_unresolved），
 *   **不丢步、不伪造**（ADR-464 D10 / L1-019）。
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
  const steps: ParsedGamescriptStep[] = [];
  o.steps.forEach((s, index) => {
    if (typeof s !== 'object' || s === null) {
      // 单步畸形：契约读取态口径 = 整份 invalid_structure（不渲染），不猜不救。
      steps.length = 0;
      return;
    }
    const st = s as Record<string, unknown>;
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
    let member: GamescriptMemberJson | null = null;
    let memberResolved: boolean | null = null;
    if (st.member !== null && st.member !== undefined) {
      if (typeof st.member === 'object' && !Array.isArray(st.member)) {
        const m = st.member as Record<string, unknown>;
        if (typeof m.family_id === 'number' && Number.isInteger(m.family_id) && m.family_id > 0) {
          member = { family_id: m.family_id, ...(typeof m.form_id === 'number' ? { form_id: m.form_id } : {}) };
          if (ctx?.isMemberKnown) {
            memberResolved = ctx.isMemberKnown(member);
            if (!memberResolved) issues.push('member_unresolved');
          }
        }
      }
    }
    const actions: ParsedGamescriptAction[] = Array.isArray(st.actions)
      ? st.actions.flatMap((a) => {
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
          return [{ action: { type, ref: act.ref } as GamescriptActionJson, label, unresolved }];
        })
      : [];
    const note = typeof st.note === 'string' ? st.note : null;
    steps.push({ index, goal, goalId, goalName, member, memberResolved, actions, note, issues });
  });
  return {
    status: steps.length > 0 ? 'ok' : 'invalid_structure',
    raw,
    vocabVersion: vocab?.version ?? null,
    steps,
  };
}
