"""进度账本（Ledger）—— SamplePuller 与标注工具共享的本地状态源。

位置：<output>/_ledger.jsonl（append-only，绝不随样本删）。
作用（ADR-027 §5）：
  1. 幂等拉取：Puller 列 R2 后过滤已 PULLED/LABELED 的 key，绝不重复下载。
  2. 进度续标：LABELING 态重启可从本地 staging + 账本续标。
  3. 审计：哪天哪批、产出落到哪。

状态机（ADR-027 §5.1）：
  PENDING → PULLED → LABELING → LABELED → LOCAL_PURGED

每条记录（一行 JSON）：
  {object_key, bucket, scene, sample_count, checksum, received_at,
   pulled_at, r2_deleted_at, status, labeled_at, local_purged_at,
   derived:[训练对路径, 区域修正路径]}

分层：Python 工具层，仅标准库。纯逻辑、可单测、无网络。
合规：✅ 符合 L1-012、L2-004（纯数据可单测）、L3-002。
"""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from typing import Optional

LEDGER_FILE_NAME = "_ledger.jsonl"

# 状态常量
ST_PENDING = "PENDING"
ST_PULLED = "PULLED"
ST_LABELING = "LABELING"
ST_LABELED = "LABELED"
ST_LOCAL_PURGED = "LOCAL_PURGED"
TERMINAL_STATES = (ST_LABELED, ST_LOCAL_PURGED)

# 本地 GC 阈值（建议值，ADR-027 §5.4）：staging 超此值(GiB)自动删最旧已 LABELED 未 purge
DEFAULT_LOCAL_GC_GIB = 5.0


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Ledger:
    """append-only 进度账本。线程/进程安全靠文件追加（单写者：Puller 或标注工具）。"""

    def __init__(self, output_dir: str) -> None:
        self.output_dir = output_dir
        self.path = os.path.join(output_dir, LEDGER_FILE_NAME)
        os.makedirs(output_dir, exist_ok=True)
        # 内存索引：object_key -> 最新记录（用于查询/幂等）
        self._index: dict[str, dict] = {}
        self._load()

    # ---- 读写 ----
    def _load(self) -> None:
        if not os.path.exists(self.path):
            return
        with open(self.path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue
                self._index[rec["object_key"]] = rec

    def _append(self, rec: dict) -> None:
        self._index[rec["object_key"]] = rec
        with open(self.path, "a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")

    # ---- 查询 ----
    def get(self, object_key: str) -> Optional[dict]:
        return self._index.get(object_key)

    def is_pulled(self, object_key: str) -> bool:
        """已拉取（含后续态）→ 幂等跳过。"""
        rec = self._index.get(object_key)
        return rec is not None and rec["status"] != ST_PENDING

    def pending_keys(self, all_keys: list[str]) -> list[str]:
        """从 R2 全量 key 中过滤出尚未拉取的。"""
        return [k for k in all_keys if not self.is_pulled(k)]

    def labeling_dirs(self) -> list[str]:
        """返回处于 LABELING 态的本地目录 rel_dir 列表（续标用）。"""
        return [
            r["rel_dir"]
            for r in self._index.values()
            if r.get("status") == ST_LABELING and r.get("rel_dir")
        ]

    def all(self) -> list[dict]:
        return list(self._index.values())

    # ---- 状态转移 ----
    def record_pulled(
        self,
        object_key: str,
        *,
        bucket: str,
        scene: str,
        sample_count: int,
        checksum: str,
        rel_dirs: list[str],
    ) -> dict:
        """Puller 下载 + 校验后调用：写 PULLED，并标记 R2 已删（r2_deleted_at）。"""
        rec = {
            "object_key": object_key,
            "bucket": bucket,
            "scene": scene,
            "sample_count": sample_count,
            "checksum": checksum,
            "received_at": _now_iso(),
            "pulled_at": _now_iso(),
            "r2_deleted_at": _now_iso(),
            "status": ST_PULLED,
            "rel_dirs": rel_dirs,
            "labeled_at": None,
            "local_purged_at": None,
            "derived": [],
        }
        self._append(rec)
        return rec

    def mark_labeling(self, object_key: str) -> None:
        """标注工具打开某批时置 LABELING（断点续标）。"""
        rec = self._index.get(object_key)
        if rec is None:
            return
        if rec["status"] in (ST_PULLED,):
            rec["status"] = ST_LABELING
            self._append({**rec, "status": ST_LABELING, "_evt": "mark_labeling"})

    def record_labeled(
        self, object_key: str, *, derived: Optional[list[str]] = None
    ) -> None:
        """deck 审完：写 LABELED + 派生产出路径。"""
        rec = self._index.get(object_key)
        if rec is None:
            return
        rec["status"] = ST_LABELED
        rec["labeled_at"] = _now_iso()
        if derived:
            rec["derived"] = derived
        self._append({**rec, "_evt": "record_labeled"})

    def record_local_purged(self, object_key: str) -> None:
        """deck 审完且原始截屏已删：写 LOCAL_PURGED。"""
        rec = self._index.get(object_key)
        if rec is None:
            return
        rec["status"] = ST_LOCAL_PURGED
        rec["local_purged_at"] = _now_iso()
        self._append({**rec, "_evt": "record_local_purged"})

    # ---- 本地 GC 辅助 ----
    def gc_candidates(self, *, staging_root: str, threshold_gib: float = DEFAULT_LOCAL_GC_GIB) -> list[str]:
        """返回可删的本地原始目录（已 LABELED 未 purge），按 ts 升序（最旧优先）。

        staging_root 为 <output>；目录按 rel_dir 拼。返回绝对路径列表。
        仅做“候选”计算，删除由调用方执行（安全起见不在此直接 os.remove）。
        """
        labeled = [
            r for r in self._index.values() if r.get("status") == ST_LABELED
        ]
        # 按 received_at 升序
        labeled.sort(key=lambda r: r.get("received_at") or "")
        paths: list[str] = []
        for r in labeled:
            for rel in r.get("rel_dirs", []):
                p = os.path.join(staging_root, *rel.split("/"))
                if os.path.isdir(p):
                    paths.append(p)
        # 若已超阈值则全返回（调用方逐步删到阈值内）；未超返回空
        total = sum(
            _dir_size(p) for p in paths if os.path.isdir(p)
        ) / (1024**3)
        if total > threshold_gib:
            return paths
        return []


def _dir_size(path: str) -> int:
    total = 0
    for root, _dirs, files in os.walk(path):
        for fn in files:
            fp = os.path.join(root, fn)
            try:
                total += os.path.getsize(fp)
            except OSError:
                pass
    return total
