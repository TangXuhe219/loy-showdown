#!/usr/bin/env python3
"""重新生成 UniFFI Kotlin 绑定并复制到 Android 源码目录。"""
import shutil
import subprocess
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
FFI_DIR = PROJECT_ROOT / "core" / "ffi"
CORE_DIR = PROJECT_ROOT / "core"
ANDROID_DIR = PROJECT_ROOT / "android"

# 查找编译后的库
lib_paths = [
    CORE_DIR / "target" / "release" / "loy_showdown_ffi.dll",
    CORE_DIR / "target" / "release" / "libloy_showdown_ffi.dll",
    CORE_DIR / "target" / "release" / "libloy_showdown_ffi.so",
]
lib_path = None
for p in lib_paths:
    if p.exists():
        lib_path = p
        break

if not lib_path:
    print(f"错误: 未找到编译后的库")
    sys.exit(1)

print(f"找到库: {lib_path} ({lib_path.stat().st_size} 字节)")

# 生成 Kotlin 绑定
out_dir = ANDROID_DIR / "app" / "libs"
out_dir.mkdir(parents=True, exist_ok=True)

result = subprocess.run(
    ["uniffi-bindgen", "generate", "--library", str(lib_path),
     "--language", "kotlin", "--out-dir", str(out_dir)],
    capture_output=True, text=True, cwd=str(FFI_DIR)
)

if result.returncode != 0:
    print(f"错误: 绑定生成失败\n{result.stderr}")
    sys.exit(1)

print("绑定生成成功")

# 复制到 Android 源码目录（唯一存放于 :core:data 模块；2026-08-27 修复 UniFFI checksum 崩溃：
# 双份同包名类会导致 dex 合并后运行期解析到旧绑定 → checksum 与 .so 不匹配崩溃）
src_kt = out_dir / "uniffi" / "loy_showdown_ffi" / "loy_showdown_ffi.kt"
dst_kt = ANDROID_DIR / "core" / "data" / "src" / "main" / "java" / "com" / "loyshowdown" / "core" / "data" / "uniffi" / "loy_showdown_ffi" / "loy_showdown_ffi.kt"
dst_kt.parent.mkdir(parents=True, exist_ok=True)
shutil.copy2(src_kt, dst_kt)

print(f"已复制: {dst_kt}")
print(f"大小: {dst_kt.stat().st_size} 字节")

# 验证新函数签名
with open(dst_kt, "r", encoding="utf-8") as f:
    content = f.read()

# 2026-09-18：五个 FFI 入口末参统一加 in_battle（结算判据单条件化 + 「仅对局中采信」门禁）。
# name 为在绑定源码中的精确签名子串（校验对象），desc 仅作可读输出。
checks = [
    ("`recognizeLineup`(`rgbaBytes`: kotlin.ByteArray, `width`: kotlin.UInt, `height`: kotlin.UInt, `ocrText`: kotlin.String, `regionsJson`: kotlin.String, `regionTextsJson`: kotlin.String, `inBattle`: kotlin.Boolean)",
     "recognizeLineup(rgbaBytes, width, height, ocrText, regionsJson, regionTextsJson, inBattle)"),
    ("`recognizeLineupV2`(`ocrText`: kotlin.String, `roiRegions`: List<FfiRoiRegionInput>, `inBattle`: kotlin.Boolean)",
     "recognizeLineupV2(ocrText, roiRegions, inBattle)"),
    ("`recognizeScene`(`ocrText`: kotlin.String, `inBattle`: kotlin.Boolean)",
     "recognizeScene(ocrText, inBattle)"),
    ("`recognizeSceneV2`(`ocrText`: kotlin.String, `roiRegions`: List<FfiRoiRegionInput>, `inBattle`: kotlin.Boolean)",
     "recognizeSceneV2(ocrText, roiRegions, inBattle)"),
    ("`recognizeSceneWithRegions`(`ocrText`: kotlin.String, `regionTextsJson`: kotlin.String, `inBattle`: kotlin.Boolean)",
     "recognizeSceneWithRegions(ocrText, regionTextsJson, inBattle)"),
    ("`computeColorFingerprint`(`rgbaBytes`: kotlin.ByteArray, `width`: kotlin.UInt, `height`: kotlin.UInt)",
     "computeColorFingerprint(rgbaBytes, width, height)"),
    ("`computePhash`(`rgbaBytes`: kotlin.ByteArray, `width`: kotlin.UInt, `height`: kotlin.UInt)",
     "computePhash(rgbaBytes, width, height)"),
]

all_ok = True
for name, desc in checks:
    found = name in content
    if not found:
        all_ok = False
    print(f"  {'✓' if found else '✗'} {desc}")

sys.exit(0 if all_ok else 1)