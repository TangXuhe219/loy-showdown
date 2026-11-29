/**
 * 通用用户头像（有 URL 渲染圆形图片；无 URL 回落「昵称首字符」圆形占位）
 *
 * ADR-049（用户头像与作者名链路复刻）后，服务端多域回传真实头像 URL：
 * 阵容/投稿/评论/通知/私信/关注/黑名单/排行榜（`author_avatar_url` / `avatar_url` /
 * `sender_avatar_url` / `peer_avatar_url` 等同义键，口径见 AD-4 回填范围）。
 * 此前各页各自写「只画首字母」的占位实现，URL 无处消费——本组件把该渲染逻辑收敛为单一实现
 * （L2-011 禁止复制粘贴 / L2-016 复用优先），页面只负责把 URL 传进来。
 *
 * 语义约定（ADR-049 AD-7）：
 * - URL 为空 → 首字符占位，语义 = 「该用户未设置头像」，属展示层兜底，非数据近似；
 * - URL 为 null 时**禁止**由前端伪造 / 猜测头像，保持占位即可（L1-019 禁止静默近似）。
 * - AI 玩家天然无账号（服务端恒回 null），按同规则回落占位，不特殊处理。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens）、L2-011（公共组件复用）
 */
import { useState } from 'react';
import axios from 'axios';
import { colors } from '@loyshowdown/shared-ui';

/** 无显式 buster 时的稳定兜底（模块加载时刻求值一次；不得在渲染期重复求值） */
const FALLBACK_CACHE_BUSTER = Date.now();

/**
 * 把服务端回传的头像地址解析为**可直接用于 `<img src>` 的地址**（ADR-049 AD-6 修订）。
 *
 * 服务端托管头像的 `avatar_url` 是服务端相对路径 `/api/social/avatars/{user_id}`
 * （恒为短路径，绝不内联 base64——否则每个列表响应会膨胀数百 KB～数 MB，见 ADR-049 AD-6）。
 * 相对路径的解析口径按运行环境不同：
 * - **Web（浏览器）**：与 API 同源，相对路径直接可用 → 原样返回；
 * - **桌面（Tauri）**：页面源不是 API 源，`<img>` 标签**不经过** axios 实例的
 *   baseURL / offlineApiGate 改写（该闸门注释明确「静态资源走标签不设限」），
 *   故必须用配置的服务器地址补全，否则整片头像变破图。
 *
 * `axios.defaults.baseURL` 正是该环境差异的既有标识：桌面网关在启动时把它同步为
 * 配置的服务器地址（`offlineApiGate.ts`），Web 端不设（空串）。故此处复用它，
 * 不新增第二套「当前服务器地址」真相源（L1-016 收敛不变量）。
 *
 * cache-buster 双兜底（2026-10）：服务端已在 avatar_url 内置 ?v= 版本号（换头像即换 URL）。
 * 若上游传入的是**无版本号的旧短路径**（旧数据 / 各页自行拼接），此处追加 `_cb` 参数强制
 * 每次挂载重新取图——与服务端版本号机制叠加形成双兜底（关键逻辑双兜底，项目规范）。
 * 已带 query（含 ?v=）的 URL 不再追加，避免覆盖服务端权威版本号。
 *
 * ⚠️ cache-buster 必须**按挂载稳定**，不得在渲染期取 `Date.now()`：
 * 旧实现每次渲染都拼新 `_cb`，同一头像在每次 setState/重渲染时都变成新 URL →
 * `<img>` 反复重新加载（闪烁）；若 URL 本身 404/403，`onError` 记录的失败 URL
 * 也会被下一次渲染的新 URL 覆盖，形成「加载→失败→占位→再加载」的死循环。
 * 故 buster 由调用方按实例传入（UserAvatar 用 `useState(() => Date.now())` 冻结在挂载时），
 * 默认值取模块加载时刻，保证纯函数在无显式 buster 时也稳定。
 */
export function resolveAvatarSrc(
  url: string | null | undefined,
  cacheBuster: number = FALLBACK_CACHE_BUSTER,
): string | null {
  if (!url) return null;
  // 内联数据 / blob 不是网络资源，无缓存问题，原样使用。
  if (/^(data:|blob:)/i.test(url)) return url;
  // 网络资源（相对路径或绝对地址）：无 query 时追加 cache-buster（已有 query 保持原样，
  // 尊重服务端权威 ?v= 版本号，不覆盖）。
  if (!url.includes('?')) {
    url = `${url}?_cb=${cacheBuster}`;
  }
  if (/^https?:/i.test(url)) return url;
  const base = typeof axios.defaults.baseURL === 'string' ? axios.defaults.baseURL.trim() : '';
  if (!base) return url; // Web：同源，相对路径可用
  // base 可能是 `/api`（相对）或 `https://host`（绝对）；后者才是桌面场景。
  if (!/^https?:/i.test(base)) return url;
  return `${base.replace(/\/+$/, '')}${url.startsWith('/') ? '' : '/'}${url}`;
}

/** 头像尺寸语义：size = 直径 px（对齐各端 CircleAvatar radius×2 口径） */
export function UserAvatar({
  name,
  url,
  size,
  fontSize,
  onClick,
  testId,
}: {
  /** 昵称（同时作 img 的 alt 与无图时的首字符来源；空串时回落 '?'；
   *  首字符统一大写（对齐排行榜 / 个人主页既有的 `.toUpperCase()` 口径，对中文昵称无影响）） */
  name: string;
  url?: string | null;
  /** 直径（px），圆角恒为 50% */
  size: number;
  /** 占位首字符字号（缺省 = 直径 × 0.35，与消息子页历史取值 `radius × 0.7` 精确等价，避免回归） */
  fontSize?: number;
  onClick?: () => void;
  testId?: string;
}) {
  // 图片加载失败（URL 失效 / 403 / 网络不可达）回落占位，避免整站露出破图图标；
  // 记录具体失败的 URL 而非布尔量，URL 变更后自动重试（对齐 OpponentChip 的 avatarFailed 先例）
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  // cache-buster 冻结在挂载时：同一实例的 src 在重渲染间保持稳定（否则会反复重载/闪烁，
  // 且失败态永远追不上新 URL）。换头像时 URL 自身的 ?v= 变化仍会触发重取。
  const [cacheBuster] = useState(() => Date.now());
  const src = resolveAvatarSrc(url, cacheBuster);
  const showImage = Boolean(src) && failedUrl !== src;
  const inner = showImage ? (
    <img
      src={src ?? undefined}
      alt={name}
      data-testid={testId ? `${testId}_img` : undefined}
      onError={() => setFailedUrl(src ?? null)}
      style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover', display: 'block' }}
    />
  ) : (
    <span
      data-testid={testId ? `${testId}_placeholder` : undefined}
      style={{
        fontSize: fontSize ?? size * 0.35,
        color: colors.primary,
        fontWeight: 600,
        lineHeight: 1,
      }}
    >
      {name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
  return (
    <div
      data-testid={testId}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={onClick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } } : undefined}
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        background: showImage ? colors.surfaceSecondaryStrong : colors.primarySoft,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        flexShrink: 0,
        cursor: onClick ? 'pointer' : 'default',
      }}
    >
      {inner}
    </div>
  );
}
