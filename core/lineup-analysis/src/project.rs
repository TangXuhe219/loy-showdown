//! 投影：应用建议后的队伍指标变化（before/after）。
//!
//! 实际实现效果：
//! - 只投影可被引擎直接应用的配置类 patch（性格/个体/血脉/技能）；
//! - `pet_swap` 不参与投影（换宠改变依据，必须应用后重新分析），在 notes 显式说明；
//! - 投影不是承诺：它是同一静态口径下的重算，不含对局模拟（DBT-ANALYSIS-003）。

use crate::model::{LineupAnalysisInput, Optimization, Projection};
use crate::patch;

pub fn build(input: &LineupAnalysisInput, optimizations: &[Optimization]) -> Projection {
    let before = patch::projection_stats(input);
    let patches: Vec<serde_json::Value> = optimizations
        .iter()
        .filter(|o| o.category != "pet_swap")
        .map(|o| o.patch.clone())
        .collect();
    let skipped_pet_swap = optimizations.iter().any(|o| o.category == "pet_swap");
    let (after_input, applied, mut notes) = patch::apply_all(input, &patches);
    let after = patch::projection_stats(&after_input);
    if skipped_pet_swap {
        notes.push("精灵替换不参与投影（需应用后重新分析）".to_string());
    }
    if applied == 0 && !optimizations.is_empty() {
        notes.push("没有可投影的配置类建议".to_string());
    }
    Projection {
        applied,
        before,
        after,
        notes,
    }
}
