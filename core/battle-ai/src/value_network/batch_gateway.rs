//! 跨线程批量推理网关（ADR-224）。
//!
//! 现状问题：`TractValueNetClient` 每叶一次 batch-1 前向，self-play 各分片
//! 各建客户端互不知晓——并发越高，单条前向的固定开销（锁/张量构造/kernel
//! 调度）被重复支付越多。本网关实现 [`ValueNetClient`]，把**多个调用线程**
//! （MCTS 分片 / Nash 格子估值 / 未来服务端请求）的叶评估在微批窗口内
//! 聚合成一次大批量前向，摊薄固定开销：
//!
//! - **原位替换**：作为 trait 实现塞进 [`crate::value_network::StateValueEvaluator`]，
//!   MCTS / payoff_matrix / FFI / wasm 调用点零改动；
//! - **后端无关**：只依赖 [`ValueNetClient`] trait，不绑 tract——GPU 后端
//!   （ONNX Runtime CUDA 等）实现同一 trait 即可整体切换，网关与聚合逻辑不变；
//! - **零漂移风险下的延迟语义**：独占调用者不付等待代价之外的额外成本
//!   （首条立即触发聚合窗口，窗口内无新请求即前向）；并发下窗口内到达的
//!   请求合并为一次前向。
//!
//! 数值口径警示（ADR-224 §指纹纪律）：同批前向与逐条前向在浮点上可能存在
//! 微小差异（batch 维度改变 matmul 形态）。**启用网关 = 新基线批**，与训练/
//! 对弈闸的指纹纪律联动（见 ADR 正文），默认不启用。
//!
//! 错误语义与 [`TractValueNetClient`] 既有契约一致：后端失败/长度不齐 →
//! 0.5 兜底（本类型不引入新错误面）。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, Sender, SyncSender};
use std::sync::Arc;
use std::time::Duration;

use crate::value_network::ValueNetClient;

/// 网关聚合参数。
///
/// - `max_batch`：单次前向的最大条数（超出即立刻前向，防长尾延迟）；
/// - `gather_window`：首条请求到达后，为后续请求**自旋让出等待**的微窗。
///   `ZERO`（默认）= 纯负载驱动聚合——不主动等，仅收拢「前向执行期间已
///   排队」的请求（持续负载下天然成批，独占调用者零延迟代价）；
///   `> 0` 用于稀疏并发（到达时间彼此错开）的额外聚合，代价是独占调用者
///   每次评估固定多付一个窗。
///
///   实现注意：窗口用 `try_recv` + `yield_now` 自旋实现而**不是**
///   `recv_timeout`——后者的超时等待在 Windows 受系统定时器 15.625ms
///   粒度支配，50µs 窗实测整拍等待（每周期固定 +15ms，2026-10-29 基准
///   实录），跨平台语义不可接受。
#[derive(Debug, Clone, Copy)]
pub struct BatchGatewayConfig {
    pub max_batch: usize,
    pub gather_window: Duration,
}

impl Default for BatchGatewayConfig {
    fn default() -> Self {
        Self { max_batch: 256, gather_window: Duration::ZERO }
    }
}

/// 网关运行统计（relaxed 计数，仅供观测/基准/测试断言，不参与控制流）。
#[derive(Debug, Default)]
pub struct BatchGatewayStats {
    /// 提交给网关的评估条数（单条 evaluate 计 1）。
    pub items: AtomicU64,
    /// 实际执行的前向次数。
    pub forwards: AtomicU64,
    /// 单次前向观测到的最大条数。
    pub max_batch_observed: AtomicU64,
}

/// 一个待评估请求：单条 `evaluate` 即 1 条特征；`evaluate_batch` 为整组提交
/// （保持组内顺序，组作为整体参与聚合切分）。
struct Request {
    items: Vec<Vec<f64>>,
    reply: SyncSender<Vec<f64>>,
}

/// 跨线程批量推理网关。`Clone` = 通道端共享，所有克隆指向同一聚合线程。
#[derive(Clone)]
pub struct BatchGateway {
    sender: Sender<Request>,
    stats: Arc<BatchGatewayStats>,
}

impl BatchGateway {
    /// 在 `backend` 前启动聚合线程。后端须线程安全（与
    /// [`crate::value_network::StateValueEvaluator`] 的 `Send + Sync` 契约同源）。
    pub fn new(backend: Arc<dyn ValueNetClient + Send + Sync>, cfg: BatchGatewayConfig) -> Self {
        let (tx, rx) = std::sync::mpsc::channel::<Request>();
        let stats = Arc::new(BatchGatewayStats::default());
        let stats_worker = Arc::clone(&stats);
        // 线程生命周期 = 通道生命周期：所有克隆（含 StateValueEvaluator 内的
        // Arc）drop 后 recv 返回 Disconnected，线程自行退出；handle 落 drop 即分离。
        let _detached = std::thread::Builder::new()
            .name("value-net-batch-gateway".into())
            .spawn(move || Self::run(backend, rx, cfg, stats_worker))
            .expect("启动价值网批量网关线程失败");
        Self { sender: tx, stats }
    }

    /// 聚合主循环：阻塞 `recv` 等首条（到达即唤醒，独占调用者零等待）→
    /// 收拢已排队请求（零等待）→ 可选自旋微窗 → 一次前向 → 按组切分回发。
    fn run(
        backend: Arc<dyn ValueNetClient + Send + Sync>,
        rx: Receiver<Request>,
        cfg: BatchGatewayConfig,
        stats: Arc<BatchGatewayStats>,
    ) {
        while let Ok(first) = rx.recv() {
            let mut groups: Vec<Request> = vec![first];
            let mut item_count = groups[0].items.len();
            // 立即收拢已排队请求（前向执行期间积压的，零等待）
            Self::drain(&rx, &mut groups, &mut item_count, cfg.max_batch);
            // 可选自旋微窗（稀疏并发聚合；见 BatchGatewayConfig 的定时器粒度注记）
            if cfg.gather_window > Duration::ZERO && item_count < cfg.max_batch {
                let deadline = web_time::Instant::now() + cfg.gather_window;
                while web_time::Instant::now() < deadline && item_count < cfg.max_batch {
                    match rx.try_recv() {
                        Ok(req) => {
                            item_count += req.items.len();
                            groups.push(req);
                        }
                        Err(std::sync::mpsc::TryRecvError::Empty) => std::thread::yield_now(),
                        Err(std::sync::mpsc::TryRecvError::Disconnected) => break,
                    }
                }
            }
            let flat: Vec<Vec<f64>> = groups.iter().flat_map(|g| g.items.iter().cloned()).collect();
            stats.items.fetch_add(flat.len() as u64, Ordering::Relaxed);
            stats.forwards.fetch_add(1, Ordering::Relaxed);
            stats
                .max_batch_observed
                .fetch_max(flat.len() as u64, Ordering::Relaxed);

            let mut out = backend.evaluate_batch(&flat);
            if out.len() != flat.len() {
                // 后端违约（长度不齐）→ 整批 0.5 兜底，不向上抛错
                out = vec![0.5; flat.len()];
            }
            let mut cursor = 0;
            for g in groups {
                let n = g.items.len();
                // 回发失败 = 调用方已放弃（超时/drop），忽略
                let _ = g.reply.send(out[cursor..cursor + n].to_vec());
                cursor += n;
            }
        }
    }

    /// 非阻塞收拢通道中已排队的请求（至 [max_batch] 条）。
    fn drain(rx: &Receiver<Request>, groups: &mut Vec<Request>, item_count: &mut usize, max_batch: usize) {
        while *item_count < max_batch {
            match rx.try_recv() {
                Ok(req) => {
                    *item_count += req.items.len();
                    groups.push(req);
                }
                Err(_) => break,
            }
        }
    }

    /// 提交一组特征并阻塞取回等长结果。通道断开/回发缺失 → 0.5 兜底
    /// （与后端错误语义一致，见模块文档）。
    fn submit(&self, items: Vec<Vec<f64>>) -> Vec<f64> {
        let n = items.len();
        let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<f64>>(1);
        if self.sender.send(Request { items, reply: tx }).is_err() {
            return vec![0.5; n];
        }
        match rx.recv() {
            Ok(out) => out,
            Err(_) => vec![0.5; n],
        }
    }

    pub fn stats(&self) -> &BatchGatewayStats {
        &self.stats
    }
}

impl ValueNetClient for BatchGateway {
    fn evaluate(&self, features: &[f64]) -> f64 {
        self.submit(vec![features.to_vec()])
            .first()
            .copied()
            .unwrap_or(0.5)
    }

    fn evaluate_batch(&self, features_batch: &[Vec<f64>]) -> Vec<f64> {
        if features_batch.is_empty() {
            return Vec::new();
        }
        self.submit(features_batch.to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;

    /// 回声假网：输出 = 每行首特征（可校验值与顺序），记录每次前向条数。
    struct EchoNet {
        delay: Duration,
        forward_sizes: std::sync::Mutex<Vec<usize>>,
    }

    impl ValueNetClient for EchoNet {
        fn evaluate(&self, features: &[f64]) -> f64 {
            self.evaluate_batch(&[features.to_vec()])[0]
        }

        fn evaluate_batch(&self, features_batch: &[Vec<f64>]) -> Vec<f64> {
            self.forward_sizes.lock().unwrap().push(features_batch.len());
            if !features_batch.is_empty() {
                std::thread::sleep(self.delay);
            }
            features_batch.iter().map(|row| row[0]).collect()
        }
    }

    /// 并发聚合：8 线程各 4 条，屏障同步起跑 + 宽窗口 → 应合并进远少于 32 次
    /// 的前向；每条结果必须与输入逐条一致（聚合切分不串号）。
    #[test]
    fn concurrent_calls_coalesce_and_stay_correct() {
        let threads = 8;
        let per_thread = 4;
        let backend = Arc::new(EchoNet {
            delay: Duration::from_millis(5),
            forward_sizes: std::sync::Mutex::new(Vec::new()),
        });
        let gateway = BatchGateway::new(
            Arc::clone(&backend) as Arc<dyn ValueNetClient + Send + Sync>,
            BatchGatewayConfig {
                max_batch: 256,
                gather_window: Duration::from_millis(100),
            },
        );
        let barrier = Arc::new(Barrier::new(threads));
        std::thread::scope(|s| {
            for t in 0..threads {
                let gateway = gateway.clone();
                let barrier = Arc::clone(&barrier);
                s.spawn(move || {
                    barrier.wait();
                    for i in 0..per_thread {
                        let v = (t * per_thread + i) as f64 + 0.25;
                        let out = gateway.evaluate(&[v, 0.0]);
                        assert_eq!(out, v, "聚合后回发必须与输入逐条对应");
                    }
                });
            }
        });
        let total = (threads * per_thread) as u64;
        assert_eq!(gateway.stats().items.load(Ordering::Relaxed), total);
        let forwards = gateway.stats().forwards.load(Ordering::Relaxed);
        assert!(
            forwards * 2 <= total,
            "宽窗口下 32 条并发请求至少应两两以上合并（实际前向 {forwards} 次）"
        );
        assert!(gateway.stats().max_batch_observed.load(Ordering::Relaxed) > 1);
    }

    /// 组语义：evaluate_batch 整组提交，返回与输入等长且组内顺序保持。
    #[test]
    fn batch_group_preserves_order_and_length() {
        let backend = Arc::new(EchoNet { delay: Duration::ZERO, forward_sizes: Default::default() });
        let gateway = BatchGateway::new(backend, BatchGatewayConfig::default());
        let out = gateway.evaluate_batch(&[
            vec![1.0, 1.0],
            vec![2.0, 2.0],
            vec![3.0, 3.0],
        ]);
        assert_eq!(out, vec![1.0, 2.0, 3.0]);
        // 空批零往返（契约：空进空出）
        assert!(gateway.evaluate_batch(&[]).is_empty());
    }

    /// 独占调用者：串行逐条提交不可能聚合（每次 submit 阻塞到回发），
    /// 前向次数应逐条等长——即网关对低并发路径不吞并也不丢失请求。
    #[test]
    fn lone_sequential_caller_never_coalesces_or_drops() {
        let backend = Arc::new(EchoNet { delay: Duration::ZERO, forward_sizes: Default::default() });
        let gateway = BatchGateway::new(backend, BatchGatewayConfig::default());
        for i in 0..100 {
            assert_eq!(gateway.evaluate(&[i as f64]), i as f64);
        }
        assert_eq!(gateway.stats().forwards.load(Ordering::Relaxed), 100);
        assert_eq!(gateway.stats().items.load(Ordering::Relaxed), 100);
    }

    /// 后端违约防御：evaluate_batch 返回长度不齐 → 整批 0.5 兜底而非 panic。
    struct RottenNet;
    impl ValueNetClient for RottenNet {
        fn evaluate(&self, _features: &[f64]) -> f64 {
            0.5
        }
        fn evaluate_batch(&self, features_batch: &[Vec<f64>]) -> Vec<f64> {
            vec![0.9; features_batch.len() / 2] // 故意只回一半
        }
    }

    #[test]
    fn backend_length_mismatch_falls_back_to_neutral() {
        let gateway = BatchGateway::new(
            Arc::new(RottenNet) as Arc<dyn ValueNetClient + Send + Sync>,
            BatchGatewayConfig::default(),
        );
        let out = gateway.evaluate_batch(&(0..4).map(|_| vec![0.0; 8]).collect::<Vec<_>>());
        assert_eq!(out, vec![0.5; 4]);
    }
}
