# ── Build Rust Core for Android (NDK cross-compile) ──
#
# 用法:
#   .\scripts\build_android_rust.ps1          # 构建所有 ABI
#   .\scripts\build_android_rust.ps1 -Abi arm64-v8a  # 仅构建 arm64
#
# 前置条件:
#   1. Rust targets installed:
#      rustup target add aarch64-linux-android armv7-linux-androideabi
#   2. Android NDK installed (ANDROID_NDK_HOME)
#   3. cargo-ndk installed: cargo install cargo-ndk
#   4. UniFFI installed: cargo install uniffi_bindgen

param(
    [string]$Abi = "all"
)

$ErrorActionPreference = "Continue"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$CoreDir = Join-Path $ProjectRoot "core"
$FfiDir = Join-Path $CoreDir "ffi"
$AndroidDir = Join-Path $ProjectRoot "android"
$JniLibsDir = Join-Path $AndroidDir "app\src\main\jniLibs"

# ── Step 1: Generate Kotlin bindings via UniFFI ──
Write-Host "=== Step 1: Generating Kotlin bindings ===" -ForegroundColor Cyan

$UniFfiOutDir = Join-Path $AndroidDir "app\libs"
New-Item -ItemType Directory -Force -Path $UniFfiOutDir | Out-Null

Push-Location $FfiDir
try {
    # Build for host first (needed for binding generation)
    $buildOutput = cargo build --release --features android 2>&1
    if ($LASTEXITCODE -ne 0) { throw "FFI host build failed (exit code: $LASTEXITCODE)" }

    # Locate the compiled library
    $LibFile = Join-Path $CoreDir "target\release\loy_showdown_ffi.dll"
    if (-not (Test-Path $LibFile)) {
        $LibFile = Join-Path $CoreDir "target\release\libloy_showdown_ffi.dll"
    }
    if (-not (Test-Path $LibFile)) {
        $LibFile = Join-Path $CoreDir "target\release\libloy_showdown_ffi.so"
    }
    if (-not (Test-Path $LibFile)) {
        throw "Cannot find compiled library in target/release/"
    }

    # Generate Kotlin binding
    $bindgenOutput = uniffi-bindgen generate --library $LibFile --language kotlin --out-dir $UniFfiOutDir 2>&1
    if ($LASTEXITCODE -ne 0) { throw "UniFFI binding generation failed (exit code: $LASTEXITCODE)" }

    Write-Host "  ✓ Kotlin bindings generated" -ForegroundColor Green

    # Copy .kt to Android source directory.
    # 2026-08-27（修复 UniFFI checksum 崩溃）：绑定唯一存放于 :core:data 模块
    # （core\data\src\main\java\com\loyshowdown\core\data\uniffi\...，package uniffi.loy_showdown_ffi）。
    # 之前同时复制到 app\src\main\java\uniffi\... 会造成「同包名重复类」：
    # dex 合并后运行期可能解析到 core:data 中的旧绑定（checksum 与 .so 不匹配 → 崩溃）。
    # 现只输出一份到 core:data，app 与 feature 模块经 core:data AAR 消费绑定。
    $ktSrc = Join-Path $UniFfiOutDir "uniffi\loy_showdown_ffi\loy_showdown_ffi.kt"
    $ktDstDir = Join-Path $AndroidDir "core\data\src\main\java\com\loyshowdown\core\data\uniffi\loy_showdown_ffi"
    New-Item -ItemType Directory -Force -Path $ktDstDir | Out-Null
    # 兜底：bindgen 输出结构异常导致 ktSrc 为空/不存在时，按文件名递归查找（2026-08-27）。
    if (-not $ktSrc -or -not (Test-Path $ktSrc)) {
        $found = Get-ChildItem -Path $UniFfiOutDir -Recurse -Filter "loy_showdown_ffi.kt" -ErrorAction SilentlyContinue |
            Select-Object -First 1
        if ($found) { $ktSrc = $found.FullName }
    }
    if (-not ($ktSrc -and (Test-Path $ktSrc))) {
        # 2026-11-07 实机事故：这里原来只打 `⚠` 不失败 ⇒ 绑定留在旧版本，而 .so 已是新
        # 版本，App 一启动就 "UniFFI API checksum mismatch"，所有 Rust 调用全废（真机上
        # 表现为 PetRepository 回退 mock、队伍同步失败）。**必须直接失败**：宁可不出包，
        # 也不能出一个所有记录/引擎都不可用的包。
        throw "UniFFI .kt not generated (looked at: $ktSrc) — 拒绝继续：绑定与 .so 版本不一致会导致运行期 checksum mismatch"
    }
    $ktDst = Join-Path $ktDstDir "loy_showdown_ffi.kt"
    Copy-Item $ktSrc $ktDst -Force
    # 复制后自校验：源与目标必须逐字节一致（防 Copy-Item 被安全策略拦截/部分写入）。
    $srcHash = (Get-FileHash $ktSrc -Algorithm SHA256).Hash
    $dstHash = (Get-FileHash $ktDst -Algorithm SHA256).Hash
    if ($srcHash -ne $dstHash) {
        throw "UniFFI 绑定复制校验失败（src=$srcHash dst=$dstHash）— 拒绝继续"
    }
    Write-Host "  ✓ Copied to $ktDst（sha256=${srcHash.Substring(0,12)}）" -ForegroundColor Green
} finally {
    Pop-Location
}

# ── Step 2: Cross-compile for Android NDK ──
Write-Host "=== Step 2: Cross-compiling for Android ===" -ForegroundColor Cyan

$abiTargets = @{
    "arm64-v8a"  = "aarch64-linux-android"
    "armeabi-v7a" = "armv7-linux-androideabi"
    # x86_64（2026-09-25 补，ADR-064）：本机仅有的模拟器 loy_smoke_api34 为 x86_64，
    # 缺此 ABI 时模拟器/设备级验证必然 UnsatisfiedLinkError（新 FFI 符号进不了 .so）。
    "x86_64"     = "x86_64-linux-android"
}

$selectedAbis = if ($Abi -eq "all") { $abiTargets.Keys } else { @($Abi) }

# ADR-181：自引入 tun/tun2proxy 起，**Windows 宿主无法交叉编译**——
#   两个 crate 的 build.rs 按宿主编译，`#[cfg(target_os = "windows")]` 分支会调用
#   `cargo metadata` 定位 wintun-bindings，交叉编译场景必然失败（exit 101）。
# 有 WSL 时改走 Linux 侧脚本（解析层仍是同一份 Rust Core，不是平台分叉）。
$wslExe = Get-Command wsl.exe -ErrorAction SilentlyContinue
# 仅「wsl.exe 存在」不够：本机曾出现 WSL VM 启动失败（CreateVm/ERROR_TIMEOUT），
# 旧脚本仍走 WSL 分支并直接抛错。这里先真实探活，失败回退 Windows cargo-ndk。
$wslOk = $false
if ($wslExe) {
    & wsl.exe -d Ubuntu -- true *> $null
    $wslOk = ($LASTEXITCODE -eq 0)
}
if ($wslOk) {
    $drive = $ProjectRoot.Substring(0, 1).ToLowerInvariant()
    $wslRoot = "/mnt/$drive" + ($ProjectRoot.Substring(2) -replace '\\', '/')
    $wslAbis = ($selectedAbis | ForEach-Object { $_ }) -join ' '
    Write-Host "  -> WSL/Linux 侧构建（ADR-181 宿主约束）" -ForegroundColor Yellow
    & wsl.exe -- bash -lc "cd '$wslRoot' && bash scripts/build_android_rust_wsl.sh $wslAbis"
    if ($LASTEXITCODE -ne 0) { throw "WSL Rust build failed (exit code: $LASTEXITCODE)" }
} else {
    Write-Host "  ⚠ WSL 不可用/启动失败：回退 Windows cargo-ndk（先修补 tun/tun2proxy build.rs）" -ForegroundColor Yellow
    $patcher = Join-Path $ProjectRoot "tools\patch_cargo_tun_for_android.py"
    if (Test-Path $patcher) {
        python $patcher
        if ($LASTEXITCODE -ne 0) { throw "tun/tun2proxy build.rs 补丁失败（exit $LASTEXITCODE）" }
    } else {
        Write-Host "  ⚠ 缺少 $patcher；Windows 交叉编译可能因 wintun 定位失败" -ForegroundColor Yellow
    }
    Push-Location $CoreDir
    try {
        foreach ($abi in $selectedAbis) {
            $target = $abiTargets[$abi]
            Write-Host "  Building for $abi ($target)..." -ForegroundColor Yellow

            $ndkOutput = cargo ndk --target $target --platform 26 -- build --release --features android -p loy-showdown-ffi 2>&1
            if ($LASTEXITCODE -ne 0) { throw "NDK build failed for $abi (exit code: $LASTEXITCODE)" }

            # Copy .so to jniLibs
            $soSrc = Join-Path $CoreDir "target\$target\release\libloy_showdown_ffi.so"
            $soDstDir = Join-Path $JniLibsDir $abi
            New-Item -ItemType Directory -Force -Path $soDstDir | Out-Null
            Copy-Item $soSrc (Join-Path $soDstDir "libloy_showdown_ffi.so") -Force

            Write-Host "  ✓ $abi -> $soDstDir" -ForegroundColor Green
        }
    } finally {
        Pop-Location
    }
}

Write-Host "=== Build complete ===" -ForegroundColor Cyan
Write-Host "  Native libs: $JniLibsDir" -ForegroundColor Green
Write-Host "  Kotlin bindings: $UniFfiOutDir" -ForegroundColor Green