//! 精灵常见配置 · 通用模板兜底规则（对齐 Flutter `template_build_resolver.dart`）。
//!
//! **实际实现效果**：输入精灵六维**原始种族值**，输出「默认性格 + 默认个体加点」；
//! 纯函数、无副作用、不依赖 DB / 网络，可脱离平台单测（L2-004）。
//!
//! **单一真相源（L1-018）**：本文件是「常见配置兜底规则」的唯一实现。
//! 服务端聚合端点、各端客户端（Web/Android/鸿蒙）一律调用此处（经 FFI/WASM 导出），
//! **禁止在 TS / Kotlin / ArkTS 侧复刻规则表**。
//!
//! 规则表（用户确认 2026-08-02，与参考端逐行一致）：
//! | 条件                        | 性格（增/减）                | 个体加点（3 项 × 60）        |
//! |-----------------------------|------------------------------|------------------------------|
//! | HP 最高                     | 生命 / 攻击较低项            | 生命 + 物防 + 魔防           |
//! | 物防或魔防最高              | 生命 / 攻击较低项            | 生命 + 物防 + 魔防           |
//! | 速度最高                    | 速度 / 物攻≥魔攻 ? 魔攻 : 物攻 | 物攻≥魔攻 ? 速度+生命+物攻 : 速度+生命+魔攻 |
//! | 物攻最高 且 速度 < 115      | 物攻 / 魔攻                  | 物攻 + 生命 + 速度           |
//! | 物攻最高 且 速度 ≥ 115      | 速度 / 魔攻                  | 速度 + 生命 + 物攻           |
//! | 魔攻最高 且 速度 < 115      | 魔攻 / 物攻                  | 魔攻 + 生命 + 速度           |
//! | 魔攻最高 且 速度 ≥ 115      | 速度 / 物攻                  | 速度 + 生命 + 魔攻           |
//!
//! 判定优先级（按此顺序短路）：**HP > 物防/魔防 > 速度 > 物攻 > 魔攻**；
//! 比较对象是**原始种族值**（参考端注释里的「有效种族值」是命名遗留，实际未做加权，
//! 本实现同样用原始值以保持数值一致）。
//!
//! 并列口径（两处**相反**，勿混用）：
//! - HP/防御分支的减项 `lower_of_attack_magic`：`attack <= magic_attack` → 减**物攻**（并列减物攻）
//! - 速度分支的加点方向：`attack >= magic_attack` → 判**物攻更高**（并列给物攻、减魔攻）

use damage_core::{IndividualValues, NatureModifier, PetBaseStats, StatType};

/// 速度阈值：攻击型精灵速度 ≥ 此值则改加速度性格（用户确认 2026-08-02）。
pub const SPEED_NATURE_THRESHOLD: i32 = 115;

/// 个体加点单值：通用模板恰好加满 3 项，每项 60、其余 0（对齐阵容码「最多 3 项加满」）。
pub const IV_BOOST_VALUE: i32 = 60;

/// 通用模板解析结果。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ResolvedTemplateBuild {
    /// 推荐性格（始终为「增一项 + 减一项」，无中性结果）。
    pub nature: NatureModifier,
    /// 推荐个体加点（3 项 60、其余 0）。
    pub ivs: IndividualValues,
}

/// HP / 防御分支的减项：取物攻与魔攻中较低者；**并列时减物攻**
/// （对齐参考端 `_lowerOfAttackMagic`：`attack <= magicAttack ? attack : magicAttack`）。
fn lower_of_attack_magic(base: &PetBaseStats) -> StatType {
    if base.attack <= base.magic_attack {
        StatType::Attack
    } else {
        StatType::MagicAttack
    }
}

/// 由 3 个属性构造个体加点（选中项 = [`IV_BOOST_VALUE`]，其余 0）。
fn ivs_of(stats: [StatType; 3]) -> IndividualValues {
    let mut hp = 0;
    let mut attack = 0;
    let mut magic_attack = 0;
    let mut defense = 0;
    let mut magic_defense = 0;
    let mut speed = 0;
    for s in stats {
        match s {
            StatType::Hp => hp = IV_BOOST_VALUE,
            StatType::Attack => attack = IV_BOOST_VALUE,
            StatType::MagicAttack => magic_attack = IV_BOOST_VALUE,
            StatType::Defense => defense = IV_BOOST_VALUE,
            StatType::MagicDefense => magic_defense = IV_BOOST_VALUE,
            StatType::Speed => speed = IV_BOOST_VALUE,
        }
    }
    IndividualValues::new(hp, attack, magic_attack, defense, magic_defense, speed)
}

/// 按「有效最高项」规则解析通用模板配置。
///
/// 必有返回值（无数据精灵的最终兜底）；返回值与参考端 `resolveTemplateBuild` 逐字段一致。
pub fn resolve_template_build(base: &PetBaseStats) -> ResolvedTemplateBuild {
    let max = base
        .hp
        .max(base.attack)
        .max(base.magic_attack)
        .max(base.defense)
        .max(base.magic_defense)
        .max(base.speed);

    let is_hp_max = base.hp == max;
    let is_defense_max = base.defense == max || base.magic_defense == max;
    let is_speed_max = base.speed == max;
    let is_attack_max = base.attack == max;
    let is_magic_attack_max = base.magic_attack == max;

    // 分支 1/2：HP 最高 或 物防/魔防最高 → 同一条输出（参考端两分支输出完全相同，此处合并）
    if is_hp_max || is_defense_max {
        return ResolvedTemplateBuild {
            nature: NatureModifier::new(Some(StatType::Hp), Some(lower_of_attack_magic(base))),
            ivs: ivs_of([StatType::Hp, StatType::Defense, StatType::MagicDefense]),
        };
    }

    // 分支 3：速度最高 → 加速度性格，减项与加点跟随较高的攻击项（并列判物攻更高）
    if is_speed_max {
        let attack_higher = base.attack >= base.magic_attack;
        return ResolvedTemplateBuild {
            nature: NatureModifier::new(
                Some(StatType::Speed),
                Some(if attack_higher {
                    StatType::MagicAttack
                } else {
                    StatType::Attack
                }),
            ),
            ivs: ivs_of(if attack_higher {
                [StatType::Speed, StatType::Hp, StatType::Attack]
            } else {
                [StatType::Speed, StatType::Hp, StatType::MagicAttack]
            }),
        };
    }

    // 分支 4/5：物攻最高 → 速度低走物攻性格，速度高走速度性格
    if is_attack_max {
        return if base.speed < SPEED_NATURE_THRESHOLD {
            ResolvedTemplateBuild {
                nature: NatureModifier::new(Some(StatType::Attack), Some(StatType::MagicAttack)),
                ivs: ivs_of([StatType::Attack, StatType::Hp, StatType::Speed]),
            }
        } else {
            ResolvedTemplateBuild {
                nature: NatureModifier::new(Some(StatType::Speed), Some(StatType::MagicAttack)),
                ivs: ivs_of([StatType::Speed, StatType::Hp, StatType::Attack]),
            }
        };
    }

    // 分支 6/7：魔攻最高 → 同上，改走魔攻性格/加点
    if is_magic_attack_max {
        return if base.speed < SPEED_NATURE_THRESHOLD {
            ResolvedTemplateBuild {
                nature: NatureModifier::new(Some(StatType::MagicAttack), Some(StatType::Attack)),
                ivs: ivs_of([StatType::MagicAttack, StatType::Hp, StatType::Speed]),
            }
        } else {
            ResolvedTemplateBuild {
                nature: NatureModifier::new(Some(StatType::Speed), Some(StatType::Attack)),
                ivs: ivs_of([StatType::Speed, StatType::Hp, StatType::MagicAttack]),
            }
        };
    }

    // 兜底：max 必属于六项之一，故理论上不可达；与参考端同样返回 HP 分支默认值
    ResolvedTemplateBuild {
        nature: NatureModifier::new(Some(StatType::Hp), Some(lower_of_attack_magic(base))),
        ivs: ivs_of([StatType::Hp, StatType::Defense, StatType::MagicDefense]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use damage_core::PetBaseStats;

    /// 断言个体加点：选中项为 60、其余为 0。
    fn assert_ivs(ivs: &IndividualValues, boosted: [StatType; 3]) {
        let get = |s: StatType| match s {
            StatType::Hp => ivs.hp,
            StatType::Attack => ivs.attack,
            StatType::MagicAttack => ivs.magic_attack,
            StatType::Defense => ivs.defense,
            StatType::MagicDefense => ivs.magic_defense,
            StatType::Speed => ivs.speed,
        };
        for s in [
            StatType::Hp,
            StatType::Attack,
            StatType::MagicAttack,
            StatType::Defense,
            StatType::MagicDefense,
            StatType::Speed,
        ] {
            let expected = if boosted.contains(&s) { 60 } else { 0 };
            assert_eq!(get(s), expected, "个体加点不符：{s:?}");
        }
    }

    /// 分支 1：HP 最高 → 生命+/减较低攻击项、加点 生命+物防+魔防。
    #[test]
    fn hp_max_branch() {
        let base = PetBaseStats::new(120, 60, 60, 50, 50, 50);
        let r = resolve_template_build(&base);
        // 并列（attack == magic_attack）→ 减物攻
        assert_eq!(
            r.nature,
            NatureModifier::new(Some(StatType::Hp), Some(StatType::Attack))
        );
        assert_ivs(
            &r.ivs,
            [StatType::Hp, StatType::Defense, StatType::MagicDefense],
        );
    }

    /// 分支 1 变体：HP 最高且魔攻更低 → 减魔攻。
    #[test]
    fn hp_max_decreases_magic_attack_when_lower() {
        let base = PetBaseStats::new(120, 90, 40, 50, 50, 50);
        let r = resolve_template_build(&base);
        assert_eq!(
            r.nature,
            NatureModifier::new(Some(StatType::Hp), Some(StatType::MagicAttack))
        );
    }

    /// 分支 2：物防/魔防最高（并列）→ 与 HP 分支同输出。
    #[test]
    fn defense_max_branch() {
        let base = PetBaseStats::new(50, 60, 60, 100, 100, 50);
        let r = resolve_template_build(&base);
        assert_eq!(
            r.nature,
            NatureModifier::new(Some(StatType::Hp), Some(StatType::Attack))
        );
        assert_ivs(
            &r.ivs,
            [StatType::Hp, StatType::Defense, StatType::MagicDefense],
        );
    }

    /// 分支 3：速度最高且物攻 ≥ 魔攻 → 速度+/减魔攻、加点 速度+生命+物攻。
    #[test]
    fn speed_max_with_higher_attack() {
        let base = PetBaseStats::new(50, 100, 60, 50, 50, 120);
        let r = resolve_template_build(&base);
        assert_eq!(
            r.nature,
            NatureModifier::new(Some(StatType::Speed), Some(StatType::MagicAttack))
        );
        assert_ivs(&r.ivs, [StatType::Speed, StatType::Hp, StatType::Attack]);
    }

    /// 分支 3 并列口径：物攻 == 魔攻时**判物攻更高**（与 HP 分支的并列减物攻相反）。
    #[test]
    fn speed_max_tie_prefers_attack() {
        let base = PetBaseStats::new(50, 90, 90, 50, 50, 120);
        let r = resolve_template_build(&base);
        assert_eq!(
            r.nature,
            NatureModifier::new(Some(StatType::Speed), Some(StatType::MagicAttack))
        );
        assert_ivs(&r.ivs, [StatType::Speed, StatType::Hp, StatType::Attack]);
    }

    /// 分支 3 变体：速度最高且魔攻更高 → 速度+/减物攻、加点 速度+生命+魔攻。
    #[test]
    fn speed_max_with_higher_magic_attack() {
        let base = PetBaseStats::new(50, 60, 100, 50, 50, 120);
        let r = resolve_template_build(&base);
        assert_eq!(
            r.nature,
            NatureModifier::new(Some(StatType::Speed), Some(StatType::Attack))
        );
        assert_ivs(
            &r.ivs,
            [StatType::Speed, StatType::Hp, StatType::MagicAttack],
        );
    }

    /// 分支 4：物攻最高且速度 < 115 → 物攻+/减魔攻、加点 物攻+生命+速度。
    #[test]
    fn attack_max_below_threshold() {
        let base = PetBaseStats::new(50, 120, 60, 50, 50, 114);
        let r = resolve_template_build(&base);
        assert_eq!(
            r.nature,
            NatureModifier::new(Some(StatType::Attack), Some(StatType::MagicAttack))
        );
        assert_ivs(&r.ivs, [StatType::Attack, StatType::Hp, StatType::Speed]);
    }

    /// 分支 5：物攻最高且速度 ≥ 115（边界值 115 归此支）→ 速度+/减魔攻、加点 速度+生命+物攻。
    #[test]
    fn attack_max_at_threshold_uses_speed_nature() {
        let base = PetBaseStats::new(50, 120, 60, 50, 50, 115);
        let r = resolve_template_build(&base);
        assert_eq!(
            r.nature,
            NatureModifier::new(Some(StatType::Speed), Some(StatType::MagicAttack))
        );
        assert_ivs(&r.ivs, [StatType::Speed, StatType::Hp, StatType::Attack]);
    }

    /// 分支 6：魔攻最高且速度 < 115 → 魔攻+/减物攻、加点 魔攻+生命+速度。
    #[test]
    fn magic_attack_max_below_threshold() {
        let base = PetBaseStats::new(50, 60, 120, 50, 50, 114);
        let r = resolve_template_build(&base);
        assert_eq!(
            r.nature,
            NatureModifier::new(Some(StatType::MagicAttack), Some(StatType::Attack))
        );
        assert_ivs(
            &r.ivs,
            [StatType::MagicAttack, StatType::Hp, StatType::Speed],
        );
    }

    /// 分支 7：魔攻最高且速度 ≥ 115 → 速度+/减物攻、加点 速度+生命+魔攻。
    #[test]
    fn magic_attack_max_at_threshold_uses_speed_nature() {
        let base = PetBaseStats::new(50, 60, 120, 50, 50, 130);
        let r = resolve_template_build(&base);
        assert_eq!(
            r.nature,
            NatureModifier::new(Some(StatType::Speed), Some(StatType::Attack))
        );
        assert_ivs(
            &r.ivs,
            [StatType::Speed, StatType::Hp, StatType::MagicAttack],
        );
    }

    /// 优先级：HP 与速度并列最高时，走 HP 分支（HP > 速度）。
    #[test]
    fn hp_branch_wins_over_speed() {
        let base = PetBaseStats::new(120, 50, 50, 50, 50, 120);
        let r = resolve_template_build(&base);
        assert_eq!(
            r.nature,
            NatureModifier::new(Some(StatType::Hp), Some(StatType::Attack))
        );
        assert_ivs(
            &r.ivs,
            [StatType::Hp, StatType::Defense, StatType::MagicDefense],
        );
    }

    /// 优先级：物防与速度并列最高时，走防御分支（物防/魔防 > 速度）。
    #[test]
    fn defense_branch_wins_over_speed() {
        let base = PetBaseStats::new(50, 50, 50, 120, 50, 120);
        let r = resolve_template_build(&base);
        assert_eq!(
            r.nature,
            NatureModifier::new(Some(StatType::Hp), Some(StatType::Attack))
        );
    }

    /// 恒定约束：任何输入下加点恰为 3 项 60、性格必为「一增一减」。
    #[test]
    fn invariants_hold_for_sample_space() {
        for hp in [40, 80, 120] {
            for attack in [40, 80, 120] {
                for magic_attack in [40, 80, 120] {
                    for speed in [40, 80, 120] {
                        let base = PetBaseStats::new(hp, attack, magic_attack, 50, 50, speed);
                        let r = resolve_template_build(&base);
                        assert!(r.nature.increased_stat.is_some());
                        assert!(r.nature.decreased_stat.is_some());
                        assert_ne!(r.nature.increased_stat, r.nature.decreased_stat);
                        let boosted = [
                            r.ivs.hp == IV_BOOST_VALUE,
                            r.ivs.attack == IV_BOOST_VALUE,
                            r.ivs.magic_attack == IV_BOOST_VALUE,
                            r.ivs.defense == IV_BOOST_VALUE,
                            r.ivs.magic_defense == IV_BOOST_VALUE,
                            r.ivs.speed == IV_BOOST_VALUE,
                        ]
                        .iter()
                        .filter(|b| **b)
                        .count();
                        assert_eq!(boosted, 3, "加点项数应为 3：{base:?}");
                    }
                }
            }
        }
    }
}
