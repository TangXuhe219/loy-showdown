# -*- coding: utf-8 -*-
"""ADR-224 P1 · onnxruntime-gpu CUDA EP 基准（5060 实测，vs CPU EP 同进程对照）。

用法（隔离 venv，勿装进 tools/ml 现环境——与 CPU 版 onnxruntime 导入名冲突）：
    python ort_cuda_bench.py [--model PATH] [--batches 1,8,64,256,1024] [--rounds 4096]

输出：各 batch 规模的 µs/前向与 µs/条，CUDA EP 与 CPU EP 各一张表。
CUDA 不可用时 CUDA 列回退 CPU 并打印 stderr 告警（ORT 行为）——以
"providers 实际生效" 一行为准判读。
"""
import argparse
import os
import site
import time
from pathlib import Path

import numpy as np

# CUDA/cuDNN DLL 定位：pip nvidia-*-cu12 轮子把 DLL 放 site-packages/nvidia/*/bin，
# 不在默认搜索路径——按目录扫描补注册（对无 nvidia 轮子的环境零影响）。
for _prefix in set(site.getsitepackages() + [site.getusersitepackages()]):
    _nv = Path(_prefix) / "nvidia"
    if _nv.is_dir():
        for _bin in _nv.rglob("bin"):
            os.add_dll_directory(str(_bin))
            os.environ["PATH"] = str(_bin) + os.pathsep + os.environ.get("PATH", "")

import onnxruntime as ort

DEFAULT_MODEL = Path(__file__).resolve().parent / "models" / "teacher_student_v2_3008_a" / "value_net.onnx"


def bench(session: ort.InferenceSession, name: str, dim: int, batches, rounds_cap: int) -> None:
    inp_name = session.get_inputs()[0].name
    out_name = session.get_outputs()[0].name
    print(f"  [{name}] 输入 {inp_name}({dim}) → {out_name}")
    print(f"    {'batch':>8} {'µs/前向':>12} {'µs/条':>12}")
    for bs in batches:
        x = (np.random.rand(bs, dim).astype(np.float32) * 0.9)
        session.run([out_name], {inp_name: x})  # 预热（CUDA 上下文/内核编译）
        rounds = max(4, rounds_cap // bs)
        t0 = time.perf_counter()
        for _ in range(rounds):
            session.run([out_name], {inp_name: x})
        per_fwd = (time.perf_counter() - t0) / rounds * 1e6
        print(f"    {bs:>8} {per_fwd:>12.1f} {per_fwd / bs:>12.2f}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default=str(DEFAULT_MODEL))
    ap.add_argument("--batches", default="1,8,64,256,1024")
    ap.add_argument("--rounds", type=int, default=4096)
    args = ap.parse_args()
    batches = [int(b) for b in args.batches.split(",")]

    so = ort.SessionOptions()
    so.log_severity_level = 3  # ERROR：EP 注册失败告警仍可见，常规日志静音
    dim = ort.InferenceSession(args.model, providers=["CPUExecutionProvider"]).get_inputs()[0].shape[-1]
    print(f"== ADR-224 ort CUDA 基准 · onnxruntime {ort.__version__} · 模型 {args.model} · dim {dim} ==")

    for name, providers in [("CUDA EP", ["CUDAExecutionProvider", "CPUExecutionProvider"]), ("CPU EP", ["CPUExecutionProvider"])]:
        try:
            session = ort.InferenceSession(args.model, so, providers=providers)
        except Exception as e:  # noqa: BLE001
            print(f"  [{name}] 会话创建失败：{e}")
            continue
        bench(session, name, dim, batches, args.rounds)
        print()


if __name__ == "__main__":
    main()
