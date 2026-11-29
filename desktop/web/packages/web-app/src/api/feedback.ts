/**
 * 用户反馈 API（对齐 Flutter feedback_api_client + 服务端 /feedback 契约）
 *
 * 端点映射（battle-server /feedback 路由族，requireAuth）：
 * - POST /feedback             — 提交反馈 {feedback_type, description, env_info, screenshots[]}
 * - GET  /feedback/mine        — 我的反馈列表（分页 page/page_size）
 * - PUT  /feedback/{id}/confirm — 确认已解决（pending_verification → closed）
 * - PUT  /feedback/{id}/reopen  — 反馈未解决（pending_verification → in_progress）
 *
 * ✅ 符合 L1-002（API 层收口）、L1-005（UI 不直接调用 API）
 */
import client from './client';

/** 反馈类型（对齐 Flutter FeedbackType） */
export type FeedbackType = 'data_error' | 'ui_issue' | 'feature_request' | 'other';

/** 反馈状态（对齐 Flutter FeedbackStatus 4 态） */
export type FeedbackStatus = 'pending' | 'in_progress' | 'pending_verification' | 'closed';

export interface FeedbackScreenshotData {
  data: string; // base64（不含 data URI 前缀）
  filename?: string;
}

export interface FeedbackSubmitRequest {
  feedback_type: FeedbackType;
  description: string;
  env_info?: string;
  screenshots?: FeedbackScreenshotData[];
}

export interface FeedbackSubmitResult {
  id: number;
  message: string;
  possible_duplicate_of?: number;
}

/** 反馈条目（对齐客户端 FeedbackItem.fromJson 字段） */
export interface FeedbackItem {
  id: number;
  feedback_type: FeedbackType;
  description: string;
  status: FeedbackStatus;
  priority: string;
  created_at: string;
  updated_at: string;
  admin_note?: string | null;
  resolved_at?: string | null;
  env_info?: string | null;
  possible_duplicate_of?: number | null;
}

export interface MyFeedbacksResult {
  feedbacks: FeedbackItem[];
  page: number;
  page_size: number;
}

/** 反馈类型 → i18n 键（消费点 t() 取标签；键 feedback_type_*） */
const FEEDBACK_TYPE_LABELS: Record<FeedbackType, string> = {
  data_error: 'feedback_type_data_error',
  ui_issue: 'feedback_type_ui_issue',
  feature_request: 'feedback_type_feature_request',
  other: 'feedback_type_other',
};

/** 反馈状态 → i18n 键（消费点 t() 取标签；键 feedback_status_*） */
const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
  pending: 'feedback_status_pending',
  in_progress: 'feedback_status_in_progress',
  pending_verification: 'feedback_status_pending_verification',
  closed: 'feedback_status_closed',
};

export { FEEDBACK_TYPE_LABELS, FEEDBACK_STATUS_LABELS };

export const feedbackApi = {
  /** POST /feedback — 提交反馈（requireAuth，201/200 视为成功） */
  submitFeedback: async (request: FeedbackSubmitRequest): Promise<FeedbackSubmitResult> => {
    const { data } = await client.post('/feedback', request);
    return data as FeedbackSubmitResult;
  },

  /** GET /feedback/mine — 我的反馈列表（按创建时间倒序，分页） */
  getMyFeedbacks: async (page = 1, pageSize = 20): Promise<MyFeedbacksResult> => {
    const { data } = await client.get('/feedback/mine', {
      params: { page, page_size: pageSize },
    });
    return data as MyFeedbacksResult;
  },

  /** PUT /feedback/{id}/confirm — 确认已解决 */
  confirmFeedback: async (id: number): Promise<{ feedback: FeedbackItem }> => {
    const { data } = await client.put(`/feedback/${id}/confirm`);
    return data as { feedback: FeedbackItem };
  },

  /** PUT /feedback/{id}/reopen — 反馈未解决 */
  reopenFeedback: async (id: number): Promise<{ feedback: FeedbackItem }> => {
    const { data } = await client.put(`/feedback/${id}/reopen`);
    return data as { feedback: FeedbackItem };
  },
};
