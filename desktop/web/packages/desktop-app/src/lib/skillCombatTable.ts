/**
 * 技能战斗表合并（2026-11-14 · 局14 实机取证）。
 *
 * ## 背景
 *
 * 图鉴导出 `skills.json` 只有 613 行，而**当前版本**游戏 `SKILL_CONF` 有 1988 行。
 * 局14（`ledger_1794656762898`，39 回合）我方 1248 个携带槽实测：
 *   - **66 槽（5.3%）图鉴完全没有行**（聚能 / 狂欢开始 / 取念 / 羽化加速 …）⇒
 *     `sanitizeDynamicSkillIds` 直接丢弃 ⇒ **技能面少技**；
 *   - **29 槽（2.3%）名称口径与图鉴不一致**（7070290 官方「过山车」vs 图鉴「相位移动」）⇒
 *     下游按**名字**查图鉴必然 miss ⇒ 该槽 `power=0 / type=''` ⇒ **这一槽没有伤害预估**；
 *   - 名称只能靠 alias 兜底（研发代号「水1」上屏）。
 * 两类合计 7.6% 的携带槽失去战斗元数据；补齐后为 100%（实测 1248/1248 命中）。
 *
 * 本模块把游戏自己的战斗表（`skills_game_conf.json`，由
 * `tools/build_skills_game_conf.py` 从 pak `SKILL_CONF.json` 生成）合并进协议侧
 * `skillById`：**缺行的补全；已有行的威力/属性/能耗/先手以游戏当前配置为准**
 * （图鉴导出可能落后一个版本，例：7070290 图鉴「相位移动」实为「过山车」）。
 * 名称不在此覆盖——显示名仍走 `PROTOCOL_BUILTIN_SKILL_NAMES`（官方名基线 + 占位过滤）。
 *
 * ✅ 符合 L1-016（单一真相源 = 游戏配置）、L1-019（缺行显式统计，不猜）
 */
import type { GameSkillConfData } from '@web/data/seedDataSource';

/** 协议侧技能元数据（`protocolTruthFeed.skillById` 的 value 形状）。 */
export interface SkillCombatMeta {
  name: string;
  type: string;
  power: number;
  energyCost: number;
  /** 先手（图鉴量纲；`null` = 未知，不参与合并，见文件头） */
  priority: number | null;
  /** 物理 / 魔法 / 状态 / 防御（引擎快照 `category` 直接消费；缺省按状态处理）。 */
  category?: string;
  description?: string;
}

export interface MergeStats {
  /** 图鉴无行、由游戏表补全的条数。 */
  filled: number;
  /** 图鉴有行但威力/属性/能耗/先手与游戏表不一致、已按游戏表校正的条数。 */
  overridden: number;
  /** 游戏表总条数（诊断用）。 */
  total: number;
}

/**
 * 把游戏战斗表合并进 `target`（原地）。返回统计，供启动日志留痕。
 *
 * 规则：
 * - 目标缺行 → 直接补（name 取游戏表，占位过滤在下游统一做）；
 * - 目标有行 → 覆盖 `type/power/energyCost`；`name/description/**priority**` 保留原值
 *   （名称有官方别名链与占位过滤，不能在这里被研发代号顶掉；`skill_priority` 与图鉴
 *   `priority` **不是同一量纲**（配置 5/6/10 vs 图鉴 0/1/-1，实测近似 +5 偏移），
 *   直接覆盖会破坏 P4「迅捷/先手」观测门控 ⇒ priority 不参与合并）。
 */
export function mergeGameSkillConf(
  target: Map<number, SkillCombatMeta>,
  conf: GameSkillConfData | null | undefined,
): MergeStats {
  const stats: MergeStats = { filled: 0, overridden: 0, total: 0 };
  const rows = conf?.skills;
  if (!rows || typeof rows !== 'object') return stats;
  for (const [idStr, row] of Object.entries(rows)) {
    const id = Number(idStr);
    if (!Number.isFinite(id) || id <= 0 || !row) continue;
    stats.total += 1;
    const power = typeof row.power === 'number' && Number.isFinite(row.power) ? row.power : 0;
    const type = typeof row.type === 'string' ? row.type : '';
    const energyCost =
      typeof row.energyCost === 'number' && Number.isFinite(row.energyCost) ? row.energyCost : 0;
    const prev = target.get(id);
    const category = typeof row.category === 'string' ? row.category : '';
    if (!prev) {
      target.set(id, {
        name: typeof row.name === 'string' ? row.name : '',
        type,
        power,
        energyCost,
        // priority 不取游戏表（量纲不同，见文件头）
        priority: 0,
        category,
        description: typeof row.desc === 'string' ? row.desc : '',
      });
      stats.filled += 1;
      continue;
    }
    const changed =
      prev.power !== power
      || (type !== '' && prev.type !== type)
      || prev.energyCost !== energyCost
      || (category !== '' && prev.category !== category);
    if (!changed) continue;
    target.set(id, {
      ...prev,
      type: type !== '' ? type : prev.type,
      power,
      energyCost,
      category: category !== '' ? category : prev.category,
    });
    stats.overridden += 1;
  }
  return stats;
}
