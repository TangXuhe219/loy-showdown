# ── Build Full Android App (Rust core + Kotlin APK) ──
#
# 用法:
#   .\scripts\build_android_app.ps1          # Debug APK
#   .\scripts\build_android_app.ps1 -Release # Release APK
#
# 前置条件:
#   1. Android SDK installed (set $env:ANDROID_HOME)
#   2. 先运行 build_android_rust.ps1 构建 Rust 原生库

param(
    [switch]$Release = $false
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$AndroidDir = Join-Path $ProjectRoot "android"

# ── Step 1: Build Rust core for Android ──
Write-Host "=== Step 1: Building Rust core ===" -ForegroundColor Cyan
& (Join-Path $PSScriptRoot "build_android_rust.ps1")
if ($LASTEXITCODE -ne 0) { throw "Rust core build failed" }

# ── Step 2: Build Android APK ──
Write-Host "=== Step 2: Building Android APK ===" -ForegroundColor Cyan

Push-Location $AndroidDir
try {
    if ($Release) {
        ./gradlew assembleRelease
        if ($LASTEXITCODE -ne 0) { throw "Gradle release build failed" }
        Write-Host "  ✓ Release APK: app/build/outputs/apk/release/" -ForegroundColor Green
    } else {
        ./gradlew assembleDebug
        if ($LASTEXITCODE -ne 0) { throw "Gradle debug build failed" }
        Write-Host "  ✓ Debug APK: app/build/outputs/apk/debug/" -ForegroundColor Green
    }
}
finally {
    Pop-Location
}

Write-Host "=== Android build complete ===" -ForegroundColor Cyan