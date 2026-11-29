$ErrorActionPreference = 'Continue'
$log = 'C:\Users\Administrator\npcap_fix.log'
function L($m) { $t = (Get-Date).ToString('HH:mm:ss'); $line = "$t $m"; Add-Content -Path $log -Value $line -Encoding UTF8; Write-Host $line }

L '=== 本地 Npcap 修复开始 ==='
L ("管理员: " + ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))

# 0) 结束卡住的安装器（错误弹窗卡在“无法写入 wpcap.dll”）
foreach ($pn in @('npcap-1.88', 'npcap-1.90', 'NPFInstall')) {
    $ps = @(Get-Process -Name $pn -ErrorAction SilentlyContinue)
    if ($ps.Count -gt 0) { $ps | Stop-Process -Force -ErrorAction SilentlyContinue; L "结束卡住的安装器 $pn ($($ps.Count))" }
}
Start-Sleep -Seconds 1

# 1) 关闭占用 wpcap.dll 的进程
foreach ($pn in @('loy-showdown-desktop', 'Wireshark', 'dumpcap', 'tshark')) {
    $ps = @(Get-Process -Name $pn -ErrorAction SilentlyContinue)
    if ($ps.Count -gt 0) { $ps | Stop-Process -Force -ErrorAction SilentlyContinue; L "已结束 $pn ($($ps.Count) 个)" }
    else { L "$pn 未运行" }
}
Start-Sleep -Seconds 3

# 2) 静默安装（WinPcap 兼容模式是项目硬依赖）
$installer = 'C:\Users\Administrator\Downloads\npcap-1.88.exe'
if (-not (Test-Path $installer)) { L "安装包不存在: $installer"; exit 2 }
L "静默安装开始..."
$p = Start-Process -FilePath $installer -ArgumentList '/S', '/winpcap_mode=yes', '/loopback_support=yes' -PassThru -Wait
L "安装器退出码: $($p.ExitCode)"
Start-Sleep -Seconds 3

# 3) 校验
L '--- 校验 ---'
$q = (sc.exe query npcap 2>&1) -join ' '
L ('npcap 服务: ' + ($q -replace '\s+', ' '))
foreach ($f in @(
        "$env:SystemRoot\System32\drivers\npcap.sys",
        "$env:SystemRoot\System32\wpcap.dll",
        "$env:SystemRoot\System32\Packet.dll",
        "$env:SystemRoot\SysWOW64\wpcap.dll",
        "$env:SystemRoot\SysWOW64\Packet.dll")) {
    if (Test-Path $f) { L ("存在 " + $f + "  " + (Get-Item $f).VersionInfo.FileVersion) } else { L ("缺失 " + $f) }
}

# 4) 服务启动
$svc = Get-Service npcap -ErrorAction SilentlyContinue
if ($svc) {
    if ($svc.Status -ne 'Running') {
        L "服务状态 $($svc.Status)，尝试启动..."
        sc.exe start npcap 2>&1 | Out-Null
        Start-Sleep -Seconds 3
        L ('启动后: ' + (Get-Service npcap).Status)
    } else { L '服务已在运行' }
} else { L 'npcap 服务不存在' }

# 5) 重启应用（装完自动拉起，用户不用管）
$exe = 'D:\VScodeWorkspace\loy_showdown\desktop\src-tauri\target\debug\loy-showdown-desktop.exe'
if (Test-Path $exe) {
    L "拉起应用: $exe"
    Start-Process -FilePath $exe
} else { L "应用 exe 未找到（跳过拉起）: $exe" }

L '=== 修复结束 ==='
