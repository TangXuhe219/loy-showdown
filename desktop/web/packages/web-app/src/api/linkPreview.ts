/**
 * 链接预览标题消费层（2026-11-21 用户需求：描述/文章里的 B 站链接自动识别并解析标题）。
 *
 * 数据面：`GET /link-preview?url=<encoded>`（公开端点；服务端只认 B 站白名单域，
 * 对固定域 api.bilibili.com 回源取标题，不 fetch 用户 URL——SSRF 面为零）。
 *
 * 失败语义：任何失败（非 B 站域 / 网络失败 / 视频不存在）返回 null，
 * 调用方（utils/linkPreviewHydrate）降级显示 URL 原文——空态可以说不知道，不猜标题。
 *
 * ✅ 符合 L1-002（API 层收口 api/）、L1-005（UI 不直接调 API）
 */
import client from './client';

/** 解析 B 站链接标题；失败返回 null（调用方降级显示 URL 原文）。 */
export async function fetchLinkTitle(url: string): Promise<string | null> {
  try {
    const { data } = await client.get<{ title: string | null }>('/link-preview', {
      params: { url },
      timeout: 12000,
    });
    const title = data?.title;
    return typeof title === 'string' && title !== '' ? title : null;
  } catch {
    return null;
  }
}
