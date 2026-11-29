# 深度校验 ui 目录所有 import 的类是否存在（java+kotlin 源码）
$root = "D:\VScodeWorkspace\loy_showdown\android\app\src\main"
$allKt = @{}
Get-ChildItem "$root\java", "$root\kotlin" -Recurse -Filter *.kt | ForEach-Object {
    $c = [System.IO.File]::ReadAllText($_.FullName, [System.Text.Encoding]::UTF8)
    $ms = [regex]::Matches($c, '(?m)^\s*(?:public\s+|internal\s+|private\s+|protected\s+)?(?:abstract\s+|final\s+|open\s+|sealed\s+|data\s+|enum\s+|annotation\s+)?(?:class|interface|object|enum\s+class)\s+([A-Za-z_][A-Za-z0-9_]*)')
    foreach ($m in $ms) { $allKt[$m.Groups[1].Value] = $_.FullName }
    $fs = [regex]::Matches($c, '(?m)^\s*(?:public\s+|internal\s+|private\s+)?(?:suspend\s+)?fun\s+([A-Za-z_][A-Za-z0-9_]*)')
    foreach ($m in $fs) { $allKt[$m.Groups[1].Value] = $_.FullName }
}
Write-Output "TOTAL declared symbols: $($allKt.Count)"
$missing = @()
Get-ChildItem "$root\java\com\loyshowdown\app\ui" -Recurse -Filter *.kt | ForEach-Object {
    $c = [System.IO.File]::ReadAllText($_.FullName, [System.Text.Encoding]::UTF8)
    $imports = [regex]::Matches($c, '^import\s+([A-Za-z0-9_.]+)')
    foreach ($m in $imports) {
        $full = $m.Groups[1].Value
        if ($full -match '^com\.loyshowdown\.app\.') {
            $clsName = ($full -split '\.')[-1]
            if ($clsName -eq '*') { continue }
            if (-not $allKt.ContainsKey($clsName)) {
                $missing += "$($_.Name): import $full (class '$clsName' not found)"
            }
        }
    }
}
if ($missing.Count -eq 0) { Write-Output "ALL UI IMPORTS RESOLVED" } else { Write-Output "MISSING ($($missing.Count)):"; $missing | Sort-Object -Unique | ForEach-Object { Write-Output $_ } }
