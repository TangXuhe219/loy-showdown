// 平台绑定结构生成宏（字段单点定义）
//
// UniFFI / wasm-bindgen 的 derive 宏无法跨 crate 复用（平台绑定类型必须定义在
// 各自 crate 内，Kotlin 绑定命名空间才能保持 `ffi` 不变）。本组宏把**字段表**
// 与 **DTO/core 互转**收敛为单点：平台 crate 以自身 derive 调用宏实例化结构，
// 字段漂移在源头被消除（ADR-047 O-1 的核心机制）。
//
// 约定：宏体引用 `damage_core::` 路径，调用方 crate 须依赖 damage-core
// （ffi / wasm 均已依赖）。互转链：平台结构 ↔ Dto（字段同构复制）↔ core
// 类型（边界 crate 内单点实现），平台结构 ↔ core 的直连转换由宏生成委托。

/// 六维属性结构的字段单点定义（PetStats / PetBaseStats / IndividualValues 同构共用，
/// 经 `$dto` / `$core` 参数绑定到不同类型）。
#[macro_export]
macro_rules! def_six_stats_binding {
    ($(#[$meta:meta])* $vis:vis struct $name:ident <=> $dto:ident , $core:ty;) => {
        $(#[$meta])*
        $vis struct $name {
            pub hp: i32,
            pub attack: i32,
            pub magic_attack: i32,
            pub defense: i32,
            pub magic_defense: i32,
            pub speed: i32,
        }

        impl From<$name> for $crate::$dto {
            fn from(s: $name) -> Self {
                Self {
                    hp: s.hp,
                    attack: s.attack,
                    magic_attack: s.magic_attack,
                    defense: s.defense,
                    magic_defense: s.magic_defense,
                    speed: s.speed,
                }
            }
        }

        impl From<$crate::$dto> for $name {
            fn from(s: $crate::$dto) -> Self {
                Self {
                    hp: s.hp,
                    attack: s.attack,
                    magic_attack: s.magic_attack,
                    defense: s.defense,
                    magic_defense: s.magic_defense,
                    speed: s.speed,
                }
            }
        }

        impl From<$core> for $name {
            fn from(s: $core) -> Self {
                Self::from($crate::$dto::from(s))
            }
        }

        impl From<$name> for $core {
            fn from(s: $name) -> Self {
                <$core>::from($crate::$dto::from(s))
            }
        }
    };
}

/// 伤害分步结果（DamageBreakdown）字段单点定义。
#[macro_export]
macro_rules! def_damage_breakdown_binding {
    ($(#[$meta:meta])* $vis:vis struct $name:ident;) => {
        $(#[$meta])*
        $vis struct $name {
            pub base_power_zone: i32,
            pub effective_power: i32,
            pub display_power: f64,
            pub attack_value: i32,
            pub defense_value: i32,
            pub level_coefficient: f64,
            pub raw_damage: f64,
        }

        impl From<$name> for $crate::DamageBreakdownDto {
            fn from(b: $name) -> Self {
                Self {
                    base_power_zone: b.base_power_zone,
                    effective_power: b.effective_power,
                    display_power: b.display_power,
                    attack_value: b.attack_value,
                    defense_value: b.defense_value,
                    level_coefficient: b.level_coefficient,
                    raw_damage: b.raw_damage,
                }
            }
        }

        impl From<$crate::DamageBreakdownDto> for $name {
            fn from(b: $crate::DamageBreakdownDto) -> Self {
                Self {
                    base_power_zone: b.base_power_zone,
                    effective_power: b.effective_power,
                    display_power: b.display_power,
                    attack_value: b.attack_value,
                    defense_value: b.defense_value,
                    level_coefficient: b.level_coefficient,
                    raw_damage: b.raw_damage,
                }
            }
        }

        impl From<damage_core::DamageBreakdown> for $name {
            fn from(b: damage_core::DamageBreakdown) -> Self {
                Self::from($crate::DamageBreakdownDto::from(b))
            }
        }

        impl From<$name> for damage_core::DamageBreakdown {
            fn from(b: $name) -> Self {
                damage_core::DamageBreakdown::from($crate::DamageBreakdownDto::from(b))
            }
        }
    };
}

/// 伤害结果（DamageResult = damage + hp_percent + breakdown）字段单点定义。
#[macro_export]
macro_rules! def_damage_result_binding {
    ($(#[$meta:meta])* $vis:vis struct $name:ident <=> $breakdown:ident;) => {
        $(#[$meta])*
        $vis struct $name {
            pub damage: i32,
            pub hp_percent: f64,
            pub breakdown: $breakdown,
        }

        impl From<$crate::DamageResultDto> for $name {
            fn from(r: $crate::DamageResultDto) -> Self {
                Self {
                    damage: r.damage,
                    hp_percent: r.hp_percent,
                    breakdown: r.breakdown.into(),
                }
            }
        }

        impl From<$name> for $crate::DamageResultDto {
            fn from(r: $name) -> Self {
                Self {
                    damage: r.damage,
                    hp_percent: r.hp_percent,
                    breakdown: r.breakdown.into(),
                }
            }
        }

        impl From<damage_core::DamageResult> for $name {
            fn from(r: damage_core::DamageResult) -> Self {
                Self::from($crate::DamageResultDto::from(r))
            }
        }
    };
}

/// 星陨印记引爆分步结果（StarfallMarkBreakdown）字段单点定义。
#[macro_export]
macro_rules! def_starfall_breakdown_binding {
    ($(#[$meta:meta])* $vis:vis struct $name:ident;) => {
        $(#[$meta])*
        $vis struct $name {
            pub stacks: i32,
            pub power: i32,
            pub attack_value: i32,
            pub defense_value: i32,
            /// 攻击方战斗内等级（CORR-BATTLE-072：引爆吃等级系数）。
            pub attacker_level: i32,
            /// 等级系数 (0.45L+10)/41（60 级 = 37/41）。
            pub level_coefficient: f64,
            pub attack_increase_rate: f64,
            pub defense_decrease_rate: f64,
            pub defense_increase_rate: f64,
            pub attack_decrease_rate: f64,
            pub attack_correction: f64,
            pub defense_correction: f64,
            pub attack_defense_rank_modifier: f64,
            pub type_modifier: f64,
            pub damage_reduce: f64,
            pub raw_damage: f64,
        }

        impl From<$name> for $crate::StarfallMarkBreakdownDto {
            fn from(b: $name) -> Self {
                Self {
                    stacks: b.stacks,
                    power: b.power,
                    attack_value: b.attack_value,
                    defense_value: b.defense_value,
                    attacker_level: b.attacker_level,
                    level_coefficient: b.level_coefficient,
                    attack_increase_rate: b.attack_increase_rate,
                    defense_decrease_rate: b.defense_decrease_rate,
                    defense_increase_rate: b.defense_increase_rate,
                    attack_decrease_rate: b.attack_decrease_rate,
                    attack_correction: b.attack_correction,
                    defense_correction: b.defense_correction,
                    attack_defense_rank_modifier: b.attack_defense_rank_modifier,
                    type_modifier: b.type_modifier,
                    damage_reduce: b.damage_reduce,
                    raw_damage: b.raw_damage,
                }
            }
        }

        impl From<$crate::StarfallMarkBreakdownDto> for $name {
            fn from(b: $crate::StarfallMarkBreakdownDto) -> Self {
                Self {
                    stacks: b.stacks,
                    power: b.power,
                    attack_value: b.attack_value,
                    defense_value: b.defense_value,
                    attacker_level: b.attacker_level,
                    level_coefficient: b.level_coefficient,
                    attack_increase_rate: b.attack_increase_rate,
                    defense_decrease_rate: b.defense_decrease_rate,
                    defense_increase_rate: b.defense_increase_rate,
                    attack_decrease_rate: b.attack_decrease_rate,
                    attack_correction: b.attack_correction,
                    defense_correction: b.defense_correction,
                    attack_defense_rank_modifier: b.attack_defense_rank_modifier,
                    type_modifier: b.type_modifier,
                    damage_reduce: b.damage_reduce,
                    raw_damage: b.raw_damage,
                }
            }
        }

        impl From<damage_core::StarfallMarkBreakdown> for $name {
            fn from(b: damage_core::StarfallMarkBreakdown) -> Self {
                Self::from($crate::StarfallMarkBreakdownDto::from(b))
            }
        }

        impl From<$name> for damage_core::StarfallMarkBreakdown {
            fn from(b: $name) -> Self {
                damage_core::StarfallMarkBreakdown::from($crate::StarfallMarkBreakdownDto::from(b))
            }
        }
    };
}

/// 星陨印记引爆结果（StarfallMarkResult）字段单点定义。
#[macro_export]
macro_rules! def_starfall_result_binding {
    ($(#[$meta:meta])* $vis:vis struct $name:ident <=> $breakdown:ident;) => {
        $(#[$meta])*
        $vis struct $name {
            pub damage: i32,
            pub hp_percent: f64,
            pub breakdown: $breakdown,
        }

        impl From<$crate::StarfallMarkResultDto> for $name {
            fn from(r: $crate::StarfallMarkResultDto) -> Self {
                Self {
                    damage: r.damage,
                    hp_percent: r.hp_percent,
                    breakdown: r.breakdown.into(),
                }
            }
        }

        impl From<$name> for $crate::StarfallMarkResultDto {
            fn from(r: $name) -> Self {
                Self {
                    damage: r.damage,
                    hp_percent: r.hp_percent,
                    breakdown: r.breakdown.into(),
                }
            }
        }

        impl From<damage_core::StarfallMarkResult> for $name {
            fn from(r: damage_core::StarfallMarkResult) -> Self {
                Self::from($crate::StarfallMarkResultDto::from(r))
            }
        }
    };
}

/// 战斗上下文（BattleContext）字段单点定义（含血脉承载字段）。
///
/// `$rm` = 平台侧取整模式枚举类型（如 ffi 的 `FfiRoundingMode`，需实现
/// `From<RoundingModeDto>` / `From<$rm> for RoundingModeDto`，两方向平台侧自备）。
#[macro_export]
macro_rules! def_battle_context_binding {
    ($(#[$meta:meta])* $vis:vis struct $name:ident <=> $rm:ty;) => {
        $(#[$meta])*
        $vis struct $name {
            pub attacker_level: i32,
            pub fixed_power_delta: i32,
            pub power_percent_delta: f64,
            pub trait_power_percent_delta: f64,
            pub same_type_modifier: f64,
            pub type_modifier: f64,
            pub attack_defense_rank_modifier: f64,
            pub final_modifier: f64,
            pub rounding_mode: $rm,
            /// 血脉类型（'type' 系别 / 'leader' 首领 / None 无）。
            ///
            /// 静态伤害公式不消费该字段（与 Flutter damage_core 基准一致），
            /// 仅为 FFI 边界承载血脉语义，供后续引擎/愿力冲击通道扩展使用。
            pub bloodline_type: Option<String>,
            /// 系别血脉属性英文名（fire / water / ...，None 表示首领血脉或无血脉）。
            pub bloodline_element: Option<String>,
        }

        impl From<$crate::BattleContextDto> for $name {
            fn from(c: $crate::BattleContextDto) -> Self {
                Self {
                    attacker_level: c.attacker_level,
                    fixed_power_delta: c.fixed_power_delta,
                    power_percent_delta: c.power_percent_delta,
                    trait_power_percent_delta: c.trait_power_percent_delta,
                    same_type_modifier: c.same_type_modifier,
                    type_modifier: c.type_modifier,
                    attack_defense_rank_modifier: c.attack_defense_rank_modifier,
                    final_modifier: c.final_modifier,
                    rounding_mode: c.rounding_mode.into(),
                    bloodline_type: c.bloodline_type,
                    bloodline_element: c.bloodline_element,
                }
            }
        }

        impl From<$name> for $crate::BattleContextDto {
            fn from(c: $name) -> Self {
                Self {
                    attacker_level: c.attacker_level,
                    fixed_power_delta: c.fixed_power_delta,
                    power_percent_delta: c.power_percent_delta,
                    trait_power_percent_delta: c.trait_power_percent_delta,
                    same_type_modifier: c.same_type_modifier,
                    type_modifier: c.type_modifier,
                    attack_defense_rank_modifier: c.attack_defense_rank_modifier,
                    final_modifier: c.final_modifier,
                    rounding_mode: c.rounding_mode.into(),
                    bloodline_type: c.bloodline_type,
                    bloodline_element: c.bloodline_element,
                }
            }
        }

        impl From<damage_core::BattleContext> for $name {
            fn from(c: damage_core::BattleContext) -> Self {
                Self::from($crate::BattleContextDto::from(c))
            }
        }

        impl From<$name> for damage_core::BattleContext {
            fn from(c: $name) -> Self {
                damage_core::BattleContext::from($crate::BattleContextDto::from(c))
            }
        }
    };
}

#[cfg(test)]
mod tests {
    // 宏在本文件上方定义，同 crate 内文本作用域直接可见。

    /// 平台绑定宏的往返一致性（以无 derive 的裸结构实例化验证）。
    #[test]
    fn test_dto_roundtrip_pet_stats() {
        mod host {
            use damage_core::PetStats;
            def_six_stats_binding!(
                /// 裸宿主结构（宏机制自测）。
                pub struct HostPetStats <=> PetStatsDto, damage_core::PetStats;
            );
            pub fn roundtrip(s: PetStats) -> PetStats {
                HostPetStats::from(s).into()
            }
        }
        let stats = damage_core::PetStats::new(391, 181, 150, 120, 130, 200);
        let back = host::roundtrip(stats);
        assert_eq!(back.hp, 391);
        assert_eq!(back.speed, 200);
    }
}
