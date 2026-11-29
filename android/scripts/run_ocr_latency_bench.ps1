# run_ocr_latency_bench.ps1 — 子项 A：OCR 时延基线（ADR-034 §八 V0）
#
# 职责：在指定真机上构建/安装测试 APK → 运行 OcrLatencyBenchTest → 取回 JSONL。
# 样本已打包进 androidTest assets（android/app/src/androidTest/assets/bench_samples），
# 此处只负责构建与回读输出（app private files/recog_verify_bench/out/bench.jsonl）。
#
# 用法：
#   .\run_ocr_latency_bench.ps1                      # 用默认/唯一设备
#   .\run_ocr_latency_bench.ps1 -Device 192.168.0.110:42217
#   .\run_ocr_latency_bench.ps1 -NoBuild             # 跳过构建，直接 install+run
#   .\run_ocr_latency_bench.ps1 -LocalOut D:\x\bench.jsonl
#
# ✅ 符合 Git 安全规则（仅本地编码/回读，无破坏性命令）

param(
    [string]$Device = "",
    [switch]$NoBuild,
    [string]$LocalOut = "bench.jsonl"
)
$ErrorActionPreference = "Stop"

$android = $PSScriptRoot | Split-Path -Parent        # .../android
$sdk     = $env:ANDROID_HOME
if (-not $sdk) { $sdk = "D:\dev\Android\Sdk" }
$adb     = Join-Path $sdk "platform-tools\adb.exe"
$gradlew = Join-Path $android "gradlew.bat"

$pkg  = "com.loyshowdown.app"
$runner = "$pkg.test/androidx.test.runner.AndroidJUnitRunner"
$cls  = "$pkg.OcrLatencyBenchTest"
$apkApp  = Join-Path $android "app\build\outputs\apk\debug\app-debug.apk"
$apkTest = Join-Path $android "app\build\outputs\apk\androidTest\debug\app-debug-androidTest.apk"
$devPathOut = "/data/data/$pkg/files/recog_verify_bench/out/bench.jsonl"

Write-Host "== adb: $adb" -ForegroundColor Cyan
if ($Device) { & $adb -s $Device get-state | Out-Null } else { & $adb get-state | Out-Null }

if (-not $NoBuild) {
    Write-Host "[1/4] 构建 app + androidTest ..." -ForegroundColor Cyan
    & $gradlew -p $android :app:assembleDebug :app:assembleDebugAndroidTest
    if ($LASTEXITCODE -ne 0) { throw "gradle build 失败 (exit=$LASTEXITCODE)" }
}

Write-Host "[2/4] 安装 APK ..." -ForegroundColor Cyan
if ($Device) { & $adb -s $Device install -r $apkApp; & $adb -s $Device install -r $apkTest }
else         { & $adb install -r $apkApp; & $adb install -r $apkTest }

Write-Host "[3/4] 运行 instrumentation（OCR 回放，可数秒~数十秒）..." -ForegroundColor Cyan
# 先清掉旧输出，保证取回的是本次结果
if ($Device) { & $adb -s $Device shell "run-as $pkg rm -f $devPathOut" } else { & $adb shell "run-as $pkg rm -f $devPathOut" }
if ($Device) { & $adb -s $Device shell "am instrument -w -e class $cls $runner" } else { & $adb shell "am instrument -w -e class $cls $runner" }

Write-Host "[4/4] 取回 JSONL -> $LocalOut" -ForegroundColor Cyan
$LocalOutAbs = Join-Path (Get-Location) $LocalOut
if ($Device) {
    & $adb -s $Device shell "run-as $pkg cat $devPathOut" | Out-File -Encoding utf8 -FilePath $LocalOutAbs
} else {
    & $adb shell "run-as $pkg cat $devPathOut" | Out-File -Encoding utf8 -FilePath $LocalOutAbs
}
$n = if (Test-Path $LocalOutAbs) { (Get-Content -LiteralPath $LocalOutAbs | Measure-Object -Line).Lines } else { 0 }
Write-Host "== 完成：读取 $n 行 -> $LocalOutAbs" -ForegroundColor Green
