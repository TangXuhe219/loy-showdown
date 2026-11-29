# Android 断言运行器（封装长命令，规避终端截断问题）
# 流程：重启 App → 导航到精灵详情页 → 设备模式全量断言
# 先强制切到项目根（tools/consistency 上两级），消除终端 cwd 漂移影响
Set-Location (Resolve-Path "$PSScriptRoot\..\..").Path
node tools/consistency/nav_to_pet_detail.mjs --reset *> tools/consistency/nav.log 2>&1
Write-Output "NAV_EXIT=$LASTEXITCODE"
Get-Content tools/consistency/nav.log -Encoding UTF8
if ($LASTEXITCODE -ne 0) { Write-Output "NAV_FAILED=$LASTEXITCODE"; exit 1 }
node tools/consistency/spec_check_android.mjs --spec temp_references/docs/consistency_specs/pet_detail_page.spec.json --locators tools/consistency/locators/pet_detail_page.android.json --device --report tools/consistency/reports/pet_detail.android.json *> tools/consistency/run4.log 2>&1
Write-Output "EXITCODE=$LASTEXITCODE"
