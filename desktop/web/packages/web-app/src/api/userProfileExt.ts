/**
 * 用户主页扩字段访问器（会话AO 2026-09-09 服务端补齐）
 *
 * 背景：GET /social/profile/{id} 与 GET /social/profile/me 的响应
 * 已追加参考端字段 level/is_donor/donor_level/total_likes/signature
 * （core/battle-server models/social.rs 手写 Serialize，中性值语义见该文件注释）。
 * api/social.ts 本批只读（会话纪律：类型追加走新文件），UserProfile 接口
 * 未合入五字段——以本文件的宽化访问器消费；social.ts 类型合入后可删除本文件。
 *
 * 参考端消费：user_profile_page.dart（等级徽标/捐赠标签/签名块/获赞统计）。
 * 服务端中性值说明（勿据此渲染差异化数据）：
 * - total_likes 恒 0（参考端 incrementPlayerTotalLikes 亦无调用方）
 * - level 恒 1（Rust 无经验系统，等价参考端零经验默认）
 * - is_donor 恒 false / donor_level 恒 0（捐赠徽标不渲染）
 * - signature 恒 null（users 表无该列且 PATCH 未持久化，签名块不渲染）
 *
 * ✅ 符合 L1-002（API 层收口）
 */
import type { UserProfile } from './social';

/** 服务端 profile 响应新增的参考端字段（Dart UserProfile.fromJson 契约键） */
export interface UserProfileExt {
  /** 等级（服务端暂恒 1） */
  level: number;
  /** 是否捐赠者（服务端暂恒 false） */
  is_donor: boolean;
  /** 捐赠等级（服务端暂恒 0） */
  donor_level: number;
  /** 累计获赞（服务端暂恒 0） */
  total_likes: number;
  /** 个人签名（服务端暂恒 null：无存储列，缺口已记录） */
  signature: string | null;
}

/** 服务端字段缺失/未升级时的中性回退（与 Rust 序列化值一致） */
const PROFILE_EXT_DEFAULTS: UserProfileExt = {
  level: 1,
  is_donor: false,
  donor_level: 0,
  total_likes: 0,
  signature: null,
};

/** 从 UserProfile 响应读取扩字段（字段缺失时回退中性默认，不抛错） */
export function readUserProfileExt(profile: UserProfile): UserProfileExt {
  const raw = profile as unknown as Partial<UserProfileExt>;
  return {
    level: typeof raw.level === 'number' ? raw.level : PROFILE_EXT_DEFAULTS.level,
    is_donor:
      typeof raw.is_donor === 'boolean' ? raw.is_donor : PROFILE_EXT_DEFAULTS.is_donor,
    donor_level:
      typeof raw.donor_level === 'number' ? raw.donor_level : PROFILE_EXT_DEFAULTS.donor_level,
    total_likes:
      typeof raw.total_likes === 'number' ? raw.total_likes : PROFILE_EXT_DEFAULTS.total_likes,
    signature: typeof raw.signature === 'string' ? raw.signature : null,
  };
}
