# Loy Showdown Web 构建脚本
# 用法: .\tools\build_web.ps1

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent (Split-Path -Parent $PSCommandPath)
Set-Location $projectRoot

# 生成 BUILD_ID
$sha = git rev-parse --short HEAD
$date = Get-Date -Format 'yyyyMMdd'
$buildId = "$sha-$date"
Write-Host "BUILD_ID: $buildId"

# 设置环境变量
$env:APP_BUILD_ID = $buildId

# 1. 构建 Web
Write-Host "=== Step 1: flutter build web ==="
flutter build web --release --base-href /app/ --dart-define=APP_BUILD_ID=$buildId -O0
if ($LASTEXITCODE -ne 0) {
    Write-Host "WARN: flutter build web exited with code $LASTEXITCODE, checking output..."
}

# 2. 修复 bootstrap（移除空 build entry）
Write-Host "=== Step 2: fix bootstrap ==="
python tools/fix_bootstrap.py

# 3. 注入版本号
Write-Host "=== Step 3: inject build ID ==="
python tools/inject_web_build_id.py

# 4. 上传 CDN
Write-Host "=== Step 4: upload to CDN ==="
python deploy/upload_web_to_r2.py --incremental

Write-Host "=== DONE ==="