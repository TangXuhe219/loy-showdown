/**
 * 测试注册 helper（M7 邮件验证码 + ADR-027 隐私同意适配）
 *
 * 注册契约（2026-09 现行）：先 send-register-code 获取验证码（email_codes 原子消费），
 * 注册体必传 email_code + privacy_consent:true（缺失/false → 400）。
 * 本地邮件未配置时服务端返回 dev_code（DEV 降级）；无 dev_code（邮件已配置）时
 * 本 helper 无法自动取码，注册会 400，调用方按各自 fallback 处理。
 * 注意：同邮箱验证码 60s 限发 1 次 + 单次消费，重跑须换新用户名（新邮箱）。
 */
export async function registerUser(api, username, password = 'secret123') {
  const email = `${username}@t.com`;
  const c = await api('/auth/email/send-register-code', { method: 'POST', body: { email } });
  if (!c.dev_code) throw new Error(`send-register-code 无 dev_code（邮件服务已配置？）: ${JSON.stringify(c)}`);
  return api('/auth/register', {
    method: 'POST',
    body: { username, email, password, email_code: c.dev_code, privacy_consent: true },
  });
}
