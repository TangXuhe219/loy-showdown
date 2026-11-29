/// 估值网络客户端抽象接口。
///
/// 将 MCTS simulation 的叶子节点状态编码为向量，发送给估值网络推理，
/// 返回己方胜率 [0,1]。对应设计文档 §4.5「推理层抽象接口」。
pub trait ValueNetClient {
    /// 评估单个叶子节点胜率。
    ///
    /// [features]：状态编码向量（由 [StateEncoder::encode] 生成）。
    /// 维度 = StateEncoder::K_TOTAL_DIMENSION（v6 起 326,ADR-070 AD-2;由模型文件决定）。
    /// 返回己方视角胜率 [0,1]。
    fn evaluate(&self, features: &[f64]) -> f64;

    /// 批量评估。
    ///
    /// 一次评估多个叶子节点的特征，摊薄推理开销。
    /// [features_batch]：每个元素为特征向量。
    /// 返回对应的胜率列表（顺序一致）。
    fn evaluate_batch(&self, features_batch: &[Vec<f64>]) -> Vec<f64>;
}