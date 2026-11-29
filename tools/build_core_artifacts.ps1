# tools/build_core_artifacts.ps1
#
# Loy Showdown · Rust Core 产物一键构建（不迁仓 · 捆绑发版开发期形态）
#
# 实际实现效果：
# - 输入版本号 → （可选）cargo test 基线 → 构建 wasm / android(UniFFI) 产物
# - 输出可发布产物包到 core/artifacts/（命名含版本号，SHA-256 校验清单随包）：
#     loy-core-wasm-<ver>.zip      ← damage-core/battle-core 的 .js + _bg.wasm + .d.ts + SHA256SUMS + VERSION
#     loy-core-android-<ver>.zip   ← jniLibs/*.so + UniFFI Kotlin 绑定 + host dll + SHA256SUMS + VERSION
#     SHA256SUMS                   ← 所有产物包的全局校验清单
# - -CreateTag：在仓库根打本地 git tag core-v<ver>（不 push，推送由发版流程控制）
#
# 产物消费方式（开发期，主 App 从产物包还原而非本地 core 直编译）：
#   .\tools\restore_core_artifacts.ps1 -Artifact android -Version <ver>   # 还原 Android jniLibs/绑定/dll
#   .\tools\restore_core_artifacts.ps1 -Artifact wasm    -Version <ver>   # 还原 Web wasm 产物
#
# 临时依赖方案（ADR-009 §九风险行）：若产物链路未就绪，feature 可临时依赖本地 core/
# 直接编译（tools/run_binding_gen.py + core/wasm/build.ps1），仅限开发期，发版前必须切回产物。
#
# 用法：
#   .\tools\build_core_artifacts.ps1 -Version 0.1.0
#   .\tools\build_core_artifacts.ps1 -Version 0.1.0 -Artifact wasm -SkipTests
#   .\tools\build_core_artifacts.ps1 -Version 0.1.0 -CreateTag
#
# 前置条件（已在本机验证）：
#   - rustup target add aarch64-linux-android armv7-linux-androideabi wasm32-unknown-unknown
#   - cargo install cargo-ndk uniffi_bindgen wasm-bindgen-cli --version 0.2.127 --locked
#     （wasm-bindgen-cli 版本须与 core/Cargo.lock 一致）
#   - ANDROID_NDK_HOME 指向 NDK（cargo-ndk 交叉编译依赖）
#
# ✅ 符合 L1-012（FFI/WASM 边界集中于 core/ffi + core/wasm）、L2-004（核心可脱离平台单测）、
#    L2-015（错误处理统一）、ADR-008 S3（core 产物按 tag 消费，禁止源码跨仓直连）

param(
    [Parameter(Mandatory = $true, HelpMessage = "产物版本号，如 0.1.0 或 0.1.0-rc1")]
    [string]$Version,

    [ValidateSet("android", "wasm", "all")]
    [string]$Artifact = "all",

    # 跳过 cargo test 基线（默认执行，作为核心计算可脱离平台独立单测的准入闸门）
    [switch]$SkipTests,

    # 构建成功后打本地 git tag core-v<ver>
    [switch]$CreateTag
)

# ⚠️ 不用 $ErrorActionPreference='Stop'：PowerShell 5.1 会把 native 命令（cargo /
# uniffi-bindgen / cargo ndk）的 stderr 进度输出包装为 NativeCommandError，Stop 会误抛
# 终止脚本（见 core/wasm/build.ps1 头部说明）。改用 Continue + 关键 cmdlet 显式
# -ErrorAction Stop + 每步 $LASTEXITCODE 检查。
$ErrorActionPreference = "Continue"

$Root       = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$CoreDir    = Join-Path $Root "core"
$ArtifactDir = Join-Path $CoreDir "artifacts"
$FfiDir     = Join-Path $CoreDir "ffi"
$WasmScript = Join-Path $CoreDir "wasm\build.ps1"
$WebWasmDir = Join-Path $Root "desktop\web\packages\web-app\public\wasm"

# ── 版本号校验（x.y.z 或 x.y.z-rcN；git tag 需避免非法字符） ──
if ($Version -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$') {
    throw "版本号格式非法（期望 x.y.z 或 x.y.z-rc1）：$Version"
}
$TagName    = "core-v$Version"
$Staging    = Join-Path $ArtifactDir "_staging_$Version"
$WasmZip    = Join-Path $ArtifactDir "loy-core-wasm-$Version.zip"
$AndroidZip = Join-Path $ArtifactDir "loy-core-android-$Version.zip"

# ── 日志辅助 ──
function Write-Step { param([string]$Msg) Write-Host "[$(Get-Date -Format 'HH:mm:ss')] $Msg" -ForegroundColor Cyan }
function Write-Ok   { param([string]$Msg) Write-Host "  ✓ $Msg" -ForegroundColor Green }
function Write-Fail { param([string]$Msg) Write-Host "  ✗ $Msg" -ForegroundColor Red }

# ── 递归生成 SHA-256 清单（相对 staging 根） ──
function New-Sha256Manifest {
    param([string]$Dir, [string]$ManifestPath)
    $lines = @()
    Get-ChildItem $Dir -Recurse -File -ErrorAction Stop | ForEach-Object {
        $rel = $_.FullName.Substring($Dir.Length).TrimStart('\', '/').Replace('\', '/')
        $hash = (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower()
        $lines += "$hash  $rel"
    }
    $lines | Set-Content -Path $ManifestPath -Encoding ascii -ErrorAction Stop
    Write-Ok "SHA-256 清单已生成：$ManifestPath（$($lines.Count) 项）"
}

# ── 校验 staging 内文件与 SHA256SUMS 一致 ──
function Test-Sha256Manifest {
    param([string]$Dir, [string]$ManifestPath)
    foreach ($line in Get-Content $ManifestPath) {
        if ($line -notmatch '^([0-9a-f]{64})\s\s(.+)$') { continue }
        $expected = $Matches[1]
        $file = Join-Path $Dir ($Matches[2].Replace('/', '\'))
        if (-not (Test-Path $file)) { throw "校验失败：清单文件缺失 $($Matches[2])" }
        $actual = (Get-FileHash $file -Algorithm SHA256).Hash.ToLower()
        if ($actual -ne $expected) {
            throw "校验失败：$($Matches[2]) SHA256 不匹配（期望 $expected，实际 $actual）"
        }
    }
    Write-Ok "SHA-256 校验通过（$ManifestPath）"
}

# ── 打 zip（Compress-Archive 输出相对路径基于源目录） ──
function New-Zip {
    param([string]$SourceDir, [string]$ZipPath)
    if (Test-Path $ZipPath) { Remove-Item $ZipPath -Force -ErrorAction Stop }
    Compress-Archive -Path (Join-Path $SourceDir '*') -DestinationPath $ZipPath -CompressionLevel Optimal -ErrorAction Stop
    Write-Ok "产物包：$ZipPath（$([math]::Round((Get-Item $ZipPath).Length / 1KB)) KB）"
}

# ══════════════════════════════════════════════════════
#  Step 0：cargo test 基线（核心计算可脱离平台独立单测，L2-004）
# ══════════════════════════════════════════════════════
if (-not $SkipTests) {
    Write-Step "[0/4] cargo test --workspace（核心计算基线）"
    Push-Location $CoreDir
    try {
        cargo test --workspace 2>&1 | Tee-Object -Variable testOut | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "cargo test 失败，请先修复核心测试（可用 -SkipTests 跳过）" }
    }
    finally { Pop-Location }
    $passCount = ($testOut | Select-String -Pattern 'test result: ok\.').Count
    Write-Ok "cargo test 全量通过（$passCount 个测试套件 ok）"
}
else {
    Write-Step "[0/4] 已跳过 cargo test（-SkipTests）"
}

# ══════════════════════════════════════════════════════
#  Step 1：准备 staging 目录
# ══════════════════════════════════════════════════════
Write-Step "[1/4] 准备产物暂存目录 $Staging"
New-Item -ItemType Directory -Force -Path $ArtifactDir -ErrorAction Stop | Out-Null
if (Test-Path $Staging) { Remove-Item $Staging -Recurse -Force -ErrorAction Stop }
New-Item -ItemType Directory -Force -Path $Staging -ErrorAction Stop | Out-Null
"loy-core $Version" | Set-Content -Path (Join-Path $Staging "VERSION") -Encoding ascii -ErrorAction Stop
Write-Ok "VERSION = loy-core $Version"

# ══════════════════════════════════════════════════════
#  Step 2：WASM 产物（core/wasm → web-app public/wasm 同构产物，独立打包）
# ══════════════════════════════════════════════════════
if ($Artifact -in @("all", "wasm")) {
    Write-Step "[2/4] 构建 WASM 产物（wasm-bindgen web target）"
    if (-not (Test-Path $WasmScript)) { throw "缺少 wasm 构建脚本：$WasmScript" }
    $WasmStaging = Join-Path $Staging "wasm"
    New-Item -ItemType Directory -Force -Path $WasmStaging -ErrorAction Stop | Out-Null
    Push-Location $CoreDir
    try {
        & $WasmScript -OutDir $WasmStaging
        if ($LASTEXITCODE -ne 0) { throw "WASM 构建失败（core/wasm/build.ps1）" }
    }
    finally { Pop-Location }

    # 产物齐全性检查（与 web-app public/wasm 消费同名同构）
    $wasmFiles = @("damage-core.js", "damage-core_bg.wasm", "damage-core.d.ts",
                   "damage-core_bg.wasm.d.ts", "battle-core.js", "battle-core_bg.wasm")
    foreach ($f in $wasmFiles) {
        if (-not (Test-Path (Join-Path $WasmStaging $f))) { throw "WASM 产物缺失：$f" }
    }
    New-Sha256Manifest -Dir $WasmStaging -ManifestPath (Join-Path $WasmStaging "SHA256SUMS")
    New-Zip -SourceDir $WasmStaging -ZipPath $WasmZip
}
else {
    Write-Step "[2/4] 跳过 WASM（-Artifact android）"
}

# ══════════════════════════════════════════════════════
#  Step 3：Android UniFFI 产物（host dll + Kotlin 绑定 + NDK .so）
# ══════════════════════════════════════════════════════
if ($Artifact -in @("all", "android")) {
    Write-Step "[3/4] 构建 Android UniFFI 产物（host dll + 绑定 + NDK .so）"

    $AndroidStaging = Join-Path $Staging "android"
    $JniLibsStaging = Join-Path $AndroidStaging "jniLibs"
    $LibsStaging    = Join-Path $AndroidStaging "libs"
    New-Item -ItemType Directory -Force -Path $JniLibsStaging -ErrorAction Stop | Out-Null
    New-Item -ItemType Directory -Force -Path $LibsStaging -ErrorAction Stop | Out-Null

    # 3.1 host 构建（供 uniffi-bindgen 读取导出符号，与 JVM 单测加载的 dll 同源）
    Write-Step "  3.1 cargo build（host release，--features android）"
    Push-Location $CoreDir
    try {
        cargo build --release --features android -p loy-showdown-ffi 2>&1 | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "FFI host 构建失败" }
    }
    finally { Pop-Location }

    $HostDll = Join-Path $CoreDir "target\release\loy_showdown_ffi.dll"
    if (-not (Test-Path $HostDll)) { $HostDll = Join-Path $CoreDir "target\release\libloy_showdown_ffi.dll" }
    if (-not (Test-Path $HostDll)) { throw "host 编译产物未找到（target/release/loy_showdown_ffi.dll）" }
    Copy-Item $HostDll (Join-Path $LibsStaging "loy_showdown_ffi.dll") -Force -ErrorAction Stop
    Write-Ok "host dll：$($HostDll) → libs/loy_showdown_ffi.dll"

    # 3.2 生成 Kotlin 绑定（uniffi-bindgen --library）
    Write-Step "  3.2 uniffi-bindgen generate（kotlin）"
    Push-Location $FfiDir
    try {
        uniffi-bindgen generate --library $HostDll --language kotlin --out-dir $LibsStaging 2>&1 | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "UniFFI 绑定生成失败" }
    }
    finally { Pop-Location }
    $BindKt = Join-Path $LibsStaging "uniffi\loy_showdown_ffi\loy_showdown_ffi.kt"
    if (-not (Test-Path $BindKt)) { throw "绑定产物未生成：$BindKt" }
    Write-Ok "Kotlin 绑定：$BindKt（$([math]::Round((Get-Item $BindKt).Length / 1KB)) KB）"

    # 3.3 NDK 交叉编译（arm64-v8a / armeabi-v7a，与 app build.gradle.kts abiFilters 对齐）
    $abiTargets = @{
        "arm64-v8a"   = "aarch64-linux-android"
        "armeabi-v7a" = "armv7-linux-androideabi"
    }
    Push-Location $CoreDir
    try {
        foreach ($abi in $abiTargets.Keys) {
            $target = $abiTargets[$abi]
            Write-Step "  3.3 cargo ndk --target $target --platform 26"
            cargo ndk --target $target --platform 26 -- build --release --features android -p loy-showdown-ffi 2>&1 | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "NDK 构建失败：$abi" }

            $soSrc = Join-Path $CoreDir "target\$target\release\libloy_showdown_ffi.so"
            if (-not (Test-Path $soSrc)) { throw ".so 未生成：$soSrc" }
            $soDstDir = Join-Path $JniLibsStaging $abi
            New-Item -ItemType Directory -Force -Path $soDstDir -ErrorAction Stop | Out-Null
            Copy-Item $soSrc (Join-Path $soDstDir "libloy_showdown_ffi.so") -Force -ErrorAction Stop
            Write-Ok "$abi：$([math]::Round((Get-Item (Join-Path $soDstDir 'libloy_showdown_ffi.so')).Length / 1KB)) KB"
        }
    }
    finally { Pop-Location }

    # 3.4 打包
    New-Sha256Manifest -Dir $AndroidStaging -ManifestPath (Join-Path $AndroidStaging "SHA256SUMS")
    New-Zip -SourceDir $AndroidStaging -ZipPath $AndroidZip
}
else {
    Write-Step "[3/4] 跳过 Android（-Artifact wasm）"
}

# ══════════════════════════════════════════════════════
#  Step 4：全局校验清单 + 可选 git tag + 清理
# ══════════════════════════════════════════════════════
Write-Step "[4/4] 生成全局校验清单 + 收尾"
$zips = @()
if ($Artifact -in @("all", "wasm"))    { $zips += $WasmZip }
if ($Artifact -in @("all", "android")) { $zips += $AndroidZip }
foreach ($z in $zips) {
    if (Test-Path $z) {
        $hash = (Get-FileHash $z -Algorithm SHA256).Hash.ToLower()
        Write-Ok "$(Split-Path $z -Leaf)  SHA256=$hash"
    }
}
# 全局校验清单：聚合 artifacts 目录下全部产物包（不限于本次构建），供还原脚本 / 人工核对
$globalManifest = Join-Path $ArtifactDir "SHA256SUMS"
if (Test-Path $globalManifest) { Remove-Item $globalManifest -Force -ErrorAction Stop }
Get-ChildItem $ArtifactDir -Filter 'loy-core-*.zip' -File -ErrorAction Stop | Sort-Object Name | ForEach-Object {
    $hash = (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower()
    "$hash  $($_.Name)" | Add-Content -Path $globalManifest -Encoding ascii -ErrorAction Stop
}
if (Test-Path $globalManifest) { Write-Ok "全局校验清单：$globalManifest（聚合全部产物包）" }

if ($CreateTag) {
    Push-Location $Root
    try {
        $existing = git tag -l $TagName
        if ($existing) {
            Write-Fail "git tag $TagName 已存在（跳过创建）：$existing"
        }
        else {
            git tag $TagName
            if ($LASTEXITCODE -ne 0) { throw "git tag 创建失败" }
            Write-Ok "已创建本地 git tag：$TagName（未 push，发版时随版本推送）"
        }
    }
    finally { Pop-Location }
}

# 清理 staging
if (Test-Path $Staging) { Remove-Item $Staging -Recurse -Force -ErrorAction Stop }

Write-Host ""
Write-Host "════════════════════════════════════════════" -ForegroundColor Green
Write-Host "  loy-core $Version 产物构建完成" -ForegroundColor Green
foreach ($z in $zips) { Write-Host "  - $(Split-Path $z -Leaf)" -ForegroundColor Green }
Write-Host ""
Write-Host "  还原到主 App：\tools\restore_core_artifacts.ps1 -Artifact <android|wasm|all> -Version $Version" -ForegroundColor Yellow
Write-Host "════════════════════════════════════════════" -ForegroundColor Green

