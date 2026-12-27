/**
 * 鉴权 API
 *
 * 登录/登出/注册/获取当前账号。
 * 对齐 battle_server auth_routes.dart。
 *
 * ✅ 符合 L1-002（API 层收口）
 * ✅ 符合 L1-005（UI 不直接调用 API）
 */
import client from './client';
import type { AuthSession, Account } from '../types/api';

export const authApi = {
  /** 登录 */
  login: async (username: string, password: string): Promise<AuthSession> => {
    const { data } = await client.post('/auth/login', { username, password });
    return data;
  },

  /**
   * 注册（邮箱验证码流程，对齐 Flutter auth_provider.register 与后端 /auth/register）。
   * 请求体需 email + email_code（先验证后注册，email_verified=1）。
   * privacy_consent（ADR-027）：注册页已单独勾选《隐私政策》才可注册；服务端校验必填。
   * privacy_policy_version（ADR-568）：勾选时所同意的政策版本（调用方传当前版本常量），
   * 服务端落账号级版本——注册后登录任何端都不再弹重同意门；缺省（旧调用方）只落同意时间。
   * user_agreement_consent（migration035）：注册页单独勾选《用户协议》，服务端落同意时间。
   */
  register: async (
    username: string,
    password: string,
    email: string,
    emailCode: string,
    privacyConsent = true,
    userAgreementConsent = true,
    privacyPolicyVersion?: string,
  ): Promise<AuthSession> => {
    const { data } = await client.post('/auth/register', {
      username,
      password,
      email,
      email_code: emailCode,
      privacy_consent: privacyConsent,
      user_agreement_consent: userAgreementConsent,
      ...(privacyPolicyVersion ? { privacy_policy_version: privacyPolicyVersion } : {}),
    });
    return data;
  },

  /** 发送注册邮箱验证码（公开端点；对齐后端 /auth/email/send-register-code，M7 真实邮件投递） */
  sendRegisterCode: async (email: string): Promise<void> => {
    await client.post('/auth/email/send-register-code', { email });
  },

  /**
   * 发送忘记密码验证码（公开端点；对齐后端 /auth/email/send-reset-code）。
   * M7 起为真实邮件投递（Resend），限流 60s×1 / 每日 10 次；
   * 服务不可用返回 503 {error:"mail_send_failed"}。
   */
  sendResetCode: async (email: string): Promise<void> => {
    await client.post('/auth/email/send-reset-code', { email });
  },

  /**
   * 重置密码（公开端点；对齐后端 /auth/reset-password）。
   * email + code + new_password；成功即重置密码并撤销该账号全部会话。
   */
  resetPassword: async (email: string, code: string, newPassword: string): Promise<void> => {
    await client.post('/auth/reset-password', { email, code, new_password: newPassword });
  },

  /** 发送绑定邮箱验证码（登录；目标邮箱须未被占用，冲突 409） */
  sendBindCode: async (email: string): Promise<void> => {
    await client.post('/auth/email/send-bind-code', { email });
  },

  /** 绑定邮箱（登录；返回最新账号信息，调用方应同步更新 authStore） */
  bindEmail: async (email: string, code: string): Promise<Account> => {
    const { data } = await client.post('/auth/email/bind', { email, code });
    return data.account as Account;
  },

  /**
   * 发送换绑邮箱验证码（登录；/auth/email/send-code 为绑定/换绑共用端点）。
   * purpose=change：验证码发到新邮箱（5 分钟内有效、单次使用）；限流同 bind（60s×1 / 日 10 次）。
   */
  sendChangeCode: async (email: string): Promise<void> => {
    await client.post('/auth/email/send-code', { email, purpose: 'change' });
  },

  /**
   * 换绑邮箱（登录；对齐参考端 auth_api_client.dart changeEmail）。
   * 需当前密码确认（防他人在已登录设备上恶意换绑）+ 发往新邮箱的 purpose=change 验证码；
   * 前置：账号已绑定邮箱（未绑定应走 bindEmail）。成功返回 {changed:true}，
   * 不回传账号信息——调用方应重新拉 /auth/me 同步 authStore。
   * 错误：400（密码错/验证码无效/未绑定，服务端不区分）/ 409 新邮箱被占用。
   */
  changeEmail: async (currentPassword: string, newEmail: string, code: string): Promise<void> => {
    await client.post('/auth/email/change', {
      current_password: currentPassword,
      new_email: newEmail,
      code,
    });
  },

  /** 获取当前账号信息（会话恢复）。
   *  2026-09-04 修复：服务端 /auth/me 返回 {account, player} 包装（同 register/login），
   *  此前直接返回 data 导致 setAccount 拿到包装对象、account.id 恒为 undefined——
   *  刷新后所有「仅作者可见」入口（文章编辑/删除等）全部判定失败。 */
  fetchMe: async (): Promise<Account> => {
    const { data } = await client.get('/auth/me');
    return data.account as Account;
  },

  /**
   * 更新个人资料（PATCH /social/profiles/me；username + 匿名开关 DBT-PROTO-010 +
   * 隐私三项 ADR-568）。
   * `privacy`：主页/粉丝列表/关注列表可见性——服务端 `update_user_profile_fields`
   * COALESCE 落库（仅携带字段更新）；本批起网页真正下发（此前只写本地，换端不一致）。
   */
  updateProfile: async (params: {
    username?: string;
    isAnonymous?: boolean;
    privacy?: {
      followersListVisible: boolean;
      followingListVisible: boolean;
      profileVisible: 'public' | 'private';
    };
  }): Promise<void> => {
    await client.patch('/social/profiles/me', {
      username: params.username,
      // 仅在携带时下发（undefined 被 JSON 序列化丢弃 ⇒ 服务端保持原值）
      ...(params.isAnonymous !== undefined ? { is_anonymous: params.isAnonymous } : {}),
      ...(params.privacy
        ? {
            followers_list_visible: params.privacy.followersListVisible ? 1 : 0,
            following_list_visible: params.privacy.followingListVisible ? 1 : 0,
            profile_visible: params.privacy.profileVisible,
          }
        : {}),
    });
  },

  /** 登出 */
  logout: async (): Promise<void> => {
    await client.post('/auth/logout');
  },
};