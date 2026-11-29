/**
 * 通知中心数据接入 · 共享映射助手
 *
 * 历史注记：本文件原有 loadReplyMentions / loadLikeGroups / loadFollowers 三个加载器，
 * 已被 messageNotificationStore 的服务端映射收编（O-8 Zustand 迁移时的唯一实现收敛，
 * 含 /likes 聚合端点组级 is_read 消费）；此处仅保留跨页复用的类型映射助手，
 * 禁止再于本文件复制第二份加载实现（L1-016 / L2-011）。
 *
 * 源类型映射：服务端 source_type=lineup/pet_build/article/comment/user，
 * 本地 SourceType=team/pet_build/article/comment/user（lineup→team，本地术语差异）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛）、L1-014（状态经 store）
 */
import type { SourceType } from './messageStore';

/** 服务端 source_type → 本地 SourceType（lineup → team） */
export function toLocalSourceType(sourceType: string): SourceType {
  switch (sourceType) {
    case 'lineup':
      return 'team';
    case 'pet_build':
      return 'pet_build';
    case 'article':
      return 'article';
    case 'comment':
      return 'comment';
    case 'user':
      return 'user';
    default:
      return 'team';
  }
}

/** extra_json → comment_id（对齐 Flutter notification_data.dart ReplyMentionItem.fromJson：
 *  兼容 JSON 字符串与对象两种形式；缺失/非法视为 null） */
export function commentIdOfExtra(extraJson: string | null): string | null {
  if (!extraJson) return null;
  try {
    const parsed: unknown = typeof extraJson === 'string' ? JSON.parse(extraJson) : extraJson;
    if (parsed && typeof parsed === 'object') {
      const id = (parsed as Record<string, unknown>)['comment_id'];
      return id != null ? String(id) : null;
    }
  } catch {
    // 非法 JSON 视为无扩展字段
  }
  return null;
}
