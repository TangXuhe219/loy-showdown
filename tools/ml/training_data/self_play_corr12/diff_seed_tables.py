"""T2' 回归前置核查（三）：pet_forms / skills 两表 9/21 备份 → 当前的行级差异。

输出：变化行数、按主键（pet_forms: form_uid；skills: skill_uid）变化的字段摘要，
用于判定变化是否影响自对弈采样面（六维/属性/特性/技能判定字段）。
SQL 全部为内联字面量，无外部输入。
"""

import sqlite3

OLD = r"D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite.bak_lineupmap_20260921"
NEW = r"D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite"


def load_rows(path):
    """返回 (pet_forms 字典, skills 字典)，键分别为 form_uid / skill_uid。"""
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    cur = conn.cursor()

    cur.execute("SELECT * FROM pet_forms")
    pf_cols = [d[0] for d in cur.description]
    pf = {r[0]: r for r in cur.fetchall()}

    cur.execute("SELECT * FROM skills")
    sk_cols = [d[0] for d in cur.description]
    sk = {r[0]: r for r in cur.fetchall()}

    conn.close()
    return (pf_cols, pf), (sk_cols, sk)


def diff_dict(table, cols, old, new, key_col):
    def skey(k):
        return (k is None, str(k))

    ki = cols.index(key_col)
    added = sorted(set(new) - set(old), key=skey)
    removed = sorted(set(old) - set(new), key=skey)
    changed = []
    for k in sorted(set(old) & set(new), key=skey):
        if old[k] != new[k]:
            fields = [cols[i] for i in range(len(cols)) if old[k][i] != new[k][i]]
            changed.append((k, fields))
    print(f"== {table} (key={key_col}) 新增 {len(added)} / 删除 {len(removed)} / 修改 {len(changed)}")
    for k in added[:10]:
        print(f"   + {new[k]}")
    for k in removed[:10]:
        print(f"   - {old[k]}")
    field_hist = {}
    for _, fields in changed:
        for f in fields:
            field_hist[f] = field_hist.get(f, 0) + 1
    for f, c in sorted(field_hist.items(), key=lambda x: -x[1]):
        print(f"   ~ 字段 {f}: {c} 行")
    for k, fields in changed[:20]:
        print(f"   ~ {key_col}={k}: {fields}")


(pf_cols, pf_old), (sk_cols, sk_old) = load_rows(OLD)
(_, pf_new), (_, sk_new) = load_rows(NEW)
diff_dict("pet_forms", pf_cols, pf_old, pf_new, "form_uid")
print()
diff_dict("skills", sk_cols, sk_old, sk_new, "skill_uid")
