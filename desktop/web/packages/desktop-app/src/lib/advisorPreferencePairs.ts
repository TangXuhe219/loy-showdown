/**
 * ADR-460 D6：军师偏好对（观测，非训练）——行组装纯逻辑。
 *
 * 当前实际实现效果：
 * - **行 schema**（snake_case，issue #156 契约）：
 *   `{ts, session, seq, turn, fp, mode, engine_pick, llm_pick, user_actual,
 *     agree_engine, agree_llm, sufficiency}`。
 * - `engine_pick` = 该决策点引擎建议首选（运行期优先 `advice.bestActionId`，其次
 *   `actionIds[bestAction]` 映射；两者都没有才回落 `bestAction` **展示名**）。
 * - `agree_engine` **仅在 engine_pick 为 action_id 词法时判定**；展示名回退时记 `null`
 *   （未知）而不是 `false`——跨词法比较会产出「看起来正确」的失真结论。
 *   L1-019 三要素登记：①近似来源 = 展示名回退跨词法比较；②收敛路径 = 引擎 `bestActionId`
 *   恒可得后删除展示名回退（删回退即移除本近似）；③下游 = 偏好对观测统计（不进训练/
 *   胜负/建议计算）。
 * - `llm_pick` = 该点 ran 的深度意见经既有 wasm `deep_decision_validate` 得到的
 *   `record.llm_pick`（回落 / 解析失败为 null；无深度意见也为 null）。
 * - `user_actual` = **下一回合收束**的 my 侧动作（协议真值链，结构化字段）→ 用该决策点
 *   建议携带的 `actionIds`（展示名 → action_id）反查。只认技能 / 换人两类；反查歧义
 *   （明暗分支多变体 / 名称重复）或未命中 ⇒ 返回 null（调用方整行丢弃，不猜，L1-019）。
 * - `agree_*` = 基础 action_id 等值（去掉 `+resonance` 后缀后比较）。协议收束行不携带
 *   共鸣使用语义，故比较口径只覆盖基础动作；这是**已登记的近似**（L1-019），不用于
 *   训练标签，只作观测统计。
 * - 偏好对是对局内本地观测数据，不参与胜负 / 建议计算。
 *
 * ✅ 符合 L1-003（纯逻辑、无 UI/IO）、L1-019（近似显式登记）、L2-004（可脱离平台单测）
 */

import type { AdvisorMode } from '@web/core/advisorMode';

/** 协议收束里的 my 侧动作行（`RoundCloseInfo.my` 的结构化投影）。 */
export interface PreferencePairActionRow {
  /** `skill` / `switch` / 其他（trait / magic / faint / buff 不参与动作反查）。 */
  kind: string;
  skillName: string | null;
  switchToName: string | null;
}

/** `preference_pairs.jsonl` 单行（Rust `append_preference_pair` 校验同一契约）。 */
export interface PreferencePairRow {
  ts: number;
  session: string;
  seq: number;
  turn: number | null;
  /** 决策点身份层指纹（issue #187 后层义 = 身份层；离线按全指纹对齐决策样本用 `state_fp`）。 */
  fp: string | null;
  /**
   * 全状态指纹（修订层参考值；issue #187 双键）。Rust 校验器只查必填键、不拒额外键 ⇒
   * 本键直接落盘无需动 Rust 契约；旧行无此键 = 旧层义（当时 fp 即全指纹）。
   */
  state_fp?: string | null;
  mode: AdvisorMode;
  engine_pick: string;
  llm_pick: string | null;
  user_actual: string;
  /** `null` = engine_pick 为展示名回退，无法与 action_id 词法比较（未知，不猜）。 */
  agree_engine: boolean | null;
  agree_llm: boolean | null;
  sufficiency: string | null;
}

export interface PreferencePairInput {
  ts: number;
  session: string;
  seq: number;
  turn: number | null;
  fp: string | null;
  /** 全状态指纹（修订层参考；issue #187 双键的 state_fp 侧）。 */
  stateFp: string | null;
  mode: AdvisorMode;
  enginePick: string | null;
  /** `enginePick` 是否 action_id 词法；false ⇒ `agree_engine=null`。 */
  enginePickIsActionId: boolean;
  llmPick: string | null;
  sufficiency: string | null;
  actionIds: Record<string, string>;
}

/** 比较口径：去掉 `+resonance` 后缀（协议收束不带共鸣语义，见文件头）。 */
export function baseActionId(id: string): string {
  return id.replace(/\+resonance$/, '');
}

/** 两条动作 id 是否一致；`pick` 为 null（无意见）⇒ null（不判 agree）。 */
export function actionIdsAgree(userActual: string, pick: string | null): boolean | null {
  if (!pick) return null;
  return baseActionId(userActual) === baseActionId(pick);
}

/** 技能名归一：去「应对！」前缀、「（X系）」后缀与空白（协议展示名差异）。 */
function normalizeSkillName(name: string): string {
  return name.replace(/\s+/g, '').replace(/^应对！/, '').replace(/（[^（）]*系）$/, '');
}

/** 建议展示名去掉共鸣 / 明暗后缀，取基础技能名（只用于匹配，不用于比较）。 */
function stripDisplayVariant(label: string): string {
  return label.replace(/＋共鸣$/, '').replace(/（(?:明|暗)）$/, '');
}

function resolveSkillPick(skillName: string, actionIds: Record<string, string>): string | null {
  const exact = actionIds[skillName];
  if (typeof exact === 'string' && exact) return exact;
  // 明 / 暗是动作身份的一部分（action_id 带 :light/:dark）；协议名若显式带分支，
  // 只匹配同分支标签；协议名不带分支而命中明暗两变体 ⇒ 歧义弃置。
  const branch = skillName.match(/（(明|暗)）/)?.[1] ?? null;
  const wanted = normalizeSkillName(stripDisplayVariant(skillName));
  if (!wanted) return null;
  const matches: Array<{ id: string; resonance: boolean }> = [];
  for (const [label, id] of Object.entries(actionIds)) {
    if (typeof id !== 'string' || !id) continue;
    if (branch && !label.includes(`（${branch}）`)) continue;
    if (normalizeSkillName(stripDisplayVariant(label)) !== wanted) continue;
    matches.push({ id, resonance: label.endsWith('＋共鸣') });
  }
  // 协议收束不携带共鸣使用语义：基础动作与「＋共鸣」同时命中时取基础动作（比较时
  // 也会去 +resonance）。两种都只剩同 id 时去重后再判。
  const ids = new Set(matches.map((m) => m.id));
  if (ids.size === 1) return [...ids][0];
  const nonResonance = [...new Set(matches.filter((m) => !m.resonance).map((m) => m.id))];
  if (nonResonance.length === 1) return nonResonance[0];
  return null;
}

function resolveSwitchPick(switchToName: string, actionIds: Record<string, string>): string | null {
  const direct = actionIds[`换人→${switchToName}`] ?? actionIds[`换上·${switchToName}`];
  if (typeof direct === 'string' && direct) return direct;
  const wanted = switchToName.replace(/\s+/g, '').trim();
  if (!wanted) return null;
  const matches: Array<{ id: string; resonance: boolean }> = [];
  for (const [label, id] of Object.entries(actionIds)) {
    if (typeof id !== 'string' || !id) continue;
    const m = label.match(/^(?:换人→|换上·)(.+)$/);
    if (!m) continue;
    if (stripDisplayVariant(m[1]).replace(/\s+/g, '') !== wanted) continue;
    matches.push({ id, resonance: label.endsWith('＋共鸣') });
  }
  const ids = new Set(matches.map((m) => m.id));
  if (ids.size === 1) return [...ids][0];
  const nonResonance = [...new Set(matches.filter((m) => !m.resonance).map((m) => m.id))];
  return nonResonance.length === 1 ? nonResonance[0] : null;
}

/**
 * 收束 my 侧动作 → action_id。优先级与引擎收束取义一致：同回合有施放取**最后一条技能**，
 * 无技能再取最后一条换人；其余 kind 不参与。解析不出 / 歧义 ⇒ null。
 */
export function resolveUserActual(
  rows: ReadonlyArray<PreferencePairActionRow>,
  actionIds: Record<string, string>,
): string | null {
  const skills = rows.filter((row) => row.kind === 'skill' && row.skillName);
  if (skills.length > 0) {
    const name = skills[skills.length - 1].skillName!;
    return resolveSkillPick(name, actionIds);
  }
  const switches = rows.filter((row) => row.kind === 'switch' && row.switchToName);
  if (switches.length > 0) {
    const name = switches[switches.length - 1].switchToName!;
    return resolveSwitchPick(name, actionIds);
  }
  return null;
}

/**
 * 组装一行；无引擎首选 / `user_actual` 解析不出 ⇒ null（调用方整行丢弃，不留半行）。
 */
export function buildPreferencePairRow(
  input: PreferencePairInput,
  rows: ReadonlyArray<PreferencePairActionRow>,
): PreferencePairRow | null {
  return buildPreferencePairRowFromUserActual(input, resolveUserActual(rows, input.actionIds));
}

/**
 * 已解析出 `user_actual` 的组装口（管线在收束时缓存、点关闭时再落行——等深度意见
 * 真正 ran 后 `llm_pick` 才定稿，避免「先落 null、后 ran」与审计不一致）。
 */
export function buildPreferencePairRowFromUserActual(
  input: PreferencePairInput,
  userActual: string | null,
): PreferencePairRow | null {
  const enginePick = (input.enginePick ?? '').trim();
  if (!enginePick) return null;
  if (!userActual) return null;
  const llmPick = input.llmPick && input.llmPick.trim() ? input.llmPick.trim() : null;
  return {
    ts: input.ts,
    session: input.session,
    seq: input.seq,
    turn: input.turn,
    fp: input.fp,
    ...(input.stateFp != null ? { state_fp: input.stateFp } : {}),
    mode: input.mode,
    engine_pick: enginePick,
    llm_pick: llmPick,
    user_actual: userActual,
    // 展示名回退不能与 action_id 词法比较 ⇒ 记 null（未知），禁止伪造 false。
    agree_engine: input.enginePickIsActionId
      ? actionIdsAgree(userActual, enginePick) === true
      : null,
    agree_llm: actionIdsAgree(userActual, llmPick),
    sufficiency: input.sufficiency,
  };
}
