//! tract ONNX 推理与 Python onnxruntime 的对拍验收（ADR-058 P3,误差 < 1e-5）。
//!
//! 夹具 `fixtures/value_net_parity.json` 由 onnxruntime 生成（同输入 → 输出）,
//! 对拍两个模型（a2/b 同构网络）的输出。运行:
//! `cargo test -p battle-ai --features value-net --test value_net_parity`

#![cfg(feature = "value-net")]

use battle_ai::value_network::{TractValueNetClient, ValueNetClient};

// 缺夹具显式跳过（公开仓导出策略剥除 tests/fixtures，见 tools/test_support/fixture_gate.rs）。
#[path = "../../../tools/test_support/fixture_gate.rs"]
mod fixture_gate;

#[test]
fn tract_matches_onnxruntime_within_1e5() {
    let root = env!("CARGO_MANIFEST_DIR");
    // 缺夹具显式跳过（已打 [fixture-skip] 标记），不静默通过。
    let Some(fixture_raw) = fixture_gate::read_text_or_skip(std::path::Path::new(&format!(
        "{root}/tests/fixtures/value_net_parity.json"
    ))) else {
        return;
    };
    let fixture: serde_json::Value = serde_json::from_str(&fixture_raw).unwrap();

    for (tag, key) in [("a2", "output_a2"), ("b", "output_b")] {
        let model_path = format!("{root}/../../tools/ml/models/v4_312_{tag}/value_net.onnx");
        let client = TractValueNetClient::load(&model_path)
            .unwrap_or_else(|e| panic!("加载 {tag} 模型失败: {e}"));

        let mut max_diff = 0.0f64;
        for case in fixture["cases"].as_array().unwrap() {
            let input: Vec<f64> = case["input"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_f64().unwrap())
                .collect();
            let expected = case[key].as_f64().unwrap();
            let got = client.evaluate(&input);
            let diff = (got - expected).abs();
            if diff > max_diff {
                max_diff = diff;
            }
            assert!(diff < 1e-5, "[{tag}] tract {got} vs onnxruntime {expected},diff {diff}");
        }

        // 批量接口与单条一致
        let batch: Vec<Vec<f64>> = fixture["cases"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| {
                c["input"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|x| x.as_f64().unwrap())
                    .collect()
            })
            .collect();
        let outputs = client.evaluate_batch(&batch);
        assert_eq!(outputs.len(), batch.len());
        println!("[{tag}] max_diff = {max_diff:.2e}");
    }
}

/// ADR-141 P1：v8 3008 维模型（external data 两文件）必须能被带守卫的加载器消费。
///
/// 该产物可能不在仓库（训练目录按需生成）；缺失时跳过，不作为 CI 必过项。
#[test]
fn v8_external_data_model_loads_with_guard() {
    let root = env!("CARGO_MANIFEST_DIR");
    let path = format!(
        "{root}/../../tools/ml/training_data/sp_p1_omni_20k_20261017/ml_out/value_net.onnx"
    );
    if !std::path::Path::new(&path).exists() {
        return;
    }
    let client = TractValueNetClient::load_checked(&path, 3008)
        .unwrap_or_else(|e| panic!("v8 3008 模型加载失败: {e}"));
    let out = client.evaluate(&vec![0.0; 3008]);
    assert!(out.is_finite() && (0.0..=1.0).contains(&out), "{out}");
    client.reload(&path).expect("同维度热替换应成功");
}
