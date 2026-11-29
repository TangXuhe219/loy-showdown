/**
 * 用户资料数据层（本地存储）
 *
 * Web 端 social API（PATCH /social/profiles/me）未接入前，
 * 昵称/个性签名等编辑结果本地持久化，覆盖展示（见 known_gaps）。
 *
 * ✅ 符合 L1-001（数据层独立）、L1-008（存储 key 集中）
 */
import { safeStorage } from '../utils/safeStorage';

/** Web 端本地资料（昵称 + 个性签名；其余展示字段来自 authStore） */
export interface WebProfile {
  nickname: string;
  bio: string;
}

const STORAGE_KEY = 'loy.profile.v1';

/** 加载本地资料（无则返回默认） */
export function loadProfile(): WebProfile {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { nickname: '', bio: '' };
    const parsed = JSON.parse(raw) as Partial<WebProfile>;
    return { nickname: parsed.nickname ?? '', bio: parsed.bio ?? '' };
  } catch {
    return { nickname: '', bio: '' };
  }
}

/** 持久化本地资料 */
export function saveProfile(profile: WebProfile): void {
  safeStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
}
