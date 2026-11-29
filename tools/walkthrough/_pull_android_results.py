#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""拉取 Android 真机 B3 走查结果到本地 reports/。

原因：PowerShell 管道会用系统 ANSI（GBK）重编码 adb 输出，破坏 UTF-8 JSON
（中文变乱码、可能产生非法控制字符）。本脚本用 subprocess 二进制安全拉取。

用法：
  python tools/walkthrough/_pull_android_results.py
"""

import os
import subprocess
import sys

REPORTS_DIR = os.path.join(os.path.dirname(__file__), '..', '..', 'reports')

# 设备上文件 baseName -> 本地契约 ID（与 Flutter 端文件名一致）
SCRIPTS = {
    'showdown_hub_001': 'SHOWDOWN-HUB-001',
    'showdown_hub_002': 'SHOWDOWN-HUB-002',
    'team_edit_001': 'TEAM-EDIT-001',
    'team_edit_002': 'TEAM-EDIT-002',
    'team_edit_003': 'TEAM-EDIT-003',
    'team_edit_004': 'TEAM-EDIT-004',
    'team_edit_005': 'TEAM-EDIT-005',
}

PACKAGE = 'com.loyshowdown.app'
REMOTE_DIR = 'files/walkthrough'


def pull() -> None:
    os.makedirs(REPORTS_DIR, exist_ok=True)
    for remote_name, contract_id in SCRIPTS.items():
        # 设备文件名 = runScript 写入的 "walkthrough_android_{CONTRACT_ID}.json"（大写连字符）。
        remote = f'{REMOTE_DIR}/walkthrough_android_{contract_id}.json'
        cmd = ['adb', 'exec-out', 'run-as', PACKAGE, 'cat', remote]
        data = subprocess.check_output(cmd)
        local = os.path.join(REPORTS_DIR, f'walkthrough_android_{contract_id}.json')
        with open(local, 'wb') as f:
            f.write(data)
        print(f'pulled: {local} ({len(data)} bytes)')


if __name__ == '__main__':
    pull()
    sys.exit(0)
