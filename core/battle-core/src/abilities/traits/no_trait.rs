use super::super::r#trait::Trait;

/// 空特性（默认实现）。
///
/// 所有触发点均为空操作。未注册的特性名称回退到此实现。
pub struct NoTrait;

impl Trait for NoTrait {}