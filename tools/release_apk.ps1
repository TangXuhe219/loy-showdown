# ============================================================
# tools/release_apk.ps1 — APK 一键发布脚本
# ============================================================
#
# 实际实现效果：
# 1. 从 pubspec.yaml 读取版本号（或命令行参数覆盖）
# 2. flutter build apk --release 构建 APK
# 3. 计算 SHA256 + 文件大小
# 4. 上传 APK 到 R2 分发 bucket（不可变文件名 loy_showdown_<version>.apk）
# 5. 调用 POST /admin/app-release 注册版本到服务端
# 6. 验证 GET /app/latest 返回新版本
#
# 用法：
#   # 标准发布（从 pubspec.yaml 读取版本号）
#   .\tools\release_apk.ps1 -Notes "新增XXX功能"
#
#   # 紧急覆盖（手动指定版本号）
#   .\tools\release_apk.ps1 -Version 1.1.1 -VersionCode 111 -Notes "紧急修复"
#
#   # 跳过构建（已有 APK 直接上传）
#   .\tools\release_apk.ps1 -SkipBuild -ApkPath .\build\app\outputs\flutter-apk\app-release.apk
#
#   # 试运行（只构建不上传，验证构建链路）
#   .\tools\release_apk.ps1 -DryRun
#
# 环境变量（在 PowerShell profile 或 .env.local 中配置）：
#   必填：
#   - LOY_RELEASE_JWT           — maintainer/admin 的 JWT token
#   - LOY_R2_DIST_ACCESS_KEY    — R2 分发 bucket Access Key
#   - LOY_R2_DIST_SECRET_KEY    — R2 分发 bucket Secret Key
#   - LOY_R2_DIST_ENDPOINT      — R2 端点 URL
#   可选（有默认值）：
#   - LOY_R2_DIST_BUCKET        — R2 bucket 名（默认 loy-showdown-dist）
#   - LOY_R2_DIST_PUBLIC_BASE_URL — R2 公开访问基址（默认 https://dist.loyshowdown.com）
#   - LOY_SERVER_URL            — 服务端 URL（默认 https://www.loyshowdown.com）
#
# 退出码：
#   0 — 发布成功
#   1 — 参数错误 / 环境变量缺失
#   2 — git 工作区不干净（未提交代码）
#   3 — flutter build 失败
#   4 — R2 上传失败
#   5 — API 注册失败
#   6 — 验证失败（GET /app/latest 未返回新版本）
#   7 — 验证闸未通过（该车未验；授权见 -AllowUnverified，ADR-318）
#
# 前置条件：
#   1. 服务端已部署 APK 发布系统代码（POST /admin/app-release 端点可用）
#   2. Cloudflare R2 分发 bucket 已创建并配置公开访问
#   3. aws CLI 已安装（用于 s3 cp 上传）
#   4. Flutter SDK 已安装（flutter build apk 可用）
# ============================================================

param(
    # 覆盖 pubspec.yaml 的版本号（紧急修复用，格式 X.Y.Z）
    [string]$Version,

    # 覆盖 pubspec.yaml 的 version_code（紧急修复用，正整数）
    [int]$VersionCode,

    # 更新说明（可选，最长 2000 字符）
    [string]$Notes = '',

    # 已有 APK 路径（配合 -SkipBuild 使用）
    [string]$ApkPath,

    # 跳过 flutter build（使用已有 APK 直接上传）
    [switch]$SkipBuild,

    # 试运行：只构建不上传，验证构建链路
    [switch]$DryRun,

    # 跳过 git 工作区干净检查（紧急发布时使用）
    [switch]$SkipGitCheck,

    # 最低数据包版本要求（可选，格式 X.Y.Z）
    [string]$MinDataVersion = '',

    # 灰度发布百分比（可选，0-100，默认 100 全量发布）
    [int]$RolloutPercentage = 100,

    # 授权「未验就发生产通道」（ADR-318）：默认要求该车至少一条 PASS 且无 FAIL；
    # 给理由则放行，并写入 docs/deploy/trains/allow_unverified.jsonl
    [string]$AllowUnverified = ''
)

$ErrorActionPreference = 'Stop'

# ── 引用共用工具函数 ──
. "$PSScriptRoot/_release_common.ps1"

# ── 默认配置（可被环境变量覆盖）──
$script:DefaultBucket = 'loy-showdown-dist'
$script:DefaultPublicBaseUrl = 'https://dist.loyshowdown.com'
$script:DefaultServerUrl = 'https://www.loyshowdown.com'
$script:DefaultApkOutputPath = 'build\app\outputs\flutter-apk\app-release.apk'
$script:ApkR2KeyPrefix = 'apks'  # R2 存储路径前缀（apks/loy_showdown_<version>.apk）

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  Loy Showdown APK 发布" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# ============================================================
# 步骤 1：检查环境变量
# ============================================================
Write-LogInfo "步骤 1/7：检查环境变量"

if ($DryRun) {
    Write-LogWarn "DryRun 模式：跳过 R2 上传和 API 注册，仅验证构建链路"
    # DryRun 模式下不需要 JWT 和 R2 凭证
    $requiredVars = @()
} else {
    $requiredVars = @(
        'LOY_RELEASE_JWT',
        'LOY_R2_DIST_ACCESS_KEY',
        'LOY_R2_DIST_SECRET_KEY',
        'LOY_R2_DIST_ENDPOINT'
    )
}

if (-not (Test-EnvironmentVariables $requiredVars)) {
    exit 1
}

# 读取环境变量（带默认值回退）
$jwt = $env:LOY_RELEASE_JWT
$r2AccessKey = $env:LOY_R2_DIST_ACCESS_KEY
$r2SecretKey = $env:LOY_R2_DIST_SECRET_KEY
$r2Endpoint = $env:LOY_R2_DIST_ENDPOINT
$r2Bucket = if ($env:LOY_R2_DIST_BUCKET) { $env:LOY_R2_DIST_BUCKET } else { $script:DefaultBucket }
$r2PublicBaseUrl = if ($env:LOY_R2_DIST_PUBLIC_BASE_URL) { $env:LOY_R2_DIST_PUBLIC_BASE_URL.TrimEnd('/') } else { $script:DefaultPublicBaseUrl }
$serverUrl = if ($env:LOY_SERVER_URL) { $env:LOY_SERVER_URL.TrimEnd('/') } else { $script:DefaultServerUrl }

if (-not $DryRun) {
    # JWT 脱敏显示（仅前 8 位）
    $jwtMasked = if ($jwt.Length -gt 8) { "$($jwt.Substring(0,8))..." } else { "***" }
    Write-LogInfo "  JWT: $jwtMasked"
    Write-LogInfo "  R2 Bucket: $r2Bucket"
    Write-LogInfo "  R2 Public Base URL: $r2PublicBaseUrl"
    Write-LogInfo "  Server URL: $serverUrl"
}

# ============================================================
# 步骤 2：读取版本号（pubspec.yaml 或命令行参数）
# ============================================================
Write-LogInfo "步骤 2/7：读取版本号"

$pubspecVersion = Read-PubspecVersion
$finalVersion = if ($Version) { $Version } else { $pubspecVersion.Version }
$finalVersionCode = if ($VersionCode -gt 0) { $VersionCode } else { $pubspecVersion.VersionCode }

Write-LogInfo "  版本号: $finalVersion (versionCode: $finalVersionCode)"

# 版本号格式校验
if ($finalVersion -notmatch '^\d+\.\d+\.\d+$') {
    Write-LogError "版本号格式错误：$finalVersion（期望 X.Y.Z）"
    exit 1
}

# ============================================================
# 步骤 3：检查 git 工作区（可选，避免发布未提交代码）
# ============================================================
if (-not $SkipGitCheck -and -not $DryRun) {
    Write-LogInfo "步骤 3/7：检查 git 工作区"

    $repoRoot = Split-Path -Parent $PSScriptRoot
    $gitStatus = git -C $repoRoot status --porcelain 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-LogWarn "git status 失败（非 git 仓库？），跳过工作区检查"
    } elseif ($gitStatus) {
        Write-LogError "git 工作区不干净，存在未提交的更改："
        Write-Host $gitStatus -ForegroundColor Yellow
        Write-LogError "请先提交代码，或使用 -SkipGitCheck 跳过此检查"
        exit 2
    } else {
        Write-LogInfo "  git 工作区干净"
    }
} else {
    Write-LogInfo "步骤 3/7：跳过 git 工作区检查"
}

# ============================================================
# 步骤 3.5：清理无用资源文件（_bak.webp 等），避免打包进 APK
# ============================================================
Write-LogInfo "步骤 3.5/7：清理无用资源文件"
python tools/clean_unused_assets.py
if ($LASTEXITCODE -ne 0) {
    Write-LogWarn "清理脚本执行失败（非致命），继续构建"
}

# ============================================================
# 步骤 3.6：同步内置 seed 数据（active_pack → assets/seed_data）
# ============================================================
# 2026-08-07 新增：确保 APK 内置数据包与服务端最新版本一致。
# 修复历史问题：APK 内置数据停留在旧版本（如 2.0.19），新用户安装后
# 立即检测到服务端新版本（如 2.0.23）触发热更；若本地清单缺失还会热更失败。
# 同步失败仅警告不阻断（active_pack 未导出时允许继续，内置数据可被热更覆盖）。
Write-LogInfo "步骤 3.6/7：同步内置 seed 数据（active_pack → assets/seed_data）"
& "$PSScriptRoot\sync_seed_data.ps1"
if ($LASTEXITCODE -ne 0) {
    Write-LogWarn "seed 数据同步失败（退出码 $LASTEXITCODE）——APK 将使用旧内置数据。"
    Write-LogWarn "请确认已运行 export_db_to_packet_v37.py 导出最新数据包到 loy_pack_workspace/active_pack/"
    Write-LogWarn "继续构建（内置数据可被热更覆盖，不阻断发版）"
}

# ============================================================
# 步骤 4：构建 APK（除非 -SkipBuild）
# ============================================================
$finalApkPath = ''

if ($SkipBuild) {
    Write-LogInfo "步骤 4/7：跳过构建（-SkipBuild）"
    if (-not $ApkPath) {
        Write-LogError "-SkipBuild 需要配合 -ApkPath 指定已有 APK 路径"
        exit 1
    }
    if (-not (Test-Path $ApkPath)) {
        Write-LogError "APK 文件不存在：$ApkPath"
        exit 1
    }
    $finalApkPath = $ApkPath
    Write-LogInfo "  使用已有 APK：$finalApkPath"
} else {
    Write-LogInfo "步骤 4/7：构建 APK（flutter build apk --release）"

    $repoRoot = Split-Path -Parent $PSScriptRoot
    Push-Location $repoRoot
    try {
        # 捕获 flutter build 输出，同时实时显示
        # flutter build outputs progress to stderr (by design).
        # PowerShell 5.1 with ErrorActionPreference=Stop treats stderr as fatal.
        # Temporarily switch to Continue to avoid interruption.
        $prevEAP = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $buildOutput = & flutter build apk --release 2>&1
        } finally {
            $ErrorActionPreference = $prevEAP
        }
        $buildExitCode = $LASTEXITCODE

        if ($buildExitCode -ne 0) {
            Write-LogError "flutter build apk 失败（退出码 $buildExitCode）"
            Write-Host $buildOutput -ForegroundColor Red
            exit 3
        }

        $finalApkPath = Join-Path $repoRoot $script:DefaultApkOutputPath
        if (-not (Test-Path $finalApkPath)) {
            Write-LogError "构建完成但 APK 文件未找到：$finalApkPath"
            exit 3
        }

        Write-LogInfo "  APK 构建成功：$finalApkPath"
    } finally {
        Pop-Location
    }
}

# ============================================================
# 步骤 5：计算 SHA256 + 文件大小
# ============================================================
Write-LogInfo "步骤 5/7：计算文件指纹"

$apkSha256 = Get-FileSha256 -FilePath $finalApkPath
$apkSize = Get-FileSize -FilePath $finalApkPath
$apkSizeMB = [math]::Round($apkSize / 1MB, 2)

Write-LogInfo "  SHA256: $apkSha256"
Write-LogInfo "  大小: $apkSize 字节 ($apkSizeMB MB)"

# DryRun 模式到此为止
if ($DryRun) {
    Write-Host ""
    Write-Host "========================================" -ForegroundColor Green
    Write-Host "  DryRun 完成（未上传、未注册）" -ForegroundColor Green
    Write-Host "========================================" -ForegroundColor Green
    Write-Host "  版本号:    $finalVersion" -ForegroundColor White
    Write-Host "  VersionCode: $finalVersionCode" -ForegroundColor White
    Write-Host "  APK 路径:  $finalApkPath" -ForegroundColor White
    Write-Host "  SHA256:    $apkSha256" -ForegroundColor White
    Write-Host "  大小:      $apkSizeMB MB" -ForegroundColor White
    Write-Host ""
    exit 0
}

# ============================================================
# 步骤 5.5：验证闸（ADR-318）——发生产通道前确认这车验过
# ============================================================
Write-LogInfo "步骤 5.5：验证闸（未验车默认拦下）"
$gateArgs = @(
    "tools/release/publish_gate.py",
    "--platform", "android",
    "--version", $finalVersion,
    "--artifact", $finalApkPath,
    "--by", "release_apk.ps1"
)
if ($AllowUnverified) { $gateArgs += @("--allow-unverified", $AllowUnverified) }
& python @gateArgs
if ($LASTEXITCODE -ne 0) {
    Write-LogError "验证闸未通过：未验的车不得进生产通道（见上方输出）。"
    Write-LogError "确认要发就带：-AllowUnverified '为什么允许未验就发（写清风险与回滚）'"
    exit 7
}

# ============================================================
# 步骤 6：上传 APK 到 R2
# ============================================================
Write-LogInfo "步骤 6/7：上传 APK 到 R2"

# R2 存储路径：apks/loy_showdown_<version>.apk（不可变命名，永不覆盖）
$r2Key = "$($script:ApkR2KeyPrefix)/loy_showdown_$finalVersion.apk"

# APK 公开下载 URL（R2 自定义域名 + 路径）
$apkUrl = "$r2PublicBaseUrl/$r2Key"

Write-LogInfo "  R2 路径: s3://$r2Bucket/$r2Key"
Write-LogInfo "  公开 URL: $apkUrl"

try {
    Upload-ToR2 `
        -FilePath $finalApkPath `
        -R2Key $r2Key `
        -AccessKey $r2AccessKey `
        -SecretKey $r2SecretKey `
        -Endpoint $r2Endpoint `
        -Bucket $r2Bucket
} catch {
    Write-LogError "R2 上传失败：$_"
    Write-LogError "APK 未上传，未调用 API 注册（避免 DB 有记录但 R2 无文件）"
    exit 4
}

# ============================================================
# 步骤 7：调用 POST /admin/app-release 注册版本
# ============================================================
Write-LogInfo "步骤 7/7：注册版本到服务端"

$releaseBody = @{
    version            = $finalVersion
    version_code       = $finalVersionCode
    apk_url            = $apkUrl
    apk_sha256         = $apkSha256
    apk_size           = $apkSize
    min_data_version   = $MinDataVersion
    rollout_percentage = $RolloutPercentage
    release_notes      = $Notes
}

try {
    $registerResp = Invoke-ApiRequest `
        -Method 'POST' `
        -Path '/admin/app-release' `
        -Body $releaseBody `
        -Jwt $jwt `
        -ServerUrl $serverUrl

    Write-LogInfo "  注册成功"
    Write-LogInfo "  版本: $($registerResp.version)"
    Write-LogInfo "  VersionCode: $($registerResp.version_code)"
    Write-LogInfo "  is_active: $($registerResp.is_active)"
} catch {
    Write-LogError "API 注册失败：$_"
    Write-LogError "APK 已上传到 R2 但注册失败。请手动重试或清理 R2 文件："
    Write-LogError "  aws s3 rm s3://$r2Bucket/$r2Key --endpoint-url $r2Endpoint"
    exit 5
}

# ============================================================
# 验证：GET /app/latest 返回新版本
# ============================================================
Write-LogInfo "验证：GET /app/latest"

try {
    $verifyResp = Invoke-RestMethod `
        -Uri "$serverUrl/app/latest" `
        -Method GET `
        -TimeoutSec 10

    if ($verifyResp.version -eq $finalVersion) {
        Write-LogInfo "  验证通过：/app/latest 返回版本 $finalVersion"
    } else {
        Write-LogWarn "  验证警告：/app/latest 返回版本 $($verifyResp.version)，期望 $finalVersion"
        Write-LogWarn "  可能是 CDN 缓存延迟，5 分钟后重试"
    }
} catch {
    Write-LogWarn "  验证失败：无法访问 /app/latest（可能 CDN 缓存延迟）"
    Write-LogWarn "  发布本身已成功（R2 上传 + API 注册均通过）"
}

# ============================================================
# 输出发布摘要
# ============================================================
Write-Host ""
Write-Host "========================================" -ForegroundColor Green
Write-Host "  APK 发布成功！" -ForegroundColor Green
Write-Host "========================================" -ForegroundColor Green
Write-Host "  版本号:      $finalVersion (versionCode: $finalVersionCode)" -ForegroundColor White
Write-Host "  APK 大小:    $apkSizeMB MB" -ForegroundColor White
Write-Host "  SHA256:      $apkSha256" -ForegroundColor White
Write-Host "  R2 URL:      $apkUrl" -ForegroundColor White
Write-Host "  主页下载:    $serverUrl" -ForegroundColor White
Write-Host "  更新说明:    $Notes" -ForegroundColor White
if ($MinDataVersion) {
    Write-Host "  最低数据版本: $MinDataVersion" -ForegroundColor White
}
if ($RolloutPercentage -lt 100) {
    Write-Host "  灰度比例:    $RolloutPercentage%" -ForegroundColor Yellow
}
Write-Host ""
Write-Host "  用户访问 $serverUrl 即可看到下载按钮" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Green
Write-Host ""
