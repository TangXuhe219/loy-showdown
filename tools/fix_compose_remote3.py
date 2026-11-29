#!/usr/bin/env python3
"""修复 deploy/docker-compose.yml：保留 postgres service（满足 depends_on），但移除端口冲突"""
import subprocess

filepath = "/opt/loy_showdown/deploy/docker-compose.yml"

# 从 git 恢复原始文件
result = subprocess.run(
    ["git", "show", "HEAD:deploy/docker-compose.yml"],
    cwd="/opt/loy_showdown",
    capture_output=True, text=True
)
content = result.stdout
print("从 git HEAD 恢复原始文件")

lines = content.split("\n")
new_lines = []
in_postgres_ports = False
in_db_backup = False

i = 0
while i < len(lines):
    line = lines[i]
    stripped = line.strip()

    # 1. 移除 postgres service 的 ports 绑定（避免与 loy-rust-postgres 冲突）
    if stripped == "ports:" and i > 0 and "postgres" in "".join(new_lines[-5:]):
        # 检查下一行是否是 127.0.0.1:5432
        if i + 1 < len(lines) and "5432" in lines[i + 1]:
            print(f"  跳过 postgres ports（第 {i+1}-{i+2} 行）")
            i += 2  # 跳过 ports: 和 - "127.0.0.1:5432:5432"
            continue

    # 2. 修改 PGHOST
    if "PGHOST: postgres" in line:
        line = line.replace("PGHOST: postgres", "PGHOST: loy-rust-postgres")
        print("  PGHOST: 已修改为 loy-rust-postgres")

    # 3. 检测 db-backup section
    if stripped == "db-backup:" and line.startswith("  db-backup:"):
        in_db_backup = True

    # 4. 在 db-backup 的 networks 中添加 rust-net
    if in_db_backup and stripped == "- loy-net":
        new_lines.append(line)
        indent = line[:len(line) - len(line.lstrip())]
        new_lines.append(indent + "- rust-net")
        print("  db-backup networks: 已添加 rust-net")
        in_db_backup = False
        i += 1
        continue

    # 5. 在 postgres-exporter 的 networks 中也添加 rust-net（它也依赖 postgres）
    if stripped == "- loy-net" and "postgres-exporter" in "".join(new_lines[-15:]):
        new_lines.append(line)
        indent = line[:len(line) - len(line.lstrip())]
        new_lines.append(indent + "- rust-net")
        print("  postgres-exporter networks: 已添加 rust-net")
        i += 1
        continue

    new_lines.append(line)
    i += 1

content = "\n".join(new_lines)

# 6. 在 networks 顶层定义中添加 rust-net
loy_net_block = "networks:\n  loy-net:\n    driver: bridge\n"
rust_net_addition = "  rust-net:\n    external: true\n    name: rust_loy-net\n"

if loy_net_block in content and "rust-net:" not in content:
    content = content.replace(loy_net_block, loy_net_block + rust_net_addition)
    print("  networks 定义: 已添加 rust-net")

with open(filepath, "w") as f:
    f.write(content)

print("\n文件修改完成")

# 验证 YAML 语法
result = subprocess.run(
    ["docker", "compose", "config", "--quiet"],
    cwd="/opt/loy_showdown/deploy",
    capture_output=True, text=True
)
if result.returncode == 0:
    print("YAML 语法: 正确")
else:
    print(f"YAML 语法: 错误 - {result.stderr.strip()}")