"""重置服务端账号密码（用 bcrypt cost=12 哈希，兼容 Dart PasswordHasher）。

使用方式：
    python tools/reset_admin_password.py
    python tools/reset_admin_password.py --username admin
    python tools/reset_admin_password.py --username admin --password NewPass123

交互式输入密码（不回显），密码不会出现在 shell 历史中。

前置条件：
1. pip install bcrypt
2. 服务端数据库文件存在（默认 packages/battle_server/battle_server.db）

注意：
- SQLite 在 WAL 模式下允许并发读写，重置密码无需停止服务端
- 密码要求 ≥ 8 位（与服务端 PasswordHasher.validateStrength 一致）
"""
import argparse
import getpass
import sqlite3
import sys
from pathlib import Path

try:
    import bcrypt
except ImportError:
    print('错误：未安装 bcrypt 库，请运行: pip install bcrypt', file=sys.stderr)
    sys.exit(1)

# 当前服务端使用的数据库文件（从 packages/battle_server 目录启动）
DEFAULT_DB = Path(__file__).resolve().parent.parent / 'packages' / 'battle_server' / 'battle_server.db'


def reset_password(db_path: Path, username: str, new_password: str) -> bool:
    """重置指定账号的密码，返回是否成功。"""
    if not db_path.is_file():
        print(f'错误：数据库文件不存在: {db_path}', file=sys.stderr)
        return False

    # 校验密码强度（与服务端 validateStrength 一致：≥ 8 位）
    if len(new_password) < 8:
        print('错误：密码需至少 8 位', file=sys.stderr)
        return False

    # 用 bcrypt cost=12 哈希（与服务端 PasswordHasher.cost 一致）
    password_hash = bcrypt.hashpw(new_password.encode('utf-8'), bcrypt.gensalt(rounds=12)).decode('utf-8')

    conn = sqlite3.connect(db_path)
    try:
        cur = conn.cursor()
        # 检查账号是否存在
        cur.execute('SELECT username, role FROM accounts WHERE username = ?', (username,))
        row = cur.fetchone()
        if row is None:
            print(f'错误：账号 "{username}" 不存在', file=sys.stderr)
            return False
        print(f'  找到账号: username={row[0]}, role={row[1]}')

        # 更新密码哈希
        cur.execute(
            'UPDATE accounts SET password_hash = ? WHERE username = ?',
            (password_hash, username),
        )
        if cur.rowcount == 0:
            print(f'错误：更新失败，未影响任何行', file=sys.stderr)
            return False
        conn.commit()
        print(f'  密码已更新（bcrypt cost=12）')
        return True
    except Exception as e:
        print(f'错误：数据库操作失败: {e}', file=sys.stderr)
        return False
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(description='重置服务端账号密码')
    parser.add_argument('--username', '-u', default='admin', help='要重置的账号用户名（默认 admin）')
    parser.add_argument('--password', '-p', help='新密码（不提供则交互输入，推荐）')
    parser.add_argument('--db', default=str(DEFAULT_DB), help=f'数据库文件路径（默认 {DEFAULT_DB}）')
    args = parser.parse_args()

    db_path = Path(args.db)
    print(f'数据库: {db_path}')
    print(f'账号:   {args.username}')

    password = args.password or getpass.getpass('新密码 (≥8位): ')
    confirm = getpass.getpass('确认新密码: ')
    if password != confirm:
        print('错误：两次输入的密码不一致', file=sys.stderr)
        return 1

    print(f'\n重置中...')
    if reset_password(db_path, args.username, password):
        print(f'\n重置成功！')
        print(f'  现在可以用 {args.username} + 新密码登录服务端:')
        print(f'  阶段 1 后数据包上传改用 sync_to_server.py，不再需要 admin 账号登录')
        print(f'  获取 JWT: POST /admin/login (admin/reviewer 角色)')
        return 0
    return 1


if __name__ == '__main__':
    raise SystemExit(main())
