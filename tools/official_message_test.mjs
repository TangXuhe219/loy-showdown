/**
 * 官方消息管理端数据源验证
 *
 * 场景：注册 admin + 普通用户 → sqlite3 提升 admin 角色 → admin 发布广播消息 →
 * 普通用户 GET /messages/official 收到 → 指定 user_id 发布（仅目标用户收到）→
 * 已读后 is_read=true → unread-count 归零 → read-all 全部已读。
 */
import { execSync } from 'node:child_process';
import { registerUser } from './_reg.mjs';

const BASE = 'http://localhost:3000';
const now = Date.now().toString(36);
const DB = 'core/battle-server/data/m2c/battle.db';

async function api(path, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status >= 400 && !data.error) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(data)}`);
  return data;
}

async function main() {
  const ua = `oa_${now}`, un = `on_${now}`;
  const regAdmin = await registerUser(api, ua);
  const regUser = await registerUser(api, un);
  const adminId = regAdmin.account.id, userId = regUser.account.id;
  console.log('1. 注册 admin/用户 ✓');

  // sqlite3 提升 admin 角色（测试库）
  execSync(`sqlite3 "${DB}" "UPDATE users SET role='admin' WHERE id='${adminId}';"`);
  console.log('2. 提升 admin 角色 ✓');

  // admin 发布广播消息（未指定 user_id → 全员）
  const pub = await api('/admin/official-messages', { method: 'POST', token: regAdmin.access_token, body: { title: '赛季结算公告', content: '本赛季将于近期结算，请及时完成对局。', category: 'system' } });
  if (pub.inserted < 2) throw new Error(`广播插入数异常: ${JSON.stringify(pub)}`);
  console.log(`3. admin 发布广播 ✓ inserted=${pub.inserted}`);

  // 普通用户读取 → 应收到 1 条
  const list1 = await api('/messages/official', { token: regUser.access_token });
  const bc = list1.find((m) => m.title === '赛季结算公告');
  if (!bc) throw new Error(`用户未收到广播: ${JSON.stringify(list1)}`);
  console.log(`4. 用户收到广播 ✓ title=${bc.title} category=${bc.category} is_read=${bc.is_read}`);

  // admin 指定 user_id 发布 → 仅目标用户收到
  await api('/admin/official-messages', { method: 'POST', token: regAdmin.access_token, body: { title: '专属奖励', content: '您获得了赛季专属奖励。', category: 'reward', user_id: userId } });
  const list2 = await api('/messages/official', { token: regUser.access_token });
  if (!list2.some((m) => m.title === '专属奖励')) throw new Error(`指定发布未送达: ${JSON.stringify(list2)}`);
  console.log('5. 指定 user_id 发布 ✓ 目标用户收到');

  // 已读
  const target = list2.find((m) => m.title === '专属奖励');
  await api(`/messages/official/${target.id}/read`, { method: 'POST', token: regUser.access_token });
  const list3 = await api('/messages/official', { token: regUser.access_token });
  if (!list3.find((m) => m.id === target.id)?.is_read) throw new Error('已读未生效');
  console.log('6. 已读生效 ✓');

  // unread-count：广播公告未读 → count > 0
  const unread1 = await api('/messages/official/unread-count', { token: regUser.access_token });
  if (!unread1.count || unread1.count < 1) throw new Error(`unread-count 异常: ${JSON.stringify(unread1)}`);
  console.log(`7. unread-count ✓ count=${unread1.count}`);

  // read-all：全部已读 → count 归零
  await api('/messages/official/read-all', { method: 'POST', token: regUser.access_token });
  const unread2 = await api('/messages/official/unread-count', { token: regUser.access_token });
  if (unread2.count !== 0) throw new Error(`read-all 后 count 未归零: ${JSON.stringify(unread2)}`);
  console.log('8. read-all ✓ count=0');

  // 非 admin 发布 → 403
  try {
    await api('/admin/official-messages', { method: 'POST', token: regUser.access_token, body: { title: '越权', content: 'x' } });
    throw new Error('非 admin 应被拒绝');
  } catch (e) {
    if (!String(e.message).includes('403')) throw e;
    console.log('9. 非 admin 发布被拒绝（403）✓');
  }

  console.log('\n✅ 官方消息管理端数据源验证通过（广播/指定/读取/已读/unread-count/read-all/鉴权）');
}

main().catch((e) => {
  console.error('\n❌ 验证失败:', e.message);
  process.exit(1);
});
