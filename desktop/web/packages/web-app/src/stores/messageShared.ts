/**
 * 消息域跨 store 共享工具（ADR-047 O-8）
 *
 * 当前实际实现效果：自原 data/messageStore.ts 原样平移「两套 ID 空间判定」与
 * 「时间格式化工具」——它们被多个 message 系 store / 页面共同消费，不属任何单个 store。
 * 时间格式化输出与原实现逐字符一致（i18n 键复用既有 conversation_time_* 群，零新增键）。
 *
 * ✅ 符合 L1-016（工具单一出处）、L2-011（禁止复制粘贴）
 */
import { useAuthStore } from './authStore';
import i18n from '../i18n';
import { ME } from './messageTypes';
import { formatDate as formatDateValue, formatDateTime as formatDateTimeValue } from '../utils/datetime';

/** 判定某条消息是否由「我」发出（两套 ID 空间，必须同时判断）：
 * ① 未登录本地会话/本地发送 → ME（'me'）
 * ② 登录态服务端消息 → 真实账号 ID（服务端 sender_id = auth.user_id）
 * 修复：此前仅比对 ME，导致登录后自己发送的消息被判为对方（左对齐 + 对方头像），
 * 且无法对自己消息发起撤回。 */
export function isOwnSenderId(senderId: string): boolean {
  if (senderId === ME) return true;
  const myAccountId = useAuthStore.getState().account?.id;
  return myAccountId != null && senderId === myAccountId;
}

/** ISO 8601 → 「YYYY年MM月DD日 HH:mm」（统一实现见 utils/datetime，解析失败原样返回） */
export function formatDateTime(iso: string): string {
  return formatDateTimeValue(iso);
}

/** ISO 8601 → 「YYYY年MM月DD日」（统一实现见 utils/datetime） */
export function formatDate(iso: string): string {
  return formatDateValue(iso);
}

/** ISO 8601 → 相对时间（刚刚 / X分钟前 / HH:mm / 昨天 / 周X / MM-DD），对齐 Flutter _formatConversationTime */
export function formatConversationTime(iso: string): string {
  if (!iso) return '';
  try {
    const local = new Date(iso);
    const now = new Date();
    const diffMs = now.getTime() - local.getTime();
    const diffMin = Math.floor(diffMs / 60_000);
    if (diffMin < 1) return i18n.t('conversation_time_just_now');
    if (diffMin < 60) return i18n.t('conversation_time_minutes_ago_format', { minutes: diffMin });
    if (isSameDay(local, now)) {
      const p = (n: number) => String(n).padStart(2, '0');
      return `${p(local.getHours())}:${p(local.getMinutes())}`;
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (isSameDay(local, yesterday)) return i18n.t('conversation_time_yesterday');
    if (diffMin < 7 * 24 * 60) {
      const weekdays = [0, 1, 2, 3, 4, 5, 6].map((d) => i18n.t(`conversation_time_weekday_${d}`));
      return weekdays[local.getDay()];
    }
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(local.getMonth() + 1)}-${p(local.getDate())}`;
  } catch {
    return '';
  }
}

/** HH:mm（聊天气泡时间戳） */
export function formatMessageTime(iso: string): string {
  try {
    const d = new Date(iso);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}`;
  } catch {
    return '';
  }
}

function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
