#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""英文术语表写入权威库（ADR-010 S1 落地 · ADR-011 P4）。

把 `tools/i18n/en_terms.yaml`（AI 初稿 + 人工复核）的英文翻译写入
生产权威库 `loy_showdown_authoritative.sqlite`（data-pipeline crate 管理）。

数据安全（对齐 codereview 第七章 + git-safety 三）：
- 只写 `_en` 列：`UPDATE 表 SET col_en=? WHERE 关联键=?`，绝不触碰中文列 / 红线字段；
- 单事务写入：BEGIN / COMMIT，异常 ROLLBACK，中断不留半截；
- 一致跳过：目标值相同则跳过 UPDATE（避免无谓写入），日志区分「更新 / 跳过 / 未找到」；
- 复核门禁：meta.status != "reviewed" 时拒绝写库（AI 初稿须人工复核后改状态）；
- 显式 UTF-8 读写（YAML 与输出均 UTF-8，防 GBK 双重编码事故）。

用法：
  python tools/update_english_terms.py --yaml tools/i18n/en_terms.yaml --db data/loy_showdown_authoritative.sqlite
  python tools/update_english_terms.py --check  # 仅校验 YAML + 预演，不写库
  python tools/update_english_terms.py --allow-draft  # 复核门禁放行（仅 CI/临时用，慎用）
"""

import argparse
import re
import sqlite3
import sys
import time
from pathlib import Path

import yaml

# ── 表 → (关联键, 允许的 _en 列) 映射（对齐 ADR-010 §三 数据契约） ──
# 关联键：resonance_magics/skills 用 id；term_glossaries 用 uid；traits 用 name；
# pet_forms 用 form_uid（S0 已补列）。
TABLE_MAP = {
    "resonance_magics": ("id", ["name_en", "description_en"]),
    "term_glossaries": ("uid", ["term_en", "definition_en", "alias_en"]),
    "skills": ("id", ["name_en", "description_en"]),
    "traits": ("name", ["name_en", "description_en"]),
    "pet_forms": ("form_uid", ["pet_name_en", "form_name_en", "trait_name_en", "leader_trait_name_en", "description_en"]),
}

# 中文残留检测（AI 初稿技能描述大量未译完，含 CJK 的英文值绝不写库）。
CJK_RE = re.compile(r"[\u4e00-\u9fff]")


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def load_yaml(path: Path) -> dict:
    """读取 YAML（显式 UTF-8）。"""
    with open(path, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f)
    if not isinstance(data, dict):
        raise ValueError("YAML 顶层必须是映射（含 meta 与各表分节）")
    return data


def validate_yaml(data: dict) -> dict:
    """校验 YAML 结构：返回 表名 → 条目数；存疑条目不阻塞。"""
    summary: dict[str, int] = {}
    for table, (_key_col, en_cols) in TABLE_MAP.items():
        entries = data.get(table, [])
        if not isinstance(entries, list):
            raise ValueError(f"节 {table} 必须是列表")
        n = 0
        for entry in entries:
            if not isinstance(entry, dict):
                raise ValueError(f"{table} 条目必须是映射")
            # 关联键必须存在（否则无法定位行）。
            if entry.get(_key_col) is None:
                raise ValueError(f"{table} 条目缺少关联键 {_key_col}: {entry}")
            n += 1
        if n:
            summary[table] = n
    return summary


def dry_run_stats(data: dict) -> dict:
    """统计每个表将更新的条目数（未考虑 DB 现状，供 --check 展示）。"""
    return {t: len(data.get(t, [])) for t in TABLE_MAP if data.get(t)}


def apply_updates(conn: sqlite3.Connection, data: dict, allow_draft: bool, dry: bool) -> dict:
    """把 YAML 英文写入 DB；返回 {table: {"updated": n, "skipped": n, "missing": n}}。"""
    meta = data.get("meta") or {}
    status = (meta.get("status") or "draft").strip().lower()
    if status != "reviewed" and not allow_draft:
        raise RuntimeError(
            f"meta.status = '{status}'（非 reviewed）。英文术语表须人工复核后改 status: reviewed 再写库；"
            "确认无误可用 --allow-draft 放行。"
        )

    stats: dict = {t: {"updated": 0, "skipped": 0, "missing": 0} for t in TABLE_MAP}
    # 关联键取值可能为数字（id），统一转字符串比较。
    for table, (key_col, en_cols) in TABLE_MAP.items():
        entries = data.get(table, [])
        if not entries:
            continue
        log(f"处理表 {table}：{len(entries)} 条")
        for entry in entries:
            key_val = str(entry.get(key_col))
            # 收集本条目实际提供的 _en 列（跳过 None 与含中文残留的值）。
            set_cols = []
            for c in en_cols:
                v = entry.get(c)
                if v is None:
                    continue
                if CJK_RE.search(str(v)):
                    # 中文残留（AI 初稿未译完）不入库，避免英文列写入中文。
                    continue
                set_cols.append(c)
            if not set_cols:
                # 该条目无可用英文（全被 CJK 防护跳过）→ 计入跳过。
                stats[table]["skipped"] += 1
                continue
            if dry:
                stats[table]["updated"] += 1
                continue
            # 一致跳过：仅当目标值与当前不同才 UPDATE（COALESCE 把 NULL 当空串比较）。
            set_clause = ", ".join(f"{c} = ?" for c in set_cols)
            where_parts = " AND ".join(f"(COALESCE({c}, '') <> ?)" for c in set_cols)
            sql = f"UPDATE {table} SET {set_clause} WHERE {key_col} = ? AND ({where_parts})"
            # 参数顺序：SET 值在前 → WHERE 关联键 → COALESCE 对比值。
            params = [entry[c] for c in set_cols]
            params.append(key_val)
            for c in set_cols:
                params.append(entry.get(c))
            cur = conn.execute(sql, params)
            if cur.rowcount > 0:
                stats[table]["updated"] += 1
            else:
                # rowcount=0：可能值未变（跳过），也可能关联键不存在（missing）。
                exists = conn.execute(
                    f"SELECT 1 FROM {table} WHERE {key_col} = ?", (key_val,)
                ).fetchone()
                if exists:
                    stats[table]["skipped"] += 1
                else:
                    stats[table]["missing"] += 1
    return stats


def main() -> int:
    parser = argparse.ArgumentParser(description="英文术语表写入权威库（ADR-010 S1 / ADR-011 P4）")
    parser.add_argument("--yaml", default="tools/i18n/en_terms.yaml", help="英文术语表 YAML 路径")
    parser.add_argument(
        "--db",
        default="data/loy_showdown_authoritative.sqlite",
        help="生产权威库路径（默认 data/loy_showdown_authoritative.sqlite）",
    )
    parser.add_argument("--check", action="store_true", help="仅校验 + 预演，不写库")
    parser.add_argument("--allow-draft", action="store_true", help="放行 draft 状态（慎用）")
    args = parser.parse_args()

    yaml_path = Path(args.yaml)
    if not yaml_path.exists():
        log(f"错误：YAML 不存在 {yaml_path}")
        return 2

    log(f"读取 YAML：{yaml_path}")
    data = load_yaml(yaml_path)
    summary = validate_yaml(data)
    if not summary:
        log("YAML 无任何英文条目（resonance_magics/term_glossaries/skills/traits/pet_forms 均为空）")
        return 1
    log("YAML 结构校验通过：" + ", ".join(f"{t}={n}" for t, n in summary.items()))

    if args.check:
        stats = dry_run_stats(data)
        log("--check 预演（不写库）将处理：" + ", ".join(f"{t}={n} 条" for t, n in stats.items()))
        log("完成（仅校验）")
        return 0

    db_path = Path(args.db)
    log(f"连接权威库：{db_path}")

    start = time.time()
    try:
        conn = sqlite3.connect(str(db_path))
        conn.execute("BEGIN")
        stats = apply_updates(conn, data, args.allow_draft, dry=False)
        conn.commit()
    except Exception as e:  # noqa: BLE001
        log(f"写库失败，事务回滚：{e}")
        if "conn" in locals():
            conn.rollback()
        return 1
    finally:
        if "conn" in locals():
            conn.close()

    total_updated = sum(v["updated"] for v in stats.values())
    total_skipped = sum(v["skipped"] for v in stats.values())
    total_missing = sum(v["missing"] for v in stats.values())
    for table, v in stats.items():
        log(f"  {table}: 更新 {v['updated']} / 跳过(一致) {v['skipped']} / 未找到行 {v['missing']}")
    log(
        f"完成：更新 {total_updated} 条，跳过 {total_skipped} 条，未找到 {total_missing} 条，"
        f"总耗时 {time.time() - start:.2f}s"
    )
    if total_missing:
        log("提示：部分关联键在权威库中不存在，请核对 YAML 关联键（id/uid/name/form_uid）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
