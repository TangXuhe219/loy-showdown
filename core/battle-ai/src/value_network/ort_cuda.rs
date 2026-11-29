//! ort（ONNX Runtime）推理后端（ADR-224 P1 · CUDA 正解路线）。
//!
//! 定位：与 [`crate::value_network::TractValueNetClient`]（纯 Rust CPU）并列的
//! **同 trait 可换后端**——实现 [`ValueNetClient`]，可单独使用，也可作为
//! [`crate::value_network::BatchGateway`] 的后端（跨分片聚合大批喂 GPU 的
//! 标准形态，见 ADR-224 §D5）。
//!
//! 动态加载（feature `value-net-ort` = ort crate `load-dynamic`）：不链接
//! 编译期二进制，运行时按 `ORT_DYLIB_PATH` 加载 **GPU 版** `onnxruntime.dll`
//! （如 pip `onnxruntime-gpu` 包 capi 目录内的 DLL）；CUDA EP 另需
//! CUDA 12.8+ / cuDNN 9 运行时 DLL 在 `PATH`（50 系 Blackwell sm_120 必须
//! cu128 栈，旧栈报 "no kernel image"——ADR-224 会话实录）。dylib 版本须
//! ≥ Cargo `api-XX` 特性（api-27 ↔ onnxruntime ≥1.27）。
//!
//! 失败语义：CUDA EP 注册失败时 **ORT 自动向 CPU 回退并在 stderr 告警**——
//! 本类型不因此报错（吞吐基准与告警日志可甄别；显式探测登记为后续护栏）。
//! 前向失败 → 0.5 兜底，与 tract 后端契约一致。

use crate::value_network::ValueNetClient;
use ort::environment::Environment;
use ort::session::Session;
use ort::value::Tensor;
use std::sync::{Mutex, OnceLock};

/// 进程级 ort Environment（load-dynamic 首次 init 时按 `ORT_DYLIB_PATH` 载入
/// onnxruntime.dll 并缓存；多客户端共享同一环境与 dylib）。
///
/// 若设了 `ORT_CUDA_PROVIDER_DLL`，环境初始化时**一次性**注册 CUDA provider
/// 插件（重复注册报 "already registered"，故必须进程级单次）。
static ENV: OnceLock<Result<Environment, String>> = OnceLock::new();

fn environment() -> Result<Environment, String> {
    ENV.get_or_init(|| {
        let env = ort::init()
            .build()
            .map_err(|e| format!("ort 环境初始化失败（检查 ORT_DYLIB_PATH 与 CUDA/cuDNN DLL）: {e}"))?;
        if let Ok(dll) = std::env::var("ORT_CUDA_PROVIDER_DLL") {
            env.register_ep_library("CUDA", &dll)
                .map_err(|e| format!("CUDA provider 插件注册失败({dll}): {e}"))?;
        }
        Ok(env)
    })
    .clone()
}

/// ort ONNX Runtime 推理客户端（CUDA EP 可选）。
///
/// 与 tract 后端同契约：加载时全零向量试跑锁维度；批量接口一次前向。
/// `&self` 语义经 `Mutex<Session>` 实现（ort 2.0 的 `run` 需 `&mut`，
/// 与 tract 后端的 `Mutex<SimplePlan>` 同模式；并发调用方经
/// [`crate::value_network::BatchGateway`] 聚合后单线程进入）。
pub struct OrtValueNetClient {
    session: Mutex<Session>,
    expected_dim: Option<usize>,
    input_name: String,
    output_name: String,
    cuda: bool,
}

impl OrtValueNetClient {
    /// 加载单文件 ONNX 并锁定维度契约（对齐 tract 后端的 `load_checked`）。
    ///
    /// [cuda] = true 时的注册路径（按优先级）：
    /// 1. 环境已注册 CUDA 插件（`ORT_CUDA_PROVIDER_DLL`，见 [environment]）→
    ///    **`with_devices` 挂 GPU 设备**——规避分体 provider 构建（pip GPU 包）
    ///    上经典 V2 注册可能**静默回退 CPU** 的坑（2026-10-29 实录：注册返回
    ///    Ok 但 GPU 零占用，按绝对路径显式注册插件才生效）；
    /// 2. 否则 → 经典 `ort::ep::CUDA` 注册（整包/官方预构建 dylib 适用）。
    pub fn load_checked(model_path: &str, expected_dim: usize, cuda: bool) -> Result<Self, String> {
        let env = environment()?;
        let mut builder = Session::builder(&env).map_err(|e| format!("ort 会话构建失败: {e}"))?;
        if cuda {
            let plugin_registered = std::env::var("ORT_CUDA_PROVIDER_DLL").is_ok();
            if plugin_registered {
                let gpu_devices = env
                    .devices()
                    .filter(|d| d.hardware_device().ty() == ort::memory::DeviceType::GPU);
                builder = builder
                    .with_devices(gpu_devices, None)
                    .map_err(|e| format!("GPU 设备挂载失败: {e}"))?;
            } else {
                builder = builder
                    .with_execution_providers([ort::ep::CUDA::default().build()])
                    .map_err(|e| format!("CUDA EP 注册失败: {e}"))?;
            }
        }
        let session = builder
            .commit_from_file(model_path)
            .map_err(|e| format!("加载 ONNX 失败 {model_path}: {e}"))?;

        // 输入/输出名取自模型本身（导出器约定 features→winrate，但不硬编码）
        let (n_in, n_out) = (session.inputs().len(), session.outputs().len());
        if n_in != 1 || n_out != 1 {
            return Err(format!("价值网契约 = 单输入单输出，实际 {n_in} 入 {n_out} 出"));
        }
        let input_name = session.inputs()[0].name().to_string();
        let output_name = session.outputs()[0].name().to_string();

        let client = Self {
            session: Mutex::new(session),
            expected_dim: Some(expected_dim),
            input_name,
            output_name,
            cuda,
        };
        client.forward(&[vec![0.0; expected_dim]])?;
        Ok(client)
    }

    /// 构造时是否请求了 CUDA EP（true ≠ 已生效——生效性见模块文档回退告警）。
    pub fn cuda_requested(&self) -> bool {
        self.cuda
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
        let input = Tensor::from_array((vec![n as i64, dim as i64], data))
            .map_err(|e| format!("构造输入张量失败: {e}"))?;
        let mut session = self
            .session
            .lock()
            .map_err(|_| "ort 会话锁中毒".to_string())?;
        let outputs = session
            .run(ort::inputs![self.input_name.as_str() => input])
            .map_err(|e| format!("ONNX 推理失败: {e}"))?;
        let out = outputs[self.output_name.as_str()]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("读取输出失败: {e}"))?;
        Ok(out.1.iter().map(|&v| v as f64).collect())
    }
}

impl ValueNetClient for OrtValueNetClient {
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

#[cfg(test)]
mod tests {
    use super::*;

    /// 现行主力模型（v8-3008）；不存在时跳过（与 tract 侧 fixture 模式一致）。
    fn fixture_model() -> Option<String> {
        let root = env!("CARGO_MANIFEST_DIR");
        let path = format!("{root}/../../tools/ml/models/teacher_student_v2_3008_a/value_net.onnx");
        std::path::Path::new(&path).exists().then_some(path)
    }

    /// 未设置 ORT_DYLIB_PATH 时跳过（CI/无卡环境不硬失败）。
    fn dylib_ready() -> bool {
        std::env::var("ORT_DYLIB_PATH").is_ok()
    }

    /// ort(CPU EP) 与 tract 同模型同输入对拍：两后端实现同一契约，输出必须
    /// 在浮点容差内一致（>1e-4 说明某一侧算子语义漂移，禁止上线）。
    #[cfg(feature = "value-net")]
    #[test]
    fn ort_cpu_matches_tract_within_tolerance() {
        if !dylib_ready() {
            return;
        }
        let Some(path) = fixture_model() else { return };
        let dim = battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION;
        let ort_client = match OrtValueNetClient::load_checked(&path, dim, false) {
            Ok(c) => c,
            // dylib 声明了但不可用（版本/CUDA DLL 缺失）→ 跳过并留痕
            Err(e) => {
                eprintln!("[ort-parity] 跳过：{e}");
                return;
            }
        };
        let tract_client =
            crate::value_network::TractValueNetClient::load_checked(&path, dim).unwrap();

        // 确定性伪随机特征（覆盖 [0,1) 且避免全对称输入退化为同值）
        let mut x = 0x12345678u32;
        let mut features: Vec<f64> = Vec::with_capacity(dim);
        for i in 0..dim {
            x = x.wrapping_mul(1664525).wrapping_add(1013904223);
            features.push((x as f64 / u32::MAX as f64) * 0.9 + (i % 7) as f64 * 0.01);
        }
        let a = ort_client.evaluate(&features);
        let b = tract_client.evaluate(&features);
        assert!(
            (a - b).abs() < 1e-4,
            "ort({a:.6}) 与 tract({b:.6}) 输出漂移超容差"
        );

        // 批量路径同对拍（batch 混合规模覆盖动态批维度）
        let batch: Vec<Vec<f64>> = (0..13).map(|k| {
            features
                .iter()
                .map(|&v| v + k as f64 * 0.001)
                .collect()
        })
        .collect();
        let (oa, tb) = (ort_client.evaluate_batch(&batch), tract_client.evaluate_batch(&batch));
        for (k, (x1, x2)) in oa.iter().zip(tb.iter()).enumerate() {
            assert!(
                (x1 - x2).abs() < 1e-4,
                "批量第 {k} 条漂移：ort({x1:.6}) vs tract({x2:.6})"
            );
        }
    }

    /// 维度守卫对齐 tract 契约：错配维度必须拒绝加载（防静默 0.5）。
    #[test]
    fn dimension_guard_rejects_mismatch() {
        if !dylib_ready() {
            return;
        }
        let Some(path) = fixture_model() else { return };
        let dim = battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION;
        if let Ok(client) = OrtValueNetClient::load_checked(&path, dim + 1, false) {
            // 试跑已在 load_checked 内发生：错配应 Err 而非 Ok
            let _ = client;
            panic!("维度不符必须拒绝加载");
        }
    }
}
