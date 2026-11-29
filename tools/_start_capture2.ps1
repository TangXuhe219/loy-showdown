# _start_capture2.ps1 - Parameterized capture starter (elevated pcap + ffmpeg gdigrab)
# Usage: powershell -ExecutionPolicy Bypass -File tools\_start_capture2.ps1 -GameNum 3 [-Duration 840]
#        [-CampaignDir <path>] [-Iface <\Device\NPF_{...}>]
#
# 2026-09-15 (补采三场): $campaignDir / $iface were hardcoded to the 2026-09-14 campaign
# and to one adapter GUID, so any run outside that campaign silently mixed products into
# the old directory. Both are now parameters (auto-derived defaults keep single-run usage
# working). ffmpeg also gained -pix_fmt yuv420p (D-02 convergence item 2) so recordings
# are format-uniform across campaigns; without it libx264 encodes bgr0 as yuv444p.
#
# ORDER MATTERS (2026-09-15, root-caused on gameplay_3):
#   A UAC elevation prompt switches Windows to the SECURE DESKTOP. While it is up,
#   non-elevated processes cannot read the desktop at all: gdigrab fails with
#   "Couldn't get cursor info (error 5)" -> "Failed to capture image (error 5)" ->
#   "Error during demuxing: I/O error" and ffmpeg exits within ~a second.
#   Therefore the elevated capture MUST be launched (and UAC accepted) BEFORE ffmpeg
#   starts, never after. This is why the original order killed the recording every time.
#   (gameplay_2 only survived by luck: ffmpeg was restarted manually after the prompt.)

param(
    [int]$GameNum = 3,
    [int]$Duration = 840,
    [string]$CampaignDir = "",
    [string]$Iface = ""
)

# Defaults are derived at bind time so a bare invocation still works, while the
# campaign selector / iface can be overridden per run (see header note).
if (-not $CampaignDir) {
    $CampaignDir = Join-Path "d:\VScodeWorkspace\loy_showdown\tools\protocol\state" ("campaign_" + (Get-Date -Format "yyyyMMdd_HHmm"))
}
$campaignDir = $CampaignDir
if (-not (Test-Path $campaignDir)) { New-Item -ItemType Directory -Path $campaignDir -Force | Out-Null }

if ($Iface) {
    $iface = $Iface
} else {
    # Reuse the persisted default iface (same source as --show-default-iface), else fail loudly.
    $ifaceFile = "d:\VScodeWorkspace\loy_showdown\tools\protocol\state\default_iface.json"
    if (-not (Test-Path $ifaceFile)) { Write-Host "No --Iface given and $ifaceFile missing. Run --show-default-iface first."; exit 1 }
    $iface = (Get-Content $ifaceFile -Raw -Encoding UTF8 | ConvertFrom-Json).default_iface
}
if (-not $iface) { Write-Host "iface unresolved. Pass -Iface or run --set-default-iface."; exit 1 }

$duration = $Duration
$tag = "gameplay_$GameNum"

$mp4 = Join-Path $campaignDir "$tag.mp4"
$pcap = Join-Path $campaignDir "$tag.pcap"
$ndjson = Join-Path $campaignDir "$tag.ndjson"
$fflog = Join-Path $campaignDir "$tag`_ffmpeg.log"

Write-Host "tag = $tag"
Write-Host ""

# ── Step 1: elevated packet capture FIRST (UAC prompt -> secure desktop) ──────────
# Capture window = Duration + 30 so it strictly encloses the recording window below
# (recording cannot start until the secure desktop has cleared, ~12s later).
$capSecs = $duration + 30
$capCmd = "cd 'd:\VScodeWorkspace\loy_showdown'; python -m tools.protocol --capture-raw --iface '$iface' --duration $capSecs --out '$pcap' 2>&1 | Out-File '$ndjson' -Encoding utf8"
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($capCmd))
Write-Host "Step 1/2: launching elevated capture (accept the UAC prompt)..."
$cap = Start-Process powershell -ArgumentList "-EncodedCommand","$encoded" -Verb RunAs -PassThru -WindowStyle Minimized
$tCapStart = (Get-Date -UFormat %s)
Write-Host "Capture PID=$($cap.Id) t_start=$tCapStart"

# Wait for the secure desktop to clear AND for the capture to prove it is alive
# (pcap only flushes on clean exit, so poll the NDJSON progress log instead).
$warm = 0
while ($warm -lt 60) {
    Start-Sleep 3
    $warm += 3
    if (Test-Path $ndjson) {
        $sz = (Get-Item $ndjson).Length
        if ($sz -gt 0) { break }
    }
}
if (-not (Test-Path $ndjson) -or (Get-Item $ndjson).Length -eq 0) {
    Write-Host "Capture not producing output after ${warm}s - UAC cancelled or capture failed. Aborting."
    exit 1
}
Write-Host "Capture confirmed alive after ${warm}s (NDJSON is being written)."
# Let the secure desktop fully tear down before touching the screen.
Start-Sleep 5

# ── Step 2: screen recording ─────────────────────────────────────────────────────
# IMPORTANT: -RedirectStandardError is mandatory. Without it ffmpeg inherits the
# (short-lived) parent PowerShell console; once that parent exits, ffmpeg's progress
# write fails and the encoder dies silently after a few seconds.
$tRecStart = (Get-Date -UFormat %s)
Write-Host "Step 2/2: starting ffmpeg, t_rec_start = $tRecStart"
$ffmpeg = Start-Process ffmpeg -ArgumentList @("-f","gdigrab","-framerate","30","-i","desktop","-c:v","libx264","-preset","ultrafast","-crf","23","-pix_fmt","yuv420p","-t","$duration","-y","$mp4") -PassThru -WindowStyle Minimized -RedirectStandardError $fflog
Start-Sleep 2
if ($ffmpeg.HasExited) { Write-Host "ffmpeg FAILED (see $fflog)"; exit 1 }
# Liveness check: a single HasExited right after spawn cannot catch a silent death
# that happens a few seconds in, so verify the file keeps growing.
Start-Sleep 8
if ($ffmpeg.HasExited) { Write-Host "ffmpeg FAILED (see $fflog)"; exit 1 }
$s1 = (Get-Item $mp4).Length
Start-Sleep 5
$s2 = (Get-Item $mp4).Length
if ($s2 -le $s1) { Write-Host "ffmpeg STALLED: mp4 not growing ($s1 -> $s2), see $fflog"; exit 1 }
Write-Host "ffmpeg PID=$($ffmpeg.Id) OK (mp4 growing: $s1 -> $s2 bytes)"
Write-Host "NOTE: native desktop is 3840x2160@59Hz; measured ~13-16fps (requested 30) -> VFR output, debt D-01 applies"
Write-Host "NOTE: -pix_fmt yuv420p is D-02 convergence item (2) - keeps the file ~40% smaller and encodes faster than the yuv444p default."

# ── meta ────────────────────────────────────────────────────────────────────────
$localIp = (Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias "WLAN" -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike "169.254.*" } | Select-Object -First 1).IPAddress
if (-not $localIp) {
    # fallback: any DHCP-assigned IPv4 that is not link-local (169.254.x = unused adapter)
    $localIp = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -ne "127.0.0.1" -and $_.IPAddress -notlike "169.254.*" -and $_.PrefixOrigin -eq "Dhcp" } | Select-Object -First 1).IPAddress
}
Write-Host "local_ip = $localIp"
@{
    game_num = $GameNum; fps = 30; t_rec_start = $tRecStart; t_cap_start = $tCapStart; duration_sec = $duration
    capture_duration_sec = $capSecs
    local_ip = $localIp; iface = $iface; ffmpeg_pid = $ffmpeg.Id; capture_pid = $cap.Id
    mp4 = $mp4; pcap = $pcap; campaign_dir = $campaignDir; started_at = (Get-Date -Format "o")
    order_note = "capture launched before ffmpeg on purpose: a UAC prompt switches to the secure desktop and makes gdigrab fail with error 5 (see script header)"
} | ConvertTo-Json | Out-File (Join-Path $campaignDir "${tag}_meta.json") -Encoding utf8

Write-Host ""
Write-Host "=== Recording + Capture ACTIVE ($tag) ==="
Write-Host "Play your game now. Tell me when done."
