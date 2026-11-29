# run_1_1.ps1 — 1-1 同步双路采集（ffmpeg 录屏 + 提权流量采集）
#
# 用法：在普通终端执行
#   powershell -ExecutionPolicy Bypass -File tools/run_1_1.ps1 -DurationSec 300
#
# 依赖：
#   - ffmpeg（PATH 中）
#   - Python + tools/protocol（提权进程内可用）
#   - 游戏 NRC-Win64-Shipping 已运行
#
# 产物：
#   tools/protocol/state/campaign_<ts>/gameplay_<N>.mp4
#   tools/protocol/state/campaign_<ts>/gameplay_<N>.pcap
#   tools/protocol/state/campaign_<ts>/gameplay_<N>_meta.json

param(
    [int]$DurationSec = 300,
    [int]$GameNum = 1,
    [string]$CampaignDir = ""
)

$ErrorActionPreference = "Stop"

# ── 1. 准备目录 ──
if ($CampaignDir -eq "") {
    $ts = Get-Date -Format "yyyyMMdd_HHmm"
    $CampaignDir = "d:\VScodeWorkspace\loy_showdown\tools\protocol\state\campaign_$ts"
}
New-Item -ItemType Directory -Path $CampaignDir -Force | Out-Null

$prefix = "gameplay_$GameNum"
$mp4Path = Join-Path $CampaignDir "$prefix.mp4"
$pcapPath = Join-Path $CampaignDir "$prefix.pcap"
$ndjsonPath = Join-Path $CampaignDir "$prefix.ndjson"
$metaPath = Join-Path $CampaignDir "${prefix}_meta.json"

Write-Host "=== 1-1 同步双路采集 ===" -ForegroundColor Cyan
Write-Host "Campaign: $CampaignDir"
Write-Host "Duration: ${DurationSec}s | Game #: $GameNum"
Write-Host ""

# ── 2. 记录 t_rec_start ──
$tRecStart = (Get-Date -UFormat %s)
Write-Host "t_rec_start = $tRecStart" -ForegroundColor Yellow

# ── 3. 启动 ffmpeg 录屏（gdigrab 整屏 30fps）──
Write-Host "[1/3] 启动 ffmpeg 录屏..." -ForegroundColor Green
$ffmpegArgs = @("-f", "gdigrab", "-framerate", "30", "-i", "desktop",
                "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
                "-t", "$DurationSec",
                "-y", $mp4Path)
$ffmpegProc = Start-Process -FilePath "ffmpeg" -ArgumentList $ffmpegArgs `
    -PassThru -WindowStyle Minimized
Write-Host "  ffmpeg PID = $($ffmpegProc.Id)"

# ── 4. 等 2 秒让 ffmpeg 初始化 ──
Start-Sleep -Seconds 2
if ($ffmpegProc.HasExited) {
    Write-Host "  ffmpeg 启动失败！" -ForegroundColor Red
    exit 1
}
Write-Host "  ffmpeg 录屏中 → $mp4Path" -ForegroundColor Green

# ── 5. 启动提权流量采集（Start-Process -Verb RunAs）──
Write-Host "[2/3] 启动提权流量采集..." -ForegroundColor Green
$capDuration = $DurationSec + 10  # 比录屏多 10s，确保尾帧完整
$capCmd = "cd 'd:\VScodeWorkspace\loy_showdown'; python -m tools.protocol --capture-raw --duration $capDuration --out '$pcapPath' 2>&1 | Out-File -FilePath '$ndjsonPath' -Encoding utf8"
$capEncoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($capCmd))
$capProc = Start-Process -FilePath "powershell" `
    -ArgumentList "-EncodedCommand", $capEncoded `
    -Verb RunAs -PassThru -WindowStyle Minimized
Write-Host "  流量采集提权进程 PID = $($capProc.Id)"

# ── 6. 记录元信息 ──
$localIp = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -ne "127.0.0.1" } | Select-Object -First 1).IPAddress
$meta = @{
    game_num = $GameNum
    fps = 30
    t_rec_start = $tRecStart
    duration_sec = $DurationSec
    local_ip = $localIp
    key_source = "pending"  # 流量采集成功后由 tools/protocol 填充
    ffmpeg_pid = $ffmpegProc.Id
    capture_pid = $capProc.Id
    mp4 = $mp4Path
    pcap = $pcapPath
    campaign_dir = $CampaignDir
    started_at = (Get-Date -Format "o")
}
$meta | ConvertTo-Json | Out-File -FilePath $metaPath -Encoding utf8
Write-Host "[3/3] 元信息 → $metaPath" -ForegroundColor Green

Write-Host ""
Write-Host "=== 采集进行中 ===" -ForegroundColor Cyan
Write-Host "录屏: ffmpeg PID=$($ffmpegProc.Id) → $mp4Path"
Write-Host "流量采集: PID=$($capProc.Id) → $pcapPath"
Write-Host "时长: ${DurationSec}s"
Write-Host ""
Write-Host "请现在开始打一整局（starter_select → battle → result）" -ForegroundColor Yellow
Write-Host "打完后按 Enter 停止采集..." -ForegroundColor Yellow
Read-Host

# ── 7. 停止 ffmpeg ──
Write-Host "停止 ffmpeg..." -ForegroundColor Green
if (!$ffmpegProc.HasExited) {
    $ffmpegProc.Kill()
    Start-Sleep -Seconds 2
}

# ── 8. 等流量采集结束 ──
Write-Host "等待流量采集进程结束..." -ForegroundColor Green
$capProc.WaitForExit(15000)  # 最多等 15s
if (!$capProc.HasExited) {
    Write-Host "  流量采集进程未退出，强制终止" -ForegroundColor Yellow
    $capProc.Kill()
}

# ── 9. 实物清点 ──
Write-Host ""
Write-Host "=== 产物清点 ===" -ForegroundColor Cyan
$mp4Ok = (Test-Path $mp4Path) -and ((Get-Item $mp4Path).Length -gt 0)
$pcapOk = (Test-Path $pcapPath) -and ((Get-Item $pcapPath).Length -gt 0)
Write-Host "  mp4:  $(if ($mp4Ok) { '✅' } else { '❌' }) $mp4Path ($([math]::Round((Get-Item $mp4Path).Length / 1MB, 1)) MB)"
Write-Host "  pcap: $(if ($pcapOk) { '✅' } else { '❌' }) $pcapPath ($([math]::Round((Get-Item $pcapPath).Length / 1KB, 1)) KB)"

# 更新 meta
$meta.t_rec_stop = (Get-Date -UFormat %s)
$meta.mp4_size_bytes = if ($mp4Ok) { (Get-Item $mp4Path).Length } else { 0 }
$meta.pcap_size_bytes = if ($pcapOk) { (Get-Item $pcapPath).Length } else { 0 }
$meta.stopped_at = (Get-Date -Format "o")
$meta | ConvertTo-Json | Out-File -FilePath $metaPath -Encoding utf8

if ($mp4Ok -and $pcapOk) {
    Write-Host ""
    Write-Host "✅ 第 $GameNum 场采集完成" -ForegroundColor Green
} else {
    Write-Host ""
    Write-Host "⚠️ 产物不完整，请检查日志" -ForegroundColor Yellow
}
