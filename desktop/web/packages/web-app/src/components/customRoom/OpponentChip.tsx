/**
 * 对手信息胶囊（B16 · 对齐 Flutter custom_room_banner._OpponentChip）
 *
 * 绿色微底胶囊：对手头像（无头像回落首字母占位，与 Flutter CircleAvatar fallback 一致）
 * + 昵称 + 已加入 ✓。头像 URL 来自房间 status 轮询 opponent_avatar_url
 * （服务端契约见 battle_rest_client.dart:75；Rust 端暂未下发该字段时回落首字母）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 tokens，视觉沿用既有色板）
 */
import { useState } from 'react';
import { colors, typography, borderRadius } from '@loyshowdown/shared-ui';

/** 已加入胶囊绿（对齐 Flutter Colors.green 语义，取既有 success token） */
const JOINED_GREEN = colors.success;

export interface OpponentChipProps {
  /** 对手昵称 */
  name: string;
  /** 对手头像 URL（null/加载失败 → 首字母占位） */
  avatarUrl?: string | null;
}

/** 对手信息胶囊（头像 + 昵称 + 已加入标记） */
export default function OpponentChip({ name, avatarUrl }: OpponentChipProps) {
  // 头像加载失败 → 回落首字母（网络图 404/防盗链容错）
  const [avatarFailed, setAvatarFailed] = useState(false);
  const showImage = Boolean(avatarUrl) && !avatarFailed;
  const initial = name ? name.substring(0, 1).toUpperCase() : '?';

  return (
    <span
      data-testid="custom_room_opponent_chip"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        maxWidth: '100%',
        padding: '4px 8px',
        borderRadius: borderRadius.md,
        background: `${JOINED_GREEN}14`,
        border: `1px solid ${JOINED_GREEN}4D`,
      }}
    >
      {showImage ? (
        <img
          src={avatarUrl ?? undefined}
          alt={name}
          onError={() => setAvatarFailed(true)}
          style={{ width: 20, height: 20, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
        />
      ) : (
        <span
          aria-hidden
          style={{
            width: 20,
            height: 20,
            borderRadius: '50%',
            background: `${colors.primary}26`,
            color: colors.primary,
            fontSize: 10,
            fontWeight: 600,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          {initial}
        </span>
      )}
      <span
        style={{
          ...typography.caption,
          fontWeight: 600,
          color: JOINED_GREEN,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {name}
      </span>
      <span style={{ display: 'flex', color: JOINED_GREEN, flexShrink: 0, fontSize: 13 }} aria-hidden>
        ✓
      </span>
    </span>
  );
}
