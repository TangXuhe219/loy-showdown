/**
 * 技能名闸（**单源**，2026-11-14 局12 建立）。
 *
 * 背景（用户反复反馈「还是有撞击」「水1 / S3卯山咪钥B 是什么」）：
 * 技能名有三类**不是玩家可读技能名**的值，却从不同路径流到面板：
 *
 * 1. **引擎空槽默认动作**：`撞击` / `聚能` / `赋予效果用技能` / `文本待补充` / `效果#<id>`
 *    （占位槽 `carried_skills` 的默认值；Rust `skill_board.rs` HIDDEN 表同口径）。
 * 2. **pak 研发占位代号**：`水1` / `水星水1` / `S3流明坎德拉B` / `S3测试用` 等
 *    （`core/protocol-wire/src/skill_names_extra_generated.rs` 实测 25 条 `S*`、3 条 `水N`）。
 * 3. **unresolved 占位**：`？？？`。
 *
 * 判据只认**结构特征**，不改数据、不猜语义（L1-019）；判为占位时调用方应显示
 * 「技能（未收录#id）」或直接留空，绝不当成真技能名上屏。
 */

/** 引擎空槽默认动作 / 内部动作码（不做技能展示）。 */
const ENGINE_PLACEHOLDER_NAMES = new Set([
  '撞击',
  '聚能',
  '赋予效果用技能',
  '文本待补充',
  '？？？',
]);

/** true = 该名字不是玩家可读技能名（占位/默认动作/研发代号）。 */
export function isPlaceholderSkillName(name: string | null | undefined): boolean {
  const n = (name ?? '').trim();
  if (!n) return true;
  if (ENGINE_PLACEHOLDER_NAMES.has(n)) return true;
  if (n.startsWith('效果#')) return true;
  // pak 研发代号：ASCII 字母/数字前缀（S3…, X1…）、水N / 水星水N、含「测试用」。
  // 2026-11-14 修洞：旧正则 `^水(星)?\d+$` 只匹配「水星N」，**漏掉实测存在的「水星水1」**
  // （skill_names_extra_generated.rs：水1/水2/水3/水星水1）；正常名「水泡能量/水系友善/
  // 水翼推进/水翼飞升」不得误伤 ⇒ 只匹配「水(星水)?+数字」整串。Android 守卫测试抓到。
  if (/^[A-Za-z]\d/.test(n)) return true;
  if (/^水(星水)?\d+$/.test(n)) return true;
  if (/测试用/.test(n)) return true;
  return false;
}
