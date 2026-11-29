/**
 * 悬浮助手「报错快照」上传 API（2026-10-18 用户口径：报错不能只在本地）。
 *
 * 端点：复用既有 `POST /feedback`（requireAuth，**无需服务端新部署**）——
 * `feedback_type='assistant_report'`，description=人读摘要（管理端列表/详情首屏），
 * `env_info`=完整 JSON（管理端详情已美化 JSON）。管理端按类型筛选 `assistant_report`。
 *
 * 隐私：调用方（assistantBattleMirror.reportIssue）上传前已对 playerId/uin 类键
 * 做掩码，保留展示名用于定位；本模块不二次处理。
 */
import client from './client';

export interface AssistantReportResult {
  id: number;
  message: string;
}

/** 上传助手报错快照；失败抛错（调用方回退本地文件 + 日志）。 */
export async function submitAssistantReport(
  summary: string,
  payload: unknown,
): Promise<AssistantReportResult> {
  const { data } = await client.post<AssistantReportResult>('/feedback', {
    feedback_type: 'assistant_report',
    description: summary,
    env_info: JSON.stringify(payload),
  });
  return data;
}
