# 真机验收构建脚本（临时）
Set-Location "d:\VScodeWorkspace\loy_showdown\android"
& .\gradlew.bat :app:assembleDebug --no-daemon --no-watch-fs --console=plain *> "build_install4.txt"
Write-Output "EXIT=$LASTEXITCODE" | Out-File -Append "build_install4.txt"
