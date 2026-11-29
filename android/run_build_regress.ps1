# 一次性回归构建脚本（M1 模块抽离验证）
# 输出到 android/build_m1_regress.log，退出码写入 build_m1_regress_exit.txt
$ErrorActionPreference = 'Continue'
$log = 'D:\VScodeWorkspace\loy_showdown\android\build_m1_regress.log'
$exitFile = 'D:\VScodeWorkspace\loy_showdown\android\build_m1_regress_exit.txt'
& 'D:\VScodeWorkspace\loy_showdown\android\gradlew.bat' -p 'D:\VScodeWorkspace\loy_showdown\android' :app:assembleDebug --console=plain *> $log
$code = $LASTEXITCODE
Set-Content -Path $exitFile -Value "exit=$code"
Write-Output "GRADLE_EXIT=$code"
