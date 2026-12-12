/**
 * ADR-469 D2：军师两岗价值网加载结果（Worker → 主窗 `ready` 载荷元素类型）。
 *
 * 单一形状定义：Worker 入口（`advisorWorker.ts`）与主线程宿主（`advisorWorkerHost.ts`）
 * 都从这里取类型，避免两侧各写一份 `{ok, reason}` 走形（L1-016）。
 * 本文件**只有类型**，无运行时导出——Worker 侧引用不会把主线程宿主模块卷进 Worker 包。
 */
export interface AdvisorNetLoadResult {
  /** true = 该岗价值网已挂载；false = 该岗回退旧行为（格子→rollout；叶→随机 rollout）。 */
  ok: boolean;
  /**
   * 成功 = 空串；失败 = 可读原因，口径见 `advisorWorker.ts loadValueNets`：
   * `loader_missing` / `fetch_error:<异常>` / `http_<status>` / Rust `advisor_net_last_error` 串
   * / 兜底 `load_false`。
   */
  reason: string;
}
