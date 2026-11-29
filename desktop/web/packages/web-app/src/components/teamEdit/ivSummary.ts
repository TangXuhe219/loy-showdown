/**
 * 个体值摘要（单一实现，供队友推荐卡与配队分析报告共用）。
 *
 * 内部值 = 用户视角 ×6（0 / 42 / 48 / 54 / 60）；`withValue` 时按用户视角显示
 * （42→7、60→10），否则只列已加点项名称（旧版队友推荐卡口径）。
 */
import type { TFunction } from 'i18next';
import type { IvStat, SlotIvs } from '../../data/teamStore';

/** 六维个体值标签 key（与 IvEditor 共用，hp 双语均为 HP） */
const IV_STAT_KEY: Record<IvStat, string> = {
  hp: 'iv_stat_hp',
  attack: 'iv_stat_attack',
  magicAttack: 'iv_stat_magic_attack',
  defense: 'iv_stat_defense',
  magicDefense: 'iv_stat_magic_defense',
  speed: 'iv_stat_speed',
};

/**
 * 快照 / 契约六维键 → 展示标签（2026-11-24 用户反馈「展开之后个体为什么是英文」）。
 *
 * 阵容快照（`team_snapshot_json`）的 `iv_boosted_stats` / `iv` 写的是**英文契约键**
 * （`attack` / `magic_attack` / `magic_defense` / `speed`…），旧快照还可能是中文键；
 * 直接 join 就会把 `attack speed` 原样印到界面上。展示名唯一来源 = `iv_stat_*` i18n，
 * 广场 / 报告 / 队友推荐同一份（L1-016，禁止各写一张映射表）。
 */
const SNAPSHOT_IV_KEY: Record<string, string> = {
  // 英文契约键（Web / Android / Flutter 快照写侧）
  hp: IV_STAT_KEY.hp,
  attack: IV_STAT_KEY.attack,
  magic_attack: IV_STAT_KEY.magicAttack,
  defense: IV_STAT_KEY.defense,
  magic_defense: IV_STAT_KEY.magicDefense,
  speed: IV_STAT_KEY.speed,
  // 中文键（旧快照 / 人工录入）→ 同样走 i18n，保证英文界面下不出中文
  生命: IV_STAT_KEY.hp,
  物攻: IV_STAT_KEY.attack,
  魔攻: IV_STAT_KEY.magicAttack,
  物防: IV_STAT_KEY.defense,
  魔抗: IV_STAT_KEY.magicDefense,
  魔防: IV_STAT_KEY.magicDefense,
  速度: IV_STAT_KEY.speed,
};

/**
 * 快照个体加点项 → 本地化展示名（未知键原样返回：宁可显示原值，也不猜/丢项）。
 */
export function ivLabelsOf(
  keys: readonly string[] | null | undefined,
  t: TFunction<'translation', undefined>,
): string[] {
  return (keys ?? []).map((raw) => {
    const k = raw?.trim() ?? '';
    if (!k) return '';
    const labelKey = SNAPSHOT_IV_KEY[k];
    return labelKey ? t(labelKey) : k;
  }).filter(Boolean);
}

export function ivSummary(
  ivs: SlotIvs | undefined,
  t: TFunction<'translation', undefined>,
  options?: { withValue?: boolean; join?: string },
): string {
  const picked = Object.entries(ivs ?? {})
    .filter(([, v]) => v && v > 0)
    .map(([k, v]) => {
      const label = IV_STAT_KEY[k as IvStat] ? t(IV_STAT_KEY[k as IvStat]) : k;
      return options?.withValue ? `${label} ${(v as number) / 6}` : label;
    });
  return picked.length > 0
    ? picked.join(options?.join ?? t('team_recommend_join'))
    : t('iv_no_points');
}
