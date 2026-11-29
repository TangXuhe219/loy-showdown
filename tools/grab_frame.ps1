# 真机取帧 → 标定工具输入（2026-08-29）
# 用法：游戏中任意时机运行 `powershell -ExecutionPolicy Bypass -File grab_frame.ps1`，
#      当前屏幕截图存入 tools/calib_frames/，随后在 Windows 标定工具
#      （loy_showdown_reference，设置页 → 区域标定）「加载截图」选择该文件微调。
# 默认取第一台 adb 设备；多设备时用 -Serial 指定。
param(
    [string]$Serial = "",
    [string]$OutDir = "$PSScriptRoot\calib_frames"
)

$devices = (& adb devices) | Select-String -Pattern "device$"
if (-not $devices) { Write-Error "未找到 adb 设备"; exit 1 }
if ($Serial -eq "") {
    $Serial = ($devices[0].ToString() -split "\s+")[0]
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$name = "frame_{0:yyyyMMdd_HHmmss}.png" -f (Get-Date)
$dest = Join-Path $OutDir $name

# 设备端落盘再 pull：二进制安全，不经任何管道换行转换
& adb -s $Serial shell "screencap -p /data/local/tmp/grab_frame.png"
& adb -s $Serial pull "/data/local/tmp/grab_frame.png" "$dest" | Out-Null
& adb -s $Serial shell "rm -f /data/local/tmp/grab_frame.png"

$len = (Get-Item $dest).Length
if ($len -lt 10000) { Write-Error "截图疑似失败（$len 字节）"; exit 1 }
Write-Host "已保存: $dest ($([math]::Round($len/1MB,1)) MB)"
Write-Host "下一步: 标定工具「加载截图」选择该文件 → 框选微调 → 导出 JSON 放 assets/config/"
