/**
 * 工具页入口默认顺序 API（ADR-386 D2）
 *
 * 服务端按近 28 天 `page_view` 聚合（去重人数 + 浏览次数各 50%）算出默认序；
 * 客户端只消费，不在端上重算（L1-003 / L1-016）。
 * 请求失败 / 无数据时服务端回退静态基线，`updated_at = null`。
 */
import client from './client';

export interface ToolsHubOrderResponse {
  /** 入口 id 有序数组（未知 id 由客户端 `resolveToolsHubOrder` 清洗） */
  order: string[];
  /** 统计生成时间；null = 基线兜底（无样本 / DB 异常） */
  updated_at: string | null;
}

export const toolsHubApi = {
  getOrder: async (): Promise<ToolsHubOrderResponse> => {
    const { data } = await client.get('/tools/hub-order');
    return data;
  },
};
