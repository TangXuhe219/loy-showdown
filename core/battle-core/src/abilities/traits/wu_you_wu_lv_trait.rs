use crate::abilities::r#trait::Trait;

/// 无忧无虑 — 萌化层数不受限制（纯标记型）。
///
/// 不覆写任何 Trait hook，效果由引擎侧 PetBattleState.moeCap 通过特性名判定。
pub struct WuYouWuLvTrait;

impl Trait for WuYouWuLvTrait {}