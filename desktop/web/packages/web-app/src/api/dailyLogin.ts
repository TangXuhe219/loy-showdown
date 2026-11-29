/**
 * 每日登录领币 API（POST /social/coins/daily-login）
 *
 * 对齐 Flutter social_api_client.dart claimDailyLoginCoins + daily_login_provider.dart：
 * 服务端（coins.rs claim_daily_login_coins）按「北京时间当日」幂等——每日首次调用发放
 * 5 洛奕币（awarded>0），当日重复调用返回 awarded=0 + already_claimed=true。
 *
 * Web 触发路径（对齐 Flutter MainShell「进入已登录态」即 claim，两条全覆盖）：
 * - App.tsx 冷启动会话恢复成功（fetchMe 通过）
 * - LoginPage 显式登录/注册成功（afterAuth 挂点）
 * 两路径共用 claimDailyLoginCoins：模块级标记保证一次会话最多发起一次请求
 * （与服务端幂等双保险，对齐 Flutter Provider「避免意外重复请求」口径）。
 *
 * 静默契约（对齐 Flutter）：already_claimed / awarded=0 / 网络·服务端错误一律静默，
 * 仅真正发放时由调用方弹提示；失败不阻塞登录主流程，次日登录自然重试。
 */
import client from './client';
import { getAccessToken } from '../stores/authStore';

/** 服务端 DailyCoinResult（coins.rs）：awarded=本次发放数量；balance=发放后余额 */
export interface DailyCoinResult {
  awarded: number;
  balance?: number;
  already_claimed?: boolean;
}

/** 实际发放时的结果（供调用方弹提示；其余场景返回 null 静默） */
export interface DailyLoginClaimAwarded {
  amount: number;
}

/** 会话级幂等标记：显式登录与会话恢复双路径共用，一次 JS 会话最多请求一次 */
let claimedThisSession = false;

/**
 * 领取每日登录奖励。
 *
 * 未登录（无 access token）→ 不发请求直接返回 null；
 * 本会话已尝试过 → 不再重复请求；
 * already_claimed / awarded=0 / 请求失败 → 返回 null（调用方静默）。
 * 离线闸门（offlineApiGate）场景请求自然短路/失败，同样走静默分支。
 */
export async function claimDailyLoginCoins(): Promise<DailyLoginClaimAwarded | null> {
  if (!getAccessToken() || claimedThisSession) return null;
  claimedThisSession = true;
  try {
    const { data } = await client.post<DailyCoinResult>('/social/coins/daily-login');
    if (data?.awarded && data.awarded > 0 && !data.already_claimed) {
      return { amount: data.awarded };
    }
    return null;
  } catch {
    // 网络/服务端错误：静默（对齐 Flutter DailyLoginCoinsError 不打扰用户）
    return null;
  }
}
