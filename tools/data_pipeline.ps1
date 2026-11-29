<#
.SYNOPSIS
  Loy Showdown 数据包维护管线：验证 -> 导出 -> Bump -> 发布。

.DESCRIPTION
  串联 tools/ 下的脚本链，实现数据更新后的自动化流水线：
    1. 验证进化链数据完整性（离线模式，无需网络）
    2. 增量导出 DB 到数据包 JSON（仅重写变化的文件）
    3. 自动 bump 种子 DB 版本号（仅当 DB 被修改时）
    4. （可选）发布数据包 ZIP

  任何阶段失败都会终止管线，确保数据一致性。

.PARAMETER SkipVerify
  跳过进化链验证阶段（适用于已知数据正确时的快速导出）。

.PARAMETER SkipBump
  跳过种子 DB 版本号 bump（适用于仅导出数据包不触发 App 同步）。

.PARAMETER SkipPublish
  跳过发布数据包 ZIP（默认跳过，需要时显式启用）。

.PARAMETER ForceExport
  强制全量导出（忽略增量缓存，重写所有 JSON 文件）。

.PARAMETER DbPath
  种子 DB 路径（默认 .dev_data/loy_showdown.sqlite）。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -NoProfile -File tools/data_pipeline.ps1
  powershell -ExecutionPolicy Bypass -NoProfile -File tools/data_pipeline.ps1 -SkipVerify
  powershell -ExecutionPolicy Bypass -NoProfile -File tools/data_pipeline.ps1 -ForceExport -SkipVerify
  powershell -ExecutionPolicy Bypass -NoProfile -File tools/data_pipeline.ps1 -SkipVerify -SkipBump -ForceExport
#>
param(
  [switch]$SkipVerify,
  [switch]$SkipBump,
  [switch]$SkipSync,
  [switch]$SkipPublish = $true,
  [switch]$ForceExport,
  [string]$DbPath
)

$ErrorActionPreference = 'Stop'

# 切换到仓库根目录
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

if (-not $DbPath) {
  # 实际开发库位于 .dev_data/（仓库根的 loy_showdown.sqlite 为 0 字节空文件）
  $DbPath = Join-Path $Root '.dev_data/loy_showdown.sqlite'
}

$startTime = Get-Date
$failed = $false

function Write-Stage($msg) {
  Write-Host ''
  Write-Host "=== $msg ===" -ForegroundColor Cyan
}

function Write-Ok($msg) {
  Write-Host "[OK] $msg" -ForegroundColor Green
}

function Write-Fail($msg) {
  Write-Host "[FAIL] $msg" -ForegroundColor Red
}

function Write-Info($msg) {
  Write-Host "[INFO] $msg" -ForegroundColor Yellow
}

# ========== 阶段 1: 进化链验证（离线模式）==========
if (-not $SkipVerify) {
  Write-Stage '阶段 1/4: 进化链验证（离线模式）'

  python tools/verify_evo_chain.py --offline --db $DbPath
  if ($LASTEXITCODE -ne 0) {
    Write-Fail '进化链验证未通过，终止管线'
    $failed = $true
  } else {
    Write-Ok '进化链验证通过'
  }
} else {
  Write-Info '已跳过进化链验证 (-SkipVerify)'
}

# ========== 阶段 1.5: counter_type 派生（应对关系；DBT-ENGINE-007）==========
# 说明：Bwiki/nrc 数据源不提供「应对关系」，描述里的应对标记
# （desc_id=1015 应对状态 / 1017 应对防御）需派生成 counter_type 供引擎
# `can_counter` 判定（否则状态类「应对防御」与攻击类「应对状态」永不触发）。
# 幂等：仅更新与派生规则不一致的行；`update_bwiki_data.py` 已把 counter_type
# 归入 B 类（保留 DB 现值），故增量抓取不会覆盖本派生，但仍需每次补新技能。
if (-not $failed) {
  Write-Stage '阶段 1.5/4: counter_type 派生（应对关系）'

  python tools/fix_counter_type.py --db $DbPath
  if ($LASTEXITCODE -ne 0) {
    Write-Fail 'counter_type 派生失败，终止管线'
    $failed = $true
  } else {
    Write-Ok 'counter_type 派生完成'
  }
}

# ========== 阶段 2: 增量导出 DB 到数据包 ==========
if (-not $failed) {
  Write-Stage '阶段 2/4: 增量导出 DB 到数据包'

  $exportArgs = @('tools/export_db_to_packet_v37.py', '--db', $DbPath)
  if ($ForceExport) {
    $exportArgs += '--force'
  }

  python @exportArgs
  if ($LASTEXITCODE -ne 0) {
    Write-Fail '数据包导出失败，终止管线'
    $failed = $true
  } else {
    Write-Ok '数据包导出完成'
  }
}

# ========== 阶段 3: 自动 bump 种子 DB 版本号 ==========
if (-not $failed -and -not $SkipBump) {
  Write-Stage '阶段 3/4: 自动 bump 种子 DB 版本号'

  python tools/bump_seed_version.py --auto --db $DbPath
  if ($LASTEXITCODE -eq 0) {
    Write-Ok '种子 DB 版本号处理完成'
  } elseif ($LASTEXITCODE -eq 2) {
    Write-Fail '种子 DB 不存在，终止管线'
    $failed = $true
  } else {
    Write-Fail 'Bump 版本号失败，终止管线'
    $failed = $true
  }
} elseif (-not $failed -and $SkipBump) {
  Write-Info '已跳过版本号 bump (-SkipBump)'
}

# ========== 阶段 4: 同步数据包到服务器（可选）==========
# 将 active_pack 目录下的 JSON 文件上传到服务端 /admin/data/upload。
# 需要环境变量 LOY_RELEASE_JWT（admin/reviewer 角色的 JWT token）。
# 跳过条件：-SkipSync 参数 或 LOY_RELEASE_JWT 未设置。
if (-not $failed -and -not $SkipSync) {
  $jwt = $env:LOY_RELEASE_JWT
  if ($jwt) {
    Write-Stage '阶段 4/5: 同步数据包到服务器'
    python tools/sync_to_server.py --pack-dir loy_pack_workspace/active_pack --jwt $jwt
    if ($LASTEXITCODE -ne 0) {
      Write-Fail '数据包同步到服务器失败'
      $failed = $true
    } else {
      Write-Ok '数据包同步到服务器完成'
    }
  } else {
    Write-Info '已跳过同步到服务器 (LOY_RELEASE_JWT 未设置，使用 -SkipSync 可显式跳过)'
  }
} elseif (-not $failed -and $SkipSync) {
  Write-Info '已跳过同步到服务器 (-SkipSync)'
}

# ========== 阶段 5: 发布数据包 ZIP（可选）==========
if (-not $failed -and -not $SkipPublish) {
  Write-Stage '阶段 5/5: 发布数据包 ZIP'

  powershell -ExecutionPolicy Bypass -NoProfile -File tools/publish_pack_release.ps1
  if ($LASTEXITCODE -ne 0) {
    Write-Fail '数据包发布失败'
    $failed = $true
  } else {
    Write-Ok '数据包发布完成'
  }
} elseif (-not $failed -and $SkipPublish) {
  Write-Info '已跳过数据包发布 (-SkipPublish，默认行为)'
}

# ========== 汇总 ==========
$elapsed = (Get-Date) - $startTime
Write-Host ''
Write-Host '========================================' -ForegroundColor Cyan
if ($failed) {
  Write-Host ("数据管线未通过，总耗时: " + $elapsed.TotalSeconds.ToString("F1") + "s") -ForegroundColor Red
  exit 1
} else {
  Write-Host ("数据管线完成，总耗时: " + $elapsed.TotalSeconds.ToString("F1") + "s") -ForegroundColor Green
  exit 0
}
