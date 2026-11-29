"""T2' 回归前置核查：种子库采样面是否相对旧基线（2026-09-23）发生变化。

用途：旧基线 manifest 记录 db_hash=5ad739dbe5e28c31（FNV-1a64，self-play manifest.rs 同款）。
若能找到与旧基线一致的库文件，则对比采样面三表（pet_forms/skills/pet_form_skills）
指纹，判定新跑批的组队采样是否与旧基线逐局同分布（配对比较是否干净）。

只读分析脚本，不写任何数据库。全部 SQL 为内联字面量（静态表名，无外部输入）。
"""

import sqlite3
import hashlib
import glob
import os

ROOT = r"D:\VScodeWorkspace\loy_showdown\.dev_data"
TARGET = "5ad739dbe5e28c31"


def fnv1a64(data: bytes) -> int:
    h = 0xCB_F2_9C_E4_84_22_23_25
    for b in data:
        h ^= b
        h = (h * 0x10_00_00_00_01_B3) & 0xFFFFFFFF_FFFFFFFF
    return h


def _rows_digest(rows, tag):
    digest = hashlib.sha256()
    digest.update(tag.encode("utf-8"))
    for r in rows:
        digest.update(repr(r).encode("utf-8", "surrogatepass"))
    return digest.hexdigest()[:16]


def table_fingerprint(path):
    """三表指纹（行数 + 全行排序后 SHA-256 前 16 位）。SQL 全部内联字面量。"""
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    cur = conn.cursor()

    cur.execute("SELECT COUNT(*) FROM pet_forms")
    n_pf = cur.fetchone()[0]
    cur.execute("SELECT * FROM pet_forms")
    rows_pf = cur.fetchall()
    rows_pf.sort(key=lambda r: repr(r))

    cur.execute("SELECT COUNT(*) FROM skills")
    n_sk = cur.fetchone()[0]
    cur.execute("SELECT * FROM skills")
    rows_sk = cur.fetchall()
    rows_sk.sort(key=lambda r: repr(r))

    cur.execute("SELECT COUNT(*) FROM pet_form_skills")
    n_ln = cur.fetchone()[0]
    cur.execute("SELECT * FROM pet_form_skills")
    rows_ln = cur.fetchall()
    rows_ln.sort(key=lambda r: repr(r))

    conn.close()
    return {
        "pet_forms": (n_pf, _rows_digest(rows_pf, "pet_forms")),
        "skills": (n_sk, _rows_digest(rows_sk, "skills")),
        "pet_form_skills": (n_ln, _rows_digest(rows_ln, "pet_form_skills")),
    }


def main():
    cands = (
        glob.glob(os.path.join(ROOT, "*.sqlite"))
        + glob.glob(os.path.join(ROOT, "*.sqlite.bak*"))
        + glob.glob(os.path.join(ROOT, "seed.db"))
        + glob.glob(os.path.join(ROOT, "backups", "*.sqlite"))
        + glob.glob(os.path.join(ROOT, "backup_derived_20260912_202803", "*.sqlite"))
        + glob.glob(os.path.join(ROOT, "backup_derived_20260912_202803", "seed.db"))
    )
    match = None
    for p in cands:
        with open(p, "rb") as f:
            h = format(fnv1a64(f.read()), "016x")
        tag = " <== MATCH old baseline" if h == TARGET else ""
        print(f"{h}  {os.path.getsize(p):>9}  {p}{tag}")
        if h == TARGET:
            match = p

    print("\n=== 采样面三表指纹 ===")
    fps = {}
    targets = [("current", os.path.join(ROOT, "loy_showdown.sqlite"))]
    if match:
        targets.append(("old_baseline", match))
    for name, p in targets:
        fps[name] = table_fingerprint(p)
        for t, (n, h) in fps[name].items():
            print(f"{name:>12} {t:<18} rows={n:<7} sha={h}")
    if "old_baseline" in fps:
        for t in ["pet_forms", "skills", "pet_form_skills"]:
            same = fps["current"][t] == fps["old_baseline"][t]
            print(f"{'RESULT':>12} {t:<18} {'IDENTICAL' if same else 'CHANGED'}")
    else:
        print("未找到与旧基线 db_hash 一致的库文件，需改用间接证据（seed 源 git 历史）判定。")


if __name__ == "__main__":
    main()
