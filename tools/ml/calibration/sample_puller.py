"""SamplePuller —— 开发机从 R2（或本地 drop）拉取批对象并解压。

职责（ADR-027 §2.4 / §5）：
  - 列 R2 对象 → 按 Ledger 过滤已拉（幂等，绝不重复下载）。
  - 下载 → 校验 sha256 → 解压到 <output>/<bucket>/<scene>/<ts>_<shot_id>/。
  - 写 Ledger(PULLED, r2_deleted_at) → **立即删除 R2 副本**（防 S2 爆炸）。
  - 可选 --gc：拉完后跑本地 GC（超阈值删最旧已 LABELED 未 purge 原始目录）。

两种源：
  --mode r2    : 经 boto3 访问 Cloudflare R2 S3 兼容 API（凭证读环境变量）。
  --mode local : 从本地 drop 目录（模拟 R2）拉，无需任何 R2 凭证，便于端到端测试。

用法：
  # 本地测试（无需 R2）
  python sample_puller.py --mode local --drop ./_r2_drop \\
      --output ./training_data/calibration --gc

  # 真实 R2
  export R2_ENDPOINT=https://<acct>.r2.cloudflarestorage.com
  export R2_BUCKET=loy-showdown-calibration
  export AWS_ACCESS_KEY_ID=...
  export AWS_SECRET_ACCESS_KEY=...
  python sample_puller.py --mode r2 --output ./training_data/calibration --gc

退出码：0 成功 / 1 参数错误 / 2 依赖缺失 / 3 拉取失败。

分层：Python 工具层。仅标准库 + 可选 boto3（仅 r2 模式）。
合规：✅ 符合 L1-012、L2-004、L3-002。
"""

from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import sys
import tempfile
from datetime import datetime, timezone

from batch_schema import unpack_batch
from ledger import DEFAULT_LOCAL_GC_GIB, Ledger

R2_PREFIX = "calibration/"  # R2 对象键前缀


# ---------------------------------------------------------------------------
# 源适配器：统一 "list / fetch / delete" 接口，屏蔽 R2 与本地 drop 差异
# ---------------------------------------------------------------------------
class SourceAdapter:
    def list_keys(self) -> list[str]:
        raise NotImplementedError

    def fetch(self, key: str) -> bytes:
        raise NotImplementedError

    def delete(self, key: str) -> None:
        raise NotImplementedError


class LocalDropAdapter(SourceAdapter):
    """本地 drop 目录模拟 R2：目录下每个 .zip 即一个批对象（键 = 相对路径）。"""

    def __init__(self, drop_dir: str) -> None:
        self.drop_dir = os.path.abspath(drop_dir)
        if not os.path.isdir(self.drop_dir):
            raise FileNotFoundError(f"drop 目录不存在: {self.drop_dir}")

    def list_keys(self) -> list[str]:
        keys = []
        for root, _dirs, files in os.walk(self.drop_dir):
            for fn in files:
                if fn.lower().endswith(".zip"):
                    full = os.path.join(root, fn)
                    keys.append(os.path.relpath(full, self.drop_dir).replace(os.sep, "/"))
        return sorted(keys)

    def fetch(self, key: str) -> bytes:
        with open(os.path.join(self.drop_dir, key), "rb") as f:
            return f.read()

    def delete(self, key: str) -> None:
        p = os.path.join(self.drop_dir, key)
        if os.path.exists(p):
            os.remove(p)


class R2Adapter(SourceAdapter):
    """Cloudflare R2（S3 兼容）。懒加载 boto3。"""

    def __init__(self, bucket: str, endpoint: str, prefix: str = R2_PREFIX) -> None:
        try:
            import boto3  # noqa: F401
        except ImportError:
            print("缺少依赖: boto3。请执行: pip install boto3", flush=True)
            sys.exit(2)
        self.bucket = bucket
        self.prefix = prefix
        self.s3 = boto3.client(
            "s3",
            endpoint_url=endpoint,
            aws_access_key_id=os.environ.get("AWS_ACCESS_KEY_ID"),
            aws_secret_access_key=os.environ.get("AWS_SECRET_ACCESS_KEY"),
        )

    def list_keys(self) -> list[str]:
        keys: list[str] = []
        paginator = self.s3.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=self.bucket, Prefix=self.prefix):
            for obj in page.get("Contents", []):
                keys.append(obj["Key"])
        return sorted(keys)

    def fetch(self, key: str) -> bytes:
        resp = self.s3.get_object(Bucket=self.bucket, Key=key)
        return resp["Body"].read()

    def delete(self, key: str) -> None:
        self.s3.delete_object(Bucket=self.bucket, Key=key)


# ---------------------------------------------------------------------------
# Puller
# ---------------------------------------------------------------------------
def _sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def run_pull(
    adapter: SourceAdapter,
    output_dir: str,
    *,
    do_gc: bool = False,
    gc_threshold_gib: float = DEFAULT_LOCAL_GC_GIB,
) -> int:
    ledger = Ledger(output_dir)
    all_keys = adapter.list_keys()
    pending = ledger.pending_keys(all_keys)
    print(f"[puller] R2/drop 共 {len(all_keys)} 个批对象，待拉 {len(pending)} 个", flush=True)

    # 孤儿清理：账本已 PULLED 但对象仍在源（上次拉取后崩溃于删除之前）→ 立即删，
    # 防止 R2 永久堆积（防 S2 爆炸，ADR-027 §5.3）。
    orphan = [k for k in all_keys if k not in pending and ledger.is_pulled(k)]
    for key in orphan:
        try:
            adapter.delete(key)
            print(f"[puller] 清理孤儿(已拉未删): {key}", flush=True)
        except Exception as e:  # noqa: BLE001
            print(f"[puller] 孤儿删除失败 {key}: {e}", flush=True)

    if not pending:
        print("[puller] 无新批对象，结束", flush=True)
        if do_gc:
            _run_gc(ledger, output_dir, gc_threshold_gib)
        return 0

    ok = 0
    for key in pending:
        tmp = None
        try:
            data = adapter.fetch(key)
            checksum = _sha256(data)
            # 落临时文件解压（避免损坏直接写进 staging）
            with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as tf:
                tf.write(data)
                tmp = tf.name
            shots = unpack_batch(tmp, output_dir)
            bucket = shots[0].meta["bucket"] if shots else "unknown"
            scene = shots[0].meta["scene"] if shots else "unknown"
            rel_dirs = [s.rel_dir for s in shots]
            ledger.record_pulled(
                key,
                bucket=bucket,
                scene=scene,
                sample_count=len(shots),
                checksum=checksum,
                rel_dirs=rel_dirs,
            )
            # 拉后立删 R2 副本（防 S2 爆炸，ADR-027 §5.3）
            adapter.delete(key)
            ok += 1
            print(
                f"[puller] ✔ {key} → {len(shots)} 张截屏，已删 R2 副本",
                flush=True,
            )
        except Exception as e:  # noqa: BLE001
            print(f"[puller] ✘ {key} 失败: {e}", flush=True)
        finally:
            if tmp and os.path.exists(tmp):
                os.remove(tmp)

    print(f"[puller] 完成: {ok}/{len(pending)} 个批对象拉取成功", flush=True)
    if do_gc:
        _run_gc(ledger, output_dir, gc_threshold_gib)
    return 0 if ok == len(pending) else 3


def _run_gc(ledger: Ledger, output_dir: str, threshold_gib: float) -> None:
    cands = ledger.gc_candidates(staging_root=output_dir, threshold_gib=threshold_gib)
    if not cands:
        print("[gc] staging 未超阈值，无需清理", flush=True)
        return
    print(f"[gc] 超阈值，准备删除 {len(cands)} 个已标注原始目录...", flush=True)
    for p in cands:
        # 反向查 object_key 以便写账本
        rel = os.path.relpath(p, output_dir).replace(os.sep, "/")
        shutil.rmtree(p, ignore_errors=True)
        # 标记所有含该 rel_dir 的记录为 LOCAL_PURGED
        for rec in ledger.all():
            if rel in rec.get("rel_dirs", []):
                ledger.record_local_purged(rec["object_key"])
        print(f"[gc] 删 {rel}", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="拉取校准批对象并解压（ADR-027）")
    parser.add_argument(
        "--mode", choices=["r2", "local"], required=True,
        help="数据源：r2=Cloudflare R2；local=本地 drop 目录（测试）",
    )
    parser.add_argument(
        "--output", default="./training_data/calibration/",
        help="本地 staging 根目录（默认 ./training_data/calibration/）",
    )
    parser.add_argument("--drop", default="./_r2_drop/", help="[local] drop 目录")
    parser.add_argument("--bucket", default="", help="[r2] R2 bucket 名（或用 R2_BUCKET 环境变量）")
    parser.add_argument(
        "--endpoint", default="", help="[r2] R2 S3 endpoint（或用 R2_ENDPOINT 环境变量）",
    )
    parser.add_argument("--prefix", default=R2_PREFIX, help="[r2] 对象键前缀")
    parser.add_argument("--gc", action="store_true", help="拉完后跑本地 GC")
    parser.add_argument(
        "--gc-threshold-gib", type=float, default=DEFAULT_LOCAL_GC_GIB,
        help=f"本地 GC 阈值 GiB（默认 {DEFAULT_LOCAL_GC_GIB}）",
    )
    args = parser.parse_args()

    try:
        if args.mode == "local":
            adapter: SourceAdapter = LocalDropAdapter(args.drop)
        else:
            bucket = args.bucket or os.environ.get("R2_BUCKET", "")
            endpoint = args.endpoint or os.environ.get("R2_ENDPOINT", "")
            if not bucket or not endpoint:
                print("错误: r2 模式需 --bucket/--endpoint 或环境变量 R2_BUCKET/R2_ENDPOINT", flush=True)
                return 1
            adapter = R2Adapter(bucket, endpoint, args.prefix)
    except FileNotFoundError as e:
        print(f"错误: {e}", flush=True)
        return 1

    return run_pull(
        adapter, args.output, do_gc=args.gc, gc_threshold_gib=args.gc_threshold_gib
    )


if __name__ == "__main__":
    sys.exit(main())
