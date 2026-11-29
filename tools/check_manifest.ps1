Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipPath = $args[0]
if (-not $zipPath) { $zipPath = 'D:\VScodeWorkspace\loy_pack_workspace\releases\loy_showdown_v1_1.0.1.zip' }
$z = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
$e = $z.GetEntry('manifest.json')
if ($e) {
    $s = $e.Open()
    $r = [System.IO.StreamReader]::new($s)
    Write-Host $r.ReadToEnd()
    $r.Close()
    $s.Close()
} else {
    Write-Host 'manifest.json not found'
}
$z.Dispose()