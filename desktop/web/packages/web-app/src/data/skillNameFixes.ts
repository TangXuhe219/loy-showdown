/**
 * 技能名权威修正（2026-11-20 · 用户第 N 次报「振翅显示成虫蛊」）。
 *
 * 背景：`skills.json`（图鉴导出）与当前版本游戏 `SKILL_CONF.json` 存在 **id 错位**：
 * 同一批 id 在图鉴里还是旧技能名，游戏内已是另一个技能。例：
 *   7130330 图鉴「虫蛊」/ 游戏「振翅」（真虫蛊 = 7130280）
 *   7070290 图鉴「相位移动」/ 游戏「过山车」（真相位移动 = 7070270）
 *   7120270 图鉴「腐化」/ 游戏「溶解」
 *   7200001 图鉴「大爆炸」/ 游戏「水刃」
 *
 * 为什么在客户端兜底：技能名被**阵容码、协议面板、队伍编辑、搜索**多路消费，
 * 任何一路直接读旧 data pack 的 `skills.json` 都会把旧名上屏；等 data pack 重发
 * 无法解释「十个版本还在犯」。此表是**当前版本已知错位**的最小修正集，
 * 权威源仍是 `assets/seed_data/skills_game_conf.json`（由 pak SKILL_CONF 生成）。
 *
 * 纪律：
 * - 只列**已确认错位**的 id（不是把所有图鉴名都换成游戏名；7999xxx 研发代号段不在此表）；
 * - 新增条目必须有 `skills_game_conf.json` 与图鉴双证据，禁止凭印象；
 * - Android 同表：`SkillNameFixes.kt`（L1-012 同名同义）。
 */
export const SKILL_NAME_FIXES: Record<number, string> = {
  7070250: '减压阀',
  7070280: '微型斥候',
  7070290: '过山车',
  7120270: '溶解',
  7130330: '振翅',
  7190280: '超维投射',
  7200001: '水刃',
};

/** id 命中修正表则返回权威名，否则保留调用方原名（不猜、不兜底成空）。 */
export function canonicalSkillName(id: number | null | undefined, fallback: string): string {
  if (id == null) return fallback;
  return SKILL_NAME_FIXES[id] ?? fallback;
}
