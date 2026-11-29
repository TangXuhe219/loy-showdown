use serde::{Deserialize, Serialize};

use super::skill_runtime::SkillRuntime;
use super::stat_buff_spec::StatBuffSpec;
use super::stat_stages_spec::StatStagesSpec;
use super::status_effect_spec::StatusEffectSpec;

/// 精灵运行时状态。
///
/// JSON 契约与 Dart `PetRuntime` 对齐（含六维、能力等级、一次性修正等全字段）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PetRuntime {
    pub id: String,
    pub name: String,
    pub max_hp: i32,
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
    pub energy: i32,
    /// 能量上限（2026-09-02 补：在线页与 AI/Android 一致展示 x/y）。
    ///
    /// P1-1 修复：Dart 参考端 `PetRuntime.toJson` 不含此键，Rust 反序列化
    /// Dart 载荷时缺键直接失败——加缺省兜底，默认值 10 与引擎侧
    /// `TraitRegistry::energy_cap_for` 的无特性兜底一致（领袖特性 999 等
    /// 特例由 Rust 端自行下发真实值，本默认仅用于解析旧端载荷）。
    #[serde(default = "default_energy_cap")]
    pub energy_cap: i32,
    /// 特性名（2026-09-02 补：在线精灵卡展示特性行）。
    ///
    /// P1-1 修复：Dart 不下发此键，缺省 None（Dart 端忽略 Rust 多输出的键，
    /// 双向兼容）。
    #[serde(default)]
    pub trait_name: Option<String>,
    pub types: Vec<String>,
    pub skills: Vec<SkillRuntime>,
    /// **实战六维**（含特性条件加成 + buff/能力等级；ADR-294 面板投影）。
    ///
    /// 与上面的 `attack/magic_attack/...`（基础值）并存：面板展示优先消费本字段，
    /// 旧端忽略未知键。缺省 None = 旧服务端未下发 → 回退基础六维。
    #[serde(default)]
    pub stats_effective: Option<super::PreviewStatsSpec>,
    /// 等级。
    ///
    /// 缺省兜底：Dart 参考端 `fromJson` 容忍缺键（`level ?? 100`），Rust 侧
    /// 经 `default_level` 对齐同一兜底，避免 Dart→Rust 方向因缺 `level` 键
    /// 直接反序列化失败（与上方 `energy_cap` 的 P1-1 修复同源）。
    #[serde(default = "default_level")]
    pub level: i32,
    pub stat_stages: StatStagesSpec,
    pub stat_buffs: Vec<StatBuffSpec>,
    /// 特性增益（特性名 → 层数，2026-09-21 补，DBT-ENGINE-005 ③a）：
    /// 本地对战（FFI/WASM `state_to_json`）一直下发，在线对战此前缺失 ⇒
    /// 在线页看不到「专注力 物攻+100%」这类 chip。
    /// 缺省兜底：旧服务端/旧端载荷缺键 → 空 map（向后兼容，L1-012）。
    #[serde(default)]
    pub trait_buffs: std::collections::HashMap<String, i32>,
    /// 特性增益展示文本（特性名 → 「物攻+100%」等规范写法，2026-09-21 补）。
    /// 缺省空 map = 旧服务端未下发 → UI 回退「名称×层数」。
    #[serde(default)]
    pub trait_buff_labels: std::collections::HashMap<String, String>,
    pub status_effects: Vec<StatusEffectSpec>,
    pub is_leader_transformed: bool,
    pub retains_leader_traits: bool,
    pub fainted: bool,
    pub form_name: Option<String>,
    pub next_skill_cost_delta: Option<i32>,
    pub next_attack_cost_delta: Option<i32>,
    pub next_attack_power_flat_bonus: Option<i32>,
}

/// 能量上限缺省值：与引擎侧 `TraitRegistry::energy_cap_for` 无特性兜底一致。
fn default_energy_cap() -> i32 {
    10
}

/// 等级缺省值（对齐 Dart fromJson `?? 100`；启用原闲置的 default_level 意图）。
fn default_level() -> i32 {
    100
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 构造 Dart 参考端 `PetRuntime.toJson` 的完整 18 键载荷
    /// （无 energy_cap / trait_name，Option 字段按 Dart 习惯可输出 null）。
    fn dart_wire_pet_json() -> serde_json::Value {
        serde_json::json!({
            "id": "pet_1",
            "name": "雪影娃娃",
            "max_hp": 300,
            "hp": 280,
            "attack": 120,
            "magic_attack": 110,
            "defense": 100,
            "magic_defense": 95,
            "speed": 90,
            "energy": 6,
            "types": ["ice", "water"],
            "skills": [],
            "level": 60,
            "stat_stages": {
                "attack": 1,
                "magic_attack": 0,
                "defense": -1,
                "magic_defense": 0,
                "speed": 0,
                "power": 0
            },
            "stat_buffs": [],
            "status_effects": [{"type": "burn", "stacks": 2}],
            "is_leader_transformed": false,
            "retains_leader_traits": false,
            "fainted": false,
            "form_name": null,
            "next_skill_cost_delta": null,
            "next_attack_cost_delta": null,
            "next_attack_power_flat_bonus": null
        })
    }

    /// P1-1 回归：Dart wire 格式（无 energy_cap / trait_name 键）反序列化成功。
    /// 此前 energy_cap 必填导致 Dart→Rust 方向解析 BattleState 必然失败。
    #[test]
    fn deserializes_dart_wire_without_energy_cap() {
        let pet: PetRuntime =
            serde_json::from_value(dart_wire_pet_json()).expect("应解析 Dart wire 格式");
        assert_eq!(pet.energy_cap, 10, "缺省能量上限应为 10（对齐 energy_cap_for 兜底）");
        assert_eq!(pet.trait_name, None, "缺省特性名应为 None");
        assert_eq!(pet.energy, 6);
        assert_eq!(pet.hp, 280);
    }

    /// 等级缺省回归：Dart 端容忍缺 `level`（`fromJson ?? 100`），Rust 侧
    /// `default_level` 对齐同一兜底——缺键应解析为 100，而非直接失败。
    #[test]
    fn deserializes_dart_wire_without_level() {
        let mut wire = dart_wire_pet_json();
        wire.as_object_mut()
            .expect("载荷应为对象")
            .remove("level");
        let pet: PetRuntime =
            serde_json::from_value(wire).expect("缺 level 应可解析（缺省兜底）");
        assert_eq!(pet.level, 100, "缺省等级应为 100（对齐 Dart `?? 100`）");
    }

    /// Rust 序列化携带 energy_cap / trait_name（新端展示消费）；
    /// Dart 端忽略未知键，向后兼容。
    #[test]
    fn serializes_with_energy_cap_and_trait_name() {
        let pet = PetRuntime {
            id: "pet_1".to_string(),
            name: "雪影娃娃".to_string(),
            max_hp: 300,
            hp: 280,
            attack: 120,
            magic_attack: 110,
            defense: 100,
            magic_defense: 95,
            speed: 90,
            energy: 6,
            energy_cap: 10,
            trait_name: Some("抓到你了".to_string()),
            types: vec!["ice".to_string()],
            stats_effective: None,
            skills: vec![],
            level: 60,
            stat_stages: Default::default(),
            stat_buffs: vec![],
            trait_buffs: Default::default(),
            trait_buff_labels: Default::default(),
            status_effects: vec![],
            is_leader_transformed: false,
            retains_leader_traits: false,
            fainted: false,
            form_name: None,
            next_skill_cost_delta: None,
            next_attack_cost_delta: None,
            next_attack_power_flat_bonus: None,
        };
        let json = serde_json::to_value(&pet).unwrap();
        assert_eq!(json["energy_cap"], 10);
        assert_eq!(json["trait_name"], "抓到你了");
        // Dart 基础 18 键仍然在位（Dart 端可正常解析其余字段）
        for key in ["id", "name", "max_hp", "hp", "energy", "level", "types"] {
            assert!(json.get(key).is_some(), "缺少 Dart 基础键 {key}");
        }
    }

    /// round-trip：Rust 全字段序列化→反序列化保持等价。
    #[test]
    fn round_trip() {
        let pet: PetRuntime = serde_json::from_value(dart_wire_pet_json()).unwrap();
        let json = serde_json::to_value(&pet).unwrap();
        let back: PetRuntime = serde_json::from_value(json).unwrap();
        assert_eq!(back.energy_cap, 10);
        assert_eq!(back.trait_name, None);
        assert_eq!(back.hp, pet.hp);
        assert_eq!(back.status_effects.len(), 1);
    }
}