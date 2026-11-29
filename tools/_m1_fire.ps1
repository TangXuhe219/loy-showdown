# _m1_fire.ps1 —— M1 单局开火（顺序锁定：自检 → 提权流量采集 → 录屏托管）
#
# 为什么要有这个脚本（而不是让操作者手敲三条命令）
# ------------------------------------------------
# 1. **顺序是硬约束**：UAC 提权会把桌面切到 secure desktop，非提权进程读不到桌面 ⇒
#    提权流量采集若在录屏**之后**拉起，ffmpeg 会以 error 5 立刻退出（历史事故：整场录屏报废，
#    见 _start_capture2.ps1 头注）。脚本把顺序焊死。
# 2. **流量采集必须「真的在采」**：`--capture-raw` 有 `--duration` 且需显式 `--iface`（不做模糊匹配），
#    漏参数会以 EXIT_USAGE=2 立刻退出，而操作者此时正在打游戏、不会看窗口 —— 脚本轮询
#    pcap 增长（实测缓冲 8KB 即落盘，见 M1 清单「开火前须知」）给出**机器可核验**的确认。
# 3. **一局一档**：campaign 目录 / tag / 时长 / 进程名全部参数化，避免默认值陈旧导致混档。
#
# 用法
# ----
#   powershell -ExecutionPolicy Bypass -File tools/_m1_fire.ps1 -Campaign <campaign目录> -GameNum 1
#       [-Duration 900] [-Process NRC-Win64-Shipping] [-Iface <网卡>] [-Mode capture-raw|live]
#       [-CaptureDuration <秒>] [-SkipPreflight] [-Force]
#
# 打完一局后：
#   1) 停录屏：New-Item -ItemType File <campaign>\stop_gameplay_N.flag -Force
#   2) 等流量采集窗口自行关闭（pcap 收尾）后做实物清点：
#      python tools/m1_verify_game.py --campaign <campaign> --game N
#
# 红线：本地 runner，仅本开发机（R-1/R-2）；产物落 campaign_*（.gitignore 区，零入库）；
#       key 只在内存与 pcap 里，不额外落盘（R-3）。

param(
    [Parameter(Mandatory=$true)][string]$Campaign,
    [int]$GameNum = 1,
    [int]$Duration = 900,
    [string]$Process = "NRC-Win64-Shipping",
    [string]$Iface = "",
    [ValidateSet("capture-raw", "live")][string]$Mode = "capture-raw",
    # 录屏器：ffmpeg = 本仓分段托管（脚本起停，无人值守那套）；manual = 交给手动控制器
    #（tools/_m1_record_ctl.ps1：托盘图标 + F9/F10，用户口径「手动开始/手动结束」）。
    [ValidateSet("ffmpeg", "manual")][string]$Recorder = "manual",
    [int]$CaptureDuration = 0,
    [switch]$SkipPreflight,
    # 显式要求提权流量采集（默认非提权；Npcap 若被设为「仅管理员可抓」时才需要）。
    [switch]$Elevated,
    [switch]$Force
)

$ErrorActionPreference = "Stop"
# 子进程输出编码：python 写 UTF-8，而 PS 5.1 控制台默认按 GBK 解码 ⇒ 中文全糊
# （历史 campaign 的 *_capture.log 就是这么坏的）。统一 UTF-8，屏幕与日志都可读。
$env:PYTHONIOENCODING = 'utf-8'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$repo = Split-Path -Parent $PSScriptRoot
$campaignDir = [System.IO.Path]::GetFullPath($Campaign)
$tag = "gameplay_$GameNum"
if (-not (Test-Path $campaignDir)) { New-Item -ItemType Directory -Force -Path $campaignDir | Out-Null }

$pcap = Join-Path $campaignDir "$tag.pcap"
$captureLog = Join-Path $campaignDir "${tag}_capture.log"
$sessionOut = Join-Path $campaignDir "$tag.session.ndjson"
# 两种模式的产出不同（`--capture-raw` 产 pcap；`--live` 产会话 NDJSON 且**只认 Ctrl+C 停**），
# 「在采确认」必须盯对应目标，否则 live 模式会被误判为失败。
$captureTarget = if ($Mode -eq "live") { $sessionOut } else { $pcap }
if ($CaptureDuration -le 0) { $CaptureDuration = $Duration + 60 }

Write-Host "=== M1 开火：$tag @ $campaignDir ==="
$recLabel = if ($Recorder -eq "manual") { "手动起停（控制器）" } else { "分段托管（脚本起停）" }
Write-Host "  录制 ${Duration}s（$recLabel）/ 流量采集 ${CaptureDuration}s / 模式 $Mode / 进程 $Process"

# ---- 0) 自检闸门（A.0 机械化；不通过即不开火，-Force 可越过） --------------------
if (-not $SkipPreflight) {
    $pfJson = Join-Path $campaignDir "${tag}_preflight.json"
    Push-Location $repo          # 自检内部要 `python -m tools.protocol`，须以仓库根为 cwd
    try {
        & python (Join-Path $repo "tools\m1_preflight.py") --campaign $campaignDir --game $GameNum `
            --process $Process --json $pfJson
        $pfExit = $LASTEXITCODE
    } finally { Pop-Location }
    if ($pfExit -ne 0 -and -not $Force) {
        Write-Host "自检未通过（exit=$pfExit）—— 已停手。修好阻塞项或确认要越过时加 -Force" -ForegroundColor Yellow
        exit 2
    }
}

# ---- 1) 解析网卡（--capture-raw / --live 均须显式 --iface，禁模糊匹配） ----------
if (-not $Iface) {
    Push-Location $repo
    try { $Iface = (& python -m tools.protocol --show-default-iface | Select-Object -Last 1).Trim() }
    finally { Pop-Location }
}
if (-not $Iface -or $Iface -notmatch 'NPF') {
    Write-Host "未取到有效网卡（得到 '$Iface'）。先跑 python -m tools.protocol --list-ifaces，再用 -Iface 显式指定" -ForegroundColor Yellow
    exit 2
}
Write-Host "  网卡：$Iface"

# ---- 2) 流量采集（必须先于录屏） ---------------------------------------------------
# 顺序仍锁死：录屏若先起、随后出现 UAC 弹窗（secure desktop），gdigrab 会以 error 5 立刻死。
# 实测（2026-09-20，本机）：**非提权亦可采集**（8021 帧 / 8.1MB / 5s / drop=0）⇒ 默认非提权，
# 少一次 UAC = 少一个录屏死亡点；-Elevated 仅供 Npcap 被设为「仅管理员可抓」时使用。
$inner = @"
`$env:PYTHONIOENCODING='utf-8'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
Set-Location '$repo'
python -m tools.protocol --$Mode --iface '$Iface' --duration $CaptureDuration --out '$captureTarget' 2>&1 |
    Out-File '$captureLog' -Encoding utf8
"@
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($inner))
$captureLabel = if ($Elevated) { "提权（请在 UAC 弹窗点「是」）" } else { "非提权" }
Write-Host "启动流量采集（$captureLabel）..."
$launch = @{ FilePath = "powershell"; WindowStyle = "Minimized"; PassThru = $true
             ArgumentList = @("-EncodedCommand", $encoded) }
if ($Elevated) { $launch["Verb"] = "RunAs" }
try {
    $cap = Start-Process @launch
} catch {
    Write-Host "启动失败（UAC 被拒绝？）：$($_.Exception.Message)" -ForegroundColor Yellow
    exit 3
}

# 流量采集确认：轮询 pcap 增长（机器可核验，优于「窗口出现过」）
$deadline = (Get-Date).AddSeconds(60)
$firstSize = -1
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 2
    if (Test-Path $captureTarget) {
        $size = (Get-Item $captureTarget).Length
        if ($size -gt 0) {
            if ($firstSize -lt 0) {
                $firstSize = $size
                Write-Host "  产出已开始落盘（$size 字节），再确认增长..."
                Start-Sleep -Seconds 4
                continue
            } elseif ($size -gt $firstSize) {
                Write-Host "  流量采集确认：$firstSize -> $size 字节（在采）"
                break
            }
        }
    }
    if (Test-Path $captureLog) {
        $logText = Get-Content $captureLog -Raw -ErrorAction SilentlyContinue
        if ($logText -match 'Traceback|EXIT_ENV|EXIT_USAGE|网卡名不存在') {
            Write-Host "流量采集启动即失败，日志尾部：" -ForegroundColor Yellow; Write-Host $logText.Substring([Math]::Max(0, $logText.Length - 600))
            exit 4
        }
    }
}
if ($firstSize -lt 0) {
    Write-Host "60s 内未见产出落盘（$captureTarget）—— 三种可能：① 权限不足（改用 -Elevated 重跑）② 网卡错 ③ 游戏未联网。日志：$captureLog" -ForegroundColor Yellow
    exit 4
}

# ---- 3) 录屏（2026-09-20 起支持系统自带 Game Bar：手动起停 + 热键 + 可视化） ----
if ($Recorder -eq "manual") {
    Write-Host ""
    Write-Host "录屏交给手动控制器（流量采集已在跑；先按 Ctrl+C 结束本脚本不影响流量采集）：" -ForegroundColor Cyan
    Write-Host "  另开一个窗口运行："
    Write-Host ("    powershell -ExecutionPolicy Bypass -File tools\_m1_record_ctl.ps1 -Campaign '" + $campaignDir + "' -GameNum $GameNum")
    Write-Host "  然后：托盘图标右键「开始录制」或按 F9 起录（图标变红即录制中）；打完右键「停止录制」或按 F10"
    Write-Host "  提示：热键在游戏窗前台时可能失效（UIPI/游戏吞键），此时用托盘菜单即可"
    Write-Host ""
    Write-Host "打完后依次执行："
    Write-Host "  1) 先停录屏（托盘「停止录制」/ F10），等 mp4 收尾"
    Write-Host "  2) 停流量采集：到流量采集窗口按 Ctrl+C（或等它到点自行收尾）"
    Write-Host "  3) 清点：   python tools/m1_verify_game.py --campaign '$campaignDir' --game $GameNum"
    Write-Host "  4) 会话事件：python -m tools.protocol --replay '$pcap' --out '$sessionOut'"
    exit 0
}

# ---- 3) 录屏托管（Recorder=ffmpeg 时的无人值守路径：gdigrab 全屏分段） —————
$sup = Start-Process powershell -WindowStyle Minimized -PassThru -ArgumentList `
    "-ExecutionPolicy", "Bypass", "-File", (Join-Path $repo "tools\_record_supervisor.ps1"),
    "-GameNum", "$GameNum", "-Duration", "$Duration", "-CampaignDir", $campaignDir
Write-Host "  录屏托管已启动 PID=$($sup.Id)，确认落地中..."

# 存活检查（2026-09-20 新增）：托管若被拒（防混档）或 ffmpeg 起不来，会**静默无录制** ——
# 一局打完才发现就白采。这里等 supervisor 日志与首个分片出现，不出现即大声报错。
$supLog = Join-Path $campaignDir "${tag}_supervisor.log"
$supOk = $false
for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Seconds 1
    if ((Test-Path $supLog) -and @(Get-ChildItem $campaignDir -Filter "${tag}_part*.mp4" -ErrorAction SilentlyContinue).Count -gt 0) {
        $supOk = $true; break
    }
}
if (-not $supOk) {
    Write-Host "！！录屏未落地（${tag}_supervisor.log / 分片均未出现）—— 该局不要开打。" -ForegroundColor Red
    Write-Host "   常见原因：同 tag 已有录制产物被防混档守卫拒绝（换 -GameNum 或看该目录）；ffmpeg 不可用。" -ForegroundColor Yellow
    Write-Host "   排查：Get-Content '$supLog' -ErrorAction SilentlyContinue" -ForegroundColor Yellow
    exit 5
}
Write-Host "  录屏已落地（$(Get-ChildItem $campaignDir -Filter "${tag}_part*.mp4" | Select-Object -First 1 | ForEach-Object { $_.Name })）"

# ---- 4) 交回操作者 ------------------------------------------------------------
Write-Host ""
Write-Host "现在去打完整一局（starter_select → battle → result）。两个硬约束："
Write-Host "  · 流量采集与录屏都必须在「进入匹配」之前启动（0x1002 握手只在开局出现，错过整场无钥）"
Write-Host "  · 不要让任何窗口挡住游戏窗（gdigrab 抓的是屏幕，被遮挡即录到遮挡者画面）"
Write-Host ""
Write-Host "打完后依次执行："
Write-Host "  1) 停录屏： New-Item -ItemType File '$campaignDir\stop_$tag.flag' -Force"
if ($Mode -eq "live") {
    Write-Host "  2) 到流量采集窗口按 Ctrl+C 收尾（--live 只认 Ctrl+C；**直接杀进程会丢 NDJSON**，2026-09-20 实测）—— 该模式不产 pcap"
} else {
    Write-Host "  2) 等流量采集窗口自行关闭（pcap 收尾）"
}
Write-Host "  3) 清点：   python tools/m1_verify_game.py --campaign '$campaignDir' --game $GameNum"
Write-Host "  4) 会话事件：python -m tools.protocol --replay '$pcap' --out '$sessionOut'"
