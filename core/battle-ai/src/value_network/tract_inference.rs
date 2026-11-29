//! tract ONNX 推理（ADR-058 AD-5 / P3）。
//!
//! 取代本文件 2026-09-01 的「TFLite 骨架不接线」旧决策——以 **ADR-058 为准**：
//! 新架构推理消费 **单文件 ONNX**（内联权重;`tools/ml/train_value_net.py` 导出后
//! 以 `onnx.save_model(..., save_as_external_data=False)` 内联）。
//!
//! 验收 = 与 Python onnxruntime 同输入输出对拍,误差 < 1e-5
//! （`tests/value_net_parity.rs`,feature `value-net` 下运行）。

use crate::value_network::ValueNetClient;
use tract_onnx::prelude::*;

type Runnable = SimplePlan<TypedFact, Box<dyn TypedOp>, TypedModel>;

/// tract ONNX 价值网推理客户端。
///
/// 输入维度由训练侧约定（v5-312 / v8-3008）；`load_checked` 会在加载时用全零
/// 向量试跑并锁定维度契约，`reload` 按同一契约热替换权重。
/// 输出 = 己方胜率 [0,1]（导出时已包装 Sigmoid）。
/// 批量接口一次前向摊薄推理开销。`&self` 语义经内部锁实现（[ValueNetClient] 契约）。
pub struct TractValueNetClient {
    model: std::sync::Mutex<Runnable>,
    /// 维度契约（None = 旧 `load` 未校验口径，仅调试/兼容用）。
    expected_dim: Option<usize>,
}

impl TractValueNetClient {
    /// 加载单文件 ONNX（opset 17,输入 [batch,N] 动态批），**不做维度校验**。
    ///
    /// 生产消费请用 [`Self::load_checked`]：错配模型在旧口径下会静默输出 0.5。
    pub fn load(model_path: &str) -> Result<Self, String> {
        Ok(Self {
            model: std::sync::Mutex::new(Self::build_runnable(model_path)?),
            expected_dim: None,
        })
    }

    /// 带维度守卫的加载：加载后立即用全零向量试跑，错配直接报错。
    pub fn load_checked(model_path: &str, expected_dim: usize) -> Result<Self, String> {
        let client = Self {
            model: std::sync::Mutex::new(Self::build_runnable(model_path)?),
            expected_dim: Some(expected_dim),
        };
        client.forward(&[vec![0.0; expected_dim]])?;
        Ok(client)
    }

    /// 从内存字节加载（wasm/浏览器无文件系统路径，ADR-179 §四.2）。
    /// 与 [Self::load_checked] 同维度守卫（全零向量试跑锁契约）；`model_for_read` +
    /// Cursor 与文件路径加载同语义（单文件内联权重 ONNX）。
    pub fn load_from_bytes_checked(bytes: &[u8], expected_dim: usize) -> Result<Self, String> {
        let mut cursor = std::io::Cursor::new(bytes);
        let model = tract_onnx::onnx()
            .model_for_read(&mut cursor)
            .map_err(|e| format!("加载 ONNX 字节失败: {e}"))?
            .into_optimized()
            .map_err(|e| format!("ONNX 优化失败: {e}"))?
            .into_runnable()
            .map_err(|e| format!("构建推理计划失败: {e}"))?;
        let client = Self {
            model: std::sync::Mutex::new(model),
            expected_dim: Some(expected_dim),
        };
        client.forward(&[vec![0.0; expected_dim]])?;
        Ok(client)
    }

    /// 热替换权重：新模型先按同一维度契约试跑，失败保留旧模型（原子语义）。
    pub fn reload(&self, model_path: &str) -> Result<(), String> {
        let next = Self {
            model: std::sync::Mutex::new(Self::build_runnable(model_path)?),
            expected_dim: self.expected_dim,
        };
        if let Some(dim) = self.expected_dim {
            next.forward(&[vec![0.0; dim]])?;
        }
        let mut guard = self
            .model
            .lock()
            .map_err(|_| "价值网模型锁中毒".to_string())?;
        *guard = next
            .model
            .into_inner()
            .map_err(|_| "新模型锁中毒".to_string())?;
        Ok(())
    }

    pub fn expected_dim(&self) -> Option<usize> {
        self.expected_dim
    }

    fn build_runnable(model_path: &str) -> Result<Runnable, String> {
        tract_onnx::onnx()
            .model_for_path(model_path)
            .map_err(|e| format!("加载 ONNX 失败 {model_path}: {e}"))?
            .into_optimized()
            .map_err(|e| format!("ONNX 优化失败: {e}"))?
            .into_runnable()
            .map_err(|e| format!("构建推理计划失败: {e}"))
    }

    fn forward(&self, batch: &[Vec<f64>]) -> Result<Vec<f64>, String> {
        if batch.is_empty() {
            return Ok(Vec::new());
        }
        let n = batch.len();
        let dim = batch[0].len();
        if let Some(expected) = self.expected_dim {
            if dim != expected {
                return Err(format!(
                    "特征维度 {dim} 与模型契约 {expected} 不一致（拒绝推理，避免静默 0.5）"
                ));
            }
        }
        let mut data = Vec::with_capacity(n * dim);
        for row in batch {
            if row.len() != dim {
                return Err("批量输入维度不一致".into());
            }
            data.extend(row.iter().map(|&v| v as f32));
        }
        let input: Tensor = tract_ndarray::Array2::from_shape_vec((n, dim), data)
            .map_err(|e| format!("构造输入张量失败: {e}"))?
            .into();
        let mut model = self
            .model
            .lock()
            .map_err(|_| "价值网模型锁中毒".to_string())?;
        let result = model
            .run(tvec!(input.into()))
            .map_err(|e| format!("ONNX 推理失败: {e}"))?;
        let out = result[0]
            .to_array_view::<f32>()
            .map_err(|e| format!("读取输出失败: {e}"))?;
        Ok(out.iter().map(|&v| v as f64).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_model() -> Option<String> {
        let root = env!("CARGO_MANIFEST_DIR");
        let path = format!("{root}/../../tools/ml/models/v4_312_a2/value_net.onnx");
        std::path::Path::new(&path).exists().then_some(path)
    }

    #[test]
    fn checked_load_accepts_matching_dim_and_rejects_mismatch() {
        let Some(path) = fixture_model() else {
            return;
        };
        assert!(TractValueNetClient::load_checked(&path, 312).is_ok());
        let err = match TractValueNetClient::load_checked(&path, 313) {
            Ok(_) => panic!("维度不符必须拒绝加载"),
            Err(e) => e,
        };
        assert!(err.contains("313") || err.contains("维度"), "{err}");
    }

    #[test]
    fn checked_load_rejects_missing_file() {
        assert!(TractValueNetClient::load_checked("Z:/definitely-missing.onnx", 312).is_err());
    }

    #[test]
    fn failed_reload_keeps_old_model() {
        let Some(path) = fixture_model() else {
            return;
        };
        let client = TractValueNetClient::load_checked(&path, 312).unwrap();
        let before = client.evaluate(&vec![0.0; 312]);
        assert!(client.reload("Z:/definitely-missing.onnx").is_err());
        let after = client.evaluate(&vec![0.0; 312]);
        assert!((before - after).abs() < 1e-12, "{before} vs {after}");
        assert_eq!(client.expected_dim(), Some(312));
    }
}

impl ValueNetClient for TractValueNetClient {
    fn evaluate(&self, features: &[f64]) -> f64 {
        self.forward(&[features.to_vec()])
            .map(|o| o.first().copied().unwrap_or(0.5))
            .unwrap_or(0.5)
    }

    fn evaluate_batch(&self, features_batch: &[Vec<f64>]) -> Vec<f64> {
        self.forward(features_batch)
            .unwrap_or_else(|_| vec![0.5; features_batch.len()])
    }
}
