# 枚举指定父窗的全部子窗：可见性 / 矩形 / 类名（诊断 WebView2 是否被压成 0）
param([long]$TargetHwnd = 0)
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class CW {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, EnumProc cb, IntPtr l);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

if ($TargetHwnd -eq 0) {
  $script:found = 0
  [void][CW]::EnumWindows({ param($h, $l)
    $r = New-Object CW+RECT
    [void][CW]::GetWindowRect($h, [ref]$r)
    if (([CW]::IsWindowVisible($h)) -and (($r.Right - $r.Left) -eq 384)) { $script:found = [long]$h; return $false }
    return $true
  }, [IntPtr]::Zero)
  $TargetHwnd = $script:found
}
Write-Output ("parent hwnd = {0}" -f $TargetHwnd)
if ($TargetHwnd -eq 0) { Write-Output "parent not found"; exit 1 }

$res = New-Object System.Collections.ArrayList
[void][CW]::EnumChildWindows([IntPtr]$TargetHwnd, { param($h, $l)
  $r = New-Object CW+RECT
  [void][CW]::GetWindowRect($h, [ref]$r)
  $c = New-Object System.Text.StringBuilder 128
  [void][CW]::GetClassName($h, $c, 128)
  [void]$res.Add(("hwnd={0} vis={1} rect=({2},{3})-({4},{5}) size={6}x{7} ex=0x{8:X8} class={9}" -f `
    $h, ([CW]::IsWindowVisible($h)), $r.Left, $r.Top, $r.Right, $r.Bottom, ($r.Right-$r.Left), ($r.Bottom-$r.Top), ([CW]::GetWindowLong($h, -20)), $c.ToString()))
  return $true
}, [IntPtr]::Zero)
$res | ForEach-Object { Write-Output $_ }
