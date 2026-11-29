"""ADR-416 生产库查询（只读）：号池 / 条目状态 / 监控号 / 授权。

用法：
    LOY_SSH_PASSWORD=... python -I scripts/query_spectate_pool.py _tmp_q.sql ...

凭据只从环境变量读（不落盘）。本地 SQL 文件经 SFTP 上传到 /tmp 后由容器内 psql 读 stdin，
避免在 shell 里拼 SQL（`$` 与引号在 paramiko + docker exec 链路上极易被吃掉）。
"""
import os
import shlex
import sys

import paramiko

HOST = os.environ.get("LOY_SSH_HOST", "<server-ip>")
PORT = int(os.environ.get("LOY_SSH_PORT", "29818"))
USER = os.environ.get("LOY_SSH_USER", "root")
PASSWORD = os.environ["LOY_SSH_PASSWORD"]


def main(argv: list[str]) -> int:
    if not argv:
        print("need sql file", file=sys.stderr)
        return 2
    client = paramiko.SSHClient()
    # 主机密钥：优先用本机 known_hosts（能校验就校验）；未登记时才接受首次密钥并显式告警，
    # 避免「静默信任任意主机」（安全扫描要求）。
    client.load_system_host_keys()
    client.set_missing_host_key_policy(paramiko.WarningPolicy())
    client.connect(HOST, port=PORT, username=USER, password=PASSWORD, timeout=20)
    try:
        for i, local in enumerate(argv):
            if not os.path.isfile(local):
                print(f"skip (not a file): {local}", file=sys.stderr)
                continue
            remote = f"/tmp/loy_q_{i}.sql"
            sftp = client.open_sftp()
            sftp.put(local, remote)
            sftp.close()
            cmd = (
                "docker exec -i loy-rust-postgres sh -lc "
                "'psql -U $POSTGRES_USER -d $POSTGRES_DB -At' < " + shlex.quote(remote)
            )
            _, out, err = client.exec_command(cmd, timeout=90)
            text = out.read().decode("utf-8", "replace").strip()
            print(f"--- {local}\n{text or '(empty)'}")
            e = err.read().decode("utf-8", "replace").strip()
            if e:
                print(f"[stderr] {e[:400]}")
    finally:
        client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
