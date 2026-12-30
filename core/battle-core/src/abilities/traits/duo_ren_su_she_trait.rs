use crate::abilities::r#trait::Trait;

/// 多人宿舍 — 能量可以超过默认上限（返回999，实际无上限）。
pub struct DuoRenSuSheTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DuoRenSuSheTrait);

impl Trait for DuoRenSuSheTrait {
    crate::balance::bind_handler!();
    fn energy_cap(&self) -> i32 {
        self.bound_rules().param_i32(511, 999)
    }
}
