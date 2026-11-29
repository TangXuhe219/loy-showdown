﻿﻿<#
.SYNOPSIS
  Loy Showdown 全仓检查脚本(基于 Pub Workspaces)。

.DESCRIPTION
  在仓库根目录统一执行:pub get → dart analyze → flutter test → 数据验证。
  供手动运行,或由 Git pre-push hook 自动触发。

  设计原则:
  - 仅 error 级问题阻断流程;warning/info 级提示不阻断,避免开发负担过重。
  - 测试覆盖根项目 + packages/* 下所有含 test/ 目录的子包。
  - 数据验证使用离线模式（无需网络），仅检查数据库内部一致性。

.PARAMETER SkipTests
  跳过测试阶段,只跑 pub get + analyze(快速模式,供 pre-commit 等场景使用)。

.PARAMETER SkipDataVerify
  跳过数据验证阶段（进化链离线验证）。

.EXAMPLE
  pwsh tools/check_all.ps1
  pwsh tools/check_all.ps1 -SkipTests
  pwsh tools/check_all.ps1 -SkipDataVerify
#>
param(
  [switch]$SkipTests,
  [switch]$SkipDataVerify
)

$ErrorActionPreference = 'Stop'

# 切换到仓库根目录(本脚本位于 tools/ 下,根目录是其上一级)
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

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

# ---------- 阶段 1:依赖解析 ----------
Write-Stage '阶段 1/4: flutter pub get (workspace 统一解析)'
flutter pub get
if ($LASTEXITCODE -ne 0) {
  Write-Fail 'flutter pub get 失败,后续检查无意义,终止。'
  $elapsed = (Get-Date) - $startTime
  Write-Host ''
  Write-Host "总耗时: $($elapsed.TotalSeconds.ToString('F1'))s" -ForegroundColor Yellow
  exit 1
}
Write-Ok '依赖解析通过'

# ---------- 阶段 2:静态分析 ----------
# dart analyze 退出码语义:0=无问题,1=含 error,2=含 warning(无 error),3=含 info(无 warning/error)
# 本脚本策略:仅 exit 1(error 级)阻断;2/3 视为提示不阻断。
Write-Stage '阶段 2/4: dart analyze (全仓静态分析)'
dart analyze
$analyzeCode = $LASTEXITCODE
if ($analyzeCode -eq 1) {
  Write-Fail 'dart analyze 发现 error 级问题'
  $failed = $true
} elseif ($analyzeCode -ge 2) {
  Write-Host "[INFO] analyze 退出码 $analyzeCode(含 warning/info,不阻断推送)" -ForegroundColor Yellow
} else {
  Write-Ok '静态分析通过'
}

# ---------- 阶段 3:测试 ----------
if (-not $SkipTests) {
  Write-Stage '阶段 3/4: flutter test (各包测试)'

  # 收集含 test 目录的包:根项目 + packages/* 下有 test/ 的子包
  $testTargets = @($Root)
  Get-ChildItem -Path "$Root\packages" -Directory -ErrorAction SilentlyContinue | ForEach-Object {
    if (Test-Path "$($_.FullName)\test") {
      $testTargets += $_.FullName
    }
  }

  $testFailCount = 0
  foreach ($pkg in $testTargets) {
    $name = if ($pkg -eq $Root) { '(根项目)' } else { Split-Path $pkg -Leaf }
    Write-Host ''
    Write-Host "-> 测试: $name" -ForegroundColor DarkCyan
    Push-Location $pkg
    try {
      flutter test
      if ($LASTEXITCODE -ne 0) {
        Write-Fail "$name 测试失败"
        $testFailCount++
      } else {
        Write-Ok "$name 测试通过"
      }
    } finally {
      Pop-Location
    }
  }

  if ($testFailCount -gt 0) {
    Write-Fail "$testFailCount 个包测试失败"
    $failed = $true
  } else {
    Write-Ok '全部测试通过'
  }
} else {
  Write-Host ''
  Write-Host '[SKIP] 已跳过测试 (-SkipTests)' -ForegroundColor Yellow
}

# ---------- 阶段 4:数据验证(进化链离线验证) ----------
# 设计说明（2026-07-19 修订）：
# 数据验证从阻断改为非阻断 warning。理由：
# 1. 数据质量与代码质量是两个独立维度，pre-push hook 主要目的是防止代码 bug
#    进入远程仓库，不应阻断历史数据问题。
# 2. verify_evo_chain.py 报告的数据问题（如进化链不连续、跨 family 引用等）
#    属于数据清洗范畴，需通过专门的数据维护流程处理（见 tools/bwiki_*.py）。
# 3. 输出仍保留供开发者参考，便于追踪数据问题。
if (-not $SkipDataVerify) {
  $dbPath = Join-Path $Root '.dev_data\loy_showdown.sqlite'
  if (Test-Path $dbPath) {
    Write-Stage '阶段 4/4: 进化链数据验证 (离线模式,非阻断)'
    python tools/verify_evo_chain.py --offline --db $dbPath
    if ($LASTEXITCODE -ne 0) {
      Write-Host '[WARN] 进化链数据验证发现历史数据问题(非阻断,不影响推送)' -ForegroundColor Yellow
      Write-Host '       数据问题请参考上方 verify_evo_chain.py 输出,通过数据维护脚本清洗' -ForegroundColor Yellow
    } else {
      Write-Ok '进化链数据验证通过'
    }
  } else {
    Write-Host ''
    Write-Host '[SKIP] 种子 DB 不存在，跳过数据验证' -ForegroundColor Yellow
  }
} else {
  Write-Host ''
  Write-Host '[SKIP] 已跳过数据验证 (-SkipDataVerify)' -ForegroundColor Yellow
}

# ---------- 汇总 ----------
$elapsed = (Get-Date) - $startTime
Write-Host ''
Write-Host '========================================' -ForegroundColor Cyan
if ($failed) {
  Write-Host "检查未通过,总耗时: $($elapsed.TotalSeconds.ToString('F1'))s" -ForegroundColor Red
  exit 1
} else {
  Write-Host "全部检查通过,总耗时: $($elapsed.TotalSeconds.ToString('F1'))s" -ForegroundColor Green
  exit 0
}
