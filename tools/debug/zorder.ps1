# 按 z-order（顶层在前）列出可见顶层窗口，并标出本应用与 ZCode 的相对次序
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class Z {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
$list = New-Object System.Collections.ArrayList
[void][Z]::EnumWindows({ param($h, $l)
  if ([Z]::IsWindowVisible($h)) {
    $r = New-Object Z+RECT
    [void][Z]::GetWindowRect($h, [ref]$r)
    if (($r.Right - $r.Left) -gt 100) {
      $wpid = 0
      [void][Z]::GetWindowThreadProcessId($h, [ref]$wpid)
      $pn = (Get-Process -Id $wpid -ErrorAction SilentlyContinue).ProcessName
      $c = New-Object System.Text.StringBuilder 64
      [void][Z]::GetClassName($h, $c, 64)
      [void]$list.Add(("hwnd={0} pid={1} proc={2} rect=({3},{4})-({5},{6}) class={7}" -f $h,$wpid,$pn,$r.Left,$r.Top,$r.Right,$r.Bottom,$c.ToString()))
    }
  }
  return $true
}, [IntPtr]::Zero)
$i=0
$list | Select-Object -First 12 | ForEach-Object { Write-Output ("[{0}] {1}" -f $i, $_); $i++ }
