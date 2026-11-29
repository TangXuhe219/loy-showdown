# ============================================================
# Loy Showdown — Windows 构建脚本（PowerShell）
# ============================================================
#
# 创建日期：2026-07-25（阶段 1.3）
# 实际实现效果：
# - 执行 flutter build windows --release 生成 build\windows\x64\runner\Release\
# - 调用 ISCC.exe 编译 .iss 生成 dist\loy_showdown_<version>_windows.exe 安装包
# - 计算安装包 SHA256 + 文件大小，输出到 dist\windows_release_metadata.json
# - 该 JSON 供 GitHub Actions 调用 POST /admin/app-release 注册版本时使用
#
# 使用方式：
#   .\tools\build_windows.ps1                              # 使用 pubspec.yaml 版本
#   .\tools\build_windows.ps1 -Version 1.0.3               # 指定版本号
#   .\tools\build_windows.ps1 -Version 1.0.3 -VersionCode 4  # 指定版本号 + 版本码
#
# 前置依赖：
# - Flutter SDK（在 PATH 中）
# - Inno Setup 6+（默认安装到 C:\Program Files (x86)\Inno Setup 6\ISCC.exe）
#
# 与 SelfUpdateService 的协同：
# - 客户端通过 POST /check-update 获取 .exe 的 URL + SHA256
# - SelfUpdateService 下载 + SHA256 校验 + Process.start 启动静默安装
# - Inno Setup 通过 /CLOSEAPPLICATIONS 关闭本应用，替换文件后重启
#
# 输出文件：
# - dist\loy_showdown_<version>_windows.exe   安装包
# - dist\windows_release_metadata.json        元数据 JSON（供服务端注册使用）
# ============================================================

param(
    [string]$Version = "",
    [int]$VersionCode = 0,
    [string]$IssPath = "windows\inno_setup\loy_showdown.iss",
    [string]$OutputDir = "dist",
    # ISCC.exe 路径：默认值兼容 Inno Setup 6 标准安装路径
    [string]$IsccPath = "C:\Program Files (x86)\Inno Setup 6\ISCC.exe"
)

$ErrorActionPreference = "Stop"

# ============================================================
# 1. 解析版本号（命令行参数优先，否则从 pubspec.yaml 读取）
# ============================================================
if ([string]::IsNullOrEmpty($Version)) {
    $pubspecContent = Get-Content "pubspec.yaml" -Raw
    # 匹配 version: 1.0.2 或 version: 1.0.2+3 中的 version 部分
    if ($pubspecContent -match "(?m)^version:\s*([0-9]+\.[0-9]+\.[0-9]+)") {
        $Version = $Matches[1]
        Write-Host "[build_windows] 从 pubspec.yaml 读取版本号: $Version" -ForegroundColor Cyan
    } else {
        Write-Error "[build_windows] 无法从 pubspec.yaml 解析版本号，请通过 -Version 参数指定"
        exit 1
    }
}

# 版本码：默认从 pubspec.yaml build_number 读取，否则用 1
if ($VersionCode -eq 0) {
    $pubspecContent = Get-Content "pubspec.yaml" -Raw
    if ($pubspecContent -match "(?m)^version:\s*[0-9]+\.[0-9]+\.[0-9]+\+(\d+)") {
        $VersionCode = [int]$Matches[1]
        Write-Host "[build_windows] 从 pubspec.yaml 读取 build_number: $VersionCode" -ForegroundColor Cyan
    } else {
        $VersionCode = 1
        Write-Host "[build_windows] pubspec.yaml 无 build_number，默认 VersionCode=1" -ForegroundColor Yellow
    }
}

Write-Host "[build_windows] === 开始构建 Loy Showdown Windows $Version (code=$VersionCode) ===" -ForegroundColor Green

# ============================================================
# 2. 检查 Inno Setup 安装
# ============================================================
if (-not (Test-Path $IsccPath)) {
    # 尝试 PATH 中查找
    $isccInPath = Get-Command "ISCC.exe" -ErrorAction SilentlyContinue
    if ($isccInPath) {
        $IsccPath = $isccInPath.Source
    } else {
        Write-Error @"
[build_windows] 未找到 Inno Setup，请安装 Inno Setup 6+：
  下载地址: https://jrsoftware.org/isdl.php
  默认安装路径: $IsccPath
  或通过 -IsccPath 参数指定 ISCC.exe 路径
"@
        exit 1
    }
}
Write-Host "[build_windows] ISCC.exe 路径: $IsccPath" -ForegroundColor Cyan

# ============================================================
# 3. flutter build windows --release
# ============================================================
Write-Host "[build_windows] === 步骤 1/3: flutter build windows --release ===" -ForegroundColor Green
# 清理无用资源文件（_bak.webp 等），避免打包进安装包
python tools/clean_unused_assets.py
& flutter build windows --release
if ($LASTEXITCODE -ne 0) {
    Write-Error "[build_windows] flutter build windows 失败 (exitCode=$LASTEXITCODE)"
    exit $LASTEXITCODE
}

$releaseDir = "build\windows\x64\runner\Release"
if (-not (Test-Path $releaseDir)) {
    Write-Error "[build_windows] 构建产物目录不存在: $releaseDir"
    exit 1
}
Write-Host "[build_windows] 构建产物目录: $releaseDir" -ForegroundColor Cyan

# ============================================================
# 4. 调用 ISCC.exe 编译 .iss 生成安装包
# ============================================================
Write-Host "[build_windows] === 步骤 2/3: 调用 Inno Setup 编译 .iss ===" -ForegroundColor Green

if (-not (Test-Path $OutputDir)) {
    New-Item -ItemType Directory -Path $OutputDir | Out-Null
}

# ISCC 命令行参数：
# /DAppVersion=$Version     注入版本号到 .iss 的 #define AppVersion
# /DAppVersionCode=$VersionCode  注入版本码（保留以备未来扩展使用）
# /O$OutputDir              输出目录（覆盖 OutputBaseFilename 路径）
# /Q                        静默编译（仅输出错误，不输出进度）
$isccArgs = @(
    "/DAppVersion=$Version",
    "/DAppVersionCode=$VersionCode",
    "/O$OutputDir",
    "/Q",
    $IssPath
)
Write-Host "[build_windows] ISCC.exe $($isccArgs -join ' ')" -ForegroundColor Cyan

& $IsccPath @isccArgs
if ($LASTEXITCODE -ne 0) {
    Write-Error "[build_windows] Inno Setup 编译失败 (exitCode=$LASTEXITCODE)"
    exit $LASTEXITCODE
}

# ============================================================
# 5. 计算 SHA256 + 文件大小，输出元数据 JSON
# ============================================================
Write-Host "[build_windows] === 步骤 3/3: 计算元数据 + 输出 JSON ===" -ForegroundColor Green

$installerName = "loy_showdown_${Version}_windows.exe"
$installerPath = Join-Path $OutputDir $installerName
if (-not (Test-Path $installerPath)) {
    Write-Error "[build_windows] 安装包未生成: $installerPath"
    exit 1
}

# 计算 SHA256（小写十六进制字符串）
$sha256 = (Get-FileHash $installerPath -Algorithm SHA256).Hash.ToLower()
$fileSize = (Get-Item $installerPath).Length

Write-Host "[build_windows] 安装包: $installerPath" -ForegroundColor Cyan
Write-Host "[build_windows] SHA256: $sha256" -ForegroundColor Cyan
Write-Host "[build_windows] 大小: $fileSize 字节 ($([math]::Round($fileSize / 1MB, 2)) MB)" -ForegroundColor Cyan

# 输出元数据 JSON（供 GitHub Actions 调用 POST /admin/app-release 时使用）
$metadata = [ordered]@{
    platform     = "windows"
    version      = $Version
    versionCode  = $VersionCode
    fileName     = $installerName
    sha256       = $sha256
    size         = $fileSize
    installerUrl = "https://dist.loyshowdown.com/windows/$installerName"
    builtAt      = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
}

$metadataPath = Join-Path $OutputDir "windows_release_metadata.json"
$metadata | ConvertTo-Json -Depth 5 | Out-File -FilePath $metadataPath -Encoding utf8

Write-Host "[build_windows] 元数据 JSON: $metadataPath" -ForegroundColor Cyan
Write-Host "[build_windows] === 构建完成 ===" -ForegroundColor Green
Write-Host ""
Write-Host "下一步："
Write-Host "  1. 上传 $installerPath 到 R2 的 windows/ 目录"
Write-Host "  2. 调用 POST /admin/app-release 注册版本（使用 $metadataPath 中的字段）"
Write-Host "  3. 推送 git tag v$Version 触发 GitHub Actions 自动发布"
