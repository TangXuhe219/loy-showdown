//! 环境指数折叠核心（ADR-133，2026-10-16）——纯函数，零 DB / 零 IO。
//!
//! 输入 = 环境分布权重（防守组合的出现占比，服务端按窗口聚合产出；本模块只关心
//! 「哪些防守组合多、多重」），输出 = 171 属性组合的双指数。
//! 公式（ADR-133 §3.3，2026-10-16 用户拍板主案）：
//! - **环境压制** `pressure_raw(c) = Σ_d w(d) × stab_best(c→d)`——对着主流好不好打；
//! - **环境联防** `counter_raw(c) = Σ_d w(d) × [stab_best(c→d) − stab_best(d→c)]`——
//!   打对方越痛、被对方 STAB 打越轻得正分（火系热门时水对火 = 2.0 − 0.5 = +1.5，
//!   正是「抵抗火系且克制火系更值钱」的形式化）；
//! - 展示分 = 当窗口 171 组合内百分位（并列取平均名次，[`pet_rating`] 同公式）。
//!
//! 权重内部按 Σw 归一（调用方权重可为计数/占比，口径统一为「每单位环境权重」）；
//! 权重全空 → raw 全 0、score 全 50（消费端有样本闸，正常不呈现）。
//!
//! 合规：✅ L1-016/L1-018（指数公式唯一实现，端侧零计算）、L2-004（纯函数可独立单测）。

use crate::element_type::ElementType;
use crate::pet_rating::{TypeComboRow, percentile_rank};
use crate::type_chart::stab_best_multiplier;

/// 环境分布权重行：防守组合（属性英文名 1~2 个）+ 窗口内出现权重（计数即权重，内部归一）。
#[derive(Debug, Clone)]
pub struct EnvWeight {
    pub defend_types: Vec<String>,
    pub weight: f64,
}

/// 单组合环境指数（raw = 折叠原始值；score = 当窗口 171 组合百分位 0~100）。
#[derive(Debug, Clone)]
pub struct ComboEnvScore {
    pub key: String,
    pub types: Vec<String>,
    pub pressure_raw: f64,
    pub counter_raw: f64,
    pub pressure_score: i32,
    pub counter_score: i32,
}

/// 解析属性名集 → ElementType 集（丢弃未知名，与 [`crate::pet_rating`] 脏值口径一致）。
fn parse_types(names: &[String]) -> Vec<ElementType> {
    names.iter().filter_map(|n| ElementType::from_name(n)).collect()
}

/// 折叠 171 组合双指数（`universe` 由 [`type_combo_universe`] 产出，调用方复用同一张表）。
pub fn env_indices(universe: &[TypeComboRow], weights: &[EnvWeight]) -> Vec<ComboEnvScore> {
    let defend_parsed: Vec<(Vec<ElementType>, f64)> = weights
        .iter()
        .map(|w| (parse_types(&w.defend_types), w.weight))
        .filter(|(t, w)| !t.is_empty() && *w > 0.0)
        .collect();
    let total_w: f64 = defend_parsed.iter().map(|(_, w)| *w).sum();

    let mut rows: Vec<ComboEnvScore> = Vec::with_capacity(universe.len());
    let mut pressure_raws: Vec<f64> = Vec::with_capacity(universe.len());
    let mut counter_raws: Vec<f64> = Vec::with_capacity(universe.len());
    for combo in universe {
        let attack = parse_types(&combo.types);
        let (mut p, mut c) = (0.0f64, 0.0f64);
        for (defend, w) in &defend_parsed {
            let mine = stab_best_multiplier(&attack, defend);
            let theirs = stab_best_multiplier(defend, &attack);
            p += w * mine;
            c += w * (mine - theirs);
        }
        let (p, c) = if total_w > 0.0 { (p / total_w, c / total_w) } else { (p, c) };
        pressure_raws.push(p);
        counter_raws.push(c);
        rows.push(ComboEnvScore {
            key: combo.key.clone(),
            types: combo.types.clone(),
            pressure_raw: p,
            counter_raw: c,
            pressure_score: 0,
            counter_score: 0,
        });
    }
    for (i, row) in rows.iter_mut().enumerate() {
        row.pressure_score = percentile_rank(&pressure_raws, pressure_raws[i]).round() as i32;
        row.counter_score = percentile_rank(&counter_raws, counter_raws[i]).round() as i32;
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pet_rating::type_combo_universe;

    fn row<'a>(rows: &'a [ComboEnvScore], key: &str) -> &'a ComboEnvScore {
        rows.iter().find(|r| r.key == key).unwrap()
    }

    /// 火系热门环境（ADR-133 §3.3 走查例）：水 = 抗火且克火（2.0 − 0.5 = +1.5）双高；
    /// 草 = 被火克且打火弱（0.5 − 2.0 = −1.5）双低。
    #[test]
    fn fire_meta_water_high_grass_low() {
        let universe = type_combo_universe();
        let rows = env_indices(&universe, &[EnvWeight { defend_types: vec!["fire".into()], weight: 1.0 }]);
        let water = row(&rows, "water");
        let grass = row(&rows, "grass");
        assert!((water.pressure_raw - 2.0).abs() < 1e-9, "水压火：{}", water.pressure_raw);
        assert!((water.counter_raw - 1.5).abs() < 1e-9, "水联防：{}", water.counter_raw);
        assert!((grass.pressure_raw - 0.5).abs() < 1e-9, "草压火：{}", grass.pressure_raw);
        assert!((grass.counter_raw - (-1.5)).abs() < 1e-9, "草联防：{}", grass.counter_raw);
        assert!(water.pressure_score > grass.pressure_score);
        assert!(water.counter_score > grass.counter_score);
    }

    /// 权重计数归一：整数倍缩放权重不改 raw（口径 = 每单位环境权重）。
    #[test]
    fn weights_normalized_scale_invariant() {
        let universe = type_combo_universe();
        let w1 = env_indices(&universe, &[EnvWeight { defend_types: vec!["fire".into()], weight: 1.0 }]);
        let w10 = env_indices(&universe, &[EnvWeight { defend_types: vec!["fire".into()], weight: 10.0 }]);
        for (a, b) in w1.iter().zip(w10.iter()) {
            assert!((a.pressure_raw - b.pressure_raw).abs() < 1e-9);
            assert!((a.counter_raw - b.counter_raw).abs() < 1e-9);
        }
    }

    /// 双属性防守面参与折叠（复合倍率进权重桶）+ 行数/键与宇宙一致。
    #[test]
    fn dual_defense_and_shape() {
        let universe = type_combo_universe();
        let rows = env_indices(&universe, &[EnvWeight { defend_types: vec!["fire".into(), "grass".into()], weight: 3.0 }]);
        assert_eq!(rows.len(), 171);
        // fire/grass 复合防守面：水打它 = 2(火)×2(草)？否——草抗水 0.5、火被水 2 → 1.0；
        // 择优攻击面里飞行/毒等双克面更高，故水行 raw 应 < 顶格组合。断言方向性：
        let water = row(&rows, "water");
        assert!(water.pressure_raw > 0.0);
        assert!(rows.iter().any(|r| r.pressure_raw > water.pressure_raw), "存在更优打击面");
    }
}
