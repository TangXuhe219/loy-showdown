#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import os, sys, subprocess, shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOG_FILE = ROOT / "tools" / "binding_gen.log"

def log(msg):
    with open(LOG_FILE, "a", encoding="utf-8") as f:
        f.write(str(msg) + "\n")
    print(msg)

# Step 1: Build host library
log("=== Step 1: Building host library ===")
result = subprocess.run(
    ["cargo", "build", "-p", "loy-showdown-ffi", "--release"],
    capture_output=True, text=True,
    cwd=str(ROOT / "core")
)
if result.returncode != 0:
    log(f"Build failed:\n{result.stderr}")
    sys.exit(1)
log("Build succeeded")

# Step 2: Find library
log("\n=== Step 2: Finding library ===")
lib_candidates = [
    ROOT / "core" / "target" / "release" / "loy_showdown_ffi.dll",
    ROOT / "core" / "target" / "release" / "libloy_showdown_ffi.dll",
    ROOT / "core" / "target" / "release" / "libloy_showdown_ffi.so",
]
lib_path = None
for p in lib_candidates:
    if p.exists():
        lib_path = p
        log(f"Found: {p} ({p.stat().st_size} bytes)")
        break

if not lib_path:
    log("ERROR: compiled library not found")
    # List what's in target/release
    target_dir = ROOT / "core" / "target" / "release"
    if target_dir.exists():
        for f in target_dir.iterdir():
            if "ffi" in f.name.lower():
                log(f"  {f.name} ({f.stat().st_size} bytes)")
    sys.exit(1)

# Step 3: Generate Kotlin binding
log("\n=== Step 3: Generating Kotlin binding ===")
out_dir = ROOT / "android" / "app" / "libs"
out_dir.mkdir(parents=True, exist_ok=True)

result = subprocess.run(
    ["uniffi-bindgen", "generate", "--library", str(lib_path),
     "--language", "kotlin", "--out-dir", str(out_dir)],
    capture_output=True, text=True,
    cwd=str(ROOT / "core" / "ffi")
)
if result.returncode != 0:
    log(f"Binding generation failed:\n{result.stderr}")
    sys.exit(1)
log("Binding generated successfully")

# Step 4: Find and copy generated file
log("\n=== Step 4: Copying to Android source ===")
generated_files = []
for root, dirs, files in os.walk(str(out_dir)):
    for f in files:
        if f.endswith(".kt"):
            generated_files.append(Path(root) / f)

if not generated_files:
    log("ERROR: no .kt file generated")
    sys.exit(1)

src_kt = generated_files[0]
log(f"Generated: {src_kt} ({src_kt.stat().st_size} bytes)")

# 唯一存放于 :core:data 模块（2026-08-27 修复 UniFFI checksum 崩溃：双份同包名类会
# 导致 dex 合并后运行期解析到旧绑定 → checksum 与 .so 不匹配崩溃）
dst_kt = ROOT / "android" / "core" / "data" / "src" / "main" / "java" / "com" / "loyshowdown" / "core" / "data" / "uniffi" / "loy_showdown_ffi" / "loy_showdown_ffi.kt"
dst_kt.parent.mkdir(parents=True, exist_ok=True)
shutil.copy2(src_kt, dst_kt)
log(f"Copied to: {dst_kt} ({dst_kt.stat().st_size} bytes)")

# Step 5: Verify new signatures
log("\n=== Step 5: Verifying new signatures ===")
content = dst_kt.read_text(encoding="utf-8")
checks = {
    # 2026-09-18 修正：原子串 `recognizeScene(ocrText` / `recognizeLineup(rgbaBytes` 未含生成器
    # 的反引号包裹（实际形如 `recognizeScene`(`ocrText`），一直误报 FAIL；
    # 同批为五个 FFI 入口补 in_battle 断言（结算判据单条件化 + 「仅对局中采信」门禁）。
    "`recognizeScene`(`ocrText`: kotlin.String, `inBattle`: kotlin.Boolean)": "scene detection recognizeScene(ocrText, inBattle)",
    "`recognizeSceneV2`(`ocrText`: kotlin.String, `roiRegions`: List<FfiRoiRegionInput>, `inBattle`: kotlin.Boolean)": "scene detection recognizeSceneV2(ocrText, roiRegions, inBattle)",
    "`recognizeSceneWithRegions`(`ocrText`: kotlin.String, `regionTextsJson`: kotlin.String, `inBattle`: kotlin.Boolean)": "scene detection recognizeSceneWithRegions(ocrText, regionTextsJson, inBattle)",
    "`recognizeLineup`(`rgbaBytes`: kotlin.ByteArray, `width`: kotlin.UInt, `height`: kotlin.UInt, `ocrText`: kotlin.String, `regionsJson`: kotlin.String, `regionTextsJson`: kotlin.String, `inBattle`: kotlin.Boolean)": "lineup recognition recognizeLineup(rgbaBytes, ..., inBattle)",
    "`recognizeLineupV2`(`ocrText`: kotlin.String, `roiRegions`: List<FfiRoiRegionInput>, `inBattle`: kotlin.Boolean)": "lineup recognition recognizeLineupV2(ocrText, roiRegions, inBattle)",
    "`computeColorFingerprint`(`rgbaBytes`: kotlin.ByteArray, `width`: kotlin.UInt, `height`: kotlin.UInt)": "color fingerprint computeColorFingerprint",
    "`computePhash`(`rgbaBytes`: kotlin.ByteArray, `width`: kotlin.UInt, `height`: kotlin.UInt)": "pHash computePhash",
}
all_ok = True
for sig, desc in checks.items():
    found = sig in content
    if not found:
        all_ok = False
    log(f"  {'[OK]' if found else '[FAIL]'} {desc}")

if all_ok:
    log("\n=== All checks passed! ===")
else:
    log("\n=== Some checks FAILED ===")

sys.exit(0 if all_ok else 1)