# 枚举本应用所有顶层窗口：可见性 / 矩形 / 尺寸 / EXSTYLE / 类名
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class W {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);
  public delegate bool EnumWindowsProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

$targets = @{}
Get-Process | Where-Object { $_.ProcessName -like '*loy*' } | ForEach-Object { $targets[$_.Id] = $_.ProcessName }

$results = New-Object System.Collections.ArrayList
$cb = {
  param($h, $l)
  $wpid = 0
  [void][W]::GetWindowThreadProcessId($h, [ref]$wpid)
  if ($targets.ContainsKey([int]$wpid)) {
    $r = New-Object W+RECT
    [void][W]::GetWindowRect($h, [ref]$r)
    $t = New-Object System.Text.StringBuilder 128
    [void][W]::GetWindowText($h, $t, 128)
    $c = New-Object System.Text.StringBuilder 128
    [void][W]::GetClassName($h, $c, 128)
    $vis = [W]::IsWindowVisible($h)
    $ex = [W]::GetWindowLong($h, -20)
    $w = $r.Right - $r.Left
    $hh = $r.Bottom - $r.Top
    [void]$results.Add(("pid={0} hwnd={1} vis={2} rect=({3},{4})-({5},{6}) size={7}x{8} ex=0x{9:X8} class={10} title='{11}'" -f `
      $wpid, $h, $vis, $r.Left, $r.Top, $r.Right, $r.Bottom, $w, $hh, $ex, $c.ToString(), $t.ToString()))
  }
  return $true
}
[void][W]::EnumWindows($cb, [IntPtr]::Zero)
$results | ForEach-Object { Write-Output $_ }
