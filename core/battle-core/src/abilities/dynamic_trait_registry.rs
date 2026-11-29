use std::collections::HashMap;

use super::r#trait::Trait;
use super::scripted_trait::schema::TraitsConfig;
use super::scripted_trait::ScriptedTrait;
use super::trait_registry::TraitRegistry;

/// 动态特性注册表。
///
/// 与 [TraitRegistry] 的区别：
/// - [TraitRegistry] 在编译期/初始化时注册，运行时只读查询
/// - [DynamicTraitRegistry] 支持运行时动态注册/注销特性
///
/// 用于需要动态加载特性插件的场景（如热更新）。
pub struct DynamicTraitRegistry {
    traits: HashMap<String, Box<dyn Trait>>,
}

impl DynamicTraitRegistry {
    /// 创建空的动态特性注册表。
    pub fn new() -> Self {
        Self {
            traits: HashMap::new(),
        }
    }

    /// 动态注册一个特性。
    pub fn register(&mut self, name: &str, trait_impl: Box<dyn Trait>) {
        self.traits.insert(name.to_string(), trait_impl);
    }

    /// 从 traits.json 批量注册声明式脚本特性（P1：对齐 Dart pack_loader._loadTraits）。
    ///
    /// 解析失败返回 Err（不部分注册）；兼容矩阵不匹配的 trigger 已在 schema 解析期
    /// 丢弃并告警。返回注册成功的特性数。
    pub fn load_traits_json(&mut self, traits_json: &str) -> Result<usize, String> {
        let config = TraitsConfig::from_json(traits_json)?;
        let mut count = 0usize;
        for trait_cfg in config.traits {
            // 先取 name 再 move trait_cfg（避免借用冲突）。
            let name = trait_cfg.name.clone();
            self.register(&name, Box::new(ScriptedTrait::from_config(trait_cfg)));
            count += 1;
        }
        Ok(count)
    }

    /// 动态注销一个特性。
    pub fn unregister(&mut self, name: &str) {
        self.traits.remove(name);
    }

    /// 按特性名解析特性实例。
    pub fn resolve(&self, name: &str) -> Option<&dyn Trait> {
        self.traits.get(name).map(|b| b.as_ref())
    }

    /// 冻结当前注册表为不可变的 [TraitRegistry]。
    pub fn freeze(&self) -> TraitRegistry {
        let mut registry = TraitRegistry::new();
        for (name, _t) in &self.traits {
            // 注意：这里需要 clone trait，但 Trait 是 trait object，
            // 实际使用时需确保 Trait 实现了 Clone 或使用 Arc。
            // 当前为骨架实现，直接 move 语义不可行，需调用方自行处理。
            registry.register(name, Box::new(PlaceholderTrait));
        }
        registry
    }
}

impl Default for DynamicTraitRegistry {
    fn default() -> Self {
        Self::new()
    }
}

/// 占位特性（用于 freeze 时的临时填充）。
struct PlaceholderTrait;
impl Trait for PlaceholderTrait {}