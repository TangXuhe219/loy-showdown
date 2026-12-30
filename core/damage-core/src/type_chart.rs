use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use crate::element_type::ElementType;
use crate::damage_core::TypeEffectiveness;

const DIM: usize = ElementType::ALL.len();

/// A complete, immutable set of ordered attack/defense pairs for one ruleset.
/// Enum ordinals are internal only. External rows always carry both elements.
#[derive(Clone, Debug)]
pub struct TypeMatrix {
    cells: [[f64; DIM]; DIM],
}

impl TypeMatrix {
    pub fn load(rows: &[(ElementType, ElementType, f64)]) -> Result<Self, &'static str> {
        if rows.len() != DIM * DIM {
            return Err("incomplete type matrix");
        }
        let mut cells = [[f64::NAN; DIM]; DIM];
        for &(attack, defend, value) in rows {
            if !(0.0..=100.0).contains(&value) {
                return Err("invalid type multiplier");
            }
            let cell = &mut cells[attack as usize][defend as usize];
            if !cell.is_nan() {
                return Err("duplicate type pair");
            }
            *cell = if value == 0.0 { 0.0 } else { value };
        }
        Ok(Self { cells })
    }

    pub fn get(&self, attack: ElementType, defend: ElementType) -> f64 {
        self.cells[attack as usize][defend as usize]
    }

    /// Fold a set of types in canonical order so duplicates and ordering are immaterial.
    pub fn multiplier(&self, attack: ElementType, defenders: impl IntoIterator<Item = ElementType>) -> f64 {
        let mut mask = 0_u32;
        for defend in defenders {
            mask |= 1 << (defend as usize);
        }
        let (mut power, mut resist) = (1.0, 1.0);
        while mask != 0 {
            let j = mask.trailing_zeros() as usize;
            mask &= mask - 1;
            let value = self.cells[attack as usize][j];
            if value > 1.0 {
                power += value - 1.0;
            } else {
                resist *= value;
            }
        }
        power * resist
    }
}

#[cfg(test)]
mod matrix_tests {
    use super::*;
    use ElementType::*;

    fn rows() -> Vec<(ElementType, ElementType, f64)> {
        ElementType::ALL.into_iter().flat_map(|a| {
            ElementType::ALL.into_iter().map(move |d| {
                (a, d, full_type_chart().multiplier_against(a, &[d]))
            })
        }).collect()
    }

    #[test]
    fn all_pairs_and_distinct_double_types_match_legacy() {
        let mut input = rows();
        input.reverse();
        let table = TypeMatrix::load(&input).unwrap();
        for a in ElementType::ALL {
            for d in ElementType::ALL {
                let one = full_type_chart().multiplier_against(a, &[d]);
                assert_eq!(table.get(a, d), one);
                assert_eq!(table.multiplier(a, [d, d]), one);
                for e in ElementType::ALL {
                    if e != d {
                        assert_eq!(table.multiplier(a, [e, d]),
                            full_type_chart().multiplier_against(a, &[d, e]));
                    }
                }
            }
        }
    }

    #[test]
    fn malformed_type_rows_are_rejected() {
        let mut input = rows();
        assert!(TypeMatrix::load(&input[1..]).is_err());
        for v in [-0.1, 100.1, f64::NAN, f64::INFINITY] {
            input[0].2 = v;
            assert!(TypeMatrix::load(&input).is_err());
        }
        input[0] = input[1];
        assert!(TypeMatrix::load(&input).is_err());
    }

    #[test]
    fn custom_type_rows_are_directional_and_isolated() {
        let mut input = rows();
        for (a, d, v) in &mut input {
            *v = match (*a, *d) {
                (Fire, Grass) => 1.25,
                (Fire, Ice) => 1.75,
                (Fire, Water) => 0.25,
                (Fire, Fire) => 0.5,
                _ => 1.0,
            };
        }
        let first = TypeMatrix::load(&input).unwrap();
        assert_eq!(first.multiplier(Fire, []), 1.0);
        assert_eq!(first.multiplier(Grass, [Fire]), 1.0);
        assert_eq!(first.multiplier(Fire, [Grass, Ice]), 2.0);
        assert_eq!(first.multiplier(Fire, [Water, Fire]), 0.125);
        assert_eq!(first.multiplier(Fire, [Water, Grass, Grass]), 0.3125);
        input.iter_mut().find(|r| r.0 == Fire && r.1 == Grass).unwrap().2 = 0.0;
        let second = TypeMatrix::load(&input).unwrap();
        assert_eq!(second.multiplier(Fire, [Grass]), 0.0);
        assert_eq!(first.multiplier(Fire, [Grass]), 1.25);
    }
}

/// 属性克制表。
///
/// 内部是一张数据表：攻击属性 → (防守属性 → 克制效果)。
/// 表里没记录的组合，默认视为"普通"(Normal)。
#[derive(Debug, Clone)]
pub struct TypeChart {
    relations: HashMap<ElementType, HashMap<ElementType, TypeEffectiveness>>,
}

impl TypeChart {
    pub fn new(relations: HashMap<ElementType, HashMap<ElementType, TypeEffectiveness>>) -> Self {
        Self { relations }
    }

    /// 单个攻击属性对单个防守属性的克制效果。
    pub fn effectiveness_of(&self, attack: ElementType, defend: ElementType) -> TypeEffectiveness {
        self.relations
            .get(&attack)
            .and_then(|def_map| def_map.get(&defend))
            .copied()
            .unwrap_or(TypeEffectiveness::Normal)
    }

    /// 攻击属性对防守方（可能是双属性）的最终克制倍率。
    pub fn multiplier_against(&self, attack: ElementType, defender_types: &[ElementType]) -> f64 {
        let effects: Vec<TypeEffectiveness> = defender_types
            .iter()
            .map(|&defend| self.effectiveness_of(attack, defend))
            .collect();
        crate::damage_core::calculate_type_modifier(&effects)
    }

    /// 内部关系表只读访问（仅供测试断言条目数/完整性）。
    #[cfg(test)]
    pub(crate) fn relations(
        &self,
    ) -> &HashMap<ElementType, HashMap<ElementType, TypeEffectiveness>> {
        &self.relations
    }
}

/// STAB 择优倍率（ADR-133）：攻击方属性集（1~2 个本系打击面）对防守方属性集的
/// **择优**复合倍率 = 各攻击属性单独打防守复合面的倍率取最大（双属性双 STAB
/// 各打各的、择优而用）。本系加成 1.25 为全员常数、不入式。空攻击/防守面 = 中性 1.0。
pub fn stab_best_multiplier(attack_types: &[ElementType], defend_types: &[ElementType]) -> f64 {
    let chart = full_type_chart();
    attack_types
        .iter()
        .map(|&a| chart.multiplier_against(a, defend_types))
        .fold(None, |acc: Option<f64>, m| Some(acc.map_or(m, |v| v.max(m))))
        .unwrap_or(1.0)
}

/// 洛克王国完整属性克制关系表（攻击方视角）。
pub fn full_type_chart() -> &'static TypeChart {
    static CHART: OnceLock<TypeChart> = OnceLock::new();
    CHART.get_or_init(|| {
        use ElementType::*;
        use TypeEffectiveness::{Resist, Weak};

        let mut relations: HashMap<ElementType, HashMap<ElementType, TypeEffectiveness>> =
            HashMap::new();

        // ─── 普通：克制无，被幽灵/地/机械抵抗 ───
        relations.insert(ElementType::Normal, {
            let mut m = HashMap::new();
            m.insert(Ghost, Resist);
            m.insert(Ground, Resist);
            m.insert(Machine, Resist);
            m
        });

        // ─── 草：克制水/光/地，被火/龙/毒/虫/翼/机械抵抗 ───
        relations.insert(Grass, {
            let mut m = HashMap::new();
            m.insert(Water, Weak);
            m.insert(Light, Weak);
            m.insert(Ground, Weak);
            m.insert(Fire, Resist);
            m.insert(Dragon, Resist);
            m.insert(Poison, Resist);
            m.insert(Bug, Resist);
            m.insert(Flying, Resist);
            m.insert(Machine, Resist);
            m
        });

        // ─── 火：克制草/冰/虫/机械，被水/地/龙抵抗 ───
        relations.insert(Fire, {
            let mut m = HashMap::new();
            m.insert(Grass, Weak);
            m.insert(Ice, Weak);
            m.insert(Bug, Weak);
            m.insert(Machine, Weak);
            m.insert(Water, Resist);
            m.insert(Dragon, Resist);
            m.insert(Ground, Resist);
            m
        });

        // ─── 水：克制火/地/机械，被草/冰/龙抵抗 ───
        relations.insert(Water, {
            let mut m = HashMap::new();
            m.insert(Fire, Weak);
            m.insert(Ground, Weak);
            m.insert(Machine, Weak);
            m.insert(Grass, Resist);
            m.insert(Ice, Resist);
            m.insert(Dragon, Resist);
            m
        });

        // ─── 光：克制恶/幽，被草/冰抵抗 ───
        // P0-3 修复（2026-09-04 用户裁定）：以 Dart 参考端手工调整过的
        // fullTypeChart 为唯一基准——光打火为普通克制（1.0x），
        // 此前多出的 Fire: Resist 会使光系技能打火系伤害恒减半。
        relations.insert(Light, {
            let mut m = HashMap::new();
            m.insert(Dark, Weak);
            m.insert(Ghost, Weak);
            m.insert(Grass, Resist);
            m.insert(Ice, Resist);
            m
        });

        // ─── 地：克制火/冰/电/毒，被草/武抵抗 ───
        relations.insert(Ground, {
            let mut m = HashMap::new();
            m.insert(Fire, Weak);
            m.insert(Ice, Weak);
            m.insert(Electric, Weak);
            m.insert(Poison, Weak);
            m.insert(Grass, Resist);
            m.insert(Fighting, Resist);
            m
        });

        // ─── 冰：克制草/地/龙/翼，被火/冰/机械抵抗 ───
        relations.insert(Ice, {
            let mut m = HashMap::new();
            m.insert(Grass, Weak);
            m.insert(Ground, Weak);
            m.insert(Dragon, Weak);
            m.insert(Flying, Weak);
            m.insert(Fire, Resist);
            m.insert(Ice, Resist);
            m.insert(Machine, Resist);
            m
        });

        // ─── 龙：克制龙，被机械抵抗 ───
        relations.insert(Dragon, {
            let mut m = HashMap::new();
            m.insert(Dragon, Weak);
            m.insert(Machine, Resist);
            m
        });

        // ─── 电：克制水/翼，被草/地/龙/电抵抗 ───
        relations.insert(Electric, {
            let mut m = HashMap::new();
            m.insert(Water, Weak);
            m.insert(Flying, Weak);
            m.insert(Grass, Resist);
            m.insert(Ground, Resist);
            m.insert(Dragon, Resist);
            m.insert(Electric, Resist);
            m
        });

        // ─── 毒：克制草/萌，被地/毒/机械/幽灵抵抗 ───
        relations.insert(Poison, {
            let mut m = HashMap::new();
            m.insert(Grass, Weak);
            m.insert(Cute, Weak);
            m.insert(Ground, Resist);
            m.insert(Poison, Resist);
            m.insert(Machine, Resist);
            m.insert(Ghost, Resist);
            m
        });

        // ─── 虫：克制草/幻/恶，被火/毒/翼/幽灵/机械/萌/武抵抗 ───
        relations.insert(Bug, {
            let mut m = HashMap::new();
            m.insert(Grass, Weak);
            m.insert(Phantom, Weak);
            m.insert(Dark, Weak);
            m.insert(Fire, Resist);
            m.insert(Poison, Resist);
            m.insert(Flying, Resist);
            m.insert(Ghost, Resist);
            m.insert(Machine, Resist);
            m.insert(Cute, Resist);
            m.insert(Fighting, Resist);
            m
        });

        // ─── 武：克制普通/地/冰/恶/机械，被毒/虫/翼/萌/幽灵/幻抵抗 ───
        relations.insert(Fighting, {
            let mut m = HashMap::new();
            m.insert(ElementType::Normal, Weak);
            m.insert(Ground, Weak);
            m.insert(Ice, Weak);
            m.insert(Dark, Weak);
            m.insert(Machine, Weak);
            m.insert(Poison, Resist);
            m.insert(Bug, Resist);
            m.insert(Flying, Resist);
            m.insert(Cute, Resist);
            m.insert(Ghost, Resist);
            m.insert(Phantom, Resist);
            m
        });

        // ─── 翼：克制草/虫/武，被龙/电/机械/地抵抗 ───
        relations.insert(Flying, {
            let mut m = HashMap::new();
            m.insert(Grass, Weak);
            m.insert(Bug, Weak);
            m.insert(Fighting, Weak);
            m.insert(Dragon, Resist);
            m.insert(Electric, Resist);
            m.insert(Machine, Resist);
            m.insert(Ground, Resist);
            m
        });

        // ─── 萌：克制龙/武/恶，被火/毒/机械抵抗 ───
        relations.insert(Cute, {
            let mut m = HashMap::new();
            m.insert(Dragon, Weak);
            m.insert(Fighting, Weak);
            m.insert(Dark, Weak);
            m.insert(Fire, Resist);
            m.insert(Poison, Resist);
            m.insert(Machine, Resist);
            m
        });

        // ─── 幽：克制光/幽灵/幻，被普通/恶抵抗 ───
        relations.insert(Ghost, {
            let mut m = HashMap::new();
            m.insert(Light, Weak);
            m.insert(Ghost, Weak);
            m.insert(Phantom, Weak);
            m.insert(ElementType::Normal, Resist);
            m.insert(Dark, Resist);
            m
        });

        // ─── 恶：克制毒/萌/幽灵，被光/武/恶抵抗 ───
        relations.insert(Dark, {
            let mut m = HashMap::new();
            m.insert(Poison, Weak);
            m.insert(Cute, Weak);
            m.insert(Ghost, Weak);
            m.insert(Light, Resist);
            m.insert(Fighting, Resist);
            m.insert(Dark, Resist);
            m
        });

        // ─── 机械：克制地/冰/萌，被火/水/电/机械抵抗 ───
        // CORR-BATTLE-070（2026-11-14 用户拍板）：机械打机械 = 0.5（自抵抗）。
        // 早先行注释已写「机械」但表体缺条目，属漏录而非规则变更。
        relations.insert(Machine, {
            let mut m = HashMap::new();
            m.insert(Ground, Weak);
            m.insert(Ice, Weak);
            m.insert(Cute, Weak);
            m.insert(Fire, Resist);
            m.insert(Water, Resist);
            m.insert(Electric, Resist);
            m.insert(Machine, Resist);
            m
        });

        // ─── 幻：克制毒/武，被光/机械/幻抵抗 ───
        // CORR-BATTLE-070（2026-11-14 用户拍板）：幻打光 = 0.5（光抵抗幻），
        // 不是 2.0。Dart 参考端 fullTypeChart 此处即错，禁止再以参考端为基准。
        relations.insert(Phantom, {
            let mut m = HashMap::new();
            m.insert(Poison, Weak);
            m.insert(Fighting, Weak);
            m.insert(Light, Resist);
            m.insert(Machine, Resist);
            m.insert(Phantom, Resist);
            m
        });

        TypeChart::new(relations)
    })
}

/// 防守方抵抗表：防守属性 → 被它抵抗的攻击属性集合。
///
/// 从 full_type_chart 反向推导得出。
pub fn defense_resist_table() -> &'static HashMap<ElementType, HashSet<ElementType>> {
    static TABLE: OnceLock<HashMap<ElementType, HashSet<ElementType>>> = OnceLock::new();
    TABLE.get_or_init(|| {
        use ElementType::*;

        let mut table: HashMap<ElementType, HashSet<ElementType>> = HashMap::new();

        table.insert(Normal, HashSet::from([Ghost]));
        table.insert(Grass, HashSet::from([Electric, Ground, Light, Water]));
        // 火抵抗：Light 已于 2026-09-04 P0-3 裁定从「光打火减半」撤销（光→火 = 1.0），
        // 本派生表同步移除（此前漏改，与 full_type_chart 漂移）。
        table.insert(Fire, HashSet::from([Bug, Cute, Grass, Ice, Machine]));
        table.insert(Water, HashSet::from([Fire, Machine]));
        // CORR-BATTLE-070：光抵抗幻攻击（幻→光 = 0.5）。
        table.insert(Light, HashSet::from([Dark, Phantom]));
        table.insert(
            Ground,
            HashSet::from([Electric, Fire, Flying, Normal, Poison]),
        );
        table.insert(Ice, HashSet::from([Ice, Light, Water]));
        table.insert(
            Dragon,
            HashSet::from([Electric, Fire, Flying, Grass, Water]),
        );
        table.insert(Electric, HashSet::from([Electric, Flying, Machine]));
        table.insert(
            Poison,
            HashSet::from([Bug, Cute, Fighting, Grass, Poison]),
        );
        table.insert(Bug, HashSet::from([Fighting, Grass]));
        table.insert(Fighting, HashSet::from([Bug, Dark, Ground]));
        table.insert(Flying, HashSet::from([Bug, Fighting, Grass]));
        table.insert(Cute, HashSet::from([Bug, Fighting]));
        table.insert(Ghost, HashSet::from([Bug, Fighting, Normal, Poison]));
        table.insert(Dark, HashSet::from([Dark, Ghost]));
        // CORR-BATTLE-070：机械抵抗机械攻击（机械→机械 = 0.5）。
        table.insert(
            Machine,
            HashSet::from([
                Bug, Cute, Dragon, Flying, Grass, Ice, Machine, Normal, Phantom, Poison,
            ]),
        );
        table.insert(Phantom, HashSet::from([Fighting, Phantom]));

        table
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_effectiveness() {
        let chart = full_type_chart();
        // 火克制草
        assert_eq!(
            chart.effectiveness_of(ElementType::Fire, ElementType::Grass),
            TypeEffectiveness::Weak
        );
        // 火被水抵抗
        assert_eq!(
            chart.effectiveness_of(ElementType::Fire, ElementType::Water),
            TypeEffectiveness::Resist
        );
        // 普通对普通无效果
        assert_eq!(
            chart.effectiveness_of(ElementType::Normal, ElementType::Normal),
            TypeEffectiveness::Normal
        );
    }

    #[test]
    fn test_multiplier_against() {
        let chart = full_type_chart();
        // 火对草（单属性）：2x
        let mult = chart.multiplier_against(ElementType::Fire, &[ElementType::Grass]);
        assert!((mult - 2.0).abs() < 1e-10);

        // 火对草+水（双属性）：克制草(2x) + 被水抵抗(0.5x) = 1x
        let mult = chart.multiplier_against(ElementType::Fire, &[ElementType::Grass, ElementType::Water]);
        assert!((mult - 1.0).abs() < 1e-10);
    }

    #[test]
    fn test_defense_resist_table() {
        let table = defense_resist_table();
        // 普通被幽灵抵抗
        assert!(table.get(&ElementType::Normal).unwrap().contains(&ElementType::Ghost));
        // 草抵抗水
        assert!(table.get(&ElementType::Grass).unwrap().contains(&ElementType::Water));
        // 草不抵抗火（火克制草）
        assert!(!table.get(&ElementType::Grass).unwrap().contains(&ElementType::Fire));
    }

    /// 派生表一致性守卫（2026-11-14 新增）：`defense_resist_table()` 头部声明
    /// 「从 full_type_chart 反向推导」，任何一格漂移都会让「防守视角」分析与引擎
    /// 结算矛盾（历史事故：光→火撤销后本表仍留 Light 于火防守面）。
    /// 逐属性全格对拍：期望集 = { A | effectiveness_of(A, D) == Resist }。
    #[test]
    fn defense_resist_table_matches_chart_derivation() {
        let chart = full_type_chart();
        let table = defense_resist_table();
        for def in ElementType::ALL {
            let expected: HashSet<ElementType> = ElementType::ALL
                .into_iter()
                .filter(|&atk| chart.effectiveness_of(atk, def) == TypeEffectiveness::Resist)
                .collect();
            let actual = table.get(&def).cloned().unwrap_or_default();
            assert_eq!(
                actual, expected,
                "防守面 {def:?} 的抵抗表与 full_type_chart 漂移：表={actual:?} 期望={expected:?}"
            );
        }
    }

    /// CORR-BATTLE-070（2026-11-14 用户拍板）：幻系「克制毒/武，被光/机械/幻抵抗」。
    /// 幻打光 = 0.5（不是 2.0）；光防守面抵抗幻攻击。
    #[test]
    fn phantom_is_resisted_by_light() {
        let chart = full_type_chart();
        assert_eq!(
            chart.effectiveness_of(ElementType::Phantom, ElementType::Light),
            TypeEffectiveness::Resist,
            "幻打光应为 0.5（光抵抗幻）"
        );
        assert_eq!(
            chart.effectiveness_of(ElementType::Phantom, ElementType::Poison),
            TypeEffectiveness::Weak,
            "幻克毒"
        );
        assert_eq!(
            chart.effectiveness_of(ElementType::Phantom, ElementType::Fighting),
            TypeEffectiveness::Weak,
            "幻克武"
        );
        assert_eq!(
            chart.effectiveness_of(ElementType::Phantom, ElementType::Machine),
            TypeEffectiveness::Resist,
            "机械抵抗幻"
        );
        assert_eq!(
            chart.effectiveness_of(ElementType::Phantom, ElementType::Phantom),
            TypeEffectiveness::Resist,
            "幻抵抗幻"
        );
        let table = defense_resist_table();
        assert!(table.get(&ElementType::Light).unwrap().contains(&ElementType::Phantom));
    }

    /// CORR-BATTLE-070（2026-11-14 用户拍板）：机械系「克制地/冰/萌，
    /// 被火/水/电/机械抵抗」——机械打机械 = 0.5。
    #[test]
    fn machine_is_resisted_by_machine() {
        let chart = full_type_chart();
        for weak in [ElementType::Ground, ElementType::Ice, ElementType::Cute] {
            assert_eq!(
                chart.effectiveness_of(ElementType::Machine, weak),
                TypeEffectiveness::Weak,
                "机械克 {weak:?}"
            );
        }
        for resist in [
            ElementType::Fire,
            ElementType::Water,
            ElementType::Electric,
            ElementType::Machine,
        ] {
            assert_eq!(
                chart.effectiveness_of(ElementType::Machine, resist),
                TypeEffectiveness::Resist,
                "{resist:?} 抵抗机械"
            );
        }
        let table = defense_resist_table();
        assert!(table.get(&ElementType::Machine).unwrap().contains(&ElementType::Machine));
    }

    /// P0-3 回归（2026-09-04 用户裁定）：光打火为普通克制（1.0x）。
    /// Dart 参考端手工调整过的 fullTypeChart 为唯一基准，
    /// 光行不含 Fire 条目（此前 Rust 多出一条导致光系打火恒减半）。
    #[test]
    fn test_light_against_fire_is_normal() {
        let chart = full_type_chart();
        assert_eq!(
            chart.effectiveness_of(ElementType::Light, ElementType::Fire),
            TypeEffectiveness::Normal,
            "光打火应为普通克制（用户手工调整基准）"
        );
        let mult = chart.multiplier_against(ElementType::Light, &[ElementType::Fire]);
        assert!((mult - 1.0).abs() < 1e-10, "光对火倍率应为 1.0，实际 {mult}");
    }

    /// 全表条目总数锁定为 113（18 个攻击属性）。
    /// 条目数变化 = 克制表被改动，需人工复核。
    ///
    /// 历史：原锁 112（对齐 Dart 手工调整基准）。2026-11-14 用户拍板
    /// CORR-BATTLE-070 补入 `机械→机械 = 0.5`（机械行原注释即写「被…机械抵抗」，
    /// 表体漏录），故 +1；`幻→光` 由 2.0 改 0.5 属取值修正、不增条目。
    #[test]
    fn test_total_entry_count_matches_dart_baseline() {
        let chart = full_type_chart();
        let total: usize = chart
            .relations()
            .values()
            .map(|m| m.len())
            .sum();
        assert_eq!(total, 113, "克制表总条目数应为 113（112 + 机械自抵抗），实际 {total}");
        assert_eq!(chart.relations().len(), 18, "应有 18 个攻击属性行");
    }

    /// CORR-BATTLE-013（2026-09-24 用户裁定）：游戏自上线克制表从未修改——
    /// 光克制幽 AND 恶（双条目，缺一即迁移缺陷）。
    #[test]
    fn light_counters_ghost_and_dark() {
        let chart = full_type_chart();
        assert_eq!(
            chart.effectiveness_of(ElementType::Light, ElementType::Ghost),
            TypeEffectiveness::Weak,
            "光克幽（用户口径：光克制幽恶）"
        );
        assert_eq!(
            chart.effectiveness_of(ElementType::Light, ElementType::Dark),
            TypeEffectiveness::Weak,
            "光克恶（用户口径：光克制幽恶）"
        );
    }

    /// CORR-BATTLE-013：普通攻击对所有 17 个防守属性均非克制（谁也不克制）；
    /// 且普通作为防守方抵抗幽灵攻击（幽灵打普通 0.5）。
    /// ⚠️ 反向陷阱备忘：`defense_resist_table()` 的 `Normal→[Ghost]` 是「普通抵抗幽攻击」，
    /// 不是「普通克幽」——该表方向为防守方抵抗，禁止当攻击表解读。
    #[test]
    fn normal_counters_nothing() {
        let chart = full_type_chart();
        const ALL: [ElementType; 18] = [
            ElementType::Normal, ElementType::Grass, ElementType::Fire, ElementType::Water,
            ElementType::Light, ElementType::Ground, ElementType::Ice, ElementType::Dragon,
            ElementType::Electric, ElementType::Poison, ElementType::Bug, ElementType::Fighting,
            ElementType::Flying, ElementType::Cute, ElementType::Ghost, ElementType::Dark,
            ElementType::Machine, ElementType::Phantom,
        ];
        for def in ALL {
            assert_ne!(
                chart.effectiveness_of(ElementType::Normal, def),
                TypeEffectiveness::Weak,
                "普通攻击不得克制任何属性（用户口径），实际克制了 {def:?}"
            );
        }
        assert_eq!(
            chart.effectiveness_of(ElementType::Ghost, ElementType::Normal),
            TypeEffectiveness::Resist,
            "幽灵打普通应为抵抗（普通防守面）"
        );
    }
}
