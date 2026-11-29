/**
 * API 类型定义
 *
 * 对齐 battle_server 响应格式。
 * 遵循 loy_admin_web 的类型对齐约定。
 *
 * ✅ 符合 L1-002（类型层独立，不含运行时逻辑）
 */

/** 账号信息 */
export interface Account {
  id: string;
  username: string;
  email?: string;
  role: 'player' | 'maintainer' | 'admin';
  created_at: string;
  last_login?: string;
}

/** 玩家信息 */
export interface Player {
  id: string;
  account_id: string;
  nickname: string;
  rating: number;
  rd: number;
  volatility: number;
}

/** 鉴权会话 */
export interface AuthSession {
  account: Account;
  player: Player;
  access_token: string;
  refresh_token: string;
}

/** Token 对 */
export interface TokenPair {
  access_token: string;
  refresh_token: string;
}

/** API 错误响应 */
export interface ApiError {
  error: string;
  message: string;
}

/** 通用分页响应 */
export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}