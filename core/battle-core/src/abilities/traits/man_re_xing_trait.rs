use crate::abilities::r#trait::Trait;

/// 慢热型 — 初始能量为0，入场前己方精灵每成功应对1次，回复5能量。
pub struct ManReXingTrait;

impl Trait for ManReXingTrait {
    fn initial_energy(&self) -> i32 {
        0
    }
}