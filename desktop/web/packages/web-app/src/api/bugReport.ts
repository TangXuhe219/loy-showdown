/**
 * Bug 上报 API（会话O 2026-09-08 · 对齐 Flutter BugReportApiClient / BugReportSubmitRequest）
 *
 * 服务端契约（core/battle-server/src/routes/bug_reports.rs · POST /bug-reports）：
 * - 需登录（AuthUser；axios client 拦截器自动注入 Bearer token + 401 刷新）
 * - 请求体（对齐 Flutter BugReportSubmitRequest.toJson；服务端当前仅消费 description，
 *   其余字段随契约透传，不造字段）：
 *   { room_id, match_id, description, category, turn_logs_json, click_timestamps }
 *   - category：skill_effect / damage_calculation / status_effect / trait_trigger /
 *     combo_transmission / defense_response / other（与 Flutter BugReportCategory 枚举对齐）
 *   - turn_logs_json：点击「汇报 Bug」时的对局日志/快照（JSON 字符串）
 * - 响应：200/201 { id, message }（message 直接展示给用户）
 * - 错误三分法：网络/5xx 可重试；400/401/未知 4xx 提示后降级剪贴板（调用方处理）
 *
 * 新落独立文件原因：api/battle.ts 不在会话O 文件所有权内（共享树多会话并行）。
 * ✅ 符合 L1-013（网络 IO 收敛在 API 层）
 */
import client from './client';

/** Bug 场景分类（对齐 Flutter BugReportCategory apiValue；中文显示名由 UI 层映射） */
export type BugReportCategory =
  | 'skill_effect'
  | 'damage_calculation'
  | 'status_effect'
  | 'trait_trigger'
  | 'combo_transmission'
  | 'defense_response'
  | 'other';

/** 提交参数（room_id/match_id 本地对局场景可空） */
export interface BugReportSubmitParams {
  category: BugReportCategory;
  description: string;
  roomId?: string | null;
  matchId?: number | null;
  /** 对局日志/快照 JSON 字符串（可空） */
  turnLogsJson?: string | null;
  /** 点击时间戳数组 JSON 字符串（可空；Web 暂不采集） */
  clickTimestamps?: string | null;
  /**
   * 环境/复现载荷 JSON 字符串（ADR-337，2026-11-10 新增）。
   *
   * 内容 = `data/battleFeedbackPayload.ts` 构建的 `loy-battle-feedback/v1`
   * （构建身份 + 引擎指纹 + 完整回合事件 + 最终快照）。服务端存 `feedback.env_info`，
   * admin 反馈详情已按 JSON 美化展示 ⇒ 零迁移即可看到完整载荷。
   */
  envInfo?: string | null;
}

/** 提交响应（对齐 Flutter BugReportSubmitResult） */
export interface BugReportSubmitResult {
  id: number;
  message: string;
}

/** POST /bug-reports — 提交 Bug 报告（需登录态）。 */
export async function submitBugReport(p: BugReportSubmitParams): Promise<BugReportSubmitResult> {
  const { data } = await client.post('/bug-reports', {
    room_id: p.roomId ?? null,
    match_id: p.matchId ?? null,
    description: p.description,
    category: p.category,
    turn_logs_json: p.turnLogsJson ?? null,
    click_timestamps: p.clickTimestamps ?? null,
    // ADR-337：完整复现载荷（服务端落 feedback.env_info；admin 已按 JSON 渲染）
    env_info: p.envInfo ?? null,
  });
  return data;
}
