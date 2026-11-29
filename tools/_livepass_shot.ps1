# ============================================================
# Live-pass one-shot screenshot (evidence capture during the assistant pass)
# ============================================================
# Purpose: grab a single PNG frame (gdigrab) of either the whole desktop or an
# explicit physical-pixel crop, and print the file path + size.
#
# Why a helper: the pass needs several timestamped stills (overlay layout, ball
# position, lineup panel, advisor blocks) without starting a full recording.
# gdigrab on this host is DPI-aware, so crop coordinates are PHYSICAL pixels
# (same convention as tools/_record_supervisor.ps1 -CropRect).
#
# Usage:
#   powershell -File tools\_livepass_shot.ps1 -Out C:\temp\shot.png
#   powershell -File tools\_livepass_shot.ps1 -Out C:\temp\strip.png -Crop "1950,0,1890,2160"
#   powershell -File tools\_livepass_shot.ps1 -Out C:\temp\small.png -Crop "0,0,3840,2160" -Scale 1600
#
# ASCII-only on purpose: Windows PowerShell 5.1 reads BOM-less .ps1 as GBK,
# and non-ASCII comments would be mis-decoded (see git-safety rules).
# ============================================================
param(
    [Parameter(Mandatory = $true)][string]$Out,
    [string]$Crop = "",
    [int]$Scale = 0
)
$ErrorActionPreference = "Stop"

$ffmpeg = (Get-Command ffmpeg -ErrorAction SilentlyContinue).Source
if (-not $ffmpeg) {
    $cand = "C:\Users\Administrator\AppData\Local\Microsoft\WinGet\Links\ffmpeg.EXE"
    if (Test-Path $cand) { $ffmpeg = $cand } else { Write-Error "ffmpeg not found"; exit 2 }
}

$cropArgs = @()
if ($Crop -ne "") {
    $m = [regex]::Match($Crop, '^\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*$')
    if (-not $m.Success) { Write-Error "Crop must be x,y,w,h in physical pixels: '$Crop'"; exit 2 }
    $cropArgs = @("-offset_x", $m.Groups[1].Value, "-offset_y", $m.Groups[2].Value,
                  "-video_size", ($m.Groups[3].Value + "x" + $m.Groups[4].Value))
}

$vfArgs = @()
if ($Scale -gt 0) { $vfArgs = @("-vf", "scale=${Scale}:-2") }

$outDir = Split-Path -Parent $Out
if ($outDir -and -not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }

$ffArgs = @("-hide_banner", "-loglevel", "error", "-f", "gdigrab") + $cropArgs +
        @("-i", "desktop", "-frames:v", "1") + $vfArgs + @("-y", $Out)

& $ffmpeg @ffArgs
if ($LASTEXITCODE -ne 0) { Write-Error "ffmpeg exit $LASTEXITCODE"; exit $LASTEXITCODE }

$f = Get-Item $Out
$stamp = Get-Date -Format "HH:mm:ss"
Write-Host "[shot] $stamp crop='$Crop' -> $($f.FullName) ($([int]($f.Length/1KB)) KB)"
