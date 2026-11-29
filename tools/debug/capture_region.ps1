# 截取屏幕指定区域（默认右上角 384x400），用于确认浮窗实际渲染内容
param(
  [int]$X = 2130,
  [int]$Y = 0,
  [int]$W = 430,
  [int]$H = 420,
  [string]$Out = "D:\pak_unpack_test\overlay_region.png"
)
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
Write-Output ("primary screen: {0}x{1}" -f $bounds.Width, $bounds.Height)
$bmp = New-Object System.Drawing.Bitmap $W, $H
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($X, $Y, 0, 0, (New-Object System.Drawing.Size $W, $H))
$g.Dispose()
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output ("saved: {0}" -f $Out)
