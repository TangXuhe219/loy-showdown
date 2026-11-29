use crate::abilities::r#trait::Trait;

/// 多人宿舍 — 能量可以超过默认上限（返回999，实际无上限）。
pub struct DuoRenSuSheTrait;

impl Trait for DuoRenSuSheTrait {
    fn energy_cap(&self) -> i32 {
        999
    }
}