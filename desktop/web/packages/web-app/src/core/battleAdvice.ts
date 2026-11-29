/**
 * AI 军师建议纯逻辑（对齐 Flutter BattleAssistantService / LocalAiBattlePage AI 建议 · 共享模块）
 *
 * 供 AI 对战 / 战斗助手对局 / 左右互搏复用。2026-09-02（P1-15）：军师建议改走
 * **会话态搜索**（battleCore.searchBestActionOnSession），直接在 battleStart
 * 建立的当前会话状态上做 MCTS（保留运行时能量/HP/状态全量，非快照重播种），
 * 故原 buildAdviceSnap（快照 → SnapBattle 重播种）已删除：
 * - generateAdvice：MCTS 返回动作 → 建议文案引用（pet_index 以引擎队伍
 *   原顺序 sides[i].pets 下标为索引）
 * - localFallbackAdvice：MCTS 失败时的本地启发式兜底（保证建议始终可用）
 *
 * 2026-09-10（会话BE）：建议文案键化——返回 I18nText {key,params}，消费点 t() 渲染，
 * 模块保持纯逻辑层（不依赖 i18n 运行时）。⚠ LocalAiBattlePage 备选去重依赖
 * 渲染文本内嵌精灵/技能名（recommendation.includes(name)），各键的 {{name}}
 * 参数必须保留在渲染结果中，改键时勿移除。
 *
 * ✅ 符合 L1-001（纯逻辑层）、L1-018（不向引擎传规则结果值）、L2-011（防复制粘贴）
 */
import type { BattlePetView } from '../wasm/battleCore';

/** i18n 文案引用（消费点 t(key, params) 渲染） */
export interface I18nText {
  key: string;
  params?: Record<string, unknown>;
}

/** MCTS 返回动作 → 建议文案引用 */
export function generateAdvice(
  best: Record<string, unknown>,
  sidePets: BattlePetView[],
  currentPet: BattlePetView | null,
): I18nText {
  if (best.type === 'switch_pet' && typeof best.pet_index === 'number') {
    const target = sidePets[best.pet_index];
    return target
      ? { key: 'ai_advice_switch_pet', params: { name: target.name } }
      : { key: 'ai_advice_switch_pet_missing' };
  }
  if (best.type === 'resonance_only') {
    return { key: 'ai_advice_resonance_only' };
  }
  if (typeof best.skill_index === 'number' && currentPet) {
    const skill = currentPet.skills[best.skill_index];
    return skill
      ? { key: 'ai_advice_use_skill', params: { name: skill.name } }
      : { key: 'ai_advice_use_skill_missing' };
  }
  return { key: 'ai_advice_engine_default' };
}

/**
 * 本地启发式兜底建议（MCTS 分析失败时降级，保证「AI 建议」始终可用）。
 *
 * ⚠️ E-12 降级兜底口径（显式声明，M2 2-2 · ADR-044 D4）：本函数**不是**等价止损
 * 实现——仅覆盖「①残血（<30%）且存在明显更健康替补 → 换人 ②能量内最高威力技能」
 * 两条件，且仅在 MCTS/军师分析失败（异常/无结果）时生效。【ADR-122 P0，2026-10-15】
 * 军师主路径三规则止损短路已废除（改搜索 + 决策标注），本兜底仍按启发式定位，
 * 禁止按主路径语义消费；兜底语义收敛统一归 M5（随 J-2）。
 */
export function localFallbackAdvice(
  currentPet: BattlePetView | null,
  switchOptions: Array<{ p: BattlePetView; i: number }>,
): I18nText {
  if (!currentPet) return { key: 'ai_advice_no_operable_pet' };
  // 1. 推荐当前出战精灵威力最高且能量充足的技能（无充足能量时推荐最低耗能技能）
  const usable = currentPet.skills.filter((s) => s.energy_cost <= currentPet.energy);
  const bestSkill = usable.length > 0
    ? usable.reduce((a, b) => (b.power > a.power ? b : a))
    : currentPet.skills.reduce((a, b) => (a.energy_cost <= b.energy_cost ? a : b));
  // 2. 当前精灵血量低且存在明显更健康的存活精灵 → 建议换人
  const hpRatio = currentPet.max_hp > 0 ? currentPet.hp / currentPet.max_hp : 1;
  const healthier = switchOptions.find(({ p }) => p.max_hp > 0 && p.hp / p.max_hp > hpRatio + 0.2);
  if (hpRatio < 0.3 && healthier) {
    return { key: 'ai_advice_fallback_switch_low_hp', params: { name: healthier.p.name } };
  }
  if (bestSkill) {
    return bestSkill.power > 0
      ? { key: 'ai_advice_fallback_skill_top', params: { name: bestSkill.name } }
      : { key: 'ai_advice_fallback_skill_charge', params: { name: bestSkill.name } };
  }
  return { key: 'ai_advice_fallback_default' };
}
