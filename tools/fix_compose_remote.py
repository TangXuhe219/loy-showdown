#!/usr/bin/env python3
"""远程执行：修复 docker-compose.yml 中的 YAML 缩进问题"""
import re

filepath = "/opt/loy_showdown/deploy/docker-compose.yml"

# 先从 git 恢复原始文件
import subprocess
result = subprocess.run(
    ["git", "show", "HEAD:deploy/docker-compose.yml"],
    cwd="/opt/loy_showdown",
    capture_output=True, text=True
)
if result.returncode == 0:
    content = result.stdout
    print("从 git HEAD 恢复原始文件")
else:
    with open(filepath, "r") as f:
        content = f.read()
    print("使用当前文件")

# 修改 1: PGHOST postgres -> loy-rust-postgres
content = content.replace("PGHOST: postgres", "PGHOST: loy-rust-postgres")
print("PGHOST: 已修改为 loy-rust-postgres")

# 修改 2: 在 db-backup 的 networks 中添加 rust-net
# 找到 db-backup section 中 "- loy-net" 后添加 "- rust-net"
lines = content.split("\n")
new_lines = []
in_db_backup = False

for i, line in enumerate(lines):
    stripped = line.strip()

    # 检测 db-backup service 开始
    if stripped == "db-backup:" and not line.startswith(" "):
        in_db_backup = True

    new_lines.append(line)

    # 在 db-backup 的 - loy-net 后添加 - rust-net
    if in_db_backup and stripped == "- loy-net":
        indent = line[:len(line) - len(line.lstrip())]
        new_lines.append(indent + "- rust-net")
        in_db_backup = False
        print("db-backup networks: 已添加 rust-net")

content = "\n".join(new_lines)

# 修改 3: 在 networks 顶层定义中添加 rust-net（与 loy-net 同级）
# 找到 networks: 块中的 loy-net 定义结束位置
loy_net_block = "networks:\n  loy-net:\n    driver: bridge\n"
rust_net_addition = "  rust-net:\n    external: true\n    name: rust_loy-net\n"

if loy_net_block in content and "rust-net:" not in content:
    content = content.replace(loy_net_block, loy_net_block + rust_net_addition)
    print("networks 定义: 已添加 rust-net")

with open(filepath, "w") as f:
    f.write(content)

print("文件修改完成")

# 验证
with open(filepath, "r") as f:
    lines = f.readlines()

# 检查 PGHOST
for line in lines:
    if "PGHOST" in line:
        print(f"验证 PGHOST: {line.strip()}")

# 检查 db-backup networks
in_db = False
for line in lines:
    if "db-backup:" in line:
        in_db = True
    if in_db and "rust-net" in line:
        print(f"验证 db-backup networks: 包含 rust-net")
        break

# 检查 networks 顶层定义
for i, line in enumerate(lines):
    if line.strip() == "networks:" and i > len(lines) - 20:
        for j in range(i, min(i+10, len(lines))):
            print(f"验证 networks: {lines[j].rstrip()}")
        break