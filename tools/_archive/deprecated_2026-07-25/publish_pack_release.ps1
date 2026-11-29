param(
    [string]$SourceDir,
    [string]$ReleaseDir,
    [string]$RuntimeDir,
    [switch]$NoDeployToServer
)

$repoRoot = Split-Path -Parent $PSScriptRoot
$workspaceRoot = Split-Path -Parent $repoRoot

if (-not $SourceDir) {
    $SourceDir = Join-Path $workspaceRoot 'loy_pack_workspace\active_pack'
}
if (-not $ReleaseDir) {
    $ReleaseDir = Join-Path $workspaceRoot 'loy_pack_workspace\releases'
}
if (-not $RuntimeDir) {
    if ($env:ROCO_PACK_RUNTIME_DIR) {
        $RuntimeDir = $env:ROCO_PACK_RUNTIME_DIR
    } else {
        $RuntimeDir = Join-Path $workspaceRoot 'loy_pack_workspace\runtime\battle_server'
    }
}

$requiredFiles = @('manifest.json', 'pets.json', 'skills.json', 'type_chart.json')
foreach ($name in $requiredFiles) {
    $path = Join-Path $SourceDir $name
    if (-not (Test-Path $path)) {
        throw "工作目录缺少必需文件: $path"
    }
}

New-Item -ItemType Directory -Force -Path $ReleaseDir | Out-Null
$serverPacksDir = Join-Path $RuntimeDir 'packs'
New-Item -ItemType Directory -Force -Path $serverPacksDir | Out-Null

$manifestPath = Join-Path $SourceDir 'manifest.json'
try {
    $manifest = Get-Content -Path $manifestPath -Encoding UTF8 -Raw | ConvertFrom-Json
} catch {
    throw "manifest.json 解析失败，请确认文件是有效的 UTF-8 JSON: $manifestPath`n$($_.Exception.Message)"
}

$packId = if ($manifest.pack_id) { $manifest.pack_id } else { 'unknown_pack' }
$packVersion = if ($manifest.pack_version) { $manifest.pack_version } else { "v$($manifest.version)" }

if ([string]::IsNullOrWhiteSpace($packId)) {
    throw "manifest.json 缺少 pack_id: $manifestPath"
}
if ([string]::IsNullOrWhiteSpace($packVersion)) {
    throw "manifest.json 缺少 pack_version/version: $manifestPath"
}

$zipName = "${packId}_${packVersion}.zip"
$releaseZip = Join-Path $ReleaseDir $zipName

if (Test-Path $releaseZip) {
    Remove-Item $releaseZip -Force
}

Compress-Archive -Path (Join-Path $SourceDir '*') -DestinationPath $releaseZip

Write-Host "已构建发布包: $releaseZip"

if (-not $NoDeployToServer) {
    $serverZip = Join-Path $serverPacksDir $zipName
    Copy-Item -Path $releaseZip -Destination $serverZip -Force
    Write-Host "已同步到服务端运行目录: $serverZip"
}

Write-Host ""
Write-Host "维护真源目录: $SourceDir"
Write-Host "发布 ZIP 目录: $ReleaseDir"
Write-Host "服务端 packs 目录: $serverPacksDir"
Write-Host ""
Write-Host "建议流程:"
Write-Host "1. 在 loy_pack_editor 中长期维护 $SourceDir"
Write-Host "2. 发布时运行本脚本生成 ZIP"
Write-Host "3. 使用 start_server.ps1 启动服务端，服务端会从 packs 目录自动注册 ZIP"
