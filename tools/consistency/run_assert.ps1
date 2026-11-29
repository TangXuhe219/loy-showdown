# Assertion runner: ensure vite dev alive -> run spec assertions for given pages
# Usage:
#   powershell -ExecutionPolicy Bypass -File tools/consistency/run_assert.ps1 -Pages "skill_detail_page,speed_ranking_page"
param(
  [string]$Pages = ""
)
$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $PSCommandPath   # loy_showdown\tools\consistency
$toolsDir = Split-Path -Parent $scriptDir        # loy_showdown\tools
$root = Split-Path -Parent $toolsDir             # loy_showdown
$webApp = Join-Path $root 'desktop\web\packages\web-app'
$reports = Join-Path $root 'tools\consistency\reports'

# 1. ensure vite alive (port 1421)
$open = (Test-NetConnection -ComputerName localhost -Port 1421 -WarningAction SilentlyContinue).TcpTestSucceeded
if (-not $open) {
  Write-Host '[run-assert] starting vite dev server...'
  Start-Process -FilePath 'cmd.exe' -ArgumentList '/c npm run dev' -WorkingDirectory $webApp -WindowStyle Hidden
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Seconds 1
    if ((Test-NetConnection -ComputerName localhost -Port 1421 -WarningAction SilentlyContinue).TcpTestSucceeded) { break }
  }
}
$open = (Test-NetConnection -ComputerName localhost -Port 1421 -WarningAction SilentlyContinue).TcpTestSucceeded
if (-not $open) { Write-Host '[run-assert] ERROR: vite not ready'; exit 2 }

# 2. run assertions page by page
$pageList = if ($Pages) { $Pages.Split(',') } else { @('pet_detail_page','pet_list_page','type_chart_page','skill_list_page','skill_detail_page','speed_ranking_page','team_list_page','team_edit_page','damage_calculator_page','profile_page','config_hub_page','auth_login_register_page','auth_forgot_password_page','web_web_home_page','pokedex_hub_page','tools_hub_page','data_hub_page','term_glossary_page','term_glossary_detail_page','pet_compare_select_page','pet_compare_page','pet_build_list_page','pet_build_edit_page','pet_build_detail_page','user_profile_page','edit_profile_page','follow_list_page','message_message_center_page','battle_list_page','battle_detail_page','leaderboard_page','transmission_page','ai_battle_ai_battle_matchmaking_page','ai_battle_ai_battle_ready_page','ai_battle_local_ai_battle_page','battle_assistant_page','battle_assistant_scan_page','debug_battle_page') }
$specDir = Join-Path $root 'temp_references\docs\consistency_specs'
$locDir = Join-Path $root 'tools\consistency\locators'
$overallFail = 0
foreach ($p in $pageList) {
  $spec = Join-Path $specDir "$p.spec.json"
  $loc = Join-Path $locDir "$p.web.json"
  $rep = Join-Path $reports "$p.web.json"
  if (-not (Test-Path $spec)) { Write-Host "[run-assert] skip (no spec): $p"; continue }
  if (-not (Test-Path $loc)) { Write-Host "[run-assert] skip (no locator): $p"; continue }
  Write-Host "[run-assert] >>> $p"
  node "$scriptDir\spec_check.mjs" --spec $spec --locators $loc --url http://localhost:1421 --report $rep *> "$scriptDir\run.log"
  $code = $LASTEXITCODE
  Write-Host "[run-assert]     $p exit=$code"
  if ($code -ne 0) { $overallFail = 1 }
}
Remove-Item "$scriptDir\run.log" -ErrorAction SilentlyContinue
Remove-Item "$scriptDir\run2.log" -ErrorAction SilentlyContinue
Write-Host "[run-assert] done (overallFail=$overallFail)"
exit $overallFail
