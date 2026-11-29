# ============================================================
# Loy Showdown 桌面打包态窗口体检（8E-2 / W49 修正版）
# ============================================================
# 背景：W30 N7 与 W44 N11 把框架 helper 窗误报为"幽灵窗"。
# 实测定性（pid 33412, 01:03 打包实例, 2026-09-10）：
#   顶层窗共 8 个，其中 5 个为框架/系统内部窗，全部带
#   WS_EX_LAYERED|WS_EX_TOOLWINDOW(+NOACTIVATE+TRANSPARENT) 保护：
#     - 'Tao Thread Event Target'（tao 事件循环派发窗）
#     - '<identifier>-siw'（tauri-plugin-single-instance 消息窗，
#       插件 2.4.4 源码注释明言必须 WS_VISIBLE 才能收 WM_PAINT，
#       靠 LAYERED 不渲染 → 屏幕不可见，TOOLWINDOW → 不进任务栏/Alt-Tab）
#     - 'global_hotkey_app'（global-hotkey 热键派发窗，vis=False）
#     - 'MSCTFIME UI' / 'Default IME'（IME 系统窗，vis=False）
# 判定口径（本脚本实现）：
#   helper = LAYERED 或 TOOLWINDOW 或 不可见 或 IME 类 → 非幽灵；
#   幽灵报警 = 可见 且 无 LAYERED/TOOLWINDOW 保护 且 非已知内容窗。
# 用法：powershell -File tools\win_check.ps1 [-TargetPid 33412]
# ============================================================
param(
    [int]$TargetPid = 0
)
$ErrorActionPreference = "Stop"

Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class WinCheck {
    public struct WINFO {
        public IntPtr H; public uint Pid; public bool Vis;
        public string Title; public string Class; public int Style; public int Ex;
    }
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lp);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);
    delegate bool EnumWindowsProc(IntPtr h, IntPtr lp);
    static List<WINFO> acc; static uint target;
    static bool Cb(IntPtr h, IntPtr lp) {
        uint pid; GetWindowThreadProcessId(h, out pid);
        if (pid == target) {
            var t = new StringBuilder(256); GetWindowText(h, t, 256);
            var c = new StringBuilder(256); GetClassName(h, c, 256);
            acc.Add(new WINFO { H=h, Pid=pid, Vis=IsWindowVisible(h),
                Title=t.ToString(), Class=c.ToString(),
                Style=GetWindowLong(h,-16), Ex=GetWindowLong(h,-20) });
        }
        return true;
    }
    public static List<WINFO> Get(uint pid) {
        acc = new List<WINFO>(); target = pid;
        EnumWindows(Cb, IntPtr.Zero);
        return acc;
    }
}
"@

# WS_EX_TOOLWINDOW=0x80, WS_EX_LAYERED=0x80000, WS_EX_TRANSPARENT=0x20, WS_EX_NOACTIVATE=0x8000000
$EX_TOOLWINDOW = 0x80; $EX_LAYERED = 0x80000
# 已知内容窗标题（含中文，PS 5.1 正则对中文不稳，用精确 -eq 比较）
$knownTitles = @('Loy Showdown')

$procs = @()
if ($TargetPid -gt 0) {
    $procs += Get-Process -Id $TargetPid -ErrorAction Stop
} else {
    $procs = Get-Process -Name 'loy-showdown-desktop' -ErrorAction SilentlyContinue
}
if ($procs.Count -eq 0) { Write-Output "WINCHECK: 未找到 loy-showdown-desktop 进程"; exit 2 }

$ghosts = 0; $total = 0
foreach ($p in $procs) {
    Write-Output ("=== PID {0} ({1}) 窗口清单 ===" -f $p.Id, $p.ProcessName)
    foreach ($w in [WinCheck]::Get([uint32]$p.Id)) {
        $total++
        $tool = (($w.Ex -band $EX_TOOLWINDOW) -ne 0)
        $layered = (($w.Ex -band $EX_LAYERED) -ne 0)
        $isIme = ($w.Class -eq 'IME' -or $w.Class -eq 'MSCTFIME UI')
        $isKnown = ($knownTitles -contains $w.Title)
        # 浮窗/悬浮球系 Tauri 设计窗（TOPMOST+TOOLWINDOW 由 assistant_overlay.rs 设置）
        $isTauri = ($w.Class -eq 'Tauri Window')
        $kind = if ($isIme) { 'ime' }
                elseif ($isTauri) { 'content(tauri)' }
                elseif ($layered -or $tool) { 'helper(invisible-by-design)' }
                else { 'top-level' }
        $ghost = ($w.Vis -and -not $layered -and -not $tool -and -not $isIme -and -not $isKnown -and -not $isTauri)
        if ($ghost) { $ghosts++ }
        Write-Output ("hwnd=0x{0:X} vis={1} kind={2} ghost={3} title='{4}' class='{5}' style=0x{6:X} ex=0x{7:X}" -f `
            $w.H.ToInt64(), $w.Vis, $kind, $ghost, $w.Title, $w.Class, $w.Style, $w.Ex)
    }
}
Write-Output ("=== WINCHECK 结论: 共 {0} 窗, 幽灵报警 {1} ===" -f $total, $ghosts)
if ($ghosts -gt 0) { exit 1 } else { Write-Output "WINCHECK: PASS（helper 窗均受 LAYERED/TOOLWINDOW 保护，用户不可见）"; exit 0 }
