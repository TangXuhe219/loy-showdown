# -*- coding: utf-8 -*-
"""构造 2 支模拟队伍写入真机：SP 'teams' prefs → 启动时自动迁移到 teams.db。

利用 TeamRepository.migrateLegacyOnce：Rust 库为空 + SP 有旧队伍 → 自动迁移。
SP JSON 格式对齐 parseLegacyJson（id/name/slots[{petFormId,skills,nature,bloodline}]）。
"""
import json
import subprocess
import time

PKG = "com.loyshowdown.app"

# 真实精灵 formUid（seed_rust.db pet_forms）
TEAM1 = [
    ("f1bf332da2ec2cc3", "迪莫"),
    ("665034e2aab3ea49", "魔力猫"),
    ("caab676b14da3929", "火花"),
    ("71ad8cf326c43718", "焰火"),
    ("85ca6917187d3a1b", "喵喵"),
    ("67fe82fd599b7d06", "武斗酷猫"),
]
TEAM2 = [
    ("4df9b65a1308edcb", "圣光迪莫"),
    ("39c72523c3d498e6", "喵呜"),
    ("d138111724e711c0", "叶冕魔力猫"),
    ("c090d39a21824e49", "圣草迪莫"),
    ("c8383b0c3ec04287", "圣火迪莫"),
    ("55570851c48356be", "圣水迪莫"),
]
# 通用技能 id（seed_rust.db skills，攻击类）
SKILLS = [7000090, 7000320, 7001000, 7001010]


def team_json(tid, name, members):
    slots = []
    for fid, pname in members:
        slots.append({"petFormId": fid, "skills": SKILLS, "nature": "无修正", "bloodline": ""})
    return {"id": tid, "name": name, "slots": slots}


def build_xml():
    data = {
        "team_mock_1": team_json("team_mock_1", "快速进攻队", TEAM1),
        "team_mock_2": team_json("team_mock_2", "防守反击队", TEAM2),
    }
    parts = ["<?xml version='1.0' encoding='utf-8' standalone='yes' ?>", "<map>"]
    for k, v in data.items():
        # JSON 文本放入 <string> 节点（无 < & > 字符，引号安全）
        parts.append('    <string name="%s">%s</string>' % (k, json.dumps(v, ensure_ascii=False)))
    parts.append("</map>")
    return "\n".join(parts)


def run(args, shell=False):
    cmd = ["adb", "shell"] + args if shell else ["adb"] + args
    # 必须显式 utf-8 + errors=replace：Windows 默认 text=True 用 GBK 解码设备输出会抛 UnicodeDecodeError。
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    return r.returncode, (r.stdout or "").strip(), (r.stderr or "").strip()


xml = build_xml()
local_xml = r"d:\VScodeWorkspace\loy_showdown\reports\teams_prefs.xml"
with open(local_xml, "w", encoding="utf-8") as f:
    f.write(xml)
print("XML bytes:", len(xml.encode("utf-8")))

# 1. push 到 /data/local/tmp
r = subprocess.run(["adb", "push", local_xml, "/data/local/tmp/teams_prefs.xml"], capture_output=True, text=True)
print("push:", r.returncode, r.stdout.strip()[:80])

# 2. run-as 直接执行命令（不走 sh -c，避免设备 shell 拆分参数）
cmds = [
    ["mkdir", "-p", "shared_prefs"],
    ["cp", "/data/local/tmp/teams_prefs.xml", "shared_prefs/teams.xml"],
    ["rm", "-f", "teams.db", "teams.db-wal", "teams.db-shm"],
]
for c in cmds:
    r = subprocess.run(
        ["adb", "shell", "run-as", PKG] + c,
        capture_output=True, text=True,
    )
    print("run-as %s rc=%s err=%s" % (c[0], r.returncode, r.stderr.strip()[:80]))

# 3. 验证 SP 文件
r = subprocess.run(
    ["adb", "shell", "run-as", PKG, "head", "-c", "200", "shared_prefs/teams.xml"],
    capture_output=True, text=True, encoding="utf-8", errors="replace",
)
print("SP 文件预览:", r.stdout[:150])

# 4. 启动 app（触发 TeamRepository.initialize → migrateLegacyOnce）
r = subprocess.run(
    ["adb", "shell", "am", "start", "-n", "com.loyshowdown.app/.MainActivity"],
    capture_output=True, text=True, encoding="utf-8", errors="replace",
)
print("start:", r.stdout.strip()[:60])

# 5. 等待初始化 + 迁移
time.sleep(15)

# 6. 验证 teams.db 有数据
r = subprocess.run(
    ["adb", "shell", "run-as", PKG, "ls", "-la", "files/teams.db*"],
    capture_output=True, text=True, encoding="utf-8", errors="replace",
)
print("teams.db 文件:", r.stdout.strip())
