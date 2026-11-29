/**
 * 敌方先验技能面判定（ADR-362）——纯函数，可单测。
 *
 * 背景（局22 实机「使用率最高的技能一次都没呈现」）：
 * 敌方槽常由 0x3bc/0x1316 只带**名字**播种（大师以下无技能面），而
 * `enforceProtocolEnemyRoster` 的「已在场（present）」分支只记账不换 —— 于是该槽
 * 整局没有技能 ⇒ 面板「配置未知」⇒ 无「敌方→我方」伤害预估。
 *
 * 判据：引擎槽的**真实技能**（排除引擎空槽默认动作 撞击/聚能）为空 ⇒ 需要补先验面。
 * 只判「有没有」，不猜带什么（技能来源见 enemyDefaultSkillIds：使用率 top-4 → 威力序）。
 */

/** 引擎空槽默认动作（不是真技能）。 */
const ENGINE_DEFAULT_SKILLS = new Set(['撞击', '聚能', '赋予效果用技能', '文本待补充', '？？？']);

export function needsPriorSkillFace(skillNames: readonly (string | null | undefined)[]): boolean {
  return !skillNames.some((n) => {
    const s = (n ?? '').trim();
    return !!s && !ENGINE_DEFAULT_SKILLS.has(s) && !s.startsWith('效果#');
  });
}
