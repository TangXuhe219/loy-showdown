# _start_capture.ps1 - Start ffmpeg recording + elevated packet capture
# Campaign: campaign_20260914_2346

$campaignDir = "d:\VScodeWorkspace\loy_showdown\tools\protocol\state\campaign_20260914_2346"
$duration = 600

New-Item -ItemType Directory -Path $campaignDir -Force | Out-Null

$tRecStart = (Get-Date -UFormat %s)
Write-Host "t_rec_start = $tRecStart"

# ffmpeg recording
$mp4 = Join-Path $campaignDir "gameplay_1.mp4"
Write-Host "Starting ffmpeg..."
$ffmpeg = Start-Process ffmpeg -ArgumentList @("-f","gdigrab","-framerate","30","-i","desktop","-c:v","libx264","-preset","ultrafast","-crf","23","-t","$duration","-y","$mp4") -PassThru -WindowStyle Minimized
Start-Sleep 2
if ($ffmpeg.HasExited) { Write-Host "ffmpeg FAILED"; exit 1 }
Write-Host "ffmpeg PID=$($ffmpeg.Id) OK"

# Elevated packet capture
$pcap = Join-Path $campaignDir "gameplay_1.pcap"
$ndjson = Join-Path $campaignDir "gameplay_1.ndjson"
$capCmd = "cd 'd:\VScodeWorkspace\loy_showdown'; python -m tools.protocol --capture-raw --duration $($duration+10) --out '$pcap' 2>&1 | Out-File '$ndjson' -Encoding utf8"
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($capCmd))
Write-Host "Starting elevated capture..."
$cap = Start-Process powershell -ArgumentList "-EncodedCommand","$encoded" -Verb RunAs -PassThru -WindowStyle Minimized
Write-Host "Capture PID=$($cap.Id) OK"

# meta json
$localIp = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -ne "127.0.0.1" } | Select-Object -First 1).IPAddress
$meta = @{
    game_num = 1
    fps = 30
    t_rec_start = $tRecStart
    duration_sec = $duration
    local_ip = $localIp
    ffmpeg_pid = $ffmpeg.Id
    capture_pid = $cap.Id
    mp4 = $mp4
    pcap = $pcap
    campaign_dir = $campaignDir
    started_at = (Get-Date -Format "o")
}
$metaPath = Join-Path $campaignDir "gameplay_1_meta.json"
$meta | ConvertTo-Json | Out-File $metaPath -Encoding utf8

Write-Host ""
Write-Host "=== Recording + Capture ACTIVE ==="
Write-Host "Play your game now. Tell me when done to stop."
