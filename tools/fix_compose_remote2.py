#!/usr/bin/env python3
"""远程执行：修复 docker-compose.yml - 移除冲突的 postgres 服务，让 db-backup 通过 rust_loy-net 连接"""
import subprocess

filepath = "/opt/loy_showdown/deploy/docker-compose.yml"

# 从 git 恢复原始文件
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

lines = content.split("\n")
new_lines = []
skip_postgres_service = False
postgres_indent_level = 0

i = 0
while i < len(lines):
    line = lines[i]
    stripped = line.strip()

    # 检测 postgres service 开始（顶层 service，不是 loy-rust-postgres）
    # postgres service 以 "  postgres:" 开始（2空格缩进）
    if stripped == "postgres:" and line.startswith("  postgres:"):
        # 检查是否是独立 service（不是 depends_on 中的引用）
        # 看下一行是否是 service 配置（如 image:）
        if i + 1 < len(lines) and ("image:" in lines[i+1] or "container_name:" in lines[i+1]):
            print(f"  跳过 postgres service（第 {i+1} 行开始）")
            skip_postgres_service = True
            postgres_indent_level = len(line) - len(line.lstrip())
            i += 1
            continue

    # 跳过 postgres service 的所有行
    if skip_postgres_service:
        current_indent = len(line) - len(line.lstrip()) if line.strip() else 999
        # 如果遇到同级或更低缩进的非空行，说明 postgres service 结束
        if line.strip() and current_indent <= postgres_indent_level:
            skip_postgres_service = False
            # 不 continue，处理当前行
        else:
            i += 1
            continue

    # 修改 db-backup 的 depends_on：移除 postgres 依赖
    if "db-backup:" in stripped and line.startswith("  db-backup:"):
        new_lines.append(line)
        i += 1
        # 跳过 depends_on 块
        while i < len(lines) and ("depends_on:" in lines[i] or (lines[i].strip().startswith("postgres:") and "condition:" not in lines[i]) or "condition:" in lines[i]):
            if "depends_on:" in lines[i]:
                print(f"  跳过 db-backup depends_on（第 {i+1} 行）")
            i += 1
        continue

    # 修改 PGHOST
    if "PGHOST: postgres" in line:
        line = line.replace("PGHOST: postgres", "PGHOST: loy-rust-postgres")
        print(f"  PGHOST: 已修改为 loy-rust-postgres")

    # 在 db-backup 的 networks 中添加 rust-net
    if stripped == "- loy-net" and len(new_lines) > 0 and "db-backup" in "".join(new_lines[-30:]):
        new_lines.append(line)
        indent = line[:len(line) - len(line.lstrip())]
        new_lines.append(indent + "- rust-net")
        print(f"  db-backup networks: 已添加 rust-net")
        i += 1
        continue

    new_lines.append(line)
    i += 1

content = "\n".join(new_lines)

# 在 networks 顶层定义中添加 rust-net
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