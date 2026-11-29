# _m1_record_ctl.ps1 —— 录屏的手动起停控制器（全局热键 F9 起 / F10 停）
#
# 为什么需要它（用户 2026-09-20 口径）
# ----------------------------------
# 原方案录屏只能「脚本起 + 建 stop flag 停」，没有手动手感。本控制器把起停做成**全局热键**，
# 并给出状态行 + 蜂鸣反馈；底层仍复用已实证的 `_record_supervisor.ps1`（分段 mp4 + 墙钟
# manifest + 防混档守卫），**不新造录制逻辑**（L1-016 / L2-011）。
#
# 与 Game Bar 路线的关系（2026-09-20 实测记录，勿重复踩）
# -------------------------------------------------------
# Game Bar（Win+Alt+R）在**普通窗口**前台时可用（实测录到 2384x1440、creation_time=停止时刻、
# 窗口级录制遮挡免疫），但在**游戏窗**前台时本机**未起录**（按键后 `bcastdvr` 未出现、产出 0 字节
# 且文件名仍写作上一个应用）⇒ 不依赖它的「当前游戏」判定，改用本控制器。
# 若日后确认 Game Bar 能录游戏窗，可直接用 `_m1_fire.ps1 -Recorder gamebar` 那条路（工具已在）。
#
# 用法
# ----
#   powershell -ExecutionPolicy Bypass -File tools/_m1_record_ctl.ps1 -Campaign <campaign目录> [-GameNum 1]
#   **托盘图标（主路径）**：右键 = 开始录制 / 停止录制 / 退出；图标**红色**=正在录、灰色=空闲。
#   鼠标路径不依赖热键投递，游戏窗抢键时照样可用。
#   热键：F9 = 开始录制（可反复分段，到 MaxDuration 自动收）/ F10 = 停止（优雅收尾，保住 moov）
#   Ctrl+C = 退出控制器（退出前若在录则先停）
#
# 热键的已知边界（2026-09-20 本机实测，勿重复排查）
# ------------------------------------------------
# 热键经 RegisterHotKey 注册，**注入式按键（keybd_event/SendInput）同样能触发**（普通窗口前台时实测通过）；
# 但**游戏窗（nrc-win64-shipping）在前台时未触发**（Game Bar 的 Win+Alt+R 在同一场景同样未触发、
# 产出 0 字节且文件名仍指向上一个应用）—— 成因是 UIPI（游戏以管理员身份运行时低完整性进程的全局热键
# 收不到）或游戏自身吞键；**无论哪种，托盘菜单都是可靠路径**。想用热键就先用
# `Start-Process -Verb RunAs` 以管理员启动本控制器（与游戏同完整性）；仍不灵则是游戏吞键，
# 只能用托盘或先 Alt+Tab 出来再按。
#
# 红线：本地 runner（R-1/R-2）；产物落 campaign_*（零入库）；不 push。

param(
    [Parameter(Mandatory=$true)][string]$Campaign,
    [int]$GameNum = 1,
    [int]$MaxDuration = 3600
)

$ErrorActionPreference = "Stop"
$env:PYTHONIOENCODING = 'utf-8'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$repo = Split-Path -Parent $PSScriptRoot
$campaignDir = [System.IO.Path]::GetFullPath($Campaign)
if (-not (Test-Path $campaignDir)) { New-Item -ItemType Directory -Force -Path $campaignDir | Out-Null }
$stopFlag = Join-Path $campaignDir "stop_gameplay_$GameNum.flag"
$supervisor = Join-Path $repo "tools\_record_supervisor.ps1"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -Namespace Loy -Name Hotkey -ReferencedAssemblies System.Windows.Forms -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool RegisterHotKey(System.IntPtr hWnd, int id, uint fsModifiers, uint vk);
[DllImport("user32.dll")] public static extern bool UnregisterHotKey(System.IntPtr hWnd, int id);
public class Sink : System.Windows.Forms.NativeWindow {
    public event System.Action<int> Pressed;
    public Sink() { CreateHandle(new System.Windows.Forms.CreateParams()); }
    protected override void WndProc(ref System.Windows.Forms.Message m) {
        if (m.Msg == 0x0312 && Pressed != null) Pressed(m.WParam.ToInt32());
        base.WndProc(ref m);
    }
}
'@

$sink = New-Object Loy.Hotkey+Sink
$state = @{ proc = $null; startedUtc = $null }
$script:quit = $false

function Write-State([string]$text) {
    Write-Host ("[" + (Get-Date).ToString("HH:mm:ss") + "] " + $text)
}

$handler = {
    param($id)
    if ($id -eq 1) {
        if ($state.proc -and -not $state.proc.HasExited) { Write-State "已在录制中（F10 停止）"; return }
        # 起录前清掉陈旧 stop flag（否则 supervisor 会立刻收尾）
        Remove-Item $stopFlag -Force -ErrorAction SilentlyContinue
        # 区域录制（2026-09-20）：从该局探针证据取客户区矩形 ⇒ 只录游戏窗，编码量降到 1/3.4、
        # 且 mp4 本身就是客户区（离线链传 --window-rect 0,0,w,h）。取不到就退回整屏。
        $crop = @()
        $wp = Join-Path $campaignDir "gameplay_$GameNum`_winprobe.json"
        if (Test-Path $wp) {
            try {
                $rect = (Get-Content $wp -Raw | ConvertFrom-Json).window_rect_arg
                if ($rect) { $crop = @("-CropRect", $rect); Write-State ("区域录制：$rect") }
            } catch { Write-State "winprobe 解析失败，退回整屏录制" }
        } else { Write-State "无 winprobe 证据，退回整屏录制（建议先跑开火自检）" }
        $state.proc = Start-Process powershell -WindowStyle Minimized -PassThru -ArgumentList `
            (@("-ExecutionPolicy", "Bypass", "-File", $supervisor, "-GameNum", "$GameNum", `
               "-Duration", "$MaxDuration", "-CampaignDir", $campaignDir) + $crop)
        $state.startedUtc = (Get-Date).ToUniversalTime()
        [Console]::Beep(1100, 120)
        Write-State ("● REC 开始（PID=" + $state.proc.Id + "）—— F10 停止；mp4 落 " + $campaignDir)
    } elseif ($id -eq 2) {
        if (-not $state.proc -or $state.proc.HasExited) { Write-State "当前未在录制"; return }
        New-Item -ItemType File $stopFlag -Force | Out-Null
        [Console]::Beep(700, 200)
        Write-State "■ 停止：已写 stop flag，等 supervisor 优雅收尾（保留 moov）"
    }
}

$sink.add_Pressed($handler)
$ok1 = [Loy.Hotkey]::RegisterHotKey($sink.Handle, 1, 0, 0x78)   # F9
$ok2 = [Loy.Hotkey]::RegisterHotKey($sink.Handle, 2, 0, 0x79)   # F10
if (-not ($ok1 -and $ok2)) {
    Write-State "注意：热键注册失败（F9=$ok1 F10=$ok2，可能被占用）—— 仍可用托盘菜单操作"
}

# ---- 托盘图标（主路径：鼠标点击不受热键投递限制）----
Add-Type -AssemblyName System.Drawing
function New-DotIcon([System.Drawing.Color]$color) {
    $bmp = New-Object System.Drawing.Bitmap 16, 16
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    $g.FillEllipse((New-Object System.Drawing.SolidBrush $color), 2, 2, 12, 12)
    $g.Dispose()
    $h = $bmp.GetHicon()
    $icon = [System.Drawing.Icon]::FromHandle($h)
    $bmp.Dispose()
    return $icon
}
$iconIdle = New-DotIcon ([System.Drawing.Color]::FromArgb(150, 150, 150))
$iconRec = New-DotIcon ([System.Drawing.Color]::FromArgb(220, 40, 40))
$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $iconIdle
$tray.Text = "M1 录屏控制器：空闲（右键开始/停止）"
$tray.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miStart = $menu.Items.Add("开始录制（F9）")
$miStop = $menu.Items.Add("停止录制（F10）")
[void]$menu.Items.Add("-")
$miExit = $menu.Items.Add("退出")
$miStart.add_Click({ & $handler 1 })
$miStop.add_Click({ & $handler 2 })
$miExit.add_Click({ $script:quit = $true })
$tray.ContextMenuStrip = $menu
$tray.add_MouseDoubleClick({ if ($state.proc -and -not $state.proc.HasExited) { & $handler 2 } else { & $handler 1 } })

Write-State "控制器就绪：托盘图标（灰=空闲/红=录制中，右键操作）· 热键 F9 开始 / F10 停止 · Ctrl+C 退出"
Write-State ("campaign = " + $campaignDir)
try {
    while (-not $script:quit) {
        [System.Windows.Forms.Application]::DoEvents()
        $rec = ($state.proc -and -not $state.proc.HasExited)
        $want = if ($rec) { $iconRec } else { $iconIdle }
        if ($tray.Icon -ne $want) { $tray.Icon = $want }
        $tray.Text = if ($rec) {
            "M1 录屏中 " + [int]((Get-Date).ToUniversalTime() - $state.startedUtc).TotalSeconds + " 秒（右键停止）"
        } else { "M1 录屏控制器：空闲（右键开始/停止）" }
        Start-Sleep -Milliseconds 200
    }
} finally {
    if ($state.proc -and -not $state.proc.HasExited) {
        New-Item -ItemType File $stopFlag -Force | Out-Null
        Write-State "退出前收尾：已写 stop flag"
    }
    $tray.Visible = $false
    $tray.Dispose()
    [void][Loy.Hotkey]::UnregisterHotKey($sink.Handle, 1)
    [void][Loy.Hotkey]::UnregisterHotKey($sink.Handle, 2)
    $sink.ReleaseHandle()
}
