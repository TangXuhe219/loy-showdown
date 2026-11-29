$outDir = "d:\VScodeWorkspace\loy_showdown\tools\capture_stress\out_1_5"
if (!(Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }
$csv = "$outDir\os_metrics.csv"
"ts,cpu_pct,ws_mb,handles,threads" | Out-File -FilePath $csv -Encoding utf8

while ($true) {
    $p = Get-Process -Name "capture-stress" -ErrorAction SilentlyContinue
    if (-not $p) {
        "process_exited" | Out-File -FilePath $csv -Append -Encoding utf8
        break
    }
    $elapsed = (Get-Date) - $p.StartTime
    $cpuPct = 0
    if ($elapsed.TotalSeconds -gt 0) {
        $cpuPct = [math]::Round(($p.CPU / $elapsed.TotalSeconds) * 100, 1)
    }
    $wsMb = [math]::Round($p.WorkingSet64 / 1MB, 1)
    $handles = $p.HandleCount
    $threads = $p.Threads.Count
    $ts = [math]::Floor((Get-Date -UFormat %s))
    "$ts,$cpuPct,$wsMb,$handles,$threads" | Out-File -FilePath $csv -Append -Encoding utf8
    Start-Sleep -Seconds 10
}
