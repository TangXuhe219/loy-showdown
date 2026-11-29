//! 引擎规则能力导出（ADR-368 批 1.2）。
//!
//! 从 `TraitRegistry` / `SkillEffectRegistry` 的实际实现收集 `rule_capabilities()`，
//! 输出 `rule_capabilities.json` 供配队/对局分析消费。**不是**从中文描述解析。
//!
//! 用法：
//!   cargo run -p battle-core --bin dump_rule_capabilities -- <out.json>

use std::fs;

use battle_core::abilities::skill_effect_registry::SkillEffectRegistry;
use battle_core::abilities::trait_registry::TraitRegistry;

fn main() {
    let out = std::env::args().nth(1);
    let traits_reg = TraitRegistry::default_registry();
    let skills_reg = SkillEffectRegistry::default_registry();

    let mut traits = serde_json::Map::new();
    let mut trait_names = traits_reg.registered_names();
    trait_names.sort_unstable();
    for name in &trait_names {
        let caps = traits_reg.rule_capabilities(name);
        if !caps.is_empty() {
            traits.insert(
                (*name).to_string(),
                serde_json::to_value(caps).expect("RuleCapability 必须可序列化"),
            );
        }
    }

    let mut skills = serde_json::Map::new();
    let mut skill_names = skills_reg.registered_names();
    skill_names.sort_unstable();
    for name in &skill_names {
        let caps = skills_reg.rule_capabilities(name);
        if !caps.is_empty() {
            skills.insert(
                (*name).to_string(),
                serde_json::to_value(caps).expect("RuleCapability 必须可序列化"),
            );
        }
    }

    let payload = serde_json::json!({
        "schema": 1,
        "source": "battle-core TraitRegistry / SkillEffectRegistry（实现级 rule_capabilities）",
        "traits": traits,
        "skills": skills,
        "counts": {
            "traits_total": trait_names.len(),
            "traits_with_capabilities": traits.len(),
            "skills_total": skill_names.len(),
            "skills_with_capabilities": skills.len(),
        }
    });
    let text = serde_json::to_string_pretty(&payload).expect("payload 必须可序列化");
    match out {
        Some(path) => {
            fs::write(&path, format!("{text}\n")).expect("写规则能力文件失败");
            eprintln!("[rule-capabilities] wrote {path}");
        }
        None => println!("{text}"),
    }
}
