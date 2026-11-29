# 枚举指定父窗全部子窗（用 $args[0] 传 hwnd）：判断 WebView2 子窗是否存在/尺寸
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class CW2 {
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, EnumProc cb, IntPtr l);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
$hw = [long]$args[0]
Write-Output ("parent = {0}" -f $hw)
$res = New-Object System.Collections.ArrayList
[void][CW2]::EnumChildWindows([IntPtr]$hw, { param($h, $l)
  $r = New-Object CW2+RECT
  [void][CW2]::GetWindowRect($h, [ref]$r)
  $c = New-Object System.Text.StringBuilder 128
  [void][CW2]::GetClassName($h, $c, 128)
  $line = "child hwnd={0} vis={1} size={2}x{3} at=({4},{5}) ex=0x{6:X8} class={7}" -f `
    $h, ([CW2]::IsWindowVisible($h)), ($r.Right - $r.Left), ($r.Bottom - $r.Top), $r.Left, $r.Top, ([CW2]::GetWindowLong($h, -20)), $c.ToString()
  [void]$res.Add($line)
  return $true
}, [IntPtr]::Zero)
$res | ForEach-Object { Write-Output $_ }
Write-Output ("children = {0}" -f $res.Count)
