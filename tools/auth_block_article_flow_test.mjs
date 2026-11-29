// Loy Showdown · 遗留实测补齐：认证/邮箱验证码 + 黑名单拦截 + 文章编辑链路（2026-09-10）
//
// 背景：`Web_Flutter_逐页对齐复核_20260910.md` §六「动态实测未覆盖」列出四条链路
// （登录 / 邮箱验证码 / 黑名单拦截 / 在线对战 / 文章编辑）。其中「在线对战」已由
// six_stat_contract_test.mjs + reverse_link_test.mjs 覆盖，本脚本补齐其余三条。
//
// 覆盖范围：
//   A 认证与邮箱验证码：注册（正/负例）→ 重复注册 409 → 用户名登录 / 邮箱登录 / 错密码 401
//     → refresh 旋转（旧 token 失效）→ logout → 重置密码（旧密码失效）→ 换绑邮箱
//   B 黑名单拦截：A 拉黑 B → B 无法发起会话(403) → 列表可见 → 解除后可发 → 再拉黑后会话内发送 403
//   C 文章编辑链路：创建 → 详情 → 作者更新 → 非作者改/删 403 → 列表可见 → 作者删除 → 详情 404
//
// 运行前提：
//   - 服务端已启动（默认 http://localhost:3000，BASE_URL 可覆盖）
//   - **未配置 RESEND_API_KEY**（dev 降级：验证码接口回带 dev_code；生产环境本脚本无法取码）
//   - MODERATION_ENABLED 未开启（默认关闭 → 文本审核直接放行，文章创建不会被 422 拦）
//
// 运行：node auth_block_article_flow_test.mjs

import { registerUser } from './_reg.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const now = Date.now().toString(36);
const PWD1 = 'secret123';
const PWD2 = 'secret456';

const PASSED = [];
const FAILED = [];
const OBSERVED = [];

function check(name, cond, detail = '') {
  if (cond) {
    PASSED.push(name);
    console.log(`  ✅ ${name}`);
  } else {
    FAILED.push(name);
    console.log(`  ❌ ${name}  ${detail}`);
  }
}

/** 原始请求：不抛错，返回 {status, data}，便于断言负例状态码 */
async function req(path, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

const expectStatus = (name, r, expected) =>
  check(name, r.status === expected, `期望 ${expected}，实得 ${r.status} ${JSON.stringify(r.data)?.slice(0, 140)}`);

/** 允许一组可接受状态（如「新建会话 201 / 复用既有会话 200」） */
const expectStatusIn = (name, r, expectedList) =>
  check(name, expectedList.includes(r.status), `期望 ${expectedList.join('/')}，实得 ${r.status} ${JSON.stringify(r.data)?.slice(0, 140)}`);

/** `_reg.mjs` registerUser 所需的 api 形状（失败即抛） */
const apiForReg = async (path, { method = 'POST', body } = {}) => {
  const r = await req(path, { method, body });
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};

// ───────────────────────── A. 认证与邮箱验证码 ─────────────────────────

async function flowAuth() {
  console.log('\nA. 认证与邮箱验证码');
  const user = `auth_${now}`;
  const email1 = `${user}@t.com`;
  const email2 = `${user}_new@t.com`;

  // A1 验证码：先测负例（错误验证码 → 400），再用真码注册
  const c1 = await req('/auth/email/send-register-code', { method: 'POST', body: { email: email1 } });
  expectStatus('A1 发送注册验证码 → 200', c1, 200);
  check('A1b dev 降级回带 dev_code（未配置 RESEND）', typeof c1.data?.dev_code === 'string', JSON.stringify(c1.data));

  const badReg = await req('/auth/register', {
    method: 'POST',
    body: { username: user, email: email1, password: PWD1, email_code: '000000', privacy_consent: true },
  });
  expectStatus('A2 错误验证码注册 → 400', badReg, 400);

  const c2 = await req('/auth/email/send-register-code', { method: 'POST', body: { email: email1 } });
  const reg = await req('/auth/register', {
    method: 'POST',
    body: { username: user, email: email1, password: PWD1, email_code: c2.data.dev_code, privacy_consent: true },
  });
  expectStatus('A3 正确验证码注册 → 200', reg, 200);
  check(
    'A3b 注册响应含 access/refresh_token + account.id + player.id',
    !!reg.data?.access_token && !!reg.data?.refresh_token && !!reg.data?.account?.id && !!reg.data?.player?.id,
    JSON.stringify(Object.keys(reg.data ?? {})),
  );
  const accountId = reg.data.account.id;
  const emailVerified = reg.data.account.email;
  check('A3c 注册邮箱回显一致', emailVerified === email1, `${emailVerified} vs ${email1}`);

  // A4 重复注册（同用户名 + 新邮箱）→ 409（服务端不区分用户名/邮箱冲突）
  const c3 = await req('/auth/email/send-register-code', { method: 'POST', body: { email: `${user}_dup@t.com` } });
  const dup = await req('/auth/register', {
    method: 'POST',
    body: { username: user, email: `${user}_dup@t.com`, password: PWD1, email_code: c3.data.dev_code, privacy_consent: true },
  });
  expectStatus('A4 重复用户名注册 → 409', dup, 409);

  // A5 登录三态
  const loginName = await req('/auth/login', { method: 'POST', body: { username: user, password: PWD1 } });
  expectStatus('A5 用户名登录 → 200', loginName, 200);
  const loginEmail = await req('/auth/login', { method: 'POST', body: { email: email1, password: PWD1 } });
  expectStatus('A5b 邮箱登录 → 200', loginEmail, 200);
  const loginBad = await req('/auth/login', { method: 'POST', body: { username: user, password: 'wrong-pass' } });
  expectStatus('A5c 错误密码 → 401', loginBad, 401);

  // A6 refresh 旋转：旧 refresh 立即失效
  const oldRefresh = loginName.data.refresh_token;
  const r1 = await req('/auth/refresh', { method: 'POST', body: { refresh_token: oldRefresh } });
  expectStatus('A6 refresh 换新令牌对 → 200', r1, 200);
  const r2 = await req('/auth/refresh', { method: 'POST', body: { refresh_token: oldRefresh } });
  expectStatus('A6b 旧 refresh 复用 → 401（旋转生效）', r2, 401);

  // A7 logout（access 仍有效，刷新令牌被撤销）
  const logout = await req('/auth/logout', { method: 'POST', token: r1.data.access_token, body: { refresh_token: r1.data.refresh_token } });
  expectStatus('A7 logout → 200', logout, 200);
  const me = await req('/auth/me', { token: r1.data.access_token });
  expectStatus('A7b logout 后 access 仍可访问 /auth/me → 200', me, 200);
  const r3 = await req('/auth/refresh', { method: 'POST', body: { refresh_token: r1.data.refresh_token } });
  expectStatus('A7c logout 后该 refresh 失效 → 401', r3, 401);

  // A8 重置密码：旧密码失效、新密码可登录
  const rc = await req('/auth/email/send-reset-code', { method: 'POST', body: { email: email1 } });
  check('A8 发送重置验证码 → 200 且回带 dev_code', rc.status === 200 && !!rc.data?.dev_code, JSON.stringify(rc.data));
  const reset = await req('/auth/reset-password', {
    method: 'POST',
    body: { email: email1, code: rc.data.dev_code, new_password: PWD2 },
  });
  expectStatus('A8b 重置密码 → 200', reset, 200);
  check('A8c 重置响应为 {ok:true}', reset.data?.ok === true, JSON.stringify(reset.data));
  const oldPwd = await req('/auth/login', { method: 'POST', body: { username: user, password: PWD1 } });
  expectStatus('A8d 旧密码登录 → 401', oldPwd, 401);
  const newPwd = await req('/auth/login', { method: 'POST', body: { email: email1, password: PWD2 } });
  expectStatus('A8e 新密码登录 → 200', newPwd, 200);

  // A9 换绑邮箱（需登录 + 当前密码 + 新邮箱验证码）
  const changeCode = await req('/auth/email/send-code', {
    method: 'POST',
    token: newPwd.data.access_token,
    body: { email: email2, purpose: 'change' },
  });
  check('A9 发送换绑验证码（purpose=change）→ 200 且回带 dev_code', changeCode.status === 200 && !!changeCode.data?.dev_code, JSON.stringify(changeCode.data));
  const change = await req('/auth/email/change', {
    method: 'POST',
    token: newPwd.data.access_token,
    body: { current_password: PWD2, new_email: email2, code: changeCode.data.dev_code },
  });
  expectStatus('A9b 换绑邮箱 → 200 {changed:true}', change, 200);
  check('A9c 换绑响应 changed=true', change.data?.changed === true, JSON.stringify(change.data));
  const loginNewEmail = await req('/auth/login', { method: 'POST', body: { email: email2, password: PWD2 } });
  expectStatus('A9d 新邮箱登录 → 200', loginNewEmail, 200);
  const loginOldEmail = await req('/auth/login', { method: 'POST', body: { email: email1, password: PWD2 } });
  expectStatus('A9e 旧邮箱登录 → 401', loginOldEmail, 401);

  return { username: user, accountId, token: loginNewEmail.data.access_token, password: PWD2 };
}

// ───────────────────────── B. 黑名单拦截 ─────────────────────────

async function flowBlacklist() {
  console.log('\nB. 黑名单拦截（私信闸门）');
  const aUser = `blka_${now}`;
  const bUser = `blkb_${now}`;
  const regA = await registerUser(apiForReg, aUser);
  const regB = await registerUser(apiForReg, bUser);
  const aId = regA.account.id;
  const bId = regB.account.id;

  const block = await req(`/social/blacklist/${bId}`, { method: 'POST', token: regA.access_token, body: { reason: 'flow test' } });
  expectStatus('B1 A 拉黑 B → 200', block, 200);
  const blockAgain = await req(`/social/blacklist/${bId}`, { method: 'POST', token: regA.access_token, body: {} });
  expectStatus('B1b 重复拉黑幂等 → 200', blockAgain, 200);

  const startBlocked = await req('/social/messages', { method: 'POST', token: regB.access_token, body: { peerAccountId: aId } });
  expectStatus('B2 被拉黑方发起会话 → 403（拉黑闸门）', startBlocked, 403);

  const list = await req('/social/blacklist', { token: regA.access_token });
  const listed = Array.isArray(list.data) && list.data.some((e) => e.blocked_account_id === bId);
  check('B3 黑名单列表含被拉黑账号', list.status === 200 && listed, `${list.status} ${JSON.stringify(list.data)?.slice(0, 160)}`);

  const unblock = await req(`/social/blacklist/${bId}`, { method: 'DELETE', token: regA.access_token });
  expectStatus('B4 A 解除拉黑 → 200', unblock, 200);
  const startOk = await req('/social/messages', { method: 'POST', token: regB.access_token, body: { peerAccountId: aId } });
  expectStatusIn('B4b 解除后 B 可发起会话 → 200/201', startOk, [200, 201]);
  const conversationId = startOk.data?.conversation?.id;
  check('B4c 会话响应含 conversation.id', typeof conversationId === 'string' && conversationId.length > 0, JSON.stringify(startOk.data)?.slice(0, 160));

  const sendOk = await req(`/social/messages/${conversationId}/messages`, { method: 'POST', token: regB.access_token, body: { content: '拉黑解除后应可发送' } });
  expectStatusIn('B5 解除后会话内发送 → 200/201', sendOk, [200, 201]);

  await req(`/social/blacklist/${bId}`, { method: 'POST', token: regA.access_token, body: {} });
  const sendBlocked = await req(`/social/messages/${conversationId}/messages`, { method: 'POST', token: regB.access_token, body: { content: '拉黑中不应送达' } });
  expectStatus('B6 再度拉黑后会话内发送 → 403', sendBlocked, 403);
  await req(`/social/blacklist/${bId}`, { method: 'DELETE', token: regA.access_token });

  // 已知缺口观察（不计入失败）：拉黑不拦关注 / 主页恒 200 / 旧 /messages/send 通道无闸门
  const follow = await req(`/social/profiles/${aId}/follow`, { method: 'POST', token: regB.access_token });
  OBSERVED.push(`被拉黑方仍可关注（POST /social/profiles/{id}/follow → HTTP ${follow.status}）—— 已知缺口：全局仅 2 处拉黑闸门（private_messages start/send）`);
  const profile = await req(`/social/profile/${aId}`, { token: regB.access_token });
  OBSERVED.push(`被拉黑方查看主页未被拒（HTTP ${profile.status}）—— 已知缺口（契约记录为恒 200）`);
}

// ───────────────────────── C. 文章编辑链路 ─────────────────────────

async function flowArticles() {
  console.log('\nC. 文章编辑链路（作者权限）');
  const authorUser = `arta_${now}`;
  const otherUser = `artb_${now}`;
  const author = await registerUser(apiForReg, authorUser);
  const other = await registerUser(apiForReg, otherUser);

  const title = `实测文章 ${now}`;
  const created = await req('/social/articles', {
    method: 'POST',
    token: author.access_token,
    body: { title, content_json: '{"ops":[{"insert":"正文\\n"}]}', summary: '契约实测摘要', tags: ['实测'] },
  });
  expectStatus('C1 创建文章 → 200', created, 200);
  const articleId = created.data?.article_id;
  check('C1b 创建响应含 article_id', typeof articleId === 'string' && articleId.length > 0, JSON.stringify(created.data)?.slice(0, 160));

  const detail = await req(`/social/articles/${articleId}`);
  check('C2 公开详情可见且标题一致', detail.status === 200 && detail.data?.article?.title === title, `${detail.status} ${JSON.stringify(detail.data)?.slice(0, 160)}`);

  const updated = await req(`/social/articles/${articleId}`, {
    method: 'PUT',
    token: author.access_token,
    body: { title: `${title}（已更新）`, summary: '契约实测摘要-更新' },
  });
  expectStatus('C3 作者更新 → 200', updated, 200);
  check('C3b 更新响应含 updated_at', typeof updated.data?.updated_at === 'string', JSON.stringify(updated.data));

  const otherUpdate = await req(`/social/articles/${articleId}`, {
    method: 'PUT',
    token: other.access_token,
    body: { title: '非作者篡改' },
  });
  expectStatus('C4 非作者更新 → 403（作者校验）', otherUpdate, 403);

  const otherDelete = await req(`/social/articles/${articleId}`, { method: 'DELETE', token: other.access_token });
  expectStatus('C5 非作者删除 → 403', otherDelete, 403);

  const list = await req('/social/articles?page=1&page_size=50');
  const inList = Array.isArray(list.data?.articles) && list.data.articles.some((a) => (a.id ?? a.article_id) === articleId);
  check('C6 公开列表含该文章（is_published 默认 true）', list.status === 200 && inList, `${list.status} keys=${Object.keys(list.data ?? {})}`);

  const del = await req(`/social/articles/${articleId}`, { method: 'DELETE', token: author.access_token });
  expectStatus('C7 作者删除 → 200 {deleted:true}', del, 200);
  check('C7b 删除响应 deleted=true', del.data?.deleted === true, JSON.stringify(del.data));
  const afterDel = await req(`/social/articles/${articleId}`);
  expectStatus('C8 删除后详情 → 404', afterDel, 404);

  OBSERVED.push('旧通道 /articles/{id} PUT/DELETE 无作者校验（任何登录用户可改删）—— 已由本轮调研发现，属独立缺口，未在本脚本断言');
}

async function main() {
  console.log(`BASE=${BASE}`);
  const env = await req('/health');
  if (env.status !== 200) throw new Error(`服务端不可达（/health → ${env.status}），请先启动 battle-server`);

  await flowAuth();
  await flowBlacklist();
  await flowArticles();

  if (OBSERVED.length) {
    console.log('\n观察项（已知缺口，不计入失败）：');
    OBSERVED.forEach((o) => console.log(`  · ${o}`));
  }
  console.log(`\n结果：通过 ${PASSED.length} 项，失败 ${FAILED.length} 项`);
  if (FAILED.length) {
    console.error('❌ 失败项：' + FAILED.join(' / '));
    process.exit(1);
  }
  console.log('✅ 认证 / 邮箱验证码 / 黑名单拦截 / 文章编辑链路 实测全部通过');
}

main().catch((e) => {
  console.error('\n❌ 实测失败:', e.message);
  process.exit(1);
});
