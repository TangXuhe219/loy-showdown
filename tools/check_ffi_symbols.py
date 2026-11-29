#!/usr/bin/env python3
"""检查 FFI .so 中是否包含新导出的识别函数符号。"""
import subprocess
import sys

so_path = sys.argv[1] if len(sys.argv) > 1 else \
    r"d:\VScodeWorkspace\loy_showdown\android\app\src\main\jniLibs\arm64-v8a\libloy_showdown_ffi.so"

expected_symbols = [
    "recognize_scene",
    "recognize_lineup",
    "compute_color_fingerprint",
    "compute_phash",
    "ffi",
]

try:
    result = subprocess.run(["strings", so_path], capture_output=True, text=True)
    stdout = result.stdout
except FileNotFoundError:
    # fallback: 直接读二进制
    with open(so_path, "rb") as f:
        data = f.read()
    stdout = data.decode("utf-8", errors="replace")

print(f"检查: {so_path}")
print(f"大小: {len(open(so_path, 'rb').read())} 字节")
print()

all_found = True
for sym in expected_symbols:
    found = sym in stdout
    if not found:
        all_found = False
    print(f"  {'✓' if found else '✗'} {sym}")

print()
sys.exit(0 if all_found else 1)