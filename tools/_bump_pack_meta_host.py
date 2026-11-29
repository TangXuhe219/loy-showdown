# -*- coding: utf-8 -*-
"""在服务器上 bump 权威库数据版本键（等价 /admin/data/version/bump）。

用法（服务器）：python3 _bump_pack_meta_host.py --db <auth.sqlite> --build-id <sha> --version 2.0.64
"""
import argparse
import sqlite3


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--db', required=True)
    ap.add_argument('--build-id', required=True)
    ap.add_argument('--version', required=True)
    args = ap.parse_args()

    conn = sqlite3.connect(args.db, timeout=60)
    row = conn.execute("SELECT value FROM pack_meta WHERE key='data_version'").fetchone()
    cur = int(row[0]) if row and str(row[0]).isdigit() else 0
    nxt = cur + 1
    with conn:
        conn.execute(
            "INSERT INTO pack_meta(key, value) VALUES('data_version', ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (str(nxt),))
        conn.execute(
            "INSERT INTO pack_meta(key, value) VALUES('data_build_id', ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (args.build_id,))
        conn.execute(
            "INSERT INTO pack_meta(key, value) VALUES('active_pack_version', ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (args.version,))
    print('[bump] data_version', cur, '→', nxt)
    for k, v in conn.execute(
            "SELECT key, value FROM pack_meta WHERE key IN "
            "('data_version','data_build_id','active_pack_version') ORDER BY key"):
        print(f'[bump] {k}={v}')


if __name__ == '__main__':
    main()
