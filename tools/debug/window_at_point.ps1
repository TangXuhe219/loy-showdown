# 查询屏幕某点上最顶层的窗口（判断浮窗是否被其它窗口压住）
param([int]$X = 2300, [int]$Y = 200)
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class P {
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  public struct POINT { public int X, Y; }
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
$pt = New-Object P+POINT
$pt.X = $X; $pt.Y = $Y
$h = [P]::WindowFromPoint($pt)
$root = [P]::GetAncestor($h, 2)  # GA_ROOT
$pid2 = 0
[void][P]::GetWindowThreadProcessId($root, [ref]$pid2)
$proc = (Get-Process -Id $pid2 -ErrorAction SilentlyContinue).ProcessName
$c = New-Object System.Text.StringBuilder 128
[void][P]::GetClassName($root, $c, 128)
$t = New-Object System.Text.StringBuilder 128
[void][P]::GetWindowText($root, $t, 128)
$r = New-Object P+RECT
[void][P]::GetWindowRect($root, [ref]$r)
$ex = [P]::GetWindowLong($root, -20)
Write-Output ("point=({0},{1}) topmost hwnd={2} pid={3} proc={4} ex=0x{5:X8} rect=({6},{7})-({8},{9}) class={10} title='{11}'" -f `
  $X, $Y, $root, $pid2, $proc, $ex, $r.Left, $r.Top, $r.Right, $r.Bottom, $c.ToString(), $t.ToString())
