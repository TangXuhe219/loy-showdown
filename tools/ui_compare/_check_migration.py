# -*- coding: utf-8 -*-
"""检查设备 SP teams.xml 内容 + logcat 迁移日志。"""
import subprocess

# SP 文件
r = subprocess.run(
    ["adb", "exec-out", "run-as", "com.loyshowdown.app", "cat", "shared_prefs/teams.xml"],
    capture_output=True,
)
print("SP bytes:", len(r.stdout))
print(r.stdout[:400].decode("utf-8", errors="replace"))

# logcat 迁移相关
r = subprocess.run(
    ["adb", "logcat", "-d", "-t", "200"],
    capture_output=True,
)
lines = r.stdout.decode("utf-8", errors="replace")
for line in lines.splitlines():
    if any(k in line for k in ("TeamRepository", "teamDb", "队伍库", "migrate", "迁移")):
        print("LOG:", line[:160])
