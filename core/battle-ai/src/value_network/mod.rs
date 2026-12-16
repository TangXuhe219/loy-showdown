pub mod batch_gateway;
pub mod value_net_client;

#[cfg(feature = "value-net")]
pub mod tract_inference;

// ADR-224 P1：ort（CUDA）后端只在**原生**目标可用——ort crate 在 wasm32 上是浏览器
// API 子集（无 commit_from_file / run），而 self-play 声明 value-net-ort 后 cargo
// 特性统一会把该 feature 带进 wasm 构建图 ⇒ 旧写法下 `core/wasm/build.ps1` 直接编译
// 失败（桌面端顺带一直在用陈旧的 wasm 产物）。平台差异用 cfg 隔离，不做业务分叉
// （L1-016 / L1-012）。原生构建行为不变。
#[cfg(all(feature = "value-net-ort", not(target_arch = "wasm32")))]
pub mod ort_cuda;

pub mod policy_net_client;

pub use batch_gateway::{BatchGateway, BatchGatewayConfig, BatchGatewayStats};
pub use policy_net_client::PolicyNetClient;
pub use value_net_client::ValueNetClient;

#[cfg(feature = "value-net")]
pub use policy_net_client::TractPolicyNetClient;

#[cfg(feature = "value-net")]
pub use tract_inference::TractValueNetClient;

#[cfg(all(feature = "value-net-ort", not(target_arch = "wasm32")))]
pub use ort_cuda::OrtValueNetClient;

use std::sync::Arc;

use battle_core::models::battle_state::BattleState;
use battle_core::observation_filter::{FillPolicy, ObservationFilter, VisibilityRecord};
use battle_core::state_encoder::{EmbeddingProvider, StateEncoder};

/// 价值网特征口径（ADR-140 口径守卫）。
///
/// 训练与推理必须同口径：全知模型喂观测特征 = 分布外，观测模型喂全知特征
/// = 红线穿透（隐藏信息进玩家侧）。调用方（self-play/军师/浮窗）须按模型卡
/// `features_mode` 显式指定，错配拒用。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ValueNetFeatureMode {
    #[default]
    Omniscient,
    /// 观测口径（哨兵）：叶评估按宿主提供的曝光快照降级敌方未观测配置。
    Observed,
}

/// 按特征口径编码某一侧视角的 3008/3011 维特征（解码器的单一实现）。
///
/// 价值网叶/格子评估与 policy 根层先验都必须走这一入口：
/// - `Omniscient`：全知口径，忽略曝光快照；
/// - `Observed`：观测口径（ADR-140/179）——敌方按曝光快照降级、M 位图驱动；
///   `feature_dim` 仅认 3008（v8，经观测滤镜后 `encode_with_reveal`）或 3011（v9，
///   `encode_observed_v9`）。
///
/// 公开性：`pub(crate)` —— 同 crate 的 `mcts_agent::PolicyPrior` 复用；平台层不可直接调用。
pub(crate) fn encode_features_for_side(
    state: &BattleState,
    side_idx: usize,
    features_mode: ValueNetFeatureMode,
    feature_dim: usize,
    provider: Option<&EmbeddingProvider>,
    reveals: &[[[bool; 4]; 9]; 2],
) -> Vec<f64> {
    let v9 = feature_dim == battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION_V9;
    match features_mode {
        ValueNetFeatureMode::Omniscient => match (provider, v9) {
            (Some(p), true) => StateEncoder.encode_with_v9(state, side_idx, p),
            (Some(p), false) => StateEncoder.encode_with(state, side_idx, p),
            (None, true) => StateEncoder.encode_v9(state, side_idx),
            (None, false) => StateEncoder.encode(state, side_idx),
        },
        ValueNetFeatureMode::Observed => {
            // 观测口径（ADR-140）：敌方 = 1-side；曝光快照驱动；配置/永久
            // 离线不可观测 → 哨兵 + M=0（与训练批同源同滤镜）。
            //
            // v9 分支走 `encode_observed_v9`（唯一配方的 v9 版本）：胜负量
            // 段仍在**原始 state** 上算（命格公开可见，不属滤镜范围）。
            if v9 {
                StateEncoder.encode_observed_v9(state, side_idx, reveals, provider)
            } else {
                let enemy = 1 - side_idx;
                let records: Vec<VisibilityRecord> = (0..9)
                    .map(|slot| VisibilityRecord {
                        revealed_skills: reveals[enemy][slot],
                        ..Default::default()
                    })
                    .collect();
                let (masked, bits) =
                    ObservationFilter::apply(state, side_idx, &records, FillPolicy::Sentinel);
                StateEncoder.encode_with_reveal(&masked, side_idx, provider, &bits)
            }
        }
    }
}

/// 状态价值评估器（编码 + 价值网推理的单一入口,ADR-058 P4）。
///
/// 特征口径与训练侧严格同源：[provider] 为预训练 embedding 表
/// （v4_312_b 口径;None = 类型占位,即 v4_312_a/a2 口径）——
/// **推理时的表必须与训练 manifest 记录的表一致**,否则特征漂移。
///
/// Clone = 引用共享（net/provider/曝光快照均 Arc,ADR-087：军师 Nash 覆盖层
/// 需把同一评估器共享给 rollout 机体,推理本身无状态、共享安全）。
#[derive(Clone)]
pub struct StateValueEvaluator {
    net: Arc<dyn ValueNetClient + Send + Sync>,
    provider: Option<Arc<EmbeddingProvider>>,
    features_mode: ValueNetFeatureMode,
    /// 特征维度契约（3008 = v8 / 3011 = v9，ADR-298 D2）。
    ///
    /// 默认 **3008**：与已上产品线的 `value_net_v2_3008*` 模型零改动兼容
    /// （旧模型消费前 3008 维，数值逐位一致）。加载 v9 模型时由调用方用
    /// [`Self::with_feature_dim`] 显式声明，**禁止按模型文件猜**（猜错 =
    /// 静默喂错特征，比报错更贵）。
    feature_dim: usize,
    /// 观测口径的公开曝光快照（[side][槽][前4技能槽]）。宿主（self-play 回合循环 /
    /// 实机观测管线）在每次决策前写入；MCTS 搜索期叶评估读同一份（搜索内不新曝光）。
    reveal: Arc<std::sync::RwLock<[[[bool; 4]; 9]; 2]>>,
}

impl StateValueEvaluator {
    pub fn new(
        net: Box<dyn ValueNetClient + Send + Sync>,
        provider: Option<Arc<EmbeddingProvider>>,
    ) -> Self {
        Self {
            net: Arc::from(net),
            provider,
            features_mode: ValueNetFeatureMode::Omniscient,
            feature_dim: battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION,
            reveal: Arc::new(std::sync::RwLock::new([[[false; 4]; 9]; 2])),
        }
    }

    /// 以共享客户端构造（ADR-224：批量网关/共享后端形态）——多评估器 Clone
    /// 共享同一客户端实例（与 [`Self::new`] 的 Box 装箱形态二选一，字段语义相同）。
    pub fn from_shared(
        net: Arc<dyn ValueNetClient + Send + Sync>,
        provider: Option<Arc<EmbeddingProvider>>,
    ) -> Self {
        Self {
            net,
            provider,
            features_mode: ValueNetFeatureMode::Omniscient,
            feature_dim: battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION,
            reveal: Arc::new(std::sync::RwLock::new([[[false; 4]; 9]; 2])),
        }
    }

    /// 声明特征维度契约（ADR-298 D2）。
    ///
    /// - 3008：v8 口径（已上产品线的 `value_net_v2_3008*`，默认）
    /// - 3011：v9 口径（末尾 3 维胜负量，新训模型）
    ///
    /// 只接受这两个值；其他维度在编码期无处可写，直接 panic 比静默喂错更诚实。
    pub fn with_feature_dim(mut self, dim: usize) -> Self {
        assert!(
            dim == battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION
                || dim == battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION_V9,
            "不支持的 value-net 特征维度 {dim}（只认 3008 / 3011）"
        );
        self.feature_dim = dim;
        self
    }

    /// 当前特征维度契约。
    pub fn feature_dim(&self) -> usize {
        self.feature_dim
    }

    /// 设置特征口径（ADR-140 口径守卫：与模型卡 `features_mode` 一致）。
    pub fn with_features_mode(mut self, mode: ValueNetFeatureMode) -> Self {
        self.features_mode = mode;
        self
    }

    pub fn features_mode(&self) -> ValueNetFeatureMode {
        self.features_mode
    }

    /// 写入当前决策点的曝光快照（观测口径叶评估用；全知口径忽略）。
    pub fn set_reveal(&self, snapshot: [[[bool; 4]; 9]; 2]) {
        if let Ok(mut w) = self.reveal.write() {
            *w = snapshot;
        }
    }

    /// 评估 [state] 中 [side_idx] 视角的胜率 [0,1]。
    pub fn evaluate_state(&self, state: &BattleState, side_idx: usize) -> f64 {
        let reveals = self
            .reveal
            .read()
            .map(|g| *g)
            .unwrap_or([[[false; 4]; 9]; 2]);
        let features = encode_features_for_side(
            state,
            side_idx,
            self.features_mode,
            self.feature_dim,
            self.provider.as_deref(),
            &reveals,
        );
        self.net.evaluate(&features)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::{BattleSide, BattleState};
    use battle_core::models::pet_battle_state::PetBattleState;
    use std::sync::Mutex;

    /// 记录最后一次输入特征的假价值网（特征槽外置共享）。
    struct SpyNet(Arc<Mutex<Vec<f64>>>);
    impl ValueNetClient for SpyNet {
        fn evaluate(&self, features: &[f64]) -> f64 {
            *self.0.lock().unwrap() = features.to_vec();
            0.5
        }
        fn evaluate_batch(&self, features_batch: &[Vec<f64>]) -> Vec<f64> {
            *self.0.lock().unwrap() = features_batch[0].clone();
            vec![0.5; features_batch.len()]
        }
    }

    fn two_side_state() -> BattleState {
        let mk = |id: &str| PetBattleState {
            spec: BattlePetSpec {
                id: id.into(),
                name: id.into(),
                types: vec!["fire".into()],
                skills: vec![
                    BattleSkillSpec {
                        name: "冲撞".into(),
                        power: 100,
                        category: "physical".into(),
                        r#type: "normal".into(),
                        ..Default::default()
                    },
                    BattleSkillSpec {
                        name: "猛击".into(),
                        power: 80,
                        category: "physical".into(),
                        r#type: "normal".into(),
                        ..Default::default()
                    },
                ],
                stats: PetStatsSpec {
                    hp: 500,
                    attack: 500,
                    magic_attack: 400,
                    defense: 300,
                    magic_defense: 300,
                    speed: 200,
                },
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 500,
            current_hp: 500,
            energy: 10,
            energy_cap: 10,
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide { pets: vec![mk("a")], current_idx: 0, ..Default::default() },
                BattleSide { pets: vec![mk("b")], current_idx: 0, ..Default::default() },
            ],
            ..Default::default()
        }
    }

    /// 观测口径叶评估：特征带哨兵 M 位（与训练同口径）；全知口径 M 全 1。
    #[test]
    fn observed_eval_uses_reveal_snapshot() {
        let state = two_side_state();
        let sink = Arc::new(Mutex::new(Vec::new()));

        // 全知口径：M 全 1
        let omni = StateValueEvaluator::new(Box::new(SpyNet(sink.clone())), None);
        omni.evaluate_state(&state, 0);
        let f_omni = sink.lock().unwrap().clone();
        let (m_off, m_end) = StateEncoder::m_range();
        assert!(f_omni[m_off..m_end].iter().all(|&v| v == 1.0));

        // 观测口径：敌方（side1）槽 0 技能槽 0 曝光，其余未观测
        let obs = StateValueEvaluator::new(Box::new(SpyNet(sink.clone())), None)
            .with_features_mode(ValueNetFeatureMode::Observed);
        let mut reveals = [[[false; 4]; 9]; 2];
        reveals[1][0][0] = true;
        obs.set_reveal(reveals);
        obs.evaluate_state(&state, 0);
        let f_obs = sink.lock().unwrap().clone();
        let m = &f_obs[m_off..m_end];
        assert_eq!(m[0..8], [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0]);
        assert_ne!(f_omni, f_obs, "两种口径特征必须不同");
    }

    /// 口径守卫的纯逻辑（self-play 侧复用）：显式 vs 模型卡声明，错配拒用。
    #[test]
    fn mode_resolution_guard() {
        assert_eq!(
            crate::value_network::resolve_features_mode(Some("observed"), Some("observed")).unwrap(),
            ValueNetFeatureMode::Observed
        );
        // 模型卡优先于缺省：未显式指定 → 用模型卡
        assert_eq!(
            crate::value_network::resolve_features_mode(None, Some("observed")).unwrap(),
            ValueNetFeatureMode::Observed
        );
        // 错配 → 拒绝
        assert!(crate::value_network::resolve_features_mode(Some("observed"), Some("omniscient")).is_err());
        // 未知值 → 拒绝
        assert!(crate::value_network::resolve_features_mode(Some("bogus"), None).is_err());
    }
}

/// 口径守卫（ADR-140）：解析推理口径并与模型卡声明比对。
///
/// [explicit] = 调用方显式指定（CLI `--value-net-mode`，None = 未指定）；
/// [declared] = 模型卡 `features_mode`（None = 无模型卡）。
/// 规则：显式优先；显式与声明不符 → 拒绝（防训练-推理失配 / 红线穿透）；
/// 都缺 → 默认全知。
pub fn resolve_features_mode(
    explicit: Option<&str>,
    declared: Option<&str>,
) -> Result<ValueNetFeatureMode, String> {
    let parse = |s: &str| match s {
        "omniscient" => Ok(ValueNetFeatureMode::Omniscient),
        "observed" => Ok(ValueNetFeatureMode::Observed),
        other => Err(format!("未知特征口径: {other}（omniscient|observed）")),
    };
    let exp = explicit.map(parse).transpose()?;
    let dec = declared.map(parse).transpose()?;
    match (exp, dec) {
        (Some(e), Some(d)) if e != d => Err(format!(
            "口径守卫拒绝：显式指定 {:?} 与模型卡声明 {:?} 不一致（ADR-140）",
            e, d
        )),
        (Some(e), _) => Ok(e),
        (None, Some(d)) => Ok(d),
        (None, None) => Ok(ValueNetFeatureMode::Omniscient),
    }
}
