#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
版本调整种子数据导入脚本（版本调整系统新增，2026-08-13）。

用法：
  python tools/seed_version_adjustments.py [--base-url http://localhost:8787]

通过 Admin API 创建版本调整记录，适用于任何数据库引擎（SQLite / PostgreSQL）。
需要服务端已部署并运行，且存在 admin 账号。

流程：
1. 登录获取 token
2. 逐条创建版本调整记录（含关联精灵和调整内容）
3. 输出结果统计
"""

import os
import argparse
import json
import sys
import time
from datetime import datetime, timezone
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError

# ── 配置 ──────────────────────────────────────────────────────────

DEFAULT_BASE_URL = 'http://localhost:8787'

# 管理员凭据（从环境变量读取，避免硬编码）
ADMIN_USERNAME_ENV = 'LOV_ADMIN_USERNAME'
ADMIN_PASSWORD_ENV = 'LOV_ADMIN_PASSWORD'
DEFAULT_ADMIN_USERNAME = 'admin'
DEFAULT_ADMIN_PASSWORD = os.environ["LOY_SEED_ADMIN_PASSWORD"]
# ── 版本调整数据 ──────────────────────────────────────────────────

def build_adjustments():
    """构建版本调整数据列表。"""
    now = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')

    return [
        {
            "title": "2026-08-13 精灵特性与种族资质调整",
            "adjustment_time": now,
            "affected_pets": [426, 408, 433, 397, 392],
            "content": [
                {"type": "change", "text": "「炮米花」「寄生」机制调整：回合结束时，从寄生来源吸收6%→2%生命。(草系精灵免疫此效果)"},
                {"type": "increase", "text": "「炮米花」种族资质：生命107→115"},
                {"type": "increase", "text": "「炮米花」种族资质：物攻93→99"},
                {"type": "increase", "text": "「炮米花」种族资质：魔攻95→100"},
                {"type": "increase", "text": "「炮米花」种族资质：物防105→110"},
                {"type": "increase", "text": "「炮米花」种族资质：魔防105→110"},
                {"type": "increase", "text": "「障眼魔」种族资质：生命113→134"},
                {"type": "increase", "text": "「障眼魔」种族资质：物防85→96"},
                {"type": "increase", "text": "「障眼魔」种族资质：魔防98→110"},
                {"type": "change", "text": '「流明坎德拉」特性「光度换算」：携带的火系技能获得选择：使用后失去15%生命，光系技能威力永久+20→30'},
                {"type": "increase", "text": "「流明坎德拉」种族资质：生命111→121"},
                {"type": "decrease", "text": "「流明坎德拉」种族资质：物攻109→96"},
                {"type": "decrease", "text": "「流明坎德拉」种族资质：魔攻118→104"},
                {"type": "increase", "text": "「友爱星飞」种族资质：生命108→122"},
                {"type": "increase", "text": "「友爱星飞」种族资质：物攻32→37"},
                {"type": "increase", "text": "「友爱星飞」种族资质：魔攻102→116"},
                {"type": "change", "text": '「饮雪狂兽」特性「冰雪魂魄」：原效果→新效果：天气为暴风雪时，冰系技能威力+100%'},
                {"type": "decrease", "text": "「饮雪狂兽」种族资质：物攻98→85"},
                {"type": "decrease", "text": "「饮雪狂兽」种族资质：魔攻32→24"},
            ],
        },
        {
            "title": "2026-08-13 技能与机制调整",
            "adjustment_time": now,
            "affected_pets": [],
            "content": [
                {"type": "change", "text": "「寄生」机制：回合结束时，从寄生来源吸收6%→2%生命。(草系精灵免疫此效果)"},
                {"type": "increase", "text": "技能「孢子」：敌方获得1→3层寄生"},
                {"type": "change", "text": "技能「撒娇」：造成30威力魔伤，3连击。自己获得萌化：威力永久+20→10"},
                {"type": "change", "text": "技能「示弱」：1→2能耗，自己获得萌化：速度永久+150→130"},
            ],
        },
    ]


# ── API 工具 ──────────────────────────────────────────────────────

def api_request(base_url, method, path, token=None, body=None):
    """发送 HTTP API 请求。"""
    url = f'{base_url}{path}'
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = f'Bearer {token}'

    data = json.dumps(body).encode('utf-8') if body else None
    req = Request(url, data=data, headers=headers, method=method)

    try:
        with urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode('utf-8'))
    except HTTPError as e:
        error_body = e.read().decode('utf-8') if e.code != 401 else ''
        print(f'  ❌ HTTP {e.code}: {error_body}')
        return None
    except URLError as e:
        print(f'  ❌ 网络错误: {e.reason}')
        return None


def login(base_url, username, password):
    """登录获取 admin token。"""
    print(f'🔑 登录 {username}@{base_url} ...')
    result = api_request(base_url, 'POST', '/auth/login', body={
        'username': username,
        'password': password,
    })
    if result and ('token' in result or 'access_token' in result):
        print(f'  ✅ 登录成功')
        return result.get('token') or result['access_token']
    print(f'  ❌ 登录失败')
    return None


def create_adjustment(base_url, token, adj):
    """创建一条版本调整记录。"""
    print(f'  📝 创建: {adj["title"]} ...')
    result = api_request(base_url, 'POST', '/admin/version-adjustments', token, {
        'title': adj['title'],
        'adjustment_time': adj['adjustment_time'],
        'content': adj['content'],
        'affected_pets': adj['affected_pets'],
    })
    if result and 'id' in result:
        print(f'    ✅ 已创建 ID={result["id"]}')
        return result['id']
    print(f'    ❌ 创建失败')
    return None


# ── 主流程 ────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(description='导入版本调整种子数据')
    parser.add_argument('--base-url', default=DEFAULT_BASE_URL,
                        help=f'服务端地址（默认 {DEFAULT_BASE_URL}）')
    parser.add_argument('--username', default=None,
                        help='管理员用户名（默认从环境变量读取，兜底 admin）')
    parser.add_argument('--password', default=None,
                        help='管理员密码（默认从环境变量读取，兜底 admin123）')
    args = parser.parse_args()

    base_url = args.base_url.rstrip('/')

    # 读取凭据
    username = args.username or DEFAULT_ADMIN_USERNAME
    password = args.password or DEFAULT_ADMIN_PASSWORD

    print(f'{"="*60}')
    print(f'  版本调整种子数据导入')
    print(f'  服务端: {base_url}')
    print(f'{"="*60}')
    print()

    # 1. 登录
    token = login(base_url, username, password)
    if not token:
        print()
        print('❌ 登录失败，请检查：')
        print('   1. 服务端是否已启动')
        print('   2. 管理员账号是否存在')
        print('   3. 用户名密码是否正确')
        sys.exit(1)

    # 2. 创建版本调整记录
    adjustments = build_adjustments()
    print()
    print(f'📋 准备创建 {len(adjustments)} 条版本调整记录 ...')
    print()

    success_count = 0
    for adj in adjustments:
        adj_id = create_adjustment(base_url, token, adj)
        if adj_id:
            success_count += 1
        # 避免请求过快
        time.sleep(0.5)

    # 3. 输出统计
    print()
    print(f'{"="*60}')
    print(f'  导入完成: {success_count}/{len(adjustments)} 成功')
    print(f'{"="*60}')
    print()
    print('📌 后续步骤：')
    print('  1. 打开 Admin 面板验证数据')
    print('  2. 客户端重新编译后可查看版本调整记录')
    print()

    return 0 if success_count == len(adjustments) else 1


if __name__ == '__main__':
    sys.exit(main())
