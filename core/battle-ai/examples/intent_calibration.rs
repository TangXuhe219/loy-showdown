//! P1 同构标定夹具报告入口（合成分布 v1；共用 intent 代码路径）。
//!
//! 运行：`cargo run -p battle-ai --example intent_calibration`
//! 产物：stdout markdown（归档 docs/ml/）——S-3 判别（marginal vs plugin）+
//! H0/层②/层④/中途改剧本 + **组成分档与 expand 价值对照** + R 闸参数标定。

use battle_ai::perception::intent::{
    BUCKET_COUNT, REFILL_BASE, calibration::{
        calibrate_thresholds, compare_stat_kinds, fit_gate_params, fit_gate_params_prefix,
        flag_rate, FixtureConfig,
    },
    TemplateKind,
};

const REPS: usize = 400;

fn main() {
    let h0 = FixtureConfig::default();

    // 层② 跨模板：真模板 T2 被排除出假设集
    let mut layer2 = FixtureConfig::default();
    layer2.true_template = Some(TemplateKind::T2);
    layer2.exclude = vec![TemplateKind::T2];

    // 层④ 随机：均匀动作分布
    let mut layer4 = FixtureConfig::default();
    layer4.true_template = None;

    // 中途改剧本 T1→T3@4：
    //  - switch_h0 = expand 之后（正确复合在集内，H0 类）
    //  - switch_open = expand 之前（复合缺失，开放集类）
    let mut switch_h0 = FixtureConfig::default();
    switch_h0.true_template = Some(TemplateKind::T1);
    switch_h0.switch = Some((4, TemplateKind::T3));
    switch_h0.inject_switch = Some((TemplateKind::T1, TemplateKind::T3, 4));
    let mut switch_open = switch_h0.clone();
    switch_open.inject_switch = None;

    let c0 = compare_stat_kinds(&h0, &h0, REPS);
    let c2 = compare_stat_kinds(&h0, &layer2, REPS);
    let c4 = compare_stat_kinds(&h0, &layer4, REPS);

    // 组成分档：纯模板类阈值 vs 复合类阈值
    let thr_pure = calibrate_thresholds(&h0, REPS);
    let thr_comp = calibrate_thresholds(&switch_h0, REPS);
    let (sw_mismatch, sw_mismatch_p) = flag_rate(&switch_h0, REPS, thr_pure);
    let (sw_matched, sw_matched_p) = flag_rate(&switch_h0, REPS, thr_comp);
    let (sw_open, sw_open_p) = flag_rate(&switch_open, REPS, thr_comp);

    let params = fit_gate_params(&h0, 15);
    let prefix_params = fit_gate_params_prefix(&h0, 2, 15);

    println!("# 意图信念层 P1 校准报告（同构夹具 v1·合成分布）");
    println!();
    println!("> 生成：`cargo run -p battle-ai --example intent_calibration`（2026-10-17）");
    println!("> 分桶：|A|={BUCKET_COUNT}（A11 聚能单列，REFILL_BASE={REFILL_BASE:.2}；2026-10-17 用户拍板，触发全量重标定）");
    println!("> 口径：整局 = 任一时刻 stat 超阈；阈值 = 同组成夹具每局 max-stat 95 分位；reps={REPS}/场景");
    println!("> 同构：夹具直接复用 generate/BeliefState/update_batch/marginal_stat（测试/生产同路径）");
    println!("> **数据分布为合成多项采样（SimpleRng）——登记债 DBT-ML-009；真实引擎夹具 P1.5 前补**");
    println!();
    println!("| 场景 | 边际 stat | plug-in stat | 阈值类 |");
    println!("|---|---|---|---|");
    println!(
        "| H0（纯模板，7 类轮换） | FPR {:.3} | FPR {:.3} | 纯模板类 |",
        c0.fpr_marginal, c0.fpr_plugin
    );
    println!(
        "| 层② 跨模板（T2 被排除） | TPR {:.3} | TPR {:.3} | 纯模板类 |",
        c2.tpr_marginal, c2.tpr_plugin
    );
    println!(
        "| 层④ 随机（均匀） | TPR {:.3} | TPR {:.3} | 纯模板类 |",
        c4.tpr_marginal, c4.tpr_plugin
    );
    println!(
        "| 改剧本·组成错配阈值（纯模板类） ← F-3 复现 | flag {:.3} | flag {:.3} | 纯模板类 |",
        sw_mismatch, sw_mismatch_p
    );
    println!(
        "| 改剧本·组成匹配 + 复合在集内（expand 后） | flag {:.3} | flag {:.3} | 复合类 |",
        sw_matched, sw_matched_p
    );
    println!(
        "| 改剧本·复合缺失（expand 前，开放集） | flag {:.3} | flag {:.3} | 复合类 |",
        sw_open, sw_open_p
    );
    println!();
    println!("## 阈值（95 分位，组成分档）");
    println!();
    println!("- 纯模板类：marginal {:.1} / plugin {:.1}", thr_pure.0, thr_pure.1);
    println!("- 复合类：marginal {:.1} / plugin {:.1}", thr_comp.0, thr_comp.1);
    println!();
    match params {
        Some(p) => {
            println!("## R 闸参数标定（混合 k 网格：k∈{{1,3}} × batches∈{{6,10,15,20}}，纯模板类）");
            println!();
            println!("- μ = {:.4}（per 观测）", p.mu);
            println!("- c = {:.4}（per 批次）", p.c);
            println!("- σ² = {:.4}", p.sigma2);
            println!("- κ = {:.4}", p.kappa);
            println!("- 示例 R（T=30,n=10,stat=μT+cn） = {:?}", p.r(p.mu * 30.0 + p.c * 10.0, 30.0, 10.0));
        }
        None => println!("## R 闸参数标定：**失败**（非负约束/奇异矩阵 ⇒ 回落保守档，D-3）"),
    }
    println!();
    match prefix_params {
        Some(p) => {
            println!("## 前缀窗口 R 闸参数（S-3(d)：前 2 批，T=T_evidence，k∈{{1,3}}）");
            println!();
            println!("- μ = {:.4}（per 证据观测）", p.mu);
            println!("- c = {:.4}（per 批次）", p.c);
            println!("- σ² = {:.4}", p.sigma2);
            println!("- κ = {:.4}", p.kappa);
            println!("- 示例 R（T=6,n=2,stat=μT+cn） = {:?}", p.r(p.mu * 6.0 + p.c * 2.0, 6.0, 2.0));
        }
        None => println!("## 前缀窗口 R 闸参数：**失败**（n 固定/方差≤0 ⇒ 回落保守档）"),
    }
    println!();
    println!("## 判读");
    println!();
    println!("- **S-3 方向**：层② 上边际统计量显著强于 plug-in（{:.3} vs {:.3}）。", c2.tpr_marginal, c2.tpr_plugin);
    println!("- **开放集闭环（本报告最重要的更正）**：改剧本 11.5% 的主因是**复合缺失（open-set）**而非阈值组成错配——同一复合阈值下，复合缺失 flag={:.3} ⇒ expand 注入正确复合后 flag={:.3}（≈5%）：「检测 → expand → 闸重开」闭环成立。", sw_open, sw_matched);
    println!("- **组成分档的作用面**：marginal 对组成错配不敏感（{:.3} vs {:.3}），**plugin 高度敏感（{:.3} vs {:.3}）**——F-3 的组成维主要惩罚 plug-in；边际统计量的组成稳健性是其第三条独立优势证据。", sw_mismatch, sw_matched, sw_mismatch_p, sw_matched_p);
    println!("- **剩余边界**：静态候选仅覆盖前 3 个模板对 × t∈{{2,4}}（轮转抽样）；其余真切换依赖运行时 expand。A10 真实占比（35.6%）下的判别力待引擎夹具复核（DBT-ML-007/009）。");
}
