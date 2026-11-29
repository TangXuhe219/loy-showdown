# 分步 dump 验证：uiautomator dump 到 /sdcard，再 pull 到本地（绕过 cat/引号问题）
adb shell uiautomator dump /sdcard/ui.xml
adb pull /sdcard/ui.xml tools/consistency/dump_test.xml
Write-Output "DONE size=$(Get-Item tools/consistency/dump_test.xml -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Length)"
