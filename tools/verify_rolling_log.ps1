# P1-8 Release verification: run release exe silently for 3s, verify log file.
#
# Constraints (user confirmed):
# - No full UI testing, only verify filesystem write capability and platform branch logic
# - Silent wait 3s then force kill, no UI interaction or manual operation
# - Delete log file after verification to keep environment clean
#
# Note: English-only output to avoid PowerShell 5.x UTF-8 encoding issues.

$ErrorActionPreference = 'Stop'

$exePath = "D:\VScodeWorkspace\loy_showdown\build\windows\x64\runner\Release\loy_showdown.exe"
if (-not (Test-Path $exePath)) {
    Write-Host "[FAIL] exe not found: $exePath"
    exit 1
}

Write-Host "=== P1-8 Release Verification ==="
Write-Host "Starting release exe (silent 3s then force kill)..."

# Start exe (PassThru to get process object)
$proc = Start-Process -FilePath $exePath -PassThru

# Silent wait 3 seconds
Start-Sleep -Seconds 3

# Force kill process (regardless of exit status)
if (-not $proc.HasExited) {
    Write-Host "Force killing PID=$($proc.Id)..."
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    $proc.WaitForExit(2000) | Out-Null
}

Write-Host "Process ended, verifying log file..."

# Search for loy_client.log files created in last 2 minutes under %APPDATA%
$cutoff = (Get-Date).AddMinutes(-2)
$logFiles = Get-ChildItem -Path $env:APPDATA -Filter "loy_client.log" -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -gt $cutoff }

if ($null -eq $logFiles -or $logFiles.Count -eq 0) {
    Write-Host "[FAIL] No loy_client.log found in last 2 minutes under %APPDATA%"
    Write-Host "Possible causes:"
    Write-Host "  1. RollingFileHandler init failed (path_provider unavailable)"
    Write-Host "  2. Log file not under %APPDATA%"
    Write-Host "  3. No log written within 3s of app startup"
    exit 1
}

Write-Host "[OK] Found $($logFiles.Count) log file(s):"
$logFiles | ForEach-Object {
    Write-Host "  Path: $($_.FullName)"
    Write-Host "  Size: $($_.Length) bytes"
    Write-Host "  Modified: $($_.LastWriteTime)"
}

# Verify log content contains app_start init marker
$primaryLog = $logFiles | Select-Object -First 1
$content = Get-Content $primaryLog.FullName -Raw -ErrorAction SilentlyContinue

if ($null -eq $content -or $content.Trim() -eq '') {
    Write-Host "[FAIL] Log file is empty: $($primaryLog.FullName)"
    exit 1
}

Write-Host ""
Write-Host "=== Log File Content ==="
Write-Host $content

if ($content -match '"event":"app_start"') {
    Write-Host ""
    Write-Host "[OK] Log contains app_start init marker"
} else {
    Write-Host ""
    Write-Host "[WARN] Log does not contain app_start marker (app may not have reached log.info)"
}

# Verify JSON format
try {
    $lines = $content -split "`n" | Where-Object { $_.Trim() -ne '' }
    foreach ($line in $lines) {
        $null = $line | ConvertFrom-Json
    }
    Write-Host "[OK] Log is valid JSON format (one JSON per line)"
} catch {
    Write-Host "[WARN] Log JSON parse failed: $($_.Exception.Message)"
}

# Cleanup: delete log file and its parent logs directory
Write-Host ""
Write-Host "=== Cleanup Log File ==="
$logFiles | ForEach-Object {
    $logDir = $_.DirectoryName
    Remove-Item $_.FullName -Force -ErrorAction SilentlyContinue
    Write-Host "Deleted: $($_.FullName)"
    # If logs directory is empty, delete it too
    if ((Get-ChildItem $logDir -ErrorAction SilentlyContinue | Measure-Object).Count -eq 0) {
        Remove-Item $logDir -Force -ErrorAction SilentlyContinue
        Write-Host "Deleted empty dir: $logDir"
        # If parent dir (app-specific dir) is also empty, delete it
        $parentDir = Split-Path $logDir -Parent
        if ((Get-ChildItem $parentDir -ErrorAction SilentlyContinue | Measure-Object).Count -eq 0) {
            Remove-Item $parentDir -Force -Recurse -ErrorAction SilentlyContinue
            Write-Host "Deleted empty parent dir: $parentDir"
        }
    }
}

Write-Host ""
Write-Host "=== P1-8 Release Verification Complete ==="
