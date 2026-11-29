/**
 * lineupTables.generated.ts — 阵容码协议枚举表（DRY 生成物，**禁止手改**）。
 *
 * 生成器：`tools/gen_lineup_tables.py`（调用 `core/lineup-code` 的 `dump_tables`，ADR-064 D3/D5）
 * 单一真相源：`core/lineup-code/src/tables.rs`（schemaVersion 1）
 * 改表流程：改 Rust 表 → `python tools/gen_lineup_tables.py` → 提交生成物；
 * 陈旧校验：`python tools/check_lineup_tables_fresh.py`（`--check`，接入 checkpoint）。
 *
 * 为何是构建期生成而非 WASM 运行期查询：`NatureStatSelector` 等**渲染路径**需同步表查询，
 * 无法 await（ADR-064 D3）；编解码协议逻辑本身一律走 WASM（`core/lineupCodeCore.ts` 门面）。
 * 值形态与导出名沿用 `lineupCodeCore.ts` 原有同名常量，消费方 import 路径不变。
 */

/** 游戏性格 ID → 中文名（30 项） */
export const NATURE_ID_TO_NAME: Record<number, string> = {
  1: '大胆',
  2: '固执',
  3: '调皮',
  4: '勇敢',
  5: '逞强',
  6: '稳重',
  7: '天真',
  8: '懒散',
  9: '悠闲',
  10: '坦率',
  11: '聪明',
  12: '专注',
  13: '偏执',
  14: '冷静',
  15: '理性',
  16: '警惕',
  17: '温顺',
  18: '害羞',
  19: '慎重',
  20: '焦虑',
  21: '胆小',
  22: '急躁',
  23: '开朗',
  24: '莽撞',
  25: '热情',
  26: '沉默',
  27: '忧郁',
  28: '平和',
  29: '粗心',
  30: '踏实',
};

/** 游戏性格 ID → [增加属性, 减少属性]（英文 stat key） */
export const NATURE_ID_TO_MODIFIER: Record<number, [string, string]> = {
  1: ['attack', 'defense'],
  2: ['attack', 'magicAttack'],
  3: ['attack', 'magicDefense'],
  4: ['attack', 'speed'],
  5: ['attack', 'hp'],
  6: ['defense', 'attack'],
  7: ['defense', 'magicAttack'],
  8: ['defense', 'magicDefense'],
  9: ['defense', 'speed'],
  10: ['defense', 'hp'],
  11: ['magicAttack', 'attack'],
  12: ['magicAttack', 'defense'],
  13: ['magicAttack', 'magicDefense'],
  14: ['magicAttack', 'speed'],
  15: ['magicAttack', 'hp'],
  16: ['magicDefense', 'attack'],
  17: ['magicDefense', 'defense'],
  18: ['magicDefense', 'magicAttack'],
  19: ['magicDefense', 'speed'],
  20: ['magicDefense', 'hp'],
  21: ['speed', 'attack'],
  22: ['speed', 'defense'],
  23: ['speed', 'magicAttack'],
  24: ['speed', 'magicDefense'],
  25: ['speed', 'hp'],
  26: ['hp', 'attack'],
  27: ['hp', 'defense'],
  28: ['hp', 'magicAttack'],
  29: ['hp', 'magicDefense'],
  30: ['hp', 'speed'],
};

/** 性格中文名 → 游戏性格 ID（反表；由单一数据源派生） */
export const NATURE_NAME_TO_ID: Record<string, number> = {
  '专注': 12,
  '偏执': 13,
  '冷静': 14,
  '勇敢': 4,
  '固执': 2,
  '坦率': 10,
  '大胆': 1,
  '天真': 7,
  '害羞': 18,
  '平和': 28,
  '开朗': 23,
  '忧郁': 27,
  '急躁': 22,
  '悠闲': 9,
  '慎重': 19,
  '懒散': 8,
  '沉默': 26,
  '温顺': 17,
  '热情': 25,
  '焦虑': 20,
  '理性': 15,
  '稳重': 6,
  '粗心': 29,
  '聪明': 11,
  '胆小': 21,
  '莽撞': 24,
  '警惕': 16,
  '调皮': 3,
  '踏实': 30,
  '逞强': 5,
};

/** 血脉 ID → 中文血脉名（CORR-LINEUP-001：属性中文名 + 「系血脉」） */
export const BLOOD_ID_TO_BLOODLINE_NAME: Record<number, string> = {
  1: '普通系血脉',
  2: '草系血脉',
  3: '火系血脉',
  4: '水系血脉',
  5: '光系血脉',
  6: '地系血脉',
  7: '冰系血脉',
  8: '龙系血脉',
  9: '电系血脉',
  10: '毒系血脉',
  11: '虫系血脉',
  12: '武系血脉',
  13: '翼系血脉',
  14: '萌系血脉',
  15: '幽系血脉',
  16: '恶系血脉',
  17: '机械系血脉',
  18: '幻系血脉',
  19: '首领血脉',
  20: '巨兽血脉',
  21: '黑魔法血脉',
  22: '异核血脉',
  23: '污染血脉',
  24: '奇异血脉',
};

/** 血脉 ID → 本地血脉标识（`leader` / `type:<属性>`；Web 队伍槽位形态） */
export const BLOOD_ID_TO_IDENTIFIER: Record<number, string> = {
  1: 'type:normal',
  2: 'type:grass',
  3: 'type:fire',
  4: 'type:water',
  5: 'type:light',
  6: 'type:ground',
  7: 'type:ice',
  8: 'type:dragon',
  9: 'type:electric',
  10: 'type:poison',
  11: 'type:bug',
  12: 'type:fighting',
  13: 'type:flying',
  14: 'type:cute',
  15: 'type:ghost',
  16: 'type:dark',
  17: 'type:machine',
  18: 'type:phantom',
  19: 'leader',
  20: 'type:giant',
  21: 'type:black_magic',
  22: 'type:alien_core',
  23: 'type:polluted',
  24: 'type:strange',
};

/** 非 PERCENT 属性（posAttr / negAttr 段，1-6）→ stat key */
export const NON_PERCENT_ATTR_TO_STAT: Record<number, string> = {
  1: 'hp',
  2: 'attack',
  3: 'magicAttack',
  4: 'defense',
  5: 'magicDefense',
  6: 'speed',
};

/** stat key → 非 PERCENT 属性类型（posAttr / negAttr 段编码用） */
export const STAT_TO_NON_PERCENT_ATTR: Record<string, number> = {
  'attack': 2,
  'defense': 4,
  'hp': 1,
  'magicAttack': 3,
  'magicDefense': 5,
  'speed': 6,
};

/**
 * PERCENT 属性（natureData 段 / IV 加点，79-84）→ stat key。
 *
 * **仅用于 natureData 段解码**：与 posAttr / negAttr 段（非 PERCENT 1-6）是两个编码空间，
 * 用 1-6 表解 79-84 会全部 miss → 个体配置静默丢失（2026-09-21 修复）。
 */
export const PERCENT_ATTR_TO_STAT: Record<number, string> = {
  79: 'hp',
  80: 'attack',
  81: 'magicAttack',
  82: 'defense',
  83: 'magicDefense',
  84: 'speed',
};

/** stat key → PERCENT 属性类型（natureData 段 IV 编码用） */
export const STAT_TO_PERCENT_ATTR: Record<string, number> = {
  'attack': 80,
  'defense': 82,
  'hp': 79,
  'magicAttack': 81,
  'magicDefense': 83,
  'speed': 84,
};

/** 共鸣魔法本地枚举名 → 道具 itemId（即阵容码 magicId 段引用值） */
export const MAGIC_NAME_TO_ID: Record<string, number> = {
  'evolutionPower': 104007,
  'photosynthesisHeal': 104001,
  'willpowerEnhance': 104002,
};

/** 共鸣魔法道具 itemId → 本地枚举名 */
export const MAGIC_ID_TO_NAME: Record<number, string> = {
  104001: 'photosynthesisHeal',
  104002: 'willpowerEnhance',
  104007: 'evolutionPower',
};

/** 本地属性英文枚举名 → 游戏 unit_type（导出随机槽位编码用） */
export const ELEMENT_TO_GAME_UNIT_TYPE: Record<string, number> = {
  'bug': 13,
  'cute': 16,
  'dark': 18,
  'dragon': 10,
  'electric': 11,
  'fighting': 14,
  'fire': 4,
  'flying': 15,
  'ghost': 17,
  'grass': 3,
  'ground': 8,
  'ice': 9,
  'light': 6,
  'machine': 19,
  'normal': 2,
  'phantom': 20,
  'poison': 12,
  'water': 5,
};

/** 随机精灵 baseConfId 基准（实际值 = 10000 + 游戏 unit_type）。 */
export const RANDOM_PET_BASE = 10000;

/** 随机技能哨兵 game_skill_id（阵容码中随机精灵 4 个技能槽均为该值）。 */
export const RANDOM_SKILL_GAME_ID = 886263092;

/** 随机精灵个体资质哨兵值（阵容码 natureData 段解码为 3380，UI 展示 ???）。 */
export const RANDOM_IV_SENTINEL = 3380;
