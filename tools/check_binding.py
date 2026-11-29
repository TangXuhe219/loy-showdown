#!/usr/bin/env python3
import os, sys, subprocess, shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOG = ROOT / "tools" / "binding_check.log"

def log(msg):
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(str(msg) + "\n")
    print(msg)

# Step 1: Build host library
log("=== Step 1: Build host library ===")
r = subprocess.run(["cargo", "build", "-p", "loy-showdown-ffi", "--release"],
                   capture_output=True, text=True, cwd=str(ROOT / "core"))
if r.returncode != 0:
    log(f"FAILED:\n{r.stderr}")
    sys.exit(1)
log("OK")

# Step 2: Find library
log("\n=== Step 2: Find library ===")
lib = ROOT / "core" / "target" / "release" / "loy_showdown_ffi.dll"
if not lib.exists():
    log(f"NOT FOUND: {lib}")
    sys.exit(1)
log(f"Found: {lib} ({lib.stat().st_size} bytes)")

# Step 3: Generate binding
log("\n=== Step 3: Generate binding ===")
out_dir = ROOT / "android" / "app" / "libs"
out_dir.mkdir(parents=True, exist_ok=True)
r = subprocess.run(["uniffi-bindgen", "generate", "--library", str(lib),
                    "--language", "kotlin", "--out-dir", str(out_dir)],
                   capture_output=True, text=True,
                   cwd=str(ROOT / "core" / "ffi"))
if r.returncode != 0:
    log(f"FAILED:\n{r.stderr}")
    sys.exit(1)
log("OK")

# Step 4: Copy to Android source
log("\n=== Step 4: Copy to Android source ===")
src_kt = out_dir / "uniffi" / "loy_showdown_ffi" / "loy_showdown_ffi.kt"
if not src_kt.exists():
    log(f"NOT FOUND: {src_kt}")
    # Try to find it
    for f in out_dir.rglob("*.kt"):
        log(f"  Found: {f}")
    sys.exit(1)

# 唯一存放于 :core:data 模块（2026-08-27 修复 UniFFI checksum 崩溃：双份同包名类会
# 导致 dex 合并后运行期解析到旧绑定 → checksum 与 .so 不匹配崩溃）
dst_kt = ROOT / "android" / "core" / "data" / "src" / "main" / "java" / "com" / "loyshowdown" / "core" / "data" / "uniffi" / "loy_showdown_ffi" / "loy_showdown_ffi.kt"
dst_kt.parent.mkdir(parents=True, exist_ok=True)
shutil.copy2(src_kt, dst_kt)
log(f"Copied: {dst_kt} ({dst_kt.stat().st_size} bytes)")

# Step 5: Verify
log("\n=== Step 5: Verify signatures ===")
content = dst_kt.read_text(encoding="utf-8")
# 2026-09-18 修正：原子串未含生成器的反引号包裹（实际形如 `recognizeScene`(`ocrText`），
# 一直误报 FAIL；同批为五个 FFI 入口补 in_battle 断言。
checks = {
    "`recognizeScene`(`ocrText`: kotlin.String, `inBattle`: kotlin.Boolean)": "recognizeScene(ocrText, inBattle)",
    "`recognizeSceneV2`(`ocrText`: kotlin.String, `roiRegions`: List<FfiRoiRegionInput>, `inBattle`: kotlin.Boolean)": "recognizeSceneV2(ocrText, roiRegions, inBattle)",
    "`recognizeSceneWithRegions`(`ocrText`: kotlin.String, `regionTextsJson`: kotlin.String, `inBattle`: kotlin.Boolean)": "recognizeSceneWithRegions(ocrText, regionTextsJson, inBattle)",
    "`recognizeLineup`(`rgbaBytes`: kotlin.ByteArray, `width`: kotlin.UInt, `height`: kotlin.UInt, `ocrText`: kotlin.String, `regionsJson`: kotlin.String, `regionTextsJson`: kotlin.String, `inBattle`: kotlin.Boolean)": "recognizeLineup(rgbaBytes, ..., inBattle)",
    "`recognizeLineupV2`(`ocrText`: kotlin.String, `roiRegions`: List<FfiRoiRegionInput>, `inBattle`: kotlin.Boolean)": "recognizeLineupV2(ocrText, roiRegions, inBattle)",
    "`computeColorFingerprint`(`rgbaBytes`: kotlin.ByteArray, `width`: kotlin.UInt, `height`: kotlin.UInt)": "computeColorFingerprint",
    "`computePhash`(`rgbaBytes`: kotlin.ByteArray, `width`: kotlin.UInt, `height`: kotlin.UInt)": "computePhash",
    "`protocolRoundEdit`(`epoch`: kotlin.ULong, `round`: kotlin.UInt, `index`: kotlin.UInt, `op`: kotlin.String, `text`: kotlin.String?)": "protocolRoundEdit(epoch, round, index, op, text)",
    "`protocolLoadSkillNameCorrections`(`path`: kotlin.String)": "protocolLoadSkillNameCorrections(path)",
    "`protocolSetSkillNameCorrection`(`skillId`: kotlin.ULong, `name`: kotlin.String)": "protocolSetSkillNameCorrection(skillId, name)",
    "`protocolClearSkillNameCorrection`(`skillId`: kotlin.ULong)": "protocolClearSkillNameCorrection(skillId)",
    "`protocolSkillNameCorrectionsJson`(": "protocolSkillNameCorrectionsJson()",
}
all_ok = True
for sig, desc in checks.items():
    found = sig in content
    if not found:
        all_ok = False
    log(f"  {'[OK]' if found else '[FAIL]'} {desc}")

sys.exit(0 if all_ok else 1)