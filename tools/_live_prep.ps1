# Live 一键准备（v2 · 2026-09-21 缓存事故后重写）
# 用途：悬浮助手实机验证前的一键铺场。★ 关键教训（2026-09-21）：
#   直启 exe 时前端来自**编译期内嵌的 dist**（不走 vite dev server）⇒ 只改源码、不重建 dist +
#   不重建 exe，测试端行为与改前完全一致（曾因此误判「改动没落地」多轮）。
#   故正确顺序 = ①pnpm build（前端产物）→ ②cargo build（把 dist 内嵌进 exe）→ ③起 exe → ④流量采集 → ⑤录屏器。
# 用法：powershell -ExecutionPolicy Bypass -File tools\_live_prep.ps1 [-Campaign <dir>] [-Duration 5400]
# 停止：录屏 = campaign 内 stop_gameplay_1.flag；流量采集 = 到期自停（m1_verify_game 自动修尾）。

param(
    [string]$Campaign = "",
    [int]$Duration = 5400,
    [string]$Process = "NRC-Win64-Shipping",
    [switch]$SkipBuild
)
$ErrorActionPreference = "Continue"
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
if (-not $Campaign) { $Campaign = "tools\protocol\state\campaign_$(Get-Date -Format yyyyMMdd_HHmm)_live" }
New-Item -ItemType Directory -Force -Path $Campaign | Out-Null
$fail = 0

Write-Host "== 0) 清理残留 App 实例（exe 占用会让 cargo build 失败）" -ForegroundColor Cyan
Get-Process loy-showdown-desktop -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2

if (-not $SkipBuild) {
    Write-Host "== 1) 构建（前端产物 → 内嵌进 exe；缺此步改动不会生效）" -ForegroundColor Cyan
    Push-Location (Join-Path $repo "desktop\web\packages\desktop-app")
    $fe = & pnpm build 2>&1 | Select-Object -Last 1
    Pop-Location
    Write-Host "  前端: $fe"
    Push-Location (Join-Path $repo "desktop\src-tauri")
    $rs = & cargo build 2>&1 | Select-Object -Last 1
    Pop-Location
    Write-Host "  Rust: $rs"
    if (-not ($rs -match "Finished")) { Write-Host "  [FAIL] cargo build 未成功——中止" -ForegroundColor Red; exit 1 }
} else {
    Write-Host "== 1) 构建已跳过（-SkipBuild）" -ForegroundColor Yellow
}

Write-Host "== 2) 启动 App（悬浮球 + 主窗 + 协议采集）" -ForegroundColor Cyan
Start-Process -FilePath (Join-Path $repo "desktop\src-tauri\target\debug\loy-showdown-desktop.exe")
Start-Sleep -Seconds 12
$app = Get-Process loy-showdown-desktop -ErrorAction SilentlyContinue
if ($app) {
    Write-Host "  [OK] App 进程在跑（pid=$($app.Id)）" -ForegroundColor Green
    # 前端指纹自检：日志出现「助手链版本 V<n>」才说明新前端真正上桌
    $log = Join-Path $env:LOCALAPPDATA "com.loyshowdown.desktop\logs\assistant.log"
    Start-Sleep -Seconds 5
    $fp = Select-String -Path $log -Pattern "助手链版本 V\d+" -ErrorAction SilentlyContinue | Select-Object -Last 1
    if ($fp) { Write-Host "  [OK] 前端指纹：$($fp.Line -replace '.*助手链版本','助手链版本')" -ForegroundColor Green }
    else { Write-Host "  [WARN] 未见前端指纹（可能仍是旧前端——检查 dist 是否重建）" -ForegroundColor Yellow }
} else { Write-Host "  [FAIL] App 未存活——中止" -ForegroundColor Red; $fail = 1 }

Write-Host "== 3) pcap 流量采集（先于游戏登录 ⇒ 自含 0x1002 钥）" -ForegroundColor Cyan
if ($fail -eq 0) {
    $iface = (& python -m tools.protocol --show-default-iface | Select-Object -Last 1).Trim()
    $pcap = Join-Path $Campaign "gameplay_1.pcap"
    Start-Process -WindowStyle Hidden -WorkingDirectory $repo -FilePath "python" `
        -ArgumentList "-m", "tools.protocol", "--capture-raw", "--iface", "`"$iface`"", "--duration", "$Duration", "--out", "`"$pcap`""
    Start-Sleep -Seconds 5
    if ((Test-Path $pcap) -and ((Get-Item $pcap).Length -gt 0)) {
        Write-Host "  [OK] 流量采集在采 → $pcap" -ForegroundColor Green
    } else { Write-Host "  [FAIL] pcap 未落地——检查 Npcap/网卡" -ForegroundColor Red; $fail = 1 }
}

Write-Host "== 4) 录屏自动挂载轮询器（逐次留痕 + 遮挡降级）" -ForegroundColor Cyan
if ($fail -eq 0) {
    Start-Process -WindowStyle Hidden -WorkingDirectory $repo -FilePath "python" `
        -ArgumentList "tools\m1_record_autolaunch.py", "--campaign", "`"$Campaign`"", "--duration", "$Duration"
    Write-Host "  [OK] 轮询器已挂（游戏窗一出现即自动录制）" -ForegroundColor Green
}

Write-Host ""
if ($fail -eq 0) {
    Write-Host "== 就绪。你的操作：" -ForegroundColor Cyan
    Write-Host "  1) 启动游戏客户端并登录（悬浮球应在桌面右下）"
    Write-Host "  2) 点悬浮球 →（大师以上）首发面板顶部「带入队伍」选队 → 带入"
    Write-Host "  3) 进对局：浮窗切「纵向全显」，看⑥对局动态与五窗数据"
    Write-Host "  4) 打完告诉 agent（它写 stop flag + 清点回放）"
} else {
    Write-Host "== 有 FAIL 项，先修复再开打（别浪费一局）" -ForegroundColor Red
    exit 1
}
