<#
  Npcap 修复工具 · 引擎（v3）
  由 npcap_repair.bat 内嵌调用（bat 为用户交付的唯一文件；本文件为可维护的源）

  v3 变更（2026-10-27，用户 1.89/1.90 连续失败后）：
    1. ACL 先修后删：NetworkSetup2 / 各 npcap 服务键先取所有权+重置 DACL，再删除
       （v2 是先删、失败后才修 ACL，且删除失败被静默吞掉，导致"清理成功"假象）
    2. 服务检测改用 sc.exe 退出码区分 存在/不存在/拒绝访问（5=ACL 拒绝也算残留）
    3. 动态枚举「ImagePath 指向 npcap.sys/npf.sys 的服务」——覆盖被改名的服务
    4. 删除后逐项校验，未删掉的项目显式报 FAIL 并给出原因，不再谎报成功
    5. 清理前结束 leigod* 进程（雷神会重建/保护 npcap 服务）

  模式：check（默认，只读）| repair（清理旧组件 + 安装 + 验证）| clean（专家，彻底清理）
        | fixacl | diag | stitch；-WhatIf 预演不改动。
  repair（2026-10-29 新增）：旧版 netcfg 组件（INSECURE_NPCAP / nmap_npcap）在驱动服务
        被删后仍会注册，导致安装器固定实例 ID 撞车 0x800700b7；本模式先 netcfg -u，
        再拉起官方安装器 GUI，最后验证能力（服务 + 非回环网卡）。公开版安装器不支持
        /S（OEM 才支持），因此这里不再静默安装。
  clean：仅专家使用；健康机器直接拒绝；清理后必须接安装，否则明确告知机器处于不可
        流量采集状态（不再出现"清理成功"的假象）。
  stitch：安装器已把文件装进来但服务被回滚删除时，手动补建 npcap 服务并尝试启动。
#>
[CmdletBinding()]
param(
    [ValidateSet('auto', 'check', 'repair', 'clean', 'fixacl', 'diag', 'stitch')]
    [string]$Mode = 'check',
    [string]$Installer = '',
    [string]$LogPath = '',
    [switch]$WhatIf
)

$ErrorActionPreference = 'Continue'
if (-not $LogPath) {
    # 日志默认写**桌面**（用户能找到、能直接拖进聊天发回）；桌面不可用时退回 TEMP。
    # 使用方口径（2026-10-30）：不要给用户 %TEMP% 这种看不懂的路径。
    $desk = [Environment]::GetFolderPath('Desktop')
    if ($desk -and (Test-Path $desk)) { $LogPath = Join-Path $desk 'npcap_repair_log.txt' }
    else { $LogPath = Join-Path $env:TEMP 'npcap_repair_log.txt' }
}
$script:LogLines = New-Object System.Collections.Generic.List[string]

function Log([string]$msg) {
    Write-Host $msg
    $script:LogLines.Add($msg)
}
function Save-Log {
    try { $script:LogLines | Out-File -FilePath $LogPath -Encoding UTF8 } catch { }
}

$script:IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

$SC_NAMES = @('npcap', 'npcap_wifi', 'npcap_wfp', 'npf')
$PATHS = [ordered]@{
    Sys      = "$env:SystemRoot\System32\drivers\npcap.sys"
    NpfSys   = "$env:SystemRoot\System32\drivers\npf.sys"
    Wpcap32  = "$env:SystemRoot\System32\wpcap.dll"
    Packet32 = "$env:SystemRoot\System32\Packet.dll"
    Wpcap64  = "$env:SystemRoot\SysWOW64\wpcap.dll"
    Packet64 = "$env:SystemRoot\SysWOW64\Packet.dll"
    Dir32    = "$env:SystemRoot\System32\Npcap"
    Dir64    = "$env:SystemRoot\SysWOW64\Npcap"
    WpcapNp  = "$env:SystemRoot\System32\Npcap\wpcap.dll"
}

# 目标注册表键（服务键 + 网络配置键）。NetworkSetup2 被锁会导致安装器挂 LWF 失败。
$REG_TARGETS = @(
    'SOFTWARE\Npcap',
    'SYSTEM\CurrentControlSet\Control\NetworkSetup2',
    'SYSTEM\CurrentControlSet\Services\npcap',
    'SYSTEM\CurrentControlSet\Services\npcap_wifi',
    'SYSTEM\CurrentControlSet\Services\npcap_wfp',
    'SYSTEM\CurrentControlSet\Services\npf'
)

# ── 服务状态 ─────────────────────────────────────────────────────────
# 返回：Running / Stopped / MISSING / DENIED / BROKEN
function Get-SvcState([string]$name) {
    $out = & sc.exe query $name 2>&1
    $code = $LASTEXITCODE
    if ($code -eq 0) {
        $text = ($out -join ' ')
        if ($text -match 'RUNNING') { return 'Running' }
        if ($text -match 'STOPPED') { return 'Stopped' }
        return 'Stopped'
    }
    if ($code -eq 5) { return 'DENIED' }   # 服务存在但 ACL 拒绝，等价残留
    # 1060 = 服务不存在：再看注册表键是否残留（损坏残留）
    if (Test-Path "HKLM:\SYSTEM\CurrentControlSet\Services\$name" -ErrorAction SilentlyContinue) { return 'BROKEN' }
    $k = $null
    try { $k = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey("SYSTEM\CurrentControlSet\Services\$name") } catch { return 'DENIED' }
    if ($null -ne $k) { $k.Close(); return 'BROKEN' }
    return 'MISSING'
}

function Get-SvcImagePath([string]$name) {
    try {
        $k = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey("SYSTEM\CurrentControlSet\Services\$name")
        if ($null -eq $k) { return '' }
        $v = [string]$k.GetValue('ImagePath', '')
        $k.Close()
        return $v
    } catch { return '?DENIED?' }
}

# 动态枚举：ImagePath 指向 npcap.sys / npf.sys 的服务（可能是被改名的服务）
function Get-PcapRelatedServices {
    $out = @()
    try { $root = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Services') } catch { return $out }
    if ($null -eq $root) { return $out }
    foreach ($name in $root.GetSubKeyNames()) {
        if ($SC_NAMES -contains $name) { continue }
        $img = Get-SvcImagePath $name
        if ($img -match '(?i)(npcap|npf)\.sys') { $out += $name }
    }
    $root.Close()
    return $out
}

function Get-NpcapDriverPackages {
    $out = @()
    if (-not (Get-Command pnputil.exe -ErrorAction SilentlyContinue)) { return $out }
    $text = (& pnputil.exe /enum-drivers 2>$null) -join "`n"
    foreach ($b in ($text -split "`r?`n\s*`r?`n")) {
        $infs = @([regex]::Matches($b, '[A-Za-z0-9_.\-]+\.inf') | ForEach-Object { $_.Value })
        if ($infs.Count -lt 2) { continue }
        $pub = @($infs | Where-Object { $_ -match '^oem\d+\.inf$' })[0]
        $orig = @($infs | Where-Object { $_ -notmatch '^oem\d+\.inf$' })[0]
        if ($pub -and $orig -and $orig -match '^(npcap|npf)') {
            $out += [pscustomobject]@{ Published = $pub; Original = $orig }
        }
    }
    return $out
}

function Get-NpcapUninstallEntries {
    $out = @()
    $roots = @(
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'
    )
    foreach ($r in $roots) {
        Get-ChildItem $r -ErrorAction SilentlyContinue | ForEach-Object {
            $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
            if ($p -and $p.DisplayName -match '^(Npcap|WinPcap)') {
                $out += [pscustomobject]@{ Key = $_.PSPath; Name = $p.DisplayName; Ver = $p.DisplayVersion }
            }
        }
    }
    return $out
}

# ── 网络组件（netcfg）实例 ───────────────────────────────────────────
# 2026-10-29 实机事故根因：旧版 Npcap 的 NDIS 过滤组件（ComponentId=INSECURE_NPCAP，
# 1.89 起是 nmap_npcap）在驱动服务被删后仍注册在 NetService 类下，且 INF 使用**固定**
# NetCfgInstanceId。安装器重建同一实例时 CreateService/Install 返回 0x800700b7
# （"文件已存在"），而它的卸载步骤按 nmap_npcap 查找、找不到旧组件（Error 0x1）。
# 正解 = netcfg -u <ComponentId> 把旧组件正式卸掉，再安装。
$NETCFG_CLASS = 'HKLM:\SYSTEM\CurrentControlSet\Control\Network\{4d36e974-e325-11ce-bfc1-08002be10318}'
function Get-NpcapNetCfgComponents {
    $out = @()
    Get-ChildItem $NETCFG_CLASS -ErrorAction SilentlyContinue | ForEach-Object {
        $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
        if ($p -and $p.ComponentId -match '(?i)npcap') {
            $out += [pscustomobject]@{
                Key         = $_.PSPath
                ComponentId = [string]$p.ComponentId
                InfPath     = [string]$p.InfPath
            }
        }
    }
    return $out
}

# ── pcap 能力探测（服务在 ≠ 能流量采集） ──────────────────────────────────
# 与客户端同一口径：枚举 Npcap 设备，统计非回环网卡数量。返回 -1 = DLL 不可用。
$PCAP_PROBE_SRC = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class LoyPcapProbeTool {
  [StructLayout(LayoutKind.Sequential)] public struct pcap_if { public IntPtr next; public IntPtr name; public IntPtr description; public IntPtr addresses; public uint flags; }
  [DllImport(@"C:\Windows\System32\Npcap\wpcap.dll", CharSet=CharSet.Ansi)] public static extern int pcap_findalldevs(out IntPtr alldevs, StringBuilder errbuf);
  [DllImport(@"C:\Windows\System32\Npcap\wpcap.dll")] public static extern void pcap_freealldevs(IntPtr alldevs);
  public static int PhysicalCount() {
    IntPtr head; var err = new StringBuilder(256);
    int rc = pcap_findalldevs(out head, err);
    if (rc != 0) return -1;
    int n = 0; IntPtr p = head;
    while (p != IntPtr.Zero) {
      var d = (pcap_if)Marshal.PtrToStructure(p, typeof(pcap_if));
      string name = Marshal.PtrToStringAnsi(d.name) ?? "";
      string desc = Marshal.PtrToStringAnsi(d.description) ?? "";
      if (name.IndexOf("Loopback", StringComparison.OrdinalIgnoreCase) < 0 &&
          desc.IndexOf("loopback", StringComparison.OrdinalIgnoreCase) < 0) { n++; }
      p = d.next;
    }
    pcap_freealldevs(head);
    return n;
  }
}
'@
function Get-PhysicalPcapCount {
    try {
        if (-not ([System.Management.Automation.PSTypeName]'LoyPcapProbeTool').Type) {
            Add-Type -TypeDefinition $PCAP_PROBE_SRC -ErrorAction Stop
        }
        return [LoyPcapProbeTool]::PhysicalCount()
    } catch { return -1 }
}

# 通用扫描：其它网游加速器 / 网络过滤驱动残留（会与 npcap 争抢网络栈）
function Get-OtherAccelerators {
    $hits = @()
    $procs = @('leigod', 'leigod_launcher', 'Dolphin', 'DolphinDaemon', 'xunyou', 'Xunlei', 'Thunder')
    foreach ($pn in $procs) {
        $found = @(Get-Process -Name $pn -ErrorAction SilentlyContinue)
        if ($found.Count -gt 0) { $hits += "进程：$pn（$($found.Count) 个）" }
    }
    $dirs = @(
        "$env:ProgramFiles\Dolphin", "${env:ProgramFiles(x86)}\Dolphin",
        "$env:ProgramFiles\Xunyou", "${env:ProgramFiles(x86)}\Xunyou",
        "$env:ProgramFiles\Thunder Network", "${env:ProgramFiles(x86)}\Thunder Network",
        "$env:ProgramFiles\Xunlei", "${env:ProgramFiles(x86)}\Xunlei"
    )
    foreach ($dir in $dirs) { if (Test-Path $dir) { $hits += "目录：$dir" } }
    # 服务名/驱动文件里带加速器特征的
    try { $root = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Services') } catch { $root = $null }
    if ($null -ne $root) {
        foreach ($n in $root.GetSubKeyNames()) {
            if ($n -match '^(XLGuard|XLWFP|NetworkDaemon|leigod)') {
                $img = Get-SvcImagePath $n
                $hits += "服务：$n（$img）"
            }
        }
        $root.Close()
    }
    return $hits
}

function Get-LeiGodInfo {
    $dirs = @()
    foreach ($root in @('C', 'D', 'E', 'F', 'G')) {
        foreach ($sub in @('Program Files\LeiGod_Acc', 'Program Files (x86)\LeiGod_Acc')) {
            $p = "${root}:\$sub"
            if (Test-Path $p) { $dirs += $p }
        }
    }
    if (Test-Path "$env:LOCALAPPDATA\LeiGod_Acc") { $dirs += "$env:LOCALAPPDATA\LeiGod_Acc" }
    $procs = @(Get-Process -Name 'leigod*' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty ProcessName -Unique)
    [pscustomobject]@{ Dirs = @($dirs | Select-Object -Unique); Processes = $procs }
}

# 键可读性：Readable / Denied / Missing
function Test-KeyState([string]$sub) {
    try {
        $k = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($sub)
        if ($null -eq $k) { return 'Missing' }
        $k.Close()
        return 'Readable'
    } catch [System.Security.SecurityException] { return 'Denied' }
    catch [System.UnauthorizedAccessException] { return 'Denied' }
    catch { return 'Denied' }
}

# 读取文件版本（Npcap 版本号体系：npcap.sys / Packet.dll 报 Npcap 版本，wpcap.dll 报 libpcap 版本）
function Get-FileVersionStr([string]$p) {
    try {
        $f = Get-Item $p -ErrorAction Stop
        return [string]$f.VersionInfo.FileVersion
    } catch { return '' }
}

# Services 根键是否可写（安装器建服务必须能写；被安全软件锁死时任何安装都失败）
function Test-ServicesKeyWritable {
    try {
        $k = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Services', $true)
        if ($null -eq $k) { return 'No' }
        $k.Close()
        return 'Yes'
    } catch { return 'No' }
}

# ── 检测 ─────────────────────────────────────────────────────────────
# 直接复现安装器那一步：尝试创建同名服务再删掉。
# 目的：区分"服务名被 SCM 占用/被拦截"与"安装器自身问题"。
function Test-ServiceCreate([string]$name) {
    $bin = "$env:SystemRoot\System32\drivers\null.sys"
    $o1 = (& sc.exe create $name type= kernel start= demand binPath= $bin 2>&1) -join ' '
    $c1 = $LASTEXITCODE
    $c2 = -1
    $o2 = ''
    if ($c1 -eq 0) {
        $o2 = (& sc.exe delete $name 2>&1) -join ' '
        $c2 = $LASTEXITCODE
    }
    [pscustomobject]@{
        Name = $name; CreateExit = $c1; DeleteExit = $c2
        Output = (($o1 + ' | ' + $o2) -replace '\s+', ' ')
    }
}

# 扫描所有控制集（ControlSet001/002…），清掉非当前控制集里的 npcap 残留
function Get-NpcapServicesInAllControlSets {
    $out = @()
    try { $sets = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM') } catch { return $out }
    if ($null -eq $sets) { return $out }
    foreach ($setName in $sets.GetSubKeyNames()) {
        if ($setName -notmatch '^ControlSet\d+$') { continue }
        try { $svcRoot = $sets.OpenSubKey("$setName\Services") } catch { continue }
        if ($null -eq $svcRoot) { continue }
        foreach ($n in $SC_NAMES) {
            $k = $null
            try { $k = $svcRoot.OpenSubKey($n) } catch { $k = $null }
            if ($null -ne $k) { $k.Close(); $out += "$setName\Services\$n" }
        }
        $svcRoot.Close()
    }
    $sets.Close()
    return $out
}

# 系统是否存在"必须重启才能完成"的挂起操作（只认 npcap/npf 相关，避免 Edge 等无关项误报）
function Test-RebootPendingNow {
    $hits = @()
    $pfro = $null
    try { $pfro = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name PendingFileRenameOperations -ErrorAction SilentlyContinue } catch { }
    if ($pfro -and $pfro.PendingFileRenameOperations) {
        $np = @($pfro.PendingFileRenameOperations | Where-Object { [string]$_ -match '(?i)npcap|npf\.sys' })
        if ($np.Count -gt 0) { $hits += 'PendingFileRenameOperations（npcap 驱动待重启替换）' }
    }
    if (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') { $hits += 'CBS RebootPending' }
    if (Test-Path 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\PendingFileRenameOperations') { $hits += '会话管理器有待重命名文件' }
    return $hits
}

# 失败安装会留下「开机删除 npcap.sys / Program Files\Npcap」的条目。健康安装下这些
# 条目会在下次重启把可用驱动删掉（2026-10-29 实机发现）。判定只看删除型条目。
function Test-NpcapPendingDelete {
    $pfro = $null
    try { $pfro = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name PendingFileRenameOperations -ErrorAction SilentlyContinue } catch { return $false }
    if (-not $pfro -or -not $pfro.PendingFileRenameOperations) { return $false }
    $ops = @($pfro.PendingFileRenameOperations)
    for ($i = 0; $i -lt $ops.Count; $i += 2) {
        $src = [string]$ops[$i]
        $dst = if ($i + 1 -lt $ops.Count) { [string]$ops[$i + 1] } else { '' }
        if ($src -match '(?i)npcap|npf\.sys' -and ($src.StartsWith('*1!') -or [string]::IsNullOrEmpty($dst))) { return $true }
    }
    return $false
}

# 备份后整体清空 PendingFileRenameOperations（列表可能不成对，逐条过滤不可靠；
# 剩余条目只是临时文件清理项，清空无副作用）。
function Clear-NpcapPendingDeleteOps {
    if (-not $script:IsAdmin -and -not $WhatIf) { Log '  [待重启] 需要管理员权限，未清除'; return $false }
    $key = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager'
    $pfro = $null
    try { $pfro = Get-ItemProperty $key -Name PendingFileRenameOperations -ErrorAction SilentlyContinue } catch { }
    if (-not $pfro -or -not $pfro.PendingFileRenameOperations) { return $false }
    $ops = @($pfro.PendingFileRenameOperations)
    $bak = Join-Path $env:TEMP ('npcap_pending_backup_' + (Get-Date -Format 'yyyyMMdd_HHmmss') + '.txt')
    $ops | Out-File -FilePath $bak -Encoding UTF8
    if (-not $WhatIf) { Remove-ItemProperty -Path $key -Name PendingFileRenameOperations -ErrorAction SilentlyContinue }
    Log ("  [待重启] 已清除 npcap 删除标记（备份：$bak）")
    return $true
}

function Get-Detection {
    $svc = @{}
    foreach ($n in $SC_NAMES) { $svc[$n] = Get-SvcState $n }

    $related = @(Get-PcapRelatedServices)
    $keyStates = [ordered]@{}
    foreach ($t in $REG_TARGETS) { $keyStates[$t] = Test-KeyState $t }

    $files = [ordered]@{}
    foreach ($k in $PATHS.Keys) { $files[$k] = Test-Path $PATHS[$k] }
    # 与应用加载候选一致：System32\Npcap\wpcap.dll 或 PATH 里的 wpcap.dll，任一在位即算兼容层可用
    $wpcapAny = ($files.Wpcap32 -or $files.WpcapNp)

    $pkgs = @(Get-NpcapDriverPackages)
    $unins = @(Get-NpcapUninstallEntries)
    $leigod = Get-LeiGodInfo
    $svcKeyWritable = Test-ServicesKeyWritable
    $vSys = Get-FileVersionStr $PATHS.Sys
    $vPacket = Get-FileVersionStr $PATHS.Packet32
    $vWpcap = Get-FileVersionStr $(if ($files.Wpcap32) { $PATHS.Wpcap32 } else { $PATHS.WpcapNp })
    $netcfg = @(Get-NpcapNetCfgComponents)
    $phys = Get-PhysicalPcapCount
    $pendingDelete = Test-NpcapPendingDelete

    # 服务停止时尝试拉起（只允许改动的模式）
    if ($svc['npcap'] -eq 'Stopped' -and -not $WhatIf -and $Mode -notin @('auto', 'check', 'diag')) {
        & sc.exe start 'npcap' 2>&1 | Out-Null
        Start-Sleep -Seconds 2
        $svc['npcap'] = Get-SvcState 'npcap'
    }

    $reasons = New-Object System.Collections.Generic.List[string]
    $n = $svc['npcap']
    if ($n -ne 'MISSING') {
        $img = Get-SvcImagePath 'npcap'
        if ($img -match '(?i)(leigod|leishen|Program Files)') {
            $reasons.Add("npcap 服务被第三方占用：ImagePath = $img（雷神等加速器自带的驱动）")
        }
    }
    if ($n -eq 'BROKEN') { $reasons.Add('npcap 服务注册表键存在但 SCM 不可见：注册损坏') }
    if ($n -eq 'DENIED') { $reasons.Add('npcap 服务存在但 ACL 拒绝访问：注册表权限被改（安装器会报"服务已存在"）') }
    if ($n -eq 'MISSING') {
        if ($files.Sys -or $wpcapAny -or $files.Wpcap64 -or $files.Dir32) {
            $reasons.Add('驱动/DLL 文件残留但 npcap 服务不存在：安装失败残留')
        }
    } else {
        if (-not $files.Sys) { $reasons.Add('npcap 服务存在但 npcap.sys 缺失：半安装') }
        if ($n -notin @('Running', 'DENIED')) { $reasons.Add("npcap 服务无法运行（当前 $n）：驱动损坏或被阻止") }
        if ($n -eq 'Running' -and -not $wpcapAny) { $reasons.Add('服务在跑但 wpcap.dll 缺失：兼容层不完整') }
    }
    foreach ($extra in @('npcap_wifi', 'npcap_wfp')) {
        # 主服务在跑时，wifi/wfp 的孤立服务键不影响流量采集（Wi-Fi 走标准过滤组件）：
        # 只有主服务缺失时才把它们算作阻塞安装的残留。
        if ($svc[$extra] -eq 'BROKEN' -and $n -eq 'MISSING') { $reasons.Add("$extra 服务注册损坏") }
        if ($svc[$extra] -eq 'DENIED') { $reasons.Add("$extra 服务 ACL 拒绝访问") }
        if ($n -eq 'MISSING' -and $svc[$extra] -ne 'MISSING') {
            $reasons.Add("$extra 服务残留但 npcap 不存在：孤儿服务（安装器会因此报服务已存在）")
        }
    }
    if ($svc['npf'] -ne 'MISSING') { $reasons.Add('检测到 WinPcap 旧服务 npf：与 Npcap 冲突') }
    foreach ($r in $related) { $reasons.Add("发现指向 npcap/npf 驱动的其他服务：$r（会占用同名驱动）") }
    foreach ($t in $REG_TARGETS) {
        # 非管理员运行时 NetworkSetup2 天然不可读，只有管理员身份下 Denied 才是真问题
        if ($keyStates[$t] -eq 'Denied' -and $script:IsAdmin) { $reasons.Add("注册表键管理员不可读（ACL 被改）：$t") }
    }
    if ($vSys -and $vPacket) {
        $a = ($vSys -split '\.')[0..1] -join '.'
        $b = ($vPacket -split '\.')[0..1] -join '.'
        if ($a -ne $b) {
            $reasons.Add("版本混装：npcap.sys=$vSys 与 Packet.dll=$vPacket 不一致（安装被中断或残留旧驱动）")
        }
    }
    if ($svcKeyWritable -ne 'Yes' -and $script:IsAdmin) {
        $reasons.Add('Services 根键不可写：被安全软件/管理端锁定，任何驱动服务都无法创建')
    }
    if ($pkgs.Count -gt 0 -and $n -eq 'MISSING') { $reasons.Add("驱动仓库残留 $($pkgs.Count) 个 npcap 驱动包但服务不存在") }
    if ($unins.Count -gt 0 -and $n -eq 'MISSING') { $reasons.Add('存在 Npcap/WinPcap 卸载项但服务不存在：安装记录残留') }
    if ($pkgs.Count -ge 2) { $reasons.Add("驱动仓库存在 $($pkgs.Count) 个 npcap 驱动包（重复注入）") }
    if ($netcfg.Count -gt 0 -and $n -eq 'MISSING') {
        $reasons.Add("旧版网络组件残留（会阻塞安装 0x800700b7）：" + (($netcfg | ForEach-Object { $_.ComponentId }) -join ', '))
    }
    if ($n -eq 'Running' -and $phys -eq 0) {
        $reasons.Add('服务在跑但枚举不到物理网卡（只剩回环）：驱动绑定不完整')
    }
    if ($pendingDelete -and $n -eq 'Running') {
        $reasons.Add('待重启队列含「删除 npcap 驱动」的失败安装残留：重启会删掉当前可用驱动（运行 /repair 清除）')
    }

    [pscustomobject]@{
        Svc        = $svc
        Related    = $related
        KeyStates  = $keyStates
        Files      = $files
        Packages   = $pkgs
        Uninstall  = $unins
        LeiGod     = $leigod
        OtherAccel = @(Get-OtherAccelerators)
        NetCfgComponents = $netcfg
        PhysicalPcapCount = $phys
        PendingNpcapDelete = $pendingDelete
        Reasons    = $reasons
        RebootHints = @(Test-RebootPendingNow)
        SvcKeyWritable = $svcKeyWritable
        VerSys = $vSys
        VerPacket = $vPacket
        VerWpcap = $vWpcap
        NeedClean  = ($reasons.Count -gt 0)
        Healthy    = ($n -eq 'Running' -and $files.Sys -and $wpcapAny -and $svc['npf'] -eq 'MISSING' -and $phys -gt 0)
    }
}

function Show-Report($d) {
    Log '---------- 检测结果 ----------'
    foreach ($name in $SC_NAMES) { Log ("服务 {0,-12}: {1}" -f $name, $d.Svc[$name]) }
    if ($d.Related.Count -gt 0) { Log ("其他关联服务  : {0}" -f ($d.Related -join ', ')) }
    Log ("驱动 npcap.sys : {0}" -f ([int]$d.Files.Sys))
    Log ("兼容 wpcap.dll : {0}  (System32={1} / Npcap目录={2})" -f ([int]($d.Files.Wpcap32 -or $d.Files.WpcapNp)), [int]$d.Files.Wpcap32, [int]$d.Files.WpcapNp)
    Log ("版本           : npcap.sys={0} / Packet.dll={1} / wpcap.dll(libpcap)={2}" -f `
            $(if ($d.VerSys) { $d.VerSys } else { '-' }), `
            $(if ($d.VerPacket) { $d.VerPacket } else { '-' }), `
            $(if ($d.VerWpcap) { $d.VerWpcap } else { '-' }))
    Log ("驱动仓库包     : {0} 个 {1}" -f $d.Packages.Count, (($d.Packages | ForEach-Object { "$($_.Published)($($_.Original))" }) -join ', '))
    Log ("卸载项         : {0} 个 {1}" -f $d.Uninstall.Count, (($d.Uninstall | ForEach-Object { "$($_.Name) $($_.Ver)" }) -join ', '))
    Log ("npcap 网络组件 : {0} 个 {1}" -f $d.NetCfgComponents.Count, (($d.NetCfgComponents | ForEach-Object { $_.ComponentId }) -join ', '))
    Log ("物理网卡枚举   : {0}" -f $(if ($d.PhysicalPcapCount -lt 0) { 'DLL 不可用' } else { "$($d.PhysicalPcapCount) 块" }))
    foreach ($t in $d.KeyStates.Keys) { Log ("注册表键 {0,-52}: {1}" -f $t, $d.KeyStates[$t]) }
    Log ("Services 键可写 : {0}" -f $d.SvcKeyWritable)
    Log ("待重启          : {0}" -f $(if ($d.RebootHints.Count -gt 0) { ($d.RebootHints -join '; ') } else { '无' }))
    Log ("雷神加速器     : 目录 {0} 个 / 进程 {1} 个" -f $d.LeiGod.Dirs.Count, $d.LeiGod.Processes.Count)
    if ($d.OtherAccel.Count -gt 0) { Log ("其他加速器/网络驱动: " + ($d.OtherAccel -join ' ; ')) }
    Log '------------------------------'
}

# ── 权限修复 ─────────────────────────────────────────────────────────
function Enable-Privileges {
    $asm = @'
using System;
using System.Runtime.InteropServices;
public class PrivUtil {
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool OpenProcessToken(IntPtr h, uint acc, out IntPtr tok);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool LookupPrivilegeValue(string sys, string name, out long luid);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool AdjustTokenPrivileges(IntPtr tok, bool dis, ref TOKPRIV1LUID newst, int len, IntPtr prev, IntPtr ret);
  [StructLayout(LayoutKind.Sequential, Pack=1)] public struct TOKPRIV1LUID { public int Count; public long Luid; public int Attr; }
  public static void Enable(string priv) {
    IntPtr th = IntPtr.Zero;
    TOKPRIV1LUID tp;
    tp.Count = 1; tp.Luid = 0; tp.Attr = 2;
    if (!OpenProcessToken(System.Diagnostics.Process.GetCurrentProcess().Handle, 0x28, out th)) return;
    if (!LookupPrivilegeValue(null, priv, out tp.Luid)) return;
    AdjustTokenPrivileges(th, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero);
  }
}
'@
    if (-not ([System.Management.Automation.PSTypeName]'PrivUtil').Type) { Add-Type -TypeDefinition $asm }
    [PrivUtil]::Enable('SeTakeOwnershipPrivilege')
    [PrivUtil]::Enable('SeBackupPrivilege')
    [PrivUtil]::Enable('SeRestorePrivilege')
    # 自检：用 HKLM\SECURITY（任何用户都无读权限）做探针，只申请 WRITE_OWNER 打开；
    # 能打开说明本进程确实持有 SeTakeOwnershipPrivilege（探测不改动任何东西）。
    $script:TakeOwnPriv = $false
    try {
        $probe = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SECURITY',
            [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree,
            [System.Security.AccessControl.RegistryRights]::TakeOwnership)
        if ($null -ne $probe) { $probe.Close(); $script:TakeOwnPriv = $true }
    } catch { }
}

# 取所有权 + 重置 DACL（Administrators/SYSTEM 完全控制，Users 只读）
# 返回 $true = 键可写
function Reset-KeyAcl([string]$sub) {
    # 实测教训（2026-10-28，用户机 NetworkSetup2）：
    # 该键连管理员都拒绝读取。若把 TakeOwnership 与 ReadPermissions 合并申请，
    # 由于 READ_CONTROL 被拒，整个打开请求会失败（报"不允许所请求的注册表访问权"）。
    # 正确做法：单独申请 WRITE_OWNER（SeTakeOwnershipPrivilege 可越过 DACL），
    # 成为所有者后 READ_CONTROL/WRITE_DAC 隐式授予，再重开改 DACL。
    $script:LastAclError = ''
    $admin = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')
    $system = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')
    $rw = [System.Security.AccessControl.RegistryRights]::ChangePermissions -bor
          [System.Security.AccessControl.RegistryRights]::ReadPermissions

    # 快路径：DACL 允许就直接改
    $k = $null
    try {
        $k = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($sub,
            [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree, $rw)
    } catch { $k = $null }

    if ($null -eq $k) {
        # 慢路径：只申请 WRITE_OWNER
        $k = $null
        try {
            $k = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($sub,
                [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree,
                [System.Security.AccessControl.RegistryRights]::TakeOwnership)
            if ($null -eq $k) { $script:LastAclError = '键不存在或无法打开'; return $false }
            $own = New-Object System.Security.AccessControl.RegistrySecurity
            $own.SetOwner($admin)
            $k.SetAccessControl($own)
            $k.Close()
            $k = $null
        } catch {
            if ($null -ne $k) { $k.Close() }
            $script:LastAclError = '取所有权失败：' + $_.Exception.InnerException.Message
            return $false
        }
        try {
            $k = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($sub,
                [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree, $rw)
        } catch {
            $script:LastAclError = '已取得所有权但仍无法重开（' + $_.Exception.InnerException.Message + '）'
            return $false
        }
    }

    if ($null -eq $k) { if (-not $script:LastAclError) { $script:LastAclError = '仍无 WRITE_DAC 权限' }; return $false }

    try {
        $acl = $k.GetAccessControl()
        $acl.ResetAccessRule((New-Object System.Security.AccessControl.RegistryAccessRule($admin, 'FullControl', 'ContainerInherit', 'None', 'Allow')))
        $acl.ResetAccessRule((New-Object System.Security.AccessControl.RegistryAccessRule($system, 'FullControl', 'ContainerInherit', 'None', 'Allow')))
        $k.SetAccessControl($acl)
        $k.Close()
        return $true
    } catch {
        $k.Close()
        $script:LastAclError = '写 DACL 失败：' + $_.Exception.InnerException.Message
        return $false
    }
}

function Invoke-AclFix($d, [switch]$Silent) {
    if ($WhatIf) { Log '[WhatIf] 将修复以上注册表键权限（取所有权 + 重置 DACL）'; return }
    if (-not $script:IsAdmin) { Log '[ACL] 需要管理员权限，跳过'; return }
    Enable-Privileges
    foreach ($t in $REG_TARGETS) {
        if ($d -and $d.KeyStates[$t] -eq 'Missing') { continue }
        $script:LastAclError = ''
        $ok = Reset-KeyAcl $t
        if ($ok) { Log "  [ACL] 已重置为 Administrators/SYSTEM 完全控制：$t" }
        else { Log "  [ACL] 修复失败：$t（$($script:LastAclError)）" }
    }
}

# ── 删除（带校验与重试）─────────────────────────────────────────────
function Remove-SvcKey([string]$name) {
    & sc.exe stop $name 2>&1 | Out-Null
    $del = (& sc.exe delete $name 2>&1) -join ' '
    $key = "HKLM:\SYSTEM\CurrentControlSet\Services\$name"
    if (Test-Path $key -ErrorAction SilentlyContinue) {
        Remove-Item $key -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path $key -ErrorAction SilentlyContinue) {
        # ACL 拒绝时先重置再删
        if (Reset-KeyAcl "SYSTEM\CurrentControlSet\Services\$name") {
            Remove-Item $key -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    $gone = -not (Test-Path $key -ErrorAction SilentlyContinue) -and ((Get-SvcState $name) -eq 'MISSING')
    return [pscustomobject]@{ Name = $name; Gone = $gone; Detail = ($del -replace '\s+', ' ') }
}

# ── 清理 ─────────────────────────────────────────────────────────────
function Invoke-Clean($d) {
    $script:DidDeleteSvc = $false
    Log '---------- 清理 ----------'
    if (-not $script:IsAdmin -and -not $WhatIf) { Log '[中止] 清理需要管理员权限。请右键以管理员身份运行本工具。'; return $null }

    # 1) 结束会占用驱动/会重建驱动的进程
    foreach ($pn in @('leigod', 'leigod_launcher', 'loy-showdown-desktop', 'Wireshark', 'dumpcap', 'tshark')) {
        $procs = @(Get-Process -Name $pn -ErrorAction SilentlyContinue)
        if ($procs.Count -eq 0) { continue }
        if ($WhatIf) { Log "[WhatIf] 结束进程 $pn（$($procs.Count) 个）" }
        else {
            $procs | Stop-Process -Force -ErrorAction SilentlyContinue
            Log "  [进程] 已结束 $pn（$($procs.Count) 个）"
        }
    }

    # 2) ACL 优先修复（关键：否则下面的删除会静默失败）
    $anyDenied = @($d.KeyStates.Keys | Where-Object { $d.KeyStates[$_] -eq 'Denied' })
    if ($anyDenied.Count -gt 0) {
        Log '  [ACL] 检测到注册表键被锁定，先取所有权再清理...'
        Invoke-AclFix $d
        $d = Get-Detection
    }

    $results = @()

    # 3) 删除服务（含动态发现的关联服务）
    $targets = @($SC_NAMES) + @($d.Related)
    foreach ($n in ($targets | Select-Object -Unique)) {
        if ((Get-SvcState $n) -eq 'MISSING' -and -not (Test-Path "HKLM:\SYSTEM\CurrentControlSet\Services\$n" -ErrorAction SilentlyContinue)) {
            $results += [pscustomobject]@{ Item = "服务 $n"; Gone = $true; Detail = '本就不存在' }
            continue
        }
        if ($WhatIf) { Log "[WhatIf] sc stop / delete + 删键 $n"; continue }
        $r = Remove-SvcKey $n
        if ($r.Gone) { $script:DidDeleteSvc = $true }
        Log ("  [服务] {0} -> {1} {2}" -f $n, $(if ($r.Gone) { 'OK' } else { 'FAIL' }), $r.Detail)
        $results += [pscustomobject]@{ Item = "服务 $n"; Gone = $r.Gone; Detail = $r.Detail }
    }

    # 3b) 清非当前控制集里的 npcap 服务键（重启后可能切换控制集，导致"服务复活"）
    foreach ($path in @(Get-NpcapServicesInAllControlSets)) {
        if ($path -like 'CurrentControlSet*') { continue }
        $full = "HKLM:\SYSTEM\$path"
        if (-not (Test-Path $full -ErrorAction SilentlyContinue)) { continue }
        if ($WhatIf) { Log "[WhatIf] 删除其他控制集残留键 $full" }
        else {
            Remove-Item $full -Recurse -Force -ErrorAction SilentlyContinue
            Log ("  [控制集] 清理 {0} -> {1}" -f $path, $(if (Test-Path $full -ErrorAction SilentlyContinue) { 'FAIL' } else { 'OK' }))
        }
    }

    # 4) 删驱动/兼容层文件（失败重试一次）
    foreach ($k in $PATHS.Keys) {
        $p = $PATHS[$k]
        if (-not (Test-Path $p)) { continue }
        if ($WhatIf) { Log "[WhatIf] 删除 $p"; continue }
        Remove-Item $p -Recurse -Force -ErrorAction SilentlyContinue
        if (Test-Path $p) { Start-Sleep -Milliseconds 500; Remove-Item $p -Recurse -Force -ErrorAction SilentlyContinue }
        $gone = -not (Test-Path $p)
        Log ("  [文件] {0} -> {1}" -f $p, $(if ($gone) { 'OK' } else { 'FAIL（被占用/无权限）' }))
        $results += [pscustomobject]@{ Item = "文件 $p"; Gone = $gone; Detail = '' }
    }

    # 5) 驱动仓库包
    foreach ($p in $d.Packages) {
        if ($WhatIf) { Log "[WhatIf] pnputil /delete-driver $($p.Published) /uninstall /force"; continue }
        $o = (& pnputil.exe /delete-driver $p.Published /uninstall /force 2>&1) -join ' '
        $gone = -not (@(Get-NpcapDriverPackages | Where-Object { $_.Published -eq $p.Published }).Count -gt 0)
        Log ("  [驱动包] {0} -> {1} {2}" -f $p.Published, $(if ($gone) { 'OK' } else { 'FAIL' }), ($o -replace '\s+', ' '))
        $results += [pscustomobject]@{ Item = "驱动包 $($p.Published)"; Gone = $gone; Detail = ($o -replace '\s+', ' ') }
    }

    # 6) 卸载项
    foreach ($u in $d.Uninstall) {
        if ($WhatIf) { Log "[WhatIf] 删除卸载项 $($u.Key)"; continue }
        Remove-Item $u.Key -Recurse -Force -ErrorAction SilentlyContinue
        $gone = -not (Test-Path $u.Key)
        Log ("  [卸载项] {0} -> {1}" -f $u.Name, $(if ($gone) { 'OK' } else { 'FAIL' }))
        $results += [pscustomobject]@{ Item = "卸载项 $($u.Name)"; Gone = $gone; Detail = '' }
    }

    # 7) 最后再修一次 ACL（若仍有 Denied）
    $d2 = Get-Detection
    $stillDenied = @($d2.KeyStates.Keys | Where-Object { $d2.KeyStates[$_] -eq 'Denied' })
    if ($stillDenied.Count -gt 0 -and -not $WhatIf) {
        Log '  [ACL] 仍有键不可读，重试权限修复...'
        Invoke-AclFix $d2
    }

    return $results
}

# ── repair（2026-10-29 新增） ─────────────────────────────────────────
# 目标：把「不可流量采集」限缩为最小动作，并且**清理与安装绑定**：
#   1) 旧 netcfg 组件（阻塞安装 0x800700b7）→ 备份实例键 + netcfg -u
#   2) 拉起官方安装器 GUI（公开版不支持 /S，必须用户点选）
#   3) 装后按能力复检：服务 RUNNING + 非回环网卡 > 0
# 没有安装器就拒绝清理——否则清完不装，机器会从“半坏”变成“完全不可流量采集”。
function Invoke-Repair($d) {
    Log '---------- 修复 ----------'
    if (-not $script:IsAdmin -and -not $WhatIf) {
        Log '[中止] 修复需要管理员权限。请右键以管理员身份运行本工具。'
        return
    }
    if ($d.Healthy) {
        if ($d.PendingNpcapDelete) {
            Log '[1] 安装健康，但检测到失败安装的「开机删除驱动」残留'
            Clear-NpcapPendingDeleteOps | Out-Null
            Log '[完成] 已清除待重启删除标记：现在重启不会删掉数据组件。'
        } else {
            Log '[结论] 安装完整且服务运行中，无需修复。'
        }
        return
    }

    $script:installerExit = 'not-run'
    $inst = $Installer
    if (-not $inst) {
        # 自动查找（2026-10-30 实机反馈：用户只拿到 bat，工具报"未找到安装器"就中止）：
        # 同目录 -> 上级 assets/third_party -> 桌面 -> 下载目录。
        # 注意：桌面/下载都可能被重定向到别的盘（实机：桌面在 E:\桌面），
        # 所以 Downloads 走注册表 User Shell Folders 取真实路径，不用 %USERPROFILE%\Downloads。
        $here = Split-Path $PSCommandPath -Parent
        $dlReal = ''
        try {
            $dlReal = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders' -ErrorAction SilentlyContinue).'{374DE290-123F-4565-9164-39C4925E467B}'
            if ($dlReal) { $dlReal = [Environment]::ExpandEnvironmentVariables($dlReal) }
        } catch { }
        $dirs = @(
            $here,
            (Join-Path (Join-Path $here '..') 'assets/third_party'),
            (Join-Path $here 'assets/third_party'),
            [Environment]::GetFolderPath('Desktop'),
            [Environment]::GetFolderPath('MyDocuments'),
            $dlReal,
            (Join-Path $env:USERPROFILE 'Downloads')
        ) | Where-Object { $_ }
        $names = @('npcap-installer.exe', 'npcap-*.exe')
        foreach ($dir in $dirs) {
            if (-not (Test-Path $dir)) { continue }
            foreach ($n in $names) {
                $hit = @(Get-ChildItem -Path $dir -Filter $n -File -ErrorAction SilentlyContinue |
                         Sort-Object LastWriteTime -Descending | Select-Object -First 1)
                if ($hit.Count -gt 0) {
                    $inst = $hit[0].FullName
                    Log ("[自动查找] 找到安装器：{0}" -f $inst)
                    break
                }
            }
            if ($inst) { break }
        }
    }
    if ((-not $inst) -or (-not (Test-Path $inst))) {
        # 本地找不到就尝试从官方源自动下载（2026-10-30：用户机器上没有任何安装包，
        # 只靠"让他自己下载"会反复卡在这一步）。下载到 TEMP，校验大小与签名后使用。
        Log '[自动下载] 本地未找到安装器，尝试从 npcap.com 下载官方安装包...'
        $dlDir = Join-Path $env:TEMP 'npcap_download'
        try { New-Item -ItemType Directory -Force -Path $dlDir | Out-Null } catch { }
        # 只用 npcap.com 官方域名（HTTPS）；优先 1.90，退回 1.89。
        $urls = @(
            'https://npcap.com/dist/npcap-1.90.exe',
            'https://npcap.com/dist/npcap-1.89.exe'
        )
        foreach ($u in $urls) {
            $out = Join-Path $dlDir (($u -split '/')[-1])
            Log ("     尝试下载：{0}" -f $u)
            try {
                # 显式 TLS1.2（PS 5.1 默认可能协商失败）
                [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
                Invoke-WebRequest -Uri $u -OutFile $out -UseBasicParsing -TimeoutSec 180 -ErrorAction Stop
                $sz = (Get-Item $out).Length
                if ($sz -gt 500KB) {
                    $sig = Get-AuthenticodeSignature $out
                    Log ("     下载完成：{0}（{1:N1} MB，签名状态 {2}）" -f $out, ($sz / 1MB), $sig.Status)
                    if ($sig.Status -eq 'Valid') { $inst = $out; break }
                    Log '     签名校验未通过，丢弃该文件'
                    Remove-Item $out -Force -ErrorAction SilentlyContinue
                } else {
                    Log '     文件过小，疑似下载失败，丢弃'
                    Remove-Item $out -Force -ErrorAction SilentlyContinue
                }
            } catch {
                Log ('     下载失败：' + $_.Exception.Message)
            }
        }
    }
    if ((-not $inst) -or (-not (Test-Path $inst))) {
        Log '[中止] 未找到安装器且自动下载失败：清理旧组件后机器会失去流量采集能力，本工具不会只清不装。'
        Log ''
        Log '请任选一种方式补齐安装包，然后重新运行本工具（菜单选 1 或 /repair）：'
        Log '  A) 用浏览器打开 https://npcap.com/ 下载官方安装包，存到「下载」文件夹即可（本工具会自动找到）；'
        Log '  B) 把 npcap-installer.exe 放到本 bat 同一个文件夹；'
        Log '  C) 直接把安装包文件拖到 npcap_repair.bat 图标上松手。'
        return
    }
    Log ("[1] 使用安装器：{0}" -f $inst)

    # 0) 结束会阻塞安装/会重建驱动的进程
    #    - loy-showdown-desktop 持有 System32\Npcap\wpcap.dll => 安装器覆盖必失败
    #    - 加速器进程（雷神/海豚等）会在安装期间重建自己的 npcap 服务
    $killed = @()
    foreach ($pn in @('loy-showdown-desktop', 'leigod', 'leigod_launcher', 'Dolphin', 'DolphinDaemon', 'NetworkDaemon', 'Wireshark', 'dumpcap', 'tshark')) {
        $procs = @(Get-Process -Name $pn -ErrorAction SilentlyContinue)
        if ($procs.Count -eq 0) { continue }
        if ($WhatIf) { Log "[WhatIf] 结束进程 $pn（$($procs.Count) 个）" }
        else {
            $procs | Stop-Process -Force -ErrorAction SilentlyContinue
            $killed += "$pn($($procs.Count))"
        }
    }
    if ($killed.Count -gt 0) { Log ("[0] 已结束占用进程：{0}（修复完成后请手动重新打开本应用）" -f ($killed -join ', ')) }
    Start-Sleep -Seconds 1

    # 0b) 服务处于 Pending 时安装器会挂死：直接要求重启，不做无效安装
    $pendingSvc = ''
    foreach ($n in @('npcap', 'npcap_wifi', 'npcap_wfp')) {
        $null = & sc.exe query $n 2>&1
        if ($LASTEXITCODE -ne 0) { continue }
        $q = (& sc.exe query $n 2>&1) -join ' '
        if ($q -match 'PENDING') { $pendingSvc = $n; break }
    }
    if ($pendingSvc) {
        Log ("[停止] 服务 {0} 处于 Pending 状态：必须重启电脑后再修复（不重启安装器会挂死/失败）。本次不做任何改动。" -f $pendingSvc)
        return
    }

    # 0b2) 清理「服务键在、SCM 里没有」的 BROKEN 残留（2026-10-30 实机：截图显示 npcap=BROKEN）。
    #      这种空壳键会让安装器创建服务时撞 0x800700b7；sc delete 对它是 1060 无效，必须直接删键。
    $brokenSvc = @()
    foreach ($n in @('npcap', 'npcap_wifi', 'npcap_wfp', 'npf')) {
        if ($d.Svc[$n] -eq 'BROKEN') { $brokenSvc += $n }
    }
    if ($brokenSvc.Count -gt 0) {
        Log ("[0b2] 清理空壳服务键（SCM 中不存在）：{0}" -f ($brokenSvc -join ', '))
        foreach ($n in $brokenSvc) {
            if ($WhatIf) { Log ("     [WhatIf] 删除 Services\{0}" -f $n); continue }
            $r = Remove-SvcKey $n
            Log ("     {0} -> {1} {2}" -f $n, $(if ($r.Gone) { 'OK' } else { 'FAIL' }), $r.Detail)
        }
        Start-Sleep -Seconds 1
    }

    # 0c) NetworkSetup2 权限被锁时，Npcap 的网卡过滤驱动绑定必失败（安装器随后整体回滚）
    #     截图实证（2026-10-30）：该键 Denied + 后续必然 0x800700b7 或装完抓不到包。
    $net2 = $d.KeyStates['SYSTEM\CurrentControlSet\Control\NetworkSetup2']
    if ($net2 -eq 'Denied') {
        Log '[0c] NetworkSetup2 管理员不可读，先修复权限（否则驱动装上也绑不到网卡）'
        Invoke-AclFix $d
        $d = Get-Detection
        $net2 = $d.KeyStates['SYSTEM\CurrentControlSet\Control\NetworkSetup2']
        Log ("     NetworkSetup2 当前状态：{0}" -f $net2)
        if ($net2 -eq 'Denied') {
            Log '[停止] 权限仍被锁：多为安全软件/管理端在保护注册表，清理无意义。'
            Log '       请先退出或卸载这类软件（含加速器自带驱动保护），或进「安全模式」再运行本工具。'
            return
        }
    }

    # 0d) 驱动仓库里残留多个 npcap 驱动包（截图实证：oem78.inf / oem94.inf 两个）
    #     安装器复用旧包会导致版本混装、装完仍不可用；先删干净再装。
    $dupPkgs = @($d.Packages | Where-Object { $_ -and $_.Published })
    if ($dupPkgs.Count -gt 0) {
        Log ("[0d] 清理驱动仓库中的 npcap 驱动包（{0} 个）：{1}" -f $dupPkgs.Count, (($dupPkgs | ForEach-Object { $_.Published }) -join ', '))
        foreach ($pk in $dupPkgs) {
            if ($WhatIf) { Log ("     [WhatIf] pnputil /delete-driver {0} /uninstall /force" -f $pk.Published); continue }
            $o = (& pnputil.exe /delete-driver $pk.Published /uninstall /force 2>&1) -join ' '
            Log ("     pnputil 删除 {0} -> {1}" -f $pk.Published, ($o -replace '\s+', ' '))
        }
        Start-Sleep -Seconds 1
    }

    # 0e) 上次失败安装留下的"开机删除 npcap 驱动"队列：不清掉，下次重启会把刚装好的驱动删掉
    if ($d.PendingNpcapDelete) {
        Log '[0e] 清除「待重启删除 npcap 驱动」残留（否则重启后驱动会消失）'
        Clear-NpcapPendingDeleteOps | Out-Null
    }

    # 1) 旧网络组件（固定实例 ID 撞车的根因）
    $comps = @($d.NetCfgComponents | Where-Object { $_ -and $_.ComponentId })
    if ($comps.Count -gt 0) {
        $backup = Join-Path $env:TEMP ('npcap_component_backup_' + (Get-Date -Format 'yyyyMMdd_HHmmss'))
        try { New-Item -ItemType Directory -Force -Path $backup | Out-Null } catch { }
        Log ("[1] 清理旧网络组件：{0}" -f (($comps | ForEach-Object { $_.ComponentId }) -join ', '))
        foreach ($c in $comps) {
            $leaf = Split-Path $c.Key -Leaf
            $hk = $c.Key -replace '^Microsoft\.PowerShell\.Core\\Registry::', ''
            & reg.exe export $hk (Join-Path $backup ($leaf.Trim('{', '}') + '.reg')) /y 2>&1 | Out-Null
            $out = (& netcfg.exe -u $c.ComponentId 2>&1) -join ' '
            Log ("    netcfg -u {0} -> {1}" -f $c.ComponentId, $out)
            Start-Sleep -Seconds 1
        }
        Log ("     备份目录：{0}" -f $backup)
    } else {
        Log '[1] 无旧网络组件残留'
    }

    # 2) 安装器 GUI
    Log ("[2] 启动安装器（GUI）：{0}" -f $inst)
    Log '    请在向导里勾选「WinPcap API-compatible Mode」，不要勾「仅管理员」。'
    $script:installerExit = 'not-run'
    try {
        $p = Start-Process -FilePath $inst -PassThru -Wait -ErrorAction Stop
        $script:installerExit = [string]$p.ExitCode
        Log ("    安装器退出码：{0}（0=成功 2=用户取消 其它=安装器报错）" -f $p.ExitCode)
    } catch {
        $script:installerExit = 'launch-failed'
        Log ('    安装器启动失败：' + $_.Exception.Message)
    }
    Start-Sleep -Seconds 2

    # 2b) 用户在向导里取消（退出码 2）：此时旧组件已被清理、驱动为空，
    #     机器处于「完全无法流量采集」状态——必须给最强提示，并说明如何恢复（2026-10-30 实机）。
    if ("$script:installerExit" -eq '2') {
        Log ''
        Log '================ 需要你继续操作 ================'
        Log '你在 Npcap 安装向导里点了「取消」，安装没有完成。'
        Log '注意：清理步骤已经执行，这台电脑现在没有任何流量采集驱动，助手会一直抓不到包。'
        Log ''
        Log '请重新运行本工具（菜单选 1），在 Npcap 向导里一路点「Next / Install」装完；'
        Log '安装时务必勾选 "Install Npcap in WinPcap API-compatible Mode"。'
        Log '=============================================='
        Log ''
    }

    # 3) 能力复检（不是“装完就算成功”）
    $after = Get-Detection
    Show-Report $after
    Log ''
    if ($after.Healthy) {
        if ($after.PendingNpcapDelete) { Clear-NpcapPendingDeleteOps | Out-Null }
        Log '[完成] 修复成功：服务运行中且能枚举到物理网卡。'
    } else {
        Log '[未完成] 修复后仍不可用。'
        # 逐项给出"卡在哪一步"的判据，避免用户只看到一句失败无从下手
        Log ''
        Log '—— 失败定位（按此顺序判断）——'
        Log ("  1) 安装器是否真的装完：退出码 = {0}（0=成功 2=用户取消 其它=安装器报错）" -f $script:installerExit)
        Log ("  2) 驱动服务状态 = {0}（需 RUNNING）" -f $after.Svc['npcap'])
        Log ("  3) 可流量采集网卡数 = {0}（需 >0；-1 = wpcap.dll 加载失败）" -f $after.PhysicalPcapCount)
        Log ("  4) 旧网络组件残留 = {0} 个（需 0；未清干净会继续阻塞安装）" -f $after.NetCfgComponents.Count)
        if ($after.RebootHints.Count -gt 0) {
            Log ("  5) 待重启操作：{0}" -f ($after.RebootHints -join '; '))
            Log '     → 请重启电脑后再运行一次 /repair（安装无法越过待重启状态）。'
        }
        if ($after.PendingNpcapDelete) {
            Log '  6) 待重启队列里仍有"删除 npcap 驱动"条目 → 重启会删掉驱动，请先运行 /repair 清理。'
        }
        Log ''
        Log '  若安装器退出码非 0 或 2：多半是杀软/加速器拦截驱动安装 → 退出这些软件后重跑 /repair。'
        Log '  若第 2/3 项仍不达标且第 4 项为 0：请运行 /diag 并把桌面报告发回（含 setupapi 与事件日志）。'
    }
}

# ── diag ─────────────────────────────────────────────────────────────
# NetworkSetup2 里的 LWF 过滤器登记（判断驱动是否绑定到网卡）
function Get-NpcapFilterBindings {
    $hits = @()
    try { $f = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Control\NetworkSetup2\Filters') } catch { return $hits }
    if ($null -eq $f) { return $hits }
    foreach ($g in $f.GetSubKeyNames()) {
        $gk = $null
        try { $gk = $f.OpenSubKey($g) } catch { $gk = $null }
        if ($null -eq $gk) { continue }
        $blob = @()
        foreach ($vn in $gk.GetValueNames()) {
            try { $blob += "$vn=$($gk.GetValue($vn))" } catch { }
        }
        $text = ($blob -join ';')
        if ($text -match '(?i)npcap') { $hits += "$g :: $text" }
        $gk.Close()
    }
    $f.Close()
    return $hits
}

# 安装器回滚后补救：文件已在位，只缺服务 → 手动补建并尝试启动
function Invoke-Stitch {
    Log '---------- 手动补建 npcap 服务 ----------'
    if (-not $script:IsAdmin -and -not $WhatIf) { Log '[中止] 需要管理员权限。'; return }
    $sys = "$env:SystemRoot\System32\drivers\npcap.sys"
    if (-not (Test-Path $sys)) {
        Log '[中止] 没找到 npcap.sys。请先运行官方安装器（让它把文件装进来），失败后再用本项。'
        return
    }
    $ver = (Get-Item $sys).VersionInfo.FileVersion
    Log "  发现驱动文件：$sys（版本 $ver）"

    $state = Get-SvcState 'npcap'
    if ($state -eq 'Running') { Log '[跳过] npcap 服务已在运行，无需补建。'; return }
    if ($state -ne 'MISSING') {
        Log "  当前服务状态：$state，先清理旧条目..."
        if (-not $WhatIf) {
            & sc.exe stop 'npcap' 2>&1 | Out-Null
            & sc.exe delete 'npcap' 2>&1 | Out-Null
            Start-Sleep -Seconds 1
        }
    }

    if ($WhatIf) { Log '[WhatIf] sc create npcap type= kernel start= system error= normal group= NDIS binPath= <sys>'; return }

    $o1 = (& sc.exe create 'npcap' 'type=' 'kernel' 'start=' 'system' 'error=' 'normal' 'group=' 'NDIS' 'binPath=' $sys 'DisplayName=' 'Npcap Packet Driver (NPCAP)' 2>&1) -join ' '
    Log ("  [sc create] " + ($o1 -replace '\s+', ' '))
    Start-Sleep -Milliseconds 500
    $o2 = (& sc.exe start 'npcap' 2>&1) -join ' '
    Log ("  [sc start ] " + ($o2 -replace '\s+', ' '))
    $after = Get-SvcState 'npcap'
    Log "  补建后状态：$after"
    if ($after -eq 'Running') {
        Log '[完成] 服务已补建并成功启动。'
        Log '       请回悬浮助手点「重新检测」；若「协议采集」仍降级，说明驱动没绑定到网卡'
        Log '       （看本工具日志的 LWF 绑定条目数是否为 0），那就需要在「安全模式」下重跑官方安装器完成绑定。'
    } else {
        Log '[失败] 服务建了但起不来。看上面 sc start 的错误码：'
        Log '       577 = 驱动签名不被信任（安装包损坏或被改，请从 npcap.com 重新下载）'
        Log '       1275 或其他 = 驱动被阻止加载（安全软件 / 内核隔离）'
    }
}

function Invoke-Diag($d) {
    $stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
    $desktop = [Environment]::GetFolderPath('Desktop')
    if (-not $desktop -or -not (Test-Path $desktop)) { $desktop = $env:TEMP }
    $file = Join-Path $desktop "npcap_diag_$stamp.txt"
    $out = New-Object System.Collections.Generic.List[string]

    $out.Add('===== Npcap 诊断报告 =====')
    $out.Add("时间：$(Get-Date)")
    $out.Add("管理员：$($script:IsAdmin)")
    $out.Add("工具版本：v3")
    $os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
    if ($os) { $out.Add("系统：$($os.Caption) $($os.Version) build $($os.BuildNumber)") }
    $out.Add('')
    $out.Add('--- 安全软件（SecurityCenter2）---')
    $av = Get-CimInstance -Namespace 'root/SecurityCenter2' -ClassName AntiVirusProduct -ErrorAction SilentlyContinue
    if ($av) { $av | ForEach-Object { $out.Add("AV：$($_.displayName) state=$($_.productState)") } } else { $out.Add('AV：（查询不到）') }
    $out.Add('')
    $out.Add('--- 服务 / 驱动 ---')
    foreach ($n in ($SC_NAMES + $d.Related)) {
        $out.Add("[svc] $n = $(Get-SvcState $n)  ImagePath=$(Get-SvcImagePath $n)")
    }
    $out.Add('')
    $out.Add('--- 服务创建探针（复现安装器那一步，创建后立即删除）---')
    if (-not $script:IsAdmin) {
        $out.Add('（非管理员，跳过探针）')
    } else {
        $rand = 'npcap_probe_' + (Get-Random -Maximum 99999)
        $pc = Test-ServiceCreate $rand
        $out.Add("随机名探针 $($pc.Name)：create=$($pc.CreateExit) delete=$($pc.DeleteExit) :: $($pc.Output)")
        if ((Get-SvcState 'npcap') -eq 'MISSING') {
            $pn = Test-ServiceCreate 'npcap'
            $out.Add("同名探针 npcap：create=$($pn.CreateExit) delete=$($pn.DeleteExit) :: $($pn.Output)")
            if ($pn.CreateExit -ne 0) {
                $out.Add('  => 结论：连空手创建 npcap 服务都失败 => 服务名被系统级拦截（安全软件/管理端/残留待重启）')
            } else {
                $out.Add('  => 结论：npcap 服务名可以正常创建 => 安装器失败另有原因（需看 setupapi 与事件日志）')
            }
        } else {
            $out.Add('（npcap 服务当前存在，跳过同名探针以免干扰）')
        }
    }
    $out.Add('')
    $out.Add('--- 所有控制集中的 npcap 服务残留 ---')
    $allcs = @(Get-NpcapServicesInAllControlSets)
    if ($allcs.Count -eq 0) { $out.Add('（无）') } else { $allcs | ForEach-Object { $out.Add($_) } }
    $out.Add('')
    $out.Add('--- 安装源目录 C:\Program Files\Npcap（官方安装器从这里取文件）---')
    $src = "$env:ProgramFiles\Npcap"
    if (Test-Path $src) {
        Get-ChildItem $src -File -ErrorAction SilentlyContinue | Where-Object { $_.Extension -in '.sys','.inf','.cat' } |
            ForEach-Object {
                $out.Add(("  {0}  版本={1}  大小={2}  修改={3}" -f $_.Name, $_.VersionInfo.FileVersion, $_.Length, $_.LastWriteTime))
            }
    } else { $out.Add('  （目录不存在）') }
    $out.Add('')
    $out.Add('--- 驱动签名校验（Status=Valid 正常；HashMismatch=文件与目录签名不符，说明被改过）---')
    foreach ($f in @("$env:ProgramFiles\Npcap\npcap.sys", "$env:SystemRoot\System32\drivers\npcap.sys", "$env:ProgramFiles\Npcap\npcap.cat")) {
        if (-not (Test-Path $f)) { $out.Add("  $f ：不存在"); continue }
        try {
            $s = Get-AuthenticodeSignature $f
            $signer = if ($s.SignerCertificate) { $s.SignerCertificate.Subject } else { '-' }
            $out.Add("  $f")
            $out.Add("     Status=$($s.Status)  颁发者=$signer")
        } catch { $out.Add("  $f ：签名读取失败") }
    }
    $out.Add('')
    $out.Add('--- netcfg 网络组件（0x800700b7 的直接判据）---')
    $compsDiag = @(Get-NpcapNetCfgComponents)
    if ($compsDiag.Count -eq 0) { $out.Add('  （无 npcap 相关组件）') }
    foreach ($c in $compsDiag) {
        $infName = [string]$c.InfPath
        $infOk = $false
        if ($infName) { $infOk = Test-Path (Join-Path (Join-Path $env:SystemRoot 'INF') $infName) }
        $out.Add(("  组件 {0}  InfPath={1}  驱动包存在={2}" -f $c.ComponentId, $infName, $infOk))
        $out.Add(("     注册表：" + $c.Key))
    }
    $out.Add('  判读：ComponentId 在但 InfPath 文件缺失 / 服务不存在 => 残留，会阻塞安装（转 0x800700b7）')
    $out.Add('')
    $out.Add('--- 待重启队列中的 npcap 条目（重启会删/换这些文件）---')
    $pfroRaw = $null
    try { $pfroRaw = @((Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name PendingFileRenameOperations -ErrorAction SilentlyContinue).PendingFileRenameOperations) } catch { }
    if (-not $pfroRaw -or $pfroRaw.Count -eq 0) {
        $out.Add('  （无 PendingFileRenameOperations）')
    } else {
        $hitN = 0
        for ($i = 0; $i -lt $pfroRaw.Count; $i += 2) {
            $src = [string]$pfroRaw[$i]
            $dst = ''
            if ($i + 1 -lt $pfroRaw.Count) { $dst = [string]$pfroRaw[$i + 1] }
            if (($src + ' ' + $dst) -match '(?i)npcap') {
                $hitN++
                $kind = if ($dst -eq '') { '删除' } else { '重命名/替换' }
                $out.Add(("  [{0}] {1} -> {2}" -f $kind, $src, $(if ($dst -eq '') { '(无目标=删除)' } else { $dst })))
            }
        }
        if ($hitN -eq 0) { $out.Add('  （有队列项，但无 npcap 相关条目）') }
        else { $out.Add(("  判读：以上 {0} 条会在下次重启时执行；若是「删除」型，重启后驱动会消失" -f $hitN)) }
    }
    $out.Add('')
    $out.Add('--- LWF 绑定（NetworkSetup2 Filters 中的 npcap 条目）---')
    $bind = @(Get-NpcapFilterBindings)
    $out.Add("绑定条目数：$($bind.Count)")
    $bind | Select-Object -First 10 | ForEach-Object { $out.Add($_) }
    $out.Add('')
    $out.Add('--- 取所有权特权自检 ---')
    if ($script:IsAdmin -and -not $WhatIf) { Enable-Privileges }
    $out.Add("SeTakeOwnershipPrivilege：$(if ($script:IsAdmin) { if ($script:TakeOwnPriv) { '已持有' } else { '未持有' } } else { '未知（非管理员）' })")
    $out.Add('')
    $out.Add('--- Services 根键可写性 ---')
    $out.Add("可写：$($d.SvcKeyWritable)（No = 任何驱动安装都会失败）")
    $out.Add('')
    $out.Add('--- 注册表键状态 ---')
    foreach ($t in $d.KeyStates.Keys) { $out.Add("$t = $($d.KeyStates[$t])") }
    $out.Add('')
    $out.Add('--- 文件 ---')
    foreach ($k in $PATHS.Keys) { $out.Add("$k : $($PATHS[$k]) = $(Test-Path $PATHS[$k])") }
    if (Test-Path $PATHS.Sys) {
        $v = (Get-Item $PATHS.Sys -ErrorAction SilentlyContinue).VersionInfo.FileVersion
        $out.Add("npcap.sys 版本：$v")
    }
    $out.Add('')
    $out.Add('--- 驱动仓库 ---')
    foreach ($p in $d.Packages) { $out.Add("pkg：$($p.Published) 原始名 $($p.Original)") }
    $out.Add('')
    $out.Add('--- 卸载项 ---')
    foreach ($u in $d.Uninstall) { $out.Add("uninst：$($u.Name) $($u.Ver) @ $($u.Key)") }
    $out.Add('')
    $out.Add('--- 其他加速器 / 网络过滤驱动 ---')
    $d.OtherAccel | ForEach-Object { $out.Add($_) }
    if ($d.OtherAccel.Count -eq 0) { $out.Add('（无）') }
    $out.Add('')
    $out.Add('--- 雷神加速器 ---')
    $d.LeiGod.Dirs | ForEach-Object { $out.Add("dir：$_") }
    $d.LeiGod.Processes | ForEach-Object { $out.Add("proc：$_") }
    $out.Add('')
    $out.Add('--- 内存完整性 / 内核隔离（会阻止未签名驱动加载）---')
    try {
        $dg = Get-CimInstance -Namespace 'root\Microsoft\Windows\DeviceGuard' -ClassName Win32_DeviceGuard -ErrorAction Stop
        $out.Add("SecurityServicesRunning：$($dg.SecurityServicesRunning -join ',')（2=HVCI 内存完整性）")
        $out.Add("VirtualizationBasedSecurityStatus：$($dg.VirtualizationBasedSecurityStatus)")
    } catch { $out.Add('（查询不到 DeviceGuard）') }
    $out.Add('')
    $out.Add('--- 待重启标志 ---')
    $pfro = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name PendingFileRenameOperations -ErrorAction SilentlyContinue
    $out.Add("PendingFileRenameOperations：$(if ($pfro) { '存在（有文件待重启替换）' } else { '无' })")
    $out.Add("RebootPending：$(Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending')")
    $out.Add('')
    $out.Add('--- 最近 24 小时服务控制管理器 / 驱动相关事件 ---')
    try {
        $since = (Get-Date).AddHours(-24)
        $ev = Get-WinEvent -FilterHashtable @{ LogName = 'System'; StartTime = $since } -ErrorAction Stop |
            Where-Object { $_.ProviderName -match 'Service Control Manager' -or $_.Message -match 'npcap|npf' } |
            Select-Object -First 40
        if ($ev) {
            $ev | ForEach-Object {
                $m = ($_.Message -replace '\s+', ' ')
                $out.Add(("[{0}] id={1} {2} :: {3}" -f $_.TimeCreated, $_.Id, $_.ProviderName, $m.Substring(0, [Math]::Min(300, $m.Length))))
            }
        } else { $out.Add('（无相关事件）') }
    } catch { $out.Add("（事件日志读取失败：$($_.Exception.Message)）") }
    $out.Add('')
    $out.Add('--- setupapi.dev.log：最后一次 npcap 安装段（含错误行）---')
    $setupapi = "$env:SystemRoot\INF\setupapi.dev.log"
    if (Test-Path $setupapi) {
        $all = @(Get-Content $setupapi -Tail 20000 -ErrorAction SilentlyContinue)
        # 从最后一次 "Install network driver" 起截取，直到该段结束（下一个 >>> 之前）
        $start = -1
        for ($i = $all.Count - 1; $i -ge 0; $i--) {
            if ($all[$i] -match 'Install network driver') { $start = $i; break }
        }
        if ($start -lt 0) {
            for ($i = $all.Count - 1; $i -ge 0; $i--) {
                if ($all[$i] -match 'SetupCopyOEMInf.*?[Nn][Pp][Cc][Aa][Pp]') { $start = $i; break }
            }
        }
        if ($start -ge 0) {
            $seg = @()
            for ($i = $start; $i -lt $all.Count -and $seg.Count -lt 300; $i++) {
                if ($i -gt $start -and $all[$i] -match '^>>>') { break }
                $seg += $all[$i]
            }
            $seg | ForEach-Object { $out.Add($_) }
            # 单独把错误/警告行再摘一遍，免得分段截断漏掉关键行
            $out.Add('')
            $out.Add('--- 该段中的错误/警告行（! 开头或含 Error/失败）---')
            $seg | Where-Object { $_ -match '^\s*!|!!!|Error 0x|失败' } | ForEach-Object { $out.Add($_) }
        } else { $out.Add('（setupapi 中未找到 npcap 安装段）') }
    } else { $out.Add('（无 setupapi.dev.log）') }
    $out.Add('')
    $out.Add('--- 本工具日志 ---')
    if (Test-Path $LogPath) { $out.Add((Get-Content $LogPath -Raw -ErrorAction SilentlyContinue)) }

    try {
        $out | Out-File -FilePath $file -Encoding UTF8
        Log ("诊断报告已生成，位置：{0}" -f $file)
        Log '这个文件在你的「桌面」上（文件名以 npcap_diag_ 开头，图标是个记事本）——把它直接拖进聊天发回即可。'
        if (-not $desktop -or -not (Test-Path $desktop)) { Log '（桌面不可用，报告写在系统临时目录，请按上面完整路径查找）' }
    } catch { Log "诊断报告写入失败：$file" }
}

# ── 主流程 ───────────────────────────────────────────────────────────
Log '================================================'
Log '    Npcap 一键检测与清理 v3'
Log '================================================'
Log ''

if (-not $script:IsAdmin -and -not $WhatIf) {
    Log '[提示] 当前不是管理员：检测可用，清理会被拒绝。'
    Log '       请关闭本窗口，右键本工具 →「以管理员身份运行」。'
    Log ''
}

Log '[1] 检测 Npcap 状态...'
$d = Get-Detection
Show-Report $d
Log ''

if ($Mode -eq 'diag') {
    Invoke-Diag $d
    Save-Log
    return
}

if ($Mode -eq 'stitch') {
    Invoke-Stitch
    Save-Log
    Log ("日志文件（在桌面上，直接把这个文件发回即可）：{0}" -f $LogPath)
    return
}

if ($Mode -eq 'fixacl') {
    Log '[fixacl] 修复注册表权限...'
    if ($script:IsAdmin -and -not $WhatIf) { Enable-Privileges }
    Log ("  [自检] 取所有权特权(SeTakeOwnershipPrivilege)：{0}" -f $(if ($script:TakeOwnPriv) { '已持有' } else { '未持有（请确认以管理员运行）' }))
    Invoke-AclFix $d
    # 修完复检，给出明确结论（避免"看起来跑过了"却其实没修好）
    $after = Get-Detection
    $stillDenied = @($after.KeyStates.Keys | Where-Object { $after.KeyStates[$_] -eq 'Denied' })
    Log ''
    if ($stillDenied.Count -eq 0) {
        Log '[完成] 所有目标注册表键权限已恢复，现在可以直接安装 Npcap。'
    } else {
        Log '[WARN] 以下注册表键仍然管理员不可读：'
        $stillDenied | ForEach-Object { Log "   - $_" }
        if ($script:TakeOwnPriv) {
            Log '       特权已持有仍改不动 => 不是权限配置问题，是第三方程序在驱动层拦截注册表访问'
            Log '       （带自我保护的安全软件 / 网吧·单位管理端 / 还原类软件）。'
            Log '       处理办法：① 卸载或临时关闭该类软件；② 进「安全模式」再跑本工具（安全模式不加载第三方驱动）。'
        } else {
            Log '       未取得特权 => 请关闭窗口，右键本工具选「以管理员身份运行」。'
        }
        Log '       注意：NetworkSetup2 只影响装完后"绑定网卡"，不影响创建 npcap 服务；'
        Log '             若安装器报的是创建服务失败，可先重启再直接安装试一次。'
    }
    Save-Log
    Log ("日志文件（在桌面上，直接把这个文件发回即可）：{0}" -f $LogPath)
    return
}

if ($Mode -eq 'repair') {
    Invoke-Repair $d
    Save-Log
    Log ("日志文件（在桌面上，直接把这个文件发回即可）：{0}" -f $LogPath)
    return
}

if ($Mode -eq 'check' -or $Mode -eq 'auto') {
    if ($d.Healthy -and -not $d.PendingNpcapDelete) {
        Log '[结论] 安装完整且服务运行中，能力正常，无需处理。'
    } elseif ($d.NeedClean) {
        Log '[结果] 检测到残留/异常（只读检测，未做任何改动）：'
        $d.Reasons | ForEach-Object { Log "  - $_" }
        Log ''
        Log '[建议] 运行：npcap_repair.bat /repair "npcap-installer.exe 的路径"'
        Log '       /repair 会先 netcfg -u 清掉阻塞安装的旧组件，再拉起安装器并验证。'
        Log '       若没有安装器：请先从 https://npcap.com/ 下载，再跑 /repair。'
        Log '       （本工具不再默认自动清理：清理后若没装回去，机器会失去流量采集能力。）'
    } else {
        Log '[结论] 未安装 Npcap，也没有残留，可以直接运行安装器。'
    }
    if ($d.LeiGod.Processes.Count -gt 0) {
        Log '[提醒] 雷神加速器正在运行：它自带魔改 Npcap（服务名同为 npcap），会抢占/保护驱动。'
        Log '       官方安装前请先卸载或至少退出它，装好后再装回；不要点雷神里的「修复加速」。'
    } elseif ($d.LeiGod.Dirs.Count -gt 0) {
        Log '[提示] 发现雷神加速器残留目录（进程未运行）：一般不影响安装；'
        Log '       若安装/流量采集异常，再考虑卸载它后重装。'
    }
    Save-Log
    Log ("日志文件（在桌面上，直接把这个文件发回即可）：{0}" -f $LogPath)
    return
}

# clean（专家模式）：安全闸 + 必须绑定安装
if ($d.Healthy) {
    Log '[拒绝] 当前安装完整且服务运行中：清理会让机器失去流量采集能力，已中止。'
    Save-Log
    Log ("日志文件（在桌面上，直接把这个文件发回即可）：{0}" -f $LogPath)
    return
}
if (-not $WhatIf -and (-not $Installer -or -not (Test-Path $Installer))) {
    Log '[中止] 清理必须绑定安装器：本工具不会把机器留在"不可流量采集"状态。'
    Log '       请运行：npcap_repair.bat /repair "npcap-installer.exe 的路径"'
    Save-Log
    Log ("日志文件（在桌面上，直接把这个文件发回即可）：{0}" -f $LogPath)
    return
}
Log '[2] 检测到问题：'
$d.Reasons | ForEach-Object { Log "  - $_" }
Log ''
Log '将在 3 秒后开始彻底清理（按 Ctrl+C 取消）...'
if (-not $WhatIf) { Start-Sleep -Seconds 3 }

$results = Invoke-Clean $d

Log ''
Log '[3] 复检...'
$d2 = Get-Detection
Show-Report $d2

$fails = @()
if ($results) { $fails = @($results | Where-Object { -not $_.Gone }) }
$svcLeft = @($SC_NAMES + $d2.Related | Select-Object -Unique | Where-Object { (Get-SvcState $_) -ne 'MISSING' })

# npcap 本体残留（服务/文件/驱动包/卸载项），与"注册表权限"分开判定
$fileLeft = @($PATHS.Keys | Where-Object { $_ -ne 'Wpcap32' -and (Test-Path $PATHS[$_]) })
$pkgLeft = @(Get-NpcapDriverPackages)
$uninsLeft = @(Get-NpcapUninstallEntries)
$aclLeft = @($d2.KeyStates.Keys | Where-Object { $d2.KeyStates[$_] -eq 'Denied' })

Log ''
if ($svcLeft.Count -gt 0) {
    Log '[FAIL] 仍有 npcap 相关服务存在：'
    $svcLeft | ForEach-Object { Log "   - $_" }
    Log '       这些条目删不掉说明被第三方保护（雷神驱动保护 / 网维大师等管理软件 / 安全软件）。'
    Log '       处理顺序：① 卸载雷神加速器后重跑本工具；② 仍不行请进入「安全模式」运行本工具；'
    Log '       ③ 若这是网吧/单位电脑，请联系管理员（此类机器的网络注册表被管理端锁定，普通卸载装不上）。'
} elseif ($fileLeft.Count -gt 0 -or $pkgLeft.Count -gt 0 -or $uninsLeft.Count -gt 0) {
    Log '[FAIL] npcap 仍有残留未清干净：'
    if ($fileLeft.Count -gt 0) { Log ("   文件：" + ($fileLeft -join ', ')) }
    if ($pkgLeft.Count -gt 0) { Log ("   驱动包：" + (($pkgLeft | ForEach-Object { $_.Published }) -join ', ')) }
    if ($uninsLeft.Count -gt 0) { Log ("   卸载项：" + (($uninsLeft | ForEach-Object { $_.Name }) -join ', ')) }
    Log '       若文件删不掉请重启后重跑（驱动文件被占用时需重启释放）。'
} else {
    Log '[完成] npcap 服务 / 驱动 / 兼容层 / 驱动包 / 卸载项 均已清除。'
    if ($aclLeft.Count -gt 0) {
        Log ''
        Log '[WARN] 仍有注册表键管理员不可读（不影响装 Npcap，但会导致改网卡/网络配置异常）：'
        $aclLeft | ForEach-Object { Log "   - $_" }
        Log '       若安装 Npcap 仍失败或助手抓不到包，请单独跑一次：npcap_repair.bat /fixacl'
    }
    if ($d2.RebootHints.Count -gt 0 -and -not $script:DidDeleteSvc) {
        Log ''
        Log '[必须] 检测到系统存在待重启操作（' + ($d2.RebootHints -join '; ') + '）：'
        Log '       请先重启电脑再安装 Npcap，否则安装器会继续报 0x800700b7。'
    }
    if ($script:DidDeleteSvc) {
        Log ''
        Log '[必须] 本次删除了驱动服务：SCM 里可能仍留有待删除条目。'
        Log '       请先重启电脑，重启后再安装 Npcap。'
        Log '       不重启直接装，安装器仍会报 Failed to create the npcap service: 0x800700b7。'
    } elseif ($Installer -and (Test-Path $Installer) -and $script:IsAdmin -and -not $WhatIf) {
        Log "[4] 启动安装包：$Installer"
        Start-Process -FilePath $Installer
    } else {
        Log '       现在可以安装官方 Npcap 了。'
    }
}

if ($WhatIf) { Log ''; Log '[WhatIf] 以上为预演，未做任何实际改动。' }

Log ''
Log '后续步骤：'
Log '  1. 若上面报 FAIL 或提示需重启：先处理/重启，再安装 Npcap'
Log '  2. 安装时勾选 Install Npcap in WinPcap API-compatible Mode'
Log '  3. 装完回到悬浮助手点「重新检测」'
Log '  4. 在「详情与修复」把采集网卡从 \Device\NPF_Loopback 换成物理网卡'
Log '  5. 完全退出游戏客户端并重新登录，再进对局'
Log ''
Log "日志：$LogPath"
Save-Log
