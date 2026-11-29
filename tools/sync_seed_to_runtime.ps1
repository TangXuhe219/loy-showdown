﻿<#
.SYNOPSIS
  同步种子库图鉴数据到运行时库（解决"数据库更新不生效"问题）。

.DESCRIPTION
  PowerShell 包装脚本：解析运行时库路径（与 lib/utils/db_path_resolver.dart
  保持一致的解析语义），调用 tools/sync_seed_to_runtime.py 执行表级同步。

  路径解析逻辑（单一真实来源 db_path_resolver.dart 的 PowerShell 等价实现）：
  1. 优先读取 LOY_DATA_DIR 环境变量（多实例联调用，与 Dart 端一致）
  2. 否则回退到 $env:APPDATA\com.loyshowdown\Loy Showdown\loy_showdown.sqlite

  同步策略（详见 sync_seed_to_runtime.py 头部注释）：
  - 覆盖图鉴表：pet_forms / pet_form_manual_overrides / skills / traits /
    pet_form_skills / game_pet_id_maps / game_skill_id_maps / types /
    type_matchups / term_glossaries
  - 保留用户数据表：teams / team_members / pet_builds / battles / battle_turns /
    match_report_queues / app_meta

  本脚本只做「路径解析 + 前置校验 + 调用 Python」，实际同步逻辑全部在
  sync_seed_to_runtime.py 中实现，避免逻辑分叉。

  命名说明：本脚本与 sync_seed_to_runtime.py 配对（种子库 SQLite → 运行时库
  SQLite 的开发期同步）。注意区分 tools/sync_seed_data.ps1——后者是
  「客户端开箱即用改造规范」规划的另一脚本（active_pack → assets/seed_data
  的构建期 JSON 资源同步），与本脚本职责不同，勿混淆。

.PARAMETER DryRun
  仅打印同步计划（每张表将覆盖的行数），不实际写入。

.PARAMETER SeedDb
  种子库路径（默认 .dev_data/loy_showdown.sqlite）。

.PARAMETER RuntimeDb
  运行时库路径（默认按 LOY_DATA_DIR / APPDATA 自动解析）。显式指定时覆盖自动解析。

.PARAMETER NoBackup
  跳过运行时库备份（已在其他地方备份过时使用）。

.EXAMPLE
  .\tools\sync_seed_to_runtime.ps1 -DryRun
  预览同步计划，不写入。

.EXAMPLE
  .\tools\sync_seed_to_runtime.ps1
  正式同步（先备份运行时库，再覆盖图鉴表）。

.EXAMPLE
  .\tools\sync_seed_to_runtime.ps1 -RuntimeDb "C:\temp\loy_client_b\loy_showdown.sqlite"
  同步到指定的运行时库（多实例联调场景）。

.NOTES
  前置条件：
  1. 种子库已迁移到 v40（运行 tools/_migrate_v40_schema.py）
  2. 运行时库已迁移到 v40（启动 App 触发 Drift onUpgrade）
  3. App 已关闭（运行时库未被锁定）

  退出码：0 成功；非 0 失败（透传 Python 脚本退出码）。
#>
param(
    [switch]$DryRun,
    [string]$SeedDb,
    [string]$RuntimeDb,
    [switch]$NoBackup
)

$ErrorActionPreference = 'Stop'

# ── 定位脚本与项目根目录 ──
$ScriptDir   = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Split-Path -Parent $ScriptDir

# ── 解析种子库路径（默认 .dev_data/loy_showdown.sqlite）──
if (-not $SeedDb) {
    $SeedDb = Join-Path $ProjectRoot '.dev_data\loy_showdown.sqlite'
}

# ── 解析运行时库路径（与 db_path_resolver.dart 解析语义一致）──
# 1. 优先 LOY_DATA_DIR 环境变量（多实例联调）
# 2. 否则回退到 APPDATA\com.loyshowdown\Loy Showdown\loy_showdown.sqlite
if (-not $RuntimeDb) {
    $loyDataDir = $env:LOY_DATA_DIR
    if ($loyDataDir) {
        $RuntimeDb = Join-Path $loyDataDir 'loy_showdown.sqlite'
        $pathSource = "LOY_DATA_DIR=$loyDataDir"
    } else {
        if (-not $env:APPDATA) {
            Write-Error '无法解析运行时库路径：APPDATA 环境变量未设置。请设置 LOY_DATA_DIR 或 APPDATA。'
            exit 1
        }
        $RuntimeDb = Join-Path $env:APPDATA 'com.loyshowdown\Loy Showdown\loy_showdown.sqlite'
        $pathSource = 'APPDATA（默认应用数据目录）'
    }
} else {
    $pathSource = '显式指定 -RuntimeDb'
}

# ── 校验种子库存在 ──
if (-not (Test-Path -LiteralPath $SeedDb)) {
    Write-Error "种子库不存在: $SeedDb"
    exit 1
}

# ── 打印任务横幅 ──
Write-Host '============================================================' -ForegroundColor Cyan
Write-Host ' 种子库 -> 运行时库 同步（PowerShell 包装）' -ForegroundColor Cyan
Write-Host '============================================================' -ForegroundColor Cyan
Write-Host "种子库（源）:     $SeedDb"
Write-Host "运行时库（目标）: $RuntimeDb"
Write-Host "路径来源:         $pathSource"
$modeLabel = if ($DryRun) { 'DryRun（预览，不写入）' } else { '正式同步' }
Write-Host "模式:             $modeLabel"
if ($NoBackup) { Write-Host '备份:             跳过（--NoBackup）' }
Write-Host ''

# ── 校验运行时库存在 ──
if (-not (Test-Path -LiteralPath $RuntimeDb)) {
    Write-Warning "运行时库不存在: $RuntimeDb"
    Write-Warning '请先启动 App 一次以创建运行时库并触发 v40 迁移，或用 -RuntimeDb 指定路径。'
    exit 1
}

# ── 检查 App 是否占用运行时库（独占打开探测，失败说明文件被锁定）──
# 同步期间若 App 持有 SQLite 写锁，DELETE/INSERT 会失败或导致半同步状态，
# 故在此前置拦截，给出明确提示而非让 Python 端报 "database is locked"。
try {
    $fs = [System.IO.File]::Open($RuntimeDb, 'Open', 'ReadWrite', 'None')
    $fs.Close()
    $fs.Dispose()
} catch {
    Write-Error "运行时库被占用（App 可能正在运行）: $RuntimeDb`n请关闭 App 后重试。"
    exit 1
}

# ── 定位 Python 可执行文件（优先 python，回退 python3）──
$python = Get-Command python -ErrorAction SilentlyContinue
if (-not $python) {
    $python = Get-Command python3 -ErrorAction SilentlyContinue
}
if (-not $python) {
    Write-Error '未找到 python 可执行文件，请安装 Python 3 并加入 PATH。'
    exit 1
}

# ── 校验同步脚本存在 ──
$pyScript = Join-Path $ScriptDir 'sync_seed_to_runtime.py'
if (-not (Test-Path -LiteralPath $pyScript)) {
    Write-Error "未找到同步脚本: $pyScript"
    exit 1
}

# ── 构造 Python 调用参数 ──
# 显式传 --seed-db / --runtime-db，让 PS1 解析的路径成为唯一来源，
# 避免与 Python 端默认解析重复（Python 端解析仅作无参数时的兜底）。
$pyArgs = @($pyScript, '--seed-db', $SeedDb, '--runtime-db', $RuntimeDb)
if ($DryRun)   { $pyArgs += '--dry-run' }
if ($NoBackup) { $pyArgs += '--no-backup' }

Write-Host "调用: $($python.Source) $($pyArgs -join ' ')" -ForegroundColor DarkGray
Write-Host ''

# ── 调用 Python 同步脚本 ──
& $python.Source @pyArgs
$exitCode = $LASTEXITCODE

if ($exitCode -ne 0) {
    Write-Error "同步失败（Python 退出码 $exitCode）"
    exit $exitCode
}

Write-Host ''
Write-Host '提示：同步完成后启动 App 即可看到更新后的图鉴数据。' -ForegroundColor Green
