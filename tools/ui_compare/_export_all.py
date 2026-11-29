# -*- coding: utf-8 -*-
"""批量从设备导出 USS 快照（二进制安全，避免 PowerShell UTF-16 污染）。

一次性脚本：adb exec-out run-as cat → snapshots/android/{name}.uss.json
"""
import subprocess
import os

names = subprocess.run(
    ['adb', 'shell', 'run-as', 'com.loyshowdown.app', 'ls', 'files/ui_snapshots'],
    capture_output=True).stdout.decode('utf-8', errors='replace').split()

out_dir = r'snapshots/android'
os.makedirs(out_dir, exist_ok=True)

ok = 0
for n in names:
    name = n.strip()
    if not name.endswith('.uss.json'):
        continue
    target = os.path.join(out_dir, name)
    with open(target, 'wb') as f:
        p = subprocess.run(
            ['adb', 'exec-out', 'run-as', 'com.loyshowdown.app',
             'cat', f'files/ui_snapshots/{name}'],
            stdout=f)
    if p.returncode == 0 and os.path.getsize(target) > 0:
        ok += 1
    else:
        print('FAIL:', name)

print(f'导出完成: {ok}/{len(names)}')
