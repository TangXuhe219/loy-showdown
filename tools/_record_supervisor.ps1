# _record_supervisor.ps1 - Resilient screen recorder: auto-restarts ffmpeg when a take dies.
#
# WHY (2026-09-15, root-caused across gameplay_3):
#   Any UAC elevation prompt switches Windows to the SECURE DESKTOP. While it is up, a
#   non-elevated process cannot read the desktop, so gdigrab fails with
#   "Failed to capture image (error 5)" (error 5 = ERROR_ACCESS_DENIED) ->
#   "Error during demuxing: I/O error", and ffmpeg EXITS. A single long take therefore
#   dies permanently on any transient elevation (our own capture launch, a game-client
#   restart, a driver prompt, ...).
#   This supervisor splits the take into parts and restarts ffmpeg after each death, so a
#   transient elevation costs a few seconds instead of the whole recording.
#
# STOP: create <campaign>\stop_<tag>.flag. ffmpeg is then closed gracefully via
#   CloseMainWindow (WM_CLOSE -> signal 15) so the mp4 keeps its moov atom, and the
#   supervisor exits. Never kill ffmpeg: a hard kill leaves an unplayable mp4.

param(
    [int]$GameNum = 4,
    [int]$Duration = 840,
    # Campaign directory (archival folder, appendix A.1 step 4). Default kept = the
    # 2026-09-14 campaign so any old command line still works unchanged; a new campaign
    # must pass its own folder, otherwise parts / manifest / logs of two campaigns mix.
    [string]$CampaignDir = "d:\VScodeWorkspace\loy_showdown\tools\protocol\state\campaign_20260914_2346",
    # 只录游戏客户区（"x,y,w,h"，物理像素）——显著降低编码负载与体积，且录出来的就是客户区本身。
    # 不给则录整屏（老行为）。矩形取开火自检的探针真值（tools/win_probe.py --json 的 window_rect_arg）。
    [string]$CropRect = "",
    # 同 tag 产物已存在时的逃生口（默认停手，见下方「防混档」段）。
    [switch]$Force
)

$campaignDir = $CampaignDir
$tag = "gameplay_$GameNum"
$manifest = Join-Path $campaignDir "${tag}_parts.ndjson"
$svlog = Join-Path $campaignDir "${tag}_supervisor.log"
$stopFlag = Join-Path $campaignDir "stop_$tag.flag"

# 防混档（2026-09-20 新增）：同 tag 已有**录制产物** ⇒ 停手。
# 历史事故：默认 CampaignDir 停留在 2026-09-14 campaign，两次采集的 parts / manifest
# 落进同一目录（manifest 还是 -Append），产物无法分场 —— 事后只能靠人力辨认（L1-019 禁静默）。
# 判据**只覆盖录制产物**（分片 mp4 / 分段 manifest）：
# 同 tag 的 .pcap / _capture.log / _preflight.json / _winprobe.json 由开火流程合法产生，
# 若一并计入会造成「自己拒绝自己」（2026-09-20 端到端实测踩到，录屏整场静默为空）；
# 本 tag 的 supervisor.log 也**不计入**——「只有日志没有分片」= 上次尝试失败，应当允许重试。
if (Test-Path $campaignDir) {
    $existing = @(
        Get-ChildItem -Path $campaignDir -Filter "${tag}_part*.mp4" -File -ErrorAction SilentlyContinue
        Get-ChildItem -Path $campaignDir -Filter "${tag}_parts.ndjson" -File -ErrorAction SilentlyContinue
    )
    if ($existing.Count -gt 0 -and -not $Force) {
        $names = ($existing | Select-Object -First 4 | ForEach-Object { $_.Name }) -join ', '
        Write-Error "防混档：$campaignDir 已存在 $($existing.Count) 个 ${tag}* 产物（$names ...）。换 -CampaignDir，或确认要覆盖时显式加 -Force"
        exit 4
    }
}

# Start from a clean slate: a stale flag from the previous game must not stop us instantly.
Remove-Item $stopFlag -Force -ErrorAction SilentlyContinue

function Log([string]$m) {
    "$((Get-Date -Format 'HH:mm:ss'))  $m" | Out-File $svlog -Encoding utf8 -Append
}

# 区域录制（2026-09-20 新增）：`-offset_x/-offset_y/-video_size` 让 gdigrab 只抓游戏客户区。
# 动机（D-02 内存/掉帧债 + 几何收敛）：整屏 3840x2160 的编码像素是客户区的 3.4 倍，内存超配的机器上
# 代价明显；按客户区录制后 mp4 本身就是客户区 ⇒ 离线链无需再裁窗口（B3 传 --window-rect 0,0,w,h）。
$cropArgs = @()
$cropNote = "整屏"
if ($CropRect -match '^(\d+),(\d+),(\d+),(\d+)$') {
    $cropArgs = @("-offset_x", $Matches[1], "-offset_y", $Matches[2], "-video_size", ($Matches[3] + "x" + $Matches[4]))
    $cropNote = "客户区 " + $Matches[3] + "x" + $Matches[4] + " @" + $Matches[1] + "," + $Matches[2]
} elseif ($CropRect) { Write-Host "CropRect 格式非法（应为 x,y,w,h），忽略：$CropRect" -ForegroundColor Yellow }

$t0 = (Get-Date)
$deadline = $t0.AddSeconds($Duration)
$part = 0
$fastFails = 0
$recordedSecs = 0.0

Log "supervisor start (tag=$tag duration=$Duration deadline=$($deadline.ToString('HH:mm:ss')))"

while (-not (Test-Path $stopFlag) -and (Get-Date) -lt $deadline) {
    $remaining = [int][Math]::Ceiling(($deadline - (Get-Date)).TotalSeconds)
    if ($remaining -lt 2) { break }
    $part++
    $out = Join-Path $campaignDir ("{0}_part{1:d3}.mp4" -f $tag, $part)
    $fflog = Join-Path $campaignDir ("{0}_part{1:d3}_ffmpeg.log" -f $tag, $part)
    $tStart = [double](Get-Date -UFormat %s)
    # 真 UTC 自述（2026-09-20 新增）：mp4 默认**不带 creation_time**（实测 2026-09-14~17
    # 全部 campaign 产物零 tag），离线链只能靠 sidecar manifest 的局部 POSIX 秒 + 恒定
    # +28800s 修正（台账 G-6/G-8 登记的近似）。这里把 ffmpeg 自己的 UTC 起录时刻写进容器，
    # 使「同一份 mp4」自证时基；manifest 的高精度 t_start_wall 保留不变（两者互校，非替代）。
    $tStartUtc = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.ffffffZ", [System.Globalization.CultureInfo]::InvariantCulture)
    Log "part ${part}: ffmpeg starting (budget ${remaining}s) -> $(Split-Path $out -Leaf)"

    # -pix_fmt yuv420p is D-02 convergence item (2), adopted 2026-09-15: gdigrab feeds
    # bgr0, libx264 would otherwise default to yuv444p (what gameplay_4..7 produced).
    # 420p keeps the file ~40% smaller, encodes faster (helps the memory-tight D-02
    # environment) and plays in every consumer. From gameplay_8 on the format is uniform.
    $p = Start-Process ffmpeg -ArgumentList (@("-f","gdigrab","-framerate","30") + $cropArgs + @("-i","desktop","-c:v","libx264","-preset","ultrafast","-crf","23","-pix_fmt","yuv420p","-metadata","creation_time=$tStartUtc","-t","$remaining","-y",$out)) -PassThru -WindowStyle Minimized -RedirectStandardError $fflog

    # -RedirectStandardError above is mandatory: without it ffmpeg inherits the parent
    # console and dies as soon as that console goes away.
    $graceful = $false
    while (-not $p.HasExited) {
        Start-Sleep 2
        if ((Test-Path $stopFlag) -or ((Get-Date) -ge $deadline)) {
            $null = $p.CloseMainWindow()
            $graceful = $true
            Start-Sleep 10
            if (-not $p.HasExited) { Start-Sleep 10 }
            break
        }
    }

    $tEnd = [double](Get-Date -UFormat %s)
    $tEndUtc = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.ffffffZ", [System.Globalization.CultureInfo]::InvariantCulture)
    $bytes = 0
    if (Test-Path $out) { $bytes = (Get-Item $out).Length }
    $secs = [Math]::Round($tEnd - $tStart, 2)
    $stillAlive = -not $p.HasExited

    # A part that dies within 5s means the desktop was still unavailable (secure desktop
    # still up). Track consecutive occurrences so we can back off instead of thrashing.
    if ((-not $graceful) -and $secs -lt 5) { $fastFails++ } else { $fastFails = 0 }

    if ($bytes -gt 200000) { $recordedSecs += $secs }

    $rec = [ordered]@{
        part = $part
        file = (Split-Path $out -Leaf)
        t_start_wall = $tStart
        t_end_wall = $tEnd
        t_start_utc = $tStartUtc
        t_end_utc = $tEndUtc
        seconds = $secs
        bytes = $bytes
        graceful_stop = $graceful
        killed_early = ((-not $graceful) -and (-not $stillAlive))
        fast_fail_run = $fastFails
        capture_area = $cropNote
    }
    ($rec | ConvertTo-Json -Compress) | Out-File $manifest -Encoding utf8 -Append
    Log "part ${part}: $secs s, $bytes bytes, graceful=$graceful (see $((Split-Path $fflog -Leaf)) for the error)"

    if ($bytes -lt 200000) {
        # Sub-second junk (ffmpeg died before encoding anything usable). Drop the broken
        # mp4 but keep the ffmpeg log: it is the evidence for the error-5 diagnosis.
        Remove-Item $out -Force -ErrorAction SilentlyContinue
        Log "part ${part}: removed (junk, < 200KB); ffmpeg log kept as evidence"
    }

    if ((Test-Path $stopFlag) -or ((Get-Date) -ge $deadline)) { break }

    if ($fastFails -gt 5) {
        Log "backing off 10s (secure desktop likely still up, $fastFails consecutive fast failures)"
        Start-Sleep 10
    } else {
        Start-Sleep 3
    }
}

$parts = 0
if (Test-Path $manifest) { $parts = (Get-Content $manifest | Where-Object { $_.Trim() -ne "" }).Count }
Log "supervisor end: $parts part(s) attempted, ~$([Math]::Round($recordedSecs,1))s of usable video, stopped_by=$(if (Test-Path $stopFlag) { 'flag' } else { 'deadline' })"
Remove-Item $stopFlag -Force -ErrorAction SilentlyContinue
