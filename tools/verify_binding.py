#!/usr/bin/env python3
import os, sys, shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# 检查生成的绑定
libs_dir = ROOT / "android" / "app" / "libs" / "uniffi" / "loy_showdown_ffi"
binding_file = libs_dir / "loy_showdown_ffi.kt"

if not binding_file.exists():
    print(f"[FAIL] 绑定文件不存在: {binding_file}")
    sys.exit(1)

size = binding_file.stat().st_size
content = binding_file.read_text(encoding="utf-8")
print(f"绑定文件: {binding_file.name} ({size} bytes)")

checks = {
    "recognizeScene(ocrText": "场景检测 recognizeScene",
    "recognizeLineup(rgbaBytes": "阵容识别 recognizeLineup（新签名）",
    "computeColorFingerprint": "颜色指纹 computeColorFingerprint",
    "computePhash": "pHash computePhash",
}

all_ok = True
for sig, desc in checks.items():
    found = sig in content
    if not found:
        all_ok = False
    print(f"  {'[OK]' if found else '[FAIL]'} {desc}")

# 复制到 Android 源码目录
print("\n--- 复制到 Android 源码 ---")
dst = ROOT / "android" / "app" / "src" / "main" / "java" / "uniffi" / "loy_showdown_ffi" / "loy_showdown_ffi.kt"
dst.parent.mkdir(parents=True, exist_ok=True)
shutil.copy2(binding_file, dst)
print(f"已复制: {dst} ({dst.stat().st_size} bytes)")

sys.exit(0 if all_ok else 1)