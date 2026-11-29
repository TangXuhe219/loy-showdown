# ============================================================
# Loy Showdown - Release APK Build Script
# ============================================================
# Purpose: Eliminate version mismatch between APK filename and
#          installed version (versionName/versionCode in APK).
# Steps:
#   1. Read target version from pubspec.yaml
#   2. flutter clean
#   3. Clear Gradle build cache (root cause of stale version)
#   4. flutter build apk --release
#   5. Verify versionName/versionCode in output APK via aapt2
# ============================================================

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $ProjectRoot

Write-Host "========================================" -ForegroundColor Cyan
Write-Host " Loy Showdown - Release APK Build" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# -- Step 1: Read target version from pubspec.yaml --
Write-Host "[1/5] Reading version from pubspec.yaml..." -ForegroundColor Yellow
$pubspecContent = Get-Content "pubspec.yaml" -Raw
$versionMatch = [regex]::Match($pubspecContent, '^version:\s*(\S+)', [System.Text.RegularExpressions.RegexOptions]::Multiline)
if (-not $versionMatch.Success) {
    throw "Cannot parse version from pubspec.yaml"
}
$targetVersion = $versionMatch.Groups[1].Value
Write-Host "  Target version: $targetVersion" -ForegroundColor Green

# -- Step 2: flutter clean --
Write-Host "[2/5] flutter clean..." -ForegroundColor Yellow
flutter clean
if ($LASTEXITCODE -ne 0) { throw "flutter clean failed" }
Write-Host "  OK" -ForegroundColor Green

# -- Step 3: Clear Gradle build cache --
Write-Host "[3/5] Clearing Gradle build cache..." -ForegroundColor Yellow
$gradleCacheDir = "$env:USERPROFILE\.gradle\caches\build-cache-1"
if (Test-Path $gradleCacheDir) {
    Remove-Item -Recurse -Force "$gradleCacheDir\*" -ErrorAction SilentlyContinue
    Write-Host "  Gradle build cache cleared" -ForegroundColor Green
} else {
    Write-Host "  No Gradle build cache directory" -ForegroundColor Gray
}

# Also clear project-level Gradle cache
$projectGradleDir = "$ProjectRoot\android\.gradle"
if (Test-Path $projectGradleDir) {
    Remove-Item -Recurse -Force "$projectGradleDir\*" -ErrorAction SilentlyContinue
    Write-Host "  Project-level Gradle cache cleared" -ForegroundColor Green
}

# -- Step 4: Build Release APK --
Write-Host "[4/5] flutter build apk --release..." -ForegroundColor Yellow
Write-Host "  This may take 5-15 minutes" -ForegroundColor Gray
flutter build apk --release --no-tree-shake-icons
if ($LASTEXITCODE -ne 0) { throw "flutter build apk failed" }
Write-Host "  Build complete" -ForegroundColor Green

# -- Step 5: Verify APK version --
Write-Host "[5/5] Verifying APK version..." -ForegroundColor Yellow

$apkPath = Get-ChildItem "$ProjectRoot\build\app\outputs\flutter-apk\*.apk" | Select-Object -First 1 -ExpandProperty FullName
if (-not $apkPath) {
    throw "No APK found in build output"
}
Write-Host "  APK: $apkPath" -ForegroundColor Gray

$aapt2Path = "D:\dev\Android\Sdk\build-tools\34.0.0\aapt2.exe"
if (-not (Test-Path $aapt2Path)) {
    $aapt2Path = Get-ChildItem "$env:ANDROID_HOME\build-tools" -Recurse -Filter "aapt2.exe" | Select-Object -First 1 -ExpandProperty FullName
}

if ($aapt2Path -and (Test-Path $aapt2Path)) {
    $badging = & $aapt2Path dump badging $apkPath
    $versionNameMatch = [regex]::Match($badging, "versionName='([^']+)'")
    $versionCodeMatch = [regex]::Match($badging, "versionCode='([^']+)'")

    if ($versionNameMatch.Success) {
        $actualVersionName = $versionNameMatch.Groups[1].Value
        $actualVersionCode = if ($versionCodeMatch.Success) { $versionCodeMatch.Groups[1].Value } else { "?" }
        Write-Host "  APK version: ${actualVersionName}+${actualVersionCode}" -ForegroundColor Cyan

        $expectedVersionName = $targetVersion.Split('+')[0]
        $expectedVersionCode = $targetVersion.Split('+')[1]

        $nameMatch = ($actualVersionName -eq $expectedVersionName)
        $codeMatch = ($actualVersionCode -eq $expectedVersionCode)

        if ($nameMatch -and $codeMatch) {
            Write-Host "  [PASS] Version verification OK!" -ForegroundColor Green
        } else {
            Write-Host "  [FAIL] Version mismatch!" -ForegroundColor Red
            Write-Host "    Expected: ${expectedVersionName}+${expectedVersionCode}" -ForegroundColor Red
            Write-Host "    Actual:   ${actualVersionName}+${actualVersionCode}" -ForegroundColor Red
            throw "APK version verification failed"
        }
    } else {
        Write-Host "  [WARN] Could not extract version from APK" -ForegroundColor Yellow
    }
} else {
    Write-Host "  [WARN] aapt2 not available, skipping version verification" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host " Build successful!" -ForegroundColor Green
Write-Host " APK: $apkPath" -ForegroundColor White
Write-Host " Version: $targetVersion" -ForegroundColor White
Write-Host "========================================" -ForegroundColor Cyan