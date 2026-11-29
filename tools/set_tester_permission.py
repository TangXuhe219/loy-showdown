#!/usr/bin/env python3
"""为指定账号授予战斗助手测试权限。

修复"白名单不生效"问题：
- battle_assistant 的 rollout_percentage=0（灰度模式），仅白名单或 is_tester=1 可用
- feature_flag_whitelist 表为空（管理端操作未写入）
- accounts.is_tester 全为 0

本脚本直接在数据库中设置：
1. UPDATE accounts SET is_tester=1 WHERE username IN (...)
2. INSERT INTO feature_flag_whitelist（battle_assistant + data_hub 两个灰度功能）

注意：服务端运行时直接写 SQLite 是安全的（WAL 模式，读不阻塞写）。
服务端每次 /api/config 请求都查库，修改后即时生效。
客户端通过 main.dart 的 _maybeRefreshAccountInfo（App 回前台时刷新）感知 is_tester 变化。
"""
import sqlite3
from datetime import datetime, timezone

DB_PATH = r'D:\VScodeWorkspace\loy_showdown\packages\battle_server\battle_server.db'

# 需要授权的账号（管理员 + 测试账号）
TARGET_USERNAMES = ['admin', 'test1']

# 需要加入白名单的灰度功能（rollout_percentage=0 的功能）
GRAYDED_FEATURES = ['battle_assistant', 'data_hub']


def main():
    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()

    # 1. 查询目标账号的 ID
    placeholders = ','.join('?' * len(TARGET_USERNAMES))
    cur.execute(
        f'SELECT id, username FROM accounts WHERE username IN ({placeholders})',
        TARGET_USERNAMES,
    )
    accounts = cur.fetchall()
    print(f'=== 目标账号 ({len(accounts)}) ===')
    for acc_id, username in accounts:
        print(f'  id={acc_id}  username={username}')

    if not accounts:
        print('[ERROR] 未找到目标账号')
        conn.close()
        return

    # 2. 设置 is_tester=1
    print('\n=== 设置 is_tester=1 ===')
    for acc_id, username in accounts:
        cur.execute(
            'UPDATE accounts SET is_tester=1 WHERE id=?',
            (acc_id,),
        )
        print(f'  [OK] {username} (id={acc_id[:8]}...) is_tester=1')

    # 3. 添加 feature_flag_whitelist 记录
    now = datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    print(f'\n=== 添加 feature_flag_whitelist 记录 ===')
    for feature_name in GRAYDED_FEATURES:
        for acc_id, username in accounts:
            try:
                cur.execute(
                    'INSERT OR IGNORE INTO feature_flag_whitelist '
                    '(feature_name, account_id, added_at, added_by) '
                    'VALUES (?, ?, ?, ?)',
                    (feature_name, acc_id, now, 'set_tester_permission.py'),
                )
                if cur.rowcount > 0:
                    print(f'  [OK] {feature_name} -> {username}')
                else:
                    print(f'  [SKIP] {feature_name} -> {username} (已存在)')
            except Exception as e:
                print(f'  [FAIL] {feature_name} -> {username}: {e}')

    conn.commit()

    # 4. 验证
    print('\n=== 验证 accounts.is_tester ===')
    cur.execute(
        f'SELECT id, username, is_tester FROM accounts WHERE username IN ({placeholders})',
        TARGET_USERNAMES,
    )
    for acc_id, username, is_tester in cur.fetchall():
        print(f'  username={username}  is_tester={is_tester}')

    print('\n=== 验证 feature_flag_whitelist ===')
    cur.execute('SELECT * FROM feature_flag_whitelist')
    rows = cur.fetchall()
    print(f'  总记录数: {len(rows)}')
    for r in rows:
        print(f'  feature={r[0]}  account_id={r[1][:8]}...  added_at={r[2]}')

    conn.close()
    print('\n[DONE] 权限设置完成')


if __name__ == '__main__':
    main()
