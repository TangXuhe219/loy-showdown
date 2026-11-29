"""T2' 回归前置核查（二）：当前库 vs 9/21 备份的采样面三表指纹。

若三表在 9/21 备份与当前库之间一致，则覆盖旧基线运行日（9/23）的整个窗口内
采样面未变（9/23→9/24 的整库哈希差异来自 term_glossaries / lineup_mappings 等
非采样表），配对比较成立。
"""

import sys
import sqlite3

sys.path.insert(0, r"D:\VScodeWorkspace\loy_showdown\tools\ml\training_data\self_play_corr12")
from check_db_sampling import table_fingerprint  # noqa: E402

OLD = r"D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite.bak_lineupmap_20260921"
NEW = r"D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite"

old_fp = table_fingerprint(OLD)
new_fp = table_fingerprint(NEW)
for t in ["pet_forms", "skills", "pet_form_skills"]:
    o, n = old_fp[t], new_fp[t]
    verdict = "IDENTICAL" if o == n else "CHANGED"
    print(f"{t:<18} old(rows={o[0]:<6} sha={o[1]})  new(rows={n[0]:<6} sha={n[1]})  -> {verdict}")
