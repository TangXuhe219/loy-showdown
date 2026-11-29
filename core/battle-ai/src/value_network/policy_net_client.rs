//! policy 头 ONNX 推理客户端（ADR-242 方案 A · 根层先验）。
//!
//! 与 [`crate::value_network::ValueNetClient`]（标量胜率）平行的 61 槽 logits 通道：
//! **不扩张 ValueNetClient 契约**（ADR-242 §4.2）。输出 = policy_head 原始 logits
//! （未 softmax）——候选内 softmax 是消费方（MCTS 根层先验）的职责，掩码即训练
//! 分布语义（L1-019：policy 只在 ActionPruner 裁剪后候选上训练过）。
//!
//! 验收 = 导出侧 onnxruntime 对拍（`tools/ml/export_student_policy_onnx.py`，
//! max_diff < 1e-5）；`load_checked` 加载时用全零向量试跑并锁定
//! 「输入维度 + 输出槽位数」双契约，错配直接报错（不静默输出均匀 logits）。

#[cfg(feature = "value-net")]
use tract_onnx::prelude::*;

/// policy 头推理客户端抽象接口（ADR-242 §4.2）。
///
/// 输入 = `StateEncoder::encode(state, acting_side)` 特征（全知口径，与 teacher
/// 标签同源）；输出 = `[ACTION_SLOT_COUNT]` 原始 logits。失败语义：推理异常时
/// 返回**空 Vec**，调用方按「无先验」降级（先验是软引导，缺先验不改变合法性）。
pub trait PolicyNetClient {
    /// 61 槽原始 logits（未 softmax；长度 = ACTION_SLOT_COUNT）。
    fn logits(&self, features: &[f64]) -> Vec<f64>;
}

/// tract ONNX policy 头客户端（单文件内联权重，opset 18）。
///
/// `load_checked` 用全零向量试跑锁定维度契约：输入 `expected_dim`、输出
/// `expected_slots`（= [`battle_core::models::battle_action::ACTION_SLOT_COUNT`]）。
#[cfg(feature = "value-net")]
pub struct TractPolicyNetClient {
    model: std::sync::Mutex<SimplePlan<TypedFact, Box<dyn TypedOp>, TypedModel>>,
    expected_dim: usize,
    expected_slots: usize,
}

#[cfg(feature = "value-net")]
impl TractPolicyNetClient {
    /// 带双维度守卫的加载：加载后立即用全零向量试跑，错配直接报错。
    pub fn load_checked(model_path: &str, expected_dim: usize, expected_slots: usize) -> Result<Self, String> {
        let client = Self {
            model: std::sync::Mutex::new(Self::build_runnable(model_path)?),
            expected_dim,
            expected_slots,
        };
        client.forward(&vec![0.0; expected_dim])?;
        Ok(client)
    }

    fn build_runnable(model_path: &str) -> Result<SimplePlan<TypedFact, Box<dyn TypedOp>, TypedModel>, String> {
        tract_onnx::onnx()
            .model_for_path(model_path)
            .map_err(|e| format!("加载 ONNX 失败 {model_path}: {e}"))?
            .into_optimized()
            .map_err(|e| format!("ONNX 优化失败: {e}"))?
            .into_runnable()
            .map_err(|e| format!("构建推理计划失败: {e}"))
    }

    fn forward(&self, features: &[f64]) -> Result<Vec<f64>, String> {
        if features.len() != self.expected_dim {
            return Err(format!(
                "特征维度 {} 与模型契约 {} 不一致（拒绝推理，避免静默均匀先验）",
                features.len(),
                self.expected_dim
            ));
        }
        let data: Vec<f32> = features.iter().map(|&v| v as f32).collect();
        let input: Tensor = tract_ndarray::Array2::from_shape_vec((1, self.expected_dim), data)
            .map_err(|e| format!("构造输入张量失败: {e}"))?
            .into();
        let mut model = self
            .model
            .lock()
            .map_err(|_| "policy 网模型锁中毒".to_string())?;
        let result = model
            .run(tvec!(input.into()))
            .map_err(|e| format!("ONNX 推理失败: {e}"))?;
        let out = result[0]
            .to_array_view::<f32>()
            .map_err(|e| format!("读取输出失败: {e}"))?;
        if out.len() != self.expected_slots {
            return Err(format!(
                "输出槽位 {} 与模型契约 {} 不一致",
                out.len(),
                self.expected_slots
            ));
        }
        Ok(out.iter().map(|&v| v as f64).collect())
    }
}

#[cfg(feature = "value-net")]
impl PolicyNetClient for TractPolicyNetClient {
    fn logits(&self, features: &[f64]) -> Vec<f64> {
        // 失败降级 = 空 Vec（无先验）：先验是软引导，推理异常不阻断对局；
        // 维度错配属部署错误，靠 load_checked 在启动期拦截，此处只兜运行时异常。
        self.forward(features).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(feature = "value-net")]
    fn fixture_model() -> Option<String> {
        let root = env!("CARGO_MANIFEST_DIR");
        let path = format!(
            "{root}/../../tools/ml/models/teacher_student_v3_3008_3648658ca_20261031/policy_net.onnx"
        );
        std::path::Path::new(&path).exists().then_some(path)
    }

    /// 维度守卫：输入 3008/槽位 61 契约加载成功；错 dim / 错 slots 拒绝。
    #[cfg(feature = "value-net")]
    #[test]
    fn checked_load_accepts_matching_and_rejects_mismatch() {
        let Some(path) = fixture_model() else { return };
        assert!(TractPolicyNetClient::load_checked(&path, 3008, 61).is_ok());
        assert!(TractPolicyNetClient::load_checked(&path, 3009, 61).is_err());
        assert!(TractPolicyNetClient::load_checked(&path, 3008, 60).is_err());
    }

    /// 失败降级语义：路径不存在 → load 失败（启动期拦截）；契约内推理输出定长。
    #[cfg(feature = "value-net")]
    #[test]
    fn missing_file_rejected_and_inference_deterministic() {
        let Some(path) = fixture_model() else { return };
        assert!(TractPolicyNetClient::load_checked("Z:/definitely-missing.onnx", 3008, 61).is_err());
        let client = TractPolicyNetClient::load_checked(&path, 3008, 61).unwrap();
        let a = client.logits(&vec![0.0; 3008]);
        let b = client.logits(&vec![0.0; 3008]);
        assert_eq!(a.len(), 61);
        assert_eq!(a, b, "同输入推理必须逐位一致（确定性先验前提）");
    }
}
