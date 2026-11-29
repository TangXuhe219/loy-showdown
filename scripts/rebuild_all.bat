@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

echo === Loy Showdown - 全量重建脚本 ===
echo.

REM Step 1: Build host library
echo [Step 1] Building host library...
cd /d "d:\VScodeWorkspace\loy_showdown\core"
cargo build -p loy-showdown-ffi --release
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Host build failed
    exit /b 1
)
echo [OK] Host build succeeded

REM Step 2: Generate Kotlin binding
echo.
echo [Step 2] Generating Kotlin binding...
cd /d "d:\VScodeWorkspace\loy_showdown\core\ffi"
uniffi-bindgen generate --library ..\..\target\release\loy_showdown_ffi.dll --language kotlin --out-dir ..\..\android\app\libs
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Binding generation failed
    exit /b 1
)
echo [OK] Binding generated

REM Step 3: Copy binding to Android source
echo.
echo [Step 3] Copying binding to Android source...
set SRC_KT=d:\VScodeWorkspace\loy_showdown\android\app\libs\uniffi\loy_showdown_ffi\loy_showdown_ffi.kt
REM 绑定唯一存放于 :core:data 模块（2026-08-27 修复 UniFFI checksum 崩溃：双份同包名类会导致
REM dex 合并后运行期解析到旧绑定 → checksum 与 .so 不匹配崩溃）。
set DST_KT=d:\VScodeWorkspace\loy_showdown\android\core\data\src\main\java\com\loyshowdown\core\data\uniffi\loy_showdown_ffi\loy_showdown_ffi.kt
if exist "%SRC_KT%" (
    copy /y "%SRC_KT%" "%DST_KT%" >nul
    echo [OK] Copied to Android source
) else (
    echo [WARN] Generated binding not found at %SRC_KT%
)

REM Step 4: Cross-compile for Android
echo.
echo [Step 4] Cross-compiling for Android (arm64-v8a)...
cd /d "d:\VScodeWorkspace\loy_showdown\core"
cargo ndk --target aarch64-linux-android --platform 26 -- build --release --features android -p loy-showdown-ffi
if %ERRORLEVEL% neq 0 (
    echo [ERROR] NDK build failed
    exit /b 1
)
echo [OK] NDK build succeeded

REM Step 5: Copy .so to jniLibs
echo.
echo [Step 5] Copying .so to jniLibs...
copy /y "d:\VScodeWorkspace\loy_showdown\core\target\aarch64-linux-android\release\libloy_showdown_ffi.so" "d:\VScodeWorkspace\loy_showdown\android\app\src\main\jniLibs\arm64-v8a\libloy_showdown_ffi.so" >nul
echo [OK] .so copied

REM Step 6: Verify
echo.
echo [Step 6] Verifying new binding signatures...
python -c "
import os
f = r'd:\VScodeWorkspace\loy_showdown\android\app\src\main\java\uniffi\loy_showdown_ffi\loy_showdown_ffi.kt'
if not os.path.exists(f):
    print('[FAIL] Binding file not found')
    exit(1)
content = open(f, encoding='utf-8').read()
checks = {
    'recognizeScene(ocrText': 'recognizeScene',
    'recognizeLineup(rgbaBytes': 'recognizeLineup (new)',
    'computeColorFingerprint': 'computeColorFingerprint',
    'computePhash': 'computePhash',
}
all_ok = True
for sig, desc in checks.items():
    found = sig in content
    if not found:
        all_ok = False
    print(f'  {\"[OK]\" if found else \"[FAIL]\"} {desc}')
exit(0 if all_ok else 1)
"
if %ERRORLEVEL% neq 0 (
    echo [WARN] Some binding checks failed - Android build may fail
) else (
    echo [OK] All binding checks passed
)

echo.
echo === 重建完成 ===