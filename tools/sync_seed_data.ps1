<#
.SYNOPSIS
  构建期数据包同步：active_pack → assets/seed_data（薄包装）。

.DESCRIPTION
  本脚本是「客户端开箱即用改造规范」(temp_references/docs/客户端开箱即用改造规范.md §3.2)
  规划的构建前同步工具，职责为：在 `flutter build apk` 之前把
  `loy_pack_workspace/active_pack/` 的最新数据文件复制到 `assets/seed_data/`，
  供打包进 APK 作为内置图鉴数据。

  实际实现（2026-08-07）：核心逻辑在 tools/sync_seed_data.py，本脚本仅做包装
  并保持与规范文档同名的入口。请勿直接修改本脚本的同步逻辑。

  同步内容：
    - 3 个主数据文件（pets.json / skills.json / type_chart.json）从 active_pack 覆盖
    - manifest.json 的 pack_version / build_id 跟随 active_pack
    - 独立图鉴表文件（resonance_magics / types / term_glossaries）保留原样

  用法：
    .\tools\sync_seed_data.ps1            # 执行同步
    .\tools\sync_seed_data.ps1 -Check     # 仅校验差异（不写入）

  调用时机：
    - 开发者手动执行（数据包更新后、构建 APK 前）
    - 发布脚本 release_apk.ps1 自动调用（在 flutter build apk 之前）

.NOTES
  与 tools/sync_seed_to_runtime.ps1 职责不同，勿混淆：
    - sync_seed_data.ps1      → 构建期 JSON 资源同步（active_pack → assets/seed_data），本文件
    - sync_seed_to_runtime.ps1 → 开发期 SQLite 同步（种子库 → 运行时库）
#>
param(
    # 仅校验差异（退出码 0=已同步, 1=需同步），不写入
    [switch]$Check
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$pythonScript = Join-Path $scriptDir 'sync_seed_data.py'

if (-not (Test-Path $pythonScript)) {
    Write-Host "ERROR: 同步脚本不存在: $pythonScript" -ForegroundColor Red
    exit 2
}

$args = @()
if ($Check) {
    $args += '--check'
}

python $pythonScript @args
exit $LASTEXITCODE
