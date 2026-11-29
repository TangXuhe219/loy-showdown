use super::r#trait::Trait;

/// 特性插件接口。
///
/// 用于将特性实现打包为独立插件，支持动态加载。
/// 每个插件包含一个特性名和对应的 [Trait] 实现。
pub trait TraitPlugin: Send + Sync {
    /// 获取插件提供的特性名。
    fn trait_name(&self) -> &str;

    /// 获取插件提供的特性实例。
    fn create_trait(&self) -> Box<dyn Trait>;
}