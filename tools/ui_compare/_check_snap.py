# -*- coding: utf-8 -*-
"""临时：通过 adb 检查设备上 ui_snapshots 目录内容（避免 PowerShell 重定向污染）。"""
import subprocess

def sh(*args):
    r = subprocess.run(args, capture_output=True)
    return r.stdout.decode('utf-8', errors='replace') + r.stderr.decode('utf-8', errors='replace')

# 尝试 run-as 读取 app 私有目录
out = sh('adb', '-s', 'd0e9e790', 'shell', 'run-as', 'com.loyshowdown.app', 'ls', '-la', 'files/ui_snapshots/')
print('=== run-as ls ===')
print(out)
