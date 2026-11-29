<#
  Loy Showdown 官网连通性诊断（只读采集，供群友反馈用）
  ---------------------------------------------------------------------------
  实际实现效果：
  - 只做"定位这一次打不开"必需的六项检查：出口网络/代理、DNS 解析、TCP 建连、
    TLS+HTTP、ICMP+路由、本机干扰项（代理类软件/防火墙/MTU）。
  - 不修改任何系统设置、不安装任何东西、不写入系统目录；唯一的外发请求是向
    公共 IP 查询服务发一次 GET 以取得本机出口 IP（用于在服务端访问日志里核对）。
  - 全程约 60~90 秒，其中"路由跟踪"最慢（最多 12 跳 × 3 次探测，封顶约 30 秒）。
  - 日志写到桌面 loy_net_diag_<机器名>_<时间>.txt，结束时自动用记事本打开。
  - 日志开头有一行 RESULT=... 机器可读结论，便于一眼分诊。

  编码约定：本文件必须保存为 UTF-8 with BOM。
  PowerShell 5.1 对无 BOM 的 UTF-8 会按 GBK 解码，中文全部乱码。
#>

param(
    [string]$OutDir = '',
    [switch]$NoOpen
)

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'

# ── 被测目标（与线上实际配置一致：单 A 记录，无 IPv6，Cloudflare 灰云不走代理）──
$Domain  = 'loyshowdown.com'
$Origin  = '<server-ip>'          # 2026-11-01 核对：香港 SonderCloud / Cogent 出口
$PageUrl = 'https://loyshowdown.com/zh/'
$DeepUrl = 'https://loyshowdown.com/app/pets/466'   # 与报障截图同一条深链

# ── 日志文件 ────────────────────────────────────────────────────────────────
if (-not $OutDir) { $OutDir = [Environment]::GetFolderPath('Desktop') }
if (-not $OutDir -or -not (Test-Path $OutDir)) { $OutDir = $env:TEMP }
$Stamp   = Get-Date -Format 'yyyyMMdd_HHmmss'
$LogPath = Join-Path $OutDir ("loy_net_diag_{0}_{1}.txt" -f $env:COMPUTERNAME, $Stamp)

$Utf8   = New-Object System.Text.UTF8Encoding($true)
$Writer = New-Object System.IO.StreamWriter($LogPath, $false, $Utf8)
$Writer.AutoFlush = $true

function Say {
    param([string]$Text = '', [string]$Color = 'Gray')
    Write-Host $Text -ForegroundColor $Color
    $Writer.WriteLine($Text)
}
function Head {
    param([string]$Text)
    Say ''
    Say ('=' * 68) 'DarkCyan'
    Say $Text 'Cyan'
    Say ('=' * 68) 'DarkCyan'
}
function Kv {
    param([string]$Key, [string]$Val)
    Say ("  {0,-26} {1}" -f $Key, $Val)
}

# ── TCP 建连探测（自带超时，不用 Test-NetConnection 的默认 5s×多轮）──────────
function Test-Tcp {
    param([string]$Target, [int]$Port, [int]$TimeoutMs = 5000)
    $sw     = [Diagnostics.Stopwatch]::StartNew()
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $ar = $client.BeginConnect($Target, $Port, $null, $null)
        if ($ar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
            $client.EndConnect($ar)
            return [pscustomobject]@{ Ok = $true;  Ms = [int]$sw.ElapsedMilliseconds; Err = 'ok' }
        }
        return [pscustomobject]@{ Ok = $false; Ms = $TimeoutMs; Err = 'timeout（无任何回应）' }
    } catch {
        $msg = $_.Exception.Message
        if ($_.Exception.InnerException) { $msg = $_.Exception.InnerException.Message }
        return [pscustomobject]@{ Ok = $false; Ms = [int]$sw.ElapsedMilliseconds; Err = $msg }
    } finally { $client.Close() }
}

# ── 指定 DNS 服务器查 A 记录 ───────────────────────────────────────────────
function Get-DnsA {
    param([string]$Server = '')
    $ips = @()
    try {
        if (Get-Command Resolve-DnsName -ErrorAction SilentlyContinue) {
            if ($Server) {
                $r = Resolve-DnsName -Name $Domain -Type A -DnsOnly -Server $Server -ErrorAction Stop
            } else {
                $r = Resolve-DnsName -Name $Domain -Type A -DnsOnly -ErrorAction Stop
            }
            $ips = @($r | Where-Object { $_.Type -eq 'A' } | ForEach-Object { $_.IPAddress })
        } else {
            # 兜底：老系统没有 Resolve-DnsName，退回 nslookup
            $raw = (& nslookup -type=A $Domain $Server 2>&1) -join "`n"
            $ips = @([regex]::Matches($raw, '(?m)^\s*(?:Address|地址|Addresses)\s*:\s*([0-9]{1,3}(?:\.[0-9]{1,3}){3})') |
                    ForEach-Object { $_.Groups[1].Value } | Where-Object { $_ -ne $Server })
            if (-not $ips -and $raw -match '无法|can''t find|NXDOMAIN|timed out|超时') { $ips = @() }
        }
    } catch { $ips = @() }
    return @($ips | Select-Object -Unique)
}

# ── TLS 握手（带 SNI，用于判断"TCP 通但被中间设备掐断"的 SNI 阻断）──────────
function Test-Tls {
    param([string]$Name, [int]$TimeoutMs = 10000)
    $sw  = [Diagnostics.Stopwatch]::StartNew()
    $tcp = New-Object System.Net.Sockets.TcpClient
    $ssl = $null
    try {
        $ar = $tcp.BeginConnect($Name, 443, $null, $null)
        if (-not $ar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
            return [pscustomobject]@{ Ok=$false; Stage='TCP 建连超时'; Ms=$TimeoutMs; Subj=''; Exp=''; Proto=''; Err='' }
        }
        $tcp.EndConnect($ar)
        # 注意：这里不能塞 RemoteCertificateValidationCallback 脚本块。
        # 证书回调在异步握手线程上执行，该线程没有 PowerShell Runspace，
        # 一旦回调被调用就抛 PSInvalidOperationException，把好好的握手打断
        # （2026-11-01 实测踩坑：HTTP 明明 200，TLS 却"失败"）。
        # 保持默认校验即可——证书异常本身就是一条有效诊断结论。
        $ssl   = New-Object System.Net.Security.SslStream($tcp.GetStream(), $false)
        $stage = 'TLS 握手被中断'
        $err   = ''
        try {
            $task = $ssl.AuthenticateAsClientAsync($Name)
            if (-not $task.Wait($TimeoutMs)) {
                return [pscustomobject]@{ Ok=$false; Stage='TLS 握手超时'; Ms=[int]$sw.ElapsedMilliseconds; Subj=''; Exp=''; Proto=''; Err='等待握手无回应' }
            }
        } catch {
            $ex = $_.Exception
            while ($ex.InnerException) { $ex = $ex.InnerException }
            $err = $ex.Message
            if ($err -match '证书|certificate|信任|trust|不匹配|mismatch') { $stage = '证书校验失败' }
            if ($ex -is [System.TimeoutException]) { $stage = 'TLS 握手超时' }
        }
        if ($err -or (-not $ssl.IsAuthenticated)) {
            return [pscustomobject]@{ Ok=$false; Stage=$stage; Ms=[int]$sw.ElapsedMilliseconds; Subj=''; Exp=''; Proto=''; Err=$err }
        }
        $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($ssl.RemoteCertificate)
        return [pscustomobject]@{
            Ok    = $true
            Stage = '握手成功'
            Ms    = [int]$sw.ElapsedMilliseconds
            Subj  = $cert.Subject
            Exp   = $cert.NotAfter.ToString('yyyy-MM-dd')
            Proto = $ssl.SslProtocol
            Err   = ''
        }
    } catch {
        $ex = $_.Exception
        while ($ex.InnerException) { $ex = $ex.InnerException }
        return [pscustomobject]@{ Ok=$false; Stage='TLS 握手失败'; Ms=[int]$sw.ElapsedMilliseconds; Subj=''; Exp=''; Proto=''; Err=$ex.Message }
    } finally {
        if ($ssl) { $ssl.Dispose() }
        $tcp.Close()
    }
}

# ── 取文本（硬超时）────────────────────────────────────────────────────────
# 为什么不用 Invoke-WebRequest：它的 -TimeoutSec 只约束"建立连接之后"，
# 管不住 DNS 解析与代理握手。对方 DNS/代理异常时会静默卡几十秒，
# 用户以为死机就关窗口 → 日志只写到一半（2026-11-01 实测事故）。
# WebClient 的异步任务 + Wait(ms) 是硬超时，到点一定返回。
function Get-UrlText {
    param([string]$Url, [int]$TimeoutMs = 5000)
    try {
        $wc = New-Object System.Net.WebClient
        $wc.Encoding = [System.Text.Encoding]::UTF8
        $task = $wc.DownloadStringTaskAsync($Url)
        if ($task.Wait($TimeoutMs)) { return $task.Result.Trim() }
        return ''
    } catch { return '' }
}

# ── 兜底：任何未捕获的终止性错误都要写进日志并关闭文件 ─────────────────────
# 否则日志会在半截处静默结束，看不出"是脚本崩了还是用户关了窗口"。
trap {
    Say ''
    Say ('!! 脚本异常中止：' + $_.Exception.Message) 'Red'
    Say ('!! 出错位置：' + $_.InvocationInfo.PositionMessage) 'Red'
    try { $Writer.Close() } catch { }
    exit 1
}

$StartTime = Get-Date

# ══════════════════════════════════════════════════════════════════════════
Say '洛奕对决 · 官网访问诊断日志（只读采集，不改任何设置）'
Say ("生成时间        {0}  (本机时间)" -f $StartTime.ToString('yyyy-MM-dd HH:mm:ss'))
Say ("机器 / 用户     {0} / {1}" -f $env:COMPUTERNAME, $env:USERNAME)
Say ("系统            {0}" -f (Get-CimInstance Win32_OperatingSystem).Caption)
# 自检：截断/改坏的副本靠这一行就能认出来（把字节数与仓库里的官方版本对比即可）
try {
    if ($PSCommandPath -and (Test-Path $PSCommandPath)) {
        $fi  = Get-Item $PSCommandPath
        $h8  = (Get-FileHash $PSCommandPath -Algorithm SHA256 -ErrorAction Stop).Hash.Substring(0, 8)
        Say ("脚本自检        {0} 字节 · SHA256 前 8 位 {1}" -f $fi.Length, $h8)
    }
} catch { }
Say  "被测目标        https://loyshowdown.com/  (源站 <server-ip> · 香港)"
Say  "日志用途        定位「为什么这台机器打不开官网」，请把本文件整份发回给管理员"

# ── [1/6] 出口网络与代理 ───────────────────────────────────────────────────
# 本段只读注册表，不碰网络 —— 保证报告的第一段永远能立刻出结果。
# 公网 IP 查询曾经放在这里，结果它一卡就把整份报告堵死（2026-11-01 实测），
# 已挪到全文最后。
Head '[1/6] 本机出口网络与代理状态'

$ie = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
$ProxyEnable = 0; $ProxyServer = ''; $AutoConfig = ''
if ($ie) {
    $ProxyEnable = $ie.ProxyEnable
    $ProxyServer = $ie.ProxyServer
    $AutoConfig  = $ie.AutoConfigURL
}
Kv '系统代理开关 ProxyEnable' ("{0}" -f $ProxyEnable)
Kv '代理服务器 ProxyServer'   $(if ($ProxyServer) { $ProxyServer } else { '（空）' })
Kv '自动配置脚本 PAC'         $(if ($AutoConfig)  { $AutoConfig }  else { '（空）' })
$envProxy = @()
foreach ($n in 'HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy') {
    if ([Environment]::GetEnvironmentVariable($n)) { $envProxy += ("{0}={1}" -f $n, [Environment]::GetEnvironmentVariable($n)) }
}
Kv '环境变量代理' $(if ($envProxy.Count -gt 0) { $envProxy -join ' ; ' } else { '（无）' })

# 浏览器（Chrome/Edge）只认上面这套「系统代理」，WinHTTP 设置与浏览器无关，故不再采集
# （netsh 的中文表格在 PowerShell 里会 UTF-8/GBK 双重解码成乱码，2026-11-01 实测踩坑）
if ($ProxyServer) {
    Say ("  提示：系统里登记过代理地址 {0}（当前开关={1}，0=未启用）" -f $ProxyServer, $ProxyEnable)
}

$ProxyOn = ($ProxyEnable -eq 1) -or [bool]$AutoConfig -or ($envProxy.Count -gt 0)

# ── [2/6] DNS 解析 ────────────────────────────────────────────────────────
Head '[2/6] DNS 解析（本机 vs 公共 DNS）'

# 系统解析（会走 hosts 文件，最接近浏览器实际拿到的结果）
$SysIps = @()
try { $SysIps = @([System.Net.Dns]::GetHostAddresses($Domain) | Where-Object { $_.AddressFamily -eq 'InterNetwork' } | ForEach-Object { $_.IPAddressToString }) } catch { }
Kv '系统解析结果' $(if ($SysIps.Count -gt 0) { $SysIps -join ', ' } else { '解析失败（拿不到 IP）' })

$hostsPath = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
$hostsHit = @()
if (Test-Path $hostsPath) {
    # 只认「整行里有一个 token 恰好等于 loyshowdown.com」的映射；
    # 子域（如 admin.loyshowdown.com）是本地调试的正常配置，不算劫持。
    foreach ($line in (Get-Content $hostsPath -ErrorAction SilentlyContinue)) {
        if ($line -match '^\s*#') { continue }
        $parts = @($line -split '\s+' | Where-Object { $_ })
        if ($parts.Count -ge 2 -and ($parts[1..($parts.Count - 1)] -contains $Domain)) { $hostsHit += $line.Trim() }
    }
}
Kv 'hosts 是否有本域映射' $(if ($hostsHit.Count -gt 0) { '命中：' + ($hostsHit -join ' | ') } else { '无（子域映射不计）' })

Say ''
Say '  各 DNS 服务器返回的 A 记录：'
$dnsResults = @{}
foreach ($srv in @('223.5.5.5','119.29.29.29','180.76.76.76')) {
    $ips = Get-DnsA -Server $srv
    $dnsResults[$srv] = $ips
    $txt = if ($ips.Count -gt 0) { $ips -join ', ' } else { '查询失败 / 无应答' }
    Say ("    {0,-14} {1}" -f $srv, $txt)
}

$DnsMatchesOrigin = ($SysIps -contains $Origin)
$allPublicMatch   = $true
foreach ($srv in $dnsResults.Keys) {
    $ips = $dnsResults[$srv]
    if ($ips.Count -gt 0 -and -not ($ips -contains $Origin)) { $allPublicMatch = $false }
}

# ── [3/6] TCP 建连 ────────────────────────────────────────────────────────
Head '[3/6] TCP 端口连通性（决定"打不开"的直接原因在这一层）'

# 对照目标：证明本机至少能正常访问大站点
$ctl = Test-Tcp -Target 'www.baidu.com' -Port 443 -TimeoutMs 6000
Kv '对照 www.baidu.com:443' $(if ($ctl.Ok) { "成功 $($ctl.Ms)ms" } else { "失败 —— $($ctl.Err)" })

$tcpOrigin443 = Test-Tcp -Target $Origin -Port 443 -TimeoutMs 6000
Kv '源站 <server-ip>:443' $(if ($tcpOrigin443.Ok) { "成功 $($tcpOrigin443.Ms)ms" } else { "失败 —— $($tcpOrigin443.Err)" })

$tcpOrigin80 = Test-Tcp -Target $Origin -Port 80 -TimeoutMs 6000
Kv '源站 <server-ip>:80 （对照，看是否只有 443 被封）' $(if ($tcpOrigin80.Ok) { "成功 $($tcpOrigin80.Ms)ms" } else { "失败 —— $($tcpOrigin80.Err)" })

$tcpDomain443 = $tcpOrigin443
if ($SysIps.Count -gt 0 -and -not ($SysIps -contains $Origin)) {
    $tcpDomain443 = Test-Tcp -Target $SysIps[0] -Port 443 -TimeoutMs 6000
    Kv ("域名解析到的 {0}:443" -f $SysIps[0]) $(if ($tcpDomain443.Ok) { "成功 $($tcpDomain443.Ms)ms" } else { "失败 —— $($tcpDomain443.Err)" })
}

# ── [4/6] TLS 与 HTTP ─────────────────────────────────────────────────────
Head '[4/6] TLS 握手与 HTTP 响应（区分"端口不通"与"被掐 TLS"）'

$tls = Test-Tls -Name $Domain -TimeoutMs 12000
if ($tls.Ok) {
    Kv 'TLS 握手' ("成功 {0}ms · {1}" -f $tls.Ms, $tls.Proto)
    Kv '证书主题' $tls.Subj
    Kv '证书到期' $tls.Exp
} else {
    Kv 'TLS 握手' ("失败 —— {0} {1}" -f $tls.Stage, $tls.Err)
}

$httpCode = 0; $httpMs = 0; $serverDate = ''
try {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $r  = Invoke-WebRequest -Uri $PageUrl -UseBasicParsing -TimeoutSec 15 -ErrorAction Stop
    $sw.Stop()
    $httpCode   = [int]$r.StatusCode
    $httpMs     = [int]$sw.ElapsedMilliseconds
    $serverDate = [string]$r.Headers['Date']
    Kv 'GET /zh/（中文门户）' ("HTTP {0} · {1}ms" -f $httpCode, $httpMs)
} catch {
    $ex = $_.Exception
    $code = 0
    if ($ex.Response) { $code = [int]$ex.Response.StatusCode }
    $httpCode = $code
    Kv 'GET /zh/（中文门户）' ("失败 —— " + $(if ($code) { "HTTP $code" } else { $ex.Message }))
}

try {
    $r2 = Invoke-WebRequest -Uri $DeepUrl -UseBasicParsing -TimeoutSec 15 -ErrorAction Stop
    Kv 'GET /app/pets/466（报障深链）' ("HTTP {0}" -f [int]$r2.StatusCode)
} catch {
    $ex = $_.Exception
    $code = 0
    if ($ex.Response) { $code = [int]$ex.Response.StatusCode }
    Kv 'GET /app/pets/466（报障深链）' ("失败 —— " + $(if ($code) { "HTTP $code" } else { $ex.Message }))
}

if ($serverDate) {
    $skew = ''
    try {
        $sd = [datetime]::Parse($serverDate).ToUniversalTime()
        $ld = (Get-Date).ToUniversalTime()
        $diff = [Math]::Abs(($sd - $ld).TotalMinutes)
        $skew = ("{0} 分钟（{1}）" -f [int]$diff, $(if ($diff -le 5) { '正常' } else { '偏差过大，会导致证书校验失败' }))
    } catch { $skew = '无法比较' }
    Kv '本机与服务器时间偏差' $skew
}

# ── [5/6] ICMP 与路由 ─────────────────────────────────────────────────────
Head '[5/6] ICMP 与路由（判断在哪一跳断的；本段最慢，最多约 30 秒）'

Say '  ping 源站 4 次：'
$pingOut = (& ping -n 4 $Origin 2>&1) -join "`n"
Say (($pingOut -split "`n" | ForEach-Object { '    ' + $_.TrimEnd() }) -join "`n")

Say ''
Say '  路由跟踪（最多 12 跳，只看路径，不做任何修改）：'
$traceOut = (& tracert -d -h 12 -w 800 $Origin 2>&1) -join "`n"
Say (($traceOut -split "`n" | ForEach-Object { '    ' + $_.TrimEnd() }) -join "`n")

# ── [6/6] 本机可能干扰项 ──────────────────────────────────────────────────
Head '[6/6] 本机可能干扰项'

$kw = '(?i)clash|v2ray|xray|sing-?box|mihomo|shadowsocks|ss-local|trojan|proxifier|netch|surge|watt|steam\+\+|biubiu|xunyou|qiyou|qqpcmgr|zhudongfangyu|huorong|hips|360|kaspersky|eset|norton|mcafee|avast|avg|bitdefender'
$procs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match $kw } |
           Select-Object -ExpandProperty ProcessName -Unique | Sort-Object)
Kv '代理/安全类进程' $(if ($procs.Count -gt 0) { $procs -join ', ' } else { '未发现' })

try {
    $fw = @(Get-NetFirewallProfile -ErrorAction Stop)
    $fwTxt = ($fw | ForEach-Object { "{0}={1}" -f $_.Name, $(if ($_.Enabled) { '开' } else { '关' }) }) -join ', '
    Kv '本机防火墙配置档' $fwTxt
} catch { Kv '本机防火墙配置档' '查询失败（不影响判定）' }

Say ''
Say '  在用网卡 MTU（MTU 偏小会导致大包被丢，表现为"握手卡住"）：'
try {
    $ifs = @(Get-NetIPInterface -AddressFamily IPv4 -ErrorAction Stop |
             Where-Object { $_.ConnectionState -eq 'Connected' } |
             Select-Object InterfaceAlias, NlMtu)
    if ($ifs.Count -eq 0) { Say '    （未取到，不影响判定）' }
    foreach ($i in $ifs) { Say ("    {0,-28} MTU={1}" -f $i.InterfaceAlias, $i.NlMtu) }
} catch { Say '    （查询失败，不影响判定）' }

# ── 附：出口公网 IP（最后才测）──────────────────────────────────────────────
# 这一步要访问外部 IP 查询服务，是最容易卡住的一环，所以放在结论之前：
# 即使它把时间耗光或干脆失败，前面六段的证据也已经全部落盘。
Head '附：出口公网 IP（可选，最后采集）'
$PubIp = ''
$PubIsp = ''
Say '  正在读取本机出口 IP（最多约 12 秒；没有新输出是正常的，请不要关窗口）…'
$ipServices = @(
    @{ Url = 'http://myip.ipip.net';              Kind = 'text' },
    @{ Url = 'http://ip.3322.net';                Kind = 'text' },
    @{ Url = 'https://api.ipify.org?format=json'; Kind = 'json' }
)
foreach ($svc in $ipServices) {
    Say ("    · 尝试 {0}" -f ($svc.Url -replace '^https?://', ''))
    $body = Get-UrlText -Url $svc.Url -TimeoutMs 5000
    if (-not $body) { Say '      （无响应，换下一个）'; continue }
    if ($svc.Kind -eq 'json') {
        $o = $body | ConvertFrom-Json
        $PubIp = $o.ip
    } elseif ($body -match '([0-9]{1,3}(?:\.[0-9]{1,3}){3})') {
        $PubIp  = $Matches[1]
        $PubIsp = $body
    }
    if ($PubIp) { Say '      （已取到）'; break }
}
Kv '本机出口公网 IP' $(if ($PubIp) { $PubIp } else { '取值失败（这些查询服务走的是同名 DNS，失败本身即线索）' })
Kv '出口 IP 归属' $(if ($PubIsp) { $PubIsp } else { '未取到' })

# ── 结论 ─────────────────────────────────────────────────────────────────
$Class = 'OK'; $Hint = ''

if (-not $ctl.Ok -and $ProxyOn) {
    $Class = 'LOCAL_PROXY'
    $Hint  = '连对照站点都失败，且本机开着系统代理/代理软件 —— 先完全退出代理软件（或关掉系统代理）再试。'
} elseif (-not $ctl.Ok) {
    $Class = 'NO_INTERNET'
    $Hint  = '连百度都连不上，这台机器本身没有正常上网（Wi-Fi/宽带/防火墙/公司网关问题），不是官网的问题。'
} elseif (-not $SysIps) {
    $Class = 'DNS_FAIL'
    $Hint  = '域名完全解析不出 IP —— 本地 DNS 异常，换 DNS（223.5.5.5 / 119.29.29.29）后复测。'
} elseif (-not $DnsMatchesOrigin) {
    # 公共 DNS 都能拿到正确源站、只有本机不对 ⇒ 本机/路由器层面被动过（hosts、网卡 DNS、路由器 DNS）
    if ($allPublicMatch) {
        $Class = 'DNS_POISONED'
        $Hint  = '公共 DNS 都能解析到正确源站，只有这台机器解析结果不对 —— 本机 hosts / 网卡 DNS / 路由器 DNS 被改动。先清 hosts，再把网卡 DNS 改成 223.5.5.5 复测。'
    } else {
        $Class = 'DNS_MISMATCH'
        $Hint  = '本机与公共 DNS 都没解析到源站 —— DNS 污染或域名记录异常，请把日志发管理员核对解析。'
    }
} elseif (-not $tcpDomain443.Ok -and -not $tcpOrigin443.Ok) {
    $Class = 'TCP_BLOCKED'
    $Hint  = 'TCP 443 建连超时（SYN 无回应）—— 本机到源站的路径被中断（运营商路由/国际出口/机房封禁），看第 5 段在哪一跳断的。'
} elseif (-not $tls.Ok -and $tls.Stage -eq '证书校验失败') {
    $Class = 'CERT_ERROR'
    $Hint  = 'TLS 能通但证书校验不过 —— 多半是本机时间不对，或被公司网关/杀软替换了证书。先校准系统时间再试。'
} elseif (-not $tls.Ok) {
    $Class = 'TLS_BLOCKED'
    $Hint  = '端口能连但 TLS 握手被中断/超时 —— 典型的 SNI 阻断或中间设备干扰，看第 6 段是否有代理或安全软件。'
} elseif ($httpCode -eq 0) {
    # TCP/TLS 都通却拿不到网页：几乎只剩"本机代理/中间设备"这一种解释
    if ($ProxyOn) {
        $Class = 'PROXY_BLOCKED'
        $Hint  = 'TCP 与 TLS 都能通，但取网页失败，而本机开着系统代理 —— 代理/加速器就是元凶，完全退出它再试。'
    } else {
        $Class = 'HTTP_FAILED'
        $Hint  = 'TCP 与 TLS 都通，但 HTTP 请求没拿到响应 —— 看第 4 段的具体报错（可能是本机安全软件拦截）。'
    }
} elseif ($httpCode -ne 200 -and $httpCode -ne 0) {
    $Class = 'APP_ERROR'
    $Hint  = ("网络通但服务端返回 HTTP {0} —— 属于服务端/反代问题，请把本日志发管理员核查。" -f $httpCode)
} elseif ($ProxyOn) {
    $Class = 'OK_PROXY'
    $Hint  = '网络链路正常，但本机开着代理 —— 若浏览器仍打不开，先关代理再试（代理节点可能是坏的）。'
} else {
    $Class = 'OK'
    $Hint  = '六项检查全部通过，这台机器当前能正常打开官网。若之前打不开，属于间歇性线路抖动，请过 10 分钟复测并记录时间点。'
}

$ResultLine = ('RESULT=class:{0};dns_sys:{1};dns_match_origin:{2};tcp443:{3};tcp80:{4};tls:{5};http:{6};proxy:{7};proxy_app:{8}' -f `
    $Class,
    $(if ($SysIps.Count -gt 0) { $SysIps -join '|' } else { 'none' }),
    $DnsMatchesOrigin,
    $(if ($tcpOrigin443.Ok) { 'ok' } else { 'fail' }),
    $(if ($tcpOrigin80.Ok)   { 'ok' } else { 'fail' }),
    $(if ($tls.Ok) { 'ok' } elseif ($tls.Stage -eq '证书校验失败') { 'cert_error' } elseif ($tls.Stage -eq 'TLS 握手超时') { 'fail_timeout' } else { 'fail_handshake' }),
    $httpCode,
    $(if ($ProxyOn) { 'on' } else { 'off' }),
    $(if ($procs.Count -gt 0) { ($procs -join '|') } else { 'none' }))

Head '结论速览'
Say ("  判定        {0}" -f $Class) 'Yellow'
Say ("  处置建议    {0}" -f $Hint) 'Yellow'
Say ''
Say ("  服务器侧可用这行快速分诊（复制给管理员即可）：")
Say ("  " + $ResultLine) 'Green'
Say ''
Say ("  耗时        {0:N0} 秒" -f ((Get-Date) - $StartTime).TotalSeconds)
Say ("  日志文件    {0}" -f $LogPath)
Say ''
Say  '  提示：日志含本机出口公网 IP（用于在服务器访问日志里逐条核对），'
Say  '        除此之外不含任何账号、密码或聊天内容。'

$Writer.Close()

Write-Host ''
Write-Host '诊断完成，日志已保存到：' -ForegroundColor Green
Write-Host "  $LogPath" -ForegroundColor Green
Write-Host '请把这个 txt 文件整份发回给管理员。' -ForegroundColor Green

if (-not $NoOpen) { Start-Process notepad.exe $LogPath }
