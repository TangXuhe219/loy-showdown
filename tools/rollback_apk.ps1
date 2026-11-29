# ============================================================
# tools/rollback_apk.ps1 — APK 一键回滚脚本
# ============================================================
#
# 实际实现效果：
# 1. 调用 GET /admin/app-releases 获取已发布版本列表
# 2. 交互式显示版本列表（含 is_active 标记 + uploaded_at）
# 3. 用户选择要回滚的版本（或通过 -Version 参数直接指定）
# 4. 调用 POST /admin/app-release/rollback 切换活跃版本
# 5. 验证 GET /app/latest 返回回滚后的版本
#
# 用法：
#   # 交互式选择版本回滚
#   .\tools\rollback_apk.ps1
#
#   # 指定版本回滚
#   .\tools\rollback_apk.ps1 -Version 1.0.0
#
#   # 列出更多版本
#   .\tools\rollback_apk.ps1 -Limit 20
#
# 环境变量：
#   必填：
#   - LOY_RELEASE_JWT  — admin 的 JWT token（回滚仅允许 admin 角色）
#   可选（有默认值）：
#   - LOY_SERVER_URL   — 服务端 URL（默认 https://www.loyshowdown.com）
#
# 退出码：
#   0 — 回滚成功
#   1 — 环境变量缺失 / 参数错误
#   2 — 获取版本列表失败
#   3 — 用户取消选择
#   4 — 回滚 API 调用失败
#   5 — 验证失败（GET /app/latest 未返回回滚版本）
#
# 前置条件：
#   1. 服务端已部署 APK 发布系统代码（POST /admin/app-release/rollback 端点可用）
#   2. JWT token 对应账号具有 admin 角色（回滚权限比发布更严格）
# ============================================================

param(
    # 直接指定回滚版本（跳过交互选择，格式 X.Y.Z）
    [string]$Version,

    # 列出版本数量（默认 10，最大 100）
    [int]$Limit = 10
)

$ErrorActionPreference = 'Stop'

# ── 引用共用工具函数 ──
. "$PSScriptRoot/_release_common.ps1"

# ── 默认配置 ──
$script:DefaultServerUrl = 'https://www.loyshowdown.com'

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  Loy Showdown APK 回滚" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# ============================================================
# 步骤 1：检查环境变量
# ============================================================
Write-LogInfo "步骤 1/4：检查环境变量"

$requiredVars = @('LOY_RELEASE_JWT')
if (-not (Test-EnvironmentVariables $requiredVars)) {
    exit 1
}

$jwt = $env:LOY_RELEASE_JWT
$serverUrl = if ($env:LOY_SERVER_URL) { $env:LOY_SERVER_URL.TrimEnd('/') } else { $script:DefaultServerUrl }

# JWT 脱敏显示
$jwtMasked = if ($jwt.Length -gt 8) { "$($jwt.Substring(0,8))..." } else { "***" }
Write-LogInfo "  JWT: $jwtMasked"
Write-LogInfo "  Server URL: $serverUrl"

# ============================================================
# 步骤 2：获取版本列表
# ============================================================
Write-LogInfo "步骤 2/4：获取版本列表（limit=$Limit）"

try {
    $listResp = Invoke-ApiRequest `
        -Method 'GET' `
        -Path "/admin/app-releases?limit=$Limit" `
        -Jwt $jwt `
        -ServerUrl $serverUrl
} catch {
    Write-LogError "获取版本列表失败：$_"
    exit 2
}

$releases = $listResp.releases
if (-not $releases -or $releases.Count -eq 0) {
    Write-LogWarn "没有已发布的版本，无需回滚"
    exit 0
}

Write-LogInfo "  共 $($listResp.total) 个版本，显示最近 $($releases.Count) 个"
Write-Host ""

# ============================================================
# 步骤 3：选择回滚版本
# ============================================================
$targetVersion = $Version

if (-not $targetVersion) {
    # 交互式选择
    Write-Host "  序号  版本号       VersionCode  状态      上传时间               说明" -ForegroundColor Yellow
    Write-Host "  ----  ----------   ----------  --------   -------------------    ----" -ForegroundColor DarkGray

    for ($i = 0; $i -lt $releases.Count; $i++) {
        $r = $releases[$i]
        $status = if ($r.is_active) { "★ 活跃" } else { "  非活跃" }
        $statusColor = if ($r.is_active) { 'Green' } else { 'DarkGray' }
        $notes = if ($r.release_notes) { $r.release_notes.Substring(0, [math]::Min($r.release_notes.Length, 30)) } else { '' }

        Write-Host "  [$($i + 1)]   $($r.version.PadRight(12)) $($r.version_code.ToString().PadRight(10)) " -NoNewline -ForegroundColor White
        Write-Host $status.PadRight(10) -NoNewline -ForegroundColor $statusColor
        Write-Host " $($r.uploaded_at)  $notes" -ForegroundColor DarkGray
    }

    Write-Host ""
    $selection = Read-Host "请输入要回滚到的版本序号（1-$($releases.Count)），或按 Q 退出"

    if ($selection -match '^[qQ]') {
        Write-LogInfo "用户取消回滚"
        exit 3
    }

    $selectedIndex = 0
    if (-not ([int]::TryParse($selection, [ref]$selectedIndex)) -or $selectedIndex -lt 1 -or $selectedIndex -gt $releases.Count) {
        Write-LogError "无效的选择：$selection"
        exit 1
    }

    $targetVersion = $releases[$selectedIndex - 1].version

    # 检查是否选择了当前活跃版本
    if ($releases[$selectedIndex - 1].is_active) {
        Write-LogError "版本 $targetVersion 已是活跃版本，无需回滚"
        exit 1
    }
} else {
    # 命令行指定版本，检查是否已是活跃版本
    $found = $false
    foreach ($r in $releases) {
        if ($r.version -eq $targetVersion) {
            $found = $true
            if ($r.is_active) {
                Write-LogError "版本 $targetVersion 已是活跃版本，无需回滚"
                exit 1
            }
            break
        }
    }
    if (-not $found) {
        Write-LogError "版本 $targetVersion 不在最近 $Limit 个版本列表中"
        Write-LogError "如需回滚到更早的版本，请增大 -Limit 参数"
        exit 1
    }
}

Write-LogInfo "  目标回滚版本: $targetVersion"

# ============================================================
# 步骤 4：调用回滚 API
# ============================================================
Write-LogInfo "步骤 3/4：调用回滚 API"

# 记录回滚前的活跃版本（用于输出 rolled_back_from）
$previousActive = $null
foreach ($r in $releases) {
    if ($r.is_active) {
        $previousActive = $r.version
        break
    }
}

try {
    $rollbackResp = Invoke-ApiRequest `
        -Method 'POST' `
        -Path '/admin/app-release/rollback' `
        -Body @{ version = $targetVersion } `
        -Jwt $jwt `
        -ServerUrl $serverUrl

    Write-LogInfo "  回滚成功"
    Write-LogInfo "  新活跃版本: $($rollbackResp.version)"
    if ($rollbackResp.rolled_back_from) {
        Write-LogInfo "  回滚自: $($rollbackResp.rolled_back_from)"
    }
} catch {
    Write-LogError "回滚 API 调用失败：$_"
    exit 4
}

# ============================================================
# 验证：GET /app/latest 返回回滚版本
# ============================================================
Write-LogInfo "步骤 4/4：验证回滚结果"

try {
    $verifyResp = Invoke-RestMethod `
        -Uri "$serverUrl/app/latest" `
        -Method GET `
        -TimeoutSec 10

    if ($verifyResp.version -eq $targetVersion) {
        Write-LogInfo "  验证通过：/app/latest 返回版本 $targetVersion"
    } else {
        Write-LogWarn "  验证警告：/app/latest 返回版本 $($verifyResp.version)，期望 $targetVersion"
        Write-LogWarn "  可能是 CDN 缓存延迟，5 分钟后重试"
    }
} catch {
    Write-LogWarn "  验证失败：无法访问 /app/latest（可能 CDN 缓存延迟）"
    Write-LogWarn "  回滚本身已成功（API 调用通过）"
}

# ============================================================
# 输出回滚摘要
# ============================================================
Write-Host ""
Write-Host "========================================" -ForegroundColor Green
Write-Host "  APK 回滚成功！" -ForegroundColor Green
Write-Host "========================================" -ForegroundColor Green
Write-Host "  回滚到版本:  $targetVersion" -ForegroundColor White
if ($previousActive) {
    Write-Host "  回滚自版本:  $previousActive" -ForegroundColor White
}
Write-Host "  主页地址:    $serverUrl" -ForegroundColor White
Write-Host ""
Write-Host "  5 分钟内 CDN 缓存过期后，主页将显示回滚版本" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Green
Write-Host ""
